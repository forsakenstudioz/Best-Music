/*
 * Copyright (c) 2026 Best Music project
 * RtcRoom.kt is part of Pulse, a fork of Auxio.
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
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.SocketTimeoutException
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.json.JSONObject
import org.webrtc.CandidatePairChangeEvent
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import timber.log.Timber as L

/** Something went wrong joining an internet room; the message is for the user. */
class RoomJoinException(message: String) : IOException(message)

/** Shared WebRTC setup. Rooms only use data channels: no microphone, no camera. */
object Rtc {
    private var factory: PeerConnectionFactory? = null

    @Synchronized
    fun factory(context: Context): PeerConnectionFactory {
        factory?.let {
            return it
        }
        try {
            PeerConnectionFactory.initialize(
                PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
                    .createInitializationOptions()
            )
        } catch (e: Throwable) {
            // e.g. a phone whose processor type we didn't ship WebRTC for
            throw RoomJoinException("Internet rooms aren't supported on this phone.")
        }
        return PeerConnectionFactory.builder().createPeerConnectionFactory().also { factory = it }
    }

    fun config(): PeerConnection.RTCConfiguration {
        val servers =
            listOf(
                    "stun:stun.l.google.com:19302",
                    "stun:stun1.l.google.com:19302",
                    "stun:stun.cloudflare.com:3478",
                )
                .map { PeerConnection.IceServer.builder(it).createIceServer() }
        return PeerConnection.RTCConfiguration(servers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_ONCE
        }
    }
}

/**
 * One phone-to-phone internet link: a peer connection with two data channels, "room" for the
 * room's messages and "files" for song data ([FileTunnel]).
 */
