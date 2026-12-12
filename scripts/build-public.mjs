// Copies the public files into dist/ for static hosts. Never copies .env, keystores or source.
import {mkdir, copyFile, rm} from 'node:fs/promises'
import {existsSync} from 'node:fs'

await rm('dist', {recursive: true, force: true})
await mkdir('dist/.well-known', {recursive: true})
await copyFile('verify.html', 'dist/index.html')
await copyFile('favicon.ico', 'dist/favicon.ico')
if (existsSync('assetlinks.json')) await copyFile('assetlinks.json', 'dist/.well-known/assetlinks.json')
else console.warn('assetlinks.json missing: the wallet cannot verify the app identity until it is added')
