/*
 * Copyright (c) 2026 Best Music project
 * RoomModels.kt is part of Pulse, a fork of Auxio.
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

import org.json.JSONArray
import org.json.JSONObject

/*
 * Rooms protocol, version 1.
 *
 * Every phone in a room keeps one TCP connection to the host phone and exchanges
 * newline-delimited JSON messages ("t" = type):
 *
 * member -> host: hello {name, pin, filePort, v}, ping {c}, cmd {a, pos?}, add {items},
 *                 move {from, to}, remove {id}, jump {id}, bye
 * host -> member: welcome {you}, reject {reason}, pong {c, h}, state {...}, kicked, closed
 *
 * Songs are never copied between phones. Each phone runs a small file server for the songs it
 * added; the others stream from it while the song plays, the same way they'd stream a radio.
 */

const val ROOM_PROTOCOL_VERSION = 1
const val ROOM_SERVICE_TYPE = "_pulseroom._tcp"
const val ROOM_DEFAULT_PORT = 47470
const val HOST_ID = "host"

/** What a member is allowed to do. The host can always do everything. */
data class Perms(
    val play: Boolean = false, // play / pause / seek
    val skip: Boolean = false, // next / previous / jump to a song
    val add: Boolean = true, // add their own songs
    val order: Boolean = false, // move / remove songs in the queue
) {
    fun toJson() =
        JSONObject().put("play", play).put("skip", skip).put("add", add).put("order", order)

    companion object {
        val ALL = Perms(play = true, skip = true, add = true, order = true)

        fun fromJson(o: JSONObject?) =
            if (o == null) Perms()
            else
                Perms(
                    o.optBoolean("play"),
                    o.optBoolean("skip"),
                    o.optBoolean("add", true),
                    o.optBoolean("order"),
                )
    }
}

data class Member(
    val id: String,
    val name: String,
    /** LAN address of this member's file server. Empty for the host (members use the host IP). */
    val ip: String,
    val filePort: Int,
    val perms: Perms,
) {
    val isHost
        get() = id == HOST_ID

    fun toJson() =
        JSONObject()
            .put("id", id)
            .put("name", name)
            .put("ip", ip)
            .put("filePort", filePort)
            .put("perms", perms.toJson())

    companion object {
        fun fromJson(o: JSONObject) =
            Member(
                o.getString("id"),
                o.optString("name"),
                o.optString("ip"),
                o.optInt("filePort"),
                Perms.fromJson(o.optJSONObject("perms")),
            )
    }
}

/** A song offered to the room (not yet given an id or owner). */
data class SongOffer(
    val token: String,
    val title: String,
    val artist: String,
    val album: String,
    val durationMs: Long,
) {
    fun toJson() =
        JSONObject()
            .put("token", token)
            .put("title", title)
            .put("artist", artist)
            .put("album", album)
            .put("dur", durationMs)

    companion object {
        fun fromJson(o: JSONObject) =
            SongOffer(
                o.getString("token"),
                o.optString("title"),
                o.optString("artist"),
                o.optString("album"),
                o.optLong("dur"),
            )
    }
}

data class QueueItem(
    val id: String,
    val owner: String,
    val token: String,
    val title: String,
    val artist: String,
    val album: String,
    val durationMs: Long,
) {
    fun toJson() =
        JSONObject()
            .put("id", id)
            .put("owner", owner)
            .put("token", token)
            .put("title", title)
            .put("artist", artist)
            .put("album", album)
            .put("dur", durationMs)

    companion object {
        fun fromJson(o: JSONObject) =
            QueueItem(
                o.getString("id"),
                o.getString("owner"),
                o.getString("token"),
                o.optString("title"),
                o.optString("artist"),
                o.optString("album"),
                o.optLong("dur"),
            )
    }
}

/**
 * Everything about a room, as decided by the host.
 *
 * Playback position is an "anchor": at host clock time [anchorHostMs] the song was (or will be) at
 * [anchorPosMs]. While [playing], position = anchorPosMs + (hostNow - anchorHostMs). Anchors may be
 * slightly in the future so every phone has time to buffer before the song starts.
 *
 * [index] == queue.size means the queue has finished.
 */
data class RoomState(
    val roomName: String = "",
    val members: List<Member> = emptyList(),
    val queue: List<QueueItem> = emptyList(),
    val index: Int = 0,
    val playing: Boolean = false,
    val anchorPosMs: Long = 0,
    val anchorHostMs: Long = 0,
    val version: Long = 0,
) {
    val current
        get() = queue.getOrNull(index)

    fun member(id: String) = members.find { it.id == id }

    fun positionAt(hostNowMs: Long) =
        if (playing) anchorPosMs + (hostNowMs - anchorHostMs) else anchorPosMs

    fun toJson(): JSONObject =
        JSONObject()
            .put("t", "state")
            .put("roomName", roomName)
            .put("members", JSONArray().apply { members.forEach { put(it.toJson()) } })
            .put("queue", JSONArray().apply { queue.forEach { put(it.toJson()) } })
            .put("index", index)
            .put("playing", playing)
            .put("anchorPos", anchorPosMs)
            .put("anchorHost", anchorHostMs)
            .put("version", version)

    companion object {
        fun fromJson(o: JSONObject): RoomState {
            val members = o.optJSONArray("members") ?: JSONArray()
            val queue = o.optJSONArray("queue") ?: JSONArray()
            return RoomState(
                o.optString("roomName"),
                List(members.length()) { Member.fromJson(members.getJSONObject(it)) },
                List(queue.length()) { QueueItem.fromJson(queue.getJSONObject(it)) },
                o.optInt("index"),
                o.optBoolean("playing"),
                o.optLong("anchorPos"),
                o.optLong("anchorHost"),
                o.optLong("version"),
            )
        }
    }
}
