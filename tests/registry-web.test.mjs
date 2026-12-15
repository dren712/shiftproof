import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import {getAddressEncoder} from '@solana/kit'
import {invoicePda, REGISTRY_PROGRAM} from '../invoice-registry.mjs'
import {checkPayment} from '../payment.mjs'
import {verifyReceipt} from '../verify.mjs'

test('verified devnet receipts show registry payment only for the exact matching account', async () => {
  const receipt = (await readFile(new URL('../sample-receipt.txt', import.meta.url), 'utf8')).trimEnd()
  const [message] = receipt.split('\nSignature: ')
  const hash = createHash('sha256').update(message).digest()
  const payTo = /^Pay to: (.+)$/m.exec(message)[1]
  const reference = /^Reference: (.+)$/m.exec(message)[1]
  const [pda, bump] = await invoicePda(payTo, reference)
  const encode = getAddressEncoder().encode
  const data = Buffer.alloc(182)
  createHash('sha256').update('account:Invoice').digest().copy(data, 0, 0, 8)
  data.set(encode(payTo), 8)
  data.set(encode(reference), 72)
  data.set(hash, 104)
  data.writeBigUInt64LE(86_062_718n, 136)
  data[181] = bump
  let owner = REGISTRY_PROGRAM
  let transfers = 0
  const fetchImpl = async url => {
    const {searchParams} = new URL(url, 'https://verify.test')
    assert.equal(searchParams.get('invoiceHash'), hash.toString('hex'))
    const result = await checkPayment(Object.fromEntries(searchParams), {
      async fetchImpl(endpoint, init) {
        assert.equal(endpoint, 'https://api.devnet.solana.com')
        const {method, params} = JSON.parse(init.body)
        if (method === 'getAccountInfo') {
          assert.deepEqual(params, [pda, {commitment: 'finalized', encoding: 'base64'}])
          return Response.json({result: {value: {owner, executable: false, data: [data.toString('base64'), 'base64']}}})
        }
        assert.equal(method, 'getSignaturesForAddress')
        transfers++
        return Response.json({result: []})
      },
    })
    return Response.json(result.body, {status: result.status})
  }
  const verify = () => verifyReceipt(receipt, {fetchImpl})
  const open = await verify()
  assert.equal(open.ok, true)
  assert.equal(open.payment.state, 'none')
  assert.match(open.payment.registry, /On-chain invoice registry \(devnet\): OPEN/)
  assert.equal(transfers, 2)
  data[180] = 1
  const paid = await verify()
  assert.equal(paid.payment.state, 'paid')
  assert.match(paid.payment.text, /finalized via the on-chain invoice registry \(devnet\)/)
  assert.equal(paid.payment.registry, `Invoice PDA: ${pda}`)
  assert.equal(transfers, 2)
  data[104] ^= 1
  assert.equal((await verify()).payment.state, 'none')
  data[104] ^= 1
  owner = '11111111111111111111111111111111'
  assert.equal((await verify()).payment.state, 'none')
})
