// src/utils/samlCodeChallenge.ts
//
// Pure helpers for the SAML handoff code verifier (see backend/samlHandoff.ts).
// The app keeps a random verifier and sends only its SHA-256, base64url
// encoded, when it starts SSO. The backend then exchanges the handoff token
// only for a caller that also sends the verifier.

/** Hex of random bytes: [0-9a-f] is a valid RFC 7636 verifier alphabet. */
export function codeVerifierFromBytes(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** base64 → base64url without padding, the encoding RFC 7636 uses for S256. */
export function toBase64Url(base64: string): string {
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
