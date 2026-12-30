// __tests__/backend.samlHandoff.test.ts
import crypto from 'crypto';
import {
  codeChallengeFor,
  codeChallengeFromRelayState,
  handoffVerifierAccepted,
  isValidCodeChallenge,
  relayStateWithCodeChallenge,
} from '../backend/samlHandoff';
import { codeVerifierFromBytes, toBase64Url } from '../src/utils/samlCodeChallenge';

const verifier = codeVerifierFromBytes(crypto.randomBytes(32));
const challenge = codeChallengeFor(verifier);

describe('app and backend agree on the challenge', () => {
  it('makes a 64-character hex verifier from 32 bytes', () => {
    expect(verifier).toMatch(/^[0-9a-f]{64}$/);
    expect(codeVerifierFromBytes(Uint8Array.from([0, 15, 255]))).toBe('000fff');
  });

  it('matches the RFC 7636 S256 example', () => {
    expect(codeChallengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'))
      .toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('gives the same challenge from the app\'s base64 digest', () => {
    // The app gets base64 from expo-crypto and converts it with toBase64Url.
    const base64 = crypto.createHash('sha256').update(verifier).digest('base64');
    expect(toBase64Url(base64)).toBe(challenge);
    expect(isValidCodeChallenge(challenge)).toBe(true);
  });
});

describe('relayStateWithCodeChallenge / codeChallengeFromRelayState', () => {
  it('round-trips the challenge through RelayState', () => {
    const relay = relayStateWithCodeChallenge('shuttler://sso', challenge);
    expect(relay).toBe(`shuttler://sso?cc=${challenge}`);
    // SAML bindings cap RelayState at 80 bytes.
    expect(relay.length).toBeLessThanOrEqual(80);
    expect(codeChallengeFromRelayState(relay)).toBe(challenge);
  });

  it('keeps an existing query string', () => {
    const relay = relayStateWithCodeChallenge('shuttler://sso?x=1', challenge);
    expect(relay).toBe(`shuttler://sso?x=1&cc=${challenge}`);
    expect(codeChallengeFromRelayState(relay)).toBe(challenge);
  });

  it('leaves RelayState alone without a valid challenge (older app builds)', () => {
    expect(relayStateWithCodeChallenge('shuttler://sso', undefined)).toBe('shuttler://sso');
    expect(relayStateWithCodeChallenge('shuttler://sso', 'short')).toBe('shuttler://sso');
    expect(relayStateWithCodeChallenge('shuttler://sso', ['a', 'b'])).toBe('shuttler://sso');
    expect(relayStateWithCodeChallenge('', challenge)).toBe('');
  });

  it('finds no challenge where there is none or it is malformed', () => {
    expect(codeChallengeFromRelayState('')).toBeNull();
    expect(codeChallengeFromRelayState(null)).toBeNull();
    expect(codeChallengeFromRelayState('shuttler://sso')).toBeNull();
    expect(codeChallengeFromRelayState('shuttler://sso?cc=not-a-challenge')).toBeNull();
  });
});

describe('handoffVerifierAccepted', () => {
  it('accepts a token without a challenge with or without a verifier', () => {
    expect(handoffVerifierAccepted(null, undefined)).toBe(true);
    expect(handoffVerifierAccepted(undefined, verifier)).toBe(true);
  });

  it('accepts the matching verifier', () => {
    expect(handoffVerifierAccepted(challenge, verifier)).toBe(true);
  });

  it('rejects a bound token without the right verifier', () => {
    expect(handoffVerifierAccepted(challenge, undefined)).toBe(false);
    expect(handoffVerifierAccepted(challenge, '')).toBe(false);
    expect(handoffVerifierAccepted(challenge, codeVerifierFromBytes(crypto.randomBytes(32)))).toBe(false);
    // The challenge itself is not the verifier.
    expect(handoffVerifierAccepted(challenge, challenge)).toBe(false);
    expect(handoffVerifierAccepted(challenge, { verifier })).toBe(false);
  });

  it('rejects when the stored challenge is malformed', () => {
    expect(handoffVerifierAccepted('garbage', verifier)).toBe(false);
    expect(handoffVerifierAccepted(42, verifier)).toBe(false);
  });
});
