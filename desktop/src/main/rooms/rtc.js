// Internet rooms: a direct device-to-device link (WebRTC data channels "room" and "files"),
// found through public MQTT brokers with messages sealed by the invite code. Works with the
// phone app's RtcRoom on the other end.
import crypto from 'node:crypto';
import nodeDataChannel from 'node-datachannel';
import { Link } from './link.js';
import { FileTunnel } from './tunnel.js';
import { MiniMqtt, BROKERS } from './mqtt.js';
import { RoomSignal } from './signal.js';

const { PeerConnection } = nodeDataChannel;

const ICE = ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'];
const PIECE = 15 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class JoinError extends Error {}

export class RtcLink extends Link {
  constructor(source) {
    super();
    this.trusted = true;
    this.remoteIp = '';
    this.pc = new PeerConnection('room-' + crypto.randomBytes(3).toString('hex'), { iceServers: ICE });
    this.room = null;
    this.files = null;
    this.partial = [];
    this.readyResolve = null;
    this.readyPromise = new Promise((r) => (this.readyResolve = r));
    this.tunnel = new FileTunnel(
      {
        open: () => !this.closed && !!this.files && this.files.isOpen(),
        sendText: (t) => this.sendOn(this.files, t, false),
        sendBinary: (b) => this.sendOn(this.files, b, true),
        buffered: () => (this.files ? this.files.bufferedAmount() : 0),
      },
      source,
    );
    this.pc.onDataChannel((dc) => this.attach(dc));
    this.pc.onStateChange((state) => {
      if (state === 'failed' || state === 'closed') this.close(state);
      else if (state === 'disconnected') {
        // Often recovers by itself (e.g. switching networks).
        setTimeout(() => {
          if (!this.closed && this.pc.state() === 'disconnected') this.close('disconnected');
        }, 12000);
      }
    });
  }

  attach(dc) {
    const label = dc.getLabel();
    if (label === 'room') this.room = dc;
    else if (label === 'files') this.files = dc;
    else return;
    const check = () => {
      if (this.room?.isOpen() && this.files?.isOpen()) this.readyResolve(true);
    };
    dc.onOpen(check);
    dc.onClosed(() => this.close('channel closed'));
    dc.onMessage((msg) => {
      if (dc === this.files) {
        if (typeof msg === 'string') this.tunnel.onText(msg);
        else this.tunnel.onBinary(Buffer.from(msg));
      } else if (dc === this.room) {
        this.onRoomPiece(typeof msg === 'string' ? Buffer.from(msg, 'utf8') : Buffer.from(msg));
      }
    });
    check();
  }

  // Room messages go in pieces: first byte 1 = more to come, 0 = last piece.
  onRoomPiece(bytes) {
    if (!bytes.length) return;
    this.partial.push(bytes.subarray(1));
    if (bytes[0] === 0) {
      const text = Buffer.concat(this.partial).toString('utf8');
      this.partial = [];
      try {
        this.emitMessage(JSON.parse(text));
      } catch {}
    }
  }

  sendOn(dc, data, binary) {
    if (!dc || this.closed || !dc.isOpen()) return false;
    try {
      return binary ? dc.sendMessageBinary(data) !== false : dc.sendMessage(data) !== false;
    } catch {
      return false;
    }
  }

  send(message) {
    if (!this.room) return;
    const bytes = Buffer.from(JSON.stringify(message), 'utf8');
    let at = 0;
    do {
      const n = Math.min(PIECE, bytes.length - at);
      const piece = Buffer.allocUnsafe(n + 1);
      piece[0] = at + n < bytes.length ? 1 : 0;
      bytes.copy(piece, 1, at, at + n);
      if (!this.sendOn(this.room, piece, true)) return;
      at += n;
    } while (at < bytes.length);
  }

  sendAndClose(message) {
    this.send(message);
    (async () => {
      const until = Date.now() + 1500;
      while (this.room && this.room.bufferedAmount() > 0 && Date.now() < until) await sleep(20);
      this.close('done');
    })();
  }

  close(reason = 'closed') {
    if (this.closed) return;
    this.closed = true;
    this.readyResolve(false);
    this.tunnel.close();
    setTimeout(() => {
      try {
        this.room?.close();
        this.files?.close();
        this.pc.close();
      } catch {}
    }, 50);
    this.ended(reason);
  }

  /** Wait (up to [ms]) for both channels to open. */
  async awaitReady(ms) {
    const ok = await Promise.race([this.readyPromise, sleep(ms).then(() => false)]);
    return ok && !this.closed;
  }

  /** This side's description, once all its addresses are found (so it's sent in one go). */
  async localDescription() {
    const until = Date.now() + 6000;
    while (this.pc.gatheringState() !== 'complete' && Date.now() < until) await sleep(50);
    const d = this.pc.localDescription();
    if (!d || !d.sdp) throw new JoinError("Couldn't set up the connection.");
    return d.sdp;
  }

