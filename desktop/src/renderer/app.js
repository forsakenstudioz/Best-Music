// Iniya Isai desktop: the page. Starts everything and holds what all the screens share.
import { buildLibrary, search } from '/shared/model.js';
import { ListenStats } from '/shared/smart-shuffle.js';
import { Player } from './player.js';
import { el, clear, icon, iconButton, showMenu, toast, prompt, confirm, debounce } from './ui.js';
import { Views } from './views.js';
import { NowPlaying } from './nowplaying.js';
import { RoomsController } from './rooms.js';
import { renderSettings } from './settings.js';

const api = window.api;

export const LIKED_ID = 'liked';

class App {
  async start() {
    const info = await api.invoke('app:info');
    this.base = info.base;
    this.info = info;
    document.documentElement.classList.add('platform-' + info.platform);
    this.settings = await api.invoke('settings:get');
    this.applyLook();
    const [raw, playlists, statsData, playback, saved] = await Promise.all([
      api.invoke('library:get'),
      api.invoke('data:get', 'playlists'),
      api.invoke('data:get', 'stats'),
      api.invoke('data:get', 'playback'),
      api.invoke('data:get', 'saved'),
    ]);
    this.raw = raw || [];
    this.playlists = Array.isArray(playlists) ? playlists : [];
    this.saved = Array.isArray(saved) ? saved : [];
    const saveStats = debounce(() => api.invoke('data:set', 'stats', this.stats.data), 1500);
    this.stats = new ListenStats(statsData, saveStats);
    this.rebuild();

    this.player = new Player(this);
    this.rooms = new RoomsController(this);
    this.views = new Views(this);
    this.now = new NowPlaying(this);
    this.route = { view: 'songs' };
    this.history = [];
    this.scan = null;

    this.renderSidebar();
    this.setupTitlebar();
    this.setupKeys();
    this.player.restore(playback);
    this.navigate({ view: this.raw.length ? 'songs' : 'welcome' }, false);

    api.on('library:changed', () => this.reloadLibrary());
    api.on('library:progress', (p) => {
      this.scan = p.phase === 'done' ? null : p;
      this.renderScan();
    });
    api.on('theme:changed', () => this.applyLook());
    window.addEventListener('beforeunload', () => this.player.save());
    if (info.invite) this.rooms.offerInvite(info.invite);
  }

  rebuild() {
    this.lib = buildLibrary(this.raw, { separators: this.settings.separators });
  }

  async reloadLibrary() {
    this.raw = (await api.invoke('library:get')) || [];
    this.rebuild();
    this.player.pruneMissing();
    if (this.route.view === 'welcome' && this.raw.length) this.navigate({ view: 'songs' }, false);
    else this.views.render(this.route, true);
    this.renderSidebar();
    this.now.refresh();
  }

  settingsView(view) {
    renderSettings(this, view);
  }

  async addFolders() {
    const picked = await api.invoke('folders:pick');
    if (!picked.length) return;
    const folders = [...new Set([...(this.settings.folders || []), ...picked])];
    await this.saveSetting({ folders });
    this.toast('Looking for music…');
    if (this.route.view === 'settings') this.views.render(this.route, true);
  }

  async removeFolder(f) {
    await this.saveSetting({ folders: this.settings.folders.filter((x) => x !== f) });
    this.views.render(this.route, true);
  }

  // ---- settings & data ----

  async saveSetting(patch) {
    Object.assign(this.settings, patch);
    await api.invoke('settings:set', patch);
    if ('separators' in patch) {
      this.rebuild();
      this.views.render(this.route, true);
    }
    if (['theme', 'accent', 'blackMode', 'roundCovers'].some((k) => k in patch)) this.applyLook();
  }

  saveData(name, value) {
    api.invoke('data:set', name, value);
  }

