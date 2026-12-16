/*
 * Copyright (c) 2026 Best Music project
 * Connection.kt is part of Pulse, a fork of Auxio.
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

import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.Socket
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * A message link between a member and the host: a Wi-Fi socket ([Connection]) or an internet
 * peer-to-peer link ([RtcLink]). Sends never block the caller.
 */
interface Link {
    val closed: Boolean

    /** The other phone's address on the Wi-Fi, or "" when it's reached over the internet. */
    val remoteIp: String

    /** True when the link was opened with the room's secret code, so no PIN is needed. */
    val trusted: Boolean
        get() = false

    /** Internet links also carry song data for the room; Wi-Fi links don't need to. */
    val tunnel: FileTunnel?
        get() = null

    /** How long [read] waits before giving up on a silent link. */
    fun setReadTimeout(ms: Int)

    fun send(message: JSONObject)

    /** Blocks until the next message. Null when the link has ended; throws when it timed out. */
    fun read(): JSONObject?

    /** Send a last message, then close once it's written. */
    fun sendAndClose(message: JSONObject)

    fun close()
}

/** One newline-delimited JSON link between two phones on the same Wi-Fi. */
class Connection(val socket: Socket) : Link {
    private val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
    private val writer =
        BufferedWriter(OutputStreamWriter(socket.getOutputStream(), Charsets.UTF_8))
    private val out = Executors.newSingleThreadExecutor()

    @Volatile
    override var closed = false
        private set

    override val remoteIp: String
        get() = socket.inetAddress?.hostAddress ?: ""

    override fun setReadTimeout(ms: Int) {
        socket.soTimeout = ms
    }

    override fun send(message: JSONObject) {
        if (closed) return
        val line = message.toString()
        try {
            out.execute {
                try {
                    writer.write(line)
                    writer.write("\n")
                    writer.flush()
                } catch (e: Exception) {
                    close()
                }
            }
        } catch (_: Exception) {
            // executor already shut down
        }
    }

    override fun read(): JSONObject? {
        while (!closed) {
            val line = reader.readLine() ?: return null
            if (line.isBlank()) continue
            return try {
                JSONObject(line)
            } catch (e: Exception) {
                continue
            }
        }
        return null
    }

    override fun sendAndClose(message: JSONObject) {
        send(message)
        try {
            out.execute { close() }
        } catch (_: Exception) {
            close()
        }
    }

    override fun close() {
        if (closed) return
        closed = true
        try {
            socket.close()
        } catch (_: Exception) {}
        out.shutdown()
    }
}
