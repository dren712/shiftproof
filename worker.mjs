// Cloudflare Workers entry. Static files are served from dist/ by the assets binding.
import {createRates} from './rates.mjs'
import {assetLinksForCertificate} from './assetlinks.mjs'

let rates
export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, {status: 405})
    const {pathname} = new URL(request.url)
    if (pathname === '/healthz') return new Response('ok', {headers: {'cache-control': 'no-store'}})
    if (pathname === '/.well-known/assetlinks.json') {
      const assetLinks = assetLinksForCertificate(env.ANDROID_CERT_SHA256)
      return assetLinks
        ? new Response(assetLinks, {headers: {'content-type': 'application/json'}})
        : new Response(null, {status: 404})
    }
    if (pathname !== '/rates') return new Response(null, {status: 404})
    rates ??= createRates({key: env.COINGECKO_API_KEY, plan: env.COINGECKO_API_PLAN})
    try {
      return new Response(await rates(), {headers: {'content-type': 'application/json', 'cache-control': 'no-store'}})
    } catch { return new Response('No current rate', {status: 503}) }
  },
}