  async applyLook() {
    const s = this.settings;
    const dark = s.theme === 'dark' || (s.theme === 'auto' && (await api.invoke('theme:dark')));
    const root = document.documentElement;
    root.dataset.theme = dark ? 'dark' : 'light';
    root.dataset.black = String(!!s.blackMode);
    root.dataset.round = String(s.roundCovers !== false);
    root.style.setProperty('--accent', s.accent || '#8b5cf6');
    api.invoke('window:overlay', { color: '#00000000', symbolColor: dark ? '#ffffff' : '#222222' });
  }

  toast(text, action) {
    toast(text, action);
  }

  // ---- navigation ----

  navigate(route, push = true) {
    if (push && JSON.stringify(route) !== JSON.stringify(this.route)) {
      this.history.push(this.route);
      if (this.history.length > 50) this.history.shift();
    }
    this.route = route;
    if (route.view !== 'search') document.getElementById('search').value = '';
    this.views.render(route);
    this.renderSidebar();
    this.now.hide();
  }

  back() {
    if (!document.getElementById('nowplaying').hidden) return this.now.hide();
    const r = this.history.pop();
    if (r) {
      this.route = r;
      this.views.render(r);
      this.renderSidebar();
    }
  }

  openAlbum(id) {
    this.navigate({ view: 'album', id });
  }

  openArtist(id) {
    this.navigate({ view: 'artist', id });
  }

  openArtistByName(name) {
    const a = this.lib.artists.find((x) => x.name === name);
    if (a) this.openArtist(a.id);
  }

