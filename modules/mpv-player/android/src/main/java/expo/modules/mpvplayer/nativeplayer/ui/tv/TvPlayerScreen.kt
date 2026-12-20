package expo.modules.mpvplayer.nativeplayer.ui.tv

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AspectRatio
import androidx.compose.material.icons.filled.HighQuality
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Text
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.TvFocusZone
import expo.modules.mpvplayer.nativeplayer.TvMenuScreen
import expo.modules.mpvplayer.nativeplayer.deriveTvFocusZone
import kotlinx.coroutines.delay
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

@Composable
fun TvPlayerScreen(
    viewModel: PlayerViewModel,
    onZoneChanged: (TvFocusZone) -> Unit,
    modifier: Modifier = Modifier
) {
    val currentZone by remember(viewModel) {
        derivedStateOf { deriveTvFocusZone(viewModel) }
    }

    LaunchedEffect(currentZone) {
        onZoneChanged(currentZone)
    }

    var lastFocusedControl by remember { mutableStateOf<TvControl?>(TvControl.PLAY_PAUSE) }
    val focusRequesters = remember {
        TvControl.entries.associateWith { FocusRequester() }
    }
    val timelineFocus = remember { FocusRequester() }
    val playFocus = focusRequesters.getValue(TvControl.PLAY_PAUSE)
    val topLeftFocus = focusRequesters.getValue(TvControl.BACK)
    val timelineOrPlayFocus = if (viewModel.isLive) playFocus else timelineFocus

    val showChrome = viewModel.controlsVisible || viewModel.isScrubbing || viewModel.seekFeedbackVisible
    val isModalOpen = viewModel.errorMessage != null ||
            viewModel.tvMenuRoute.isNotEmpty() ||
            viewModel.showSyncPlayQueue ||
            viewModel.showEpisodeList ||
            viewModel.showSubtitleSearch ||
            viewModel.showStillWatching ||
            viewModel.showExitConfirmation

    Box(modifier = modifier.fillMaxSize()) {
        // --- 1. Scrims & Chrome Layer ---
        AnimatedVisibility(
            visible = showChrome && !isModalOpen,
            enter = fadeIn(),
            exit = fadeOut()
        ) {
            Box(modifier = Modifier.fillMaxSize()) {
                Column(modifier = Modifier.fillMaxSize()) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(170.dp)
                            .background(
                                Brush.verticalGradient(
                                    colors = listOf(
                                        TvPalette.DarkScrim,
                                        Color.Transparent
                                    )
                                )
                            )
                    )
                    Spacer(modifier = Modifier.weight(1f))
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(230.dp)
                            .background(
                                Brush.verticalGradient(
                                    colors = listOf(
                                        Color.Transparent,
                                        TvPalette.DarkScrim
                                    )
                                )
                            )
                    )
                }

                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(
                            horizontal = TvMetrics.INSET_H,
                            vertical = TvMetrics.INSET_V
                        ),
                    verticalArrangement = Arrangement.SpaceBetween
                ) {
                    TvTopChromeBar(
                        viewModel = viewModel,
                        focusRequesters = focusRequesters,
                        onControlFocused = { lastFocusedControl = it },
                        showButtons = currentZone == TvFocusZone.CHROME && !isModalOpen,
                        downTarget = timelineOrPlayFocus
                    )

                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        TvTransportBar(
                            viewModel = viewModel,
                            focusRequester = timelineFocus,
                            upTarget = topLeftFocus,
                            downTarget = playFocus,
                            focusEnabled = currentZone == TvFocusZone.CHROME && !isModalOpen
                        )

                        if (currentZone == TvFocusZone.CHROME && !isModalOpen) {
                            TvControlsRow(
                                viewModel = viewModel,
                                lastFocused = lastFocusedControl,
                                onControlFocused = { lastFocusedControl = it },
                                focusRequesters = focusRequesters,
                                modifier = Modifier.focusProperties {
                                    up = if (viewModel.isLive) topLeftFocus else timelineFocus
                                }
                            )
                        }
                    }
                }
            }
        }

        // --- 2. Status Overlays Layer ---
        TvStatusOverlays(viewModel = viewModel)

        // --- 3. Menu Panel Drawer Layer ---
        if (viewModel.tvMenuRoute.isNotEmpty()) {
            TvMenuPanel(viewModel = viewModel)
        }

        // --- 4. Episode Shelf Layer ---
        if (viewModel.showEpisodeList) {
            TvEpisodeShelf(
                viewModel = viewModel,
                modifier = Modifier.align(Alignment.BottomCenter)
            )
        }

        // --- 5. Subtitle Search Panel Layer ---
        if (viewModel.showSubtitleSearch) {
            TvSubtitleSearchPanel(viewModel = viewModel)
        }

        // --- 6. Still Watching Overlay Layer ---
        if (viewModel.showStillWatching) {
            TvStillWatchingOverlay(viewModel = viewModel)
        }

        // --- 7. Exit Confirmation Overlay Layer ---
        if (viewModel.showExitConfirmation) {
            TvExitConfirmation(viewModel = viewModel)
        }

        // --- 8. Error Overlay Layer ---
        if (viewModel.errorMessage != null) {
            TvErrorOverlay(viewModel = viewModel)
        }

        if (viewModel.showSyncPlayQueue && viewModel.errorMessage == null) TvSyncPlayPanel(viewModel = viewModel)
    }
}

