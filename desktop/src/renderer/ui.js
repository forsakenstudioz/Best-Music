// Small UI building blocks: elements, icons, a virtual list for big libraries, menus, dialogs
// and toasts.

/** el('div.class#id', { attrs, on: {click} }, ...children) */
export function el(spec, props, ...children) {
  const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(spec) || [];
  const node = document.createElement(m[1] || 'div');
  for (const part of (m[2] || '').match(/[.#][\w-]+/g) || []) {
    if (part[0] === '.') node.classList.add(part.slice(1));
    else node.id = part.slice(1);
  }
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
    children.unshift(props);
    props = null;
  }
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'on') for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
      else if (k === 'html') node.innerHTML = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k in node && typeof v !== 'string') node[k] = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(node, c);
    else node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(node) {
  while (node.firstChild) node.firstChild.remove();
  return node;
}

// ---- icons (Material Symbols style, 24px) ----

const P = {
  play: 'M8 5.14v13.72a1 1 0 0 0 1.52.85l10.6-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14Z',
  pause: 'M7 5h3.2v14H7zM13.8 5H17v14h-3.2z',
  next: 'M6 6.9v10.2a.9.9 0 0 0 1.4.75l7.3-5.1a.9.9 0 0 0 0-1.5L7.4 6.15A.9.9 0 0 0 6 6.9ZM16 6h2v12h-2z',
  prev: 'M18 6.9v10.2a.9.9 0 0 1-1.4.75l-7.3-5.1a.9.9 0 0 1 0-1.5l7.3-5.1A.9.9 0 0 1 18 6.9ZM6 6h2v12H6z',
  shuffle: 'M10.6 9.2 5.4 4 4 5.4l5.2 5.2 1.4-1.4ZM14.5 4l2.05 2.05L4 18.6 5.4 20 17.95 7.45 20 9.5V4h-5.5Zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13Z',
  repeat: 'M7 7h10v3l4-4-4-4v3H5v6h2V7Zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4Z',
  repeatOne: 'M7 7h10v3l4-4-4-4v3H5v6h2V7Zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4Zm-4-2V9h-1l-2 1v1h1.5v4H13Z',
  heart: 'M12 21.35 10.55 20.03C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35Z',
  heartOutline: 'M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3Zm-4.4 15.55-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05Z',
  volume: 'M3 9v6h4l5 5V4L7 9H3Zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02ZM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77 0-4.28-2.99-7.86-7-8.77Z',
  volumeOff: 'M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63Zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71ZM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3ZM12 4 9.91 6.09 12 8.18V4Z',
  queue: 'M3 6h12v2H3V6Zm0 4h12v2H3v-2Zm0 4h8v2H3v-2Zm13 0v-4h2v4h4v2h-4v4h-2v-4h-4v-2h4Z',
  more: 'M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  song: 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6Z',
  album: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2Zm0 14.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Zm0-5.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z',
  artist: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4Z',
  genre: 'M12 3a9 9 0 0 0 0 18c.83 0 1.5-.67 1.5-1.5 0-.39-.15-.74-.39-1.01a1.5 1.5 0 0 1 1.11-2.49H16a5 5 0 0 0 5-5c0-4.42-4.03-8-9-8Zm-5.5 9a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z',
  playlist: 'M3 10h11v2H3v-2Zm0-4h11v2H3V6Zm0 8h7v2H3v-2Zm13-1v8l6-4-6-4Z',
  rooms: 'M16 11a3 3 0 1 0-3-3 3 3 0 0 0 3 3Zm-8 0a3 3 0 1 0-3-3 3 3 0 0 0 3 3Zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5C15 14.17 10.33 13 8 13Zm8 0c-.29 0-.62.02-.97.05A4.22 4.22 0 0 1 17 16.5V19h6v-2.5c0-2.33-4.67-3.5-7-3.5Z',
  settings: 'M19.14 12.94a7.07 7.07 0 0 0 0-1.88l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.61-.22l-2.39.96a7.03 7.03 0 0 0-1.62-.94l-.36-2.54A.48.48 0 0 0 13.9 2h-3.84a.48.48 0 0 0-.48.41l-.36 2.54c-.59.24-1.13.56-1.62.94l-2.39-.96a.49.49 0 0 0-.61.22L2.68 8.47a.49.49 0 0 0 .12.64l2.03 1.58a7.4 7.4 0 0 0 0 1.88l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.12.22.37.29.61.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.49.49 0 0 0-.12-.64l-2.01-1.58ZM12 15.6a3.6 3.6 0 1 1 0-7.2 3.6 3.6 0 0 1 0 7.2Z',
  search: 'M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5Zm-6 0a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Z',
  close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z',
  back: 'M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2Z',
  add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2Z',
  sort: 'M3 18h6v-2H3v2ZM3 6v2h18V6H3Zm0 7h12v-2H3v2Z',
  expand: 'M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41Z',
  collapse: 'M7.41 15.41 12 10.83l4.59 4.58L18 14l-6-6-6 6 1.41 1.41Z',
  viz: 'M4 20h2V10H4v10Zm4 0h2V4H8v16Zm4 0h2v-7h-2v7Zm4 0h2v-11h-2v11Zm4 0h2v-4h-2v4Z',
  folder: 'M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2Z',
  refresh: 'M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35Z',
  delete: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z',
  edit: 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25ZM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83Z',
  drag: 'M11 18c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2Zm-2-8c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2Zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2Zm6 4c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2Zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2Zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2Z',
  copy: 'M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1Zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2Zm0 16H8V7h11v14Z',
  wifi: 'm1 9 2 2c4.97-4.97 13.03-4.97 18 0l2-2C16.93 2.93 7.08 2.93 1 9Zm8 8 3 3 3-3a4.24 4.24 0 0 0-6 0Zm-4-4 2 2a7.07 7.07 0 0 1 10 0l2-2C15.14 9.14 8.87 9.14 5 13Z',
  globe: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm6.93 6h-2.95a15.65 15.65 0 0 0-1.38-3.56A8.03 8.03 0 0 1 18.93 8ZM12 4.04c.83 1.2 1.48 2.53 1.91 3.96h-3.82c.43-1.43 1.08-2.76 1.91-3.96ZM4.26 14a8.2 8.2 0 0 1 0-4h3.38a16.5 16.5 0 0 0 0 4H4.26Zm.82 2h2.95c.32 1.25.78 2.45 1.38 3.56A7.99 7.99 0 0 1 5.08 16Zm2.95-8H5.08a7.99 7.99 0 0 1 4.33-3.56A15.65 15.65 0 0 0 8.03 8ZM12 19.96A14.1 14.1 0 0 1 10.09 16h3.82A14.1 14.1 0 0 1 12 19.96ZM14.34 14H9.66a14.7 14.7 0 0 1 0-4h4.68a14.7 14.7 0 0 1 0 4Zm.25 5.56c.6-1.11 1.06-2.31 1.38-3.56h2.95a8.03 8.03 0 0 1-4.33 3.56ZM16.36 14a16.5 16.5 0 0 0 0-4h3.38a8.2 8.2 0 0 1 0 4h-3.38Z',
  person: 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4Zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4Z',
  link: 'M3.9 12A3.1 3.1 0 0 1 7 8.9h4V7H7a5 5 0 0 0 0 10h4v-1.9H7A3.1 3.1 0 0 1 3.9 12ZM8 13h8v-2H8v2Zm9-6h-4v1.9h4a3.1 3.1 0 0 1 0 6.2h-4V17h4a5 5 0 0 0 0-10Z',
  fullscreen: 'M7 14H5v5h5v-2H7v-3Zm-2-4h2V7h3V5H5v5Zm12 7h-3v2h5v-5h-2v3ZM14 5v2h3v3h2V5h-5Z',
  check: 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z',
  import: 'M19 9h-4V3H9v6H5l7 7 7-7ZM5 18v2h14v-2H5Z',
  export: 'M9 16h6v-6h4l-7-7-7 7h4v6Zm-4 2h14v2H5v-2Z',
  sparkle: 'M12 2l2.4 6.6L21 11l-6.6 2.4L12 20l-2.4-6.6L3 11l6.6-2.4L12 2Z',
  logo: 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6Z',
};

