import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import {
  PlaybackOrder,
  type PlaybackProgressInfo,
  RepeatMode,
} from "@jellyfin/sdk/lib/generated-client";
import {
  getLibraryApi,
  getSessionApi,
  getShowApi,
} from "@jellyfin/sdk/lib/utils/api";
import { QueryClientContext } from "@tanstack/react-query";
import { router } from "expo-router";
import { useAtomValue, useStore } from "jotai";
import type React from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AppState, BackHandler, Platform } from "react-native";
import { SystemBars } from "react-native-edge-to-edge";
import { DlnaCastSheet } from "@/components/cast/DlnaCastSheet";
import {
  PlaybackSpeedScope,
  updatePlaybackSpeedSettings,
} from "@/components/video-player/controls/utils/playback-speed-settings";
import {
  ADAPTIVE_CACHE_TARGET_SECONDS,
  ADAPTIVE_STALL_CHECK_MS,
  AUTO_BITRATE_VALUE,
  AUTO_STREAM_CACHED_TO_END_SLACK_SECONDS,
} from "@/constants/Bitrate";
import {
  NATIVE_PLAYER_CLOSE_POLL_MS,
  NATIVE_PLAYER_CLOSE_WAIT_MS,
  NEXT_EPISODE_COUNTDOWN_MS,
  PLAYBACK_RETRY_PROGRESS_SECONDS,
  PROGRESS_REPORT_INTERVAL,
  SUBTITLE_BACKGROUND_PER_SUBTITLE_MS,
} from "@/constants/Playback";
import { useDlnaCast } from "@/hooks/useDlnaCast";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import { useOrientation } from "@/hooks/useOrientation";
import { usePlaybackManager } from "@/hooks/usePlaybackManager";
import {
  type SubtitleSearchResult,
  useRemoteSubtitles,
} from "@/hooks/useRemoteSubtitles";
import { useInvalidatePlaybackProgressCache } from "@/hooks/useRevalidatePlaybackProgressCache";
import { useServerVersion } from "@/hooks/useServerVersion";
import {
  type DlnaDevice,
  getDlnaDevices,
  isDlnaAvailable,
  onDlnaDevicesChanged,
} from "@/modules/dlna-cast";
import {
  addNativePlayerListener,
  applyNativePlayerSyncPlayCommand,
  cancelNativePlayerSyncPlayCommands,
  canRetryNativePlayback,
  dismissNativePlayer,
  isNativePlayerModuleAvailable,
  isNativePlayerPresented,
  isNativePlayerSyncPlayAvailable,
  loadNativePlayerStream,
  type NativePlayerDismissReason,
  type NativePlayerEpisodeListItem,
  type NativePlayerEpisodeSeason,
  type NativePlayerNextEpisode,
  nativePlayerAddExternalSubtitle,
  nativePlayerDisableSubtitles,
  nativePlayerGetSubtitleTracks,
  nativePlayerPause,
  nativePlayerPlay,
  nativePlayerSeekTo,
  nativePlayerSetAudioTrack,
  nativePlayerSetSpeed,
  nativePlayerSetSubtitleTrack,
  nativePlayerShowNotice,
  nativePlayerToggleMute,
  presentNativePlayer,
  scheduleNativePlaybackRetry,
  showNativePlaybackError,
  updateNativePlayerChapters,
  updateNativePlayerEpisodeList,
  updateNativePlayerEpisodeSeasons,
  updateNativePlayerMetadata,
  updateNativePlayerNextEpisode,
  updateNativePlayerSeasonEpisodes,
  updateNativePlayerSegments,
  updateNativePlayerSubtitleSearch,
  updateNativePlayerSyncPlay,
  updateNativePlayerTrackMenus,
  updateNativePlayerTrickplay,
} from "@/modules/mpv-player";
import {
  castClientFor,
  onOutputPickerDismissed,
  remoteTarget,
  showExpandedControls,
  updateOutputPickerDlnaDevices,
} from "@/modules/mpv-player/src/cast";
// The TV-safe wrapper, NOT expo-screen-orientation directly: the native
// module is absent from TV binaries and a top-level import crashes on launch.
import { OrientationLock } from "@/packages/expo-screen-orientation";
import { useDownload } from "@/providers/DownloadProvider";
import { useInactivity } from "@/providers/InactivityProvider";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { useWebSocketContext } from "@/providers/WebSocketProvider";
import {
  type AdaptiveAction,
  AdaptiveAuto,
  streamBitrateOf,
} from "@/utils/adaptiveAuto";
import {
  getActivePlayerType,
  isNativeChromeActive,
  isNativePlayerSupported,
  isNativePlayerSupportedAndroidTV,
  isNativePlayerSupportedTV,
  type Settings,
  useSettings,
} from "@/utils/atoms/settings";
import {
  type AutoSubtitleState,
  carryAutoSubtitleState,
  INITIAL_AUTO_SUBTITLE_STATE,
  resolveAutoSubtitleAction,
} from "@/utils/autoSubtitleOnMute";
import {
  type BitrateRequest,
  bitrateLabel,
  fromNativeQualityIndex,
} from "@/utils/bitrate";
import { buildOutputPickerStrings } from "@/utils/cast/outputPickerStrings";
import {
  chooseRemotePlay,
  currentPlayChoice,
  isLatestPlayChoice,
} from "@/utils/cast/playTarget";
import { sendToReceiver } from "@/utils/cast/sendToReceiver";
import { resolveDlnaHandOffPositionSec } from "@/utils/dlna/dlnaResume";
import {
  getDownloadedEpisodesForSeason,
  getDownloadedSeasonNumbers,
} from "@/utils/downloads/offline-series";
import { autoBitrateOptions } from "@/utils/jellyfin/autoBitrateOptions";
import { detectBitrate, keepPlaybackRate } from "@/utils/jellyfin/bitrateTest";
import {
  getAdjacentStartTicks,
  getDefaultPlaySettings,
} from "@/utils/jellyfin/getDefaultPlaySettings";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { closeLiveStream } from "@/utils/jellyfin/media/closeLiveStream";
import { isLiveTvItem } from "@/utils/jellyfin/media/isLiveTvItem";
import { getPlayingRunTimeTicks } from "@/utils/jellyfin/mediaSourceVersion";
import { subtitleSearchErrorMessage } from "@/utils/jellyfin/subtitleSearchAccess";
import {
  applyMpvSubtitleSelection,
  findSubtitleTrackIdentity,
  getExternalSubtitleUrl,
  isImageBasedSubtitle,
  pickAutoSubtitleTrack,
  resolveAudioSwitch,
  type SubtitleSelectablePlayer,
} from "@/utils/jellyfin/subtitleUtils";
import { getUserItemData } from "@/utils/jellyfin/user-library/getUserItemData";
import { logAndCaptureError, writeErrorLog, writeToLog } from "@/utils/log";
import { applyLoadEvent } from "@/utils/nativePlayer/applyLoadEvent";
import { applyProgressTick } from "@/utils/nativePlayer/applyProgressTick";
import {
  buildMetadata,
  buildNativeChapters,
  buildNativePlayerConfig,
  buildNativePlayerStrings,
  buildPendingNativePlayerConfig,
  buildTrackMenus,
  buildTrickplayDescriptor,
  type NativePlayerSessionSeed,
  trackTagLabels,
} from "@/utils/nativePlayer/buildNativePlayerConfig";
import {
  clearSubtitlePrefetchCache,
  fetchExternalSubtitle,
} from "@/utils/nativePlayer/externalSubtitles";
import { NativePlaybackReportQueue } from "@/utils/nativePlayer/playbackReportQueue";
import {
  type PlayRequest,
  toDirectPlayerQuery,
} from "@/utils/nativePlayer/playRequest";
import {
  mayHandOff,
  nextStepAfterSend,
  resolveCastHandOff,
  stepAfterRefusal,
} from "@/utils/nativePlayer/resolveCastHandOff";
import { resolveFailedPresentation } from "@/utils/nativePlayer/resolveFailedPresentation";
import { resolveNextEpisodeFromMap } from "@/utils/nativePlayer/resolveNextEpisode";
import { resolveTeardownReport } from "@/utils/nativePlayer/resolveTeardownReport";
import {
  buildNativeSyncPlayState,
  dispatchNativeSyncPlayAction,
  type SyncPlayQueueDisplay,
} from "@/utils/nativePlayer/syncPlay";
import { NativeSyncPlayBufferingReporter } from "@/utils/nativePlayer/syncPlayBuffering";
import { warmUpcomingSubtitles } from "@/utils/nativePlayer/warmUpcomingSubtitles";
import { hasInitialPlaybackData } from "@/utils/playback/initialPlaybackItem";
import {
  createPlaybackRetry,
  type PlaybackRetryAttempt,
} from "@/utils/playback/playbackRetry";
import { generateDeviceProfile } from "@/utils/profiles/native";
import { seasonLabel } from "@/utils/seasonLabel";
import {
  fetchAndParseSegments,
  getSegmentsForItem,
  type SegmentBuckets,
  toNativeSegments,
} from "@/utils/segments";
import {
  getSkipIntroOutroConfig,
  mergeSegmentsWithManualSkip,
  saveSkipIntroOutroConfig,
} from "@/utils/seriesSkipIntroOutro";
import { rememberSeriesTrackFromRow } from "@/utils/seriesTrackMemory";
import {
  decideStillWatchingOnce,
  isStillWatchingDueAtEnd,
  recordStillWatchingAutoplay,
  resetStillWatchingSession,
  revertStillWatchingAutoplay,
} from "@/utils/stillWatching";
import { savedSubtitleFor } from "@/utils/subtitles/savedSubtitles";
import {
  isLocalSubtitleIndex,
  localSubtitleIndex,
  SUBTITLES_OFF,
} from "@/utils/subtitles/subtitleIndex";
import { mapSearchResults } from "@/utils/subtitles/subtitleSearchResults";
import { trackRowForStream } from "@/utils/subtitles/trackMenu";
import {
  syncPlayQueuePosterUrl,
  syncPlayQueueSubtitle,
} from "@/utils/syncplay/queueDisplay";
import { syncPlayLookupKey } from "@/utils/syncplay/queueItems";
import {
  msToTicks,
  runtimeTicksToSeconds,
  ticksToMs,
  ticksToSeconds,
} from "@/utils/time";
import { resolveVideoOrientationLock } from "@/utils/videoOrientation";
import { useVideoSession } from "@/utils/videoSession";

const NEXT_EPISODE_COUNTDOWN_SECONDS = NEXT_EPISODE_COUNTDOWN_MS / 1000;

/**
 * One presented native-player session. Mirrors the ref discipline of
 * direct-player.tsx: everything the event handlers read must live here, not
 * in React state, so a tick already in flight can't observe a stale value.
 */
type NativePlaybackRetry = {
  isCurrent: PlaybackRetryAttempt;
  positionSec: number;
  autoplay: boolean;
};

interface NativeSession extends NativePlayerSessionSeed {
  retry?: NativePlaybackRetry;
  isReady: boolean;
  isBuffering: boolean;
  /** Set when the initial item was a list's partial item; its full answer is fetched after presenting. */
  needsFullItem?: boolean;
  /** Set once the post-open Auto measurement has been started for this session. */
  autoBitrateMeasureStarted?: boolean;
  /** Auto adapting the stream it asked for; none for a quality the user picked. */
  adaptive?: AdaptiveAuto;
  /** Looks at a stall while it lasts: the player sends nothing meanwhile. */
  stallWatch?: ReturnType<typeof setInterval>;
  syncPlaylistItemId?: string;
  currentAudioIndex: number | undefined;
  currentSubtitleIndex: number;
  positionMs: number;
  isPlaying: boolean;
  hasPlaybackStarted: boolean;
  serverSegments?: SegmentBuckets;
  durationSec?: number;
  /** Dedupe key of the last "stopped" report (sessionId || itemId). */
  reportedStopKey: string | null;
  /** Set once releaseLiveStream has given this session's reference back. */
  liveStreamReleased: boolean;
  /**
   * True from session creation until the new stream's onLoad arrives. The
   * engine is swapped in place, so events from the OUTGOING stream can still
   * arrive after sessionRef points at the new session — the handlers that
   * write playback state drop events while this is set (the fix for the
   * class of races direct-player guards with currentItemIdRef). onDismiss
   * still tears the session down, but the position it carries belongs to
   * the outgoing stream, so a committed session's teardown reports the
   * tracked position instead and an uncommitted one reports nothing
   * (resolveTeardownReport).
   */
  awaitingLoad: boolean;
  /**
   * The player's cache holds the stream to its end, or the stream ended: it
   * downloads nothing more, and a swap over it leaves Auto the link.
   */
  cachedToEnd: boolean;
  /**
   * Set on the edge where the present/load promise resolved with sessionRef
   * still pointing here: the start report goes out on that edge, and only a
   * committed session sends the final progress and stop reports at teardown.
   * A session torn down before it committed never took the player, so a stop
   * for it would describe a playback the server never saw start and
   * overwrite the item's resume position with wherever the outgoing stream
   * was. Not derived from awaitingLoad: on both platforms present() and
   * load() resolve before onLoad, so every swap passes through a committed
   * but still loading moment.
   */
  committed: boolean;
  pendingPresentation?: Promise<void>;
  lastProgressReportAt: number;
  /** Results of the last remote-subtitle search — download taps key into it. */
  subtitleSearchResults: SubtitleSearchResult[] | null;
  /** Monotonic per-search token: only the newest in-flight search may push. */
  subtitleSearchToken: number;
  /**
   * Client-side downloaded sidecar subtitle (OpenSubtitles fallback). It only
   * exists on the live mpv handle, never in the Jellyfin media source; while
   * active, the server-facing subtitle index reports -1.
   */
  localSubtitle: { path: string; label: string; active: boolean } | null;
  /** Consecutive sidecar-lookup misses on onTracksReady (see self-heal). */
  localSubtitleMisses: number;
  /**
   * Last mute state the native player reported: the device output volume
   * hitting zero, or the player's own mute where the volume is invisible
   * (Apple TV over HDMI, Android boxes on a receiver).
   */
  isMuted: boolean;
  /**
   * Automatic-subtitles-on-mute policy state. The rules live in
   * `utils/autoSubtitleOnMute`, shared verbatim with the JS player controls so
   * both players pick the same track and undo the same way.
   */
  autoSubtitle: AutoSubtitleState;
  /** Mute value the policy last acted on; mirror of the JS hook's wasMutedRef. */
  autoSubtitleWasMuted: boolean;
  /**
   * Sidecar fetches in flight for this session, by Jellyfin stream index:
   * the background delivery of the config's undelivered externals, plus any
   * re-pick retries. While an index is here its selection stays instead of
   * snapping off, and a second delivery request for it dedupes away.
   */
  subtitleDeliveryInFlight: number[];
  /**
   * Tail of this session's sidecar fetch queue. Jellyfin's first-time
   * extraction races with itself under concurrent requests and can serve a
   * corrupted file, so the background loop and a re-pick share one download
   * at a time; a re-pick queues behind the one running.
   */
  subtitleDeliveryTail: Promise<void>;
  /**
   * True once onTracksReady has fired for this session. A sidecar fetch that
   * finishes before then leaves attaching to onTracksReady, because the native
   * engine drops addSubtitleFile calls that arrive before its load finishes.
   */
  subtitleTracksReady: boolean;
}

interface NativePlayerContextValue {
  /**
   * Fetch the item, negotiate the stream and present the native player.
   * Resolves false when it declined (unsupported platform, config-build
   * failure, a native throw with the player still up) so the caller can fall
   * back to the JS route. Resolves true when the request was taken,
   * including when the player was closed while it was in flight: there is
   * nothing to fall back to for an item the user just closed. A request
   * overtaken by a newer one (or a Stop) resolves true as well, before or
   * after it took the player: the newer one owns playback, and a fallback to
   * the JS route would play under it.
   */
  presentFromRequest: (
    req: PlayRequest,
    /** `item`: the server's whole answer for the item, which the player then does not fetch again. */
    options?: {
      isCurrent?: () => boolean;
      item?: BaseItemDto;
      /** A list item with media sources, enough to negotiate the first stream. */
      partialItem?: BaseItemDto;
      /** Share the full-episode lookup cache with the detail page's preparation. */
      seriesEpisode?: boolean;
    },
  ) => Promise<boolean>;
  /**
   * Build the playback config before the user taps Play. A matching
   * `presentFromRequest` consumes that result and opens the native player
   * without another item lookup, bitrate test or PlaybackInfo request.
   */
  prepareFromRequest: (
    req: PlayRequest,
    options?: {
      item?: BaseItemDto;
      partialItem?: BaseItemDto;
    },
  ) => Promise<void>;
  isActive: boolean;
}

const NativePlayerContext = createContext<NativePlayerContextValue>({
  presentFromRequest: async () => false,
  prepareFromRequest: async () => {},
  isActive: false,
});

export const useNativePlayer = (): NativePlayerContextValue =>
  useContext(NativePlayerContext);

type NativePlaybackBuild = NonNullable<
  Awaited<ReturnType<typeof buildNativePlayerConfig>>
>;

interface PreparedNativePlayback {
  key: string;
  api: Api | null;
  userId?: string;
  settings: Settings;
  language: string;
  subtitleSizeLocked: boolean;
  needsFullItem: boolean;
  createdAt: number;
  result: Promise<NativePlaybackBuild | null>;
  settled: boolean;
  resolved: NativePlaybackBuild | null;
}

interface PendingNativeShell {
  token: number;
  itemId: string;
  presentPromise: Promise<void>;
  dismissed: boolean;
  closingForFailure: boolean;
}

const PREPARED_PLAYBACK_TTL_MS = 2 * 60_000;
const PREPARED_PLAYBACK_LIMIT = 2;

const playbackPreparationKey = (req: PlayRequest) =>
  JSON.stringify([
    req.itemId,
    req.offline,
    req.audioIndex ?? null,
    req.subtitleIndex ?? null,
    req.subtitlePath ?? null,
    req.mediaSourceId ?? null,
    req.bitrateValue ?? null,
    req.playbackPositionTicks ?? null,
  ]);

const streamRequestFor = (req: PlayRequest): PlayRequest =>
  isLocalSubtitleIndex(req.subtitleIndex)
    ? { ...req, subtitleIndex: SUBTITLES_OFF }
    : req;

/** SubtitleSelectablePlayer facade over the module-level track functions. */
const nativePlayerSubtitleFacade: SubtitleSelectablePlayer = {
  getSubtitleTracks: nativePlayerGetSubtitleTracks,
  setSubtitleTrack: nativePlayerSetSubtitleTrack,
  disableSubtitles: nativePlayerDisableSubtitles,
};

/**
 * Persist a deliberate in-player track pick as the series preference (stored
 * by language — indexes differ between episode files). Client-side sidecar
 * selections carry no server-side identity and are skipped.
 */
