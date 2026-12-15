import * as noble from './vendor/noble-ed25519-3.3.0/index.js'

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const MAX_U64 = 18446744073709551615n
const SMALL_ORDER_Y = new Set([
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
])
const CURRENCIES = {
  USD: {digits: 2, min: 1, max: 10000},
  EUR: {digits: 2, min: 1, max: 10000},
  GBP: {digits: 2, min: 1, max: 10000},
  INR: {digits: 2, min: 100, max: 1000000},
  NGN: {digits: 2, min: 1000, max: 20000000},
  PHP: {digits: 2, min: 100, max: 200000},
  VND: {digits: 0, min: 20000, max: 300000000},
  AED: {digits: 2, min: 5, max: 100000},
}
const LEGACY_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'INR'])
const LABEL = /^[A-Za-z0-9 .,&/()#-]{1,45}$/
const DECIMAL = '(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,18})?'
const TIMESTAMP = '^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ$'
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]+$/
const POWERS = Array.from({length: 40}, (_, index) => 10n ** BigInt(index))
const SKR_MINT = 'SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3'

function fail(message) {
  throw new Error(message)
}

export function decodeBase58(value, length) {
  if (typeof value !== 'string' || !BASE58_RE.test(value)) fail('Value is not Base58.')
  let number = 0n
  for (const character of value) {
    const digit = BASE58.indexOf(character)
    if (digit < 0) fail('Value is not Base58.')
    number = number * 58n + BigInt(digit)
  }
  const reversed = []
  while (number > 0n) {
    reversed.push(Number(number & 255n))
    number >>= 8n
  }
  const bytes = Uint8Array.from([
    ...Array(value.match(/^1*/)[0].length).fill(0),
    ...reversed.reverse(),
  ])
  if (bytes.length !== length) fail(`Base58 value must decode to exactly ${length} bytes.`)
  return bytes
}

function canonicalPoint(bytes) {
  if (bytes.length !== 32) return false
  const yBytes = bytes.slice()
  yBytes[31] &= 0x7f
  let y = 0n
  for (let index = yBytes.length - 1; index >= 0; index--) {
    y = (y << 8n) + BigInt(yBytes[index])
  }
  return y < (1n << 255n) - 19n
}

export function isSmallOrder(bytes) {
  if (bytes.length !== 32) return false
  const yBytes = bytes.slice()
  yBytes[31] &= 0x7f
  return SMALL_ORDER_Y.has([...yBytes].map(byte => byte.toString(16).padStart(2, '0')).join(''))
}

export async function verifyEd25519(publicKey, signature, message, {
  subtle = globalThis.crypto?.subtle,
  fallback = noble,
} = {}) {
  if (publicKey.length !== 32 || !canonicalPoint(publicKey)) {
    return {valid: false, reason: 'non-canonical public key'}
  }
  if (signature.length !== 64 || !canonicalPoint(signature.subarray(0, 32))) {
    return {valid: false, reason: 'non-canonical signature R'}
  }
  if (isSmallOrder(publicKey)) return {valid: false, reason: 'small-order public key'}
  if (isSmallOrder(signature.subarray(0, 32))) return {valid: false, reason: 'small-order signature R'}

  const useFallback = async () => ({
    valid: await fallback.verifyAsync(signature, message, publicKey, {zip215: false}),
    fallback: true,
  })
  if (!subtle) return useFallback()
  try {
    const key = await subtle.importKey('raw', publicKey, 'Ed25519', false, ['verify'])
    return {valid: await subtle.verify('Ed25519', key, signature, message), fallback: false}
  } catch (error) {
    if (['NotSupportedError', 'NotImplementedError'].includes(error?.name) ||
        /(?:Ed25519|algorithm).*(?:not supported|unsupported)|(?:not supported|unsupported).*(?:Ed25519|algorithm)/i.test(error?.message ?? '')) {
      return useFallback()
    }
    throw error
  }
}

function decodeCanonicalPoint(value, field) {
  const bytes = decodeBase58(value, 32)
  if (!canonicalPoint(bytes)) fail(`${field} is not a canonical Ed25519 point.`)
  return bytes
}

