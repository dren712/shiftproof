import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRates} from './rates.mjs'
import {checkPayment} from './payment.mjs'
import worker from './worker.mjs'

const mark = (age, now = Date.now()) => ({
  solana: {
    usd: 57.5,
    eur: 53,
    gbp: 45,
    inr: 4800,
    ngn: 85000,
    php: 3300,
    vnd: 1400000,
    aed: 210,
    last_updated_at: Math.floor(now / 1000) - age,
    ignored: '<script>',
  },
})

function base58(bytes) {
  let value = 0n
  for (const byte of bytes) value = value * 256n + BigInt(byte)
  let encoded = ''
  while (value > 0n) {
    encoded = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Number(value % 58n)] + encoded
    value /= 58n
  }
  let zeroes = 0
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++
  return '1'.repeat(zeroes) + encoded
}

const key = byte => base58(new Uint8Array(32).fill(byte))
const signature = byte => base58(new Uint8Array(64).fill(byte))
const paymentParams = (referenceByte, lamports = '100') => ({
  reference: key(referenceByte),
  payTo: key(referenceByte + 1),
  lamports,
  cluster: 'devnet',
})

function signatureEntry(value) {
  return {signature: value, err: null, slot: 123}
}

function transferTransaction(reference, payTo, amount, {program = 'system', err = null} = {}) {
  const instructions = program === 'system'
    ? [{program: 'system', parsed: {type: 'transfer', info: {source: key(90), destination: payTo, lamports: amount}}}]
    : [{program: 'spl-token', parsed: {type: 'transfer', info: {destination: payTo, amount}}}]
  return {
    slot: 123,
    blockTime: 1700000000,
    transaction: {message: {accountKeys: [reference, payTo], instructions}},
    meta: {err, preBalances: [0, 10], postBalances: [0, program === 'system' ? 10 + Number(amount) : 10], innerInstructions: []},
  }
}

function paymentFetch({finalized = [], confirmed = finalized, transactions = {}, seen = []} = {}) {
  return async (url, init) => {
    const request = JSON.parse(init.body)
    seen.push({url, request})
    if (request.method === 'getSignaturesForAddress') {
      return Response.json({result: request.params[1].commitment === 'finalized' ? finalized : confirmed})
    }
    if (request.method === 'getTransaction') {
      return Response.json({result: transactions[request.params[0]] ?? null})
    }
    throw new Error(`Unexpected RPC method ${request.method}`)
  }
}

test('keyless, Demo and Pro rates use the right host and key header', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({url, headers: init.headers})
    return Response.json(mark(5))
  }
  await createRates({fetchImpl})()
  await createRates({demoKey: 'demo', fetchImpl})()
  await createRates({key: 'pro', fetchImpl})()
  assert.match(seen[0].url, /^https:\/\/api\.coingecko\.com/)
  assert.equal(seen[0].headers['user-agent'], 'shiftproof-rates/1.0')
  assert.equal(seen[0].headers['x-cg-demo-api-key'], undefined)
  assert.match(seen[1].url, /^https:\/\/api\.coingecko\.com/)
  assert.equal(seen[1].headers['x-cg-demo-api-key'], 'demo')
  assert.match(seen[2].url, /^https:\/\/pro-api\.coingecko\.com/)
  assert.equal(seen[2].headers['x-cg-pro-api-key'], 'pro')
})

test('rates coalesce concurrent requests, cache success, and expose only known fields', async () => {
  let calls = 0
  const rates = createRates({fetchImpl: async () => {
    calls++
    return Response.json(mark(5))
  }})
  const results = await Promise.all([rates(), rates(), rates(), rates()])
  assert.equal(calls, 1)
  assert.ok(results.every(value => value === results[0]))
  const body = JSON.parse(results[0])
  assert.deepEqual(Object.keys(body), ['usd', 'eur', 'gbp', 'inr', 'ngn', 'php', 'vnd', 'aed', 'last_updated_at'])
})

test('stale marks survive a 429 for at most 300 seconds with backoff', async () => {
  let now = 2000000000000
  let calls = 0
  const rates = createRates({
    now: () => now,
    fetchImpl: async () => {
      calls++
      return calls === 1
        ? Response.json(mark(10, now))
        : new Response('', {status: 429})
    },
  })
  const good = await rates()
  now += 30000
  assert.equal(await rates(), good)
  now += 4999
  assert.equal(await rates(), good)
  assert.equal(calls, 2)
  now += 270001
  await assert.rejects(rates(), /Rates unavailable/)
  assert.equal(calls, 3)
})

