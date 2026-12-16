/*
 * Copyright (c) 2026 Best Music project
 * RoomClient.kt is part of Pulse, a fork of Auxio.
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
import java.net.InetSocketAddress
import java.net.Socket
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject
import timber.log.Timber as L

/** This phone's link to a room hosted on another phone. */
class RoomClient(
    val hostAddress: String,
    private val port: Int,
    private val name: String,
    private val pin: String,
    private val filePort: Int,
    private val listener: Listener,
) {
    interface Listener {
        fun onWelcome(myId: String)

        fun onState(state: RoomState)

        /** The link ended. [reason] is for the user. */
        fun onEnded(reason: String)
    }

    private var conn: Connection? = null

    @Volatile private var leaving = false

    // Clock sync: keep the few most recent samples and trust the one with the shortest round trip.
    private class Sample(val rtt: Long, val offset: Long)

    private val samples = ArrayDeque<Sample>()

    @Volatile private var offset = 0L

    /** Our best estimate of the host's clock right now. */
    fun hostNow() = SystemClock.elapsedRealtime() + offset

    fun connect() {
        thread(name = "room-client", isDaemon = true) {
            val c: Connection
            try {
                val socket = Socket()
                socket.connect(InetSocketAddress(hostAddress, port), 6000)
                socket.tcpNoDelay = true
                socket.soTimeout = 20_000
                c = Connection(socket)
                conn = c
                c.send(
                    JSONObject()
                        .put("t", "hello")
                        .put("v", ROOM_PROTOCOL_VERSION)
                        .put("name", name)
                        .put("pin", pin)
                        .put("filePort", filePort)
                )
            } catch (e: Exception) {
                L.d("Could not reach room: $e")
                listener.onEnded("Couldn't reach the room. Are you on the same Wi-Fi?")
                return@thread
            }
            startPinging(c)
            var reason = "Lost connection to the room."
            try {
                while (true) {
                    val msg = c.read() ?: break
                    when (msg.optString("t")) {
                        "welcome" -> listener.onWelcome(msg.optString("you"))
                        "state" -> listener.onState(RoomState.fromJson(msg))
                        "pong" -> onPong(msg.optLong("c"), msg.optLong("h"))
                        "reject" -> {
                            reason = msg.optString("reason", "The room refused to let you in.")
                            break
                        }
                        "kicked" -> {
                            reason = "The host removed you from the room."
                            break
                        }
                        "closed" -> {
                            reason = "The host ended the room."
                            break
                        }
                    }
                }
            } catch (e: Exception) {
                L.d("Room link ended: $e")
            }
            c.close()
            if (!leaving) listener.onEnded(reason)
        }
    }

    private fun startPinging(c: Connection) {
        thread(name = "room-ping", isDaemon = true) {
            var sent = 0
            while (!c.closed) {
                c.send(JSONObject().put("t", "ping").put("c", SystemClock.elapsedRealtime()))
                sent++
                // A quick burst first to lock in the clock, then a steady heartbeat.
                Thread.sleep(if (sent < 8) 150L else 2000L)
            }
        }
    }

    private fun onPong(sentAt: Long, hostTime: Long) {
        val now = SystemClock.elapsedRealtime()
        val rtt = now - sentAt
        if (rtt < 0 || rtt > 5000) return
        synchronized(samples) {
            samples.addLast(Sample(rtt, hostTime + rtt / 2 - now))
            while (samples.size > 12) samples.removeFirst()
            offset = samples.minBy { it.rtt }.offset
        }
    }

    fun leave() {
        leaving = true
        conn?.sendAndClose(JSONObject().put("t", "bye"))
    }

    // ---- requests (the host checks permissions) ----

    fun command(action: String, posMs: Long? = null) =
        send(JSONObject().put("t", "cmd").put("a", action).apply { posMs?.let { put("pos", it) } })

    fun add(offers: List<SongOffer>) =
        send(
            JSONObject()
                .put("t", "add")
                .put("items", JSONArray().apply { offers.forEach { put(it.toJson()) } })
        )

    fun move(from: Int, to: Int) = send(JSONObject().put("t", "move").put("from", from).put("to", to))

    fun remove(itemId: String) = send(JSONObject().put("t", "remove").put("id", itemId))

    fun jump(itemId: String) = send(JSONObject().put("t", "jump").put("id", itemId))

    private fun send(o: JSONObject) {
        conn?.send(o)
    }
}
