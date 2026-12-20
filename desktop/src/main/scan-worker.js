// Reads the tags of music files, off the main thread. Receives { files: [path...] } and answers
// with one { path, tags } or { path, error } message per file, then { done: true }.
import { parentPort } from 'node:worker_threads';
import { parseFile } from 'music-metadata';

const CONCURRENCY = 4;

function first(v) {
  return Array.isArray(v) ? v[0] : v;
}

function list(v) {
  if (v == null) return [];
  return (Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean);
}

function db(r) {
  return r && typeof r.dB === 'number' && isFinite(r.dB) ? r.dB : null;
}

function ratio(r) {
  return r && typeof r.ratio === 'number' && isFinite(r.ratio) ? r.ratio : null;
}

// music-metadata renamed its fields in version 13 (albumartist -> albumArtist, genre -> genres,
// track.no -> trackNumber, replaygain_* -> replayGain*); read both spellings.
function num(v) {
  if (v == null) return null;
  if (typeof v === 'object') v = v.no;
  const n = parseInt(v, 10);
  return isFinite(n) && n > 0 ? n : null;
}

async function read(file) {
  let m = await parseFile(file, { skipCovers: true, duration: false });
  // Some formats (Ogg/Opus, some MP3s) only say how long they are when read to the end.
  if (!m.format.duration) m = await parseFile(file, { skipCovers: true, duration: true });
  const c = m.common;
  const f = m.format;
  const date = String(first(c.date) || first(c.originaldate) || first(c.originalDate) || '');
  return {
    title: c.title || '',
    artist: list(c.artists && c.artists.length ? c.artists : c.artist),
    albumArtist: list(c.albumArtists && c.albumArtists.length ? c.albumArtists : c.albumArtist ?? c.albumartist),
    album: c.album || '',
    genre: list(c.genres ?? c.genre),
    year: c.year || (date ? parseInt(date.slice(0, 4), 10) || null : null),
    date,
    track: num(c.trackNumber ?? c.track),
    disc: num(c.discNumber ?? c.disk),
    duration: f.duration ? Math.round(f.duration * 1000) : 0,
    codec: f.codec || f.container || '',
    sampleRate: f.sampleRate || 0,
    bitrate: f.bitrate ? Math.round(f.bitrate / 1000) : 0,
    rg: {
      tg: db(c.replayGainTrackGain ?? c.replaygain_track_gain),
      tp: ratio(c.replayGainTrackPeak ?? c.replaygain_track_peak),
      ag: db(c.replayGainAlbumGain ?? c.replaygain_album_gain),
      ap: ratio(c.replayGainAlbumPeak ?? c.replaygain_album_peak),
    },
  };
}

parentPort.on('message', async ({ files }) => {
  let next = 0;
  async function lane() {
    while (next < files.length) {
      const file = files[next++];
      try {
        parentPort.postMessage({ path: file, tags: await read(file) });
      } catch (e) {
        parentPort.postMessage({ path: file, error: String(e && e.message ? e.message : e) });
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, lane));
  parentPort.postMessage({ done: true });
});
