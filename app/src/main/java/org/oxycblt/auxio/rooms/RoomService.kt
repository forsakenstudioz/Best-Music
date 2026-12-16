/*
 * Copyright (c) 2026 Best Music project
 * RoomService.kt is part of Pulse, a fork of Auxio.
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

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import org.oxycblt.auxio.BuildConfig
import org.oxycblt.auxio.R

/**
 * Keeps the app running while you're in a room, even with the screen off, and shows a
 * notification to get back to the room or leave it.
 */
class RoomService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var watching = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, getString(R.string.lbl_rooms), NotificationManager.IMPORTANCE_LOW)
            )
        }
        // Keep the CPU and Wi-Fi awake: other phones may be streaming songs from this one.
        wakeLock =
            getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Pulse:Room")
                .apply {
                    setReferenceCounted(false)
                    acquire(6 * 60 * 60 * 1000L)
                }
        @Suppress("DEPRECATION")
        wifiLock =
            (applicationContext.getSystemService(WIFI_SERVICE) as WifiManager)
                .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Pulse:Room")
                .apply {
                    setReferenceCounted(false)
                    acquire()
                }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_LEAVE) {
            RoomSession.leave()
            return START_NOT_STICKY
        }
        startInForeground(notification(getString(R.string.lng_room_connecting)))
        if (watching) return START_NOT_STICKY
        watching = true
        scope.launch {
            RoomSession.ui.collectLatest { ui ->
                when (ui) {
                    is RoomUi.InRoom -> {
                        val now = ui.state.current
                        val text =
                            if (now != null) "${now.title} · ${now.artist}"
                            else getString(R.string.lng_room_queue_empty)
                        getSystemService(NotificationManager::class.java)
                            .notify(NOTIFICATION_ID, notification(text, ui.state.roomName))
                    }
                    is RoomUi.Idle,
                    is RoomUi.Ended -> stopSelf()
                    else -> {}
                }
            }
        }
        return START_NOT_STICKY
    }

    private fun startInForeground(n: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTIFICATION_ID, n)
        }
    }

    private fun notification(text: String, title: String? = null): Notification {
        val open =
            PendingIntent.getActivity(
                this,
                0,
                Intent(this, RoomActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        val leave =
            PendingIntent.getService(
                this,
                1,
                Intent(this, RoomService::class.java).setAction(ACTION_LEAVE),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_rooms_24)
            .setContentTitle(title ?: getString(R.string.lbl_rooms))
            .setContentText(text)
            .setContentIntent(open)
            .addAction(R.drawable.ic_close_24, getString(R.string.lbl_room_leave), leave)
            .setOngoing(true)
            .setSilent(true)
            .build()
    }

    override fun onDestroy() {
        scope.cancel()
        wakeLock?.release()
        wifiLock?.release()
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = BuildConfig.APPLICATION_ID + ".channel.ROOMS"
        private const val NOTIFICATION_ID = 0xA0D10
        private const val ACTION_LEAVE = BuildConfig.APPLICATION_ID + ".action.ROOM_LEAVE"

        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, RoomService::class.java))
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, RoomService::class.java))
        }
    }
}
