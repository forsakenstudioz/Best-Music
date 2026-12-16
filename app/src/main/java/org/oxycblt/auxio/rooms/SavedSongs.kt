/*
 * Copyright (c) 2026 Best Music project
 * SavedSongs.kt is part of Pulse, a fork of Auxio.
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
import org.json.JSONArray
import org.json.JSONObject

/** Songs you liked in a room, saved by name only so you can find them later. */
class SavedSongs(context: Context) {
    data class Saved(
        val title: String,
        val artist: String,
        val album: String,
        val from: String,
        val time: Long,
    )

    private val prefs = context.applicationContext.getSharedPreferences("rooms_saved", 0)

    fun all(): List<Saved> {
        val arr = JSONArray(prefs.getString("list", "[]"))
        return List(arr.length()) {
            val o = arr.getJSONObject(it)
            Saved(
                o.optString("title"),
                o.optString("artist"),
                o.optString("album"),
                o.optString("from"),
                o.optLong("time"),
            )
        }
    }

    fun contains(title: String, artist: String) =
        all().any { it.title == title && it.artist == artist }

    /** Saves the song, or un-saves it if it was already saved. Returns whether it's now saved. */
    fun toggle(item: QueueItem, from: String): Boolean {
        val list = all().toMutableList()
        val existing = list.indexOfFirst { it.title == item.title && it.artist == item.artist }
        val saved =
            if (existing >= 0) {
                list.removeAt(existing)
                false
            } else {
                list.add(
                    0,
                    Saved(item.title, item.artist, item.album, from, System.currentTimeMillis()),
                )
                true
            }
        write(list)
        return saved
    }

    fun remove(s: Saved) = write(all().filterNot { it.title == s.title && it.artist == s.artist })

    private fun write(list: List<Saved>) {
        val arr = JSONArray()
        list.forEach {
            arr.put(
                JSONObject()
                    .put("title", it.title)
                    .put("artist", it.artist)
                    .put("album", it.album)
                    .put("from", it.from)
                    .put("time", it.time)
            )
        }
        prefs.edit().putString("list", arr.toString()).apply()
    }
}
