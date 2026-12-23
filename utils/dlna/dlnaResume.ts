import type { DlnaPlaybackStatus } from "@/modules/dlna-cast";

/** Do not seek when starting within the first two seconds of a video. */
export const DLNA_RESUME_MIN_SECONDS = 2;

/** Poll interval while verifying that a DLNA renderer actually jumped to the resume point. */
export const DLNA_RESUME_POLL_INTERVAL_MS = 1000;

/** Total time to wait for slow-buffering TVs/projectors to enter PLAYING and honor the resume seek. */
export const DLNA_RESUME_VERIFY_WINDOW_MS = 15_000;

/** Maximum post-load seek retries issued from JS if the renderer keeps playing from the start. */
export const DLNA_RESUME_MAX_SEEK_ATTEMPTS = 5;

/** Minimum spacing between consecutive post-load seeks so the renderer has time to apply each seek. */
export const DLNA_RESUME_SEEK_COOLDOWN_MS = 1500;

/** Grace window before issuing a single blind seek when a renderer stays UNKNOWN/TRANSITIONING at 0s. */
export const DLNA_RESUME_UNKNOWN_STATE_GRACE_MS = 3000;

export interface DlnaResumeTracker {
  deviceId: string;
  targetSec: number;
  startedAt: number;
  seekAttempts: number;
  lastSeekAt: number | null;
  sawPlaying: boolean;
  seekedWhileZero: boolean;
}

export type DlnaResumeDecision = "done" | "seek" | "wait";

/**
 * Acceptable distance behind `targetSec` (keyframe snap or a few seconds of
 * transport jitter). Scales down for short targets so resuming at e.g. 10s
 * still detects playback stuck near 0s.
 */
export function dlnaResumeToleranceSec(targetSec: number): number {
  return Math.min(15, Math.max(2, targetSec * 0.25));
}

/**
 * Whether `positionSec` reported by `GetPositionInfo` confirms the renderer
 * actually moved to `targetSec` rather than starting over at 0:00.
 */
export function hasDlnaPositionLanded(
  positionSec: number,
  targetSec: number,
): boolean {
  if (!Number.isFinite(positionSec) || !Number.isFinite(targetSec)) {
    return false;
  }
  if (targetSec <= DLNA_RESUME_MIN_SECONDS) return true;
  return (
    positionSec > 0 &&
    positionSec >= Math.max(0, targetSec - dlnaResumeToleranceSec(targetSec))
  );
}

export function createDlnaResumeTracker(
  deviceId: string,
  targetSec: number,
  now: number,
): DlnaResumeTracker {
  return {
    deviceId,
    targetSec,
    startedAt: now,
    seekAttempts: 0,
    lastSeekAt: null,
    sawPlaying: false,
    seekedWhileZero: false,
  };
}

/**
 * Decides the next step for post-load DLNA resume verification based on the
 * renderer's latest transport and position status.
 */
export function evaluateDlnaResumeStep(
  tracker: DlnaResumeTracker,
  status: Pick<
    DlnaPlaybackStatus,
    "transportState" | "positionSec" | "durationSec"
  >,
  now: number,
): DlnaResumeDecision {
  if (tracker.targetSec <= DLNA_RESUME_MIN_SECONDS) return "done";
  if (hasDlnaPositionLanded(status.positionSec, tracker.targetSec)) {
    return "done";
  }
  if (
    tracker.sawPlaying &&
    (status.transportState === "STOPPED" ||
      status.transportState === "NO_MEDIA_PRESENT")
  ) {
    return "done";
  }
  if (
    now - tracker.startedAt >= DLNA_RESUME_VERIFY_WINDOW_MS ||
    tracker.seekAttempts >= DLNA_RESUME_MAX_SEEK_ATTEMPTS
  ) {
    return "done";
  }
  if (
    tracker.lastSeekAt !== null &&
    now - tracker.lastSeekAt < DLNA_RESUME_SEEK_COOLDOWN_MS
  ) {
    return "wait";
  }

  // Non-zero RelTime proves the renderer reports playback position and is
  // playing behind the resume point (e.g. restarted at 00:00:01).
  if (status.positionSec > 0) {
    return "seek";
  }

  // RelTime is 0 (either still buffering or renderer returns NOT_IMPLEMENTED).
  // Allow at most one seek while RelTime stays 0 so renderers that never report
  // RelTime are not repeatedly sought back to targetSec.
  if (tracker.seekedWhileZero) {
    return "wait";
  }
  if (
    status.transportState === "PLAYING" ||
    status.transportState === "PAUSED_PLAYBACK" ||
    status.durationSec > 0
  ) {
    return "seek";
  }
  if (now - tracker.startedAt >= DLNA_RESUME_UNKNOWN_STATE_GRACE_MS) {
    return "seek";
  }
  return "wait";
}

/**
 * Resolves the playback position in seconds when handing off from the native
 * player to DLNA. Mirrors `resolveCastHandOff`: while the incoming stream is
 * still loading (or if native reports 0 before its first position tick while
 * JS already tracks a resume point), keep `sessionPositionMs`.
 */
export function resolveDlnaHandOffPositionSec({
  awaitingLoad,
  reportedPositionSec,
  sessionPositionMs,
}: {
  awaitingLoad: boolean;
  reportedPositionSec: number | null | undefined;
  sessionPositionMs: number;
}): number {
  const sessionSec =
    Number.isFinite(sessionPositionMs) && sessionPositionMs > 0
      ? sessionPositionMs / 1000
      : 0;
  if (awaitingLoad) return sessionSec;
  if (
    typeof reportedPositionSec === "number" &&
    Number.isFinite(reportedPositionSec) &&
    reportedPositionSec >= 0 &&
    (reportedPositionSec > 0 || sessionSec <= 0)
  ) {
    return reportedPositionSec;
  }
  return sessionSec;
}
