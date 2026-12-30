# Agreements evaluation

*Prepared Dec 26, 2026 by the daily automated review. Status: **proposal for Breno's decision.** Nothing here has been built.*

> **This is not legal advice.** It is a product and engineering assessment written to help Breno brief a lawyer. Contract text, liability limits, and how FERPA and COPPA apply to Shuttler need to be settled by a licensed attorney before anything goes live. The questions for that lawyer are in §11.

---

## Summary and recommendation

**Verdict: yes, Shuttler should collect agreements, starting with schools.** Today every school, rider, driver and parent is covered, at best, by a consumer-style "I agree to the Terms of Service and Privacy Policy" line. Nothing binds the *school*, nothing sets out the data terms that FERPA expects a school to have with a vendor, and the acceptance record could not prove much if it were challenged:

- **Only a bare `agreedToTermsAt` timestamp is stored.** It carries no document version, no content hash and no platform. A member can also edit or clear it on their own user doc: `firestore.rules:187-209` doesn't list it among the protected fields.
- **Phone-sign-in K-12 parents never see any terms.** Even so, `/auth/social/complete` (`backend/samlServer.ts:4500`) stamps `agreedToTermsAt` on every new Google, Apple or phone member. The record says a parent agreed to something they were never shown.
- **SAML (SSO) users** and **founder admins** created on approval get no acceptance record at all (`samlServer.ts:1033-1058`, `:2909-2917`).
- **The school accepts nothing in its own name.** The org application checkbox (`screens/CreateOrgScreen.tsx:404-430`) carries the same consumer wording, with no service agreement, no data terms and no statement that the person can bind the school. Stripe Checkout (`samlServer.ts:2284-2292`) shows no terms.
- **The public web map** links to no privacy notice.

**Recommended setup.** Breno's proposed two-layer model, with three changes:

1. **Schools accept at application, not at checkout.** The 14-day trial starts when a super admin *approves* the application (`trialStartOnApproval`, `samlServer.ts:2740`). Riders' real names, emails and children's names flow from that moment, often weeks before any payment. The service agreement and data terms should therefore be accepted on the application form, and checkout should only *show and reference* that acceptance. Asking again at checkout would be a second signature, which the plan rules out.
2. **SSO, Google/Apple and phone users need an in-app acceptance step after sign-in.** Their sign-in happens off-screen or without a form, so a one-time "Review and accept" screen covers them. It must never appear during an active shift or an active stop request.
3. **Acceptance records move into their own append-only collection.** They are written by the backend, versioned and hashed, and kept even after the user's other data is deleted. The member doc keeps only a server-written summary.

**Verdicts by group** (detail in §3):

| Group | Verdict | Best mechanism |
|---|---|---|
| (a) Org admins / the school | **Needed** | Click-to-accept service agreement + data terms at application, with name, title and authority statement. A signed copy for Enterprise, K-12 districts and McKendree |
| (b) Riders | **Recommended** | Click-to-accept user terms + privacy policy (unticked checkbox, or an "I agree" button with explicit wording) |
| (c) Drivers | **Needed** | User terms + a short location notice accepted before the first shift. The school as employer covers employment-side consent |
| (d) K-12 parents (children have no accounts) | **Needed** | Click-to-accept user terms + privacy notice in the phone sign-up flow, backed by the school's contract (school-official / school-authorization basis) |
| (e) Public web map visitors | **Not needed** | Link only: a footer "Privacy" link. No acceptance, because no account or personal data is involved |

**Size:** about 2–3 weeks of engineering in 6 phases (§10), plus lawyer time for the documents. Phase 1 (backend record + rules) is small and can ship before the documents are final.

---

## 1. What exists today

### 1.1 Terms, privacy and consent surfaces

