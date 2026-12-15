import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {createSolanaRpc, generateKeyPairSigner, getBase58Decoder} from '@solana/kit'
import {invoicePda, readInvoiceRegistry} from '../invoice-registry.mjs'
import {parseInvoice, verifyReceipt} from '../verify.mjs'
import {
  createInvoiceInstruction, loadSigner, payInvoiceInstruction, send, transferInstruction,
} from './registry-instructions.mjs'

const [cluster, wallet] = process.argv.slice(2)
if (!wallet || !['localnet', 'devnet'].includes(cluster)) {
  throw new Error('Usage: node migrations/demo-invoice.mjs <localnet|devnet> <payer-keypair-path>')
}
const rpc = createSolanaRpc(cluster === 'localnet' ? 'http://127.0.0.1:8899' : 'https://api.devnet.solana.com')
const payer = await loadSigner(wallet)
const freelancer = await generateKeyPairSigner()
const {address: reference} = await generateKeyPairSigner()
const sample = await readFile(new URL('../sample-receipt.txt', import.meta.url), 'utf8')
const message = sample
  .split('\nSignature: ')[0]
  .replace(/^(Invoice ID|Reference): .+$/gm, `$1: ${reference}`)
  .replace(/^(Pay to|Wallet): .+$/gm, `$1: ${freelancer.address}`)
const signature = await crypto.subtle.sign('Ed25519', freelancer.keyPair.privateKey, Buffer.from(message))
const receipt = `${message}\nSignature: ${getBase58Decoder().decode(new Uint8Array(signature))}`
assert.equal((await verifyReceipt(receipt, {fetchImpl: async () => Response.json({state: 'none'})})).ok, true)
const invoice = parseInvoice(message)
const terms = {
  reference,
  invoiceHash: createHash('sha256').update(message).digest(),
  lamports: BigInt(invoice.lamports),
  fiatMinor: BigInt(invoice.total.replace('.', '')),
  currency: invoice.currency,
  price: invoice.closing.unscaled,
  scale: invoice.closing.scale,
  observedAt: BigInt(invoice.end),
}
const [pda] = await invoicePda(freelancer.address, reference)
const lookup = () => readInvoiceRegistry(
  (_method, [pda, config]) => rpc.getAccountInfo(pda, config).send(),
  {payTo: freelancer.address, reference, amount: terms.lamports, invoiceHash: terms.invoiceHash.toString('hex')},
)
const createTx = await send(rpc, payer, [
  transferInstruction(payer, freelancer.address, 5_000_000n),
  await createInvoiceInstruction(freelancer, payer.address, terms),
])
console.log(`Invoice PDA: ${pda}\ncreate_invoice: ${createTx}`)
assert.equal((await lookup())?.state, 'open')
const payTx = await send(rpc, payer, [payInvoiceInstruction(payer, freelancer.address, pda)])
console.log(`pay_invoice: ${payTx}`)
assert.equal((await lookup())?.state, 'paid')
console.log('Finalized on-chain state: Paid')
console.log(receipt)
if (cluster === 'devnet') {
  console.log(`Verifier: https://shiftproof-long-tail.vercel.app/#r=${Buffer.from(receipt).toString('base64url')}`)
}