const rememberSeriesSelection = (
  session: NativeSession,
  kind: "audio" | "subtitle",
  jellyfinIndex: number,
  settings:
    | {
        rememberAudioSelections?: boolean;
        rememberSubtitleSelections?: boolean;
      }
    | null
    | undefined,
) => {
  const item = session.item;
  if (item?.Type !== "Episode" || !item.SeriesId) return;
  // A sidecar has no server-side stream to read a language off, so there is
  // nothing to remember for the next episode.
  if (isLocalSubtitleIndex(jellyfinIndex)) return;
  if (jellyfinIndex === -1) {
    if (kind === "subtitle") {
      rememberSeriesTrackFromRow({
        item,
        kind,
        row: { kind: "off" },
        settings,
      });
    }
    return;
  }
  const streams = session.stream.mediaSource.MediaStreams;
  const row = trackRowForStream(streams, kind, jellyfinIndex);
  if (!row) return;
  rememberSeriesTrackFromRow({ item, kind, row, settings });
};

/**
 * Waits, briefly, for a native player that is closing to be gone. On iOS the
 * module keeps its session until the cross-dissolve of the closing player has
 * ended, a few hundred ms after onDismiss tore the JS session down, and
 * refuses a new player until then (Sentry REACT-NATIVE-BR). Android drops it
 * within the pass that emits onDismiss. Past the wait the present goes ahead,
 * and a refusal then is reported as before.
 */
const waitForClosingNativePlayer = async () => {
  const deadline = Date.now() + NATIVE_PLAYER_CLOSE_WAIT_MS;
  while (isNativePlayerPresented() && Date.now() < deadline) {
    await new Promise((resolve) =>
      setTimeout(resolve, NATIVE_PLAYER_CLOSE_POLL_MS),
    );
  }
};

/**
 * Auto adapting a stream it asked for, the one carried over a swap of the
 * same item or a new one, told the stream starts. None for a quality the
 * user picked, offline, in a SyncPlay group, whose members a swap would
 * hold, or with the setting off.
 */
const adaptiveAutoFor = (
  seed: NativePlayerSessionSeed,
  settings: Settings,
  carried: AdaptiveAuto | undefined,
  syncPlay: boolean,
): AdaptiveAuto | undefined => {
  if (
    seed.offline ||
    syncPlay ||
    seed.bitrateValue !== AUTO_BITRATE_VALUE ||
    settings.autoBitrateAdapt === false
  ) {
    return undefined;
  }
  const adaptive =
    carried ??
    new AdaptiveAuto({
      ceiling: seed.maxStreamingBitrate,
      ratio: autoBitrateOptions(settings).ratio,
    });
  adaptive.startStream({
    now: Date.now(),
    cap: seed.maxStreamingBitrate,
    streamBitrate: streamBitrateOf(seed.playMethod, seed.stream.mediaSource),
    mediaBitrate: seed.stream.mediaSource.Bitrate ?? undefined,
    cacheTarget: settings.mpvCacheSeconds ?? ADAPTIVE_CACHE_TARGET_SECONDS,
  });
  return adaptive;
};

// Android phone/tablet presents the native player in its own dedicated
// NativePlayerActivity that owns orientation natively, so MainActivity must
// never be rotated from JS. iOS shares a single UIWindow mask with
// expo-screen-orientation, so JS keeps syncing orientation there.
const managesNativeOrientationInJs = () =>
  !Platform.isTV && Platform.OS !== "android";

export const NativePlayerProvider: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  // Apple TV mounts the coordinator too — whether a play actually goes
  // native is decided per-request by isNativeChromeActive (the TV opt-in
  // toggle); the inner WS "Play" handler already respects it.
  const enabled =
    (isNativePlayerSupported ||
      isNativePlayerSupportedTV ||
      isNativePlayerSupportedAndroidTV) &&
    isNativePlayerModuleAvailable();

  if (!enabled) {
    // The server-initiated "Play" command still needs a handler on platforms
    // without the native player (Android, stale iOS binaries) — the app
    // advertises the "Play" command everywhere.
    return <PlayCommandRouteFallback>{children}</PlayCommandRouteFallback>;
  }

  return <NativePlayerProviderInner>{children}</NativePlayerProviderInner>;
};

/** Routes WS "Play" commands to the JS player route (pre-native behavior). */
const PlayCommandRouteFallback: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  const { subscribe } = useWebSocketContext();

  useEffect(
    () =>
      subscribe("Play", (data: unknown) => {
        const req = chooseRemotePlay(data);
        if (!req) return;
        // Someone chose this play, from another client: a new session.
        resetStillWatchingSession();
        router.push(
          `/(auth)/player/direct-player?${toDirectPlayerQuery(req)}` as any,
        );
      }),
    [subscribe],
  );

  return <>{children}</>;
};

