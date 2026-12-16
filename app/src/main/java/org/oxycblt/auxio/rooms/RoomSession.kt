/*
 * Copyright (c) 2026 Best Music project
 * RoomSession.kt is part of Pulse, a fork of Auxio.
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

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import kotlin.random.Random
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.oxycblt.auxio.music.resolve
import org.oxycblt.auxio.music.resolveNames
import org.oxycblt.musikr.Song
import timber.log.Timber as L

/** What the Rooms screen should show. */
sealed interface RoomUi {
    data object Idle : RoomUi

    data class Connecting(val label: String) : RoomUi

    data class InRoom(
        val state: RoomState,
        val myId: String,
        val isHost: Boolean,
        /** Host only: the PIN members need, and the address to type if they can't see the room. */
        val pin: String?,
        val address: String?,
        /** Host of an internet room: the invite code, and whether the brokers can be reached. */
        val code: String? = null,
        val online: Boolean = false,
        /** Member: joined over the internet. */
        val remote: Boolean = false,
    ) : RoomUi {
        val me
            get() = state.member(myId)

        fun can(check: (Perms) -> Boolean) = isHost || me?.perms?.let(check) == true
    }

    data class Ended(val reason: String) : RoomUi
}

/**
 * The one room this phone is in (or hosting). Lives as long as the app process; [RoomService]
 * keeps the process alive while a room is active.
 */
@SuppressLint("StaticFieldLeak") // application context only
object RoomSession {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var appContext: Context
    private val _ui = MutableStateFlow<RoomUi>(RoomUi.Idle)
    val ui: StateFlow<RoomUi> = _ui

    private var files: FileServer? = null
    private var host: RoomHost? = null
    private var client: RoomClient? = null
    private var player: RoomPlayer? = null
    private var discovery: RoomDiscovery? = null
    private var rtcHost: RtcHost? = null
    @Volatile private var onlineBrokers = 0
    /** This phone joined over the internet: every song comes through the host's link. */
    @Volatile private var remote = false
    private var lastState: RoomState? = null
    private var myId = HOST_ID
    private var myName = ""

    val active
        get() = _ui.value is RoomUi.InRoom || _ui.value is RoomUi.Connecting

    /** The room's clock, for progress bars. */
    fun hostNow(): Long =
        client?.hostNow() ?: host?.now() ?: SystemClock.elapsedRealtime()

    fun init(context: Context) {
        if (!::appContext.isInitialized) appContext = context.applicationContext
    }

    // ---- start / stop ----

    fun create(context: Context, roomName: String, name: String, online: Boolean) {
        init(context)
        if (active) return
        myName = name
        myId = HOST_ID
        remote = false
        onlineBrokers = 0
        _ui.value = RoomUi.Connecting(roomName)
        val fs = FileServer(appContext).also { it.start() }
        files = fs
        val pin = "%04d".format(Random.nextInt(10000))
        val h =
            RoomHost(roomName, name, fs.port, pin) { state ->
                main.post { onState(state) }
            }
        host = h
        // Songs the host doesn't have itself: fetch them from whoever added them.
        fs.remote = { token, start -> relay(h, token, start) }
        startPlayer()
        h.start()
        discovery = RoomDiscovery(appContext).also { it.announce(roomName, h.port) }
        if (online) {
            rtcHost =
                RtcHost(
                        appContext,
                        RoomSignal.newCode(),
                        source = fs::open,
                        onLink = { link -> if (host === h) h.attach(link) else link.close() },
                        onStatus = { n ->
                            onlineBrokers = n
                            main.post { lastState?.let { if (host === h) onState(it) } }
                        },
                    )
                    .also {
                        try {
                            it.start()
                        } catch (e: Exception) {
                            L.w("Internet rooms unavailable: $e")
                        }
                    }
        }
        RoomService.start(appContext)
    }

    /** Host: open a song a member added, over their internet link or from their phone. */
    private fun relay(h: RoomHost, token: String, start: Long): FileServer.Source? {
        val st = h.snapshot()
        val item = st.queue.firstOrNull { it.token == token } ?: return null
        val owner = st.member(item.owner) ?: return null
        if (owner.isHost) return null
        return if (owner.filePort == 0) h.tunnelOf(owner.id)?.fetch(token, start)
        else {
            val ip = if (owner.ip.contains(':')) "[${owner.ip}]" else owner.ip
            try {
                FileServer.httpOpen("http://$ip:${owner.filePort}/s/$token", start)
            } catch (e: Exception) {
                null
            }
        }
    }

    fun join(context: Context, address: String, port: Int, pin: String, name: String) {
        init(context)
        if (active) return
        remote = false
        startClient(address, address, pin, name, FileServer(appContext).also { it.start() }, RoomClient.lan(address, port))
    }

    /** Join an internet room with its invite [code]. */
    fun joinOnline(context: Context, code: String, name: String) {
        init(context)
        if (active) return
        remote = true
        val fs = FileServer(appContext).also { it.start() }
        startClient(
            appContext.getString(org.oxycblt.auxio.R.string.lng_room_finding),
            "",
            "",
            name,
            fs,
        ) {
            val link = RtcJoin.join(appContext, code, source = fs::openLocal)
            // Every song we don't have comes from the host, over the link.
            fs.remote = { token, start -> link.tunnel.fetch(token, start) }
            link
        }
    }