function validLabel(value, field) {
  if (!LABEL.test(value) || value !== value.trim() || value.includes('  ')) {
    fail(`${field} must be 1–45 ASCII letters or digits, single spaces, and - . , & / ( ) #.`)
  }
  return value
}

function timestamp(value, field) {
  if (!(new RegExp(TIMESTAMP)).test(value)) fail(`${field} must use the exact UTC timestamp format.`)
  const milliseconds = Date.parse(value)
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString().replace('.000Z', 'Z') !== value) {
    fail(`${field} is not a real UTC time.`)
  }
  return Math.trunc(milliseconds / 1000)
}

function decimal(value, field, maxScale = 18) {
  const expression = maxScale === 0
    ? /^(?:0|[1-9][0-9]*)$/
    : new RegExp(`^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,${maxScale}})?$`)
  if (!expression.test(value)) fail(`${field} must be a plain decimal without signs or exponents.`)
  const [whole, fraction = ''] = value.split('.')
  return {unscaled: BigInt(whole + fraction), scale: fraction.length}
}

function roundedDivision(numerator, denominator) {
  if (numerator < 0n || denominator <= 0n) fail('Invoice arithmetic must be positive.')
  const quotient = numerator / denominator
  const remainder = numerator % denominator
  return quotient + (remainder * 2n >= denominator ? 1n : 0n)
}

function fixed(value, digits) {
  if (digits === 0) return value.toString()
  const padded = value.toString().padStart(digits + 1, '0')
  return `${padded.slice(0, -digits)}.${padded.slice(-digits)}`
}

function parseCurrencyAmount(line, prefix, expectedCurrency, digits, field) {
  const match = new RegExp(`^${prefix} ([A-Z]{3}) (.+)$`).exec(line)
  if (!match || match[1] !== expectedCurrency) fail(`${field} currency does not match Hourly.`)
  const expression = digits === 0 ? /^(?:0|[1-9][0-9]*)$/ : new RegExp(`^(?:0|[1-9][0-9]*)\\.[0-9]{${digits}}$`)
  if (!expression.test(match[2])) fail(`${field} must have exactly ${digits} fraction digits.`)
  return decimal(match[2], field, digits)
}

function rateValue(line, field) {
  const match = new RegExp(`^${field}: (${DECIMAL}) @ (\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ)$`).exec(line)
  if (!match) fail(`${field} rate line is malformed.`)
  const value = decimal(match[1], `${field} rate`)
  if (value.unscaled <= 0n) fail(`${field} rate must be positive.`)
  return {value, timeText: match[2], time: timestamp(match[2], `${field} fix time`)}
}

function checkRateBounds(price, currency, field) {
  const bounds = CURRENCIES[currency]
  if (!bounds ||
      price.unscaled < BigInt(bounds.min) * POWERS[price.scale] ||
      price.unscaled > BigInt(bounds.max) * POWERS[price.scale]) {
    fail(`${field} rate is outside the plausible ${currency} range.`)
  }
}

function computeDue(totalMinor, currency, price) {
  return roundedDivision(
    totalMinor * POWERS[price.scale] * 1_000_000_000n,
    POWERS[CURRENCIES[currency].digits] * price.unscaled,
  )
}

