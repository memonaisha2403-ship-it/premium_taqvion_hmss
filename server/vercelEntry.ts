import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApiApp } from '../server-api.ts';

let appPromise: ReturnType<typeof createApiApp> | null = null;

function normalizeVercelUrl(req: IncomingMessage): void {
  const raw = req.url || '/';
  if (!raw.startsWith('/api/index')) return;
  try {
    const parsed = new URL(raw, 'http://localhost');
    const forwarded = parsed.searchParams.get('__path');
    if (forwarded !== null) {
      parsed.searchParams.delete('__path');
      const rest = parsed.searchParams.toString();
      const cleanPath = forwarded.replace(/^\/+/, '');
      req.url = `/api/${cleanPath}${rest ? `?${rest}` : ''}`;
    }
  } catch {
    // keep original req.url
  }
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  normalizeVercelUrl(req);

  // If Vercel runtime pre-parsed JSON req.body and drained the stream, tell Express body-parser
  const maybeReq = req as IncomingMessage & { body?: unknown; _body?: boolean };
  if (maybeReq.body !== undefined && maybeReq.body !== null && maybeReq._body !== true) {
    maybeReq._body = true;
  }

  let app: Awaited<ReturnType<typeof createApiApp>>;
  try {
    if (!appPromise) {
      appPromise = createApiApp();
    }
    app = await appPromise;
  } catch (err) {
    // Reset cached promise so the next request retries cleanly instead of staying stuck at 500
    appPromise = null;
    const msg = err instanceof Error ? err.message : 'Server initialization failed.';
    console.error('[taqvion] vercel init error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          code: 'SERVER_INIT_ERROR',
          message: `API initialization failed: ${msg}`,
        })
      );
    }
    return;
  }

  return new Promise<void>((resolve, reject) => {
    res.on('finish', resolve);
    res.on('close', resolve);
    res.on('error', reject);
    app(req as never, res as never);
  });
}
