/** A fixed-window limit kept in Redis, so it also holds when several copies of the server run. */
export function rateLimit(redis, { prefix, limit, seconds }) {
  return async (req, res, next) => {
    const key = `${prefix}rate:${req.ip}:${Math.floor(Date.now() / 1000 / seconds)}`;
    const [count] = await redis.multi().incr(key).expire(key, seconds).exec();
    if (Number(count) > limit) {
      return res.status(429).set('Retry-After', String(seconds)).json({ error: 'Too many requests. Try again soon.' });
    }
    next();
  };
}