  /** Joining side: make the channels and the offer. */
  static async offer(source) {
    const link = new RtcLink(source);
    link.attach(link.pc.createDataChannel('room', { ordered: true }));
    link.attach(link.pc.createDataChannel('files', { ordered: true }));
    return [link, await link.localDescription()];
  }

  accept(answer) {
    try {
      this.pc.setRemoteDescription(answer, 'answer');
    } catch (e) {
      throw new JoinError("Couldn't set up the connection.");
    }
  }

  /** Host side: answer a joining device's offer. */
  static async answer(offer, source) {
    const link = new RtcLink(source);
    try {
      link.pc.setRemoteDescription(offer, 'offer');
      return [link, await link.localDescription()];
    } catch (e) {
      link.close();
      throw e;
    }
  }
}

/**
 * The host's side of internet rooms: listens on the brokers for devices that know the room code
 * and answers them with a direct link.
 */
export class RtcHost {
  constructor(code, source, onLink, onStatus) {
    this.code = code;
    this.signal = new RoomSignal(code);
    this.source = source;
    this.onLink = onLink;
    this.onStatus = onStatus;
    this.brokers = new Set();
    this.seen = new Set();
    this.running = false;
  }

  start() {
    this.running = true;
    this.stopped = new Promise((r) => (this.stopResolve = r));
    for (const b of BROKERS) this.keepListening(b);
  }

  async keepListening(b) {
    let wait = 5000;
    while (this.running) {
      let lostResolve;
      const lost = new Promise((r) => (lostResolve = r));
      const mqtt = new MiniMqtt(b, (_topic, payload) => this.onSignal(mqtt, payload));
      mqtt.onLost = () => lostResolve();
      try {
        await mqtt.connect(15000);
        mqtt.subscribe(this.signal.hostTopic);
        this.brokers.add(mqtt);
        this.onStatus(this.brokers.size);
        wait = 5000;
        await Promise.race([lost, this.stopped]);
      } catch (e) {
        // broker unavailable; try again later
      }
      this.brokers.delete(mqtt);
      mqtt.close();
      if (!this.running) break;
      this.onStatus(this.brokers.size);
      await Promise.race([sleep(wait), this.stopped]);
      wait = Math.min(wait * 2, 120000);
    }
  }

  async onSignal(via, payload) {
    const m = this.signal.open(payload);
    if (!m || m.t !== 'offer') return;
    const from = String(m.from || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
    // A joining device may ask on more than one broker; answer once.
    if (!from || this.seen.has(from)) return;
    this.seen.add(from);
    try {
      const [link, answer] = await RtcLink.answer(String(m.sdp || ''), this.source);
      via.publish(this.signal.peerTopic(from), this.signal.seal({ t: 'answer', sdp: answer }));
      if (await link.awaitReady(30000)) this.onLink(link);
      else link.close('never connected');
    } catch (e) {
      console.warn("Couldn't answer a joining device", e);
    }
  }

  close() {
    this.running = false;
    for (const b of this.brokers) b.close();
    this.brokers.clear();
    // Wake listeners waiting on a healthy broker.
    this.stopResolve?.();
  }
}

/** The joining side of internet rooms. Resolves to an open RtcLink; throws JoinError. */
export async function joinOnline(code, source) {
  const signal = new RoomSignal(code);
  const peerId = crypto.randomBytes(8).toString('hex');
  const [link, offer] = await RtcLink.offer(source);
  const sealed = signal.seal({ t: 'offer', from: peerId, sdp: offer });
  const used = [];
  let finished = false;
  let reached = 0;
  let answerResolve;
  const answerP = new Promise((r) => (answerResolve = r));
  try {
    // Ask on every broker at once: the host may be listening on only some of them.
    const tries = BROKERS.map(async (b) => {
      const mqtt = new MiniMqtt(b, (_t, payload) => {
        const m = signal.open(payload);
        if (m && m.t === 'answer') answerResolve(String(m.sdp || ''));
      });
      try {
        await mqtt.connect(15000);
        used.push(mqtt);
        if (finished) return mqtt.close();
        reached++;
        mqtt.subscribe(signal.peerTopic(peerId));
        await sleep(300); // let the subscription land before the host can answer
        mqtt.publish(signal.hostTopic, sealed);
      } catch {
        mqtt.close();
      }
    });
    let answer = await Promise.race([answerP, sleep(25000).then(() => null)]);
    if (!answer) {
      await Promise.race([Promise.all(tries), sleep(5000)]);
      answer = await Promise.race([answerP, sleep(5000).then(() => null)]);
    }
    if (!answer && reached === 0) {
      throw new JoinError("Couldn't reach the internet. Check your connection and try again.");
    }
    if (!answer) {
      throw new JoinError("Couldn't find that room. Check the code, and that the host still has the room open.");
    }
    link.accept(answer);
    if (!(await link.awaitReady(25000))) {
      throw new JoinError(
        "Found the room, but couldn't connect to the host directly. Some networks block direct connections: try another network.",
      );
    }
    return link;
  } catch (e) {
    link.close('join failed');
    throw e;
  } finally {
    finished = true;
    used.forEach((m) => m.close());
  }
}
