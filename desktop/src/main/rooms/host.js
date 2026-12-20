// Runs a room on this computer: accepts members, owns the one true room state, checks
// permissions and tells everyone about every change. Port of the phone app's RoomHost.
import net from 'node:net';
import { TcpLink } from './link.js';

export const PROTOCOL_VERSION = 1;
export const SERVICE_TYPE = 'pulseroom';
export const DEFAULT_PORT = 47470;
export const HOST_ID = 'host';

export const ALL_PERMS = { play: true, skip: true, add: true, order: true };
export const NEW_PERMS = { play: false, skip: false, add: true, order: false };

/** A monotonic clock in ms. The renderer uses the same formula, so both agree. */
export function mono() {
  return Math.round(performance.timeOrigin + performance.now());
}

export function positionAt(s, hostNow) {
  return s.playing ? s.anchorPos + (hostNow - s.anchorHost) : s.anchorPos;
}

export function current(s) {
  return s.queue[s.index] || null;
}

export function member(s, id) {
  return s.members.find((m) => m.id === id) || null;
}

/** Fill in defaults the same way the phone app reads a state message. */
export function normalizeState(o) {
  const perms = (p) =>
    p ? { play: !!p.play, skip: !!p.skip, add: p.add !== false, order: !!p.order } : { ...NEW_PERMS };
  return {
    roomName: String(o.roomName || ''),
    members: (o.members || []).map((m) => ({
      id: String(m.id),
      name: String(m.name || ''),
      ip: String(m.ip || ''),
      filePort: m.filePort | 0,
      perms: perms(m.perms),
    })),
    queue: (o.queue || []).map((q) => ({
      id: String(q.id),
      owner: String(q.owner),
      token: String(q.token),
      title: String(q.title || ''),
      artist: String(q.artist || ''),
      album: String(q.album || ''),
      dur: Number(q.dur) || 0,
    })),
    index: o.index | 0,
    playing: !!o.playing,
    anchorPos: Number(o.anchorPos) || 0,
    anchorHost: Number(o.anchorHost) || 0,
    version: Number(o.version) || 0,
  };
}

export class RoomHost {
  constructor(roomName, hostName, hostFilePort, pin, onState) {
    this.pin = pin;
    this.onState = onState;
    this.state = {
      roomName,
      members: [{ id: HOST_ID, name: hostName, ip: '', filePort: hostFilePort, perms: { ...ALL_PERMS } }],
      queue: [],
      index: 0,
      playing: false,
      anchorPos: 0,
      anchorHost: 0,
      version: 0,
    };
    this.conns = new Map();
    this.server = null;
    this.port = 0;
    this.nextMember = 1;
    this.nextItem = 1;
    this.ticker = null;
  }

  now() {
    return mono();
  }

  async start() {
    this.server = net.createServer((socket) => this.admit(new TcpLink(socket)));
    this.server.on('error', () => {});
    await new Promise((resolve) => {
      this.server.once('error', () => {
        this.server.listen(0, '0.0.0.0', resolve);
      });
      this.server.listen(DEFAULT_PORT, '0.0.0.0', resolve);
    });
    this.port = this.server.address().port;
    // Safety net for songs whose end the host's own player didn't report.
    this.ticker = setInterval(() => this.checkEnd(), 500);
    this.publish();
  }

  close() {
    for (const c of this.conns.values()) c.sendAndClose({ t: 'closed' });
    this.conns.clear();
    try {
      this.server?.close();
    } catch {}
    clearInterval(this.ticker);
  }

  snapshot() {
    return this.state;
  }

  // ---- members ----

  /** A device reached us over the internet; treat it like any other member. */
  attach(link) {
    this.admit(link);
  }

  tunnelOf(memberId) {
    return this.conns.get(memberId)?.tunnel || null;
  }

