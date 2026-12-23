import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import {
  type DlnaDevice,
  type DlnaPlaybackStatus,
  getDlnaDevices,
  getDlnaPlaybackStatus,
  isDlnaAvailable,
  loadDlnaMedia,
  onDlnaDevicesChanged,
  pauseDlna,
  playDlna,
  seekDlna,
  setDlnaMute,
  setDlnaVolume,
  startDlnaDiscovery,
  stopDlna,
  stopDlnaDiscovery,
} from "@/modules/dlna-cast";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import {
  resolveDlnaMimeType,
  resolveDlnaStreamUrl,
} from "@/utils/dlna/dlnaMedia";
import {
  createDlnaResumeTracker,
  DLNA_RESUME_MIN_SECONDS,
  DLNA_RESUME_POLL_INTERVAL_MS,
  DLNA_RESUME_VERIFY_WINDOW_MS,
  type DlnaResumeTracker,
  evaluateDlnaResumeStep,
} from "@/utils/dlna/dlnaResume";
import { writeErrorLog } from "@/utils/log";
import { ticksToSeconds } from "@/utils/time";

const STATUS_POLL_INTERVAL_MS = 1500;
const DISCOVERY_SPINNER_MS = 6000;

export interface DlnaStreamContext {
  item?: BaseItemDto | null;
  streamUrl?: string | null;
  mediaSource?: MediaSourceInfo | null;
  offline?: boolean;
}

interface UseDlnaCastParams {
  api: Api | null;
  item?: BaseItemDto | null;
  streamUrl?: string | null;
  mediaSource?: MediaSourceInfo | null;
  offline: boolean;
  getStreamContext?: () => DlnaStreamContext | null;
  getSessionPositionTicks: () => number;
  pause: () => void;
  setPlaying: (playing: boolean) => void;
}

export interface DlnaCastController {
  canDlna: boolean;
  sheetOpen: boolean;
  openSheet: () => void;
  closeSheet: () => void;
  devices: DlnaDevice[];
  discovering: boolean;
  refreshDiscovery: () => void;
  activeDevice: DlnaDevice | null;
  castingDeviceId: string | null;
  status: DlnaPlaybackStatus | null;
  error: string | null;
  castToDevice: (device: DlnaDevice) => Promise<void>;
  togglePlayPause: () => Promise<void>;
  seekBy: (deltaSec: number) => Promise<void>;
  seekTo: (positionSec: number) => Promise<void>;
  adjustVolume: (delta: number) => Promise<void>;
  toggleMute: () => Promise<void>;
  stopAndDisconnect: () => Promise<void>;
  showDeviceList: () => void;
  showingList: boolean;
  startDiscovery: () => void;
  stopDiscovery: () => void;
  openRemoteSheet: () => void;
}

