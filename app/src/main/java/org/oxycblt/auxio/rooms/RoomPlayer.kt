/*
 * Copyright (c) 2026 Best Music project
 * RoomPlayer.kt is part of Pulse, a fork of Auxio.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

package org.oxycblt.auxio.rooms

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import kotlin.math.abs
import timber.log.Timber as L

/**
 * Plays whatever the room says, in step with everyone else.
 *
 * Small drift (under ~0.4 s) is corrected by playing a few percent faster or slower, which you
 * can't hear. Bigger drift is fixed with a seek. Must be used from the main thread.
 */
class RoomPlayer(
    context: Context,
    private val hostNow: () -> Long,
    private val urlFor: (QueueItem) -> String?,
    /** The song finished, or can't be played. */
    private val onDone: (itemId: String) -> Unit,
) {
    private val player =
        ExoPlayer.Builder(context)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build(),
                true,
            )
            .setHandleAudioBecomingNoisy(true)
            .build()
    private val handler = Handler(Looper.getMainLooper())
    private var state: RoomState? = null
    private var loadedId: String? = null
    private var lastSeekAt = 0L
    private var failedAt = 0L
    private var released = false

    /** How far this phone is from the room, in ms (+ = behind). For the UI. */
    var driftMs = 0L
        private set

    private val tick =
        object : Runnable {
            override fun run() {
                if (released) return
                sync()
                handler.postDelayed(this, 200)
            }
        }

    init {
        player.addListener(
            object : Player.Listener {
                override fun onPlaybackStateChanged(playbackState: Int) {
                    if (playbackState == Player.STATE_ENDED) loadedId?.let(onDone)
                }

                override fun onPlayerError(error: PlaybackException) {
                    L.w("Room player error: $error")
                    failedAt = SystemClock.elapsedRealtime()
                    loadedId?.let(onDone)
                    // Try again shortly (the owner's phone may just have been slow).
                    loadedId = null
                }
            }
        )
        handler.post(tick)
    }

    fun update(newState: RoomState) {
        state = newState
        sync()
    }

    fun release() {
        released = true
        handler.removeCallbacks(tick)
        player.release()
    }

    private fun sync() {
        val st = state ?: return
        val item = st.current
        if (item == null) {
            if (loadedId != null) {
                player.stop()
                player.clearMediaItems()
                loadedId = null
            }
            return
        }
        val nowLocal = SystemClock.elapsedRealtime()
        if (item.id != loadedId) {
            if (nowLocal - failedAt < 2000) return
            val url = urlFor(item) ?: return
            loadedId = item.id
            player.setMediaItem(MediaItem.Builder().setUri(url).setMediaId(item.id).build())
            player.prepare()
            lastSeekAt = 0
        }

        val target = st.positionAt(hostNow())
        if (target < 0) {
            // The song starts in a moment: be ready at the beginning.
            player.playWhenReady = false
            if (player.currentPosition > 300) player.seekTo(0)
            setSpeed(1f)
            return
        }
        if (player.playbackState != Player.STATE_READY) {
            player.playWhenReady = st.playing
            return
        }

        val actual = player.currentPosition
        val drift = target - actual
        driftMs = drift
        if (!st.playing) {
            player.playWhenReady = false
            setSpeed(1f)
            if (abs(drift) > 250) player.seekTo(target)
            return
        }

        player.playWhenReady = true
        when {
            abs(drift) > 400 && nowLocal - lastSeekAt > 1500 -> {
                // Aim a little ahead: a seek takes a moment before sound resumes.
                player.seekTo(target + 120)
                lastSeekAt = nowLocal
                setSpeed(1f)
            }
            abs(drift) > 30 -> setSpeed(if (drift > 0) 1.04f else 0.96f)
            else -> setSpeed(1f)
        }
    }

    private fun setSpeed(speed: Float) {
        if (player.playbackParameters.speed != speed) {
            player.playbackParameters = PlaybackParameters(speed)
        }
    }
}
