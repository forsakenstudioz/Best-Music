/*
 * Copyright (c) 2026 Best Music project
 * RoomDiscovery.kt is part of Pulse, a fork of Auxio.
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
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper
import java.net.Inet4Address
import java.net.NetworkInterface
import timber.log.Timber as L

/** A room someone is hosting on this Wi-Fi. */
data class NearbyRoom(val name: String, val address: String, val port: Int)

/** Announces this phone's room on the Wi-Fi, or finds rooms others announced. */
class RoomDiscovery(context: Context) {
    private val nsd = context.applicationContext.getSystemService(Context.NSD_SERVICE) as NsdManager
    private val main = Handler(Looper.getMainLooper())
    private var registration: NsdManager.RegistrationListener? = null
    private var discovery: NsdManager.DiscoveryListener? = null
    private val found = LinkedHashMap<String, NearbyRoom>()
    private val toResolve = ArrayDeque<NsdServiceInfo>()
    private var resolving = false
    private var onChange: ((List<NearbyRoom>) -> Unit)? = null

    // ---- hosting ----

    fun announce(roomName: String, port: Int) {
        stopAnnouncing()
        val info =
            NsdServiceInfo().apply {
                serviceName = roomName.take(60)
                serviceType = ROOM_SERVICE_TYPE
                setPort(port)
            }
        val listener =
            object : NsdManager.RegistrationListener {
                override fun onServiceRegistered(info: NsdServiceInfo) {
                    L.d("Room announced as ${info.serviceName}")
                }

                override fun onRegistrationFailed(info: NsdServiceInfo, code: Int) {
                    L.w("Room announce failed: $code")
                }

                override fun onServiceUnregistered(info: NsdServiceInfo) {}

                override fun onUnregistrationFailed(info: NsdServiceInfo, code: Int) {}
            }
        registration = listener
        try {
            nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (e: Exception) {
            L.w("Room announce failed: $e")
            registration = null
        }
    }

    fun stopAnnouncing() {
        registration?.let {
            try {
                nsd.unregisterService(it)
            } catch (_: Exception) {}
        }
        registration = null
    }

    // ---- finding ----

    fun search(onChange: (List<NearbyRoom>) -> Unit) {
        stopSearching()
        this.onChange = onChange
        found.clear()
        onChange(emptyList())
        val listener =
            object : NsdManager.DiscoveryListener {
                override fun onDiscoveryStarted(type: String) {}

                override fun onDiscoveryStopped(type: String) {}

                override fun onStartDiscoveryFailed(type: String, code: Int) {
                    L.w("Room search failed: $code")
                }

                override fun onStopDiscoveryFailed(type: String, code: Int) {}

                override fun onServiceFound(info: NsdServiceInfo) {
                    main.post {
                        toResolve.addLast(info)
                        resolveNext()
                    }
                }

                override fun onServiceLost(info: NsdServiceInfo) {
                    main.post {
                        if (found.remove(info.serviceName) != null) publish()
                    }
                }
            }
        discovery = listener
        try {
            nsd.discoverServices(ROOM_SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (e: Exception) {
            L.w("Room search failed: $e")
            discovery = null
        }
    }

    fun stopSearching() {
        discovery?.let {
            try {
                nsd.stopServiceDiscovery(it)
            } catch (_: Exception) {}
        }
        discovery = null
        onChange = null
        toResolve.clear()
    }

    // NsdManager can only resolve one service at a time.
    @Suppress("DEPRECATION")
    private fun resolveNext() {
        if (resolving) return
        val info = toResolve.removeFirstOrNull() ?: return
        resolving = true
        try {
            nsd.resolveService(
                info,
                object : NsdManager.ResolveListener {
                    override fun onResolveFailed(info: NsdServiceInfo, code: Int) {
                        main.post {
                            resolving = false
                            resolveNext()
                        }
                    }

                    override fun onServiceResolved(info: NsdServiceInfo) {
                        main.post {
                            resolving = false
                            val host = info.host
                            if (host != null && !isMe(host.hostAddress)) {
                                found[info.serviceName] =
                                    NearbyRoom(info.serviceName, host.hostAddress ?: "", info.port)
                                publish()
                            }
                            resolveNext()
                        }
                    }
                },
            )
        } catch (e: Exception) {
            resolving = false
        }
    }

    private fun publish() {
        onChange?.invoke(found.values.toList())
    }

    private fun isMe(address: String?) = address != null && address in localAddresses()

    companion object {
        fun localAddresses(): List<String> =
            try {
                NetworkInterface.getNetworkInterfaces()
                    .toList()
                    .filter { it.isUp && !it.isLoopback }
                    .flatMap { it.inetAddresses.toList() }
                    .filterIsInstance<Inet4Address>()
                    .mapNotNull { it.hostAddress }
            } catch (e: Exception) {
                emptyList()
            }

        /** The address other phones on this Wi-Fi can reach us at, best guess. */
        fun wifiAddress(): String? =
            try {
                val ifaces = NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp }
                val wlan = ifaces.filter { it.name.startsWith("wlan") }
                (wlan + ifaces)
                    .flatMap { it.inetAddresses.toList() }
                    .filterIsInstance<Inet4Address>()
                    .firstOrNull { it.isSiteLocalAddress }
                    ?.hostAddress
            } catch (e: Exception) {
                null
            }
    }
}
