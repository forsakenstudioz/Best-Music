// Streams songs both ways over one internet link (a WebRTC data channel), for devices that can't
// reach each other's file server directly. Same messages as the phone app's FileTunnel:
// text JSON get {id, token, start}, ack {id, n}, cancel {id}, head {id, size, mime}, err {id},
// end {id}; binary frames are a 4-byte big-endian id followed by song bytes. The asker grants
// credit as it reads, so a paused player never makes the other side push a whole song.
import { Readable } from 'node:stream';

const CHUNK = 16 * 1024;
const WINDOW = 1024 * 1024;
const ACK_EVERY = 256 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class FileTunnel {
  /**
   * [pipe]: { open(), sendText(str), sendBinary(buf), buffered() }.
   * [source](token, start): async -> { size, mime, stream } or null; songs we can give.
   */
  constructor(pipe, source) {
    this.pipe = pipe;
    this.source = source;
    this.nextId = 1;
    this.pending = new Map();
    this.serving = new Map();
    this.closed = false;
  }

  // ---- asking for songs ----

  /** Ask the other side for [token] from byte [start]. */
  fetch(token, start) {
    if (this.closed || !this.pipe.open()) return Promise.resolve(null);
    const id = this.nextId++;
    const p = { size: -1, mime: '', failed: false, chunks: [], ended: false, stream: null, head: null };
    this.pending.set(id, p);
    const head = new Promise((resolve) => (p.head = resolve));
    this.send({ t: 'get', id, token, start });
    const timer = sleep(20000).then(() => 'timeout');
    return Promise.race([head, timer]).then((r) => {
      if (r === 'timeout' || p.failed || p.size < 0) {
        this.pending.delete(id);
        this.send({ t: 'cancel', id });
        return null;
      }
      return { size: p.size, mime: p.mime, stream: this.chunkStream(id, p) };
    });
  }

  chunkStream(id, p) {
    let consumed = 0;
    let acked = 0;
    const tunnel = this;
    const s = new Readable({
      highWaterMark: 0,
      read() {
        tunnel.feed(id, p);
      },
      destroy(err, cb) {
        if (tunnel.pending.delete(id) && !p.ended) tunnel.send({ t: 'cancel', id });
        cb(err);
      },
    });
    p.stream = s;
    p.wants = false;
    p.count = (n) => {
      consumed += n;
      if (consumed - acked >= ACK_EVERY) {
        acked = consumed;
        tunnel.send({ t: 'ack', id, n: consumed });
      }
    };
    return s;
  }

  /** Hand the reader the next chunk, if it wants one and one is there. */
  feed(id, p) {
    p.wants = true;
    while (p.wants && p.stream) {
      if (p.chunks.length) {
        const c = p.chunks.shift();
        p.count(c.length);
        p.wants = p.stream.push(c);
      } else if (p.ended) {
        this.pending.delete(id);
        if (p.failed) p.stream.destroy(new Error('Song stream ended early'));
        else p.stream.push(null);
        p.wants = false;
        p.stream = null;
      } else {
        return;
      }
    }
  }

  // ---- serving songs ----

  async serve(id, token, start) {
    const s = { cancelled: false, acked: 0 };
    this.serving.set(id, s);
    let src = null;
    try {
      src = await this.source(token, start);
      if (!src) {
        this.send({ t: 'err', id });
        return;
      }
      this.send({ t: 'head', id, size: src.size, mime: src.mime });
      let sent = 0;
      const header = (len) => {
        const b = Buffer.allocUnsafe(4 + len);
        b.writeInt32BE(id, 0);
        return b;
      };
      for await (const chunk of src.stream) {
        let at = 0;
        while (at < chunk.length) {
          // Wait for credit, and for the channel to drain a little.
          while (!s.cancelled && !this.closed && (sent - s.acked > WINDOW || this.pipe.buffered() > WINDOW)) {
            await sleep(10);
          }
          if (s.cancelled || this.closed) return;
          const n = Math.min(CHUNK - 4, chunk.length - at);
          const frame = header(n);
          chunk.copy(frame, 4, at, at + n);
          if (!this.pipe.sendBinary(frame)) return;
          at += n;
          sent += n;
        }
      }
      this.send({ t: 'end', id });
    } catch (e) {
      this.send({ t: 'err', id });
    } finally {
      src?.stream?.destroy?.();
      this.serving.delete(id);
    }
  }

  // ---- incoming ----

  onText(text) {
    let m;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    const id = m.id | 0;
    switch (m.t) {
      case 'get':
        this.serve(id, String(m.token || ''), Number(m.start) || 0);
        break;
      case 'ack': {
        const s = this.serving.get(id);
        if (s) s.acked = Math.max(s.acked, Number(m.n) || 0);
        break;
      }
      case 'cancel': {
        const s = this.serving.get(id);
        if (s) s.cancelled = true;
        break;
      }
      case 'head': {
        const p = this.pending.get(id);
        if (p) {
          p.size = m.size == null ? -1 : Number(m.size);
          p.mime = m.mime || 'application/octet-stream';
          p.head?.();
        }
        break;
      }
      case 'err': {
        const p = this.pending.get(id);
        if (p) {
          p.failed = true;
          p.ended = true;
          p.head?.();
          if (p.stream) this.feed(id, p);
        }
        break;
      }
      case 'end': {
        const p = this.pending.get(id);
        if (p) {
          p.ended = true;
          if (p.stream) this.feed(id, p);
        }
        break;
      }
    }
  }

  onBinary(data) {
    if (data.length < 4) return;
    const id = data.readInt32BE(0);
    const p = this.pending.get(id);
    if (!p) return;
    p.chunks.push(Buffer.from(data.subarray(4)));
    if (p.stream && p.wants) this.feed(id, p);
  }

  close() {
    this.closed = true;
    for (const [id, p] of this.pending) {
      p.failed = true;
      p.ended = true;
      p.head?.();
      if (p.stream) this.feed(id, p);
    }
    this.pending.clear();
    for (const s of this.serving.values()) s.cancelled = true;
  }

  send(o) {
    if (!this.closed && this.pipe.open()) this.pipe.sendText(JSON.stringify(o));
  }
}
