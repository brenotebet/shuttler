# Shuttler — Claude Code Context File

> Place this file at the root of your Shuttler repo. Claude Code reads it automatically at the start of every session.

---

## Project Overview

**Shuttler** (shuttler.net) is a subscription-based SaaS shuttle tracking and stop-request platform targeting universities, airports, and K-12 transportation.

- **First live deployment:** McKendree University (full campus launch planned April 2026)
- **Business entity:** Tebet LLC (Wyoming)
- **Billing:** Stripe

---

## Tech Stack

| Layer | Technology |
|---|---|
| Admin panel (web) | React 18 + Vite + Tailwind (`admin/`) |
| Public live map (web) | React 18 + Vite + Google Maps (`web-map/`), served at live.shuttler.net |
| Mobile | Expo SDK 54 / React Native 0.81, TypeScript (repo root) |
| Backend | Node.js / Express, TypeScript (`backend/samlServer.ts`) |
| Tracking | Driver phone GPS (`expo-location`) written to Firestore; riders listen with `onSnapshot` |
| Payments | Stripe |
| Auth | Firebase Auth (email/password, Google, Apple) + SAML SSO through the backend (custom tokens) |
| Hosting | Backend: Railway · Admin panel + public live map: Vercel · Mobile: EAS Build/Submit |
| Database | Firebase Firestore (`firestore.rules`, `firestore.indexes.json`) |
| Errors | Sentry (`@sentry/react-native`, `@sentry/node`) |

---

## Repository Structure

The mobile app lives at the repo root (there is no `mobile/`, `frontend/` or `shared/` folder).

```
shuttler/
├── App.tsx, index.ts      # Mobile app entry
├── screens/               # Mobile screens (MapScreen, DriverScreen, AuthScreen…)
├── components/            # Shared mobile UI components
├── navigation/, tabs/     # Stack + tab navigators
├── location/              # LocationContext: driver GPS → Firestore writes
├── drivercontext/         # DriverContext
├── firebase/              # Firebase client config
├── src/                   # auth/, hooks/, org/, utils/ (pure, unit-tested), constants/…
├── admin/                 # Admin panel (Vite + React), deployed to Vercel
├── web-map/               # Public live map (Vite + React), live.shuttler.net; reads GET /public/live/:slug
├── backend/               # Express API (samlServer.ts + pure helper modules, one-off admin scripts)
├── scripts/               # Admin scripts (demo org, seeding, bus simulator, Firestore reset)
├── __tests__/             # Jest tests (utils.*, backend.*, rules.*)
├── firestore.rules        # Firestore security rules
├── ios/                   # Native iOS project
└── CLAUDE.md              # This file
```

---

## Key Workflows & Conventions

### General
- Prefer **clear, readable code** over clever one-liners
- All new features should have corresponding tests before merging
- Use descriptive commit messages (imperative tense: "Add stop-request endpoint", not "added stop request")

### Frontend (React)
- Component files use **PascalCase** (e.g. `ShuttleMap.jsx`)
- Hooks use **camelCase** prefixed with `use` (e.g. `useShuttlePosition`)
- iOS Safari compatibility is a known constraint — always test nav behavior on Safari
  - Known fix: dynamic JS padding applied to nav to prevent overlap (already implemented)

### Backend (Node/Express)
- All routes and global middleware live in `backend/samlServer.ts`; testable logic is pulled out into pure modules next to it (e.g. `authPolicy.ts`, `billingPolicy.ts`, `joinCode.ts`) with tests in `__tests__/backend.*.test.ts`
- Environment variables loaded via `.env` — never hardcode secrets

### Stripe
- All billing logic lives in the backend — never expose Stripe secret key to client
- Webhook handling should verify signatures before processing events

### GPS / Real-time Tracking
- No WebSocket server: the driver app (`location/LocationContext.tsx`) watches GPS with `expo-location` and writes its position to `orgs/{orgId}/buses/{uid}` in Firestore; rider apps subscribe with `onSnapshot`
- Writes are rate-limited by `shouldWriteBusPosition` in `src/utils/busMotion.ts`: at most one every `WRITE_MIN_INTERVAL_MS` (4 s), however far the bus moved. While the bus is parked, `LocationContext` sends a heartbeat (`HEARTBEAT_INTERVAL_MS`, 15 s), and when it stops it also sends the last fix the interval held back. Rider-side markers glide between updates (same file). Every write is a billed Firestore write plus one read per listening rider, so watch write frequency

