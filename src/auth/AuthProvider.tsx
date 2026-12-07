// src/auth/AuthProvider.tsx
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, User } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from '../../firebase/firebaseconfig';
import { useOrg } from '../org/OrgContext';
import { isSocialSignInPending } from './socialSignInPending';

type Role = 'student' | 'driver' | 'admin' | 'parent';

function normalizeRole(value: unknown): Role {
  if (value === 'driver' || value === 'admin' || value === 'student' || value === 'parent') return value;
  return 'student';
}

// K-12 / phone orgs: new members wait for an admin's approval. No field means
// approved (members from before approvals existed). Mirrors the backend's
// memberApprovalStatus and firestore.rules' isApproved.
export type ApprovalStatus = 'pending' | 'approved' | 'declined';

function normalizeApprovalStatus(value: unknown): ApprovalStatus {
  return value === 'pending' || value === 'declined' ? value : 'approved';
}

type AuthContextType = {
  user: User | null;
  role: Role | null;
  orgId: string | null;
  displayName: string | null;
  phone: string | null;
  phoneVerified: boolean;
  initializing: boolean;
  signingOut: boolean;
  emailVerified: boolean;
  // How this session signed in ('password', 'google.com', 'apple.com', 'phone',
  // 'custom' for SSO), from the ID token. Null while signed out.
  signInProvider: string | null;
  isSuperAdmin: boolean;
  approvalStatus: ApprovalStatus;
  declineReason: string | null;
  reloadUser: () => Promise<void>;
};

