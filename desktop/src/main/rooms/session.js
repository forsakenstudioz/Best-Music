// The one room this computer is in (or hosting). Port of the phone app's RoomSession; the
// renderer plays the room's songs through the local media server, which asks open() here.
import crypto from 'node:crypto';
import { RoomHost, HOST_ID, current, member } from './host.js';
import { RoomClient } from './client.js';
import { RoomFiles } from './files.js';
import { RoomDiscovery, lanAddress } from './discovery.js';
import { TcpLink } from './link.js';
import { RtcHost, joinOnline } from './rtc.js';
import { RoomSignal } from './signal.js';
import { httpOpen } from '../http-util.js';

export class RoomSession {
  /** [emit](ui): what the Rooms screen should show. [emitClock](offsetMs). */
  constructor(emit, emitClock) {
    this.emit = emit;
    this.emitClock = emitClock;
    this.ui = { kind: 'idle' };
    this.files = null;
    this.host = null;
    this.client = null;
    this.rtcHost = null;
    this.onlineBrokers = 0;
    this.remote = false;
    this.remoteLink = null;
    this.lastState = null;
    this.myId = HOST_ID;
    this.discovery = new RoomDiscovery();
    this.clockTimer = null;
  }

  get active() {
    return this.ui.kind === 'in' || this.ui.kind === 'connecting';
  }

  setUi(ui) {
    this.ui = ui;
    this.emit(ui);
  }

  clockOffset() {
    return this.client ? this.client.offset : 0;
  }

  startClock() {
    clearInterval(this.clockTimer);
    this.clockTimer = setInterval(() => this.emitClock(this.clockOffset()), 1000);
  }

  // ---- start / stop ----

  async create(roomName, name, online) {
    if (this.active) return;
    this.myId = HOST_ID;
    this.remote = false;
    this.onlineBrokers = 0;
    this.setUi({ kind: 'connecting', label: roomName });
    const fs = new RoomFiles();
    await fs.start();
    this.files = fs;
    const pin = String(crypto.randomInt(10000)).padStart(4, '0');
    const h = new RoomHost(roomName, name, fs.port, pin, (state) => this.onState(state));
    this.host = h;
    // Songs the host doesn't have itself: fetch them from whoever added them.
    fs.remote = (token, start) => this.relay(h, token, start);
    await h.start();
    this.discovery.announce(roomName, h.port);
    if (online) {
      const rh = new RtcHost(
        RoomSignal.newCode(),
        (token, start) => fs.open(token, start),
        (link) => (this.host === h ? h.attach(link) : link.close('room gone')),
        (n) => {
          this.onlineBrokers = n;
          if (this.host === h && this.lastState) this.onState(this.lastState);
        },
      );
      this.rtcHost = rh;
      rh.start();
    }
    this.startClock();
    this.onState(h.snapshot());
  }

  /** Host: open a song a member added, over their internet link or from their device. */
  async relay(h, token, start) {
    const st = h.snapshot();
    const item = st.queue.find((q) => q.token === token);
    if (!item) return null;
    const owner = member(st, item.owner);
    if (!owner || owner.id === HOST_ID) return null;
    if (owner.filePort === 0) return (await h.tunnelOf(owner.id)?.fetch(token, start)) || null;
    return httpOpen(`http://${bracket(owner.ip)}:${owner.filePort}/s/${token}`, start);
  }

  async join(address, port, pin, name) {
    if (this.active) return;
    this.remote = false;
    const fs = new RoomFiles();
    await fs.start();
    this.startClient(address, address, pin, name, fs, () => TcpLink.connect(address, port));
  }

  async joinOnline(codeText, name) {
    if (this.active) return;
    const code = RoomSignal.parse(codeText);
    if (!code) {
      this.setUi({ kind: 'ended', reason: "That doesn't look like an invite code." });
      return;
    }
    this.remote = true;
    const fs = new RoomFiles();
    await fs.start();
    this.startClient('Finding the room…', '', '', name, fs, async () => {
      const link = await joinOnline(code, (token, start) => fs.openLocal(token, start));
      this.remoteLink = link;
      // Every song we don't have comes from the host, over the link.
      fs.remote = (token, start) => link.tunnel.fetch(token, start);
      return link;
    });
  }

  startClient(label, address, pin, name, fs, open) {
    this.setUi({ kind: 'connecting', label });
    this.files = fs;
    this.myId = '';
    let c = null;
    c = new RoomClient(
      address,
      name,
      pin,
      this.remote ? 0 : fs.port,
      {
        onWelcome: (id) => {
          if (this.client === c) this.myId = id;
        },
        onState: (state) => {
          if (this.client === c) this.onState(state);
        },
        onEnded: (reason) => {
          if (this.client === c) this.end(reason);
        },
      },
      open,
    );
    this.client = c;
    this.startClock();
    c.connect();
  }

