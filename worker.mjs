// Cloudflare Workers entry. Static files are served from dist/ by the assets binding.
import {createRates} from './rates.mjs'
import {assetLinksForCertificate} from './assetlinks.mjs'
import {checkPayment} from './payment.mjs'
import {checkGenesis} from './genesis.mjs'

let rates
export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, {status: 405})
    const {pathname} = new URL(request.url)
    if (pathname === '/healthz') return new Response('ok', {headers: {'cache-control': 'no-store'}})
    if (pathname === '/genesis') {
      const {status, body} = await checkGenesis(new URL(request.url).searchParams.get('wallet'), {rpcUrl: env.SOLANA_RPC_URL})
      return Response.json(body, {status, headers: {'cache-control': 'no-store'}})
    }
    if (pathname === '/.well-known/assetlinks.json') {
      const assetLinks = assetLinksForCertificate(env.ANDROID_CERT_SHA256)
      return assetLinks
        ? new Response(assetLinks, {headers: {'content-type': 'application/json', 'cache-control': 'no-store'}})
        : new Response(null, {status: 404})
    }
    if (pathname === '/payment') {
      let response
      try {
        response = await checkPayment(
          Object.fromEntries(new URL(request.url).searchParams),
          {mainnetRpcUrl: env.SOLANA_RPC_URL},
        )
      } catch {
        response = {status: 503, body: {error: 'payment check unavailable'}}
      }
      const body = typeof response.body === 'string' ? response.body : JSON.stringify(response.body)
      const contentType = typeof response.body === 'string' ? 'text/plain; charset=utf-8' : 'application/json'
      return new Response(body, {
        status: response.status,
        headers: {'content-type': contentType, 'cache-control': 'no-store'},
      })
    }
    if (pathname !== '/rates') return new Response(null, {status: 404})
    rates ??= createRates({key: env.COINGECKO_API_KEY, demoKey: env.COINGECKO_DEMO_KEY})
    try {
      return new Response(await rates(), {headers: {'content-type': 'application/json', 'cache-control': 'no-store'}})
    } catch { return new Response('No current rate', {status: 503}) }
  },
}
