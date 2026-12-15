import {address, getAddressEncoder, getProgramDerivedAddress} from '@solana/kit'

export const REGISTRY_PROGRAM = address('szdsGZukEUKwiKGbhxfzvLto4NxU5NFea5W6ksF1MQT')
const pk = getAddressEncoder()
const discriminator = [51, 194, 250, 114, 6, 104, 18, 164]
const equalBytes = (bytes, offset, expected) => expected.every((byte, i) => bytes[offset + i] === byte)

export function invoicePda(freelancer, reference) {
  return getProgramDerivedAddress({
    programAddress: REGISTRY_PROGRAM,
    seeds: ['invoice', pk.encode(freelancer), pk.encode(reference)],
  })
}

export async function readInvoiceRegistry(rpc, {payTo, reference, amount, invoiceHash}) {
  const [pda, bump] = await invoicePda(payTo, reference)
  const {value} = await rpc('getAccountInfo', [pda, {commitment: 'finalized', encoding: 'base64'}])
  if (!value || value.owner !== REGISTRY_PROGRAM || value.executable || value.data?.[1] !== 'base64') return null
  const bytes = Uint8Array.from(atob(value.data[0]), char => char.charCodeAt(0))
  if (bytes.length !== 182 || !equalBytes(bytes, 0, discriminator) ||
      !equalBytes(bytes, 8, pk.encode(payTo)) || !equalBytes(bytes, 72, pk.encode(reference)) ||
      bytes[181] !== bump ||
      new DataView(bytes.buffer).getBigUint64(136, true) !== amount ||
      !equalBytes(bytes, 104, invoiceHash.match(/../g).map(byte => parseInt(byte, 16)))) return null
  const state = ['open', 'paid'][bytes[180]]
  return state ? {state, address: pda} : null
}