---

## Known Issues & Gotchas

- **iOS Safari nav overlap** — Fixed via JS dynamic padding. Do not revert to CSS-only solution.
- **web-map shares `src/utils/busMotion.ts`** (via the `@shared` alias). Vercel installs only `web-map/`'s packages, so keep that file free of Expo/React Native imports, and keep `web-map/vite.config.ts` passing compiler options to esbuild directly (otherwise Vite finds the mobile `tsconfig.json` and fails on `expo/tsconfig.base`)
- (Add other known bugs or quirks here as they come up)

---

## Testing

- Jest + ts-jest. `npm test` runs `__tests__/utils.*` and `__tests__/backend.*` (pure logic, no Expo/RN setup)
- Firestore rules tests (`__tests__/rules.*`) need the Firestore emulator (Java 21+ for firebase-tools 14): `npm run test:rules`. They are not part of `npm test`
- CI (`.github/workflows/ci.yml`) on PRs and pushes to main: mobile typecheck (`npx tsc --noEmit`), backend typecheck + build, `npm test`, and a separate "Firestore rules tests" job (`npm run test:rules`). The admin panel and `web-map/` are typechecked and built by Vercel's preview deploys
- Before committing, always run the test suite and fix failures

---

## Environment Setup

```bash
# Install dependencies (root = mobile app + tests)
npm install --legacy-peer-deps
npm install --prefix backend
npm install --prefix admin
npm install --prefix web-map

# Start backend
cd backend && npm run dev        # or from the root: npm run backend

# Start admin panel
cd admin && npm run dev

# Start public live map
cd web-map && npm run dev

# Start mobile (Expo)
npx expo start

# Simulate moving buses (needs serviceAccount.json at the root; writes each bus once a second at SPEED=1)
ORG_ID=<orgId> npm run simulate
```

---

## Deployment

- **Admin panel:** Vercel builds `admin/` (`tsc && vite build`); preview deploys on PRs
- **Public live map:** Vercel builds `web-map/` (`tsc && vite build`) for live.shuttler.net. Off per org until a super admin turns it on; K-12 orgs can never be turned on. The backend serves it from `GET /public/live/:slug`; set `PUBLIC_MAP_ID_SECRET` on Railway so the opaque public bus IDs stay stable across restarts
- **Backend:** Railway deploys automatically on every push to `main` (`shuttler-production.up.railway.app`), so a backend merge is a production deploy
- **Firestore rules:** not deployed by CI. Run `firebase deploy --only firestore:rules` by hand after merging a rules change
- **Mobile:** EAS: `npm run deploy:ios` / `npm run deploy:android` (production profile, auto-submit). See `docs/android-release.md`

---

## Claude Code Preferences

- **Environment:** VS Code extension — use inline diffs and keep suggestions scoped to the highlighted file/block unless the task explicitly spans multiple files
- When making changes across multiple files, **show a plan first** before editing
- Prefer **minimal diffs** — change only what's necessary, never refactor unrelated code in the same pass
- When in doubt about a design decision, **ask before implementing**
- For Stripe or GPS logic, always flag security/privacy implications before proceeding

### Debugging
- When given an error or unexpected behavior, trace it through all layers (React → Express → DB) before suggesting a fix
- Always explain the **root cause**, not just the symptom fix
- Check for regressions in related components when fixing bugs

### Performance
- Flag any N+1 queries, unnecessary re-renders, or blocking operations
- For GPS/real-time features, prefer event-driven patterns over polling where possible
- For React: watch for unnecessary `useEffect` dependencies and missing memoization (`useMemo`, `useCallback`) in high-frequency update components (e.g. live map)

### Code Consistency
- Match the naming conventions, file structure, and patterns already in the codebase — don't introduce new patterns without flagging it
- Prefer explicit over implicit — clear variable names, typed props, documented functions
- If you notice inconsistency in existing code, call it out but don't fix it unless asked

---

## Context: McKendree Deployment

- McKendree University is the first live customer
- Full campus launch is planned for **April 2026**
- Treat McKendree-specific configs as production — no breaking changes without a migration path

---

## Owner

**Breno** — Full-stack developer, bilingual (English/Portuguese)
Contact: (add your preferred contact or leave blank)
