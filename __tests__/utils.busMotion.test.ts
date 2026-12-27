import {
  nextHeading,
  glideDurationMs,
  shortestAngleDelta,
  continuousRotation,
  DEFAULT_GLIDE_MS,
  shouldJumpToPosition,
  shouldWriteBusPosition,
  shouldSendHeartbeat,
  HEARTBEAT_INTERVAL_MS,
  WRITE_MIN_INTERVAL_MS,
  polledGlideDurationMs,
  POLL_GLIDE_SLACK_MS,
  drawnHeading,
  HEADING_DRAW_STEP_DEG,
} from '../src/utils/busMotion';

const origin = { latitude: 38.6, longitude: -89.8 };
// ~111 m north / east of origin
const north = { latitude: 38.601, longitude: -89.8 };
const east = { latitude: 38.6, longitude: -89.79885 };
// ~3 m away — GPS jitter
const jitter = { latitude: 38.60002, longitude: -89.80002 };

describe('shortestAngleDelta', () => {
  it('takes the short way round', () => {
    expect(shortestAngleDelta(350, 10)).toBe(20);
    expect(shortestAngleDelta(10, 350)).toBe(-20);
    expect(shortestAngleDelta(0, 180)).toBe(180);
  });
});

describe('continuousRotation', () => {
  it('starts at the heading', () => {
    expect(continuousRotation(null, 270)).toBe(270);
  });

  it('turns the short way across north instead of spinning back', () => {
    expect(continuousRotation(350, 10)).toBe(370);
    expect(continuousRotation(10, 350)).toBe(-10);
  });

  it('keeps turning the short way after laps', () => {
    // Two laps clockwise: 720 + 350, then on past north.
    expect(continuousRotation(1070, 15)).toBe(1095);
    expect(continuousRotation(-370, 340)).toBe(-380);
  });

  it('does not move when the heading is unchanged', () => {
    expect(continuousRotation(370, 10)).toBe(370);
  });
});

describe('nextHeading', () => {
  it('keeps the old heading when the bus is parked or jittering', () => {
    expect(nextHeading(135, origin, jitter)).toBe(135);
    expect(nextHeading(135, origin, origin)).toBe(135);
  });

  it('does not invent a heading when there is no previous position', () => {
    expect(nextHeading(null, null, origin)).toBeNull();
    expect(nextHeading(90, null, origin)).toBe(90);
  });

  it('points along the movement on the first real move', () => {
    expect(nextHeading(null, origin, north)!).toBeCloseTo(0, 0);
    expect(nextHeading(null, origin, east)!).toBeCloseTo(90, 0);
  });

  it('turns part of the way toward a new direction', () => {
    const h = nextHeading(0, origin, east)!;
    expect(h).toBeGreaterThan(40);
    expect(h).toBeLessThan(90);
  });

  it('turns the short way across north', () => {
    // From 350° toward ~10°: should end up near 2°, not swing through 180°.
    const nearlyNorthEast = { latitude: 38.601, longitude: -89.79977 };
    const h = nextHeading(350, origin, nearlyNorthEast)!;
    expect(h < 20 || h > 340).toBe(true);
  });
});

describe('drawnHeading', () => {
  it('rounds to the draw step', () => {
    expect(HEADING_DRAW_STEP_DEG).toBe(5);
    expect(drawnHeading(0)).toBe(0);
    expect(drawnHeading(91.2)).toBe(90);
    expect(drawnHeading(92.6)).toBe(95);
  });

  it('keeps a small eased turn on the same step, so the marker is not redrawn', () => {
    expect(drawnHeading(88.4)).toBe(drawnHeading(90.9));
  });

  it('wraps around north into 0–360', () => {
    expect(drawnHeading(358.9)).toBe(0);
    expect(drawnHeading(1.4)).toBe(0);
    expect(drawnHeading(-3)).toBe(355);
    expect(drawnHeading(360)).toBe(0);
  });

  it('never strays more than half a step from the real heading', () => {
    for (let h = 0; h < 360; h += 0.7) {
      const delta = Math.abs(shortestAngleDelta(h, drawnHeading(h)));
      expect(delta).toBeLessThanOrEqual(HEADING_DRAW_STEP_DEG / 2 + 1e-9);
    }
  });
});

