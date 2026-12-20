// The library screens: Songs, Albums, Artists, Genres, Playlists, their detail pages, and search.
import { SONG_SORTS, ALBUM_SORTS, GROUP_SORTS, sorted, formatTime, formatLong } from '/shared/model.js';
import { el, clear, icon, iconButton, cover, VirtualList, showMenu, dialog } from './ui.js';
import { LIKED_ID } from './app.js';

const api = window.api;
const ROW_H = 56;

function plural(n, one, many = one + 's') {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

export class Views {
  constructor(app) {
    this.app = app;
    this.root = document.getElementById('content');
    this.lists = [];
    this.scrollMemo = new Map();
    this.songOrder = [];
    this.rowRefreshers = [];
    app.player.addEventListener('song', () => this.refreshRows());
    app.player.addEventListener('state', () => this.refreshRows());
  }

  /** The songs in the order the Songs tab shows them (for "play from all songs"). */
  currentSongOrder() {
    const s = this.app.settings.sort?.songs || {};
    return sorted(this.app.lib.songs, SONG_SORTS, s.key || 'name', s.desc);
  }

  render(route, keepScroll = false) {
    const prev = this.root.querySelector('.view');
    const key = JSON.stringify(route);
    if (prev && this.currentKey) this.scrollMemo.set(this.currentKey, prev.scrollTop);
    for (const l of this.lists) l.destroy();
    this.lists = [];
    this.rowRefreshers = [];
    clear(this.root);
    const view = el('div.view');
    this.root.append(view);
    this.currentKey = key;
    const r = route;
    switch (r.view) {
      case 'welcome': this.welcome(view); break;
      case 'songs': this.songsTab(view); break;
      case 'albums': this.albumsTab(view); break;
      case 'artists': this.groupTab(view, 'artists'); break;
      case 'genres': this.groupTab(view, 'genres'); break;
      case 'playlists': this.playlistsTab(view); break;
      case 'album': this.albumPage(view, r.id); break;
      case 'artist': this.artistPage(view, r.id); break;
      case 'genre': this.genrePage(view, r.id); break;
      case 'playlist': this.playlistPage(view, r.id); break;
      case 'search': this.searchPage(view, r.q); break;
      case 'rooms': this.app.rooms.render(view); break;
      case 'settings': this.app.settingsView(view); break;
      default: this.songsTab(view);
    }
    if (keepScroll || this.scrollMemo.has(key)) {
      const top = this.scrollMemo.get(key) || 0;
      requestAnimationFrame(() => (view.scrollTop = top));
    }
  }

  refreshRows() {
    for (const f of this.rowRefreshers) f();
  }

  // ---- shared pieces ----

  header(title, sub, actions = []) {
    return el('div.page-head', el('div', el('h1.page-title', title), sub ? el('div.page-sub', sub) : null), el('div.page-actions', actions));
  }

  sortButton(tab, sorts, onChange) {
    const cur = this.app.settings.sort?.[tab] || {};
    const key = cur.key || Object.keys(sorts)[0];
    const btn = el('button.btn.small', icon('sort'), `Sort: ${sorts[key]?.label || ''}`);
    btn.addEventListener('click', (e) => {
      const r = btn.getBoundingClientRect();
      showMenu(r.left, r.bottom + 6, [
        ...Object.entries(sorts).map(([k, s]) => ({
          label: s.label,
          icon: k === key ? 'check' : null,
          action: () => this.setSort(tab, { key: k, desc: cur.desc }, onChange),
        })),
        '-',
        { label: cur.desc ? 'Ascending' : 'Descending', icon: cur.desc ? 'collapse' : 'expand', action: () => this.setSort(tab, { key, desc: !cur.desc }, onChange) },
      ]);
    });
    return btn;
  }

  setSort(tab, value, onChange) {
    const sort = { ...(this.app.settings.sort || {}), [tab]: value };
    this.app.saveSetting({ sort });
    onChange();
  }

  playButtons(getIds, label) {
    return [
      el('button.btn.primary', { on: { click: () => this.app.play(getIds(), label, false) } }, icon('play'), this.app.rooms.inRoom ? 'Add to room' : 'Play'),
      this.app.rooms.inRoom ? null : el('button.btn', { on: { click: () => this.app.play(getIds(), label, true) } }, icon('shuffle'), 'Shuffle'),
    ];
  }

  /**
   * A virtual list of songs with selection, double-click to play, a menu, and (for playlists)
   * drag to reorder. [opts]: { label, numbers, playlist, play(song, list), header }
   */
  songList(scroller, songs, opts = {}) {
    const app = this.app;
    const selected = new Set();
    let anchor = -1;
    const lead = opts.numbers ? 'Track' : '';
    const head = el(
      'div.song-head',
      el('div', { style: { textAlign: 'center' } }, opts.numbers ? '#' : ''),
      el('div', 'Title'),
      el('div', 'Album'),
      el('div', { style: { textAlign: 'right' } }, 'Time'),
      el('div'),
    );
    void lead;
    if (opts.header) scroller.append(opts.header);
    const list = new VirtualList(scroller, {
      rowHeight: ROW_H,
      header: head,
      render: (s, i) => row(s, i),
    });
    this.lists.push(list);

    const play = (s, i) => {
      if (app.rooms.inRoom) return app.rooms.addSongs([s.id]);
      if (opts.play) opts.play(s, songs, i);
      else app.player.playList(songs.map((x) => x.id), i, { label: opts.label || '' });
    };

    const ids = () => songs.filter((s) => selected.has(s.id)).map((s) => s.id);

    const row = (s, i) => {
      const playingNow = app.player.song?.id === s.id && !app.rooms.inRoom;
      const r = el('div.song-row' + (selected.has(s.id) ? '.selected' : '') + (playingNow ? '.playing' : ''), { dataset: { i } });
      if (playingNow && !app.player.playing) r.classList.add('paused');
      const leadBox = el('div.s-lead');
      if (playingNow) leadBox.append(el('div.eq', el('i'), el('i'), el('i')));
      else if (opts.numbers) leadBox.append(el('div.s-num', s.track ? String(s.track) : '–'));
      else leadBox.append(cover(app, s.albumId ? app.lib.albumById.get(s.albumId)?.cover : s.id, 96));
      leadBox.append(el('button.s-play', { title: 'Play', on: { click: (e) => (e.stopPropagation(), play(s, i)) } }, icon('play', 20)));
      const artists = el('div.s-sub');
      s.artists.forEach((name, k) => {
        if (k) artists.append(', ');
        artists.append(el('span.link', { on: { click: (e) => (e.stopPropagation(), app.openArtistByName(name)) } }, name));
      });
      r.append(
        leadBox,
        el('div.s-main', el('div.s-title', s.title, app.isLiked(s.id) ? icon('heart', 14) : null), artists),
        el('div.s-album', el('span.link', { on: { click: (e) => (e.stopPropagation(), app.openAlbum(s.albumId)) } }, s.album)),
        el('div.s-dur', formatTime(s.duration)),
        iconButton('more', 'More', (e) => {
          e.stopPropagation();
          if (!selected.has(s.id)) {
            selected.clear();
            selected.add(s.id);
            list.refresh();
          }
          const b = e.currentTarget.getBoundingClientRect();
          app.songMenu(ids(), b.left, b.bottom, { playlist: opts.playlist });
        }, 's-more'),
      );
      r.querySelector('.s-title .icon')?.classList.add('liked-dot');
      r.addEventListener('mousedown', (e) => {
        if (e.button === 2 && selected.has(s.id)) return;
        if (e.button !== 0 && e.button !== 2) return;
        if (e.shiftKey && anchor >= 0) {
          const [a, b] = anchor < i ? [anchor, i] : [i, anchor];
          if (!e.ctrlKey) selected.clear();
          for (let k = a; k <= b; k++) selected.add(songs[k].id);
        } else if (e.ctrlKey) {
          if (selected.has(s.id)) selected.delete(s.id);
          else selected.add(s.id);
          anchor = i;
        } else {
          selected.clear();
          selected.add(s.id);
          anchor = i;
        }
        list.refresh();
      });
      r.addEventListener('dblclick', () => play(s, i));
      r.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        app.songMenu(ids(), e.clientX, e.clientY, { playlist: opts.playlist });
      });
      if (opts.playlist && opts.playlist.id) {
        r.draggable = true;
        r.addEventListener('dragstart', (e) => {
          e.dataTransfer.setData('text/x-index', String(i));
          e.dataTransfer.effectAllowed = 'move';
        });
        r.addEventListener('dragover', (e) => {
          e.preventDefault();
          const rect = r.getBoundingClientRect();
          r.classList.toggle('drop-before', e.clientY < rect.top + rect.height / 2);
          r.classList.toggle('drop-after', e.clientY >= rect.top + rect.height / 2);
        });
        r.addEventListener('dragleave', () => r.classList.remove('drop-before', 'drop-after'));
        r.addEventListener('drop', (e) => {
          e.preventDefault();
          const from = parseInt(e.dataTransfer.getData('text/x-index'), 10);
          const after = r.classList.contains('drop-after');
          r.classList.remove('drop-before', 'drop-after');
          if (isNaN(from) || from === i) return;
          let to = i + (after ? 1 : 0);
          if (from < to) to--;
          const order = songs.map((x) => x.id);
          const [moved] = order.splice(from, 1);
          order.splice(to, 0, moved);
          // Songs missing from the library (e.g. on an unplugged drive) keep their place at the end.
          const pl = opts.playlist;
          const shown = new Set(order);
          pl.songs = order.concat(pl.songs.filter((id) => !shown.has(id)));
          app.savePlaylists();
          this.render(app.route, true);
        });
      }
      return r;
    };

    list.setItems(songs);
    this.rowRefreshers.push(() => list.refresh());
    scroller.tabIndex = 0;
    scroller.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        songs.forEach((s) => selected.add(s.id));
        list.refresh();
      } else if (e.key === 'Enter' && selected.size) {
        const i = songs.findIndex((s) => selected.has(s.id));
        if (i >= 0) play(songs[i], i);
      }
    });
    return list;
  }

  /** A virtual grid of cards. [item] → { title, sub, coverId, round, open(), play() } */
  grid(scroller, items, toCard, headerEl) {
    if (headerEl) scroller.append(headerEl);
    const list = new VirtualList(scroller, {
      columns: (w) => Math.max(2, Math.floor((w - 40) / 190)),
      rowHeight: (w, cols) => Math.round((w - 40) / cols - 28 + 76),
      render: (it) => {
        const c = toCard(it);
        const card = el(
          'div.card' + (c.round ? '.round' : ''),
          el(
            'div.card-inner',
            {
              on: {
                click: c.open,
                contextmenu: (e) => {
                  e.preventDefault();
                  c.menu?.(e.clientX, e.clientY);
                },
              },
            },
            el(
              'div.cover-wrap',
              cover(this.app, c.coverId, 360, '', c.title),
              el('button.card-play', { title: 'Play', on: { click: (e) => (e.stopPropagation(), c.play()) } }, icon(this.app.rooms.inRoom ? 'add' : 'play', 24)),
            ),
            el('div.card-title', c.title),
            el('div.card-sub', c.sub),
          ),
        );
        return card;
      },
    });
    list.inner.style.margin = '0 20px';
    list.setItems(items);
    this.lists.push(list);
    return list;
  }

  albumCard(a) {
    return {
      title: a.title,
      sub: [a.artists.join(', '), a.year].filter(Boolean).join(' · '),
      coverId: a.cover,
      open: () => this.app.openAlbum(a.id),
      play: () => this.app.play(a.songIds, a.title),
      menu: (x, y) => this.app.songMenu(a.songIds, x, y),
    };
  }

  // ---- tabs ----

  welcome(view) {
    view.append(
      el(
        'div.empty',
        el(
          'div',
          icon('song'),
          el('h2', 'Welcome to Iniya Isai'),
          el('p', 'Choose the folders where your music is. Everything stays on this computer.'),
          el(
            'div',
            { style: { display: 'flex', gap: '10px', justifyContent: 'center', marginTop: '16px' } },
            el('button.btn.primary', { on: { click: () => this.app.addFolders() } }, icon('folder'), 'Choose music folders'),
            el('button.btn', { on: { click: () => this.app.navigate({ view: 'rooms' }) } }, icon('rooms'), 'Join a room'),
          ),
        ),
      ),
    );
  }

  songsTab(view) {
    const songs = this.currentSongOrder();
    const lib = this.app.lib;
    if (!songs.length) return this.welcome(view);
    const head = this.header('Songs', `${plural(songs.length, 'song')} · ${formatLong(songs.reduce((t, s) => t + s.duration, 0))}`, [
      this.sortButton('songs', SONG_SORTS, () => this.render(this.app.route)),
      ...this.playButtons(() => this.currentSongOrder().map((s) => s.id), 'All songs'),
    ]);
    void lib;
    this.songList(view, songs, {
      header: head,
      label: 'All songs',
      play: (s) => this.app.playFromSetting(s, null, 'All songs'),
    });
  }

  albumsTab(view) {
    const s = this.app.settings.sort?.albums || {};
    const albums = sorted(this.app.lib.albums, ALBUM_SORTS, s.key || 'name', s.desc);
    const head = this.header('Albums', plural(albums.length, 'album'), [this.sortButton('albums', ALBUM_SORTS, () => this.render(this.app.route))]);
    this.grid(view, albums, (a) => this.albumCard(a), head);
  }

  groupTab(view, kind) {
    const lib = this.app.lib;
    const s = this.app.settings.sort?.[kind] || {};
    const items = sorted(kind === 'artists' ? lib.artists : lib.genres, GROUP_SORTS, s.key || 'name', s.desc);
    const title = kind === 'artists' ? 'Artists' : 'Genres';
    const head = this.header(title, plural(items.length, kind === 'artists' ? 'artist' : 'genre'), [this.sortButton(kind, GROUP_SORTS, () => this.render(this.app.route))]);
    this.grid(
      view,
      items,
      (g) => ({
        title: g.name,
        sub: kind === 'artists' ? `${plural(g.albums.length, 'album')} · ${plural(g.songs.length, 'song')}` : plural(g.songs.length, 'song'),
        coverId: g.cover,
        round: kind === 'artists',
        open: () => this.app.navigate({ view: kind === 'artists' ? 'artist' : 'genre', id: g.id }),
        play: () => this.app.play(g.songs.map((x) => x.id), g.name),
        menu: (x, y) => this.app.songMenu(g.songs.map((x) => x.id), x, y),
      }),
      head,
    );
  }

  playlistsTab(view) {
    const app = this.app;
    const lists = app.playlists.slice().sort((a, b) => (a.id === LIKED_ID ? -1 : b.id === LIKED_ID ? 1 : a.name.localeCompare(b.name)));
    const head = this.header('Playlists', plural(lists.length, 'playlist'), [
      el('button.btn', { on: { click: () => app.importPlaylist() } }, icon('import'), 'Import'),
      el('button.btn.primary', { on: { click: async () => { const p = await app.newPlaylist(); if (p) app.navigate({ view: 'playlist', id: p.id }); } } }, icon('add'), 'New playlist'),
    ]);
    if (!lists.length) {
      view.append(head, el('div.empty', el('div', icon('playlist'), el('h2', 'No playlists yet'), el('p', 'Make one here, or right-click songs and choose "Add to playlist".'))));
      return;
    }
    this.grid(
      view,
      lists,
      (p) => {
        const ids = p.songs.filter((id) => app.lib.songById.has(id));
        const first = ids[0] ? app.lib.songById.get(ids[0]) : null;
        return {
          title: p.name,
          sub: plural(ids.length, 'song'),
          coverId: first ? app.lib.albumById.get(first.albumId)?.cover : null,
          open: () => app.navigate({ view: 'playlist', id: p.id }),
          play: () => app.play(ids, p.name),
          menu: (x, y) => app.playlistMenu(p, x, y),
        };
      },
      head,
    );
  }

  // ---- detail pages ----

  detailHead(kind, title, coverId, meta, actions, round = false) {
    return el(
      'div.detail-head',
      cover(this.app, coverId, 600, round ? 'round' : '', title),
      el('div', { style: { minWidth: 0 } }, el('div.detail-kind', kind), el('h1.detail-title', title), el('div.detail-meta', meta), el('div.detail-actions', actions)),
    );
  }

  albumPage(view, id) {
    const app = this.app;
    const a = app.lib.albumById.get(id);
    if (!a) return view.append(el('div.empty', 'This album is no longer in your library.'));
    const meta = el('span');
    a.artists.forEach((name, i) => {
      if (i) meta.append(', ');
      meta.append(el('a', { on: { click: () => app.openArtistByName(name) } }, name));
    });
    meta.append(` · ${[a.year, plural(a.songs.length, 'song'), formatLong(a.duration)].filter(Boolean).join(' · ')}`);
    const head = this.detailHead('Album', a.title, a.cover, meta, [
      ...this.playButtons(() => a.songIds, a.title),
      iconButton('more', 'More', (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        app.songMenu(a.songIds, r.left, r.bottom);
      }),
    ]);
    const discs = new Set(a.songs.map((s) => s.disc || 1));
    this.songList(view, a.songs, { header: head, numbers: true, label: a.title });
    void discs;
  }

  artistPage(view, id) {
    const app = this.app;
    const a = app.lib.artistById.get(id);
    if (!a) return view.append(el('div.empty', 'This artist is no longer in your library.'));
    const songs = a.songs.slice().sort((x, y) => (y.year || 0) - (x.year || 0) || x.album.localeCompare(y.album) || (x.disc || 0) - (y.disc || 0) || (x.track || 0) - (y.track || 0));
    const head = el(
      'div',
      this.detailHead('Artist', a.name, a.cover, `${plural(a.albums.length, 'album')} · ${plural(a.songs.length, 'song')} · ${formatLong(a.duration)}`, this.playButtons(() => songs.map((s) => s.id), a.name), true),
    );
    const section = (title, albums) => {
      if (!albums.length) return;
      head.append(el('h2.section-title', title));
      const g = el('div.static-grid');
      for (const al of albums.slice(0, 60)) {
        const c = this.albumCard(al);
        g.append(
          el(
            'div.card',
            el(
              'div.card-inner',
              { on: { click: c.open, contextmenu: (e) => (e.preventDefault(), c.menu(e.clientX, e.clientY)) } },
              el('div.cover-wrap', cover(app, c.coverId, 360, '', c.title), el('button.card-play', { on: { click: (e) => (e.stopPropagation(), c.play()) } }, icon('play', 24))),
              el('div.card-title', c.title),
              el('div.card-sub', al.year ? String(al.year) : ''),
            ),
          ),
        );
      }
      head.append(g);
    };
    section('Albums', a.albums);
    section('Appears on', a.appearsOn);
    head.append(el('h2.section-title', 'Songs'));
    this.songList(view, songs, { header: head, label: a.name });
  }

  genrePage(view, id) {
    const app = this.app;
    const g = app.lib.genreById.get(id);
    if (!g) return view.append(el('div.empty', 'This genre is no longer in your library.'));
    const songs = sorted(g.songs, SONG_SORTS, 'artist');
    const head = this.detailHead('Genre', g.name, g.cover, `${plural(g.songs.length, 'song')} · ${formatLong(g.duration)}`, this.playButtons(() => songs.map((s) => s.id), g.name));
    this.songList(view, songs, { header: head, label: g.name });
  }

  playlistPage(view, id) {
    const app = this.app;
    const p = id === LIKED_ID ? app.liked() : app.playlists.find((x) => x.id === id);
    if (!p) return view.append(el('div.empty', 'This playlist was deleted.'));
    const songs = p.songs.map((sid) => app.lib.songById.get(sid)).filter(Boolean);
    const first = songs[0];
    const head = this.detailHead(
      id === LIKED_ID ? 'Your likes' : 'Playlist',
      p.name,
      first ? app.lib.albumById.get(first.albumId)?.cover : null,
      `${plural(songs.length, 'song')} · ${formatLong(songs.reduce((t, s) => t + s.duration, 0))}`,
      [
        ...this.playButtons(() => songs.map((s) => s.id), p.name),
        iconButton('more', 'More', (e) => {
          const r = e.currentTarget.getBoundingClientRect();
          app.playlistMenu(p, r.left, r.bottom);
        }),
      ],
    );
    if (!songs.length) {
      view.append(
        head,
        el('div.empty', { style: { minHeight: '200px', height: 'auto' } }, el('p', id === LIKED_ID ? 'Tap the heart on a song to keep it here.' : 'Right-click songs anywhere and choose "Add to playlist".')),
      );
      return;
    }
    this.songList(view, songs, { header: head, label: p.name, playlist: p });
  }

  searchPage(view, q) {
    const app = this.app;
    const r = app.search(q);
    if (!r) return;
    const total = r.songs.length + r.albums.length + r.artists.length + r.genres.length + r.playlists.length;
    const head = el('div', this.header(`Results for "${q}"`, total ? null : 'Nothing found. Try fewer or different words.'));
    const chips = (title, items, toCard) => {
      if (!items.length) return;
      head.append(el('h2.section-title', title));
      const g = el('div.static-grid');
      for (const it of items.slice(0, 12)) {
        const c = toCard(it);
        g.append(
          el(
            'div.card' + (c.round ? '.round' : ''),
            el(
              'div.card-inner',
              { on: { click: c.open } },
              el('div.cover-wrap', cover(app, c.coverId, 360, '', c.title), el('button.card-play', { on: { click: (e) => (e.stopPropagation(), c.play()) } }, icon('play', 24))),
              el('div.card-title', c.title),
              el('div.card-sub', c.sub),
            ),
          ),
        );
      }
      head.append(g);
    };
    chips('Artists', r.artists, (a) => ({ title: a.name, sub: plural(a.songs.length, 'song'), coverId: a.cover, round: true, open: () => app.openArtist(a.id), play: () => app.play(a.songs.map((s) => s.id), a.name) }));
    chips('Albums', r.albums, (a) => this.albumCard(a));
    chips('Playlists', r.playlists, (p) => ({ title: p.name, sub: plural(p.songs.length, 'song'), coverId: null, open: () => app.navigate({ view: 'playlist', id: p.id }), play: () => app.play(p.songs, p.name) }));
    chips('Genres', r.genres, (g) => ({ title: g.name, sub: plural(g.songs.length, 'song'), coverId: g.cover, open: () => app.navigate({ view: 'genre', id: g.id }), play: () => app.play(g.songs.map((s) => s.id), g.name) }));
    if (r.songs.length) head.append(el('h2.section-title', 'Songs'));
    this.songList(view, r.songs, { header: head, label: `Search: ${q}` });
  }

  songDetails(s) {
    const rows = [
      ['Title', s.title],
      ['Artist', s.artists.join(', ')],
      ['Album', s.album],
      ['Album artist', s.albumArtists.join(', ')],
      ['Genre', s.genres.join(', ')],
      ['Year', s.year || '–'],
      ['Track', [s.disc ? `Disc ${s.disc}` : null, s.track ? `Track ${s.track}` : null].filter(Boolean).join(', ') || '–'],
      ['Duration', formatTime(s.duration)],
      ['Format', [s.codec, s.bitrate ? `${s.bitrate} kbps` : null, s.sampleRate ? `${(s.sampleRate / 1000).toFixed(1)} kHz` : null].filter(Boolean).join(' · ')],
      ['Size', s.size ? `${(s.size / 1048576).toFixed(1)} MB` : '–'],
      ['ReplayGain', s.rg && s.rg.tg != null ? `${s.rg.tg.toFixed(2)} dB (track)${s.rg.ag != null ? `, ${s.rg.ag.toFixed(2)} dB (album)` : ''}` : 'None'],
      ['File', s.path],
    ];
    const st = this.app.stats.song(s.id);
    if (st) rows.push(['Smart shuffle', `Played ${st.plays}×, skipped ${st.skips}×`]);
    dialog(
      'Song details',
      el(
        'div',
        { style: { display: 'grid', gridTemplateColumns: '120px 1fr', gap: '8px 14px', userSelect: 'text' } },
        rows.flatMap(([k, v]) => [el('div', { style: { color: 'var(--text-3)' } }, k), el('div', { style: { color: 'var(--text)', wordBreak: 'break-all' } }, String(v))]),
      ),
      [
        { label: 'Show in folder', action: () => (api.invoke('shell:show', s.id), false) },
        { label: 'Close', primary: true },
      ],
    );
  }
}
