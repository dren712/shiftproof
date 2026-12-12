# Shiftproof

Native Seeker app for on-site freelancers. Clock a shoot in your local currency, attach an optional work photo, and sign a SOL invoice at the closing exchange rate. Compare the opening rate so the client sees how timing affected the SOL amount. No custody, transfers or transaction requests.

Built during Long Tail in December 2026 from the **official Kotlin Compose minimal template** (`npx solana-mobile@latest create shiftproof --template kotlin-compose-minimal`). The shift timer, rate comparison, camera capture, photo digest, invoice format, verifier and proxy are new; Seeker Connect builds on the template wallet integration.

## Local demo

1. Install Node 22.9+, Android SDK platform 37, build-tools 37, JDK 21 and adb. Set `ANDROID_HOME` and `JAVA_HOME`. No npm dependencies. `npm start` serves `/rates` plus the verification page on port 8787. `.env.example` documents optional server settings. No key is required for the public CoinGecko endpoint.
2. Start an Android emulator (API 35 recommended) with a compatible wallet, e.g. [Solana Mobile Fake Wallet](https://github.com/solana-mobile/mobile-wallet-adapter/releases) for testing. Run `adb reverse tcp:8787 tcp:8787`, keeping the server running. **The local debug APK needs this step.**
3. Build and install with `./gradlew installDebug` or `adb install -r Shiftproof-local.apk` if using the supplied APK. `npm test` runs the verifier and invoice tests.
4. Try **See a sample invoice** without connecting. For your own shift enter a job and hourly rate, clock in, optionally take a photo. Wait until at least one cent accrues then clock out. Connect via Seeker Connect, review the invoice, sign the message and share the text. This is not a payment or evidence of one.
5. Paste the exact signed text into http://localhost:8787 in a current browser. Optionally select the **original** photo (not a messenger-compressed copy). Changing a digit invalidates the signature. No posted invoices or photo uploads.

**Without Android:** at the verifier, choose **Try a signed sample**. A fictional 494-second job at USD 36/hour gives USD 4.94. The December 12 recorded CoinGecko marks imply 0.085808581 SOL at opening versus 0.086062718 SOL at closing. The example is signed with an ephemeral Ed25519 test key, not a recorded mobile wallet session. Change the total and check again for a refusal.

## Ownership and recovery

`CoinGecko → 30-second server cache → Android clock-in/out → local invoice → wallet approval → signed text → client browser`

`Camera → app-private file → SHA-256 → invoice; original goes only to an explicitly chosen share target`

The proxy and phone reject prices older than 300 seconds or over 30 seconds ahead. The worker chooses both punches. The local invoice model checks timestamps and amounts. Failed clock-in leaves the timer stopped; failed clock-out leaves it running. Retry only if the elapsed time still reflects hours worked. A completed quote is historical, not refreshed when signing. Wallet cancellation preserves the invoice. A saved shift survives restart; unsaved edits and pending requests may not. Disconnect clears wallet authorization, not stored receipts. The client independently verifies the signature, not the financial or legal accuracy of the bill. Keep a copy before clearing or reinstalling.

## Hosted build

Deploy `server.mjs` and `verify.html` on an HTTPS host running Node with `node server.mjs`. Build with `./gradlew assembleDebug -PshiftServer=https://YOUR-HOST` (no trailing slash). The APK must use a public server for independent judge installs. For a signed release, create a keystore outside the repo and build with `./gradlew assembleRelease -PshiftServer=https://YOUR-HOST -PshiftKeystore=/path/app.keystore -PshiftKeyAlias=shiftproof` plus `SHIFT_KEYSTORE_PASSWORD` in the environment; without a keystore the release APK is left unsigned. Read the certificate with `apksigner verify --print-certs`, convert its SHA-256 to colon-separated uppercase bytes and set `ANDROID_CERT_SHA256` on the server: it then serves `/.well-known/assetlinks.json` for `com.shiftproof`, which wallets use to verify the app identity shown in the approval prompt. The host must also serve `favicon.ico`. Not yet checked against a real Seeker wallet prompt. Do not package `.env` or credentials in Android. The development build is not a production release.

## CoinGecko API

[Rates by CoinGecko API](https://www.coingecko.com/en/api). The proxy calls `/simple/price` with `ids=solana`, `vs_currencies=inr,usd,eur,gbp`, and `include_last_updated_at=true`. It coalesces concurrent calls, caches successful results for 30 seconds and rejects stale quotes. Start/end prices can coincide. On device, the total is hourly rate × elapsed seconds / 3,600 rounded half-up to cents; SOL due is that total divided by the closing price rounded half-up to nine decimals. Rates are indicative marks, not swap offers.

## Solana and trust

Seeker Connect requests Solana devnet authorization and an off-chain Ed25519 message signature. No fees or balance required. The browser verifies the Base58 wallet and signature via Web Crypto, optionally comparing SHA-256 against the image. The signature proves control of a key, not the owner's identity, work, time, rate provenance or payment. Times rely on the device clock. Verify the wallet independently. Sharing the photo may expose embedded metadata. A single active shift is saved privately on device; share it before clearing.