  setupTitlebar() {
    const back = document.getElementById('nav-back');
    back.append(icon('back', 20));
    back.addEventListener('click', () => this.back());
    const input = document.getElementById('search');
    const run = debounce(() => {
      const q = input.value.trim();
      if (q) {
        if (this.route.view !== 'search') this.history.push(this.route);
        this.route = { view: 'search', q };
        this.views.render(this.route);
        this.renderSidebar();
      } else if (this.route.view === 'search') {
        this.back();
      }
    }, 160);
    input.addEventListener('input', run);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        input.value = '';
        run();
        input.blur();
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 3) this.back();
    });
  }

  search(q) {
    return search(this.lib, q, this.playlists);
  }

  renderSidebar() {
    const side = clear(document.getElementById('sidebar'));
    const v = this.route.view;
    const item = (id, label, ic, active, extra) =>
      el(
        'button.nav-item' + (active ? '.active' : ''),
        { on: { click: () => this.navigate({ view: id }) } },
        icon(ic),
        el('span', label),
        extra,
      );
    side.append(el('div.nav-section', 'Library'));
    const names = { songs: ['Songs', 'song'], albums: ['Albums', 'album'], artists: ['Artists', 'artist'], genres: ['Genres', 'genre'], playlists: ['Playlists', 'playlist'] };
    for (const t of this.settings.tabs || Object.keys(names)) {
      if (!names[t]) continue;
      const active = v === t || (t === 'albums' && v === 'album') || (t === 'artists' && v === 'artist') || (t === 'genres' && v === 'genre') || (t === 'playlists' && v === 'playlist' && this.route.id !== LIKED_ID);
      side.append(item(t, names[t][0], names[t][1], active));
    }
    side.append(
      el(
        'button.nav-item' + (v === 'playlist' && this.route.id === LIKED_ID ? '.active' : ''),
        { on: { click: () => this.navigate({ view: 'playlist', id: LIKED_ID }) } },
        icon('heart'),
        el('span', 'Liked songs'),
      ),
    );
    side.append(el('div.nav-section', 'Together'));
    const inRoom = this.rooms.ui.kind === 'in';
    side.append(item('rooms', 'Rooms', 'rooms', v === 'rooms', inRoom ? el('span.nav-badge', 'Live') : null));
    const lists = this.playlists.filter((p) => p.id !== LIKED_ID);
    if (lists.length) {
      side.append(el('div.nav-section', 'Playlists'));
      for (const p of lists.slice(0, 30)) {
        side.append(
          el(
            'button.nav-item' + (v === 'playlist' && this.route.id === p.id ? '.active' : ''),
            {
              on: {
                click: () => this.navigate({ view: 'playlist', id: p.id }),
                contextmenu: (e) => {
                  e.preventDefault();
                  this.playlistMenu(p, e.clientX, e.clientY);
                },
              },
            },
            icon('playlist', 20),
            el('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, p.name),
          ),
        );
      }
    }
    side.append(el('div.nav-spacer'));
    this.scanBox = el('div');
    side.append(this.scanBox);
    side.append(item('settings', 'Settings', 'settings', v === 'settings'));
    this.renderScan();
  }

  renderScan() {
    if (!this.scanBox) return;
    clear(this.scanBox);
    const p = this.scan;
    if (!p) return;
    const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
    this.scanBox.append(
      el(
        'div.scan-status',
        p.phase === 'finding' ? 'Looking for music…' : `Reading songs… ${p.done.toLocaleString()} / ${p.total.toLocaleString()}`,
        el('div.scan-bar', el('div', { style: { width: (p.phase === 'finding' ? 8 : pct) + '%' } })),
      ),
    );
  }

  setupKeys() {
    document.addEventListener('keydown', (e) => {
      const t = e.target;
      const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
      if (e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        document.getElementById('search').focus();
        document.getElementById('search').select();
        return;
      }
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        return this.back();
      }
      if (typing) return;
      if (e.key === ' ' || e.code === 'MediaPlayPause') {
        e.preventDefault();
        this.player.toggle();
      } else if (e.ctrlKey && e.key === 'ArrowRight') {
        this.player.next();
      } else if (e.ctrlKey && e.key === 'ArrowLeft') {
        this.player.prev();
      } else if (e.ctrlKey && e.key === 'ArrowUp') {
        e.preventDefault();
        this.player.setVolume(this.player.volume + 0.05);
      } else if (e.ctrlKey && e.key === 'ArrowDown') {
        e.preventDefault();
        this.player.setVolume(this.player.volume - 0.05);
      } else if (e.key === 'ArrowRight' && !e.ctrlKey) {
        this.player.seek(this.player.position + 5000);
      } else if (e.key === 'ArrowLeft' && !e.ctrlKey) {
        this.player.seek(this.player.position - 5000);
      } else if (e.ctrlKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        this.player.setShuffle(!this.player.shuffle);
      } else if (e.ctrlKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        this.player.cycleRepeat();
      } else if (e.key.toLowerCase() === 'm') {
        this.player.toggleMute();
      } else if (e.key.toLowerCase() === 'l' && this.player.song) {
        this.toggleLike(this.player.song.id);
      } else if (e.key.toLowerCase() === 'q') {
        this.now.toggleQueue();
      } else if (e.key.toLowerCase() === 'v') {
        this.now.toggle();
      } else if (e.key === 'Escape') {
        this.now.hide();
      }
    });
  }

  // ---- playing ----

  /** Double-clicking a song in the Songs tab plays it from the place the setting says. */
  playFromSetting(song, list, label) {
    const mode = this.settings.playFrom || 'all';
    let ids;
    let lab = label;
    if (list) {
      ids = list.map((s) => s.id);
    } else if (mode === 'album') {
      ids = this.lib.albumById.get(song.albumId).songIds;
      lab = song.album;
    } else if (mode === 'artist') {
      const a = this.lib.artistById.get(song.artistIds[0]);
      ids = a.songs.map((s) => s.id);
      lab = a.name;
    } else if (mode === 'genre') {
      const g = this.lib.genreById.get(song.genreIds[0]);
      ids = g.songs.map((s) => s.id);
      lab = g.name;
    } else if (mode === 'single') {
      ids = [song.id];
      lab = song.title;
    } else {
      ids = this.views.currentSongOrder().map((s) => s.id);
      lab = 'All songs';
    }
    const start = Math.max(0, ids.indexOf(song.id));
    this.player.playList(ids, start, { label: lab });
  }

  play(ids, label, shuffle = false) {
    if (this.rooms.inRoom) return this.rooms.addSongs(ids);
    this.player.playList(ids, shuffle ? -1 : 0, { label, shuffle });
  }

  // ---- likes & playlists ----

  liked() {
    let p = this.playlists.find((x) => x.id === LIKED_ID);
    if (!p) {
      p = { id: LIKED_ID, name: 'Liked songs', songs: [], created: Date.now() };
      this.playlists.unshift(p);
    }
    return p;
  }

  isLiked(id) {
    const p = this.playlists.find((x) => x.id === LIKED_ID);
    return !!p && p.songs.includes(id);
  }

  toggleLike(id) {
    const p = this.liked();
    const i = p.songs.indexOf(id);
    if (i >= 0) p.songs.splice(i, 1);
    else p.songs.unshift(id);
    this.savePlaylists();
    this.toast(i >= 0 ? 'Removed from Liked songs' : 'Added to Liked songs');
    this.now.refresh();
    if (this.route.view === 'playlist' && this.route.id === LIKED_ID) this.views.render(this.route, true);
    else this.views.refreshRows();
  }

  savePlaylists() {
    this.saveData('playlists', this.playlists);
  }

  async newPlaylist(ids = []) {
    const name = await prompt('New playlist', 'Name', '', 'Create');
    if (!name) return null;
    const p = { id: 'p' + Date.now().toString(36), name, songs: ids.slice(), created: Date.now() };
    this.playlists.push(p);
    this.savePlaylists();
    this.renderSidebar();
    if (ids.length) this.toast(`Added to ${name}`);
    return p;
  }

  addToPlaylist(p, ids) {
    const have = new Set(p.songs);
    const add = ids.filter((id) => !have.has(id));
    p.songs.push(...add);
    this.savePlaylists();
    this.toast(add.length ? `Added ${add.length === 1 ? '' : add.length + ' songs '}to ${p.name}` : `Already in ${p.name}`);
    if (this.route.view === 'playlist' && this.route.id === p.id) this.views.render(this.route, true);
  }

  async renamePlaylist(p) {
    const name = await prompt('Rename playlist', 'Name', p.name);
    if (!name) return;
    p.name = name;
    this.savePlaylists();
    this.renderSidebar();
    this.views.render(this.route, true);
  }

  async deletePlaylist(p) {
    if (!(await confirm('Delete playlist?', `"${p.name}" will be deleted. The songs stay in your library.`, 'Delete', true))) return;
    this.playlists = this.playlists.filter((x) => x !== p);
    this.savePlaylists();
    if (this.route.view === 'playlist' && this.route.id === p.id) this.navigate({ view: 'playlists' }, false);
    else this.renderSidebar();
  }

  async importPlaylist() {
    const r = await api.invoke('playlist:import');
    if (!r) return;
    if (!r.ids.length) return this.toast("None of that playlist's songs are in your library.");
    const p = { id: 'p' + Date.now().toString(36), name: r.name, songs: r.ids, created: Date.now() };
    this.playlists.push(p);
    this.savePlaylists();
    this.renderSidebar();
    this.navigate({ view: 'playlist', id: p.id });
    this.toast(`Imported ${r.ids.length} songs`);
  }

  exportPlaylist(p) {
    api.invoke('playlist:export', p.name, p.songs).then((ok) => ok && this.toast('Playlist exported'));
  }

  playlistMenu(p, x, y) {
    const items = [
      { label: 'Play', icon: 'play', action: () => this.play(p.songs.filter((id) => this.lib.songById.has(id)), p.name) },
      { label: 'Shuffle', icon: 'shuffle', action: () => this.play(p.songs.filter((id) => this.lib.songById.has(id)), p.name, true) },
      { label: 'Play next', icon: 'queue', action: () => this.player.playNext(p.songs.filter((id) => this.lib.songById.has(id))) },
      '-',
      { label: 'Export as M3U…', icon: 'export', action: () => this.exportPlaylist(p) },
    ];
    if (p.id !== LIKED_ID) {
      items.push({ label: 'Rename…', icon: 'edit', action: () => this.renamePlaylist(p) });
      items.push({ label: 'Delete', icon: 'delete', danger: true, action: () => this.deletePlaylist(p) });
    }
    showMenu(x, y, items);
  }

  /** The menu for one or more songs. [ctx]: { playlist?, index? } for "remove from playlist". */
  songMenu(ids, x, y, ctx = {}) {
    if (!ids.length) return;
    const one = ids.length === 1 ? this.lib.songById.get(ids[0]) : null;
    const inRoom = this.rooms.inRoom;
    const lists = this.playlists.filter((p) => p.id !== LIKED_ID);
    const items = [];
    if (inRoom) {
      items.push({ label: ids.length === 1 ? 'Add to the room' : `Add ${ids.length} songs to the room`, icon: 'rooms', action: () => this.rooms.addSongs(ids) });
      items.push('-');
    } else {
      items.push({ label: 'Play', icon: 'play', action: () => this.player.playList(ids, 0, { shuffle: false, label: one ? one.title : 'Selection' }) });
      items.push({ label: 'Play next', icon: 'queue', action: () => this.player.playNext(ids) });
      items.push({ label: 'Add to queue', icon: 'add', action: () => this.player.addToQueue(ids) });
      items.push('-');
    }
    if (one) {
      const liked = this.isLiked(one.id);
      items.push({ label: liked ? 'Remove from Liked songs' : 'Like', icon: liked ? 'heart' : 'heartOutline', action: () => this.toggleLike(one.id) });
    } else {
      items.push({
        label: 'Like all',
        icon: 'heartOutline',
        action: () => {
          const p = this.liked();
          const add = ids.filter((id) => !p.songs.includes(id));
          p.songs.unshift(...add);
          this.savePlaylists();
          this.toast(`Added ${add.length} songs to Liked songs`);
        },
      });
    }
    items.push({
      label: 'Add to playlist',
      icon: 'playlist',
      submenu: [
        { label: 'New playlist…', icon: 'add', action: () => this.newPlaylist(ids) },
        lists.length ? '-' : null,
        ...lists.map((p) => ({ label: p.name, action: () => this.addToPlaylist(p, ids) })),
      ],
    });
    if (ctx.playlist) {
      items.push({
        label: 'Remove from this playlist',
        icon: 'close',
        action: () => {
          const pl = ctx.playlist;
          const set = new Set(ids);
          pl.songs = pl.songs.filter((id) => !set.has(id));
          this.savePlaylists();
          this.views.render(this.route, true);
        },
      });
    }
    if (one) {
      items.push('-');
      items.push({ label: 'Go to album', icon: 'album', action: () => this.openAlbum(one.albumId) });
      const artists = one.artistIds.map((id) => this.lib.artistById.get(id)).filter(Boolean);
      if (artists.length === 1) items.push({ label: 'Go to artist', icon: 'artist', action: () => this.openArtist(artists[0].id) });
      else if (artists.length > 1) {
        items.push({ label: 'Go to artist', icon: 'artist', submenu: artists.map((a) => ({ label: a.name, action: () => this.openArtist(a.id) })) });
      }
      items.push({ label: 'Show in folder', icon: 'folder', action: () => api.invoke('shell:show', one.id) });
      items.push({ label: 'Song details', icon: 'more', action: () => this.views.songDetails(one) });
    }
    showMenu(x, y, items);
  }
}

const app = new App();
window.app = app;
app.start().catch((e) => {
  console.error(e);
  document.body.append(el('pre', { style: { padding: '20px', color: 'tomato' } }, String(e && e.stack ? e.stack : e)));
});

export { api, iconButton };
