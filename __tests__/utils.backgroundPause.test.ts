import { BACKGROUND_PAUSE_DELAY_MS, createBackgroundPauser } from '../src/utils/backgroundPause';

describe('createBackgroundPauser', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const setup = () => {
    const pause = jest.fn();
    const resume = jest.fn();
    const pauser = createBackgroundPauser({ pause, resume });
    return { pause, resume, pauser };
  };

  it('pauses after the app has been in the background for the delay', () => {
    const { pause, resume, pauser } = setup();
    pauser.onAppStateChange('background');
    jest.advanceTimersByTime(BACKGROUND_PAUSE_DELAY_MS - 1);
    expect(pause).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(pauser.isPaused()).toBe(true);
    expect(resume).not.toHaveBeenCalled();
  });

  it('resumes once when the app comes back after pausing', () => {
    const { pause, resume, pauser } = setup();
    pauser.onAppStateChange('background');
    jest.advanceTimersByTime(BACKGROUND_PAUSE_DELAY_MS);
    pauser.onAppStateChange('active');
    pauser.onAppStateChange('active');
    expect(resume).toHaveBeenCalledTimes(1);
    expect(pauser.isPaused()).toBe(false);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a quick app switch', () => {
    const { pause, resume, pauser } = setup();
    pauser.onAppStateChange('background');
    jest.advanceTimersByTime(5_000);
    pauser.onAppStateChange('active');
    jest.advanceTimersByTime(BACKGROUND_PAUSE_DELAY_MS * 2);
    expect(pause).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
  });

  it('ignores inactive (Control Center, notification shade, app switcher)', () => {
    const { pause, pauser } = setup();
    pauser.onAppStateChange('inactive');
    jest.advanceTimersByTime(BACKGROUND_PAUSE_DELAY_MS * 2);
    expect(pause).not.toHaveBeenCalled();
  });

  it('does not restart the delay on repeated background events', () => {
    const { pause, pauser } = setup();
    pauser.onAppStateChange('background');
    jest.advanceTimersByTime(BACKGROUND_PAUSE_DELAY_MS - 1_000);
    pauser.onAppStateChange('background');
    jest.advanceTimersByTime(1_000);
    expect(pause).toHaveBeenCalledTimes(1);
    pauser.onAppStateChange('background');
    jest.advanceTimersByTime(BACKGROUND_PAUSE_DELAY_MS);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('dispose cancels a pending pause', () => {
    const { pause, pauser } = setup();
    pauser.onAppStateChange('background');
    pauser.dispose();
    jest.advanceTimersByTime(BACKGROUND_PAUSE_DELAY_MS * 2);
    expect(pause).not.toHaveBeenCalled();
  });
});