class RtcLink
private constructor(source: (String, Long) -> FileServer.Source?) : Link {
    private lateinit var pc: PeerConnection
    private var room: DataChannel? = null
    private var files: DataChannel? = null
    private val inbox = LinkedBlockingQueue<JSONObject>()
    private val ready = CountDownLatch(1)
    private val gathered = CountDownLatch(1)
    private val partial = ByteArrayOutputStream()

    @Volatile private var timeoutMs = 0

    @Volatile
    override var closed = false
        private set

    override val remoteIp = ""
    override val trusted = true

    override val tunnel =
        FileTunnel(
            object : FileTunnel.Pipe {
                override val open
                    get() = !closed && files?.state() == DataChannel.State.OPEN

                override fun sendText(text: String) = sendOn(files, text.toByteArray(), false)

                override fun sendBinary(bytes: ByteArray) = sendOn(files, bytes, true)

                override fun buffered() = files?.bufferedAmount() ?: 0
            },
            source,
        )

    private val observer =
        object : PeerConnection.Observer {
            override fun onSignalingChange(state: PeerConnection.SignalingState) {}

            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {
                L.d("Room link ICE: $state")
                when (state) {
                    PeerConnection.IceConnectionState.FAILED,
                    PeerConnection.IceConnectionState.CLOSED -> close()
                    PeerConnection.IceConnectionState.DISCONNECTED ->
                        // Often recovers on its own (e.g. switching Wi-Fi to mobile data).
                        thread(isDaemon = true) {
                            Thread.sleep(12_000)
                            if (!closed && pc.iceConnectionState() ==
                                PeerConnection.IceConnectionState.DISCONNECTED) close()
                        }
                    else -> {}
                }
            }

            override fun onIceConnectionReceivingChange(receiving: Boolean) {}

            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {
                if (state == PeerConnection.IceGatheringState.COMPLETE) gathered.countDown()
            }

            override fun onIceCandidate(candidate: IceCandidate) {}

            override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) {}

            override fun onSelectedCandidatePairChanged(event: CandidatePairChangeEvent) {
                L.d("Room link path: ${event.local?.sdp} <-> ${event.remote?.sdp}")
            }

            override fun onAddStream(stream: MediaStream) {}

            override fun onRemoveStream(stream: MediaStream) {}

            override fun onDataChannel(channel: DataChannel) = attach(channel)

            override fun onRenegotiationNeeded() {}
        }

    private fun attach(dc: DataChannel) {
        when (dc.label()) {
            "room" -> room = dc
            "files" -> files = dc
            else -> return
        }
        dc.registerObserver(
            object : DataChannel.Observer {
                override fun onBufferedAmountChange(previous: Long) {}

                override fun onStateChange() {
                    val r = room?.state()
                    val f = files?.state()
                    if (r == DataChannel.State.OPEN && f == DataChannel.State.OPEN) ready.countDown()
                    if (dc.state() == DataChannel.State.CLOSED) close()
                }

                override fun onMessage(buffer: DataChannel.Buffer) {
                    val bytes = ByteArray(buffer.data.remaining())
                    buffer.data.get(bytes)
                    if (dc === files) {
                        if (buffer.binary) tunnel.onBinary(bytes)
                        else tunnel.onText(String(bytes, Charsets.UTF_8))
                    } else if (dc === room) {
                        onRoomPiece(bytes)
                    }
                }
            }
        )
        if (room?.state() == DataChannel.State.OPEN && files?.state() == DataChannel.State.OPEN) {
            ready.countDown()
        }
    }

    // Room messages can be bigger than one data channel message may safely be, so they go in
    // pieces: first byte 1 = more to come, 0 = last piece.
    private fun onRoomPiece(bytes: ByteArray) {
        if (bytes.isEmpty()) return
        synchronized(partial) {
            partial.write(bytes, 1, bytes.size - 1)
            if (bytes[0].toInt() == 0) {
                val text = partial.toString("UTF-8")
                partial.reset()
                try {
                    inbox.offer(JSONObject(text))
                } catch (_: Exception) {}
            }
        }
    }

    private fun sendOn(dc: DataChannel?, bytes: ByteArray, binary: Boolean): Boolean {
        if (dc == null || closed) return false
        return try {
            dc.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), binary))
        } catch (e: Exception) {
            false
        }
    }

    // ---- Link ----

    override fun setReadTimeout(ms: Int) {
        timeoutMs = ms
    }

    override fun send(message: JSONObject) {
        val r = room ?: return
        val bytes = message.toString().toByteArray(Charsets.UTF_8)
        var at = 0
        synchronized(this) {
            do {
                val n = minOf(PIECE, bytes.size - at)
                val piece = ByteArray(n + 1)
                piece[0] = if (at + n < bytes.size) 1 else 0
                System.arraycopy(bytes, at, piece, 1, n)
                if (!sendOn(r, piece, true)) return
                at += n
            } while (at < bytes.size)
        }
    }

    override fun read(): JSONObject? {
        if (closed && inbox.isEmpty()) return null
        val t = timeoutMs
        val m =
            if (t > 0) inbox.poll(t.toLong(), TimeUnit.MILLISECONDS)
                ?: throw SocketTimeoutException("Room link silent")
            else inbox.take()
        return if (m === END) null else m
    }

    override fun sendAndClose(message: JSONObject) {
        send(message)
        thread(isDaemon = true) {
            // Let the last message leave before hanging up.
            val until = System.currentTimeMillis() + 1500
            while ((room?.bufferedAmount() ?: 0) > 0 && System.currentTimeMillis() < until) {
                Thread.sleep(20)
            }
            close()
        }
    }

    override fun close() {
        synchronized(this) {
            if (closed) return
            closed = true
        }
        inbox.offer(END)
        ready.countDown()
        gathered.countDown()
        tunnel.close()
        // Never tear down WebRTC from one of its own callback threads.
        thread(name = "room-link-close", isDaemon = true) {
            try {
                room?.unregisterObserver()
                files?.unregisterObserver()
                pc.close()
                room?.dispose()
                files?.dispose()
                pc.dispose()
            } catch (e: Exception) {
                L.d("Room link close: $e")
            }
        }
    }

    /** Wait (up to [ms]) for both channels to open. */
    fun awaitReady(ms: Long) = ready.await(ms, TimeUnit.MILLISECONDS) && !closed

    // ---- offer / answer (blocking; never call on a WebRTC thread) ----

    private fun localDescription(offer: Boolean): String {
        val created = LinkedBlockingQueue<Any>()
        val sdpObserver =
            object : SdpObserver {
                override fun onCreateSuccess(sdp: SessionDescription) {
                    created.offer(sdp)
                }

                override fun onSetSuccess() {}

                override fun onCreateFailure(error: String) {
                    created.offer(error)
                }

                override fun onSetFailure(error: String) {}
            }
        if (offer) pc.createOffer(sdpObserver, MediaConstraints())
        else pc.createAnswer(sdpObserver, MediaConstraints())
        val sdp =
            created.poll(10, TimeUnit.SECONDS) as? SessionDescription
                ?: throw RoomJoinException("Couldn't set up the connection.")
        setDescription(local = true, sdp)
        // Send everything in one go: wait for this phone's addresses to be found.
        gathered.await(6, TimeUnit.SECONDS)
        return pc.localDescription?.description ?: sdp.description
    }

    private fun setDescription(local: Boolean, sdp: SessionDescription) {
        val done = LinkedBlockingQueue<String>()
        val o =
            object : SdpObserver {
                override fun onCreateSuccess(sdp: SessionDescription) {}

                override fun onSetSuccess() {
                    done.offer("")
                }

                override fun onCreateFailure(error: String) {}

                override fun onSetFailure(error: String) {
                    done.offer(error.ifEmpty { "failed" })
                }
            }
        if (local) pc.setLocalDescription(o, sdp) else pc.setRemoteDescription(o, sdp)
        val result = done.poll(10, TimeUnit.SECONDS)
        if (result == null || result.isNotEmpty()) {
            L.w("Setting connection description failed: $result")
            throw RoomJoinException("Couldn't set up the connection.")
        }
    }

    companion object {
        private val END = JSONObject()
        private const val PIECE = 15 * 1024

        private fun create(context: Context, source: (String, Long) -> FileServer.Source?): RtcLink {
            val link = RtcLink(source)
            link.pc =
                Rtc.factory(context).createPeerConnection(Rtc.config(), link.observer)
                    ?: throw RoomJoinException("Couldn't set up the connection.")
            return link
        }

        /** Joining side: make the channels and the offer. */
        fun offer(context: Context, source: (String, Long) -> FileServer.Source?): Pair<RtcLink, String> {
            val link = create(context, source)
            val init = DataChannel.Init().apply { ordered = true }
            link.attach(link.pc.createDataChannel("room", init))
            link.attach(link.pc.createDataChannel("files", DataChannel.Init().apply { ordered = true }))
            return link to link.localDescription(offer = true)
        }

        /** Joining side: the host answered. */
        fun RtcLink.accept(answer: String) =
            setDescription(local = false, SessionDescription(SessionDescription.Type.ANSWER, answer))

        /** Host side: answer a joining phone's offer. */
        fun answer(
            context: Context,
            offer: String,
            source: (String, Long) -> FileServer.Source?,
        ): Pair<RtcLink, String> {
            val link = create(context, source)
            try {
                link.setDescription(local = false, SessionDescription(SessionDescription.Type.OFFER, offer))
                return link to link.localDescription(offer = false)
            } catch (e: Exception) {
                link.close()
                throw e
            }
        }
    }
}

