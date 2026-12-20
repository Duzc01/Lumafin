package expo.modules.mpvplayer.nativeplayer

import android.view.KeyEvent
import kotlin.math.min

class TvRemoteKeyHandler(
    private val viewModel: PlayerViewModel,
    private val onErrorConfirmed: () -> Unit
) {
    /**
     * A skip key. A live stream has nowhere to skip to: the key brings the
     * chrome up, LIVE badge included, where a film flashes its bar.
     */
    private fun skip(seconds: Double, flash: Boolean) {
        // The error screen covers the player: nothing to skip, nothing to show.
        if (viewModel.errorMessage != null) return
        if (viewModel.isLive) {
            viewModel.showControls()
            return
        }
        viewModel.seekBy(seconds)
        if (flash) viewModel.flashSeekFeedback()
    }

    fun restoreFocus() {
        if (deriveTvFocusZone(viewModel) != TvFocusZone.NONE) {
            viewModel.restoreTvControlsFocus()
        }
    }

    fun intercept(event: KeyEvent, focusParkedOnHost: Boolean = false): Boolean {
        val keyCode = event.keyCode
        val action = event.action
        val repeatCount = event.repeatCount
        val zone = deriveTvFocusZone(viewModel)

        // The error closes even if focus has not reached its confirmation button yet.
        if (zone == TvFocusZone.ERROR) {
            when (keyCode) {
                KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                    if (action == KeyEvent.ACTION_UP && repeatCount == 0) onErrorConfirmed()
                }
            }
            return true
        }

        // 1. Back Key: Cascade
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            if (action == KeyEvent.ACTION_UP && repeatCount == 0) {
                when {
                    // An entry's page is one step inside the panel.
                    viewModel.showSyncPlayQueue && viewModel.syncPlayEntryMenu != null ->
                        viewModel.syncPlayEntryMenu = null
                    viewModel.showSyncPlayQueue -> viewModel.closeSyncPlayQueue()
                    viewModel.showExitConfirmation -> {
                        viewModel.dismissExitConfirmation()
                    }
                    viewModel.showSubtitleSearch -> {
                        viewModel.closeSubtitleSearch()
                        viewModel.showControls()
                    }
                    viewModel.tvMenuRoute.isNotEmpty() -> {
                        viewModel.popTvMenu()
                    }
                    viewModel.showEpisodeList -> {
                        viewModel.showEpisodeList = false
                    }
                    viewModel.isScrubbing -> {
                        viewModel.cancelScrub()
                    }
                    viewModel.controlsVisible -> {
                        viewModel.controlsVisible = false
                    }
                    viewModel.countdownRemaining != null -> {
                        viewModel.cancelNextEpisodeCountdown()
                    }
                    viewModel.seekFeedbackVisible -> {
                        viewModel.hideSeekFeedback()
                    }
                    else -> {
                        viewModel.requestExitConfirmation()
                    }
                }
            }
            return true
        }

        if (keyCode == KeyEvent.KEYCODE_MENU || keyCode == KeyEvent.KEYCODE_INFO) {
            if (action == KeyEvent.ACTION_UP && repeatCount == 0 && viewModel.errorMessage == null) {
                when {
                    viewModel.showSyncPlayQueue -> {
                        viewModel.closeSyncPlayQueue()
                        viewModel.showControls()
                    }
                    viewModel.showSubtitleSearch -> {
                        viewModel.closeSubtitleSearch()
                        viewModel.showControls()
                    }
                    viewModel.tvMenuRoute.isNotEmpty() -> {
                        viewModel.closeTvMenu()
                        viewModel.showControls()
                    }
                    viewModel.showEpisodeList -> {
                        viewModel.showEpisodeList = false
                        viewModel.showControls()
                    }
                    viewModel.showExitConfirmation -> {
                        viewModel.dismissExitConfirmation()
                        viewModel.showControls()
                    }
                    viewModel.isScrubbing -> {
                        viewModel.cancelScrub()
                        viewModel.showControls()
                    }
                    viewModel.controlsVisible -> {
                        viewModel.controlsVisible = false
                    }
                    else -> {
                        viewModel.showControls()
                    }
                }
            }
            return true
        }

        // 2. Media Transport Keys (Always handled)
        when (keyCode) {
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                if (action == KeyEvent.ACTION_UP && repeatCount == 0) {
                    if (viewModel.isScrubbing) {
                        viewModel.commitScrubAndPlay()
                    } else {
                        viewModel.togglePlayPause()
                    }
                }
                return true
            }
            KeyEvent.KEYCODE_MEDIA_PLAY -> {
                if (action == KeyEvent.ACTION_UP && repeatCount == 0) {
                    if (viewModel.isScrubbing) {
                        viewModel.commitScrubAndPlay()
                    } else {
                        viewModel.play()
                    }
                }
                return true
            }
            KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                if (action == KeyEvent.ACTION_UP && repeatCount == 0) {
                    viewModel.pause()
                }
                return true
            }
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                if (action == KeyEvent.ACTION_UP && repeatCount == 0) {
                    skip(viewModel.uiOptions.seekForwardSec, flash = !viewModel.controlsVisible)
                }
                return true
            }
            KeyEvent.KEYCODE_MEDIA_REWIND -> {
                if (action == KeyEvent.ACTION_UP && repeatCount == 0) {
                    skip(-viewModel.uiOptions.seekBackwardSec, flash = !viewModel.controlsVisible)
                }
                return true
            }
            KeyEvent.KEYCODE_MEDIA_NEXT -> {
                if (action == KeyEvent.ACTION_UP && repeatCount == 0) {
                    viewModel.playNextEpisode()
                }
                return true
            }
            KeyEvent.KEYCODE_MEDIA_PREVIOUS -> {
                if (action == KeyEvent.ACTION_UP && repeatCount == 0) {
                    if (viewModel.syncPlayActive) viewModel.playPreviousEpisode()
                    else viewModel.seekTo(0.0)
                }
                return true
            }
            KeyEvent.KEYCODE_MEDIA_STOP -> {
                if (action == KeyEvent.ACTION_UP && repeatCount == 0) {
                    if (viewModel.syncPlayActive) viewModel.syncPlayAction("stop")
                    else viewModel.requestExitConfirmation()
                }
                return true
            }
        }

        // While the controls are up, directional keys fall through to the Compose
        // focus engine below — re-arm the auto-hide timer here or the controls
        // vanish mid-navigation once the original delay elapses.
        if (viewModel.controlsVisible && action == KeyEvent.ACTION_DOWN) {
            when (keyCode) {
                KeyEvent.KEYCODE_DPAD_LEFT,
                KeyEvent.KEYCODE_DPAD_RIGHT,
                KeyEvent.KEYCODE_DPAD_UP,
                KeyEvent.KEYCODE_DPAD_DOWN,
                KeyEvent.KEYCODE_DPAD_CENTER,
                KeyEvent.KEYCODE_ENTER,
                KeyEvent.KEYCODE_NUMPAD_ENTER -> viewModel.scheduleAutoHide()
            }
        }

        // 3. DPAD / Directional Keys (Handled only when zone == NONE or scrubbing)
        if (focusParkedOnHost && zone != TvFocusZone.NONE) {
            when (keyCode) {
                KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN,
                KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                    if (action == KeyEvent.ACTION_UP) restoreFocus()
                    return true
                }
            }
        }

        if (zone == TvFocusZone.NONE || viewModel.isScrubbing) {
            when (keyCode) {
                KeyEvent.KEYCODE_DPAD_CENTER,
                KeyEvent.KEYCODE_ENTER,
                KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                    if (action == KeyEvent.ACTION_UP && repeatCount == 0) {
                        when {
                            viewModel.countdownRemaining != null -> {
                                viewModel.playNextEpisode()
                            }
                            viewModel.isScrubbing -> {
                                viewModel.commitScrub()
                            }
                            viewModel.activeSegment != null -> {
                                viewModel.skipActiveSegment()
                            }
                            else -> {
                                viewModel.showControls()
                            }
                        }
                    }
                    return true
                }
                KeyEvent.KEYCODE_DPAD_LEFT -> {
                    if (action == KeyEvent.ACTION_DOWN) {
                        if (viewModel.isScrubbing) {
                            val mult = min(
                                1.0 + repeatCount.toDouble() / PlayerConstants.TV_SCRUB_ACCEL_REPEATS_PER_STEP,
                                PlayerConstants.TV_SCRUB_ACCEL_MAX_MULTIPLIER
                            )
                            viewModel.nudgeScrub(-viewModel.uiOptions.seekBackwardSec * mult)
                        } else if (!viewModel.syncPlayActive || repeatCount == 0) {
                            // A held key repeats about 20 times a second, and in
                            // a group every one would be a seek for everyone.
                            skip(-viewModel.uiOptions.seekBackwardSec, flash = true)
                        }
                    }
                    return true
                }
                KeyEvent.KEYCODE_DPAD_RIGHT -> {
                    if (action == KeyEvent.ACTION_DOWN) {
                        if (viewModel.isScrubbing) {
                            val mult = min(
                                1.0 + repeatCount.toDouble() / PlayerConstants.TV_SCRUB_ACCEL_REPEATS_PER_STEP,
                                PlayerConstants.TV_SCRUB_ACCEL_MAX_MULTIPLIER
                            )
                            viewModel.nudgeScrub(viewModel.uiOptions.seekForwardSec * mult)
                        } else if (!viewModel.syncPlayActive || repeatCount == 0) {
                            skip(viewModel.uiOptions.seekForwardSec, flash = true)
                        }
                    }
                    return true
                }
                KeyEvent.KEYCODE_DPAD_UP,
                KeyEvent.KEYCODE_DPAD_DOWN -> {
                    if (action == KeyEvent.ACTION_UP && repeatCount == 0) {
                        if (viewModel.errorMessage == null && !viewModel.isScrubbing) {
                            viewModel.showControls()
                        }
                    }
                    return true
                }
            }
        }

        return false
    }
}
