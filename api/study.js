const { createHmac, timingSafeEqual, randomBytes } = require('node:crypto');
const storage = require('../lib/store');
const lifetime = 30 * 86400;
const attempts = new Map();

function equal(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function sign(value) {
  return createHmac('sha256', process.env.STUDY_SECRET).update('nam:' + value).digest('hex');
}

function validSession(req) {
  const match = /(?:^|; *)study_n2=(\d+\.[a-f0-9]{32})\.([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '');
  return match && parseInt(match[1], 10) > Date.now() && equal(sign(match[1]), match[2]);
}

const validKey = k => /^(kanji|vocabulary|affixes):[a-zA-Z0-9_-]{1,60}$/.test(k);
function validView(v) {
  return v && ['kanji','vocabulary','affixes'].includes(v.library) &&
    typeof v.chapter === 'string' && v.chapter.length < 50 &&
    Number.isInteger(v.position) && v.position >= 0 && v.position < 10000 &&
    typeof v.randomOrder === 'boolean' && typeof v.flipped === 'boolean' &&
    (v.order === null || (Array.isArray(v.order) && v.order.length <= 6000 && v.order.every(validKey)));
}

async function sync(body, res) {
  const changes = Object.entries(body.stars || {});
  const progress = body.progress;
  const serverNow = Date.now();
  const timeOK = t => Number.isSafeInteger(t) && t >= 0;
  if (changes.some(([, value]) => timeOK(value?.at) && value.at > serverNow + 300000) ||
      (progress && timeOK(progress.at) && progress.at > serverNow + 300000)) {
    return res.status(400).json({ error: 'clock', serverNow });
  }
  if (changes.length > 6000 || changes.some(([k,v]) => !validKey(k) || !timeOK(v?.at) || typeof v.on !== 'boolean') ||
      (progress && (!timeOK(progress.at) || !validView(progress.normal) || (progress.review && !validView(progress.review))))) {
    return res.status(400).json({ error: 'invalid' });
  }
  const hasEdits = changes.length > 0 || Boolean(progress);
  for (let i = 0; i < 6; i++) {
    if (i) await new Promise(resolve => setTimeout(resolve, 100 * 2 ** (i - 1) + Math.random() * 100));
    const { data, etag, retry } = await storage.read(hasEdits);
    if (retry) continue;
    let changed = false;
    // Retain removals so a device returning from offline cannot resurrect old stars.
    for (const [key, value] of changes) {
      if (value.at > (data.stars[key]?.at ?? -1)) {
        data.stars[key] = { on: value.on, at: value.at };
        changed = true;
      }
    }
    if (progress && progress.at > (data.progress?.at ?? -1)) {
      data.progress = progress;
      changed = true;
    }
    if (changed) {
      data.version++;
      if (!await storage.write(data, etag)) continue;
    }
    if (!changes.length && !progress && body.version === data.version) return res.json({ version: data.version, serverNow: Date.now() });
    const stars = Object.keys(data.stars).filter(key => data.stars[key].on);
    return res.json({ stars, version: data.version, progress: data.progress, serverNow: Date.now() });
  }
  return res.status(409).json({ error: 'retry', serverNow: Date.now() });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST' || req.headers['x-study'] !== '1' ||
      !req.headers['content-type']?.startsWith('application/json') ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
    return res.status(403).json({});
  }
  const body = req.body || {};
  const cookie = '; Path=/; HttpOnly; SameSite=Strict' + (process.env.VERCEL ? '; Secure' : '');
  if (body.action === 'logout') {
    res.setHeader('Set-Cookie', 'study_n2=; Max-Age=0' + cookie);
    return res.json({});
  }
  if (!process.env.STUDY_PASSWORD || !process.env.STUDY_SECRET ||
      (process.env.VERCEL && !process.env.BLOB_READ_WRITE_TOKEN && !process.env.BLOB_STORE_ID)) {
    return res.status(503).json({ error: 'setup' });
  }
  if (body.action === 'login') {
    const ip = req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress || 'local';
    const now = Date.now();
    for (const [key, item] of attempts) if (item.until < now) attempts.delete(key);
    const rate = attempts.get(ip) || { count: 0, until: now + 60000 };
    if (rate.count >= 8) return res.status(429).json({});
    if (body.username !== 'nam' || typeof body.password !== 'string' || !equal(body.password, process.env.STUDY_PASSWORD)) {
      rate.count++;
      attempts.set(ip, rate);
      return res.status(401).json({});
    }
    attempts.delete(ip);
    const token = (now + lifetime * 1000) + '.' + randomBytes(16).toString('hex');
    res.setHeader('Set-Cookie', 'study_n2=' + token + '.' + sign(token) + '; Max-Age=' + lifetime + cookie);
    return res.json({ serverNow: Date.now() });
  }
  if (!validSession(req)) return res.status(401).json({});
  try { return await sync(body, res); }
  catch (error) {
    console.error('Study storage:', error.name);
    return res.status(503).json({ error: 'storage' });
  }
};
