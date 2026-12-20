import {
  createPlaybackRetry,
  type PlaybackRetryAttempt,
} from "./playbackRetry";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("tries three fresh loads before presenting a final error", async () => {
  const reload = jest.fn(async () => false);
  const showError = jest.fn();
  const retry = createPlaybackRetry(reload, showError);

  retry.fail();
  retry.fail(); // The failed engine can emit more than one error.
  for (const wait of [500, 1000]) {
    await jest.advanceTimersByTimeAsync(wait);
    expect(showError).not.toHaveBeenCalled();
  }
  await jest.advanceTimersByTimeAsync(2000);
  expect(reload).toHaveBeenCalledTimes(3);
  expect(showError).toHaveBeenCalledTimes(1);
  retry.fail();
  expect(showError).toHaveBeenCalledTimes(1);
});

test("a load that never becomes playable times out, and a successful retry cancels its timeout", async () => {
  const reload = jest.fn(async (_current: PlaybackRetryAttempt) => true);
  const showError = jest.fn();
  const retry = createPlaybackRetry(reload, showError);

  retry.fail();
  await jest.advanceTimersByTimeAsync(500 + 20_000 + 1000);
  expect(reload).toHaveBeenCalledTimes(2);
  const [first] = reload.mock.calls[0];
  expect(first()).toBe(false);
  retry.cancel();
  await jest.runAllTimersAsync();
  expect(reload).toHaveBeenCalledTimes(2);
  expect(showError).not.toHaveBeenCalled();
});

test("a late negotiation cannot take over after the player has closed", async () => {
  let current: (() => boolean) | undefined;
  const showError = jest.fn();
  const retry = createPlaybackRetry(async (isCurrent) => {
    current = isCurrent;
    return true;
  }, showError);

  retry.fail();
  await jest.advanceTimersByTimeAsync(500);
  expect(current?.()).toBe(true);
  retry.cancel();
  expect(current?.()).toBe(false);
  await jest.runAllTimersAsync();
  expect(showError).not.toHaveBeenCalled();
});