    private fun startClient(
        label: String,
        address: String,
        pin: String,
        name: String,
        fs: FileServer,
        open: () -> Link,
    ) {
        myName = name
        _ui.value = RoomUi.Connecting(label)
        files = fs
        // Callbacks from a client we've since left must not touch the new session.
        val self = arrayOfNulls<RoomClient>(1)
        val c =
            RoomClient(
                address,
                name,
                pin,
                if (remote) 0 else fs.port,
                object : RoomClient.Listener {
                    override fun onWelcome(myId: String) {
                        main.post { if (client === self[0]) this@RoomSession.myId = myId }
                    }

                    override fun onState(state: RoomState) {
                        // (Qualified: a bare onState() here would call this listener method.)
                        main.post { if (client === self[0]) this@RoomSession.onState(state) }
                    }

                    override fun onEnded(reason: String) {
                        main.post { if (client === self[0]) this@RoomSession.end(reason) }
                    }
                },
                open,
            )
        self[0] = c
        client = c
        myId = ""
        startPlayer()
        c.connect()
        RoomService.start(appContext)
    }

    /** Leave the room (or, for the host, end it for everyone). */
    fun leave() {
        client?.leave()
        end(null)
    }

    private fun end(reason: String?) {
        rtcHost?.close()
        rtcHost = null
        lastState = null
        host?.close()
        host = null
        client = null
        discovery?.stopAnnouncing()
        discovery = null
        player?.release()
        player = null
        files?.stop()
        files = null
        if (::appContext.isInitialized) RoomService.stop(appContext)
        _ui.value = if (reason != null) RoomUi.Ended(reason) else RoomUi.Idle
    }

    fun dismissEnded() {
        if (_ui.value is RoomUi.Ended) _ui.value = RoomUi.Idle
    }

    private fun startPlayer() {
        player =
            RoomPlayer(appContext, ::hostNow, ::urlFor) { itemId ->
                // Only the host decides when a song is over.
                host?.itemEnded(itemId)
            }
    }

    private fun onState(state: RoomState) {
        val h = host
        val c = client
        if (h == null && c == null) return
        // ("welcome", which sets myId, always arrives before the first state.)
        lastState = state
        player?.update(state)
        _ui.value =
            RoomUi.InRoom(
                state = state,
                myId = myId,
                isHost = h != null,
                pin = h?.pin,
                address = h?.let { RoomDiscovery.wifiAddress()?.let { ip -> "$ip:${it.port}" } },
                code = rtcHost?.code,
                online = onlineBrokers > 0,
                remote = remote,
            )
    }

    /** Where to stream [item] from. */
    private fun urlFor(item: QueueItem): String? {
        val st = (_ui.value as? RoomUi.InRoom)?.state ?: return null
        val fs = files ?: return null
        val local = "http://127.0.0.1:${fs.port}/s/${item.token}"
        if (item.owner == myId) return local
        // Over the internet, everything comes through our own server, which asks the host.
        if (remote) return local
        val owner = st.member(item.owner) ?: return null
        if (owner.filePort == 0) {
            // Added by someone on the internet: the host passes it on.
            if (host != null) return local
            val hostMember = st.member(HOST_ID) ?: return null
            val hip = client?.hostAddress ?: return null
            val hh = if (hip.contains(':')) "[$hip]" else hip
            return "http://$hh:${hostMember.filePort}/s/${item.token}"
        }
        val ip = if (owner.isHost) client?.hostAddress ?: return null else owner.ip
        val h = if (ip.contains(':')) "[$ip]" else ip
        return "http://$h:${owner.filePort}/s/${item.token}"
    }

    // ---- actions (members' requests are checked by the host) ----

    fun togglePlay() {
        val st = (_ui.value as? RoomUi.InRoom)?.state ?: return
        if (st.playing) command("pause") else command("play")
    }

    fun next() = command("next")

    fun prev() = command("prev")

    fun seek(posMs: Long) = command("seek", posMs)

    private fun command(action: String, posMs: Long = 0) {
        host?.let {
            when (action) {
                "play" -> it.play(HOST_ID)
                "pause" -> it.pause(HOST_ID)
                "next" -> it.next(HOST_ID)
                "prev" -> it.prev(HOST_ID)
                "seek" -> it.seek(HOST_ID, posMs)
            }
        }
        client?.command(action, if (action == "seek") posMs else null)
    }

    fun addSongs(context: Context, songs: List<Song>) {
        val fs = files ?: return
        val offers =
            songs.map {
                SongOffer(
                    token = fs.offer(it.uri, it.size, it.format.mimeType),
                    title = it.name.resolve(context),
                    artist = it.artists.resolveNames(context),
                    album = it.album.name.resolve(context),
                    durationMs = it.durationMs,
                )
            }
        host?.add(HOST_ID, offers)
        client?.add(offers)
    }

    fun move(from: Int, to: Int) {
        host?.move(HOST_ID, from, to)
        client?.move(from, to)
    }

    fun remove(itemId: String) {
        host?.remove(HOST_ID, itemId)
        client?.remove(itemId)
    }

    fun jump(itemId: String) {
        host?.jump(HOST_ID, itemId)
        client?.jump(itemId)
    }

    // ---- host only ----

    fun setPerms(memberId: String, perms: Perms) = host?.setPerms(memberId, perms)

    fun kick(memberId: String) = host?.kick(memberId)
}