export function icon(name, size = 22) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', P[name] || P.song);
  svg.append(path);
  return svg;
}

export function iconButton(name, title, onClick, cls = '') {
  return el('button.icon-btn' + (cls ? '.' + cls.split(' ').join('.') : ''), { title, 'aria-label': title, on: { click: onClick } }, icon(name));
}

// ---- covers ----

const GRADIENTS = [
  ['#7c3aed', '#db2777'], ['#0ea5e9', '#6366f1'], ['#10b981', '#0ea5e9'], ['#f59e0b', '#ef4444'],
  ['#ec4899', '#8b5cf6'], ['#14b8a6', '#84cc16'], ['#f97316', '#db2777'], ['#6366f1', '#06b6d4'],
];

/** A cover image, or a coloured tile with a note when the song has no picture. */
export function cover(app, songId, size = 300, cls = '', seed = '') {
  const box = el('div.cover' + (cls ? '.' + cls : ''));
  const key = seed || songId || '';
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  const [a, b] = GRADIENTS[h % GRADIENTS.length];
  box.style.background = `linear-gradient(135deg, ${a}, ${b})`;
  box.append(icon('song', 36));
  if (songId) {
    const img = new Image();
    img.decoding = 'async';
    img.loading = 'lazy';
    img.alt = '';
    img.onload = () => box.classList.add('has-img');
    img.onerror = () => img.remove();
    img.src = `${app.base}/cover/${songId}?s=${size}`;
    box.append(img);
  }
  return box;
}

