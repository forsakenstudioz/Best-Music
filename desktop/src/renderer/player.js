// Playback: the queue, shuffle and repeat, gapless playback with two audio elements,
// ReplayGain, Smart shuffle learning, media keys, and remembering where you were.
import { SmartShuffle } from '/shared/smart-shuffle.js';

/** Hearing this much of a song (or to the end) counts as a play; leaving before SKIP_AT is a skip. */
const PLAY_AT = 0.6;
const SKIP_AT = 0.35;
/** Start loading the next song this long before the current one ends. */
const PRELOAD_MS = 12000;

export class Player extends EventTarget {
  constructor(app) {
    super();
    this.app = app;
    this.queue = [];
    this.original = [];
    this.index = -1;
    this.shuffle = false;
    this.repeat = 'off';
    this.queueEdited = false;
    this.label = '';
    this.lastEnjoyed = null;
    this.smart = new SmartShuffle(app.stats);
    this.ctx = null;
    this.decks = [this.makeDeck(), this.makeDeck()];
    this.cur = 0;
    this.volume = app.settings.volume ?? 0.8;
    this.muted = false;
    this.saveTimer = null;
    this.suspended = false; // a room is playing instead
    this.setupMediaSession();
    setInterval(() => this.tick(), 250);
  }

  // ---- audio graph ----

  makeDeck() {
    const el = new Audio();
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    const deck = { el, songId: null, gain: null, ready: false };
    el.addEventListener('ended', () => {
      if (this.deck === deck) this.onEnded();
    });
    el.addEventListener('error', () => {
      if (this.deck === deck && deck.songId) this.onError(deck);
    });
    el.addEventListener('play', () => this.deck === deck && this.emit('state'));
    el.addEventListener('pause', () => this.deck === deck && this.emit('state'));
    el.addEventListener('loadedmetadata', () => this.deck === deck && this.emit('time'));
    return deck;
  }

