import {
  PLAYBACK_RETRY_DELAYS_MS,
  PLAYBACK_RETRY_TIMEOUT_MS,
} from "@/constants/Playback";

export type PlaybackRetryAttempt = () => boolean;
export type PlaybackRetrySchedule = (
  run: () => void,
  delayMs: number,
) => () => void;

const scheduleTimeout: PlaybackRetrySchedule = (run, delayMs) => {
  const timer = setTimeout(run, delayMs);
  return () => clearTimeout(timer);
};

/**
 * Owns one sequence of failures. Loading a source is not success: the caller
 * cancels the sequence when its replacement actually plays or is ready paused.
 */
export function createPlaybackRetry(
  reload: (isCurrent: PlaybackRetryAttempt) => Promise<boolean>,
  exhausted: () => void,
  schedule: PlaybackRetrySchedule = scheduleTimeout,
) {
  let attempts = 0;
  let finished = false;
  let waiting = false;
  let active: PlaybackRetryAttempt | undefined;
  let clearTimer: (() => void) | undefined;

  function cancel() {
    finished = true;
    active = undefined;
    clearTimer?.();
  }

  function fail() {
    if (finished || waiting) return;
    active = undefined;
    clearTimer?.();
    const delay = PLAYBACK_RETRY_DELAYS_MS[attempts];
    if (delay === undefined) {
      cancel();
      exhausted();
      return;
    }

    waiting = true;
    clearTimer = schedule(() => {
      if (finished) return;
      waiting = false;
      attempts += 1;
      const isCurrent: PlaybackRetryAttempt = () => active === isCurrent;
      active = isCurrent;
      clearTimer = schedule(fail, PLAYBACK_RETRY_TIMEOUT_MS);
      void reload(isCurrent).then(
        (loaded) => {
          if (!loaded && isCurrent()) fail();
        },
        () => {
          if (isCurrent()) fail();
        },
      );
    }, delay);
  }

  return { fail, cancel };
}
