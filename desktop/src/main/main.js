// Iniya Isai for Windows and Linux: the main process. Owns the window, the music library, the
// local media server the player streams from, saved data, and Rooms.
import { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Menu } from 'electron';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { JsonStore } from './store.js';
import { Library, MIME } from './library.js';
import { Covers } from './covers.js';
import { fileSource, sendSource } from './http-util.js';
import { RoomSession } from './rooms/session.js';
import { RoomSignal } from './rooms/signal.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.join(here, '..', 'renderer');
const SHARED = path.join(here, '..', 'shared');
const ICON = path.join(here, '..', '..', 'build', 'icon.png');

// One window only; a second start (e.g. clicking a pulse:// invite link) goes to the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.setName('Iniya Isai');
// Testing: keep a separate data folder (settings, library, playlists).
if (process.env.IISAI_DATA) app.setPath('userData', process.env.IISAI_DATA);
if (process.platform === 'win32') app.setAppUserModelId('dev.bestmusic.iniyaisai');

const DEFAULT_SETTINGS = {
  folders: [],
  withHidden: false,
  separators: [],
  theme: 'auto',
  accent: '#8b5cf6',
  blackMode: false,
  roundCovers: true,
  smartShuffle: true,
  keepShuffle: true,
  playFrom: 'all',
  rewindPrev: true,
  pauseOnRepeat: false,
  replayGain: 'track',
  preamp: 0,
  volume: 0.8,
  visualizer: 'bars',
  vizMode: 'replace',
  vizSensitivity: 1,
  gapless: true,
  roomName: '',
  myName: '',
  sort: {},
  tabs: ['songs', 'albums', 'artists', 'genres', 'playlists'],
};

