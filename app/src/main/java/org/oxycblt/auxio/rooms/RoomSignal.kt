/*
 * Copyright (c) 2026 Best Music project
 * RoomSignal.kt is part of Pulse, a fork of Auxio.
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

import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

/**
 * Invite codes for internet rooms, and the encryption of everything the phones say to each other
 * through the public broker. The code is the only secret: the broker sees a topic name derived
 * from it and encrypted bytes, never the code, names or connection details.
 */
class RoomSignal(val code: String) {
    private val key = SecretKeySpec(sha256("pulse-room-key|$code"), "AES")

    /** Where the host listens for phones that want to join. */
    val hostTopic = "pulse-rooms/v1/" + sha256("pulse-room-topic|$code").hex().take(32) + "/h"

    /** Where a joining phone listens for the host's answer. */
    fun peerTopic(peerId: String) = hostTopic.removeSuffix("/h") + "/p/" + peerId

    fun seal(message: JSONObject): ByteArray {
        val iv = ByteArray(12).also { random.nextBytes(it) }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        val body = message.put("ts", System.currentTimeMillis()).toString().toByteArray(Charsets.UTF_8)
        return iv + c.doFinal(body)
    }

    /** Null for anything not sealed with this room's code, or too old to trust. */
    fun open(payload: ByteArray): JSONObject? {
        if (payload.size < 12 + 16) return null
        return try {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, payload, 0, 12))
            val o = JSONObject(String(c.doFinal(payload, 12, payload.size - 12), Charsets.UTF_8))
            // Ignore replays of old messages.
            if (Math.abs(System.currentTimeMillis() - o.optLong("ts")) > 10 * 60_000) null else o
        } catch (e: Exception) {
            null
        }
    }

    companion object {
        private val random = SecureRandom()

        /** No 0/O or 1/I, so codes survive being read out loud. */
        private const val ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"

        /** A fresh code like K7QM-2XRT-9PLC-WD4H (80 random bits). */
        fun newCode(): String =
            (0 until 16)
                .map { ALPHABET[random.nextInt(ALPHABET.length)] }
                .chunked(4)
                .joinToString("-") { it.joinToString("") }

        /** Finds a code in whatever was pasted: the code itself, or a whole invite message. */
        fun parse(text: String): String? {
            val t = text.uppercase()
            val g = "([$ALPHABET]{4})"
            // The dashed form first, so words in a pasted message can't be mistaken for a code.
            val m =
                Regex("(?<![$ALPHABET])$g-$g-$g-$g(?![$ALPHABET])").find(t)
                    ?: Regex("^\\s*$g[- ]?$g[- ]?$g[- ]?$g\\s*$").find(t)
                    ?: return null
            return m.groupValues.drop(1).joinToString("-")
        }

        fun link(code: String) = "pulse://room/$code"

        private fun sha256(s: String) =
            MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8))
    }
}
