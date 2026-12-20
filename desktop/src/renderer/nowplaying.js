// The bottom bar, the full-screen Now Playing view (with visualizers) and the queue panel.
import { formatTime } from '/shared/model.js';
import { el, clear, icon, iconButton, cover, VirtualList, showMenu } from './ui.js';
import { Visualizer, VIZ_STYLES, coverColors } from './visualizer.js';

export class NowPlaying {
  constructor(app) {
    this.app = app;
    this.bar = document.getElementById('bar');
    this.page = document.getElementById('nowplaying');
    this.queuePanel = document.getElementById('queue-panel');
    this.seeking = false;
    this.lastKey = null;
    this.buildBar();
    const p = app.player;
    p.addEventListener('song', () => this.refresh());
    p.addEventListener('state', () => this.refreshState());
    p.addEventListener('mode', () => this.refreshState());
    p.addEventListener('time', () => this.refreshTime());
    p.addEventListener('volume', () => this.refreshVolume());
    p.addEventListener('queue', () => this.refreshQueue());
    this.refresh();
    this.refreshVolume();
    // The room's clock moves on its own: update the bar regularly while in a room.
    setInterval(() => {
      if (app.rooms.inRoom) this.refreshTime();
    }, 250);
  }

  /** What to show: the local player's song, or the room's. */
  info() {
    const app = this.app;
    if (app.rooms.inRoom) return app.rooms.nowInfo();
    const p = app.player;
    const s = p.song;
    if (!s) return null;
    return {
      key: 'l:' + s.id + ':' + p.index,
      id: s.id,
      title: s.title,
      artists: s.artists,
      album: s.album,
      albumId: s.albumId,
      coverId: app.lib.albumById.get(s.albumId)?.cover || s.id,
      seed: s.album,
      position: p.position,
      duration: p.duration,
      playing: p.playing,
      canPlay: true,
      canSkip: true,
      liked: app.isLiked(s.id),
      tech: [s.codec, s.bitrate ? `${s.bitrate} kbps` : '', s.sampleRate ? `${(s.sampleRate / 1000).toFixed(1)} kHz` : ''].filter(Boolean).join(' · '),
      from: p.label,
    };
  }

  // ---- bottom bar ----

  buildBar() {
    const app = this.app;
    const p = app.player;
    this.barCover = el('div');
    this.barTitle = el('div.bar-title', { on: { click: () => this.show() } });
    this.barArtist = el('div.bar-artist');
    this.barLike = iconButton('heartOutline', 'Like (L)', () => {
      const i = this.info();
      if (i?.id) app.toggleLike(i.id);
      else if (app.rooms.inRoom) app.rooms.toggleSave();
    });
    const now = el('div.bar-now', this.barCover, el('div.bar-text', this.barTitle, this.barArtist), this.barLike);

    this.btnShuffle = iconButton('shuffle', 'Shuffle (Ctrl+S)', () => p.setShuffle(!p.shuffle));
    this.btnPrev = iconButton('prev', 'Previous (Ctrl+Left)', () => p.prev());
    this.btnPlay = el('button.play-btn', { title: 'Play / pause (Space)', on: { click: () => p.toggle() } }, icon('play', 24));
    this.btnNext = iconButton('next', 'Next (Ctrl+Right)', () => p.next());
    this.btnRepeat = iconButton('repeat', 'Repeat (Ctrl+R)', () => p.cycleRepeat());
    this.timeCur = el('span', '0:00');
    this.timeDur = el('span', '0:00');
    this.seek = el('input.slider', { type: 'range', min: 0, max: 1000, value: 0, step: 1 });
    this.seek.addEventListener('input', () => {
      this.seeking = true;
      const i = this.info();
      if (i) this.timeCur.textContent = formatTime((this.seek.value / 1000) * i.duration);
      this.paint(this.seek);
    });
    this.seek.addEventListener('change', () => {
      const i = this.info();
      if (i) p.seek((this.seek.value / 1000) * i.duration);
      this.seeking = false;
    });
    const mid = el(
      'div.bar-mid',
      el('div.controls', this.btnShuffle, this.btnPrev, this.btnPlay, this.btnNext, this.btnRepeat),
      el('div.seek', this.timeCur, this.seek, this.timeDur),
    );

    this.roomPill = el('span.room-pill', { hidden: true, on: { click: () => app.navigate({ view: 'rooms' }) } }, 'In a room');
    this.btnViz = iconButton('viz', 'Now playing & visualizer (V)', () => this.toggle());
    this.btnQueue = iconButton('queue', 'Queue (Q)', () => this.toggleQueue());
    this.btnMute = iconButton('volume', 'Mute (M)', () => p.toggleMute());
    this.vol = el('input.slider.vol', { type: 'range', min: 0, max: 100, value: 80 });
    this.vol.addEventListener('input', () => {
      p.setVolume(this.vol.value / 100);
      this.paint(this.vol);
    });
    this.vol.addEventListener('wheel', (e) => {
      e.preventDefault();
      p.setVolume(p.volume + (e.deltaY < 0 ? 0.05 : -0.05));
    });
    const right = el('div.bar-right', this.roomPill, this.btnViz, this.btnQueue, this.btnMute, this.vol);
    this.bar.append(now, mid, right);
  }

