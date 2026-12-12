// Shared by server.mjs (Node) and worker.mjs (Cloudflare Workers). No Node-only APIs here.
const MAX_AGE = 300000
const AHEAD = 30000
const TTL = 30000
const FAILURE_TTL = 5000
const RETRY_MAX = 30000
const CURRENCIES = ['usd', 'eur', 'gbp', 'inr', 'ngn', 'php', 'vnd', 'aed']
const PRICE_BOUNDS = {
  usd: [1, 10000],
  eur: [1, 10000],
  gbp: [1, 10000],
  inr: [100, 1000000],
  ngn: [1000, 20000000],
  php: [100, 200000],
  vnd: [20000, 300000000],
  aed: [5, 100000],
}

export function createRates({key, demoKey, plan, fetchImpl = fetch, now = Date.now, ttl = TTL} = {}) {
  const proKey = key && plan !== 'demo' ? key : null
  const selectedDemoKey = demoKey || (plan === 'demo' ? key : null)
  const pro = Boolean(proKey)
  const apiKey = proKey || selectedDemoKey
  const url = `https://${pro ? 'pro-api' : 'api'}.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=${CURRENCIES.join(',')}&include_last_updated_at=true`
  const headers = {
    'user-agent': 'shiftproof-rates/1.0',
    ...(apiKey ? {[pro ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: apiKey} : {}),
  }
  let cached
  let markedAt = 0
  let expires = 0
  let retryAt = 0
  let retryDelay = FAILURE_TTL
  let pending

  const isFresh = () => cached !== undefined && now() - markedAt <= MAX_AGE && now() - markedAt >= -AHEAD

  async function update() {
    try {
      const response = await fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(9000),
        redirect: 'manual',
      })
      if (!response.ok) throw Error('Rates unavailable')
      const {solana} = await response.json()
      if (!solana || !CURRENCIES.every(currency =>
        Number.isFinite(solana[currency]) &&
        solana[currency] >= PRICE_BOUNDS[currency][0] &&
        solana[currency] <= PRICE_BOUNDS[currency][1]) ||
        !Number.isFinite(solana.last_updated_at) || solana.last_updated_at <= 0 ||
        solana.last_updated_at * 1000 > now() + AHEAD ||
        now() - solana.last_updated_at * 1000 > MAX_AGE) throw Error('Invalid mark')
      cached = JSON.stringify({
        ...Object.fromEntries(CURRENCIES.map(currency => [currency, solana[currency]])),
        last_updated_at: solana.last_updated_at,
      })
      markedAt = solana.last_updated_at * 1000
      expires = Math.min(now() + Math.max(FAILURE_TTL, ttl), markedAt + MAX_AGE)
      retryAt = 0
      retryDelay = FAILURE_TTL
      return cached
    } catch (error) {
      retryAt = now() + retryDelay
      retryDelay = Math.min(retryDelay * 2, RETRY_MAX)
      if (isFresh()) return cached
      throw error
    }
  }

  return async () => {
    if (cached !== undefined && now() < expires) return cached
    if (now() < retryAt) {
      if (isFresh()) return cached
      throw Error('Rates unavailable')
    }
    return await (pending ??= update().finally(() => { pending = null }))
  }
}
