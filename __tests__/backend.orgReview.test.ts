// __tests__/backend.orgReview.test.ts
// Tests for which orgs POST /super-admin/orgs/:orgId/reinstate may bring back.
import { reinstateRejection } from '../backend/orgReview';

describe('reinstateRejection', () => {
  it('allows a suspended org', () => {
    expect(reinstateRejection({ approved: false, reviewStatus: 'suspended' })).toBeNull();
  });

  it('sends a pending application to the approve flow', () => {
    expect(reinstateRejection({ approved: false, reviewStatus: 'pending' })).toMatch(/Applications tab/);
  });

  it('refuses a rejected application', () => {
    expect(reinstateRejection({ approved: false, reviewStatus: 'rejected' })).not.toBeNull();
  });

  it('refuses an org with no review status', () => {
    expect(reinstateRejection({ approved: false })).not.toBeNull();
  });

  it('refuses an org that is already active', () => {
    expect(reinstateRejection({ approved: true, reviewStatus: 'approved' })).toMatch(/already active/);
  });

  it('refuses a missing org', () => {
    expect(reinstateRejection(undefined)).toBe('Org not found');
  });
});
