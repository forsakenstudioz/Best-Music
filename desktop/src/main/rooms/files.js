// A tiny HTTP server that streams only the songs this computer offered to the room, each under
// an unguessable token, with Range support so others can seek. Same URLs as the phone app:
// http://<ip>:<port>/s/<token>.
import http from 'node:http';
import crypto from 'node:crypto';
import { fileSource, sendSource } from '../http-util.js';

export class RoomFiles {
  constructor() {
    this.entries = new Map();
    this.server = null;
    this.port = 0;
    /** Songs this computer doesn't have itself: (token, start) => source or null. */
    this.remote = null;
  }

  async start() {
    if (this.server) return;
    this.server = http.createServer((req, res) => {
      const m = /^\/s\/([0-9a-f]+)/.exec(req.url || '');
      if (!m || (req.method !== 'GET' && req.method !== 'HEAD')) {
        res.writeHead(404, { 'Content-Length': 0 });
        return res.end();
      }
      sendSource(req, res, (start) => this.open(m[1], start)).catch(() => {
        try {
          res.destroy();
        } catch {}
      });
    });
    this.server.on('error', () => {});
    await new Promise((r) => this.server.listen(0, '0.0.0.0', r));
    this.port = this.server.address().port;
  }

  stop() {
    try {
      this.server?.close();
      this.server?.closeAllConnections?.();
    } catch {}
    this.server = null;
    this.entries.clear();
    this.remote = null;
  }

  /** Make a song available to the room. Returns its token. */
  offer(file, mime) {
    const token = crypto.randomBytes(12).toString('hex');
    this.entries.set(token, { file, mime });
    return token;
  }

  has(token) {
    return this.entries.has(token);
  }

  openLocal(token, start) {
    const e = this.entries.get(token);
    if (!e) return null;
    try {
      return fileSource(e.file, e.mime, start);
    } catch {
      return null;
    }
  }

  /** A song from anywhere in the room: ours first, else [remote]. */
  async open(token, start) {
    return this.openLocal(token, start) || (this.remote ? await this.remote(token, start) : null);
  }
}
