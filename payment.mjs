import {readInvoiceRegistry} from './invoice-registry.mjs'

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const SYSTEM_PROGRAM = '11111111111111111111111111111111'
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const SKR_MINT = 'SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3'
const DEVNET_RPC = 'https://api.devnet.solana.com'
const PAID_TTL = 10 * 60 * 1000
const MAX_U64 = 18446744073709551615n
const paidCache = new Map()

function decodeBase58(value) {
  if (typeof value !== 'string' || !value || value.length > 90) return null
  let decoded = 0n
  for (const character of value) {
    const digit = ALPHABET.indexOf(character)
    if (digit < 0) return null
    decoded = decoded * 58n + BigInt(digit)
  }
  const bytes = []
  while (decoded > 0n) {
    bytes.push(Number(decoded & 255n))
    decoded >>= 8n
  }
  const leadingZeroes = value.match(/^1*/)[0].length
  return new Uint8Array(leadingZeroes + bytes.length).length === 32 ? true : null
}

function result(status, body) {
  return {status, body}
}

function paymentInput(params) {
  const reference = params.reference
  const payTo = params.payTo
  const mint = params.mint
  if (mint !== undefined && (mint !== SKR_MINT || params.cluster !== 'mainnet' || params.lamports !== undefined)) return null
  if (mint === undefined && params.atomicAmount !== undefined) return null
  const amount = mint ? params.atomicAmount : params.lamports
  const cluster = params.cluster
  if (!decodeBase58(reference) || !decodeBase58(payTo) ||
      typeof amount !== 'string' || !/^\d{1,20}$/.test(amount) ||
      BigInt(amount) <= 0n || BigInt(amount) > MAX_U64 ||
      !['devnet', 'mainnet'].includes(cluster)) return null
  return {reference, payTo, amount: BigInt(amount), cluster, mint}
}

async function rpc(fetchImpl, endpoint, method, params) {
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
    signal: AbortSignal.timeout(12000),
  })
  if (!response.ok) throw Error('RPC unavailable')
  const payload = await response.json()
  if (payload.error || payload.result === undefined) throw Error('RPC unavailable')
  return payload.result
}

function accountKeyString(key) {
  return typeof key === 'string' ? key : key?.pubkey
}

function allInstructions(transaction) {
  const topLevel = transaction.transaction?.message?.instructions ?? []
  const inner = transaction.meta?.innerInstructions ?? []
  return [
    ...topLevel,
    ...inner.flatMap(group => group.instructions ?? []),
  ]
}

function nativeTransferLamports(transaction, payTo) {
  const accountKeys = transaction.transaction?.message?.accountKeys ?? []
  const payToIndex = accountKeys.findIndex(key => accountKeyString(key) === payTo)
  if (payToIndex < 0) return {received: 0n, hasTokenTransfer: false}
  const pre = BigInt(transaction.meta.preBalances?.[payToIndex] ?? 0)
  const post = BigInt(transaction.meta.postBalances?.[payToIndex] ?? 0)
  const delta = post - pre
  let transferred = 0n
  let hasTokenTransfer = false
  for (const instruction of allInstructions(transaction)) {
    const program = instruction.program
    const programId = instruction.programId
    if (['spl-token', 'spl-token-2022', 'token'].includes(program)) hasTokenTransfer = true
    const parsed = instruction.parsed
    if ((program === 'system' || programId === SYSTEM_PROGRAM) &&
        parsed?.type === 'transfer' && parsed.info?.destination === payTo) {
      try {
        const amount = BigInt(parsed.info.lamports)
        if (amount > 0n) transferred += amount
      } catch {}
    }
  }
  if (delta <= 0n || transferred <= 0n) return {received: 0n, hasTokenTransfer}
  return {received: delta < transferred ? delta : transferred, hasTokenTransfer}
}

function skrTransferAmount(transaction, payTo) {
  const {preTokenBalances = [], postTokenBalances = []} = transaction.meta
  const keys = transaction.transaction?.message?.accountKeys ?? []
  const owned = balances => balances.filter(b =>
    b.owner === payTo && b.mint === SKR_MINT && b.programId === TOKEN_PROGRAM &&
    b.uiTokenAmount?.decimals === 6 && /^\d{1,20}$/.test(b.uiTokenAmount.amount))
  const pre = owned(preTokenBalances)
  const post = owned(postTokenBalances)
  const sum = balances => balances.reduce((total, b) => total + BigInt(b.uiTokenAmount.amount), 0n)
  const net = sum(post) - sum(pre)
  if (net <= 0n) return 0n
  const destinations = new Set(post.map(b => accountKeyString(keys[b.accountIndex])).filter(Boolean))
  let transferred = 0n
  for (const {programId, parsed} of allInstructions(transaction)) {
    if (programId !== TOKEN_PROGRAM || !destinations.has(parsed?.info?.destination)) continue
    const info = parsed.info
    const amount = parsed.type === 'transfer' ? info.amount : parsed.type === 'transferChecked' &&
      info.mint === SKR_MINT && info.tokenAmount?.decimals === 6 ? info.tokenAmount.amount : null
    if (typeof amount === 'string' && /^\d{1,20}$/.test(amount)) transferred += BigInt(amount)
  }
  return transferred < net ? transferred : net
}