  paint(slider) {
    const pct = ((slider.value - slider.min) / (slider.max - slider.min)) * 100;
    slider.style.setProperty('--pct', pct + '%');
  }

  refresh() {
    const i = this.info();
    const key = i ? i.key + ':' + i.coverId : null;
    if (key !== this.lastKey) {
      this.lastKey = key;
      clear(this.barCover);
      if (i) {
        const c = cover(this.app, i.coverId, 160, '', i.seed);
        c.addEventListener('click', () => this.show());
        this.barCover.append(c);
      }
      if (!this.page.hidden) this.renderPage();
    }
    this.barTitle.textContent = i ? i.title : 'Nothing playing';
    clear(this.barArtist);
    if (i) {
      i.artists.forEach((name, k) => {
        if (k) this.barArtist.append(', ');
        this.barArtist.append(el('a.link', { on: { click: () => this.app.openArtistByName(name) } }, name));
      });
    } else {
      this.barArtist.textContent = this.app.lib.songs.length ? 'Double-click a song to play it' : '';
    }
    this.barLike.replaceChildren(icon(i?.liked ? 'heart' : 'heartOutline'));
    this.barLike.classList.toggle('on', !!i?.liked);
    this.barLike.disabled = !i;
    this.roomPill.hidden = !this.app.rooms.inRoom;
    this.refreshState();
    this.refreshTime();
    if (!this.page.hidden) this.refreshPageText();
  }

  refreshState() {
    const p = this.app.player;
    const i = this.info();
    const room = this.app.rooms.inRoom;
    const playing = i ? i.playing : false;
    this.btnPlay.replaceChildren(icon(playing ? 'pause' : 'play', 24));
    this.btnShuffle.classList.toggle('on', p.shuffle);
    this.btnRepeat.replaceChildren(icon(p.repeat === 'one' ? 'repeatOne' : 'repeat'));
    this.btnRepeat.classList.toggle('on', p.repeat !== 'off');
    this.btnShuffle.disabled = room;
    this.btnRepeat.disabled = room;
    this.btnPlay.disabled = !!(room && i && !i.canPlay);
    this.btnNext.disabled = !!(room && i && !i.canSkip);
    this.btnPrev.disabled = !!(room && i && !i.canSkip);
    if (this.npPlay) {
      this.npPlay.replaceChildren(icon(playing ? 'pause' : 'play', 30));
      this.npShuffle.classList.toggle('on', p.shuffle);
      this.npRepeat.replaceChildren(icon(p.repeat === 'one' ? 'repeatOne' : 'repeat'));
      this.npRepeat.classList.toggle('on', p.repeat !== 'off');
      this.npShuffle.disabled = room;
      this.npRepeat.disabled = room;
    }
    if (this.viz) {
      if (playing && !this.page.hidden && this.vizStyle() !== 'off') this.viz.start();
    }
    document.title = i ? `${i.title} · ${i.artists.join(', ')}` : 'Iniya Isai';
    this.app.views.refreshRows?.();
  }

  refreshTime() {
    const i = this.info();
    const pos = i ? i.position : 0;
    const dur = i ? i.duration : 0;
    if (!this.seeking) {
      this.seek.value = dur > 0 ? Math.round((pos / dur) * 1000) : 0;
      this.timeCur.textContent = formatTime(pos);
      this.paint(this.seek);
    }
    this.timeDur.textContent = formatTime(dur);
    this.seek.disabled = !i || (this.app.rooms.inRoom && !i.canPlay);
    if (this.npSeek && !this.npSeeking) {
      this.npSeek.value = dur > 0 ? Math.round((pos / dur) * 1000) : 0;
      this.npCur.textContent = formatTime(pos);
      this.npDur.textContent = formatTime(dur);
      this.paint(this.npSeek);
    }
  }