const AuthContext = createContext<AuthContextType>({
  user: null,
  role: null,
  orgId: null,
  displayName: null,
  phone: null,
  phoneVerified: false,
  initializing: true,
  signingOut: false,
  emailVerified: false,
  signInProvider: null,
  isSuperAdmin: false,
  approvalStatus: 'approved',
  declineReason: null,
  reloadUser: async () => {},
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { org, isLoadingOrg } = useOrg();
  const [user, setUser] = useState<User | null>(null);
  const [claimedOrgId, setClaimedOrgId] = useState<string | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [signingOut, setSigningOut] = useState(false);
  const [emailVerified, setEmailVerified] = useState(false);
  const [signInProvider, setSignInProvider] = useState<string | null>(null);
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  const [approvalStatus, setApprovalStatus] = useState<ApprovalStatus>('approved');
  const [declineReason, setDeclineReason] = useState<string | null>(null);

  // Effect 1: track Firebase auth state + token claims only.
  // Does NOT load role — that's the job of Effect 2's live listener.
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setEmailVerified(firebaseUser?.emailVerified ?? false);
      // Always wipe the role on any auth state change so stale in-memory role
      // from a previous session can never briefly render the wrong stack while
      // Effect 2's snapshot re-validates membership.
      setRole(null);
      setApprovalStatus('approved');
      setDeclineReason(null);
      setInitializing(true);

      if (!firebaseUser) {
        setDisplayName(null);
        setIsSuperAdmin(false);
        setSignInProvider(null);
        setClaimedOrgId(null);
        setInitializing(false);
        setSigningOut(false); // clear after user=null is confirmed — prevents brief screen flash
        return;
      }

      const tokenResult = await firebaseUser.getIdTokenResult();
      setIsSuperAdmin(tokenResult.claims.superAdmin === true);
      setSignInProvider(tokenResult.signInProvider ?? null);
      // Store the orgId baked into the token as a fallback when OrgContext
      // hasn't finished restoring from AsyncStorage yet.
      setClaimedOrgId((tokenResult.claims.orgId as string | undefined) ?? null);
      // initializing stays true — Effect 2 will clear it once the snapshot fires.
    });

    return unsub;
  }, []);

  // Prefer the org selected by the user over whatever the token claim says.
  const resolvedOrgId = org?.orgId ?? claimedOrgId ?? null;

  // Effect 2: live Firestore listener on orgs/{orgId}/users/{uid}.
  // Fires immediately with the current role and again any time an admin
  // (or Firebase console) changes it — no sign-out/sign-in required.
  useEffect(() => {
    const uid = user?.uid ?? null;

    if (!uid) return; // logged out — initializing already cleared in Effect 1

    // OrgContext is still restoring the saved org from AsyncStorage; wait for it
    // so we don't briefly show "no org" and tear down the listener prematurely.
    if (isLoadingOrg) return;

    if (!resolvedOrgId) {
      // Signed in but no org selected yet — user will be sent to OrgSelector.
      setRole(null);
      setInitializing(false);
      return;
    }

    // If the server hasn't confirmed membership within this window, fall back to
    // trusting a cache-only snapshot so a genuinely offline user isn't stuck on
    // the splash forever. Cleared the moment a server snapshot arrives.
    let cacheFallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const unsub = onSnapshot(
      doc(db, 'orgs', resolvedOrgId, 'users', uid),
      (snap) => {
        // Firestore fires twice: first with local cache, then with server data.
        // A cached membership doc grants access provisionally (otherwise an
        // offline cold start spins on the splash forever), but EVICTION always
        // waits for a server-confirmed miss — a stale cache can never sign
        // someone out, and a revoked member is evicted the moment the server
        // snapshot arrives.
        //
        // A cached doc can also be *stale in the other direction*: it may say
        // "member" when the server would say "no longer a member" (rejected org,
        // removed user, reused test device). Revealing the app on that cached
        // role — then yanking it back once the server evicts — reads as a broken
        // login flash. So a cache-only role holds the loading overlay up until
        // the server confirms, or until cacheFallbackTimer fires (offline).
        if (snap.metadata.fromCache) {
          if (snap.exists()) {
            setRole(normalizeRole(snap.data()?.role));
            setDisplayName(snap.data()?.displayName ?? user?.displayName ?? null);
            setPhone(snap.data()?.phone ?? null);
            setPhoneVerified(snap.data()?.phoneVerified === true);
            setApprovalStatus(normalizeApprovalStatus(snap.data()?.approvalStatus));
            setDeclineReason(snap.data()?.declineReason ?? null);
            if (!cacheFallbackTimer) {
              cacheFallbackTimer = setTimeout(() => setInitializing(false), 2000);
            }
          }
          return;
        }

        if (cacheFallbackTimer) {
          clearTimeout(cacheFallbackTimer);
          cacheFallbackTimer = null;
        }

        if (snap.exists()) {
          setRole(normalizeRole(snap.data()?.role));
          setDisplayName(snap.data()?.displayName ?? user?.displayName ?? null);
          setPhone(snap.data()?.phone ?? null);
          setPhoneVerified(snap.data()?.phoneVerified === true);
          setApprovalStatus(normalizeApprovalStatus(snap.data()?.approvalStatus));
          setDeclineReason(snap.data()?.declineReason ?? null);
        } else {
          if (isSocialSignInPending()) {
            // A social sign-in is in progress — the user doc is being created
            // right now. Don't evict; the snapshot will re-fire once it's written.
            setInitializing(false);
            return;
          }
          // Server confirmed: no membership doc → not a member of this org.
          setSigningOut(true);
          setRole(null);
          signOut(auth).catch(() => {});
          // signingOut cleared by onAuthStateChanged(null) once sign-out confirms
        }
        setInitializing(false);
      },
      (error) => {
        if (cacheFallbackTimer) {
          clearTimeout(cacheFallbackTimer);
          cacheFallbackTimer = null;
        }
        console.warn('[AuthProvider] user doc snapshot error:', (error as any).code, (error as any).message);
        setSigningOut(true);
        setRole(null);
        setInitializing(false);
        signOut(auth).catch(() => {});
        // signingOut cleared by onAuthStateChanged(null) once sign-out confirms
      },
    );

    return () => {
      if (cacheFallbackTimer) clearTimeout(cacheFallbackTimer);
      unsub();
    };
  }, [user?.uid, resolvedOrgId, isLoadingOrg]);

  const reloadUser = useCallback(async () => {
    if (!auth.currentUser) return;
    await auth.currentUser.reload();
    // reload() doesn't refresh the ID token, so without this Firestore keeps
    // sending email_verified=false for up to an hour — which matters once the
    // rules require a verified email (see firestore.rules).
    if (auth.currentUser.emailVerified) await auth.currentUser.getIdToken(true);
    setEmailVerified(auth.currentUser.emailVerified);
  }, []);

  const orgId = org?.orgId ?? null;

  return (
    <AuthContext.Provider value={{ user, role, orgId, displayName, phone, phoneVerified, initializing, signingOut, emailVerified, signInProvider, isSuperAdmin, approvalStatus, declineReason, reloadUser }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
