/*
 * Copyright (c) 2026 Best Music project
 * FileTunnel.kt is part of Pulse, a fork of Auxio.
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

import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.json.JSONObject
import timber.log.Timber as L

/**
 * Streams songs both ways over one internet link (a WebRTC data channel), for phones that can't
 * reach each other's [FileServer] directly. Either side can ask for a song by token from any byte
 * offset. The asker grants credit as it reads, so a paused player never makes the other phone
 * push a whole song into memory.
 *
 * Messages: text JSON `get {id, token, start}`, `ack {id, n}`, `cancel {id}`, `head {id, size,
 * mime}`, `err {id}`, `end {id}`; binary frames are a 4-byte id followed by song bytes.
 */
class FileTunnel(private val pipe: Pipe, private val source: (String, Long) -> FileServer.Source?) {
    /** The data channel underneath. */
    interface Pipe {
        val open: Boolean

        fun sendText(text: String): Boolean

        fun sendBinary(bytes: ByteArray): Boolean

        /** Bytes queued but not yet sent. */
        fun buffered(): Long
    }

    // ---- asking for songs ----

    private class Pending {
        val headLatch = CountDownLatch(1)
        @Volatile var size = -1L
        @Volatile var mime = ""
        @Volatile var failed = false
        val chunks = LinkedBlockingQueue<ByteArray>()
    }

    private val nextId = AtomicInteger(1)
    private val pending = ConcurrentHashMap<Int, Pending>()

    @Volatile private var closed = false

    /** Ask the other phone for [token] from byte [start]. Blocks until it answers. */
    fun fetch(token: String, start: Long): FileServer.Source? {
        if (closed || !pipe.open) return null
        val id = nextId.getAndIncrement()
        val p = Pending()
        pending[id] = p
        pipe.sendText(
            JSONObject().put("t", "get").put("id", id).put("token", token).put("start", start).toString()
        )
        if (!p.headLatch.await(20, TimeUnit.SECONDS) || p.failed || p.size < 0) {
            pending.remove(id)
            send(JSONObject().put("t", "cancel").put("id", id))
            return null
        }
        return FileServer.Source(p.size, p.mime, ChunkStream(id, p))
    }

    private inner class ChunkStream(private val id: Int, private val p: Pending) : InputStream() {
        private var cur: ByteArray? = null
        private var pos = 0
        private var consumed = 0L
        private var acked = 0L
        private var done = false

        private fun fill(): Boolean {
            if (done) return false
            val c = cur
            if (c != null && pos < c.size) return true
            val next =
                p.chunks.poll(30, TimeUnit.SECONDS) ?: throw IOException("Song stream stalled")
            if (next.isEmpty()) {
                // end of song (or of the link)
                done = true
                if (p.failed) throw IOException("Song stream ended early")
                return false
            }
            cur = next
            pos = 0
            return true
        }

        override fun read(): Int {
            if (!fill()) return -1
            val b = cur!![pos++].toInt() and 0xff
            counted(1)
            return b
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (len == 0) return 0
            if (!fill()) return -1
            val c = cur!!
            val n = minOf(len, c.size - pos)
            System.arraycopy(c, pos, b, off, n)
            pos += n
            counted(n)
            return n
        }

        private fun counted(n: Int) {
            consumed += n
            if (consumed - acked >= ACK_EVERY) {
                acked = consumed
                send(JSONObject().put("t", "ack").put("id", id).put("n", consumed))
            }
        }

        override fun close() {
            if (pending.remove(id) != null && !done) {
                send(JSONObject().put("t", "cancel").put("id", id))
            }
            done = true
        }
    }

    // ---- serving songs ----

    private class Serving {
        @Volatile var cancelled = false
        @Volatile var acked = 0L
        val lock = Object()
    }

    private val serving = ConcurrentHashMap<Int, Serving>()

    private fun serve(id: Int, token: String, start: Long) {
        val s = Serving()
        serving[id] = s
        thread(name = "room-tunnel-serve", isDaemon = true) {
            try {
                val src = source(token, start)
                if (src == null) {
                    send(JSONObject().put("t", "err").put("id", id))
                    return@thread
                }
                src.use {
                    send(JSONObject().put("t", "head").put("id", id).put("size", it.size).put("mime", it.mime))
                    val buf = ByteArray(CHUNK)
                    var sent = 0L
                    while (!s.cancelled && !closed) {
                        // Wait for credit, and for the channel to drain a little.
                        synchronized(s.lock) {
                            while (!s.cancelled && !closed && sent - s.acked > WINDOW) s.lock.wait(250)
                        }
                        while (!s.cancelled && !closed && pipe.buffered() > WINDOW) Thread.sleep(10)
                        if (s.cancelled || closed) break
                        val n = it.stream.read(buf, 4, buf.size - 4)
                        if (n < 0) {
                            send(JSONObject().put("t", "end").put("id", id))
                            break
                        }
                        ByteBuffer.wrap(buf, 0, 4).putInt(id)
                        if (!pipe.sendBinary(buf.copyOf(n + 4))) break
                        sent += n
                    }
                }
            } catch (e: Exception) {
                L.d("Tunnel serve $id ended: $e")
                send(JSONObject().put("t", "err").put("id", id))
            } finally {
                serving.remove(id)
            }
        }
    }

    // ---- incoming ----

    fun onText(text: String) {
        val m =
            try {
                JSONObject(text)
            } catch (e: Exception) {
                return
            }
        val id = m.optInt("id")
        when (m.optString("t")) {
            "get" -> serve(id, m.optString("token"), m.optLong("start"))
            "ack" -> serving[id]?.let { s ->
                    synchronized(s.lock) {
                        s.acked = maxOf(s.acked, m.optLong("n"))
                        s.lock.notifyAll()
                    }
                }
            "cancel" -> serving[id]?.let { s ->
                    s.cancelled = true
                    synchronized(s.lock) { s.lock.notifyAll() }
                }
            "head" -> pending[id]?.let { p ->
                    p.size = m.optLong("size", -1)
                    p.mime = m.optString("mime", "application/octet-stream")
                    p.headLatch.countDown()
                }
            "err" -> pending[id]?.let { p ->
                    p.failed = true
                    p.headLatch.countDown()
                    p.chunks.offer(ByteArray(0))
                }
            "end" -> pending[id]?.chunks?.offer(ByteArray(0))
        }
    }

    /** [data] must already be a copy: WebRTC reuses its buffers. */
    fun onBinary(data: ByteArray) {
        if (data.size < 4) return
        val id = ByteBuffer.wrap(data, 0, 4).int
        pending[id]?.chunks?.offer(data.copyOfRange(4, data.size))
    }

    fun close() {
        closed = true
        pending.values.forEach {
            it.failed = true
            it.headLatch.countDown()
            it.chunks.offer(ByteArray(0))
        }
        pending.clear()
        serving.values.forEach {
            it.cancelled = true
            synchronized(it.lock) { it.lock.notifyAll() }
        }
    }

    private fun send(o: JSONObject) {
        if (!closed && pipe.open) pipe.sendText(o.toString())
    }

    private companion object {
        /** Data channel messages above 16 KiB aren't safe everywhere. */
        const val CHUNK = 16 * 1024
        const val WINDOW = 1024 * 1024L
        const val ACK_EVERY = 256 * 1024L
    }
}