const NativePlayerProviderInner: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { t, i18n } = useTranslation();
  const store = useStore();
  const { settings, updateSettings, pluginSettings } = useSettings();
  const { isConnected } = useNetworkStatus();
  const { lockOrientation, unlockOrientation } = useOrientation();
  const downloadUtils = useDownload();
  const revalidateProgressCache = useInvalidatePlaybackProgressCache();
  const { subscribe, clearLastMessage, retainInBackground } =
    useWebSocketContext();
  const syncPlay = useSyncPlay();
  const syncRef = useRef(syncPlay);
  syncRef.current = syncPlay;
  // TV only: a playing video holds the sign-out after inactivity, as the JS
  // player does. The controls change with the timeout setting, so they ride a
  // ref; the hold ref keeps each pause and resume to one call.
  const inactivity = useInactivity();
  const inactivityRef = useRef(inactivity);
  inactivityRef.current = inactivity;
  const holdsInactivityRef = useRef(false);
  const holdInactivity = useCallback((hold: boolean) => {
    if (holdsInactivityRef.current === hold) return;
    holdsInactivityRef.current = hold;
    if (hold) inactivityRef.current.pauseInactivityTimer();
    else inactivityRef.current.resumeInactivityTimer();
  }, []);
  const [syncBufferingReporter] = useState(
    () =>
      new NativeSyncPlayBufferingReporter((buffering) => {
        if (syncRef.current.enabled) syncRef.current.notifyBuffering(buffering);
      }),
  );
  useEffect(() => () => syncBufferingReporter.reset(), [syncBufferingReporter]);
  const [syncDisplay, setSyncDisplay] = useState<SyncPlayQueueDisplay>({});
  const nativeSyncState = useMemo(
    () => buildNativeSyncPlayState(syncPlay, syncDisplay, t),
    [syncPlay, syncDisplay, t],
  );
  const nativeSyncStateRef = useRef(nativeSyncState);
  nativeSyncStateRef.current = nativeSyncState;
  const syncIds = syncPlayLookupKey(syncPlay.playlist);
  useEffect(() => {
    let current = true;
    if (!syncIds) {
      setSyncDisplay({});
      return;
    }
    void syncPlay
      .resolveVideos(syncIds.split(","))
      .then((items) => {
        if (current)
          setSyncDisplay(
            Object.fromEntries(
              items.map((item) => [
                item.Id,
                {
                  title: item.Name || "",
                  subtitle: syncPlayQueueSubtitle(item),
                  imageUrl:
                    syncPlayQueuePosterUrl(apiRef.current, item) || undefined,
                },
              ]),
            ),
          );
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [syncIds, syncPlay.resolveVideos]);

  const sessionRef = useRef<NativeSession | null>(null);
  const playbackRetryRef = useRef<ReturnType<
    typeof createPlaybackRetry
  > | null>(null);
  const cancelPlaybackRetry = useCallback(() => {
    playbackRetryRef.current?.cancel();
    playbackRetryRef.current = null;
  }, []);
  // A measure can end after the provider is gone, its session still in the ref.
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      cancelPlaybackRetry();
    };
  }, [cancelPlaybackRetry]);
  // Counts the player's hand-offs: only the latest closes or resumes the player.
  const handOffCountRef = useRef(0);
  const reportQueue = useRef(new NativePlaybackReportQueue()).current;
  // Monotonic id per beginSession call: the config build awaits a PlaybackInfo
  // round trip, so overlapping play requests (double-fired next-episode, WS
  // Play mid-swap, fast taps) can interleave — only the newest may commit.
  const playRequestTokenRef = useRef(0);
  const queryClient = useContext(QueryClientContext);
  const preparedPlaybackRef = useRef(new Map<string, PreparedNativePlayback>());
  const pendingShellRef = useRef<PendingNativeShell | null>(null);
  const episodeListItemsRef = useRef(new Map<string, BaseItemDto>());
  const currentSeasonEpisodesRef = useRef(new Map<string, BaseItemDto>());
  const [episodeListVersion, setEpisodeListVersion] = useState(0);
  const seriesSeasonsCacheRef = useRef(new Map<string, BaseItemDto[]>());
  const [activeItem, setActiveItem] = useState<BaseItemDto | null>(null);
  const [activeDlnaContext, setActiveDlnaContext] = useState<{
    item: BaseItemDto | null;
    streamUrl: string | null;
    mediaSource: NativeSession["stream"]["mediaSource"] | null;
    offline: boolean;
  }>({
    item: null,
    streamUrl: null,
    mediaSource: null,
    offline: false,
  });
  const [isActive, setIsActive] = useState(false);
  const [sessionVersion, setSessionVersion] = useState(0);
  const outputSheetOpenRef = useRef(false);
  const dlnaPositionOverrideTicksRef = useRef<number | null>(null);
  const dlnaDevicesRef = useRef<DlnaDevice[]>(getDlnaDevices());
  const dlnaCast = useDlnaCast({
    api,
    item: activeDlnaContext.item,
    streamUrl: activeDlnaContext.streamUrl,
    mediaSource: activeDlnaContext.mediaSource,
    offline: activeDlnaContext.offline,
    getStreamContext: () => {
      const session = sessionRef.current;
      if (!session) return null;
      return {
        item: session.item,
        streamUrl: session.stream.url,
        mediaSource: session.stream.mediaSource,
        offline: session.offline,
      };
    },
    getSessionPositionTicks: () => {
      const override = dlnaPositionOverrideTicksRef.current;
      if (override !== null) return override;
      const session = sessionRef.current;
      return session ? msToTicks(session.positionMs) : 0;
    },
    pause: () => {
      void nativePlayerPause();
    },
    setPlaying: () => {},
  });
  const dlnaCastRef = useRef(dlnaCast);
  dlnaCastRef.current = dlnaCast;

  const pushDlnaDevicesToPicker = useCallback((devices: DlnaDevice[]) => {
    const activeId = dlnaCastRef.current.activeDevice?.id ?? null;
    void updateOutputPickerDlnaDevices(
      devices.map((device) => ({
        id: device.id,
        name: device.name,
        connected: device.id === activeId,
      })),
    ).catch(() => {});
  }, []);

  useEffect(() => {
    const subscription = onDlnaDevicesChanged((nextDevices) => {
      dlnaDevicesRef.current = nextDevices;
      if (!outputSheetOpenRef.current) return;
      pushDlnaDevicesToPicker(nextDevices);
    });
    return () => subscription.remove();
  }, [pushDlnaDevicesToPicker]);

  useEffect(() => {
    const subscription = onOutputPickerDismissed(() => {
      if (!outputSheetOpenRef.current) return;
      outputSheetOpenRef.current = false;
      dlnaCastRef.current.stopDiscovery();
    });
    return () => subscription.remove();
  }, []);

  const dlnaDevices = dlnaCast.devices;
  const dlnaActiveId = dlnaCast.activeDevice?.id ?? null;
  useEffect(() => {
    if (!outputSheetOpenRef.current) return;
    dlnaDevicesRef.current = dlnaDevices;
    pushDlnaDevicesToPicker(dlnaDevices);
  }, [dlnaDevices, dlnaActiveId, pushDlnaDevicesToPicker]);
  const nativePipRef = useRef(false);
  // How the last session's player closed, for a request that was meant to
  // swap into it (beginSession).
  const lastDismissalRef = useRef<{
    session: NativeSession;
    reason: NativePlayerDismissReason;
  } | null>(null);

  useEffect(() => {
    if (isActive && syncPlay.enabled && isNativePlayerSyncPlayAvailable())
      return retainInBackground();
  }, [isActive, syncPlay.enabled, retainInBackground]);

  useEffect(() => {
    if (isActive && isNativePlayerSyncPlayAvailable())
      void updateNativePlayerSyncPlay(nativeSyncState).catch(() => {});
  }, [isActive, nativeSyncState]);

  // Dropped from the group (socket lost, playback failed) the player is left
  // paused with no SyncPlay state to carry the reason, so it is said here.
  // Only an error that arrives while the player is up: one left behind by
  // the sheet says nothing about a video played later.
  const noticedSyncErrorRef = useRef<string | null>(null);
  useEffect(() => {
    const error = syncPlay.error;
    if (
      isActive &&
      !syncPlay.enabled &&
      error &&
      error !== noticedSyncErrorRef.current
    )
      void nativePlayerShowNotice(error);
    noticedSyncErrorRef.current = error;
  }, [isActive, syncPlay.enabled, syncPlay.error]);

  useEffect(() => {
    if (!isNativePlayerSyncPlayAvailable()) return;
    let commandId = 0;
    return syncPlay.registerPlayer({
      // MPV releases its file at EOF; queue restarts need a fresh stream and
      // session identity even when another entry refers to the same media.
      reloadOnQueueRestart: true,
      getState: () => {
        const session = sessionRef.current;
        return {
          itemId: session?.item.Id || null,
          positionTicks: session ? Math.round(session.positionMs * 10_000) : 0,
          isPlaying: session?.isPlaying ?? false,
          isReady: !!session && !session.awaitingLoad && session.isReady,
          isBuffering: session?.isBuffering ?? false,
          // The native player leaves a Seek on a channel unapplied.
          canSeek: !isLiveTvItem(session?.item),
        };
      },
      pause: async () => {
        await nativePlayerPause();
      },
      resume: async () => {
        await nativePlayerPlay();
      },
      seek: async (ticks) => {
        const session = sessionRef.current;
        if (isLiveTvItem(session?.item)) return;
        if (session) session.positionMs = ticks / 10_000;
        await nativePlayerSeekTo(ticks / 10_000_000);
      },
      stop: async () => {
        ++playRequestTokenRef.current;
        await dismissNativePlayer();
      },
      cancelScheduledCommands: () => {
        void cancelNativePlayerSyncPlayCommands().catch(() => {});
      },
      scheduleCommand: async (command, executeAtMs) => {
        if (command.Command === "Stop") ++playRequestTokenRef.current;
        if (command.Command === "Stop" && !sessionRef.current) return;
        const applied = await applyNativePlayerSyncPlayCommand({
          commandId: String(++commandId),
          groupId: command.GroupId,
          playlistItemId:
            command.PlaylistItemId ||
            syncRef.current.currentPlaylistItemId ||
            "",
          command: command.Command,
          executeAtMs,
          positionSec: (command.PositionTicks || 0) / 10_000_000,
        });
        if (!applied) throw new Error("Native SyncPlay command canceled");
      },
    });
  }, [syncPlay.registerPlayer]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (
        state !== "background" ||
        !syncRef.current.enabled ||
        // Nobody waits for a member who is not watching, so there is nothing
        // to step out of. A socket lost in the background is rejoined.
        !syncRef.current.watching ||
        nativePipRef.current ||
        // Native lifecycle callbacks can distinguish PiP from a real stop.
        // AppState reaches background before Android's PiP event reaches JS.
        (sessionRef.current && isNativePlayerSyncPlayAvailable())
      )
        return;
      void syncRef.current.suspendGroup().catch(() => {});
      void nativePlayerPause().catch(() => {});
    });
    return () => subscription.remove();
  }, []);

  const playbackManager = usePlaybackManager({
    item: activeItem,
    isOffline: sessionRef.current?.offline ?? false,
  });
  const shuffleActive = playbackManager.shuffleActive === true;
  const isAdjacentLoading = playbackManager.isAdjacentLoading === true;
  const fallbackNextItem = useMemo(() => {
    if (shuffleActive) return null;
    void episodeListVersion;
    return resolveNextEpisodeFromMap(
      activeItem?.Id,
      currentSeasonEpisodesRef.current,
    );
  }, [activeItem?.Id, episodeListVersion, shuffleActive]);
  const effectiveNextItem =
    playbackManager.nextItem ?? (shuffleActive ? null : fallbackNextItem);

  // usePlaybackManager returns a fresh object per render; handlers below live
  // in refs, so mirror the pieces they need (same pattern as direct-player).
  const saveLocalProgressRef = useRef(
    playbackManager.saveLocalPlaybackProgress,
  );
  const reportRemoteProgressRef = useRef(
    playbackManager.reportRemotePlaybackProgress,
  );
  const nextItemRef = useRef<BaseItemDto | null>(effectiveNextItem);
  const previousItemRef = useRef<BaseItemDto | null>(
    playbackManager.previousItem,
  );
  const shuffleActiveRef = useRef(shuffleActive);
  const activeItemIdRef = useRef<string | undefined>(activeItem?.Id);
  useEffect(() => {
    saveLocalProgressRef.current = playbackManager.saveLocalPlaybackProgress;
    reportRemoteProgressRef.current =
      playbackManager.reportRemotePlaybackProgress;
    nextItemRef.current = effectiveNextItem;
    previousItemRef.current = playbackManager.previousItem;
    shuffleActiveRef.current = shuffleActive;
    activeItemIdRef.current = activeItem?.Id;
  });

  const resolveSessionNextItem = useCallback(
    (session: NativeSession): BaseItemDto | null => {
      const fromManager =
        activeItemIdRef.current === session.item.Id
          ? nextItemRef.current
          : null;
      if (fromManager?.Id && fromManager.Id !== session.item.Id) {
        return fromManager;
      }
      if (shuffleActiveRef.current) return null;
      return resolveNextEpisodeFromMap(
        session.item.Id,
        currentSeasonEpisodesRef.current,
      );
    },
    [],
  );

  // Decides where a matched alternate version starts, see
  // getAdjacentStartTicks. Whatever is cached will do: a server does not go
  // back a major version.
  const serverVersion = useServerVersion({
    staleTime: Number.POSITIVE_INFINITY,
  });
  const serverVersionRef = useRef(serverVersion);
  const apiRef = useRef(api);
  const settingsRef = useRef(settings);
  const pluginSettingsRef = useRef(pluginSettings);
  const userRef = useRef(user);
  const isConnectedRef = useRef(isConnected);
  useEffect(() => {
    serverVersionRef.current = serverVersion;
    apiRef.current = api;
    settingsRef.current = settings;
    pluginSettingsRef.current = pluginSettings;
    userRef.current = user;
    isConnectedRef.current = isConnected;
  });

  // Remote subtitle search/download for the native search sheet (Jellyfin
  // server plugin first, client-side OpenSubtitles fallback when an API key
  // is configured — same backend logic as the TV subtitle modal).
  const remoteSubtitles = useRemoteSubtitles({
    itemId: activeItem?.Id ?? "",
    item: activeItem ?? ({} as BaseItemDto),
  });
  const remoteSubtitlesRef = useRef(remoteSubtitles);
  useEffect(() => {
    remoteSubtitlesRef.current = remoteSubtitles;
  });

  // MARK: - Session reporting

  const buildProgressInfo = useCallback(
    (session: NativeSession): PlaybackProgressInfo => ({
      ItemId: session.item.Id!,
      // Live selections so server-side session/resume state reflects
      // mid-playback track changes; 0 is valid, -1 means "off".
      AudioStreamIndex: session.currentAudioIndex,
      SubtitleStreamIndex: session.currentSubtitleIndex,
      MediaSourceId: session.mediaSourceId,
      PositionTicks: msToTicks(session.positionMs),
      IsPaused: !session.isPlaying,
      PlayMethod: session.playMethod,
      PlaySessionId: session.stream.sessionId,
      IsMuted: session.isMuted,
      // A channel has nowhere to seek to: other devices offer no bar for it.
      CanSeek: !isLiveTvItem(session.item),
      RepeatMode: syncRef.current.enabled
        ? syncRef.current.repeatMode
        : RepeatMode.RepeatNone,
      PlaybackOrder:
        syncRef.current.enabled && syncRef.current.shuffleMode === "Shuffle"
          ? PlaybackOrder.Shuffle
          : PlaybackOrder.Default,
    }),
    [],
  );

  const reportPlaybackStart = useCallback(
    (session: NativeSession) => {
      const currentApi = apiRef.current;
      // Gate on connectivity, not on the offline flag: a downloaded item
      // played with the server reachable still reports (direct-player.tsx).
      if (!currentApi || !isConnectedRef.current) return;
      const playbackStartInfo = {
        ...buildProgressInfo(session),
        // The stream just resolved; describe the session that is starting
        // (autoplay) instead of "paused at 0:00".
        IsPaused: syncRef.current.enabled || session.retry?.autoplay === false,
        PositionTicks: session.startTicks,
      };
      const playstate = getSessionApi(currentApi);
      reportQueue
        .enqueue(session, "start", playbackStartInfo, (info, signal) =>
          playstate.reportPlaybackStart(
            { playbackStartInfo: info },
            { signal },
          ),
        )
        .catch((error) => {
          writeToLog(
            "ERROR",
            "NativePlayer reportPlaybackStart failed",
            error instanceof Error ? error.message : String(error),
          );
        });
    },
    [buildProgressInfo, reportQueue],
  );

  const reportNativeProgress = useCallback(
    (session: NativeSession, info: PlaybackProgressInfo, final = false) => {
      // The downloads database is written here, not in the queue: the resume
      // position of a downloaded item must not wait for a server that has
      // stopped answering.
      saveLocalProgressRef.current(info);
      return reportQueue.enqueue(
        session,
        final ? "final-progress" : "progress",
        info,
        reportRemoteProgressRef.current,
      );
    },
    [reportQueue],
  );

  const releaseLiveStream = useCallback(
    (
      session: Pick<NativeSession, "stream" | "offline"> & {
        liveStreamReleased?: boolean;
      },
    ) => {
      const liveStreamId = session.stream.mediaSource?.LiveStreamId;
      const currentApi = apiRef.current;
      if (!liveStreamId || !currentApi || session.offline) return;
      // Once per negotiation: a swap, its failure path and the teardown can
      // all reach here for the same session, and the server counts one
      // reference per negotiation on a stream it shares between sessions.
      // A close that got no answer is retried inside closeLiveStream; one the
      // server answered is never sent again, even when it failed.
      if (session.liveStreamReleased) return;
      session.liveStreamReleased = true;
      closeLiveStream(currentApi, liveStreamId).catch(() => {});
    },
    [],
  );

  const reportPlaybackStopped = useCallback(
    async (session: NativeSession, positionTicks?: number) => {
      reportQueue.closeSession(session);
      const currentApi = apiRef.current;
      if (!session.item.Id || !currentApi || !isConnectedRef.current) return;
      // No start report went out for a session that never committed; a stop
      // would still overwrite the item's resume position on the server.
      if (!session.committed) return;
      // Dedupe per session: dismissal and stream replacement can both try to
      // close the same session (sessionId, or item id for downloads).
      const stopKey = session.stream.sessionId || session.item.Id;
      if (session.reportedStopKey === stopKey) return;
      session.reportedStopKey = stopKey;
      const playbackStopInfo = {
        ItemId: session.item.Id,
        MediaSourceId: session.mediaSourceId,
        PositionTicks: positionTicks ?? msToTicks(session.positionMs),
        PlaySessionId: session.stream.sessionId || undefined,
        // No LiveStreamId: releaseLiveStream gives the session's reference
        // back after every stop report. Named here, the stream is released
        // a second time, and a channel's stream is shared, so that cuts it
        // from under another device on the channel, or a swap's new stream.
      };
      const playstate = getSessionApi(currentApi);
      try {
        await reportQueue.enqueue(
          session,
          "stop",
          playbackStopInfo,
          (info, signal) =>
            playstate.reportPlaybackStopped(
              { playbackStopInfo: info },
              { signal },
            ),
        );
      } catch (error) {
        // Un-mark so a later teardown path can retry.
        if (session.reportedStopKey === stopKey) {
          session.reportedStopKey = null;
        }
        writeToLog(
          "ERROR",
          "NativePlayer reportPlaybackStopped failed",
          error instanceof Error ? error.message : String(error),
        );
      }
    },
    [reportQueue],
  );

  // MARK: - Aux data pushes (segments / next episode / episode list)

  const pushSegments = useCallback(async (session: NativeSession) => {
    try {
      const currentApi = apiRef.current;
      let segments: SegmentBuckets;
      if (session.offline && session.downloadedItem) {
        segments = getSegmentsForItem(session.downloadedItem);
      } else if (currentApi && session.item.Id) {
        segments = await fetchAndParseSegments(session.item.Id, currentApi);
      } else {
        return;
      }
      if (sessionRef.current !== session) return;
      session.serverSegments = segments;

      // The skip modes are resolved here rather than natively, so the native
      // player never reads settings and stays in step with the JS players.
      const durationSec =
        session.durationSec ??
        (session.item.RunTimeTicks
          ? ticksToSeconds(session.item.RunTimeTicks)
          : undefined);
      const manualSkip = getSkipIntroOutroConfig(session.item);
      const merged = mergeSegmentsWithManualSkip(
        segments,
        manualSkip,
        durationSec,
      );
      const mapped = toNativeSegments(merged.segments, settingsRef.current, {
        introSkipMode: merged.introSkipModeOverride,
        outroSkipMode: merged.outroSkipModeOverride,
      });
      await updateNativePlayerSegments(mapped);
    } catch {
      // Segments are progressive enhancement — never fail playback for them.
    }
  }, []);

  // Sessions whose countdown already advanced; see onNextEpisodeRequested.
  const [countdownAdvanced] = useState(() => new WeakSet<NativeSession>());
  const countdownAdvancedRef = useRef(countdownAdvanced);
  // Items whose subtitles a background warm already started; one negotiation
  // per item, not one per payload push.
  const warmedSubtitleItemIdsRef = useRef(new Set<string>());

  const buildNextEpisodePayload = useCallback(
    (
      session: NativeSession,
      next: BaseItemDto,
      options?: { warmSubtitles?: boolean },
    ): NativePlayerNextEpisode => {
      const currentSettings = settingsRef.current;
      const autoplayWanted = currentSettings?.autoPlayNextEpisode !== false;
      // The swap attaches sidecars already in the cache at config time and
      // fetches the rest after the player is up; warming now means the next
      // episode's subtitle shows from its first frame instead of a few seconds
      // in. Best effort and once per item.
      const api = apiRef.current;
      // Only the ExoPlayer engine uses this cache (mpv fetches its own sidecars).
      if (
        options?.warmSubtitles !== false &&
        api &&
        !session.offline &&
        !syncRef.current.enabled &&
        getActivePlayerType(currentSettings) === "exoplayer" &&
        next.Id &&
        !warmedSubtitleItemIdsRef.current.has(next.Id)
      ) {
        const nextId = next.Id;
        warmedSubtitleItemIdsRef.current.add(nextId);
        // Resolved as playAdjacentItem resolves the swap (version matched to
        // the playing one, tracks carried, the session's bitrate cap), so the
        // warm negotiates the very source and sidecars the swap will ask for.
        const nextSettings = getDefaultPlaySettings(next, currentSettings, {
          indexes: {
            subtitleIndex: session.currentSubtitleIndex,
            audioIndex: session.currentAudioIndex,
          },
          source: session.stream.mediaSource,
          offline: session.offline,
        });
        void warmUpcomingSubtitles({
          api,
          item: next,
          userId: userRef.current?.Id,
          mediaSourceId: nextSettings.mediaSource?.Id,
          audioStreamIndex: nextSettings.audioIndex,
          subtitleStreamIndex: nextSettings.subtitleIndex,
          maxStreamingBitrate: session.maxStreamingBitrate,
          deviceProfile: generateDeviceProfile({
            player: getActivePlayerType(currentSettings),
            audioMode: currentSettings?.audioTranscodeMode,
          }),
        }).then((complete) => {
          // A sidecar is still off disk: the next payload push tries again.
          if (!complete) warmedSubtitleItemIdsRef.current.delete(nextId);
        });
      }
      // Decided once per episode, against its projected end at 1x. A pause
      // makes the prompt come an episode late; a faster speed can bring it
      // early.
      const stillWatchingRequired =
        autoplayWanted &&
        decideStillWatchingOnce(session.item.Id ?? "", () =>
          isStillWatchingDueAtEnd({
            preset: currentSettings?.stillWatchingPreset,
            // The playing version's runtime: another cut ends elsewhere.
            remainingMs:
              ticksToMs(
                getPlayingRunTimeTicks(
                  session.item,
                  session.stream.mediaSource,
                ),
              ) - session.positionMs,
            // The native chrome reports no touches to JS, so idle time is
            // unknown and only the episode count can trip the prompt.
            tracksInput: false,
          }),
        );
      const autoplayAllowed = autoplayWanted && !stillWatchingRequired;
      const epNumber =
        next.ParentIndexNumber !== undefined && next.IndexNumber !== undefined
          ? `S${next.ParentIndexNumber}E${next.IndexNumber}`
          : undefined;
      return {
        itemId: next.Id ?? "",
        title: next.Name ?? "",
        subtitle: [next.SeriesName, epNumber].filter(Boolean).join(" · "),
        imageUrl:
          getItemImageUrl(apiRef.current, next, "primary", {
            width: 300,
            pixels: true,
          }) ?? undefined,
        countdownSeconds: autoplayAllowed ? NEXT_EPISODE_COUNTDOWN_SECONDS : 0,
        // Autoplay would have run but the session is long enough to ask:
        // EOF shows the "Still watching?" card instead.
        stillWatchingRequired,
      };
    },
    [],
  );

  const mapEpisodeListItems = useCallback(
    (
      episodes: BaseItemDto[],
      currentItemId?: string | null,
    ): NativePlayerEpisodeListItem[] =>
      episodes
        .filter((ep) => ep.LocationType !== "Virtual")
        .map((ep) => ({
          itemId: ep.Id ?? "",
          title: ep.Name ?? "",
          indexNumber: ep.IndexNumber ?? undefined,
          imageUrl:
            getItemImageUrl(apiRef.current, ep, "primary", {
              width: 300,
              pixels: true,
            }) ?? undefined,
          runtime: runtimeTicksToSeconds(ep.RunTimeTicks) || undefined,
          overview: ep.Overview || undefined,
          played: Boolean(ep.UserData?.Played),
          progressPercent: ep.UserData?.PlayedPercentage ?? 0,
          isCurrent: ep.Id === currentItemId,
        })),
    [],
  );

  const pushEpisodeList = useCallback(
    async (session: NativeSession) => {
      const item = session.item;
      if (item.Type !== "Episode" || !item.SeriesId) {
        episodeListItemsRef.current.clear();
        currentSeasonEpisodesRef.current.clear();
        setEpisodeListVersion((version) => version + 1);
        await Promise.all([
          updateNativePlayerEpisodeSeasons([]),
          updateNativePlayerEpisodeList([]),
        ]);
        return;
      }
      const seriesId = item.SeriesId;
      const mapOnlineSeasons = (
        rawSeasons: BaseItemDto[],
      ): NativePlayerEpisodeSeason[] =>
        [...rawSeasons]
          .sort(
            (a, b) => Number(a.IndexNumber ?? 0) - Number(b.IndexNumber ?? 0),
          )
          .map((season) => {
            const seasonId = season.Id ?? "";
            const isCurrent = Boolean(
              (item.SeasonId && season.Id === item.SeasonId) ||
                (item.ParentIndexNumber != null &&
                  season.IndexNumber === item.ParentIndexNumber),
            );
            return {
              seasonId,
              label: seasonLabel(t, season.Name, season.IndexNumber),
              indexNumber: season.IndexNumber ?? undefined,
              isCurrent,
            };
          })
          .filter((season) => season.seasonId.length > 0);

      if (session.offline) {
        try {
          const downloaded = downloadUtils.getDownloadedItems();
          const seasonNumbers = getDownloadedSeasonNumbers(
            downloaded,
            seriesId,
          );
          const seasons: NativePlayerEpisodeSeason[] = seasonNumbers.map(
            (seasonNumber) => ({
              seasonId: String(seasonNumber),
              label: seasonLabel(t, undefined, seasonNumber),
              indexNumber: seasonNumber,
              isCurrent: item.ParentIndexNumber === seasonNumber,
            }),
          );
          const episodes =
            typeof item.ParentIndexNumber === "number"
              ? getDownloadedEpisodesForSeason(
                  downloaded,
                  seriesId,
                  item.ParentIndexNumber,
                )
              : (downloaded ?? [])
                  .filter((d) => d.item.SeriesId === seriesId)
                  .map((d) => d.item as BaseItemDto)
                  .sort(
                    (a, b) =>
                      (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0) ||
                      (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0),
                  );
          if (sessionRef.current !== session) return;
          const nextEpisodeItems = new Map<string, BaseItemDto>();
          for (const episode of episodes) {
            if (episode.LocationType === "Virtual" || !episode.Id) continue;
            nextEpisodeItems.set(episode.Id, episode);
          }
          episodeListItemsRef.current = nextEpisodeItems;
          currentSeasonEpisodesRef.current = new Map(nextEpisodeItems);
          setEpisodeListVersion((version) => version + 1);
          const mapped = mapEpisodeListItems(episodes, item.Id);
          await updateNativePlayerEpisodeSeasons(seasons);
          await updateNativePlayerEpisodeList(mapped);
        } catch {
          // Episode list is progressive enhancement.
        }
        return;
      }

      const currentApi = apiRef.current;
      if (!currentApi) return;
      const showApi = getShowApi(currentApi);
      const userId = userRef.current?.Id;

      // Push current season's episodes immediately when ready without waiting on seasons.
      const pushEpisodesTask = (async () => {
        try {
          const episodesRes = await showApi.getEpisodes({
            seriesId,
            seasonId: item.SeasonId ?? undefined,
            userId,
            enableUserData: true,
            fields: ["Overview", "MediaSources", "MediaStreams", "Trickplay"],
          });
          if (sessionRef.current !== session) return;
          const episodes = episodesRes.data.Items ?? [];
          const nextEpisodeItems = new Map<string, BaseItemDto>();
          for (const episode of episodes) {
            if (episode.LocationType === "Virtual" || !episode.Id) continue;
            nextEpisodeItems.set(episode.Id, episode);
          }
          episodeListItemsRef.current = nextEpisodeItems;
          currentSeasonEpisodesRef.current = new Map(nextEpisodeItems);
          setEpisodeListVersion((version) => version + 1);
          await updateNativePlayerEpisodeList(
            mapEpisodeListItems(episodes, item.Id),
          );
        } catch {
          // Episode list is progressive enhancement.
        }
      })();

      // Resolve seasons independently and reuse cached series seasons across episode switches.
      const pushSeasonsTask = (async () => {
        try {
          const cacheKey = `${currentApi.basePath}|${userId ?? ""}|${seriesId}`;
          const cached =
            seriesSeasonsCacheRef.current.get(cacheKey) ??
            queryClient?.getQueryData<BaseItemDto[]>(["seasons", seriesId]);
          if (cached && cached.length > 0) {
            seriesSeasonsCacheRef.current.set(cacheKey, cached);
            await updateNativePlayerEpisodeSeasons(mapOnlineSeasons(cached));
            return;
          }
          const seasonsRes = await showApi.getSeasons({
            seriesId,
            userId,
            fields: [
              "ItemCounts",
              "PrimaryImageAspectRatio",
              "CanDelete",
              "MediaSourceCount",
            ],
          });
          if (sessionRef.current !== session) return;
          const rawSeasons = seasonsRes.data.Items ?? [];
          if (rawSeasons.length > 0) {
            seriesSeasonsCacheRef.current.set(cacheKey, rawSeasons);
          }
          await updateNativePlayerEpisodeSeasons(mapOnlineSeasons(rawSeasons));
        } catch {
          // Season selector is progressive enhancement.
        }
      })();

      await Promise.all([pushEpisodesTask, pushSeasonsTask]);
    },
    [downloadUtils, mapEpisodeListItems, queryClient, t],
  );

  // Push the next-episode preview whenever the adjacent-items query resolves.
  useEffect(() => {
    const session = sessionRef.current;
    if (!isActive || !session) return;
    if (activeItem?.Id !== session.item.Id) return;
    if (syncRef.current.enabled) {
      void updateNativePlayerNextEpisode(null);
      return;
    }
    const next = effectiveNextItem;
    if (next?.Id && next.Id !== session.item.Id) {
      void updateNativePlayerNextEpisode(
        buildNextEpisodePayload(session, next),
      );
    } else if (!isAdjacentLoading) {
      void updateNativePlayerNextEpisode(null);
    }
  }, [
    activeItem?.Id,
    effectiveNextItem,
    isAdjacentLoading,
    isActive,
    sessionVersion,
    settings?.autoPlayNextEpisode,
    settings?.stillWatchingPreset,
    buildNextEpisodePayload,
    syncPlay.enabled,
  ]);

  // MARK: - Track selection

  const applySubtitleSelection = useCallback(
    async (session: NativeSession, jellyfinIndex: number) => {
      const subtitleStreams = session.stream.mediaSource.MediaStreams?.filter(
        (s) => s.Type === "Subtitle",
      );
      return applyMpvSubtitleSelection(nativePlayerSubtitleFacade, {
        subtitleStreams,
        jellyfinSubtitleIndex: jellyfinIndex,
        getExpectedExternalUrl: (s) =>
          getExternalSubtitleUrl(s, {
            offline: session.offline,
            basePath: apiRef.current?.basePath,
          }),
      });
    },
    [],
  );

  const pushTrackMenus = useCallback(
    (session: NativeSession) => {
      void updateNativePlayerTrackMenus(
        buildTrackMenus({
          mediaSource: session.stream.mediaSource,
          audioIndex: session.currentAudioIndex,
          // While the local sidecar is active no server stream (nor "Off")
          // may show a checkmark — a sidecar index matches no server row.
          subtitleIndex: session.localSubtitle?.active
            ? localSubtitleIndex(0)
            : session.currentSubtitleIndex,
          offline: session.offline,
          downloadedItem: session.downloadedItem,
          offLabel: buildNativePlayerStrings(t).off ?? "None",
          originalLabel: t("common.original_audio"),
          qualityLabel: (bitrate) => bitrateLabel(t, bitrate),
          bitrateValue: session.bitrateValue,
          trackTags: trackTagLabels(t),
          localSubtitle: session.localSubtitle
            ? {
                label: session.localSubtitle.label,
                selected: session.localSubtitle.active,
              }
            : undefined,
        }),
      );
    },
    [t],
  );

  // MARK: - Background sidecar delivery

  /**
   * Apply the outcome of one sidecar fetch. A landing after tracks are ready
   * is side-loaded and selected natively without reloading the stream
   * (`onTracksReady` does not fire again for it); an earlier landing is left
   * for `onTracksReady` because the engine drops adds before its load finishes.
   * A miss turns the selection off so the row stays unchecked in the menu for a
   * later re-pick. A selection the user already moved away from leaves the
   * cached file in place and changes nothing.
   */
  const settleSubtitleDelivery = useCallback(
    async (
      session: NativeSession,
      jellyfinIndex: number,
      fileUrl: string | null,
    ) => {
      if (sessionRef.current !== session) return;
      if (
        session.localSubtitle?.active ||
        session.currentSubtitleIndex !== jellyfinIndex
      ) {
        return;
      }
      if (fileUrl) {
        // The engine drops addSubtitleFile before its load enumerates tracks;
        // DeliveryUrl already points at the cached file so onTracksReady attaches it.
        if (!session.subtitleTracksReady) return;
        await nativePlayerAddExternalSubtitle(fileUrl);
        return;
      }
      const target = session.stream.mediaSource.MediaStreams?.find(
        (s) => s.Index === jellyfinIndex,
      );
      if (target?.DeliveryMethod === "External" && !target.DeliveryUrl) {
        session.currentSubtitleIndex = SUBTITLES_OFF;
        await applySubtitleSelection(session, SUBTITLES_OFF);
        pushTrackMenus(session);
      }
    },
    [applySubtitleSelection, pushTrackMenus],
  );

  /**
   * Fetch one delivery-plan sidecar and settle it. Deduplicates against an
   * identical fetch (initial delivery vs re-pick) via the in-flight list, and
   * serializes behind any other fetch of this session so first-time server
   * extraction never races with itself. When `retry` is set (the session's own
   * subtitle), a first failure retries once while that index stays selected.
   */
  const deliverOneSubtitle = useCallback(
    async (
      session: NativeSession,
      jellyfinIndex: number,
      remoteUrl: string,
      options?: { retry?: boolean },
    ) => {
      if (session.subtitleDeliveryInFlight.includes(jellyfinIndex)) return;
      const sub = session.stream.mediaSource.MediaStreams?.find(
        (s) => s.Type === "Subtitle" && s.Index === jellyfinIndex,
      );
      const api = apiRef.current;
      if (!sub || !api) return;
      session.subtitleDeliveryInFlight.push(jellyfinIndex);
      const attempts = options?.retry ? 2 : 1;
      const run = session.subtitleDeliveryTail.then(async () => {
        let fileUrl: string | null = null;
        for (let attempt = 0; attempt < attempts; attempt++) {
          // A close or swap while this fetch waited its turn abandons it: the
          // session it was picked for is gone, so the download would buy
          // nothing.
          if (sessionRef.current !== session) return;
          if (
            attempt > 0 &&
            (session.localSubtitle?.active ||
              session.currentSubtitleIndex !== jellyfinIndex)
          ) {
            return;
          }
          fileUrl = await fetchExternalSubtitle({
            sub,
            item: session.item,
            api,
            mediaSourceId: session.stream.mediaSource.Id,
            url: remoteUrl,
            timeoutMs: SUBTITLE_BACKGROUND_PER_SUBTITLE_MS,
          });
          if (fileUrl) break;
        }
        if (sessionRef.current !== session) return;
        await settleSubtitleDelivery(session, jellyfinIndex, fileUrl);
      });
      // A failed fetch must not wedge the queue for the rest of the session.
      session.subtitleDeliveryTail = run.catch(() => undefined);
      try {
        await run;
      } finally {
        session.subtitleDeliveryInFlight =
          session.subtitleDeliveryInFlight.filter(
            (index) => index !== jellyfinIndex,
          );
      }
    },
    [settleSubtitleDelivery],
  );

  /**
   * Fetch only the session's current subtitle after the player is up, with one
   * retry for slow first-time server extraction. Other plan entries stay in
   * `subtitleDelivery.remoteUrls` until the user picks them, avoiding extra
   * server extractions while the video fills its first buffer.
   */
  const deliverPendingSubtitles = useCallback(
    async (session: NativeSession) => {
      if (sessionRef.current !== session) return;
      const index = session.currentSubtitleIndex;
      const remoteUrl = session.subtitleDelivery?.remoteUrls?.[index];
      if (!remoteUrl) return;
      await deliverOneSubtitle(session, index, remoteUrl, { retry: true });
    },
    [deliverOneSubtitle],
  );

  // MARK: - Present / load

  const buildNativePlayback = useCallback(
    (
      req: PlayRequest,
      options: {
        item?: BaseItemDto;
        partialItem?: BaseItemDto;
        seriesEpisode?: boolean;
        maxStreamingBitrate?: { value: number | undefined };
        linkInUse?: boolean;
        snapshot?: {
          api: Api | null;
          userId?: string;
          settings: Settings;
          subtitleSizeLocked: boolean;
        };
      },
    ) => {
      const snapshot = options.snapshot ?? {
        api: apiRef.current,
        userId: userRef.current?.Id,
        settings: settingsRef.current,
        subtitleSizeLocked:
          pluginSettingsRef.current?.subtitleSize?.locked === true,
      };
      return buildNativePlayerConfig({
        api: snapshot.api,
        userId: snapshot.userId,
        settings: snapshot.settings,
        subtitleSizeLocked: snapshot.subtitleSizeLocked,
        req,
        getDownloadedItemById: downloadUtils.getDownloadedItemById,
        strings: buildNativePlayerStrings(t),
        originalLabel: t("common.original_audio"),
        qualityLabel: (bitrate) => bitrateLabel(t, bitrate),
        trackTags: trackTagLabels(t),
        item: options.item ?? options.partialItem,
        episodeQueryClient:
          options.seriesEpisode && !options.item && !options.partialItem
            ? queryClient
            : undefined,
        maxStreamingBitrate: options.maxStreamingBitrate,
        linkInUse: options.linkInUse,
        outputPickerStrings: buildOutputPickerStrings(t),
      });
    },
    [downloadUtils.getDownloadedItemById, queryClient, t],
  );

  const hydrateSessionItem = useCallback(
    async (
      session: NativeSession,
      sourceApi: Api | null,
      sourceUserId: string | undefined,
    ) => {
      const itemId = session.item.Id;
      if (!sourceApi || !sourceUserId || !itemId || session.offline) return;
      try {
        const fullItem = await getUserItemData({
          api: sourceApi,
          userId: sourceUserId,
          itemId,
        });
        if (!fullItem || fullItem.Id !== itemId) return;
        if (!aliveRef.current || sessionRef.current !== session) return;
        const definedFullItem = Object.fromEntries(
          Object.entries(fullItem).filter(([, value]) => value !== undefined),
        ) as BaseItemDto;
        const hydrated: BaseItemDto = {
          ...session.item,
          ...definedFullItem,
          Id: itemId,
        };
        session.item = hydrated;
        session.needsFullItem = false;
        setActiveItem(hydrated);
        void updateNativePlayerMetadata(buildMetadata(hydrated, sourceApi));
        void updateNativePlayerChapters(buildNativeChapters(hydrated));
        void updateNativePlayerTrickplay(
          buildTrickplayDescriptor(hydrated, {
            api: sourceApi,
            offline: false,
            downloadedItem: null,
            mediaSourceId: session.stream.mediaSource.Id,
          }) ?? null,
        );
      } catch (error) {
        writeToLog("WARN", "NativePlayer item refresh failed", {
          itemId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [],
  );

  const subtitleSizeLocked = pluginSettings?.subtitleSize?.locked === true;

  const prepareFromRequest = useCallback(
    (
      req: PlayRequest,
      options?: { item?: BaseItemDto; partialItem?: BaseItemDto },
    ): Promise<void> => {
      const currentUserId = user?.Id;
      if (
        !settings ||
        !isNativeChromeActive(settings) ||
        req.offline ||
        !api ||
        !currentUserId ||
        sessionRef.current
      ) {
        return Promise.resolve();
      }
      const key = playbackPreparationKey(req);
      const now = Date.now();
      const entries = preparedPlaybackRef.current;
      for (const [entryKey, entry] of entries) {
        if (
          now - entry.createdAt >= PREPARED_PLAYBACK_TTL_MS ||
          entry.api !== api ||
          entry.userId !== currentUserId ||
          entry.settings !== settings ||
          entry.language !== i18n.language ||
          entry.subtitleSizeLocked !== subtitleSizeLocked
        ) {
          entries.delete(entryKey);
        }
      }
      const existing = entries.get(key);
      if (existing) return existing.result.then(() => undefined);
      const entry: PreparedNativePlayback = {
        key,
        api,
        userId: currentUserId,
        settings,
        language: i18n.language,
        subtitleSizeLocked,
        needsFullItem: !options?.item && !!options?.partialItem,
        createdAt: now,
        result: Promise.resolve(null),
        settled: false,
        resolved: null,
      };
      entry.result = buildNativePlayback(streamRequestFor(req), {
        item: options?.item,
        partialItem: options?.partialItem,
        seriesEpisode: true,
        snapshot: {
          api,
          userId: currentUserId,
          settings,
          subtitleSizeLocked,
        },
      })
        .then((built) => {
          entry.settled = true;
          entry.resolved = built;
          return built;
        })
        .catch((error) => {
          entry.settled = true;
          entry.resolved = null;
          writeToLog("WARN", "Native playback preparation failed", {
            itemId: req.itemId,
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        });
      entries.set(key, entry);
      while (entries.size > PREPARED_PLAYBACK_LIMIT) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey === undefined) break;
        entries.delete(oldestKey);
      }
      return entry.result.then(() => undefined);
    },
    [
      api,
      buildNativePlayback,
      i18n.language,
      settings,
      subtitleSizeLocked,
      user?.Id,
    ],
  );

  const beginSession = useCallback(
    async (
      req: PlayRequest,
      options: {
        item?: BaseItemDto;
        partialItem?: BaseItemDto;
        replace: boolean;
        seriesEpisode?: boolean;
        /** The session a swap is for, when the caller holds it. */
        over?: NativeSession;
        isCurrent?: () => boolean;
        /** The cap of a same-item, same-quality swap, see the builder. */
        maxStreamingBitrate?: { value: number | undefined };
        /** Auto adapting the stream this swap replaces. */
        adaptive?: AdaptiveAuto;
        /** Asked by Auto, not by the user: not worth holding a SyncPlay group. */
        byAuto?: boolean;
        retry?: NativePlaybackRetry;
      },
    ): Promise<boolean> => {
      const currentSettings = settingsRef.current;
      if (!currentSettings) return false;
      // Another session took the player before this swap got here (an episode
      // picked while its item was still being fetched, the player closed and
      // something else played): it is not this swap's to replace, nor to win
      // the play request token from.
      if (
        options.over &&
        sessionRef.current &&
        sessionRef.current !== options.over
      ) {
        return true;
      }
      if (!options.retry) {
        if (options.byAuto && playbackRetryRef.current) return false;
        cancelPlaybackRetry();
      }
      syncBufferingReporter.reset();
      const token = ++playRequestTokenRef.current;
      // The session a swap is meant for: the caller's, or the one on screen
      // when it was asked for.
      const requestedOver = options.over ?? sessionRef.current;
      const linkInUse =
        !!requestedOver && !requestedOver.offline && !requestedOver.cachedToEnd;

      // A sidecar row of the item page is a subtitle saved on this device
      // (an OpenSubtitles download on TV), not a server stream: the server is
      // asked for none, and onLoad attaches the file.
      const savedSubtitle = savedSubtitleFor(
        req.itemId,
        req.subtitleIndex,
        req.subtitlePath,
      );
      const serverReq = streamRequestFor(req);

      const preparationKey = playbackPreparationKey(req);
      const preparedEntries = preparedPlaybackRef.current;
      const prepared = preparedEntries.get(preparationKey);
      const preparedSubtitleSizeLocked =
        pluginSettingsRef.current?.subtitleSize?.locked === true;
      const preparedMatches =
        !!prepared &&
        prepared.api === apiRef.current &&
        prepared.userId === userRef.current?.Id &&
        prepared.settings === currentSettings &&
        prepared.language === i18n.language &&
        prepared.subtitleSizeLocked === preparedSubtitleSizeLocked &&
        Date.now() - prepared.createdAt < PREPARED_PLAYBACK_TTL_MS;
      if (prepared && !preparedMatches) {
        preparedEntries.delete(preparationKey);
      }
      const preparedForFreshPlay =
        preparedMatches && !options.item && !options.replace && !requestedOver
          ? prepared
          : null;
      if (preparedForFreshPlay) preparedEntries.delete(preparationKey);
      const buildApi = preparedForFreshPlay?.api ?? apiRef.current;
      const buildUserId = preparedForFreshPlay?.userId ?? userRef.current?.Id;
      const needsFullItem = preparedForFreshPlay
        ? preparedForFreshPlay.needsFullItem && !options.item
        : !options.item && !!options.partialItem;

      let built =
        preparedForFreshPlay?.settled && preparedForFreshPlay.resolved
          ? preparedForFreshPlay.resolved
          : null;
      let activeShell: PendingNativeShell | null = null;
      const canOpenPendingShell =
        !built &&
        !options.replace &&
        !requestedOver &&
        !req.offline &&
        options.isCurrent?.() !== false;

      if (!built) {
        let buildSettled = false;
        const buildPromise = (async () => {
          const fromPrepared = preparedForFreshPlay
            ? await preparedForFreshPlay.result.catch(() => null)
            : null;
          if (fromPrepared) return fromPrepared;
          return await buildNativePlayback(serverReq, {
            item: options.item,
            partialItem: options.partialItem,
            seriesEpisode: options.seriesEpisode,
            maxStreamingBitrate: options.maxStreamingBitrate,
            linkInUse,
          }).catch((error) => {
            logAndCaptureError("NativePlayer config build failed", error, {
              offline: req.offline,
            });
            return null;
          });
        })().finally(() => {
          buildSettled = true;
        });

        if (canOpenPendingShell) {
          const seedItem = options.item ?? options.partialItem;
          const existingShell = pendingShellRef.current;
          if (
            existingShell &&
            !existingShell.dismissed &&
            !existingShell.closingForFailure
          ) {
            existingShell.token = token;
            existingShell.itemId = req.itemId;
            activeShell = existingShell;
            void updateNativePlayerMetadata(
              seedItem
                ? buildMetadata(seedItem, buildApi)
                : { itemId: req.itemId },
            );
          } else {
            if (isNativePlayerPresented()) {
              await waitForClosingNativePlayer();
            }
            if (
              !buildSettled &&
              token === playRequestTokenRef.current &&
              options.isCurrent?.() !== false &&
              sessionRef.current === null
            ) {
              const pendingConfig = buildPendingNativePlayerConfig({
                api: buildApi,
                settings: currentSettings,
                subtitleSizeLocked: preparedSubtitleSizeLocked,
                req: serverReq,
                item: seedItem,
                strings: buildNativePlayerStrings(t),
                outputPickerStrings: buildOutputPickerStrings(t),
              });
              if (syncRef.current.enabled) {
                pendingConfig.syncPlay =
                  nativeSyncStateRef.current || undefined;
                pendingConfig.stream.autoplay = false;
              }
              const presentPromise = presentNativePlayer(pendingConfig);
              void presentPromise.catch(() => {});
              activeShell = {
                token,
                itemId: req.itemId,
                presentPromise,
                dismissed: false,
                closingForFailure: false,
              };
              pendingShellRef.current = activeShell;
            }
          }
        }

        built = await buildPromise;
      }

      const dismissOwnedShell = () => {
        if (!activeShell || pendingShellRef.current !== activeShell) return;
        if (activeShell.token !== token) return;
        activeShell.closingForFailure = true;
        pendingShellRef.current = null;
        void dismissNativePlayer().catch(() => {});
        if (managesNativeOrientationInJs()) unlockOrientation();
        holdInactivity(false);
      };

      // A newer play took over while this one's stream failed: not a
      // decline, or its caller would open the JS player under that one.
      if (!built) {
        dismissOwnedShell();
        return (
          token !== playRequestTokenRef.current ||
          options.isCurrent?.() === false ||
          Boolean(activeShell?.dismissed)
        );
      }
      if (options.isCurrent?.() === false || activeShell?.dismissed) {
        // The build may have opened a live stream nothing will play. Not a
        // decline either: the caller moved on.
        dismissOwnedShell();
        releaseLiveStream(built.seed);
        return true;
      }
      if (options.byAuto && syncRef.current.enabled) {
        // The player joined a SyncPlay group while Auto's stream was being
        // negotiated: loading it would hold every member. Dropped here, with
        // the stream on screen and its server session untouched. Auto no
        // longer waits for it: out of the group, it looks at the stream again.
        releaseLiveStream(built.seed);
        options.adaptive?.swapFailed(Date.now());
        return true;
      }
      built.config.retryPlaybackErrors = canRetryNativePlayback();
      if (options.retry) {
        built.config.isPlaybackRetry = true;
        built.config.stream.autoplay = options.retry.autoplay;
      }
      if (syncRef.current.enabled && !req.offline) {
        built.config.syncPlay = nativeSyncStateRef.current || undefined;
        built.config.stream.autoplay = false;
        built.config.stream.startPositionSec =
          built.seed.startTicks / 10_000_000;
        built.config.nextEpisode = undefined;
        built.config.ui = {
          ...built.config.ui,
          initialPlaybackSpeed: 1,
          holdToSpeedEnabled: false,
        };
      }

      const session: NativeSession = {
        ...built.seed,
        retry: options.retry && {
          ...options.retry,
          autoplay: built.config.stream.autoplay !== false,
        },
        isReady: false,
        isBuffering: true,
        needsFullItem,
        autoBitrateLinkInUse: built.seed.autoBitrateLinkInUse ?? linkInUse,
        syncPlaylistItemId: built.config.syncPlay?.currentPlaylistItemId,
        currentAudioIndex: built.seed.audioIndex,
        currentSubtitleIndex: built.seed.subtitleIndex,
        positionMs: built.seed.startTicks / 10_000,
        isPlaying: false,
        hasPlaybackStarted: false,
        reportedStopKey: null,
        liveStreamReleased: false,
        awaitingLoad: true,
        cachedToEnd: false,
        committed: false,
        lastProgressReportAt: 0,
        subtitleSearchResults: null,
        subtitleSearchToken: 0,
        localSubtitle: savedSubtitle
          ? {
              path: savedSubtitle.filePath,
              label: savedSubtitle.name,
              active: true,
            }
          : null,
        localSubtitleMisses: 0,
        isMuted: false,
        autoSubtitle: INITIAL_AUTO_SUBTITLE_STATE,
        autoSubtitleWasMuted: false,
        subtitleDeliveryInFlight: [],
        subtitleDeliveryTail: Promise.resolve(),
        subtitleTracksReady: false,
      };
      if (
        !syncRef.current.enabled &&
        !built.config.nextEpisode &&
        !shuffleActiveRef.current
      ) {
        const knownNext = resolveNextEpisodeFromMap(
          session.item.Id,
          currentSeasonEpisodesRef.current,
        );
        if (knownNext?.Id && knownNext.Id !== session.item.Id) {
          built.config.nextEpisode = buildNextEpisodePayload(
            session,
            knownNext,
            { warmSubtitles: false },
          );
        }
      }

      if (
        token !== playRequestTokenRef.current ||
        options.isCurrent?.() === false ||
        activeShell?.dismissed
      ) {
        // A newer play request started while this stream was negotiating —
        // abandon before touching sessionRef or the native player, and close
        // the live stream this build just opened on the server. Not a
        // decline: the newer request plays.
        dismissOwnedShell();
        releaseLiveStream(session);
        return true;
      }
      session.adaptive = adaptiveAutoFor(
        built.seed,
        currentSettings,
        options.adaptive,
        syncRef.current.enabled,
      );

      const previous = sessionRef.current;

      // A swap whose player closed before the swap could happen. Closed
      // because its stream ended, a request for another item (an episode
      // picked in the last seconds, a remote Play) still plays, in a new
      // player. Closed any other way (the close button, an error, the sleep
      // timer) the request is dropped: presenting would reopen a player that
      // was just closed, and iOS refuses it while that one still fades out
      // (Sentry REACT-NATIVE-BR).
      const continuesAfterStreamEnd = (closed: NativeSession | null) =>
        closed !== null &&
        lastDismissalRef.current?.session === closed &&
        lastDismissalRef.current.reason === "playbackEnded" &&
        closed.item.Id !== session.item.Id;
      const dropSwap = () => {
        writeToLog(
          "INFO",
          "NativePlayer swap dropped: the player closed during negotiation",
        );
        releaseLiveStream(session);
      };
      if (
        options.replace &&
        !previous &&
        !continuesAfterStreamEnd(requestedOver)
      ) {
        dropSwap();
        return true;
      }

      // Same-item swap: the search results stay valid on the new session, and
      // an ACTIVE client-side sidecar must survive the reload (mpv's loadfile
      // drops sub-added tracks; onLoad re-attaches it).
      if (options.replace && previous && previous.item.Id === session.item.Id) {
        session.subtitleSearchResults = previous.subtitleSearchResults;
        if (previous.localSubtitle?.active && !session.localSubtitle) {
          session.localSubtitle = previous.localSubtitle;
        }
      }

      if (previous) {
        // Mute belongs to the device and the engine, not to the item: it does
        // not reset when the next episode starts.
        session.isMuted = previous.isMuted;
        session.autoSubtitle =
          previous.item.Id === session.item.Id
            ? previous.autoSubtitle
            : // A new item: the app hands the previous subtitle selection over
              // (rememberSubtitleSelections), so a track this feature applied
              // can arrive already active and would otherwise never be turned
              // back off. onLoad adopts it while the sound is still off.
              carryAutoSubtitleState(previous.autoSubtitle, {
                isMuted: previous.isMuted,
              });
        session.autoSubtitleWasMuted =
          previous.item.Id === session.item.Id
            ? previous.autoSubtitleWasMuted
            : false;
      }

      // Into the player on screen (load), or into a new one (present).
      let swapIn = !!(options.replace && previous);
      let adoptedShell = false;
      let shellPresented = false;
      try {
        if (swapIn && previous) {
          // Close the OLD server session only now that the new stream is
          // fully negotiated — a config-build failure above must leave the
          // old session playing and reportable.
          const hadLiveStream = Boolean(
            previous.stream.mediaSource?.LiveStreamId,
          );
          if (hadLiveStream) {
            await reportPlaybackStopped(previous);
            releaseLiveStream(previous);
            // A newer request started during that round trip: yield to it, as
            // the token check above does, so the newest request still wins.
            if (
              token !== playRequestTokenRef.current ||
              options.isCurrent?.() === false
            ) {
              releaseLiveStream(session);
              return true;
            }
            // A dismiss landed during the round trip (teardownSession clears
            // sessionRef at once): there is no `previous` to swap out, and a
            // load issued now would land on a dismissing session. The rule
            // above decides between a new player and none.
            if (sessionRef.current !== previous) {
              if (!continuesAfterStreamEnd(previous)) {
                dropSwap();
                return true;
              }
              swapIn = false;
            }
          } else {
            void reportPlaybackStopped(previous).finally(() =>
              releaseLiveStream(previous),
            );
          }
        }
        if (swapIn && previous) {
          // Switching to a different item (e.g. next/previous episode) adapts
          // orientation to the new video's aspect ratio; reloading the same
          // item for track/quality changes leaves any manual rotation intact.
          if (
            managesNativeOrientationInJs() &&
            previous.item.Id !== session.item.Id
          ) {
            lockOrientation(
              resolveVideoOrientationLock(
                currentSettings.defaultVideoOrientation,
                session.item,
                session.stream.mediaSource,
                session.mediaSourceId,
              ),
            );
          }
          if (syncRef.current.enabled) {
            previous.isReady = false;
            previous.isBuffering = true;
            syncRef.current.notifyBuffering(true);
          }
          session.pendingPresentation =
            Platform.OS === "android"
              ? previous.pendingPresentation
              : undefined;
          sessionRef.current = session;
          const load = loadNativePlayerStream(built.config);
          if (session.pendingPresentation) {
            // Android can acknowledge load before setup, then cancel without onDismiss.
            const [presented, loaded] = await Promise.allSettled([
              session.pendingPresentation,
              load,
            ]);
            if (presented.status === "rejected") {
              swapIn = false;
              throw presented.reason;
            }
            if (loaded.status === "rejected") throw loaded.reason;
          } else {
            await load;
          }
        } else if (
          activeShell &&
          pendingShellRef.current === activeShell &&
          !activeShell.dismissed
        ) {
          adoptedShell = true;
          pendingShellRef.current = null;
          sessionRef.current = session;
          session.pendingPresentation =
            Platform.OS === "android" ? activeShell.presentPromise : undefined;
          const load = loadNativePlayerStream(built.config);
          if (session.pendingPresentation) {
            const [presented, loaded] = await Promise.allSettled([
              session.pendingPresentation,
              load,
            ]);
            if (presented.status === "rejected") {
              throw presented.reason;
            }
            shellPresented = true;
            if (loaded.status === "rejected") {
              throw loaded.reason;
            }
          } else {
            await load;
            await activeShell.presentPromise;
            shellPresented = true;
          }
        } else {
          if (pendingShellRef.current && !pendingShellRef.current.dismissed) {
            pendingShellRef.current.closingForFailure = true;
            pendingShellRef.current = null;
            void dismissNativePlayer().catch(() => {});
          }
          // iOS refuses a new player while the one that closed is still
          // fading out, after it has emitted onDismiss.
          await waitForClosingNativePlayer();
          if (
            token !== playRequestTokenRef.current ||
            options.isCurrent?.() === false
          ) {
            releaseLiveStream(session);
            return true;
          }
          sessionRef.current = session;
          session.pendingPresentation = presentNativePlayer(built.config);
          await session.pendingPresentation;
        }
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        const hostLost = code === "PRESENT_HOST_LOST";
        const cancelled =
          hostLost ||
          code === "PRESENT_STOPPED" ||
          code === "PRESENT_CANCELLED";
        if (String(error).includes("NoActivePlayerException")) {
          // The user dismissed the player while the replace negotiation was
          // still in flight — a routine race, recovered below.
          writeErrorLog("NativePlayer load raced dismissal", {
            replace: !!options.replace,
          });
        } else if (cancelled) {
          // JS owns cleanup here because the player never opened and native
          // has no onDismiss to send.
          writeErrorLog("NativePlayer present raced dismissal");
        } else {
          logAndCaptureError("NativePlayer present/load failed", error, {
            replace: !!options.replace,
          });
        }
        const outcome = resolveFailedPresentation({
          sessionIsCurrent: sessionRef.current === session,
          swapped: swapIn,
          playerPresented: isNativePlayerPresented(),
          cancelled,
        });
        if (outcome === "restore") {
          // The swap failed with the player still up on the old stream: its
          // server session is already closed and the stream state is unknown,
          // so tear the whole player down (onDismiss handles the rest)
          // instead of leaving a half-dead session behind.
          releaseLiveStream(session);
          sessionRef.current = previous;
          if (!options.retry) void dismissNativePlayer();
        } else if (outcome === "player-gone") {
          // The player closed while the swap was in flight (a close tap, or
          // the outgoing stream reaching its end) and no onDismiss can be
          // relied on for this session: one may still be queued, but
          // dismiss() with nothing presented resolves silently. Restoring
          // `previous` here left a session nothing could clear once its own
          // teardown had finished, so every later play took the replace path
          // against no player and fell back to the JS player.
          releaseLiveStream(session);
          sessionRef.current = null;
          cancelPlaybackRetry();
          setActiveItem(null);
          setIsActive(false);
          revalidateProgressCache();
          if (managesNativeOrientationInJs()) unlockOrientation();
          holdInactivity(false);
        } else if (outcome === "unpresented" || outcome === "cancelled") {
          // Only a new player goes unpresented, with no session left behind:
          // a request whose own player closed has none to restore.
          releaseLiveStream(session);
          sessionRef.current = null;
          if (adoptedShell && shellPresented && isNativePlayerPresented()) {
            void dismissNativePlayer().catch(() => {});
          }
          if (hostLost && syncRef.current.enabled)
            void syncRef.current.stopWatching().catch(() => {});
          if (managesNativeOrientationInJs()) unlockOrientation();
          holdInactivity(false);
        }
        // "closed": onDismiss or a newer request already moved sessionRef and
        // released this session's stream. It, "player-gone" and "cancelled"
        // resolve true: the player was closed under this request or a newer
        // request took it, and a false return would send the caller to the JS
        // player for an item the user just closed.
        return (
          outcome === "closed" ||
          outcome === "player-gone" ||
          outcome === "cancelled"
        );
      }

      session.pendingPresentation = undefined;
      // The player can go away while the native call is in flight (a close
      // tap, or the outgoing stream reaching its end; iOS load() still
      // resolves during the dismiss fade). onDismiss has already torn this
      // session down: a start report now would describe a player that no
      // longer exists, and a false return would send the caller to the JS
      // player for an item the user just closed.
      if (sessionRef.current !== session) return true;
      if (managesNativeOrientationInJs() && !swapIn) {
        const targetLock = resolveVideoOrientationLock(
          currentSettings.defaultVideoOrientation,
          session.item,
          session.stream.mediaSource,
          session.mediaSourceId,
        );
        // iOS presentNativePlayer resolves after the push transition lands
        // and the VC has requested its target orientation; sync the window
        // mask here so expo-screen-orientation matches it.
        lockOrientation(targetLock);
      }
      session.committed = true;
      setActiveItem(session.item);
      setActiveDlnaContext({
        item: session.item,
        streamUrl: session.stream.url,
        mediaSource: session.stream.mediaSource,
        offline: session.offline,
      });
      setIsActive(true);
      setSessionVersion((version) => version + 1);
      // Empty the legacy single-slot state before playback starts: it is
      // still read by hooks/useWebsockets, and a stale coalesced "Stop" or
      // "Seek" left over from browsing must not fire at the player.
      clearLastMessage();
      reportPlaybackStart(session);
      void pushSegments(session);
      void pushEpisodeList(session);
      if (session.needsFullItem) {
        void hydrateSessionItem(session, buildApi, buildUserId);
      }
      // If the session's selected subtitle was not cached at config time, fetch
      // it here after the player is up so playback never blocks on extraction;
      // mpv sessions carry no plan.
      if (
        !session.offline &&
        apiRef.current &&
        built.seed.subtitleDelivery?.remoteUrls?.[session.currentSubtitleIndex]
      ) {
        void deliverPendingSubtitles(session);
      }
      return true;
    },
    [
      downloadUtils,
      t,
      lockOrientation,
      unlockOrientation,
      holdInactivity,
      reportPlaybackStart,
      reportPlaybackStopped,
      releaseLiveStream,
      revalidateProgressCache,
      clearLastMessage,
      pushSegments,
      pushEpisodeList,
      buildNextEpisodePayload,
      syncBufferingReporter,
      deliverPendingSubtitles,
      hydrateSessionItem,
      queryClient,
      buildNativePlayback,
      cancelPlaybackRetry,
      i18n.language,
    ],
  );

  const presentFromRequest = useCallback(
    async (
      req: PlayRequest,
      options?: {
        isCurrent?: () => boolean;
        item?: BaseItemDto;
        partialItem?: BaseItemDto;
        seriesEpisode?: boolean;
      },
    ): Promise<boolean> => {
      // Present while a session is active (e.g. WS Play command) swaps in
      // place; beginSession closes the old server session once the new
      // stream is negotiated. A new player starts from an empty subtitle
      // cache (see clearSubtitlePrefetchCache) and warms its next items again.
      if (sessionRef.current === null) {
        clearSubtitlePrefetchCache();
        warmedSubtitleItemIdsRef.current.clear();
      }
      return beginSession(req, {
        item: options?.item,
        partialItem: options?.partialItem,
        replace: sessionRef.current !== null,
        isCurrent: options?.isCurrent,
        seriesEpisode: options?.seriesEpisode,
      });
    },
    [beginSession],
  );

  /**
   * Same-item stream re-negotiation (tracks/bitrate), resuming in place.
   * Resolves false when the swap failed (beginSession swallows and reports
   * its own errors) — callers that promise success must check. A swap
   * abandoned because the player closed under it resolves true.
   */
  const replaceStream = useCallback(
    async (
      session: NativeSession,
      overrides: {
        audioIndex?: number;
        subtitleIndex?: number;
        positionTicks?: number;
        /** New quality. Omit to keep the current. */
        bitrateValue?: BitrateRequest;
        /** The cap Auto stepped to, keeping Auto. */
        cap?: { value: number | undefined };
        retry?: NativePlaybackRetry;
      },
    ): Promise<boolean> => {
      const req: PlayRequest = {
        itemId: session.item.Id!,
        audioIndex: overrides.audioIndex ?? session.currentAudioIndex,
        subtitleIndex: overrides.subtitleIndex ?? session.currentSubtitleIndex,
        // The source the stream plays, not the one the request named: a channel's page names the channel's own,
        // which the server matches to none of its tuner's, and asked for none it picks another.
        mediaSourceId: session.stream.mediaSource.Id ?? session.mediaSourceId,
        bitrateValue: overrides.bitrateValue ?? session.bitrateValue,
        offline: session.offline,
        playbackPositionTicks:
          overrides.positionTicks ?? msToTicks(session.positionMs),
      };
      const cap =
        overrides.cap ??
        (session.maxStreamingBitrate !== undefined
          ? { value: session.maxStreamingBitrate }
          : undefined);
      return beginSession(req, {
        ...(session.needsFullItem && !session.offline
          ? { partialItem: session.item }
          : { item: session.item }),
        replace: true,
        over: session,
        // The same quality: the cap the stream plays at, or the one Auto
        // stepped to, not a new measure.
        ...(overrides.bitrateValue === undefined && {
          ...(cap ? { maxStreamingBitrate: cap } : {}),
          adaptive: session.adaptive,
        }),
        byAuto: overrides.cap !== undefined,
        retry: overrides.retry,
        isCurrent: overrides.retry?.isCurrent,
      });
    },
    [beginSession],
  );

  useEffect(() => {
    const session = sessionRef.current;
    if (
      !isActive ||
      !session?.autoBitratePending ||
      session.autoBitrateMeasureStarted ||
      session.offline ||
      session.bitrateValue !== AUTO_BITRATE_VALUE
    ) {
      return;
    }
    const currentApi = apiRef.current;
    if (!currentApi) return;
    session.autoBitrateMeasureStarted = true;
    const options = autoBitrateOptions(settingsRef.current);
    void detectBitrate(currentApi, false, options, {
      linkInUse: session.autoBitrateLinkInUse === true,
    }).then(
      (bitrate) => {
        if (!aliveRef.current || sessionRef.current !== session) return;
        if (session.bitrateValue !== AUTO_BITRATE_VALUE) return;
        session.maxStreamingBitrate = bitrate;
        if (syncRef.current.enabled) return;
        const currentBitrate = streamBitrateOf(
          session.playMethod,
          session.stream.mediaSource,
        );
        if (currentBitrate === undefined || currentBitrate <= bitrate) return;
        void replaceStream(session, { cap: { value: bitrate } });
      },
      (error) => {
        if (!aliveRef.current) return;
        writeToLog("WARN", "Auto quality could not measure the server", {
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
  }, [isActive, replaceStream, sessionVersion]);

  /** Switch to another episode in place, carrying over live selections. */
  const playAdjacentItem = useCallback(
    async (
      session: NativeSession,
      target: BaseItemDto,
      options?: { itemIsComplete?: boolean },
    ) => {
      const currentSettings = settingsRef.current;
      if (!currentSettings || !target.Id) return;

      const {
        mediaSource: newMediaSource,
        audioIndex: defaultAudioIndex,
        subtitleIndex: defaultSubtitleIndex,
      } = getDefaultPlaySettings(target, currentSettings, {
        indexes: {
          subtitleIndex: session.currentSubtitleIndex,
          audioIndex: session.currentAudioIndex,
        },
        source: session.stream.mediaSource,
        offline: session.offline,
      });

      const req: PlayRequest = {
        itemId: target.Id,
        audioIndex: defaultAudioIndex,
        subtitleIndex: defaultSubtitleIndex,
        mediaSourceId: newMediaSource?.Id ?? undefined,
        bitrateValue: session.bitrateValue,
        offline: session.offline,
        playbackPositionTicks:
          getAdjacentStartTicks(
            target,
            newMediaSource,
            session.offline,
            serverVersionRef.current,
          ) ?? undefined,
      };
      // Target came from the adjacent-items query without full MediaSources —
      // let the builder refetch it online; offline uses the downloads DB.
      const hasCompleteItem =
        session.offline || options?.itemIsComplete === true;
      const replaced = await beginSession(req, {
        item: hasCompleteItem ? target : undefined,
        partialItem:
          !hasCompleteItem && hasInitialPlaybackData(target)
            ? target
            : undefined,
        replace: true,
        over: session,
      });
      if (!replaced && sessionRef.current === session) {
        void updateNativePlayerMetadata(
          buildMetadata(session.item, apiRef.current),
        );
        void nativePlayerShowNotice(t("player.failed_to_get_stream_url"));
        void nativePlayerPlay();
      }
    },
    [beginSession, t],
  );

  const teardownSession = useCallback(
    async (session: NativeSession, finalPositionSec?: number) => {
      // Release the ref before the report round trips: a play request that
      // lands during them must see no session, or it takes the replace path
      // against a player that is already gone.
      if (sessionRef.current === session) {
        cancelPlaybackRetry();
        sessionRef.current = null;
        episodeListItemsRef.current.clear();
        currentSeasonEpisodesRef.current.clear();
        setEpisodeListVersion((version) => version + 1);
        seriesSeasonsCacheRef.current.clear();
        setActiveItem(null);
        setIsActive(false);
        if (outputSheetOpenRef.current) {
          outputSheetOpenRef.current = false;
          dlnaCastRef.current.stopDiscovery();
        }
        // Not after the reports: they can wait for their timeout, and a JS
        // player that holds the count meanwhile would have it released.
        holdInactivity(false);
      }
      const positionMs = resolveTeardownReport(session, finalPositionSec);
      if (positionMs !== null) {
        session.positionMs = positionMs;
        const positionTicks = msToTicks(positionMs);
        // Final progress write first: it also lands in the downloads DB for
        // offline items (5%/90% thresholds), then close the server session.
        const info = buildProgressInfo(session);
        // Enqueue both before yielding: a newly presented session must not
        // start on the server before this outgoing session's Stop arrives.
        const finalProgress = reportNativeProgress(session, info, true);
        const stopped = reportPlaybackStopped(session, positionTicks);
        try {
          await finalProgress;
        } catch {}
        // Both reports carry the ticks resolved above; the stop report does
        // not re-read session.positionMs after the await.
        await stopped;
      } else {
        reportQueue.closeSession(session);
      }
      // The stream was negotiated on the server whether or not it loaded.
      releaseLiveStream(session);
      revalidateProgressCache();
      // A play request that landed during the report round trips owns the
      // player now and holds its own orientation lock.
      if (sessionRef.current === null) {
        if (managesNativeOrientationInJs()) unlockOrientation();
      }
    },
    [
      buildProgressInfo,
      reportNativeProgress,
      reportQueue,
      reportPlaybackStopped,
      releaseLiveStream,
      revalidateProgressCache,
      unlockOrientation,
      holdInactivity,
      cancelPlaybackRetry,
    ],
  );

  /** Select the client-side downloaded sidecar on the mpv handle by filename. */
  const applyLocalSubtitleSelection = useCallback(
    async (session: NativeSession) => {
      const local = session.localSubtitle;
      if (!local) return;
      const tracks = await nativePlayerGetSubtitleTracks();
      const fileName = local.path.split("/").pop();
      // Newest-first: a re-download with the same filename adds a SECOND
      // track with an identical external-filename — mpv ids grow, so the
      // last match is the fresh one.
      const track = [...tracks]
        .reverse()
        .find(
          (candidate) =>
            candidate.external &&
            typeof candidate.externalFilename === "string" &&
            (candidate.externalFilename === local.path ||
              (!!fileName && candidate.externalFilename.endsWith(fileName))),
        );
      if (track) {
        session.localSubtitleMisses = 0;
        await nativePlayerSetSubtitleTrack(track.id);
      } else if (sessionRef.current === session && session.localSubtitle) {
        // Tolerate one miss — after a swap, the embedded tracks' onTracksReady
        // can fire before the re-added sidecar lands. Two consecutive misses
        // mean it's genuinely gone (failed re-add, cleared cache): stop
        // claiming it rather than leaving a dead checkmark with no subtitles
        // and no way back to the server selection.
        session.localSubtitleMisses += 1;
        if (session.localSubtitleMisses >= 2) {
          session.localSubtitle.active = false;
          pushTrackMenus(session);
        }
      }
    },
    [pushTrackMenus],
  );

  const handleAudioSelection = useCallback(
    async (
      session: NativeSession,
      jellyfinIndex: number,
      positionSec: number,
    ) => {
      // A track the stream does not carry (any other on a transcode, an
      // external audio file on a direct stream) needs a re-negotiated stream
      // (mirror of handleAudioIndexChange).
      const target = resolveAudioSwitch(
        session.stream.mediaSource,
        jellyfinIndex,
      );
      if (target.reload) {
        await replaceStream(session, {
          audioIndex: jellyfinIndex,
          positionTicks: msToTicks(positionSec * 1000),
        });
        return;
      }
      session.currentAudioIndex = jellyfinIndex;
      await nativePlayerSetAudioTrack(target.mpvId);
      pushTrackMenus(session);
    },
    [replaceStream, pushTrackMenus],
  );

  const handleSubtitleSelection = useCallback(
    async (
      session: NativeSession,
      jellyfinIndex: number,
      positionSec: number,
    ) => {
      if (isLocalSubtitleIndex(jellyfinIndex)) {
        // Re-activating the client-side sidecar — an mpv-only selection.
        if (session.localSubtitle) {
          session.localSubtitle.active = true;
          session.currentSubtitleIndex = -1;
          await applyLocalSubtitleSelection(session);
          pushTrackMenus(session);
        }
        return;
      }
      if (session.localSubtitle) {
        // Any server track (or Off) deactivates the sidecar; it stays in the
        // menu for switching back.
        session.localSubtitle.active = false;
      }
      const subs = session.stream.mediaSource.MediaStreams?.filter(
        (s) => s.Type === "Subtitle",
      );
      const isTranscoding = Boolean(session.stream.mediaSource.TranscodingUrl);
      const target = subs?.find((s) => s.Index === jellyfinIndex);
      const current = subs?.find(
        (s) => s.Index === session.currentSubtitleIndex,
      );
      // Burned-in subs are pixels, not tracks: switching TO one and switching
      // AWAY from an active one both need a server re-process.
      const needsReplace =
        isTranscoding &&
        ((target && isImageBasedSubtitle(target)) ||
          (current && isImageBasedSubtitle(current)));
      if (needsReplace) {
        await replaceStream(session, {
          subtitleIndex: jellyfinIndex,
          positionTicks: msToTicks(positionSec * 1000),
        });
        return;
      }

      session.currentSubtitleIndex = jellyfinIndex;
      const result = await applySubtitleSelection(session, jellyfinIndex);
      // The native round trip is not session-bound: a swap landing during it
      // makes `session` the outgoing one, and a newer pick or a local sidecar
      // makes this one stale.
      if (
        sessionRef.current !== session ||
        session.currentSubtitleIndex !== jellyfinIndex ||
        session.localSubtitle?.active
      ) {
        return;
      }
      if (result.kind === "notFound" || result.kind === "burnedIn") {
        // A sidecar the config could not deliver has no track yet. One that
        // landed in the cache while another subtitle was selected is already
        // on disk but was never side-loaded: attach it, no reload needed. If
        // its remote URL is known (the delivery plan) or a fetch is already
        // running, keep the pick and let the delivery land — a reload would
        // re-buffer the stream for a file the background fetch is already
        // bringing. Otherwise fall back to renegotiating, which negotiates a
        // fresh delivery plan for it.
        if (
          result.kind === "notFound" &&
          !session.offline &&
          target?.DeliveryMethod === "External"
        ) {
          if (target.DeliveryUrl?.startsWith("file://")) {
            try {
              await nativePlayerAddExternalSubtitle(target.DeliveryUrl);
              if (sessionRef.current !== session) return;
              pushTrackMenus(session);
              return;
            } catch {
              // The cached file went away under us: treat the sidecar as
              // undelivered and let the retry below fetch it again.
              target.DeliveryUrl = undefined;
            }
          }
          if (!target.DeliveryUrl) {
            const remoteUrl =
              session.subtitleDelivery?.remoteUrls?.[jellyfinIndex];
            if (
              remoteUrl ||
              session.subtitleDeliveryInFlight.includes(jellyfinIndex)
            ) {
              if (remoteUrl) {
                void deliverOneSubtitle(session, jellyfinIndex, remoteUrl);
              }
              pushTrackMenus(session);
              return;
            }
          }
        }
        await replaceStream(session, {
          subtitleIndex: jellyfinIndex,
          positionTicks: msToTicks(positionSec * 1000),
        });
        return;
      }
      pushTrackMenus(session);
    },
    [
      applySubtitleSelection,
      applyLocalSubtitleSelection,
      replaceStream,
      pushTrackMenus,
      deliverOneSubtitle,
    ],
  );

  /**
   * Run the shared automatic-subtitles-on-mute policy for this session.
   *
   * Same rules and same track picker as the JS player controls
   * (`useAutoSubtitlesOnMute`): the only difference is where the mute signal
   * comes from and how a selection is applied.
   */
  const evaluateAutoSubtitle = useCallback(
    (session: NativeSession, isMuted: boolean, positionSec: number) => {
      const settings = settingsRef.current;
      if (!settings?.subtitlesOnMute) return;

      const streams = session.stream.mediaSource.MediaStreams ?? [];
      const subtitleStreams = streams.filter((s) => s.Type === "Subtitle");
      // A client-side sidecar shows without a server index. Report it in the
      // sentinel block so the policy sees "a subtitle is already on" rather
      // than "off", exactly like the JS player does.
      const currentSubtitleIndex = session.localSubtitle?.active
        ? localSubtitleIndex(0)
        : session.currentSubtitleIndex;

      const audioStreams = streams.filter((s) => s.Type === "Audio");
      const audioLanguage = (
        audioStreams.find((s) => s.Index === session.currentAudioIndex) ??
        audioStreams.find(
          (s) => s.Index === session.stream.mediaSource.DefaultAudioStreamIndex,
        ) ??
        audioStreams.find((s) => s.IsDefault) ??
        audioStreams[0]
      )?.Language;

      const { action, state } = resolveAutoSubtitleAction({
        state: session.autoSubtitle,
        isMuted,
        wasMuted: session.autoSubtitleWasMuted,
        currentSubtitleIndex,
        currentTrack: findSubtitleTrackIdentity(
          subtitleStreams,
          currentSubtitleIndex,
        ),
        pick: () =>
          pickAutoSubtitleTrack({
            subtitleStreams,
            preferredLanguage:
              settings.defaultSubtitleLanguage?.ThreeLetterISOLanguageName,
            audioLanguage,
            isTranscoding: Boolean(session.stream.mediaSource.TranscodingUrl),
            allowStreamRestart: settings.subtitlesOnMuteAllowRestart,
          }),
      });

      session.autoSubtitle = state;
      session.autoSubtitleWasMuted = isMuted;

      if (action.kind === "apply") {
        void handleSubtitleSelection(session, action.index, positionSec);
        void nativePlayerShowNotice(t("player.auto_subtitles_enabled"));
      } else if (action.kind === "revert") {
        void handleSubtitleSelection(session, SUBTITLES_OFF, positionSec);
      } else if (action.kind === "notice") {
        void nativePlayerShowNotice(
          t("player.auto_subtitles_restart_required"),
        );
      }
    },
    [handleSubtitleSelection, t],
  );

  const handleMuteChanged = useCallback(
    (session: NativeSession, muted: boolean, positionSec: number) => {
      session.isMuted = muted;
      evaluateAutoSubtitle(session, muted, positionSec);
    },
    [evaluateAutoSubtitle],
  );

  // MARK: - Remote subtitle search/download (native search sheet)

  const handleSubtitleSearch = useCallback(
    async (session: NativeSession, language: string) => {
      // Only the newest in-flight search may push — a slow response for a
      // previously picked language must not overwrite fresher results.
      const token = ++session.subtitleSearchToken;
      try {
        const results = await remoteSubtitlesRef.current.searchAsync({
          language,
        });
        if (
          sessionRef.current !== session ||
          session.subtitleSearchToken !== token
        ) {
          return;
        }
        session.subtitleSearchResults = results;
        await updateNativePlayerSubtitleSearch({
          status: "results",
          results: mapSearchResults(results),
        });
      } catch (error) {
        if (
          sessionRef.current !== session ||
          session.subtitleSearchToken !== token
        ) {
          return;
        }
        const message = subtitleSearchErrorMessage(
          error,
          remoteSubtitlesRef.current.hasOpenSubtitlesApiKey,
          t,
        );
        void updateNativePlayerSubtitleSearch({
          status: "error",
          results: [],
          errorMessage: message,
        });
      }
    },
    [t],
  );

  /**
   * A server-side download saves the file next to the media and refreshes the
   * item asynchronously — poll until a subtitle stream that wasn't in the
   * pre-download set appears, so the stream reload can select it.
   */
  const waitForNewServerSubtitle = useCallback(
    async (
      session: NativeSession,
      result: SubtitleSearchResult,
    ): Promise<number | undefined> => {
      const before = new Set(
        session.stream.mediaSource.MediaStreams?.filter(
          (s) => s.Type === "Subtitle",
        ).map((s) => s.Index),
      );
      for (let attempt = 0; attempt < 8; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        if (sessionRef.current !== session || !apiRef.current) return undefined;
        const res = await getLibraryApi(apiRef.current)
          .getItem({ itemId: session.item.Id!, userId: userRef.current?.Id })
          .catch(() => null);
        const source =
          res?.data?.MediaSources?.find(
            (s) => s.Id === session.mediaSourceId,
          ) ?? res?.data?.MediaSources?.[0];
        const fresh = source?.MediaStreams?.filter(
          (s) => s.Type === "Subtitle" && !before.has(s.Index),
        );
        if (fresh?.length) {
          const match =
            fresh.find((s) => s.Language === result.language) ?? fresh[0];
          return match.Index ?? undefined;
        }
      }
      return undefined;
    },
    [],
  );

  /** Push a download failure as an inline banner over the intact result list. */
  const pushDownloadFailure = useCallback(
    (session: NativeSession, message: string) => {
      void updateNativePlayerSubtitleSearch({
        status: "results",
        results: mapSearchResults(session.subtitleSearchResults ?? []),
        errorMessage: message,
      });
    },
    [],
  );

  const handleSubtitleDownload = useCallback(
    async (session: NativeSession, resultId: string) => {
      const result = session.subtitleSearchResults?.find(
        (r) => r.id === resultId,
      );
      if (!result) {
        void updateNativePlayerSubtitleSearch({ status: "idle", results: [] });
        return;
      }
      try {
        const downloaded =
          await remoteSubtitlesRef.current.downloadAsync(result);
        if (sessionRef.current !== session) return;
        if (downloaded.type === "server") {
          // The subtitle now lives in the server library — re-negotiate the
          // stream so the fresh PlaybackInfo carries it, selected when found.
          // Resume from the live position: playback kept running while the
          // download and the poll were in flight.
          const newIndex = await waitForNewServerSubtitle(session, result);
          if (sessionRef.current !== session) return;
          if (newIndex === undefined) {
            // Downloaded, but the server hasn't surfaced the stream yet —
            // don't reload into the old selection and call it a success.
            pushDownloadFailure(session, t("player.subtitle_apply_failed"));
            return;
          }
          const replaced = await replaceStream(session, {
            subtitleIndex: newIndex,
            positionTicks: msToTicks(session.positionMs),
          });
          if (!replaced) {
            if (sessionRef.current === session) {
              pushDownloadFailure(session, t("player.subtitle_apply_failed"));
            }
            return;
          }
          void updateNativePlayerSubtitleSearch({
            status: "applied",
            results: [],
          });
        } else if (downloaded.type === "local" && downloaded.path) {
          // Client-side OpenSubtitles file: attach the sidecar to the live
          // mpv handle. The server never learns about it, so the reported
          // subtitle index drops to "off".
          let target = session;
          const isTranscoding = Boolean(
            session.stream.mediaSource.TranscodingUrl,
          );
          const currentStream = session.stream.mediaSource.MediaStreams?.find(
            (s) =>
              s.Type === "Subtitle" && s.Index === session.currentSubtitleIndex,
          );
          if (
            isTranscoding &&
            currentStream &&
            isImageBasedSubtitle(currentStream)
          ) {
            // The active subtitle is burned into the transcode — without a
            // re-negotiation to plain video, both would render at once.
            const replaced = await replaceStream(session, {
              subtitleIndex: -1,
              positionTicks: msToTicks(session.positionMs),
            });
            const fresh = sessionRef.current;
            if (!replaced || !fresh || fresh.item.Id !== session.item.Id) {
              if (sessionRef.current === session) {
                pushDownloadFailure(session, t("player.subtitle_apply_failed"));
              }
              return;
            }
            target = fresh;
          }
          // Attach and VERIFY before committing any state — native swallows
          // mpv sub-add errors, and a silently failed add must not latch the
          // sidecar branch over the user's server selection.
          await nativePlayerAddExternalSubtitle(downloaded.path);
          const tracks = await nativePlayerGetSubtitleTracks();
          const fileName = downloaded.path.split("/").pop();
          const added = [...tracks]
            .reverse()
            .find(
              (candidate) =>
                candidate.external &&
                typeof candidate.externalFilename === "string" &&
                (candidate.externalFilename === downloaded.path ||
                  (!!fileName &&
                    candidate.externalFilename.endsWith(fileName))),
            );
          if (sessionRef.current !== target) return;
          if (!added) {
            pushDownloadFailure(target, t("player.subtitle_apply_failed"));
            return;
          }
          target.localSubtitle = {
            path: downloaded.path,
            label: result.name,
            active: true,
          };
          target.localSubtitleMisses = 0;
          target.currentSubtitleIndex = -1;
          await nativePlayerSetSubtitleTrack(added.id);
          pushTrackMenus(target);
          void updateNativePlayerSubtitleSearch({
            status: "applied",
            results: [],
          });
        }
      } catch (error) {
        if (sessionRef.current !== session) return;
        pushDownloadFailure(
          session,
          error instanceof Error ? error.message : String(error),
        );
      }
    },
    [
      replaceStream,
      waitForNewServerSubtitle,
      pushTrackMenus,
      pushDownloadFailure,
      t,
    ],
  );

  // MARK: - Native event listeners

  useEffect(() => {
    /**
     * Does what Auto asked of the session still on screen: a stream at
     * another cap, or a measure whose bitrate goes back to it.
     */
    const adapt = (session: NativeSession, action: AdaptiveAction | null) => {
      const api = apiRef.current;
      if (!action || !api || sessionRef.current !== session) return;
      // In a SyncPlay group a swap holds every member: a stream that joined
      // one stops adapting, whatever it was about to do.
      if (syncRef.current.enabled) {
        session.adaptive = undefined;
        return;
      }
      const options = autoBitrateOptions(settingsRef.current);
      if (action.kind === "probe") {
        // The controller rides a same-quality swap: a measure that ends after
        // one is the new stream's to take, which may have joined it.
        const settle = (bitrate: number | undefined) => {
          if (!aliveRef.current || sessionRef.current !== session) return;
          adapt(
            session,
            session.adaptive?.probeResult(Date.now(), bitrate) ?? null,
          );
        };
        detectBitrate(api, true, options).then(settle, () => settle(undefined));
        return;
      }
      if (action.kind === "stepDown") {
        writeToLog("INFO", "Auto quality stepped down", {
          from: session.maxStreamingBitrate,
          to: action.cap,
          linkCarried: action.throughput,
        });
      } else {
        writeToLog("INFO", "Auto quality stepped up", {
          from: session.maxStreamingBitrate,
          to: action.cap,
          measured: action.measured,
        });
      }
      const controller = session.adaptive;
      void replaceStream(session, { cap: { value: action.cap } }).then(
        (replaced) => {
          // The stream asked for could not start: the one playing plays on.
          if (!replaced) {
            session.adaptive?.swapFailed(Date.now());
            return;
          }
          // A swap that was dropped resolves as one that happened: only the
          // stream now on screen, the one Auto asked for, says it did.
          const playing = sessionRef.current;
          if (
            action.kind !== "stepDown" ||
            !controller ||
            !playing ||
            playing === session ||
            playing.adaptive !== controller
          ) {
            return;
          }
          // The next playback on this network starts at the cap this one
          // stepped to: its share of what the link carried, never under the
          // lowest cap. A link that carried nothing reads as 0, which the
          // server takes for no cap at all.
          keepPlaybackRate(api, action.cap / options.ratio);
        },
      );
    };

    /** A stall sends no event while it lasts: Auto looks at it meanwhile. */
    const watchStall = (session: NativeSession) => {
      if (session.stallWatch) return;
      session.stallWatch = setInterval(() => {
        if (
          sessionRef.current !== session ||
          !session.isBuffering ||
          !session.adaptive
        ) {
          clearInterval(session.stallWatch);
          session.stallWatch = undefined;
          return;
        }
        adapt(session, session.adaptive.check(Date.now()));
      }, ADAPTIVE_STALL_CHECK_MS);
    };

    const subscriptions = [
      addNativePlayerListener("onSyncPlayAction", (payload) => {
        const session = sessionRef.current;
        if (payload.action === "ended") {
          if (
            !session?.isReady ||
            session.awaitingLoad ||
            session.syncPlaylistItemId !== syncRef.current.currentPlaylistItemId
          )
            return;
          payload = {
            ...payload,
            playlistItemId: session.syncPlaylistItemId,
          };
        }
        void dispatchNativeSyncPlayAction(syncRef.current, payload).catch(
          () => {
            if (syncRef.current.error)
              void nativePlayerShowNotice(syncRef.current.error);
          },
        );
      }),
      addNativePlayerListener("onLoad", (payload) => {
        const session = sessionRef.current;
        if (!session) return;
        // An in-place swap can deliver the outgoing stream's onLoad late; in a
        // group it would report Ready for an item still loading, and solo its
        // progress would land on the new item.
        if (!applyLoadEvent(session, payload)) {
          // Without the URLs: they carry the access token. A session that
          // keeps waiting after this line never got its own load event.
          writeToLog(
            "INFO",
            "NativePlayer ignored a load event for another stream",
          );
          return;
        }
        holdInactivity(session.isPlaying);
        if (session.localSubtitle?.active) {
          // The swap's loadfile dropped the sub-added sidecar — re-attach it
          // (selection re-applies on onTracksReady) and restore its menu
          // entry, which the fresh config's menus lack.
          void nativePlayerAddExternalSubtitle(session.localSubtitle.path);
          pushTrackMenus(session);
        }
        if (
          !syncRef.current.enabled &&
          activeItemIdRef.current === session.item.Id
        ) {
          const next = resolveSessionNextItem(session);
          if (next?.Id && next.Id !== session.item.Id) {
            void updateNativePlayerNextEpisode(
              buildNextEpisodePayload(session, next, {
                warmSubtitles: false,
              }),
            );
          }
        }
      }),

      addNativePlayerListener("onProgress", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        if (playbackRetryRef.current && !session.retry?.isCurrent()) return;
        if (
          session.retry?.isCurrent() &&
          !payload.trackingOnly &&
          payload.position >=
            session.retry.positionSec + PLAYBACK_RETRY_PROGRESS_SECONDS
        )
          cancelPlaybackRetry();
        if (payload.duration > 0) {
          session.durationSec = payload.duration;
        }
        // A seek's own tick carries its target, not what the cache holds.
        if (!payload.trackingOnly && payload.duration > 0) {
          session.cachedToEnd =
            payload.position + payload.cacheSeconds >=
            payload.duration - AUTO_STREAM_CACHED_TO_END_SLACK_SECONDS;
        }
        const due = applyProgressTick(
          session,
          payload,
          Date.now(),
          PROGRESS_REPORT_INTERVAL,
        );
        const info = due ? buildProgressInfo(session) : null;
        if (syncRef.current.enabled && !payload.trackingOnly) {
          syncRef.current.notifyProgress();
        }
        if (info) void reportNativeProgress(session, info).catch(() => {});
        const { adaptive } = session;
        if (adaptive) {
          const now = Date.now();
          if (payload.trackingOnly || payload.didSeek) {
            adaptive.seeked(now);
          } else {
            adapt(
              session,
              adaptive.tick({
                now,
                position: payload.position,
                duration: payload.duration,
                cacheSeconds: payload.cacheSeconds,
              }),
            );
          }
        }
      }),

      addNativePlayerListener("onPlaybackStateChange", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        if (playbackRetryRef.current && !session.retry?.isCurrent()) return;
        if (
          payload.isReadyToSeek &&
          session.retry?.isCurrent() &&
          !session.retry.autoplay
        ) {
          cancelPlaybackRetry();
        }
        if (typeof payload.isReadyToSeek === "boolean") {
          session.isReady = payload.isReadyToSeek;
        }
        if (typeof payload.isLoading === "boolean") {
          session.isBuffering = payload.isLoading;
          if (syncRef.current.enabled)
            syncBufferingReporter.update(payload.isLoading, session.isReady);
        }
        if (session.adaptive) {
          const playing =
            payload.isPlaying ??
            (payload.isPaused === undefined
              ? session.isPlaying
              : !payload.isPaused);
          adapt(
            session,
            session.adaptive.state(Date.now(), playing, session.isBuffering),
          );
          if (playing && session.isBuffering) watchStall(session);
        }
        if (payload.isReadyToSeek === true) {
          if (syncRef.current.enabled) syncRef.current.notifyReady();
        }
        if (payload.isPlaying === undefined && payload.isPaused === undefined) {
          return;
        }
        const nowPlaying = payload.isPlaying ?? !payload.isPaused;
        const changed = session.isPlaying !== nowPlaying;
        session.isPlaying = nowPlaying;
        holdInactivity(nowPlaying);
        if (nowPlaying) session.hasPlaybackStarted = true;
        // Pause/resume transitions report immediately (mirror of the
        // state-transition effect in direct-player).
        if (changed && session.hasPlaybackStarted && !session.reportedStopKey) {
          void reportNativeProgress(session, buildProgressInfo(session)).catch(
            () => {},
          );
        }
      }),

      addNativePlayerListener("onTracksReady", () => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        session.subtitleTracksReady = true;
        // Re-apply the current selection on every fire — it fires again after
        // each external sub-add and the identity re-apply is idempotent.
        if (session.localSubtitle?.active) {
          // The active selection is the client-side sidecar, which the
          // Jellyfin-index resolver knows nothing about.
          void applyLocalSubtitleSelection(session);
        } else {
          // A sidecar still downloading resolves to notFound and is attached
          // by its settle; one that landed before the tracks were ready is
          // attached here.
          void (async () => {
            const index = session.currentSubtitleIndex;
            const result = await applySubtitleSelection(session, index);
            if (
              result.kind !== "notFound" ||
              sessionRef.current !== session ||
              session.localSubtitle?.active ||
              session.currentSubtitleIndex !== index
            ) {
              return;
            }
            const stream = session.stream.mediaSource.MediaStreams?.find(
              (s) => s.Type === "Subtitle" && s.Index === index,
            );
            if (
              stream?.DeliveryMethod === "External" &&
              stream.DeliveryUrl?.startsWith("file://")
            ) {
              await nativePlayerAddExternalSubtitle(stream.DeliveryUrl);
            }
          })();
        }
        // Mirror of the JS player, which waits for tracksReady before letting
        // the automation act: a track picked before mpv has enumerated them
        // would resolve to notFound and pointlessly re-negotiate the stream.
        // Covers both a player opened muted and a track carried over from the
        // previous episode while the sound stayed off.
        evaluateAutoSubtitle(
          session,
          session.isMuted,
          session.positionMs / 1000,
        );
      }),

      // NO awaitingLoad gate on these two: they originate from sheet taps,
      // not from the outgoing stream, and sessionRef already points at the
      // new session during a swap. Dropping them would leave the sheet's
      // "searching"/"downloading" state spinning forever.
      addNativePlayerListener("onSubtitleSearchRequested", (payload) => {
        const session = sessionRef.current;
        if (!session) return;
        void handleSubtitleSearch(session, payload.language);
      }),

      addNativePlayerListener("onSubtitleDownloadRequested", (payload) => {
        const session = sessionRef.current;
        if (!session) return;
        void handleSubtitleDownload(session, payload.resultId);
      }),

      addNativePlayerListener("onSkipIntroOutroChanged", (payload) => {
        const session = sessionRef.current;
        if (!session) return;
        const saved = saveSkipIntroOutroConfig(session.item, payload);
        const durationSec =
          session.durationSec ??
          (session.item.RunTimeTicks
            ? ticksToSeconds(session.item.RunTimeTicks)
            : undefined);
        const merged = mergeSegmentsWithManualSkip(
          session.serverSegments,
          saved,
          durationSec,
        );
        const mapped = toNativeSegments(merged.segments, settingsRef.current, {
          introSkipMode: merged.introSkipModeOverride,
          outroSkipMode: merged.outroSkipModeOverride,
        });
        void updateNativePlayerSegments(mapped);
      }),

      addNativePlayerListener("onTrackSelectionRequested", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        if (payload.kind === "audio") {
          rememberSeriesSelection(
            session,
            "audio",
            payload.jellyfinIndex,
            settingsRef.current,
          );
          void handleAudioSelection(
            session,
            payload.jellyfinIndex,
            payload.positionSec,
          );
        } else {
          // A manual pick takes ownership back from the mute automation, but
          // only when it had something to own: a pick made before the feature
          // ever acted must not disable it for the rest of the item.
          if (
            session.autoSubtitle.appliedIndex !== null ||
            session.autoSubtitle.carriedTrack !== null
          ) {
            session.autoSubtitle = {
              ...INITIAL_AUTO_SUBTITLE_STATE,
              released: true,
            };
          }
          rememberSeriesSelection(
            session,
            "subtitle",
            payload.jellyfinIndex,
            settingsRef.current,
          );
          void handleSubtitleSelection(
            session,
            payload.jellyfinIndex,
            payload.positionSec,
          );
        }
      }),

      addNativePlayerListener("onMuteStateChanged", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        handleMuteChanged(session, payload.muted, payload.positionSec);
      }),

      addNativePlayerListener("onNextEpisodeRequested", (payload) => {
        const session = sessionRef.current;
        // awaitingLoad guard: the outgoing stream can reach EOF during an
        // in-place swap and re-request the next episode — advancing twice.
        if (!session || session.awaitingLoad) return;
        session.positionMs = payload.positionSec * 1000;
        if (syncRef.current.enabled) {
          void syncRef.current.requestNext().catch(() => {});
          return;
        }
        const next = resolveSessionNextItem(session);
        if (!next) {
          void dismissNativePlayer();
          return;
        }
        const currentSettings = settingsRef.current;
        const isAutoplay = payload.reason === "countdown";
        if (isAutoplay) {
          // A countdown fired twice for one session (before the swap lands)
          // is one autoplay, not two.
          if (countdownAdvancedRef.current.has(session)) return;
          countdownAdvancedRef.current.add(session);
          // Native only counts down on a payload that allowed autoplay, so
          // the prompt has had its say; only autoplay itself may refuse.
          if (currentSettings?.autoPlayNextEpisode === false) {
            void dismissNativePlayer();
            return;
          }
          recordStillWatchingAutoplay();
        } else {
          // A deliberate tap, "Continue watching" included, starts a new
          // session.
          resetStillWatchingSession();
        }
        // Recorded before the swap, so the next episode's prompt is decided
        // with this autoplay counted; taken back when the swap does not take.
        const onSwapSettled = () => {
          if (sessionRef.current !== session) return;
          // Still on the episode that ended: a later countdown on this
          // session is a real request again, and no autoplay happened.
          countdownAdvancedRef.current.delete(session);
          if (isAutoplay) revertStillWatchingAutoplay();
        };
        playAdjacentItem(session, next).then(onSwapSettled, (error) => {
          // A swap that throws would otherwise leave the session marked as
          // advanced, and every later countdown on it ignored.
          logAndCaptureError("NativePlayer next episode swap failed", error, {
            itemId: next.Id,
          });
          onSwapSettled();
        });
      }),

      addNativePlayerListener("onPreviousEpisodeRequested", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        session.positionMs = payload.positionSec * 1000;
        if (syncRef.current.enabled) {
          void syncRef.current.requestPrevious().catch(() => {});
          return;
        }
        const previous = previousItemRef.current;
        if (!previous) return;
        resetStillWatchingSession();
        void playAdjacentItem(session, previous);
      }),

      addNativePlayerListener("onEpisodeSelected", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad || !payload.itemId) return;
        session.positionMs = payload.positionSec * 1000;
        if (syncRef.current.enabled) {
          void syncRef.current
            .playItems([payload.itemId], 0, 0)
            .catch(() => {});
          return;
        }
        void (async () => {
          let target: BaseItemDto | undefined;
          let itemIsComplete = false;
          if (session.offline) {
            target = downloadUtils.getDownloadedItemById(payload.itemId)
              ?.item as BaseItemDto | undefined;
            itemIsComplete = Boolean(target);
          } else {
            const cachedEpisode = episodeListItemsRef.current.get(
              payload.itemId,
            );
            if (cachedEpisode && hasInitialPlaybackData(cachedEpisode)) {
              target = cachedEpisode;
            } else if (apiRef.current) {
              const res = await getLibraryApi(apiRef.current)
                .getItem({
                  itemId: payload.itemId,
                  userId: userRef.current?.Id,
                })
                .catch(() => null);
              target = res?.data;
              itemIsComplete = Boolean(target);
            }
          }
          if (!target) {
            if (sessionRef.current === session) {
              void updateNativePlayerMetadata(
                buildMetadata(session.item, apiRef.current),
              );
              void nativePlayerShowNotice(t("player.failed_to_get_stream_url"));
              void nativePlayerPlay();
            }
            return;
          }
          resetStillWatchingSession();
          await playAdjacentItem(session, target, { itemIsComplete });
        })();
      }),

      addNativePlayerListener("onEpisodeSeasonSelected", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad || !payload.seasonId) return;
        const item = session.item;
        if (item.Type !== "Episode" || !item.SeriesId) return;
        void (async () => {
          try {
            let episodes: BaseItemDto[] = [];
            if (session.offline) {
              const seasonNumber = Number(payload.seasonId);
              if (Number.isFinite(seasonNumber)) {
                episodes = getDownloadedEpisodesForSeason(
                  downloadUtils.getDownloadedItems(),
                  item.SeriesId ?? "",
                  seasonNumber,
                );
              }
            } else if (apiRef.current) {
              const res = await getShowApi(apiRef.current).getEpisodes({
                seriesId: item.SeriesId ?? "",
                seasonId: payload.seasonId,
                userId: userRef.current?.Id,
                enableUserData: true,
                fields: [
                  "Overview",
                  "MediaSources",
                  "MediaStreams",
                  "Trickplay",
                ],
              });
              episodes = res.data.Items ?? [];
            }
            if (sessionRef.current !== session) return;
            for (const episode of episodes) {
              if (episode.LocationType === "Virtual" || !episode.Id) continue;
              episodeListItemsRef.current.set(episode.Id, episode);
            }
            await updateNativePlayerSeasonEpisodes(
              payload.seasonId,
              mapEpisodeListItems(episodes, item.Id),
            );
          } catch {
            if (sessionRef.current === session) {
              await updateNativePlayerSeasonEpisodes(payload.seasonId, []);
            }
          }
        })();
      }),

      addNativePlayerListener("onQualitySelected", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad || session.offline) return;
        // "Auto" stays Auto, measured by the re-negotiation.
        const requested = fromNativeQualityIndex(payload.bitrateValue);
        if (requested === session.bitrateValue) return;
        // The user's pick goes first: this stream stops adapting while it is
        // asked for, and adapts again only if it could not start.
        const { adaptive } = session;
        session.adaptive = undefined;
        void replaceStream(session, {
          bitrateValue: requested,
          positionTicks: msToTicks(payload.positionSec * 1000),
        }).then((replaced) => {
          if (replaced || sessionRef.current !== session) return;
          session.adaptive = adaptive;
          adaptive?.swapFailed(Date.now());
        });
      }),

      addNativePlayerListener("onSubtitleScaleChange", (payload) => {
        const session = sessionRef.current;
        if (!session) return;
        // Global setting, same as the JS player's in-menu subtitle scale.
        // Native already applied it live on the engine.
        updateSettings({ subtitleSize: payload.scale });
      }),

      addNativePlayerListener("onOrientationChangeRequested", (payload) => {
        if (!sessionRef.current || !managesNativeOrientationInJs()) return;
        // The in-player rotate button. The VC flipped its own mask, but when
        // the landscape-on-open setting armed a window-level
        // expo-screen-orientation lock, that mask outvotes the VC — re-lock
        // it to the requested orientation so the rotation actually happens.
        void lockOrientation(
          payload.orientation === "portrait"
            ? OrientationLock.PORTRAIT_UP
            : OrientationLock.LANDSCAPE,
        );
      }),

      addNativePlayerListener("onSpeedChange", (payload) => {
        // Persist like the JS player's plain speed rows (scope "all") so the
        // next stream load resolves the same speed instead of a stale one.
        const session = sessionRef.current;
        const currentSettings = settingsRef.current;
        if (!session || session.awaitingLoad || !currentSettings) return;
        if (syncRef.current.enabled) {
          void nativePlayerSetSpeed(1);
          return;
        }
        updatePlaybackSpeedSettings(
          payload.speed,
          PlaybackSpeedScope.All,
          session.item,
          currentSettings,
          updateSettings,
        );
      }),

      addNativePlayerListener("onPictureInPictureChange", (payload) => {
        nativePipRef.current = payload.isActive;
        // Informational; reporting continues off onProgress either way.
      }),

      addNativePlayerListener("onError", (payload) => {
        const session = sessionRef.current;
        // The error stops the video and its card waits for a tap, with no play
        // state on iOS or ExoPlayer. A video that plays on is held again by
        // its next play state.
        holdInactivity(false);
        logAndCaptureError("NativePlayer playback error", payload.error, {
          container: session?.stream?.mediaSource?.Container,
          transcoding: !!session?.stream?.mediaSource?.TranscodingUrl,
          offline: session?.offline,
          itemType: session?.item?.Type,
        });
        const recovery = payload.recovery;
        if (
          !session?.item.Id ||
          !recovery ||
          (recovery.itemId && recovery.itemId !== session.item.Id)
        )
          return;
        if (playbackRetryRef.current) {
          if (session.retry?.isCurrent()) playbackRetryRef.current.fail();
          return;
        }
        const positionSec = isLiveTvItem(session.item)
          ? 0
          : Number.isFinite(recovery.positionSec) && recovery.positionSec > 0
            ? recovery.positionSec
            : session.positionMs / 1000;
        session.positionMs = positionSec * 1000;
        const itemId = session.item.Id;
        const retry = createPlaybackRetry(
          (isCurrent) => {
            const current = sessionRef.current;
            if (current?.item.Id !== itemId) return Promise.resolve(false);
            return replaceStream(current, {
              positionTicks: msToTicks(positionSec * 1000),
              retry: { isCurrent, positionSec, autoplay: recovery.autoplay },
            });
          },
          () => {
            if (sessionRef.current?.item.Id !== itemId) return;
            holdInactivity(false);
            void showNativePlaybackError(payload.error).catch(() => {});
          },
          scheduleNativePlaybackRetry,
        );
        playbackRetryRef.current = retry;
        retry.fail();
      }),

      addNativePlayerListener("onPlaybackEnded", (payload) => {
        const session = sessionRef.current;
        // The outgoing stream's end during an in-place swap arrives here
        // first and its dismiss right behind it; the tracked position has to
        // survive intact for the teardown of a session whose own onLoad has
        // not arrived (resolveTeardownReport).
        if (!session || session.awaitingLoad) return;
        if (playbackRetryRef.current && !session.retry?.isCurrent()) return;
        cancelPlaybackRetry();
        session.positionMs = payload.positionSec * 1000;
        session.cachedToEnd = true;
        if (
          syncRef.current.enabled &&
          session.isReady &&
          session.syncPlaylistItemId === syncRef.current.currentPlaylistItemId
        )
          syncRef.current.notifyEnded(session.syncPlaylistItemId);
      }),

      addNativePlayerListener("onDismiss", (payload) => {
        syncBufferingReporter.reset();
        const session = sessionRef.current;
        if (!session) {
          const pendingShell = pendingShellRef.current;
          if (!pendingShell) return;
          pendingShell.dismissed = true;
          pendingShellRef.current = null;
          nativePipRef.current = false;
          if (!pendingShell.closingForFailure) {
            ++playRequestTokenRef.current;
          }
          if (managesNativeOrientationInJs()) unlockOrientation();
          holdInactivity(false);
          return;
        }
        nativePipRef.current = false;
        lastDismissalRef.current = { session, reason: payload.reason };
        // Closing the player is not leaving the group: only Leave is.
        if (syncRef.current.enabled && payload.reason !== "programmatic")
          void syncRef.current.stopWatching().catch(() => {});
        void teardownSession(
          session,
          playbackRetryRef.current ? undefined : payload.positionSec,
        );
      }),
      // The output sheet handed the video off: the receiver gets the item where the player paused, then the player
      // closes and the receiver's controls open, or it says why and plays on.
      addNativePlayerListener(
        "onCastHandOffRequested",
        ({ positionSec, itemId, wasPlaying = true }) => {
          const session = sessionRef.current;
          const currentApi = apiRef.current;
          const userId = userRef.current?.Id;
          const target = remoteTarget();
          const request = {
            // None known is none named, whichever way the player said it.
            itemId: itemId ?? undefined,
            session,
            inSyncPlay: syncRef.current.enabled,
            receiverConnected: target.state === "connected",
            wasPlaying,
          };
          if (
            !session ||
            !currentApi ||
            !userId ||
            !target.target ||
            !mayHandOff(request)
          ) {
            if (stepAfterRefusal(request).kind === "resume")
              void nativePlayerPlay();
            return;
          }
          // A later hand-off, to another receiver say, owns the player once it starts.
          const handOff = ++handOffCountRef.current;
          void sendToReceiver(
            { api: currentApi, userId, store, t },
            resolveCastHandOff(session, positionSec),
            target.target,
            // Another item in the player by then, or a group it now plays for: nothing goes to the receiver.
            () => sessionRef.current !== session || syncRef.current.enabled,
          ).then((result) => {
            const current = sessionRef.current;
            // The player closed meanwhile: what the receiver plays is the user's.
            if (!current) return;
            const step = nextStepAfterSend(result, {
              latest: handOff === handOffCountRef.current,
              inSyncPlay: syncRef.current.enabled,
              wasPlaying,
              // Another episode, or played here again while the receiver loaded.
              movedOn: current !== session || session.isPlaying,
            });
            switch (step.kind) {
              case "dismiss": {
                // Wait for the dismissal animation before presenting the Cast controls (iOS drops a presentation over a dismissing VC).
                // Read as the player starts closing: a play asked for during the load is a swap of this player,
                // which closes with it.
                const token = playRequestTokenRef.current;
                const choice = currentPlayChoice();
                void dismissNativePlayer()
                  .catch(() => {})
                  .then(() => {
                    // A play asked for during the animation owns the screen, one the JS player takes included,
                    // which this token does not count.
                    if (
                      token !== playRequestTokenRef.current ||
                      !isLatestPlayChoice(choice)
                    )
                      return;
                    void showExpandedControls();
                  });
                return;
              }
              case "notice":
                void nativePlayerShowNotice(step.message);
                if (step.resume) void nativePlayerPlay();
                return;
              case "resume":
                void nativePlayerPlay();
                return;
              case "stopReceiver": {
                // The session the load went to, which a TV that just connected did not have yet when it began. Its
                // client acts on nothing once another session is current: a TV picked meanwhile is the user's.
                if (result.status === "loaded")
                  void castClientFor(result.session)
                    .stop()
                    .catch(() => {});
                return;
              }
              case "none":
                return;
            }
          });
        },
      ),
      addNativePlayerListener("onOutputSheetOpened", () => {
        const controller = dlnaCastRef.current;
        const session = sessionRef.current;
        const canDiscoverDlna =
          !Platform.isTV &&
          !syncRef.current.enabled &&
          !session?.offline &&
          isDlnaAvailable();
        if (!canDiscoverDlna) return;
        outputSheetOpenRef.current = true;
        controller.startDiscovery();
        const knownDevices =
          dlnaDevicesRef.current.length > 0
            ? dlnaDevicesRef.current
            : controller.devices.length > 0
              ? controller.devices
              : getDlnaDevices();
        dlnaDevicesRef.current = knownDevices;
        pushDlnaDevicesToPicker(knownDevices);
      }),
      addNativePlayerListener(
        "onDlnaAction",
        ({ action, deviceId, positionSec, itemId, wasPlaying = true }) => {
          const controller = dlnaCastRef.current;
          const session = sessionRef.current;
          if (!session) return;
          if (action === "remote") {
            const token = playRequestTokenRef.current;
            const choice = currentPlayChoice();
            void dismissNativePlayer()
              .catch(() => {})
              .then(() => {
                if (
                  token !== playRequestTokenRef.current ||
                  !isLatestPlayChoice(choice)
                ) {
                  return;
                }
                controller.openRemoteSheet();
              });
            return;
          }
          if (itemId && session.item.Id !== itemId) {
            if (wasPlaying) void nativePlayerPlay();
            return;
          }
          const findDevice = (list: DlnaDevice[]) =>
            list.find((candidate) => candidate.id === deviceId);
          const device =
            findDevice(dlnaDevicesRef.current) ??
            findDevice(controller.devices) ??
            findDevice(getDlnaDevices());
          if (!device || syncRef.current.enabled) {
            if (wasPlaying) void nativePlayerPlay();
            return;
          }
          dlnaPositionOverrideTicksRef.current = msToTicks(
            resolveDlnaHandOffPositionSec({
              awaitingLoad: session.awaitingLoad,
              reportedPositionSec: positionSec,
              sessionPositionMs: session.positionMs,
            }) * 1000,
          );
          const token = playRequestTokenRef.current;
          const choice = currentPlayChoice();
          void controller
            .castToDevice(device)
            .then(() => {
              if (
                sessionRef.current !== session ||
                token !== playRequestTokenRef.current ||
                !isLatestPlayChoice(choice)
              ) {
                return;
              }
              dlnaPositionOverrideTicksRef.current = null;
              void dismissNativePlayer()
                .catch(() => {})
                .then(() => {
                  if (
                    token !== playRequestTokenRef.current ||
                    !isLatestPlayChoice(choice)
                  ) {
                    return;
                  }
                  controller.openRemoteSheet();
                });
            })
            .catch(() => {
              if (
                sessionRef.current !== session ||
                token !== playRequestTokenRef.current ||
                !isLatestPlayChoice(choice)
              )
                return;
              dlnaPositionOverrideTicksRef.current = null;
              void nativePlayerShowNotice(t("dlna.load_failed"));
              if (wasPlaying) void nativePlayerPlay();
            });
        },
      ),
    ];

    // Listeners replaced while a stall lasts: the cleanup stopped looking at
    // it, these listeners look on, from the session's own state.
    const current = sessionRef.current;
    if (
      current?.adaptive &&
      !current.awaitingLoad &&
      current.isBuffering &&
      current.isPlaying
    ) {
      watchStall(current);
    }

    return () => {
      for (const subscription of subscriptions) {
        subscription?.remove();
      }
      const session = sessionRef.current;
      if (session?.stallWatch) {
        clearInterval(session.stallWatch);
        session.stallWatch = undefined;
      }
    };
  }, [
    buildProgressInfo,
    reportNativeProgress,
    applySubtitleSelection,
    applyLocalSubtitleSelection,
    handleAudioSelection,
    handleSubtitleSelection,
    handleSubtitleSearch,
    handleSubtitleDownload,
    handleMuteChanged,
    evaluateAutoSubtitle,
    playAdjacentItem,
    buildNextEpisodePayload,
    resolveSessionNextItem,
    pushTrackMenus,
    mapEpisodeListItems,
    replaceStream,
    teardownSession,
    cancelPlaybackRetry,
    downloadUtils,
    updateSettings,
    lockOrientation,
    syncBufferingReporter,
    holdInactivity,
    store,
    t,
  ]);

  // MARK: - Remote control (Jellyfin WebSocket)

  // Server-initiated "Play me this item". Moved here from WebSocketProvider so
  // the native/route decision lives next to the session logic. Falls back to
  // the JS route when the native player declines.
  useEffect(
    () =>
      subscribe("Play", (data: unknown) => {
        const req = chooseRemotePlay(data);
        if (!req) return;
        if (syncRef.current.enabled && !req.offline) {
          void syncRef.current
            .playItems([req.itemId], 0, req.playbackPositionTicks || 0)
            .catch(() => {});
          return;
        }
        // Someone chose this play, from another client: a new session.
        resetStillWatchingSession();
        // A play chosen after this one, here or remotely, owns playback.
        const choice = currentPlayChoice();
        void (async () => {
          // The WS Play path must pick the same player the play button would.
          const useNative = isNativeChromeActive(settingsRef.current);
          const presented = useNative && (await presentFromRequest(req));
          if (!presented) {
            // A player still on its session declined it: refused now, or
            // closing that player a moment later would open the item.
            if (sessionRef.current && isNativePlayerPresented()) return;
            const token = playRequestTokenRef.current;
            // iOS keeps a closing player presented through its fade-out, so
            // wait it out first, as a native present does.
            await waitForClosingNativePlayer();
            if (!isLatestPlayChoice(choice)) return;
            // A native player asked for since owns playback too: a SyncPlay
            // group start presents one with no play choice.
            if (token !== playRequestTokenRef.current) return;
            // Never stack the JS route under a still-presented native player.
            if (isNativePlayerPresented()) return;
            router.push(
              `/(auth)/player/direct-player?${toDirectPlayerQuery(req)}` as any,
            );
          }
        })();
      }),
    [subscribe, presentFromRequest],
  );

  // Remote control while the native player is up. The JS player route and a
  // native session are mutually exclusive, so handling these here cannot
  // double-handle with hooks/useWebsockets.
  //
  // Subscribed rather than read off `lastMessage`: that slot keeps only the
  // newest message, and the socket carries session broadcasts continuously, so
  // a command could be overwritten before the effect ever ran. It made remote
  // control look like it worked and then quietly stop.
  useEffect(() => {
    const handle = (
      command: string | undefined,
      args?: Record<string, any>,
    ) => {
      if (!command) return;
      // A play still on its way gives way to a Stop sent after it: one waiting for a closing player, and one still
      // negotiating while the Stop closes the player it found.
      if (command === "Stop") {
        ++playRequestTokenRef.current;
        const pendingShell = pendingShellRef.current;
        if (pendingShell) {
          pendingShell.dismissed = true;
          pendingShellRef.current = null;
          void dismissNativePlayer().catch(() => {});
        }
      }
      const session = sessionRef.current;
      if (!session) return;

      if (syncRef.current.enabled) {
        const sync = syncRef.current;
        switch (command) {
          case "PlayPause":
            void (
              session.isPlaying ? sync.requestPause() : sync.requestUnpause()
            ).catch(() => {});
            return;
          case "Pause":
            void sync.requestPause().catch(() => {});
            return;
          case "Unpause":
            void sync.requestUnpause().catch(() => {});
            return;
          case "Stop":
            void sync.requestStop().catch(() => {});
            return;
          case "Seek": {
            // A channel has nowhere to seek to, and the group's Seek would
            // reach every member.
            if (isLiveTvItem(session.item)) return;
            const ticks = Number(args?.SeekPositionTicks);
            if (Number.isFinite(ticks))
              void sync.requestSeek(ticks).catch(() => {});
            return;
          }
          case "NextTrack":
            void sync.requestNext().catch(() => {});
            return;
          case "PreviousTrack":
            void sync.requestPrevious().catch(() => {});
            return;
        }
      }

      switch (command) {
        case "PlayPause":
          void (session.isPlaying ? nativePlayerPause() : nativePlayerPlay());
          break;
        case "Pause":
          void nativePlayerPause();
          break;
        case "Unpause":
          void nativePlayerPlay();
          break;
        case "Stop":
          void dismissNativePlayer();
          break;
        case "ToggleMute":
          // Mutes the player, not the device: leaving the player while muted
          // must not strand the device at zero with nothing to restore it.
          void nativePlayerToggleMute();
          break;
        case "Seek": {
          const ticks = Number(args?.SeekPositionTicks);
          if (Number.isFinite(ticks)) {
            void nativePlayerSeekTo(ticksToSeconds(ticks));
          }
          break;
        }
        case "SetAudioStreamIndex": {
          const index = Number(args?.Index);
          if (Number.isFinite(index)) {
            void handleAudioSelection(
              session,
              index,
              session.positionMs / 1000,
            );
          }
          break;
        }
        case "SetSubtitleStreamIndex": {
          const index = Number(args?.Index);
          if (Number.isFinite(index)) {
            void handleSubtitleSelection(
              session,
              index,
              session.positionMs / 1000,
            );
          }
          break;
        }
        // Picked from another client: plays someone chose, new sessions.
        case "NextTrack": {
          const next = resolveSessionNextItem(session);
          if (!next) break;
          resetStillWatchingSession();
          void playAdjacentItem(session, next);
          break;
        }
        case "PreviousTrack": {
          const previous = previousItemRef.current;
          if (!previous) break;
          resetStillWatchingSession();
          void playAdjacentItem(session, previous);
          break;
        }
        default:
          break;
      }
    };

    const unsubscribeGeneral = subscribe("GeneralCommand", (data: any) =>
      handle(data?.Name, data?.Arguments),
    );
    // Playstate carries its own payload flat rather than under Arguments.
    const unsubscribePlaystate = subscribe("Playstate", (data: any) =>
      handle(data?.Command, data),
    );
    return () => {
      unsubscribeGeneral();
      unsubscribePlaystate();
    };
  }, [
    subscribe,
    handleAudioSelection,
    handleSubtitleSelection,
    playAdjacentItem,
    resolveSessionNextItem,
  ]);

  // Logout mid-playback tears the player down.
  useEffect(() => {
    if (!user && sessionRef.current) {
      void dismissNativePlayer();
    }
  }, [user]);

  // The music player reads this to leave a remote's command to the video.
  useVideoSession(isActive);

  // BackHandler for Android: hardware back button dismisses presented native player
  useEffect(() => {
    if (!isActive) return;
    const backSub = BackHandler.addEventListener("hardwareBackPress", () => {
      void dismissNativePlayer();
      return true;
    });
    return () => {
      backSub.remove();
    };
  }, [isActive]);

  const contextValue = useMemo(
    () => ({ presentFromRequest, prepareFromRequest, isActive }),
    [presentFromRequest, prepareFromRequest, isActive],
  );

  return (
    <NativePlayerContext.Provider value={contextValue}>
      {children}
      {/* Android TV overlays the player directly on MainActivity without navigating,
          so winning the SystemBars stack keeps system bars hidden there.
          Android phone/tablet uses a dedicated NativePlayerActivity that owns its
          own immersive window directly. */}
      {isActive && Platform.OS === "android" && Platform.isTV && (
        <SystemBars hidden />
      )}
      <DlnaCastSheet
        controller={dlnaCast}
        title={activeDlnaContext.item?.Name ?? ""}
      />
    </NativePlayerContext.Provider>
  );
};