let win = null;
let dataDir;
let settings;
let stores;
let library;
let covers;
let rooms;
let server;
let base = '';
const secret = crypto.randomBytes(16).toString('hex');
let pendingInvite = null;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function inviteFrom(argv) {
  const arg = (argv || []).find((a) => /^pulse:\/\//i.test(a));
  return arg ? RoomSignal.parse(arg) : null;
}

// ---- local media server (127.0.0.1 only; files need the secret in the URL) ----

function startServer() {
  return new Promise((resolve) => {
    server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://x');
        const p = decodeURIComponent(url.pathname);
        if (p.startsWith('/app/') || p.startsWith('/shared/')) return serveStatic(p, res);
        const prefix = `/k/${secret}/`;
        if (!p.startsWith(prefix)) {
          res.writeHead(404);
          return res.end();
        }
        const [kind, id] = p.slice(prefix.length).split('/');
        if (kind === 'f') {
          const s = library.get(id);
          if (!s) {
            res.writeHead(404);
            return res.end();
          }
          const mime = MIME[path.extname(s.path).toLowerCase()] || 'application/octet-stream';
          return sendSource(req, res, (start) => fileSource(s.path, mime, start));
        }
        if (kind === 'cover') {
          const s = library.get(id);
          const size = Math.min(1600, Math.max(64, parseInt(url.searchParams.get('s') || '300', 10)));
          const file = s ? await covers.get(s.path, size) : null;
          if (!file) {
            res.writeHead(404, { 'Cache-Control': 'max-age=60' });
            return res.end();
          }
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400' });
          return fs.createReadStream(file).pipe(res);
        }
        if (kind === 'room') {
          return sendSource(req, res, (start) => rooms.open(id, start));
        }
        res.writeHead(404);
        res.end();
      } catch (e) {
        console.error('Media server error', e);
        try {
          res.writeHead(500);
          res.end();
        } catch {}
      }
    });
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

function serveStatic(p, res) {
  const root = p.startsWith('/app/') ? RENDERER : SHARED;
  const rel = p.replace(/^\/(app|shared)\//, '');
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, {
    'Content-Type': STATIC_TYPES[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
}

// ---- window ----

function createWindow() {
  const state = stores.window.get();
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: state.width || 1280,
    height: state.height || 820,
    x: state.x,
    y: state.y,
    minWidth: 860,
    minHeight: 560,
    title: 'Iniya Isai',
    icon: fs.existsSync(ICON) ? ICON : undefined,
    backgroundColor: dark ? '#111015' : '#f7f6fb',
    show: false,
    ...(process.platform === 'win32'
      ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#ffffff' : '#222222', height: 40 } }
      : {}),
    webPreferences: {
      preload: path.join(here, '..', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  if (state.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.loadURL(`${base}/app/index.html`);
  // Links open in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(base)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  const saveBounds = () => {
    if (!win || win.isDestroyed()) return;
    const maximized = win.isMaximized();
    stores.window.set(maximized ? { ...stores.window.get(), maximized } : { ...win.getNormalBounds(), maximized });
  };
  win.on('resize', saveBounds);
  win.on('move', saveBounds);
  win.on('closed', () => (win = null));
  // Page errors go to the terminal, to help when running from source.
  win.webContents.on('console-message', (e) => {
    const { level, message, sourceId, lineNumber } = e;
    if (level === 'warning' || level === 'error' || level >= 2) console.log(`[page ${level}] ${message} (${sourceId}:${lineNumber})`);
  });
  if (process.env.IISAI_SCRIPT) runTestScript(process.env.IISAI_SCRIPT);
}

/**
 * For testing from source only: runs a list of steps against the page and saves screenshots.
 * IISAI_SCRIPT is a JSON file: [{ "wait": ms } | { "js": "code" } | { "shot": "file.png" }].
 */
async function runTestScript(file) {
  const steps = JSON.parse(fs.readFileSync(file, 'utf8'));
  await new Promise((r) => win.webContents.once('did-finish-load', r));
  for (const step of steps) {
    try {
      if (step.wait) await new Promise((r) => setTimeout(r, step.wait));
      if (step.js) console.log('[test js]', JSON.stringify(await win.webContents.executeJavaScript(step.js, true)));
      if (step.shot) {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(step.shot, img.toPNG());
        console.log('[test shot]', step.shot);
      }
    } catch (e) {
      console.log('[test error]', e.message);
    }
  }
  app.quit();
}

// ---- IPC ----

function scanNow() {
  const s = settings.get();
  library.scan(s.folders, { withHidden: s.withHidden });
  library.watch(s.folders, { withHidden: s.withHidden });
}

function setupIpc() {
  ipcMain.handle('app:info', () => ({
    base: `${base}/k/${secret}`,
    version: app.getVersion(),
    platform: process.platform,
    user: os.userInfo().username,
    host: os.hostname(),
    invite: pendingInvite,
  }));

  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:set', (_e, patch) => {
    const before = settings.get();
    const next = { ...before, ...patch };
    settings.set(next);
    if ('folders' in patch || 'withHidden' in patch) scanNow();
    if ('theme' in patch) nativeTheme.themeSource = next.theme === 'auto' ? 'system' : next.theme;
    return next;
  });

  ipcMain.handle('theme:dark', () => nativeTheme.shouldUseDarkColors);
  ipcMain.handle('window:overlay', (_e, { color, symbolColor }) => {
    if (process.platform === 'win32' && win) {
      try {
        win.setTitleBarOverlay({ color, symbolColor, height: 40 });
      } catch {}
    }
  });

  ipcMain.handle('folders:pick', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Choose a music folder',
      properties: ['openDirectory', 'multiSelections'],
    });
    return r.canceled ? [] : r.filePaths;
  });

  ipcMain.handle('library:get', () => library.songs());
  ipcMain.handle('library:scan', () => scanNow());

  ipcMain.handle('data:get', (_e, name) => stores[name]?.get());
  ipcMain.handle('data:set', (_e, name, value) => {
    if (!stores[name] || name === 'window') return;
    stores[name].set(value);
  });

  ipcMain.handle('shell:show', (_e, id) => {
    const s = library.get(id);
    if (s) shell.showItemInFolder(s.path);
  });
  ipcMain.handle('shell:open', (_e, url) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
  });

  ipcMain.handle('playlist:export', async (_e, name, ids) => {
    const r = await dialog.showSaveDialog(win, {
      title: 'Export playlist',
      defaultPath: `${name.replace(/[\\/:*?"<>|]/g, '_')}.m3u8`,
      filters: [{ name: 'Playlist', extensions: ['m3u8', 'm3u'] }],
    });
    if (r.canceled || !r.filePath) return false;
    const lines = ['#EXTM3U'];
    for (const id of ids) {
      const s = library.get(id);
      if (!s) continue;
      lines.push(`#EXTINF:${Math.round((s.duration || 0) / 1000)},${(s.artist || []).join(', ')} - ${s.title}`);
      lines.push(s.path);
    }
    fs.writeFileSync(r.filePath, lines.join('\n') + '\n', 'utf8');
    return true;
  });

  ipcMain.handle('playlist:import', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Import playlist',
      properties: ['openFile'],
      filters: [{ name: 'Playlist', extensions: ['m3u8', 'm3u'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    const dir = path.dirname(file);
    const byPath = new Map(library.songs().map((s) => [path.resolve(s.path).toLowerCase(), s.id]));
    const byName = new Map(library.songs().map((s) => [path.basename(s.path).toLowerCase(), s.id]));
    const ids = [];
    for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const full = path.resolve(dir, line).toLowerCase();
      const id = byPath.get(full) || byName.get(path.basename(line).toLowerCase());
      if (id) ids.push(id);
    }
    return { name: path.basename(file, path.extname(file)), ids };
  });

  // ---- rooms ----
  ipcMain.handle('room:ui', () => rooms.ui);
  ipcMain.handle('room:create', (_e, { roomName, name, online }) => rooms.create(roomName, name, online));
  ipcMain.handle('room:join', (_e, { address, port, pin, name }) => rooms.join(address, port, pin, name));
  ipcMain.handle('room:joinOnline', (_e, { code, name }) => rooms.joinOnline(code, name));
  ipcMain.handle('room:leave', () => rooms.leave());
  ipcMain.handle('room:dismiss', () => rooms.dismissEnded());
  ipcMain.handle('room:cmd', (_e, action, pos) =>
    action === 'toggle' ? rooms.togglePlay() : rooms.command(action, pos),
  );
  ipcMain.handle('room:add', (_e, items) => {
    rooms.addSongs(
      items
        .map((it) => {
          const s = library.get(it.id);
          if (!s) return null;
          return {
            path: s.path,
            mime: MIME[path.extname(s.path).toLowerCase()] || 'application/octet-stream',
            title: it.title,
            artist: it.artist,
            album: it.album,
            dur: it.dur,
          };
        })
        .filter(Boolean),
    );
  });
  ipcMain.handle('room:move', (_e, from, to) => rooms.move(from, to));
  ipcMain.handle('room:remove', (_e, id) => rooms.remove(id));
  ipcMain.handle('room:jump', (_e, id) => rooms.jump(id));
  ipcMain.handle('room:perms', (_e, id, perms) => rooms.setPerms(id, perms));
  ipcMain.handle('room:kick', (_e, id) => rooms.kick(id));
  ipcMain.handle('room:itemEnded', (_e, id) => rooms.itemEnded(id));
  ipcMain.handle('room:search', (_e, on) => {
    if (on) rooms.searchNearby((list) => send('room:nearby', list));
    else rooms.stopSearch();
  });
  ipcMain.handle('room:parseCode', (_e, text) => RoomSignal.parse(text));
}

// ---- start ----

app.on('second-instance', (_e, argv) => {
  const code = inviteFrom(argv);
  if (code) send('room:invite', code);
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.on('open-url', (e, url) => {
  e.preventDefault();
  const code = RoomSignal.parse(url);
  if (code) send('room:invite', code);
});

app.whenReady().then(async () => {
  dataDir = app.getPath('userData');
  settings = new JsonStore(dataDir, 'settings', DEFAULT_SETTINGS);
  settings.data = { ...DEFAULT_SETTINGS, ...settings.get() };
  stores = {
    playlists: new JsonStore(dataDir, 'playlists', []),
    stats: new JsonStore(dataDir, 'smart-shuffle', { songs: {}, transitions: {} }),
    playback: new JsonStore(dataDir, 'playback', {}),
    saved: new JsonStore(dataDir, 'saved-songs', []),
    window: new JsonStore(dataDir, 'window', {}),
  };
  nativeTheme.themeSource = settings.get().theme === 'auto' ? 'system' : settings.get().theme;
  covers = new Covers(dataDir);
  library = new Library(
    dataDir,
    () => send('library:changed'),
    (p) => send('library:progress', p),
  );
  rooms = new RoomSession(
    (ui) => send('room:ui', ui),
    (offset) => send('room:clock', offset),
  );
  pendingInvite = inviteFrom(process.argv);
  if (!app.isDefaultProtocolClient('pulse')) {
    try {
      if (process.defaultApp && process.argv.length >= 2) {
        app.setAsDefaultProtocolClient('pulse', process.execPath, [path.resolve(process.argv[1])]);
      } else {
        app.setAsDefaultProtocolClient('pulse');
      }
    } catch {}
  }
  Menu.setApplicationMenu(null);
  await startServer();
  setupIpc();
  createWindow();
  nativeTheme.on('updated', () => send('theme:changed', nativeTheme.shouldUseDarkColors));
  if (settings.get().folders.length) scanNow();
});

app.on('before-quit', () => {
  try {
    rooms?.shutdown();
  } catch {}
  settings?.flush();
  for (const s of Object.values(stores || {})) s.flush();
});

app.on('window-all-closed', () => app.quit());