  /** Leave the room (or, for the host, end it for everyone). */
  leave() {
    this.client?.leave();
    this.end(null);
  }

  end(reason) {
    clearInterval(this.clockTimer);
    this.rtcHost?.close();
    this.rtcHost = null;
    this.lastState = null;
    this.host?.close();
    this.host = null;
    this.client = null;
    this.remoteLink = null;
    this.discovery.stopAnnouncing();
    this.files?.stop();
    this.files = null;
    this.setUi(reason ? { kind: 'ended', reason } : { kind: 'idle' });
  }

  dismissEnded() {
    if (this.ui.kind === 'ended') this.setUi({ kind: 'idle' });
  }

  onState(state) {
    const h = this.host;
    if (!h && !this.client) return;
    this.lastState = state;
    const addr = h ? lanAddress() : null;
    this.setUi({
      kind: 'in',
      state,
      myId: this.myId,
      isHost: !!h,
      pin: h ? h.pin : null,
      address: h && addr ? `${addr}:${h.port}` : null,
      code: this.rtcHost ? this.rtcHost.code : null,
      link: this.rtcHost ? RoomSignal.link(this.rtcHost.code) : null,
      online: this.onlineBrokers > 0,
      remote: this.remote,
      clockOffset: this.clockOffset(),
    });
  }

  /** The bytes of the room song with [token], wherever it lives. For the local player. */
  async open(token, start) {
    const st = this.lastState;
    const fs = this.files;
    if (!st || !fs) return null;
    if (fs.has(token)) return fs.openLocal(token, start);
    const item = st.queue.find((q) => q.token === token);
    if (!item) return null;
    // Over the internet, everything comes through the host's link.
    if (this.remote) return fs.remote ? fs.remote(token, start) : null;
    if (this.host) return this.relay(this.host, token, start);
    const owner = member(st, item.owner);
    if (!owner) return null;
    const hostIp = this.client?.hostAddress;
    if (!hostIp) return null;
    if (owner.filePort === 0 || owner.id === HOST_ID) {
      // The host has it, or passes on a song from someone on the internet.
      const hostMember = member(st, HOST_ID);
      if (!hostMember) return null;
      return httpOpen(`http://${bracket(hostIp)}:${hostMember.filePort}/s/${token}`, start);
    }
    return httpOpen(`http://${bracket(owner.ip)}:${owner.filePort}/s/${token}`, start);
  }

  // ---- actions (members' requests are checked by the host) ----

  command(action, pos = 0) {
    const h = this.host;
    if (h) {
      if (action === 'play') h.play(HOST_ID);
      else if (action === 'pause') h.pause(HOST_ID);
      else if (action === 'next') h.next(HOST_ID);
      else if (action === 'prev') h.prev(HOST_ID);
      else if (action === 'seek') h.seek(HOST_ID, pos);
    }
    this.client?.command(action, action === 'seek' ? pos : null);
  }

  togglePlay() {
    const st = this.lastState;
    if (st) this.command(st.playing ? 'pause' : 'play');
  }

  /** [songs]: [{ path, mime, title, artist, album, dur }]. */
  addSongs(songs) {
    const fs = this.files;
    if (!fs || !songs.length) return;
    const offers = songs.map((s) => ({
      token: fs.offer(s.path, s.mime),
      title: s.title,
      artist: s.artist,
      album: s.album,
      dur: Math.round(s.dur || 0),
    }));
    this.host?.add(HOST_ID, offers);
    this.client?.add(offers);
  }

  move(from, to) {
    this.host?.move(HOST_ID, from, to);
    this.client?.move(from, to);
  }

  remove(itemId) {
    this.host?.remove(HOST_ID, itemId);
    this.client?.remove(itemId);
  }

  jump(itemId) {
    this.host?.jump(HOST_ID, itemId);
    this.client?.jump(itemId);
  }

  /** The local player finished (or couldn't play) a song. Only the host decides. */
  itemEnded(itemId) {
    this.host?.itemEnded(itemId);
  }

  setPerms(memberId, perms) {
    this.host?.setPerms(memberId, perms);
  }

  kick(memberId) {
    this.host?.kick(memberId);
  }

  searchNearby(onChange) {
    this.discovery.search(onChange);
  }

  stopSearch() {
    this.discovery.stopSearching();
  }

  shutdown() {
    if (this.active) this.leave();
    this.discovery.destroy();
  }

  currentItem() {
    return this.lastState ? current(this.lastState) : null;
  }
}

function bracket(ip) {
  return ip.includes(':') ? `[${ip}]` : ip;
}
