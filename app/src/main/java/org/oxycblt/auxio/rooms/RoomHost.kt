/*
 * Copyright (c) 2026 Best Music project
 * RoomHost.kt is part of Pulse, a fork of Auxio.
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

import android.os.SystemClock
import java.net.BindException
import java.net.ServerSocket
import java.net.SocketException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject
import timber.log.Timber as L

/**
 * Runs a room on this phone: accepts members, owns the one true [RoomState], checks permissions
 * and tells everyone about every change.
 */
class RoomHost(
    roomName: String,
    hostName: String,
    hostFilePort: Int,
    val pin: String,
    private val onState: (RoomState) -> Unit,
) {
    private val lock = Any()
    private var state =
        RoomState(
            roomName = roomName,
            members = listOf(Member(HOST_ID, hostName, "", hostFilePort, Perms.ALL)),
        )
    private val conns = ConcurrentHashMap<String, Link>()
    private var server: ServerSocket? = null
    private val ticker = Executors.newSingleThreadScheduledExecutor()
    private var nextMember = 1
    private var nextItem = 1

    @Volatile
    var port = 0
        private set

    fun now() = SystemClock.elapsedRealtime()

    fun start() {
        val s =
            try {
                ServerSocket(ROOM_DEFAULT_PORT)
            } catch (e: BindException) {
                ServerSocket(0)
            }
        server = s
        port = s.localPort
        thread(name = "room-host", isDaemon = true) {
            while (!s.isClosed) {
                val socket =
                    try {
                        s.accept()
                    } catch (e: SocketException) {
                        break
                    }
                thread(name = "room-member", isDaemon = true) { admit(Connection(socket)) }
            }
        }
        // Safety net for songs whose end the host's own player didn't report.
        ticker.scheduleWithFixedDelay({ checkEnd() }, 500, 500, TimeUnit.MILLISECONDS)
        publish()
        L.d("Room host listening on $port")
    }

    fun close() {
        conns.values.forEach { it.sendAndClose(JSONObject().put("t", "closed")) }
        conns.clear()
        try {
            server?.close()
        } catch (_: Exception) {}
        ticker.shutdownNow()
    }

    fun snapshot() = synchronized(lock) { state }

    // ---- members ----

    /** A phone reached us over the internet ([RtcHost]); treat it like any other member. */
    fun attach(link: Link) {
        thread(name = "room-member", isDaemon = true) { admit(link) }
    }

    /** The internet link that carries [memberId]'s songs, if they joined over the internet. */
    fun tunnelOf(memberId: String): FileTunnel? = conns[memberId]?.tunnel

    private fun admit(conn: Link) {
        val id: String
        try {
            conn.setReadTimeout(10_000)
            val hello = conn.read()
            if (hello == null || hello.optString("t") != "hello") {
                conn.close()
                return
            }
            if (hello.optInt("v") != ROOM_PROTOCOL_VERSION) {
                conn.sendAndClose(reject("This room needs a newer or older version of Pulse."))
                return
            }
            if (!conn.trusted && hello.optString("pin") != pin) {
                conn.sendAndClose(reject("Wrong room PIN."))
                return
            }
            val ip = conn.remoteIp
            val name = hello.optString("name").take(40).ifBlank { "Guest" }
            synchronized(lock) {
                id = "m${nextMember++}"
                state =
                    state.copy(
                        members =
                            state.members + Member(id, name, ip, hello.optInt("filePort"), Perms())
                    )
            }
            conns[id] = conn
            conn.send(JSONObject().put("t", "welcome").put("you", id))
            publish()
            L.d("Member $id ($name) joined from $ip")
            // Members ping every couple of seconds, so a long silence means they're gone.
            conn.setReadTimeout(20_000)
        } catch (e: Exception) {
            conn.close()
            return
        }

        try {
            while (true) {
                val msg = conn.read() ?: break
                if (msg.optString("t") == "bye") break
                handle(id, conn, msg)
            }
        } catch (e: Exception) {
            L.d("Member $id link ended: $e")
        }
        dropMember(id)
    }

    private fun reject(reason: String) = JSONObject().put("t", "reject").put("reason", reason)

    private fun handle(id: String, conn: Link, msg: JSONObject) {
        when (msg.optString("t")) {
            "ping" ->
                conn.send(JSONObject().put("t", "pong").put("c", msg.optLong("c")).put("h", now()))
            "cmd" ->
                when (msg.optString("a")) {
                    "play" -> play(id)
                    "pause" -> pause(id)
                    "next" -> next(id)
                    "prev" -> prev(id)
                    "seek" -> seek(id, msg.optLong("pos"))
                }
            "add" -> {
                val arr = msg.optJSONArray("items") ?: JSONArray()
                add(id, List(arr.length()) { SongOffer.fromJson(arr.getJSONObject(it)) })
            }
            "move" -> move(id, msg.optInt("from"), msg.optInt("to"))
            "remove" -> remove(id, msg.optString("id"))
            "jump" -> jump(id, msg.optString("id"))
        }
    }

    private fun dropMember(id: String) {
        conns.remove(id)?.close()
        change(force = true) { s ->
            if (s.member(id) == null) return@change null
            // Their songs can't be streamed any more: drop the ones not played yet.
            val currentGone = s.current?.owner == id
            val keep = s.queue.filterIndexed { i, item -> item.owner != id || i < s.index }
            val st = s.copy(members = s.members.filter { it.id != id }, queue = keep)
            // If their song was playing, the next one takes its place at the same index.
            if (currentGone) startAt(st, s.index) else st.copy(index = indexOf(st, s.current))
        }
        L.d("Member $id left")
    }

    fun setPerms(memberId: String, perms: Perms) = change { s ->
        if (memberId == HOST_ID) return@change null
        s.copy(members = s.members.map { if (it.id == memberId) it.copy(perms = perms) else it })
    }

    fun kick(memberId: String) {
        conns[memberId]?.sendAndClose(JSONObject().put("t", "kicked"))
        dropMember(memberId)
    }

    // ---- playback (all permission-checked) ----

    private fun allowed(s: RoomState, by: String, check: (Perms) -> Boolean) =
        by == HOST_ID || s.member(by)?.perms?.let(check) == true

    fun play(by: String) = change { s ->
        if (!allowed(s, by) { it.play } || s.playing || s.current == null) return@change null
        s.copy(playing = true, anchorHostMs = now() + 400)
    }

    fun pause(by: String) = change { s ->
        if (!allowed(s, by) { it.play } || !s.playing) return@change null
        s.copy(playing = false, anchorPosMs = s.positionAt(now()).coerceAtLeast(0), anchorHostMs = now())
    }

    fun seek(by: String, posMs: Long) = change { s ->
        val cur = s.current ?: return@change null
        if (!allowed(s, by) { it.play }) return@change null
        val max = if (cur.durationMs > 0) cur.durationMs - 1000 else Long.MAX_VALUE
        s.copy(
            anchorPosMs = posMs.coerceIn(0, maxOf(0, max)),
            anchorHostMs = now() + if (s.playing) 600 else 0,
        )
    }

    fun next(by: String) = change { s ->
        if (!allowed(s, by) { it.skip } || s.current == null) return@change null
        startAt(s, s.index + 1)
    }

    fun prev(by: String) = change { s ->
        if (!allowed(s, by) { it.skip } || s.queue.isEmpty()) return@change null
        if (s.current != null && s.positionAt(now()) > 3000) startAt(s, s.index)
        else startAt(s, maxOf(0, minOf(s.index, s.queue.size) - 1))
    }

    fun jump(by: String, itemId: String) = change { s ->
        if (!allowed(s, by) { it.skip }) return@change null
        val i = s.queue.indexOfFirst { it.id == itemId }
        if (i < 0) null else startAt(s, i)
    }

    fun add(by: String, offers: List<SongOffer>) = change { s ->
        if (!allowed(s, by) { it.add } || offers.isEmpty()) return@change null
        val items =
            offers.take(200).map {
                QueueItem("q${nextItem++}", by, it.token, it.title, it.artist, it.album, it.durationMs)
            }
        val idle = s.index >= s.queue.size
        val st = s.copy(queue = s.queue + items)
        // Nothing was playing: start the first new song.
        if (idle) startAt(st, s.queue.size) else st
    }

    fun move(by: String, from: Int, to: Int) = change { s ->
        if (!allowed(s, by) { it.order }) return@change null
        if (from !in s.queue.indices || to !in s.queue.indices || from == to) return@change null
        val list = s.queue.toMutableList()
        list.add(to, list.removeAt(from))
        val st = s.copy(queue = list)
        st.copy(index = indexOf(st, s.current))
    }

    fun remove(by: String, itemId: String) = change { s ->
        val i = s.queue.indexOfFirst { it.id == itemId }
        if (i < 0) return@change null
        // Anyone may take back their own song; otherwise it needs the "order" permission.
        if (s.queue[i].owner != by && !allowed(s, by) { it.order }) return@change null
        val st = s.copy(queue = s.queue.filterIndexed { j, _ -> j != i })
        when {
            i < s.index -> st.copy(index = s.index - 1)
            i == s.index -> startAt(st, s.index)
            else -> st
        }
    }

    /** The host's own player finished (or couldn't play) [itemId]. */
    fun itemEnded(itemId: String) = change { s ->
        if (s.current?.id != itemId) null else startAt(s, s.index + 1)
    }

    private fun checkEnd() {
        change { s ->
            val cur = s.current ?: return@change null
            if (!s.playing || cur.durationMs <= 0) return@change null
            if (s.positionAt(now()) > cur.durationMs + 3000) startAt(s, s.index + 1) else null
        }
    }

    // ---- helpers ----

    /** Start the song at [i] from the beginning, giving every phone ~1.5 s to buffer. */
    private fun startAt(s: RoomState, i: Int): RoomState {
        val idx = i.coerceIn(0, s.queue.size)
        return s.copy(
            index = idx,
            playing = idx < s.queue.size,
            anchorPosMs = 0,
            anchorHostMs = now() + 1500,
        )
    }

    private fun indexOf(s: RoomState, item: QueueItem?): Int {
        if (item == null) return s.queue.size
        val i = s.queue.indexOfFirst { it.id == item.id }
        return if (i >= 0) i else minOf(s.index, s.queue.size)
    }

    private fun change(force: Boolean = false, block: (RoomState) -> RoomState?) {
        val changed =
            synchronized(lock) {
                val next = block(state) ?: return@synchronized force
                state = next.copy(version = state.version + 1)
                true
            }
        if (changed) publish()
    }

    private fun publish() {
        val s = synchronized(lock) { state }
        onState(s)
        val json = s.toJson()
        conns.values.forEach { it.send(json) }
    }
}
