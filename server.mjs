import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {createRates} from './rates.mjs'
import {assetLinksForCertificate} from './assetlinks.mjs'
import {checkPayment} from './payment.mjs'
import {checkGenesis} from './genesis.mjs'

const rates = createRates({
  key: process.env.COINGECKO_API_KEY,
  demoKey: process.env.COINGECKO_DEMO_KEY,
})
const assetLinks = assetLinksForCertificate(process.env.ANDROID_CERT_SHA256)
const file = name => readFile(new URL(name, import.meta.url)).catch(() => null)
const files = {
  '/': ['text/html; charset=utf-8', await file('verify.html')],
  '/verifier.css': ['text/css; charset=utf-8', await file('verifier.css')],
  '/inter-latin.woff2': ['font/woff2', await file('inter-latin.woff2')],
  '/INTER-OFL.txt': ['text/plain; charset=utf-8', await file('INTER-OFL.txt')],
  '/favicon.ico': ['image/x-icon', await file('favicon.ico')],
  '/og-image.png': ['image/png', await file('og-image.png')],
  ...Object.fromEntries(await Promise.all([
    ['mark.svg', 'image/svg+xml'], ['display.woff2', 'font/woff2'],
    ['coingecko-symbol.svg', 'image/svg+xml'], ['solana-logomark.svg', 'image/svg+xml'],
    ['og.png', 'image/png'], ['icon-180.png', 'image/png'],
  ].map(async ([name, type]) => [`/brand/${name}`, [type, await file(`public/brand/${name}`)]]))),
  '/verify.mjs': ['text/javascript; charset=utf-8', await file('verify.mjs')],
  '/vendor/noble-ed25519-3.3.0/index.js': [
    'text/javascript; charset=utf-8',
    await file('vendor/noble-ed25519-3.3.0/index.js'),
  ],
  '/sample-receipt.txt': ['text/plain; charset=utf-8', await file('sample-receipt.txt')],
}
export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
  const path = req.url.split('?')[0]
  if (path === '/healthz') return res.writeHead(200, {'cache-control': 'no-store'}).end('ok')
  if (path === '/genesis') {
    const {status, body} = await checkGenesis(new URL(req.url, 'http://localhost').searchParams.get('wallet'), {rpcUrl: process.env.SOLANA_RPC_URL})
    return res.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store'}).end(JSON.stringify(body))
  }
  if (path === '/payment') {
    let response
    try {
      response = await checkPayment(
        Object.fromEntries(new URL(req.url, 'http://localhost').searchParams),
        {mainnetRpcUrl: process.env.SOLANA_RPC_URL},
      )
    } catch {
      response = {status: 503, body: {error: 'payment check unavailable'}}
    }
    const body = typeof response.body === 'string' ? response.body : JSON.stringify(response.body)
    const contentType = typeof response.body === 'string' ? 'text/plain; charset=utf-8' : 'application/json'
    return res.writeHead(response.status, {
      'content-type': contentType,
      'cache-control': 'no-store',
    }).end(body)
  }
  if (path === '/.well-known/assetlinks.json') {
    if (!assetLinks) return res.writeHead(404).end()
    return res.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-store'}).end(assetLinks)
  }
  const [type, body] = files[path] ?? []
  if (body) {
    const headers = {
      'Content-Type': type,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    }
    if (path === '/') headers['Content-Security-Policy'] =
      "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'"
    return res.writeHead(200, headers).end(body)
  }
  if (path !== '/rates') return res.writeHead(404).end()
  let json
  try { json = await rates() } catch { return res.writeHead(503).end('No current rate') }
  res.writeHead(200, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  }).end(json)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createServer(handler).listen(process.env.PORT || 8787)
}
