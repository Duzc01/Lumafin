package expo.modules.mpvplayer.nativeplayer

import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

// On a phone the native player showed no error at all, so a failed load left a black
// screen with no way out but Back. Its error card closes the player as on iOS, under
// the error reason.
@RunWith(RobolectricTestRunner::class)
class PlayerViewModelErrorTest {
    @Test
    fun closingTheErrorCardDismissesThePlayerForTheError() {
        val viewModel = PlayerViewModel()
        val reasons = mutableListOf<String>()
        viewModel.onDismissRequested = { reasons += it }

        viewModel.onError("mpv could not load the media")
        viewModel.dismissError()

        assertEquals("mpv could not load the media", viewModel.errorMessage)
        assertEquals(listOf("error"), reasons)
    }

    @Test
    fun tvSelectDismissesTheErrorEvenWhenFocusIsParked() {
        val viewModel = PlayerViewModel()
        val reasons = mutableListOf<String>()
        viewModel.onDismissRequested = { reasons += it }
        val remote = TvRemoteKeyHandler(viewModel, viewModel::dismissError)

        viewModel.showPlaybackError("The stream could not recover")
        remote.intercept(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER), focusParkedOnHost = true)
        remote.intercept(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DPAD_CENTER), focusParkedOnHost = true)

        assertEquals(listOf("error"), reasons)
    }
}