describe('glideDurationMs', () => {
  it('matches the gap between updates', () => {
    expect(glideDurationMs(1000, 5000)).toBe(4000);
  });

  it('clamps very short and very long gaps', () => {
    expect(glideDurationMs(1000, 1100)).toBe(800);
    expect(glideDurationMs(1000, 60_000)).toBe(6000);
  });

  it('falls back to the default when there is no usable previous update', () => {
    expect(glideDurationMs(null, 5000)).toBe(DEFAULT_GLIDE_MS);
    expect(glideDurationMs(5000, 5000)).toBe(DEFAULT_GLIDE_MS);
  });
});

describe('polledGlideDurationMs', () => {
  const POLL_MS = 5000;

  it('glides at least one poll plus the request, so the bus never sits still between polls', () => {
    // Driver writes 4 s apart, page polls every 5 s.
    expect(polledGlideDurationMs(1000, 5000, POLL_MS)).toBe(POLL_MS + POLL_GLIDE_SLACK_MS);
    expect(polledGlideDurationMs(null, 5000, POLL_MS)).toBe(POLL_MS + POLL_GLIDE_SLACK_MS);
  });

  it('keeps the longer write gap when a poll skipped a write', () => {
    // Two writes 4 s apart landed in one poll: the received gap is 8 s (clamped to 6 s).
    expect(polledGlideDurationMs(1000, 9000, POLL_MS)).toBe(glideDurationMs(1000, 9000));
    expect(glideDurationMs(1000, 9000)).toBeGreaterThan(POLL_MS + POLL_GLIDE_SLACK_MS);
  });
});

describe('shouldJumpToPosition', () => {
  const t0 = 1_700_000_000_000;
  // ~111 m apart
  const far = north;

  it('glides between regular updates, however far the bus went', () => {
    expect(shouldJumpToPosition(t0, t0 + 4_000, origin, far)).toBe(false);
  });

  it('jumps when catching up after a long gap', () => {
    expect(shouldJumpToPosition(t0, t0 + 5 * 60_000, origin, far)).toBe(true);
  });

  it('still glides after a long gap when the bus barely moved (pulling away after parking)', () => {
    expect(shouldJumpToPosition(t0, t0 + 5 * 60_000, origin, jitter)).toBe(false);
  });

  it('never jumps on the first fix', () => {
    expect(shouldJumpToPosition(null, t0, null, far)).toBe(false);
  });
});

describe('shouldWriteBusPosition', () => {
  const t0 = 1_700_000_000_000;

  it('holds the interval', () => {
    expect(shouldWriteBusPosition(t0 + 1_000, t0)).toBe(false);
    expect(shouldWriteBusPosition(t0 + WRITE_MIN_INTERVAL_MS - 1, t0)).toBe(false);
    expect(shouldWriteBusPosition(t0 + WRITE_MIN_INTERVAL_MS, t0)).toBe(true);
  });

  it('allows the first write of a shift', () => {
    expect(shouldWriteBusPosition(t0, 0)).toBe(true);
  });

  it('writes a bus at driving speed once per interval, not once per GPS fix', () => {
    // GPS fixes once a second for a minute; at ~11 m/s each fix is ~11 m from
    // the last, which used to bypass the interval and write every fix.
    let lastWrite = 0;
    let writes = 0;
    for (let s = 0; s < 60; s++) {
      const now = t0 + s * 1_000;
      if (shouldWriteBusPosition(now, lastWrite)) {
        lastWrite = now;
        writes++;
      }
    }
    expect(writes).toBe(15);
  });
});

describe('shouldSendHeartbeat', () => {
  const t0 = 1_700_000_000_000;

  it('re-sends a parked bus only once per heartbeat interval', () => {
    expect(shouldSendHeartbeat(t0 + HEARTBEAT_INTERVAL_MS - 1, t0, false)).toBe(false);
    expect(shouldSendHeartbeat(t0 + HEARTBEAT_INTERVAL_MS, t0, false)).toBe(true);
  });

  // The bus stopped: no later fix is coming to replace the held-back one.
  it('sends a held-back fix as soon as the write interval allows', () => {
    expect(shouldSendHeartbeat(t0 + WRITE_MIN_INTERVAL_MS - 1, t0, true)).toBe(false);
    expect(shouldSendHeartbeat(t0 + WRITE_MIN_INTERVAL_MS, t0, true)).toBe(true);
  });
});
