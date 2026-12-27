// backend/expoPush.ts
// Builds the message batches sent to the Expo Push API and summarises its
// push tickets. Pure (no I/O) so it can be unit-tested; samlServer.ts does
// the fetch.

/** Expo accepts at most 100 messages per request. */
export const EXPO_PUSH_BATCH_SIZE = 100;

export type ExpoPushOptions = {
  /** Custom sound file (iOS). On Android the channel sets the sound. */
  sound?: string;
  /** Android notification channel. Builds without it use the default channel. */
  channelId?: string;
};

export type ExpoPushMessage = {
  to: string;
  title: string;
  body: string;
  sound: string;
  // Every Shuttler push is a visible, time-sensitive alert (a stop request,
  // "bus arriving", an approval, a service alert). Expo's default priority is
  // "normal" on Android, which FCM may hold back while the phone dozes;
  // "high" delivers it right away. iOS already defaults to high.
  priority: 'high';
  channelId?: string;
  data?: Record<string, string>;
};

/** Drops anything that isn't an Expo push token and splits the rest into
 *  batches of at most EXPO_PUSH_BATCH_SIZE messages. */
export function buildExpoPushBatches(
  tokens: string[],
  title: string,
  body: string,
  data?: Record<string, string>,
  opts: ExpoPushOptions = {},
): ExpoPushMessage[][] {
  const valid = tokens.filter((t) => t && t.startsWith('ExponentPushToken['));
  const batches: ExpoPushMessage[][] = [];
  for (let i = 0; i < valid.length; i += EXPO_PUSH_BATCH_SIZE) {
    batches.push(valid.slice(i, i + EXPO_PUSH_BATCH_SIZE).map((to) => ({
      to,
      title,
      body,
      sound: opts.sound ?? 'default',
      priority: 'high',
      ...(opts.channelId ? { channelId: opts.channelId } : {}),
      ...(data ? { data } : {}),
    })));
  }
  return batches;
}

/** Counts error tickets in an Expo Push API response by error code (e.g.
 *  { DeviceNotRegistered: 2 }). Codes only, never tokens, so the result is
 *  safe to log. */
export function countTicketErrors(response: unknown): Record<string, number> {
  const tickets = (response as { data?: unknown } | null)?.data;
  const counts: Record<string, number> = {};
  if (!Array.isArray(tickets)) return counts;
  for (const ticket of tickets) {
    if (ticket?.status !== 'error') continue;
    const code = typeof ticket?.details?.error === 'string' ? ticket.details.error : 'Unknown';
    counts[code] = (counts[code] ?? 0) + 1;
  }
  return counts;
}
