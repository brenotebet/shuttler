// screens/AuthScreen.tsx
//
// Step 2 of the login flow. Renders the correct auth panel based on the
// selected org's authMethod: SAML or email/password.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TextInput, TouchableOpacity, View } from 'react-native'
import { Text } from '../components/Text';
import { type RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { signInWithEmailAndPassword, signOut, PhoneAuthProvider, signInWithCredential, signInWithPhoneNumber, GoogleAuthProvider, OAuthProvider } from 'firebase/auth';
import { doc, getDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import * as Google from 'expo-auth-session/providers/google';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import Constants from 'expo-constants';
import { FirebaseRecaptchaVerifierModal } from 'expo-firebase-recaptcha';
import { app } from '../firebase/firebaseconfig';
import * as Linking from 'expo-linking';
import { RootStackParamList } from '../navigation/StackNavigator';
import ScreenContainer from '../components/ScreenContainer';
import AppButton from '../components/AppButton';
import InfoBanner from '../components/InfoBanner';
import { useOrg } from '../src/org/OrgContext';
import { useOrgTheme } from '../src/org/useOrgTheme';
import { persistSamlHandoffFromUrl, trySamlHandoffLogin } from '../src/auth/samlAuth';
import { startSamlLogin } from '../src/auth/startSamlLogin';
import { showAlert } from '../src/utils/alerts';
import { showToast } from '../src/components/Toast';
import ErrorBanner from '../src/components/ErrorBanner';
import { auth, db } from '../firebase/firebaseconfig';
import { SHUTTLER_API_URL, GOOGLE_WEB_CLIENT_ID, GOOGLE_IOS_CLIENT_ID, GOOGLE_ANDROID_CLIENT_ID } from '../config';
import { markSocialSignInPending, clearSocialSignInPending } from '../src/auth/socialSignInPending';
import {
  PRIMARY_COLOR,
  DANGER_COLOR,
  WHITE,
  BLACK,
  GRAY_50,
  GRAY_100,
  GRAY_200,
  GRAY_400,
  GRAY_500,
  GRAY_600,
  GRAY_700,
  GRAY_900,
} from '../src/constants/theme';
import { borderRadius, cardShadow, spacing } from '../src/styles/common';
import Icon from 'react-native-vector-icons/MaterialIcons';
import PhoneInput, { isValidE164 } from '../src/components/PhoneInput';
import ParentApplicationForm, { type ParentApplication } from '../src/components/ParentApplicationForm';
import { PASSWORD_RULES } from '../src/utils/passwordPolicy';

type Nav = NativeStackNavigationProp<RootStackParamList, 'Auth'>;
type RouteT = RouteProp<RootStackParamList, 'Auth'>;

// ---- SAML Panel ----

// SSO errors carry internal/technical detail (exchange failures, Firebase
// custom-token mismatches, IdP cancellations) meant for logs, not end users.
// Map the known cases to plain copy and log the raw message for diagnosis.
function friendlySsoError(e: any): string {
  const message = typeof e?.message === 'string' ? e.message : '';
  console.error('[SSO] sign-in error', message || e);

  if (message.includes('Invalid or expired SAML handoff token') || message.includes('Missing SAML handoff token')) {
    return 'Your sign-in link expired. Please try signing in again.';
  }
  if (message.includes('did not complete') || message.toLowerCase().includes('cancel')) {
    return 'Sign-in was cancelled or did not finish. Please try again.';
  }
  if (message.includes('Failed to exchange SAML handoff token') || message.includes('Firebase sign-in failed')) {
    return "We couldn't complete sign-in with your organization's SSO. Please try again — if it keeps happening, contact your administrator.";
  }
  return 'Something went wrong signing you in. Please try again.';
}

function SamlPanel({ orgSlug }: { orgSlug: string }) {
  const [isChecking, setIsChecking] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => { isMounted.current = false; };
  }, []);

  useEffect(() => {
    // Try completing a pending SAML handoff on mount (e.g. after deep link redirect)
    (async () => {
      try {
        await trySamlHandoffLogin();
      } catch {
        // No pending token — that's fine
      } finally {
        if (isMounted.current) setIsChecking(false);
      }
    })();

    const sub = Linking.addEventListener('url', async ({ url }) => {
      await persistSamlHandoffFromUrl(url);
      try {
        await trySamlHandoffLogin(url);
      } catch (e: any) {
        showAlert(friendlySsoError(e), 'Sign In Error');
      }
    });

    return () => sub.remove();
  }, []);

  const handleSso = useCallback(async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      const redirectUrl = await startSamlLogin(orgSlug);
      if (!redirectUrl) return;
      await persistSamlHandoffFromUrl(redirectUrl);
      const ok = await trySamlHandoffLogin(redirectUrl);
      if (!ok) throw new Error('SSO finished but sign-in did not complete. Please try again.');
    } catch (e: any) {
      showAlert(friendlySsoError(e), 'Sign In Error');
    } finally {
      if (isMounted.current) setIsSubmitting(false);
    }
  }, [isSubmitting, orgSlug]);

  return (
    <>
      <InfoBanner
        icon="lightbulb-outline"
        title="Sign in with your organization SSO"
        description="You'll be redirected to your organization's identity provider to authenticate."
        style={styles.banner}
      />
      <View style={styles.card}>
        {isChecking && <ActivityIndicator style={styles.loadingIndicator} size="small" />}
        <AppButton
          label={isSubmitting ? 'Please wait…' : 'Continue with SSO'}
          onPress={handleSso}
          style={styles.primaryButton}
          disabled={isChecking || isSubmitting}
        />
      </View>
    </>
  );
}

// ---- Email Panel ----

