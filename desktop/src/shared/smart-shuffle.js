// Smart shuffle: picks each next song by weighted chance, so the queue flows. The same rules as
// the phone app (playback/smart/SmartShuffle.kt): what you like, what fits after the current
// song, and variety.

/** How many upcoming songs get the careful treatment. The rest follow at random. */
const PLAN_AHEAD = 150;
/** How many candidates are scored per step (keeps big libraries fast). */
const SAMPLE = 300;

/**
 * What was learned from listening: per song { plays, skips, last } and per pair of songs
 * (key "a>b") { good, bad }. Stored by the main process.
 */
export class ListenStats {
  constructor(data, save) {
    this.data = data && data.songs ? data : { songs: {}, transitions: {} };
    this.save = save;
  }

  song(id) {
    return this.data.songs[id] || null;
  }

  transition(from, to) {
    return this.data.transitions[from + '>' + to] || null;
  }

  recordPlay(id, now = Date.now()) {
    const s = (this.data.songs[id] ||= { plays: 0, skips: 0, last: 0 });
    s.plays++;
    s.last = now;
    this.save();
  }

  recordSkip(id, now = Date.now()) {
    const s = (this.data.songs[id] ||= { plays: 0, skips: 0, last: 0 });
    s.skips++;
    s.last = now;
    this.save();
  }

  recordTransition(from, to, good) {
    if (from === to) return;
    const t = (this.data.transitions[from + '>' + to] ||= { good: 0, bad: 0 });
    if (good) t.good++;
    else t.bad++;
    this.save();
  }

  reset() {
    this.data = { songs: {}, transitions: {} };
    this.save();
  }

  get size() {
    return Object.keys(this.data.songs).length;
  }
}

export class SmartShuffle {
  constructor(stats, rnd = Math.random) {
    this.stats = stats;
    this.rnd = rnd;
    /** Artists skipped while the app has been open. */
    this.sessionSkippedArtists = new Set();
  }

  noteSkippedArtists(song) {
    for (const id of song.artistIds) this.sessionSkippedArtists.add(id);
  }

  /** A full play order (indices into [songs]) that starts with [startIndex] (or a likely favourite if -1). */
  order(songs, startIndex) {
    if (!songs.length) return [];
    const first =
      startIndex >= 0 && startIndex < songs.length
        ? startIndex
        : this.pick(songs, songs.map((_, i) => i), songs.length, null, null);
    return this.plan(songs, [first]);
  }

  /** Keeps [prefix] (heard so far, ending with the current song) and plans the rest from there. */
  plan(songs, prefix) {
    const n = songs.length;
    const used = new Uint8Array(n);
    for (const i of prefix) used[i] = 1;
    const pool = [];
    for (let i = 0; i < n; i++) if (!used[i]) pool.push(i);
    let poolSize = pool.length;
    const out = prefix.slice();
    let prev = prefix.length ? songs[prefix[prefix.length - 1]] : null;
    let prevPrev = prefix.length >= 2 ? songs[prefix[prefix.length - 2]] : null;
    let planned = 0;
    while (poolSize > 0) {
      let pos;
      if (planned < PLAN_AHEAD) {
        // Move a random sample of candidates to the front of the pool, then score them.
        const sample = Math.min(SAMPLE, poolSize);
        if (sample < poolSize) {
          for (let i = 0; i < sample; i++) {
            const j = i + Math.floor(this.rnd() * (poolSize - i));
            const t = pool[i];
            pool[i] = pool[j];
            pool[j] = t;
          }
        }
        pos = this.pickPos(songs, pool, sample, prev, prevPrev);
        planned++;
      } else {
        pos = Math.floor(this.rnd() * poolSize);
      }
      const chosen = pool[pos];
      pool[pos] = pool[poolSize - 1];
      poolSize--;
      out.push(chosen);
      prevPrev = prev;
      prev = songs[chosen];
    }
    return out;
  }

  pick(songs, pool, size, prev, prevPrev) {
    return pool[this.pickPos(songs, pool, size, prev, prevPrev)];
  }

  /** Weighted random choice among pool[0..size); returns the position in [pool]. */
  pickPos(songs, pool, size, prev, prevPrev) {
    const now = Date.now();
    const weights = new Float64Array(size);
    let total = 0;
    for (let i = 0; i < size; i++) {
      const w = this.weight(prev, prevPrev, songs[pool[i]], now);
      weights[i] = w;
      total += w;
    }
    if (!(total > 0)) return Math.floor(this.rnd() * size);
    let r = this.rnd() * total;
    for (let i = 0; i < size; i++) {
      r -= weights[i];
      if (r <= 0) return i;
    }
    return size - 1;
  }

  weight(prev, prevPrev, c, now) {
    const st = this.stats.song(c.id);
    const plays = st ? st.plays : 0;
    const skips = st ? st.skips : 0;
    // How much you like it: Bayesian play ratio, unknown songs = 0.5
    let like = (plays + 1) / (plays + skips + 2);

    // Variety: heard very recently
    if (st && st.last > 0) {
      const hours = (now - st.last) / 3600000;
      like *= hours < 3 ? 0.15 : hours < 12 ? 0.4 : hours < 48 ? 0.75 : 1;
    }

    // This session: artists you've been skipping
    if (c.artistIds.some((id) => this.sessionSkippedArtists.has(id))) like *= 0.5;

    if (!prev) return like;

    // How well it follows the current song
    let fit = 0;
    const sameArtist = shares(prev.artistIds, c.artistIds);
    if (sameArtist) fit += 1;
    if (prev.albumId === c.albumId) fit += 0.5;
    if (shares(prev.genreIds, c.genreIds)) fit += 0.8;
    if (prev.year && c.year) fit += 0.5 * Math.max(0, 1 - Math.abs(prev.year - c.year) / 10);
    const t = this.stats.transition(prev.id, c.id);
    if (t) fit += (2 * (t.good - t.bad)) / (t.good + t.bad + 1);

    // Variety: not a third in a row from the same artist or album
    if (prevPrev) {
      if (sameArtist && shares(prevPrev.artistIds, c.artistIds)) fit -= 1.5;
      if (prev.albumId === c.albumId && prevPrev.albumId === c.albumId) fit -= 1;
    }
    return like * Math.exp(0.9 * fit);
  }
}

function shares(a, b) {
  for (const x of a) if (b.includes(x)) return true;
  return false;
}
