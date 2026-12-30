// backend/samlHandoff.ts
//
// Binds a SAML handoff token to the app that started the sign-in, the way
// PKCE (RFC 7636) binds an OAuth code. The ACS sends the token to the app on
// a custom-scheme link (shuttler://sso?samlToken=…). On Android any installed
// app can register that scheme too, so another app could receive the link and
// exchange the token for the user's session.
//
// With this in place the app makes a random code verifier, sends only its
// SHA-256 (the code challenge) to /saml/:orgSlug/login, and must send the
// verifier itself to /saml/exchange. The challenge rides through the IdP in
// RelayState, so no server state is written before the user signs in.
//
// A token issued without a challenge (app builds from before this change, and
// IdP-initiated sign-ins) is still accepted, so nothing shipped breaks.

import crypto from 'crypto';

/** RelayState query parameter that carries the code challenge. */
export const CODE_CHALLENGE_PARAM = 'cc';

/** base64url of a SHA-256 digest: 43 characters, no padding. */
const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** RFC 7636 verifier: 43–128 unreserved characters. */
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;

export function isValidCodeChallenge(value: unknown): value is string {
  return typeof value === 'string' && CODE_CHALLENGE_PATTERN.test(value);
}

/** The challenge for a verifier: base64url(SHA-256(verifier)). */
export function codeChallengeFor(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

/**
 * The RelayState to send to the IdP: the app's return URL with the code
 * challenge added. An invalid or missing challenge leaves the URL as it is.
 * shuttler://sso plus the challenge is 61 bytes, inside SAML's 80-byte limit.
 */
export function relayStateWithCodeChallenge(returnTo: string, codeChallenge: unknown): string {
  if (!returnTo || !isValidCodeChallenge(codeChallenge)) return returnTo;
  const joiner = returnTo.includes('?') ? '&' : '?';
  return `${returnTo}${joiner}${CODE_CHALLENGE_PARAM}=${codeChallenge}`;
}

/** The code challenge carried in a RelayState, or null when it has none. */
export function codeChallengeFromRelayState(relayState: string | null | undefined): string | null {
  if (!relayState) return null;
  const query = relayState.split('#')[0].split('?')[1];
  if (!query) return null;
  const value = new URLSearchParams(query).get(CODE_CHALLENGE_PARAM);
  return isValidCodeChallenge(value) ? value : null;
}

/**
 * Whether the caller may use a handoff token. A token stored with a challenge
 * needs the matching verifier; one stored without a challenge needs nothing.
 */
export function handoffVerifierAccepted(storedChallenge: unknown, codeVerifier: unknown): boolean {
  if (storedChallenge == null) return true;
  if (!isValidCodeChallenge(storedChallenge)) return false;
  if (typeof codeVerifier !== 'string' || !CODE_VERIFIER_PATTERN.test(codeVerifier)) return false;
  const expected = Buffer.from(storedChallenge);
  const actual = Buffer.from(codeChallengeFor(codeVerifier));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
