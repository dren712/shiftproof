import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash, generateKeyPairSync, sign, webcrypto} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {
  decodeBase58,
  isSmallOrder,
  readReceiptFragment,
  setupVerifier,
  verifyEd25519,
  verifyReceipt,
} from './verify.mjs'

globalThis.crypto ??= webcrypto

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

function base58(bytes) {
  let number = BigInt(`0x${Buffer.from(bytes).toString('hex') || '0'}`)
  let encoded = ''
  while (number > 0n) {
    encoded = ALPHABET[Number(number % 58n)] + encoded
    number /= 58n
  }
  const zeroes = bytes.findIndex(byte => byte !== 0)
  return '1'.repeat(zeroes === -1 ? bytes.length : zeroes) + encoded
}

function keyPair() {
  const pair = generateKeyPairSync('ed25519')
  return {
    ...pair,
    address: base58(pair.publicKey.export({type: 'spki', format: 'der'}).subarray(-32)),
  }
}

function signedReceipt(message, privateKey) {
  return `${message}\nSignature: ${base58(sign(null, Buffer.from(message), privateKey))}`
}

function times() {
  const start = Date.parse('2026-12-12T18:13:26Z') / 1000
  const end = Date.parse('2026-12-12T18:21:40Z') / 1000
  const startText = new Date(start * 1000).toISOString().replace('.000Z', 'Z')
  const endText = new Date(end * 1000).toISOString().replace('.000Z', 'Z')
  return {start, end, startText, endText}
}

function validV1(pair, overrides = {}) {
  const {startText, endText} = times()
  const hash = overrides.photoHash ?? 'none'
  return [
    'Shiftproof v1',
    `Job: ${overrides.job ?? 'Event photography'}`,
    `Start: ${overrides.start ?? startText}`,
    `End: ${overrides.end ?? endText}`,
    `Hourly: USD ${overrides.hourly ?? '36.00'}`,
    `Total: USD ${overrides.total ?? '4.94'}`,
    'CoinGecko API / SOL in USD',
    `Open: ${overrides.open ?? '57.57'} @ ${overrides.openAt ?? startText}`,
    `Close: ${overrides.close ?? '57.4'} @ ${overrides.closeAt ?? endText}`,
    `Due at close: ${overrides.due ?? '0.086062718'} SOL`,
    `Photo SHA256: ${hash}`,
    'Invoice only. Not a payment.',
    `Wallet: ${pair.address}`,
  ].join('\n')
}

function validV2(pair) {
  const {startText, endText} = times()
  const reference = base58(new Uint8Array(32).fill(5))
  return {
    reference,
    message: [
      'Shiftproof v2',
      'Job: Event photography',
      'Bill to: Northstar Events',
      `Invoice ID: ${reference}`,
      `Start: ${startText}`,
      `End: ${endText}`,
      'Hourly: USD 36.00',
      'Total: USD 4.94',
      `Pay to: ${pair.address}`,
      'Cluster: devnet',
      `Reference: ${reference}`,
      `Rate source: CoinGecko API / SOL in USD; opening ${startText}, closing ${endText}`,
      `Open: 57.57 @ ${startText}`,
      'Due at open: 0.085808581 SOL',
      `Close: 57.4 @ ${endText}`,
      'Due at close: 0.086062718 SOL',
      'Photo SHA256: none',
      'Invoice only. Not a payment.',
      `Wallet: ${pair.address}`,
    ].join('\n'),
  }
}

function mockPayment(state = 'none', responseOptions = {}) {
  const calls = []
  return {
    calls,
    fetchImpl: async (url, requestOptions) => {
      calls.push({url, options: requestOptions})
      const result = typeof state === 'string' ? {state} : state
      return Response.json(result, {status: responseOptions.status ?? 200})
    },
  }
}

