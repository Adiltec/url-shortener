import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createClient } from 'redis';
import { createApp } from '../src/app.js';

// Every key in this run has its own prefix, and only those keys are deleted afterwards.
const prefix = `short-test-${process.pid}:`;
const key = 'test-only-key-test-only-key';
const redis = createClient({ url: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379', socket: { reconnectStrategy: false } });
const codes = [];
let server;
let base;

before(async () => {
  await redis.connect();
  const app = createApp({ redis, apiKey: key, baseUrl: 'https://sho.rt/', prefix, limit: 40, newCode: () => codes.shift() ?? `auto${Math.random().toString(36).slice(2, 9)}` });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server?.close();
  if (!redis.isOpen) return;
  for await (const found of redis.scanIterator({ MATCH: `${prefix}*` })) if (found.length) await redis.del(found);
  await redis.close();
});

async function call(method, path, body, headers = { 'x-api-key': key }) {
  const res = await fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* plain text */ }
  return { status: res.status, data, location: res.headers.get('location') };
}

test('a link is created, followed and counted', async () => {
  const { status, data } = await call('POST', '/api/links', { url: 'https://example.com/a?b=1' });
  assert.equal(status, 201);
  assert.equal(data.shortUrl, `https://sho.rt/${data.code}`);
  const visits = await Promise.all([1, 2, 3].map(() => call('GET', `/${data.code}`, undefined, {})));
  assert.ok(visits.every((v) => v.status === 302 && v.location === 'https://example.com/a?b=1'));
  const stats = (await call('GET', `/api/links/${data.code}`)).data;
  assert.equal(stats.clicks, 3);
  assert.deepEqual(stats.days.map((d) => d.clicks), [3]);
});

test('the API needs the key', async () => {
  assert.equal((await call('GET', '/api/links', undefined, {})).status, 401);
  assert.equal((await call('GET', '/api/links', undefined, { 'x-api-key': 'wrong' })).status, 401);
});

test('unsafe and invalid addresses are refused', async () => {
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'nope', 'https://user:pass@example.com', 'https://sho.rt/abc', 5]) {
    assert.equal((await call('POST', '/api/links', { url })).status, 422, String(url));
  }
});

test('an alias can be used once and reserved words are blocked', async () => {
  const results = await Promise.all([1, 2, 3].map(() => call('POST', '/api/links', { url: 'https://example.com', alias: 'my-page' })));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409]);
  assert.equal((await call('POST', '/api/links', { url: 'https://example.com', alias: 'api' })).status, 422);
});

test('a code that is already used is not overwritten', async () => {
  codes.push('clash', 'clash', 'fresh');
  await call('POST', '/api/links', { url: 'https://example.com/first' });
  assert.equal((await call('POST', '/api/links', { url: 'https://example.com/second' })).data.code, 'fresh');
  assert.equal((await call('GET', '/clash')).location, 'https://example.com/first');
});

test('links expire and leave the list', async () => {
  const { data } = await call('POST', '/api/links', { url: 'https://example.com', alias: 'short-lived', expiresInDays: 1 });
  assert.ok(new Date(data.expiresAt) - Date.now() > 86_000_000);
  assert.equal((await call('POST', '/api/links', { url: 'https://example.com', expiresInDays: 0 })).status, 422);
  await redis.pExpire(`${prefix}link:short-lived`, 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await call('GET', '/short-lived')).status, 404);
  assert.ok(!(await call('GET', '/api/links')).data.links.some((l) => l.code === 'short-lived'));
});

test('a deleted link stops working', async () => {
  await call('POST', '/api/links', { url: 'https://example.com', alias: 'remove-me' });
  assert.equal((await call('DELETE', '/api/links/remove-me')).status, 204);
  assert.equal((await call('GET', '/remove-me')).status, 404);
  assert.equal((await call('DELETE', '/api/links/remove-me')).status, 404);
});

test('too many API requests are limited', async () => {
  const results = await Promise.all(Array.from({ length: 45 }, () => call('GET', '/api/links')));
  assert.ok(results.some((r) => r.status === 429));
});
