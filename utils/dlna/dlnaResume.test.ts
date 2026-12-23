import {
  createDlnaResumeTracker,
  DLNA_RESUME_MAX_SEEK_ATTEMPTS,
  DLNA_RESUME_SEEK_COOLDOWN_MS,
  DLNA_RESUME_UNKNOWN_STATE_GRACE_MS,
  DLNA_RESUME_VERIFY_WINDOW_MS,
  dlnaResumeToleranceSec,
  evaluateDlnaResumeStep,
  hasDlnaPositionLanded,
  resolveDlnaHandOffPositionSec,
} from "./dlnaResume";

describe("dlnaResumeToleranceSec & hasDlnaPositionLanded", () => {
  test("scales tolerance down for short resume points and caps at 15s for long ones", () => {
    expect(dlnaResumeToleranceSec(10)).toBe(2.5);
    expect(dlnaResumeToleranceSec(20)).toBe(5);
    expect(dlnaResumeToleranceSec(930)).toBe(15);

    expect(hasDlnaPositionLanded(0, 10)).toBe(false);
    expect(hasDlnaPositionLanded(2, 10)).toBe(false);
    expect(hasDlnaPositionLanded(8, 10)).toBe(true);

    expect(hasDlnaPositionLanded(1, 930)).toBe(false);
    expect(hasDlnaPositionLanded(915, 930)).toBe(true);
    expect(hasDlnaPositionLanded(935, 930)).toBe(true);
  });

  test("treats targets within the first 2 seconds as already landed", () => {
    expect(hasDlnaPositionLanded(0, 0)).toBe(true);
    expect(hasDlnaPositionLanded(0, 2)).toBe(true);
  });
});

describe("evaluateDlnaResumeStep", () => {
  test("waits while TRANSITIONING, seeks once PLAYING starts at 0:01, and finishes once landed", () => {
    const tracker = createDlnaResumeTracker("tv-1", 930, 1000);

    // Still buffering early on -> wait rather than firing a seek that gets dropped.
    expect(
      evaluateDlnaResumeStep(
        tracker,
        { transportState: "TRANSITIONING", positionSec: 0, durationSec: 0 },
        2000,
      ),
    ).toBe("wait");

    // Renderer started playing from 0:01 instead of 15:30 -> seek.
    tracker.sawPlaying = true;
    expect(
      evaluateDlnaResumeStep(
        tracker,
        { transportState: "PLAYING", positionSec: 1, durationSec: 3600 },
        2800,
      ),
    ).toBe("seek");
    tracker.seekAttempts = 1;
    tracker.lastSeekAt = 2800;

    // Respect seek cooldown while the renderer jumps.
    expect(
      evaluateDlnaResumeStep(
        tracker,
        { transportState: "PLAYING", positionSec: 2, durationSec: 3600 },
        2800 + DLNA_RESUME_SEEK_COOLDOWN_MS - 1,
      ),
    ).toBe("wait");

    // Once RelTime lands near 930s -> done.
    expect(
      evaluateDlnaResumeStep(
        tracker,
        { transportState: "PLAYING", positionSec: 931, durationSec: 3600 },
        4500,
      ),
    ).toBe("done");
  });

  test("issues at most one seek when a renderer never reports RelTime (stays at 0)", () => {
    const tracker = createDlnaResumeTracker("tv-1", 300, 0);
    tracker.sawPlaying = true;

    expect(
      evaluateDlnaResumeStep(
        tracker,
        { transportState: "PLAYING", positionSec: 0, durationSec: 3600 },
        1000,
      ),
    ).toBe("seek");
    tracker.seekAttempts = 1;
    tracker.lastSeekAt = 1000;
    tracker.seekedWhileZero = true;

    expect(
      evaluateDlnaResumeStep(
        tracker,
        { transportState: "PLAYING", positionSec: 0, durationSec: 3600 },
        5000,
      ),
    ).toBe("wait");
  });

  test("falls back to a blind seek after the grace window if state stays UNKNOWN", () => {
    const tracker = createDlnaResumeTracker("tv-1", 300, 0);

    expect(
      evaluateDlnaResumeStep(
        tracker,
        { transportState: "UNKNOWN", positionSec: 0, durationSec: 0 },
        DLNA_RESUME_UNKNOWN_STATE_GRACE_MS - 1,
      ),
    ).toBe("wait");
    expect(
      evaluateDlnaResumeStep(
        tracker,
        { transportState: "UNKNOWN", positionSec: 0, durationSec: 0 },
        DLNA_RESUME_UNKNOWN_STATE_GRACE_MS,
      ),
    ).toBe("seek");
  });

  test("stops verifying when playback stops after playing, or when time/attempt limits are reached", () => {
    const stoppedTracker = createDlnaResumeTracker("tv-1", 300, 0);
    stoppedTracker.sawPlaying = true;
    expect(
      evaluateDlnaResumeStep(
        stoppedTracker,
        { transportState: "STOPPED", positionSec: 0, durationSec: 3600 },
        2000,
      ),
    ).toBe("done");

    const expiredTracker = createDlnaResumeTracker("tv-1", 300, 0);
    expect(
      evaluateDlnaResumeStep(
        expiredTracker,
        { transportState: "PLAYING", positionSec: 5, durationSec: 3600 },
        DLNA_RESUME_VERIFY_WINDOW_MS,
      ),
    ).toBe("done");

    const maxedTracker = createDlnaResumeTracker("tv-1", 300, 0);
    maxedTracker.seekAttempts = DLNA_RESUME_MAX_SEEK_ATTEMPTS;
    expect(
      evaluateDlnaResumeStep(
        maxedTracker,
        { transportState: "PLAYING", positionSec: 5, durationSec: 3600 },
        2000,
      ),
    ).toBe("done");
  });
});

describe("resolveDlnaHandOffPositionSec", () => {
  test("uses reportedPositionSec during normal playback", () => {
    expect(
      resolveDlnaHandOffPositionSec({
        awaitingLoad: false,
        reportedPositionSec: 185.4,
        sessionPositionMs: 180_000,
      }),
    ).toBe(185.4);
  });

  test("keeps sessionPositionMs while awaitingLoad or when native reports 0 over a resume point", () => {
    expect(
      resolveDlnaHandOffPositionSec({
        awaitingLoad: true,
        reportedPositionSec: 812,
        sessionPositionMs: 120_000,
      }),
    ).toBe(120);

    expect(
      resolveDlnaHandOffPositionSec({
        awaitingLoad: false,
        reportedPositionSec: 0,
        sessionPositionMs: 245_000,
      }),
    ).toBe(245);

    expect(
      resolveDlnaHandOffPositionSec({
        awaitingLoad: false,
        reportedPositionSec: undefined,
        sessionPositionMs: 90_000,
      }),
    ).toBe(90);
  });

  test("allows 0 when both native and session are at the beginning", () => {
    expect(
      resolveDlnaHandOffPositionSec({
        awaitingLoad: false,
        reportedPositionSec: 0,
        sessionPositionMs: 0,
      }),
    ).toBe(0);
  });
});
