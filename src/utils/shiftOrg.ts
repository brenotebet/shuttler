// src/utils/shiftOrg.ts
// A driver's shift belongs to the org it started in. The selected org can
// change under a live shift ("Switch Organization", the org or the account
// being deleted), and the shift must then end in the org it started in, not
// the newly selected one (or none).

/**
 * Whether the selected org has moved away from the org a live shift started
 * in. False when no shift org is recorded (no shift running).
 */
export function shiftLeftItsOrg(
  shiftOrgId: string | null | undefined,
  currentOrgId: string | null | undefined,
): boolean {
  if (!shiftOrgId) return false;
  return currentOrgId !== shiftOrgId;
}