type FieldErrors = Partial<Record<
  'firstName' | 'lastName' | 'phone' | 'email' | 'password' | 'confirmPassword',
  string
>>;

const STRENGTH_LABELS = ['', 'Weak', 'Fair', 'Good', 'Strong', 'Very strong'];
const STRENGTH_COLORS = [GRAY_200, DANGER_COLOR, '#f97316', '#eab308', '#22c55e', PRIMARY_COLOR];

function PasswordStrengthBar({ score }: { score: number }) {
  return (
    <View style={styles.strengthWrap}>
      <View style={styles.strengthBar}>
        {[1, 2, 3, 4, 5].map((i) => (
          <View
            key={i}
            style={[
              styles.strengthSegment,
              { backgroundColor: i <= score ? STRENGTH_COLORS[score] : GRAY_200 },
            ]}
          />
        ))}
      </View>
      {score > 0 && (
        <Text style={[styles.strengthLabel, { color: STRENGTH_COLORS[score] }]}>
          {STRENGTH_LABELS[score]}
        </Text>
      )}
    </View>
  );
}

function PasswordInput({
  value,
  onChangeText,
  placeholder,
  error,
  label,
  showRequirements,
}: {
  value: string;
  onChangeText: (v: string) => void;
  placeholder: string;
  error?: string;
  label?: string;
  showRequirements?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);

  const metCount = PASSWORD_RULES.filter((r) => r.test(value)).length;
  const showReqs = showRequirements && (focused || value.length > 0);

  return (
    <>
      {label ? <Text style={styles.fieldLabel}>{label}</Text> : null}
      <View style={[styles.passwordRow, error ? styles.inputError : null]}>
        <TextInput
          style={styles.passwordInput}
          placeholder={placeholder}
          value={value}
          onChangeText={onChangeText}
          secureTextEntry={!visible}
          autoCapitalize="none"
          autoCorrect={false}
          placeholderTextColor={GRAY_400}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        />
        <TouchableOpacity onPress={() => setVisible((v) => !v)} hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}>
          <Icon name={visible ? 'visibility-off' : 'visibility'} size={20} color={GRAY_400} />
        </TouchableOpacity>
      </View>
      {showReqs && (
        <View style={styles.reqList}>
          <PasswordStrengthBar score={metCount} />
          {PASSWORD_RULES.map((rule) => {
            const met = rule.test(value);
            return (
              <View key={rule.key} style={styles.reqRow}>
                <Icon
                  name={met ? 'check-circle' : 'radio-button-unchecked'}
                  size={13}
                  color={met ? PRIMARY_COLOR : GRAY_400}
                />
                <Text style={[styles.reqText, met && styles.reqTextMet]}>{rule.label}</Text>
              </View>
            );
          })}
        </View>
      )}
      {error ? <Text style={styles.errorText}>{error}</Text> : null}
    </>
  );
}

