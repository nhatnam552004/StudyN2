const { test } = require('node:test');
const assert = require('node:assert/strict');
const store = require('../lib/store');
const handler = require('../api/study');

test('Authenticated sync preserves concurrent edits and ignores stale offline changes', async t => {
  process.env.STUDY_SECRET = require('node:crypto').randomUUID();
  process.env.STUDY_PASSWORD = 'test-only';
  let data = { stars: {}, version: 0, progress: null };
  t.mock.method(store, 'read', async () => ({ data: structuredClone(data), etag: data.version }));
  t.mock.method(store, 'write', async (state, version) => {
    if (version !== data.version) return false;
    data = state;
    return true;
  });

  async function send(body, cookie = '') {
    const headers = { 'content-type': 'application/json', 'x-study': '1', cookie };
    const res = {
      code: 200, headers: {},
      setHeader(k,v) { this.headers[k] = v; },
      status(code) { this.code = code; return this; },
      json(result) { this.body = result; }
    };
    await handler({ method: 'POST', headers, body }, res);
    return res;
  }
  assert.equal((await send({ action: 'sync' })).code, 401);
  const login = await send({ action: 'login', username: 'nam', password: process.env.STUDY_PASSWORD });
  assert.equal(login.code, 200);
  const cookie = login.headers['Set-Cookie'].split(';')[0];
  const view = { library: 'kanji', chapter: '1', position: 2, randomOrder: false, order: null, flipped: true };
  const progress = { normal: view, review: null, at: 10 };
  await Promise.all([
    send({ stars: { 'kanji:k0': { on: true, at: 0 } }, progress }, cookie),
    send({ stars: { 'kanji:k1': { on: true, at: 1 } } }, cookie)
  ]);
  assert.equal(Object.keys(data.stars).length, 2);
  await send({ stars: { 'kanji:k0': { on: false, at: 20 } } }, cookie);
  const stale = await send({ stars: { 'kanji:k0': { on: true, at: 0 } }, progress: { ...progress, at: 0 } }, cookie);
  assert.deepEqual(stale.body.stars, ['kanji:k1']);
  assert.deepEqual(stale.body.progress, progress);
  assert.equal((await send({ stars: { invalid: true } }, cookie)).code, 400);
});
