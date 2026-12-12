import {writeFile} from 'node:fs/promises'
import {assetLinksForCertificate} from '../assetlinks.mjs'

let assetLinks
try {
  assetLinks = assetLinksForCertificate(process.argv[2])
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
if (!assetLinks) {
  console.error('Pass the SHA-256 certificate fingerprint as 32 colon-separated hex bytes')
  process.exit(1)
}
await writeFile('assetlinks.json', assetLinks)
console.log('Wrote assetlinks.json for com.shiftproof')
