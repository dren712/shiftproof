// Usage: node scripts/assetlinks.mjs <SHA-256 fingerprint of the release certificate, AA:BB:...>
import {writeFile} from 'node:fs/promises'

const fingerprint = (process.argv[2] ?? '').toUpperCase()
if (!/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(fingerprint)) {
  console.error('Pass the SHA-256 certificate fingerprint as 32 colon-separated hex bytes')
  process.exit(1)
}
await writeFile('assetlinks.json', JSON.stringify([{
  relation: ['delegate_permission/common.handle_all_urls'],
  target: {namespace: 'android_app', package_name: 'com.shiftproof', sha256_cert_fingerprints: [fingerprint]},
}], null, 2) + '\n')
console.log('Wrote assetlinks.json for com.shiftproof')
