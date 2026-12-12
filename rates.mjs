// Shared by server.mjs (Node) and worker.mjs (Cloudflare Workers). No Node-only APIs here.
const MAX_AGE = 300000, AHEAD = 30000, TTL = 30000

export function createRates({key, plan} = {}) {
  // CoinGecko Demo keys use api.coingecko.com + x-cg-demo-api-key; paid keys use pro-api + x-cg-pro-api-key.
  const pro = key && plan !== 'demo'
  const url = `https://${pro ? 'pro-api' : 'api'}.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=inr,usd,eur,gbp&include_last_updated_at=true`
  // CoinGecko answers 403 without a User-Agent, and Cloudflare Workers send none by default.
  const headers = {'user-agent': 'shiftproof-rates/1.0', ...(key ? {[pro ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: key} : {})}
  let cached, expires = 0, pending
  async function update() {
    const r = await fetch(url, {headers, signal: AbortSignal.timeout(9000), redirect: 'manual'}) // a redirect is refused below: 3xx is not ok
    if (!r.ok) throw Error('Rates unavailable')
    const {solana} = await r.json()
    if (!['usd', 'inr', 'eur', 'gbp', 'last_updated_at'].every(k => Number.isFinite(solana[k]) && solana[k] > 0) ||
      solana.last_updated_at * 1000 > Date.now() + AHEAD || Date.now() - solana.last_updated_at * 1000 > MAX_AGE) throw Error('Invalid mark')
    cached = JSON.stringify(solana)
    expires = Math.min(Date.now() + TTL, solana.last_updated_at * 1000 + MAX_AGE)
  }
  return async () => {
    if (Date.now() > expires) await (pending ??= update().finally(() => { pending = null }))
    return cached
  }
}