  admit(conn) {
    let id = null;
    conn.setReadTimeout(10000);
    conn.on('close', () => {
      if (id) this.dropMember(id);
    });
    conn.on('message', (msg) => {
      if (id == null) {
        if (msg.t !== 'hello') return conn.close('no hello');
        if ((msg.v | 0) !== PROTOCOL_VERSION) {
          return conn.sendAndClose(this.reject('This room needs a newer or older version of Iniya Isai.'));
        }
        if (!conn.trusted && String(msg.pin || '') !== this.pin) {
          return conn.sendAndClose(this.reject('Wrong room PIN.'));
        }
        const name = String(msg.name || '').slice(0, 40).trim() || 'Guest';
        id = `m${this.nextMember++}`;
        this.state = {
          ...this.state,
          members: [
            ...this.state.members,
            { id, name, ip: conn.remoteIp, filePort: msg.filePort | 0, perms: { ...NEW_PERMS } },
          ],
        };
        this.conns.set(id, conn);
        conn.send({ t: 'welcome', you: id });
        this.publish();
        // Members ping every couple of seconds, so a long silence means they're gone.
        conn.setReadTimeout(20000);
        return;
      }
      if (msg.t === 'bye') return conn.close('bye');
      this.handle(id, conn, msg);
    });
  }

  reject(reason) {
    return { t: 'reject', reason };
  }

  handle(id, conn, msg) {
    switch (msg.t) {
      case 'ping':
        conn.send({ t: 'pong', c: msg.c, h: this.now() });
        break;
      case 'cmd':
        switch (msg.a) {
          case 'play': return this.play(id);
          case 'pause': return this.pause(id);
          case 'next': return this.next(id);
          case 'prev': return this.prev(id);
          case 'seek': return this.seek(id, Number(msg.pos) || 0);
        }
        break;
      case 'add':
        this.add(id, (msg.items || []).map((o) => ({
          token: String(o.token),
          title: String(o.title || ''),
          artist: String(o.artist || ''),
          album: String(o.album || ''),
          dur: Number(o.dur) || 0,
        })));
        break;
      case 'move':
        this.move(id, msg.from | 0, msg.to | 0);
        break;
      case 'remove':
        this.remove(id, String(msg.id || ''));
        break;
      case 'jump':
        this.jump(id, String(msg.id || ''));
        break;
    }
  }

  dropMember(id) {
    const c = this.conns.get(id);
    this.conns.delete(id);
    c?.close('dropped');
    this.change((s) => {
      if (!member(s, id)) return null;
      // Their songs can't be streamed any more: drop the ones not played yet.
      const cur = current(s);
      const currentGone = cur?.owner === id;
      const keep = s.queue.filter((item, i) => item.owner !== id || i < s.index);
      const st = { ...s, members: s.members.filter((m) => m.id !== id), queue: keep };
      return currentGone ? this.startAt(st, s.index) : { ...st, index: this.indexOf(st, cur) };
    }, true);
  }

  setPerms(memberId, perms) {
    this.change((s) => {
      if (memberId === HOST_ID) return null;
      return { ...s, members: s.members.map((m) => (m.id === memberId ? { ...m, perms } : m)) };
    });
  }

  kick(memberId) {
    this.conns.get(memberId)?.sendAndClose({ t: 'kicked' });
    this.dropMember(memberId);
  }

  // ---- playback (all permission-checked) ----

  allowed(s, by, check) {
    if (by === HOST_ID) return true;
    const m = member(s, by);
    return !!(m && check(m.perms));
  }

  play(by) {
    this.change((s) => {
      if (!this.allowed(s, by, (p) => p.play) || s.playing || !current(s)) return null;
      return { ...s, playing: true, anchorHost: this.now() + 400 };
    });
  }

  pause(by) {
    this.change((s) => {
      if (!this.allowed(s, by, (p) => p.play) || !s.playing) return null;
      return { ...s, playing: false, anchorPos: Math.max(0, positionAt(s, this.now())), anchorHost: this.now() };
    });
  }

