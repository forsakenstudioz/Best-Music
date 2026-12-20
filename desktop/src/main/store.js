// Small JSON files in the app's data folder. Writes are delayed a little and grouped, and go
// through a temporary file so a crash mid-write never leaves a broken file behind.
import fs from 'node:fs';
import path from 'node:path';

export class JsonStore {
  constructor(dir, name, fallback) {
    this.file = path.join(dir, name + '.json');
    this.fallback = fallback;
    this.timer = null;
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      this.data = structuredClone(fallback);
    }
  }

  get() {
    return this.data;
  }

  set(value) {
    this.data = value;
    this.save();
  }

  /** Save soon (several quick changes become one write). */
  save(delayMs = 400) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), delayMs);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const tmp = this.file + '.tmp';
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('Could not save', this.file, e);
    }
  }
}