function verifierDocument(hash = '') {
  const node = () => ({
    children: [], text: '',
    get textContent() { return this.text + this.children.map(child => child.textContent).join('') },
    set textContent(value) { this.text = value; this.children = [] },
    append(...children) { this.children.push(...children) },
    replaceChildren(...children) { this.text = ''; this.children = children },
  })
  const fields = {
    textarea: {value: '', focus() {}},
    input: {files: [], value: ''},
    '#verify': {},
    '#sample': {},
    output: node(),
    '#mode': {textContent: ''},
    '#payment-explorer': {hidden: true},
  }
  return {
    fields,
    document: {querySelector: selector => fields[selector], createElement: node},
    location: {hash},
  }
}

test('signed v3 requests the agreed SKR amount on mainnet only', async () => {
  const pair = keyPair()
  const message = validV2(pair).message.replace('Shiftproof v2', 'Shiftproof v3').replace('Cluster: devnet', 'Cluster: mainnet')
    .replace('Photo SHA256:', 'Agreed settlement: 12.345678 SKR\nPhoto SHA256:')
  const payment = mockPayment({state: 'paid', atomicAmount: '12345678'})
  const result = await verifyReceipt(signedReceipt(message, pair.privateKey), {fetchImpl: payment.fetchImpl})
  assert.equal(result.payment?.text, 'PAID · 12.345678 SKR finalized.')
  const query = new URL(payment.calls[0].url, 'https://verifier.test').searchParams
  assert.equal(query.get('atomicAmount'), '12345678')
  assert.match(query.get('mint'), /^SKRbvo/)
  assert.equal(query.has('lamports'), false)
  for (const invalid of [message.replace('mainnet', 'devnet'), message.replace('12.345678', '0.000000')]) {
    assert.equal((await verifyReceipt(signedReceipt(invalid, pair.privateKey), {fetchImpl: payment.fetchImpl})).ok, false)
  }
  assert.equal(payment.calls.length, 1)
})

test('v1 invoices remain accepted and v1 verification does not query payment', async () => {
  const pair = keyPair()
  const receipt = signedReceipt(validV1(pair), pair.privateKey)
  const payment = mockPayment()
  const result = await verifyReceipt(receipt, {fetchImpl: payment.fetchImpl})
  assert.equal(result.ok, true)
  assert.equal(result.invoice.version, 1)
  assert.equal(result.invoice.due, '0.086062718')
  assert.equal(result.invoice.lamports, '86062718')
  assert.equal(result.payment, null)
  assert.deepEqual(payment.calls, [])
})

test('v2 schema recomputes total, opening and closing SOL, and exact lamports', async () => {
  const pair = keyPair()
  const invoice = validV2(pair)
  const receipt = signedReceipt(invoice.message, pair.privateKey)
  const payment = mockPayment('paid')
  const result = await verifyReceipt(receipt, {fetchImpl: payment.fetchImpl})
  assert.equal(result.ok, true)
  assert.equal(result.invoice.version, 2)
  assert.equal(result.invoice.total, '4.94')
  assert.equal(result.invoice.due, '0.086062718')
  assert.equal(result.invoice.lamports, '86062718')
  assert.equal(result.invoice.billTo, 'Northstar Events')
  assert.equal(result.payment.state, 'paid')
  assert.equal(payment.calls.length, 1)
  const target = new URL(payment.calls[0].url, 'https://verifier.test')
  assert.equal(target.pathname, '/payment')
  assert.equal(target.searchParams.get('reference'), invoice.reference)
  assert.equal(target.searchParams.get('payTo'), pair.address)
  assert.equal(target.searchParams.get('lamports'), '86062718')
  assert.equal(target.searchParams.get('cluster'), 'devnet')
  assert.equal(target.hash, '')
  assert.equal(target.searchParams.has('r'), false)
})

