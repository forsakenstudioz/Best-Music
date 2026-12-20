// This computer's link to a room hosted somewhere else. Port of the phone app's RoomClient.
import { PROTOCOL_VERSION, mono, normalizeState } from './host.js';

export class RoomClient {
  /**
   * [open]: async () => Link. [listener]: { onWelcome(id), onState(state), onEnded(reason) }.
   * [hostAddress]: the host's Wi-Fi address, or '' for an internet room.
   */
  constructor(hostAddress, name, pin, filePort, listener, open) {
    this.hostAddress = hostAddress;
    this.name = name;
    this.pin = pin;
    this.filePort = filePort;
    this.listener = listener;
    this.open = open;
    this.conn = null;
    this.leaving = false;
    this.samples = [];
    this.offset = 0;
    this.pinger = null;
  }

  /** Our best estimate of the host's clock right now. */
  hostNow() {
    return mono() + this.offset;
  }

  async connect() {
    let c;
    try {
      c = await this.open();
    } catch (e) {
      if (!this.leaving) this.listener.onEnded(e.message || "Couldn't reach the room.");
      return;
    }
    if (this.leaving) {
      c.close('left');
      return;
    }
    this.conn = c;
    let reason = 'Lost connection to the room.';
    c.setReadTimeout(20000);
    c.on('message', (msg) => {
      switch (msg.t) {
        case 'welcome':
          this.listener.onWelcome(String(msg.you || ''));
          break;
        case 'state':
          this.listener.onState(normalizeState(msg));
          break;
        case 'pong':
          this.onPong(Number(msg.c), Number(msg.h));
          break;
        case 'reject':
          reason = msg.reason || 'The room refused to let you in.';
          c.close('reject');
          break;
        case 'kicked':
          reason = 'The host removed you from the room.';
          c.close('kicked');
          break;
        case 'closed':
          reason = 'The host ended the room.';
          c.close('closed');
          break;
      }
    });
    c.on('close', () => {
      clearTimeout(this.pinger);
      if (!this.leaving) this.listener.onEnded(reason);
    });
    c.send({ t: 'hello', v: PROTOCOL_VERSION, name: this.name, pin: this.pin, filePort: this.filePort });
    this.startPinging(c);
  }

  startPinging(c) {
    let sent = 0;
    const tick = () => {
      if (c.closed) return;
      c.send({ t: 'ping', c: mono() });
      sent++;
      // A quick burst first to lock in the clock, then a steady heartbeat.
      this.pinger = setTimeout(tick, sent < 8 ? 150 : 2000);
    };
    tick();
  }

  onPong(sentAt, hostTime) {
    const now = mono();
    const rtt = now - sentAt;
    if (!(rtt >= 0 && rtt <= 8000)) return;
    // Keep the recent samples and trust the one with the shortest round trip.
    this.samples.push({ rtt, offset: hostTime + rtt / 2 - now });
    while (this.samples.length > 12) this.samples.shift();
    this.offset = Math.round(this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset);
  }

  leave() {
    this.leaving = true;
    clearTimeout(this.pinger);
    this.conn?.sendAndClose({ t: 'bye' });
  }

  command(action, pos) {
    const m = { t: 'cmd', a: action };
    if (pos != null) m.pos = Math.round(pos);
    this.send(m);
  }

  add(offers) {
    this.send({ t: 'add', items: offers });
  }

  move(from, to) {
    this.send({ t: 'move', from, to });
  }

  remove(itemId) {
    this.send({ t: 'remove', id: itemId });
  }

  jump(itemId) {
    this.send({ t: 'jump', id: itemId });
  }

  send(o) {
    this.conn?.send(o);
  }
}
