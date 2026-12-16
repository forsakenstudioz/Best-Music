/*
 * Copyright (c) 2026 Best Music project
 * ListenStats.kt is part of Pulse, a fork of Auxio.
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

package org.oxycblt.auxio.playback.smart

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import timber.log.Timber as L

/**
 * What the user's listening says about each song, kept on the device only.
 *
 * Everything is held in memory for fast scoring and written through to SQLite on a background
 * thread. Songs are keyed by their stable UID string.
 */
class ListenStats private constructor(context: Context) {

    class SongStat(var plays: Int = 0, var skips: Int = 0, var lastPlayedMs: Long = 0)

    class Transition(var good: Int = 0, var bad: Int = 0)

    private val db = Helper(context.applicationContext)
    private val io = Executors.newSingleThreadExecutor()
    private val songs = ConcurrentHashMap<String, SongStat>()
    private val transitions = ConcurrentHashMap<String, Transition>()

    /** False until the saved stats have been read; smart shuffle falls back to random until then. */
    @Volatile
    var loaded = false
        private set

    init {
        io.execute { load() }
    }

    fun song(uid: String): SongStat? = songs[uid]

    fun transition(from: String, to: String): Transition? = transitions[key(from, to)]

    /** The song was listened to properly (most of it, or to the end). */
    fun recordPlay(uid: String, nowMs: Long = System.currentTimeMillis()) {
        val s = songs.getOrPut(uid) { SongStat() }
        s.plays++
        s.lastPlayedMs = nowMs
        val snapshot = SongStat(s.plays, s.skips, s.lastPlayedMs)
        io.execute { saveSong(uid, snapshot) }
    }

    /** The song was skipped early. */
    fun recordSkip(uid: String, nowMs: Long = System.currentTimeMillis()) {
        val s = songs.getOrPut(uid) { SongStat() }
        s.skips++
        s.lastPlayedMs = nowMs
        val snapshot = SongStat(s.plays, s.skips, s.lastPlayedMs)
        io.execute { saveSong(uid, snapshot) }
    }

    /** After enjoying [from], the user enjoyed ([good]) or skipped (!good) [to]. */
    fun recordTransition(from: String, to: String, good: Boolean) {
        if (from == to) return
        val t = transitions.getOrPut(key(from, to)) { Transition() }
        if (good) t.good++ else t.bad++
        val snapshot = Transition(t.good, t.bad)
        io.execute { saveTransition(from, to, snapshot) }
    }

    /** Forget everything that was learned. */
    fun reset() {
        songs.clear()
        transitions.clear()
        io.execute {
            db.writableDatabase.delete("songs", null, null)
            db.writableDatabase.delete("transitions", null, null)
        }
    }

    // ---- storage ----

    private fun load() {
        try {
            val r = db.readableDatabase
            r.rawQuery("SELECT uid, plays, skips, last_played FROM songs", null).use { c ->
                while (c.moveToNext()) {
                    songs[c.getString(0)] = SongStat(c.getInt(1), c.getInt(2), c.getLong(3))
                }
            }
            r.rawQuery("SELECT a, b, good, bad FROM transitions", null).use { c ->
                while (c.moveToNext()) {
                    transitions[key(c.getString(0), c.getString(1))] =
                        Transition(c.getInt(2), c.getInt(3))
                }
            }
            L.d("Smart shuffle stats loaded: ${songs.size} songs, ${transitions.size} transitions")
        } catch (e: Exception) {
            L.e("Could not load smart shuffle stats: $e")
        }
        loaded = true
    }

    private fun saveSong(uid: String, s: SongStat) {
        val v =
            ContentValues().apply {
                put("uid", uid)
                put("plays", s.plays)
                put("skips", s.skips)
                put("last_played", s.lastPlayedMs)
            }
        db.writableDatabase.insertWithOnConflict("songs", null, v, SQLiteDatabase.CONFLICT_REPLACE)
    }

    private fun saveTransition(a: String, b: String, t: Transition) {
        val v =
            ContentValues().apply {
                put("a", a)
                put("b", b)
                put("good", t.good)
                put("bad", t.bad)
            }
        db.writableDatabase.insertWithOnConflict(
            "transitions",
            null,
            v,
            SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    private class Helper(context: Context) :
        SQLiteOpenHelper(context, "smart_shuffle.db", null, 1) {
        override fun onCreate(db: SQLiteDatabase) {
            db.execSQL(
                "CREATE TABLE songs (uid TEXT PRIMARY KEY, plays INTEGER NOT NULL," +
                    " skips INTEGER NOT NULL, last_played INTEGER NOT NULL)"
            )
            db.execSQL(
                "CREATE TABLE transitions (a TEXT NOT NULL, b TEXT NOT NULL," +
                    " good INTEGER NOT NULL, bad INTEGER NOT NULL, PRIMARY KEY (a, b))"
            )
        }

        override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {}
    }

    companion object {
        @Volatile private var instance: ListenStats? = null

        fun get(context: Context): ListenStats =
            instance
                ?: synchronized(this) {
                    instance ?: ListenStats(context).also { instance = it }
                }

        private fun key(a: String, b: String) = "$a>$b"
    }
}
