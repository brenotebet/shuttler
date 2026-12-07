// backend/orgReview.ts
// Where an org is in its review lifecycle, for the super-admin panel. Kept
// free of Firebase imports so it can be unit-tested directly.
//
//   pending ──approve──▶ approved ──suspend──▶ suspended
//      │                    ▲                      │
//      └──reject──▶ rejected └──────reinstate──────┘

/**
 * Why an org can't be reinstated, or null if it can. Reinstating only undoes
 * a suspension. A pending or rejected org has to go through the application
 * approve flow instead, which provisions the founder's admin login, sets
 * ownerUid, starts the trial and closes out the application. Flipping
 * `approved` on one of those would list it publicly and open
 * self-registration with no admin to run it.
 */
export function reinstateRejection(
  org: { approved?: unknown; reviewStatus?: unknown } | undefined,
): string | null {
  if (!org) return 'Org not found';
  if (org.approved === true) return 'This organization is already active.';
  if (org.reviewStatus === 'suspended') return null;
  if (org.reviewStatus === 'pending') {
    return 'This organization is still pending review. Approve or reject it from the Applications tab.';
  }
  return 'Only a suspended organization can be reinstated.';
}
