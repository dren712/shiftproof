import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {createRates} from './rates.mjs'
import {assetLinksForCertificate} from './assetlinks.mjs'

const rates = createRates({key: process.env.COINGECKO_API_KEY, plan: process.env.COINGECKO_API_PLAN})
const assetLinks = assetLinksForCertificate(process.env.ANDROID_CERT_SHA256)
const file = name => readFile(new URL(name, import.meta.url)).catch(() => null)
const files = {
  '/': ['text/html; charset=utf-8', await file('verify.html')],
  '/favicon.ico': ['image/x-icon', await file('favicon.ico')],
}
createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
  const path = req.url.split('?')[0]
  if (path === '/healthz') return res.writeHead(200, {'cache-control': 'no-store'}).end('ok')
  if (path === '/.well-known/assetlinks.json') {
    if (!assetLinks) return res.writeHead(404).end()
    return res.writeHead(200, {'content-type': 'application/json'}).end(assetLinks)
  }
  const [type, body] = files[path] ?? []
  if (body) return res.writeHead(200, {'Content-Type': type}).end(body)
  if (path !== '/rates') return res.writeHead(404).end()
  let json
  try { json = await rates() } catch { return res.writeHead(503).end('No current rate') }
  res.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-store'}).end(json)
}).listen(process.env.PORT || 8787)