| Surface | File | What the user sees | What is recorded |
|---|---|---|---|
| Email sign-up | `screens/AuthScreen.tsx:744-772`, blocks at `:523-525` | Unticked checkbox: "I agree to Shuttler's Terms of Service and Privacy Policy" (links to shuttler.net/terms, /privacy) | `agreedToTermsAt` on `orgs/{orgId}/users/{uid}` (`samlServer.ts:1523`). The backend writes `null` instead of refusing when `agreedToTerms` is missing, so a direct API call or an old build can register without accepting |
| Google / Apple sign-in | `AuthScreen.tsx:835-844` | "By continuing with Google or Apple, you agree to our Terms & Privacy Policy" (sign-in-wrap, no checkbox) | `agreedToTermsAt` set unconditionally (`samlServer.ts:4500`) |
| Phone sign-in (K-12 parents) | `AuthScreen.tsx:858-1030`, `src/components/ParentApplicationForm.tsx` | **No terms text, no links** | `agreedToTermsAt` set anyway (`samlServer.ts:4500`) |
| SAML / SSO | `AuthScreen.tsx:1066-1077` | No terms text | Nothing, unless carried over from an earlier account (`authPolicy.ts:112-115`) |
| Org application | `screens/CreateOrgScreen.tsx:404-430` (submit disabled until ticked, `:435`) | Same consumer checkbox | `agreedToTermsAt` on the org doc (`samlServer.ts:1339`). Not stored on `orgApplications/{orgId}` |
| Founder admin account (created on approval) | `samlServer.ts:2909-2917` | Set-password email | Nothing on the member doc |
| Legal screen | `screens/LegalScreen.tsx` (from rider and driver menus) | "By using Shuttler you agree to our Terms of Service and Privacy Policy." + support@shuttler.net | n/a |
| Billing / Stripe Checkout | `samlServer.ts:2218-2320`, opened from `AdminOrgSetupScreen.tsx:3538` via `src/hooks/useExternalCheckout.ts` | No terms (no `consent_collection`) | Stripe metadata `{orgId, plan}` only |
| Join by org code, parent–child linking | `screens/ParentChildLinkScreen.tsx` | No terms | n/a |
| Super-admin web panel | `admin/src/pages/LoginPage.tsx` | Sign-in only | n/a (staff tool) |
| Public web map | `web-map/src/App.tsx` | Links to shuttler.net and the app stores, "Powered by Shuttler"; **no privacy link** | n/a |

**shuttler.net/terms and /privacy: not reviewed.** This environment could not open either page. Before going further, Breno or the lawyer should check that they name Tebet LLC, the providers in §4.2, the location handling in §4.1 and the K-12 handling. `docs/app-store-reviewer-notes.md:65` already lists what the privacy policy must mention. That list leaves out Google Maps/Routes, the public OSRM server and Resend.

### 1.2 The real path from application to paid

1. **Application.** `CreateOrgScreen` posts to `POST /orgs/create` (`samlServer.ts:1263-1396`), which collects contact name, email, phone, org name and type, website, estimated riders, referral source and description. The backend creates `orgs/{id}` with `approved:false`, `subscriptionStatus:'trialing'` and `subscriptionPlan:'starter'`, plus `orgApplications/{id}`, then sends a Resend confirmation email.
2. **Approval.** A super admin approves through `POST /super-admin/org-applications/:orgId/approve` (`:2865-2950`). This creates the founder's Auth user and admin membership and emails a set-password link. **The trial clock starts here**: `trialEndsAt` = approval + 14 days (`trialStartOnApproval`, `:2740`; `TRIAL_DAYS`, `billingPolicy.ts:176`).
3. **Trial, with real use.** Admins invite riders and drivers, and the school's real people's data starts flowing.
4. **Checkout.** An admin opens `POST /billing/create-checkout-session` (`:2218-2320`) in external Safari. The Stripe customer gets `metadata:{orgId}`, and the session and subscription get `{orgId, plan}`.
5. **Webhook.** `POST /stripe/webhook` (`:2426-2617`, signature-verified and idempotent) writes `subscriptionStatus`, `stripeSubscriptionId`, `subscriptionPlan` and `entitlements`.
6. **Other routes.**
   - Plan changes go through the Stripe customer portal (`/billing/create-portal-session`, `:2322`).
   - Super admins can set any status or plan without Stripe (`POST /super-admin/orgs/:orgId/subscription`, `:3500-3535`, logged in `adminAuditLog`).
   - `POST /internal/orgs` (`:3701`) creates an org with no application.
   - Enterprise is custom-priced in the Stripe dashboard (`:2252`).

**Plans:** starter $149, campus $299, enterprise "from $499" (`src/constants/planLimits.ts:23-27`). `CreateOrgScreen.tsx:375` names "Starter / Growth / Pro / Enterprise", which doesn't match.

### 1.3 Roles

- `student` (rider), `driver`, `admin` and `parent` (K-12 only, phone sign-in), held per org in `orgs/{orgId}/users/{uid}.role`.
- The org owner is `ownerUid` on the org doc, locked once set.
- The super admin is a custom claim or `SUPER_ADMIN_EMAILS`.
- **Children have no accounts.** A parent enters each child's name and optional grade (up to 8) in `orgs/{orgId}/users/{parentUid}/children/{childId}`, which admins can read (`firestore.rules:402-410`). Stop requests copy `childName` and `childGrade` (`screens/MapScreen.tsx:2409-2410`). No age or date of birth is collected.

---

## 2. Testing the proposed two-layer setup against the code

### Layer 1: the school contract

