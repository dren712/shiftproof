import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,sign,createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

const source=readFileSync(new URL('verify.html',import.meta.url),'utf8').split('<script>')[1].split('</script>')[0]
const fields={input:{files:[]},output:{},button:{},textarea:{value:'',focus(){}},'#sample':{},'#mode':{}}
const document={querySelector:k=>fields[k],querySelectorAll:()=>[fields.input,fields.textarea]}
vm.runInNewContext(source,{document,crypto:globalThis.crypto,TextEncoder,Uint8Array})
function base58(bytes){
  let number=BigInt('0x'+bytes.toString('hex')), encoded=''
  while(number>0n){
    encoded='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Number(number%58n)]+encoded
    number/=58n
  }
  return '1'.repeat(bytes.findIndex(b=>b!==0))+encoded
}
test('sample has a valid signature and late verification does not overwrite edits',async()=>{
  await fields.button.onclick()
  assert.match(fields.output.textContent,/Paste the invoice/)
  await fields['#sample'].onclick()
  assert.match(fields.output.textContent,/Valid wallet signature/)
  const pending=fields.button.onclick()
  fields.textarea.value=''
  fields.textarea.oninput()
  await pending
  assert.equal(fields.output.textContent,'')
  assert.equal(fields.button.disabled,false)
})
test('Ed25519 invoice, wrong image and modified text',async()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const address=base58(publicKey.export({type:'spki',format:'der'}).subarray(-32))
  const hash=createHash('sha256').update('example').digest('hex')
  const text=`Shiftproof v1\nJob: Camera\nDue at close: 0.250000000 SOL\nPhoto SHA256: ${hash}\nWallet: ${address}`
  fields.textarea.value=text+'\nSignature: '+base58(sign(null,Buffer.from(text),privateKey))
  fields.input.files=[new Blob(['example'])]
  await fields.button.onclick()
  assert.match(fields.output.textContent,/Valid wallet signature. Photo matches/)
  fields.input.files=[new Blob(['other'])]
  await fields.button.onclick()
  assert.match(fields.output.textContent,/Photo mismatch/)
  fields.textarea.value=fields.textarea.value.replace('0.250','0.350')
  await fields.button.onclick()
  assert.match(fields.output.textContent,/Signature mismatch/)
})
test('server publishes Digital Asset Links only for a configured release certificate',async()=>{
  const {spawn}=await import('node:child_process')
  const cert=Array(32).fill('ab').join(':')
  async function get(env,port){
    const child=spawn(process.execPath,['server.mjs'],{cwd:new URL('.',import.meta.url),env:{...process.env,...env,PORT:port}})
    try{
      for(let i=0;;i++){
        try{return await fetch(`http://127.0.0.1:${port}/.well-known/assetlinks.json`)}
        catch(e){if(i>50)throw e;await new Promise(r=>setTimeout(r,100))}
      }
    }finally{child.kill()}
  }
  const on=await get({ANDROID_CERT_SHA256:cert},'18791')
  assert.equal(on.headers.get('content-type'),'application/json')
  assert.deepEqual((await on.json())[0].target,{namespace:'android_app',package_name:'com.shiftproof',sha256_cert_fingerprints:[cert.toUpperCase()]})
  assert.equal((await get({ANDROID_CERT_SHA256:''},'18792')).status,404)
})