test('rate failures are cached for five seconds and stale or implausible marks are refused', async () => {
  let now = 2000000000000
  let calls = 0
  const rates = createRates({
    now: () => now,
    fetchImpl: async () => {
      calls++
      return new Response('', {status: 429})
    },
  })
  await assert.rejects(rates(), /Rates unavailable/)
  now += 4999
  await assert.rejects(rates(), /Rates unavailable/)
  assert.equal(calls, 1)
  now += 1
  await assert.rejects(rates(), /Rates unavailable/)
  assert.equal(calls, 2)
  const stale = createRates({fetchImpl: async () => Response.json(mark(301))})
  await assert.rejects(stale(), /Invalid mark/)
  const implausible = createRates({
    fetchImpl: async () => Response.json({solana: {...mark(5).solana, usd: 0.0000001}}),
  })
  await assert.rejects(implausible(), /Invalid mark/)
})

test('success cache has a five-second floor without extending the 300-second mark age', async () => {
  let now = 2000000000000
  let calls = 0
  const rates = createRates({
    now: () => now,
    ttl: 1000,
    fetchImpl: async () => {
      calls++
      return Response.json(mark(5, now))
    },
  })
  const first = await rates()
  now += 4999
  assert.equal(await rates(), first)
  assert.equal(calls, 1)
  now += 1
  await rates()
  assert.equal(calls, 2)
})

test('429 retry backoff grows exponentially and caps without repeated upstream calls', async () => {
  let now = 2000000000000
  let calls = 0
  const rates = createRates({
    now: () => now,
    fetchImpl: async () => {
      calls++
      return new Response('', {status: 429})
    },
  })
  const retryWindows = [5000, 10000, 20000]
  for (let index = 0; index < retryWindows.length; index++) {
    await assert.rejects(rates(), /Rates unavailable/)
    now += retryWindows[index] - 1
    await assert.rejects(rates(), /Rates unavailable/)
    assert.equal(calls, index + 1)
    now += 1
  }
  await assert.rejects(rates(), /Rates unavailable/)
  assert.equal(calls, 4)
  now += 29999
  await assert.rejects(rates(), /Rates unavailable/)
  assert.equal(calls, 4)
})

test('each currency has plausible server-side SOL-price bounds', async () => {
  const bounds = {
    usd: [1, 10000],
    eur: [1, 10000],
    gbp: [1, 10000],
    inr: [100, 1000000],
    ngn: [1000, 20000000],
    php: [100, 200000],
    vnd: [20000, 300000000],
    aed: [5, 100000],
  }
  for (const [currency, [minimum, maximum]] of Object.entries(bounds)) {
    for (const price of [minimum / 2, maximum * 2]) {
      const invalid = createRates({
        fetchImpl: async () => Response.json({
          solana: {...mark(5).solana, [currency]: price},
        }),
      })
      await assert.rejects(invalid(), /Invalid mark/, `${currency} ${price}`)
    }
  }
})

test('payment inputs require 32-byte base58 keys and positive integer lamports', async () => {
  const invalid = [
    {...paymentParams(10), reference: '1'.repeat(31)},
    {...paymentParams(10), payTo: '0'.repeat(32)},
    {...paymentParams(10), lamports: '1.5'},
    {...paymentParams(10), lamports: '0'},
    {...paymentParams(10), lamports: '18446744073709551616'},
    {...paymentParams(10), cluster: 'mainnet-beta'},
  ]
  for (const params of invalid) {
    const response = await checkPayment(params, {fetchImpl: () => { throw Error('must not fetch') }})
    assert.equal(response.status, 400)
    assert.deepEqual(response.body, {state: 'refused', reason: 'bad input'})
  }
})

test('mainnet payment checks refuse without an RPC URL', async () => {
  const response = await checkPayment({...paymentParams(11), cluster: 'mainnet'}, {
    fetchImpl: () => { throw Error('must not fetch') },
  })
  assert.equal(response.status, 503)
  assert.equal(response.body, 'mainnet check unavailable')
})

test('mainnet payment checks use only the configured RPC URL', async () => {
  const seen = []
  const response = await checkPayment({...paymentParams(25), cluster: 'mainnet'}, {
    mainnetRpcUrl: 'https://rpc.example.invalid',
    fetchImpl: paymentFetch({seen}),
  })
  assert.deepEqual(response.body, {state: 'none'})
  assert.equal(seen[0].url, 'https://rpc.example.invalid')
})

