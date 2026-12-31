import pg from 'pg';

const { Pool } = pg;

export interface PgStateBundle {
  db: unknown;
  creds: Record<string, unknown>;
  meta: Record<string, unknown>;
  integrations?: Record<string, unknown>;
  otp_state?: Record<string, unknown>;
  demo_access?: Record<string, unknown>;
}

function getConnectionString(): string {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.NEON_DATABASE_URL ||
    ''
  ).trim();
}

let pool: Pick<InstanceType<typeof Pool>, 'query' | 'connect'> | null = null;
let poolConnStr = '';
let schemaReady = false;

export function isPgEnabled(): boolean {
  return Boolean(getConnectionString());
}

export function isPgQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /exceeded the quota|quota exceeded|data transfer quota|compute time quota|limit exceeded/i.test(msg);
}

function getPool(): Pick<InstanceType<typeof Pool>, 'query' | 'connect'> {
  const conn = getConnectionString();
  if (!pool || poolConnStr !== conn) {
    poolConnStr = conn;
    schemaReady = false;
    const isLocal =
      conn.includes('localhost') ||
      conn.includes('127.0.0.1') ||
      conn.includes('sslmode=disable');
    try {
      pool = new Pool({
        connectionString: conn,
        max: 3,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 10_000,
        ssl: isLocal ? false : { rejectUnauthorized: false },
      });
    } catch {
      console.warn('[taqvion] PostgreSQL not connected — mock active');
      pool = {
        query: async () => ({ rows: [] }),
        connect: async () => ({
          query: async () => ({ rows: [] }),
          release: () => {},
        }),
      } as unknown as Pick<InstanceType<typeof Pool>, 'query' | 'connect'>;
    }
  }
  return pool;
}

async function ensureSchema(): Promise<void> {
  if (schemaReady) return;
  const p = getPool();
  await p.query(`
    CREATE TABLE IF NOT EXISTS taqvion_hms_kv (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  schemaReady = true;
}

export async function getPgMetaRevision(): Promise<{
  revision: number;
  credsUpdatedAt: string | null;
  demoAccessUpdatedAt: string | null;
} | null> {
  if (!isPgEnabled()) return null;
  await ensureSchema();
  const res = await getPool().query<{ key: string; revision: number | null; updated_at: string }>(
    `SELECT key, (value->>'revision')::int AS revision, updated_at::text AS updated_at
     FROM taqvion_hms_kv
     WHERE key IN ('meta', 'creds', 'demo_access')`
  );
  if (res.rows.length === 0) return null;
  let revision = 0;
  let credsUpdatedAt: string | null = null;
  let demoAccessUpdatedAt: string | null = null;
  for (const row of res.rows) {
    if (row.key === 'meta' && typeof row.revision === 'number') {
      revision = row.revision;
    }
    if (row.key === 'creds') {
      credsUpdatedAt = row.updated_at;
    }
    if (row.key === 'demo_access') {
      demoAccessUpdatedAt = row.updated_at;
    }
  }
  return { revision, credsUpdatedAt, demoAccessUpdatedAt };
}

export async function loadPgBundle(): Promise<PgStateBundle | null> {
  if (!isPgEnabled()) return null;
  await ensureSchema();
  const res = await getPool().query<{ key: string; value: unknown }>(
    `SELECT key, value FROM taqvion_hms_kv WHERE key IN ('db', 'creds', 'meta', 'integrations', 'otp_state', 'demo_access')`
  );
  if (res.rows.length === 0) return null;
  let db: unknown = null;
  let creds: Record<string, unknown> = {};
  let meta: Record<string, unknown> = {};
  let integrations: Record<string, unknown> = {};
  let otp_state: Record<string, unknown> = {};
  let demo_access: Record<string, unknown> | undefined;
  for (const row of res.rows) {
    if (row.key === 'db') db = row.value;
    if (row.key === 'creds' && row.value && typeof row.value === 'object') {
      creds = row.value as Record<string, unknown>;
    }
    if (row.key === 'meta' && row.value && typeof row.value === 'object') {
      meta = row.value as Record<string, unknown>;
    }
    if (row.key === 'integrations' && row.value && typeof row.value === 'object') {
      integrations = row.value as Record<string, unknown>;
    }
    if (row.key === 'otp_state' && row.value && typeof row.value === 'object') {
      otp_state = row.value as Record<string, unknown>;
    }
    if (row.key === 'demo_access' && row.value && typeof row.value === 'object') {
      demo_access = row.value as Record<string, unknown>;
    }
  }
  if (!db) return null;
  return { db, creds, meta, integrations, otp_state, demo_access };
}

export async function loadOrCreatePgSecret(key: string, generatedValue: string): Promise<string> {
  if (!isPgEnabled()) return generatedValue;
  await ensureSchema();
  const p = getPool();
  await p.query(
    `INSERT INTO taqvion_hms_kv (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO NOTHING`,
    [key, JSON.stringify({ secret: generatedValue })]
  );
  const res = await p.query<{ value: { secret?: string } }>(
    `SELECT value FROM taqvion_hms_kv WHERE key = $1`,
    [key]
  );
  return res.rows[0]?.value?.secret || generatedValue;
}

export async function savePgEntries(
  entries: { key: 'db' | 'creds' | 'meta' | 'integrations' | 'otp_state' | 'demo_access'; value: unknown }[]
): Promise<void> {
  if (!isPgEnabled() || entries.length === 0) return;
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    for (const entry of entries) {
      await client.query(
        `INSERT INTO taqvion_hms_kv (key, value, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key)
         DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [entry.key, JSON.stringify(entry.value)]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
