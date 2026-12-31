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

function isDatabaseQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /exceeded the quota|quota exceeded|data transfer quota|compute time quota|limit exceeded/i.test(msg);
}

function sendJsonError(res: ServerResponse, status: number, code: string, message: string): void {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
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
    const quotaHit = isDatabaseQuotaError(err);
    console.error('[taqvion] vercel boot error:', quotaHit ? 'DATABASE_QUOTA_EXCEEDED' : err);
    if (quotaHit) {
      sendJsonError(
        res,
        503,
        'DATABASE_QUOTA_EXCEEDED',
        'Database usage limit reached on the hosting provider. Please upgrade or reset the PostgreSQL quota, then retry.'
      );
    } else {
      sendJsonError(
        res,
        503,
        'SERVER_BOOT_ERROR',
        'Backend service is temporarily unavailable. Please try again shortly or contact your administrator.'
      );
    }
    return;
  }

  return new Promise<void>((resolve, reject) => {
    res.on('finish', resolve);
    res.on('close', resolve);
    res.on('error', reject);
    try {
      app(req, res);
    } catch (err) {
      console.error('[taqvion] vercel request error:', err);
      sendJsonError(
        res,
        500,
        'INTERNAL_SERVER_ERROR',
        'An unexpected server error occurred. Please try again shortly.'
      );
      resolve();
    }
  });
}