test('verifier shows ignored failed attempts and renders unavailable JSON responses', async () => {
  const pair = keyPair()
  const receipt = signedReceipt(validV2(pair).message, pair.privateKey)
  const payment = mockPayment({state: 'none', ignoredFailed: 1})
  const {document, fields, location} = verifierDocument()
  setupVerifier(document, {location, fetchImpl: payment.fetchImpl})
  fields.textarea.value = receipt
  await fields['#verify'].onclick()
  assert.match(fields.output.textContent, /Not paid yet\./)
  assert.match(fields.output.textContent, /1 failed attempts ignored/)
  assert.deepEqual(fields.output.children.map(card => card.children[0].textContent), ['Signature', 'Payment status', 'Invoice', 'Photo'])
  assert.equal(fields['#payment-explorer'].hidden, true)

  const unavailable = await verifyReceipt(receipt, {
    fetchImpl: async () => Response.json(
      {state: 'unavailable', reason: 'mainnet check unavailable'},
      {status: 503},
    ),
  })
  assert.equal(unavailable.ok, true)
  assert.equal(unavailable.payment.state, 'unavailable')
  assert.match(unavailable.payment.text, /mainnet check unavailable/)
})

test('only a finalized payment shows a clickable Solana Explorer URL', async () => {
  const pair = keyPair()
  const receipt = signedReceipt(validV2(pair).message, pair.privateKey)
  const signature = base58(new Uint8Array(64).fill(9))
  const {document, fields, location} = verifierDocument()
  const stage = {dataset: {stage: 'paid'}, setAttribute(key, value) { this[key] = value }, removeAttribute(key) { delete this[key] }}
  fields['.payment-flow'] = {hidden: true, querySelectorAll: () => [stage]}
  setupVerifier(document, {location, fetchImpl: mockPayment({state: 'paid', lamports: '100', signature}).fetchImpl})
  fields.textarea.value = receipt
  await fields['#verify'].onclick()
  assert.equal(fields['#payment-explorer'].hidden, false)
  assert.equal(fields['#payment-explorer'].href, `https://explorer.solana.com/tx/${signature}?cluster=devnet`)
  assert.equal(fields['.payment-flow'].hidden, false)
  assert.equal(stage['aria-current'], 'step')
  fields.textarea.oninput()
  assert.equal(fields['#payment-explorer'].hidden, true)
  assert.equal(fields['.payment-flow'].hidden, true)
})

test('v2 VND totals use zero fraction digits and half-up before SOL conversion', async () => {
  const pair = keyPair()
  const {startText, endText} = times()
  const reference = base58(new Uint8Array(32).fill(8))
  const message = [
    'Shiftproof v2',
    'Job: Local shift',
    `Invoice ID: ${reference}`,
    `Start: ${startText}`,
    `End: ${endText}`,
    'Hourly: VND 7.29',
    'Total: VND 1',
    `Pay to: ${pair.address}`,
    'Cluster: devnet',
    `Reference: ${reference}`,
    `Rate source: CoinGecko API / SOL in VND; opening ${startText}, closing ${endText}`,
    `Open: 20000 @ ${startText}`,
    'Due at open: 0.000050000 SOL',
    `Close: 20000 @ ${endText}`,
    'Due at close: 0.000050000 SOL',
    'Photo SHA256: none',
    'Invoice only. Not a payment.',
    `Wallet: ${pair.address}`,
  ].join('\n')
  const result = await verifyReceipt(signedReceipt(message, pair.privateKey), {
    fetchImpl: mockPayment().fetchImpl,
  })
  assert.equal(result.ok, true, result.message)
  assert.equal(result.invoice.total, '1')
  assert.equal(result.invoice.lamports, '50000')
})

test('editing signed bytes is refused and a signer cannot bypass the v1 schema', async () => {
  const pair = keyPair()
  const original = validV1(pair)
  const edited = signedReceipt(original, pair.privateKey).replace('Total: USD 4.94', 'Total: USD 5.00')
  const changed = await verifyReceipt(edited, {fetchImpl: mockPayment().fetchImpl})
  assert.match(changed.message, /Signature mismatch/)

  const malformedMessage = `${original.replace('Total: USD 4.94', 'Total: USD 4.94\nTotal: USD 4940.00')}\nNotes: arbitrary`
  const malformed = await verifyReceipt(signedReceipt(malformedMessage, pair.privateKey), {
    fetchImpl: mockPayment().fetchImpl,
  })
  assert.equal(malformed.ok, false)
  assert.match(malformed.message, /Valid signature, but not a well-formed Shiftproof invoice/)
})

