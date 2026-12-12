// Copies the public files into dist/ for static hosts. Never copies .env, keystores or source.
import {mkdir, copyFile, rm, writeFile} from 'node:fs/promises'
import {assetLinksForCertificate} from '../assetlinks.mjs'

await rm('dist', {recursive: true, force: true})
await mkdir('dist/.well-known', {recursive: true})
await copyFile('verify.html', 'dist/index.html')
await copyFile('favicon.ico', 'dist/favicon.ico')
const assetLinks = assetLinksForCertificate(process.env.ANDROID_CERT_SHA256)
if (assetLinks) await writeFile('dist/.well-known/assetlinks.json', assetLinks)
else console.warn('ANDROID_CERT_SHA256 missing: the wallet cannot verify the app identity until it is configured')