| Proposal | Holds? | Change |
|---|---|---|
| One standard service agreement with data terms attached | ✅ | Keep the data terms as a separate, versioned **Data Processing / Student Data Addendum** (DPA). Schools and their counsel look for it by name, and K-12 districts often want their state's standard DPA instead. Versioning them separately lets the DPA change without re-accepting the whole agreement |
| Accepted once, as part of purchase | ⚠️ **Move it** | Acceptance belongs on the **application form** (`CreateOrgScreen`), before approval starts the trial (§1.2). At checkout, show "Service Agreement v3 and DPA v2 accepted by Jane Doe, Director of Transportation, on Mar 3, 2027" with a link, and nothing to tick. Ask again at checkout only if the version changed since |
| Links to both documents, an unticked checkbox | ✅ | Use one unticked checkbox, adjacent to the submit button, with wording that says ticking it means agreement (see §6.1 on design) |
| Accepter's name and title | ✅ | The form already collects first and last name. Add a **Title / role** field |
| Statement that they are authorized to bind the school | ✅ | Put the statement in the checkbox text: "I am authorized to accept these terms on behalf of {orgName}". Store it as `authorityAttested: true` |
| No second signature | ✅ | Satisfied by moving acceptance to the application |

**Tie the acceptance to the org and the Stripe subscription:**
- The record lives under the org (§9), with the application ID.
- On checkout, add `serviceAgreementVersion`, `dpaVersion` and `agreementAcceptanceId` to the **subscription** metadata, next to `orgId` and `plan`.
- The webhook copies `stripeSubscriptionId` into a new append-only `subscriptionLinked` record. Never edit the acceptance itself.
- **Stripe's `consent_collection.terms_of_service`** would be a second click-through, so skip it. The metadata reference documents the link without asking again.

**When a separately signed copy still makes sense:** the school's policy requires a wet or e-signature, the school negotiates changes, Enterprise (already custom-priced), most K-12 districts (board approval, state DPAs such as the Student Data Privacy Consortium's), and McKendree. To record it:
- A super admin records a `method: 'signed'` acceptance with the signer's name and title, the date, the version or "negotiated" with a hash of the signed PDF, and a reference to where the PDF is stored. Keep the PDF in a private location, not in Firestore.
- The application and checkout checks treat a current signed record as satisfying the checkbox, so the school isn't asked again.
- Orgs created through `POST /internal/orgs` or comped through the super-admin subscription route **never pass the application form**, so they *must* get a signed or recorded acceptance this way. The status view (§8) should flag orgs with none.

**Renewals:** none needed. The agreement should state that it auto-renews with the subscription.

**Plan changes:** price and limits change through Stripe and the agreement covers them by reference to the order or plan, so no re-acceptance. If Enterprise has custom terms, they belong in a signed order form.

**Material changes:** bump the version and ask the owner or an admin to accept at the next admin sign-in. Allow a notice period and keep service running. Non-material changes get notice only.

**Change of admin:** the contract binds the *school*, not the person, so a new admin doesn't re-accept it. They accept user terms (Layer 2) like everyone else. Two gaps:
- Because `ownerUid` is locked once set, there is no path to change the contracting contact if the original person leaves.
- The record should show who accepted, and a super-admin "change owner / contract contact" action should log the change.

**Deletion and termination:** owner org deletion (`DELETE /admin/orgs/:orgId`, `samlServer.ts:1923-1985`) recursively deletes the org. The acceptance records must survive it (§9). It currently leaves `orgApplications/{orgId}` and the Stripe customer behind, which the DPA's deletion clause must either account for or fix.

### The McKendree exception

McKendree uses Shuttler free, never went through checkout, and has nothing signed today. `backend/report-trial-expiry.js:7` tells operators to move McKendree to a real subscription or extend its trial, so there is no comp flag. It needs a short agreement **signed outside the app**, covering:

- **Free of charge, provided "as is" and "as available"**, with no service levels and the same liability cap and disclaimers as the standard agreement (a cap of $0 or a nominal amount, given no fees).
- **How that can change:** Tebet LLC may start charging, change features or end the free service on N days' written notice. McKendree may stop at any time. Say what happens to its data in each case.
- **The data terms:** the same DPA as everyone else, with McKendree as the data owner.
- **A conflict-of-interest disclosure.** Breno is a McKendree employee and also the owner of Tebet LLC, the vendor. McKendree's signatory should be someone with authority who is outside Breno's reporting line, and Breno signs only for Tebet LLC. McKendree likely has its own conflict-of-interest policy and may need to approve or record this.
- **Ownership:** Tebet LLC owns Shuttler, including all improvements, and McKendree gets a license to use it. Whether McKendree has any claim under its employee IP or outside-activity policies is a lawyer question (§11). Settling it in writing now protects the sale of Shuttler to other schools.
- **Use of McKendree's name**, as its own optional permission (§5).

Record it in Shuttler as a `method: 'signed'` acceptance on McKendree's org, so it shows in the status view and McKendree is never shown a checkout checkbox.

### Layer 2: user terms

