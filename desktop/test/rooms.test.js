// A real room over this computer's network: one session hosts, another joins with the PIN,
// adds a song, and the host streams it back from the member.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RoomSession } from '../src/main/rooms/session.js';

function waitFor(get, what, ms = 8000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      const v = get();
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error('Timed out waiting for ' + what));
      setTimeout(tick, 50);
    };
    tick();
  });
}

async function readAll(stream) {
  const parts = [];
  for await (const c of stream) parts.push(c);
  return Buffer.concat(parts);
}

test('host and member share a queue and a song', { timeout: 30000 }, async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'iisai-')), 'song.mp3');
  const bytes = Buffer.from(Array.from({ length: 200000 }, (_, i) => i % 251));
  fs.writeFileSync(file, bytes);

  const host = new RoomSession(() => {}, () => {});
  const guest = new RoomSession(() => {}, () => {});
  t.after(() => {
    guest.shutdown();
    host.shutdown();
  });

  await host.create('Test room', 'Host', false);
  const hostUi = await waitFor(() => host.ui.kind === 'in' && host.ui, 'host room');
  assert.match(hostUi.pin, /^\d{4}$/);
  assert.equal(hostUi.isHost, true);

  // A wrong PIN is turned away.
  const intruder = new RoomSession(() => {}, () => {});
  t.after(() => intruder.shutdown());
  await intruder.join('127.0.0.1', host.host.port, hostUi.pin === '0000' ? '1111' : '0000', 'Nope');
  await waitFor(() => intruder.ui.kind === 'ended' && intruder.ui, 'wrong PIN to be refused');

  await guest.join('127.0.0.1', host.host.port, hostUi.pin, 'Guest');
  await waitFor(() => guest.ui.kind === 'in' && guest.myId, 'guest to be let in');
  await waitFor(() => host.lastState?.members?.length === 2, 'host to see the guest');

  // New members may add songs (but not skip or pause, by default).
  guest.addSongs([{ path: file, mime: 'audio/mpeg', title: 'Shared', artist: 'Guest', album: 'X', dur: 1000 }]);
  const item = await waitFor(() => host.lastState?.queue?.find((q) => q.title === 'Shared'), 'song in host queue');
  await waitFor(() => guest.lastState?.queue?.some((q) => q.token === item.token), 'song in guest queue');

  // The host plays it from the guest's computer, from an offset.
  const src = await host.open(item.token, 1000);
  assert.ok(src, 'host could open the guest song');
  assert.equal(src.size, bytes.length);
  const got = await readAll(src.stream);
  assert.deepEqual(got, bytes.subarray(1000));

  // Leaving takes the guest out of the host's list.
  guest.leave();
  await waitFor(() => host.lastState?.members?.length === 1, 'guest to leave');
});
