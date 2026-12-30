// __tests__/backend.expoPush.test.ts
import { buildExpoPushBatches, countTicketErrors, expoPushHeaders, EXPO_PUSH_BATCH_SIZE } from '../backend/expoPush';

const token = (n: number) => `ExponentPushToken[${n}]`;

describe('buildExpoPushBatches', () => {
  it('sends every message at high priority so Android delivers it during Doze', () => {
    const [batch] = buildExpoPushBatches([token(1)], 'New Stop Request', 'A student is requesting a pickup.');
    expect(batch[0].priority).toBe('high');
  });

  it('keeps the sound, channel and data the caller passed', () => {
    const [batch] = buildExpoPushBatches(
      [token(1)], 't', 'b', { type: 'stop_request' },
      { sound: 'stop_request.wav', channelId: 'stop-requests' },
    );
    expect(batch[0]).toEqual({
      to: token(1),
      title: 't',
      body: 'b',
      sound: 'stop_request.wav',
      priority: 'high',
      channelId: 'stop-requests',
      data: { type: 'stop_request' },
    });
  });

  it('uses the default sound and leaves out channelId and data when not given', () => {
    const [batch] = buildExpoPushBatches([token(1)], 't', 'b');
    expect(batch[0].sound).toBe('default');
    expect(batch[0]).not.toHaveProperty('channelId');
    expect(batch[0]).not.toHaveProperty('data');
  });

  it('drops empty and non-Expo tokens, and returns no batches when none are left', () => {
    expect(buildExpoPushBatches(['', 'fcm-raw-token'], 't', 'b')).toEqual([]);
    const [batch] = buildExpoPushBatches(['', token(1), 'junk'], 't', 'b');
    expect(batch.map((m) => m.to)).toEqual([token(1)]);
  });

  it('splits into batches of at most 100 messages', () => {
    const tokens = Array.from({ length: EXPO_PUSH_BATCH_SIZE * 2 + 5 }, (_, i) => token(i));
    const batches = buildExpoPushBatches(tokens, 't', 'b');
    expect(batches.map((b) => b.length)).toEqual([100, 100, 5]);
  });
});

describe('countTicketErrors', () => {
  it('counts error tickets by code and ignores ok tickets', () => {
    expect(countTicketErrors({
      data: [
        { status: 'ok', id: 'a' },
        { status: 'error', message: 'x', details: { error: 'DeviceNotRegistered', expoPushToken: token(1) } },
        { status: 'error', message: 'y', details: { error: 'DeviceNotRegistered' } },
        { status: 'error', message: 'z' },
      ],
    })).toEqual({ DeviceNotRegistered: 2, Unknown: 1 });
  });

  it('returns no errors for a malformed or empty response', () => {
    expect(countTicketErrors(null)).toEqual({});
    expect(countTicketErrors({})).toEqual({});
    expect(countTicketErrors({ data: 'nope' })).toEqual({});
  });
});

describe('expoPushHeaders', () => {
  it('sends the Expo access token when one is set', () => {
    expect(expoPushHeaders('secret-token')).toEqual({
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Accept-Encoding': 'gzip, deflate',
      'Authorization': 'Bearer secret-token',
    });
  });

  it('sends no Authorization header without a token', () => {
    expect(expoPushHeaders(null)).not.toHaveProperty('Authorization');
    expect(expoPushHeaders(undefined)).not.toHaveProperty('Authorization');
    expect(expoPushHeaders('')).not.toHaveProperty('Authorization');
  });
});