test('strict v1 schema rejects timestamps, time order, arithmetic, rates and free-form lines', async () => {
  const pair = keyPair()
  const {startText, endText} = times()
  const badMessages = [
    validV1(pair).replace(startText, startText.replace('Z', '')),
    validV1(pair).replaceAll('\n', '\r\n'),
    validV1(pair, {start: '2026-12-12 18:13:26Z'}),
    validV1(pair, {start: endText, end: startText}),
    validV1(pair, {total: '4.93'}),
    validV1(pair, {due: '0.086062719'}),
    validV1(pair, {open: '0.01'}),
    validV1(pair, {openAt: '2020-01-01T00:00:00Z'}),
    validV1(pair, {closeAt: '2020-01-01T00:00:00Z'}),
    `${validV1(pair)}\nFree-form line`,
    validV1(pair).replace('Job: Event photography', 'Job: Bad: name'),
  ]
  for (const message of badMessages) {
    const result = await verifyReceipt(signedReceipt(message, pair.privateKey), {
      fetchImpl: mockPayment().fetchImpl,
    })
    assert.equal(result.ok, false, message)
    assert.match(result.message, /Valid signature, but not a well-formed Shiftproof invoice/)
  }
})

test('wallet syntax must decode to exactly 32 Base58 bytes', async () => {
  const pair = keyPair()
  const malformed = validV1(pair).replace(`Wallet: ${pair.address}`, `Wallet: ${'z'.repeat(32)}`)
  const result = await verifyReceipt(signedReceipt(malformed, pair.privateKey), {
    fetchImpl: mockPayment().fetchImpl,
  })
  assert.equal(result.ok, false)
  assert.match(result.message, /Invalid wallet key or signature encoding/)
})

test('v2 rejects currency rounding, invoice/reference mismatch, wallet mismatch and invalid labels', async () => {
  const pair = keyPair()
  const valid = validV2(pair)
  const {startText, endText} = times()
  const malformed = [
    valid.message.replace(
      `Invoice ID: ${valid.reference}`,
      `Invoice ID: ${valid.reference}\nInvoice ID: ${valid.reference}`,
    ),
    `${valid.message}\nExtra: line`,
    valid.message.replace('Total: USD 4.94', 'Total: USD 4.93'),
    valid.message.replace('Due at open: 0.085808581 SOL', 'Due at open: 0.085808582 SOL'),
    valid.message.replace('Due at close: 0.086062718 SOL', 'Due at close: 0.086062719 SOL'),
    valid.message.replace(`Invoice ID: ${valid.reference}`, `Invoice ID: ${base58(new Uint8Array(32).fill(6))}`),
    valid.message.replace('Job: Event photography', 'Job: Event: photography'),
    valid.message.replace('Bill to: Northstar Events', 'Bill to: Northstar  Events'),
    valid.message.replace(`Pay to: ${pair.address}`, `Pay to: ${base58(new Uint8Array(32).fill(7))}`),
    valid.message.replace(
      `Rate source: CoinGecko API / SOL in USD; opening ${startText}`,
      'Rate source: CoinGecko API / SOL in VND; opening 2026-12-12T18:13:26Z',
    ),
    valid.message
      .replace(`closing ${endText}`, 'closing 2020-01-01T00:00:00Z')
      .replace(`Close: 57.4 @ ${endText}`, 'Close: 57.4 @ 2020-01-01T00:00:00Z'),
  ]
  for (const message of malformed) {
    const result = await verifyReceipt(signedReceipt(message, pair.privateKey), {
      fetchImpl: mockPayment().fetchImpl,
    })
    assert.equal(result.ok, false)
    assert.match(result.message, /Valid signature, but not a well-formed Shiftproof invoice/)
  }
})

