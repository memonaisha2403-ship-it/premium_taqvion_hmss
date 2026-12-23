import type { IncomingMessage, ServerResponse } from 'node:http';

type ApiAppFactory = () => Promise<(req: unknown, res: unknown) => void>;
let appPromise: Promise<(req: unknown, res: unknown) => void> | null = null;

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

function sendJsonError(res: ServerResponse, status: number, code: string, message: string): void {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ code, message }));
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  normalizeVercelUrl(req);

  // If Vercel runtime pre-parsed JSON req.body and drained the stream, tell Express body-parser
  const maybeReq = req as IncomingMessage & { body?: unknown; _body?: boolean };
  if (maybeReq.body !== undefined && maybeReq.body !== null && maybeReq._body !== true) {
    maybeReq._body = true;
  }

  let app: (req: unknown, res: unknown) => void;
  try {
    if (!appPromise) {
      appPromise = (async () => {
        const mod = (await import('./_server.mjs')) as { createApiApp: ApiAppFactory };
        return mod.createApiApp();
      })();
    }
    app = await appPromise;
  } catch (err) {
    appPromise = null;
    const msg = err instanceof Error ? err.message : 'Server initialization failed.';
    console.error('[taqvion] vercel boot error:', err);
    sendJsonError(res, 500, 'SERVER_BOOT_ERROR', msg);
    return;
  }

  return new Promise<void>((resolve, reject) => {
    res.on('finish', resolve);
    res.on('close', resolve);
    res.on('error', reject);
    app(req, res);
  });
}