| Proposal | Holds? | Change |
|---|---|---|
| Riders, drivers and admins accept short terms + privacy policy in the app | ✅ | Add **parents** explicitly. They are the group with no terms today |
| | ⚠️ | Email sign-up already has a checkbox. Google/Apple use sign-in-wrap, and phone and SAML show nothing. **Use one post-sign-in acceptance screen for everyone missing the current version**, rather than separate wording on each sign-in path. This leaves SAML unchanged and works for old accounts |
| | ⚠️ | Drivers should see a short **location notice**: what is shared, with whom, only during a shift, and that coordinates are removed when they go offline. On top of the general terms |

**SSO users:** the acceptance screen appears after `/saml/exchange` has signed them in, so the IdP flow doesn't change. Schools that want SSO users to skip it can't, because the user terms are between Tebet LLC and the individual. The school's own acceptable-use policy may also apply. Keep the screen to one tap.

**App Store / Google Play:**
- Both stores require an accessible privacy policy, in the store listing and inside the app. Both allow requiring terms before use.
- Avoid anything that looks like forcing unrelated consent, and keep "Delete account" reachable even for a user who declines the terms (Apple 5.1.1(v)).
- **The reviewer demo accounts** (`docs/app-store-reviewer-notes.md`) must either be pre-accepted or be able to accept in one tap, so review isn't blocked.
- Update the Play **Data safety** form and the App Store **privacy labels** if anything collected changes. Nothing here adds collection beyond the acceptance record itself.

---

## 3. Verdict per group

**(a) Organization admins / the school: needed.**
- The admin binds the school, and the school is the data owner and the party that runs the vehicles. Without a school-level agreement:
  - the liability limits and the "school is responsible for transport safety" allocation bind nobody who matters;
  - FERPA's school-official route (§6.2) has no written terms to stand on.
- **Options compared:**
  - A link alone is weak.
  - A click-to-accept checkbox with an authority statement fits the self-serve trial and adds almost no friction: one tick on a form they already fill in.
  - A signed contract is the strongest, but slows sign-up. Keep it for the cases in §2.
- **Fit:** click-to-accept by default, with a signed copy when asked for.

**(b) Riders: recommended.**
- Riders don't pay and their role is low-risk, but the terms carry the GPS/ETA disclaimers, acceptable use (stop-request abuse, chat) and the privacy policy.
- Click-to-accept already exists for email sign-ups. Extend it with the post-sign-in screen.
- **Friction:** one tap, once per version.
- A link alone would be the weak fallback.

**(c) Drivers: needed.**
- Their precise location is tracked and shown to riders during a shift (`location/LocationContext.tsx:257-271`), and their display name is visible to riders (`publicUsers/{uid}`).
- Use click-to-accept terms plus the location notice before the first shift.
- Drivers are the school's employees or contractors, so the *school* is responsible for employment-side notice and consent, and the service agreement should say so.
- On iOS, background location runs during shifts. Android has no background permission (`app.config.ts:93`).

**(d) Parents and children in K-12 orgs: needed.**
- Parents see nothing today (§1.1), yet they supply children's names and grades, and pickup records carry those names.
- Children have no accounts and use no app, so Shuttler doesn't collect data *from* children directly. That is the core COPPA trigger, so COPPA is less central than it would be for a student app. The lawyer should still confirm it doesn't apply (§11).
- **FERPA is the bigger issue.** Child names, grades and pickup records held on the school's behalf are likely **education records**. Shuttler can hold them only as a "school official" under the school's direct control, which the DPA provides.
- Use click-to-accept in the phone sign-up flow, so the parent sees the terms before submitting the application, plus the post-sign-in screen for existing parents.

**(e) Anonymous public web map visitors: not needed.**
- No account is involved. The feed shows bus positions only (§4.3), and K-12 orgs can never be public (`backend/publicMap.ts:22`).
- A footer "Privacy" link is enough. Acceptance would only add friction to an embed or QR scan.
- The backend sees visitors' IP addresses for in-memory rate limiting, which the privacy policy should mention.

---

## 4. Data terms checked against the code

### 4.1 What is collected (and why)

