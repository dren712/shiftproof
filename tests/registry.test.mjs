import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {address, createSolanaRpc, generateKeyPairSigner, getAddressDecoder} from '@solana/kit'
import {invoicePda, readInvoiceRegistry} from '../invoice-registry.mjs'
import {
  createInvoiceInstruction, loadSigner, payInvoiceInstruction, send, SYSTEM_PROGRAM, transferInstruction,
} from '../migrations/registry-instructions.mjs'

const endpoint = new URL(process.env.ANCHOR_PROVIDER_URL ?? 'http://127.0.0.1:8899')
if (!['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)) throw new Error('Tests require local RPC')
const rpc = createSolanaRpc(endpoint.href)
const balance = async owner => (await rpc.getBalance(owner, {commitment: 'finalized'}).send()).value
const registryRpc = async (method, [account, config]) => {
  assert.equal(method, 'getAccountInfo')
  return rpc.getAccountInfo(account, config).send()
}
const lamports = 5_000_000n
const terms = freelancer => ({
  reference: freelancer,
  invoiceHash: createHash('sha256').update('Signed invoice payload').digest(),
  lamports,
  fiatMinor: 494n,
  currency: 'USD',
  price: 574n,
  scale: 1,
  observedAt: 1797099700n,
})
const failsWith = (signature, error) => assert.rejects(signature, failure => {
  assert.deepEqual(failure.transactionError, {InstructionError: [0n, error]})
  return true
})

test('Anchor registry creates a unique invoice and atomically pays only from its specified client', {timeout: 180_000}, async t => {
  const bank = await loadSigner(process.env.ANCHOR_WALLET)
  const [freelancer, client, stranger, reference] = await Promise.all(
    Array.from({length: 4}, () => generateKeyPairSigner()),
  )
  await send(rpc, bank, [
    transferInstruction(bank, freelancer.address, 20_000_000n),
    transferInstruction(bank, client.address, 1_000_000n),
    transferInstruction(bank, stranger.address, 10_000_000n),
  ])
  const args = terms(reference.address)
  const [pda] = await invoicePda(freelancer.address, args.reference)
  const lookup = {payTo: freelancer.address, reference: args.reference, amount: lamports, invoiceHash: args.invoiceHash.toString('hex')}
  const read = (overrides = {}) => readInvoiceRegistry(registryRpc, {...lookup, ...overrides})
  assert.equal(await read(), null)
  const submit = (instruction, options) => send(rpc, bank, [instruction], options)
  const create = (payer, overrides = {}) => createInvoiceInstruction(freelancer, payer, {...args, ...overrides})
  const reject = async (instruction, error) => failsWith(submit(await instruction, {skipPreflight: true}), error)
  await reject(create(freelancer.address), {Custom: 6000n})
  await reject(create(client.address, {lamports: 0n}), {Custom: 6001n})
  await reject(create(client.address, {scale: 19}), {Custom: 6002n})
  assert.equal(await read(), null)

  const createIx = await create(client.address)
  const createTx = await submit(createIx)
  assert.deepEqual(await read(), {state: 'open', address: pda})
  const {value} = await rpc.getAccountInfo(pda, {encoding: 'base64', commitment: 'finalized'}).send()
  const bytes = Buffer.from(value.data[0], 'base64')
  assert.equal(getAddressDecoder().decode(bytes.subarray(40, 72)), client.address)
  assert.equal(bytes.readBigUInt64LE(144), args.fiatMinor)
  assert.equal(bytes.subarray(152, 155).toString('ascii'), args.currency)
  assert.equal(bytes.readBigUInt64LE(155), args.price)
  assert.equal(bytes.readBigInt64LE(172), args.observedAt)
  await reject(createIx, {Custom: 0n})
  assert.equal(await read({amount: lamports + 1n}), null)
  assert.equal(await read({invoiceHash: 'ab'.repeat(32)}), null)

  const pay = payInvoiceInstruction(client, freelancer.address, pda)
  const before = await balance(freelancer.address)
  await reject(payInvoiceInstruction(stranger, freelancer.address, pda), {Custom: 2001n})
  await reject(payInvoiceInstruction(client, stranger.address, pda), {Custom: 2006n})
  await reject(pay, {Custom: 1n})
  assert.deepEqual(await read(), {state: 'open', address: pda})
  assert.equal(await balance(freelancer.address), before)

  await submit(transferInstruction(bank, client.address, lamports))
  const clientBefore = await balance(client.address)
  const payTx = await submit(pay)
  assert.equal(await balance(client.address), clientBefore - lamports)
  assert.equal(await balance(freelancer.address), before + lamports)
  assert.deepEqual(await read(), {state: 'paid', address: pda})
  await reject(pay, {Custom: 6004n})
  assert.equal(await balance(freelancer.address), before + lamports)
  t.diagnostic(`Invoice PDA: ${pda}\ncreate_invoice: ${createTx}\npay_invoice: ${payTx}`)
})

test('cloned mainnet SOL wallet can be the client and cannot be impersonated', {
  skip: !process.env.SHIFTPROOF_CLONED_CLIENT,
  timeout: 90_000,
}, async t => {
  const client = address(process.env.SHIFTPROOF_CLONED_CLIENT)
  const {value} = await rpc.getAccountInfo(client, {encoding: 'base64', commitment: 'finalized'}).send()
  assert.equal(value.owner, SYSTEM_PROGRAM)
  assert.equal(value.data[0], '')
  assert.ok(value.lamports > 0n)
  const bank = await loadSigner(process.env.ANCHOR_WALLET)
  const freelancer = await generateKeyPairSigner()
  await send(rpc, bank, [transferInstruction(bank, freelancer.address, 20_000_000n)])
  const args = terms(bank.address)
  const [pda] = await invoicePda(freelancer.address, args.reference)
  const createTx = await send(rpc, bank, [await createInvoiceInstruction(freelancer, client, args)])
  await failsWith(send(rpc, bank, [payInvoiceInstruction(bank, freelancer.address, pda)], {
    skipPreflight: true,
  }), {Custom: 2001n})
  assert.equal(await balance(client), value.lamports)
  t.diagnostic(`Cloned SOL client: ${client}\nInvoice PDA: ${pda}\ncreate_invoice: ${createTx}`)
})