  /** Web Audio is created on the first play (browsers only allow it after a click). */
  ensureGraph() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'playback' });
    this.ctx = ctx;
    this.mix = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 4096;
    this.analyser.smoothingTimeConstant = 0.78;
    this.master = ctx.createGain();
    this.mix.connect(this.analyser);
    this.mix.connect(this.master);
    this.master.connect(ctx.destination);
    for (const d of this.decks) this.connect(d);
    this.applyVolume();
    this.emit('graph');
  }

  connect(deck) {
    const src = this.ctx.createMediaElementSource(deck.el);
    deck.gain = this.ctx.createGain();
    src.connect(deck.gain);
    deck.gain.connect(this.mix);
  }

  /** Another player (the room's) shares the volume, the visualizer and the output. */
  attachExternal(el) {
    this.ensureGraph();
    const src = this.ctx.createMediaElementSource(el);
    src.connect(this.mix);
  }

  get deck() {
    return this.decks[this.cur];
  }

  get other() {
    return this.decks[1 - this.cur];
  }

  // ---- what's playing ----

  get song() {
    return this.songAt(this.index);
  }

  songAt(i) {
    const id = this.queue[i];
    return id ? this.app.lib.songById.get(id) || null : null;
  }

  get playing() {
    return !this.deck.el.paused && !!this.deck.songId;
  }

  get position() {
    // Not loaded yet (just restored): where we'll resume.
    if (!this.deck.songId) return this.restorePos || 0;
    return (this.deck.el.currentTime || 0) * 1000;
  }

  get duration() {
    const d = this.deck.el.duration;
    if (isFinite(d) && d > 0) return d * 1000;
    return this.song?.duration || 0;
  }

  emit(type) {
    this.dispatchEvent(new Event(type));
    if (type === 'song' || type === 'queue' || type === 'mode') this.saveSoon();
  }

  // ---- starting playback ----

  /**
   * Play [ids] starting at [start] (-1 with shuffle: a song you're likely to enjoy).
   * [opts.shuffle]: true/false, or undefined to keep the current shuffle setting.
   */
  playList(ids, start = 0, opts = {}) {
    if (this.suspended) return this.app.toast('A room is playing. Leave the room to play your own music.');
    if (!ids.length) return;
    this.leave('manual');
    const shuffle = opts.shuffle ?? (this.app.settings.keepShuffle ? this.shuffle : false);
    this.shuffle = shuffle;
    this.original = ids.slice();
    this.queueEdited = false;
    this.label = opts.label || '';
    if (shuffle) {
      this.queue = this.shuffled(ids, start);
      this.index = 0;
    } else {
      this.queue = ids.slice();
      this.index = Math.max(0, start);
    }
    this.load(true);
    this.emit('queue');
    this.emit('mode');
  }

  shuffled(ids, start) {
    const songs = ids.map((id) => this.app.lib.songById.get(id)).filter(Boolean);
    let order;
    if (this.app.settings.smartShuffle) {
      order = this.smart.order(songs, start);
    } else {
      order = songs.map((_, i) => i);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      if (start >= 0) {
        const at = order.indexOf(start);
        [order[0], order[at]] = [order[at], order[0]];
      }
    }
    return order.map((i) => songs[i].id);
  }

  /** Load queue[index] into the current deck (reusing the preloaded deck when it has it). */
  load(play, posMs = 0) {
    const song = this.song;
    if (!song) {
      this.stopAll();
      this.emit('song');
      return;
    }
    if (this.other.songId === song.id && this.other.ready && posMs === 0) {
      this.deck.el.pause();
      this.cur = 1 - this.cur;
    } else if (this.deck.songId !== song.id) {
      this.setSrc(this.deck, song);
    }
    this.clearDeck(this.other);
    this.applyGain(this.deck, song);
    if (posMs > 0) this.seekDeck(this.deck, posMs);
    else if (this.deck.el.currentTime > 0.05) this.deck.el.currentTime = 0;
    if (play) this.start();
    else this.deck.el.pause();
    this.updateMediaSession();
    this.emit('song');
    this.emit('state');
  }

  setSrc(deck, song) {
    deck.songId = song.id;
    deck.ready = false;
    deck.el.src = `${this.app.base}/f/${song.id}`;
    deck.el.addEventListener('canplay', () => (deck.ready = true), { once: true });
    deck.el.load();
  }

  clearDeck(deck) {
    deck.el.pause();
    if (deck.songId) {
      deck.songId = null;
      deck.ready = false;
      deck.el.removeAttribute('src');
      deck.el.load();
    }
  }

  seekDeck(deck, ms) {
    const go = () => {
      try {
        deck.el.currentTime = ms / 1000;
      } catch {}
    };
    if (deck.el.readyState >= 1) go();
    else deck.el.addEventListener('loadedmetadata', go, { once: true });
  }

  start() {
    this.ensureGraph();
    const p = this.deck.el.play();
    if (p) p.catch(() => {});
  }

  stopAll() {
    for (const d of this.decks) this.clearDeck(d);
  }

  // ---- controls ----

  toggle() {
    if (this.suspended) return this.app.rooms.togglePlay();
    if (!this.song) {
      const all = this.app.lib.songs;
      if (all.length) this.playList(all.map((s) => s.id), -1, { shuffle: true, label: 'All songs' });
      return;
    }
    if (this.deck.el.paused) {
      if (!this.deck.songId) this.load(true, this.restorePos || 0);
      else this.start();
      this.restorePos = 0;
    } else {
      this.deck.el.pause();
    }
  }

  play() {
    if (this.deck.el.paused) this.toggle();
  }

  pause() {
    if (!this.deck.el.paused) this.deck.el.pause();
  }

  next() {
    if (this.suspended) return this.app.rooms.command('next');
    if (!this.queue.length) return;
    this.leave('manual');
    if (this.index + 1 < this.queue.length) this.index++;
    else if (this.repeat === 'all') this.index = 0;
    else {
      // End of the queue: stay on the last song, stopped at its start.
      this.deck.el.pause();
      this.seekDeck(this.deck, 0);
      this.emit('state');
      return;
    }
    this.afterMove('manual');
    this.load(true);
  }

  prev() {
    if (this.suspended) return this.app.rooms.command('prev');
    if (!this.queue.length) return;
    if (this.app.settings.rewindPrev && this.position > 3000) {
      this.seek(0);
      return;
    }
    this.leave('back');
    if (this.index > 0) this.index--;
    else if (this.repeat === 'all') this.index = this.queue.length - 1;
    this.load(true);
  }

  jumpTo(i) {
    if (i < 0 || i >= this.queue.length) return;
    const reason = i === this.index - 1 ? 'back' : 'manual';
    this.leave(reason);
    this.index = i;
    this.afterMove(reason);
    this.load(true);
  }

  seek(ms) {
    if (this.suspended) return this.app.rooms.command('seek', ms);
    if (!this.deck.songId) {
      this.restorePos = ms;
      this.emit('time');
      return;
    }
    this.seekDeck(this.deck, Math.max(0, Math.min(ms, this.duration - 250)));
    this.emit('time');
  }

  setShuffle(on) {
    if (on === this.shuffle) return;
    this.shuffle = on;
    const curId = this.queue[this.index];
    if (on) {
      const start = curId ? this.original.indexOf(curId) : -1;
      this.queue = this.shuffled(this.original, start);
      this.index = curId ? 0 : -1;
    } else {
      this.queue = this.original.slice();
      this.index = curId ? Math.max(0, this.queue.indexOf(curId)) : -1;
    }
    this.queueEdited = false;
    this.clearDeck(this.other);
    this.emit('queue');
    this.emit('mode');
  }

  cycleRepeat() {
    this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
    this.emit('mode');
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    this.muted = false;
    this.applyVolume();
    this.app.saveSetting({ volume: this.volume });
    this.emit('volume');
  }

  toggleMute() {
    this.muted = !this.muted;
    this.applyVolume();
    this.emit('volume');
  }

  applyVolume() {
    // A curve, so the slider feels even across its whole range.
    const v = this.muted ? 0 : this.volume * this.volume;
    if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.015);
    else for (const d of this.decks) d.el.volume = v;
  }

  /** ReplayGain: even out loudness between songs (or albums). */
  applyGain(deck, song) {
    if (!deck.gain) return;
    const mode = this.app.settings.replayGain;
    const rg = song.rg || {};
    let db = null;
    let peak = null;
    if (mode === 'album') {
      db = rg.ag ?? rg.tg;
      peak = rg.ap ?? rg.tp;
    } else if (mode === 'track') {
      db = rg.tg ?? rg.ag;
      peak = rg.tp ?? rg.ap;
    }
    let g = 1;
    if (db != null) {
      g = Math.pow(10, (db + (this.app.settings.preamp || 0)) / 20);
      // Never louder than the song's peak allows (no clipping).
      if (peak && peak > 0) g = Math.min(g, 1 / peak);
    }
    deck.gain.gain.value = g;
  }

  // ---- queue editing ----

  playNext(ids) {
    if (this.suspended) return this.app.rooms.addSongs(ids);
    if (!ids.length) return;
    if (!this.queue.length) return this.playList(ids, 0, { shuffle: false, label: 'Queue' });
    this.queue.splice(this.index + 1, 0, ...ids);
    const at = this.original.indexOf(this.queue[this.index]);
    this.original.splice(at + 1, 0, ...ids);
    this.queueEdited = true;
    this.clearDeck(this.other);
    this.emit('queue');
    this.app.toast(ids.length === 1 ? 'Playing next' : `${ids.length} songs playing next`);
  }

  addToQueue(ids) {
    if (this.suspended) return this.app.rooms.addSongs(ids);
    if (!ids.length) return;
    if (!this.queue.length) return this.playList(ids, 0, { shuffle: false, label: 'Queue' });
    this.queue.push(...ids);
    this.original.push(...ids);
    this.queueEdited = true;
    this.emit('queue');
    this.app.toast(ids.length === 1 ? 'Added to the queue' : `${ids.length} songs added to the queue`);
  }

  moveInQueue(from, to) {
    if (from === to || from < 0 || to < 0 || from >= this.queue.length || to >= this.queue.length) return;
    const [id] = this.queue.splice(from, 1);
    this.queue.splice(to, 0, id);
    if (this.index === from) this.index = to;
    else if (from < this.index && to >= this.index) this.index--;
    else if (from > this.index && to <= this.index) this.index++;
    if (!this.shuffle) this.original = this.queue.slice();
    this.queueEdited = true;
    this.clearDeck(this.other);
    this.emit('queue');
  }

  removeFromQueue(i) {
    if (i < 0 || i >= this.queue.length) return;
    const [id] = this.queue.splice(i, 1);
    const oi = this.original.indexOf(id);
    if (oi >= 0) this.original.splice(oi, 1);
    this.queueEdited = true;
    if (i < this.index) this.index--;
    else if (i === this.index) {
      if (this.index >= this.queue.length) this.index = this.queue.length - 1;
      this.load(!this.deck.el.paused);
    }
    this.clearDeck(this.other);
    this.emit('queue');
  }

  clearQueue() {
    this.leave('manual');
    this.queue = [];
    this.original = [];
    this.index = -1;
    this.stopAll();
    this.emit('queue');
    this.emit('song');
    this.emit('state');
  }

  /** Songs removed from the library disappear from the queue too. */
  pruneMissing() {
    const has = (id) => this.app.lib.songById.has(id);
    const curId = this.queue[this.index];
    if (this.queue.every(has)) return;
    this.queue = this.queue.filter(has);
    this.original = this.original.filter(has);
    this.index = curId && has(curId) ? this.queue.indexOf(curId) : Math.min(this.index, this.queue.length - 1);
    this.emit('queue');
  }

  // ---- what happens at the end of a song ----

  onEnded() {
    if (this.repeat === 'one') {
      this.deck.el.currentTime = 0;
      this.start();
      return;
    }
    this.leave('auto');
    if (this.index + 1 < this.queue.length) {
      this.index++;
      this.load(true);
    } else if (this.repeat === 'all' && this.queue.length) {
      this.index = 0;
      this.load(true);
    } else {
      // Finished: back to the start of the last song, paused.
      this.seekDeck(this.deck, 0);
      this.emit('state');
    }
  }

  onError(deck) {
    const s = this.app.lib.songById.get(deck.songId);
    this.app.toast(`Couldn't play "${s ? s.title : 'this song'}". Skipping it.`);
    deck.songId = null;
    if (this.index + 1 < this.queue.length) {
      this.index++;
      this.load(true);
    } else {
      this.emit('state');
    }
  }

  /**
   * Smart shuffle learning, when playback leaves the current song. [reason]: 'auto' (it ended),
   * 'manual' (you moved on), 'back' (you went to the previous song: says nothing).
   */
  leave(reason) {
    const song = this.song;
    if (!song || !this.deck.songId || reason === 'back') return;
    const dur = this.duration;
    const heard = reason === 'auto' ? 1 : dur > 0 ? this.position / dur : 0;
    const stats = this.app.stats;
    if (heard >= PLAY_AT) {
      stats.recordPlay(song.id);
      if (this.lastEnjoyed) stats.recordTransition(this.lastEnjoyed, song.id, true);
      this.lastEnjoyed = song.id;
    } else if (heard < SKIP_AT) {
      // A skip before the song really started playing (e.g. restoring) doesn't count.
      if (this.position < 1500 && reason === 'manual' && !this.everPlayed) return;
      stats.recordSkip(song.id);
      if (this.lastEnjoyed) stats.recordTransition(this.lastEnjoyed, song.id, false);
      this.smart.noteSkippedArtists(song);
      this.skippedJustNow = true;
    }
  }

  /** After a skip, keep what was already heard and pick the rest again from the new song. */
  afterMove(reason) {
    const skipped = this.skippedJustNow;
    this.skippedJustNow = false;
    if (reason !== 'manual' || !skipped) return;
    if (!this.shuffle || this.queueEdited || !this.app.settings.smartShuffle) return;
    if (this.queue.length < 3) return;
    const songs = this.queue.map((id) => this.app.lib.songById.get(id));
    if (songs.some((s) => !s)) return;
    const prefix = [];
    for (let i = 0; i <= this.index; i++) prefix.push(i);
    const order = this.smart.plan(songs, prefix);
    this.queue = order.map((i) => songs[i].id);
    this.emit('queue');
  }

  // ---- every 250 ms ----

  tick() {
    if (!this.deck.el.paused && this.deck.songId) {
      this.everPlayed = true;
      this.emit('time');
      this.maybePreload();
      if (++this.tickCount % 20 === 0) this.saveSoon();
      this.updatePosition();
    }
  }

  maybePreload() {
    if (!this.app.settings.gapless || this.repeat === 'one') return;
    const left = this.duration - this.position;
    if (left > PRELOAD_MS) return;
    const nextIndex = this.index + 1 < this.queue.length ? this.index + 1 : this.repeat === 'all' ? 0 : -1;
    const next = this.songAt(nextIndex);
    if (!next || this.other.songId === next.id) return;
    this.setSrc(this.other, next);
    this.applyGain(this.other, next);
  }

  // ---- media keys, Windows media overlay, Linux MPRIS ----

  setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const h = (a, fn) => {
      try {
        ms.setActionHandler(a, fn);
      } catch {}
    };
    h('play', () => (this.suspended ? this.app.rooms.command('play') : this.play()));
    h('pause', () => (this.suspended ? this.app.rooms.command('pause') : this.pause()));
    h('previoustrack', () => this.prev());
    h('nexttrack', () => this.next());
    h('seekto', (d) => this.seek(d.seekTime * 1000));
    h('stop', () => this.pause());
  }

  updateMediaSession(meta) {
    if (!('mediaSession' in navigator)) return;
    const s = meta || this.song;
    if (!s) {
      navigator.mediaSession.metadata = null;
      return;
    }
    const art = s.coverUrl || (s.id ? `${this.app.base}/cover/${s.id}?s=512` : null);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: s.title,
      artist: Array.isArray(s.artists) ? s.artists.join(', ') : s.artist || '',
      album: s.album || '',
      artwork: art ? [{ src: art, sizes: '512x512', type: 'image/jpeg' }] : [],
    });
  }

  updatePosition() {
    if (!('mediaSession' in navigator) || this.suspended) return;
    const d = this.duration / 1000;
    if (!(d > 0)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: d,
        playbackRate: 1,
        position: Math.min(d, this.position / 1000),
      });
    } catch {}
  }

  // ---- remembering where you were ----

  saveSoon() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 800);
  }

  save() {
    this.app.saveData('playback', {
      queue: this.queue,
      original: this.original,
      index: this.index,
      pos: this.deck.songId ? this.position : this.restorePos || 0,
      shuffle: this.shuffle,
      repeat: this.repeat,
      edited: this.queueEdited,
      label: this.label,
    });
  }

  restore(saved) {
    if (!saved || !Array.isArray(saved.queue)) return;
    const has = (id) => this.app.lib.songById.has(id);
    const curId = saved.queue[saved.index];
    this.queue = saved.queue.filter(has);
    this.original = (saved.original || saved.queue).filter(has);
    this.index = curId && has(curId) ? this.queue.indexOf(curId) : Math.min(saved.index || 0, this.queue.length - 1);
    this.shuffle = !!saved.shuffle;
    this.repeat = saved.repeat || 'off';
    this.queueEdited = !!saved.edited;
    this.label = saved.label || '';
    this.restorePos = saved.pos || 0;
    this.everPlayed = false;
    this.updateMediaSession();
    this.emit('queue');
    this.emit('mode');
    this.emit('song');
    this.emit('state');
  }
}
Player.prototype.tickCount = 0;