| Data | Where | Purpose | Notes |
|---|---|---|---|
| Name, email, role, login times | `orgs/{orgId}/users/{uid}`; display name in `publicUsers/{uid}` | Accounts, approval, showing drivers' and riders' names | Riders see the driver's name |
| Phone (verified by Firebase SMS) | users doc | K-12 parent sign-in and approval; optional elsewhere | |
| Push token, notification preferences | users doc | Alerts | |
| **Driver live location** (lat/lng, online, break, occupancy, route) | `orgs/{orgId}/buses/{uid}` | Live tracking | Each write overwrites the last, so **no location history is stored**. Coordinates are removed when the driver goes offline (`LocationContext.tsx:274-290`) |
| Shift sessions, boarding counts | `driverSessions`, `boardingCounts` | Reports | |
| Stop requests (stop, rider email, child name and grade, timestamps) | `stopRequests` | Pickups, reports | |
| Pickup feedback | `feedback` | Service quality | |
| **Rider location** | **Not stored.** Used on the device, and sent to Google Routes or the **public OSRM demo server** (`src/utils/directions.ts:9-10`) for ETAs | ETA | See §4.2 |
| AI assistant messages (all roles, via `/ai/admin-chat`) | Sent to Anthropic. Only metadata logged (`aiUsageLogs`, `assistantUsage`) | Assistant | Admin digests also read admin name and email (`backend/ai.ts:441-442`) |
| Children (name, grade), parent relationship | `users/{parentUid}/children`, `approvalRequest` | K-12 pickups and approval | Likely FERPA education records |
| Org application (contact, org details) | `orgApplications/{orgId}` | Sales, approval | Not deleted with the org |
| Waitlist email, source, **IP** | `waitlist` (`samlServer.ts:559`) | Marketing waitlist | IP needs a stated purpose or removal |
| Crash reports | `crashes`, Sentry | Stability | `sendDefaultPii` not set |
| Admin audit log | `adminAuditLog` | Security | |

**Retention: nothing is implemented.** There is no TTL policy, purge job or schedule. Account deletion (`DELETE /account`, `samlServer.ts:1849-1913`) leaves `feedback`, `driverSessions`, `boardingCounts`, `assistantUsage` and memberships in other orgs. Since PR #79 (merged Dec 27), a parent's child profiles are deleted when they delete their account or an admin removes them. The DPA must not promise more than the code does, so either retention jobs ship with it (§10, phase 6) or the DPA describes deletion as on request, within N days, done by a process.

### 4.2 Service providers actually used

**Google (Firebase Auth, Firestore, FCM; Maps SDK, Routes API), Stripe, Sentry, Expo (push service, EAS), Apple (APNs, Sign in with Apple), Resend (email), Anthropic (AI assistant), Railway (backend hosting), Vercel (admin panel, web map).** Each school's own SAML identity provider is the school's own system.

**Not used:** Twilio, any analytics or advertising SDK. **No selling and no ads** is accurate today.

**One problem:** `router.project-osrm.org` is the OSRM project's free *demo* server, a third party with no contract and a usage policy that isn't meant for production, and it receives riders' locations. Either name it in the privacy policy or, better, drop it or self-host it before signing a DPA that lists subprocessors.

### 4.3 The public map

`GET /public/live/:slug` returns the following.