@Composable
private fun TvTopChromeBar(
    viewModel: PlayerViewModel,
    focusRequesters: Map<TvControl, FocusRequester>,
    onControlFocused: (TvControl) -> Unit,
    showButtons: Boolean,
    downTarget: FocusRequester,
    modifier: Modifier = Modifier
) {
    var clockText by remember { mutableStateOf(formatTvWallClock()) }
    var throughputText by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        while (true) {
            clockText = formatTvWallClock()
            delay(15_000L)
        }
    }

    LaunchedEffect(viewModel) {
        while (true) {
            throughputText = formatTvLiveThroughput(viewModel.technicalInfo())
            delay(2_000L)
        }
    }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 20.dp)
        ) {
            Text(
                text = clockText,
                color = TvPalette.OnSurface,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.align(Alignment.Center)
            )

            Row(
                modifier = Modifier.align(Alignment.CenterEnd),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                viewModel.playMethod?.let { method ->
                    Text(
                        text = if (method == "Transcode") "TC" else "HW+",
                        color = TvPalette.OnSurface.copy(alpha = 0.9f),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
                throughputText?.let { rate ->
                    Text(
                        text = rate,
                        color = TvPalette.OnSurfaceDim,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium
                    )
                }
            }
        }

        if (showButtons) {
            Row(
                modifier = Modifier.fillMaxWidth().focusProperties { down = downTarget },
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    TvIconButton(
                        control = TvControl.BACK,
                        icon = Icons.AutoMirrored.Filled.ArrowBack,
                        contentDescription = viewModel.str("close", "Close"),
                        focusRequester = focusRequesters.getValue(TvControl.BACK),
                        onFocused = onControlFocused,
                        onClick = { viewModel.requestExitConfirmation() }
                    )

                    viewModel.syncPlay?.let { state ->
                        Text(
                            text = "${state.groupName} · ${if (state.connected) state.status else viewModel.syncStr("reconnecting", "Reconnecting")}",
                            color = TvPalette.OnSurface,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .clip(RoundedCornerShape(10.dp))
                                .background(TvPalette.SurfaceGlass)
                                .border(1.dp, TvPalette.Hairline, RoundedCornerShape(10.dp))
                                .padding(horizontal = 12.dp, vertical = 6.dp)
                        )
                    }
                }

                Spacer(modifier = Modifier.weight(1f))

                TvPillGroup {
                    if (viewModel.capabilities.zoom) {
                        TvPillIconButton(
                            control = TvControl.ZOOM,
                            icon = Icons.Filled.AspectRatio,
                            contentDescription = viewModel.str("zoomToFill", "Zoom to fill"),
                            focusRequester = focusRequesters.getValue(TvControl.ZOOM),
                            onFocused = onControlFocused,
                            active = viewModel.isZoomedToFill,
                            onClick = { viewModel.toggleZoomToFill() }
                        )
                    }

                    if (viewModel.qualityMenu.isNotEmpty()) {
                        TvPillIconButton(
                            control = TvControl.QUALITY,
                            icon = Icons.Filled.HighQuality,
                            contentDescription = viewModel.str("quality", "Quality"),
                            focusRequester = focusRequesters.getValue(TvControl.QUALITY),
                            onFocused = onControlFocused,
                            onClick = { viewModel.openTvMenu(TvMenuScreen.QUALITY) }
                        )
                    }

                    TvPillIconButton(
                        control = TvControl.MORE,
                        icon = Icons.Filled.MoreVert,
                        contentDescription = viewModel.str("playback_options", "More"),
                        focusRequester = focusRequesters.getValue(TvControl.MORE),
                        onFocused = onControlFocused,
                        active = viewModel.sleepTimerMinutes != null || viewModel.showTechnicalInfo,
                        onClick = { viewModel.openTvMenu(TvMenuScreen.MORE) }
                    )
                }
            }
        }
    }
}

private fun formatTvWallClock(): String =
    SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date())

private fun formatTvLiveThroughput(info: Map<String, Any>): String? {
    val cacheSpeed = (info["cacheSpeed"] as? Number)?.toDouble() ?: 0.0
    if (cacheSpeed > 0.0) {
        val mbPerSec = cacheSpeed / (1024.0 * 1024.0)
        return if (mbPerSec >= 1.0) {
            String.format(Locale.US, "%.1f MB/s", mbPerSec)
        } else {
            "${(cacheSpeed / 1024.0).roundToInt()} KB/s"
        }
    }
    val videoBitrate = (info["videoBitrate"] as? Number)?.toDouble() ?: 0.0
    if (videoBitrate > 0.0) {
        val mbps = videoBitrate / 1_000_000.0
        return if (mbps >= 1.0) {
            String.format(Locale.US, "%.1f Mbps", mbps)
        } else {
            "${(videoBitrate / 1_000.0).roundToInt()} Kbps"
        }
    }
    return null
}