/**
 * The host's side of internet rooms: listens on the public brokers for phones that know the room
 * code and answers them with a direct link.
 */
class RtcHost(
    private val context: Context,
    val code: String,
    private val source: (String, Long) -> FileServer.Source?,
    /** A joining phone's link is open: let the room take it from here. */
    private val onLink: (RtcLink) -> Unit,
    /** How many brokers we're listening on (0 = nobody can join over the internet right now). */
    private val onStatus: (Int) -> Unit,
) {
    private val signal = RoomSignal(code)
    private val brokers = CopyOnWriteArrayList<MiniMqtt>()
    private val seen = java.util.Collections.newSetFromMap(java.util.concurrent.ConcurrentHashMap<String, Boolean>())

    @Volatile private var running = false

    fun start() {
        running = true
        MiniMqtt.BROKERS.forEach { b -> thread(name = "room-signal", isDaemon = true) { keepListening(b) } }
    }

    private fun keepListening(b: MiniMqtt.Broker) {
        var wait = 5_000L
        while (running) {
            val gone = CountDownLatch(1)
            val self = arrayOfNulls<MiniMqtt>(1)
            val mqtt = MiniMqtt(b) { _, payload -> self[0]?.let { onSignal(it, payload) } }
            self[0] = mqtt
            mqtt.onLost = { gone.countDown() }
            try {
                mqtt.connect(15_000)
                mqtt.subscribe(signal.hostTopic)
                brokers += mqtt
                onStatus(brokers.size)
                L.d("Room listening on ${b.host}")
                wait = 5_000L
                while (running && !gone.await(1, TimeUnit.SECONDS)) {}
            } catch (e: Exception) {
                L.d("Room broker ${b.host} unavailable: $e")
            }
            brokers.remove(mqtt)
            mqtt.close()
            if (running) onStatus(brokers.size)
            if (!running) break
            Thread.sleep(wait)
            wait = minOf(wait * 2, 120_000L)
        }
    }

    private fun onSignal(via: MiniMqtt, payload: ByteArray) {
        val m = signal.open(payload) ?: return
        if (m.optString("t") != "offer") return
        val from = m.optString("from").filter { it.isLetterOrDigit() }.take(32)
        // A joining phone may ask on more than one broker; answer once.
        if (from.isEmpty() || !seen.add(from)) return
        thread(name = "room-answer", isDaemon = true) {
            try {
                val (link, answer) = RtcLink.answer(context, m.optString("sdp"), source)
                via.publish(signal.peerTopic(from), signal.seal(JSONObject().put("t", "answer").put("sdp", answer)))
                if (link.awaitReady(30_000)) onLink(link)
                else {
                    L.d("Joining phone $from never connected")
                    link.close()
                }
            } catch (e: Exception) {
                L.w("Couldn't answer a joining phone: $e")
            }
        }
    }

    fun close() {
        running = false
        brokers.forEach { it.close() }
        brokers.clear()
    }
}