function parseBaseFields(lines, version) {
  let index = 0
  const take = (pattern, field) => {
    const match = pattern.exec(lines[index] ?? '')
    if (!match) fail(`${field} is missing or out of order.`)
    index++
    return match
  }
  const expect = (value, field) => {
    if (lines[index] !== value) fail(`${field} is missing or out of order.`)
    index++
  }
  expect(`Shiftproof v${version}`, 'Invoice version')
  const job = validLabel(take(/^Job: (.+)$/, 'Job').at(1), 'Job')
  let billTo = ''
  if (version >= 2 && lines[index]?.startsWith('Bill to: ')) {
    billTo = validLabel(take(/^Bill to: (.+)$/, 'Bill to').at(1), 'Bill to')
  }
  let invoiceId = null
  if (version >= 2) invoiceId = take(/^Invoice ID: ([1-9A-HJ-NP-Za-km-z]{32,44})$/, 'Invoice ID').at(1)
  const startText = take(/^Start: (.+)$/, 'Start').at(1)
  const endText = take(/^End: (.+)$/, 'End').at(1)
  const start = timestamp(startText, 'Start')
  const end = timestamp(endText, 'End')
  if (end <= start) fail('End must be later than Start.')
  const hourlyLine = take(/^Hourly: ([A-Z]{3}) (.+)$/, 'Hourly')
  const currency = hourlyLine[1]
  const currencyConfig = CURRENCIES[currency]
  if (!currencyConfig || (version === 1 && !LEGACY_CURRENCIES.has(currency))) {
    fail('Currency is not supported by this invoice version.')
  }
  const hourly = decimal(hourlyLine[2], 'Hourly', 2)
  if (hourly.unscaled <= 0n) fail('Hourly must be greater than zero.')
  const total = parseCurrencyAmount(lines[index] ?? '', 'Total:', currency, currencyConfig.digits, 'Total')
  index++
  if (version >= 2) {
    take(/^Pay to: ([1-9A-HJ-NP-Za-km-z]{32,44})$/, 'Pay to')
    take(/^Cluster: (devnet|mainnet)$/, 'Cluster')
    take(/^Reference: ([1-9A-HJ-NP-Za-km-z]{32,44})$/, 'Reference')
    take(/^Rate source: CoinGecko API \/ SOL in ([A-Z]{3}); opening (.+), closing (.+)$/, 'Rate source')
  } else {
    take(new RegExp(`^CoinGecko API / SOL in ${currency}$`), 'Rate source')
  }
  const opening = rateValue(lines[index++] ?? '', 'Open')
  if (version >= 2) {
    take(/^Due at open: ((?:0|[1-9][0-9]*)\.[0-9]{9}) SOL$/, 'Due at open')
  }
  const closing = rateValue(lines[index++] ?? '', 'Close')
  const dueAtClose = take(/^Due at close: ((?:0|[1-9][0-9]*)\.[0-9]{9}) SOL$/, 'Due at close').at(1)
  const skr = version === 3 ? take(/^Agreed settlement: ((?:0|[1-9][0-9]{0,13})\.[0-9]{6}) SKR$/, 'Agreed settlement').at(1) : null
  const skrAmount = skr === null ? null : BigInt(skr.replace('.', ''))
  const photoHash = take(/^Photo SHA256: (none|[a-f0-9]{64})$/, 'Photo SHA256').at(1)
  expect('Invoice only. Not a payment.', 'Payment disclaimer')
  const wallet = take(/^Wallet: ([1-9A-HJ-NP-Za-km-z]{32,44})$/, 'Wallet').at(1)
  if (index !== lines.length) fail('Invoice contains extra or free-form lines.')

  const payTo = version >= 2 ? lines.find(line => line.startsWith('Pay to: ')).slice(8) : wallet
  const cluster = version >= 2 ? lines.find(line => line.startsWith('Cluster: ')).slice(9) : null
  const reference = version >= 2 ? lines.find(line => line.startsWith('Reference: ')).slice(11) : null
  if (skrAmount !== null && (cluster !== 'mainnet' || skrAmount <= 0n || skrAmount > MAX_U64)) fail('SKR settlement requires a valid mainnet amount.')
  if (version >= 2) {
    decodeCanonicalPoint(payTo, 'Pay to')
    decodeBase58(reference, 32)
    decodeBase58(invoiceId, 32)
    if (payTo !== wallet) fail('Pay to must match the signing Wallet.')
    if (reference !== invoiceId) fail('Invoice ID must match Reference.')
    const source = lines.find(line => line.startsWith('Rate source: '))
    const sourceMatch = /^Rate source: CoinGecko API \/ SOL in ([A-Z]{3}); opening (.+), closing (.+)$/.exec(source)
    if (!sourceMatch || sourceMatch[1] !== currency) fail('Rate source currency must match the invoice.')
    if (sourceMatch[2] !== opening.timeText || sourceMatch[3] !== closing.timeText) {
      fail('Rate source fix times must match the opening and closing marks.')
    }
  }
  decodeCanonicalPoint(wallet, 'Wallet')
  checkRateBounds(opening.value, currency, 'Opening')
  checkRateBounds(closing.value, currency, 'Closing')
  if (opening.time < start - 300 || opening.time > start + 30) {
    fail('Opening rate time must be within −300/+30 seconds of Start.')
  }
  if (closing.time < end - 300 || closing.time > end + 30) {
    fail('Closing rate time must be within −300/+30 seconds of End.')
  }

  const totalDigits = hourly.unscaled * BigInt(end - start) * POWERS[currencyConfig.digits]
  const totalDenominator = 3600n * POWERS[hourly.scale]
  const expectedTotal = roundedDivision(totalDigits, totalDenominator)
  if (total.unscaled !== expectedTotal) fail('Total does not match Hourly and the signed shift times.')
  const expectedDue = computeDue(expectedTotal, currency, closing.value)
  if (expectedDue <= 0n || expectedDue > MAX_U64 || fixed(expectedDue, 9) !== dueAtClose) {
    fail('Due at close does not match Total divided by the closing rate.')
  }
  if (version >= 2) {
    const dueOpenLine = lines.find(line => line.startsWith('Due at open: '))
    const openMatch = /^Due at open: ((?:0|[1-9][0-9]*)\.[0-9]{9}) SOL$/.exec(dueOpenLine)
    const expectedOpen = computeDue(expectedTotal, currency, opening.value)
    if (!openMatch || fixed(expectedOpen, 9) !== openMatch[1]) {
      fail('Due at open does not match Total divided by the opening rate.')
    }
  }
  return {
    version,
    job,
    billTo,
    start,
    end,
    hourly: hourlyLine[2],
    currency,
    total: fixed(expectedTotal, currencyConfig.digits),
    due: dueAtClose,
    lamports: expectedDue.toString(),
    ...(skr === null ? {} : {skr, skrAtomicAmount: skrAmount.toString()}),
    opening: opening.value,
    closing: closing.value,
    photoHash,
    wallet,
    payTo,
    cluster,
    reference,
  }
}

