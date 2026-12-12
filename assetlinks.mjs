export function assetLinksForCertificate(value) {
  const certificate = String(value ?? '').trim().toUpperCase()
  if (!certificate) return null
  if (!/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(certificate)) {
    throw new Error('ANDROID_CERT_SHA256 must be 32 colon-separated hex bytes')
  }
  return JSON.stringify([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'com.shiftproof',
      sha256_cert_fingerprints: [certificate],
    },
  }], null, 2) + '\n'
}
