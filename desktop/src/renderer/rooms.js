// Rooms: listen together with phones and computers. The main process runs the room (the same
// protocol as the phone app); this file shows it and plays the room's songs in step.
import { formatTime } from '/shared/model.js';
import { el, clear, icon, iconButton, cover, showMenu, toast, confirm } from './ui.js';

const api = window.api;

function mono() {
  return Math.round(performance.timeOrigin + performance.now());
}

function positionAt(s, hostNow) {
  return s.playing ? s.anchorPos + (hostNow - s.anchorHost) : s.anchorPos;
}

const AVATAR = ['#8b5cf6', '#ec4899', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#6366f1', '#14b8a6'];

/** Plays whatever the room says, in step with everyone else. */
class RoomPlayer {
  constructor(rooms) {
    this.rooms = rooms;
    this.el = new Audio();
    this.el.crossOrigin = 'anonymous';
    this.el.preload = 'auto';
    this.loadedId = null;
    this.lastSeekAt = 0;
    this.failedAt = 0;
    this.driftMs = 0;
    rooms.app.player.attachExternal(this.el);
    this.el.addEventListener('ended', () => this.loadedId && api.invoke('room:itemEnded', this.loadedId));
    this.el.addEventListener('error', () => {
      if (!this.loadedId) return;
      this.failedAt = mono();
      api.invoke('room:itemEnded', this.loadedId);
      this.loadedId = null;
    });
    this.timer = setInterval(() => this.sync(), 200);
  }

  destroy() {
    clearInterval(this.timer);
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
  }

  sync() {
    const st = this.rooms.state;
    if (!st) return;
    const item = st.queue[st.index];
    if (!item) {
      if (this.loadedId) {
        this.el.pause();
        this.el.removeAttribute('src');
        this.el.load();
        this.loadedId = null;
      }
      return;
    }
    const now = mono();
    if (item.id !== this.loadedId) {
      if (now - this.failedAt < 2000) return;
      this.loadedId = item.id;
      this.el.src = `${this.rooms.app.base}/room/${item.token}`;
      this.el.load();
      this.lastSeekAt = 0;
    }
    const target = positionAt(st, this.rooms.hostNow());
    if (target < 0) {
      // The song starts in a moment: be ready at the beginning.
      if (!this.el.paused) this.el.pause();
      if (this.el.currentTime > 0.3) this.el.currentTime = 0;
      this.el.playbackRate = 1;
      return;
    }
    if (this.el.readyState < 3) {
      if (st.playing && this.el.paused && this.el.readyState >= 2) this.play();
      return;
    }
    const actual = this.el.currentTime * 1000;
    const drift = target - actual;
    this.driftMs = drift;
    if (!st.playing) {
      if (!this.el.paused) this.el.pause();
      this.el.playbackRate = 1;
      if (Math.abs(drift) > 250) this.el.currentTime = target / 1000;
      return;
    }
    if (this.el.paused) this.play();
    if (Math.abs(drift) > 400 && now - this.lastSeekAt > 1500) {
      // Aim a little ahead: a seek takes a moment before sound resumes.
      this.el.currentTime = (target + 120) / 1000;
      this.lastSeekAt = now;
      this.el.playbackRate = 1;
    } else if (Math.abs(drift) > 30) {
      this.el.playbackRate = drift > 0 ? 1.04 : 0.96;
    } else {
      this.el.playbackRate = 1;
    }
  }

  play() {
    this.rooms.app.player.ensureGraph();
    this.el.play().catch(() => {});
  }
}

export class RoomsController {
  constructor(app) {
    this.app = app;
    this.ui = { kind: 'idle' };
    this.offset = 0;
    this.nearby = [];
    this.player = null;
    this.view = null;
    this.searching = false;
    api.invoke('room:ui').then((ui) => this.onUi(ui));
    api.on('room:ui', (ui) => this.onUi(ui));
    api.on('room:clock', (o) => (this.offset = o));
    api.on('room:nearby', (list) => {
      this.nearby = list;
      if (this.nearbyBox) this.renderNearby();
    });
    api.on('room:invite', (code) => this.offerInvite(code));
  }

  get inRoom() {
    return this.ui.kind === 'in';
  }

  get state() {
    return this.ui.kind === 'in' ? this.ui.state : null;
  }

  hostNow() {
    return mono() + this.offset;
  }

  me() {
    const s = this.state;
    return s ? s.members.find((m) => m.id === this.ui.myId) : null;
  }

  can(perm) {
    if (!this.inRoom) return false;
    if (this.ui.isHost) return true;
    const m = this.me();
    return !!(m && m.perms[perm]);
  }

  onUi(ui) {
    const was = this.ui.kind;
    this.ui = ui || { kind: 'idle' };
    if (typeof ui?.clockOffset === 'number') this.offset = ui.clockOffset;
    const p = this.app.player;
    if (this.ui.kind === 'in' || this.ui.kind === 'connecting') {
      if (!p.suspended) {
        p.pause();
        p.suspended = true;
      }
      if (this.ui.kind === 'in' && !this.player) this.player = new RoomPlayer(this);
      this.player?.sync();
    } else {
      this.player?.destroy();
      this.player = null;
      p.suspended = false;
      if (was === 'in' || was === 'connecting') p.updateMediaSession();
    }
    if (this.ui.kind === 'in') {
      const i = this.nowInfo();
      p.updateMediaSession(i ? { title: i.title, artists: i.artists, album: i.album, coverUrl: i.coverId ? `${this.app.base}/cover/${i.coverId}?s=512` : null } : null);
    }
    if (was !== this.ui.kind) {
      this.app.renderSidebar();
      if (this.ui.kind === 'in' && this.app.route.view !== 'rooms') this.app.navigate({ view: 'rooms' });
    }
    if (this.app.route.view === 'rooms' && this.view && this.view.isConnected) this.render(this.view);
    this.app.now?.refresh();
    this.app.now?.refreshQueue();
  }

  /** A local song that looks like the room's song, for its cover. */
  localMatch(item) {
    if (!item) return null;
    const t = item.title.toLowerCase();
    return this.app.lib.songs.find((s) => s.title.toLowerCase() === t && s.artists.join(', ') === item.artist) || null;
  }

  nowInfo() {
    const st = this.state;
    if (!st) return null;
    const item = st.queue[st.index];
    if (!item) {
      return { key: 'r:none', title: 'Nothing playing yet', artists: ['Add songs to the room'], album: st.roomName, coverId: null, seed: st.roomName, position: 0, duration: 0, playing: false, canPlay: false, canSkip: false, from: st.roomName };
    }
    const local = this.localMatch(item);
    const pos = Math.max(0, Math.min(positionAt(st, this.hostNow()), item.dur || 0));
    const owner = st.members.find((m) => m.id === item.owner);
    return {
      key: 'r:' + item.id,
      id: null,
      title: item.title,
      artists: item.artist ? item.artist.split(', ') : ['Unknown artist'],
      album: item.album,
      albumId: local?.albumId,
      coverId: local ? this.app.lib.albumById.get(local.albumId)?.cover || local.id : null,
      seed: item.album || item.title,
      position: pos,
      duration: item.dur || 0,
      playing: st.playing,
      canPlay: this.can('play'),
      canSkip: this.can('skip'),
      liked: this.isSaved(item),
      tech: owner ? `Shared by ${owner.id === this.ui.myId ? 'you' : owner.name}` : '',
      from: `Room: ${st.roomName}`,
    };
  }

  upNext(n) {
    const st = this.state;
    if (!st) return [];
    return st.queue.slice(st.index + 1, st.index + 1 + n).map((q) => {
      const local = this.localMatch(q);
      return {
        title: q.title,
        sub: q.artist,
        coverId: local ? this.app.lib.albumById.get(local.albumId)?.cover : null,
        seed: q.album || q.title,
        play: () => this.can('skip') && api.invoke('room:jump', q.id),
      };
    });
  }

  // ---- actions ----

  togglePlay() {
    if (this.can('play')) api.invoke('room:cmd', 'toggle');
  }

  command(action, pos) {
    if (action === 'seek' || action === 'play' || action === 'pause') {
      if (!this.can('play')) return;
    } else if (!this.can('skip')) return;
    api.invoke('room:cmd', action, pos);
  }

  addSongs(ids) {
    if (!this.can('add')) return toast("The host hasn't let you add songs.");
    const items = ids
      .map((id) => this.app.lib.songById.get(id))
      .filter(Boolean)
      .map((s) => ({ id: s.id, title: s.title, artist: s.artists.join(', '), album: s.album, dur: s.duration }));
    if (!items.length) return;
    api.invoke('room:add', items);
    toast(items.length === 1 ? `Added "${items[0].title}" to the room` : `Added ${items.length} songs to the room`);
  }

  // ---- saved songs (♡ in a room) ----

  isSaved(item) {
    return this.app.saved.some((s) => s.title === item.title && s.artist === item.artist);
  }

  toggleSave() {
    const st = this.state;
    const item = st?.queue[st.index];
    if (!item) return;
    const list = this.app.saved;
    const i = list.findIndex((s) => s.title === item.title && s.artist === item.artist);
    if (i >= 0) list.splice(i, 1);
    else list.unshift({ title: item.title, artist: item.artist, album: item.album, from: st.roomName, time: Date.now() });
    this.app.saveData('saved', list);
    toast(i >= 0 ? 'Removed from Saved songs' : 'Saved. Find it in Rooms → Saved songs');
    this.app.now.refresh();
  }

  // ---- invites ----

  async offerInvite(code) {
    if (this.inRoom) return toast('Leave this room first to join another.');
    this.app.navigate({ view: 'rooms' });
    if (await confirm('Join this room?', `You were invited to a room (code ${code}).`, 'Join')) {
      api.invoke('room:joinOnline', { code, name: this.myName() });
    }
  }

  myName() {
    return this.app.settings.myName || this.app.info.user || 'Guest';
  }

  // ---- the Rooms page ----

  render(view) {
    this.view = view;
    clear(view);
    const ui = this.ui;
    view.append(this.app.views.header('Rooms', 'Listen together with phones and computers'));
    const box = el('div.rooms');
    view.append(box);
    if (ui.kind === 'in') this.renderLive(box);
    else if (ui.kind === 'connecting') {
      this.stopSearch();
      box.append(
        el('div.rcard', { style: { textAlign: 'center', padding: '40px' } }, el('div.spinner'), el('h3', { style: { justifyContent: 'center', marginTop: '16px' } }, ui.label || 'Connecting…'), el('button.btn', { on: { click: () => api.invoke('room:leave') } }, 'Cancel')),
      );
    } else if (ui.kind === 'ended') {
      box.append(
        el('div.rcard', el('h3', 'The room ended'), el('p', ui.reason), el('button.btn.primary', { on: { click: () => api.invoke('room:dismiss') } }, 'OK')),
      );
    } else {
      this.renderIdle(box);
    }
  }

  stopSearch() {
    if (this.searching) {
      this.searching = false;
      api.invoke('room:search', false);
    }
  }

  renderIdle(box) {
    const app = this.app;
    const nameInput = el('input.input', { value: this.myName(), spellcheck: false, maxlength: 40 });
    nameInput.addEventListener('change', () => app.saveSetting({ myName: nameInput.value.trim() }));
    const roomInput = el('input.input', { value: app.settings.roomName || `${this.myName()}'s room`, spellcheck: false, maxlength: 60 });
    let online = app.settings.roomOnline !== false;
    const sw = el('button.switch' + (online ? '.on' : ''), { on: { click: () => { online = !online; sw.classList.toggle('on', online); app.saveSetting({ roomOnline: online }); } } });
    const create = el('div.rcard',
      el('h3', icon('rooms'), 'Start a room'),
      el('p', 'Everyone hears the same song at the same time. You decide what others may do.'),
      el('label.field-label', 'Room name'), roomInput,
      el('label.field-label', 'Your name'), nameInput,
      el('div.set-row', { style: { padding: '14px 0 4px', border: 0 } },
        el('div.set-text', el('div.set-label', 'Let people join over the internet'), el('div.set-desc', 'Gives the room an invite code that works from anywhere.')),
        sw),
      el('div', { style: { marginTop: '14px' } },
        el('button.btn.primary', { on: { click: () => {
          const roomName = roomInput.value.trim() || `${this.myName()}'s room`;
          const name = nameInput.value.trim() || this.myName();
          app.saveSetting({ roomName, myName: name });
          this.stopSearch();
          api.invoke('room:create', { roomName, name, online });
        } } }, icon('play'), 'Start the room')),
    );

    this.nearbyBox = el('div.nearby');
    this.renderNearby();
    if (!this.searching) {
      this.searching = true;
      api.invoke('room:search', true);
    }
    const addr = el('input.input', { placeholder: '192.168.1.20:47470', spellcheck: false });
    const pin = el('input.input', { placeholder: 'PIN', maxlength: 4, style: { width: '90px' } });
    const join = el('div.rcard',
      el('h3', icon('wifi'), 'Join on this Wi-Fi'),
      el('p', 'Rooms on your network show up here. You need the PIN from the host.'),
      this.nearbyBox,
      el('label.field-label', 'Or type the address the host sees'),
      el('div.field-row', addr, pin,
        el('button.btn', { on: { click: () => {
          const m = /^\s*([^\s:]+|\[[^\]]+\])(?::(\d+))?\s*$/.exec(addr.value);
          if (!m) return toast('Type the address like 192.168.1.20:47470');
          if (!/^\d{4}$/.test(pin.value.trim())) return toast('The PIN has 4 digits.');
          this.stopSearch();
          api.invoke('room:join', { address: m[1].replace(/[[\]]/g, ''), port: parseInt(m[2] || '47470', 10), pin: pin.value.trim(), name: this.myName() });
        } } }, 'Join')),
    );

    const code = el('input.input', { placeholder: 'K7QM-2XRT-9PLC-WD4H', spellcheck: false, style: { textTransform: 'uppercase' } });
    const online2 = el('div.rcard',
      el('h3', icon('globe'), 'Join with an invite code'),
      el('p', 'For internet rooms. Paste the code (or the whole invite message) you were sent.'),
      el('div.field-row', code,
        el('button.btn.primary', { on: { click: async () => {
          const c = await api.invoke('room:parseCode', code.value);
          if (!c) return toast("That doesn't look like an invite code.");
          this.stopSearch();
          api.invoke('room:joinOnline', { code: c, name: this.myName() });
        } } }, 'Join')),
    );

    box.append(el('div.room-cards', create, el('div', { style: { display: 'flex', flexDirection: 'column', gap: '18px' } }, join, online2)));
    this.renderSaved(box);
  }

  renderNearby() {
    const box = this.nearbyBox;
    if (!box) return;
    clear(box);
    if (!this.nearby.length) {
      box.append(el('div.muted', 'Looking for rooms on this Wi-Fi…'));
      return;
    }
    for (const r of this.nearby) {
      box.append(
        el('button.nearby-item', {
          on: {
            click: async () => {
              const pinIn = el('input.input', { maxlength: 4, placeholder: '0000', style: { fontSize: '22px', letterSpacing: '8px', textAlign: 'center' } });
              const { dialog } = await import('./ui.js');
              let pin = null;
              const ok = await dialog(`Join ${r.name}`, [el('p', 'Ask the host for the room PIN.'), pinIn], [
                { label: 'Cancel' },
                { label: 'Join', primary: true, action: () => { pin = pinIn.value.trim(); return /^\d{4}$/.test(pin); } },
              ]);
              if (ok !== 1) return;
              this.stopSearch();
              api.invoke('room:join', { address: r.address, port: r.port, pin, name: this.myName() });
            },
          },
        }, icon('rooms', 20), el('div', el('div', { style: { fontWeight: 600 } }, r.name), el('div.muted', `${r.address}:${r.port}`))),
      );
    }
  }

  renderSaved(box) {
    const list = this.app.saved;
    if (!list.length) return;
    box.append(el('h2.section-title', { style: { padding: '26px 0 8px' } }, 'Saved songs'), el('p.muted', 'Songs you liked in rooms. Only their names are saved.'));
    const card = el('div.rcard');
    for (const s of list.slice(0, 200)) {
      const local = this.app.lib.songs.find((x) => x.title === s.title && x.artists.join(', ') === s.artist);
      card.append(
        el('div.member',
          cover(this.app, local ? this.app.lib.albumById.get(local.albumId)?.cover : null, 96, '', s.album || s.title),
          el('div', { style: { flex: 1, minWidth: 0 } }, el('div', { style: { fontWeight: 600 } }, s.title), el('div.muted', [s.artist, s.from ? `from ${s.from}` : null].filter(Boolean).join(' · '))),
          local ? el('button.btn.small', { on: { click: () => this.app.player.playList([local.id], 0, { shuffle: false, label: 'Saved songs' }) } }, 'Play') : el('span.muted', 'Not in your library'),
          iconButton('close', 'Remove', () => {
            this.app.saved = this.app.saved.filter((x) => x !== s);
            this.app.saveData('saved', this.app.saved);
            this.render(this.view);
          }),
        ),
      );
    }
    card.querySelectorAll('.cover').forEach((c) => Object.assign(c.style, { width: '44px', height: '44px', borderRadius: '6px' }));
    box.append(card);
  }

  renderLive(box) {
    const app = this.app;
    const ui = this.ui;
    const st = ui.state;
    this.nearbyBox = null;
    const i = this.nowInfo();

    // Now playing in the room.
    const playBtn = el('button.play-btn', { disabled: !this.can('play'), on: { click: () => this.togglePlay() } }, icon(st.playing ? 'pause' : 'play', 24));
    const now = el('div.rcard',
      el('div.room-now',
        cover(app, i.coverId, 400, '', i.seed),
        el('div', { style: { minWidth: 0, flex: 1 } },
          el('div.detail-kind', st.roomName),
          el('h2', { style: { margin: '6px 0 2px', fontSize: '24px' } }, i.title),
          el('div.muted', { style: { fontSize: '14px' } }, i.artists.join(', ')),
          el('div.muted', i.tech || ''),
          el('div.controls', { style: { marginTop: '12px' } },
            iconButton('prev', 'Previous', () => this.command('prev')),
            playBtn,
            iconButton('next', 'Next', () => this.command('next')),
            iconButton(i.liked ? 'heart' : 'heartOutline', 'Save this song', () => this.toggleSave()),
          ),
        ),
      ),
    );
    now.querySelectorAll('.controls .icon-btn').forEach((b, k) => {
      if (k < 2) b.disabled = !this.can('skip');
    });

    // Queue.
    const queue = el('div.rcard', el('h3', icon('queue'), 'Room queue'),
      el('p', this.can('add') ? 'Right-click songs in your library and choose "Add to the room", or use the Play buttons.' : "The host hasn't let you add songs yet."),
      el('button.btn.small', { on: { click: () => app.navigate({ view: 'songs' }) } }, icon('add'), 'Add songs from your library'),
    );
    const qlist = el('div', { style: { marginTop: '12px' } });
    st.queue.forEach((q, idx) => qlist.append(this.queueRow(q, idx)));
    if (!st.queue.length) qlist.append(el('div.muted', 'The queue is empty.'));
    queue.append(qlist);

    // Room info & members.
    const info = el('div.rcard', el('h3', icon('wifi'), ui.isHost ? 'Your room' : 'Room'));
    if (ui.isHost) {
      info.append(el('div.muted', 'Room PIN (for this Wi-Fi)'), el('div.pin', ui.pin));
      if (ui.address) info.append(el('div.info-line', el('span.muted', 'Address:'), el('span.code', { style: { fontSize: '15px', letterSpacing: '0' } }, ui.address)));
      if (ui.code) {
        info.append(
          el('div', { style: { marginTop: '14px' } },
            el('div.info-line', el('span.status-dot' + (ui.online ? '' : '.off')), el('span.muted', ui.online ? 'Open to the internet' : 'Reaching the internet…')),
            el('div.code', ui.code),
            el('div.info-line', { style: { marginTop: '8px' } },
              el('button.btn.small', { on: { click: () => { navigator.clipboard.writeText(ui.code); toast('Invite code copied'); } } }, icon('copy'), 'Copy code'),
              el('button.btn.small', { on: { click: () => {
                navigator.clipboard.writeText(`Join my music room "${st.roomName}" on Iniya Isai: ${ui.link}\nOr open Rooms → Join with invite code and type ${ui.code}`);
                toast('Invite message copied. Paste it in any chat.');
              } } }, icon('link'), 'Copy invite')),
            el('p.muted', { style: { margin: '8px 0 0' } }, 'Anyone with the code can join. Only share it with people you want in.'),
          ),
        );
      }
    } else if (ui.remote) {
      info.append(el('p', 'Joined over the internet.'));
    }
    const members = el('div', { style: { marginTop: '14px' } });
    for (const m of st.members) members.append(this.memberRow(m));
    info.append(el('div.detail-kind', { style: { marginTop: '16px' } }, `${st.members.length} listening`), members);
    info.append(
      el('div', { style: { marginTop: '16px' } },
        el('button.btn' + (ui.isHost ? '.danger' : ''), { on: { click: async () => {
          if (ui.isHost && !(await confirm('End the room?', 'Everyone will be disconnected.', 'End room', true))) return;
          api.invoke('room:leave');
        } } }, ui.isHost ? 'End the room' : 'Leave the room')),
    );

    box.append(el('div.room-live', el('div', { style: { display: 'flex', flexDirection: 'column', gap: '18px' } }, now, queue), info));
  }

  queueRow(q, idx) {
    const st = this.state;
    const ui = this.ui;
    const owner = st.members.find((m) => m.id === q.owner);
    const local = this.localMatch(q);
    const cur = idx === st.index;
    const r = el('div.q-row' + (cur ? '.current' : idx < st.index ? '.past' : ''), { style: { height: '54px' } },
      cover(this.app, local ? this.app.lib.albumById.get(local.albumId)?.cover : null, 96, '', q.album || q.title),
      el('div.q-text', el('div.q-title', q.title), el('div.q-sub', `${q.artist}${owner ? ' · ' + (owner.id === ui.myId ? 'you' : owner.name) : ''} · ${formatTime(q.dur)}`)),
    );
    const canRemove = q.owner === ui.myId || this.can('order');
    if (canRemove) r.append(iconButton('close', 'Remove', () => api.invoke('room:remove', q.id), 'q-x'));
    r.addEventListener('dblclick', () => this.can('skip') && api.invoke('room:jump', q.id));
    r.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const n = st.queue.length;
      showMenu(e.clientX, e.clientY, [
        { label: 'Play now', icon: 'play', disabled: !this.can('skip'), action: () => api.invoke('room:jump', q.id) },
        { label: 'Move up', icon: 'collapse', disabled: !this.can('order') || idx === 0, action: () => api.invoke('room:move', idx, idx - 1) },
        { label: 'Move down', icon: 'expand', disabled: !this.can('order') || idx === n - 1, action: () => api.invoke('room:move', idx, idx + 1) },
        { label: 'Remove', icon: 'close', disabled: !canRemove, action: () => api.invoke('room:remove', q.id) },
      ]);
    });
    return r;
  }

  memberRow(m) {
    const ui = this.ui;
    let h = 0;
    for (const c of m.name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const me = m.id === ui.myId;
    const row = el('div.member',
      el('div.avatar', { style: { background: AVATAR[h % AVATAR.length] } }, (m.name || '?').slice(0, 1).toUpperCase()),
      el('div', { style: { flex: 1, minWidth: 0 } },
        el('div', { style: { fontWeight: 600 } }, m.name + (me ? ' (you)' : '') + (m.id === 'host' ? ' · host' : '')),
        m.id !== 'host' ? el('div.muted', m.filePort === 0 ? 'Over the internet' : 'On this Wi-Fi') : null),
    );
    if (ui.isHost && m.id !== 'host') {
      const perms = el('div.perm-row');
      const labels = { play: 'Play/pause', skip: 'Skip', add: 'Add songs', order: 'Arrange' };
      for (const [k, label] of Object.entries(labels)) {
        perms.append(el('button.chip' + (m.perms[k] ? '.on' : ''), { on: { click: () => api.invoke('room:perms', m.id, { ...m.perms, [k]: !m.perms[k] }) } }, label));
      }
      row.querySelector('div[style]').append(perms);
      row.append(iconButton('close', 'Remove from the room', async () => {
        if (await confirm(`Remove ${m.name}?`, 'They will be disconnected from the room.', 'Remove', true)) api.invoke('room:kick', m.id);
      }));
    }
    return row;
  }

  renderQueuePanel(panel) {
    clear(panel);
    const st = this.state;
    panel.append(el('div.panel-head', el('div.panel-title', 'Room queue'), iconButton('close', 'Close', () => this.app.now.toggleQueue())));
    const scroller = el('div.panel-scroll');
    if (st) st.queue.forEach((q, idx) => scroller.append(this.queueRow(q, idx)));
    panel.append(scroller);
  }
}