function EmailPanel({ orgSlug, orgId, initialEmail, adminOnly }: { orgSlug: string; orgId: string; initialEmail?: string; adminOnly?: boolean }) {
  const { org } = useOrg();
  const { primaryColor } = useOrgTheme();
  const [mode, setMode] = useState<'signin' | 'signup'>(initialEmail ? 'signup' : 'signin');

  // ---- Google Sign-In ----
  const [, googleResponse, promptGoogleAsync] = Google.useIdTokenAuthRequest({
    clientId: GOOGLE_WEB_CLIENT_ID || undefined,
    iosClientId: GOOGLE_IOS_CLIENT_ID || undefined,
    androidClientId: GOOGLE_ANDROID_CLIENT_ID || undefined,
  });
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState(initialEmail ?? '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [isSocialLoading, setIsSocialLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Shared post-auth handler for Google and Apple sign-in.
  // User doc creation is fully delegated to the backend so Admin SDK handles
  // the Firestore write — the client-side Firestore security rule for user doc
  // creation calls orgIsActive(), which requires existing membership to read
  // the org doc, creating a deadlock for brand-new users.
  const completeSocialSignIn = useCallback(async (
    firebaseUser: import('firebase/auth').User,
  ) => {
    // Detect multi-org: user already has a claim for a different org.
    let claimedOrgId: string | undefined;
    try {
      const tokenResult = await firebaseUser.getIdTokenResult();
      claimedOrgId = tokenResult.claims.orgId as string | undefined;
    } catch {}
    const isAddingToExistingAccount = !!(claimedOrgId && claimedOrgId !== orgId);

    const token = await firebaseUser.getIdToken();
    const res = await fetch(`${SHUTTLER_API_URL}/auth/social/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ orgId }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body?.error ?? 'Failed to complete sign-in. Please try again.');
    }
    const { isNew } = await res.json();

    if (isNew) {
      showToast(
        isAddingToExistingAccount
          ? (org?.name ? `Added to ${org.name}!` : 'Added to organization!')
          : 'Account created! Welcome to Shuttler.',
        'success',
      );
    }
  }, [orgId, org?.name]);

  // React to Google OAuth response
  useEffect(() => {
    if (googleResponse?.type !== 'success') {
      if (googleResponse?.type === 'error') {
        setFormError('Google sign-in was cancelled or failed. Please try again.');
      }
      return;
    }
    const idToken = (googleResponse as any).params?.id_token;
    if (!idToken) {
      setFormError('Google did not return a token. Please try again.');
      return;
    }

    setIsSocialLoading(true);
    const credential = GoogleAuthProvider.credential(idToken);
    // Mark pending BEFORE signInWithCredential so AuthProvider's snapshot
    // doesn't evict the user while the user doc is being created.
    markSocialSignInPending();
    (async () => {
      try {
        const result = await signInWithCredential(auth, credential);
        await completeSocialSignIn(result.user);
      } catch (e: any) {
        // Ensure clean auth state — no half-authenticated user stuck in memory.
        await signOut(auth).catch(() => {});
        const msg =
          e?.code === 'auth/account-exists-with-different-credential'
            ? 'An account already exists with this email using a different sign-in method.'
            : e?.code === 'auth/invalid-credential'
            ? 'Google sign-in failed — please try again. If the problem persists, contact support.'
            : e?.message ?? 'Google sign-in failed.';
        // showAlert persists across navigation (rendered at root), so the user
        // sees it even if they're sent back to OrgSelector.
        showAlert(msg, 'Sign In Failed');
      } finally {
        clearSocialSignInPending();
        setIsSocialLoading(false);
      }
    })();
  }, [googleResponse, completeSocialSignIn]);

  const handleAppleSignIn = useCallback(async () => {
    setIsSocialLoading(true);
    setFormError(null);
    try {
      const nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      const hashedNonce = await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        nonce,
      );
      const appleCredential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
        nonce: hashedNonce,
      });
      if (!appleCredential.identityToken) {
        throw new Error('Apple did not return a sign-in token. Please try again.');
      }
      const provider = new OAuthProvider('apple.com');
      const firebaseCredential = provider.credential({
        idToken: appleCredential.identityToken,
        rawNonce: nonce,
      });
      // Mark pending BEFORE signInWithCredential so AuthProvider's snapshot
      // doesn't evict the user while the user doc is being created.
      markSocialSignInPending();
      const result = await signInWithCredential(auth, firebaseCredential);
      await completeSocialSignIn(result.user);
    } catch (e: any) {
      // Ensure clean auth state — no half-authenticated user stuck in memory.
      await signOut(auth).catch(() => {});
      if (e?.code === 'ERR_REQUEST_CANCELED') return;
      const msg =
        e?.code === 'auth/account-exists-with-different-credential'
          ? 'An account already exists with this email using a different sign-in method.'
          : e?.code === 'auth/invalid-credential'
          ? 'Apple sign-in failed — invalid credential. Please try again.'
          : e?.code === 'auth/user-disabled'
          ? 'This account has been disabled. Contact support for help.'
          : e?.message ?? 'Apple sign-in failed. Please try again.';
      // showAlert persists across navigation (rendered at root), so the user
      // sees it even if they're sent back to OrgSelector.
      showAlert(msg, 'Sign In Failed');
    } finally {
      clearSocialSignInPending();
      setIsSocialLoading(false);
    }
  }, [completeSocialSignIn]);

  const switchMode = (next: 'signin' | 'signup') => {
    setMode(next);
    setErrors({});
    setFormError(null);
    setFirstName('');
    setLastName('');
    setPhone('');
    setPassword('');
    setConfirmPassword('');
    setAgreedToTerms(false);
  };

  const validate = (): boolean => {
    const errs: FieldErrors = {};
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const phoneRegex = /^\+?[\d\s\-(). ]{7,15}$/;

    if (!email.trim() || !emailRegex.test(email.trim())) {
      errs.email = 'Enter a valid email address.';
    }
    if (!password) {
      errs.password = 'Password is required.';
    } else if (mode === 'signup') {
      const unmet = PASSWORD_RULES.filter((r) => !r.test(password));
      if (unmet.length > 0) {
        errs.password = `Password must include: ${unmet.map((r) => r.label.toLowerCase()).join(', ')}.`;
      }
    } else if (password.length < 8) {
      errs.password = 'Password must be at least 8 characters.';
    }

    if (mode === 'signup') {
      if (!firstName.trim()) errs.firstName = 'First name is required.';
      if (!lastName.trim()) errs.lastName = 'Last name is required.';
      if (!phone.trim()) {
        errs.phone = 'Phone number is required.';
      } else if (!phoneRegex.test(phone.trim())) {
        errs.phone = 'Enter a valid phone number.';
      }
      if (!confirmPassword) {
        errs.confirmPassword = 'Please confirm your password.';
      } else if (password !== confirmPassword) {
        errs.confirmPassword = 'Passwords do not match.';
      }
    }

    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSignIn = useCallback(async () => {
    setFormError(null);
    if (!validate()) return;
    setIsSubmitting(true);
    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);

      // Read token claims NOW while we're definitively authenticated.
      // Doing this before getDoc avoids a race where AuthProvider's snapshot
      // fires permission-denied and signs the user out before we can read claims.
      let claimedOrgId: string | undefined;
      try {
        const tokenResult = await cred.user.getIdTokenResult();
        claimedOrgId = tokenResult.claims.orgId as string | undefined;
      } catch {}

      // Verify this account belongs to the selected org.
      const userRef = doc(db, 'orgs', orgId, 'users', cred.user.uid);
      let memberExists = false;
      let memberRole: unknown;
      try {
        const snap = await getDoc(userRef);
        memberExists = snap.exists();
        memberRole = snap.data()?.role;
      } catch {
        // permission-denied — not a member of this org
      }

      // The phone-org email escape hatch is for admins only — a member with a
      // leftover email/password account must not use it to skip phone sign-in.
      if (memberExists && adminOnly && memberRole !== 'admin') {
        await signOut(auth);
        showAlert('Email sign-in is only available to administrators. Please use phone sign-in.', 'Admins Only');
        return;
      }

      if (!memberExists) {
        // Build the message before signing out so we always have the right copy.
        let message = "You don't have an account with this organization. Ask your administrator to add you.";
        let title = 'Access Denied';
        if (claimedOrgId && claimedOrgId !== orgId) {
          try {
            const orgRes = await fetch(`${SHUTTLER_API_URL}/orgs/by-id/${claimedOrgId}`);
            if (orgRes.ok) {
              const otherOrg = await orgRes.json();
              message = `Your account is registered with "${otherOrg.name}". Go back and select that organization, or create a new account here.`;
              title = 'Wrong Organization';
            }
          } catch {}
        }
        await signOut(auth);
        showAlert(message, title);
        return;
      }

      await updateDoc(userRef, { lastLoginAt: serverTimestamp() }).catch(() => {});
      // Success — AuthProvider's snapshot resolves the role.
      // StackNavigator routes to EmailVerificationScreen if email is not yet verified.
    } catch (e: any) {
      const msg =
        e?.code === 'auth/invalid-credential' || e?.code === 'auth/wrong-password'
          ? 'Incorrect email or password.'
          : e?.code === 'auth/user-not-found'
          ? 'No account found with that email.'
          : e?.message ?? 'Sign in failed.';
      setFormError(msg);
    } finally {
      setIsSubmitting(false);
    }
  }, [email, password, orgId, adminOnly]);

  const handleSignUp = useCallback(async () => {
    setFormError(null);
    if (!validate()) return;
    if (!agreedToTerms) {
      setFormError('Please accept the Terms of Service and Privacy Policy to continue.');
      return;
    }
    setIsSubmitting(true);
    const displayName = `${firstName.trim()} ${lastName.trim()}`;
    let joiningExistingAccount = false;
    try {
      const register = (idToken?: string) => fetch(`${SHUTTLER_API_URL}/auth/email/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          orgSlug,
          email: email.trim(),
          password,
          displayName,
          phone: phone.trim(),
          agreedToTerms: true,
        }),
      });
      let res = await register();
      let body = await res.json();

      if (res.status === 409 && body?.code === 'account_exists') {
        // This email already has a login (e.g. from another org). The backend
        // won't touch an existing account without proof of ownership, so sign
        // in with the entered password and retry with the ID token — that adds
        // this org to the existing account.
        joiningExistingAccount = true;
        // Keep AuthProvider from evicting the user before the membership doc exists.
        markSocialSignInPending();
        const cred = await signInWithEmailAndPassword(auth, email.trim(), password).catch(() => null);
        if (!cred) {
          setFormError('An account with that email already exists. Enter its existing password to add this organization, or use "Forgot password?" on the Sign In tab.');
          return;
        }
        res = await register(await cred.user.getIdToken());
        body = await res.json();
        if (!res.ok) {
          await signOut(auth).catch(() => {});
          throw new Error(body?.error ?? 'Registration failed.');
        }
        // Refresh so the token carries the orgId claim the backend just set.
        await cred.user.getIdToken(true);
        showToast(org?.name ? `Added to ${org.name}!` : 'Added to organization!', 'success');
        return;
      }

      if (!res.ok) throw new Error(body?.error ?? 'Registration failed.');
      await signInWithEmailAndPassword(auth, email.trim(), password);
      if (auth.currentUser) {
        // Send branded verification email via backend instead of Firebase default
        const token = await auth.currentUser.getIdToken();
        fetch(`${SHUTTLER_API_URL}/auth/send-verification`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => {}); // fire-and-forget; user can resend from EmailVerificationScreen
        showToast('Account created! Check your email to verify your address.', 'success');
      }
    } catch (e: any) {
      const msg =
        e?.message?.includes('already') || e?.message?.includes('email-already-in-use')
          ? 'An account with that email already exists. Try signing in instead.'
          : e?.message ?? 'Registration failed. Please try again.';
      setFormError(msg);
    } finally {
      if (joiningExistingAccount) clearSocialSignInPending();
      setIsSubmitting(false);
    }
  }, [email, password, firstName, lastName, phone, confirmPassword, agreedToTerms, orgSlug, mode, org?.name]);

  const handleForgotPassword = useCallback(async () => {
    const trimmed = email.trim();
    if (!trimmed) {
      setFormError('Enter your email address above, then tap "Forgot password?".');
      return;
    }
    try {
      const res = await fetch(`${SHUTTLER_API_URL}/auth/send-password-reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmed }),
      });
      if (res.status === 429) {
        setFormError('Too many reset requests. Please wait a minute and try again.');
        return;
      }
      // Success is generic — the endpoint never reveals whether the email exists
      if (res.ok) {
        showToast(`If an account exists for ${trimmed}, a reset link has been sent.`, 'success');
      } else {
        throw new Error(`Server error ${res.status}`);
      }
    } catch (e: any) {
      setFormError(e?.message ?? 'Failed to send reset email.');
    }
  }, [email]);

  return (
    <View style={styles.card}>
      <ErrorBanner message={formError} onDismiss={() => setFormError(null)} />
      {adminOnly ? (
        <View style={styles.founderBanner}>
          <Icon name="admin-panel-settings" size={18} color={primaryColor} />
          <Text style={styles.founderBannerText}>
            Admin sign-in only — parents use phone sign-in
          </Text>
        </View>
      ) : initialEmail ? (
        <View style={styles.founderBanner}>
          <Icon name="admin-panel-settings" size={18} color={primaryColor} />
          <Text style={styles.founderBannerText}>
            Creating your admin account for <Text style={{ fontWeight: '700' }}>{initialEmail}</Text>
          </Text>
        </View>
      ) : (
        <View style={styles.tabRow}>
          <TouchableOpacity
            style={[styles.tab, mode === 'signin' && styles.tabActive, mode === 'signin' && { borderBottomColor: primaryColor }]}
            onPress={() => switchMode('signin')}
          >
            <Text style={[styles.tabText, mode === 'signin' && styles.tabTextActive, mode === 'signin' && { color: primaryColor }]}>Sign In</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tab, mode === 'signup' && styles.tabActive, mode === 'signup' && { borderBottomColor: primaryColor }]}
            onPress={() => switchMode('signup')}
          >
            <Text style={[styles.tabText, mode === 'signup' && styles.tabTextActive, mode === 'signup' && { color: primaryColor }]}>Create Account</Text>
          </TouchableOpacity>
        </View>
      )}

      {mode === 'signup' && (
        <>
          <View style={styles.nameRow}>
            <View style={styles.nameField}>
              <Text style={styles.fieldLabel}>First name</Text>
              <TextInput
                style={[styles.input, errors.firstName ? styles.inputError : null]}
                placeholder="Jane"
                value={firstName}
                onChangeText={setFirstName}
                autoCapitalize="words"
                autoCorrect={false}
                placeholderTextColor={GRAY_400}
              />
              {errors.firstName ? <Text style={styles.errorText}>{errors.firstName}</Text> : null}
            </View>
            <View style={styles.nameField}>
              <Text style={styles.fieldLabel}>Last name</Text>
              <TextInput
                style={[styles.input, errors.lastName ? styles.inputError : null]}
                placeholder="Doe"
                value={lastName}
                onChangeText={setLastName}
                autoCapitalize="words"
                autoCorrect={false}
                placeholderTextColor={GRAY_400}
              />
              {errors.lastName ? <Text style={styles.errorText}>{errors.lastName}</Text> : null}
            </View>
          </View>

          <View style={styles.fieldGroup}>
            <Text style={styles.fieldLabel}>Phone number</Text>
            <PhoneInput
              value={phone}
              onChange={setPhone}
              error={!!errors.phone}
            />
            {errors.phone
              ? <Text style={styles.errorText}>{errors.phone}</Text>
              : <Text style={styles.fieldHint}>Used for account recovery and ride notifications.</Text>}
          </View>
        </>
      )}

      <View style={styles.fieldGroup}>
        <Text style={styles.fieldLabel}>Email address</Text>
        <TextInput
          style={[styles.input, errors.email ? styles.inputError : null, initialEmail ? styles.inputLocked : null]}
          placeholder="you@example.com"
          value={email}
          onChangeText={initialEmail ? undefined : setEmail}
          editable={!initialEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          placeholderTextColor={GRAY_400}
        />
        {errors.email
          ? <Text style={styles.errorText}>{errors.email}</Text>
          : initialEmail
            ? <Text style={styles.fieldHint}>This is your founder email and will be your admin login.</Text>
            : mode === 'signup'
              ? <Text style={styles.fieldHint}>Use your school or work email. This will be your login.</Text>
              : null}
      </View>

      <PasswordInput
        value={password}
        onChangeText={setPassword}
        placeholder="••••••••"
        error={errors.password}
        label="Password"
        showRequirements={mode === 'signup'}
      />

      {mode === 'signup' && (
        <PasswordInput
          value={confirmPassword}
          onChangeText={setConfirmPassword}
          placeholder="••••••••"
          error={errors.confirmPassword}
          label="Confirm password"
        />
      )}

      {mode === 'signup' && (
        <TouchableOpacity
          style={styles.termsRow}
          onPress={() => setAgreedToTerms((v) => !v)}
          activeOpacity={0.8}
        >
          <Icon
            name={agreedToTerms ? 'check-box' : 'check-box-outline-blank'}
            size={22}
            color={agreedToTerms ? primaryColor : GRAY_400}
          />
          <Text style={styles.termsText}>
            I agree to Shuttler's{' '}
            <Text
              style={[styles.termsLink, { color: primaryColor }]}
              onPress={() => Linking.openURL('https://shuttler.net/terms')}
            >
              Terms of Service
            </Text>
            {' '}and{' '}
            <Text
              style={[styles.termsLink, { color: primaryColor }]}
              onPress={() => Linking.openURL('https://shuttler.net/privacy')}
            >
              Privacy Policy
            </Text>
          </Text>
        </TouchableOpacity>
      )}

      <AppButton
        label={isSubmitting ? (mode === 'signin' ? 'Signing in…' : 'Creating account…') : mode === 'signin' ? 'Sign In' : 'Create Account'}
        onPress={mode === 'signin' ? handleSignIn : handleSignUp}
        style={styles.primaryButton}
        disabled={isSubmitting}
      />

      {mode === 'signin' && (
        <TouchableOpacity onPress={handleForgotPassword} style={styles.forgotButton}>
          <Text style={[styles.forgotText, { color: primaryColor }]}>Forgot password?</Text>
        </TouchableOpacity>
      )}

      {!adminOnly && (() => {
        // Google/Apple are never offered on the phone-org admin-only escape
        // hatch — the backend rejects them for phone orgs anyway.
        // Apple availability must never depend on the Google config — if the
        // Google client ID is missing from a build, hiding Apple with it would
        // violate App Review guideline 4.8 (Sign in with Apple parity).
        const appleAvailable = Platform.OS === 'ios' && Constants.appOwnership !== 'expo';
        const googleAvailable = !!GOOGLE_WEB_CLIENT_ID;
        if (!appleAvailable && !googleAvailable) return null;
        const providerNames = [googleAvailable && 'Google', appleAvailable && 'Apple']
          .filter(Boolean)
          .join(' and ');
        return (
          <>
            <View style={styles.dividerRow}>
              <View style={styles.dividerLine} />
              <Text style={styles.dividerText}>or</Text>
              <View style={styles.dividerLine} />
            </View>

            <Text style={styles.socialHint}>
              {providerNames} sign-in creates your account automatically — no separate sign-up needed.
            </Text>

            {googleAvailable && (
              <TouchableOpacity
                style={[styles.socialButton, isSocialLoading && styles.socialButtonDisabled]}
                onPress={() => { setFormError(null); promptGoogleAsync(); }}
                disabled={isSocialLoading}
                activeOpacity={0.8}
              >
                <Icon name="login" size={18} color="#4285F4" />
                <Text style={styles.socialButtonText}>Continue with Google</Text>
              </TouchableOpacity>
            )}

            {appleAvailable && (
              <TouchableOpacity
                style={[styles.socialButton, styles.appleButton, isSocialLoading && styles.socialButtonDisabled]}
                onPress={handleAppleSignIn}
                disabled={isSocialLoading}
                activeOpacity={0.8}
              >
                <Icon name="apple" size={18} color={WHITE} />
                <Text style={[styles.socialButtonText, styles.appleButtonText]}>Continue with Apple</Text>
              </TouchableOpacity>
            )}

            <Text style={styles.socialDisclaimer}>
              By continuing with {providerNames.replace(' and ', ' or ')}, you agree to our{' '}
              <Text style={{ color: primaryColor }} onPress={() => Linking.openURL('https://shuttler.net/terms')}>
                Terms
              </Text>
              {' & '}
              <Text style={{ color: primaryColor }} onPress={() => Linking.openURL('https://shuttler.net/privacy')}>
                Privacy Policy
              </Text>
            </Text>
          </>
        );
      })()}
    </View>
  );
}

// ---- Phone Panel ----
// Used for K-12 parent sign-in. Sends an SMS OTP via Firebase Phone Auth.
// First-time users are created with role:'parent' in the org's user collection.
// They first fill in who they are and which children they pick up ("Request
// access") — the school approves them before they can see the bus.

function PhonePanel({ orgId }: { orgId: string }) {
  const { primaryColor } = useOrgTheme();
  const recaptchaVerifier = useRef<FirebaseRecaptchaVerifierModal>(null);
  const [mode, setMode] = useState<'signin' | 'request'>('signin');
  const [application, setApplication] = useState<ParentApplication | null>(null);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [verificationId, setVerificationId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSendCode = useCallback(async () => {
    const cleaned = phoneNumber.trim();
    if (!isValidE164(cleaned)) {
      showAlert('Enter a valid phone number with a country code.', 'Invalid number');
      return;
    }
    setIsSubmitting(true);
    try {
      const result = await signInWithPhoneNumber(auth, cleaned, recaptchaVerifier.current!);
      setVerificationId(result.verificationId);
    } catch (e: any) {
      showAlert(e?.message ?? 'Failed to send code. Check the number and try again.', 'Error');
    } finally {
      setIsSubmitting(false);
    }
  }, [phoneNumber]);

  const handleVerifyCode = useCallback(async () => {
    if (!verificationId || !code.trim()) return;
    setIsSubmitting(true);
    // Mark pending before signInWithCredential so AuthProvider's snapshot doesn't
    // evict the user while the user doc is being created on the backend.
    markSocialSignInPending();
    try {
      const credential = PhoneAuthProvider.credential(verificationId, code.trim());
      const result = await signInWithCredential(auth, credential);

      // Delegate user doc creation + orgId claim to the backend (Admin SDK bypasses
      // Firestore security rules — new users can't create their own doc client-side
      // because orgIsActive() requires existing membership to read the org doc).
      const token = await result.user.getIdToken();
      const res = await fetch(`${SHUTTLER_API_URL}/auth/social/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ orgId, role: 'parent', ...(application ? { application } : {}) }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        if (body?.code === 'application_required') {
          // New to this school but came in through "Sign in" — they need to
          // tell the school who they are first.
          await signOut(auth).catch(() => {});
          setVerificationId(null);
          setCode('');
          setMode('request');
          showAlert(
            "This number isn't registered with the school yet. Tell them who you are and which children you pick up, then verify your number again.",
            'Request access',
          );
          return;
        }
        throw new Error(body?.error ?? 'Failed to complete sign-in. Please try again.');
      }
    } catch (e: any) {
      await signOut(auth).catch(() => {});
      const msg =
        e?.code === 'auth/invalid-verification-code'
          ? 'That code is incorrect. Please try again.'
          : e?.code === 'auth/code-expired'
          ? 'The code expired. Tap "Send Code" to get a new one.'
          : e?.message ?? 'Verification failed.';
      showAlert(msg, 'Error');
    } finally {
      clearSocialSignInPending();
      setIsSubmitting(false);
    }
  }, [verificationId, code, orgId, application]);

  const switchMode = (next: 'signin' | 'request') => {
    setMode(next);
    setVerificationId(null);
    setCode('');
  };

  return (
    <View style={styles.card}>
      <FirebaseRecaptchaVerifierModal
        ref={recaptchaVerifier}
        firebaseConfig={app.options}
        attemptInvisibleVerification
      />

      <View style={styles.tabRow}>
        {([['signin', 'Sign in'], ['request', 'Request access']] as const).map(([key, label]) => (
          <TouchableOpacity
            key={key}
            style={[styles.tab, mode === key && { borderBottomColor: primaryColor, borderBottomWidth: 2 }]}
            onPress={() => switchMode(key)}
            disabled={isSubmitting}
            accessibilityRole="tab"
            accessibilityState={{ selected: mode === key }}
          >
            <Text style={[styles.tabText, mode === key && { color: primaryColor }]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <InfoBanner
        icon="sms"
        title={mode === 'request' ? 'New to this school?' : 'Parent sign-in'}
        description={mode === 'request'
          ? 'Tell the school who you are, then verify your phone number. The school approves you before you can see the bus.'
          : "Enter your phone number and we'll send a one-time code to verify it."}
        style={{ marginBottom: spacing.item }}
      />

      {mode === 'request' && !application ? (
        <ParentApplicationForm
          primaryColor={primaryColor}
          submitting={false}
          submitLabel="Continue"
          onSubmit={setApplication}
        />
      ) : !verificationId ? (
        <>
          <PhoneInput
            value={phoneNumber}
            onChange={setPhoneNumber}
            style={styles.phoneInputRow}
          />
          <AppButton
            label={isSubmitting ? 'Sending…' : 'Send Code'}
            onPress={handleSendCode}
            style={styles.primaryButton}
            disabled={isSubmitting || !isValidE164(phoneNumber)}
          />
        </>
      ) : (
        <>
          <Text style={styles.phoneHint}>
            Code sent to {phoneNumber}
          </Text>
          <TextInput
            style={styles.input}
            placeholder="6-digit code"
            value={code}
            onChangeText={setCode}
            keyboardType="number-pad"
            autoCorrect={false}
            placeholderTextColor={GRAY_400}
          />
          <AppButton
            label={isSubmitting ? 'Verifying…' : 'Verify & Sign In'}
            onPress={handleVerifyCode}
            style={styles.primaryButton}
            disabled={isSubmitting || code.trim().length < 6}
          />
          <TouchableOpacity
            onPress={() => { setVerificationId(null); setCode(''); }}
            style={styles.forgotButton}
          >
            <Text style={[styles.forgotText, { color: primaryColor }]}>Wrong number? Start over</Text>
          </TouchableOpacity>
        </>
      )}
      {mode === 'request' && application && !verificationId && (
        <TouchableOpacity onPress={() => setApplication(null)} style={styles.forgotButton}>
          <Text style={[styles.forgotText, { color: primaryColor }]}>Edit my details</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

// ---- Main AuthScreen ----

export default function AuthScreen() {
  const navigation = useNavigation<Nav>();
  const route = useRoute<RouteT>();
  const { org } = useOrg();
  const { primaryColor } = useOrgTheme();
  const { initialEmail } = route.params;
  const [adminOverride, setAdminOverride] = React.useState(false);

  // Navigating during render is a React anti-pattern (and can double-fire) —
  // redirect from an effect instead and render nothing in the meantime.
  useEffect(() => {
    if (!org) navigation.replace('OrgSelector');
  }, [org, navigation]);

  if (!org) return null;

  const renderContent = () => {
    // Admin escape hatch: when org uses phone auth, admins still need to sign in
    // with email (phone creates a new Firebase UID that wouldn't match their
    // existing admin user doc).
    if (org.authMethod === 'phone' && adminOverride) {
      return (
        <>
          <EmailPanel orgSlug={org.slug} orgId={org.orgId} initialEmail={initialEmail} adminOnly />
          <TouchableOpacity onPress={() => setAdminOverride(false)} style={styles.adminOverrideLink}>
            <Text style={[styles.adminOverrideLinkText, { color: primaryColor }]}>← Back to phone sign-in</Text>
          </TouchableOpacity>
        </>
      );
    }

    switch (org.authMethod) {
      case 'saml':
        // SSO-only, admins included — no email/password escape hatch. If the
        // IdP is misconfigured, Shuttler support fixes or resets the org's
        // auth config from the super-admin panel.
        return (
          <>
            <SamlPanel orgSlug={org.slug} />
            <Text style={styles.samlHelpText}>
              Trouble signing in? Contact your organization's IT help desk.
            </Text>
          </>
        );
      case 'email':
      case 'google':
      case 'email+google':
        return <EmailPanel orgSlug={org.slug} orgId={org.orgId} initialEmail={initialEmail} />;
      case 'phone':
        return (
          <>
            <PhonePanel orgId={org.orgId} />
            <TouchableOpacity onPress={() => setAdminOverride(true)} style={styles.adminOverrideLink}>
              <Text style={styles.adminOverrideLinkText}>Admin sign-in</Text>
            </TouchableOpacity>
          </>
        );
      default:
        return (
          <View style={styles.card}>
            <Text style={styles.unsupportedText}>
              Auth method "{org.authMethod}" is not yet supported in this version.
            </Text>
          </View>
        );
    }
  };

  return (
    <ScreenContainer>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Back to org selector */}
          <TouchableOpacity style={styles.backButton} onPress={() => navigation.replace('OrgSelector')}>
            <Icon name="arrow-back" size={20} color={primaryColor} />
            <Text style={[styles.backText, { color: primaryColor }]}>Change organization</Text>
          </TouchableOpacity>

          {/* Org identity */}
          <View style={styles.orgHeader}>
            {org.logoUrl ? (
              <Image source={{ uri: org.logoUrl }} style={styles.orgLogo} resizeMode="contain" />
            ) : (
              <View style={[styles.orgLogo, styles.orgLogoPlaceholder, { backgroundColor: `${primaryColor}15` }]}>
                <Icon name="directions-bus" size={30} color={primaryColor} />
              </View>
            )}
            <Text style={styles.orgName}>{org.name}</Text>
          </View>

          {renderContent()}
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
    paddingBottom: spacing.section,
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: spacing.item,
    paddingHorizontal: spacing.section,
    gap: 6,
  },
  backText: {
    color: PRIMARY_COLOR,
    fontSize: 14,
  },
  orgHeader: {
    alignItems: 'center',
    paddingTop: spacing.section * 3,
    paddingBottom: spacing.section * 2,
  },
  orgLogo: {
    width: 80,
    height: 80,
    borderRadius: borderRadius.lg,
    marginBottom: spacing.item,
  },
  orgLogoPlaceholder: {
    backgroundColor: GRAY_100,
    justifyContent: 'center',
    alignItems: 'center',
  },
  orgName: {
    fontSize: 24,
    fontWeight: '800',
    color: GRAY_900,
    textAlign: 'center',
    letterSpacing: -0.3,
  },
  banner: {
    marginHorizontal: spacing.section,
    marginBottom: spacing.section,
  },
  card: {
    backgroundColor: WHITE,
    borderRadius: borderRadius.xl,
    padding: spacing.section,
    marginHorizontal: spacing.section,
    ...cardShadow,
  },
  tabRow: {
    flexDirection: 'row',
    marginBottom: spacing.item * 1.5,
    borderBottomWidth: 1.5,
    borderBottomColor: GRAY_100,
  },
  tab: {
    flex: 1,
    paddingVertical: 11,
    alignItems: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
    marginBottom: -1.5,
  },
  tabActive: {
    borderBottomColor: PRIMARY_COLOR,
  },
  tabText: {
    fontSize: 14,
    color: GRAY_400,
    fontWeight: '500',
  },
  tabTextActive: {
    color: PRIMARY_COLOR,
    fontWeight: '700',
  },
  fieldGroup: {
    marginBottom: spacing.item / 2,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: GRAY_700,
    marginBottom: 5,
    letterSpacing: 0.1,
  },
  input: {
    borderWidth: 1,
    borderColor: GRAY_200,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.item,
    paddingVertical: Platform.OS === 'ios' ? 13 : 10,
    fontSize: 15,
    color: GRAY_900,
    backgroundColor: GRAY_50,
    marginBottom: 0,
  },
  inputError: {
    borderColor: DANGER_COLOR,
  },
  inputLocked: {
    backgroundColor: '#f1f5f9',
    color: '#475569',
  },
  founderBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: GRAY_50,
    borderRadius: 10,
    padding: 12,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: GRAY_200,
  },
  founderBannerText: {
    flex: 1,
    fontSize: 13,
    color: GRAY_700,
    lineHeight: 18,
  },
  errorText: {
    fontSize: 12,
    color: DANGER_COLOR,
    marginBottom: spacing.item / 2,
    marginTop: -2,
  },
  nameRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: spacing.item / 2,
  },
  nameField: {
    flex: 1,
  },
  passwordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: GRAY_200,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.item,
    paddingVertical: Platform.OS === 'ios' ? 13 : 10,
    marginBottom: spacing.item / 2,
    backgroundColor: GRAY_50,
  },
  passwordInput: {
    flex: 1,
    fontSize: 15,
    color: GRAY_900,
  },
  primaryButton: {
    marginTop: spacing.item / 2,
  },
  loadingIndicator: {
    marginBottom: spacing.item,
  },
  forgotButton: {
    alignItems: 'center',
    paddingTop: spacing.item,
  },
  forgotText: {
    color: PRIMARY_COLOR,
    fontSize: 14,
  },
  unsupportedText: {
    color: GRAY_500,
    textAlign: 'center',
    fontSize: 14,
  },
  phoneHint: {
    fontSize: 13,
    color: GRAY_500,
    textAlign: 'center',
    marginBottom: spacing.item,
  },
  fieldHint: {
    fontSize: 11,
    color: GRAY_400,
    marginTop: 4,
    marginBottom: spacing.item / 2,
    lineHeight: 15,
  },
  reqList: {
    marginTop: 8,
    marginBottom: 4,
    paddingHorizontal: 4,
  },
  strengthWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 8,
  },
  strengthBar: {
    flex: 1,
    flexDirection: 'row',
    gap: 4,
    height: 4,
  },
  strengthSegment: {
    flex: 1,
    borderRadius: 2,
  },
  strengthLabel: {
    fontSize: 11,
    fontWeight: '600',
    width: 68,
    textAlign: 'right',
  },
  reqRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginBottom: 3,
  },
  reqText: {
    fontSize: 12,
    color: GRAY_400,
  },
  reqTextMet: {
    color: PRIMARY_COLOR,
  },
  termsRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 12,
    marginBottom: 4,
  },
  termsText: {
    flex: 1,
    fontSize: 13,
    color: GRAY_600,
    lineHeight: 20,
    paddingTop: 2,
  },
  termsLink: {
    textDecorationLine: 'underline',
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: 16,
    gap: 8,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: GRAY_200,
  },
  dividerText: {
    fontSize: 12,
    color: GRAY_400,
    fontWeight: '500',
  },
  socialButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    borderWidth: 1.5,
    borderColor: GRAY_200,
    borderRadius: borderRadius.md,
    paddingVertical: 12,
    marginBottom: 10,
    backgroundColor: GRAY_50,
  },
  appleButton: {
    backgroundColor: BLACK,
    borderColor: BLACK,
  },
  socialButtonDisabled: {
    opacity: 0.5,
  },
  socialButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: GRAY_900,
  },
  appleButtonText: {
    color: WHITE,
  },
  socialHint: {
    fontSize: 12,
    color: GRAY_500,
    textAlign: 'center',
    lineHeight: 17,
    marginBottom: 12,
    paddingHorizontal: 4,
  },
  phoneInputRow: {
    marginBottom: spacing.item,
  },
  adminOverrideLink: {
    alignSelf: 'center',
    paddingVertical: 16,
  },
  adminOverrideLinkText: {
    fontSize: 12,
    color: GRAY_400,
  },
  samlHelpText: {
    alignSelf: 'center',
    textAlign: 'center',
    paddingVertical: 16,
    fontSize: 13,
    color: GRAY_400,
  },
  socialDisclaimer: {
    fontSize: 11,
    color: GRAY_400,
    textAlign: 'center',
    lineHeight: 16,
    marginTop: 4,
  },
});
