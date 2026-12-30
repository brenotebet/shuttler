import express, { Request, Response } from 'express';
import cors from 'cors';
import * as saml from 'samlify';
import admin from 'firebase-admin';
import Stripe from 'stripe';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DOMParser } from '@xmldom/xmldom';
import xpath from 'xpath';
import 'dotenv/config';
import * as Sentry from '@sentry/node';
import {
  sendEmail,
  escapeHtml,
  emailVerificationTemplate,
  passwordResetTemplate,
  welcomeTemplate,
  orgApplicationReceivedTemplate,
  orgApprovedTemplate,
  orgRejectedTemplate,
  subscriptionConfirmedTemplate,
} from './mailer';
import {
  handleAdminChat,
  checkAndIncrementAiUsage,
  generateOrgInsight,
  runWeeklyDigest,
  runMonthlyDigest,
  startWeeklyDigestCron,
  startMonthlyDigestCron,
} from './ai';
import { containsProfanity } from './profanity';
import {
  ADDON_ENDED_WITH_PLAN,
  addonsToEndWithPlan,
  addonsToResumeWithPlan,
  dataAddonAction,
  holdsVehicleSlot,
  isLiveSubscription,
  isTrialExpired,
  mainSubscriptionAction,
  planForSubscription,
  TRIAL_DAYS,
  vehicleCap,
} from './billingPolicy';
import { shouldNotifyOfStopRequest } from './requestRouting';
import { createRateLimiter } from './rateLimiter';
import { generateJoinCode, normalizeJoinCode, isOrgListed } from './joinCode';
import { reinstateRejection } from './orgReview';
import { canEnablePublicMap, isPublicMapAllowed } from './publicMap';
import { PublicMapFeed, type PublicMapSource } from './publicMapFeed';
import { publicOrgFields } from './publicOrg';
import { expiredAnnouncementIds } from './announcements';
import { codeChallengeFromRelayState, handoffVerifierAccepted, relayStateWithCodeChallenge } from './samlHandoff';
import { buildOrgReport, isUnconfirmedDriveBy, parseReportRange, type ReportBoarding, type ReportFeedback, type ReportRequest } from './orgReport';
import {
  carriedOverProfile,
  cleanDeclineReason,
  directAuthMethodRejection,
  emailDomain,
  emailRegistrationRejection,
  inheritedSsoRole,
  legacySsoAccountMatches,
  memberApprovalStatus,
  normalizeAllowedEmailDomains,
  orgSessionRejection,
  parseParentApplication,
  preSsoRestoreTarget,
  requiresMemberApproval,
  samlReplayExpiryMs,
  samlReplayKey,
  samlSubscriptionRejection,
  sessionOrgRole,
  type ParentApplication,
  socialSignInRejection,
  ssoActivationRejection,
  ssoUid,
  unverifiedEmailRejection,
} from './authPolicy';
import { buildExpoPushBatches, countTicketErrors, type ExpoPushOptions } from './expoPush';

/**
 * Shuttler multi-tenant backend
 *
 * Endpoints:
 *   GET  /health
 *   GET  /orgs                          ← public: list active orgs
 *   GET  /orgs/:slug                    ← public: single org by slug
 *   GET  /orgs/by-id/:orgId             ← public: single org by ID
 *   GET  /saml/:orgSlug/login           ← SP-initiated SAML login (per org)
 *   POST /saml/:orgSlug/acs             ← SAML ACS callback (per org)
 *   POST /saml/exchange                 ← Exchange handoff token for Firebase token
 *   GET  /saml/:orgSlug/metadata        ← SP metadata (per org)
 *   POST /auth/email/register           ← Email/password signup with domain enforcement
 *   GET  /admin/orgs/:orgId/auth-config ← Read saved auth config, cert redacted (org admin only)
 *   POST /admin/orgs/:orgId/auth-config ← Save SAML/email config (org admin only)
 *   POST /billing/create-checkout-session
 *   POST /billing/create-portal-session
 *   POST /stripe/webhook
 *   POST /internal/orgs                 ← Create new org (super-admin only)
 */

// ---------- Sentry ----------

Sentry.init({
  dsn: process.env.SENTRY_DSN ?? '',
  enabled: process.env.NODE_ENV === 'production',
  tracesSampleRate: 0.2,
});

// ---------- ENV ----------

const PORT = parseInt(process.env.PORT || '3000', 10);
const API_BASE_URL = (process.env.API_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || '';
// Org-admin API requires a verified email for email/password sessions. Staged:
// turn on together with the emailVerifiedIfPassword firestore.rules deploy.
const REQUIRE_VERIFIED_EMAIL = process.env.REQUIRE_VERIFIED_EMAIL === 'true';

// Catches the case where API_BASE_URL isn't set in a deployed environment and
// silently falls back to the localhost default above — any SAML SP URLs built
// from it would be unreachable from a real IdP.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1']);
function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

// URL schemes allowed in SAML RelayState (prevents open redirect via forged responses)
const ALLOWED_RELAY_PREFIXES = (process.env.SAML_ALLOWED_RELAY_PREFIXES || 'shuttler://')
  .split(',')
  .map((s: string) => s.trim())
  .filter(Boolean) as string[];

// ---------- SAML schema validator ----------

saml.setSchemaValidator({
  validate: async (xml: string) => {
    const dom = new DOMParser({
      errorHandler: { warning: undefined, error: undefined },
    }).parseFromString(xml);

    const rootName = dom.documentElement?.localName;
    if (!rootName) throw new Error('ERR_SAML_SCHEMA_MISSING_ROOT');

    const isResponse = rootName === 'Response';
    const isLogout = rootName === 'LogoutResponse' || rootName === 'LogoutRequest';
    const isAuthnRequest = rootName === 'AuthnRequest';
    if (!isResponse && !isLogout && !isAuthnRequest) {
      throw new Error(`ERR_SAML_SCHEMA_UNEXPECTED_ROOT_${rootName}`);
    }

    if (isResponse) {
      const assertionNode = xpath.select1("//*[local-name()='Assertion']", dom);
      const issuerNode = xpath.select1("//*[local-name()='Issuer']", dom);
      const subjectConfirmationNode = xpath.select1(
        "//*[local-name()='SubjectConfirmationData']",
        dom,
      );
      const audienceNode = xpath.select1(
        "//*[local-name()='AudienceRestriction']/*[local-name()='Audience']",
        dom,
      );
      if (!assertionNode || !issuerNode || !subjectConfirmationNode || !audienceNode) {
        throw new Error('ERR_SAML_SCHEMA_MISSING_ASSERTION_CONTENTS');
      }
    }

    return Promise.resolve('ok');
  },
});

// ---------- Firebase Admin ----------

const serviceAccountPath =
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH || path.join(__dirname, 'serviceAccount.json');
const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

if (admin.apps.length === 0) {
  if (serviceAccountJson) {
    admin.initializeApp({
      credential: admin.credential.cert(JSON.parse(serviceAccountJson) as admin.ServiceAccount),
    });
  } else if (fs.existsSync(serviceAccountPath)) {
    admin.initializeApp({
      credential: admin.credential.cert(
        JSON.parse(fs.readFileSync(serviceAccountPath, 'utf8')) as admin.ServiceAccount,
      ),
    });
  } else {
    admin.initializeApp();
  }
}

// ---------- Stripe ----------

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || '', { apiVersion: '2025-02-24.acacia' });

const PLAN_PRICE_IDS: Record<string, string> = {
  starter: process.env.STRIPE_PRICE_STARTER || '',
  campus: process.env.STRIPE_PRICE_CAMPUS || '',
  enterprise: process.env.STRIPE_PRICE_ENTERPRISE || '',
};

const STRIPE_PRICE_DATA_ADDON = process.env.STRIPE_PRICE_DATA || '';

// ---------- Handoff token store (Firestore-backed) ----------
// Using Firestore instead of an in-memory Map so tokens survive server restarts.

type HandoffTokenPayload = {
  uid: string;
  orgId: string;
  attributes: Record<string, unknown>;
  expiresAt: number;
  /** SHA-256 of the app's code verifier (backend/samlHandoff.ts), when it sent one. */
  codeChallenge: string | null;
};

const HANDOFF_TOKEN_TTL_MS = 5 * 60 * 1000;
const HANDOFF_TOKENS_COLLECTION = 'samlHandoffTokens';
// One doc per SAML assertion accepted at /saml/:orgSlug/acs (see samlReplayKey).
const SAML_ASSERTIONS_COLLECTION = 'samlAssertions';

async function issueHandoffToken(
  uid: string,
  orgId: string,
  attributes: Record<string, unknown>,
  codeChallenge: string | null,
): Promise<string> {
  const token = crypto.randomBytes(32).toString('hex');
  await admin.firestore().collection(HANDOFF_TOKENS_COLLECTION).doc(token).set({
    uid,
    orgId,
    attributes,
    codeChallenge,
    expiresAt: Date.now() + HANDOFF_TOKEN_TTL_MS,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return token;
}

async function consumeHandoffToken(token: string): Promise<HandoffTokenPayload | null> {
  const ref = admin.firestore().collection(HANDOFF_TOKENS_COLLECTION).doc(token);
  try {
    return await admin.firestore().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const data = snap.data() as any;
      if (!data || data.expiresAt <= Date.now()) {
        tx.delete(ref);
        return null;
      }
      tx.delete(ref);
      return {
        uid: data.uid as string,
        orgId: data.orgId as string,
        attributes: (data.attributes ?? {}) as Record<string, unknown>,
        expiresAt: data.expiresAt as number,
        codeChallenge: typeof data.codeChallenge === 'string' ? data.codeChallenge : null,
      };
    });
  } catch (err) {
    console.error('[consumeHandoffToken] transaction error:', err);
    return null;
  }
}

// ---------- Rate limiters ----------
// See backend/rateLimiter.ts.

const exchangeLimit = createRateLimiter(60_000, 10);
const samlTestVerifyLimit = createRateLimiter(60_000, 10);
const aiChatLimit = createRateLimiter(60_000, 20);
const registerLimit = createRateLimiter(60_000, 5);
const passwordResetLimit = createRateLimiter(60_000, 5);
const orgCreateLimit = createRateLimiter(60_000, 3);
const waitlistLimit = createRateLimiter(60_000, 3);
const announcementLimit = createRateLimiter(60_000, 5);
const superAdminLimit = createRateLimiter(60_000, 30);
// Join-code lookups: low enough that guessing a code is hopeless (31^6 codes).
const joinCodeLimit = createRateLimiter(60_000, 10);
// Keyed by uid, not IP — every rider on a campus network can share one IP.
const stopRequestPushLimit = createRateLimiter(60_000, 3);
// Shared by the four driver-triggered rider notifications (stop-arrived,
// bus-approaching, stop-request-cancelled, stop-completed). Keyed by
// driver+rider, not driver alone: one driver legitimately fans out to many
// riders at once (e.g. going offline cancels every pending request in the
// org), but no rider should get more than a handful from one driver a minute.
const driverNotifyLimit = createRateLimiter(60_000, 10);
// Keyed by uid. The app's resend button has a 30s cooldown, but that's
// client-side only — this stops a scripted caller burning mailer quota.
const verificationEmailLimit = createRateLimiter(60_000, 3);
// Public live map. The page polls every 5 s (12 a minute per viewer) and
// every viewer on a campus or airport network can share one IP, so this is
// high; answers come from memory (see PublicMapFeed), not Firestore.
const publicLiveLimit = createRateLimiter(60_000, 600);

// ---------- Org helpers ----------

type OrgSamlConfig = {
  orgId: string;
  slug: string;
  idpEntityId: string;
  idpSsoUrl: string;
  idpSigningCert: string;
  spEntityId: string;
  acsUrl: string;
  allowedEmailDomains?: string[];
  subscriptionStatus: string;
};

async function loadOrgSamlConfig(orgSlug: string): Promise<OrgSamlConfig> {
  const slugDoc = await admin.firestore().collection('orgSlugs').doc(orgSlug).get();
  if (!slugDoc.exists) throw Object.assign(new Error('Org not found'), { status: 404 });

  const { orgId } = slugDoc.data()!;
  const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
  if (!orgDoc.exists) throw Object.assign(new Error('Org document missing'), { status: 500 });

  const org = orgDoc.data()!;

  const subscriptionError = samlSubscriptionRejection(org.subscriptionStatus, org.trialEndsAt?.toMillis?.());
  if (subscriptionError) {
    throw Object.assign(new Error(subscriptionError), { status: 403 });
  }

  if (!org.samlConfig) {
    throw Object.assign(new Error('Org has no SAML configuration'), { status: 400 });
  }

  return {
    orgId,
    slug: orgSlug,
    ...org.samlConfig,
    allowedEmailDomains: org.allowedEmailDomains ?? [],
    subscriptionStatus: org.subscriptionStatus,
  };
}

function buildIdpAndSp(config: OrgSamlConfig) {
  const idp = saml.IdentityProvider({
    entityID: config.idpEntityId,
    singleSignOnService: [
      { Binding: saml.Constants.namespace.binding.redirect, Location: config.idpSsoUrl },
      { Binding: saml.Constants.namespace.binding.post, Location: config.idpSsoUrl },
    ],
    signingCert: config.idpSigningCert ? [formatCert(config.idpSigningCert)] : undefined,
  });

  const sp = saml.ServiceProvider({
    entityID: config.spEntityId,
    assertionConsumerService: [
      { Binding: saml.Constants.namespace.binding.post, Location: config.acsUrl },
    ],
    wantAssertionsSigned: true,
    ...({ clockDrifts: [-300000, 300000] } as any),
  });

  return { idp, sp };
}

// ---------- Auth middleware ----------

async function requireAuth(req: Request, res: Response, next: Function) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing authorization header' });
  }
  try {
    const decoded = await admin.auth().verifyIdToken(header.slice(7));
    (req as any).uid = decoded.uid;
    (req as any).claims = decoded;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

// Optional auth: the verified uid when a valid Bearer token is sent, else null.
async function bearerUid(req: Request): Promise<string | null> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  try {
    return (await admin.auth().verifyIdToken(header.slice(7))).uid;
  } catch {
    return null;
  }
}

// Shared by requireSuperAdmin and the super-admin bypass in requireOrgAdmin /
// the org-delete owner check below, so there's one place that defines what
// "is a super admin" means.
function isSuperAdminClaims(claims: admin.auth.DecodedIdToken | undefined): boolean {
  if (!claims) return false;
  if (claims.superAdmin === true) return true;
  const superAdminEmails = (process.env.SUPER_ADMIN_EMAILS ?? '')
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean);
  // Email fallback only counts for verified emails — otherwise registering
  // the configured address on any unverified-signup path would grant access.
  return claims.email_verified === true && superAdminEmails.includes(claims.email ?? '');
}

// The super-admin bypass into org-admin endpoints (requireOrgAdmin, org
// delete) is cross-org power, so it's held to the same bar as
// requireSuperAdmin: a disabled or revoked super-admin account loses it at
// once, not when its ID token expires up to an hour later. requireAuth skips
// the revocation check, so re-verify here. Only tokens that carry
// super-admin claims pay the extra Auth round-trip.
async function hasLiveSuperAdminSession(req: Request): Promise<boolean> {
  const claims = (req as any).claims as admin.auth.DecodedIdToken | undefined;
  if (!isSuperAdminClaims(claims)) return false;
  try {
    await admin.auth().verifyIdToken((req.headers.authorization ?? '').slice(7), true);
    return true;
  } catch {
    return false;
  }
}

async function requireOrgAdmin(req: Request, res: Response, next: Function) {
  const orgId = req.params.orgId as string;
  const uid = (req as any).uid as string;
  const claims = (req as any).claims as admin.auth.DecodedIdToken | undefined;
  try {
    const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
    if (!orgDoc.exists) return res.status(404).json({ error: 'Org not found' });

    // A super admin can act on any org's admin-scoped endpoints without being
    // a member of it — support/ops need this to fix a customer's SAML config,
    // manage their users, etc. without being invited into their org first.
    if (!(await hasLiveSuperAdminSession(req))) {
      const userDoc = await admin.firestore()
        .collection('orgs').doc(orgId)
        .collection('users').doc(uid)
        .get();
      if (!userDoc.exists || userDoc.data()!.role !== 'admin') {
        return res.status(403).json({ error: 'Not authorized as org admin' });
      }
      // Same rule as firestore.rules' sessionAllowedInOrg: a SAML org's admin
      // API is SSO-only, so an admin offboarded at the IdP can't keep using a
      // leftover password/Google login here.
      const sessionError = orgSessionRejection(orgDoc.data()!.authMethod, claims?.firebase?.sign_in_provider);
      if (sessionError) return res.status(403).json({ error: sessionError });
      // Off until REQUIRE_VERIFIED_EMAIL=true, which is set when the matching
      // firestore.rules deploy — see backend/report-unverified-users.js.
      if (REQUIRE_VERIFIED_EMAIL) {
        const emailError = unverifiedEmailRejection(claims?.firebase?.sign_in_provider, claims?.email_verified);
        if (emailError) return res.status(403).json({ error: emailError, code: 'email_not_verified' });
      }
    }

    (req as any).orgSlug = orgDoc.data()!.slug;
    next();
  } catch {
    return res.status(500).json({ error: 'Authorization check failed' });
  }
}

