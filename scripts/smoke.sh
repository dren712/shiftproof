#!/usr/bin/env bash
# Usage: scripts/smoke.sh https://HOST [path/to/Shiftproof.apk]
# Checks the public server and, if given, that the APK was built for it and signed with the listed certificate.
set -u
base="${1:?pass the public https:// base URL}"; apk="${2:-}"; fail=0
ok() { echo "PASS  $1"; }; bad() { echo "FAIL  $1"; fail=1; }
st() { curl -s -m 20 -o /dev/null -w '%{http_code} %{content_type}' "$base$1"; }

[[ "$base" =~ ^https://[A-Za-z0-9.-]+$ ]] && ok "URL is https with no path or trailing slash" || bad "URL must match https://host (the Gradle build enforces this)"
[[ "$(st /)" == 200\ text/html* ]] && ok "/ serves the verifier" || bad "/ -> $(st /)"
curl -s -m 20 "$base/" | grep -q 'CoinGecko API' && ok "verifier shows CoinGecko attribution" || bad "attribution missing on /"
[[ "$(st /favicon.ico)" == 200\ image/* ]] && ok "/favicon.ico (wallet identity icon)" || bad "/favicon.ico -> $(st /favicon.ico)"
[[ "$(st /nope)" == 404* ]] && ok "unknown path is 404" || bad "/nope -> $(st /nope)"
[[ "$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST "$base/rates")" == 405 ]] && ok "POST /rates refused" || bad "POST /rates not refused"

rates="$(curl -s -m 20 "$base/rates")"
age="$(node -e 'const r=JSON.parse(process.argv[1]);if(!["usd","inr","eur","gbp"].every(k=>r[k]>0))process.exit(1);console.log(Math.round(Date.now()/1000-r.last_updated_at))' "$rates" 2>/dev/null)" \
  && { [[ "$age" -le 300 && "$age" -ge -30 ]] && ok "/rates fresh (mark is ${age}s old)" || bad "/rates mark is ${age}s old; the app refuses it"; } \
  || bad "/rates did not return four positive prices: ${rates:0:80}"
# Twenty calls in a row must all answer: the server cache, not CoinGecko, absorbs the burst.
n=0; for _ in $(seq 20); do [[ "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$base/rates")" == 200 ]] && n=$((n+1)); done
[[ $n == 20 ]] && ok "20/20 repeated /rates calls answered" || bad "only $n/20 repeated /rates calls answered (upstream rate limit? set COINGECKO_API_KEY)"

al="$(curl -s -m 20 -o /tmp/assetlinks.$$ -w '%{http_code} %{content_type} %{num_redirects}' "$base/.well-known/assetlinks.json")"
[[ "$al" == "200 application/json"*" 0" ]] && ok "assetlinks.json: 200, application/json, no redirect" || bad "assetlinks.json -> $al"
listed="$(node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(s.filter(x=>x.target.package_name==="com.shiftproof"&&x.relation.includes("delegate_permission/common.handle_all_urls")).flatMap(x=>x.target.sha256_cert_fingerprints).join(" "))' /tmp/assetlinks.$$ 2>/dev/null)"
[[ -n "$listed" ]] && ok "assetlinks.json lists com.shiftproof" || bad "assetlinks.json has no com.shiftproof statement"
if [[ "$base" != *localhost* ]]; then
  g="$(curl -s -m 20 "https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=$base&relation=delegate_permission/common.handle_all_urls")"
  grep -q '"packageName": "com.shiftproof"' <<<"$g" && ok "Google Digital Asset Links API resolves the statement" || bad "Google Digital Asset Links API does not see the statement"
fi

if [[ -n "$apk" ]]; then
  bt="$(ls -d "${ANDROID_HOME:?set ANDROID_HOME}"/build-tools/* | sort -V | tail -1)"
  cert="$("$bt/apksigner" verify --print-certs "$apk" 2>/dev/null | sed -n 's/.*certificate SHA-256 digest: //p' | head -1 | tr a-f A-F | sed 's/../&:/g; s/:$//')"
  [[ -n "$cert" ]] && ok "APK signature verifies ($cert)" || bad "APK is unsigned or invalid"
  [[ "$cert" != "" && " $listed " == *" $cert "* ]] && ok "APK certificate is the one in assetlinks.json" || bad "APK certificate is not listed in assetlinks.json"
  urls="$(unzip -p "$apk" 'classes*.dex' | strings | grep -oE 'https?://[A-Za-z0-9.:-]+/rates' | sort -u)"
  [[ "$urls" == "$base/rates" ]] && ok "APK calls $base/rates" || bad "APK calls: ${urls:-nothing found}"
  "$bt/aapt2" dump badging "$apk" | grep -q "application-debuggable" && bad "APK is debuggable (debug build)" || ok "APK is a release build"
  echo "SHA-256 for the release notes: $(sha256sum "$apk" | cut -d' ' -f1)"
fi
rm -f /tmp/assetlinks.$$
[[ $fail == 0 ]] && echo "All checks passed" || { echo "Some checks failed"; exit 1; }
