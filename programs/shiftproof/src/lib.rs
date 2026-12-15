use anchor_lang::prelude::*;
use anchor_lang::system_program::{self, Transfer};

declare_id!("szdsGZukEUKwiKGbhxfzvLto4NxU5NFea5W6ksF1MQT");

#[program]
pub mod shiftproof {
    use super::*;

    pub fn create_invoice(ctx: Context<CreateInvoice>, terms: InvoiceTerms) -> Result<()> {
        require!(
            ctx.accounts.freelancer.key() != ctx.accounts.client.key(),
            RegistryError::SelfPayment
        );
        require!(
            terms.lamports > 0 && terms.fiat_minor > 0,
            RegistryError::ZeroAmount
        );
        require!(
            terms.currency.iter().all(u8::is_ascii_uppercase)
                && terms.mark.price > 0
                && terms.mark.scale <= 18
                && terms.mark.observed_at > 0,
            RegistryError::InvalidMark
        );
        require!(
            terms.reference != Pubkey::default() && terms.invoice_hash != [0; 32],
            RegistryError::InvalidIdentity
        );

        ctx.accounts.invoice.set_inner(Invoice {
            freelancer: ctx.accounts.freelancer.key(),
            client: ctx.accounts.client.key(),
            terms,
            status: InvoiceStatus::Open,
            bump: ctx.bumps.invoice,
        });
        Ok(())
    }

    pub fn pay_invoice(ctx: Context<PayInvoice>) -> Result<()> {
        let invoice = &mut ctx.accounts.invoice;
        require!(
            invoice.status == InvoiceStatus::Open,
            RegistryError::AlreadyPaid
        );
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.client.to_account_info(),
                    to: ctx.accounts.freelancer.to_account_info(),
                },
            ),
            invoice.terms.lamports,
        )?;
        invoice.status = InvoiceStatus::Paid;
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(terms: InvoiceTerms)]
pub struct CreateInvoice<'info> {
    #[account(mut)]
    pub freelancer: Signer<'info>,
    pub client: SystemAccount<'info>,
    #[account(
        init,
        payer = freelancer,
        space = 8 + Invoice::INIT_SPACE,
        seeds = [b"invoice", freelancer.key().as_ref(), terms.reference.as_ref()],
        bump
    )]
    pub invoice: Account<'info, Invoice>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct PayInvoice<'info> {
    #[account(mut)]
    pub client: Signer<'info>,
    #[account(mut)]
    pub freelancer: SystemAccount<'info>,
    #[account(
        mut,
        seeds = [b"invoice", freelancer.key().as_ref(), invoice.terms.reference.as_ref()],
        bump = invoice.bump,
        has_one = client,
        has_one = freelancer
    )]
    pub invoice: Account<'info, Invoice>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct Invoice {
    pub freelancer: Pubkey,
    pub client: Pubkey,
    pub terms: InvoiceTerms,
    pub status: InvoiceStatus,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, InitSpace)]
pub struct InvoiceTerms {
    pub reference: Pubkey,
    pub invoice_hash: [u8; 32],
    pub lamports: u64,
    pub fiat_minor: u64,
    pub currency: [u8; 3],
    pub mark: CoinGeckoMark,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, InitSpace)]
pub struct CoinGeckoMark {
    pub price: u128,
    pub scale: u8,
    pub observed_at: i64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum InvoiceStatus {
    Open,
    Paid,
}

#[error_code]
pub enum RegistryError {
    #[msg("Freelancer and client must be different wallets.")]
    SelfPayment,
    #[msg("SOL and fiat amounts must both be positive.")]
    ZeroAmount,
    #[msg("Currency or CoinGecko mark is invalid.")]
    InvalidMark,
    #[msg("The reference and signed invoice hash must be nonzero.")]
    InvalidIdentity,
    #[msg("The invoice is already paid.")]
    AlreadyPaid,
}
