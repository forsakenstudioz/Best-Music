// Just enough MQTT 3.1.1 (over TLS, QoS 0) to pass a few small messages through a free public
// broker. Rooms only use it to introduce two devices; everything sent is encrypted first.
import tls from 'node:tls';
import dns from 'node:dns/promises';
import crypto from 'node:crypto';

const KEEPALIVE_S = 40;

/** Free public brokers; the same list as the phone app. */
export const BROKERS = [
  { host: 'broker.hivemq.com', port: 8883 },
  { host: 'broker.emqx.io', port: 8883 },
  { host: 'test.mosquitto.org', port: 8886 },
];

function str(s) {
  const b = Buffer.from(s, 'utf8');
  return Buffer.concat([Buffer.from([b.length >> 8, b.length & 0xff]), b]);
}

function packet(type, body) {
  const len = [];
  let n = body.length;
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    len.push(b);
  } while (n > 0);
  return Buffer.concat([Buffer.from([type, ...len]), body]);
}

export class MiniMqtt {
  constructor(broker, onMessage) {
    this.broker = broker;
    this.onMessage = onMessage;
    this.socket = null;
    this.connected = false;
    this.buf = Buffer.alloc(0);
    this.nextPacket = 1;
    this.onLost = null;
    this.pinger = null;
  }

  /** Connect and wait for the broker to accept. Throws on failure. */
  async connect(timeoutMs = 8000) {
    let addrs = [];
    try {
      addrs = await dns.lookup(this.broker.host, { all: true });
    } catch (e) {
      throw new Error(`No address for ${this.broker.host}`);
    }
    // Some brokers publish IPv6 but refuse it: IPv4 first.
    addrs.sort((a, b) => a.family - b.family);
    let last = null;
    for (const a of addrs) {
      try {
        await this.tryConnect(a.address, timeoutMs);
        return;
      } catch (e) {
        last = e;
      }
    }
    throw last || new Error('Broker unreachable');
  }

  tryConnect(address, timeoutMs) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          s.destroy();
        } catch {}
        reject(e);
      };
      const timer = setTimeout(() => fail(new Error('Broker timed out')), timeoutMs);
      const s = tls.connect({ host: address, port: this.broker.port, servername: this.broker.host });
      s.once('error', fail);
      s.once('secureConnect', () => {
        const clientId = 'pulse-' + crypto.randomBytes(8).toString('hex');
        const body = Buffer.concat([
          str('MQTT'),
          Buffer.from([4, 0x02, 0, KEEPALIVE_S]),
          str(clientId),
        ]);
        s.write(packet(0x10, body));
      });
      let acked = false;
      s.on('data', (d) => {
        this.buf = Buffer.concat([this.buf, d]);
        if (!acked) {
          const p = this.take();
          if (!p) return;
          if (p.type !== 0x20 || p.data.length < 2 || p.data[1] !== 0) {
            fail(new Error('Broker refused the connection'));
            return;
          }
          acked = true;
          settled = true;
          clearTimeout(timer);
          s.removeListener('error', fail);
          this.socket = s;
          this.connected = true;
          s.on('error', () => {});
          s.on('close', () => this.lost());
          this.pinger = setInterval(() => this.send(0xc0, Buffer.alloc(0)), (KEEPALIVE_S / 2) * 1000);
          resolve();
        }
        this.drain();
      });
      s.once('close', () => fail(new Error('Broker closed the connection')));
    });
  }

  /** One whole packet from the buffer, or null if more bytes are needed. */
  take() {
    const b = this.buf;
    if (b.length < 2) return null;
    let mult = 1;
    let len = 0;
    let i = 1;
    for (;;) {
      if (i >= b.length) return null;
      const c = b[i++];
      len += (c & 0x7f) * mult;
      if ((c & 0x80) === 0) break;
      mult *= 128;
      if (mult > 128 * 128 * 128) {
        this.close();
        return null;
      }
    }
    if (b.length < i + len) return null;
    const p = { type: b[0], data: b.subarray(i, i + len) };
    this.buf = b.subarray(i + len);
    return p;
  }

  drain() {
    if (!this.connected) return;
    let p;
    while ((p = this.take())) {
      if ((p.type & 0xf0) === 0x30) {
        const topicLen = (p.data[0] << 8) | p.data[1];
        const topic = p.data.subarray(2, 2 + topicLen).toString('utf8');
        let at = 2 + topicLen;
        if ((p.type >> 1) & 3) at += 2;
        try {
          this.onMessage(topic, Buffer.from(p.data.subarray(at)));
        } catch (e) {
          console.warn('Room signal handler failed', e);
        }
      }
    }
  }

  subscribe(topic) {
    const id = this.nextPacket++;
    this.send(0x82, Buffer.concat([Buffer.from([id >> 8, id & 0xff]), str(topic), Buffer.from([0])]));
  }

  publish(topic, payload) {
    this.send(0x30, Buffer.concat([str(topic), payload]));
  }

  send(type, body) {
    if (!this.connected || !this.socket) return;
    try {
      this.socket.write(packet(type, body));
    } catch {}
  }

  lost() {
    const was = this.connected;
    this.close();
    if (was) this.onLost?.();
  }

  close() {
    clearInterval(this.pinger);
    if (!this.socket) {
      this.connected = false;
      return;
    }
    const s = this.socket;
    this.socket = null;
    if (this.connected) {
      this.connected = false;
      try {
        s.end(Buffer.from([0xe0, 0]));
      } catch {}
    }
    setTimeout(() => s.destroy(), 500);
  }
}
