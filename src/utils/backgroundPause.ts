// src/utils/backgroundPause.ts
// Pauses a live feed while the app sits in the background, and resumes it
// when the app comes back.
//
// The rider map listens to every bus doc in the org, and each driver write
// (about one every 4 s per moving bus) is a billed read plus a map re-render.
// iOS suspends a backgrounded app within seconds, so its listener goes quiet
// on its own. Android keeps a backgrounded app's JS and network running until
// the OS freezes or kills the process, so a rider who switched to another app
// kept paying for, and re-rendering, every bus update they couldn't see.
//
// The pause waits BACKGROUND_PAUSE_DELAY_MS so a quick app switch (reply to a
// message, come back) doesn't tear the listener down and re-read every bus
// doc. 'inactive' (iOS Control Center, notification shade, app switcher) is
// left alone: the app is still on screen or about to be.

/** How long the app must stay in the background before the feed is paused. */
export const BACKGROUND_PAUSE_DELAY_MS = 30_000;

export type BackgroundPauser = {
  /** Pass every AppState change ('active', 'background', 'inactive', …). */
  onAppStateChange: (state: string) => void;
  /** Whether the feed is currently paused. */
  isPaused: () => boolean;
  /** Cancels a pending pause. Doesn't call resume. */
  dispose: () => void;
};

export function createBackgroundPauser(deps: {
  pause: () => void;
  resume: () => void;
  delayMs?: number;
}): BackgroundPauser {
  const delayMs = deps.delayMs ?? BACKGROUND_PAUSE_DELAY_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let paused = false;

  const cancelPending = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const onAppStateChange = (state: string) => {
    if (state === 'background') {
      if (paused || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        paused = true;
        deps.pause();
      }, delayMs);
      return;
    }
    if (state === 'active') {
      cancelPending();
      if (!paused) return;
      paused = false;
      deps.resume();
    }
  };

  return {
    onAppStateChange,
    isPaused: () => paused,
    dispose: cancelPending,
  };
}
