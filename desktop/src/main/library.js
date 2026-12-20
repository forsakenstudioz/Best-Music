// The music library: finds music files in the chosen folders, reads their tags (in a worker
// thread) and keeps the result in library.json, so later starts only read new or changed files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { JsonStore } from './store.js';

/** Formats Chromium can play. (No WMA, no ALAC, no APE.) */
export const AUDIO_EXT = new Set([
  '.mp3', '.flac', '.ogg', '.oga', '.opus', '.m4a', '.m4b', '.aac', '.mp4', '.wav', '.webm', '.weba',
]);

export const MIME = {
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg',
  '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.m4b': 'audio/mp4', '.aac': 'audio/aac',
  '.mp4': 'audio/mp4', '.wav': 'audio/wav', '.webm': 'audio/webm', '.weba': 'audio/webm',
};

/** Bump when the tag reader changes, so every file is read again once. */
const SCAN_VERSION = 2;

export function songId(file) {
  return crypto.createHash('sha1').update(path.resolve(file)).digest('hex').slice(0, 16);
}

export class Library {
  constructor(dataDir, onChange, onProgress) {
    this.store = new JsonStore(dataDir, 'library', { songs: [] });
    this.onChange = onChange;
    this.onProgress = onProgress;
    this.byId = new Map();
    this.scanning = null;
    this.again = false;
    this.watchers = [];
    this.watchTimer = null;
    this.index();
  }

  index() {
    this.byId.clear();
    for (const s of this.store.get().songs) this.byId.set(s.id, s);
  }

  songs() {
    return this.store.get().songs;
  }

  get(id) {
    return this.byId.get(id);
  }

  /** Scan [folders]. Runs one scan at a time; asking again during a scan scans once more after. */
  scan(folders, opts) {
    if (this.scanning) {
      this.again = true;
      this.pending = [folders, opts];
      return this.scanning;
    }
    this.scanning = this.doScan(folders, opts)
      .catch((e) => console.error('Scan failed', e))
      .finally(() => {
        this.scanning = null;
        if (this.again) {
          this.again = false;
          this.scan(...this.pending);
        }
      });
    return this.scanning;
  }

  async doScan(folders, { withHidden = false } = {}) {
    this.onProgress({ phase: 'finding', done: 0, total: 0 });
    const files = [];
    for (const f of folders) await walk(f, withHidden, files);

    const old = new Map(this.songs().map((s) => [s.path, s]));
    const reuse = this.store.get().version === SCAN_VERSION;
    const keep = [];
    const toRead = [];
    const stats = new Map();
    for (const file of files) {
      let st;
      try {
        st = await fs.promises.stat(file);
      } catch {
        continue;
      }
      stats.set(file, st);
      const prev = old.get(file);
      if (reuse && prev && prev.size === st.size && prev.mtime === Math.round(st.mtimeMs)) keep.push(prev);
      else toRead.push(file);
    }

    const read = [];
    if (toRead.length) {
      this.onProgress({ phase: 'reading', done: 0, total: toRead.length });
      await new Promise((resolve) => {
        const w = new Worker(new URL('./scan-worker.js', import.meta.url));
        let done = 0;
        w.on('message', (m) => {
          if (m.done) {
            w.terminate();
            resolve();
            return;
          }
          done++;
          const st = stats.get(m.path);
          const prev = old.get(m.path);
          const base = {
            id: songId(m.path),
            path: m.path,
            size: st.size,
            mtime: Math.round(st.mtimeMs),
            addedAt: prev?.addedAt || Date.now(),
          };
          if (m.tags) read.push({ ...base, ...m.tags });
          else read.push({ ...base, ...fallbackTags(m.path), unreadable: m.error });
          if (done % 25 === 0 || done === toRead.length) {
            this.onProgress({ phase: 'reading', done, total: toRead.length });
          }
        });
        w.on('error', (e) => {
          console.error('Scan worker failed', e);
          resolve();
        });
        w.postMessage({ files: toRead });
      });
    }

    const songs = keep.concat(read);
    const changed = read.length > 0 || songs.length !== this.songs().length || !reuse;
    if (changed) {
      this.store.set({ version: SCAN_VERSION, songs });
      this.store.flush();
      this.index();
      this.onChange();
    }
    this.onProgress({ phase: 'done', done: songs.length, total: songs.length });
  }

  /** Rescan by itself (a few seconds after files change) while the app is open. */
  watch(folders, opts) {
    this.watchers.forEach((w) => w.close());
    this.watchers = [];
    for (const f of folders) {
      try {
        const w = fs.watch(f, { recursive: true }, (_ev, name) => {
          if (name && !AUDIO_EXT.has(path.extname(String(name)).toLowerCase()) && path.extname(String(name))) return;
          clearTimeout(this.watchTimer);
          this.watchTimer = setTimeout(() => this.scan(folders, opts), 4000);
        });
        w.on('error', () => {});
        this.watchers.push(w);
      } catch (e) {
        console.warn('Cannot watch', f, e.message);
      }
    }
  }
}

async function walk(dir, withHidden, out) {
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!withHidden && e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      // A ".nomedia" file hides a folder from music players on Android; respect it here too.
      if (!withHidden && fs.existsSync(path.join(full, '.nomedia'))) continue;
      await walk(full, withHidden, out);
    } else if (e.isFile() && AUDIO_EXT.has(path.extname(e.name).toLowerCase())) {
      out.push(full);
    }
  }
}

/** For files whose tags can't be read: a title from the file name, the folder as the album. */
function fallbackTags(file) {
  return {
    title: path.basename(file, path.extname(file)),
    artist: [],
    albumArtist: [],
    album: path.basename(path.dirname(file)),
    genre: [],
    year: null,
    date: '',
    track: null,
    disc: null,
    duration: 0,
    codec: path.extname(file).slice(1),
    sampleRate: 0,
    bitrate: 0,
    rg: { tg: null, tp: null, ag: null, ap: null },
  };
}
