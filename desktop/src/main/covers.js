// Album covers: the picture inside the music file, or else a cover image in the song's folder.
// Each picture is resized once and kept in the "covers" folder of the app's data.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { nativeImage } from 'electron';
import { parseFile } from 'music-metadata';

const FOLDER_NAMES = ['cover', 'folder', 'front', 'album', 'albumart', 'art'];
const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp'];

export class Covers {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'covers');
    fs.mkdirSync(this.dir, { recursive: true });
    /** song path -> picture hash, or '' when the song has no picture. */
    this.keys = new Map();
    this.inflight = new Map();
  }

  /** A resized JPEG of [file]'s cover, [size] px wide; null when there is none. */
  async get(file, size) {
    const key = await this.key(file);
    if (!key) return null;
    const out = path.join(this.dir, `${key}-${size}.jpg`);
    if (fs.existsSync(out)) return out;
    const raw = await this.picture(file);
    if (!raw) return null;
    let img = nativeImage.createFromBuffer(raw);
    if (img.isEmpty()) return null;
    const { width } = img.getSize();
    if (width > size) img = img.resize({ width: size, quality: 'best' });
    fs.writeFileSync(out, img.toJPEG(88));
    return out;
  }

  async key(file) {
    if (this.keys.has(file)) return this.keys.get(file);
    if (this.inflight.has(file)) return this.inflight.get(file);
    const p = (async () => {
      const raw = await this.picture(file);
      const k = raw ? crypto.createHash('sha1').update(raw).digest('hex').slice(0, 20) : '';
      this.keys.set(file, k);
      return k;
    })().finally(() => this.inflight.delete(file));
    this.inflight.set(file, p);
    return p;
  }

  async picture(file) {
    try {
      const m = await parseFile(file, { skipCovers: false, duration: false, skipPostHeaders: true });
      const pics = m.common.picture || [];
      const front = pics.find((p) => /front/i.test(p.type || '')) || pics[0];
      if (front && front.data && front.data.length > 100) return Buffer.from(front.data);
    } catch {
      // unreadable tags: try the folder
    }
    const dir = path.dirname(file);
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return null;
    }
    const lower = new Map(names.map((n) => [n.toLowerCase(), n]));
    for (const base of FOLDER_NAMES) {
      for (const ext of IMAGE_EXT) {
        const n = lower.get(base + ext);
        if (n) {
          try {
            return fs.readFileSync(path.join(dir, n));
          } catch {}
        }
      }
    }
    return null;
  }
}
