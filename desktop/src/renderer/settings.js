// The Settings screen.
import { el, icon, iconButton, confirm } from './ui.js';
import { VIZ_STYLES } from './visualizer.js';

const api = window.api;
const ACCENTS = ['#8b5cf6', '#6366f1', '#0ea5e9', '#14b8a6', '#10b981', '#84cc16', '#f59e0b', '#f97316', '#ef4444', '#ec4899', '#d946ef'];

export function renderSettings(app, view) {
  const s = app.settings;
  const rerender = () => app.views.render(app.route, true);

  const toggle = (key, label, desc, after) => {
    const sw = el('button.switch' + (s[key] ? '.on' : ''), { role: 'switch', 'aria-checked': String(!!s[key]) });
    sw.addEventListener('click', async () => {
      await app.saveSetting({ [key]: !s[key] });
      sw.classList.toggle('on', !!s[key]);
      after?.();
    });
    return row(label, desc, sw);
  };
  const choice = (key, label, desc, options, after) => {
    const sel = el('select.select', ...Object.entries(options).map(([v, t]) => el('option', { value: v, selected: String(s[key]) === v }, t)));
    sel.addEventListener('change', async () => {
      const v = sel.value;
      await app.saveSetting({ [key]: isNaN(Number(v)) || v === '' ? v : Number(v) });
      after?.();
    });
    return row(label, desc, sel);
  };
  const row = (label, desc, control) =>
    el('div.set-row', el('div.set-text', el('div.set-label', label), desc ? el('div.set-desc', desc) : null), control);
  const group = (title, ...rows) => el('div.set-group', el('h3', title), ...rows);

  view.append(app.views.header('Settings', null));
  const box = el('div.settings');
  view.append(box);

  // Music folders.
  const folders = el('div.set-group', el('h3', 'Music folders'));
  folders.append(el('div.set-row', el('div.set-text', el('div.set-desc', `${app.lib.songs.length.toLocaleString()} songs in your library. New and changed files are found by themselves while the app is open.`))));
  for (const f of s.folders || []) {
    folders.append(el('div.folder-row', icon('folder', 20), el('div.path', f), iconButton('close', 'Remove this folder', () => app.removeFolder(f))));
  }
  folders.append(
    el('div.set-row',
      el('button.btn.primary', { on: { click: () => app.addFolders() } }, icon('add'), 'Add folder'),
      el('button.btn', { on: { click: () => { api.invoke('library:scan'); app.toast('Looking for changes…'); } } }, icon('refresh'), 'Rescan now'),
    ),
  );
  box.append(folders);

  // Look.
  const swatches = el('div.swatches');
  for (const c of ACCENTS) {
    swatches.append(
      el('button.swatch' + (s.accent === c ? '.on' : ''), {
        style: { background: c },
        title: c,
        on: { click: async () => { await app.saveSetting({ accent: c }); rerender(); } },
      }),
    );
  }
  box.append(
    group('Look',
      choice('theme', 'Theme', null, { auto: 'Same as the system', light: 'Light', dark: 'Dark' }),
      row('Colour', null, swatches),
      toggle('blackMode', 'Black dark theme', 'Pure black backgrounds in the dark theme.'),
      toggle('roundCovers', 'Rounded covers', null),
    ),
  );

  // Playback.
  const learned = app.stats.size;
  box.append(
    group('Playback',
      toggle('smartShuffle', 'Smart shuffle', 'Shuffle picks songs that fit the last one and that you tend to enjoy, and adapts when you skip. Everything it learns stays on this computer.'),
      row('What Smart shuffle has learned', `${learned.toLocaleString()} songs so far.`,
        el('button.btn.small', { disabled: !learned, on: { click: async () => {
          if (await confirm('Forget what Smart shuffle learned?', 'Your plays and skips will be forgotten. Shuffle starts fresh.', 'Forget', true)) {
            app.stats.reset();
            rerender();
          }
        } } }, 'Forget')),
      toggle('keepShuffle', 'Remember shuffle', 'Keep shuffle on when you play something new.'),
      choice('playFrom', 'Double-clicking a song in Songs plays', null, {
        all: 'All songs from there', album: 'Its album', artist: 'Its artist', genre: 'Its genre', single: 'Just that song',
      }),
      toggle('rewindPrev', 'Previous restarts the song', 'Pressing Previous after 3 seconds goes back to the start of the song.'),
      toggle('gapless', 'Gapless playback', 'Load the next song early, so albums play without breaks.'),
      choice('replayGain', 'Volume normalization (ReplayGain)', 'Evens out loudness using the tags in your files.', { track: 'By song', album: 'By album', off: 'Off' }),
      choice('preamp', 'ReplayGain pre-amp', null, { '-6': '−6 dB', '-3': '−3 dB', '0': '0 dB', '3': '+3 dB', '6': '+6 dB' }),
    ),
  );

  // Visualizer.
  box.append(
    group('Visualizer',
      choice('visualizer', 'Style', 'Open Now playing (V) to see it. Click the picture to try the next style.', { ...VIZ_STYLES, off: 'Off (album art)' }),
      choice('vizMode', 'Show it', null, { replace: 'Instead of the album art', overlay: 'Over the album art' }),
      choice('vizSensitivity', 'Sensitivity', null, { '0.7': 'Low', '1': 'Normal', '1.4': 'High' }),
    ),
  );

  // Library.
  const seps = s.separators || [];
  const sepChips = el('div.chips');
  const SEP = { ',': 'Comma ,', ';': 'Semicolon ;', '/': 'Slash /', '+': 'Plus +', '&': '& and "and"' };
  for (const [k, label] of Object.entries(SEP)) {
    sepChips.append(
      el('button.chip' + (seps.includes(k) ? '.on' : ''), {
        on: { click: async () => {
          const next = seps.includes(k) ? seps.filter((x) => x !== k) : [...seps, k];
          await app.saveSetting({ separators: next });
          rerender();
        } },
      }, label),
    );
  }
  box.append(
    group('Library',
      el('div.set-row', el('div.set-text', el('div.set-label', 'Split artist and genre names at'), el('div.set-desc', 'For files that list several artists in one tag, like "A, B". Careful: some band names contain these characters.'), el('div', { style: { marginTop: '10px' } }, sepChips))),
      toggle('withHidden', 'Include hidden folders', 'Also look in folders whose names start with a dot, or that contain a .nomedia file.'),
    ),
  );

  // Rooms.
  const name = el('input.input', { value: s.myName || app.info.user || '', maxlength: 40, style: { maxWidth: '260px' } });
  name.addEventListener('change', () => app.saveSetting({ myName: name.value.trim() }));
  box.append(group('Rooms', row('Your name in rooms', 'What others see when you join their room.', name)));

  // Keyboard.
  const keys = [
    ['Space', 'Play / pause'], ['Ctrl + → / ←', 'Next / previous'], ['→ / ←', 'Forward / back 5 seconds'],
    ['Ctrl + ↑ / ↓', 'Volume'], ['M', 'Mute'], ['Ctrl + S', 'Shuffle'], ['Ctrl + R', 'Repeat'], ['L', 'Like the song'],
    ['Q', 'Queue'], ['V', 'Now playing & visualizer'], ['Ctrl + F', 'Search'], ['Alt + ←', 'Back'],
  ];
  box.append(
    el('div.set-group', el('h3', 'Keyboard'),
      el('div', { style: { display: 'grid', gridTemplateColumns: '160px 1fr', gap: '8px 16px', padding: '12px 20px 18px' } },
        keys.flatMap(([k, d]) => [el('div', { style: { fontFamily: 'ui-monospace, Consolas, monospace', color: 'var(--text)' } }, k), el('div.muted', { style: { fontSize: '14px' } }, d)]))),
  );

  box.append(
    group('About',
      row(`Iniya Isai ${app.info.version}`, 'An offline music player with Smart shuffle and Rooms, for Android, Windows and Linux. Made by forsakenstudioz. Free software (GPL-3.0).',
        el('button.btn.small', { on: { click: () => api.invoke('shell:open', 'https://github.com/forsakenstudioz/Best-Music') } }, 'Website')),
    ),
  );
}
