/*
 * Copyright (c) 2026 Iniya Isai
 * LikedSongs.kt is part of Auxio.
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

package org.oxycblt.auxio.playback.service

import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.oxycblt.auxio.music.MusicRepository
import org.oxycblt.musikr.Playlist
import org.oxycblt.musikr.Song
import timber.log.Timber as L

/**
 * "Liked songs": a normal playlist that the heart button (lock screen / notification) adds the
 * current song to or removes it from. Being a plain playlist, it shows up in the Playlists tab and
 * plays like any other.
 */
@Singleton
class LikedSongs @Inject constructor(private val musicRepository: MusicRepository) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var busy = false

    /** The "Liked songs" playlist, or null if nothing has been liked yet. */
    fun playlist(): Playlist? =
        musicRepository.library?.playlists?.firstOrNull {
            it.name.raw.trim().equals(PLAYLIST_NAME, ignoreCase = true)
        }

    fun isLiked(song: Song?): Boolean {
        if (song == null) return false
        return playlist()?.songs?.any { it.uid == song.uid } == true
    }

    /** Like the song if it isn't liked, otherwise unlike it. */
    fun toggle(song: Song) {
        if (busy) return
        busy = true
        scope.launch {
            try {
                val playlist = playlist()
                when {
                    playlist == null -> {
                        L.d("Creating liked songs playlist with $song")
                        musicRepository.createPlaylist(PLAYLIST_NAME, listOf(song))
                    }
                    playlist.songs.any { it.uid == song.uid } -> {
                        L.d("Unliking $song")
                        musicRepository.rewritePlaylist(
                            playlist,
                            playlist.songs.filterNot { it.uid == song.uid },
                        )
                    }
                    else -> {
                        L.d("Liking $song")
                        musicRepository.addToPlaylist(listOf(song), playlist)
                    }
                }
            } catch (e: Exception) {
                L.e("Could not update liked songs: $e")
            } finally {
                busy = false
            }
        }
    }

    companion object {
        const val PLAYLIST_NAME = "Liked songs"
    }
}