export function parseInvoice(message) {
  if (typeof message !== 'string') fail('Invoice text is missing.')
  if (message.includes('\r')) fail('Invoice must use LF line endings only.')
  const lines = message.split('\n')
  const version = /^Shiftproof v([123])$/.exec(lines[0])?.[1]
  if (!version) fail('Unsupported invoice version.')
  return parseBaseFields(lines, Number(version))
}

function signedParts(receipt) {
  if (typeof receipt !== 'string' || !receipt) fail('Paste a signed invoice including its Signature line.')
  const lines = receipt.split('\n')
  const signatureLines = lines.map((line, index) => line.startsWith('Signature: ') ? index : -1).filter(index => index >= 0)
  if (signatureLines.length !== 1) fail('Receipt must contain exactly one Signature line.')
  const signatureIndex = signatureLines[0]
  if (signatureIndex !== lines.length - 1 && signatureIndex !== lines.length - 2) {
    fail('Only an optional Verifier link may follow Signature.')
  }
  if (signatureIndex === lines.length - 2 &&
      !/^Verifier: https?:\/\/[A-Za-z0-9.-]+(?::\d+)?\/?#r=[A-Za-z0-9_-]+$/.test(lines.at(-1))) {
    fail('Verifier link is malformed.')
  }
  const signatureText = lines[signatureIndex].slice('Signature: '.length)
  const message = lines.slice(0, signatureIndex).join('\n')
  if (!message) fail('Invoice message is empty.')
  const wallets = [...message.matchAll(/(?:^|\n)Wallet: ([1-9A-HJ-NP-Za-km-z]{32,44})(?=\r?(?:\n|$))/g)]
  if (wallets.length !== 1) fail('Wallet line must occur exactly once and contain a strict Base58 address.')
  return {message, signatureText, wallet: wallets[0][1]}
}

