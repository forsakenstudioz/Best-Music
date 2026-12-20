// Serving song bytes over HTTP with Range support (so players can seek).
import fs from 'node:fs';
import http from 'node:http';
import { Readable, PassThrough } from 'node:stream';

/**
 * A song's bytes: its full [size], its type, and a stream of its bytes from the offset it was
 * opened at.
 */
export function fileSource(file, mime, start = 0) {
  const st = fs.statSync(file);
  const from = Math.max(0, Math.min(start, st.size));
  const stream =
    from >= st.size ? Readable.from([]) : fs.createReadStream(file, { start: from, highWaterMark: 64 * 1024 });
  return { size: st.size, mime, stream };
}

/**
 * Answer [req] with the song that [open](start) returns (or null for "no such song").
 * [open] may be async.
 */
export async function sendSource(req, res, open, extraHeaders = {}) {
  const range = req.headers.range;
  let spec = null;
  let start = 0;
  if (range && range.startsWith('bytes=')) {
    spec = range.slice(6).split(',')[0].trim();
    start = parseInt(spec.split('-')[0], 10) || 0;
  }
  const suffix = spec != null && spec.startsWith('-');
  let src;
  try {
    src = await open(suffix ? 0 : start);
  } catch {
    src = null;
  }
  if (!src) {
    res.writeHead(404, { 'Content-Length': 0, ...extraHeaders });
    res.end();
    return;
  }
  const size = src.size;
  let from = 0;
  let end = size - 1;
  let partial = false;
  let skip = 0;
  if (spec != null && size > 0) {
    const [a, b = ''] = spec.split('-');
    if (a === '') {
      from = Math.max(0, size - (parseInt(b, 10) || 0));
      skip = from;
    } else {
      from = parseInt(a, 10) || 0;
      if (b !== '') end = Math.min(end, parseInt(b, 10));
    }
    if (from >= size) {
      src.stream.destroy?.();
      res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Content-Length': 0, ...extraHeaders });
      res.end();
      return;
    }
    partial = true;
  }
  const length = Math.max(0, end - from + 1);
  const headers = {
    'Content-Type': src.mime || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Content-Length': length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  };
  if (partial) headers['Content-Range'] = `bytes ${from}-${end}/${size}`;
  res.writeHead(partial ? 206 : 200, headers);
  if (req.method === 'HEAD' || length === 0) {
    src.stream.destroy?.();
    res.end();
    return;
  }
  pipeLimited(src.stream, res, skip, length);
}

/** Copy [length] bytes after skipping [skip] bytes, then end [res]. */
function pipeLimited(input, res, skip, length) {
  let toSkip = skip;
  let left = length;
  const finish = () => {
    input.destroy?.();
    if (!res.writableEnded) res.end();
  };
  input.on('data', (chunk) => {
    let c = chunk;
    if (toSkip > 0) {
      if (c.length <= toSkip) {
        toSkip -= c.length;
        return;
      }
      c = c.subarray(toSkip);
      toSkip = 0;
    }
    if (c.length > left) c = c.subarray(0, left);
    left -= c.length;
    const ok = res.write(c);
    if (left <= 0) return finish();
    if (!ok) {
      input.pause();
      res.once('drain', () => input.resume());
    }
  });
  input.on('end', finish);
  input.on('error', finish);
  res.on('close', () => input.destroy?.());
}

/** GET [url] from byte [start]: { size, mime, stream } or null. */
export function httpOpen(url, start = 0, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const req = http.get(url, { headers: { Range: `bytes=${start}-` }, timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200 && res.statusCode !== 206) {
        res.resume();
        resolve(null);
        return;
      }
      const cr = res.headers['content-range'];
      const size = cr ? parseInt(cr.split('/').pop(), 10) : parseInt(res.headers['content-length'] || '0', 10);
      let out = res;
      if (res.statusCode === 200 && start > 0) {
        // The server ignored the range and sent everything: skip to where we wanted.
        out = skipStream(res, start);
      }
      res.setTimeout(20000, () => res.destroy());
      resolve({ size, mime: res.headers['content-type'] || 'application/octet-stream', stream: out });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

function skipStream(input, n) {
  const out = new PassThrough();
  let left = n;
  input.on('data', (c) => {
    if (left >= c.length) {
      left -= c.length;
      return;
    }
    out.write(left ? c.subarray(left) : c);
    left = 0;
  });
  input.on('end', () => out.end());
  input.on('error', (e) => out.destroy(e));
  out.on('close', () => input.destroy());
  return out;
}
