import {createHash} from 'node:crypto'
import {
  AccountRole,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getU64Encoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit'
import {readFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {invoicePda, REGISTRY_PROGRAM} from '../invoice-registry.mjs'

export const SYSTEM_PROGRAM = '11111111111111111111111111111111'
const pk = getAddressEncoder()
const writable = address => ({address, role: AccountRole.WRITABLE})
const readonly = address => ({address, role: AccountRole.READONLY})
const signerMeta = signer => ({...writable(signer.address), role: AccountRole.WRITABLE_SIGNER, signer})
const discriminator = name => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)

export async function loadSigner(path) {
  return createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(await readFile(path, 'utf8'))))
}

export function transferInstruction(payer, recipient, amount) {
  return {
    programAddress: SYSTEM_PROGRAM,
    accounts: [signerMeta(payer), writable(recipient)],
    data: Buffer.concat([Buffer.from([2, 0, 0, 0]), getU64Encoder().encode(amount)]),
  }
}

export async function createInvoiceInstruction(freelancer, client, terms) {
  const [pda] = await invoicePda(freelancer.address, terms.reference)
  const values = Buffer.alloc(44)
  values.writeBigUInt64LE(terms.lamports, 0)
  values.writeBigUInt64LE(terms.fiatMinor, 8)
  values.write(terms.currency, 16, 3, 'ascii')
  values.writeBigUInt64LE(terms.price & ((1n << 64n) - 1n), 19)
  values.writeBigUInt64LE(terms.price >> 64n, 27)
  values.writeUInt8(terms.scale, 35)
  values.writeBigInt64LE(terms.observedAt, 36)
  return {
    programAddress: REGISTRY_PROGRAM,
    accounts: [signerMeta(freelancer), readonly(client), writable(pda), readonly(SYSTEM_PROGRAM)],
    data: Buffer.concat([discriminator('create_invoice'), pk.encode(terms.reference), terms.invoiceHash, values]),
  }
}

export function payInvoiceInstruction(client, freelancer, pda) {
  return {
    programAddress: REGISTRY_PROGRAM,
    accounts: [signerMeta(client), writable(freelancer), writable(pda), readonly(SYSTEM_PROGRAM)],
    data: discriminator('pay_invoice'),
  }
}

export async function send(rpc, feePayer, instructions, {skipPreflight = false} = {}) {
  const {value: lifetime} = await rpc.getLatestBlockhash({commitment: 'confirmed'}).send()
  const message = pipe(
    createTransactionMessage({version: 'legacy'}),
    tx => setTransactionMessageFeePayerSigner(feePayer, tx),
    tx => setTransactionMessageLifetimeUsingBlockhash(lifetime, tx),
    tx => appendTransactionMessageInstructions(instructions, tx),
  )
  const tx = await signTransactionMessageWithSigners(message)
  const signature = await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), {
    encoding: 'base64',
    preflightCommitment: 'confirmed',
    skipPreflight,
  }).send()
  for (let attempt = 0; attempt < 120; attempt++) {
    const {value: [status]} = await rpc.getSignatureStatuses([signature]).send()
    if (status?.err) {
      throw Object.assign(new Error('Transaction failed'), {transactionError: status.err})
    }
    if (status?.confirmationStatus === 'finalized') return signature
    await delay(500)
  }
  throw new Error(`Timed out waiting for ${signature}`)
}