test('photo hash must match the full non-empty original file', async () => {
  const pair = keyPair()
  const expected = createHash('sha256').update('example').digest('hex')
  const receipt = signedReceipt(validV1(pair, {photoHash: expected}), pair.privateKey)
  const correct = await verifyReceipt(receipt, {
    fetchImpl: mockPayment().fetchImpl,
    file: new Blob(['example']),
  })
  assert.equal(correct.photo, 'Photo matches.')
  const wrong = await verifyReceipt(receipt, {
    fetchImpl: mockPayment().fetchImpl,
    file: new Blob(['other']),
  })
  assert.equal(wrong.photo, 'Photo mismatch.')
  const emptyHash = createHash('sha256').update('').digest('hex')
  const emptyReceipt = signedReceipt(validV1(pair, {photoHash: emptyHash}), pair.privateKey)
  const empty = await verifyReceipt(emptyReceipt, {
    fetchImpl: mockPayment().fetchImpl,
    file: new Blob([]),
  })
  assert.equal(empty.photo, 'Empty files are not accepted as photo matches.')
})

test('small-order public keys and signature R are rejected before Web Crypto or Noble', async () => {
  const encodings = [
    '0000000000000000000000000000000000000000000000000000000000000000',
    '0100000000000000000000000000000000000000000000000000000000000000',
    '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
    'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
    'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
    'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
    'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
    'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  ]
  for (const hex of encodings) {
    const point = Uint8Array.from(Buffer.from(hex, 'hex'))
    assert.equal(isSmallOrder(point), true)
    point[31] |= 0x80
    assert.equal(isSmallOrder(point), true)
  }
  const identity = new Uint8Array(32)
  identity[0] = 1
  const signature = new Uint8Array(64)
  signature[0] = 1
  let importCalls = 0
  let fallbackCalls = 0
  const webCrypto = {importKey: async () => { importCalls++; throw new Error('must not import') }}
  const nobleFallback = {verifyAsync: async () => { fallbackCalls++; return true }}
  for (const subtle of [
    webCrypto,
    {importKey: async () => {
      importCalls++
      const error = new Error('Ed25519 not supported')
      error.name = 'NotSupportedError'
      throw error
    }},
  ]) {
    const result = await verifyEd25519(identity, signature, new Uint8Array(), {
      subtle,
      fallback: nobleFallback,
    })
    assert.equal(result.reason, 'small-order public key')
  }
  assert.equal(importCalls, 0)
  assert.equal(fallbackCalls, 0)
  const pair = keyPair()
  const goodPublicKey = decodeBase58(pair.address, 32)
  const smallR = new Uint8Array(64)
  smallR[0] = 1
  const result = await verifyEd25519(goodPublicKey, smallR, new Uint8Array(), {
    subtle: webCrypto,
    fallback: nobleFallback,
  })
  assert.equal(result.reason, 'small-order signature R')
  assert.equal(importCalls, 0)
  assert.equal(fallbackCalls, 0)
})

test('the review forged identity-key receipt is refused', async () => {
  const forged = `Shiftproof v1
Job: Wedding shoot
Start: 2026-12-12T09:00:00Z
End: 2026-12-12T17:00:00Z
Hourly: USD 500
Total: USD 4000.00
CoinGecko API / SOL in USD
Open: 57.5 @ 2026-12-12T08:59:40Z
Close: 57.5 @ 2026-12-12T16:59:41Z
Due at close: 69.565217391 SOL
Photo SHA256: none
Invoice only. Not a payment.
Wallet: 4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM
Signature: 2AFv15MNPuA84RmU66xw2uMzGipcVxNpzAffoacGVvjFue3CBmf633fAWuiP9cwL9C3z3CJiGgRSFjJfeEcA6QX`
  const result = await verifyReceipt(forged, {fetchImpl: mockPayment().fetchImpl})
  assert.equal(result.ok, false)
  assert.match(result.message, /Refused: small-order public key/)
})

test('the Noble fallback verifies an otherwise valid receipt when Web Crypto lacks Ed25519', async () => {
  const pair = keyPair()
  const receipt = signedReceipt(validV1(pair), pair.privateKey)
  const unsupported = {
    importKey: async () => {
      const error = new Error('Ed25519 is not supported')
      error.name = 'NotSupportedError'
      throw error
    },
  }
  const result = await verifyReceipt(receipt, {subtle: unsupported, fetchImpl: mockPayment().fetchImpl})
  assert.equal(result.ok, true)
  assert.equal(result.fallback, true)
})

test('receipt fragments are decoded locally and are never fetched as receipt text', () => {
  const receipt = 'Shiftproof v2\nWallet: local only'
  const hash = `#r=${Buffer.from(receipt).toString('base64url')}`
  assert.equal(readReceiptFragment(hash), receipt)
  const {document, fields, location} = verifierDocument(hash)
  const requests = []
  setupVerifier(document, {
    location,
    fetchImpl: async value => {
      requests.push(value)
      throw new Error('unexpected request')
    },
    confirmImpl: () => true,
  })
  assert.equal(fields.textarea.value, receipt)
  assert.deepEqual(requests, [])
})

test('sample banner compares the full receipt, including the test-key signature', async () => {
  const sample = readFileSync(new URL('sample-receipt.txt', import.meta.url), 'utf8').replace(/\n$/, '')
  const {document, fields, location} = verifierDocument()
  const requests = []
  setupVerifier(document, {
    location,
    fetchImpl: async (value) => {
      requests.push(value)
      return value === '/sample-receipt.txt'
        ? new Response(`${sample}\n`, {status: 200})
        : Response.json({state: 'none'})
    },
    confirmImpl: () => true,
  })
  await fields['#sample'].onclick()
  assert.equal(fields.textarea.value, sample)
  assert.match(fields['#mode'].textContent, /Sample .*test key/)
  assert.match(fields.output.textContent, /Not paid yet\./)
  assert.ok(requests.some(value => value === '/sample-receipt.txt'))
  fields.textarea.value = sample.replace('Job: Event photography', 'Job: Event photography extra')
  fields.textarea.oninput()
  assert.equal(fields['#mode'].textContent, 'Local verification · no wallet required')
})

test('verifier page has a restrictive CSP and serves the script externally', () => {
  const html = readFileSync(new URL('verify.html', import.meta.url), 'utf8')
  assert.match(html, /Content-Security-Policy/)
  assert.match(html, /script-src 'self'/)
  assert.match(html, /src="\/verify\.mjs"/)
  assert.doesNotMatch(html, /<script>([\s\S]*?)<\/script>/)
})

test('server sends CSP, nosniff and referrer protection for the verifier', async () => {
  const {spawn} = await import('node:child_process')
  const port = '18793'
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('.', import.meta.url),
    env: {...process.env, PORT: port},
    stdio: 'ignore',
  })
  try {
    let response
    for (let attempt = 0; ; attempt++) {
      try {
        response = await fetch(`http://127.0.0.1:${port}/`)
        break
      } catch (error) {
        if (attempt >= 50) throw error
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    assert.match(response.headers.get('content-security-policy'), /default-src 'none'/)
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  } finally {
    child.kill()
  }
})

test('server publishes Digital Asset Links only for a configured release certificate', async () => {
  const {spawn} = await import('node:child_process')
  const cert = Array(32).fill('ab').join(':')
  async function get(env, port) {
    const child = spawn(process.execPath, ['server.mjs'], {
      cwd: new URL('.', import.meta.url),
      env: {...process.env, ...env, PORT: port},
      stdio: 'ignore',
    })
    try {
      for (let attempt = 0; ; attempt++) {
        try { return await fetch(`http://127.0.0.1:${port}/.well-known/assetlinks.json`) }
        catch (error) {
          if (attempt >= 50) throw error
          await new Promise(resolve => setTimeout(resolve, 100))
        }
      }
    } finally {
      child.kill()
    }
  }
  const on = await get({ANDROID_CERT_SHA256: cert}, '18791')
  assert.equal(on.headers.get('content-type'), 'application/json')
  assert.deepEqual((await on.json())[0].target, {
    namespace: 'android_app',
    package_name: 'com.shiftproof',
    sha256_cert_fingerprints: [cert.toUpperCase()],
  })
  assert.equal((await get({ANDROID_CERT_SHA256: ''}, '18792')).status, 404)
})
