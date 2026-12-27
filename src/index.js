import { createClient } from 'redis';
import { createApp } from './app.js';

const port = Number(process.env.PORT ?? 3000);
const redis = createClient({ url: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379' });
redis.on('error', (error) => console.error('Redis:', error.message));
await redis.connect();

const app = createApp({ redis, apiKey: process.env.API_KEY, baseUrl: process.env.BASE_URL ?? `http://localhost:${port}` });
const server = app.listen(port, () => console.log(`URL shortener is running on http://localhost:${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => redis.close().then(() => process.exit(0))));
