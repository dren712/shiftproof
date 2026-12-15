# Shiftproof

Shiftproof is an Android app for freelancers who charge by the hour but get paid in SOL. Start and stop a shift, see the opening and closing exchange rates, and share a signed invoice your client can check in a browser. Shiftproof prepares the payment request; it never signs or sends the payment or holds funds.

[Open the web verifier](https://shiftproof-long-tail.vercel.app) · [Download the signed Android APK](https://github.com/dren712/shiftproof/releases/tag/v1.1.0) · [Open a paid registry example][registry-demo]

Built during Long Tail in December 2026 from the **official Kotlin Compose minimal template** (`npx solana-mobile@latest create shiftproof --template kotlin-compose-minimal`). The shift timer, rate comparison, camera capture, photo digest, invoice format, verifier and proxy are new; Seeker Connect builds on the template wallet integration.

## Local demo

**Try the signed Android build:** [Download the Shiftproof v1.1.0 APK](https://github.com/dren712/shiftproof/releases/download/v1.1.0/app-release.apk). It defaults to Solana devnet and uses the [public verifier](https://shiftproof-long-tail.vercel.app); no localhost or `adb reverse` setup is needed. This build uses a new signing certificate. Export any receipts and uninstall v1.0.0 before installing it; Android cannot upgrade across these signing keys.

1. Install Node 22.9+, Android SDK platform 37, build-tools 37, JDK 21 and adb. Set `ANDROID_HOME` and `JAVA_HOME`. `npm start` serves the rates, payment check and verifier on port 8787. If you want to configure provider access, copy [`.env.example`](.env.example) to `.env` on the server. No key is required for the public CoinGecko endpoint.
2. Start an Android emulator (API 35 recommended) with a compatible wallet, e.g. [Solana Mobile Fake Wallet](https://github.com/solana-mobile/mobile-wallet-adapter/releases) for testing. Run `adb reverse tcp:8787 tcp:8787`, keeping the server running. **The local debug APK needs this step.**
3. Build and install with `./gradlew installDebug` or `adb install -r Shiftproof-local.apk` if using the supplied APK. `npm test` runs the verifier and invoice tests.
4. Try **See a sample invoice** without connecting. For your own shift enter a job, optional bill-to name and hourly rate, clock in, and optionally take a photo. Clock out to create a unique Solana Pay reference. Connect via Seeker Connect, review the v2 invoice and QR, then sign the exact message. Signing does not move funds. Use only devnet and a throwaway wallet for payment testing.
5. The receipt offers a Solana Pay link/QR, a payment-state check, and a shareable verifier link. The verifier reads its base64url receipt fragment locally; its `/payment` request sends the reference, recipient, amount, cluster and, when applicable, the token or signed message digest. You can also paste the exact signed text into http://localhost:8787. Optionally select the **original** photo (not a messenger-compressed copy). Changing a digit invalidates the signature. No posted invoices or photo uploads.

**Mainnet option:** The app can check whether the connected wallet holds a Seeker Genesis Token. Select **Settle in SKR** after clocking out to sign the amount agreed with your client as a v3 invoice. The CoinGecko SOL quote remains a reference; it is not an SKR conversion. The QR uses the [official SKR mint](https://docs.solanamobile.com/solana-mobile-stack/skr) as its Solana Pay `spl-token` parameter. Devnet remains SOL-only.

**Without Android:** at the verifier, choose **Try a signed sample**. A fictional 494-second job at USD 36/hour gives USD 4.94. The December 12 recorded CoinGecko marks imply 0.085808581 SOL at opening versus 0.086062718 SOL at closing. It is signed through the real `Invoice.kt` code path with a fixed RFC 8032 test key and is labelled **test key**; it is not a recorded mobile wallet session. Change the total and check again for a refusal.

## Architecture, privacy and recovery

`CoinGecko → 30-second server cache → Android clock-in/out → local invoice → wallet approval → signed text → client browser`

`Camera → app-private file → SHA-256 → invoice; original goes only to an explicitly chosen share target`

The proxy and phone reject prices older than 300 seconds or over 30 seconds ahead. The closing mark may therefore be up to five minutes old. The proxy fetches USD, EUR, GBP, INR, NGN, PHP, VND and AED, checks currency-specific plausibility bounds, coalesces requests, and applies exponential backoff. It may serve the last good mark while it is no older than 300 seconds; failed requests are cached for five seconds. The worker chooses both punches. The local invoice model checks timestamps, label characters, prices and amounts. Failed clock-in leaves the timer stopped; failed clock-out leaves it running. Retry only if the elapsed time still reflects hours worked. A completed quote is historical, not refreshed when signing. Wallet cancellation preserves the invoice. A saved shift survives restart; unsaved edits and pending requests may not. Disconnect clears wallet authorization, not stored receipts. The client independently verifies the signature and invoice arithmetic, not the financial or legal accuracy of the bill. Keep a copy before clearing or reinstalling.

## Hosted build

Import this repository in Vercel with the Other preset. `vercel.json` routes the verifier and `/rates`, `/payment`, and `/.well-known/assetlinks.json` through the Node handler. Add the backend-only variables from `.env.example` in the project settings. The Cloudflare Worker and standalone Node server remain supported.

For a signed release, create a keystore outside the repo and build with `./gradlew assembleRelease -PshiftServer=https://YOUR-HOST -PshiftCluster=devnet -PshiftKeystore=/path/app.keystore -PshiftKeyAlias=shiftproof` plus `SHIFT_KEYSTORE_PASSWORD` in the environment. Use the public HTTPS origin without a trailing slash; this APK does not need `adb reverse`. Without a keystore the release APK is unsigned. Read the certificate with `apksigner verify --print-certs`, convert its SHA-256 to colon-separated uppercase bytes and set `ANDROID_CERT_SHA256` on the server. That enables wallet identity verification via `/.well-known/assetlinks.json` for `com.shiftproof`. Identity verification with a production certificate on a real Seeker is untested. Devnet uses the public Solana devnet RPC; mainnet requires a full backend-only `SOLANA_RPC_URL`. Never put CoinGecko or RPC keys in Android.

## How CoinGecko API is used

The app shows the opening and closing SOL exchange rates beside the local-currency invoice total. It uses the closing rate to calculate the SOL due and includes both rates in the signed receipt so the client can check the math.

[Rates by CoinGecko API](https://www.coingecko.com/en/api). The proxy calls `/simple/price` with `ids=solana`, all eight supported `vs_currencies`, and `include_last_updated_at=true`. `COINGECKO_API_KEY` selects the Pro API and `x-cg-pro-api-key`; otherwise `COINGECKO_DEMO_KEY` selects the public API and `x-cg-demo-api-key`. It coalesces concurrent calls, caches successful results and rejects stale quotes. Start/end prices can coincide. The local total is hourly rate × elapsed seconds / 3,600 rounded half-up to the currency's default fraction digits; SOL due is that total divided by the closing price rounded half-up to nine decimals. Signed lamports are exactly the rounded SOL due × 1,000,000,000. V2 records both opening and closing conversions, the rate source, and each mark's exact fix time. Rates are indicative marks, not swap offers.

## Solana integration

![Signed invoice with Solana Pay QR in the Android emulator](docs/screenshots/10-signed-qr.png)

See [the emulator walkthrough](docs/screenshots/) for wallet decline, signing, payment check and an edited invoice being rejected by the verifier. These are test-wallet screenshots, not proof of a funded payment.

**Paid devnet demo:** The v1.1.0 Android emulator generated a signed invoice and Solana Pay QR for **0.004717837 SOL**. A separate devnet payer sent the exact amount with the invoice reference. Both the app and the [public verifier](https://shiftproof-long-tail.vercel.app/) showed the payment as **PAID** after finalization. [View the finalized devnet transaction on Solscan](https://solscan.io/tx/4A5jV3nodLQRM5zW64jLsqpkcfmqigZtu1aDGUbBdqYwiQy8F9nH4nLdapnRiKjikjEugk5GvcBKLxGNjHps8fTu?cluster=devnet). No mainnet funds moved.

Seeker Connect requests authorization for the configured Solana cluster and an off-chain Ed25519 message signature. No fees or balance are required to sign. The Android app verifies the returned signature before saving it. The browser rejects small-order Ed25519 points before verification, uses Web Crypto where available and otherwise falls back to vendored `@noble/ed25519` **3.3.0** ([source](https://github.com/paulmillr/noble-ed25519/tree/3.3.0)). It parses v1–v3 invoices against exact schemas and recomputes arithmetic; it can optionally compare SHA-256 against the image. A direct Solana Pay check requires a finalized transaction with the reference in its account keys and a transfer of the correct asset to the recipient: native SOL for v2, or the canonical mainnet SKR mint for v3. Failed transactions never count as paid; confirmed-but-not-finalized signatures remain pending. The signature proves control of a key, not the owner's identity, work, time, rate provenance or payment. Times rely on the device clock. Verify the wallet independently. Sharing the photo may expose embedded metadata. A single active shift is saved privately on device; share it before clearing.

### Anchor invoice registry (SOL, devnet only)

The [Anchor program](programs/shiftproof/src/lib.rs) adds an optional settlement path. The freelancer signs `create_invoice` and funds a PDA derived from `["invoice", freelancer, reference]`. It records both wallets, the lamport amount, fiat minor units and currency, the declared CoinGecko closing mark (decimal mantissa, scale, and Unix timestamp), and the SHA-256 of the exact UTF-8 text signed by the freelancer, excluding the Signature and Verifier lines. `pay_invoice` requires the named client to sign and transfers the exact lamports directly to the freelancer via the System Program. It changes the PDA from `Open` to `Paid` only if the transfer succeeds. There is no escrow, and a second program payment is rejected.

**On-chain:** the registered terms and whether the program settled the invoice. **Off-chain:** the receipt, wallet message signature, invoice math, photo and CoinGecko quote verification; the program does not verify any of these or fetch rates. Android's existing Solana Pay QR still makes a direct transfer and does not create or update a PDA. The web verifier checks the signed receipt first, then checks for a finalized devnet PDA matching its recipient, reference, amount and message digest. It distinguishes registry settlement from the existing reference-based transfer check. SKR invoices do not use the registry.

**Devnet registry demo:** [Open the paid sample in the web verifier][registry-demo]. The demo script signed a fictional invoice using the sample's recorded CoinGecko mark; the client then paid **0.086062718 SOL** via the program. On Solscan: [program `szdsGZukEUKwiKGbhxfzvLto4NxU5NFea5W6ksF1MQT`](https://solscan.io/account/szdsGZukEUKwiKGbhxfzvLto4NxU5NFea5W6ksF1MQT?cluster=devnet), [create invoice](https://solscan.io/tx/5EWpCL17BT1zDq1YhVoCkj7s8VJdNvmL3YZwYHewbLPiWa2V61MTEfuaN1ixLJjWMF6pDiUrC4c3WukkgNJ9e49c?cluster=devnet), and [finalized payment](https://solscan.io/tx/gnyowztRgFsorcZBDoZE5hfHU3bipquz5fwmyJuB9yFwvs96KEyGxkq957zuA8Yu8w2pzWCiCESF9WE1x7RgEmk?cluster=devnet).

Build and test the program using Agave CLI 4.1.0 and Node 22.9+. Devnet requires SBPF v3 or newer for new deployments. With a local-only Solana keypair at `$ANCHOR_WALLET`:

```sh
npm ci
cargo build-sbf --arch v3 -- --locked
solana-test-validator --reset --ledger target/registry-local-ledger --bind-address 127.0.0.1 \
  --mint "$(solana-keygen pubkey "$ANCHOR_WALLET")" \
  --bpf-program szdsGZukEUKwiKGbhxfzvLto4NxU5NFea5W6ksF1MQT target/deploy/shiftproof.so
# In another shell with the same ANCHOR_WALLET:
node --test tests/*.test.mjs
node migrations/demo-invoice.mjs localnet "$ANCHOR_WALLET"
```

#### Mainnet fork

The suite passed with the SBPF v3 build against a local `solana-test-validator` started with `--url mainnet-beta` and `--clone` for two funded, System Program-owned mainnet SOL wallets: `7pYQewCygX9wqMLzaNiJz8tkCSDpWDb8AidxBz5w1u4A` and `7bEUFDcxMKQXNUxyUC9ng9oH752Mbhh8X6wjSKFo9fd8`. Run the suite with `SHIFTPROOF_CLONED_CLIENT` set to either address to exercise it as the registered client and verify that a different signer cannot pay as that client. The successful demo used locally generated signers and local SOL on the same validator. Nothing was deployed or sent to real mainnet.

Local mainnet-fork demo output (not public explorer links):

```text
Invoice PDA: BdQ731fWYrFoDhqUV2pJfbmjjd4ziK4qkuWMmvo6ph7p
create_invoice: 5xBoGTFMmCdpoiKUaGUewbnbmjfvJ45apgnvGEQAJjjuqAEhGHwx8ZZUn2xdmEEqNa86rgradirNZUjt3TJnHxNV
pay_invoice: 5JXCeCFK1nwi43D66cz5SBP8kjjxb5Rjbpp1yHZtv4KSTu3EXmqSi3DsfB2EgYiorH8fwgVoXn4KSYAdTrNq2gJe
Finalized on-chain state: Paid
```

## Security and limits

- Keep provider keys and the release signing key off the phone and outside Git. The verifier checks the receipt in the browser, not on a server that stores invoices.
- A valid signature proves that the wallet signed the receipt. It does not prove the job happened, the device clock was right, or the client paid. Check payment separately.
- The public payment examples use devnet, and the local mainnet fork uses copied accounts. Neither spends mainnet funds. Real-device use of the new release signing certificate on a Seeker has not been tested.

[registry-demo]: https://shiftproof-long-tail.vercel.app/#r=U2hpZnRwcm9vZiB2MgpKb2I6IEV2ZW50IHBob3RvZ3JhcGh5CkJpbGwgdG86IE5vcnRoc3RhciBFdmVudHMKSW52b2ljZSBJRDogNmo0d3NmS3dCclEzM204MTk1ZXVnRzJ2MWVOTHZyWkZtcnhCcDhNY29INXgKU3RhcnQ6IDIwMjYtMTItMTJUMTg6MTM6MjZaCkVuZDogMjAyNi0xMi0xMlQxODoyMTo0MFoKSG91cmx5OiBVU0QgMzYuMDAKVG90YWw6IFVTRCA0Ljk0ClBheSB0bzogM2lzc0t5dTFNeGRHeFUyYXRyQkhVVERVN0Eyc0dZMlZnZWo1REJSODFGY0QKQ2x1c3RlcjogZGV2bmV0ClJlZmVyZW5jZTogNmo0d3NmS3dCclEzM204MTk1ZXVnRzJ2MWVOTHZyWkZtcnhCcDhNY29INXgKUmF0ZSBzb3VyY2U6IENvaW5HZWNrbyBBUEkgLyBTT0wgaW4gVVNEOyBvcGVuaW5nIDIwMjYtMTItMTJUMTg6MTM6MjZaLCBjbG9zaW5nIDIwMjYtMTItMTJUMTg6MjE6NDBaCk9wZW46IDU3LjU3IEAgMjAyNi0xMi0xMlQxODoxMzoyNloKRHVlIGF0IG9wZW46IDAuMDg1ODA4NTgxIFNPTApDbG9zZTogNTcuNCBAIDIwMjYtMTItMTJUMTg6MjE6NDBaCkR1ZSBhdCBjbG9zZTogMC4wODYwNjI3MTggU09MClBob3RvIFNIQTI1Njogbm9uZQpJbnZvaWNlIG9ubHkuIE5vdCBhIHBheW1lbnQuCldhbGxldDogM2lzc0t5dTFNeGRHeFUyYXRyQkhVVERVN0Eyc0dZMlZnZWo1REJSODFGY0QKU2lnbmF0dXJlOiA0UzVUa0FLaDI3Y3FKcFpmNTM1eXRhUjVIOTl2eURpdXd6SkVkckV3UDJTMnpzdGZzN0pLUnFKZnpCcDM5eW1kM1Z3enJ1dkg1bWE3WUNTS2FEcndUR3da
