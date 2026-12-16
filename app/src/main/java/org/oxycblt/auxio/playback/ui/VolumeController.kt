/*
 * Copyright (c) 2026 Best Music project
 * VolumeController.kt is part of Pulse, a fork of Auxio.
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

package org.oxycblt.auxio.playback.ui

import android.content.Context
import android.database.ContentObserver
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import com.google.android.material.button.MaterialButton
import com.google.android.material.slider.Slider
import org.oxycblt.auxio.R

/**
 * Drives the in-app volume row: a slider for the phone's media volume plus a mute button and a
 * "louder" button. Follows the hardware volume buttons too, so both always agree.
 */
class VolumeController(
    context: Context,
    private val slider: Slider,
    private val muteButton: MaterialButton,
    private val upButton: MaterialButton,
) {
    private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val resolver = context.contentResolver
    private val stream = AudioManager.STREAM_MUSIC
    private val min = audio.getStreamMinVolume(stream)
    private val max = audio.getStreamMaxVolume(stream)

    /** Volume to go back to when un-muting. */
    private var beforeMute = -1

    // Volume changes (buttons, other apps) are announced through the settings provider.
    private val observer =
        object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) = sync()
        }

    fun attach() {
        slider.valueFrom = min.toFloat()
        slider.valueTo = max.toFloat()
        slider.stepSize = 1f
        slider.addOnChangeListener { _, value, fromUser ->
            if (fromUser) set(value.toInt())
        }
        muteButton.setOnClickListener {
            val now = current()
            if (now > min) {
                beforeMute = now
                set(min)
            } else {
                set(if (beforeMute > min) beforeMute else maxOf(min + 1, max / 3))
            }
        }
        // Some phones (HyperOS) have 150 tiny volume steps; a tap should still feel like a step.
        val tapStep = maxOf(1, (max - min) / 10)
        upButton.setOnClickListener { set(current() + tapStep) }
        resolver.registerContentObserver(Settings.System.CONTENT_URI, true, observer)
        sync()
    }

    fun release() {
        resolver.unregisterContentObserver(observer)
        slider.clearOnChangeListeners()
        muteButton.setOnClickListener(null)
        upButton.setOnClickListener(null)
    }

    private fun current() = audio.getStreamVolume(stream)

    private fun set(volume: Int) {
        val target = volume.coerceIn(min, max)
        audio.setStreamVolume(stream, target, 0)
        if (current() < target) {
            // Android held it back (hearing-safety limit on headphones). Ask again with the
            // system UI so the user sees the warning and can allow it.
            audio.setStreamVolume(stream, target, AudioManager.FLAG_SHOW_UI)
        }
        sync()
    }

    /** Make the row show the real volume (Android may refuse or cap a change). */
    private fun sync() {
        val now = current()
        if (slider.value.toInt() != now) slider.value = now.toFloat()
        muteButton.setIconResource(
            if (now <= min) R.drawable.ic_volume_off_24 else R.drawable.ic_volume_down_24
        )
        upButton.isEnabled = now < max
    }
}
