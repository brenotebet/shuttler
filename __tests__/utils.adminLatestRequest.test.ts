import { createRequestTracker } from '../admin/src/latestRequest';

describe('createRequestTracker', () => {
  it('treats a lone request as the newest', () => {
    const tracker = createRequestTracker();
    const isLatest = tracker.start();
    expect(isLatest()).toBe(true);
  });

  it('drops an older request once a newer one starts', () => {
    const tracker = createRequestTracker();
    const thirtyDays = tracker.start();
    const yesterday = tracker.start();
    expect(thirtyDays()).toBe(false);
    expect(yesterday()).toBe(true);
  });

  it('applies only the newest response when answers arrive out of order', async () => {
    const tracker = createRequestTracker();
    let shown: string | null = null;
    const load = async (label: string, delayMs: number) => {
      const isLatest = tracker.start();
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (isLatest()) shown = label;
    };
    // The slow 30-day report was asked for first but answers last.
    await Promise.all([load('last 30 days', 30), load('yesterday', 5)]);
    expect(shown).toBe('yesterday');
  });

  it('keeps separate trackers independent', () => {
    const report = createRequestTracker();
    const members = createRequestTracker();
    const reportRequest = report.start();
    members.start();
    expect(reportRequest()).toBe(true);
  });
});
