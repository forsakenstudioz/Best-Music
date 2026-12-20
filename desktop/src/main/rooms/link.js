// A message link between a member and the host: a Wi-Fi socket (TcpLink) or an internet
// peer-to-peer link (RtcLink, in rtc.js). Messages are JSON objects.
import net from 'node:net';

export class Link {
  constructor() {
    this.closed = false;
    /** The other device's address on the Wi-Fi, or '' over the internet. */
    this.remoteIp = '';
    /** True when opened with the room's secret code, so no PIN is needed. */
    this.trusted = false;
    /** Internet links also carry song data (a FileTunnel). */
    this.tunnel = null;
    this.handlers = { message: [], close: [] };
    this.timeoutMs = 0;
    this.watchdog = null;
  }

  on(ev, fn) {
    this.handlers[ev].push(fn);
    return this;
  }

  /** Close the link when nothing arrives for [ms]. */
  setReadTimeout(ms) {
    this.timeoutMs = ms;
    this.kick();
  }

  kick() {
    clearTimeout(this.watchdog);
    if (this.timeoutMs > 0 && !this.closed) {
      this.watchdog = setTimeout(() => this.close('timeout'), this.timeoutMs);
    }
  }

  emitMessage(m) {
    if (this.closed) return;
    this.kick();
    for (const fn of this.handlers.message) {
      try {
        fn(m);
      } catch (e) {
        console.warn('Room message handler failed', e);
      }
    }
  }

  /** Subclasses call this once when the link has ended. */
  ended(reason) {
    clearTimeout(this.watchdog);
    for (const fn of this.handlers.close) {
      try {
        fn(reason);
      } catch {}
    }
    this.handlers = { message: [], close: [] };
  }
}

/** Newline-delimited JSON over TCP, between devices on the same Wi-Fi. */
export class TcpLink extends Link {
  constructor(socket) {
    super();
    this.socket = socket;
    this.remoteIp = (socket.remoteAddress || '').replace(/^::ffff:/, '');
    socket.setNoDelay(true);
    socket.setEncoding('utf8');
    let partial = '';
    socket.on('data', (d) => {
      partial += d;
      let nl;
      while ((nl = partial.indexOf('\n')) >= 0) {
        const line = partial.slice(0, nl).trim();
        partial = partial.slice(nl + 1);
        if (!line) continue;
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        this.emitMessage(m);
      }
      if (partial.length > 4 * 1024 * 1024) this.close('too big');
    });
    socket.on('error', () => {});
    socket.on('close', () => this.close('closed'));
  }

  send(message) {
    if (this.closed) return;
    try {
      this.socket.write(JSON.stringify(message) + '\n');
    } catch {
      this.close('write failed');
    }
  }

  sendAndClose(message) {
    if (this.closed) return;
    try {
      this.socket.end(JSON.stringify(message) + '\n');
    } catch {}
    setTimeout(() => this.close('done'), 1500);
  }

  close(reason = 'closed') {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.destroy();
    } catch {}
    this.ended(reason);
  }

  /** Connect to a room on the Wi-Fi. Rejects with a message for the user. */
  static connect(address, port) {
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: address, port, timeout: 6000 });
      const fail = () => {
        s.destroy();
        reject(new Error("Couldn't reach the room. Are you on the same Wi-Fi?"));
      };
      s.once('timeout', fail);
      s.once('error', fail);
      s.once('connect', () => {
        s.removeListener('timeout', fail);
        s.removeListener('error', fail);
        s.setTimeout(0);
        resolve(new TcpLink(s));
      });
    });
  }
}
