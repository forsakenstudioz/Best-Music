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

/** One newline-delimited JSON link between two phones. Sends never block the caller. */
class Connection(val socket: Socket) {
    private val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
    private val writer =
        BufferedWriter(OutputStreamWriter(socket.getOutputStream(), Charsets.UTF_8))
    private val out = Executors.newSingleThreadExecutor()

    @Volatile
    var closed = false
        private set

    fun send(message: JSONObject) {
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

    /** Blocks until the next message. Null when the link has ended. */
    fun read(): JSONObject? {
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

    /** Send a last message, then close once it's written. */
    fun sendAndClose(message: JSONObject) {
        send(message)
        try {
            out.execute { close() }
        } catch (_: Exception) {
            close()
        }
    }

    fun close() {
        if (closed) return
        closed = true
        try {
            socket.close()
        } catch (_: Exception) {}
        out.shutdown()
    }
}
