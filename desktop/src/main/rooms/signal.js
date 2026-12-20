// Invite codes for internet rooms, and the encryption of everything said through the public
// broker. Must match the phone app's RoomSignal exactly, so phones and computers share rooms.
import crypto from 'node:crypto';

/** No 0/O or 1/I, so codes survive being read out loud. */
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function sha256(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest();
}

export class RoomSignal {
  constructor(code) {
    this.code = code;
    this.key = sha256(`pulse-room-key|${code}`);
    /** Where the host listens for phones that want to join. */
    this.hostTopic = 'pulse-rooms/v1/' + sha256(`pulse-room-topic|${code}`).toString('hex').slice(0, 32) + '/h';
  }

  /** Where a joining device listens for the host's answer. */
  peerTopic(peerId) {
    return this.hostTopic.slice(0, -2) + '/p/' + peerId;
  }

  seal(message) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.from(JSON.stringify({ ...message, ts: Date.now() }), 'utf8');
    return Buffer.concat([iv, c.update(body), c.final(), c.getAuthTag()]);
  }

  /** Null for anything not sealed with this room's code, or too old to trust. */
  open(payload) {
    if (payload.length < 12 + 16) return null;
    try {
      const iv = payload.subarray(0, 12);
      const tag = payload.subarray(payload.length - 16);
      const d = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
      d.setAuthTag(tag);
      const text = Buffer.concat([d.update(payload.subarray(12, payload.length - 16)), d.final()]).toString('utf8');
      const o = JSON.parse(text);
      if (Math.abs(Date.now() - (Number(o.ts) || 0)) > 10 * 60000) return null;
      return o;
    } catch {
      return null;
    }
  }

  /** A fresh code like K7QM-2XRT-9PLC-WD4H (80 random bits). */
  static newCode() {
    const chars = [];
    for (let i = 0; i < 16; i++) chars.push(ALPHABET[crypto.randomInt(ALPHABET.length)]);
    return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
  }

  /** Finds a code in whatever was pasted: the code itself, or a whole invite message. */
  static parse(text) {
    const t = String(text || '').toUpperCase();
    const g = `([${ALPHABET}]{4})`;
    const m =
      new RegExp(`(?<![${ALPHABET}])${g}-${g}-${g}-${g}(?![${ALPHABET}])`).exec(t) ||
      new RegExp(`^\\s*${g}[- ]?${g}[- ]?${g}[- ]?${g}\\s*$`).exec(t);
    return m ? m.slice(1, 5).join('-') : null;
  }

  static link(code) {
    return `pulse://room/${code}`;
  }
}
