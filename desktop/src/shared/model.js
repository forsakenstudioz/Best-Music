// Turns the scanned songs into the library you browse: songs, albums, artists and genres.

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Sort by name the way people expect: "The Beatles" under B, "Track 10" after "Track 9". */
export function sortKey(s) {
  return String(s || '')
    .trim()
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/^(the|a|an)\s+/i, '');
}

export function compareNames(a, b) {
  return collator.compare(sortKey(a), sortKey(b));
}

function hash(s) {
  // FNV-1a, 52 bits: stable short ids for albums, artists and genres.
  let h1 = 0x811c9dc5;
  let h2 = 0x1505;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = ((h2 << 5) + h2 + c) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

const SEPARATORS = {
  ',': /\s*,\s*/,
  ';': /\s*;\s*/,
  '/': /\s*\/\s*/,
  '+': /\s*\+\s*/,
  '&': /\s+&\s+|\s+and\s+/i,
};

function split(list, seps) {
  let out = list.map((x) => String(x).trim()).filter(Boolean);
  for (const sep of seps) {
    const re = SEPARATORS[sep];
    if (!re) continue;
    out = out.flatMap((x) => x.split(re));
  }
  const seen = new Set();
  return out
    .map((x) => x.trim())
    .filter((x) => {
      const k = x.toLowerCase();
      if (!x || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

export const UNKNOWN_ARTIST = 'Unknown artist';
export const UNKNOWN_ALBUM = 'Unknown album';
export const UNKNOWN_GENRE = 'Unknown genre';

/**
 * [raw]: songs as scanned. [opts.separators]: characters that split artist and genre names.
 * Returns { songs, songById, albums, albumById, artists, artistById, genres, genreById }.
 */
export function buildLibrary(raw, opts = {}) {
  const seps = opts.separators || [];
  const songs = [];
  const albums = new Map();
  const artists = new Map();
  const genres = new Map();

  const artistEntry = (name) => {
    const key = name.toLowerCase();
    let a = artists.get(key);
    if (!a) {
      a = { id: 'r' + hash(key), name, songs: [], albums: new Set(), appearsOn: new Set(), duration: 0 };
      artists.set(key, a);
    }
    return a;
  };

  for (const r of raw) {
    const artistNames = split(r.artist || [], seps);
    const albumArtistNames = split(r.albumArtist || [], seps);
    const genreNames = split(r.genre || [], seps);
    const albumTitle = (r.album || '').trim() || UNKNOWN_ALBUM;
    const effectiveAlbumArtists = albumArtistNames.length ? albumArtistNames : artistNames;
    const albumKey = albumTitle.toLowerCase() + '|' + effectiveAlbumArtists.map((x) => x.toLowerCase()).join(';');
    let album = albums.get(albumKey);
    if (!album) {
      album = {
        id: 'b' + hash(albumKey),
        title: albumTitle,
        artists: effectiveAlbumArtists.length ? effectiveAlbumArtists : [UNKNOWN_ARTIST],
        year: null,
        songs: [],
        duration: 0,
        addedAt: 0,
      };
      albums.set(albumKey, album);
    }
    const song = {
      id: r.id,
      path: r.path,
      title: (r.title || '').trim() || fileName(r.path),
      artists: artistNames.length ? artistNames : [UNKNOWN_ARTIST],
      albumArtists: album.artists,
      album: album.title,
      albumId: album.id,
      genres: genreNames.length ? genreNames : [UNKNOWN_GENRE],
      year: r.year || null,
      track: r.track || null,
      disc: r.disc || null,
      duration: r.duration || 0,
      addedAt: r.addedAt || 0,
      codec: r.codec || '',
      bitrate: r.bitrate || 0,
      sampleRate: r.sampleRate || 0,
      size: r.size || 0,
      rg: r.rg || {},
      artistIds: [],
      genreIds: [],
    };
    songs.push(song);
    album.songs.push(song);
    album.duration += song.duration;
    if (song.year && (!album.year || song.year > album.year)) album.year = song.year;
    album.addedAt = Math.max(album.addedAt, song.addedAt);

    for (const name of song.artists) {
      const a = artistEntry(name);
      a.songs.push(song);
      a.duration += song.duration;
      song.artistIds.push(a.id);
      a.appearsOn.add(album);
    }
    for (const name of album.artists) {
      if (name === UNKNOWN_ARTIST && !artistNames.length && albumArtistNames.length === 0) continue;
      artistEntry(name).albums.add(album);
    }
    for (const name of song.genres) {
      const key = name.toLowerCase();
      let g = genres.get(key);
      if (!g) {
        g = { id: 'g' + hash(key), name, songs: [], duration: 0 };
        genres.set(key, g);
      }
      g.songs.push(song);
      g.duration += song.duration;
      song.genreIds.push(g.id);
    }
  }

  const albumList = [...albums.values()];
  for (const al of albumList) {
    al.songs.sort(
      (a, b) =>
        (a.disc || 0) - (b.disc || 0) || (a.track || 9999) - (b.track || 9999) || compareNames(a.title, b.title),
    );
    al.songIds = al.songs.map((s) => s.id);
    al.cover = al.songs[0]?.id;
  }
  const artistList = [...artists.values()].map((a) => {
    const own = [...a.albums];
    const appears = [...a.appearsOn].filter((al) => !a.albums.has(al));
    return {
      id: a.id,
      name: a.name,
      songs: a.songs,
      albums: own.sort((x, y) => (y.year || 0) - (x.year || 0) || compareNames(x.title, y.title)),
      appearsOn: appears.sort((x, y) => (y.year || 0) - (x.year || 0)),
      duration: a.duration,
      cover: (own[0] || appears[0])?.cover,
    };
  });
  const genreList = [...genres.values()].map((g) => ({ ...g, cover: g.songs[0]?.id }));

  return {
    songs,
    songById: new Map(songs.map((s) => [s.id, s])),
    albums: albumList,
    albumById: new Map(albumList.map((a) => [a.id, a])),
    artists: artistList,
    artistById: new Map(artistList.map((a) => [a.id, a])),
    genres: genreList,
    genreById: new Map(genreList.map((g) => [g.id, g])),
  };
}

function fileName(p) {
  const base = String(p).split(/[\\/]/).pop() || '';
  return base.replace(/\.[^.]+$/, '');
}

// ---- sorting ----

export const SONG_SORTS = {
  name: { label: 'Name', fn: (a, b) => compareNames(a.title, b.title) },
  artist: { label: 'Artist', fn: (a, b) => compareNames(a.artists[0], b.artists[0]) || compareNames(a.album, b.album) || (a.disc || 0) - (b.disc || 0) || (a.track || 0) - (b.track || 0) },
  album: { label: 'Album', fn: (a, b) => compareNames(a.album, b.album) || (a.disc || 0) - (b.disc || 0) || (a.track || 0) - (b.track || 0) },
  year: { label: 'Year', fn: (a, b) => (a.year || 0) - (b.year || 0) || compareNames(a.album, b.album) || (a.track || 0) - (b.track || 0) },
  duration: { label: 'Duration', fn: (a, b) => a.duration - b.duration },
  added: { label: 'Date added', fn: (a, b) => a.addedAt - b.addedAt },
};

export const ALBUM_SORTS = {
  name: { label: 'Name', fn: (a, b) => compareNames(a.title, b.title) },
  artist: { label: 'Artist', fn: (a, b) => compareNames(a.artists[0], b.artists[0]) || (a.year || 0) - (b.year || 0) },
  year: { label: 'Year', fn: (a, b) => (a.year || 0) - (b.year || 0) || compareNames(a.title, b.title) },
  duration: { label: 'Duration', fn: (a, b) => a.duration - b.duration },
  count: { label: 'Song count', fn: (a, b) => a.songs.length - b.songs.length },
  added: { label: 'Date added', fn: (a, b) => a.addedAt - b.addedAt },
};

export const GROUP_SORTS = {
  name: { label: 'Name', fn: (a, b) => compareNames(a.name, b.name) },
  count: { label: 'Song count', fn: (a, b) => a.songs.length - b.songs.length },
  duration: { label: 'Duration', fn: (a, b) => a.duration - b.duration },
};

export function sorted(list, sorts, key, desc) {
  const s = sorts[key] || Object.values(sorts)[0];
  const out = list.slice().sort(s.fn);
  if (desc) out.reverse();
  return out;
}

// ---- search ----

function norm(s) {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function search(lib, query, playlists = []) {
  const q = norm(query).trim();
  if (!q) return null;
  const words = q.split(/\s+/);
  const match = (...fields) => {
    const hay = fields.map(norm).join(' ');
    return words.every((w) => hay.includes(w));
  };
  const limit = (arr, n) => arr.slice(0, n);
  return {
    songs: limit(lib.songs.filter((s) => match(s.title, s.artists.join(' '), s.album)), 300),
    albums: limit(lib.albums.filter((a) => match(a.title, a.artists.join(' '))), 60),
    artists: limit(lib.artists.filter((a) => match(a.name)), 60),
    genres: limit(lib.genres.filter((g) => match(g.name)), 30),
    playlists: limit(playlists.filter((p) => match(p.name)), 30),
  };
}

export function formatTime(ms) {
  if (!isFinite(ms) || ms < 0) ms = 0;
  const t = Math.floor(ms / 1000);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export function formatLong(ms) {
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
