// Announces this computer's room on the Wi-Fi, or finds rooms others announced (mDNS, the same
// "_pulseroom._tcp" service the phones use).
import os from 'node:os';
import { Bonjour } from 'bonjour-service';
import { SERVICE_TYPE } from './host.js';

export function localAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (!a.internal && a.family === 'IPv4') out.push(a.address);
  }
  return out;
}

/** The address others on this network can reach us at, best guess. */
export function lanAddress() {
  const addrs = localAddresses();
  const priv = addrs.filter((a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a));
  // Virtual adapters (VirtualBox, WSL, Hyper-V) often use these; prefer real ones.
  const real = priv.filter((a) => !/^(192\.168\.56\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a));
  return real[0] || priv[0] || addrs[0] || null;
}

export class RoomDiscovery {
  constructor() {
    this.bonjour = null;
    this.published = null;
    this.browser = null;
    this.found = new Map();
  }

  ensure() {
    if (!this.bonjour) this.bonjour = new Bonjour({}, (e) => console.warn('mDNS error', e?.message || e));
    return this.bonjour;
  }

  announce(roomName, port) {
    this.stopAnnouncing();
    try {
      this.published = this.ensure().publish({ name: roomName.slice(0, 60), type: SERVICE_TYPE, protocol: 'tcp', port });
      this.published.on?.('error', (e) => console.warn('Room announce failed', e?.message || e));
    } catch (e) {
      console.warn('Room announce failed', e);
    }
  }

  stopAnnouncing() {
    try {
      this.published?.stop?.();
    } catch {}
    this.published = null;
  }

  search(onChange) {
    this.stopSearching();
    this.found.clear();
    onChange([]);
    const mine = new Set(localAddresses());
    const publish = () => onChange([...this.found.values()]);
    try {
      this.browser = this.ensure().find({ type: SERVICE_TYPE, protocol: 'tcp' });
      this.browser.on('up', (svc) => {
        const addrs = (svc.addresses || []).filter((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
        const address = addrs[0] || svc.referer?.address;
        if (!address || mine.has(address)) return;
        this.found.set(svc.name, { name: svc.name, address, port: svc.port });
        publish();
      });
      this.browser.on('down', (svc) => {
        if (this.found.delete(svc.name)) publish();
      });
      // mDNS answers can be missed; ask again a few times.
      let n = 0;
      this.requery = setInterval(() => {
        if (++n > 6) return clearInterval(this.requery);
        try {
          this.browser?.update();
        } catch {}
      }, 2500);
    } catch (e) {
      console.warn('Room search failed', e);
    }
  }

  stopSearching() {
    clearInterval(this.requery);
    try {
      this.browser?.stop();
    } catch {}
    this.browser = null;
  }

  destroy() {
    this.stopAnnouncing();
    this.stopSearching();
    try {
      this.bonjour?.destroy();
    } catch {}
    this.bonjour = null;
  }
}
