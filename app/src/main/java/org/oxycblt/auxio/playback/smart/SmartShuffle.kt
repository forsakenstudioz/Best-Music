/*
 * Copyright (c) 2026 Best Music project
 * SmartShuffle.kt is part of Pulse, a fork of Auxio.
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

import kotlin.math.abs
import kotlin.math.exp
import kotlin.random.Random
import org.oxycblt.musikr.Song

/**
 * Orders a queue so each next song fits the one before it, YouTube-style but entirely offline.
 *
 * Every step picks the next song by weighted chance (never strictly "the best", so it stays fresh).
 * A candidate's weight combines:
 * - how much you like it: plays vs early skips (unknown songs start neutral)
 * - how well it follows the current song: shared artist / genre / album, similar year, and
 *   song-to-song transitions you've enjoyed or skipped before
 * - variety: songs heard in the last few hours, and a third song in a row by the same artist or
 *   from the same album, are less likely
 * - this session: artists you've skipped today are less likely
 */
object SmartShuffle {

    /** How many upcoming songs get the careful treatment. The rest follow at random. */
    private const val PLAN_AHEAD = 150

    /** How many candidates are scored per step (keeps big libraries fast). */
    private const val SAMPLE = 300

    /** Artists skipped during this run of the app. */
    private val sessionSkippedArtists = HashSet<String>()

    fun noteSkippedArtists(song: Song) {
        synchronized(sessionSkippedArtists) {
            song.artists.forEach { sessionSkippedArtists.add(it.uid.toString()) }
        }
    }

    /**
     * A full shuffle order (indices into [songs]) that begins with [startIndex], or with a song
     * you're likely to enjoy if [startIndex] is -1. Returns null if stats aren't ready yet.
     */
    fun order(
        songs: List<Song>,
        startIndex: Int,
        stats: ListenStats,
        rnd: Random = Random.Default,
    ): IntArray? {
        if (!stats.loaded) return null
        if (songs.isEmpty()) return IntArray(0)
        val first =
            if (startIndex in songs.indices) startIndex
            else pick(songs, songs.indices.toList().toIntArray(), songs.size, null, null, stats, rnd)
        return plan(songs, intArrayOf(first), stats, rnd)
    }

    /**
     * Keeps [prefix] (everything already heard, ending with the current song) exactly as it is and
     * plans the rest of the queue from the current song. Used to adapt after a skip.
     */
    fun plan(
        songs: List<Song>,
        prefix: IntArray,
        stats: ListenStats,
        rnd: Random = Random.Default,
    ): IntArray {
        val n = songs.size
        val used = BooleanArray(n)
        prefix.forEach { used[it] = true }
        val pool = IntArray(n - prefix.size)
        var poolSize = 0
        for (i in 0 until n) if (!used[i]) pool[poolSize++] = i

        val out = IntArray(n)
        prefix.copyInto(out)
        var count = prefix.size
        var prev: Song? = prefix.lastOrNull()?.let { songs[it] }
        var prevPrev: Song? = if (prefix.size >= 2) songs[prefix[prefix.size - 2]] else null
        var planned = 0

        while (poolSize > 0) {
            val pos: Int
            if (planned < PLAN_AHEAD) {
                // Move a random sample of candidates to the front of the pool, then score them.
                val sample = minOf(SAMPLE, poolSize)
                if (sample < poolSize) {
                    for (i in 0 until sample) {
                        val j = i + rnd.nextInt(poolSize - i)
                        val t = pool[i]
                        pool[i] = pool[j]
                        pool[j] = t
                    }
                }
                pos = pickPos(songs, pool, sample, prev, prevPrev, stats, rnd)
                planned++
            } else {
                pos = rnd.nextInt(poolSize)
            }
            val chosen = pool[pos]
            pool[pos] = pool[poolSize - 1]
            poolSize--
            out[count++] = chosen
            prevPrev = prev
            prev = songs[chosen]
        }
        return out
    }

    private fun pick(
        songs: List<Song>,
        pool: IntArray,
        size: Int,
        prev: Song?,
        prevPrev: Song?,
        stats: ListenStats,
        rnd: Random,
    ) = pool[pickPos(songs, pool, size, prev, prevPrev, stats, rnd)]

    /** Weighted random choice among pool[0 until size]; returns the position in [pool]. */
    private fun pickPos(
        songs: List<Song>,
        pool: IntArray,
        size: Int,
        prev: Song?,
        prevPrev: Song?,
        stats: ListenStats,
        rnd: Random,
    ): Int {
        val now = System.currentTimeMillis()
        val skipped = synchronized(sessionSkippedArtists) { sessionSkippedArtists.toSet() }
        val weights = DoubleArray(size)
        var total = 0.0
        for (i in 0 until size) {
            val w = weight(prev, prevPrev, songs[pool[i]], stats, skipped, now)
            weights[i] = w
            total += w
        }
        if (total <= 0.0) return rnd.nextInt(size)
        var r = rnd.nextDouble() * total
        for (i in 0 until size) {
            r -= weights[i]
            if (r <= 0) return i
        }
        return size - 1
    }

    private fun weight(
        prev: Song?,
        prevPrev: Song?,
        c: Song,
        stats: ListenStats,
        skippedArtists: Set<String>,
        now: Long,
    ): Double {
        val uid = c.uid.toString()
        val st = stats.song(uid)

        // How much you like it: Bayesian play ratio, unknown songs = 0.5
        var like = ((st?.plays ?: 0) + 1.0) / ((st?.plays ?: 0) + (st?.skips ?: 0) + 2.0)

        // Variety: heard very recently
        if (st != null && st.lastPlayedMs > 0) {
            val hours = (now - st.lastPlayedMs) / 3_600_000.0
            like *=
                when {
                    hours < 3 -> 0.15
                    hours < 12 -> 0.4
                    hours < 48 -> 0.75
                    else -> 1.0
                }
        }

        // This session: artists you've been skipping
        if (c.artists.any { it.uid.toString() in skippedArtists }) like *= 0.5

        if (prev == null) return like

        // How well it follows the current song
        var fit = 0.0
        val sameArtist = sharesArtist(prev, c)
        if (sameArtist) fit += 1.0
        if (prev.album.uid == c.album.uid) fit += 0.5
        if (sharesGenre(prev, c)) fit += 0.8
        val y1 = prev.date?.year
        val y2 = c.date?.year
        if (y1 != null && y2 != null) fit += 0.5 * maxOf(0.0, 1.0 - abs(y1 - y2) / 10.0)
        stats.transition(prev.uid.toString(), uid)?.let { t ->
            fit += 2.0 * (t.good - t.bad) / (t.good + t.bad + 1.0)
        }

        // Variety: not a third in a row from the same artist or album
        if (prevPrev != null) {
            if (sameArtist && sharesArtist(prevPrev, c)) fit -= 1.5
            if (prev.album.uid == c.album.uid && prevPrev.album.uid == c.album.uid) fit -= 1.0
        }

        return like * exp(0.9 * fit)
    }

    private fun sharesArtist(a: Song, b: Song) = a.artists.any { x -> b.artists.any { it.uid == x.uid } }

    private fun sharesGenre(a: Song, b: Song) = a.genres.any { x -> b.genres.any { it.uid == x.uid } }
}