export async function checkPayment(params, {
  mainnetRpcUrl,
  fetchImpl = fetch,
  now = Date.now,
} = {}) {
  const input = paymentInput(params)
  if (!input) return result(400, {state: 'refused', reason: 'bad input'})
  if (input.cluster === 'mainnet' && !mainnetRpcUrl) {
    return result(503, {state: 'unavailable', reason: 'mainnet check unavailable'})
  }
  const endpoint = input.cluster === 'devnet' ? DEVNET_RPC : mainnetRpcUrl
  const invoiceHash = params.invoiceHash
  const registry = input.cluster === 'devnet' && !input.mint && /^[a-f0-9]{64}$/.test(invoiceHash ?? '')
    ? await readInvoiceRegistry(rpc.bind(null, fetchImpl, endpoint), {...input, invoiceHash}).catch(() => null)
    : null
  if (registry?.state === 'paid') {
    return result(200, {state: 'paid', lamports: input.amount.toString(), registry})
  }
  try {
    const response = await checkReferencedTransfer(input, endpoint, fetchImpl, now)
    return registry ? result(response.status, {...response.body, registry}) : response
  } catch (error) {
    if (!registry) throw error
    return result(503, {state: 'unavailable', reason: 'transfer check unavailable', registry})
  }
}

async function checkReferencedTransfer(input, endpoint, fetchImpl, now) {
  const cacheKey = `${input.cluster}:${input.reference}:${input.payTo}:${input.mint ?? 'sol'}:${input.amount}`
  const cached = paidCache.get(cacheKey)
  if (cached && cached.expires > now()) return result(200, cached.body)
  if (cached) paidCache.delete(cacheKey)

  const finalizedSignatures = await rpc(fetchImpl, endpoint, 'getSignaturesForAddress', [
    input.reference, {commitment: 'finalized', limit: 1000},
  ])
  const finalized = new Set(finalizedSignatures.map(entry => entry.signature))
  let received = 0n
  let signature
  let slot
  let blockTime
  let refusedReason
  let ignoredFailed = 0
  for (const entry of finalizedSignatures) {
    if (entry.err !== null && entry.err !== undefined) {
      ignoredFailed++
      continue
    }
    const transaction = await rpc(fetchImpl, endpoint, 'getTransaction', [
      entry.signature,
      {commitment: 'finalized', encoding: 'jsonParsed', maxSupportedTransactionVersion: 0},
    ])
    if (!transaction) continue
    const accountKeys = transaction.transaction?.message?.accountKeys ?? []
    if (!accountKeys.some(key => accountKeyString(key) === input.reference)) continue
    if (transaction.meta?.err !== null && transaction.meta?.err !== undefined) {
      ignoredFailed++
      continue
    }
    if (!transaction.meta) continue
    const transfer = input.mint ? {received: skrTransferAmount(transaction, input.payTo)} :
      nativeTransferLamports(transaction, input.payTo)
    if (transfer.received > 0n) {
      received += transfer.received
      if (!signature) {
        signature = entry.signature
        slot = transaction.slot
        blockTime = transaction.blockTime
      }
    } else if (transfer.hasTokenTransfer) {
      refusedReason ||= 'SPL token transfer is not SOL'
    }
  }
  if (received >= input.amount) {
    const units = input.mint ? {atomicAmount: received.toString()} : {lamports: received.toString()}
    const body = {state: 'paid', signature, ...units, slot, blockTime, ignoredFailed}
    if (paidCache.size >= 1000) paidCache.delete(paidCache.keys().next().value)
    paidCache.set(cacheKey, {body, expires: now() + PAID_TTL})
    return result(200, body)
  }

  const confirmedSignatures = await rpc(fetchImpl, endpoint, 'getSignaturesForAddress', [
    input.reference, {commitment: 'confirmed', limit: 1000},
  ])
  let pending = false
  for (const entry of confirmedSignatures) {
    if (finalized.has(entry.signature)) continue
    if (entry.err !== null && entry.err !== undefined) {
      ignoredFailed++
      continue
    }
    pending = true
  }
  if (pending) {
    return result(200, {state: 'pending', ignoredFailed})
  }
  if (received > 0n) {
    return result(200, {
      state: 'short',
      received: received.toString(),
      missing: (input.amount - received).toString(),
      ignoredFailed,
    })
  }
  if (refusedReason) return result(200, {state: 'refused', reason: refusedReason, ignoredFailed})
  return result(200, {state: 'none', ignoredFailed})
}
