// src/auth/startSamlLogin.ts
import * as Crypto from 'expo-crypto';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { SHUTTLER_API_URL } from '../../config';
import { codeVerifierFromBytes, toBase64Url } from '../utils/samlCodeChallenge';
import { SAML_CODE_VERIFIER_STORAGE_KEY } from './samlAuth';

// For iOS: makes the browser session return cleanly
WebBrowser.maybeCompleteAuthSession?.();

/**
 * Makes and stores a fresh code verifier, and returns its challenge. Stored,
 * not held in memory, so a sign-in still completes if Android kills the app
 * while the browser is open. Null if this fails: sign-in then goes ahead
 * unbound, as in earlier builds.
 */
async function newCodeChallenge(): Promise<string | null> {
  try {
    const verifier = codeVerifierFromBytes(Crypto.getRandomBytes(32));
    await SecureStore.setItemAsync(SAML_CODE_VERIFIER_STORAGE_KEY, verifier);
    const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, {
      encoding: Crypto.CryptoEncoding.BASE64,
    });
    return toBase64Url(digest);
  } catch (e) {
    console.warn('[sso] could not create a code verifier; signing in without one', e);
    return null;
  }
}

export async function startSamlLogin(orgSlug?: string): Promise<string | null> {
  if (!SHUTTLER_API_URL) {
    throw new Error('Missing SHUTTLER_API_URL in config/.env');
  }

  const slug = orgSlug ?? process.env.EXPO_PUBLIC_SAML_ORG_SLUG ?? '';
  const samlLoginUrl = `${SHUTTLER_API_URL}/saml/${slug}/login`;

  // Use a runtime-aware callback URL so this works in Expo Go/dev client and standalone builds.
  const returnTo = Linking.createURL('sso');
  const joiner = samlLoginUrl.includes('?') ? '&' : '?';
  // The backend binds the handoff token to this challenge, so another app
  // that registers the shuttler:// scheme can't exchange it (Android).
  const codeChallenge = await newCodeChallenge();
  const loginUrl =
    `${samlLoginUrl}${joiner}returnTo=${encodeURIComponent(returnTo)}` +
    (codeChallenge ? `&codeChallenge=${codeChallenge}` : '');

  // Use auth-session mode so the browser closes when redirected to the app scheme.
  // preferEphemeralSession: true ensures no IdP session cookies carry over between
  // users on the same device — critical for driver account switching.
  const result = await WebBrowser.openAuthSessionAsync(loginUrl, returnTo, {
    preferEphemeralSession: true,
  });

  if (result.type === 'success') {
    return result.url;
  }

  if (result.type === 'cancel' || result.type === 'dismiss') {
    return null;
  }

  throw new Error(`SSO did not complete (result: ${result.type}).`);
}
