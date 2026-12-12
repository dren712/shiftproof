import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'

const key=process.env.COINGECKO_API_KEY
const url=`https://${key?'pro-api':'api'}.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=inr,usd,eur,gbp&include_last_updated_at=true`
const page=await readFile(new URL('verify.html',import.meta.url))
let cached,expires=0,pending
async function update(){
  const r=await fetch(url,{headers:key?{'x-cg-pro-api-key':key}:{},signal:AbortSignal.timeout(9000),redirect:'error'})
  if(!r.ok) throw Error('Rates unavailable')
  const {solana}=await r.json()
  if(!['usd','inr','eur','gbp','last_updated_at'].every(k=>Number.isFinite(solana[k])&&solana[k]>0)||
    solana.last_updated_at*1000>Date.now()+30000 || Date.now()-solana.last_updated_at*1000>300000)throw Error('Invalid mark')
  cached=JSON.stringify(solana)
  expires=Math.min(Date.now()+30000,solana.last_updated_at*1000+300000)
}
createServer(async(req,res)=>{
  if(req.method!=='GET')return res.writeHead(405).end()
  if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page)
  if(req.url!=='/rates')return res.writeHead(404).end()
  try{
    if(Date.now()>expires)await (pending??=update().finally(()=>{pending=null}))
    res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'}).end(cached)
  }catch{res.writeHead(503).end('No current rate')}
}).listen(process.env.PORT||8787)