// ---- virtual list ----

/**
 * Renders only the rows you can see, so a library of 50,000 songs scrolls smoothly.
 * [opts.rowHeight] px; [opts.columns](width) => how many items per row (grids);
 * [opts.render](item, index) => element.
 */
export class VirtualList {
  constructor(scroller, opts) {
    this.scroller = scroller;
    this.opts = opts;
    this.items = [];
    this.inner = el('div.vlist-inner');
    this.header = opts.header || null;
    if (this.header) scroller.append(this.header);
    scroller.append(this.inner);
    this.pool = new Map();
    this.cols = 1;
    this.onScroll = () => this.update();
    scroller.addEventListener('scroll', this.onScroll, { passive: true });
    this.ro = new ResizeObserver(() => this.update(true));
    this.ro.observe(scroller);
  }

  setItems(items) {
    this.items = items;
    for (const n of this.pool.values()) n.remove();
    this.pool.clear();
    this.update(true);
  }

  refresh() {
    for (const n of this.pool.values()) n.remove();
    this.pool.clear();
    this.update(true);
  }

  update(force) {
    const width = this.inner.clientWidth || this.scroller.clientWidth;
    const cols = this.opts.columns ? Math.max(1, this.opts.columns(width)) : 1;
    if (cols !== this.cols) {
      this.cols = cols;
      force = true;
    }
    const rh = typeof this.opts.rowHeight === 'function' ? this.opts.rowHeight(width, cols) : this.opts.rowHeight;
    this.rh = rh;
    const rows = Math.ceil(this.items.length / cols);
    const pad = this.opts.padBottom || 24;
    this.inner.style.height = rows * rh + pad + 'px';
    const top = this.scroller.scrollTop - (this.inner.offsetTop || 0);
    const first = Math.max(0, Math.floor(top / rh) - 4);
    const last = Math.min(rows, Math.ceil((top + this.scroller.clientHeight) / rh) + 4);
    const want = new Set();
    for (let r = first; r < last; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (i >= this.items.length) break;
        want.add(i);
      }
    }
    if (force) {
      for (const n of this.pool.values()) n.remove();
      this.pool.clear();
    }
    for (const [i, n] of this.pool) {
      if (!want.has(i)) {
        n.remove();
        this.pool.delete(i);
      }
    }
    const cw = 100 / cols;
    for (const i of want) {
      if (this.pool.has(i)) continue;
      const n = this.opts.render(this.items[i], i);
      const r = Math.floor(i / cols);
      const c = i % cols;
      n.style.position = 'absolute';
      n.style.top = r * rh + 'px';
      n.style.height = rh + 'px';
      if (cols > 1) {
        n.style.left = c * cw + '%';
        n.style.width = cw + '%';
      } else {
        n.style.left = '0';
        n.style.right = '0';
      }
      this.inner.append(n);
      this.pool.set(i, n);
    }
  }

  scrollToIndex(i) {
    const r = Math.floor(i / this.cols);
    const y = r * this.rh + (this.inner.offsetTop || 0);
    if (y < this.scroller.scrollTop || y + this.rh > this.scroller.scrollTop + this.scroller.clientHeight) {
      this.scroller.scrollTop = y - this.scroller.clientHeight / 2 + this.rh / 2;
    }
  }

  destroy() {
    this.scroller.removeEventListener('scroll', this.onScroll);
    this.ro.disconnect();
  }
}

