import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { createLinks, LinkError } from './links.js';
import { rateLimit } from './rateLimit.js';

const digest = (value) => createHash('sha256').update(value).digest();

export function createApp({ redis, apiKey, baseUrl, prefix = 'short:', limit = 60, newCode }) {
  if (!apiKey || apiKey.length < 24) throw new Error('API_KEY must have at least 24 characters.');
  const base = baseUrl.replace(/\/$/, '');
  const links = createLinks(redis, { prefix, ownHost: new URL(base).host, newCode });
  const withShortUrl = (link) => ({ ...link, shortUrl: `${base}/${link.code}` });
  const expected = digest(apiKey);

  // Comparing hashes of equal length takes the same time for every wrong key.
  const requireKey = (req, res, next) => {
    if (!timingSafeEqual(digest(req.get('x-api-key') ?? ''), expected)) return res.status(401).json({ error: 'A valid API key is needed.' });
    next();
  };

  const app = express();
  app.use(helmet());
  app.use(express.json({ limit: '10kb' }));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

  app.get('/health', async (_req, res) => {
    await redis.ping();
    res.json({ status: 'ok' });
  });

  app.use('/api', rateLimit(redis, { prefix, limit, seconds: 60 }), requireKey);
  app.get('/api/links', async (_req, res) => res.json({ links: (await links.list()).map(withShortUrl) }));
  app.post('/api/links', async (req, res) => {
    const { url, alias, expiresInDays } = req.body ?? {};
    if (typeof url !== 'string' || (alias != null && typeof alias !== 'string')) throw new LinkError(422, 'url must be text.');
    res.status(201).json(withShortUrl(await links.create({ url, alias, expiresInDays })));
  });
  app.get('/api/links/:code', async (req, res) => {
    const link = await links.stats(req.params.code);
    if (!link) throw new LinkError(404, 'Link not found.');
    res.json(withShortUrl(link));
  });
  app.delete('/api/links/:code', async (req, res) => {
    if (!(await links.remove(req.params.code))) throw new LinkError(404, 'Link not found.');
    res.status(204).end();
  });

  app.get('/:code', async (req, res) => {
    const url = await links.visit(req.params.code);
    if (!url) return res.status(404).type('text').send('This short link does not exist or has expired.');
    // 302 and no-store: browsers ask again every time, so every click is counted.
    res.set('Cache-Control', 'no-store').redirect(302, url);
  });

  app.use((_req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((error, _req, res, _next) => {
    const status = error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status === 500) console.error(error);
    res.status(status).json({ error: error instanceof LinkError ? error.message : status === 500 ? 'Something went wrong.' : 'The request could not be read.' });
  });
  return app;
}