export function useDlnaCast({
  api,
  item,
  streamUrl,
  mediaSource,
  offline,
  getStreamContext,
  getSessionPositionTicks,
  pause,
  setPlaying,
}: UseDlnaCastParams): DlnaCastController {
  const { t } = useTranslation();
  const syncPlay = useSyncPlay();
  const resolvedUrl = useMemo(
    () => resolveDlnaStreamUrl(streamUrl, api),
    [streamUrl, api],
  );
  const durationSec = useMemo(() => {
    const ticks = mediaSource?.RunTimeTicks ?? item?.RunTimeTicks ?? 0;
    return ticks > 0 ? ticksToSeconds(ticks) : 0;
  }, [mediaSource?.RunTimeTicks, item?.RunTimeTicks]);

  const canDlna =
    !Platform.isTV &&
    !offline &&
    !syncPlay.enabled &&
    Boolean(resolvedUrl) &&
    isDlnaAvailable();

  const [sheetOpen, setSheetOpen] = useState(false);
  const [devices, setDevices] = useState<DlnaDevice[]>(() => getDlnaDevices());
  const [discovering, setDiscovering] = useState(false);
  const [activeDevice, setActiveDevice] = useState<DlnaDevice | null>(null);
  const [castingDeviceId, setCastingDeviceId] = useState<string | null>(null);
  const [status, setStatus] = useState<DlnaPlaybackStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showingList, setShowingList] = useState(true);

  const spinnerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingResumeRef = useRef<DlnaResumeTracker | null>(null);
  const activeDeviceRef = useRef<DlnaDevice | null>(activeDevice);
  activeDeviceRef.current = activeDevice;
  const statusRef = useRef<DlnaPlaybackStatus | null>(status);
  statusRef.current = status;
  const mountedRef = useRef(true);
  const getStreamContextRef = useRef(getStreamContext);
  getStreamContextRef.current = getStreamContext;

  const clearPendingResume = useCallback(() => {
    pendingResumeRef.current = null;
    if (resumeTimerRef.current) {
      clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (spinnerTimerRef.current) {
        clearTimeout(spinnerTimerRef.current);
        spinnerTimerRef.current = null;
      }
      clearPendingResume();
      void stopDlnaDiscovery().catch(() => {});
    };
  }, [clearPendingResume]);

  useEffect(() => {
    const subscription = onDlnaDevicesChanged((nextDevices) => {
      if (mountedRef.current) {
        setDevices(nextDevices);
      }
    });
    return () => subscription.remove();
  }, []);

  const beginDiscovery = useCallback(() => {
    const liveOffline = getStreamContextRef.current?.()?.offline ?? offline;
    const discoverableNow =
      !Platform.isTV && !liveOffline && !syncPlay.enabled && isDlnaAvailable();
    if (!discoverableNow) return;
    setError(null);
    setDiscovering(true);
    setDevices(getDlnaDevices());
    if (spinnerTimerRef.current) {
      clearTimeout(spinnerTimerRef.current);
    }
    spinnerTimerRef.current = setTimeout(() => {
      if (mountedRef.current) {
        setDiscovering(false);
      }
    }, DISCOVERY_SPINNER_MS);
    void startDlnaDiscovery().catch((err) => {
      if (mountedRef.current) {
        setDiscovering(false);
        setError(err instanceof Error ? err.message : String(err));
      }
    });
  }, [offline, syncPlay.enabled]);

  const stopDiscovery = useCallback(() => {
    setDiscovering(false);
    if (spinnerTimerRef.current) {
      clearTimeout(spinnerTimerRef.current);
      spinnerTimerRef.current = null;
    }
    void stopDlnaDiscovery().catch(() => {});
  }, []);

  const openSheet = useCallback(() => {
    if (!canDlna) return;
    setSheetOpen(true);
    if (!activeDevice) {
      setShowingList(true);
      beginDiscovery();
    } else {
      setShowingList(false);
    }
  }, [canDlna, activeDevice, beginDiscovery]);

  const closeSheet = useCallback(() => {
    setSheetOpen(false);
    stopDiscovery();
  }, [stopDiscovery]);

  const openRemoteSheet = useCallback(() => {
    setSheetOpen(true);
    setShowingList(false);
  }, []);

  const refreshDiscovery = useCallback(() => {
    setShowingList(true);
    beginDiscovery();
  }, [beginDiscovery]);

  const showDeviceList = useCallback(() => {
    setShowingList(true);
    beginDiscovery();
  }, [beginDiscovery]);

  const pollStatus = useCallback(
    async (deviceId: string) => {
      const scheduleNextResumeCheck = () => {
        if (!mountedRef.current || resumeTimerRef.current) return;
        resumeTimerRef.current = setTimeout(() => {
          resumeTimerRef.current = null;
          const pending = pendingResumeRef.current;
          if (
            !mountedRef.current ||
            !pending ||
            pending.deviceId !== deviceId
          ) {
            return;
          }
          void pollStatus(deviceId);
        }, DLNA_RESUME_POLL_INTERVAL_MS);
      };

      try {
        const next = await getDlnaPlaybackStatus(deviceId);
        if (!mountedRef.current) return;
        statusRef.current = next;
        setStatus(next);

        const pending = pendingResumeRef.current;
        if (!pending || pending.deviceId !== deviceId) return;
        if (next.transportState === "PLAYING") {
          pending.sawPlaying = true;
        }
        const now = Date.now();
        const decision = evaluateDlnaResumeStep(pending, next, now);
        if (decision === "done") {
          clearPendingResume();
          return;
        }
        if (decision === "seek") {
          pending.seekAttempts += 1;
          pending.lastSeekAt = now;
          if (next.positionSec <= 0) {
            pending.seekedWhileZero = true;
          }
          void seekDlna(deviceId, pending.targetSec).catch(() => {});
        }
        scheduleNextResumeCheck();
      } catch {
        // Keep last known status across transient poll errors, and keep
        // verifying resume within the window so one hiccup does not give up.
        const pending = pendingResumeRef.current;
        if (!pending || pending.deviceId !== deviceId) return;
        if (Date.now() - pending.startedAt >= DLNA_RESUME_VERIFY_WINDOW_MS) {
          clearPendingResume();
          return;
        }
        scheduleNextResumeCheck();
      }
    },
    [clearPendingResume],
  );

  useEffect(() => {
    if (!sheetOpen || !activeDevice || showingList) return;
    void pollStatus(activeDevice.id);
    const interval = setInterval(() => {
      void pollStatus(activeDevice.id);
    }, STATUS_POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [sheetOpen, activeDevice, showingList, pollStatus]);

  const castToDevice = useCallback(
    async (device: DlnaDevice) => {
      const liveContext = getStreamContextRef.current?.();
      const effectiveItem = liveContext?.item ?? item;
      const effectiveMediaSource = liveContext?.mediaSource ?? mediaSource;
      const effectiveOffline = liveContext?.offline ?? offline;
      const effectiveResolvedUrl = liveContext?.streamUrl
        ? resolveDlnaStreamUrl(liveContext.streamUrl, api)
        : resolvedUrl;
      const effectiveMimeType = resolveDlnaMimeType(
        effectiveMediaSource?.Container,
        effectiveResolvedUrl,
      );
      const effectiveTicks =
        effectiveMediaSource?.RunTimeTicks ?? effectiveItem?.RunTimeTicks ?? 0;
      const effectiveDurationSec =
        effectiveTicks > 0 ? ticksToSeconds(effectiveTicks) : durationSec;
      const canCastNow =
        !Platform.isTV &&
        !effectiveOffline &&
        !syncPlay.enabled &&
        Boolean(effectiveResolvedUrl) &&
        isDlnaAvailable();

      if (!effectiveResolvedUrl || !canCastNow) {
        const message = t("dlna.load_failed");
        if (mountedRef.current) setError(message);
        throw new Error(message);
      }
      setError(null);
      clearPendingResume();
      setCastingDeviceId(device.id);
      const isLiveTv = effectiveItem?.Type === "TvChannel";
      const livePosSec = isLiveTv
        ? 0
        : ticksToSeconds(getSessionPositionTicks());
      // When switching DLNA devices after the local player already closed,
      // carry the active remote position instead of restarting at 0:00.
      const fallbackRemoteSec =
        !isLiveTv &&
        activeDeviceRef.current &&
        (statusRef.current?.positionSec ?? 0) > 0
          ? Math.floor(statusRef.current?.positionSec ?? 0)
          : 0;
      const startPositionSec = livePosSec > 0 ? livePosSec : fallbackRemoteSec;
      try {
        await loadDlnaMedia({
          deviceId: device.id,
          url: effectiveResolvedUrl,
          title: effectiveItem?.Name || "Video",
          mimeType: effectiveMimeType,
          ...(effectiveDurationSec > 0
            ? { durationSec: effectiveDurationSec }
            : {}),
          startPositionSec,
        });
        if (!mountedRef.current) return;
        setPlaying(false);
        pause();
        activeDeviceRef.current = device;
        setActiveDevice(device);
        setShowingList(false);
        const initialStatus: DlnaPlaybackStatus = {
          transportState: "PLAYING",
          positionSec: startPositionSec,
          durationSec: effectiveDurationSec,
          volume: null,
          muted: null,
        };
        statusRef.current = initialStatus;
        setStatus(initialStatus);
        if (startPositionSec > DLNA_RESUME_MIN_SECONDS) {
          pendingResumeRef.current = createDlnaResumeTracker(
            device.id,
            startPositionSec,
            Date.now(),
          );
        }
        stopDiscovery();
        void pollStatus(device.id);
      } catch (cause) {
        const errorCode =
          typeof cause === "object" &&
          cause !== null &&
          "code" in cause &&
          typeof (cause as { code?: unknown }).code === "string"
            ? (cause as { code: string }).code
            : undefined;
        writeErrorLog("DLNA cast loadMedia failed", {
          deviceId: device.id,
          deviceName: device.name,
          code: errorCode,
          error: cause instanceof Error ? cause.message : String(cause),
        });
        const message = t("dlna.load_failed");
        if (mountedRef.current) setError(message);
        throw new Error(message, { cause });
      } finally {
        if (mountedRef.current) {
          setCastingDeviceId(null);
        }
      }
    },
    [
      api,
      item,
      mediaSource,
      offline,
      syncPlay.enabled,
      t,
      resolvedUrl,
      getSessionPositionTicks,
      durationSec,
      setPlaying,
      pause,
      pollStatus,
      stopDiscovery,
      clearPendingResume,
    ],
  );

  const togglePlayPause = useCallback(async () => {
    if (!activeDevice) return;
    setError(null);
    try {
      if (status?.transportState === "PLAYING") {
        await pauseDlna(activeDevice.id);
      } else {
        await playDlna(activeDevice.id);
      }
      await pollStatus(activeDevice.id);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  }, [activeDevice, status?.transportState, pollStatus]);

  const seekTo = useCallback(
    async (positionSec: number) => {
      if (!activeDevice) return;
      clearPendingResume();
      setError(null);
      const maxSec = status?.durationSec || durationSec;
      const clamped =
        maxSec > 0
          ? Math.max(0, Math.min(maxSec, Math.floor(positionSec)))
          : Math.max(0, Math.floor(positionSec));
      try {
        await seekDlna(activeDevice.id, clamped);
        await pollStatus(activeDevice.id);
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [
      activeDevice,
      status?.durationSec,
      durationSec,
      pollStatus,
      clearPendingResume,
    ],
  );

  const seekBy = useCallback(
    async (deltaSec: number) => {
      const current = status?.positionSec ?? 0;
      await seekTo(current + deltaSec);
    },
    [status?.positionSec, seekTo],
  );

  const adjustVolume = useCallback(
    async (delta: number) => {
      if (!activeDevice) return;
      const current = status?.volume ?? 50;
      const next = Math.max(0, Math.min(100, current + delta));
      setError(null);
      try {
        await setDlnaVolume(activeDevice.id, next);
        if (mountedRef.current) {
          setStatus((prev) => (prev ? { ...prev, volume: next } : prev));
        }
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [activeDevice, status?.volume],
  );

  const toggleMute = useCallback(async () => {
    if (!activeDevice) return;
    const nextMuted = !(status?.muted ?? false);
    setError(null);
    try {
      await setDlnaMute(activeDevice.id, nextMuted);
      if (mountedRef.current) {
        setStatus((prev) => (prev ? { ...prev, muted: nextMuted } : prev));
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  }, [activeDevice, status?.muted]);

  const stopAndDisconnect = useCallback(async () => {
    clearPendingResume();
    const device = activeDevice;
    activeDeviceRef.current = null;
    statusRef.current = null;
    setActiveDevice(null);
    setStatus(null);
    setShowingList(true);
    if (device) {
      await stopDlna(device.id).catch(() => {});
    }
  }, [activeDevice, clearPendingResume]);

  return {
    canDlna,
    sheetOpen,
    openSheet,
    closeSheet,
    devices,
    discovering,
    refreshDiscovery,
    activeDevice,
    castingDeviceId,
    status,
    error,
    castToDevice,
    togglePlayPause,
    seekBy,
    seekTo,
    adjustVolume,
    toggleMute,
    stopAndDisconnect,
    showDeviceList,
    showingList,
    startDiscovery: beginDiscovery,
    stopDiscovery,
    openRemoteSheet,
  };
}
