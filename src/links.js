import { randomInt } from 'node:crypto';

// No 0/O or 1/l/I, so a code can be read aloud and typed.
const ALPHABET = '23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const RESERVED = new Set(['api', 'health', 'index.html', 'app.js', 'style.css', 'favicon.ico']);

export class LinkError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function randomCode(length = 7) {
  // randomInt has no modulo bias and cannot be predicted, unlike Math.random.
  return Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

export function checkUrl(value, ownHost) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new LinkError(422, 'Enter a full web address, such as https://example.com/page.');
  }
  // Without this check a link could run javascript: or open a data: page.
  if (!['http:', 'https:'].includes(url.protocol)) throw new LinkError(422, 'Only http and https addresses are allowed.');
  if (url.username || url.password) throw new LinkError(422, 'The address must not contain a username or password.');
  if (url.host === ownHost) throw new LinkError(422, 'This address is already a short link.');
  if (url.href.length > 2048) throw new LinkError(422, 'The address is too long.');
  return url.href;
}

/**
 * Redis keys, all starting with the prefix:
 *   link:CODE        hash    url, createdAt, clicks
 *   days:CODE        hash    2026-01-31 -> clicks on that day
 *   links            zset    codes ordered by creation time
 */
export function createLinks(redis, { prefix = 'short:', ownHost = '', newCode = randomCode } = {}) {
  const linkKey = (code) => `${prefix}link:${code}`;
  const daysKey = (code) => `${prefix}days:${code}`;
  const allKey = `${prefix}links`;

  // HSETNX claims a code atomically: two requests can never get the same one.
  const claim = async (code, url) => (await redis.hSetNX(linkKey(code), 'url', url)) === 1;

  async function create({ url, alias, expiresInDays }) {
    const target = checkUrl(url, ownHost);
    if (expiresInDays != null && !(Number.isInteger(expiresInDays) && expiresInDays >= 1 && expiresInDays <= 3650)) {
      throw new LinkError(422, 'expiresInDays must be a whole number from 1 to 3650.');
    }

    let code;
    if (alias) {
      if (!/^[A-Za-z0-9_-]{3,40}$/.test(alias) || RESERVED.has(alias.toLowerCase())) {
        throw new LinkError(422, 'Use 3 to 40 letters, numbers, - or _ for the alias.');
      }
      if (!(await claim(alias, target))) throw new LinkError(409, 'That alias is taken.');
      code = alias;
    } else {
      for (let attempt = 0; attempt < 5 && !code; attempt++) {
        const candidate = newCode();
        if (await claim(candidate, target)) code = candidate;
      }
      if (!code) throw new LinkError(503, 'No free code was found. Try again.');
    }

    const createdAt = Date.now();
    const work = redis.multi().hSet(linkKey(code), { createdAt, clicks: 0 }).zAdd(allKey, { score: createdAt, value: code });
    if (expiresInDays) work.expire(linkKey(code), expiresInDays * 86400);
    await work.exec();
    return get(code);
  }

  async function get(code) {
    const [link, ttl] = await Promise.all([redis.hGetAll(linkKey(code)), redis.ttl(linkKey(code))]);
    if (!link.url) return null;
    return {
      code, url: link.url, clicks: Number(link.clicks ?? 0), createdAt: new Date(Number(link.createdAt)).toISOString(),
      expiresAt: ttl > 0 ? new Date(Date.now() + ttl * 1000).toISOString() : null,
    };
  }

  /** Finds the address for a visit and counts the click. */
  async function visit(code) {
    const url = await redis.hGet(linkKey(code), 'url');
    if (!url) return null;
    const day = new Date().toISOString().slice(0, 10);
    // The script counts only if the link still exists. A plain HINCRBY could bring back
    // a link that expired a moment ago, without its address or its expiry time.
    await redis.eval(
      `if redis.call('EXISTS', KEYS[1]) == 1 then
         redis.call('HINCRBY', KEYS[1], 'clicks', 1)
         redis.call('HINCRBY', KEYS[2], ARGV[1], 1)
         local ttl = redis.call('TTL', KEYS[1])
         if ttl > 0 then redis.call('EXPIRE', KEYS[2], ttl) end
       end`,
      { keys: [linkKey(code), daysKey(code)], arguments: [day] },
    );
    return url;
  }

  async function stats(code) {
    const link = await get(code);
    if (!link) return null;
    const days = await redis.hGetAll(daysKey(code));
    return { ...link, days: Object.entries(days).sort().map(([date, clicks]) => ({ date, clicks: Number(clicks) })) };
  }

  async function list(limit = 50) {
    const codes = await redis.zRange(allKey, 0, limit - 1, { REV: true });
    const links = await Promise.all(codes.map(get));
    // Redis removes expired links by itself. Their codes are cleaned from the list here.
    const gone = codes.filter((_, i) => !links[i]);
    if (gone.length) await redis.zRem(allKey, gone);
    return links.filter(Boolean);
  }

  async function remove(code) {
    const [deleted] = await redis.multi().del(linkKey(code)).del(daysKey(code)).zRem(allKey, code).exec();
    return Number(deleted) === 1;
  }

  return { create, visit, stats, list, remove };
}