  seek(by, pos) {
    this.change((s) => {
      const cur = current(s);
      if (!cur || !this.allowed(s, by, (p) => p.play)) return null;
      const max = cur.dur > 0 ? cur.dur - 1000 : Number.MAX_SAFE_INTEGER;
      return {
        ...s,
        anchorPos: Math.round(Math.min(Math.max(0, pos), Math.max(0, max))),
        anchorHost: this.now() + (s.playing ? 600 : 0),
      };
    });
  }

  next(by) {
    this.change((s) => {
      if (!this.allowed(s, by, (p) => p.skip) || !current(s)) return null;
      return this.startAt(s, s.index + 1);
    });
  }

  prev(by) {
    this.change((s) => {
      if (!this.allowed(s, by, (p) => p.skip) || !s.queue.length) return null;
      if (current(s) && positionAt(s, this.now()) > 3000) return this.startAt(s, s.index);
      return this.startAt(s, Math.max(0, Math.min(s.index, s.queue.length) - 1));
    });
  }

  jump(by, itemId) {
    this.change((s) => {
      if (!this.allowed(s, by, (p) => p.skip)) return null;
      const i = s.queue.findIndex((q) => q.id === itemId);
      return i < 0 ? null : this.startAt(s, i);
    });
  }

  add(by, offers) {
    this.change((s) => {
      if (!this.allowed(s, by, (p) => p.add) || !offers.length) return null;
      const items = offers.slice(0, 200).map((o) => ({ id: `q${this.nextItem++}`, owner: by, ...o }));
      const idle = s.index >= s.queue.length;
      const st = { ...s, queue: [...s.queue, ...items] };
      // Nothing was playing: start the first new song.
      return idle ? this.startAt(st, s.queue.length) : st;
    });
  }

  move(by, from, to) {
    this.change((s) => {
      if (!this.allowed(s, by, (p) => p.order)) return null;
      const n = s.queue.length;
      if (from < 0 || from >= n || to < 0 || to >= n || from === to) return null;
      const list = s.queue.slice();
      list.splice(to, 0, list.splice(from, 1)[0]);
      const st = { ...s, queue: list };
      return { ...st, index: this.indexOf(st, current(s)) };
    });
  }

  remove(by, itemId) {
    this.change((s) => {
      const i = s.queue.findIndex((q) => q.id === itemId);
      if (i < 0) return null;
      // Anyone may take back their own song; otherwise it needs the "order" permission.
      if (s.queue[i].owner !== by && !this.allowed(s, by, (p) => p.order)) return null;
      const st = { ...s, queue: s.queue.filter((_, j) => j !== i) };
      if (i < s.index) return { ...st, index: s.index - 1 };
      if (i === s.index) return this.startAt(st, s.index);
      return st;
    });
  }

  /** The host's own player finished (or couldn't play) [itemId]. */
  itemEnded(itemId) {
    this.change((s) => (current(s)?.id !== itemId ? null : this.startAt(s, s.index + 1)));
  }

  checkEnd() {
    this.change((s) => {
      const cur = current(s);
      if (!cur || !s.playing || cur.dur <= 0) return null;
      return positionAt(s, this.now()) > cur.dur + 3000 ? this.startAt(s, s.index + 1) : null;
    });
  }

  // ---- helpers ----

  /** Start the song at [i] from the beginning, giving every device ~1.5 s to buffer. */
  startAt(s, i) {
    const idx = Math.min(Math.max(0, i), s.queue.length);
    return { ...s, index: idx, playing: idx < s.queue.length, anchorPos: 0, anchorHost: this.now() + 1500 };
  }

  indexOf(s, item) {
    if (!item) return s.queue.length;
    const i = s.queue.findIndex((q) => q.id === item.id);
    return i >= 0 ? i : Math.min(s.index, s.queue.length);
  }

  change(block, force = false) {
    const next = block(this.state);
    if (next == null) {
      if (force) this.publish();
      return;
    }
    this.state = { ...next, version: this.state.version + 1 };
    this.publish();
  }

  publish() {
    const s = this.state;
    this.onState(s);
    const msg = { t: 'state', ...s };
    for (const c of this.conns.values()) c.send(msg);
  }
}
