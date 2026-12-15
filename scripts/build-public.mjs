// Copies the public files into dist/ for static hosts. Never copies .env, keystores or source.
import {mkdir, copyFile, cp, rm, writeFile} from 'node:fs/promises'
import {assetLinksForCertificate} from '../assetlinks.mjs'

await rm('dist', {recursive: true, force: true})
await mkdir('dist/.well-known', {recursive: true})
await mkdir('dist/vendor/noble-ed25519-3.3.0', {recursive: true})
await copyFile('verify.html', 'dist/index.html')
await copyFile('verify.mjs', 'dist/verify.mjs')
await copyFile('verifier.css', 'dist/verifier.css')
await copyFile('inter-latin.woff2', 'dist/inter-latin.woff2')
await copyFile('INTER-OFL.txt', 'dist/INTER-OFL.txt')
await copyFile('favicon.ico', 'dist/favicon.ico')
await copyFile('og-image.png', 'dist/og-image.png')
await cp('public/brand', 'dist/brand', {recursive: true})
await copyFile('sample-receipt.txt', 'dist/sample-receipt.txt')
await copyFile('vendor/noble-ed25519-3.3.0/index.js', 'dist/vendor/noble-ed25519-3.3.0/index.js')
await copyFile('vendor/noble-ed25519-3.3.0/package.json', 'dist/vendor/noble-ed25519-3.3.0/package.json')
await copyFile('vendor/noble-ed25519-3.3.0/LICENSE', 'dist/vendor/noble-ed25519-3.3.0/LICENSE')
await writeFile('dist/_headers', `/*
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
`)
const assetLinks = assetLinksForCertificate(process.env.ANDROID_CERT_SHA256)
if (assetLinks) await writeFile('dist/.well-known/assetlinks.json', assetLinks)
else console.warn('ANDROID_CERT_SHA256 missing: the wallet cannot verify the app identity until it is configured')
