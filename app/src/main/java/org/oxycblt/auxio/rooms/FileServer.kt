/*
 * Copyright (c) 2026 Best Music project
 * FileServer.kt is part of Pulse, a fork of Auxio.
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
import android.net.Uri
import java.io.BufferedInputStream
import java.io.FileInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread
import timber.log.Timber as L

/**
 * A tiny HTTP server that streams only the songs this phone offered to the room, each under an
 * unguessable token. Supports Range requests so other phones can seek.
 */
class FileServer(context: Context) {
    private class Entry(val uri: Uri, val size: Long, val mime: String)

    private val resolver = context.applicationContext.contentResolver
    private val entries = ConcurrentHashMap<String, Entry>()
    private val random = SecureRandom()
    private var server: ServerSocket? = null

    @Volatile
    var port = 0
        private set

    fun start() {
        if (server != null) return
        val s = ServerSocket(0)
        server = s
        port = s.localPort
        thread(name = "room-files", isDaemon = true) {
            while (!s.isClosed) {
                val client =
                    try {
                        s.accept()
                    } catch (e: SocketException) {
                        break
                    }
                thread(name = "room-file-conn", isDaemon = true) { serve(client) }
            }
        }
        L.d("Room file server on port $port")
    }

    fun stop() {
        try {
            server?.close()
        } catch (_: Exception) {}
        server = null
        entries.clear()
    }

    /** Make a song available to the room. Returns its token. */
    fun offer(uri: Uri, size: Long, mime: String?): String {
        val bytes = ByteArray(12).also { random.nextBytes(it) }
        val token = bytes.joinToString("") { "%02x".format(it) }
        entries[token] = Entry(uri, size, mime ?: "application/octet-stream")
        return token
    }

    fun withdraw(token: String) {
        entries.remove(token)
    }

    private fun serve(socket: Socket) {
        socket.use { s ->
            try {
                s.soTimeout = 20_000
                val input = BufferedInputStream(s.getInputStream())
                val out = s.getOutputStream()
                val requestLine = readLine(input) ?: return
                val headers = HashMap<String, String>()
                while (true) {
                    val line = readLine(input) ?: return
                    if (line.isEmpty()) break
                    val colon = line.indexOf(':')
                    if (colon > 0) {
                        headers[line.substring(0, colon).trim().lowercase()] =
                            line.substring(colon + 1).trim()
                    }
                }
                val parts = requestLine.split(" ")
                if (parts.size < 2) return
                val method = parts[0]
                val token = parts[1].removePrefix("/s/").substringBefore('?')
                val entry = entries[token]
                if (entry == null || (method != "GET" && method != "HEAD")) {
                    respond(out, "404 Not Found", mapOf("Content-Length" to "0"))
                    return
                }
                send(out, method == "HEAD", entry, headers["range"])
            } catch (e: Exception) {
                // Peers close connections whenever they seek or skip; that's normal.
                L.d("File connection ended: $e")
            }
        }
    }

    private fun send(out: OutputStream, headOnly: Boolean, e: Entry, range: String?) {
        val size = e.size
        var start = 0L
        var end = size - 1
        var partial = false
        if (range != null && range.startsWith("bytes=") && size > 0) {
            val spec = range.removePrefix("bytes=").substringBefore(',')
            val a = spec.substringBefore('-')
            val b = spec.substringAfter('-', "")
            if (a.isEmpty()) {
                // "bytes=-N": the last N bytes
                start = maxOf(0, size - (b.toLongOrNull() ?: 0))
            } else {
                start = a.toLongOrNull() ?: 0
                if (b.isNotEmpty()) end = minOf(end, b.toLongOrNull() ?: end)
            }
            if (start >= size) {
                respond(
                    out,
                    "416 Range Not Satisfiable",
                    mapOf("Content-Range" to "bytes */$size", "Content-Length" to "0"),
                )
                return
            }
            partial = true
        }
        val length = end - start + 1
        val headers =
            linkedMapOf(
                "Content-Type" to e.mime,
                "Accept-Ranges" to "bytes",
                "Content-Length" to length.toString(),
                "Cache-Control" to "no-store",
            )
        if (partial) headers["Content-Range"] = "bytes $start-$end/$size"
        respond(out, if (partial) "206 Partial Content" else "200 OK", headers)
        if (headOnly) return

        resolver.openFileDescriptor(e.uri, "r")?.use { pfd ->
            FileInputStream(pfd.fileDescriptor).use { fis ->
                fis.channel.position(start)
                copy(fis, out, length)
            }
        }
        out.flush()
    }

    private fun copy(input: InputStream, out: OutputStream, count: Long) {
        val buf = ByteArray(64 * 1024)
        var left = count
        while (left > 0) {
            val n = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
            if (n < 0) break
            out.write(buf, 0, n)
            left -= n
        }
    }

    private fun respond(out: OutputStream, status: String, headers: Map<String, String>) {
        val sb = StringBuilder("HTTP/1.1 $status\r\n")
        headers.forEach { (k, v) -> sb.append(k).append(": ").append(v).append("\r\n") }
        sb.append("Connection: close\r\n\r\n")
        out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
    }

    private fun readLine(input: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val c = input.read()
            if (c < 0) return if (sb.isEmpty()) null else sb.toString()
            if (c == '\n'.code) return sb.toString().trimEnd('\r')
            sb.append(c.toChar())
            if (sb.length > 8192) return null
        }
    }
}
