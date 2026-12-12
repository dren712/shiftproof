import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRates} from './rates.mjs'

const mark = age => ({solana: {usd: 1, inr: 2, eur: 3, gbp: 4, last_updated_at: Math.floor(Date.now() / 1000) - age}})
function stub(t, body, seen = []) {
  t.mock.method(globalThis, 'fetch', async (url, init) => { seen.push({url, headers: init.headers}); return Response.json(body) })
  return seen
}
test('keyless, Demo and Pro keys use the matching CoinGecko host and header', async t => {
  const seen = stub(t, mark(5))
  await createRates()()
  await createRates({key: 'k', plan: 'demo'})()
  await createRates({key: 'k'})()
  assert.match(seen[0].url, /^https:\/\/api\.coingecko\.com/); assert.deepEqual(seen[0].headers, {'user-agent': 'shiftproof-rates/1.0'})
  assert.match(seen[1].url, /^https:\/\/api\.coingecko\.com/); assert.equal(seen[1].headers['x-cg-demo-api-key'], 'k')
  assert.match(seen[2].url, /^https:\/\/pro-api\.coingecko\.com/); assert.equal(seen[2].headers['x-cg-pro-api-key'], 'k')
})
test('concurrent calls share one upstream request and the result is cached', async t => {
  const seen = stub(t, mark(5)), rates = createRates()
  await Promise.all([rates(), rates(), rates()])
  await rates()
  assert.equal(seen.length, 1)
})
test('a stale mark is refused, not served', async t => {
  stub(t, mark(301))
  await assert.rejects(createRates()(), /Invalid mark/)
})