// ---- context menu ----

let openMenu = null;

export function closeMenu() {
  if (openMenu) {
    openMenu.remove();
    openMenu = null;
  }
}

/** [items]: [{ label, icon?, action?, submenu?: items, disabled?, danger? } | '-'] */
export function showMenu(x, y, items) {
  closeMenu();
  const menu = buildMenu(items);
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
  openMenu = menu;
}

function buildMenu(items, sub = false) {
  const menu = el('div.menu' + (sub ? '.submenu' : ''), { role: 'menu' });
  for (const it of items) {
    if (it === '-') {
      menu.append(el('div.menu-sep'));
      continue;
    }
    if (!it) continue;
    const row = el(
      'button.menu-item' + (it.danger ? '.danger' : ''),
      { disabled: !!it.disabled, role: 'menuitem' },
      it.icon ? icon(it.icon, 18) : el('span.menu-gap'),
      el('span.menu-label', it.label),
      it.submenu ? icon('expand', 16) : null,
    );
    if (it.submenu) {
      row.classList.add('has-sub');
      const sm = buildMenu(it.submenu, true);
      row.append(sm);
      row.addEventListener('mouseenter', () => {
        const rr = row.getBoundingClientRect();
        sm.style.display = 'block';
        const sr = sm.getBoundingClientRect();
        sm.style.left = (rr.right + sr.width > window.innerWidth ? -sr.width : rr.width) + 'px';
        sm.style.top = Math.min(0, window.innerHeight - rr.top - sr.height - 8) + 'px';
      });
      row.addEventListener('mouseleave', () => (sm.style.display = 'none'));
    } else {
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        closeMenu();
        it.action?.();
      });
    }
    menu.append(row);
  }
  return menu;
}

document.addEventListener('mousedown', (e) => {
  if (openMenu && !openMenu.contains(e.target)) closeMenu();
});
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenu();
});

// ---- dialogs ----

/** A modal with [body]; [buttons]: [{ label, primary?, danger?, action?(): false keeps it open }] */
export function dialog(title, body, buttons = [{ label: 'OK', primary: true }]) {
  return new Promise((resolve) => {
    const back = el('div.modal-back');
    const box = el('div.modal', { role: 'dialog', 'aria-modal': 'true' }, el('h2', title), el('div.modal-body', body));
    const row = el('div.modal-buttons');
    const done = (v) => {
      back.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    buttons.forEach((b, i) => {
      row.append(
        el(
          'button.btn' + (b.primary ? '.primary' : '') + (b.danger ? '.danger' : ''),
          {
            on: {
              click: async () => {
                if (b.action && (await b.action()) === false) return;
                done(b.value ?? i);
              },
            },
          },
          b.label,
        ),
      );
    });
    box.append(row);
    back.append(box);
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(null);
      } else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement)) {
        const primary = row.querySelector('.btn.primary');
        if (primary) {
          e.preventDefault();
          primary.click();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    back.addEventListener('mousedown', (e) => {
      if (e.target === back) done(null);
    });
    document.body.append(back);
    setTimeout(() => (box.querySelector('input,select,textarea') || row.querySelector('.primary'))?.focus(), 30);
  });
}

export async function prompt(title, label, value = '', okLabel = 'Save') {
  const input = el('input.input', { type: 'text', value, spellcheck: false });
  let result = null;
  const r = await dialog(title, [label ? el('label.field-label', label) : null, input], [
    { label: 'Cancel' },
    {
      label: okLabel,
      primary: true,
      action: () => {
        result = input.value.trim();
        return result ? true : false;
      },
    },
  ]);
  return r === 1 ? result : null;
}

export async function confirm(title, text, okLabel = 'OK', danger = false) {
  const r = await dialog(title, el('p', text), [{ label: 'Cancel' }, { label: okLabel, primary: !danger, danger }]);
  return r === 1;
}

// ---- toasts ----

let toastBox = null;

export function toast(text, action) {
  if (!toastBox) {
    toastBox = el('div.toasts');
    document.body.append(toastBox);
  }
  const t = el('div.toast', el('span', text));
  if (action) t.append(el('button.toast-action', { on: { click: () => (action.fn(), t.remove()) } }, action.label));
  toastBox.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, action ? 6000 : 3200);
}

export function debounce(fn, ms) {
  let t = null;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}
