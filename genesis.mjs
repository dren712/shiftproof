import {address, createSolanaRpc} from '@solana/kit'
import {hasSeekerGenesisToken} from '@solana-mobile/skr-genesis-token'

export async function checkGenesis(wallet, {
  rpcUrl, lookup = (endpoint, owner) => hasSeekerGenesisToken(createSolanaRpc(endpoint), owner, {
    commitment: 'finalized', abortSignal: AbortSignal.timeout(8000),
  }),
} = {}) {
  let owner
  try { owner = address(wallet ?? '') } catch { return {status: 400, body: {state: 'invalid'}} }
  try {
    if (new URL(rpcUrl).protocol !== 'https:') throw Error()
    return {status: 200, body: {state: await lookup(rpcUrl, owner) ? 'holder' : 'not_found'}}
  } catch {
    return {status: 503, body: {state: 'unavailable'}}
  }
}
