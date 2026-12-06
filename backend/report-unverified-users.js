// backend/report-unverified-users.js
//
// Read-only pre-deploy check for email-verification enforcement. For every org,
// counts the members who have an email/password login whose address isn't
// verified. Once the emailVerifiedIfPassword firestore.rules deploy (and
// REQUIRE_VERIFIED_EMAIL=true is set on the backend), those members see no org
// data when they sign in with their password until they verify:
//   - on an app build with the widened verify gate, they get the
//     "Verify your email" screen and can resend the link;
//   - on an OLDER build, in an org whose authMethod isn't 'email', they get an
//     empty map with no explanation.
// So look at this list first — admins and drivers above all (they're listed by
// email so you can contact them) — and deploy the rules once it's near zero or
// most users are on the new build.
//
// Run from the backend/ directory:
//   node report-unverified-users.js
//
// Writes nothing.

const admin = require('firebase-admin');
const path = require('path');

const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH
  || path.join(__dirname, '../serviceAccount.json');

admin.initializeApp({
  credential: admin.credential.cert(require(serviceAccountPath)),
});

// getUsers() accepts at most 100 identifiers per call.
async function authRecords(uids) {
  const byUid = new Map();
  for (let i = 0; i < uids.length; i += 100) {
    const { users } = await admin.auth().getUsers(uids.slice(i, i + 100).map((uid) => ({ uid })));
    for (const u of users) byUid.set(u.uid, u);
  }
  return byUid;
}

function hasPasswordLogin(user) {
  return user.providerData.some((p) => p.providerId === 'password');
}

async function main() {
  const orgs = await admin.firestore().collection('orgs').get();
  let total = 0;
  let totalStaff = 0;

  for (const orgDoc of orgs.docs) {
    const org = orgDoc.data();
    const members = await orgDoc.ref.collection('users').get();
    const records = await authRecords(members.docs.map((d) => d.id));

    const unverified = members.docs.filter((d) => {
      const user = records.get(d.id);
      return user && hasPasswordLogin(user) && !user.emailVerified;
    });
    if (unverified.length === 0) continue;

    const byRole = {};
    const staff = [];
    for (const d of unverified) {
      const role = d.data().role ?? 'student';
      byRole[role] = (byRole[role] ?? 0) + 1;
      if (role === 'admin' || role === 'driver') {
        staff.push(`${role}: ${records.get(d.id).email ?? d.data().email ?? d.id}`);
      }
    }
    total += unverified.length;
    totalStaff += staff.length;

    const roles = Object.entries(byRole).map(([r, n]) => `${n} ${r}`).join(', ');
    console.log(`${org.name ?? orgDoc.id} (${org.slug ?? orgDoc.id}) · authMethod=${org.authMethod ?? 'email'} `
      + `· ${members.size} members · ${unverified.length} unverified password login(s): ${roles}`);
    for (const line of staff) console.log(`    ${line}`);
  }

  console.log(`\n${total} member(s) across ${orgs.size} org(s) would need to verify their email `
    + `(${totalStaff} of them admins or drivers).`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