  refreshVolume() {
    const p = this.app.player;
    this.vol.value = Math.round(p.volume * 100);
    this.paint(this.vol);
    this.btnMute.replaceChildren(icon(p.muted || p.volume === 0 ? 'volumeOff' : 'volume'));
  }

  // ---- full-screen now playing ----

  vizStyle() {
    return this.app.settings.visualizer || 'bars';
  }

  toggle() {
    if (this.page.hidden) this.show();
    else this.hide();
  }

  show() {
    if (!this.info()) return;
    this.page.hidden = false;
    this.renderPage();
  }

  hide() {
    if (this.page.hidden) return;
    this.page.hidden = true;
    this.viz?.stop();
  }

  renderPage() {
    const app = this.app;
    const p = app.player;
    const i = this.info();
    clear(this.page);
    if (!i) return this.hide();
    const bg = el('div.np-bg');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = `${app.base}/cover/${i.coverId}?s=900`;
    img.onload = () => {
      bg.style.backgroundImage = `url("${img.src}")`;
      this.viz?.setImage(img);
      this.viz?.setColors(...coverColors(img, this.accentColors()));
    };
    this.page.append(bg, el('div.np-shade'));

    this.npFrom = el('div.np-from');
    const top = el(
      'div.np-top',
      iconButton('expand', 'Close (Esc)', () => this.hide()),
      this.npFrom,
    );

    // The stage: cover with the visualizer on top.
    const style = this.vizStyle();
    const mode = app.settings.vizMode || 'replace';
    this.stage = el('div.np-stage' + (style !== 'off' ? '.viz-on' : '') + `.mode-${mode}.style-${style}`, { title: 'Click to change the visualizer' });
    const art = cover(app, i.coverId, 1200, '', i.seed);
    const canvas = el('canvas');
    this.stage.append(art, canvas);
    this.viz?.destroy();
    this.viz = new Visualizer(canvas, () => app.player.analyser);
    this.viz.sensitivity = app.settings.vizSensitivity || 1;
    this.viz.setColors(...this.accentColors());
    if (style !== 'off') this.viz.setStyle(style);
    this.stage.addEventListener('click', () => this.cycleViz());
    this.stage.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.vizMenu(e.clientX, e.clientY);
    });
    this.vizChips = el('div.np-viz-row');
    this.renderVizChips();
    const left = el('div.np-left', this.stage, this.vizChips);

    // The right side: text, controls, up next.
    this.npTitle = el('h1.np-title');
    this.npArtist = el('div.np-artist');
    this.npAlbum = el('div.np-album', { on: { click: () => { const x = this.info(); if (x?.albumId) app.openAlbum(x.albumId); } } });
    this.npTech = el('div.np-tech');
    this.npLike = iconButton('heartOutline', 'Like (L)', () => {
      const x = this.info();
      if (x?.id) app.toggleLike(x.id);
      else if (app.rooms.inRoom) app.rooms.toggleSave();
    });
    this.npShuffle = iconButton('shuffle', 'Shuffle', () => p.setShuffle(!p.shuffle));
    this.npPlay = el('button.play-btn', { on: { click: () => p.toggle() } }, icon('play', 30));
    this.npRepeat = iconButton('repeat', 'Repeat', () => p.cycleRepeat());
    this.npCur = el('span', '0:00');
    this.npDur = el('span', '0:00');
    this.npSeek = el('input.slider', { type: 'range', min: 0, max: 1000, value: 0 });
    this.npSeek.addEventListener('input', () => {
      this.npSeeking = true;
      this.paint(this.npSeek);
    });
    this.npSeek.addEventListener('change', () => {
      const x = this.info();
      if (x) p.seek((this.npSeek.value / 1000) * x.duration);
      this.npSeeking = false;
    });
    this.upNext = el('div.np-upnext');
    const right = el(
      'div.np-right',
      el('div', this.npTitle, this.npArtist, this.npAlbum),
      el('div.seek', this.npCur, this.npSeek, this.npDur),
      el(
        'div.np-controls',
        this.npShuffle,
        iconButton('prev', 'Previous', () => p.prev()),
        this.npPlay,
        iconButton('next', 'Next', () => p.next()),
        this.npRepeat,
        el('span', { style: { flex: 1 } }),
        this.npLike,
      ),
      this.npTech,
      this.upNext,
    );
    this.page.append(top, el('div.np-body', left, right));
    this.refreshPageText();
    this.refreshState();
    this.refreshTime();
    if (style !== 'off' && i.playing) this.viz.start();
    else if (style !== 'off') this.viz.start();
  }

  accentColors() {
    const a = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#8b5cf6';
    return [a, '#67e8f9'];
  }

  refreshPageText() {
    const i = this.info();
    if (!i || !this.npTitle) return;
    this.npTitle.textContent = i.title;
    clear(this.npArtist);
    i.artists.forEach((name, k) => {
      if (k) this.npArtist.append(', ');
      this.npArtist.append(el('a', { on: { click: () => this.app.openArtistByName(name) } }, name));
    });
    this.npAlbum.textContent = i.album || '';
    this.npTech.textContent = i.tech || '';
    this.npFrom.textContent = i.from ? `Playing from ${i.from}` : '';
    this.npLike.replaceChildren(icon(i.liked ? 'heart' : 'heartOutline'));
    this.npLike.classList.toggle('on', !!i.liked);
    this.renderUpNext();
  }

  renderUpNext() {
    if (!this.upNext) return;
    clear(this.upNext);
    const items = this.app.rooms.inRoom ? this.app.rooms.upNext(5) : this.localUpNext(5);
    if (!items.length) return;
    this.upNext.append(el('h3', 'Up next'));
    for (const it of items) {
      this.upNext.append(
        el(
          'div.q-row',
          { style: { height: '52px' }, on: { dblclick: it.play } },
          cover(this.app, it.coverId, 96, '', it.seed),
          el('div.q-text', el('div.q-title', it.title), el('div.q-sub', it.sub)),
        ),
      );
    }
  }

  localUpNext(n) {
    const p = this.app.player;
    const out = [];
    for (let k = p.index + 1; k < p.queue.length && out.length < n; k++) {
      const s = p.songAt(k);
      if (!s) continue;
      const idx = k;
      out.push({
        title: s.title,
        sub: s.artists.join(', '),
        coverId: this.app.lib.albumById.get(s.albumId)?.cover || s.id,
        seed: s.album,
        play: () => p.jumpTo(idx),
      });
    }
    return out;
  }

  renderVizChips() {
    const cur = this.vizStyle();
    clear(this.vizChips);
    const chip = (key, label) =>
      el(
        'button.chip' + (cur === key ? '.on' : ''),
        { on: { click: (e) => (e.stopPropagation(), this.setViz(key)) } },
        label,
      );
    for (const [k, label] of Object.entries(VIZ_STYLES)) this.vizChips.append(chip(k, label));
    this.vizChips.append(chip('off', 'Album art'));
    this.vizChips.append(
      iconButton('more', 'Visualizer options', (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        this.vizMenu(r.left, r.top - 150);
      }),
    );
  }

  vizMenu(x, y) {
    const s = this.app.settings;
    showMenu(x, y, [
      { label: 'Instead of the album art', icon: (s.vizMode || 'replace') === 'replace' ? 'check' : null, action: () => this.setVizMode('replace') },
      { label: 'Over the album art', icon: s.vizMode === 'overlay' ? 'check' : null, action: () => this.setVizMode('overlay') },
      '-',
      { label: 'Sensitivity: low', icon: (s.vizSensitivity || 1) === 0.7 ? 'check' : null, action: () => this.setSens(0.7) },
      { label: 'Sensitivity: normal', icon: (s.vizSensitivity || 1) === 1 ? 'check' : null, action: () => this.setSens(1) },
      { label: 'Sensitivity: high', icon: (s.vizSensitivity || 1) === 1.4 ? 'check' : null, action: () => this.setSens(1.4) },
    ]);
  }

  setSens(v) {
    this.app.saveSetting({ vizSensitivity: v });
    if (this.viz) this.viz.sensitivity = v;
  }

  setVizMode(mode) {
    this.app.saveSetting({ vizMode: mode });
    this.stage.classList.remove('mode-replace', 'mode-overlay');
    this.stage.classList.add('mode-' + mode);
  }

  cycleViz() {
    const keys = [...Object.keys(VIZ_STYLES), 'off'];
    const cur = keys.indexOf(this.vizStyle());
    this.setViz(keys[(cur + 1) % keys.length]);
  }

  setViz(style) {
    this.app.saveSetting({ visualizer: style });
    for (const k of [...Object.keys(VIZ_STYLES), 'off']) this.stage.classList.remove('style-' + k);
    this.stage.classList.add('style-' + style);
    this.stage.classList.toggle('viz-on', style !== 'off');
    if (style === 'off') this.viz.stop();
    else {
      this.viz.setStyle(style);
      this.viz.start();
      this.app.player.ensureGraph();
    }
    this.renderVizChips();
  }

  // ---- queue panel ----

  toggleQueue() {
    this.queuePanel.hidden = !this.queuePanel.hidden;
    if (!this.queuePanel.hidden) this.refreshQueue();
  }

  refreshQueue() {
    if (!this.page.hidden) this.renderUpNext();
    if (this.queuePanel.hidden) return;
    if (this.app.rooms.inRoom) return this.app.rooms.renderQueuePanel(this.queuePanel);
    const app = this.app;
    const p = app.player;
    clear(this.queuePanel);
    this.queueList?.destroy();
    const count = p.queue.length - Math.max(0, p.index);
    this.queuePanel.append(
      el(
        'div.panel-head',
        el('div.panel-title', 'Queue'),
        iconButton('delete', 'Clear the queue', () => p.clearQueue()),
        iconButton('close', 'Close', () => this.toggleQueue()),
      ),
      el('div.panel-sub', p.queue.length ? `${p.label ? p.label + ' · ' : ''}${count} to go${p.shuffle ? ' · shuffled' : ''}` : 'Nothing queued'),
    );
    const scroller = el('div.panel-scroll');
    this.queuePanel.append(scroller);
    const ids = p.queue.map((id, i) => ({ id, i }));
    const list = new VirtualList(scroller, {
      rowHeight: 54,
      render: ({ id, i }) => {
        const s = app.lib.songById.get(id);
        if (!s) return el('div');
        const r = el(
          'div.q-row' + (i === p.index ? '.current' : i < p.index ? '.past' : ''),
          { draggable: true },
          cover(app, app.lib.albumById.get(s.albumId)?.cover || s.id, 96, '', s.album),
          el('div.q-text', el('div.q-title', s.title), el('div.q-sub', s.artists.join(', '))),
          iconButton('close', 'Remove', (e) => (e.stopPropagation(), p.removeFromQueue(i)), 'q-x'),
          el('span.q-handle', icon('drag', 18)),
        );
        r.addEventListener('dblclick', () => p.jumpTo(i));
        r.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          showMenu(e.clientX, e.clientY, [
            { label: 'Play', icon: 'play', action: () => p.jumpTo(i) },
            { label: 'Remove from queue', icon: 'close', action: () => p.removeFromQueue(i) },
            '-',
            { label: 'Go to album', icon: 'album', action: () => app.openAlbum(s.albumId) },
            { label: 'Song details', icon: 'more', action: () => app.views.songDetails(s) },
          ]);
        });
        r.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/x-q', String(i)));
        r.addEventListener('dragover', (e) => {
          e.preventDefault();
          const b = r.getBoundingClientRect();
          r.classList.toggle('drop-before', e.clientY < b.top + b.height / 2);
          r.classList.toggle('drop-after', e.clientY >= b.top + b.height / 2);
        });
        r.addEventListener('dragleave', () => r.classList.remove('drop-before', 'drop-after'));
        r.addEventListener('drop', (e) => {
          e.preventDefault();
          const from = parseInt(e.dataTransfer.getData('text/x-q'), 10);
          const after = r.classList.contains('drop-after');
          r.classList.remove('drop-before', 'drop-after');
          if (isNaN(from)) return;
          let to = i + (after ? 1 : 0);
          if (from < to) to--;
          p.moveInQueue(from, to);
        });
        return r;
      },
    });
    list.setItems(ids);
    this.queueList = list;
    if (p.index >= 0) requestAnimationFrame(() => list.scrollToIndex(Math.max(0, p.index - 1)));
  }
}