- **Org fields:** org name, logo, color, timezone, map area, stops and routes.
- **Bus fields:** an **opaque HMAC ID** (not the driver's uid), position, route, occupancy, break flag and update time.
- **When buses appear:** only while online and updated within the last 2 minutes.
- **When the map is on at all:**
  - the org must have opted in, be approved, listed and active;
  - the org must not be K-12 (`backend/publicMap.ts:83-96`, `:128-201`).
- **What is never returned:** driver names, rider data or location history.

The DPA should state that the school controls the switch and that the map shows live vehicle positions to anyone with the link.

### 4.4 Data terms checklist

What is collected and why (§4.1) · the school owns its data and Tebet LLC processes it on the school's instructions · no selling, no ads, no use for anything but providing Shuttler unless separately permitted (§5) · named providers and notice of changes · retention and deletion at the school's direction, plus export · security measures and breach notice (time limit for the lawyer) · FERPA school-official terms (direct control, use only for the school's purposes, no redisclosure) · the public map · AI assistant processing by Anthropic · what happens at termination.

---

## 5. Permissions to ask schools for separately

| Permission | Recommendation |
|---|---|
| Use combined, de-identified data to improve Shuttler | **Optional, ticked or unticked by the school, default off.** Under FERPA and most state student-privacy laws, de-identified use is often allowed but is better stated. Making it a separate choice keeps the DPA clean for K-12 |
| Publish usage results (case studies, figures) | **Optional, and asked per publication**, with the school approving the text. A standing permission is too broad for a school's comms office |
| Use the school's name and logo (website, customer lists) | **Optional, revocable**, default off |

**Where McKendree's name already appears:**
- **Shipped app UI:** placeholder text "e.g. McKendree University" in `screens/CreateOrgScreen.tsx:347` and `screens/AdminOrgSetupScreen.tsx:221`, and "e.g. mckendree.edu" at `AdminOrgSetupScreen.tsx:813`. Every prospective school, and App Review, sees these. Swap them for a generic example ("e.g. Riverside University") until McKendree grants name use.
- **Unused constant** with McKendree building names and coordinates: `src/constants/stops.ts:29-35` (`LOCATIONS`).
- **Internal:** `CLAUDE.md:11, 166-170`, code comments (`backend/report-trial-expiry.js:7`, `src/utils/busRoute.ts:92`, `backend/authPolicy.ts:146`, `scripts/test-gps.js:357`) and test fixtures in `__tests__/`. These are internal, but the repo would need cleaning if it's ever shared.
- **Store copy:** `docs/app-store-listing.md` doesn't name McKendree. No McKendree figures or statistics appear anywhere in the repo. shuttler.net could not be checked (§1.1).

---

## 6. Legal background (sources at the end)

### 6.1 Making click-to-accept hold up

US courts generally enforce online terms when the user had **reasonably conspicuous notice** and took an **action that unambiguously shows assent**. *Berman v. Freedom Financial Network* (9th Cir. 2022) is the standard reference. 2026 decisions refine it:

- *Hoover v. Cleo AI* (M.D. Pa. 2026): a "Continue" button next to a terms link was **not** enough when the screen didn't say continuing meant agreement.
- *Tejon v. Zeus Networks* (11th Cir. 2026): small gray terms text under large buttons was not conspicuous.
- *Dahdah v. Rocket Mortgage* (6th Cir. 2026): notice directly below the button, with a contrasting-color link, was adequate.

**For Shuttler:**
- An **unticked checkbox** whose text says what ticking means, placed next to the submit button, with visible links.
- No small gray text: today's sign-in-wrap line under the Google/Apple buttons (`AuthScreen.tsx:835`) is the weak pattern.
- Mobile layouts tested on small screens.
- **Records of what each version said**: version, hash, and archived text and screenshots.

### 6.2 Student privacy

- **FERPA:** a school can share education records with a vendor without parental consent under the **school-official exception**. That requires:
  - the vendor performs a service the school would otherwise do itself;
  - the vendor is under the school's **direct control** over how it uses and maintains the records, usually set out in a written contract;
  - the vendor uses the records only for the authorized purposes and doesn't redisclose them;
  - the school's annual FERPA notice covers it.

  That is the main reason the DPA matters for K-12 and for universities.
- **COPPA:** the FTC's amended rule took effect June 23, 2025, with compliance required by April 22, 2026. Among other things it requires a written security program, bars keeping children's data indefinitely and requires a retention policy. The FTC did *not* codify school authorization for ed tech and continues to apply its earlier guidance. Shuttler collects no data from children directly, but these rules are a good baseline for the children's names it holds.
- **State laws:** many states (for example California's SOPIPA and Illinois' SOPPA) put their own contract terms on K-12 vendors. Some publish standard DPAs. The lawyer should say which states matter first (§11).

---

## 7. What each document should cover

**Service agreement (school ↔ Tebet LLC)**
- Parties and authority to bind; the service; trial terms.
- Fees, billing through Stripe, auto-renewal, plan changes, taxes, late payment (`past_due` handling).
- **Service availability:** no guaranteed uptime unless Enterprise SLA.
- **Inaccurate GPS and ETAs:** depends on drivers' phones, networks and third-party maps.
- **Missed pickups:** Shuttler informs and does not dispatch or guarantee.
- **The school is responsible for vehicles, drivers, routes, training and passenger safety**, and for its drivers' notice and consent.
- Acceptable use by the school's users; suspension; support.
- Data ownership and privacy (by reference to the DPA); the public map switch.
- Intellectual property (Tebet LLC owns Shuttler; feedback license).
- Warranties and disclaimers; **liability limits** (cap, exclusions); **indemnity** in both directions, which public schools often can't give.
- Term and termination; data export and deletion on exit.
- Changes to terms; notices; **governing law and venue** (Wyoming or the school's state; public schools often require their own); dispute resolution; assignment; entire agreement and order of precedence with the DPA.

**DPA / student data addendum:** the checklist in §4.4, plus subprocessors, international transfers (none expected; check the providers' regions), audit and questionnaire cooperation, and FERPA school-official language.

**User terms (riders, drivers, parents, admins):**
- Short and plain-language.
- What Shuttler is and isn't (no safety guarantee, ETAs are estimates).
- The school runs the transport; acceptable use (stop requests, chat, no harassment or impersonation).
- Account and termination; the AI assistant's limits.
- Liability limits to the extent allowed; governing law; changes to terms.
- A link to the privacy policy.
- Possibly a minimum age, or school membership as the eligibility basis.

**Privacy policy:**
- Everything in §4.1–4.3, retention, and rights and requests (through the school for school data).
- Children and K-12, the public map, contact, and the effective date and version.

**Driver location notice:** 4–5 lines: shared only during a shift, visible to riders in the org (and on the public map if the school turned it on), last position only, removed when going offline.

**McKendree agreement:** §2, McKendree exception.

---

## 8. Admin-panel contract status view

**Super-admin panel (`admin/src`):** add an "Agreements" column to the org list (none / click-accepted / signed / needs re-acceptance), and an org detail card showing:
- the service agreement and DPA versions, method, signer and title, and date;
- the linked Stripe subscription and the signed PDF reference;
- the optional permissions (§5).

It also needs a **"Record signed agreement"** action, written to `adminAuditLog`.

**Org admins (Org Setup):** a read-only "Your agreement" card with the same facts and links to the accepted versions. Add an export of user acceptances for the org (CSV of uid, role, document, version and date), since schools may be asked for it.

---

## 9. Documentation trail design

**Collections** (top-level, so the records survive org and account deletion):

```
agreementVersions/{docType}_{version}   // written by deploy script / super admin
  docType: 'service_agreement' | 'dpa' | 'user_terms' | 'privacy_policy' | 'driver_location_notice'
  version: '2027-03-01'            // or semver
  url, contentHash (sha256 of the published text), publishedAt, material: boolean

agreementAcceptances/{autoId}           // append-only
  uid, orgId, role                 // role at time of acceptance
  scope: 'org' | 'user'
  docType, version, contentHash    // copied from agreementVersions at accept time
  acceptedAt                       // server timestamp
  method: 'checkbox' | 'post_signin_screen' | 'signed'
  appVersion, platform             // 'ios' | 'android' | 'web' (from the client; informational)
  // scope 'org' only:
  signerName, signerTitle, authorityAttested, applicationId,
  signedDocRef?, recordedByUid?    // for method 'signed'
  // linkage events are separate docs, e.g. { type:'stripe_link', acceptanceId, stripeSubscriptionId, at }
```

**Writes:**
- Only the backend writes, through `POST /agreements/accept`. It verifies the ID token, reads the current version and hash from `agreementVersions`, refuses stale versions, and sets the timestamp itself.
- Clients never write directly.
- The org-level acceptance on the application form is written by `POST /orgs/create` in the same batch as the org.

**Rules (append-only):**

```
match /agreementAcceptances/{id} {
  allow read: if signedIn() && (resource.data.uid == request.auth.uid || isAdmin(resource.data.orgId));
  allow create, update, delete: if false;   // backend (Admin SDK) only
}
match /agreementVersions/{id} { allow read: if true; allow write: if false; }
```

- The backend must only ever `create()` these docs, never `set`, `update` or `delete`. A comment and a unit test on the helper hold that line.
- **Protect the summary on the member doc:**
  - add `agreedToTermsAt` and a new server-written `acceptedVersions` map to the protected-field list at `firestore.rules:193-195`;
  - add rules tests.
- Today a member can rewrite `agreedToTermsAt` themselves.

**IP addresses: don't store them.** The uid comes from a verified token, and the server timestamp, version and hash already prove who accepted what, when. IP adds personal data with little evidentiary value. The one exception worth asking the lawyer about is the org-level acceptance on the unauthenticated application form, where IP plus email might help. If it is kept, set a short retention for it.

**Retention:** keep acceptance records for the life of the account or contract plus the applicable limitation period (lawyer question: it depends on the state and the claim). On account deletion, keep the acceptance docs with their minimal fields and delete everything else. The privacy policy must say so.

**Re-acceptance:**
- When a new version is published with `material: true`, the app shows the acceptance screen on next open, but never during an active shift or stop request: defer until the shift ends or the request completes.
- Allow a grace period (for example 30 days) before features are limited.
- Non-material versions just update the link and send notice.

---

## 10. Rollout plan and size

**Constraint: no lockouts and no broken shipped builds.**
- There is no force-update mechanism in the app, and builds up to 1.2.3 know nothing about acceptance.
- The backend must **not** start rejecting requests from users without a new acceptance. Gating lives only in new app versions and is soft at first.
- The live McKendree deployment keeps working throughout.

| Phase | What | Size |
|---|---|---|
| 0 | Breno's decisions (below); lawyer drafts the service agreement, DPA, user terms, privacy update, driver notice, McKendree agreement | Legal time |
| 1 | Backend + rules: `agreementVersions`, `agreementAcceptances`, `POST /agreements/accept`, protect `agreedToTermsAt`, stop stamping acceptance for users who saw no terms (`samlServer.ts:4500`), refuse email registration without `agreedToTerms` *only from new app versions*; unit + rules tests | S (1–2 days) |
| 2 | School layer: application form gets title, authority wording, service agreement + DPA links; checkout shows the existing acceptance and stamps Stripe subscription metadata; webhook writes the link record; super-admin "Record signed agreement" + status column | M (3–5 days) |
| 3 | User layer in the app (next release, e.g. 1.3.0): post-sign-in acceptance screen for anyone missing the current user terms (SSO, Google/Apple, phone parents, legacy accounts), deferred during shifts and active requests; driver location notice before first shift; terms in the parent phone flow; reviewer demo accounts pre-accepted | M (3–5 days + store review) |
| 4 | Web map footer Privacy link; replace the McKendree placeholders; resolve OSRM | XS–S (½–1 day) |
| 5 | Existing orgs: McKendree signs offline and is recorded in the panel; other existing orgs' owners accept at next admin sign-in with a 30-day grace, plus an email notice | S (1 day + outreach) |
| 6 | Make the DPA true in code: retention schedule (scheduled purge of old stop requests, feedback, sessions, waitlist IPs), complete account and org deletion, admin export of acceptances | M (3–5 days) |

**Total:** about 2–3 weeks of engineering. Phase 1 can ship before the documents are final, because it records whatever version is current.

---

## 11. Questions for a lawyer

1. Does a click-to-accept checkbox with a name, title and authority statement on the application form bind a **public** university or school district, or do public entities need a signed contract (procurement rules, board approval, signature authority)?
2. Governing law and venue: Wyoming (Tebet LLC) or the customer's state? What to do when a public school insists on its own state's law, or can't agree to indemnify or arbitrate?
3. Liability cap and disclaimers for a safety-adjacent service (missed pickups, inaccurate ETAs, minors waiting at stops). What is enforceable, and what insurance should Tebet LLC carry?
4. FERPA: does the DPA language make Shuttler a "school official" under direct control? Are child names and grades and pickup records education records? What breach-notice timeline should the DPA promise?
5. COPPA: with no child accounts and parents entering children's names, does COPPA apply at all? If so, is school authorization enough under the FTC's current guidance, or is verifiable parental consent needed?
6. Which state student-privacy laws apply first? Illinois SOPPA covers K-12 in McKendree's state (not universities); California SOPIPA; others where the first K-12 customers are. Should Shuttler adopt the SDPC National DPA for K-12?
7. **McKendree:** given Breno's employment, what does the conflict-of-interest disclosure need to say? Who should sign for McKendree? Does McKendree's employee IP or outside-activity policy give it any claim to Shuttler, and what release or confirmation should the agreement include?
8. Is the existing `agreedToTermsAt` timestamp (no version) worth anything for current users, or should everyone re-accept under the new terms?
9. Retention: how long to keep acceptance records after an account is deleted, and does keeping them conflict with deletion promises (Apple 5.1.1(v), state laws)?
10. Store IP addresses for the org-level acceptance or not? Does the waitlist need IP at all?
11. Driver location: what notice or consent do the *school's* employment obligations require (state employee-monitoring laws), and how should the agreement allocate them?
12. The AI assistant: what must the privacy policy and DPA say about sending users' messages to Anthropic? Should schools be able to turn it off?
13. The public map: any risk in showing live vehicle positions publicly for non-K-12 orgs, and what should the DPA and privacy policy say?

---

## Decisions for Breno

1. **Adopt the model with the three changes** in the summary (school acceptance at application; post-sign-in screen for all users; append-only records)?
2. **K-12 contracting:** require a signed contract or DPA for every K-12 district, or allow click-to-accept for small private schools?
3. **The three optional permissions** (§5): which to ask for, and the defaults?
4. **McKendree:** who signs for McKendree, and when? Is it OK to replace the "e.g. McKendree University" placeholders now?
5. **OSRM demo server:** drop it (Google only), self-host it, or name it in the privacy policy?
6. **Re-acceptance grace period** for existing users and orgs (30 days suggested).
7. **Engage a lawyer** for phase 0, and whether to ship phase 1 (recording only) before the documents are final.

---

## Sources

- Berman v. Freedom Financial Network, No. 20-16900 (9th Cir. 2022): <https://law.justia.com/cases/federal/appellate-courts/ca9/20-16900/20-16900-2022-04-05.html>
- Proskauer, "Online contract formation turns on design and context: lessons from recent circuit court decisions" (July 2026): <https://newmedialaw.proskauer.com/2026/07/23/online-contract-formation-turns-on-design-and-context-lessons-from-recent-circuit-court-decisions/>
- Federal Register, Children's Online Privacy Protection Rule (Apr 22, 2025): <https://www.federalregister.gov/documents/2025/04/22/2025-05904/childrens-online-privacy-protection-rule>
- Loeb & Loeb, "Children's online privacy in 2025: the amended COPPA rule": <https://www.loeb.com/en/insights/publications/2025/05/childrens-online-privacy-in-2025-the-amended-coppa-rule>
- Future of Privacy Forum, "Who exactly IS a 'school official' anyway?": <https://fpf.org/2016/01/19/who-exactly-is-a-school-official-anyway/>
- U.S. Department of Education, "Protecting Student Privacy While Using Online Educational Services": <https://studentprivacy.ed.gov/resources/protecting-student-privacy-while-using-online-educational-services-requirements-and-best>