test('Worker payment route returns the missing-mainnet-RPC refusal', async () => {
  const response = await worker.fetch(
    new Request(`https://shiftproof.example/payment?reference=${key(26)}&payTo=${key(27)}&lamports=100&cluster=mainnet`),
    {},
  )
  assert.equal(response.status, 503)
  assert.equal(await response.text(), 'mainnet check unavailable')
})

test('Node /payment route returns the missing-mainnet-RPC refusal', async t => {
  const {spawn} = await import('node:child_process')
  const port = '18794'
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('.', import.meta.url),
    env: {...process.env, PORT: port, SOLANA_RPC_URL: ''},
    stdio: 'ignore',
  })
  t.after(() => child.kill())
  let response
  for (let attempt = 0; ; attempt++) {
    try {
      response = await fetch(
        `http://127.0.0.1:${port}/payment?reference=${key(28)}&payTo=${key(29)}&lamports=100&cluster=mainnet`,
      )
      break
    } catch (error) {
      if (attempt >= 50) throw error
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  assert.equal(response.status, 503)
  assert.equal(await response.text(), 'mainnet check unavailable')
})

test('finalized native SOL transfer is paid and cached for ten minutes', async () => {
  const params = paymentParams(12)
  const txSignature = signature(13)
  const seen = []
  const fetchImpl = paymentFetch({
    finalized: [signatureEntry(txSignature)],
    transactions: {[txSignature]: transferTransaction(params.reference, params.payTo, '120')},
    seen,
  })
  const paid = await checkPayment(params, {fetchImpl, now: () => 1000})
  assert.equal(paid.status, 200)
  assert.deepEqual(paid.body, {
    state: 'paid',
    signature: txSignature,
    lamports: '120',
    slot: 123,
    blockTime: 1700000000,
  })
  assert.equal(seen[0].url, 'https://api.devnet.solana.com')
  assert.equal(seen[1].request.params[1].commitment, 'finalized')
  assert.equal(seen[1].request.params[1].maxSupportedTransactionVersion, 0)
  const cached = await checkPayment(params, {fetchImpl: () => { throw Error('cache miss') }, now: () => 600999})
  assert.deepEqual(cached, paid)
  const expired = await checkPayment(params, {
    fetchImpl: paymentFetch(),
    now: () => 601001,
  })
  assert.deepEqual(expired.body, {state: 'none'})
})

test('partial finalized SOL payment is short and reports the missing lamports', async () => {
  const params = paymentParams(14)
  const txSignature = signature(15)
  const response = await checkPayment(params, {
    fetchImpl: paymentFetch({
      finalized: [signatureEntry(txSignature)],
      transactions: {[txSignature]: transferTransaction(params.reference, params.payTo, '30')},
    }),
  })
  assert.deepEqual(response.body, {state: 'short', received: '30', missing: '70'})
})

test('a confirmed but not finalized reference is pending', async () => {
  const params = paymentParams(16)
  const response = await checkPayment(params, {
    fetchImpl: paymentFetch({confirmed: [signatureEntry(signature(17))]}),
  })
  assert.deepEqual(response.body, {state: 'pending'})
})

test('no reference transaction is none', async () => {
  const response = await checkPayment(paymentParams(18), {fetchImpl: paymentFetch()})
  assert.deepEqual(response.body, {state: 'none'})
})

test('failed transactions are refused', async () => {
  const params = paymentParams(19)
  const txSignature = signature(20)
  const response = await checkPayment(params, {
    fetchImpl: paymentFetch({
      finalized: [signatureEntry(txSignature)],
      transactions: {[txSignature]: transferTransaction(params.reference, params.payTo, '100', {
        err: {InstructionError: [0, 'InsufficientFunds']},
      })},
    }),
  })
  assert.deepEqual(response.body, {state: 'refused', reason: 'failed transaction'})
})

test('failed signatures are refused even if the finalized transaction is unavailable', async () => {
  const params = paymentParams(23)
  const txSignature = signature(24)
  const response = await checkPayment(params, {
    fetchImpl: paymentFetch({
      finalized: [{signature: txSignature, err: {InstructionError: [0, 'Failed']}}],
    }),
  })
  assert.deepEqual(response.body, {state: 'refused', reason: 'failed transaction'})
})

test('SPL-token transfers are refused instead of treated as SOL', async () => {
  const params = paymentParams(21)
  const txSignature = signature(22)
  const response = await checkPayment(params, {
    fetchImpl: paymentFetch({
      finalized: [signatureEntry(txSignature)],
      transactions: {[txSignature]: transferTransaction(params.reference, params.payTo, '100', {program: 'spl-token'})},
    }),
  })
  assert.deepEqual(response.body, {state: 'refused', reason: 'SPL token transfer is not SOL'})
})
