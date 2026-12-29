const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { pipeline } = require('stream/promises');

const PORT = process.env.PORT || 3000;
const SITES = ['twitter.com', 'x.com', 'instagram.com', 'reddit.com', 'redd.it'];
const COOKIES = process.env.COOKIES_FILE || path.join(__dirname, 'cookies.txt');

// Limits for a public server
const MAX_ACTIVE = 2;
const PER_IP = 5;
const PER_ALL = 60;
const WINDOW = 10 * 60 * 1000;
let active = 0;
let recent = [];

function allow(req) {
  const now = Date.now();
  recent = recent.filter(r => now - r.time < WINDOW);
  // A forwarded address can be faked, so PER_ALL is the backstop
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  if (active >= MAX_ACTIVE || recent.length >= PER_ALL ||
      recent.filter(r => r.ip === ip).length >= PER_IP) return false;
  recent.push({ ip, time: now });
  return true;
}

// Only let links from the three supported sites reach yt-dlp
function checkUrl(raw) {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    const ok = ['http:', 'https:'].includes(u.protocol) &&
      SITES.some(s => host === s || host.endsWith('.' + s));
    return ok ? u.href : null;
  } catch {
    return null;
  }
}

async function download(url, dir) {
  const args = [
    // Stops yt-dlp from following a post to some other website
    '--use-extractors', 'twitter.*,instagram.*,reddit.*',
    '--playlist-items', '1',
    '-f', 'bv*+ba/b',
    '-S', 'res,vcodec:h264,acodec:aac',
    '--merge-output-format', 'mp4',
    '--remux-video', 'mp4',
    '--max-filesize', '200M',
    '-o', path.join(dir, '%(extractor)s-%(id)s.%(ext)s'),
  ];
  if (fs.existsSync(COOKIES)) {
    // yt-dlp writes cookies back, and a host's secret file is read-only
    const copy = path.join(dir, 'cookies.txt');
    fs.writeFileSync(copy, fs.readFileSync(COOKIES));
    args.push('--cookies', copy);
  }
  args.push('--', url);

  return new Promise((resolve, reject) => {
    execFile('yt-dlp', args, { timeout: 180000, maxBuffer: 1e7 }, (err, _out, stderr) => {
      if (!err) return resolve();
      err.message = stderr || err.message;
      reject(err);
    });
  });
}

function send(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) throw new Error('Request too large');
  }
  return JSON.parse(body);
}

http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
  }
  if (req.method !== 'POST' || req.url !== '/download' ||
      req.headers['content-type'] !== 'application/json') {
    return send(res, 404, 'Not found');
  }

  let url;
  try { url = checkUrl((await readJson(req)).url); } catch {}
  if (!url) return send(res, 400, 'Paste a Twitter/X, Instagram or Reddit link.');

  if (!allow(req)) return send(res, 429, 'Too many downloads right now. Try again in a few minutes.');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-'));
  try {
    active++;
    await download(url, dir).finally(() => active--);
    const name = fs.readdirSync(dir).find(f => f.endsWith('.mp4'));
    if (!name) throw new Error('No video produced');
    const file = path.join(dir, name);
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': fs.statSync(file).size,
      'Content-Disposition': `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"`,
    });
    await pipeline(fs.createReadStream(file), res);
  } catch (err) {
    console.error(err.message);
    if (!res.headersSent) {
      send(res, 502, err.code === 'ENOENT'
        ? 'yt-dlp is not installed on the server.'
        : "Couldn't get that video. Use the full post link. It may also be private, too large, or blocked for this server.");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}).listen(PORT, '0.0.0.0', () => console.log(`Listening on port ${PORT}`));
