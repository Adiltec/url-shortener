# URL shortener

Makes short links, redirects visitors, and counts clicks per day.

**Built with:** Node.js, Express 5, Redis, plain HTML, CSS and JavaScript

![Links page](docs/screenshot.png)

## Features

- Random 7-character codes, or your own alias
- Optional expiry date and daily click counts
- A small web page and a JSON API, both protected by an API key

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/:code` | Redirects and counts the click (no key needed) |
| GET, POST | `/api/links` | List links, or create one from `{ "url", "alias"?, "expiresInDays"? }` |
| GET, DELETE | `/api/links/:code` | Clicks per day, or delete the link |

Send the key in the `X-API-Key` header.

## How the code works

- `src/links.js` holds the logic: creating, visiting, listing and deleting links.
- `src/app.js` holds the routes and the API key check.
- `src/rateLimit.js` counts requests in Redis.
- `public/` is the web page.

How Redis is used:

| Key | Type | Content |
| --- | --- | --- |
| `short:link:CODE` | Hash | Address, creation time, clicks |
| `short:days:CODE` | Hash | Date -> clicks |
| `short:links` | Sorted set | All codes, newest first |

- **No code is used twice.** `HSETNX` writes a code only if it is free. Redis does this in one step, so two requests can never claim the same code. If a random code is taken, another is tried.
- **Expiry is done by Redis.** A link with an expiry date gets a time to live, and Redis removes it by itself.
- **Clicks are counted in a small Lua script.** It first checks that the link still exists. Otherwise a click at the moment of expiry could bring back half a link.
- **Only `http` and `https` addresses are accepted**, so a short link cannot run `javascript:`.

## Run it

You need Node.js 22 or newer and Redis. On Windows, [Memurai](https://www.memurai.com/) works as the Redis server.

```
npm install
cp .env.example .env
```

Set `API_KEY` in `.env` to at least 24 random characters, then:

```
npm start
```

Open http://localhost:3000.

## Tests

```
npm test
```

The tests need a running Redis server. They use `redis://127.0.0.1:6379`, or the address in `TEST_REDIS_URL`, and delete only the keys they create. They were run against Memurai 4.1, which is compatible with Redis.

## Limits

- One API key for everyone: there are no separate user accounts.
- Redis must have persistence turned on, or links are lost when it restarts.