/** The joining side of internet rooms. */
object RtcJoin {
    /** Find the room with [code] and open a direct link to its host. Blocks; throws [RoomJoinException]. */
    fun join(context: Context, code: String, source: (String, Long) -> FileServer.Source?): RtcLink {
        val signal = RoomSignal(code)
        val peerId = ByteArray(8).also { SecureRandom().nextBytes(it) }.hex()
        val answers = LinkedBlockingQueue<String>()
        val (link, offer) = RtcLink.offer(context, source)
        val sealed = signal.seal(JSONObject().put("t", "offer").put("from", peerId).put("sdp", offer))
        val used = CopyOnWriteArrayList<MiniMqtt>()
        val finished = java.util.concurrent.atomic.AtomicBoolean(false)
        try {
            // Free brokers are sometimes slow, and the host may be listening on only some of
            // them, so ask on all of them at once. The host answers once per phone.
            val tried = CountDownLatch(MiniMqtt.BROKERS.size)
            val reached = java.util.concurrent.atomic.AtomicInteger()
            for (b in MiniMqtt.BROKERS) {
                thread(name = "room-join-signal", isDaemon = true) {
                    val mqtt =
                        MiniMqtt(b) { _, payload ->
                            val m = signal.open(payload)
                            if (m?.optString("t") == "answer") answers.offer(m.optString("sdp"))
                        }
                    try {
                        mqtt.connect(15_000)
                        used += mqtt
                        if (finished.get()) {
                            mqtt.close()
                            return@thread
                        }
                        reached.incrementAndGet()
                        mqtt.subscribe(signal.peerTopic(peerId))
                        Thread.sleep(300) // let the subscription land before the host can answer
                        mqtt.publish(signal.hostTopic, sealed)
                    } catch (e: Exception) {
                        L.d("Broker ${b.host} unavailable: $e")
                        mqtt.close()
                    } finally {
                        tried.countDown()
                    }
                }
            }
            var answer = answers.poll(25, TimeUnit.SECONDS)
            if (answer == null) {
                tried.await(5, TimeUnit.SECONDS)
                answer = answers.poll(5, TimeUnit.SECONDS)
            }
            val reachedAny = reached.get() > 0
            if (answer == null && !reachedAny) {
                throw RoomJoinException("Couldn't reach the internet. Check your connection and try again.")
            }
            if (answer == null) {
                throw RoomJoinException(
                    "Couldn't find that room. Check the code, and that the host still has the room open."
                )
            }
            with(RtcLink) { link.accept(answer) }
            if (!link.awaitReady(25_000)) {
                throw RoomJoinException(
                    "Found the room, but couldn't connect to the host's phone. Some networks block " +
                        "direct connections: try switching between Wi-Fi and mobile data."
                )
            }
            return link
        } catch (e: Exception) {
            link.close()
            throw e
        } finally {
            finished.set(true)
            used.forEach { it.close() }
        }
    }
}