function decodeFragmentBytes(value) {
  const binary = atob(value)
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

export function readReceiptFragment(hash) {
  const match = /^#r=([A-Za-z0-9_-]+)$/.exec(hash ?? '')
  if (!match) return null
  try {
    const encoded = match[1].replace(/-/g, '+').replace(/_/g, '/')
    const bytes = decodeFragmentBytes(encoded + '='.repeat((4 - encoded.length % 4) % 4))
    const receipt = new TextDecoder('utf-8', {fatal: true}).decode(bytes)
    const canonical = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    return canonical === match[1] ? receipt : null
  } catch {
    return null
  }
}

function photoCheck(invoice, file, subtle) {
  if (!file) return Promise.resolve('Photo not checked.')
  if (file.size === 0) return Promise.resolve('Empty files are not accepted as photo matches.')
  if (file.size > 25_000_000) return Promise.resolve('Photo not checked: original must be under 25 MB.')
  if (invoice.photoHash === 'none') return Promise.resolve('This invoice has no photo fingerprint; no photo can match.')
  if (!subtle?.digest) return Promise.resolve('Photo could not be checked in this browser.')
  return file.arrayBuffer()
    .then(bytes => subtle.digest('SHA-256', bytes))
    .then(digest => {
      const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
      return hash === invoice.photoHash ? 'Photo matches.' : 'Photo mismatch.'
    })
    .catch(() => 'Photo could not be checked in this browser.')
}

async function checkPayment(invoice, fetchImpl, invoiceHash) {
  const params = new URLSearchParams({
    reference: invoice.reference,
    payTo: invoice.payTo,
    ...(invoice.skr ? {mint: SKR_MINT, atomicAmount: invoice.skrAtomicAmount} : {lamports: invoice.lamports}),
    cluster: invoice.cluster,
  })
  if (invoiceHash) params.set('invoiceHash', invoiceHash)
  const response = await fetchImpl(`/payment?${params}`, {method: 'GET', cache: 'no-store', redirect: 'error'})
  const body = await response.text()
  let result
  try {
    result = JSON.parse(body)
  } catch {
    throw new Error(body || `HTTP ${response.status}`)
  }
  if (!response.ok && result.state !== 'unavailable') throw new Error(body || `HTTP ${response.status}`)
  const registry = invoiceHash && result.registry?.state === 'open'
    ? `On-chain invoice registry (devnet): OPEN · ${result.registry.address}. A direct Solana Pay transfer does not update it.`
    : null
  const ignoredFailed = Number.isSafeInteger(result.ignoredFailed) && result.ignoredFailed >= 0
    ? result.ignoredFailed
    : 0
  const units = amount => invoice.skr ? `${fixed(BigInt(amount), 6)} SKR` : `${amount} lamports`
  switch (result.state) {
    case 'paid':
      if (invoiceHash && result.registry?.state === 'paid') {
        return {
          state: 'paid',
          text: `PAID · ${units(invoice.lamports)} finalized via the on-chain invoice registry (devnet).`,
          registry: `Invoice PDA: ${result.registry.address}`,
        }
      }
      return {
        state: 'paid',
        text: `PAID · ${units(invoice.skr ? result.atomicAmount : result.lamports)} finalized.`,
        ignoredFailed,
        registry,
        explorer: result.signature
          ? `https://explorer.solana.com/tx/${encodeURIComponent(result.signature)}?cluster=${invoice.cluster === 'devnet' ? 'devnet' : 'mainnet-beta'}`
          : null,
      }
    case 'short':
      return {state: 'short', text: `SHORT · received ${units(result.received)}; missing ${units(result.missing)}.`, ignoredFailed, registry}
    case 'pending':
      return {state: 'pending', text: 'Payment is pending finalization. It is not paid yet.', ignoredFailed, registry}
    case 'none':
      return {state: 'none', text: 'Not paid yet.', ignoredFailed, registry}
    case 'refused':
      return {state: 'refused', text: `Payment refused: ${result.reason ?? 'transaction is not a valid transfer.'}`, ignoredFailed, registry}
    case 'unavailable':
      return {state: 'unavailable', text: `Payment check unavailable: ${result.reason ?? 'mainnet check unavailable'}.`, ignoredFailed, registry}
    default:
      throw new Error('Payment server returned an unknown state.')
  }
}

export async function verifyReceipt(receipt, {
  subtle = globalThis.crypto?.subtle,
  fallback = noble,
  fetchImpl = globalThis.fetch,
  file = null,
} = {}) {
  let parts
  try {
    parts = signedParts(receipt)
  } catch (error) {
    return {ok: false, message: error.message}
  }
  let publicKey
  let signature
  try {
    publicKey = decodeBase58(parts.wallet, 32)
    signature = decodeBase58(parts.signatureText, 64)
  } catch (error) {
    return {ok: false, message: `Invalid wallet key or signature encoding: ${error.message}`}
  }
  const messageBytes = new TextEncoder().encode(parts.message)
  let signatureCheck
  try {
    signatureCheck = await verifyEd25519(
      publicKey,
      signature,
      messageBytes,
      {subtle, fallback},
    )
  } catch (error) {
    return {
      ok: false,
      message: `Ed25519 verification is unavailable in this browser: ${error.message ?? 'compatibility verifier failed'}`,
    }
  }
  if (!signatureCheck.valid) {
    if (signatureCheck.reason?.startsWith('small-order')) {
      return {ok: false, message: `Refused: ${signatureCheck.reason} Ed25519 encoding.`}
    }
    return {ok: false, message: 'Signature mismatch. Check that the text is unchanged or request the original invoice.'}
  }

  let invoice
  try {
    invoice = parseInvoice(parts.message)
  } catch (error) {
    return {ok: false, message: `Valid signature, but not a well-formed Shiftproof invoice: ${error.message}`}
  }
  const photo = await photoCheck(invoice, file, subtle)
  let payment = null
  let paymentError = null
  if (invoice.version >= 2) {
    const invoiceHash = invoice.cluster === 'devnet' && subtle?.digest
      ? await subtle.digest('SHA-256', messageBytes)
        .then(digest => [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join(''))
        .catch(() => null)
      : null
    try {
      payment = await checkPayment(invoice, fetchImpl, invoiceHash)
    } catch (error) {
      paymentError = `Payment check unavailable: ${error.message ?? 'network error'}.`
    }
  }
  return {
    ok: true,
    invoice,
    photo,
    payment,
    paymentError,
    fallback: signatureCheck.fallback === true,
    message: `Valid wallet signature. ${photo}`,
  }
}

export function setupVerifier(document, {
  fetchImpl = globalThis.fetch,
  subtle = globalThis.crypto?.subtle,
  fallback = noble,
  location = globalThis.location,
  confirmImpl = globalThis.confirm,
} = {}) {
  const textarea = document.querySelector('textarea')
  const photoInput = document.querySelector('input')
  const verifyButton = document.querySelector('#verify')
  const sampleButton = document.querySelector('#sample')
  const output = document.querySelector('output')
  const photoName = document.querySelector('#photo-name')
  const paymentExplorer = document.querySelector('#payment-explorer')
  const paymentFlow = document.querySelector('.payment-flow')
  const mode = document.querySelector('#mode')
  let generation = 0
  let sampleReceipt = null
  const setState = (state, payment = null) => {
    output.setAttribute?.('data-state', state)
    if (!paymentFlow) return
    for (const step of paymentFlow.querySelectorAll('[data-stage]')) {
      if (step.dataset.stage === payment) step.setAttribute('aria-current', 'step')
      else step.removeAttribute('aria-current')
    }
    paymentFlow.hidden = !payment
  }

  const updateMode = () => {
    mode.textContent = sampleReceipt !== null && textarea.value === sampleReceipt
      ? 'Sample · fictional shift · test key. Changing any line invalidates the signature.'
      : 'Local verification · no wallet required'
  }
  const display = (result, request) => {
    if (request !== generation) return
    if (!result.ok) {
      setState('refused')
      output.textContent = result.message
      return
    }
    const {invoice, payment} = result
    const cards = [
      ['Signature', 'Valid wallet signature.', result.fallback && 'Compatibility verifier used for this browser.'],
      ['Payment status', payment?.text ?? result.paymentError ?? 'No payment reference on this invoice.', payment?.registry,
        payment?.ignoredFailed > 0 && `${payment.ignoredFailed} failed attempts ignored`],
      ['Invoice', `${invoice.currency} ${invoice.total} · ${invoice.skr ? invoice.skr + ' SKR' : invoice.due + ' SOL'}`,
        `Job: ${invoice.job}`, invoice.billTo && `Bill to: ${invoice.billTo}`, `Version ${invoice.version}`],
      ['Photo', result.photo],
    ]
    output.replaceChildren(...cards.map(([label, headline, ...detail]) => {
      const card = document.createElement('span')
      card.className = 'result-card'
      const heading = document.createElement('span')
      heading.className = 'result-label'
      heading.textContent = label
      const summary = document.createElement('strong')
      summary.textContent = headline
      card.append(heading, summary)
      for (const line of detail.filter(Boolean)) {
        const note = document.createElement('small')
        note.textContent = line
        card.append(note)
      }
      return card
    }))
    setState('verified', ['none', 'pending', 'paid', 'short'].includes(result.payment?.state) ? result.payment.state : null)
    if (paymentExplorer && result.payment?.explorer) {
      paymentExplorer.href = result.payment.explorer
      paymentExplorer.hidden = false
    }
  }

  verifyButton.onclick = async () => {
    const request = ++generation
    setState('checking')
    if (paymentExplorer) paymentExplorer.hidden = true
    if (!textarea.value) {
      setState('refused')
      output.textContent = 'Paste the complete signed invoice, or try the sample.'
      textarea.focus()
      return
    }
    verifyButton.disabled = true
    output.textContent = 'Checking signature and invoice…'
    try {
      display(await verifyReceipt(textarea.value, {
        subtle,
        fallback,
        fetchImpl,
        file: photoInput.files?.[0] ?? null,
      }), request)
    } catch (error) {
      if (request === generation) {
        setState('refused')
        output.textContent = `Verification unavailable: ${error.message ?? 'unexpected error'}`
      }
    } finally {
      if (request === generation) verifyButton.disabled = false
    }
  }

  sampleButton.onclick = async () => {
    if ((textarea.value.trim() || photoInput.files?.length) &&
        confirmImpl && !confirmImpl('Replace the current text and clear the selected photo?')) return
    try {
      const response = await fetchImpl('/sample-receipt.txt', {cache: 'no-store', redirect: 'error'})
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      sampleReceipt = (await response.text()).replace(/\n$/, '')
      textarea.value = sampleReceipt
      photoInput.value = ''
      if (photoName) photoName.textContent = 'No photo selected'
      updateMode()
      return verifyButton.onclick()
    } catch (error) {
      setState('refused')
      output.textContent = `Sample unavailable: ${error.message ?? 'network error'}`
    }
  }

  for (const element of [textarea, photoInput]) element.oninput = () => {
    generation++
    setState('idle')
    verifyButton.disabled = false
    output.textContent = ''
    if (paymentExplorer) paymentExplorer.hidden = true
    if (photoName) photoName.textContent = photoInput.files?.[0]?.name ?? 'No photo selected'
    updateMode()
  }
  const fragment = readReceiptFragment(location?.hash)
  const upload = document.querySelector('.upload')
  upload?.addEventListener('dragover', event => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault()
  })
  upload?.addEventListener('drop', event => {
    event.preventDefault()
    const file = event.dataTransfer.files[0]
    if (!file?.type.startsWith('image/')) return
    const selection = new DataTransfer()
    selection.items.add(file)
    photoInput.files = selection.files
    photoInput.oninput()
  })
  if (fragment !== null) textarea.value = fragment
  updateMode()
}

if (typeof document !== 'undefined') setupVerifier(document)
