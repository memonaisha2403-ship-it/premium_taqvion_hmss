import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApiApp } from '../server-api.ts';

let appPromise: ReturnType<typeof createApiApp> | null = null;

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!appPromise) {
    appPromise = createApiApp();
  }
  const app = await appPromise;
  return new Promise<void>((resolve, reject) => {
    res.on('finish', resolve);
    res.on('close', resolve);
    res.on('error', reject);
    app(req as never, res as never);
  });
}