async function requireSuperAdmin(req: Request, res: Response, next: Function) {
  if (superAdminLimit(req.ip ?? 'unknown')) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing authorization header' });
  }
  try {
    // checkRevoked: disabling the account or revoking sessions locks the
    // panel out immediately instead of after the 1h token TTL.
    const decoded = await admin.auth().verifyIdToken(header.slice(7), true);
    if (!isSuperAdminClaims(decoded)) {
      return res.status(403).json({ error: 'Super admin access required' });
    }
    (req as any).uid = decoded.uid;
    (req as any).claims = decoded;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

function requireInternal(req: Request, res: Response, next: Function) {
  if (!INTERNAL_SECRET || req.headers['x-internal-secret'] !== INTERNAL_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
}

// ---------- Entitlements ----------

// Derives the entitlements object from plan + addons. Single source of truth —
// called whenever subscription state changes so the org doc stays in sync.
function computeEntitlements(plan: string, dataAddonActive: boolean) {
  // Enterprise always includes data access; other plans need the add-on
  const dataUnlocked = dataAddonActive || plan === 'enterprise';
  return {
    aiAssistant: true,        // available on all plans including Starter
    basicExport: true,        // always included — orgs always own their data
    dataApi: dataUnlocked,
    extendedRetention: dataUnlocked,
    scheduledExports: dataUnlocked,
  };
}


// ---------- Express app ----------

const app = express();

// Railway terminates TLS one proxy hop in front of us — without this, req.ip
// is the proxy's address and every per-IP rate limiter shares one bucket.
app.set('trust proxy', 1);

// CORS — allow the admin web dashboard and (in dev only) local dev servers
const isProduction = process.env.NODE_ENV === 'production';
const configuredOrigins = (process.env.ADMIN_ORIGIN ?? '')
  .split(',')
  .map((s: string) => s.trim())
  .filter(Boolean);

if (isProduction && configuredOrigins.length === 0) {
  console.warn('[cors] WARNING: ADMIN_ORIGIN is not set. Browser CORS for the admin dashboard will be blocked in production.');
}

const ALLOWED_ORIGINS = isProduction
  ? configuredOrigins
  : [...configuredOrigins, 'http://localhost:5173', 'http://localhost:4173'];

app.use(cors({
  origin: (origin, cb) => {
    // Allow server-to-server (no origin) and whitelisted browsers.
    // Other origins get no CORS headers (the browser blocks their XHR reads)
    // rather than an error — throwing here 500s legitimate cross-origin form
    // POSTs, e.g. the IdP's SAML HTTP-POST binding to /saml/:orgSlug/acs.
    if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
    cb(null, false);
  },
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// Stripe webhook needs raw body — register before express.json()
app.use('/stripe/webhook', express.raw({ type: 'application/json' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// ---- Waitlist ----

app.post('/api/waitlist', async (req: Request, res: Response) => {
  if (waitlistLimit(req.ip ?? 'unknown')) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }

  const email = String(req.body?.email ?? '').toLowerCase().trim();
  const isValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

  if (!email || !isValidEmail) {
    return res.status(400).json({ error: 'Please provide a valid email address.' });
  }

  try {
    const db = admin.firestore();
    const existing = await db.collection('waitlist').where('email', '==', email).limit(1).get();
    if (!existing.empty) {
      return res.status(409).json({ error: 'already_registered' });
    }

    await db.collection('waitlist').add({
      email,
      submittedAt: admin.firestore.FieldValue.serverTimestamp(),
      source: req.body?.source ?? 'website',
      ip: req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? null,
    });

    // Notify Breno — fire and forget
    sendEmail({
      to: 'brenotebet@live.com',
      subject: `New waitlist signup — ${email}`,
      html: `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px;">
        <h2 style="font-size:22px;font-weight:400;margin-bottom:8px;">New waitlist signup</h2>
        <p style="color:#666;margin-bottom:24px;">Someone just joined the Shuttler waitlist.</p>
        <div style="background:#f5f5f8;border-radius:10px;padding:20px 24px;margin-bottom:24px;">
          <p style="margin:0;font-size:13px;color:#888;font-family:monospace;margin-bottom:4px;">EMAIL</p>
          <p style="margin:0;font-size:18px;font-weight:500;">${escapeHtml(email)}</p>
        </div>
        <p style="color:#888;font-size:13px;">View all leads in your Firebase console under <code>waitlist/</code>.</p>
      </div>`,
    }).catch((err: Error) => console.error('[waitlist] notification email failed:', err));

    // Confirm to user — fire and forget
    sendEmail({
      to: email,
      subject: `You're on the Shuttler waitlist`,
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:40px 32px;background:#08080f;color:#f0f0f8;border-radius:16px;">
        <h1 style="font-size:28px;font-weight:300;letter-spacing:-0.02em;margin-bottom:16px;color:#f0f0f8;">You're on the list.</h1>
        <p style="color:#8888a8;font-size:16px;line-height:1.7;margin-bottom:28px;">
          Thanks for your interest in Shuttler. I'll reach out personally when we're ready to onboard your institution.
        </p>
        <div style="background:#0e0e1a;border:1px solid rgba(255,255,255,0.07);border-radius:10px;padding:20px 24px;margin-bottom:28px;">
          <p style="margin:0;font-size:13px;color:#555570;font-family:monospace;text-transform:uppercase;margin-bottom:8px;">What happens next</p>
          <p style="margin:0 0 8px;font-size:14px;color:#8888a8;">→ I review your submission and reach out directly.</p>
          <p style="margin:0 0 8px;font-size:14px;color:#8888a8;">→ We schedule a short call to understand your operation.</p>
          <p style="margin:0;font-size:14px;color:#8888a8;">→ You get early access + locked-in founder pricing.</p>
        </div>
        <p style="color:#555570;font-size:13px;">— Breno, Founder of Shuttler</p>
        <div style="margin-top:32px;padding-top:24px;border-top:1px solid rgba(255,255,255,0.06);">
          <a href="https://shuttler.net" style="color:#7B5CF0;font-size:13px;text-decoration:none;">shuttler.net</a>
        </div>
      </div>`,
    }).catch((err: Error) => console.error('[waitlist] confirmation email failed:', err));

    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('[waitlist] Error:', err);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ---- Health ----

app.get('/health', (_req: Request, res: Response) => {
  res.json({ ok: true, service: 'shuttler-backend', apiBaseUrl: API_BASE_URL });
});

// ---- Public org listing ----

// The org endpoints below need no sign-in, so they return only the fields in
// backend/publicOrg.ts (an allowlist). The join code is never among them: it
// is what keeps an unlisted org from being found (admins get it from
// GET /orgs/:orgId/join-code).

app.get('/orgs', async (_req: Request, res: Response) => {
  try {
    const snap = await admin.firestore().collection('orgSlugs').get();
    if (snap.empty) return res.json([]);

    // Batch-fetch org docs to include logoUrl + primaryColor for the selector
    const orgRefs = snap.docs
      .map((d) => d.data().orgId as string | undefined)
      .filter((id): id is string => Boolean(id))
      .map((id) => admin.firestore().collection('orgs').doc(id));

    const orgDocs = orgRefs.length > 0 ? await admin.firestore().getAll(...orgRefs) : [];
    const orgById: Record<string, admin.firestore.DocumentData> = {};
    orgDocs.forEach((d) => { if (d.exists) orgById[d.id] = d.data()!; });

    const orgs = snap.docs
      .map((d) => {
        const slugData = d.data();
        const orgId = slugData.orgId as string | undefined;
        const extra = orgId ? orgById[orgId] : null;
        return {
          slug: d.id,
          ...slugData,
          logoUrl: extra?.logoUrl ?? null,
          primaryColor: extra?.primaryColor ?? null,
          approved: extra?.approved ?? false,
          listed: isOrgListed(extra),
          // shuttler.net's "Find your school" links to live.shuttler.net/<slug> when true.
          publicMap: isPublicMapAllowed(extra),
        };
      })
      // Unreviewed self-serve applications shouldn't be selectable — keeps the
      // picker from listing an org before /auth/email/register would even let
      // anyone into it. Unlisted orgs are found by join code instead.
      .filter((o) => o.approved === true && o.listed);
    return res.json(orgs);
  } catch (e) {
    return res.status(500).json({ error: 'Failed to list orgs' });
  }
});

app.get('/orgs/by-id/:orgId', async (req: Request, res: Response) => {
  try {
    const orgDoc = await admin.firestore().collection('orgs').doc(req.params.orgId as string).get();
    if (!orgDoc.exists) return res.status(404).json({ error: 'Org not found' });
    return res.json(publicOrgFields(orgDoc.data()!));
  } catch {
    return res.status(500).json({ error: 'Failed to fetch org' });
  }
});

app.get('/orgs/:slug', async (req: Request, res: Response) => {
  try {
    const slugDoc = await admin.firestore().collection('orgSlugs').doc(req.params.slug as string).get();
    if (!slugDoc.exists) return res.status(404).json({ error: 'Org not found' });
    const { orgId } = slugDoc.data()!;
    const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
    if (!orgDoc.exists) return res.status(404).json({ error: 'Org document missing' });
    const data = orgDoc.data()!;
    // Slugs come from the org's name, so anyone can guess one. An unlisted
    // org must only be findable by its join code.
    if (!isOrgListed(data)) return res.status(404).json({ error: 'Org not found' });
    return res.json(publicOrgFields(data));
  } catch {
    return res.status(500).json({ error: 'Failed to fetch org' });
  }
});

// ---- Public live map (live.shuttler.net) ----
//
// No sign-in: anyone with the link sees the org's stops, routes and live
// buses, but only for orgs a super admin turned the map on for, and never for
// K-12 (see backend/publicMap.ts). Answers come from in-memory Firestore
// listeners (backend/publicMapFeed.ts), so viewers don't add Firestore reads.

const publicMapIdSecret = process.env.PUBLIC_MAP_ID_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.PUBLIC_MAP_ID_SECRET) {
  console.warn('[public-map] PUBLIC_MAP_ID_SECRET is not set; public bus IDs will change on every restart.');
}

const publicMapSource: PublicMapSource = {
  async resolveSlug(slug) {
    const snap = await admin.firestore().collection('orgSlugs').doc(slug).get();
    const orgId = snap.exists ? snap.data()?.orgId : null;
    return typeof orgId === 'string' ? orgId : null;
  },
  watchOrg(orgId, onData, onError) {
    return admin.firestore().collection('orgs').doc(orgId).onSnapshot(
      (snap) => onData(snap.exists ? snap.data()! : null),
      onError,
    );
  },
  watchBuses(orgId, onDocs, onError) {
    return admin.firestore().collection('orgs').doc(orgId).collection('buses').onSnapshot(
      (snap) => onDocs(snap.docs.map((d) => ({ id: d.id, data: d.data() }))),
      onError,
    );
  },
};

const publicMapFeed = new PublicMapFeed(publicMapSource, { idSecret: publicMapIdSecret });
// unref: this timer alone shouldn't keep the process alive (tests, shutdown).
const publicMapSweepTimer: { unref?: () => void } = setInterval(() => publicMapFeed.sweep(), 60_000) as any;
publicMapSweepTimer.unref?.();

app.get('/public/live/:slug', async (req: Request, res: Response) => {
  // Read-only and public, so any site may embed it (a school's own page, a
  // lobby screen). The global CORS allowlist still covers every other route.
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'no-store');
  if (publicLiveLimit(req.ip ?? 'unknown')) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }
  try {
    const live = await publicMapFeed.getLive(req.params.slug as string);
    // An org with the map off looks the same as one that doesn't exist.
    if (!live) return res.status(404).json({ error: 'Live map not available' });
    return res.json(live);
  } catch (e) {
    console.error('[public-map] error:', e);
    return res.status(503).json({ error: 'Live map is temporarily unavailable' });
  }
});

// ---- Join codes (find an unlisted org) ----

/** GET /orgs/join/:code — the org a join code belongs to (public, rate limited). */
app.get('/orgs/join/:code', async (req: Request, res: Response) => {
  if (joinCodeLimit(req.ip ?? 'unknown')) {
    return res.status(429).json({ error: 'Too many tries. Wait a minute and try again.' });
  }
  const code = normalizeJoinCode(req.params.code);
  if (!code) return res.status(404).json({ error: 'No organization uses that code.' });
  try {
    const codeDoc = await admin.firestore().collection('orgJoinCodes').doc(code).get();
    const orgId = codeDoc.exists ? (codeDoc.data()!.orgId as string | undefined) : undefined;
    const orgDoc = orgId ? await admin.firestore().collection('orgs').doc(orgId).get() : null;
    const data = orgDoc?.exists ? orgDoc.data()! : null;
    // Same rule as the public list: unreviewed applications can't be joined.
    // A replaced code no longer matches the org's current one.
    if (!data || data.approved !== true || data.joinCode !== code) {
      return res.status(404).json({ error: 'No organization uses that code.' });
    }
    return res.json(publicOrgFields(data));
  } catch (e) {
    console.error('[orgs/join] error:', e);
    return res.status(500).json({ error: 'Failed to look up code' });
  }
});

/**
 * Gives an org a new join code (replacing the old one, which stops working).
 * Codes live in orgJoinCodes/{code} → { orgId } so lookups are one read;
 * `create` fails on a collision, so we just try another code.
 */
async function assignNewJoinCode(orgId: string): Promise<string> {
  const db = admin.firestore();
  const orgRef = db.collection('orgs').doc(orgId);
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateJoinCode((n) => crypto.randomBytes(n));
    try {
      await db.runTransaction(async (tx) => {
        const org = await tx.get(orgRef);
        if (!org.exists) throw new Error('org_missing');
        const codeRef = db.collection('orgJoinCodes').doc(code);
        if ((await tx.get(codeRef)).exists) throw new Error('collision');
        const old = org.data()!.joinCode as string | undefined;
        if (old) tx.delete(db.collection('orgJoinCodes').doc(old));
        tx.create(codeRef, { orgId, createdAt: admin.firestore.FieldValue.serverTimestamp() });
        tx.update(orgRef, { joinCode: code, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      });
      return code;
    } catch (e: any) {
      if (e?.message !== 'collision') throw e;
    }
  }
  throw new Error('Could not generate a unique join code');
}

/** GET /orgs/:orgId/join-code — the org's code for its admins (created on first use). */
app.get('/orgs/:orgId/join-code', requireAuth, requireOrgAdmin, async (req: Request, res: Response) => {
  const orgId = req.params.orgId as string;
  try {
    const org = await admin.firestore().collection('orgs').doc(orgId).get();
    const existing = org.data()?.joinCode as string | undefined;
    const code = existing ?? await assignNewJoinCode(orgId);
    return res.json({ joinCode: code, listed: isOrgListed(org.data()) });
  } catch (e) {
    console.error('[orgs/join-code] error:', e);
    return res.status(500).json({ error: 'Failed to load join code' });
  }
});

/** POST /orgs/:orgId/join-code — replace the code (e.g. it was posted publicly). */
app.post('/orgs/:orgId/join-code', requireAuth, requireOrgAdmin, async (req: Request, res: Response) => {
  try {
    return res.json({ joinCode: await assignNewJoinCode(req.params.orgId as string) });
  } catch (e) {
    console.error('[orgs/join-code] regenerate error:', e);
    return res.status(500).json({ error: 'Failed to create a new join code' });
  }
});

// ---- SAML (per-org) ----

app.get('/saml/:orgSlug/login', async (req: Request, res: Response) => {
  try {
    const config = await loadOrgSamlConfig(req.params.orgSlug as string);
    const { idp, sp } = buildIdpAndSp(config);

    const returnTo =
      (req.query.relayState as string) || (req.query.returnTo as string) || '';
    const { context } = sp.createLoginRequest(idp, 'redirect');
    // The app's code challenge rides in RelayState back to the ACS, which
    // binds the handoff token to it (backend/samlHandoff.ts).
    const relayState = relayStateWithCodeChallenge(returnTo, req.query.codeChallenge);

    if (relayState) {
      const joiner = context.includes('?') ? '&' : '?';
      return res.redirect(`${context}${joiner}RelayState=${encodeURIComponent(relayState)}`);
    }
    return res.redirect(context);
  } catch (e: any) {
    console.error('SAML login error:', e?.message);
    return res.status(e?.status ?? 500).send(e?.message ?? 'Failed to start SAML login');
  }
});

app.post('/saml/:orgSlug/acs', async (req: Request, res: Response) => {
  try {
    const config = await loadOrgSamlConfig(req.params.orgSlug as string);
    const { idp, sp } = buildIdpAndSp(config);

    const samlResponse = (req.body as any)?.SAMLResponse;
    if (!samlResponse) return res.status(400).json({ error: 'Missing SAMLResponse payload' });

    if (!config.idpSigningCert) {
      return res.status(500).json({ error: 'Server misconfiguration: IDP signing cert not loaded' });
    }

    const { extract, samlContent } = await sp.parseLoginResponse(idp, 'post', { body: req.body as any });
    enforceAudienceAndRecipient(extract, samlContent, config.spEntityId, config.acsUrl);

    const attributes = (extract?.attributes || {}) as Record<string, unknown>;
    const uid = selectUid(attributes);

    if (!uid) {
      console.error('SAML ACS: missing UID in assertion attributes');
      return res.status(422).json({ error: 'SAML assertion missing UID/email attribute' });
    }

    // Same email lookup /saml/exchange uses for the profile, so the domain
    // check can't be skipped by an IdP that sends e.g. emailAddress instead.
    const { email } = extractSamlProfile(attributes);

    // Enforce allowed email domains if configured. Fail closed: with a domain
    // restriction in place, an assertion without an email can't be checked.
    if (config.allowedEmailDomains && config.allowedEmailDomains.length > 0) {
      if (!email) {
        console.error('SAML ACS: no email attribute but org restricts email domains', { orgId: config.orgId });
        return res.status(403).json({ error: 'SAML assertion has no email attribute, but this organization only allows specific email domains. Ask your IT team to release the email attribute.' });
      }
      const domain = emailDomain(email);
      if (!config.allowedEmailDomains.includes(domain)) {
        console.error('SAML ACS: email domain not allowed', { domain, orgId: config.orgId });
        return res.status(403).json({ error: 'Email domain not permitted for this organization' });
      }
    }

    // Accept each signed assertion once. A captured SAMLResponse could
    // otherwise be re-posted until it expires to mint another session.
    const replayKey = samlReplayKey(extract as any, config.orgId, uid);
    if (replayKey) {
      try {
        await admin.firestore().collection(SAML_ASSERTIONS_COLLECTION).doc(replayKey).create({
          orgId: config.orgId,
          // Firestore TTL policy on this field deletes old records.
          expiresAt: admin.firestore.Timestamp.fromMillis(samlReplayExpiryMs(extract as any, Date.now())),
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      } catch (err: any) {
        // gRPC ALREADY_EXISTS: this exact assertion was already used.
        if (err?.code === 6) {
          console.error('SAML ACS: assertion replay rejected', { orgId: config.orgId });
          return res.status(401).json({ error: 'This sign-in was already used. Please start signing in again.' });
        }
        throw err;
      }
    } else {
      console.warn('SAML ACS: assertion has no validity window or AuthnInstant — replay check skipped', { orgId: config.orgId });
    }

    const relayState =
      normalizeString((req.body as any)?.RelayState) ||
      normalizeString((extract as any)?.relayState) ||
      '';

    if (relayState && !ALLOWED_RELAY_PREFIXES.some((prefix) => relayState.startsWith(prefix))) {
      console.error('SAML ACS: relay state rejected', { relayState });
      return res.status(400).json({ error: 'RelayState destination is not permitted' });
    }

    // Bound to the app's code challenge when it sent one, so only the app
    // that started this sign-in can exchange the token (backend/samlHandoff.ts).
    const samlToken = await issueHandoffToken(uid, config.orgId, attributes, codeChallengeFromRelayState(relayState));

    if (relayState) {
      const joiner = relayState.includes('?') ? '&' : '?';
      return res.redirect(`${relayState}${joiner}samlToken=${encodeURIComponent(samlToken)}`);
    }

    return res.json({ samlToken });
  } catch (e: any) {
    console.error('SAML ACS error:', e?.message);
    return res.status(e?.status ?? 401).json({ error: e?.message ?? 'Invalid SAML assertion' });
  }
});

app.get('/saml/exchange', (_req: Request, res: Response) =>
  res.status(405).json({ error: 'Use POST /saml/exchange' }),
);

app.post('/saml/exchange', async (req: Request, res: Response) => {
  const clientIp = req.ip ?? 'unknown';
  if (exchangeLimit(clientIp)) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }

  const samlToken = (req.body as any)?.samlToken;
  if (!samlToken) return res.status(400).json({ error: 'Missing SAML handoff token' });

  const payload = await consumeHandoffToken(String(samlToken));
  // A wrong verifier gets the same answer as a used token. The token is
  // already consumed, so whoever intercepted it gets one try and no session.
  if (!payload || !handoffVerifierAccepted(payload.codeChallenge, (req.body as any)?.codeVerifier)) {
    return res.status(401).json({ error: 'Invalid or expired SAML handoff token' });
  }

  const { uid: idpSubject, orgId, attributes } = payload;
  // Never use the IdP's subject as the Firebase uid directly — any org's IdP
  // could then mint a session for any uid (another org's admin, a super
  // admin). Namespaced per org instead.
  const uid = ssoUid(orgId, idpSubject);

  try {
    // A saved-but-not-activated SAML draft is testable through
    // /saml/:orgSlug/test-verify, which never mints a session. Only an
    // activated SAML org may sign people in for real.
    const orgSnap = await admin.firestore().collection('orgs').doc(orgId).get();
    if (orgSnap.data()?.authMethod !== 'saml') {
      return res.status(403).json({ error: "SSO isn't active for this organization yet." });
    }

    const { email, displayName } = extractSamlProfile(attributes);

    // Embed orgId as a custom claim so AuthProvider can read it on re-launch
    const firebaseToken = await admin.auth().createCustomToken(uid, { orgId, email, displayName });

    // Upsert user doc in org subcollection
    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    const userRef = orgRef.collection('users').doc(uid);
    let previousUids: string[] = [];

    await admin.firestore().runTransaction(async (tx) => {
      const existing = await tx.get(userRef);

      // The first time an SSO identity signs in, it takes over this org's
      // previous account(s) for the same person:
      //  - the legacy SSO account keyed by the raw IdP subject, from before
      //    uids were namespaced per org, and
      //  - any account with the same email — SAML orgs are SSO-only, admins
      //    included, so e.g. the founder's email/password admin login.
      // It inherits their role, profile and org ownership, and the old
      // memberships are removed so they can't be used to bypass SSO. The
      // subject and email come from this org's signed IdP assertion, so
      // they're trusted within this org only.
      const previousAccounts: admin.firestore.DocumentSnapshot[] = [];
      let ownerUid: string | undefined;
      if (!existing.exists) {
        ownerUid = (await tx.get(orgRef)).data()?.ownerUid;
        // A subject that isn't a valid doc id never had a legacy account.
        if (idpSubject.length <= 128 && !idpSubject.includes('/') && idpSubject !== '.' && idpSubject !== '..') {
          const legacy = await tx.get(orgRef.collection('users').doc(idpSubject));
          if (legacy.exists && legacySsoAccountMatches(legacy.data()?.email, email)) previousAccounts.push(legacy);
        }
        if (email) {
          // Member emails are stored lowercase (see backfill-lowercase-emails.js);
          // the raw form also matches anything written before that.
          const emails = Array.from(new Set([email, email.toLowerCase()]));
          const matches = await tx.get(orgRef.collection('users').where('email', 'in', emails));
          for (const d of matches.docs) {
            if (d.id !== uid && !previousAccounts.some((p) => p.id === d.id)) previousAccounts.push(d);
          }
        }
      }
      previousUids = previousAccounts.map((d) => d.id);
      const previousProfiles = previousAccounts.map((d) => d.data() ?? {});
      const inheritedRole = inheritedSsoRole(previousProfiles.map((p) => p.role));
      const carried = existing.exists ? {} : carriedOverProfile(previousProfiles);

      tx.set(
        userRef,
        {
          // Profile from the account(s) taken over; anything below wins.
          ...carried,
          uid,
          orgId,
          email: email ? email.toLowerCase() : null,
          // Only write a name the IdP actually sent, so a missing attribute
          // doesn't erase a name the user entered on their profile.
          ...(displayName ? { displayName } : {}),
          lastLoginAt: admin.firestore.FieldValue.serverTimestamp(),
          // Role and createdAt are set only on first login, so an admin's
          // promotion (or an existing admin signing in via SSO) isn't reset.
          ...(existing.exists
            ? {}
            : {
                // SAML users start as student (admin can promote) unless they
                // inherit a role from a pre-SSO account above.
                role: inheritedRole ?? 'student',
                createdAt: carried.createdAt ?? admin.firestore.FieldValue.serverTimestamp(),
                ...(previousUids.length > 0 ? { ssoLinkedFrom: previousUids } : {}),
              }),
        },
        { merge: true },
      );

      if (previousUids.length > 0) {
        previousAccounts.forEach((d) => tx.delete(d.ref));
        tx.update(orgRef, {
          adminUids: admin.firestore.FieldValue.arrayRemove(...previousUids),
          ...(ownerUid && previousUids.includes(ownerUid) ? { ownerUid: uid } : {}),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        if (inheritedRole === 'admin') {
          tx.update(orgRef, { adminUids: admin.firestore.FieldValue.arrayUnion(uid) });
        }
        console.log(`[saml/exchange] SSO uid=${uid} took over account(s) ${previousUids.join(', ')} in org ${orgId} (role=${inheritedRole ?? 'student'})`);
      }
    });

    if (previousUids.length > 0) {
      // Best-effort and off the sign-in path: a failure only leaves old
      // history under the old uid, and the user doc's ssoLinkedFrom records
      // what to re-run.
      reassignMemberHistory(orgId, previousUids, uid).catch((e) =>
        console.error(`[saml/exchange] history reassignment failed for org ${orgId} ${previousUids.join(', ')} → ${uid}:`, e),
      );
    }

    return res.json({ firebaseToken });
  } catch (e) {
    console.error('SAML exchange failed:', e);
    return res.status(500).json({ error: 'Failed to mint Firebase token.' });
  }
});

// Points a member's history at their new uid after /saml/exchange took over
// their previous account(s), so ride stats, shift history and announcements
// stay attributed to them. Idempotent — safe to re-run with the same uids.
const MEMBER_HISTORY_FIELDS: Record<string, string[]> = {
  stopRequests: ['studentUid', 'driverUid'],
  feedback: ['studentUid'],
  driverSessions: ['driverUid'],
  boardingCounts: ['driverUid'],
  announcements: ['createdBy', 'deactivatedBy'],
};

async function reassignMemberHistory(orgId: string, fromUids: string[], toUid: string): Promise<void> {
  const db = admin.firestore();
  const orgRef = db.collection('orgs').doc(orgId);

  for (const fromUid of fromUids) {
    for (const [collection, fields] of Object.entries(MEMBER_HISTORY_FIELDS)) {
      for (const field of fields) {
        const snap = await orgRef.collection(collection).where(field, '==', fromUid).get();
        for (let i = 0; i < snap.docs.length; i += 450) {
          const batch = db.batch();
          snap.docs.slice(i, i + 450).forEach((d) => batch.update(d.ref, { [field]: toUid }));
          await batch.commit();
        }
      }
    }

    // Keep the name others see, unless the new uid already wrote its own.
    const oldPublic = orgRef.collection('publicUsers').doc(fromUid);
    const [oldPublicSnap, newPublicSnap] = await Promise.all([
      oldPublic.get(),
      orgRef.collection('publicUsers').doc(toUid).get(),
    ]);
    if (oldPublicSnap.exists) {
      if (!newPublicSnap.exists) await newPublicSnap.ref.set(oldPublicSnap.data()!);
      await oldPublic.delete();
    }

    // A bus doc is live position state for the old session, not history.
    await orgRef.collection('buses').doc(fromUid).delete();
  }
  console.log(`[saml/exchange] reassigned history in org ${orgId}: ${fromUids.join(', ')} → ${toUid}`);
}

// The reverse of the takeover in /saml/exchange, run when an org leaves SAML
// (its admin switches back, or a super admin uses "reset auth method to
// email"). Each SSO member that took over earlier account(s) (ssoLinkedFrom)
// is moved back onto the one that can still sign in, keeping its role,
// profile, org ownership and history. Without this the escape hatch strands
// everyone who'd signed in with SSO — the founder included: their password
// login has no membership any more, and the SSO uid can't sign in at all.
// SSO members with no earlier account are left as they are (they can register).
// Returns how many members were restored. Idempotent.
async function restorePreSsoAccounts(orgId: string): Promise<number> {
  const db = admin.firestore();
  const orgRef = db.collection('orgs').doc(orgId);
  const linked = await orgRef.collection('users').where('ssoLinkedFrom', '!=', null).get();

  let restored = 0;
  for (const ssoDoc of linked.docs) {
    const data = ssoDoc.data();
    const linkedFrom: unknown[] = Array.isArray(data.ssoLinkedFrom) ? data.ssoLinkedFrom : [];

    const loginEmails: Record<string, string | null> = {};
    for (const u of linkedFrom) {
      if (typeof u !== 'string') continue;
      try {
        loginEmails[u] = (await admin.auth().getUser(u)).email ?? null;
      } catch (e: any) {
        if (e?.code !== 'auth/user-not-found') throw e;
      }
    }
    const target = preSsoRestoreTarget(linkedFrom, data.email, loginEmails);
    if (!target) continue;

    const targetRef = orgRef.collection('users').doc(target);
    const role = await db.runTransaction(async (tx) => {
      const [orgSnap, targetSnap] = await Promise.all([tx.get(orgRef), tx.get(targetRef)]);
      const { ssoLinkedFrom: _linked, ...profile } = data;
      const role = inheritedSsoRole([data.role, targetSnap.data()?.role]) ?? data.role ?? 'student';
      tx.set(targetRef, {
        ...profile,
        uid: target,
        orgId,
        email: loginEmails[target]?.toLowerCase() ?? data.email ?? null,
        role,
        ssoRestoredFrom: ssoDoc.id,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      tx.delete(ssoDoc.ref);
      tx.update(orgRef, {
        adminUids: admin.firestore.FieldValue.arrayRemove(ssoDoc.id),
        ...(orgSnap.data()?.ownerUid === ssoDoc.id ? { ownerUid: target } : {}),
      });
      if (role === 'admin') {
        tx.update(orgRef, { adminUids: admin.firestore.FieldValue.arrayUnion(target) });
      }
      return role;
    });

    // The app and backend resolve the org from this claim; keep any others.
    const authUser = await admin.auth().getUser(target);
    if (!authUser.customClaims?.orgId) {
      await admin.auth().setCustomUserClaims(target, { ...(authUser.customClaims ?? {}), orgId });
    }

    reassignMemberHistory(orgId, [ssoDoc.id], target).catch((e) =>
      console.error(`[auth-config] history restore failed for org ${orgId} ${ssoDoc.id} → ${target}:`, e),
    );
    restored++;
    console.log(`[auth-config] restored SSO member ${ssoDoc.id} → pre-SSO uid ${target} in org ${orgId} (role=${role})`);
  }
  return restored;
}

// Lets an admin prove a draft SAML config actually works — a real SP-initiated
// round trip through startSamlLogin() — without the two side effects a real
// login would have: it never mints a Firebase session (so it can't hijack the
// admin's own active app session) and never touches the org's users
// subcollection (so a test run never creates a user record for the admin's
// IdP identity).
app.post('/saml/:orgSlug/test-verify', async (req: Request, res: Response) => {
  const clientIp = req.ip ?? 'unknown';
  if (samlTestVerifyLimit(clientIp)) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }

  const samlToken = (req.body as any)?.samlToken;
  if (!samlToken) return res.status(400).json({ error: 'Missing SAML handoff token' });

  const payload = await consumeHandoffToken(String(samlToken));
  if (!payload || !handoffVerifierAccepted(payload.codeChallenge, (req.body as any)?.codeVerifier)) {
    return res.status(401).json({ error: 'Invalid or expired SAML handoff token' });
  }

  const { email, displayName } = extractSamlProfile(payload.attributes);

  // Remember who the test signed in as: activation requires it to be the
  // activating admin (ssoActivationRejection), so nobody activates SSO with an
  // IdP account that won't carry their admin role over. Stored inside
  // samlConfig so saving a changed draft (which rewrites samlConfig) clears it.
  try {
    const orgRef = admin.firestore().collection('orgs').doc(payload.orgId);
    if ((await orgRef.get()).data()?.samlConfig) {
      await orgRef.update({
        'samlConfig.lastTest': { email: email ? email.toLowerCase() : null, atMs: Date.now() },
      });
    }
  } catch (e) {
    console.error('[saml/test-verify] failed to record test result:', e);
  }

  // Lets the setup screen warn the admin about attributes their IdP isn't
  // releasing, before real users sign in with blank profiles.
  const missingAttributes = [
    !email && 'email',
    !displayName && 'first and last name',
  ].filter(Boolean);

  return res.json({ ok: true, email: email ?? null, displayName: displayName ?? null, missingAttributes });
});

app.get('/saml/:orgSlug/metadata', async (req: Request, res: Response) => {
  try {
    const config = await loadOrgSamlConfig(req.params.orgSlug as string);
    const { sp } = buildIdpAndSp(config);
    res.type('application/xml');
    return res.send(sp.getMetadata());
  } catch (e: any) {
    return res.status(e?.status ?? 500).send(e?.message ?? 'Error generating metadata');
  }
});

// ---- Self-serve org creation ----

app.post('/orgs/create', async (req: Request, res: Response) => {
  if (orgCreateLimit(req.ip ?? 'unknown')) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }

  const {
    contactFirstName,
    contactLastName,
    contactEmail,
    contactPhone,
    orgName,
    orgType,
    website,
    estimatedRiders,
    heardAboutUs,
    description,
    agreedToTerms,
  } = req.body;

  if (!contactFirstName || !contactLastName || !contactEmail || !orgName || !orgType) {
    return res.status(400).json({
      error: 'contactFirstName, contactLastName, contactEmail, orgName and orgType are required',
    });
  }

  if (containsProfanity(orgName)) {
    return res.status(400).json({ error: 'Organization name contains inappropriate language.' });
  }

  // Basic email format check
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    return res.status(400).json({ error: 'Invalid email address' });
  }

  // Auto-generate slug; ensure uniqueness by appending a counter
  const baseSlug = (orgName as string)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 40);

  let slug = baseSlug;
  let attempt = 0;
  while (true) {
    const existing = await admin.firestore().collection('orgSlugs').doc(slug).get();
    if (!existing.exists) break;
    attempt++;
    slug = `${baseSlug}-${attempt}`;
    if (attempt > 99) return res.status(409).json({ error: 'Could not generate a unique slug' });
  }

  try {
    const orgRef = admin.firestore().collection('orgs').doc();
    const orgId = orgRef.id;

    const orgData: Record<string, any> = {
      orgId,
      name: orgName,
      slug,
      authMethod: 'email',
      // allowedEmailDomains not set = open self-registration (any email can sign up).
      // Admin can later restrict by setting specific domains or [] to disable.
      stops: [],
      routes: [],
      mapCenter: { latitude: 0, longitude: 0 },
      subscriptionStatus: 'trialing',
      subscriptionPlan: 'starter',
      trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000),
      adminUids: [],
      approved: false,
      reviewStatus: 'pending',
      founderEmail: (contactEmail as string).toLowerCase().trim(),
      // Drives role options in the app (e.g. parent accounts only for K-12).
      // Unknown values are dropped so they can't fail the rules' allow-list later.
      ...(KNOWN_ORG_TYPES.has(orgType as string) && { orgType }),
      agreedToTermsAt: agreedToTerms ? admin.firestore.FieldValue.serverTimestamp() : null,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    const batch = admin.firestore().batch();
    batch.set(orgRef, orgData);
    batch.set(admin.firestore().collection('orgSlugs').doc(slug), {
      orgId,
      name: orgName,
      authMethod: 'email',
    });
    batch.set(admin.firestore().collection('orgApplications').doc(orgId), {
      orgId,
      contactFirstName,
      contactLastName,
      contactEmail: (contactEmail as string).toLowerCase().trim(),
      contactPhone: contactPhone ?? null,
      orgName,
      orgType,
      website: website ?? null,
      estimatedRiders: estimatedRiders ?? null,
      heardAboutUs: heardAboutUs ?? null,
      description: description ?? null,
      reviewStatus: 'pending',
      submittedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await batch.commit();

    console.log(`[orgs/create] New org application: ${orgName} (${orgId}) by ${contactEmail}`);

    // Send application-received email — fire and forget so a mailer hiccup
    // never blocks the HTTP response.
    sendEmail({
      to: (contactEmail as string).toLowerCase().trim(),
      subject: 'Your Shuttler application has been received',
      html: orgApplicationReceivedTemplate({
        contactName: `${contactFirstName} ${contactLastName}`.trim(),
        orgName: orgName as string,
      }),
    }).catch((err) => console.error('[orgs/create] welcome email failed:', err));

    return res.status(201).json({
      orgId,
      name: orgName,
      slug,
      authMethod: 'email' as const,
      stops: [],
      mapCenter: { latitude: 0, longitude: 0 },
      subscriptionStatus: 'trialing' as const,
      subscriptionPlan: 'starter',
      approved: false,
      reviewStatus: 'pending',
    });
  } catch (e) {
    console.error('[orgs/create] error:', e);
    return res.status(500).json({ error: 'Failed to create organization' });
  }
});

// ---- Email/password registration ----

app.post('/auth/email/register', async (req: Request, res: Response) => {
  if (registerLimit(req.ip ?? 'unknown')) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }

  const { orgSlug, email, password, displayName, phone, agreedToTerms } = req.body;
  if (!orgSlug || !email || !password) {
    return res.status(400).json({ error: 'orgSlug, email and password are required' });
  }
  if (displayName && containsProfanity(displayName)) {
    return res.status(400).json({ error: 'Display name contains inappropriate language.' });
  }

  try {
    const slugDoc = await admin.firestore().collection('orgSlugs').doc(orgSlug).get();
    if (!slugDoc.exists) return res.status(404).json({ error: 'Org not found' });
    const { orgId } = slugDoc.data()!;

    const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
    if (!orgDoc.exists) return res.status(404).json({ error: 'Org document missing' });
    const org = orgDoc.data()!;

    // A self-serve application (POST /orgs/create) exists in Firestore — and
    // gets a 'trialing' subscriptionStatus — well before a super-admin has
    // reviewed it. Block real signups until that review has happened.
    if (!org.approved) {
      return res.status(403).json({ error: "This organization hasn't been approved yet." });
    }
    if (!(org.stops?.length > 0)) {
      return res.status(403).json({ error: "This organization hasn't finished setting up yet — check back soon." });
    }

    if (!['trialing', 'active'].includes(org.subscriptionStatus)) {
      return res.status(403).json({ error: 'Org subscription is not active' });
    }
    if (isTrialExpired(org.subscriptionStatus, org.trialEndsAt?.toMillis?.())) {
      return res.status(403).json({ error: "This organization's free trial has ended." });
    }

    // Phone-auth orgs (K-12) use SMS OTP for parents — email registration is
    // not available. Admins sign in with existing email accounts, not new ones.
    // SAML orgs are SSO-only — everyone, admins included, comes through the
    // IdP, or this endpoint would be an SSO bypass.
    const registrationError = emailRegistrationRejection(org.authMethod);
    if (registrationError) {
      return res.status(403).json({ error: registrationError });
    }

    // Enforce allowed email domains if the org has configured them.
    const allowedDomains: string[] = org.allowedEmailDomains ?? [];
    if (allowedDomains.length > 0) {
      if (!allowedDomains.includes(emailDomain(email as string))) {
        return res.status(403).json({
          error: `Registration is restricted to ${allowedDomains.join(', ')} email addresses.`,
        });
      }
    }

    // Check if a Firebase Auth user already exists for this email — e.g. the
    // person is already in another org, or Firestore was wiped but Auth wasn't.
    let authUser: admin.auth.UserRecord;
    let isRecovery = false;
    try {
      authUser = await admin.auth().getUserByEmail(email as string);
      // Auth user exists — check if they already have a profile in this org
      const existingProfile = await admin.firestore()
        .collection('orgs').doc(orgId)
        .collection('users').doc(authUser.uid)
        .get();
      if (existingProfile.exists) {
        return res.status(409).json({ error: 'An account with this email already exists' });
      }
      // Never take over an existing login by overwriting its password — that
      // let anyone hijack any account (super admins included) just by
      // "registering" its email in a second org. To add this org to an
      // existing account, the client must sign in to it first and send its
      // ID token, proving ownership.
      if ((await bearerUid(req)) !== authUser.uid) {
        return res.status(409).json({
          error: 'An account with this email already exists. Enter its password to add this organization to it.',
          code: 'account_exists',
        });
      }
      isRecovery = true;
      console.log(`[register] Adding existing auth user uid=${authUser.uid} to orgId=${orgId}`);
    } catch (lookupErr: any) {
      if (lookupErr?.code !== 'auth/user-not-found') throw lookupErr;
      // Normal path — create a fresh auth user
      authUser = await admin.auth().createUser({
        email: email as string,
        password: password as string,
        displayName: displayName as string | undefined,
      });
    }

    // Merge rather than replace — this uid may already carry other claims
    // (e.g. superAdmin) that a bare { orgId } write would silently erase.
    await admin.auth().setCustomUserClaims(authUser.uid, { ...(authUser.customClaims ?? {}), orgId });

    try {
      console.log(`[register] Writing user doc → orgs/${orgId}/users/${authUser.uid}`);
      // Founder admin only for an org that has no owner yet. The email isn't
      // verified at this point, and founderEmail can be (re)set later from the
      // super-admin panel — on an owned org that would let whoever registers
      // the address first take the org over.
      const isFounder =
        !org.ownerUid &&
        typeof org.founderEmail === 'string' &&
        org.founderEmail.toLowerCase() === (email as string).toLowerCase().trim();
      const role = isFounder ? 'admin' : 'student';
      const pendingApproval = !isFounder && requiresMemberApproval(org);

      await admin.firestore()
        .collection('orgs').doc(orgId)
        .collection('users').doc(authUser.uid)
        .set({
          uid: authUser.uid,
          orgId,
          email: (email as string).trim().toLowerCase(),
          displayName: displayName ?? null,
          phone: phone ?? null,
          role,
          agreedToTermsAt: agreedToTerms ? admin.firestore.FieldValue.serverTimestamp() : null,
          lastLoginAt: admin.firestore.FieldValue.serverTimestamp(),
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          ...(pendingApproval
            ? { approvalStatus: 'pending', approvalRequestedAt: admin.firestore.FieldValue.serverTimestamp() }
            : {}),
        });

      if (pendingApproval) {
        notifyAdminsOfPendingMember(orgId, (displayName as string | undefined) ?? (email as string)).catch((err) =>
          console.error('[register] pending-member push failed:', err));
      }

      if (isFounder) {
        await admin.firestore().collection('orgs').doc(orgId).update({
          adminUids: admin.firestore.FieldValue.arrayUnion(authUser.uid),
          ownerUid: authUser.uid, // locked — never reassigned
          founderEmail: admin.firestore.FieldValue.delete(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
      console.log(`[register] User doc written successfully for uid=${authUser.uid} (recovery=${isRecovery})`);

      sendEmail({
        to: email as string,
        subject: `Welcome to ${org.name} on Shuttler`,
        html: welcomeTemplate({
          name: (displayName as string | undefined) ?? (email as string).split('@')[0],
          orgName: org.name,
          role,
        }),
      }).catch((err) => console.error('[register] welcome email failed:', err));
    } catch (firestoreErr: any) {
      console.error(`[register] Firestore write FAILED for uid=${authUser.uid} orgId=${orgId}:`, firestoreErr);
      if (!isRecovery) {
        await admin.auth().deleteUser(authUser.uid).catch((delErr) =>
          console.error('[register] Cleanup deleteUser also failed:', delErr),
        );
      }
      return res.status(500).json({ error: 'Registration failed: could not save user profile.' });
    }

    return res.json({ uid: authUser.uid });
  } catch (e: any) {
    console.error('[register] error:', e);
    return res.status(500).json({ error: 'Registration failed' });
  }
});

// ---- Admin: list org members ----

app.get(
  '/admin/orgs/:orgId/users',
  requireAuth,
  requireOrgAdmin,
  async (req: Request, res: Response) => {
    const orgId = req.params.orgId as string;
    try {
      const snap = await admin.firestore()
        .collection('orgs').doc(orgId)
        .collection('users')
        .orderBy('createdAt', 'desc')
        .get();
      const users = snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
      return res.json(users);
    } catch (e) {
      console.error('List users error:', e);
      return res.status(500).json({ error: 'Failed to list users' });
    }
  },
);

// ---- Admin: set member role ----

app.post(
  '/admin/orgs/:orgId/users/:uid/role',
  requireAuth,
  requireOrgAdmin,
  async (req: Request, res: Response) => {
    const { orgId, uid } = req.params as { orgId: string; uid: string };
    const { role } = req.body;

    if (!['student', 'driver', 'admin'].includes(role)) {
      return res.status(400).json({ error: 'role must be student, driver, or admin' });
    }

    try {
      // Prevent changing the caller's own role (must ask another admin).
      const callerUid = (req as any).uid as string;
      if (uid === callerUid) {
        return res.status(403).json({ error: 'You cannot change your own role. Ask another admin.' });
      }

      const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
      const ownerUid: string | undefined = orgDoc.data()?.ownerUid;

      // The org owner's role is permanent — no admin can demote them.
      if (ownerUid && uid === ownerUid) {
        return res.status(403).json({ error: 'The org owner\'s role cannot be changed.' });
      }

      const usersRef = admin.firestore().collection('orgs').doc(orgId).collection('users');
      const userRef = usersRef.doc(uid);

      // In a transaction so two admins demoting each other at the same moment
      // can't both see "2 admins left" and leave the org with none.
      const outcome = await admin.firestore().runTransaction(async (tx) => {
        const snap = await tx.get(userRef);
        if (!snap.exists) return 'not_found' as const;

        // Prevent demoting the last admin (would lock everyone out).
        if (role !== 'admin' && snap.data()?.role === 'admin') {
          const adminSnap = await tx.get(usersRef.where('role', '==', 'admin'));
          if (adminSnap.size <= 1) return 'last_admin' as const;
        }

        tx.update(userRef, { role, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        return 'updated' as const;
      });

      if (outcome === 'not_found') return res.status(404).json({ error: 'User not found in this org' });
      if (outcome === 'last_admin') {
        return res.status(403).json({ error: 'Cannot demote the last admin. Promote someone else first.' });
      }
      return res.json({ uid, role });
    } catch (e) {
      console.error('Set role error:', e);
      return res.status(500).json({ error: 'Failed to update role' });
    }
  },
);

// A parent's child profiles (names and grades) live in a subcollection under
// their member doc. Firestore doesn't delete subcollections with their parent
// doc, so removing or deleting a member must clear it explicitly; otherwise
// the children's names outlive the parent's account. Run before the member doc
// is deleted. A no-op for members with no children.
async function deleteMemberChildren(orgRef: admin.firestore.DocumentReference, uid: string): Promise<void> {
  await admin.firestore().recursiveDelete(orgRef.collection('users').doc(uid).collection('children'));
}

// ---- Admin: remove member from org ----

app.delete(
  '/admin/orgs/:orgId/users/:uid',
  requireAuth,
  requireOrgAdmin,
  async (req: Request, res: Response) => {
    const { orgId, uid } = req.params as { orgId: string; uid: string };
    try {
      const callerUid = (req as any).uid as string;
      if (uid === callerUid) {
        return res.status(403).json({ error: 'You cannot remove yourself. Ask another admin.' });
      }

      const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
      const ownerUid: string | undefined = orgDoc.data()?.ownerUid;
      if (ownerUid && uid === ownerUid) {
        return res.status(403).json({ error: 'The org owner cannot be removed.' });
      }

      const batch = admin.firestore().batch();
      const userRef = admin.firestore().collection('orgs').doc(orgId).collection('users').doc(uid);
      const pubRef = admin.firestore().collection('orgs').doc(orgId).collection('publicUsers').doc(uid);

      const [userSnap, pubSnap] = await Promise.all([userRef.get(), pubRef.get()]);
      if (!userSnap.exists) return res.status(404).json({ error: 'User not found in this org' });

      await deleteMemberChildren(orgDoc.ref, uid);
      batch.delete(userRef);
      if (pubSnap.exists) batch.delete(pubRef);
      // A driver removed mid-shift can't write their bus doc any more (no
      // member doc), and nobody else clears it, so riders would see the bus
      // frozen at its last fix. A no-op for riders, who have no bus doc.
      batch.delete(orgDoc.ref.collection('buses').doc(uid));
      await batch.commit();

      return res.json({ uid, removed: true });
    } catch (e) {
      console.error('Remove user error:', e);
      return res.status(500).json({ error: 'Failed to remove user' });
    }
  },
);

// ---- Admin: approve or decline a pending member (K-12 / phone orgs) ----
// Body: { decision: 'approve' | 'decline', reason?: string }. Declining keeps
// the doc (status 'declined', no access) so the person sees why and can ask
// again; removing them outright is still DELETE /admin/orgs/:orgId/users/:uid.

app.post(
  '/admin/orgs/:orgId/users/:uid/approval',
  requireAuth,
  requireOrgAdmin,
  async (req: Request, res: Response) => {
    const { orgId, uid } = req.params as { orgId: string; uid: string };
    const { decision, reason } = req.body as { decision?: string; reason?: unknown };
    if (decision !== 'approve' && decision !== 'decline') {
      return res.status(400).json({ error: "decision must be 'approve' or 'decline'" });
    }
    const callerUid = (req as any).uid as string;
    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    const userRef = orgRef.collection('users').doc(uid);

    try {
      const outcome = await admin.firestore().runTransaction(async (tx) => {
        const snap = await tx.get(userRef);
        if (!snap.exists) return { status: 'not_found' as const };
        if (memberApprovalStatus(snap.data()) !== 'pending') return { status: 'not_pending' as const };
        if (decision === 'approve') {
          tx.update(userRef, {
            approvalStatus: 'approved',
            approvedAt: admin.firestore.FieldValue.serverTimestamp(),
            approvedBy: callerUid,
            declineReason: admin.firestore.FieldValue.delete(),
          });
        } else {
          tx.update(userRef, {
            approvalStatus: 'declined',
            declinedAt: admin.firestore.FieldValue.serverTimestamp(),
            declinedBy: callerUid,
            declineReason: cleanDeclineReason(reason),
          });
        }
        return { status: 'ok' as const, pushToken: snap.data()?.expoPushToken as string | undefined };
      });

      if (outcome.status === 'not_found') return res.status(404).json({ error: 'User not found in this org' });
      if (outcome.status === 'not_pending') {
        return res.status(409).json({ error: 'This request was already handled.' });
      }

      if (outcome.pushToken) {
        const orgName = (await orgRef.get()).data()?.name ?? 'your school';
        sendExpoPushNotifications(
          [outcome.pushToken],
          decision === 'approve' ? "You're approved!" : 'Request not approved',
          decision === 'approve'
            ? `${orgName} approved your account. Open Shuttler to see the bus live.`
            : `${orgName} didn't approve your request. Please contact the school office.`,
          { type: decision === 'approve' ? 'member_approved' : 'member_declined', orgId },
        ).catch((e) => console.error('[approval] push failed:', e));
      }
      await writeAdminAudit(req, decision === 'approve' ? 'approve-member' : 'decline-member', orgId, { uid })
        .catch((e) => console.error('[approval] audit failed:', e));
      return res.json({ uid, approvalStatus: decision === 'approve' ? 'approved' : 'declined' });
    } catch (e) {
      console.error('Member approval error:', e);
      return res.status(500).json({ error: 'Failed to update the request' });
    }
  },
);

// ---- Member: ask again after being declined ----
// Body: { application? } — required for phone sign-ins (same as first sign-up).

const reapplyLimit = createRateLimiter(60 * 60_000, 3);

app.post('/orgs/:orgId/membership/reapply', requireAuth, async (req: Request, res: Response) => {
  const orgId = req.params.orgId as string;
  const uid = (req as any).uid as string;
  if (reapplyLimit(uid)) {
    return res.status(429).json({ error: 'Too many requests. Try again later.' });
  }
  const provider = (req as any).claims?.firebase?.sign_in_provider as string | undefined;
  const userRef = admin.firestore().collection('orgs').doc(orgId).collection('users').doc(uid);

  try {
    const snap = await userRef.get();
    if (!snap.exists || memberApprovalStatus(snap.data()) !== 'declined') {
      return res.status(409).json({ error: 'There is no declined request to resend.' });
    }

    let application: ParentApplication | null = null;
    if (provider === 'phone') {
      const parsed = parseParentApplication((req.body as any)?.application);
      if ('error' in parsed) return res.status(422).json({ error: parsed.error, code: 'application_required' });
      if ([parsed.fullName, ...parsed.children.map((c) => c.name)].some(containsProfanity)) {
        return res.status(400).json({ error: 'Names contain inappropriate language.' });
      }
      application = parsed;
    }

    const batch = admin.firestore().batch();
    batch.update(userRef, {
      approvalStatus: 'pending',
      approvalRequestedAt: admin.firestore.FieldValue.serverTimestamp(),
      declineReason: admin.firestore.FieldValue.delete(),
      ...(application
        ? {
            displayName: application.fullName,
            relationship: application.relationship,
            approvalRequest: { children: application.children },
          }
        : {}),
    });
    if (application) {
      // Replace the children profiles with what they just entered.
      const existing = await userRef.collection('children').get();
      existing.docs.forEach((d) => batch.delete(d.ref));
      for (const child of application.children) {
        batch.set(userRef.collection('children').doc(), {
          name: child.name,
          grade: child.grade,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
    }
    await batch.commit();

    notifyAdminsOfPendingMember(orgId, application?.fullName ?? snap.data()?.displayName ?? 'Someone').catch((e) =>
      console.error('[reapply] pending-member push failed:', e));
    return res.json({ approvalStatus: 'pending' });
  } catch (e) {
    console.error('[reapply] error:', e);
    return res.status(500).json({ error: 'Failed to resend your request' });
  }
});

// Push every admin of the org that someone is waiting for approval.
async function notifyAdminsOfPendingMember(orgId: string, name: string): Promise<void> {
  const admins = await admin.firestore()
    .collection('orgs').doc(orgId).collection('users')
    .where('role', '==', 'admin')
    .get();
  const tokens = admins.docs
    .map((d) => d.data()?.expoPushToken)
    .filter((t): t is string => typeof t === 'string' && !!t);
  await sendExpoPushNotifications(
    tokens,
    'New member waiting for approval',
    `${name} asked to join. Review the request in Org Setup → People.`,
    { type: 'member_pending', orgId },
  );
}

// ---- Self-service account deletion (Apple App Store 5.1.1(v) requirement) ----
// A user deletes their own account: removes their Firestore membership, public
// profile, and Firebase Auth identity. The org OWNER is blocked — they must
// wind down the organization (cancel subscription, delete org) first so the
// subscription and other members aren't orphaned.
app.delete('/account', requireAuth, async (req: Request, res: Response) => {
  const uid = (req as any).uid as string;
  const { orgId } = req.body as { orgId?: string };

  try {
    // Checked across every org, not just the one in the body — otherwise an
    // owner could omit orgId and leave their org with no owner.
    const ownedOrgs = await admin.firestore().collection('orgs').where('ownerUid', '==', uid).limit(1).get();
    if (!ownedOrgs.empty) {
      return res.status(409).json({
        error:
          'As the organization owner, please cancel your subscription and delete your organization before deleting your account. Contact support@shuttler.net for help.',
      });
    }

    if (orgId) {
      const orgRef = admin.firestore().collection('orgs').doc(orgId);

      // Scrub PII from the user's stop requests. Anonymize rather than delete so
      // the org keeps aggregate ridership history (status/stop/timestamps remain).
      const reqSnap = await orgRef
        .collection('stopRequests')
        .where('studentUid', '==', uid)
        .get();
      const reqDocs = reqSnap.docs;
      for (let i = 0; i < reqDocs.length; i += 450) {
        const scrubBatch = admin.firestore().batch();
        for (const d of reqDocs.slice(i, i + 450)) {
          scrubBatch.update(d.ref, {
            studentUid: admin.firestore.FieldValue.delete(),
            studentEmail: admin.firestore.FieldValue.delete(),
            childName: admin.firestore.FieldValue.delete(),
            childGrade: admin.firestore.FieldValue.delete(),
          });
        }
        await scrubBatch.commit();
      }

      await deleteMemberChildren(orgRef, uid);

      const batch = admin.firestore().batch();
      batch.delete(orgRef.collection('users').doc(uid));
      // A driver's bus doc (keyed by uid) holds their last GPS fix while they
      // share. The app clears it when a shift ends or at the next sign-in
      // (busReconcile), and neither happens after the account is gone — e.g.
      // deleted from Profile mid-shift. Deleted in the same batch as the user
      // doc, so the rules stop the phone from writing it again (no member doc).
      // A no-op for riders, who have no bus doc.
      batch.delete(orgRef.collection('buses').doc(uid));
      const pubRef = orgRef.collection('publicUsers').doc(uid);
      const pubSnap = await pubRef.get();
      if (pubSnap.exists) batch.delete(pubRef);
      await batch.commit();
    }

    // Remove the auth identity last so a Firestore failure above doesn't strand
    // the user without a login. Best-effort: a missing auth user is still success.
    await admin.auth().deleteUser(uid).catch((e) => {
      console.error('[delete account] auth deleteUser failed:', e);
    });

    return res.json({ deleted: true });
  } catch (e) {
    console.error('Delete account error:', e);
    return res.status(500).json({ error: 'Failed to delete account' });
  }
});

// ---- Owner: delete organization (wind-down) ----
// Owner-only (stricter than requireOrgAdmin). Immediately cancels every
// remaining Stripe subscription on the org's customer — including the data
// add-on, which is a separate subscription — then recursively deletes the org
// doc and all subcollections (users, publicUsers, stopRequests, routes,
// announcements, feedback, boardingCounts, …) plus the orgSlugs mapping and
// pending orgInvites. The Stripe customer is kept for invoice history.

app.delete('/admin/orgs/:orgId', requireAuth, async (req: Request, res: Response) => {
  const orgId = req.params.orgId as string;
  const uid = (req as any).uid as string;

  try {
    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    const orgSnap = await orgRef.get();
    if (!orgSnap.exists) return res.status(404).json({ error: 'Org not found' });
    const org = orgSnap.data()!;

    if (org.ownerUid !== uid && !(await hasLiveSuperAdminSession(req))) {
      return res.status(403).json({ error: 'Only the organization owner can delete the organization.' });
    }

    // Cancel all remaining Stripe subscriptions immediately (main plan AND the
    // data add-on). A stale customer from the old Stripe account is skipped —
    // there is nothing to cancel in the active account.
    if (org.stripeCustomerId) {
      try {
        const subs = await stripe.subscriptions.list({
          customer: org.stripeCustomerId,
          status: 'all',
          limit: 100,
        });
        for (const sub of subs.data) {
          if (sub.status !== 'canceled' && sub.status !== 'incomplete_expired') {
            await stripe.subscriptions.cancel(sub.id);
            console.log(`[delete org] canceled subscription ${sub.id} for org ${orgId}`);
          }
        }
      } catch (e: any) {
        const code: string = e?.code ?? e?.raw?.code ?? '';
        if (code !== 'resource_missing' && !/no such customer/i.test(e?.message ?? '')) {
          console.error('[delete org] Stripe cancel failed:', e);
          return res.status(502).json({
            error: 'Could not cancel the Stripe subscription. Nothing was deleted — please try again or contact support@shuttler.net.',
          });
        }
      }
    }

    // Top-level docs that reference the org.
    if (org.slug) {
      await admin.firestore().collection('orgSlugs').doc(org.slug).delete();
    }
    if (org.joinCode) {
      await admin.firestore().collection('orgJoinCodes').doc(org.joinCode).delete().catch(() => {});
    }
    const invites = await admin.firestore().collection('orgInvites').where('orgId', '==', orgId).get();
    const inviteBatch = admin.firestore().batch();
    invites.docs.forEach((d) => inviteBatch.delete(d.ref));
    await inviteBatch.commit();

    // The org doc and every subcollection under it.
    await admin.firestore().recursiveDelete(orgRef);

    console.log(`[delete org] org ${orgId} (${org.name ?? 'unnamed'}) deleted by owner ${uid}`);
    return res.json({ deleted: true });
  } catch (e) {
    console.error('Delete org error:', e);
    return res.status(500).json({ error: 'Failed to delete organization' });
  }
});

// ---- Admin: read auth config ----
//
// Org GETs (/orgs/:slug, /orgs/by-id/:orgId) strip samlConfig entirely since
// they're unauthenticated and the cert shouldn't be public. This endpoint is
// admin-only and returns just enough to repopulate the Auth tab on reload —
// the IdP Entity ID/SSO URL (not secret) plus whether a cert is on file, never
// the cert itself.

app.get(
  '/admin/orgs/:orgId/auth-config',
  requireAuth,
  requireOrgAdmin,
  async (req: Request, res: Response) => {
    const orgId = req.params.orgId as string;
    const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
    if (!orgDoc.exists) return res.status(404).json({ error: 'Org not found' });
    const data = orgDoc.data()!;
    const saml = data.samlConfig as { idpEntityId?: string; idpSsoUrl?: string; idpSigningCert?: string } | undefined;

    return res.json({
      authMethod: data.authMethod ?? 'email',
      allowedEmailDomains: data.allowedEmailDomains ?? [],
      samlDraft: saml
        ? {
            idpEntityId: saml.idpEntityId ?? '',
            idpSsoUrl: saml.idpSsoUrl ?? '',
            hasCert: Boolean(saml.idpSigningCert),
          }
        : null,
    });
  },
);

// ---- Admin: save auth config ----

app.post(
  '/admin/orgs/:orgId/auth-config',
  requireAuth,
  requireOrgAdmin,
  async (req: Request, res: Response) => {
    const orgId = req.params.orgId as string;
    const orgSlug = (req as any).orgSlug as string;
    const { authMethod, samlConfig, allowedEmailDomains, activate } = req.body;

    const update: Record<string, any> = {
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    // Only overwrite allowedEmailDomains when the admin explicitly sends it.
    // Omitting it preserves whatever was previously configured.
    if (allowedEmailDomains !== undefined) {
      const domains = normalizeAllowedEmailDomains(allowedEmailDomains);
      if (!domains) {
        return res.status(400).json({ error: 'allowedEmailDomains must be a list of domains like "school.edu".' });
      }
      update.allowedEmailDomains = domains;
    }

    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    const current = (await orgRef.get()).data() ?? {};
    const wasSaml = current.authMethod === 'saml';

    let spEntityId: string | undefined;
    let acsUrl: string | undefined;

    if (authMethod === 'saml' && !samlConfig) {
      // Domains-only save for an SSO org (e.g. the super-admin panel's
      // "Allowed domains"). This used to fall through to the branch below,
      // which deleted samlConfig while leaving authMethod 'saml' — locking
      // the whole org out. Never touch the SAML config or method here.
    } else if (authMethod === 'saml' && samlConfig) {
      acsUrl = `${API_BASE_URL}/saml/${orgSlug}/acs`;
      spEntityId = `${API_BASE_URL}/orgs/${orgId}`;

      if (isLoopbackUrl(acsUrl) || isLoopbackUrl(spEntityId)) {
        console.error('[auth-config] Refusing to save SAML config with a loopback SP URL — API_BASE_URL is not set for this environment', { API_BASE_URL });
        return res.status(500).json({
          error: 'Backend is not configured with a public API_BASE_URL in this environment, so the SSO endpoints it would generate are unreachable. Contact Shuttler support before continuing.',
        });
      }

      // The client never receives the stored certificate back (see the GET
      // handler above), so a blank idpSigningCert here means "unchanged", not
      // "clear it" — fall back to whatever's already on file.
      let idpSigningCert = samlConfig.idpSigningCert;
      if (!idpSigningCert) {
        const existing = await admin.firestore().collection('orgs').doc(orgId).get();
        // '' not undefined — an admin can legitimately save a draft before
        // ever entering a cert, and Firestore rejects literal `undefined`.
        idpSigningCert = existing.data()?.samlConfig?.idpSigningCert ?? '';
      }

      update.samlConfig = {
        idpEntityId: samlConfig.idpEntityId,
        idpSsoUrl: samlConfig.idpSsoUrl,
        idpSigningCert,
        acsUrl,
        spEntityId,
      };
      // Saving SAML details never flips the org live on its own — the SP
      // endpoints (login/acs/metadata) key off org.samlConfig regardless of
      // authMethod, so a draft is fully testable. Only an explicit
      // activate:true (sent after a successful test) changes authMethod.
      if (activate === true && !wasSaml) {
        const claims = (req as any).claims as admin.auth.DecodedIdToken | undefined;
        const callerUid = (req as any).uid as string;
        const stored = current.samlConfig ?? {};
        // The tested config must be the one going live.
        const sameConfig = stored.idpEntityId === samlConfig.idpEntityId
          && stored.idpSsoUrl === samlConfig.idpSsoUrl
          && (!samlConfig.idpSigningCert || samlConfig.idpSigningCert === stored.idpSigningCert);
        const callerDoc = await orgRef.collection('users').doc(callerUid).get();
        const rejection = !isSuperAdminClaims(claims) && !sameConfig
          ? 'Save and test this SSO configuration before activating it.'
          : ssoActivationRejection({
              lastTest: stored.lastTest,
              callerEmails: [claims?.email, callerDoc.data()?.email],
              isSuperAdmin: isSuperAdminClaims(claims),
              nowMs: Date.now(),
            });
        if (rejection) return res.status(409).json({ error: rejection, code: 'sso_activation_blocked' });
        update.authMethod = 'saml';
      } else if (activate === true) {
        update.authMethod = 'saml';
      }
    } else {
      // Switching to email/phone is a single step — there's no untested
      // config to gate, and it's always safe to fall back to a known-good method.
      const methodError = directAuthMethodRejection(authMethod);
      if (methodError) return res.status(400).json({ error: methodError });
      update.samlConfig = admin.firestore.FieldValue.delete();
      update.authMethod = authMethod;
    }

    await orgRef.update(update);
    if (update.authMethod) {
      await admin.firestore()
        .collection('orgSlugs').doc(orgSlug)
        .update({ authMethod: update.authMethod });
    }

    // Leaving SSO: /saml/exchange moved each linked member (the founder's
    // password admin login included) onto an SSO-only uid that can't sign in
    // any more. Move them back so they — and their admin role and ownership —
    // can sign in with their original login again.
    let restored = 0;
    if (wasSaml && update.authMethod && update.authMethod !== 'saml') {
      try {
        restored = await restorePreSsoAccounts(orgId);
      } catch (e) {
        console.error(`[auth-config] restoring pre-SSO accounts failed for org ${orgId}:`, e);
        return res.status(500).json({
          error: 'Sign-in method changed, but restoring members\' previous logins failed. Contact support@shuttler.net.',
        });
      }
    }

    return res.json({ ok: true, spEntityId, acsUrl, activated: update.authMethod === 'saml', restoredAccounts: restored });
  },
);

// ---- Org Settings (general) ----

app.patch(
  '/orgs/:orgId',
  requireAuth,
  requireOrgAdmin,
  async (req: Request, res: Response) => {
    const orgId = req.params.orgId as string;
    const { breakSettings, driversChooseRoute, listed } = req.body as {
      breakSettings?: Record<string, any>;
      driversChooseRoute?: unknown;
      listed?: unknown;
    };

    const update: Record<string, any> = {
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    if (breakSettings !== undefined) {
      const enabled = typeof breakSettings.enabled === 'boolean' ? breakSettings.enabled : false;
      const maxMinutes = typeof breakSettings.maxMinutes === 'number' && breakSettings.maxMinutes > 0 ? breakSettings.maxMinutes : 15;
      const breaksPerShift = typeof breakSettings.breaksPerShift === 'number' && breakSettings.breaksPerShift > 0 ? breakSettings.breaksPerShift : 1;
      update.breakSettings = { enabled, maxMinutes, breaksPerShift };
    }

    // "Allow drivers to choose their route" (see firestore.rules, buses).
    if (driversChooseRoute !== undefined) {
      if (typeof driversChooseRoute !== 'boolean') {
        return res.status(400).json({ error: 'driversChooseRoute must be true or false.' });
      }
      update.driversChooseRoute = driversChooseRoute;
    }

    // "List publicly" — off hides the org from the public picker and the
    // shuttler.net search; riders then find it by join code.
    if (listed !== undefined) {
      if (typeof listed !== 'boolean') {
        return res.status(400).json({ error: 'listed must be true or false.' });
      }
      update.listed = listed;
    }

    await admin.firestore().collection('orgs').doc(orgId).update(update);
    return res.json({ ok: true });
  },
);

// ---- Billing ----

// The org's current subscription if it's still live, else null — including
// when the stored id no longer exists in Stripe (e.g. after an account
// migration), so the org can simply subscribe again.
async function retrieveLiveSubscription(subId: string | undefined): Promise<Stripe.Subscription | null> {
  if (!subId) return null;
  try {
    const sub = await stripe.subscriptions.retrieve(subId);
    return isLiveSubscription(sub.status) ? sub : null;
  } catch (e: any) {
    if ((e?.code ?? e?.raw?.code) === 'resource_missing') return null;
    throw e;
  }
}

// The client only ever sends 'shuttler://billing' as returnUrl, but it's
// client-supplied and gets embedded directly into Stripe's success/cancel/
// return URLs — whitelist the scheme so a tampered request can't redirect a
// completed checkout session to an arbitrary URL.
function isAllowedReturnUrl(url: unknown): url is string {
  return typeof url === 'string' && url.startsWith('shuttler://');
}

app.post('/billing/create-checkout-session', requireAuth, async (req: Request, res: Response) => {
  const { orgId, plan, returnUrl } = req.body;
  const uid = (req as any).uid as string;
  if (!isAllowedReturnUrl(returnUrl)) {
    return res.status(400).json({ error: 'Invalid returnUrl' });
  }
  let openingPlanChange = false;

  try {
    const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
    if (!orgDoc.exists) return res.status(404).json({ error: 'Org not found' });
    const org = orgDoc.data()!;

    const userDoc = await admin.firestore().collection('orgs').doc(orgId).collection('users').doc(uid).get();
    if (!userDoc.exists || userDoc.data()!.role !== 'admin') {
      return res.status(403).json({ error: 'Not authorized' });
    }

    const priceId = PLAN_PRICE_IDS[plan];
    if (!priceId) {
      console.error(`[billing] Missing price ID for plan "${plan}". Set STRIPE_PRICE_${plan.toUpperCase()} in Railway env vars.`);
      return res.status(400).json({ error: `Plan "${plan}" is not configured. Please contact support.` });
    }

    // An org that already pays for a plan switches plans on that same
    // subscription. A second checkout would create a second subscription and
    // the old one would keep billing. The customer portal opens straight on
    // Stripe's confirmation page for this one change — prorated, with the
    // card on file.
    const currentSub = await retrieveLiveSubscription(org.stripeSubscriptionId);
    if (currentSub) {
      const planPriceIds = Object.values(PLAN_PRICE_IDS).filter(Boolean);
      const planItem = currentSub.items.data.find((i) => planPriceIds.includes(i.price.id));
      if (!planItem) {
        // A custom-priced deal set up in the Stripe dashboard (e.g. Enterprise).
        return res.status(409).json({ error: 'Your plan was set up by the Shuttler team. Contact support@shuttler.net to change it.' });
      }
      if (planItem.price.id === priceId) {
        return res.status(409).json({ error: "You're already on this plan." });
      }
      openingPlanChange = true;
      const portal = await stripe.billingPortal.sessions.create({
        customer: typeof currentSub.customer === 'string' ? currentSub.customer : currentSub.customer.id,
        return_url: returnUrl,
        flow_data: {
          type: 'subscription_update_confirm',
          subscription_update_confirm: {
            subscription: currentSub.id,
            items: [{ id: planItem.id, price: priceId, quantity: 1 }],
          },
          after_completion: {
            type: 'redirect',
            redirect: { return_url: `${returnUrl}?plan_changed=1` },
          },
        },
      });
      return res.json({ url: portal.url, mode: 'plan_change' });
    }

    let customerId: string = org.stripeCustomerId;
    if (!customerId) {
      const customer = await stripe.customers.create({ name: org.name, metadata: { orgId } });
      customerId = customer.id;
      await admin.firestore().collection('orgs').doc(orgId).update({ stripeCustomerId: customerId });
    }

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${returnUrl}?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: returnUrl,
      metadata: { orgId, plan },
      subscription_data: { metadata: { orgId, plan } },
    });

    return res.json({ url: session.url });
  } catch (e: any) {
    console.error('Checkout session error:', e);
    // Surface actionable Stripe errors so misconfiguration is easy to spot
    const type: string = e?.type ?? '';
    const code: string = e?.code ?? e?.raw?.code ?? '';
    const message: string = e?.message ?? '';
    if (type === 'StripeAuthenticationError' || message.includes('API key')) {
      return res.status(500).json({ error: 'Payment service is misconfigured. Please contact support.' });
    }
    // Plan switching isn't enabled (or the plan's price isn't listed) in the
    // Stripe customer portal settings.
    if (openingPlanChange && type === 'StripeInvalidRequestError') {
      console.error('[billing] Plan change portal session failed — enable "Customers can switch plans" with all plan prices in Stripe → Settings → Billing → Customer portal.');
      return res.status(500).json({ error: "Plan changes aren't available yet. Please contact support@shuttler.net." });
    }
    // Stored stripeCustomerId no longer exists in the active Stripe account
    // (e.g. stale ID after a Stripe account migration).
    if (code === 'resource_missing' || /no such customer/i.test(message)) {
      return res.status(409).json({ error: 'Your billing record is out of date. Please contact support@shuttler.net to reconnect your subscription.' });
    }
    if (type === 'StripeInvalidRequestError') {
      return res.status(500).json({ error: 'Payment configuration error. Please contact support.' });
    }
    return res.status(500).json({ error: 'Failed to create checkout session' });
  }
});

app.post('/billing/create-portal-session', requireAuth, async (req: Request, res: Response) => {
  const { orgId, returnUrl } = req.body;
  const uid = (req as any).uid as string;
  if (!isAllowedReturnUrl(returnUrl)) {
    return res.status(400).json({ error: 'Invalid returnUrl' });
  }

  try {
    const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
    if (!orgDoc.exists) return res.status(404).json({ error: 'Org not found' });
    const org = orgDoc.data()!;

    const userDoc2 = await admin.firestore().collection('orgs').doc(orgId).collection('users').doc(uid).get();
    if (!userDoc2.exists || userDoc2.data()!.role !== 'admin') {
      return res.status(403).json({ error: 'Not authorized' });
    }

    if (!org.stripeCustomerId) {
      return res.status(400).json({ error: 'No billing account found. Subscribe first.' });
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: org.stripeCustomerId,
      return_url: returnUrl,
    });

    return res.json({ url: session.url });
  } catch (e: any) {
    console.error('Portal session error:', e);
    const type: string = e?.type ?? '';
    const code: string = e?.code ?? e?.raw?.code ?? '';
    const message: string = e?.message ?? '';
    // Stored stripeCustomerId doesn't exist in the active Stripe account —
    // typically a stale ID left over from a Stripe account migration.
    if (code === 'resource_missing' || /no such customer/i.test(message)) {
      return res.status(409).json({ error: 'Your billing record is out of date. Please contact support@shuttler.net to reconnect your subscription.' });
    }
    if (type === 'StripeAuthenticationError' || message.includes('API key')) {
      return res.status(500).json({ error: 'Payment service is misconfigured. Please contact support.' });
    }
    // Customer Portal hasn't been activated in the Stripe Dashboard yet.
    if (type === 'StripeInvalidRequestError' && /configuration/i.test(message)) {
      return res.status(500).json({ error: 'The billing portal is not set up yet. Please contact support@shuttler.net.' });
    }
    return res.status(500).json({ error: 'Failed to create portal session' });
  }
});

app.post('/billing/create-addon-checkout-session', requireAuth, async (req: Request, res: Response) => {
  const { orgId, returnUrl } = req.body;
  const uid = (req as any).uid as string;
  if (!isAllowedReturnUrl(returnUrl)) {
    return res.status(400).json({ error: 'Invalid returnUrl' });
  }

  try {
    const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
    if (!orgDoc.exists) return res.status(404).json({ error: 'Org not found' });
    const org = orgDoc.data()!;

    const userDoc = await admin.firestore().collection('orgs').doc(orgId).collection('users').doc(uid).get();
    if (!userDoc.exists || userDoc.data()!.role !== 'admin') {
      return res.status(403).json({ error: 'Not authorized' });
    }

    // A second add-on checkout would bill the org twice for the same thing.
    if (org.dataAddonActive) {
      return res.status(409).json({ error: 'Data Analytics is already active for your organization.' });
    }

    if (!STRIPE_PRICE_DATA_ADDON) {
      console.error('[billing] Missing price ID for data add-on. Set STRIPE_PRICE_DATA in env vars.');
      return res.status(500).json({ error: 'Data add-on is not available. Please contact support.' });
    }

    let customerId: string = org.stripeCustomerId;
    if (!customerId) {
      const customer = await stripe.customers.create({ name: org.name, metadata: { orgId } });
      customerId = customer.id;
      await admin.firestore().collection('orgs').doc(orgId).update({ stripeCustomerId: customerId });
    }

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: 'subscription',
      line_items: [{ price: STRIPE_PRICE_DATA_ADDON, quantity: 1 }],
      success_url: `${returnUrl}?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: returnUrl,
      metadata: { orgId, type: 'data_addon' },
      subscription_data: { metadata: { orgId, type: 'data_addon' } },
    });

    return res.json({ url: session.url });
  } catch (e: any) {
    console.error('[billing/create-addon-checkout-session] error:', e);
    const code: string = e?.code ?? e?.raw?.code ?? '';
    const message: string = e?.message ?? '';
    if (code === 'resource_missing' || /no such customer/i.test(message)) {
      return res.status(409).json({ error: 'Your billing record is out of date. Please contact support@shuttler.net to reconnect your subscription.' });
    }
    return res.status(500).json({ error: 'Failed to create checkout session' });
  }
});

app.post('/stripe/webhook', async (req: Request, res: Response) => {
  const sig = req.headers['stripe-signature'] as string;
  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET || '',
    );
  } catch (err) {
    console.error('Stripe webhook signature error:', err);
    return res.status(400).send(`Webhook Error: ${err}`);
  }

  const handledTypes = [
    ...SUBSCRIPTION_EVENT_TYPES,
    'checkout.session.completed',
    'invoice.payment_failed',
  ];

  if (!handledTypes.includes(event.type)) {
    return res.json({ received: true });
  }

  // Idempotency: claim the event atomically so concurrent deliveries of the
  // same event can't both run. If handling then fails, the claim is released
  // and a 500 makes Stripe retry — otherwise a transient error would drop
  // the update for good.
  const eventDocRef = admin.firestore().collection('processedWebhookEvents').doc(event.id);
  try {
    await eventDocRef.create({
      type: event.type,
      processedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (claimErr: any) {
    if (claimErr?.code === 6) { // ALREADY_EXISTS
      console.log(`[webhook] Duplicate event ${event.id} (${event.type}) — skipping`);
      return res.json({ received: true });
    }
    // Proceeding unclaimed would let concurrent deliveries both run. The
    // handlers mirror Stripe's current state, so a retry is always safe.
    console.error(`[webhook] Could not record idempotency claim for ${event.id} — asking Stripe to retry:`, claimErr);
    return res.status(500).json({ error: 'Webhook idempotency check failed' });
  }

  try {
    await handleStripeEvent(event);
  } catch (e: any) {
    // A subscription that no longer exists in Stripe will never resolve —
    // retrying would just fail for days.
    if ((e?.code ?? e?.raw?.code) === 'resource_missing') {
      console.error(`[webhook] ${event.id} (${event.type}) references a missing Stripe object — not retrying:`, e?.message);
      return res.json({ received: true });
    }
    console.error(`[webhook] handler error for ${event.id} (${event.type}) — releasing claim so Stripe retries:`, e);
    await eventDocRef.delete().catch(() => {});
    return res.status(500).json({ error: 'Webhook handler failed' });
  }

  return res.json({ received: true });
});

const SUBSCRIPTION_EVENT_TYPES = [
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
];

async function handleStripeEvent(event: Stripe.Event): Promise<void> {
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session;
    const orgId = session.metadata?.orgId;
    if (!orgId) {
      console.warn('[webhook] checkout.session.completed missing orgId in metadata');
      return;
    }

    const subId = typeof session.subscription === 'string'
      ? session.subscription
      : (session.subscription as any)?.id;

    // Data add-on purchase — only turned on once its subscription is
    // actually live (checkout can complete with payment still pending; the
    // subscription's later update event finishes the job).
    if (session.metadata?.type === 'data_addon') {
      if (subId) await syncDataAddon(orgId, await stripe.subscriptions.retrieve(subId), false);
      return;
    }

    const plan: string = session.metadata?.plan ?? 'starter';

    // Retrieve the subscription so we get the real status
    if (subId) {
      const sub = await stripe.subscriptions.retrieve(subId);
      const orgSnap = await admin.firestore().collection('orgs').doc(orgId).get();
      if (!orgSnap.exists) {
        console.warn(`[webhook] checkout.session.completed for missing org ${orgId}`);
        return;
      }
      if (!isLiveSubscription(sub.status)) {
        // Payment still processing (e.g. a bank debit). Writing 'incomplete'
        // would lock a trial org out; the subscription's update event applies
        // it via syncMainSubscription once it's live.
        console.log(`[webhook] checkout completed for org ${orgId} but subscription ${sub.id} is ${sub.status} — waiting for it to go live`);
        return;
      }
      const dataAddonActive = orgSnap.data()?.dataAddonActive ?? false;
      await orgSnap.ref.update({
        subscriptionStatus: sub.status,
        stripeSubscriptionId: sub.id,
        subscriptionPlan: plan,
        entitlements: computeEntitlements(plan, dataAddonActive),
        currentPeriodEnd: (sub as any).current_period_end
          ? new Date((sub as any).current_period_end * 1000)
          : null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    // Confirmation email — fire and forget
    const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
    const orgData = orgDoc.exists ? orgDoc.data()! : {};
    const founderEmail: string | null = session.customer_details?.email ?? orgData.founderEmail ?? null;
    const orgName: string = orgData.name ?? orgId;
    const PLAN_LABELS: Record<string, string> = { starter: 'Starter', campus: 'Campus', enterprise: 'Enterprise' };
    const PLAN_AMOUNTS: Record<string, string> = { starter: '$149', campus: '$299', enterprise: 'From $499' };
    if (founderEmail) {
      sendEmail({
        to: founderEmail,
        subject: `Your Shuttler ${PLAN_LABELS[plan] ?? plan} subscription is active`,
        html: subscriptionConfirmedTemplate({
          contactName: session.customer_details?.name ?? founderEmail,
          orgName,
          planLabel: PLAN_LABELS[plan] ?? plan,
          amount: PLAN_AMOUNTS[plan] ?? '—',
        }),
      }).catch((err) => console.error('[webhook] confirmation email failed:', err));
    }
    return;
  }

  if (SUBSCRIPTION_EVENT_TYPES.includes(event.type)) {
    const eventSub = event.data.object as Stripe.Subscription;
    const orgId = eventSub.metadata?.orgId;
    if (!orgId) {
      console.warn(`[webhook] ${event.type} missing orgId in subscription metadata (sub: ${eventSub.id})`);
      return;
    }

    // Stripe doesn't guarantee event order, so act on the subscription's
    // current state rather than this event's snapshot — a late "updated"
    // event must not reactivate a subscription that's since been canceled.
    const sub = await stripe.subscriptions.retrieve(eventSub.id);
    const deleted = event.type === 'customer.subscription.deleted';

    if (sub.metadata?.type === 'data_addon') {
      await syncDataAddon(orgId, sub, deleted);
    } else {
      await syncMainSubscription(orgId, sub, deleted);
    }
    return;
  }

  if (event.type === 'invoice.payment_failed') {
    const invoice = event.data.object as Stripe.Invoice;
    const subId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
    if (!subId) return;

    const sub = await stripe.subscriptions.retrieve(subId);
    const orgId = sub.metadata?.orgId;
    if (!orgId) return;

    // The add-on is billed on its own subscription — its failed payment says
    // nothing about the main plan. Its status change arrives as a
    // customer.subscription.updated event, which syncDataAddon handles.
    if (sub.metadata?.type === 'data_addon') return;

    const orgSnap = await admin.firestore().collection('orgs').doc(orgId).get();
    if (!orgSnap.exists) return;
    const currentSubId: string | undefined = orgSnap.data()?.stripeSubscriptionId;
    if (currentSubId && currentSubId !== sub.id) {
      console.log(`[webhook] payment failed on non-current subscription ${sub.id} for org ${orgId} — ignoring`);
      return;
    }

    await orgSnap.ref.update({
      subscriptionStatus: 'past_due',
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
}

// Mirrors the org's main-plan subscription onto the org doc — see
// mainSubscriptionAction for which subscription counts as the org's.
async function syncMainSubscription(orgId: string, sub: Stripe.Subscription, deleted: boolean): Promise<void> {
  const orgRef = admin.firestore().collection('orgs').doc(orgId);
  const orgSnap = await orgRef.get();
  if (!orgSnap.exists) {
    console.warn(`[webhook] subscription ${sub.id} for missing org ${orgId}`);
    return;
  }
  const org = orgSnap.data()!;

  const action = mainSubscriptionAction(org.stripeSubscriptionId, sub, deleted);
  if (action === 'ignore') {
    console.log(`[webhook] subscription ${sub.id} (${sub.status}) isn't org ${orgId}'s current one (${org.stripeSubscriptionId}) — ignoring`);
    return;
  }

  const dataAddonActive = org.dataAddonActive ?? false;
  if (action === 'cancel') {
    // The add-on is a separate subscription: end it with the plan, at the end
    // of the period already paid for. Until then the org keeps data access
    // (entitlements below); its deletion event turns the add-on off. Done
    // first so a Stripe failure throws and the webhook is retried.
    await endAddonsWithPlan(sub);
    await orgRef.update({
      subscriptionStatus: 'canceled',
      entitlements: computeEntitlements('starter', dataAddonActive),
      limitOverrides: admin.firestore.FieldValue.delete(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return;
  }

  // Resubscribed before an add-on ended with the old plan ran out → keep it.
  if (['active', 'trialing'].includes(sub.status)) await resumeAddonsWithPlan(sub);

  // From the price — a plan switched in the customer portal keeps its old metadata.plan.
  const updatedPlan = planForSubscription(sub.items.data.map((i) => i.price.id), PLAN_PRICE_IDS, sub.metadata?.plan);
  // Negotiated vehicle cap for Enterprise deals — set maxVehicles on the
  // subscription's metadata in the Stripe dashboard. Absent/invalid metadata
  // clears the override so the plan-tier default applies.
  const maxVehicles = parseInt(sub.metadata?.maxVehicles ?? '', 10);
  const limitOverrides = Number.isInteger(maxVehicles) && maxVehicles > 0
    ? { maxVehicles }
    : admin.firestore.FieldValue.delete();
  await orgRef.update({
    subscriptionStatus: sub.status,
    stripeSubscriptionId: sub.id,
    subscriptionPlan: updatedPlan,
    limitOverrides,
    entitlements: computeEntitlements(updatedPlan, dataAddonActive),
    currentPeriodEnd: (sub as any).current_period_end
      ? new Date((sub as any).current_period_end * 1000)
      : null,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

// The customer's subscriptions, for finding its data add-on(s). Listed from
// Stripe rather than taken from org.dataAddonSubscriptionId so an add-on
// bought before ids were recorded is found too.
async function customerSubscriptions(sub: Stripe.Subscription): Promise<Stripe.Subscription[]> {
  const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
  const list = await stripe.subscriptions.list({ customer, status: 'all', limit: 100 });
  return list.data;
}

async function endAddonsWithPlan(planSub: Stripe.Subscription): Promise<void> {
  for (const id of addonsToEndWithPlan(await customerSubscriptions(planSub))) {
    // Stripe merges metadata, so orgId/type stay on the subscription.
    await stripe.subscriptions.update(id, {
      cancel_at_period_end: true,
      metadata: { [ADDON_ENDED_WITH_PLAN]: 'true' },
    });
    console.log(`[webhook] data add-on ${id} set to end with canceled plan ${planSub.id}`);
  }
}

async function resumeAddonsWithPlan(planSub: Stripe.Subscription): Promise<void> {
  for (const id of addonsToResumeWithPlan(await customerSubscriptions(planSub))) {
    // An empty string removes the metadata key.
    await stripe.subscriptions.update(id, {
      cancel_at_period_end: false,
      metadata: { [ADDON_ENDED_WITH_PLAN]: '' },
    });
    console.log(`[webhook] data add-on ${id} resumed with plan ${planSub.id}`);
  }
}

// Turns the data add-on on or off from its subscription's current state —
// see dataAddonAction. The org's add-on subscription id is recorded so an
// old or duplicate add-on subscription ending can't switch it off.
async function syncDataAddon(orgId: string, sub: Stripe.Subscription, deleted: boolean): Promise<void> {
  const orgRef = admin.firestore().collection('orgs').doc(orgId);
  const orgSnap = await orgRef.get();
  if (!orgSnap.exists) {
    console.warn(`[webhook] data add-on subscription ${sub.id} for missing org ${orgId}`);
    return;
  }
  const org = orgSnap.data()!;

  const action = dataAddonAction(org.dataAddonSubscriptionId, sub, deleted);
  if (action === 'ignore') {
    console.log(`[webhook] data add-on subscription ${sub.id} (${sub.status}) for org ${orgId} — no change`);
    return;
  }

  const active = action === 'activate';
  await orgRef.update({
    dataAddonActive: active,
    dataAddonSubscriptionId: active ? sub.id : admin.firestore.FieldValue.delete(),
    entitlements: computeEntitlements(org.subscriptionPlan ?? 'starter', active),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  console.log(`[webhook] data_addon ${active ? 'activated' : 'deactivated'} for org ${orgId} (sub ${sub.id})`);
}

// The free trial starts when the org is approved, not when it applied — so a
// slow review doesn't eat into it. Only a still-trialing org is touched; one
// that already subscribed (or was comped) keeps its billing fields.
function trialStartOnApproval(org: admin.firestore.DocumentData | undefined): { trialEndsAt?: Date } {
  // Already approved → re-approving must not hand out a fresh trial.
  if (org?.subscriptionStatus !== 'trialing' || org?.approved === true) return {};
  return { trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000) };
}

// ---- Internal: approve org application ----

app.post('/internal/orgs/:orgId/approve', requireInternal, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  try {
    const orgSnap = await admin.firestore().collection('orgs').doc(orgId).get();
    const batch = admin.firestore().batch();
    batch.update(admin.firestore().collection('orgs').doc(orgId), {
      approved: true,
      reviewStatus: 'approved',
      ...trialStartOnApproval(orgSnap.data()),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    batch.update(admin.firestore().collection('orgApplications').doc(orgId), {
      reviewStatus: 'approved',
      approvedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await batch.commit();
    console.log(`[approve] Org ${orgId} approved`);
    return res.json({ orgId, approved: true });
  } catch (e) {
    console.error('[approve] error:', e);
    return res.status(500).json({ error: 'Failed to approve org' });
  }
});

// ---- Internal: grant super-admin claim to a user ----

app.post('/internal/users/:uid/grant-super-admin', requireInternal, async (req: Request, res: Response) => {
  const { uid } = req.params as { uid: string };
  try {
    await admin.auth().setCustomUserClaims(uid, { superAdmin: true });
    console.log(`[super-admin] Granted superAdmin claim to uid ${uid}`);
    return res.json({ uid, superAdmin: true });
  } catch (e) {
    console.error('[super-admin] grant error:', e);
    return res.status(500).json({ error: 'Failed to grant super-admin claim' });
  }
});

// ---- Super-admin: list rider feedback ----

app.get('/super-admin/feedback', requireSuperAdmin, async (_req: Request, res: Response) => {
  try {
    const snap = await admin.firestore()
      .collectionGroup('feedback')
      .orderBy('createdAt', 'desc')
      .limit(500)
      .get();

    const entries = snap.docs.map((d) => {
      const data = d.data();
      const pathParts = d.ref.path.split('/');
      const orgId = pathParts[1] ?? null;
      return {
        id: d.id,
        orgId,
        // studentUid intentionally omitted — the panel never shows it, so
        // don't ship rider identifiers to the browser at all.
        requestId: data.requestId ?? null,
        questionKey: data.questionKey ?? null,
        question: data.question ?? null,
        rating: data.rating ?? null,
        answer: data.answer ?? null,
        createdAt: data.createdAt?.toDate?.()?.toISOString() ?? null,
      };
    });

    return res.json({ entries });
  } catch (e) {
    console.error('[super-admin/feedback] error:', e);
    return res.status(500).json({ error: 'Failed to load feedback' });
  }
});

// ---- Super-admin: list pending org applications ----

app.get('/super-admin/org-applications', requireSuperAdmin, async (_req: Request, res: Response) => {
  try {
    const snap = await admin.firestore()
      .collection('orgApplications')
      .where('reviewStatus', '==', 'pending')
      .get();

    const applications = snap.docs
      .sort((a, b) => {
        const ta = a.data().submittedAt?.toMillis?.() ?? 0;
        const tb = b.data().submittedAt?.toMillis?.() ?? 0;
        return tb - ta;
      })
      .map((d) => {
      const data = d.data();
      return {
        orgId: d.id,
        name: data.orgName ?? data.name ?? null,
        slug: data.slug ?? null,
        founderEmail: data.contactEmail ?? data.founderEmail ?? null,
        contactFirstName: data.contactFirstName ?? null,
        contactLastName: data.contactLastName ?? null,
        contactPhone: data.contactPhone ?? null,
        orgType: data.orgType ?? null,
        website: data.website ?? null,
        estimatedRiders: data.estimatedRiders ?? null,
        heardAboutUs: data.heardAboutUs ?? null,
        description: data.description ?? null,
        authMethod: data.authMethod ?? null,
        submittedAt: data.submittedAt?.toDate?.()?.toISOString() ?? null,
        reviewStatus: data.reviewStatus ?? 'pending',
      };
    });

    return res.json({ applications });
  } catch (e) {
    console.error('[super-admin] list applications error:', e);
    return res.status(500).json({ error: 'Failed to list applications' });
  }
});

// ---- Super-admin: approve org application ----

app.post('/super-admin/org-applications/:orgId/approve', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  try {
    // Fetch application doc for contact details before writing
    const appSnap = await admin.firestore().collection('orgApplications').doc(orgId).get();
    const appData = appSnap.exists ? appSnap.data()! : {};
    const founderEmail: string | null = appData.contactEmail ?? appData.founderEmail ?? null;
    const firstName: string = appData.contactFirstName ?? 'there';
    const lastName: string = appData.contactLastName ?? '';
    const phone: string | null = appData.contactPhone ?? null;
    const orgName: string = appData.orgName ?? appData.name ?? orgId;

    if (!founderEmail) {
      return res.status(400).json({ error: 'Application has no contact email on file' });
    }

    // The org doc can be missing if it was deleted directly (e.g. in the
    // Firebase console) after the application was filed — there's nothing
    // left to approve into.
    const orgSnap = await admin.firestore().collection('orgs').doc(orgId).get();
    if (!orgSnap.exists) {
      return res.status(409).json({ error: 'The org record for this application no longer exists. Ask the applicant to resubmit.' });
    }

    // No account exists yet for a pending application (Guideline 3.1.1 — org
    // creation is request-only until a human approves it). Provision the
    // founder's admin login now, same createUser-or-recover pattern as
    // /auth/email/register, then send a Firebase password-reset link so they
    // can set a password and sign in for the first time.
    let authUser: admin.auth.UserRecord;
    try {
      authUser = await admin.auth().getUserByEmail(founderEmail);
    } catch (lookupErr: any) {
      if (lookupErr?.code !== 'auth/user-not-found') throw lookupErr;
      authUser = await admin.auth().createUser({
        email: founderEmail,
        displayName: `${firstName} ${lastName}`.trim(),
      });
    }
    // Merge rather than replace — this uid may already carry other claims
    // (e.g. superAdmin) that a bare { orgId } write would silently erase.
    await admin.auth().setCustomUserClaims(authUser.uid, { ...(authUser.customClaims ?? {}), orgId });

    const batch = admin.firestore().batch();
    batch.set(admin.firestore().collection('orgs').doc(orgId).collection('users').doc(authUser.uid), {
      uid: authUser.uid,
      orgId,
      email: founderEmail,
      displayName: `${firstName} ${lastName}`.trim() || null,
      phone,
      role: 'admin',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    batch.update(admin.firestore().collection('orgs').doc(orgId), {
      approved: true,
      reviewStatus: 'approved',
      adminUids: admin.firestore.FieldValue.arrayUnion(authUser.uid),
      ownerUid: authUser.uid,
      founderEmail: admin.firestore.FieldValue.delete(),
      ...trialStartOnApproval(orgSnap.data()),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    batch.update(admin.firestore().collection('orgApplications').doc(orgId), {
      reviewStatus: 'approved',
      approvedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await batch.commit();
    console.log(`[super-admin] Approved org ${orgId}, provisioned admin uid=${authUser.uid}`);

    // Notify the founder with a link to set their password — fire and forget
    const setPasswordUrl = await admin.auth().generatePasswordResetLink(founderEmail).catch((err) => {
      console.error('[super-admin] generatePasswordResetLink failed:', err);
      return null;
    });
    sendEmail({
      to: founderEmail,
      subject: `${orgName} has been approved on Shuttler 🎉`,
      html: orgApprovedTemplate({ contactName: firstName, orgName, setPasswordUrl }),
    }).catch((err) => console.error('[super-admin] approve email failed:', err));

    return res.json({ orgId, approved: true, uid: authUser.uid });
  } catch (e) {
    console.error('[super-admin] approve error:', e);
    return res.status(500).json({ error: 'Failed to approve org' });
  }
});

// ---- Super-admin: reject org application ----

app.post('/super-admin/org-applications/:orgId/reject', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  const { reason } = req.body as { reason?: string };
  try {
    const appSnap = await admin.firestore().collection('orgApplications').doc(orgId).get();
    const appData = appSnap.exists ? appSnap.data()! : {};
    const founderEmail: string | null = appData.contactEmail ?? appData.founderEmail ?? null;
    const firstName: string = appData.contactFirstName ?? 'there';
    const orgName: string = appData.orgName ?? appData.name ?? orgId;

    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    const orgSnap = await orgRef.get();

    const batch = admin.firestore().batch();
    // The org doc can be missing if it was deleted directly (e.g. in the
    // Firebase console) after the application was filed — nothing to update
    // in that case, just close out the application.
    if (orgSnap.exists) {
      batch.update(orgRef, {
        approved: false,
        reviewStatus: 'rejected',
        rejectionReason: reason ?? null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    batch.update(admin.firestore().collection('orgApplications').doc(orgId), {
      reviewStatus: 'rejected',
      rejectedAt: admin.firestore.FieldValue.serverTimestamp(),
      rejectionReason: reason ?? null,
    });
    await batch.commit();
    console.log(`[super-admin] Rejected org ${orgId}`);

    if (founderEmail) {
      sendEmail({
        to: founderEmail,
        subject: `Update on your Shuttler application for ${orgName}`,
        html: orgRejectedTemplate({ contactName: firstName, orgName, reason }),
      }).catch((err) => console.error('[super-admin] reject email failed:', err));
    }

    return res.json({ orgId, rejected: true });
  } catch (e) {
    console.error('[super-admin] reject error:', e);
    return res.status(500).json({ error: 'Failed to reject org' });
  }
});

// ---- Super-admin: orgs overview ----

// Mirrors the app's online-bus freshness window (STALE_WINDOW_SECONDS).
const BUS_STALE_WINDOW_SECONDS = 180;

app.get('/super-admin/orgs', requireSuperAdmin, async (_req: Request, res: Response) => {
  try {
    const orgsSnap = await admin.firestore().collection('orgs').get();
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const orgs = await Promise.all(orgsSnap.docs.map(async (d) => {
      const data = d.data();

      // Ops health — best-effort; an org with no subcollections just reads empty.
      let busesOnline = 0;
      let lastBusSeenAt: string | null = null;
      let requests24h = 0;
      try {
        const [busSnap, reqCount] = await Promise.all([
          // All buses, not just online ones: "last bus seen" must cover
          // orgs whose buses are all offline (it used to read "never").
          d.ref.collection('buses').get(),
          d.ref.collection('stopRequests').where('createdAt', '>=', since).count().get(),
        ]);
        const now = Date.now();
        let lastSeenMs = 0;
        for (const bus of busSnap.docs) {
          const b = bus.data();
          const tsMs = b?.updatedAt?.toMillis?.() ?? b?.lastSeen?.toMillis?.() ?? null;
          if (tsMs === null) continue;
          if (tsMs > lastSeenMs) lastSeenMs = tsMs;
          if (b?.online === true && (now - tsMs) / 1000 < BUS_STALE_WINDOW_SECONDS) busesOnline += 1;
        }
        if (lastSeenMs > 0) lastBusSeenAt = new Date(lastSeenMs).toISOString();
        requests24h = reqCount.data().count;
      } catch (opsErr) {
        console.warn(`[super-admin/orgs] ops stats failed for ${d.id}:`, opsErr);
      }

      return {
        orgId: d.id,
        name: data.name ?? null,
        slug: data.slug ?? null,
        approved: data.approved ?? false,
        reviewStatus: data.reviewStatus ?? null,
        founderEmail: data.founderEmail ?? null,
        authMethod: data.authMethod ?? null,
        allowedEmailDomains: data.allowedEmailDomains ?? [],
        subscriptionPlan: data.subscriptionPlan ?? null,
        subscriptionStatus: data.subscriptionStatus ?? null,
        dataAddonActive: data.dataAddonActive ?? false,
        limitOverrides: data.limitOverrides ?? null,
        orgType: data.orgType ?? null,
        publicMapEnabled: data.publicMap?.enabled === true,
        currentPeriodEnd: data.currentPeriodEnd?.toDate?.()?.toISOString() ?? null,
        trialEndsAt: data.trialEndsAt?.toDate?.()?.toISOString() ?? null,
        createdAt: data.createdAt?.toDate?.()?.toISOString() ?? null,
        busesOnline,
        lastBusSeenAt,
        requests24h,
      };
    }));

    orgs.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
    return res.json({ orgs });
  } catch (e) {
    console.error('[super-admin/orgs] error:', e);
    return res.status(500).json({ error: 'Failed to list orgs' });
  }
});

// ---- Super-admin: platform overview and per-org detail ----
//
// Read-only views for the super admin panel. Bus data is status only —
// driver, route, freshness, break/occupancy — and never coordinates: the
// panel is not a place to watch drivers' live locations.

function startOfUtcDayMs(ms: number): number {
  const d = new Date(ms);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

async function sumBoardings(orgRef: admin.firestore.DocumentReference, sinceMs: number): Promise<number> {
  const snap = await orgRef.collection('boardingCounts')
    .where('createdAt', '>=', admin.firestore.Timestamp.fromMillis(sinceMs))
    .aggregate({ total: admin.firestore.AggregateField.sum('count') })
    .get();
  return Number(snap.data().total ?? 0);
}

async function countRequests(orgRef: admin.firestore.DocumentReference, sinceMs: number): Promise<number> {
  const snap = await orgRef.collection('stopRequests')
    .where('createdAt', '>=', admin.firestore.Timestamp.fromMillis(sinceMs))
    .count().get();
  return snap.data().count;
}

/** GET /super-admin/overview — totals across all orgs for the panel header. */
app.get('/super-admin/overview', requireSuperAdmin, async (_req: Request, res: Response) => {
  try {
    const db = admin.firestore();
    const orgsSnap = await db.collection('orgs').get();
    // "Today" in UTC — this is a cross-timezone platform view.
    const todayMs = startOfUtcDayMs(Date.now());
    const now = Date.now();

    let busesOnline = 0;
    let riders = 0;
    let pickupsToday = 0;
    let requestsToday = 0;
    let liveOrgs = 0;

    await Promise.all(orgsSnap.docs.map(async (d) => {
      const data = d.data();
      if (data.approved === true || data.reviewStatus === 'approved') liveOrgs += 1;
      try {
        const [busSnap, studentCount, parentCount, boarded, requested] = await Promise.all([
          d.ref.collection('buses').where('online', '==', true).get(),
          d.ref.collection('users').where('role', '==', 'student').count().get(),
          d.ref.collection('users').where('role', '==', 'parent').count().get(),
          sumBoardings(d.ref, todayMs),
          countRequests(d.ref, todayMs),
        ]);
        busSnap.docs.forEach((b) => {
          const ms = b.data().updatedAt?.toMillis?.() ?? b.data().lastSeen?.toMillis?.() ?? 0;
          if ((now - ms) / 1000 < BUS_STALE_WINDOW_SECONDS) busesOnline += 1;
        });
        riders += studentCount.data().count + parentCount.data().count;
        pickupsToday += boarded;
        requestsToday += requested;
      } catch (err) {
        console.warn(`[super-admin/overview] stats failed for ${d.id}:`, err);
      }
    }));

    return res.json({
      orgs: orgsSnap.size,
      liveOrgs,
      busesOnline,
      riders,
      pickupsToday,
      requestsToday,
    });
  } catch (e) {
    console.error('[super-admin/overview] error:', e);
    return res.status(500).json({ error: 'Failed to load overview' });
  }
});

/** GET /super-admin/orgs/:orgId/overview — live status, 30-day usage,
 *  members, insights, and health flags for one org. */
app.get('/super-admin/orgs/:orgId/overview', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  try {
    const db = admin.firestore();
    const orgRef = db.collection('orgs').doc(orgId);
    const orgDoc = await orgRef.get();
    if (!orgDoc.exists) return res.status(404).json({ error: 'Org not found' });
    const org = orgDoc.data() ?? {};

    const now = Date.now();
    const todayMs = startOfUtcDayMs(now);
    const DAYS = 30;
    const sinceMs = todayMs - (DAYS - 1) * 86_400_000;
    const sinceTs = admin.firestore.Timestamp.fromMillis(sinceMs);
    const roles = ['student', 'driver', 'admin', 'parent'] as const;

    const [busSnap, openReqCount, boardingSnap, requestSnap, roleCounts, adminSnap, weekly, monthly] = await Promise.all([
      orgRef.collection('buses').get(),
      orgRef.collection('stopRequests').where('status', 'in', ['pending', 'accepted']).count().get(),
      orgRef.collection('boardingCounts').where('createdAt', '>=', sinceTs).select('count', 'createdAt').get(),
      orgRef.collection('stopRequests').where('createdAt', '>=', sinceTs).select('createdAt', 'status', 'completedReason').get(),
      Promise.all(roles.map((r) => orgRef.collection('users').where('role', '==', r).count().get())),
      orgRef.collection('users').where('role', '==', 'admin').get(),
      orgRef.collection('insights').doc('weekly').get(),
      orgRef.collection('insights').doc('monthly').get(),
    ]);

    // ---- Live buses (status only, no coordinates) ----
    const driverUids = busSnap.docs.map((b) => b.id);
    const driverDocs = driverUids.length
      ? await db.getAll(...driverUids.map((uid) => orgRef.collection('users').doc(uid)))
      : [];
    const driverName = new Map(driverDocs.map((d) => [d.id, (d.data()?.displayName || d.data()?.email || 'Unknown driver') as string]));
    const routeName = new Map(((org.routes ?? []) as any[]).map((r) => [r.id, r.name as string]));

    let lastBusSeenMs = 0;
    const liveBuses: any[] = [];
    busSnap.docs.forEach((b) => {
      const data = b.data();
      const ms = data.updatedAt?.toMillis?.() ?? data.lastSeen?.toMillis?.() ?? 0;
      if (ms > lastBusSeenMs) lastBusSeenMs = ms;
      const secondsAgo = ms ? Math.round((now - ms) / 1000) : null;
      if (data.online !== true || secondsAgo === null || secondsAgo >= BUS_STALE_WINDOW_SECONDS) return;
      liveBuses.push({
        driverName: driverName.get(b.id) ?? 'Unknown driver',
        routeName: data.routeId ? routeName.get(data.routeId) ?? null : null,
        secondsAgo,
        onBreak: data.onBreak === true,
        occupancy: typeof data.occupancy === 'string' ? data.occupancy : null,
        sessionStartedAt: data.sessionStartAt?.toDate?.()?.toISOString() ?? null,
      });
    });

    // ---- 30-day usage, bucketed by UTC day ----
    const days = Array.from({ length: DAYS }, (_, i) => ({
      date: new Date(sinceMs + i * 86_400_000).toISOString().slice(0, 10),
      boardings: 0,
      requests: 0,
      completed: 0,
    }));
    const dayIdx = (ms: number) => Math.floor((ms - sinceMs) / 86_400_000);
    boardingSnap.docs.forEach((d) => {
      const i = dayIdx(d.data().createdAt?.toMillis?.() ?? 0);
      if (i >= 0 && i < DAYS) days[i].boardings += d.data().count ?? 0;
    });
    requestSnap.docs.forEach((d) => {
      const i = dayIdx(d.data().createdAt?.toMillis?.() ?? 0);
      if (i < 0 || i >= DAYS) return;
      days[i].requests += 1;
      const st = d.data().status;
      if ((st === 'completed' || st === 'awaiting_confirmation') && !isUnconfirmedDriveBy(st, d.data().completedReason)) {
        days[i].completed += 1;
      }
    });
    const today = days[DAYS - 1];

    // ---- Members ----
    const members: Record<string, number> = {};
    roles.forEach((r, i) => { members[r] = roleCounts[i].data().count; });

    // Admin activity comes from Firebase Auth (last token refresh), since
    // member docs don't track it.
    let adminLastActiveAt: string | null = null;
    const adminUids = adminSnap.docs.map((d) => d.id).slice(0, 100);
    if (adminUids.length) {
      const authUsers = await admin.auth().getUsers(adminUids.map((uid) => ({ uid })));
      authUsers.users.forEach((u) => {
        const t = u.metadata.lastRefreshTime ?? u.metadata.lastSignInTime;
        const iso = t ? new Date(t).toISOString() : null;
        if (iso && (!adminLastActiveAt || iso > adminLastActiveAt)) adminLastActiveAt = iso;
      });
    }

    // ---- Insights ----
    const insightInfo = (snap: admin.firestore.DocumentSnapshot) =>
      snap.exists ? { generatedAt: snap.data()?.generatedAt?.toDate?.()?.toISOString() ?? null } : null;

    // ---- Health flags ----
    const flags: { level: 'warn' | 'error'; text: string }[] = [];
    const isLive = org.approved === true || org.reviewStatus === 'approved';
    if (org.subscriptionStatus === 'past_due' || org.subscriptionStatus === 'unpaid') {
      flags.push({ level: 'error', text: 'Payment past due' });
    }
    const trialEndsMs = org.trialEndsAt?.toMillis?.() ?? null;
    if (org.subscriptionStatus === 'trialing' && trialEndsMs) {
      const daysLeft = Math.ceil((trialEndsMs - now) / 86_400_000);
      if (daysLeft < 0) flags.push({ level: 'error', text: 'Trial has ended' });
      else if (daysLeft <= 7) flags.push({ level: 'warn', text: `Trial ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'}` });
    }
    if (isLive && (org.stops ?? []).length === 0) flags.push({ level: 'warn', text: 'No stops set up' });
    if (isLive && (!lastBusSeenMs || now - lastBusSeenMs > 7 * 86_400_000)) {
      flags.push({ level: 'warn', text: lastBusSeenMs ? 'No bus online in 7+ days' : 'No bus has ever gone online' });
    }
    if (isLive && members.driver === 0) flags.push({ level: 'warn', text: 'No drivers' });
    const weeklyMs = weekly.exists ? weekly.data()?.generatedAt?.toMillis?.() ?? 0 : 0;
    if (isLive && (!weeklyMs || now - weeklyMs > 8 * 86_400_000)) {
      flags.push({ level: 'warn', text: weeklyMs ? 'Weekly insight is out of date' : 'No AI insight generated yet' });
    }

    return res.json({
      live: {
        buses: liveBuses,
        openRequests: openReqCount.data().count,
        boardingsToday: today.boardings,
        requestsToday: today.requests,
        lastBusSeenAt: lastBusSeenMs ? new Date(lastBusSeenMs).toISOString() : null,
      },
      usage: days,
      members,
      adminLastActiveAt,
      insights: { weekly: insightInfo(weekly), monthly: insightInfo(monthly) },
      flags,
    });
  } catch (e) {
    console.error('[super-admin/org-overview] error:', e);
    return res.status(500).json({ error: 'Failed to load org overview' });
  }
});

/** POST /super-admin/orgs/:orgId/insights/regenerate — rebuild the weekly
 *  and monthly AI insights now. Writes the insight docs only; no email. */
app.post('/super-admin/orgs/:orgId/insights/regenerate', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  try {
    const [weekly, monthly] = await Promise.all([
      generateOrgInsight(orgId, 'weekly'),
      generateOrgInsight(orgId, 'monthly'),
    ]);
    return res.json({ weekly, monthly });
  } catch (e: any) {
    console.error('[super-admin/insights/regenerate]', e?.message ?? e);
    return res.status(500).json({ error: 'Failed to generate insights' });
  }
});

// ---- Super-admin: org support actions ----

// Every mutating support action is recorded so there's a paper trail of who
// changed a production org and why — Firestore console edits leave none.
async function writeAdminAudit(req: Request, action: string, orgId: string, details: Record<string, unknown>) {
  try {
    await admin.firestore().collection('adminAuditLog').add({
      action,
      orgId,
      details,
      actorUid: (req as any).uid ?? null,
      actorEmail: (req as any).claims?.email ?? null,
      at: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (e) {
    console.error('[super-admin] audit log write failed:', e);
  }
}

/** GET /super-admin/orgs/:orgId/report?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=America/Chicago
 *  Date-range activity summary for one org (for check-ins with its admins).
 *  Aggregates only — no rider identifiers or coordinates leave the server. */
const REPORT_DOC_CAP = 10_000;
app.get('/super-admin/orgs/:orgId/report', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  const range = parseReportRange(req.query.from, req.query.to, req.query.tz);
  if (!range.ok) return res.status(400).json({ error: range.error });
  try {
    const db = admin.firestore();
    const orgRef = db.collection('orgs').doc(orgId);
    const orgDoc = await orgRef.get();
    if (!orgDoc.exists) return res.status(404).json({ error: 'Org not found' });

    const start = admin.firestore.Timestamp.fromMillis(range.startMs);
    const end = admin.firestore.Timestamp.fromMillis(range.endMs);
    const inRange = (col: string) =>
      orgRef.collection(col).where('createdAt', '>=', start).where('createdAt', '<', end).limit(REPORT_DOC_CAP);

    const [reqSnap, boardSnap, fbSnap] = await Promise.all([
      inRange('stopRequests')
        .select('createdAt', 'arrivedAt', 'completedAt', 'status', 'cancelledReason', 'completedReason', 'stop', 'driverUid', 'driverId', 'studentUid')
        .get(),
      inRange('boardingCounts').select('createdAt', 'count', 'stopName', 'driverUid').get(),
      inRange('feedback').select('createdAt', 'question', 'questionKey', 'rating', 'answer').get(),
    ]);
    const ms = (t: any): number | null => t?.toMillis?.() ?? null;

    const requests: ReportRequest[] = reqSnap.docs.map((d) => {
      const x = d.data();
      return {
        createdAtMs: ms(x.createdAt) ?? range.startMs,
        arrivedAtMs: ms(x.arrivedAt),
        completedAtMs: ms(x.completedAt),
        status: String(x.status ?? ''),
        cancelledReason: x.cancelledReason ?? null,
        completedReason: x.completedReason ?? null,
        stopName: x.stop?.name ?? 'Unknown stop',
        driverUid: x.driverUid ?? x.driverId ?? null,
        riderUid: x.studentUid ?? null,
      };
    });
    const boardings: ReportBoarding[] = boardSnap.docs.map((d) => {
      const x = d.data();
      return {
        createdAtMs: ms(x.createdAt) ?? range.startMs,
        count: typeof x.count === 'number' ? x.count : 0,
        stopName: x.stopName ?? 'Unknown stop',
        driverUid: x.driverUid ?? null,
      };
    });
    const feedback: ReportFeedback[] = fbSnap.docs.map((d) => {
      const x = d.data();
      return {
        createdAtMs: ms(x.createdAt) ?? range.startMs,
        question: x.question ?? x.questionKey ?? 'Feedback',
        rating: typeof x.rating === 'number' ? x.rating : null,
        answer: typeof x.answer === 'string' ? x.answer : null,
      };
    });

    const driverUids = [...new Set([...requests.map((r) => r.driverUid), ...boardings.map((b) => b.driverUid)].filter(Boolean))] as string[];
    const driverDocs = driverUids.length
      ? await db.getAll(...driverUids.map((uid) => orgRef.collection('users').doc(uid)))
      : [];
    const driverNames = new Map(driverDocs.map((d) => [d.id, (d.data()?.displayName || d.data()?.email || 'Former driver') as string]));

    return res.json(buildOrgReport({
      range,
      requests,
      boardings,
      feedback,
      driverNames,
      truncated: [reqSnap, boardSnap, fbSnap].some((s) => s.size >= REPORT_DOC_CAP),
    }));
  } catch (e) {
    console.error('[super-admin/org-report] error:', e);
    return res.status(500).json({ error: 'Failed to build report' });
  }
});

// Set or clear negotiated limit overrides. NOTE: for orgs with an active
// subscription, Stripe subscription metadata is the durable source — the
// webhook re-stamps limitOverrides on every subscription event, so set the
// metadata there too or this override will be clobbered.
app.post('/super-admin/orgs/:orgId/limits', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  const parse = (v: unknown): number | null => {
    const n = typeof v === 'string' ? parseInt(v, 10) : v;
    return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
  };
  const maxVehicles = parse(req.body?.maxVehicles);
  const maxRoutes = parse(req.body?.maxRoutes);
  const maxStops = parse(req.body?.maxStops);
  const overrides: Record<string, number> = {};
  if (maxVehicles) overrides.maxVehicles = maxVehicles;
  if (maxRoutes) overrides.maxRoutes = maxRoutes;
  if (maxStops) overrides.maxStops = maxStops;

  try {
    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    if (!(await orgRef.get()).exists) return res.status(404).json({ error: 'Org not found' });

    await orgRef.update({
      limitOverrides: Object.keys(overrides).length > 0
        ? overrides
        : admin.firestore.FieldValue.delete(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await writeAdminAudit(req, 'set-limit-overrides', orgId, { overrides });
    return res.json({ orgId, limitOverrides: Object.keys(overrides).length > 0 ? overrides : null });
  } catch (e) {
    console.error('[super-admin] set limits error:', e);
    return res.status(500).json({ error: 'Failed to set limit overrides' });
  }
});

// Comp (or revoke) the data add-on without a Stripe subscription — keeps
// entitlements consistent via computeEntitlements, unlike a console edit.
app.post('/super-admin/orgs/:orgId/data-addon', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  const active = req.body?.active === true;

  try {
    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    const orgSnap = await orgRef.get();
    if (!orgSnap.exists) return res.status(404).json({ error: 'Org not found' });

    const plan = orgSnap.data()?.subscriptionPlan ?? 'starter';
    await orgRef.update({
      dataAddonActive: active,
      entitlements: computeEntitlements(plan, active),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await writeAdminAudit(req, active ? 'comp-data-addon' : 'revoke-data-addon', orgId, { active });
    return res.json({ orgId, dataAddonActive: active });
  } catch (e) {
    console.error('[super-admin] data-addon error:', e);
    return res.status(500).json({ error: 'Failed to update data add-on' });
  }
});

// Extend a trial by N days (from today or from the current expiry, whichever
// is later), so an expired trial comes back to life too.
app.post('/super-admin/orgs/:orgId/extend-trial', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  const days = parseInt(String(req.body?.days ?? '14'), 10);
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    return res.status(400).json({ error: 'days must be between 1 and 90' });
  }

  try {
    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    const orgSnap = await orgRef.get();
    if (!orgSnap.exists) return res.status(404).json({ error: 'Org not found' });

    const currentEnd = orgSnap.data()?.trialEndsAt?.toMillis?.() ?? 0;
    const base = Math.max(currentEnd, Date.now());
    const newEnd = new Date(base + days * 24 * 60 * 60 * 1000);

    await orgRef.update({
      trialEndsAt: newEnd,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await writeAdminAudit(req, 'extend-trial', orgId, { days, trialEndsAt: newEnd.toISOString() });
    return res.json({ orgId, trialEndsAt: newEnd.toISOString() });
  } catch (e) {
    console.error('[super-admin] extend-trial error:', e);
    return res.status(500).json({ error: 'Failed to extend trial' });
  }
});

// Manually override subscription status/plan — bypasses Stripe entirely, for
// support cases (comping a customer, fixing a stuck webhook, etc). Recomputes
// entitlements from the new plan the same way the data-addon endpoint above
// does, so plan-gated limits stay consistent.
app.post('/super-admin/orgs/:orgId/subscription', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  const { subscriptionStatus, subscriptionPlan } = req.body as { subscriptionStatus?: string; subscriptionPlan?: string };
  const allowedStatuses = ['trialing', 'active', 'past_due', 'canceled', 'unpaid'];
  if (subscriptionStatus !== undefined && !allowedStatuses.includes(subscriptionStatus)) {
    return res.status(400).json({ error: `subscriptionStatus must be one of: ${allowedStatuses.join(', ')}` });
  }

  try {
    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    const orgSnap = await orgRef.get();
    if (!orgSnap.exists) return res.status(404).json({ error: 'Org not found' });

    const update: Record<string, any> = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
    if (subscriptionStatus !== undefined) update.subscriptionStatus = subscriptionStatus;
    if (subscriptionPlan !== undefined) {
      update.subscriptionPlan = subscriptionPlan;
      update.entitlements = computeEntitlements(subscriptionPlan, orgSnap.data()?.dataAddonActive === true);
    }

    await orgRef.update(update);
    await writeAdminAudit(req, 'set-subscription', orgId, { subscriptionStatus, subscriptionPlan });
    return res.json({
      orgId,
      subscriptionStatus: update.subscriptionStatus ?? orgSnap.data()?.subscriptionStatus,
      subscriptionPlan: update.subscriptionPlan ?? orgSnap.data()?.subscriptionPlan,
    });
  } catch (e) {
    console.error('[super-admin] set-subscription error:', e);
    return res.status(500).json({ error: 'Failed to update subscription' });
  }
});

// Suspend/reinstate an already-approved org — reuses the `approved` gate that
// blocks self-registration and delists the org from GET /orgs (see the
// registration checks earlier in this file), without touching the one-time
// application's reviewStatus history.
app.post('/super-admin/orgs/:orgId/suspend', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  try {
    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    if (!(await orgRef.get()).exists) return res.status(404).json({ error: 'Org not found' });
    await orgRef.update({ approved: false, reviewStatus: 'suspended', updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    await writeAdminAudit(req, 'suspend-org', orgId, {});
    return res.json({ orgId, approved: false, reviewStatus: 'suspended' });
  } catch (e) {
    console.error('[super-admin] suspend error:', e);
    return res.status(500).json({ error: 'Failed to suspend org' });
  }
});

// Turns the public live map (live.shuttler.net/<slug>) on or off. Never on
// for K-12 orgs. Off takes effect at once: the backend's org listener closes
// the bus feed as soon as the field changes.
app.post('/super-admin/orgs/:orgId/public-map', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  const { enabled } = req.body ?? {};
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false' });
  try {
    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    const orgSnap = await orgRef.get();
    if (!orgSnap.exists) return res.status(404).json({ error: 'Org not found' });
    if (enabled && !canEnablePublicMap(orgSnap.data())) {
      return res.status(409).json({ error: 'K-12 organizations cannot have a public live map.' });
    }
    await orgRef.update({
      publicMap: { enabled, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await writeAdminAudit(req, enabled ? 'enable-public-map' : 'disable-public-map', orgId, {});
    return res.json({ orgId, publicMapEnabled: enabled });
  } catch (e) {
    console.error('[super-admin] public-map error:', e);
    return res.status(500).json({ error: 'Failed to update public map' });
  }
});

app.post('/super-admin/orgs/:orgId/reinstate', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  try {
    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    const orgSnap = await orgRef.get();
    if (!orgSnap.exists) return res.status(404).json({ error: 'Org not found' });
    // Only undoes a suspension — a pending or rejected org goes through the
    // application approve flow, which provisions its admin and starts the trial.
    const rejection = reinstateRejection(orgSnap.data());
    if (rejection) return res.status(409).json({ error: rejection });
    await orgRef.update({ approved: true, reviewStatus: 'approved', updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    await writeAdminAudit(req, 'reinstate-org', orgId, {});
    return res.json({ orgId, approved: true, reviewStatus: 'approved' });
  } catch (e) {
    console.error('[super-admin] reinstate error:', e);
    return res.status(500).json({ error: 'Failed to reinstate org' });
  }
});

// Edit core profile fields not covered by the org-admin's own ProfileTab
// (which writes name/logo/color directly to Firestore for their own org).
// Deliberately no slug editing here — the slug is baked into QR codes, deep
// links, and (once SAML is configured) the ACS URL/SP Entity ID; renaming it
// would silently break all of those with no auto-fix.
app.post('/super-admin/orgs/:orgId/profile', requireSuperAdmin, async (req: Request, res: Response) => {
  const { orgId } = req.params as { orgId: string };
  const { name, founderEmail } = req.body as { name?: string; founderEmail?: string };
  if (name !== undefined) {
    if (!name.trim()) return res.status(400).json({ error: 'name cannot be empty' });
    if (containsProfanity(name)) return res.status(400).json({ error: 'Organization name contains inappropriate language.' });
  }

  try {
    const orgRef = admin.firestore().collection('orgs').doc(orgId);
    if (!(await orgRef.get()).exists) return res.status(404).json({ error: 'Org not found' });

    const update: Record<string, any> = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
    if (name !== undefined) update.name = name.trim();
    if (founderEmail !== undefined) update.founderEmail = founderEmail.trim().toLowerCase();

    await orgRef.update(update);
    await writeAdminAudit(req, 'update-org-profile', orgId, { name, founderEmail });
    return res.json({ orgId, ok: true });
  } catch (e) {
    console.error('[super-admin] update-profile error:', e);
    return res.status(500).json({ error: 'Failed to update org profile' });
  }
});

// Cross-org email lookup — support tooling to find which org(s) an email
// belongs to without knowing the org first. A person can legitimately have
// separate memberships in more than one org (e.g. a parent at two schools).
app.get('/super-admin/users/search', requireSuperAdmin, async (req: Request, res: Response) => {
  const email = (req.query.email as string | undefined)?.trim().toLowerCase();
  if (!email) return res.status(400).json({ error: 'email query param is required' });

  try {
    const snap = await admin.firestore()
      .collectionGroup('users')
      .where('email', '==', email)
      .limit(20)
      .get();

    if (snap.empty) return res.json({ results: [] });

    const orgIds = Array.from(new Set(snap.docs.map((d) => d.ref.parent.parent!.id)));
    const orgDocs = await admin.firestore().getAll(
      ...orgIds.map((id) => admin.firestore().collection('orgs').doc(id)),
    );
    const orgNameById: Record<string, string | null> = {};
    orgDocs.forEach((d) => { orgNameById[d.id] = d.exists ? (d.data()?.name ?? null) : null; });

    const results = snap.docs.map((d) => {
      const data = d.data();
      const orgId = d.ref.parent.parent!.id;
      return {
        uid: d.id,
        orgId,
        orgName: orgNameById[orgId] ?? null,
        email: data.email ?? null,
        displayName: data.displayName ?? null,
        role: data.role ?? null,
      };
    });
    return res.json({ results });
  } catch (e) {
    console.error('[super-admin] user search error:', e);
    return res.status(500).json({ error: 'Failed to search users' });
  }
});

// ---- Super-admin: waitlist ----

app.get('/super-admin/waitlist', requireSuperAdmin, async (_req: Request, res: Response) => {
  try {
    const snap = await admin.firestore()
      .collection('waitlist')
      .orderBy('submittedAt', 'desc')
      .limit(500)
      .get();

    const entries = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        email: data.email ?? null,
        source: data.source ?? null,
        submittedAt: data.submittedAt?.toDate?.()?.toISOString() ?? null,
      };
    });

    return res.json({ entries });
  } catch (e) {
    console.error('[super-admin/waitlist] error:', e);
    return res.status(500).json({ error: 'Failed to load waitlist' });
  }
});

// ---- Internal: create new org ----

app.post('/internal/orgs', requireInternal, async (req: Request, res: Response) => {
  const { name, slug, adminEmail, authMethod, allowedEmailDomains } = req.body;
  if (!name || !slug || !adminEmail || !authMethod) {
    return res.status(400).json({ error: 'name, slug, adminEmail and authMethod are required' });
  }

  try {
    // Ensure slug is unique
    const existing = await admin.firestore().collection('orgSlugs').doc(slug).get();
    if (existing.exists) return res.status(409).json({ error: `Slug "${slug}" already taken` });

    const orgRef = admin.firestore().collection('orgs').doc();
    const orgId = orgRef.id;

    await orgRef.set({
      orgId,
      name,
      slug,
      authMethod,
      ...(allowedEmailDomains != null ? { allowedEmailDomains } : {}),
      stops: [],
      mapCenter: { latitude: 0, longitude: 0 },
      subscriptionStatus: 'trialing',
      subscriptionPlan: 'starter',
      trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000),
      adminUids: [],
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    await admin.firestore().collection('orgSlugs').doc(slug).set({
      orgId,
      name,
      authMethod,
    });

    const inviteCode = crypto.randomBytes(16).toString('hex');
    await admin.firestore().collection('orgInvites').doc(inviteCode).set({
      orgId,
      email: adminEmail,
      role: 'admin',
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });

    console.log(`New org created: ${name} (${orgId}), invite code: ${inviteCode}`);

    return res.json({ orgId, slug, inviteCode });
  } catch (e) {
    console.error('Create org error:', e);
    return res.status(500).json({ error: 'Failed to create org' });
  }
});

// ---------- Push Notifications ----------

/**
 * Sends push notifications via the Expo Push API.
 * Batches up to 100 messages per request as required by Expo.
 */
async function sendExpoPushNotifications(
  tokens: string[],
  title: string,
  body: string,
  data?: Record<string, string>,
  // Custom sound file (iOS) and channel (Android, where the channel sets the
  // sound). App builds without them fall back to the default sound/channel.
  opts: ExpoPushOptions = {},
): Promise<void> {
  for (const batch of buildExpoPushBatches(tokens, title, body, data, opts)) {
    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Accept-Encoding': 'gzip, deflate',
      },
      body: JSON.stringify(batch),
    });
    // Log failures (error codes only, never tokens) so they show up in
    // Railway logs instead of disappearing.
    if (!res.ok) {
      console.warn(`[push] Expo Push API returned HTTP ${res.status} for ${batch.length} message(s)`);
      continue;
    }
    const errors = countTicketErrors(await res.json().catch(() => null));
    if (Object.keys(errors).length > 0) {
      console.warn('[push] Expo push ticket errors:', errors);
    }
  }
}

/** Resolve the caller's role within their org. Rider-directed notification
 *  endpoints are driver/admin-only — without this check any org member could
 *  push fake "Bus Arriving" alerts to any other member.
 *
 *  Same rules as firestore.rules' myRole() (see sessionOrgRole): a member
 *  still waiting for (or refused) approval has no role yet, a SAML org only
 *  accepts SSO sessions, and an unverified password session has no role once
 *  REQUIRE_VERIFIED_EMAIL is on. */
async function getOrgRole(
  orgId: string,
  uid: string,
  claims: admin.auth.DecodedIdToken | undefined,
): Promise<string | null> {
  const orgRef = admin.firestore().collection('orgs').doc(orgId);
  const [memberSnap, orgSnap] = await Promise.all([orgRef.collection('users').doc(uid).get(), orgRef.get()]);
  return sessionOrgRole({
    member: memberSnap.exists ? memberSnap.data() : null,
    authMethod: orgSnap.data()?.authMethod,
    provider: claims?.firebase?.sign_in_provider,
    emailVerified: claims?.email_verified,
    requireVerifiedEmail: REQUIRE_VERIFIED_EMAIL,
  });
}

async function requireDriverCaller(
  orgId: string,
  uid: string,
  claims: admin.auth.DecodedIdToken | undefined,
  res: Response,
): Promise<boolean> {
  const role = await getOrgRole(orgId, uid, claims);
  if (role !== 'driver' && role !== 'admin') {
    res.status(403).json({ error: 'Only drivers can send rider notifications' });
    return false;
  }
  return true;
}

// Confirms `studentUid` actually has a stop request in one of `statuses`
// before a driver-triggered push goes out — otherwise a driver could push an
// arbitrary, attacker-chosen notification to any member of the org just by
// supplying their uid, with no real request behind it.
async function hasStopRequestInStatus(orgId: string, studentUid: string, statuses: string[]): Promise<boolean> {
  const snap = await admin.firestore()
    .collection('orgs').doc(orgId).collection('stopRequests')
    .where('studentUid', '==', studentUid)
    .where('status', 'in', statuses)
    .limit(1)
    .get();
  return !snap.empty;
}

/** POST /notifications/stop-request-created
 *  Called when a student creates a stop request.
 *  Reads all driver/admin users in the org and sends them a push notification.
 */
// ---- Vehicle cap ----

// A driver calls this right before going online. The plan's vehicle cap was
// only ever checked in the app, so two drivers starting at the same moment
// could both get in. Here the count and the claim happen in one transaction:
// a claim stamps capClaimAt on the driver's bus doc, which holds the slot for
// VEHICLE_CLAIM_MS until the bus's first location write takes over.
//
// Firestore rules don't require a claim yet — app builds from before this
// endpoint still go online directly. Requiring it in the rules is a later
// phase, once those builds are gone.
app.post('/driver/claim-vehicle-slot', requireAuth, async (req: Request, res: Response) => {
  const uid = (req as any).uid as string;
  const orgId: string | undefined = (req as any).claims?.orgId;
  if (!orgId) return res.status(403).json({ error: 'No org associated with this account' });

  const role = await getOrgRole(orgId, uid, (req as any).claims);
  if (role !== 'driver' && role !== 'admin') {
    return res.status(403).json({ error: 'Only drivers can go online' });
  }

  try {
    const db = admin.firestore();
    const orgRef = db.collection('orgs').doc(orgId);
    // Every claim reads and writes this doc, so concurrent claims for one org
    // run one after another — the bus query alone can't see a bus doc that a
    // parallel claim is about to create.
    const lockRef = orgRef.collection('internal').doc('vehicleClaims');

    const result = await db.runTransaction(async (tx) => {
      const [orgSnap, , busesSnap] = await Promise.all([
        tx.get(orgRef),
        tx.get(lockRef),
        tx.get(orgRef.collection('buses')),
      ]);
      if (!orgSnap.exists) return { status: 404 as const };
      const org = orgSnap.data()!;
      if (!['trialing', 'active', 'past_due'].includes(org.subscriptionStatus)) {
        return { status: 403 as const };
      }

      const limit = vehicleCap(org.subscriptionPlan, org.subscriptionStatus, org.limitOverrides);
      const now = Date.now();
      const online = busesSnap.docs.filter((d) => {
        if (d.id === uid) return false;
        const b = d.data();
        return holdsVehicleSlot({
          online: b.online,
          updatedAtMs: b.updatedAt?.toMillis?.() ?? b.lastSeen?.toMillis?.() ?? null,
          onBreak: b.onBreak,
          breakEndsAtMs: b.breakEndsAt?.toMillis?.() ?? null,
          capClaimAtMs: b.capClaimAt?.toMillis?.() ?? null,
        }, now);
      }).length;
      if (online >= limit) return { status: 409 as const, limit, online };

      const claimAt = admin.firestore.Timestamp.fromMillis(now);
      tx.set(orgRef.collection('buses').doc(uid), { driverUid: uid, capClaimAt: claimAt }, { merge: true });
      tx.set(lockRef, { lastClaimAt: claimAt, lastClaimUid: uid });
      return { status: 200 as const, limit, online };
    });

    if (result.status === 404) return res.status(404).json({ error: 'Org not found' });
    if (result.status === 403) return res.status(403).json({ error: 'subscription_inactive' });
    if (result.status === 409) {
      return res.status(409).json({ error: 'vehicle_limit', limit: result.limit, online: result.online });
    }
    return res.json({ ok: true, limit: result.limit, online: result.online });
  } catch (e) {
    console.error('[driver/claim-vehicle-slot] error:', e);
    return res.status(500).json({ error: 'Failed to claim a vehicle slot' });
  }
});

app.post('/notifications/stop-request-created', requireAuth, async (req: Request, res: Response) => {
  const uid = (req as any).uid as string;
  const orgId: string | undefined = (req as any).claims?.orgId;
  if (!orgId) return res.status(403).json({ error: 'orgId missing from token' });
  if (stopRequestPushLimit(uid)) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }

  try {
    // This pushes every driver in the org, so only a current member who
    // actually has a pending request may trigger it.
    if (!(await getOrgRole(orgId, uid, (req as any).claims))) {
      return res.status(403).json({ error: 'Not a member of this org' });
    }
    const pending = await admin.firestore()
      .collection('orgs').doc(orgId).collection('stopRequests')
      .where('studentUid', '==', uid)
      .where('status', '==', 'pending')
      .limit(1)
      .get();
    if (pending.empty) return res.json({ sent: 0 });

    const requestRouteId = pending.docs[0].data()?.routeId ?? null;
    const [usersSnap, busesSnap] = await Promise.all([
      admin.firestore().collection('orgs').doc(orgId).collection('users').get(),
      admin.firestore().collection('orgs').doc(orgId).collection('buses').get(),
    ]);
    const busByUid: Record<string, any> = {};
    busesSnap.forEach((d) => { busByUid[d.id] = d.data(); });

    // Drivers online on another route aren't alerted (see requestRouting.ts).
    const tokens: string[] = [];
    usersSnap.forEach((d) => {
      const data = d.data();
      const newRequestEnabled = data?.notificationPrefs?.newRequest !== false;
      if (data.expoPushToken && newRequestEnabled
        && shouldNotifyOfStopRequest(data.role, requestRouteId, busByUid[d.id])) {
        tokens.push(data.expoPushToken as string);
      }
    });

    await sendExpoPushNotifications(
      tokens,
      'New Stop Request',
      'A student is requesting a pickup.',
      { type: 'new_request', orgId },
      { sound: 'stop_request.wav', channelId: 'stop-requests' },
    );
    return res.json({ sent: tokens.length });
  } catch (e) {
    console.error('[notifications] stop-request-created error:', e);
    return res.status(500).json({ error: 'Failed to send notifications' });
  }
});

/** POST /notifications/stop-arrived
 *  Called when the driver's bus enters a stop's arrival radius.
 *  Sends a push notification to the student who made the request.
 */
app.post('/notifications/stop-arrived', requireAuth, async (req: Request, res: Response) => {
  const orgId: string | undefined = (req as any).claims?.orgId;
  const { studentUid, stopName, stopId } = req.body as { studentUid?: string; stopName?: string; stopId?: string };
  if (!orgId) return res.status(403).json({ error: 'orgId missing from token' });
  if (!studentUid) return res.status(400).json({ error: 'studentUid required' });
  if (driverNotifyLimit(`${(req as any).uid}:${studentUid}`)) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }
  if (!(await requireDriverCaller(orgId, (req as any).uid, (req as any).claims, res))) return;
  if (!(await hasStopRequestInStatus(orgId, studentUid, ['pending', 'accepted']))) {
    return res.status(403).json({ error: 'No active stop request for this student' });
  }

  try {
    const userDoc = await admin.firestore()
      .collection('orgs').doc(orgId).collection('users').doc(studentUid)
      .get();
    const userData = userDoc.data();
    const token = userData?.expoPushToken as string | undefined;
    const busArrivingEnabled = userData?.notificationPrefs?.busArriving !== false;

    if (token && busArrivingEnabled) {
      await sendExpoPushNotifications(
        [token],
        'Bus Arriving!',
        `Your bus is arriving at ${stopName ?? 'your stop'}.`,
        {
          type: 'bus_arriving',
          orgId,
          ...(stopId ? { stopId } : {}),
          ...(stopName ? { stopName } : {}),
        },
      );
    }

    return res.json({ sent: token && busArrivingEnabled ? 1 : 0 });
  } catch (e) {
    console.error('[notifications] stop-arrived error:', e);
    return res.status(500).json({ error: 'Failed to send notification' });
  }
});

/** POST /notifications/bus-approaching
 *  Called when the driver's bus crosses the approach radius for a requested stop
 *  (a few minutes out). Gives the rider a heads-up to start walking.
 */
app.post('/notifications/bus-approaching', requireAuth, async (req: Request, res: Response) => {
  const orgId: string | undefined = (req as any).claims?.orgId;
  const { studentUid, stopName, stopId, etaMinutes } = req.body as {
    studentUid?: string;
    stopName?: string;
    stopId?: string;
    etaMinutes?: number;
  };
  if (!orgId) return res.status(403).json({ error: 'orgId missing from token' });
  if (!studentUid) return res.status(400).json({ error: 'studentUid required' });
  if (driverNotifyLimit(`${(req as any).uid}:${studentUid}`)) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }
  if (!(await requireDriverCaller(orgId, (req as any).uid, (req as any).claims, res))) return;
  if (!(await hasStopRequestInStatus(orgId, studentUid, ['pending', 'accepted']))) {
    return res.status(403).json({ error: 'No active stop request for this student' });
  }

  try {
    const userDoc = await admin.firestore()
      .collection('orgs').doc(orgId).collection('users').doc(studentUid)
      .get();
    const userData = userDoc.data();
    const token = userData?.expoPushToken as string | undefined;
    const busArrivingEnabled = userData?.notificationPrefs?.busArriving !== false;

    if (token && busArrivingEnabled) {
      const minutes = Number(etaMinutes);
      const etaText = Number.isFinite(minutes) && minutes >= 1 && minutes <= 15
        ? `about ${Math.round(minutes)} min`
        : 'a few minutes';
      await sendExpoPushNotifications(
        [token],
        'Bus On The Way!',
        `Your bus is ${etaText} from ${stopName ?? 'your stop'} — time to head over.`,
        {
          type: 'bus_approaching',
          orgId,
          ...(stopId ? { stopId } : {}),
          ...(stopName ? { stopName } : {}),
        },
      );
    }

    return res.json({ sent: token && busArrivingEnabled ? 1 : 0 });
  } catch (e) {
    console.error('[notifications] bus-approaching error:', e);
    return res.status(500).json({ error: 'Failed to send notification' });
  }
});

/** POST /notifications/stop-request-cancelled
 *  Called when a student's stop request is cancelled (e.g. driver went offline).
 *  Sends a push notification to the student who made the request.
 */
app.post('/notifications/stop-request-cancelled', requireAuth, async (req: Request, res: Response) => {
  const orgId: string | undefined = (req as any).claims?.orgId;
  const { studentUid, reason } = req.body as { studentUid?: string; reason?: string };
  if (!orgId) return res.status(403).json({ error: 'orgId missing from token' });
  if (!studentUid) return res.status(400).json({ error: 'studentUid required' });
  if (driverNotifyLimit(`${(req as any).uid}:${studentUid}`)) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }
  if (!(await requireDriverCaller(orgId, (req as any).uid, (req as any).claims, res))) return;
  if (!(await hasStopRequestInStatus(orgId, studentUid, ['cancelled']))) {
    return res.status(403).json({ error: 'No matching cancelled stop request for this student' });
  }

  try {
    const userDoc = await admin.firestore()
      .collection('orgs').doc(orgId).collection('users').doc(studentUid)
      .get();
    const userData = userDoc.data();
    const token = userData?.expoPushToken as string | undefined;
    const cancelledEnabled = userData?.notificationPrefs?.requestCancelled !== false;

    if (token && cancelledEnabled) {
      const body = reason === 'no_buses_online'
        ? 'There are no buses currently online. Your request was cancelled.'
        : reason === 'driver_skipped'
        ? "The driver couldn't reach your stop. Please request again when the next bus comes around."
        : reason === 'driver_no_show'
        ? "The bus came by your stop but couldn't find you. Request again once you're at the stop."
        : 'The driver has gone offline. Your request was cancelled.';
      await sendExpoPushNotifications([token], 'Request Cancelled', body, { type: 'request_cancelled', orgId });
    }

    return res.json({ sent: token && cancelledEnabled ? 1 : 0 });
  } catch (e) {
    console.error('[notifications] stop-request-cancelled error:', e);
    return res.status(500).json({ error: 'Failed to send notification' });
  }
});

/** POST /notifications/stop-completed
 *  Called when a stop request is marked completed.
 *  Sends a push notification to the student who made the request.
 */
app.post('/notifications/stop-completed', requireAuth, async (req: Request, res: Response) => {
  const orgId: string | undefined = (req as any).claims?.orgId;
  const { studentUid, stopName, needsConfirmation } = req.body as { studentUid?: string; stopName?: string; needsConfirmation?: boolean };
  if (!orgId) return res.status(403).json({ error: 'orgId missing from token' });
  if (!studentUid) return res.status(400).json({ error: 'studentUid required' });
  if (driverNotifyLimit(`${(req as any).uid}:${studentUid}`)) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }
  if (!(await requireDriverCaller(orgId, (req as any).uid, (req as any).claims, res))) return;
  // 'awaiting_confirmation' covers the driver-boarding-save flow, which marks
  // a rider-held request awaiting-confirmation (not completed) before this
  // notification fires — see DriverScreen.tsx's boarding-count save handler.
  if (!(await hasStopRequestInStatus(orgId, studentUid, ['completed', 'awaiting_confirmation']))) {
    return res.status(403).json({ error: 'No matching completed stop request for this student' });
  }

  try {
    const userDoc = await admin.firestore()
      .collection('orgs').doc(orgId).collection('users').doc(studentUid)
      .get();
    const userData = userDoc.data();
    const token = userData?.expoPushToken as string | undefined;
    const completedEnabled = userData?.notificationPrefs?.requestCompleted !== false;

    if (token && completedEnabled) {
      await sendExpoPushNotifications(
        [token],
        needsConfirmation ? 'Did you get on the bus?' : 'Bus Has Arrived!',
        needsConfirmation
          ? `The bus just left ${stopName ?? 'your stop'}. Open Shuttler to confirm you got on.`
          : `The bus has completed your pickup at ${stopName ?? 'your stop'}.`,
        { type: 'request_completed', orgId },
      );
    }

    return res.json({ sent: token && completedEnabled ? 1 : 0 });
  } catch (e) {
    console.error('[notifications] stop-completed error:', e);
    return res.status(500).json({ error: 'Failed to send notification' });
  }
});

// ---------- Service alerts ----------

const ANNOUNCEMENT_SEVERITIES = ['info', 'warning', 'alert'] as const;

/**
 * Sets active: false on the org's alerts whose expiresAt has passed, so
 * riders' `active == true` listeners stop downloading them (see
 * backend/announcements.ts). Runs whenever an alert is posted or cleared,
 * which keeps the set small without a timer. Best-effort: never fails the
 * request that triggered it.
 */
async function deactivateExpiredAnnouncements(orgId: string): Promise<void> {
  try {
    const col = admin.firestore().collection('orgs').doc(orgId).collection('announcements');
    const snap = await col.where('active', '==', true).get();
    const ids = expiredAnnouncementIds(snap.docs.map((d) => ({ id: d.id, data: d.data() })), Date.now());
    // A batch holds at most 500 writes.
    for (let i = 0; i < ids.length; i += 500) {
      const batch = admin.firestore().batch();
      ids.slice(i, i + 500).forEach((id) => {
        batch.update(col.doc(id), {
          active: false,
          deactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
          deactivatedReason: 'expired',
        });
      });
      await batch.commit();
    }
  } catch (e) {
    console.error('[announcements] expiry sweep error:', e);
  }
}

/** POST /announcements
 *  Admin or driver broadcasts a service alert (delay, detour, notice) to their org.
 *  Writes the announcement doc and fans out a push to members who haven't
 *  disabled the serviceAlerts notification pref. Riders see it as a live map banner.
 */
app.post('/announcements', requireAuth, async (req: Request, res: Response) => {
  if (announcementLimit(req.ip ?? 'unknown')) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }

  const uid = (req as any).uid as string;
  // orgId comes from the verified token claim — never from the request body
  const orgId: string | undefined = (req as any).claims?.orgId;
  if (!orgId) return res.status(403).json({ error: 'No org associated with this account' });

  const { title, body, severity, durationMinutes } = req.body as {
    title?: string;
    body?: string;
    severity?: string;
    durationMinutes?: number;
  };

  const cleanTitle = String(title ?? '').trim().slice(0, 80);
  const cleanBody = String(body ?? '').trim().slice(0, 300);
  if (!cleanTitle) return res.status(400).json({ error: 'title is required' });
  if (containsProfanity(cleanTitle) || containsProfanity(cleanBody)) {
    return res.status(400).json({ error: 'Announcement contains inappropriate language.' });
  }
  if (!ANNOUNCEMENT_SEVERITIES.includes(severity as any)) {
    return res.status(400).json({ error: 'severity must be info, warning, or alert' });
  }
  const duration = Number(durationMinutes);
  const hasDuration = Number.isFinite(duration) && duration >= 5 && duration <= 1440;

  try {
    // Verify membership and resolve role from Firestore (not from client).
    // memberDoc is only read for the author's name.
    const [memberDoc, memberRole] = await Promise.all([
      admin.firestore().collection('orgs').doc(orgId).collection('users').doc(uid).get(),
      getOrgRole(orgId, uid, (req as any).claims),
    ]);
    if (memberRole !== 'admin' && memberRole !== 'driver') {
      return res.status(403).json({ error: 'Driver or admin access required' });
    }

    const expiresAt = hasDuration
      ? admin.firestore.Timestamp.fromMillis(Date.now() + duration * 60_000)
      : null;

    const docRef = await admin.firestore()
      .collection('orgs').doc(orgId).collection('announcements')
      .add({
        title: cleanTitle,
        body: cleanBody,
        severity,
        active: true,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: uid,
        createdByName: memberDoc.data()?.displayName ?? memberDoc.data()?.email ?? null,
        expiresAt,
      });
    void deactivateExpiredAnnouncements(orgId);

    // Fan out to all org members (except the author) who haven't opted out.
    const usersSnap = await admin.firestore()
      .collection('orgs').doc(orgId).collection('users').get();
    const tokens: string[] = [];
    usersSnap.forEach((d) => {
      if (d.id === uid) return;
      const data = d.data();
      const serviceAlertsEnabled = data?.notificationPrefs?.serviceAlerts !== false;
      if (data.expoPushToken && serviceAlertsEnabled) {
        tokens.push(data.expoPushToken as string);
      }
    });

    await sendExpoPushNotifications(
      tokens,
      severity === 'alert' ? `⚠️ ${cleanTitle}` : cleanTitle,
      cleanBody || 'Tap to see the latest shuttle service update.',
      { type: 'service_alert', orgId, announcementId: docRef.id },
    );

    return res.json({ id: docRef.id, sent: tokens.length });
  } catch (e) {
    console.error('[announcements] create error:', e);
    return res.status(500).json({ error: 'Failed to post announcement' });
  }
});

/** POST /announcements/:id/deactivate
 *  Admin or driver clears an active service alert (e.g. detour resolved).
 */
app.post('/announcements/:id/deactivate', requireAuth, async (req: Request, res: Response) => {
  const uid = (req as any).uid as string;
  const orgId: string | undefined = (req as any).claims?.orgId;
  if (!orgId) return res.status(403).json({ error: 'No org associated with this account' });

  try {
    const memberRole = await getOrgRole(orgId, uid, (req as any).claims);
    if (memberRole !== 'admin' && memberRole !== 'driver') {
      return res.status(403).json({ error: 'Driver or admin access required' });
    }

    const ref = admin.firestore()
      .collection('orgs').doc(orgId).collection('announcements').doc(String(req.params.id));
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Announcement not found' });

    await ref.update({
      active: false,
      deactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
      deactivatedBy: uid,
    });
    void deactivateExpiredAnnouncements(orgId);
    return res.json({ ok: true });
  } catch (e) {
    console.error('[announcements] deactivate error:', e);
    return res.status(500).json({ error: 'Failed to clear announcement' });
  }
});

// ---------- Email ----------

// Send a branded email-verification email for the currently signed-in user.
// The mobile app calls this instead of Firebase SDK's sendEmailVerification().
app.post('/auth/send-verification', requireAuth, async (req: Request, res: Response) => {
  const uid = (req as any).uid as string;
  if (verificationEmailLimit(uid)) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }
  try {
    const userRecord = await admin.auth().getUser(uid);
    if (!userRecord.email) return res.status(400).json({ error: 'User has no email address' });

    const orgId = (req as any).claims?.orgId as string | undefined;
    let orgName = 'your organization';
    if (orgId) {
      const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
      orgName = orgDoc.data()?.name ?? orgName;
    }

    const verifyUrl = await admin.auth().generateEmailVerificationLink(userRecord.email);
    const displayName = userRecord.displayName ?? userRecord.email.split('@')[0];

    await sendEmail({
      to: userRecord.email,
      subject: 'Verify your Shuttler email address',
      html: emailVerificationTemplate({ name: displayName, verifyUrl, orgName }),
    });

    console.log(`[send-verification] sent to ${userRecord.email}`);
    return res.json({ sent: true });
  } catch (e: any) {
    console.error('[send-verification] error:', e);
    return res.status(500).json({ error: 'Failed to send verification email' });
  }
});

// Send a branded password-reset email. No auth required — same as Firebase's
// sendPasswordResetEmail(), but uses our template. Always returns 200 so as
// not to reveal whether an account exists for the given email address.
app.post('/auth/send-password-reset', async (req: Request, res: Response) => {
  if (passwordResetLimit(req.ip ?? 'unknown')) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }

  const { email } = req.body;
  if (!email || typeof email !== 'string') {
    return res.status(400).json({ error: 'email is required' });
  }

  try {
    let orgName = 'your organization';
    let displayName = (email as string).split('@')[0];

    try {
      const userRecord = await admin.auth().getUserByEmail(email);
      displayName = userRecord.displayName ?? displayName;
      const claims = userRecord.customClaims ?? {};
      const orgId = (claims as any).orgId;
      if (orgId) {
        const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
        orgName = orgDoc.data()?.name ?? orgName;
      }
    } catch {
      // User not found — still attempt to generate the link; Firebase returns
      // an error that we swallow so we don't leak account existence.
    }

    const resetUrl = await admin.auth().generatePasswordResetLink(email);

    await sendEmail({
      to: email,
      subject: 'Reset your Shuttler password',
      html: passwordResetTemplate({ name: displayName, resetUrl, orgName }),
    });

    console.log(`[send-password-reset] sent to ${email}`);
    return res.json({ sent: true });
  } catch (e: any) {
    // Log but still return the same 200 body as a real send — an unknown
    // email lands here (generatePasswordResetLink throws), so { sent: false }
    // would confirm the account doesn't exist.
    console.error('[send-password-reset] error:', e?.message ?? e);
    return res.json({ sent: true });
  }
});

// ---- Social sign-in (Google / Apple) completion ----
// Called after Firebase signInWithCredential on the client. Sets the orgId
// custom claim so AuthProvider can resolve the user's org on next token refresh.

app.post('/auth/social/complete', requireAuth, async (req: Request, res: Response) => {
  const { orgId } = req.body as { orgId?: string };
  const uid = (req as any).uid as string;

  if (!orgId) return res.status(400).json({ error: 'orgId is required' });

  try {
    const [authUser, orgDoc] = await Promise.all([
      admin.auth().getUser(uid),
      admin.firestore().collection('orgs').doc(orgId).get(),
    ]);

    if (!orgDoc.exists) {
      return res.status(404).json({ error: 'Organization not found.' });
    }

    const email = authUser.email?.toLowerCase() ?? null;
    const displayName = authUser.displayName ?? null;
    const orgData = orgDoc.data()!;

    // The org's authMethod decides which providers may sign in — e.g. a SAML
    // org must never accept Google/Apple, or SSO is trivially bypassed.
    // Checked for existing members too, not just new signups.
    const provider = (req as any).claims?.firebase?.sign_in_provider as string | undefined;
    const providerError = socialSignInRejection(orgData.authMethod, provider);
    if (providerError) {
      return res.status(403).json({ error: providerError });
    }

    // Domain restriction check — must happen before user doc creation.
    const allowedDomains: string[] = orgData.allowedEmailDomains ?? [];
    if (allowedDomains.length > 0 && email) {
      if (!allowedDomains.includes(emailDomain(email))) {
        return res.status(403).json({
          error: `Registration is restricted to ${allowedDomains.join(', ')} email addresses.`,
        });
      }
    }

    // Detect Google + Apple same-email duplicate accounts.
    if (email) {
      const emailSnap = await admin.firestore()
        .collection('orgs').doc(orgId)
        .collection('users')
        .where('email', '==', email)
        .limit(2)
        .get();
      const conflict = emailSnap.docs.find((d) => d.id !== uid);
      if (conflict) {
        return res.status(409).json({
          error:
            'An account with this email is already registered in this organization. ' +
            'Please sign in with the same method you used originally (Google or Apple).',
        });
      }
    }

    const userRef = admin.firestore().collection('orgs').doc(orgId).collection('users').doc(uid);
    const memberDoc = await userRef.get();
    let isNew = false;

    if (memberDoc.exists) {
      // Existing member: just refresh lastLoginAt. No approval/setup gate here —
      // that only guards new signups, not logins for members who already exist.
      await userRef.update({ lastLoginAt: admin.firestore.FieldValue.serverTimestamp() });
    } else {
      // New member — same gate as /auth/email/register: block real signups
      // into an org a super-admin hasn't approved yet, or one with no stops
      // configured (nothing for a new member to do there anyway).
      if (!orgData.approved) {
        return res.status(403).json({ error: "This organization hasn't been approved yet." });
      }
      if (!(orgData.stops?.length > 0)) {
        return res.status(403).json({ error: "This organization hasn't finished setting up yet — check back soon." });
      }

      // Create the user doc via Admin SDK (bypasses Firestore security
      // rules, which would otherwise block new users from creating their own doc
      // because orgIsActive() requires existing membership to read the org doc).
      // Phone sign-ins may request the 'parent' role; anything else defaults to 'student'.
      // 'admin' is never accepted from the client.
      const { role: requestedRole } = req.body as { role?: string };
      const role = requestedRole === 'parent' && provider === 'phone' ? 'parent' : 'student';

      // K-12 / phone orgs: every new member waits for an admin. Phone
      // sign-ups have no name or email, so they must say who they are and
      // which children they're picking up — the admin checks that and the
      // verified phone number against the school's records.
      const pendingApproval = requiresMemberApproval(orgData);
      let application: ParentApplication | null = null;
      if (pendingApproval && provider === 'phone') {
        const parsed = parseParentApplication((req.body as any)?.application);
        if ('error' in parsed) {
          return res.status(422).json({
            error: (req.body as any)?.application
              ? parsed.error
              : 'Please update the Shuttler app to finish signing up for this school.',
            code: 'application_required',
          });
        }
        if ([parsed.fullName, ...parsed.children.map((c) => c.name)].some(containsProfanity)) {
          return res.status(400).json({ error: 'Names contain inappropriate language.' });
        }
        application = parsed;
      }

      isNew = true;
      const batch = admin.firestore().batch();
      batch.set(userRef, {
        uid,
        orgId,
        email,
        displayName: application?.fullName ?? displayName,
        role,
        ...(provider === 'phone' && authUser.phoneNumber
          ? { phone: authUser.phoneNumber, phoneVerified: true }
          : {}),
        agreedToTermsAt: admin.firestore.FieldValue.serverTimestamp(),
        lastLoginAt: admin.firestore.FieldValue.serverTimestamp(),
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        ...(pendingApproval
          ? {
              approvalStatus: 'pending',
              approvalRequestedAt: admin.firestore.FieldValue.serverTimestamp(),
              ...(application
                ? { relationship: application.relationship, approvalRequest: { children: application.children } }
                : {}),
            }
          : {}),
      });
      // The children become the parent's "My Children" profiles, so they
      // don't type them twice (and the rules don't let a pending parent write them).
      for (const child of application?.children ?? []) {
        batch.set(userRef.collection('children').doc(), {
          name: child.name,
          grade: child.grade,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
      await batch.commit();

      if (pendingApproval) {
        notifyAdminsOfPendingMember(orgId, application?.fullName ?? displayName ?? email ?? 'Someone').catch((err) =>
          console.error('[auth/social/complete] pending-member push failed:', err));
      }
    }

    // Spread existing claims so we never clobber superAdmin or other flags.
    const existing = (authUser.customClaims ?? {}) as Record<string, unknown>;
    await admin.auth().setCustomUserClaims(uid, { ...existing, orgId });
    return res.json({ ok: true, isNew });
  } catch (e) {
    console.error('[auth/social/complete]', e);
    return res.status(500).json({ error: 'Failed to complete sign-in.' });
  }
});

// ---------- Export ----------

// Mirror of src/utils/csv.ts (the backend can't import from ../src) — keep in
// sync. Quotes cells containing , " or newlines, and prefixes text starting
// with = + - @ (or tab/CR) with an apostrophe so Excel/Sheets don't evaluate
// it as a formula — stop names on requests are rider-supplied.
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvRow(values: unknown[]): string {
  return values.map(csvCell).join(',');
}

// Mirror of src/constants/orgTypes.ts and the orgType allow-list in
// firestore.rules (the backend can't import from ../src) — keep in sync.
const KNOWN_ORG_TYPES = new Set(['university', 'k12', 'corporate', 'healthcare', 'government', 'nonprofit', 'other']);

// Basic export (last 90 days) — included on every plan.
// Extended export (>90 days) — requires dataApi entitlement.
app.get('/export/csv', requireAuth, async (req: Request, res: Response) => {
  const uid = (req as any).uid as string;
  const orgId: string | undefined = (req as any).claims?.orgId;
  if (!orgId) return res.status(403).json({ error: 'No org associated with this account' });

  const type = (req.query.type as string) || 'boardings'; // boardings | requests
  const requestedDays = Math.max(1, parseInt((req.query.days as string) || '90', 10));
  const BASIC_LIMIT = 90;

  // Extended retention requires the dataApi entitlement
  if (requestedDays > BASIC_LIMIT) {
    const orgDoc = await admin.firestore().collection('orgs').doc(orgId).get();
    if (!orgDoc.exists || !orgDoc.data()?.entitlements?.dataApi) {
      return res.status(402).json({
        error: 'upgrade_required',
        feature: 'extendedRetention',
        message: `Exports beyond ${BASIC_LIMIT} days require the Data Export & API add-on. Visit the Billing tab or contact support@shuttler.net.`,
      });
    }
  }

  const days = Math.min(requestedDays, 365); // hard cap even for paid tier
  const since = new Date();
  since.setDate(since.getDate() - days);

  // Admins only — the export covers every rider's trips in the org.
  if ((await getOrgRole(orgId, uid, (req as any).claims)) !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }

  try {
    const db = admin.firestore();
    const sinceTs = admin.firestore.Timestamp.fromDate(since);

    let rows: string[] = [];

    // Driver names instead of raw uids — drivers and admins are staff, and a
    // uid column is unreadable for whoever opens the file. Small set per org.
    const staffSnap = await db.collection('orgs').doc(orgId).collection('users')
      .where('role', 'in', ['driver', 'admin'])
      .get();
    const driverNames = new Map<string, string>();
    staffSnap.docs.forEach((d) => {
      const u = d.data();
      driverNames.set(d.id, u.displayName || u.email || 'Unknown driver');
    });
    // Removed users fall back to a short id so rows from the same person still group.
    const driverName = (driverUid: string | undefined | null): string =>
      driverUid ? (driverNames.get(driverUid) ?? `Former driver (${driverUid.slice(0, 6)})`) : '';

    if (type === 'boardings') {
      const snap = await db.collection('orgs').doc(orgId).collection('boardingCounts')
        .where('createdAt', '>=', sinceTs)
        .orderBy('createdAt', 'desc')
        .get();
      rows = ['date,stop_name,count,driver_name'];
      snap.docs.forEach((d) => {
        const data = d.data();
        const date = data.createdAt?.toDate?.()?.toISOString().slice(0, 10) ?? '';
        const stop = data.stopName ?? data.stop?.name ?? '';
        const count = data.count ?? 0;
        rows.push(csvRow([date, stop, count, driverName(data.driverUid)]));
      });
    } else if (type === 'requests') {
      const snap = await db.collection('orgs').doc(orgId).collection('stopRequests')
        .where('createdAt', '>=', sinceTs)
        .orderBy('createdAt', 'desc')
        .get();
      rows = ['date,time,status,stop_name,wait_minutes,cancelled_reason,driver_name,student_uid'];
      snap.docs.forEach((d) => {
        const data = d.data();
        const created = data.createdAt?.toDate?.();
        const arrived = data.arrivedAt?.toDate?.();
        const date = created?.toISOString().slice(0, 10) ?? '';
        const time = created?.toISOString().slice(11, 16) ?? '';
        const status = data.status ?? '';
        const stop = data.stop?.name ?? '';
        const wait = created && arrived
          ? Math.max(0, Math.round((arrived.getTime() - created.getTime()) / 60_000))
          : '';
        const reason = data.cancelledReason ?? '';
        // Use uid only — no student names in export
        const uid = data.studentUid ?? '';
        const driver = driverName(data.driverUid ?? data.driverId);
        rows.push(csvRow([date, time, status, stop, wait, reason, driver, uid]));
      });
    } else {
      return res.status(400).json({ error: 'type must be boardings or requests' });
    }

    const filename = `shuttler_${orgId}_${type}_${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(rows.join('\n'));
  } catch (e: any) {
    console.error('[export/csv]', e?.message ?? e);
    return res.status(500).json({ error: 'Export failed' });
  }
});

/** GET /analytics/feedback-summary?days=30
 *  Aggregated rider-feedback stats. Clients can never read the feedback
 *  collection directly (rules deny it), so this endpoint returns aggregates
 *  and anonymized comments only — individual rider identities never leave
 *  the backend.
 *
 *  Riders volunteer this feedback, so the headline (avg rating + counts) is
 *  available to every org. Per-question breakdowns and comments are part of
 *  the Data Analytics add-on (`limited: true` marks the free payload).
 */
app.get('/analytics/feedback-summary', requireAuth, async (req: Request, res: Response) => {
  const uid = (req as any).uid as string;
  const orgId: string | undefined = (req as any).claims?.orgId;
  if (!orgId) return res.status(403).json({ error: 'No org associated with this account' });

  const days = Math.min(Math.max(1, parseInt((req.query.days as string) || '30', 10) || 30), 365);

  try {
    const db = admin.firestore();

    if ((await getOrgRole(orgId, uid, (req as any).claims)) !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const orgDoc = await db.collection('orgs').doc(orgId).get();
    const orgData = orgDoc.data() ?? {};
    const entitled = !!(orgData.entitlements?.dataApi || orgData.dataAddonActive);

    const since = new Date();
    since.setDate(since.getDate() - days);
    const snap = await db.collection('orgs').doc(orgId).collection('feedback')
      .where('createdAt', '>=', admin.firestore.Timestamp.fromDate(since))
      .orderBy('createdAt', 'desc')
      .get();

    let ratingSum = 0;
    let ratingCount = 0;
    const byQuestion = new Map<string, { question: string; sum: number; n: number }>();
    const recentComments: { question: string; answer: string; date: string }[] = [];

    snap.docs.forEach((d) => {
      const data = d.data();
      const rating = typeof data.rating === 'number' ? data.rating : null;
      const question: string = data.question ?? data.questionKey ?? 'Feedback';

      if (rating !== null) {
        ratingSum += rating;
        ratingCount += 1;
        const q = byQuestion.get(question) ?? { question, sum: 0, n: 0 };
        q.sum += rating;
        q.n += 1;
        byQuestion.set(question, q);
      }

      const answer = typeof data.answer === 'string' ? data.answer.trim() : '';
      if (answer && recentComments.length < 5) {
        recentComments.push({
          question,
          answer: answer.slice(0, 280),
          date: data.createdAt?.toDate?.()?.toISOString().slice(0, 10) ?? '',
        });
      }
    });

    return res.json({
      days,
      responseCount: snap.size,
      avgRating: ratingCount > 0 ? Math.round((ratingSum / ratingCount) * 10) / 10 : null,
      ratingCount,
      limited: !entitled,
      byQuestion: entitled
        ? [...byQuestion.values()]
            .map((q) => ({ question: q.question, avgRating: Math.round((q.sum / q.n) * 10) / 10, count: q.n }))
            .sort((a, b) => b.count - a.count)
        : [],
      recentComments: entitled ? recentComments : [],
    });
  } catch (e: any) {
    console.error('[analytics/feedback-summary]', e?.message ?? e);
    return res.status(500).json({ error: 'Failed to load feedback summary' });
  }
});

// ---------- AI ----------

app.post('/ai/admin-chat', requireAuth, async (req: Request, res: Response) => {
  if (aiChatLimit(req.ip ?? 'unknown')) {
    return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
  }

  const uid = (req as any).uid as string;
  // orgId comes from the verified token claim — never from the request body
  const orgId: string | undefined = (req as any).claims?.orgId;

  if (!orgId) {
    return res.status(403).json({ error: 'No org associated with this account' });
  }

  try {
    const { messages } = req.body as {
      messages?: { role: 'user' | 'assistant'; content: string }[];
    };

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'messages array is required' });
    }

    // Verify membership and resolve role from Firestore (not from client)
    const memberRole = await getOrgRole(orgId, uid, (req as any).claims);
    if (!memberRole) {
      return res.status(403).json({ error: 'Not a member of this org' });
    }

    // Per-user daily cap by role
    const { allowed, count, cap } = await checkAndIncrementAiUsage(uid, memberRole);
    if (!allowed) {
      return res.status(429).json({
        error: 'daily_limit_reached',
        message: `You've reached your daily assistant limit (${cap} messages). It resets at midnight.`,
        count,
        cap,
      });
    }

    const sanitized: { role: 'user' | 'assistant'; content: string }[] = messages.map((m) => ({
      role: (m.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
      content: String(m.content).slice(0, 4000),
    }));

    const { reply, inputTokens, outputTokens } = await handleAdminChat(orgId, uid, memberRole, sanitized);

    // Fire-and-forget usage log — metadata only, no message bodies
    admin.firestore().collection('aiUsageLogs').add({
      uid,
      orgId,
      role: memberRole,
      inputTokens,
      outputTokens,
      dailyCount: count,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    }).catch((err) => console.error('[ai/admin-chat] log write failed:', err));

    return res.json({ reply });
  } catch (e: any) {
    console.error('[ai/admin-chat]', e?.message ?? e);
    return res.status(500).json({ error: 'AI request failed' });
  }
});

app.post('/ai/weekly-digest', requireInternal, async (_req: Request, res: Response) => {
  try {
    await runWeeklyDigest();
    return res.json({ ok: true });
  } catch (e: any) {
    console.error('[ai/weekly-digest]', e?.message ?? e);
    return res.status(500).json({ error: 'Digest failed' });
  }
});

app.post('/ai/monthly-digest', requireInternal, async (_req: Request, res: Response) => {
  try {
    await runMonthlyDigest();
    return res.json({ ok: true });
  } catch (e: any) {
    console.error('[ai/monthly-digest]', e?.message ?? e);
    return res.status(500).json({ error: 'Digest failed' });
  }
});

app.post('/ai/generate-insights', requireAuth, async (req: Request, res: Response) => {
  // orgId from token claim — never from request body (prevents cross-org access).
  const orgId: string | undefined = (req as any).claims?.orgId;
  const { period } = req.body as { period?: 'weekly' | 'monthly' };
  if (!orgId) return res.status(403).json({ error: 'No org associated with this account' });
  if (!['weekly', 'monthly'].includes(period ?? '')) {
    return res.status(400).json({ error: 'period (weekly|monthly) is required' });
  }
  const uid = (req as any).uid as string;
  try {
    if ((await getOrgRole(orgId, uid, (req as any).claims)) !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    const generated = await generateOrgInsight(orgId, period as 'weekly' | 'monthly');
    return res.json({ ok: true, generated });
  } catch (e: any) {
    console.error('[ai/generate-insights]', e?.message ?? e);
    return res.status(500).json({ error: 'Failed to generate insight' });
  }
});

// Express only forwards errors to error-handling middleware registered AFTER
// the throwing route, so this must come after every route above — registered
// at app-setup time (before any route existed), it was a silent no-op.
Sentry.setupExpressErrorHandler(app);

// ---------- Start ----------

startWeeklyDigestCron();
startMonthlyDigestCron();

const server = app.listen(PORT, () => {
  console.log(`Shuttler backend listening on http://localhost:${PORT}`);
  console.log(`API base URL: ${API_BASE_URL}`);
});

function shutdown(signal: string) {
  console.log(`${signal} received — shutting down gracefully`);
  server.close(() => {
    console.log('HTTP server closed');
    process.exit(0);
  });
  setTimeout(() => {
    console.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10_000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// ---------- Helpers ----------

function selectUid(attributes: Record<string, unknown>): string | undefined {
  const candidateKeys = ['uid', 'userId', 'email', 'mail', 'nameID', 'NameID'];
  for (const key of candidateKeys) {
    const value = attributes[key];
    if (!value) continue;
    if (Array.isArray(value)) {
      if (value[0]) return String(value[0]);
    } else {
      return String(value);
    }
  }
  return undefined;
}

function formatCert(cert: string): string {
  if (!cert) return '';
  const compact = cert
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\r?\n|\s+/g, '');
  const wrapped = compact.match(/.{1,64}/g)?.join('\n') || compact;
  return `-----BEGIN CERTIFICATE-----\n${wrapped}\n-----END CERTIFICATE-----`;
}

function enforceAudienceAndRecipient(
  extract: any,
  samlContent: string,
  expectedAudience: string,
  expectedRecipient: string,
) {
  const audienceValues = normalizeAudience(extract?.audience);
  const responseDestination = extract?.response?.destination as string | undefined;

  const recipientExtract = saml.Extractor.extract(samlContent, [
    {
      key: 'recipient',
      localPath: ['Response', 'Assertion', 'Subject', 'SubjectConfirmation', 'SubjectConfirmationData'],
      attributes: ['Recipient'],
    },
  ]);
  const recipientValue = normalizeString((recipientExtract as any)?.recipient);

  if (!audienceValues.includes(expectedAudience)) {
    throw Object.assign(new Error('ERR_SAML_AUDIENCE_MISMATCH'), { status: 401 });
  }

  if (responseDestination && responseDestination !== expectedRecipient) {
    throw Object.assign(new Error('ERR_SAML_DESTINATION_MISMATCH'), { status: 401 });
  }

  if (recipientValue && recipientValue !== expectedRecipient) {
    throw Object.assign(new Error('ERR_SAML_RECIPIENT_MISMATCH'), { status: 401 });
  }
}

function normalizeAudience(audience: unknown): string[] {
  if (!audience) return [];
  if (Array.isArray(audience)) return audience.map((v) => String(v));
  return [String(audience)];
}

/** Profile fields from a SAML assertion's attributes, tolerant of IdP naming. */
function extractSamlProfile(attributes: Record<string, unknown>) {
  const email = pickAttribute(attributes, ['email', 'mail', 'emailAddress']);

  // Attribute names vary by IdP (e.g. Quicklaunch sends fname/lname), so
  // pickAttribute matches case-insensitively across common aliases.
  const givenName = pickAttribute(attributes, [
    'givenName', 'fname', 'firstName', 'first_name',
    'urn:oid:2.5.4.42',
    'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname',
  ]);

  const lastName = pickAttribute(attributes, [
    'lastName', 'lname', 'last_name', 'sn', 'surname',
    'urn:oid:2.5.4.4',
    'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname',
  ]);

  const displayName =
    pickAttribute(attributes, [
      'displayName', 'name', 'cn',
      'urn:oid:2.16.840.1.113730.3.1.241',
      'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name',
    ]) ||
    [givenName, lastName].filter(Boolean).join(' ') ||
    undefined;

  return { email, givenName, lastName, displayName };
}

/** First non-empty attribute matching any of `keys`, compared case-insensitively. */
function pickAttribute(attributes: Record<string, unknown>, keys: string[]): string | undefined {
  const wanted = new Set(keys.map((k) => k.toLowerCase()));
  for (const [key, value] of Object.entries(attributes)) {
    if (!wanted.has(key.toLowerCase())) continue;
    const normalized = normalizeString(value)?.trim();
    if (normalized) return normalized;
  }
  return undefined;
}

function normalizeString(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) return value[0] ? String(value[0]) : undefined;
  return String(value);
}
