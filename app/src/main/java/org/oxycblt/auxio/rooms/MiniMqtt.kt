/*
 * Copyright (c) 2026 Best Music project
 * MiniMqtt.kt is part of Pulse, a fork of Auxio.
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

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.IOException
import java.io.OutputStream
import java.net.InetSocketAddress
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import kotlin.concurrent.thread
import timber.log.Timber as L

/**
 * Just enough MQTT 3.1.1 (over TLS, QoS 0) to pass a few small messages between phones through a
 * free public broker. Rooms only use it to introduce two phones to each other; everything sent
 * through it is encrypted with the room code first (see [RoomSignal]).
 */
class MiniMqtt(val broker: Broker, private val onMessage: (topic: String, payload: ByteArray) -> Unit) {
    data class Broker(val host: String, val port: Int)

    private var socket: SSLSocket? = null
    private var out: OutputStream? = null
    private val writer = Executors.newSingleThreadScheduledExecutor()
    private var nextPacket = 1

    @Volatile
    var connected = false
        private set

    /** Called once if the broker link drops after connecting. */
    @Volatile var onLost: (() -> Unit)? = null

    /** Connect and wait for the broker to accept. Blocks; throws on failure. */
    fun connect(timeoutMs: Int = 8000) {
        // Try every address the broker has: some refuse IPv6 even though they publish it, and
        // phones on mobile data usually try IPv6 first.
        val addresses =
            java.net.InetAddress.getAllByName(broker.host).sortedBy {
                if (it is java.net.Inet4Address) 0 else 1
            }
        var s: SSLSocket? = null
        var last: Exception? = null
        for (a in addresses) {
            val attempt = SSLSocketFactory.getDefault().createSocket() as SSLSocket
            try {
                attempt.connect(InetSocketAddress(a, broker.port), timeoutMs / 2)
                s = attempt
                break
            } catch (e: Exception) {
                last = e
                try {
                    attempt.close()
                } catch (_: Exception) {}
            }
        }
        if (s == null) throw last ?: IOException("No address for ${broker.host}")
        s.soTimeout = timeoutMs
        // SNI, then check the certificate really belongs to this broker.
        try {
            val params = s.sslParameters
            params.serverNames = listOf(javax.net.ssl.SNIHostName(broker.host))
            s.sslParameters = params
        } catch (_: Exception) {}
        s.startHandshake()
        if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(broker.host, s.session)) {
            s.close()
            throw IOException("Certificate doesn't match ${broker.host}")
        }
        socket = s
        val o = s.getOutputStream()
        out = o
        val input = DataInputStream(BufferedInputStream(s.getInputStream()))

        val clientId = "pulse-" + ByteArray(8).also { SecureRandom().nextBytes(it) }.hex()
        val body = ByteArrayOutputStream()
        body.writeStr("MQTT")
        body.write(4) // protocol level 3.1.1
        body.write(0x02) // clean session
        body.write(0)
        body.write(KEEPALIVE_S) // keep alive (s)
        body.writeStr(clientId)
        writePacket(0x10, body.toByteArray())

        val type = input.readUnsignedByte()
        val len = readLength(input)
        val ack = ByteArray(len).also { input.readFully(it) }
        if (type != 0x20 || ack.size < 2 || ack[1].toInt() != 0) {
            s.close()
            throw IOException("Broker refused the connection")
        }
        connected = true
        s.soTimeout = 0
        writer.scheduleWithFixedDelay(
            { if (connected) send(0xC0, ByteArray(0)) },
            KEEPALIVE_S / 2L,
            KEEPALIVE_S / 2L,
            TimeUnit.SECONDS,
        )
        thread(name = "room-mqtt", isDaemon = true) { readLoop(input) }
    }

    private fun readLoop(input: DataInputStream) {
        try {
            while (connected) {
                val type = input.readUnsignedByte()
                val len = readLength(input)
                val data = ByteArray(len).also { input.readFully(it) }
                if (type and 0xF0 == 0x30) {
                    val topicLen = ((data[0].toInt() and 0xff) shl 8) or (data[1].toInt() and 0xff)
                    val topic = String(data, 2, topicLen, Charsets.UTF_8)
                    var at = 2 + topicLen
                    if ((type shr 1) and 3 > 0) at += 2 // packet id (we only ask for QoS 0)
                    try {
                        onMessage(topic, data.copyOfRange(at, data.size))
                    } catch (e: Exception) {
                        L.w("Room signal handler failed: $e")
                    }
                }
                // CONNACK/SUBACK/PINGRESP need nothing from us.
            }
        } catch (e: Exception) {
            if (connected) L.d("Broker ${broker.host} link ended: $e")
        }
        val wasConnected = connected
        close()
        if (wasConnected) onLost?.invoke()
    }

    fun subscribe(topic: String) {
        val body = ByteArrayOutputStream()
        val id = nextPacket++
        body.write(id shr 8)
        body.write(id and 0xff)
        body.writeStr(topic)
        body.write(0) // QoS 0
        send(0x82, body.toByteArray())
    }

    fun publish(topic: String, payload: ByteArray) {
        val body = ByteArrayOutputStream()
        body.writeStr(topic)
        body.write(payload)
        send(0x30, body.toByteArray())
    }

    fun close() {
        if (!connected && socket == null) return
        connected = false
        try {
            writer.execute {
                try {
                    out?.write(byteArrayOf(0xE0.toByte(), 0))
                } catch (_: Exception) {}
                try {
                    socket?.close()
                } catch (_: Exception) {}
                socket = null
            }
            writer.shutdown()
        } catch (_: Exception) {
            try {
                socket?.close()
            } catch (_: Exception) {}
        }
    }

    private fun send(type: Int, body: ByteArray) {
        try {
            writer.execute {
                try {
                    writePacket(type, body)
                } catch (e: Exception) {
                    L.d("Broker write failed: $e")
                    try {
                        socket?.close()
                    } catch (_: Exception) {}
                }
            }
        } catch (_: Exception) {
            // closed
        }
    }

    private fun writePacket(type: Int, body: ByteArray) {
        val o = out ?: return
        val header = ByteArrayOutputStream()
        header.write(type)
        var len = body.size
        do {
            var b = len % 128
            len /= 128
            if (len > 0) b = b or 0x80
            header.write(b)
        } while (len > 0)
        o.write(header.toByteArray())
        o.write(body)
        o.flush()
    }

    private fun readLength(input: DataInputStream): Int {
        var mult = 1
        var value = 0
        while (true) {
            val b = input.readUnsignedByte()
            value += (b and 0x7f) * mult
            if (b and 0x80 == 0) return value
            mult *= 128
            if (mult > 128 * 128 * 128) throw IOException("Bad packet length")
        }
    }

    private fun ByteArrayOutputStream.writeStr(s: String) {
        val b = s.toByteArray(Charsets.UTF_8)
        write(b.size shr 8)
        write(b.size and 0xff)
        write(b)
    }

    companion object {
        private const val KEEPALIVE_S = 40

        /**
         * Free public brokers. The host listens on all that answer; a joining phone uses the first
         * one that works, so a broker being down doesn't stop rooms.
         */
        val BROKERS =
            listOf(
                Broker("broker.hivemq.com", 8883),
                Broker("broker.emqx.io", 8883),
                Broker("test.mosquitto.org", 8886),
            )
    }
}

internal fun ByteArray.hex() = joinToString("") { "%02x".format(it) }
