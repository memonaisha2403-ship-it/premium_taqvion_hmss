// server-api.ts
import "dotenv/config";
import crypto8 from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";
import express from "express";

// server/pgStore.ts
import pg from "pg";
var { Pool } = pg;
function getConnectionString() {
  return (process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL || process.env.NEON_DATABASE_URL || "").trim();
}
var pool = null;
var poolConnStr = "";
var schemaReady = false;
function isPgEnabled() {
  return Boolean(getConnectionString());
}
function isPgQuotaError(err) {
  const msg = err instanceof Error ? err.message : String(err || "");
  return /exceeded the quota|quota exceeded|data transfer quota|compute time quota|limit exceeded/i.test(msg);
}
function getPool() {
  const conn = getConnectionString();
  if (!pool || poolConnStr !== conn) {
    poolConnStr = conn;
    schemaReady = false;
    const isLocal = conn.includes("localhost") || conn.includes("127.0.0.1") || conn.includes("sslmode=disable");
    try {
      pool = new Pool({
        connectionString: conn,
        max: 3,
        idleTimeoutMillis: 1e4,
        connectionTimeoutMillis: 1e4,
        ssl: isLocal ? false : { rejectUnauthorized: false }
      });
    } catch {
      console.warn("[taqvion] PostgreSQL not connected \u2014 mock active");
      pool = {
        query: async () => ({ rows: [] }),
        connect: async () => ({
          query: async () => ({ rows: [] }),
          release: () => {
          }
        })
      };
    }
  }
  return pool;
}
async function ensureSchema() {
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
async function getPgMetaRevision() {
  if (!isPgEnabled()) return null;
  await ensureSchema();
  const res = await getPool().query(
    `SELECT key, (value->>'revision')::int AS revision, updated_at::text AS updated_at
     FROM taqvion_hms_kv
     WHERE key IN ('meta', 'creds', 'demo_access')`
  );
  if (res.rows.length === 0) return null;
  let revision = 0;
  let credsUpdatedAt = null;
  let demoAccessUpdatedAt = null;
  for (const row of res.rows) {
    if (row.key === "meta" && typeof row.revision === "number") {
      revision = row.revision;
    }
    if (row.key === "creds") {
      credsUpdatedAt = row.updated_at;
    }
    if (row.key === "demo_access") {
      demoAccessUpdatedAt = row.updated_at;
    }
  }
  return { revision, credsUpdatedAt, demoAccessUpdatedAt };
}
async function loadPgBundle() {
  if (!isPgEnabled()) return null;
  await ensureSchema();
  const res = await getPool().query(
    `SELECT key, value FROM taqvion_hms_kv WHERE key IN ('db', 'creds', 'meta', 'integrations', 'otp_state', 'demo_access')`
  );
  if (res.rows.length === 0) return null;
  let db = null;
  let creds = {};
  let meta = {};
  let integrations = {};
  let otp_state = {};
  let demo_access;
  for (const row of res.rows) {
    if (row.key === "db") db = row.value;
    if (row.key === "creds" && row.value && typeof row.value === "object") {
      creds = row.value;
    }
    if (row.key === "meta" && row.value && typeof row.value === "object") {
      meta = row.value;
    }
    if (row.key === "integrations" && row.value && typeof row.value === "object") {
      integrations = row.value;
    }
    if (row.key === "otp_state" && row.value && typeof row.value === "object") {
      otp_state = row.value;
    }
    if (row.key === "demo_access" && row.value && typeof row.value === "object") {
      demo_access = row.value;
    }
  }
  if (!db) return null;
  return { db, creds, meta, integrations, otp_state, demo_access };
}
async function loadOrCreatePgSecret(key, generatedValue) {
  if (!isPgEnabled()) return generatedValue;
  await ensureSchema();
  const p = getPool();
  await p.query(
    `INSERT INTO taqvion_hms_kv (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO NOTHING`,
    [key, JSON.stringify({ secret: generatedValue })]
  );
  const res = await p.query(
    `SELECT value FROM taqvion_hms_kv WHERE key = $1`,
    [key]
  );
  return res.rows[0]?.value?.secret || generatedValue;
}
async function savePgEntries(entries) {
  if (!isPgEnabled() || entries.length === 0) return;
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    for (const entry of entries) {
      await client.query(
        `INSERT INTO taqvion_hms_kv (key, value, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key)
         DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [entry.key, JSON.stringify(entry.value)]
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// server/aiService.ts
import { GoogleGenAI } from "@google/genai";

// server/hmsKnowledge.ts
function detectLanguage(text, explicit) {
  if (explicit === "gu" || explicit === "gu-IN") return "gu";
  if (explicit === "hi" || explicit === "hi-IN") return "hi";
  if (explicit === "en" || explicit === "en-IN") {
    if (/[\u0A80-\u0AFF]/.test(text)) return "gu";
    if (/[\u0900-\u097F]/.test(text)) return "hi";
    return "en";
  }
  if (/[\u0A80-\u0AFF]/.test(text)) return "gu";
  if (/[\u0900-\u097F]/.test(text)) return "hi";
  return "en";
}
var VERIFIED_HMS_TOPICS = [
  {
    id: "patient_registration",
    route: "/patients",
    menuLabel: "Patient Directory",
    keywords: [
      "patient registration",
      "register patient",
      "new patient",
      "uhid",
      "consent",
      "\u0930\u091C\u093F\u0938\u094D\u091F\u094D\u0930\u0947\u0936\u0928",
      "\u092A\u0902\u091C\u0940\u0915\u0930\u0923",
      "\u0928\u092F\u093E \u092E\u0930\u0940\u091C",
      "\u0AB0\u0A9C\u0ABF\u0AB8\u0ACD\u0A9F\u0ACD\u0AB0\u0AC7\u0AB6\u0AA8",
      "\u0AA8\u0ACB\u0A82\u0AA7\u0AA3\u0AC0",
      "\u0AA8\u0AB5\u0ACB \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0",
      "\u0AAA\u0AC7\u0AB6\u0AA8\u0ACD\u0A9F"
    ],
    answer: {
      en: [
        "Verified Patient Registration Workflow (Menu: Patient Directory \u2192 /patients):",
        "1. Confirm the active hospital/branch in the top bar before creating any record.",
        '2. Open "Patient Directory" (/patients) and search by mobile/UHID/name first to avoid duplicates.',
        '3. Click "Register Patient" to enter demographics, mobile number, and ABHA details (optional).',
        "4. Capture patient registration consent before saving; the system generates the hospital-scoped UHID automatically.",
        '5. After saving, proceed to "OPD & Appointments" (/opd/appointments) to book a visit slot.'
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u0930\u094B\u0917\u0940 \u092A\u0902\u091C\u0940\u0915\u0930\u0923 \u092A\u094D\u0930\u0915\u094D\u0930\u093F\u092F\u093E (\u092E\u0947\u0928\u0942: \u0930\u094B\u0917\u0940 \u0928\u093F\u0930\u094D\u0926\u0947\u0936\u093F\u0915\u093E \u2192 /patients):",
        "1. \u0928\u092F\u093E \u0930\u093F\u0915\u0949\u0930\u094D\u0921 \u092C\u0928\u093E\u0928\u0947 \u0938\u0947 \u092A\u0939\u0932\u0947 \u090A\u092A\u0930 \u092C\u093E\u0930 \u092E\u0947\u0902 \u0938\u0915\u094D\u0930\u093F\u092F \u0905\u0938\u094D\u092A\u0924\u093E\u0932/\u0936\u093E\u0916\u093E \u0915\u0940 \u092A\u0941\u0937\u094D\u091F\u093F \u0915\u0930\u0947\u0902\u0964",
        '2. "\u0930\u094B\u0917\u0940 \u0928\u093F\u0930\u094D\u0926\u0947\u0936\u093F\u0915\u093E" (/patients) \u0916\u094B\u0932\u0947\u0902 \u0914\u0930 \u0921\u0941\u092A\u094D\u0932\u0940\u0915\u0947\u091F \u0938\u0947 \u092C\u091A\u0928\u0947 \u0915\u0947 \u0932\u093F\u090F \u092A\u0939\u0932\u0947 \u092E\u094B\u092C\u093E\u0907\u0932, UHID \u092F\u093E \u0928\u093E\u092E \u0938\u0947 \u0916\u094B\u091C\u0947\u0902\u0964',
        "3. \u0928\u092F\u093E \u092A\u0902\u091C\u0940\u0915\u0930\u0923 \u0916\u094B\u0932\u0915\u0930 \u092E\u0930\u0940\u091C \u0915\u093E \u0935\u093F\u0935\u0930\u0923, \u092E\u094B\u092C\u093E\u0907\u0932 \u0928\u0902\u092C\u0930 \u0914\u0930 ABHA (\u0935\u0948\u0915\u0932\u094D\u092A\u093F\u0915) \u0926\u0930\u094D\u091C \u0915\u0930\u0947\u0902\u0964",
        "4. \u0938\u0947\u0935 \u0915\u0930\u0928\u0947 \u0938\u0947 \u092A\u0939\u0932\u0947 \u0930\u094B\u0917\u0940 \u0915\u0940 \u0938\u0939\u092E\u0924\u093F (consent) \u0926\u0930\u094D\u091C \u0915\u0930\u0947\u0902; \u0938\u093F\u0938\u094D\u091F\u092E \u0938\u094D\u0935\u0924\u0903 \u0905\u0938\u094D\u092A\u0924\u093E\u0932-\u0935\u093E\u0930 UHID \u092C\u0928\u093E\u0924\u093E \u0939\u0948\u0964",
        '5. \u0907\u0938\u0915\u0947 \u092C\u093E\u0926 "\u0913\u092A\u0940\u0921\u0940 \u0914\u0930 \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F" (/opd/appointments) \u0938\u0947 \u0938\u094D\u0932\u0949\u091F \u092C\u0941\u0915 \u0915\u0930\u0947\u0902\u0964'
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AB0\u0A9C\u0ABF\u0AB8\u0ACD\u0A9F\u0ACD\u0AB0\u0AC7\u0AB6\u0AA8 \u0AAA\u0ACD\u0AB0\u0A95\u0ACD\u0AB0\u0ABF\u0AAF\u0ABE (\u0AAE\u0AC7\u0AA8\u0AC2: \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AA1\u0ABF\u0AB0\u0AC7\u0A95\u0ACD\u0A9F\u0AB0\u0AC0 \u2192 /patients):",
        "1. \u0AA8\u0AB5\u0ACB \u0AB0\u0AC7\u0A95\u0ACB\u0AB0\u0ACD\u0AA1 \u0AAC\u0AA8\u0ABE\u0AB5\u0AA4\u0ABE \u0AAA\u0AB9\u0AC7\u0AB2\u0ABE \u0A9F\u0ACB\u0AAA \u0AAC\u0ABE\u0AB0\u0AAE\u0ABE\u0A82 \u0AB8\u0A95\u0ACD\u0AB0\u0ABF\u0AAF \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2/\u0AAC\u0ACD\u0AB0\u0ABE\u0AA8\u0ACD\u0A9A\u0AA8\u0AC0 \u0A96\u0ABE\u0AA4\u0AB0\u0AC0 \u0A95\u0AB0\u0ACB.",
        '2. "\u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AA1\u0ABF\u0AB0\u0AC7\u0A95\u0ACD\u0A9F\u0AB0\u0AC0" (/patients) \u0A96\u0ACB\u0AB2\u0ACB \u0A85\u0AA8\u0AC7 \u0AA1\u0AC1\u0AAA\u0ACD\u0AB2\u0ABF\u0A95\u0AC7\u0A9F \u0A9F\u0ABE\u0AB3\u0AB5\u0ABE \u0AAA\u0AB9\u0AC7\u0AB2\u0ABE \u0AAE\u0ACB\u0AAC\u0ABE\u0A87\u0AB2, UHID \u0A85\u0AA5\u0AB5\u0ABE \u0AA8\u0ABE\u0AAE\u0AA5\u0AC0 \u0AB6\u0ACB\u0AA7\u0ACB.',
        "3. \u0AA8\u0AB5\u0AC1\u0A82 \u0AB0\u0A9C\u0ABF\u0AB8\u0ACD\u0A9F\u0ACD\u0AB0\u0AC7\u0AB6\u0AA8 \u0A96\u0ACB\u0AB2\u0AC0\u0AA8\u0AC7 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0\u0AA8\u0AC0 \u0AB5\u0ABF\u0A97\u0AA4\u0ACB, \u0AAE\u0ACB\u0AAC\u0ABE\u0A87\u0AB2 \u0AA8\u0A82\u0AAC\u0AB0 \u0A85\u0AA8\u0AC7 ABHA (\u0AB5\u0AC8\u0A95\u0AB2\u0ACD\u0AAA\u0ABF\u0A95) \u0AAD\u0AB0\u0ACB.",
        "4. \u0AB8\u0AC7\u0AB5 \u0A95\u0AB0\u0AA4\u0ABE \u0AAA\u0AB9\u0AC7\u0AB2\u0ABE \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0\u0AA8\u0AC0 \u0AB8\u0A82\u0AAE\u0AA4\u0ABF (consent) \u0AA8\u0ACB\u0A82\u0AA7\u0ACB; \u0AB8\u0ABF\u0AB8\u0ACD\u0A9F\u0AAE \u0A86\u0AAA\u0ACB\u0A86\u0AAA \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2-\u0AB5\u0ABE\u0AB0 UHID \u0A9C\u0AA8\u0AB0\u0AC7\u0A9F \u0A95\u0AB0\u0AC7 \u0A9B\u0AC7.",
        '5. \u0AA4\u0ACD\u0AAF\u0ABE\u0AB0\u0AAC\u0ABE\u0AA6 "\u0A93\u0AAA\u0AC0\u0AA1\u0AC0 \u0A85\u0AA8\u0AC7 \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F" (/opd/appointments) \u0AAE\u0ABE\u0A82\u0AA5\u0AC0 \u0AB8\u0ACD\u0AB2\u0ACB\u0A9F \u0AAC\u0AC1\u0A95 \u0A95\u0AB0\u0ACB.'
      ].join("\n")
    }
  },
  {
    id: "store_item_creation",
    route: "/store",
    menuLabel: "Central Store \u2192 Item Master",
    keywords: [
      "store item",
      "item master",
      "central store",
      "add item",
      "create item",
      "medicine item",
      "new medicine",
      "manufacturer",
      "brand",
      "inventory",
      "\u0938\u094D\u091F\u094B\u0930 \u0906\u0907\u091F\u092E",
      "\u0906\u0907\u091F\u092E \u092E\u093E\u0938\u094D\u091F\u0930",
      "\u0938\u0947\u0902\u091F\u094D\u0930\u0932 \u0938\u094D\u091F\u094B\u0930",
      "\u0AB8\u0ACD\u0A9F\u0ACB\u0AB0 \u0A86\u0A87\u0A9F\u0AAE",
      "\u0A86\u0A87\u0A9F\u0AAE \u0AAE\u0ABE\u0AB8\u0ACD\u0A9F\u0AB0",
      "\u0AB8\u0AC7\u0AA8\u0ACD\u0A9F\u0ACD\u0AB0\u0AB2 \u0AB8\u0ACD\u0A9F\u0ACB\u0AB0",
      "\u0AA8\u0AB5\u0AC0 medicine item",
      "item \u0A95\u0AC7\u0AB5\u0AC0 \u0AB0\u0AC0\u0AA4\u0AC7 add"
    ],
    answer: {
      en: [
        'Verified Central Store Item Creation (Menu: Central Store \u2192 /store \u2192 tab "Item Master"):',
        '1. Open "Central Store" (/store) with an authorized store/admin/owner role.',
        '2. Switch to the "Item Master" tab ("Central Store Item Master").',
        "3. Click to add a new Store Item and fill code, name, category, unit, Manufacturer / Brand, GST/reorder levels, and active status.",
        "4. Save the item. Once active in Item Master, it becomes selectable for indents, purchase orders, and stock receipts.",
        "5. I cannot confirm whether a specific item already exists in your live DB; check Item Master directly."
      ].join("\n"),
      hi: [
        '\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u0938\u0947\u0902\u091F\u094D\u0930\u0932 \u0938\u094D\u091F\u094B\u0930 \u0906\u0907\u091F\u092E \u092C\u0928\u093E\u0928\u093E (\u092E\u0947\u0928\u0942: \u0938\u0947\u0902\u091F\u094D\u0930\u0932 \u0938\u094D\u091F\u094B\u0930 \u2192 /store \u2192 \u091F\u0948\u092C "Item Master"):',
        '1. \u0905\u0927\u093F\u0915\u0943\u0924 \u0938\u094D\u091F\u094B\u0930/\u090F\u0921\u092E\u093F\u0928/\u0913\u0928\u0930 \u092D\u0942\u092E\u093F\u0915\u093E \u0938\u0947 "\u0938\u0947\u0902\u091F\u094D\u0930\u0932 \u0938\u094D\u091F\u094B\u0930" (/store) \u0916\u094B\u0932\u0947\u0902\u0964',
        '2. "Item Master" \u091F\u0948\u092C \u091A\u0941\u0928\u0947\u0902\u0964',
        "3. \u0928\u092F\u093E \u0906\u0907\u091F\u092E \u091C\u094B\u0921\u093C\u0915\u0930 \u0915\u094B\u0921, \u0928\u093E\u092E, \u0936\u094D\u0930\u0947\u0923\u0940, \u092F\u0942\u0928\u093F\u091F, Manufacturer / Brand, \u0930\u0940\u0911\u0930\u094D\u0921\u0930 \u0938\u094D\u0924\u0930 \u0914\u0930 \u0938\u0915\u094D\u0930\u093F\u092F \u0938\u094D\u0925\u093F\u0924\u093F \u092D\u0930\u0947\u0902\u0964",
        "4. \u0906\u0907\u091F\u092E \u0938\u0947\u0935 \u0915\u0930\u0947\u0902; \u0938\u0915\u094D\u0930\u093F\u092F \u0939\u094B\u0928\u0947 \u0915\u0947 \u092C\u093E\u0926 \u092F\u0939 \u0907\u0902\u0921\u0947\u0902\u091F \u0914\u0930 \u0916\u0930\u0940\u0926 \u092A\u094D\u0930\u0915\u094D\u0930\u093F\u092F\u093E \u092E\u0947\u0902 \u0909\u092A\u0932\u092C\u094D\u0927 \u0939\u094B\u0917\u093E\u0964"
      ].join("\n"),
      gu: [
        '\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AB8\u0AC7\u0AA8\u0ACD\u0A9F\u0ACD\u0AB0\u0AB2 \u0AB8\u0ACD\u0A9F\u0ACB\u0AB0 \u0A86\u0A87\u0A9F\u0AAE \u0AAC\u0AA8\u0ABE\u0AB5\u0AB5\u0AC0 (\u0AAE\u0AC7\u0AA8\u0AC2: \u0AB8\u0AC7\u0AA8\u0ACD\u0A9F\u0ACD\u0AB0\u0AB2 \u0AB8\u0ACD\u0A9F\u0ACB\u0AB0 \u2192 /store \u2192 \u0A9F\u0AC7\u0AAC "Item Master"):',
        '1. \u0A85\u0AA7\u0ABF\u0A95\u0AC3\u0AA4 \u0AB8\u0ACD\u0A9F\u0ACB\u0AB0/\u0A8F\u0AA1\u0AAE\u0ABF\u0AA8/\u0A93\u0AA8\u0AB0 \u0AAD\u0AC2\u0AAE\u0ABF\u0A95\u0ABE\u0AA5\u0AC0 "\u0AB8\u0AC7\u0AA8\u0ACD\u0A9F\u0ACD\u0AB0\u0AB2 \u0AB8\u0ACD\u0A9F\u0ACB\u0AB0" (/store) \u0A96\u0ACB\u0AB2\u0ACB.',
        '2. "Item Master" \u0A9F\u0AC7\u0AAC \u0AAA\u0AB8\u0A82\u0AA6 \u0A95\u0AB0\u0ACB.',
        "3. \u0AA8\u0AB5\u0AC0 \u0A86\u0A87\u0A9F\u0AAE \u0A89\u0AAE\u0AC7\u0AB0\u0AC0\u0AA8\u0AC7 \u0A95\u0ACB\u0AA1, \u0AA8\u0ABE\u0AAE, \u0A95\u0AC7\u0A9F\u0AC7\u0A97\u0AB0\u0AC0, \u0AAF\u0AC1\u0AA8\u0ABF\u0A9F, Manufacturer / Brand, \u0AB0\u0AC0\u0A93\u0AB0\u0ACD\u0AA1\u0AB0 \u0AB2\u0AC7\u0AB5\u0AB2 \u0A85\u0AA8\u0AC7 \u0AB8\u0A95\u0ACD\u0AB0\u0ABF\u0AAF \u0AB8\u0ACD\u0AA5\u0ABF\u0AA4\u0ABF \u0AAD\u0AB0\u0ACB.",
        "4. \u0A86\u0A87\u0A9F\u0AAE \u0AB8\u0AC7\u0AB5 \u0A95\u0AB0\u0ACB; \u0AB8\u0A95\u0ACD\u0AB0\u0ABF\u0AAF \u0AA5\u0AAF\u0AC7\u0AB2 \u0A86\u0A87\u0A9F\u0AAE \u0A87\u0AA8\u0ACD\u0AA1\u0AC7\u0AA8\u0ACD\u0A9F \u0A85\u0AA8\u0AC7 \u0AB8\u0ACD\u0A9F\u0ACB\u0A95 \u0AAA\u0ACD\u0AB0\u0A95\u0ACD\u0AB0\u0ABF\u0AAF\u0ABE\u0AAE\u0ABE\u0A82 \u0AAA\u0AB8\u0A82\u0AA6 \u0A95\u0AB0\u0AC0 \u0AB6\u0A95\u0ABE\u0AB6\u0AC7."
      ].join("\n")
    }
  },
  {
    id: "patient_feedback_grievance",
    route: "/support/grievance",
    menuLabel: "Grievance & Feedback",
    keywords: [
      "feedback",
      "grievance",
      "complaint",
      "patient feedback",
      "rating",
      "\u0936\u093F\u0915\u093E\u092F\u0924",
      "\u092A\u094D\u0930\u0924\u093F\u0915\u094D\u0930\u093F\u092F\u093E",
      "\u0AAB\u0AB0\u0ABF\u0AAF\u0ABE\u0AA6",
      "\u0AAA\u0ACD\u0AB0\u0AA4\u0ABF\u0AB8\u0ABE\u0AA6"
    ],
    answer: {
      en: [
        "Verified Patient Feedback & Grievance Workflow (Menu: Grievance & Feedback \u2192 /support/grievance):",
        "1. Patients submit feedback/grievances from the Patient Portal (/portal) scoped to their hospital.",
        '2. Authorized staff review, assign, escalate, and close tickets inside "Grievance & Feedback" (/support/grievance).',
        "3. Every status change and resolution note is tenant/hospital isolated and audit-logged."
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u0936\u093F\u0915\u093E\u092F\u0924 \u090F\u0935\u0902 \u092A\u094D\u0930\u0924\u093F\u0915\u094D\u0930\u093F\u092F\u093E \u092A\u094D\u0930\u0915\u094D\u0930\u093F\u092F\u093E (\u092E\u0947\u0928\u0942: \u0936\u093F\u0915\u093E\u092F\u0924 \u090F\u0935\u0902 \u092A\u094D\u0930\u0924\u093F\u0915\u094D\u0930\u093F\u092F\u093E \u2192 /support/grievance):",
        "1. \u0930\u094B\u0917\u0940 \u0905\u092A\u0928\u0947 \u0905\u0938\u094D\u092A\u0924\u093E\u0932 \u0938\u0947 \u0938\u0902\u092C\u0902\u0927\u093F\u0924 \u092A\u094D\u0930\u0924\u093F\u0915\u094D\u0930\u093F\u092F\u093E/\u0936\u093F\u0915\u093E\u092F\u0924 \u0930\u094B\u0917\u0940 \u092A\u094B\u0930\u094D\u091F\u0932 (/portal) \u0938\u0947 \u0926\u0930\u094D\u091C \u0915\u0930 \u0938\u0915\u0924\u0947 \u0939\u0948\u0902\u0964",
        '2. \u0905\u0927\u093F\u0915\u0943\u0924 \u0938\u094D\u091F\u093E\u092B "\u0936\u093F\u0915\u093E\u092F\u0924 \u090F\u0935\u0902 \u092A\u094D\u0930\u0924\u093F\u0915\u094D\u0930\u093F\u092F\u093E" (/support/grievance) \u092E\u0947\u0902 \u091F\u093F\u0915\u091F \u0915\u0940 \u0938\u092E\u0940\u0915\u094D\u0937\u093E, \u0905\u0938\u093E\u0907\u0928 \u0914\u0930 \u0938\u092E\u093E\u0927\u093E\u0928 \u0915\u0930\u0924\u0947 \u0939\u0948\u0902\u0964'
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AAB\u0AB0\u0ABF\u0AAF\u0ABE\u0AA6 \u0A85\u0AA8\u0AC7 \u0AAA\u0ACD\u0AB0\u0AA4\u0ABF\u0AB8\u0ABE\u0AA6 \u0AAA\u0ACD\u0AB0\u0A95\u0ACD\u0AB0\u0ABF\u0AAF\u0ABE (\u0AAE\u0AC7\u0AA8\u0AC2: \u0AAB\u0AB0\u0ABF\u0AAF\u0ABE\u0AA6 \u0A85\u0AA8\u0AC7 \u0AAA\u0ACD\u0AB0\u0AA4\u0ABF\u0AB8\u0ABE\u0AA6 \u2192 /support/grievance):",
        "1. \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0\u0A93 \u0AAA\u0ACB\u0AA4\u0ABE\u0AA8\u0AC0 \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2 \u0AAE\u0ABE\u0A9F\u0AC7 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2 (/portal) \u0AAE\u0ABE\u0A82\u0AA5\u0AC0 \u0AAA\u0ACD\u0AB0\u0AA4\u0ABF\u0AB8\u0ABE\u0AA6/\u0AAB\u0AB0\u0ABF\u0AAF\u0ABE\u0AA6 \u0AAE\u0ACB\u0A95\u0AB2\u0AC0 \u0AB6\u0A95\u0AC7 \u0A9B\u0AC7.",
        '2. \u0A85\u0AA7\u0ABF\u0A95\u0AC3\u0AA4 \u0AB8\u0ACD\u0A9F\u0ABE\u0AAB "\u0AAB\u0AB0\u0ABF\u0AAF\u0ABE\u0AA6 \u0A85\u0AA8\u0AC7 \u0AAA\u0ACD\u0AB0\u0AA4\u0ABF\u0AB8\u0ABE\u0AA6" (/support/grievance) \u0AAE\u0ABE\u0A82 \u0A9F\u0ABF\u0A95\u0ABF\u0A9F\u0AA8\u0AC0 \u0AB8\u0AAE\u0AC0\u0A95\u0ACD\u0AB7\u0ABE \u0A85\u0AA8\u0AC7 \u0AA8\u0ABF\u0AB0\u0ABE\u0A95\u0AB0\u0AA3 \u0A95\u0AB0\u0AC7 \u0A9B\u0AC7.'
      ].join("\n")
    }
  },
  {
    id: "hospital_profile",
    route: "/admin/organization",
    menuLabel: "Hospitals, Depts & Beds",
    keywords: [
      "hospital profile",
      "organization",
      "branch",
      "department",
      "ward",
      "bed",
      "\u0905\u0938\u094D\u092A\u0924\u093E\u0932 \u092A\u094D\u0930\u094B\u092B\u093E\u0907\u0932",
      "\u0935\u093F\u092D\u093E\u0917",
      "\u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2 \u0AAA\u0ACD\u0AB0\u0ACB\u0AAB\u0ABE\u0A87\u0AB2",
      "\u0AB5\u0ABF\u0AAD\u0ABE\u0A97"
    ],
    answer: {
      en: [
        "Verified Hospital Profile & Organization Setup (Menu: Hospitals, Depts & Beds \u2192 /admin/organization):",
        '1. Open "Hospitals, Depts & Beds" (/admin/organization) with Admin/Owner access.',
        "2. Update hospital profile, branches, departments, wards, and beds scoped to your tenant.",
        '3. For logo, theme branding, WhatsApp Cloud API, Google Meet, or Payment QR settings, open "Branding & Integrations" (/admin/branding).'
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u0905\u0938\u094D\u092A\u0924\u093E\u0932 \u092A\u094D\u0930\u094B\u092B\u093E\u0907\u0932 \u0938\u0947\u091F\u0905\u092A (\u092E\u0947\u0928\u0942: \u0905\u0938\u094D\u092A\u0924\u093E\u0932, \u0935\u093F\u092D\u093E\u0917 \u0914\u0930 \u092C\u0947\u0921 \u2192 /admin/organization):",
        '1. \u090F\u0921\u092E\u093F\u0928/\u0913\u0928\u0930 \u092D\u0942\u092E\u093F\u0915\u093E \u0938\u0947 "\u0905\u0938\u094D\u092A\u0924\u093E\u0932, \u0935\u093F\u092D\u093E\u0917 \u0914\u0930 \u092C\u0947\u0921" (/admin/organization) \u0916\u094B\u0932\u0947\u0902\u0964',
        "2. \u0905\u0938\u094D\u092A\u0924\u093E\u0932 \u092A\u094D\u0930\u094B\u092B\u093E\u0907\u0932, \u0936\u093E\u0916\u093E\u090F\u0902, \u0935\u093F\u092D\u093E\u0917, \u0935\u093E\u0930\u094D\u0921 \u0914\u0930 \u092C\u0947\u0921 \u0905\u092A\u0921\u0947\u091F \u0915\u0930\u0947\u0902\u0964",
        '3. \u0932\u094B\u0917\u094B, \u0935\u094D\u0939\u093E\u091F\u094D\u0938\u090F\u092A, \u0917\u0942\u0917\u0932 \u092E\u0940\u091F \u0914\u0930 \u092A\u0947\u092E\u0947\u0902\u091F QR \u0915\u0947 \u0932\u093F\u090F "\u092C\u094D\u0930\u093E\u0902\u0921\u093F\u0902\u0917 \u0935 \u0907\u0902\u091F\u0940\u0917\u094D\u0930\u0947\u0936\u0928" (/admin/branding) \u0916\u094B\u0932\u0947\u0902\u0964'
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2 \u0AAA\u0ACD\u0AB0\u0ACB\u0AAB\u0ABE\u0A87\u0AB2 \u0AB8\u0AC7\u0A9F\u0A85\u0AAA (\u0AAE\u0AC7\u0AA8\u0AC2: \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2, \u0AB5\u0ABF\u0AAD\u0ABE\u0A97 \u0A85\u0AA8\u0AC7 \u0AAC\u0AC7\u0AA1 \u2192 /admin/organization):",
        '1. \u0A8F\u0AA1\u0AAE\u0ABF\u0AA8/\u0A93\u0AA8\u0AB0 \u0AAD\u0AC2\u0AAE\u0ABF\u0A95\u0ABE\u0AA5\u0AC0 "\u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2, \u0AB5\u0ABF\u0AAD\u0ABE\u0A97 \u0A85\u0AA8\u0AC7 \u0AAC\u0AC7\u0AA1" (/admin/organization) \u0A96\u0ACB\u0AB2\u0ACB.',
        "2. \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2 \u0AAA\u0ACD\u0AB0\u0ACB\u0AAB\u0ABE\u0A87\u0AB2, \u0AAC\u0ACD\u0AB0\u0ABE\u0AA8\u0ACD\u0A9A, \u0AB5\u0ABF\u0AAD\u0ABE\u0A97, \u0AB5\u0ACB\u0AB0\u0ACD\u0AA1 \u0A85\u0AA8\u0AC7 \u0AAC\u0AC7\u0AA1 \u0A85\u0AAA\u0AA1\u0AC7\u0A9F \u0A95\u0AB0\u0ACB.",
        '3. \u0AB2\u0ACB\u0A97\u0ACB, \u0AB5\u0ACB\u0A9F\u0ACD\u0AB8\u0A8F\u0AAA, \u0A97\u0AC2\u0A97\u0AB2 \u0AAE\u0AC0\u0A9F \u0A85\u0AA8\u0AC7 \u0AAA\u0AC7\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F QR \u0AAE\u0ABE\u0A9F\u0AC7 "\u0AAC\u0ACD\u0AB0\u0ABE\u0AA8\u0ACD\u0AA1\u0ABF\u0A82\u0A97 \u0A85\u0AA8\u0AC7 \u0A87\u0AA8\u0ACD\u0A9F\u0ABF\u0A97\u0ACD\u0AB0\u0AC7\u0AB6\u0AA8" (/admin/branding) \u0A96\u0ACB\u0AB2\u0ACB.'
      ].join("\n")
    }
  },
  {
    id: "hospital_logo_and_qr",
    route: "/admin/branding",
    menuLabel: "Branding & Integrations",
    keywords: [
      "hospital logo",
      "upload logo",
      "branding",
      "payment qr",
      "hospital qr",
      "upi qr",
      "logo",
      "\u0932\u094B\u0917\u094B",
      "\u092C\u094D\u0930\u093E\u0902\u0921\u093F\u0902\u0917",
      "\u0915\u094D\u092F\u0942\u0906\u0930",
      "\u0AB2\u0ACB\u0A97\u0ACB",
      "\u0AAC\u0ACD\u0AB0\u0ABE\u0AA8\u0ACD\u0AA1\u0ABF\u0A82\u0A97"
    ],
    answer: {
      en: [
        "Verified Hospital Logo & Payment QR Setup (Menu: Branding & Integrations \u2192 /admin/branding):",
        '\u2022 Hospital Logo: Open "Branding & Integrations" (/admin/branding) \u2192 "Logo & Branding" tab to upload and save your hospital logo (applies hospital-wise to headers, bills, and PDFs).',
        '\u2022 Billing & Payment QR: In the same screen (/admin/branding), switch to the "Billing & Payment QR" tab to configure the hospital UPI/payment QR used during billing.',
        "\u2022 WhatsApp Cloud API and Google Meet modes are also isolated per hospital on this page."
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u0905\u0938\u094D\u092A\u0924\u093E\u0932 \u0932\u094B\u0917\u094B \u0914\u0930 \u092A\u0947\u092E\u0947\u0902\u091F QR \u0938\u0947\u091F\u0905\u092A (\u092E\u0947\u0928\u0942: \u092C\u094D\u0930\u093E\u0902\u0921\u093F\u0902\u0917 \u0935 \u0907\u0902\u091F\u0940\u0917\u094D\u0930\u0947\u0936\u0928 \u2192 /admin/branding):",
        '\u2022 \u0905\u0938\u094D\u092A\u0924\u093E\u0932 \u0932\u094B\u0917\u094B: "\u092C\u094D\u0930\u093E\u0902\u0921\u093F\u0902\u0917 \u0935 \u0907\u0902\u091F\u0940\u0917\u094D\u0930\u0947\u0936\u0928" (/admin/branding) \u092E\u0947\u0902 "Logo & Branding" \u091F\u0948\u092C \u0938\u0947 \u0932\u094B\u0917\u094B \u0905\u092A\u0932\u094B\u0921 \u0915\u0930\u0915\u0947 \u0938\u0947\u0935 \u0915\u0930\u0947\u0902\u0964',
        '\u2022 \u092A\u0947\u092E\u0947\u0902\u091F QR: \u0909\u0938\u0940 \u092A\u0947\u091C \u092A\u0930 "Billing & Payment QR" \u091F\u0948\u092C \u0938\u0947 \u0905\u0938\u094D\u092A\u0924\u093E\u0932 \u0915\u093E UPI/\u092A\u0947\u092E\u0947\u0902\u091F QR \u0938\u0947\u091F \u0915\u0930\u0947\u0902\u0964'
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2 \u0AB2\u0ACB\u0A97\u0ACB \u0A85\u0AA8\u0AC7 \u0AAA\u0AC7\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F QR \u0AB8\u0AC7\u0A9F\u0A85\u0AAA (\u0AAE\u0AC7\u0AA8\u0AC2: \u0AAC\u0ACD\u0AB0\u0ABE\u0AA8\u0ACD\u0AA1\u0ABF\u0A82\u0A97 \u0A85\u0AA8\u0AC7 \u0A87\u0AA8\u0ACD\u0A9F\u0ABF\u0A97\u0ACD\u0AB0\u0AC7\u0AB6\u0AA8 \u2192 /admin/branding):",
        '\u2022 \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2 \u0AB2\u0ACB\u0A97\u0ACB: "\u0AAC\u0ACD\u0AB0\u0ABE\u0AA8\u0ACD\u0AA1\u0ABF\u0A82\u0A97 \u0A85\u0AA8\u0AC7 \u0A87\u0AA8\u0ACD\u0A9F\u0ABF\u0A97\u0ACD\u0AB0\u0AC7\u0AB6\u0AA8" (/admin/branding) \u0AAE\u0ABE\u0A82 "Logo & Branding" \u0A9F\u0AC7\u0AAC\u0AA5\u0AC0 \u0AB2\u0ACB\u0A97\u0ACB \u0A85\u0AAA\u0AB2\u0ACB\u0AA1 \u0A95\u0AB0\u0AC0 \u0AB8\u0AC7\u0AB5 \u0A95\u0AB0\u0ACB.',
        '\u2022 \u0AAA\u0AC7\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F QR: \u0AA4\u0AC7 \u0A9C \u0AAA\u0AC7\u0A9C \u0AAA\u0AB0 "Billing & Payment QR" \u0A9F\u0AC7\u0AAC\u0AA5\u0AC0 \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2\u0AA8\u0ACB UPI/\u0AAA\u0AC7\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F QR \u0AB8\u0AC7\u0A9F \u0A95\u0AB0\u0ACB.'
      ].join("\n")
    }
  },
  {
    id: "doctor_creation_and_visibility",
    route: "/admin/users-roles",
    menuLabel: "Users & Role Matrix + Doctor Schedules",
    keywords: [
      "create doctor",
      "add doctor",
      "doctor visibility",
      "doctor not showing",
      "doctor missing",
      "doctor schedule",
      "role permissions",
      "role matrix",
      "permissions",
      "\u0921\u0949\u0915\u094D\u091F\u0930 \u0915\u0948\u0938\u0947 \u091C\u094B\u0921\u093C\u0947\u0902",
      "\u0921\u0949\u0915\u094D\u091F\u0930 \u0936\u0947\u0921\u094D\u092F\u0942\u0932",
      "\u092D\u0942\u092E\u093F\u0915\u093E\u090F\u0902",
      "\u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0A95\u0AC7\u0AB5\u0AC0 \u0AB0\u0AC0\u0AA4\u0AC7 \u0A89\u0AAE\u0AC7\u0AB0\u0AB5\u0ABE",
      "\u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0AB6\u0AC7\u0AA1\u0ACD\u0AAF\u0AC2\u0AB2",
      "\u0AAD\u0AC2\u0AAE\u0ABF\u0A95\u0ABE\u0A93"
    ],
    answer: {
      en: [
        "Verified Doctor Setup, Visibility & Role Permissions:",
        '1. Create Doctor User & Permissions: Open "Users & Role Matrix" (/admin/users-roles) and assign the Doctor role, active status, hospital/branch membership, and required permissions.',
        '2. Configure OPD / Teleconsult Visibility: Open "Doctor Schedules" (/opd/schedules) and configure active schedules/slots for the selected hospital/branch.',
        "3. If a doctor is missing from appointment selection, verify: (a) active user status, (b) matching hospital/branch assignment, (c) active OPD or teleconsult schedule on the selected date.",
        '4. For Telemedicine Google Meet bookings, also configure the doctor\u2019s personal Google Meet URL under "Branding & Integrations" (/admin/branding) or Telemedicine doctor links.'
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u0921\u0949\u0915\u094D\u091F\u0930 \u0938\u0947\u091F\u0905\u092A, \u0926\u0943\u0936\u094D\u092F\u0924\u093E \u0914\u0930 \u092D\u0942\u092E\u093F\u0915\u093E \u0905\u0928\u0941\u092E\u0924\u093F\u092F\u093E\u0902:",
        '1. "\u0909\u092A\u092F\u094B\u0917\u0915\u0930\u094D\u0924\u093E \u0914\u0930 \u092D\u0942\u092E\u093F\u0915\u093E\u090F\u0902" (/admin/users-roles) \u092E\u0947\u0902 \u0921\u0949\u0915\u094D\u091F\u0930 \u0916\u093E\u0924\u093E \u092C\u0928\u093E\u090F\u0902, \u0938\u0915\u094D\u0930\u093F\u092F \u0905\u0938\u094D\u092A\u0924\u093E\u0932/\u0936\u093E\u0916\u093E \u091C\u094B\u0921\u093C\u0947\u0902 \u0914\u0930 \u092D\u0942\u092E\u093F\u0915\u093E \u0905\u0928\u0941\u092E\u0924\u093F\u092F\u093E\u0902 \u0938\u0947\u091F \u0915\u0930\u0947\u0902\u0964',
        '2. "\u0921\u0949\u0915\u094D\u091F\u0930 \u0936\u0947\u0921\u094D\u092F\u0942\u0932" (/opd/schedules) \u092E\u0947\u0902 OPD/\u091F\u0947\u0932\u0940\u0915\u0902\u0938\u0932\u094D\u091F \u0938\u094D\u0932\u0949\u091F \u0938\u0915\u094D\u0930\u093F\u092F \u0915\u0930\u0947\u0902\u0964',
        "3. \u092F\u0926\u093F \u0921\u0949\u0915\u094D\u091F\u0930 \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F \u0938\u0942\u091A\u0940 \u092E\u0947\u0902 \u0928 \u0926\u093F\u0916\u0947\u0902 \u0924\u094B \u091C\u093E\u0902\u091A\u0947\u0902: \u0938\u0915\u094D\u0930\u093F\u092F \u0938\u094D\u0925\u093F\u0924\u093F, \u0938\u0939\u0940 \u0905\u0938\u094D\u092A\u0924\u093E\u0932/\u0936\u093E\u0916\u093E, \u0914\u0930 \u091A\u0941\u0928\u0940 \u0917\u0908 \u0924\u093E\u0930\u0940\u0916 \u0915\u093E \u0938\u0915\u094D\u0930\u093F\u092F \u0936\u0947\u0921\u094D\u092F\u0942\u0932\u0964"
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0AB8\u0AC7\u0A9F\u0A85\u0AAA, \u0AA6\u0AC3\u0AB6\u0ACD\u0AAF\u0AA4\u0ABE \u0A85\u0AA8\u0AC7 \u0AAD\u0AC2\u0AAE\u0ABF\u0A95\u0ABE \u0AAA\u0AB0\u0AB5\u0ABE\u0AA8\u0A97\u0AC0\u0A93:",
        '1. "\u0AB5\u0AAA\u0AB0\u0ABE\u0AB6\u0A95\u0AB0\u0ACD\u0AA4\u0ABE\u0A93 \u0A85\u0AA8\u0AC7 \u0AAD\u0AC2\u0AAE\u0ABF\u0A95\u0ABE\u0A93" (/admin/users-roles) \u0AAE\u0ABE\u0A82 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0A8F\u0A95\u0ABE\u0A89\u0AA8\u0ACD\u0A9F \u0AAC\u0AA8\u0ABE\u0AB5\u0ACB, \u0AB8\u0A95\u0ACD\u0AB0\u0ABF\u0AAF \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2/\u0AAC\u0ACD\u0AB0\u0ABE\u0AA8\u0ACD\u0A9A \u0A85\u0AA8\u0AC7 \u0AAA\u0AB0\u0AB5\u0ABE\u0AA8\u0A97\u0AC0\u0A93 \u0AB8\u0AC7\u0A9F \u0A95\u0AB0\u0ACB.',
        '2. "\u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0AB6\u0AC7\u0AA1\u0ACD\u0AAF\u0AC2\u0AB2" (/opd/schedules) \u0AAE\u0ABE\u0A82 OPD/\u0A9F\u0AC7\u0AB2\u0ABF\u0AAE\u0AC7\u0AA1\u0ABF\u0AB8\u0ABF\u0AA8 \u0AB8\u0ACD\u0AB2\u0ACB\u0A9F \u0AB8\u0A95\u0ACD\u0AB0\u0ABF\u0AAF \u0A95\u0AB0\u0ACB.',
        "3. \u0A9C\u0ACB \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F \u0AAF\u0ABE\u0AA6\u0AC0\u0AAE\u0ABE\u0A82 \u0AA8 \u0AA6\u0AC7\u0A96\u0ABE\u0AAF \u0AA4\u0ACB \u0AA4\u0AAA\u0ABE\u0AB8\u0ACB: \u0AB8\u0A95\u0ACD\u0AB0\u0ABF\u0AAF \u0AB8\u0ACD\u0AA5\u0ABF\u0AA4\u0ABF, \u0AB8\u0ABE\u0A9A\u0AC0 \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2/\u0AAC\u0ACD\u0AB0\u0ABE\u0AA8\u0ACD\u0A9A \u0A85\u0AA8\u0AC7 \u0AAA\u0AB8\u0A82\u0AA6 \u0A95\u0AB0\u0AC7\u0AB2 \u0AA4\u0ABE\u0AB0\u0AC0\u0A96\u0AA8\u0AC1\u0A82 \u0AB8\u0A95\u0ACD\u0AB0\u0ABF\u0AAF \u0AB6\u0AC7\u0AA1\u0ACD\u0AAF\u0AC2\u0AB2."
      ].join("\n")
    }
  },
  {
    id: "opd_appointment",
    route: "/opd/appointments",
    menuLabel: "OPD & Appointments",
    keywords: [
      "opd appointment",
      "book appointment",
      "appointment slot",
      "check-in",
      "token",
      "queue",
      "\u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F",
      "\u0913\u092A\u0940\u0921\u0940",
      "\u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F",
      "\u0A93\u0AAA\u0AC0\u0AA1\u0AC0"
    ],
    answer: {
      en: [
        "Verified OPD Appointment Workflow (Menu: OPD & Appointments \u2192 /opd/appointments):",
        '1. Confirm the active hospital/branch and open "OPD & Appointments" (/opd/appointments).',
        '2. Select the registered patient (or register first via "Patient Directory" \u2192 /patients).',
        '3. Choose an active doctor and available slot from "Doctor Schedules" (/opd/schedules).',
        "4. Confirm visit type, payment mode, and token/queue check-in. No appointment was booked by this assistant."
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 OPD \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F \u092A\u094D\u0930\u0915\u094D\u0930\u093F\u092F\u093E (\u092E\u0947\u0928\u0942: \u0913\u092A\u0940\u0921\u0940 \u0914\u0930 \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F \u2192 /opd/appointments):",
        '1. \u0938\u0915\u094D\u0930\u093F\u092F \u0905\u0938\u094D\u092A\u0924\u093E\u0932/\u0936\u093E\u0916\u093E \u0915\u0940 \u092A\u0941\u0937\u094D\u091F\u093F \u0915\u0930 "\u0913\u092A\u0940\u0921\u0940 \u0914\u0930 \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F" (/opd/appointments) \u0916\u094B\u0932\u0947\u0902\u0964',
        "2. \u092A\u0902\u091C\u0940\u0915\u0943\u0924 \u0930\u094B\u0917\u0940 \u091A\u0941\u0928\u0947\u0902 (\u092F\u093E \u092A\u0939\u0932\u0947 /patients \u092E\u0947\u0902 \u092A\u0902\u091C\u0940\u0915\u0930\u0923 \u0915\u0930\u0947\u0902)\u0964",
        "3. \u0938\u0915\u094D\u0930\u093F\u092F \u0921\u0949\u0915\u094D\u091F\u0930 \u0935 \u0909\u092A\u0932\u092C\u094D\u0927 \u0938\u094D\u0932\u0949\u091F \u091A\u0941\u0928\u0915\u0930 \u091F\u094B\u0915\u0928/\u091A\u0947\u0915-\u0907\u0928 \u092A\u0942\u0930\u093E \u0915\u0930\u0947\u0902\u0964"
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 OPD \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F \u0AAA\u0ACD\u0AB0\u0A95\u0ACD\u0AB0\u0ABF\u0AAF\u0ABE (\u0AAE\u0AC7\u0AA8\u0AC2: \u0A93\u0AAA\u0AC0\u0AA1\u0AC0 \u0A85\u0AA8\u0AC7 \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F \u2192 /opd/appointments):",
        '1. \u0AB8\u0A95\u0ACD\u0AB0\u0ABF\u0AAF \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2/\u0AAC\u0ACD\u0AB0\u0ABE\u0AA8\u0ACD\u0A9A \u0A9A\u0A95\u0ABE\u0AB8\u0AC0\u0AA8\u0AC7 "\u0A93\u0AAA\u0AC0\u0AA1\u0AC0 \u0A85\u0AA8\u0AC7 \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F" (/opd/appointments) \u0A96\u0ACB\u0AB2\u0ACB.',
        "2. \u0AB0\u0A9C\u0ABF\u0AB8\u0ACD\u0A9F\u0AB0\u0ACD\u0AA1 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0AB8\u0A82\u0AA6 \u0A95\u0AB0\u0ACB (\u0A85\u0AA5\u0AB5\u0ABE \u0AAA\u0AB9\u0AC7\u0AB2\u0ABE /patients \u0AAE\u0ABE\u0A82 \u0AB0\u0A9C\u0ABF\u0AB8\u0ACD\u0A9F\u0ACD\u0AB0\u0AC7\u0AB6\u0AA8 \u0A95\u0AB0\u0ACB).",
        "3. \u0AB8\u0A95\u0ACD\u0AB0\u0ABF\u0AAF \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0A85\u0AA8\u0AC7 \u0A89\u0AAA\u0AB2\u0AAC\u0ACD\u0AA7 \u0AB8\u0ACD\u0AB2\u0ACB\u0A9F \u0AAA\u0AB8\u0A82\u0AA6 \u0A95\u0AB0\u0AC0 \u0A9F\u0ACB\u0A95\u0AA8/\u0A9A\u0AC7\u0A95-\u0A87\u0AA8 \u0AAA\u0AC2\u0AB0\u0ACD\u0AA3 \u0A95\u0AB0\u0ACB."
      ].join("\n")
    }
  },
  {
    id: "teleconsultation_google_meet",
    route: "/telemedicine",
    menuLabel: "Telemedicine (Video)",
    keywords: [
      "teleconsult",
      "telemedicine",
      "video consultation",
      "google meet",
      "meeting link",
      "doctor meeting",
      "\u091F\u0947\u0932\u0940\u092E\u0947\u0921\u093F\u0938\u093F\u0928",
      "\u091F\u0947\u0932\u0940\u0915\u0902\u0938\u0932\u094D\u091F",
      "\u0917\u0942\u0917\u0932 \u092E\u0940\u091F",
      "\u0A9F\u0AC7\u0AB2\u0ABF\u0AAE\u0AC7\u0AA1\u0ABF\u0AB8\u0ABF\u0AA8",
      "\u0A97\u0AC2\u0A97\u0AB2 \u0AAE\u0AC0\u0A9F",
      "\u0AB5\u0ABF\u0AA1\u0ABF\u0AAF\u0ACB"
    ],
    answer: {
      en: [
        "Verified Teleconsultation & Doctor-Wise Google Meet Workflow (Menu: Telemedicine (Video) \u2192 /telemedicine):",
        '1. Open "Telemedicine (Video)" (/telemedicine) to book, manage, or start video consultations scoped by hospital.',
        '2. Doctor-Wise Google Meet Mode: Configure "Google Meet \u2014 Doctor-Wise Manual Links (No API)" inside "Branding & Integrations" (/admin/branding). Each doctor gets their own saved Google Meet URL so parallel consultations do not collide.',
        "3. When starting a teleconsultation, the system resolves only the assigned doctor\u2019s configured link and never leaks meeting URLs before booking.",
        "4. Doctors can also launch consultations from their scheduled teleconsult link (/teleconsult/doctor/:appointmentId) or from /telemedicine."
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u091F\u0947\u0932\u0940\u0915\u0902\u0938\u0932\u094D\u091F\u0947\u0936\u0928 \u0914\u0930 \u0921\u0949\u0915\u094D\u091F\u0930-\u0935\u093E\u0930 \u0917\u0942\u0917\u0932 \u092E\u0940\u091F \u092A\u094D\u0930\u0915\u094D\u0930\u093F\u092F\u093E (\u092E\u0947\u0928\u0942: \u091F\u0947\u0932\u0940\u092E\u0947\u0921\u093F\u0938\u093F\u0928 (\u0935\u0940\u0921\u093F\u092F\u094B) \u2192 /telemedicine):",
        '1. \u0935\u0940\u0921\u093F\u092F\u094B \u092A\u0930\u093E\u092E\u0930\u094D\u0936 \u092C\u0941\u0915 \u092F\u093E \u0936\u0941\u0930\u0942 \u0915\u0930\u0928\u0947 \u0915\u0947 \u0932\u093F\u090F "\u091F\u0947\u0932\u0940\u092E\u0947\u0921\u093F\u0938\u093F\u0928 (\u0935\u0940\u0921\u093F\u092F\u094B)" (/telemedicine) \u0916\u094B\u0932\u0947\u0902\u0964',
        '2. "\u092C\u094D\u0930\u093E\u0902\u0921\u093F\u0902\u0917 \u0935 \u0907\u0902\u091F\u0940\u0917\u094D\u0930\u0947\u0936\u0928" (/admin/branding) \u092E\u0947\u0902 "Google Meet \u2014 Doctor-Wise Manual Links (No API)" \u091A\u0941\u0928\u0915\u0930 \u092A\u094D\u0930\u0924\u094D\u092F\u0947\u0915 \u0921\u0949\u0915\u094D\u091F\u0930 \u0915\u093E \u0905\u0932\u0917 \u0917\u0942\u0917\u0932 \u092E\u0940\u091F \u0932\u093F\u0902\u0915 \u0938\u0947\u0935 \u0915\u0930\u0947\u0902\u0964',
        "3. \u092A\u0930\u093E\u092E\u0930\u094D\u0936 \u0936\u0941\u0930\u0942 \u0915\u0930\u0924\u0947 \u0938\u092E\u092F \u0938\u093F\u0938\u094D\u091F\u092E \u0915\u0947\u0935\u0932 \u0928\u093F\u0930\u094D\u0927\u093E\u0930\u093F\u0924 \u0921\u0949\u0915\u094D\u091F\u0930 \u0915\u093E \u0938\u0941\u0930\u0915\u094D\u0937\u093F\u0924 \u0932\u093F\u0902\u0915 \u0916\u094B\u0932\u0924\u093E \u0939\u0948\u0964"
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0A9F\u0AC7\u0AB2\u0ABF\u0AAE\u0AC7\u0AA1\u0ABF\u0AB8\u0ABF\u0AA8 \u0A85\u0AA8\u0AC7 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0-\u0AB5\u0ABE\u0AB0 \u0A97\u0AC2\u0A97\u0AB2 \u0AAE\u0AC0\u0A9F \u0AAA\u0ACD\u0AB0\u0A95\u0ACD\u0AB0\u0ABF\u0AAF\u0ABE (\u0AAE\u0AC7\u0AA8\u0AC2: \u0A9F\u0AC7\u0AB2\u0ABF\u0AAE\u0AC7\u0AA1\u0ABF\u0AB8\u0ABF\u0AA8 (\u0AB5\u0ABF\u0AA1\u0ABF\u0AAF\u0ACB) \u2192 /telemedicine):",
        '1. \u0AB5\u0ABF\u0AA1\u0ABF\u0AAF\u0ACB \u0AAA\u0AB0\u0ABE\u0AAE\u0AB0\u0ACD\u0AB6 \u0AAC\u0AC1\u0A95 \u0A85\u0AA5\u0AB5\u0ABE \u0AB6\u0AB0\u0AC2 \u0A95\u0AB0\u0AB5\u0ABE \u0AAE\u0ABE\u0A9F\u0AC7 "\u0A9F\u0AC7\u0AB2\u0ABF\u0AAE\u0AC7\u0AA1\u0ABF\u0AB8\u0ABF\u0AA8 (\u0AB5\u0ABF\u0AA1\u0ABF\u0AAF\u0ACB)" (/telemedicine) \u0A96\u0ACB\u0AB2\u0ACB.',
        '2. "\u0AAC\u0ACD\u0AB0\u0ABE\u0AA8\u0ACD\u0AA1\u0ABF\u0A82\u0A97 \u0A85\u0AA8\u0AC7 \u0A87\u0AA8\u0ACD\u0A9F\u0ABF\u0A97\u0ACD\u0AB0\u0AC7\u0AB6\u0AA8" (/admin/branding) \u0AAE\u0ABE\u0A82 "Google Meet \u2014 Doctor-Wise Manual Links (No API)" \u0AAA\u0AB8\u0A82\u0AA6 \u0A95\u0AB0\u0AC0 \u0AA6\u0AB0\u0AC7\u0A95 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0\u0AA8\u0AC0 \u0A85\u0AB2\u0A97 \u0A97\u0AC2\u0A97\u0AB2 \u0AAE\u0AC0\u0A9F \u0AB2\u0ABF\u0A82\u0A95 \u0AB8\u0AC7\u0AB5 \u0A95\u0AB0\u0ACB.',
        "3. \u0AAA\u0AB0\u0ABE\u0AAE\u0AB0\u0ACD\u0AB6 \u0AB6\u0AB0\u0AC2 \u0A95\u0AB0\u0AA4\u0AC0 \u0AB5\u0A96\u0AA4\u0AC7 \u0AB8\u0ABF\u0AB8\u0ACD\u0A9F\u0AAE \u0AAE\u0ABE\u0AA4\u0ACD\u0AB0 \u0AA8\u0ABF\u0AAF\u0AC1\u0A95\u0ACD\u0AA4 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0\u0AA8\u0AC0 \u0AB8\u0AC1\u0AB0\u0A95\u0ACD\u0AB7\u0ABF\u0AA4 \u0AB2\u0ABF\u0A82\u0A95 \u0A96\u0ACB\u0AB2\u0AC7 \u0A9B\u0AC7."
      ].join("\n")
    }
  },
  {
    id: "lab_pdf_and_portal_visibility",
    route: "/lis",
    menuLabel: "Laboratory (LIS)",
    keywords: [
      "lab report",
      "lab pdf",
      "print pdf",
      "lab catalog",
      "multiple lab",
      "released",
      "verified",
      "validated",
      "patient portal report",
      "lis",
      "\u0932\u0948\u092C \u0930\u093F\u092A\u094B\u0930\u094D\u091F",
      "\u0932\u0948\u092C \u092A\u0940\u0921\u0940\u090F\u092B",
      "\u092A\u094D\u0930\u092F\u094B\u0917\u0936\u093E\u0932\u093E",
      "\u0AB2\u0AC7\u0AAC \u0AB0\u0ABF\u0AAA\u0ACB\u0AB0\u0ACD\u0A9F",
      "\u0AB2\u0AC7\u0AAC \u0AAA\u0AC0\u0AA1\u0AC0\u0A8F\u0AAB",
      "\u0AB2\u0AC7\u0AAC\u0ACB\u0AB0\u0AC7\u0A9F\u0AB0\u0AC0"
    ],
    answer: {
      en: [
        "Verified Laboratory (LIS), Report PDF & Patient Portal Visibility (Menu: Laboratory (LIS) \u2192 /lis):",
        "1. Independent Lifecycle per Investigation: ORDERED \u2192 COLLECTED \u2192 RECEIVED \u2192 IN PROCESS \u2192 RESULTED \u2192 VERIFIED \u2192 VALIDATED \u2192 RELEASED.",
        "2. Multiple investigations on the same order progress independently \u2014 one pending test does not block another released report PDF.",
        '3. Draft / Verified previews are watermarked "DRAFT - NOT RELEASED" for staff review only and stay hidden from the Patient Portal.',
        "4. After authorized pathologist validation and release (status = RELEASED), the final PDF becomes visible inside Patient Portal (/portal \u2192 Records & Rx \u2192 Lab) strictly scoped to that patient.",
        "5. Lab catalog/test definitions are managed inside Laboratory (LIS) (/lis) and Services & Pricing (/admin/services)."
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u092A\u094D\u0930\u092F\u094B\u0917\u0936\u093E\u0932\u093E (LIS), \u0930\u093F\u092A\u094B\u0930\u094D\u091F PDF \u0914\u0930 \u0930\u094B\u0917\u0940 \u092A\u094B\u0930\u094D\u091F\u0932 \u0926\u0943\u0936\u094D\u092F\u0924\u093E (\u092E\u0947\u0928\u0942: \u092A\u094D\u0930\u092F\u094B\u0917\u0936\u093E\u0932\u093E (LIS) \u2192 /lis):",
        "1. \u092A\u094D\u0930\u0924\u094D\u092F\u0947\u0915 \u091C\u093E\u0902\u091A \u0915\u0940 \u0938\u094D\u0935\u0924\u0902\u0924\u094D\u0930 \u092A\u094D\u0930\u0915\u094D\u0930\u093F\u092F\u093E \u0939\u0948: ORDERED \u2192 COLLECTED \u2192 RECEIVED \u2192 IN PROCESS \u2192 RESULTED \u2192 VERIFIED \u2192 VALIDATED \u2192 RELEASED\u0964",
        '2. \u0921\u094D\u0930\u093E\u092B\u094D\u091F/\u0935\u0947\u0930\u093F\u092B\u093E\u0907\u0921 \u092A\u094D\u0930\u0940\u0935\u094D\u092F\u0942 \u092A\u0930 "DRAFT - NOT RELEASED" \u0935\u0949\u091F\u0930\u092E\u093E\u0930\u094D\u0915 \u0930\u0939\u0924\u093E \u0939\u0948 \u0914\u0930 \u0935\u0947 \u0930\u094B\u0917\u0940 \u092A\u094B\u0930\u094D\u091F\u0932 \u092A\u0930 \u0928\u0939\u0940\u0902 \u0926\u093F\u0916\u0924\u0947\u0964',
        "3. \u0905\u0927\u093F\u0915\u0943\u0924 \u092A\u0948\u0925\u094B\u0932\u0949\u091C\u093F\u0938\u094D\u091F \u0926\u094D\u0935\u093E\u0930\u093E VALIDATED \u0914\u0930 RELEASED \u0939\u094B\u0928\u0947 \u092A\u0930 \u0905\u0902\u0924\u093F\u092E PDF \u0930\u094B\u0917\u0940 \u092A\u094B\u0930\u094D\u091F\u0932 (/portal \u2192 Records & Rx \u2192 Lab) \u092E\u0947\u0902 \u0915\u0947\u0935\u0932 \u0938\u0902\u092C\u0902\u0927\u093F\u0924 \u0930\u094B\u0917\u0940 \u0915\u094B \u0926\u093F\u0916\u0924\u0940 \u0939\u0948\u0964"
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AB2\u0AC7\u0AAC\u0ACB\u0AB0\u0AC7\u0A9F\u0AB0\u0AC0 (LIS), \u0AB0\u0ABF\u0AAA\u0ACB\u0AB0\u0ACD\u0A9F PDF \u0A85\u0AA8\u0AC7 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2 \u0AA6\u0AC3\u0AB6\u0ACD\u0AAF\u0AA4\u0ABE (\u0AAE\u0AC7\u0AA8\u0AC2: \u0AB2\u0AC7\u0AAC\u0ACB\u0AB0\u0AC7\u0A9F\u0AB0\u0AC0 (LIS) \u2192 /lis):",
        "1. \u0AA6\u0AB0\u0AC7\u0A95 \u0A9F\u0AC7\u0AB8\u0ACD\u0A9F\u0AA8\u0AC0 \u0AB8\u0ACD\u0AB5\u0AA4\u0A82\u0AA4\u0ACD\u0AB0 \u0AAA\u0ACD\u0AB0\u0A95\u0ACD\u0AB0\u0ABF\u0AAF\u0ABE \u0A9B\u0AC7: ORDERED \u2192 COLLECTED \u2192 RECEIVED \u2192 IN PROCESS \u2192 RESULTED \u2192 VERIFIED \u2192 VALIDATED \u2192 RELEASED.",
        '2. \u0AA1\u0ACD\u0AB0\u0ABE\u0AAB\u0ACD\u0A9F/\u0AB5\u0AC7\u0AB0\u0ABF\u0AAB\u0ABE\u0A87\u0AA1 \u0AAA\u0ACD\u0AB0\u0ABF\u0AB5\u0ACD\u0AAF\u0AC2 \u0AAA\u0AB0 "DRAFT - NOT RELEASED" \u0AB5\u0ACB\u0A9F\u0AB0\u0AAE\u0ABE\u0AB0\u0ACD\u0A95 \u0AB0\u0AB9\u0AC7 \u0A9B\u0AC7 \u0A85\u0AA8\u0AC7 \u0AA4\u0AC7 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2\u0AAE\u0ABE\u0A82 \u0AA6\u0AC7\u0A96\u0ABE\u0AA4\u0ABE \u0AA8\u0AA5\u0AC0.',
        "3. \u0A85\u0AA7\u0ABF\u0A95\u0AC3\u0AA4 \u0AAA\u0AC7\u0AA5\u0ACB\u0AB2\u0ACB\u0A9C\u0ABF\u0AB8\u0ACD\u0A9F \u0AA6\u0ACD\u0AB5\u0ABE\u0AB0\u0ABE VALIDATED \u0A85\u0AA8\u0AC7 RELEASED \u0AA5\u0AAF\u0ABE \u0AAA\u0A9B\u0AC0 \u0A85\u0A82\u0AA4\u0ABF\u0AAE PDF \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2 (/portal \u2192 Records & Rx \u2192 Lab) \u0AAE\u0ABE\u0A82 \u0AAE\u0ABE\u0AA4\u0ACD\u0AB0 \u0AA4\u0AC7 \u0A9C \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0\u0AA8\u0AC7 \u0AA6\u0AC7\u0A96\u0ABE\u0AAF \u0A9B\u0AC7."
      ].join("\n")
    }
  },
  {
    id: "pharmacy_fefo",
    route: "/pharmacy",
    menuLabel: "Pharmacy & Narcotics",
    keywords: [
      "pharmacy",
      "fefo",
      "expiry",
      "dispense",
      "narcotics",
      "schedule h",
      "\u092B\u093E\u0930\u094D\u092E\u0947\u0938\u0940",
      "\u090F\u0915\u094D\u0938\u092A\u093E\u092F\u0930\u0940",
      "\u0AAB\u0ABE\u0AB0\u0ACD\u0AAE\u0AB8\u0AC0",
      "\u0A8F\u0A95\u0ACD\u0AB8\u0AAA\u0ABE\u0AAF\u0AB0\u0AC0"
    ],
    answer: {
      en: [
        "Verified Pharmacy & FEFO Workflow (Menu: Pharmacy & Narcotics \u2192 /pharmacy):",
        "1. Follow FEFO (First-Expiry-First-Out) batch selection when dispensing medicines.",
        "2. Review 30/60/90-day expiry alerts inside Pharmacy (/pharmacy) to prevent expired stock dispensing.",
        "3. Verify active signed prescription and Schedule H/H1/X narcotics register entries before completing dispense."
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u092B\u093E\u0930\u094D\u092E\u0947\u0938\u0940 \u0914\u0930 FEFO \u092A\u094D\u0930\u0915\u094D\u0930\u093F\u092F\u093E (\u092E\u0947\u0928\u0942: \u092B\u093E\u0930\u094D\u092E\u0947\u0938\u0940 \u0914\u0930 \u0928\u093E\u0930\u0915\u094B\u091F\u093F\u0915\u094D\u0938 \u2192 /pharmacy):",
        "1. \u0926\u0935\u093E \u0926\u0947\u0924\u0947 \u0938\u092E\u092F FEFO (\u092A\u0939\u0932\u0947 \u090F\u0915\u094D\u0938\u092A\u093E\u092F\u0930 \u0939\u094B\u0928\u0947 \u0935\u093E\u0932\u093E \u092C\u0948\u091A \u092A\u0939\u0932\u0947) \u0928\u093F\u092F\u092E \u0915\u093E \u092A\u093E\u0932\u0928 \u0915\u0930\u0947\u0902\u0964",
        "2. 30/60/90 \u0926\u093F\u0928 \u0915\u0947 \u090F\u0915\u094D\u0938\u092A\u093E\u092F\u0930\u0940 \u0905\u0932\u0930\u094D\u091F \u0928\u093F\u092F\u092E\u093F\u0924 \u091C\u093E\u0902\u091A\u0947\u0902 \u0914\u0930 \u0936\u0947\u0921\u094D\u092F\u0942\u0932 H/H1/X \u0930\u091C\u093F\u0938\u094D\u091F\u0930 \u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u0915\u0930\u0947\u0902\u0964"
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AAB\u0ABE\u0AB0\u0ACD\u0AAE\u0AB8\u0AC0 \u0A85\u0AA8\u0AC7 FEFO \u0AAA\u0ACD\u0AB0\u0A95\u0ACD\u0AB0\u0ABF\u0AAF\u0ABE (\u0AAE\u0AC7\u0AA8\u0AC2: \u0AAB\u0ABE\u0AB0\u0ACD\u0AAE\u0AB8\u0AC0 \u0A85\u0AA8\u0AC7 \u0AA8\u0ABE\u0AB0\u0ACD\u0A95\u0ACB\u0A9F\u0ABF\u0A95\u0ACD\u0AB8 \u2192 /pharmacy):",
        "1. \u0AA6\u0AB5\u0ABE \u0A86\u0AAA\u0AA4\u0AC0 \u0AB5\u0A96\u0AA4\u0AC7 FEFO (\u0AAA\u0AB9\u0AC7\u0AB2\u0ABE \u0A8F\u0A95\u0ACD\u0AB8\u0AAA\u0ABE\u0AAF\u0AB0 \u0AA5\u0AA4\u0ACB \u0AAC\u0AC7\u0A9A \u0AAA\u0AB9\u0AC7\u0AB2\u0ABE) \u0AA8\u0ABF\u0AAF\u0AAE\u0AA8\u0AC1\u0A82 \u0AAA\u0ABE\u0AB2\u0AA8 \u0A95\u0AB0\u0ACB.",
        "2. 30/60/90 \u0AA6\u0ABF\u0AB5\u0AB8\u0AA8\u0ABE \u0A8F\u0A95\u0ACD\u0AB8\u0AAA\u0ABE\u0AAF\u0AB0\u0AC0 \u0A8F\u0AB2\u0AB0\u0ACD\u0A9F \u0AA8\u0ABF\u0AAF\u0AAE\u0ABF\u0AA4 \u0AA4\u0AAA\u0ABE\u0AB8\u0ACB \u0A85\u0AA8\u0AC7 \u0AB6\u0AC7\u0AA1\u0ACD\u0AAF\u0AC2\u0AB2 H/H1/X \u0AB0\u0A9C\u0ABF\u0AB8\u0ACD\u0A9F\u0AB0 \u0A9A\u0A95\u0ABE\u0AB8\u0ACB."
      ].join("\n")
    }
  },
  {
    id: "billing_workflow",
    route: "/billing",
    menuLabel: "Billing & Accounts",
    keywords: [
      "billing",
      "invoice",
      "receipt",
      "refund",
      "tpa",
      "claim",
      "unbilled",
      "\u092C\u093F\u0932\u093F\u0902\u0917",
      "\u092C\u093F\u0932",
      "\u0AAC\u0ABF\u0AB2\u0ABF\u0A82\u0A97",
      "\u0AAC\u0ABF\u0AB2"
    ],
    answer: {
      en: [
        "Verified Billing & Accounts Workflow (Menu: Billing & Accounts \u2192 /billing):",
        '1. Open "Billing & Accounts" (/billing) to prepare invoices, collect payments (Cash/Card/UPI/Hospital QR), and issue receipts.',
        "2. Run pre-discharge checks for unbilled bed days, MAR charges, or stale unbilled charges (>7 days).",
        '3. For insurance/TPA claims, open "Insurance / TPA" (/insurance). Hospital Payment QR is configured under "Branding & Integrations" (/admin/branding).'
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u092C\u093F\u0932\u093F\u0902\u0917 \u0914\u0930 \u0932\u0947\u0916\u093E \u092A\u094D\u0930\u0915\u094D\u0930\u093F\u092F\u093E (\u092E\u0947\u0928\u0942: \u092C\u093F\u0932\u093F\u0902\u0917 \u0914\u0930 \u0932\u0947\u0916\u093E \u2192 /billing):",
        '1. \u0907\u0928\u0935\u0949\u0907\u0938 \u092C\u0928\u093E\u0928\u0947 \u0914\u0930 \u092D\u0941\u0917\u0924\u093E\u0928 \u0932\u0947\u0928\u0947 \u0915\u0947 \u0932\u093F\u090F "\u092C\u093F\u0932\u093F\u0902\u0917 \u0914\u0930 \u0932\u0947\u0916\u093E" (/billing) \u0916\u094B\u0932\u0947\u0902\u0964',
        "2. \u0921\u093F\u0938\u094D\u091A\u093E\u0930\u094D\u091C \u0938\u0947 \u092A\u0939\u0932\u0947 \u0905\u0928\u092C\u093F\u0932\u094D\u0921 \u091A\u093E\u0930\u094D\u091C \u0914\u0930 TPA \u0926\u093E\u0935\u094B\u0902 (/insurance) \u0915\u0940 \u091C\u093E\u0902\u091A \u0915\u0930\u0947\u0902\u0964"
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AAC\u0ABF\u0AB2\u0ABF\u0A82\u0A97 \u0A85\u0AA8\u0AC7 \u0A8F\u0A95\u0ABE\u0A89\u0AA8\u0ACD\u0A9F\u0ACD\u0AB8 \u0AAA\u0ACD\u0AB0\u0A95\u0ACD\u0AB0\u0ABF\u0AAF\u0ABE (\u0AAE\u0AC7\u0AA8\u0AC2: \u0AAC\u0ABF\u0AB2\u0ABF\u0A82\u0A97 \u0A85\u0AA8\u0AC7 \u0A8F\u0A95\u0ABE\u0A89\u0AA8\u0ACD\u0A9F\u0ACD\u0AB8 \u2192 /billing):",
        '1. \u0A87\u0AA8\u0ACD\u0AB5\u0ACB\u0A87\u0AB8 \u0AAC\u0AA8\u0ABE\u0AB5\u0AB5\u0ABE \u0A85\u0AA8\u0AC7 \u0A9A\u0AC1\u0A95\u0AB5\u0AA3\u0AC0 \u0AAE\u0AC7\u0AB3\u0AB5\u0AB5\u0ABE \u0AAE\u0ABE\u0A9F\u0AC7 "\u0AAC\u0ABF\u0AB2\u0ABF\u0A82\u0A97 \u0A85\u0AA8\u0AC7 \u0A8F\u0A95\u0ABE\u0A89\u0AA8\u0ACD\u0A9F\u0ACD\u0AB8" (/billing) \u0A96\u0ACB\u0AB2\u0ACB.',
        "2. \u0AA1\u0ABF\u0AB8\u0ACD\u0A9A\u0ABE\u0AB0\u0ACD\u0A9C \u0AAA\u0AB9\u0AC7\u0AB2\u0ABE \u0A85\u0AA8\u0AAC\u0ABF\u0AB2\u0ACD\u0AA1 \u0A9A\u0ABE\u0AB0\u0ACD\u0A9C \u0A85\u0AA8\u0AC7 TPA \u0AA6\u0ABE\u0AB5\u0ABE\u0A93 (/insurance) \u0A9A\u0A95\u0ABE\u0AB8\u0ACB."
      ].join("\n")
    }
  },
  {
    id: "dietary_kitchen",
    route: "/support/dietary",
    menuLabel: "Dietary & Kitchen",
    keywords: [
      "diet",
      "dietary",
      "kitchen",
      "meal",
      "\u0906\u0939\u093E\u0930",
      "\u0930\u0938\u094B\u0908",
      "\u0A86\u0AB9\u0ABE\u0AB0",
      "\u0AB0\u0AB8\u0ACB\u0AA1\u0AC1\u0A82"
    ],
    answer: {
      en: [
        "Verified Dietary & Kitchen Workflow (Menu: Dietary & Kitchen \u2192 /support/dietary):",
        '1. Open "Dietary & Kitchen" (/support/dietary) to review inpatient diet orders, meal prep schedules, and dietary restrictions.',
        "2. Coordinate updates with ward nursing staff in IPD & Nursing (/ipd) before marking meals delivered."
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u0906\u0939\u093E\u0930 \u090F\u0935\u0902 \u0930\u0938\u094B\u0908 \u092A\u094D\u0930\u0915\u094D\u0930\u093F\u092F\u093E (\u092E\u0947\u0928\u0942: \u0906\u0939\u093E\u0930 \u090F\u0935\u0902 \u0930\u0938\u094B\u0908 \u2192 /support/dietary):",
        '1. \u092D\u0930\u094D\u0924\u0940 \u092E\u0930\u0940\u091C\u094B\u0902 \u0915\u0947 \u0921\u093E\u0907\u091F \u0911\u0930\u094D\u0921\u0930 \u0914\u0930 \u092D\u094B\u091C\u0928 \u0936\u0947\u0921\u094D\u092F\u0942\u0932 \u0926\u0947\u0916\u0928\u0947 \u0915\u0947 \u0932\u093F\u090F "\u0906\u0939\u093E\u0930 \u090F\u0935\u0902 \u0930\u0938\u094B\u0908" (/support/dietary) \u0916\u094B\u0932\u0947\u0902\u0964'
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0A86\u0AB9\u0ABE\u0AB0 \u0A85\u0AA8\u0AC7 \u0AB0\u0AB8\u0ACB\u0AA1\u0AC1\u0A82 \u0AAA\u0ACD\u0AB0\u0A95\u0ACD\u0AB0\u0ABF\u0AAF\u0ABE (\u0AAE\u0AC7\u0AA8\u0AC2: \u0A86\u0AB9\u0ABE\u0AB0 \u0A85\u0AA8\u0AC7 \u0AB0\u0AB8\u0ACB\u0AA1\u0AC1\u0A82 \u2192 /support/dietary):",
        '1. \u0AA6\u0ABE\u0A96\u0AB2 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0\u0A93\u0AA8\u0ABE \u0AA1\u0ABE\u0AAF\u0AC7\u0A9F \u0A93\u0AB0\u0ACD\u0AA1\u0AB0 \u0A85\u0AA8\u0AC7 \u0AAD\u0ACB\u0A9C\u0AA8 \u0AB6\u0AC7\u0AA1\u0ACD\u0AAF\u0AC2\u0AB2 \u0A9C\u0ACB\u0AB5\u0ABE \u0AAE\u0ABE\u0A9F\u0AC7 "\u0A86\u0AB9\u0ABE\u0AB0 \u0A85\u0AA8\u0AC7 \u0AB0\u0AB8\u0ACB\u0AA1\u0AC1\u0A82" (/support/dietary) \u0A96\u0ACB\u0AB2\u0ACB.'
      ].join("\n")
    }
  },
  {
    id: "operation_theatre",
    route: "/ot",
    menuLabel: "Operation Theatre",
    keywords: [
      "operation theatre",
      "ot schedule",
      "surgery",
      "ot",
      "\u0911\u092A\u0930\u0947\u0936\u0928 \u0925\u093F\u090F\u091F\u0930",
      "\u0938\u0930\u094D\u091C\u0930\u0940",
      "\u0A93\u0AAA\u0AB0\u0AC7\u0AB6\u0AA8 \u0AA5\u0ABF\u0AAF\u0AC7\u0A9F\u0AB0",
      "\u0AB8\u0AB0\u0ACD\u0A9C\u0AB0\u0AC0"
    ],
    answer: {
      en: [
        "Verified Operation Theatre Workflow (Menu: Operation Theatre \u2192 /ot):",
        '1. Open "Operation Theatre" (/ot) to view OT bookings, pre-op checklists, theatre readiness, and post-op handoff notes.',
        "2. Confirm surgeon/anesthetist assignment and patient consent before proceeding."
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u0911\u092A\u0930\u0947\u0936\u0928 \u0925\u093F\u090F\u091F\u0930 \u092A\u094D\u0930\u0915\u094D\u0930\u093F\u092F\u093E (\u092E\u0947\u0928\u0942: \u0911\u092A\u0930\u0947\u0936\u0928 \u0925\u093F\u090F\u091F\u0930 (OT) \u2192 /ot):",
        '1. OT \u092C\u0941\u0915\u093F\u0902\u0917, \u092A\u094D\u0930\u0940-\u0911\u092A \u091A\u0947\u0915\u0932\u093F\u0938\u094D\u091F \u0914\u0930 \u092A\u094B\u0938\u094D\u091F-\u0911\u092A \u0928\u094B\u091F\u094D\u0938 \u0915\u0947 \u0932\u093F\u090F "\u0911\u092A\u0930\u0947\u0936\u0928 \u0925\u093F\u090F\u091F\u0930 (OT)" (/ot) \u0916\u094B\u0932\u0947\u0902\u0964'
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0A93\u0AAA\u0AB0\u0AC7\u0AB6\u0AA8 \u0AA5\u0ABF\u0AAF\u0AC7\u0A9F\u0AB0 \u0AAA\u0ACD\u0AB0\u0A95\u0ACD\u0AB0\u0ABF\u0AAF\u0ABE (\u0AAE\u0AC7\u0AA8\u0AC2: \u0A93\u0AAA\u0AB0\u0AC7\u0AB6\u0AA8 \u0AA5\u0ABF\u0AAF\u0AC7\u0A9F\u0AB0 (OT) \u2192 /ot):",
        '1. OT \u0AAC\u0AC1\u0A95\u0ABF\u0A82\u0A97, \u0AAA\u0ACD\u0AB0\u0AC0-\u0A93\u0AAA \u0A9A\u0AC7\u0A95\u0AB2\u0ABF\u0AB8\u0ACD\u0A9F \u0A85\u0AA8\u0AC7 \u0AAA\u0ACB\u0AB8\u0ACD\u0A9F-\u0A93\u0AAA \u0AA8\u0ACB\u0A9F\u0ACD\u0AB8 \u0AAE\u0ABE\u0A9F\u0AC7 "\u0A93\u0AAA\u0AB0\u0AC7\u0AB6\u0AA8 \u0AA5\u0ABF\u0AAF\u0AC7\u0A9F\u0AB0 (OT)" (/ot) \u0A96\u0ACB\u0AB2\u0ACB.'
      ].join("\n")
    }
  },
  {
    id: "patient_portal",
    route: "/portal",
    menuLabel: "Patient Portal (PWA)",
    keywords: [
      "patient portal",
      "portal",
      "pwa",
      "\u0930\u094B\u0917\u0940 \u092A\u094B\u0930\u094D\u091F\u0932",
      "\u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2"
    ],
    answer: {
      en: [
        "Verified Patient Portal (Menu: Patient Portal (PWA) \u2192 /portal):",
        "\u2022 Registered patients sign in to view only their own appointments, released lab reports (RELEASED status only), prescriptions, and hospital feedback/grievance submissions.",
        "\u2022 Staff-only Assistive AI endpoints are strictly isolated and blocked from patient portal sessions; the portal uses its own patient-safe assistant."
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u0930\u094B\u0917\u0940 \u092A\u094B\u0930\u094D\u091F\u0932 (\u092E\u0947\u0928\u0942: \u0930\u094B\u0917\u0940 \u092A\u094B\u0930\u094D\u091F\u0932 (PWA) \u2192 /portal):",
        "\u2022 \u092A\u0902\u091C\u0940\u0915\u0943\u0924 \u0930\u094B\u0917\u0940 \u0915\u0947\u0935\u0932 \u0905\u092A\u0928\u0947 \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F, RELEASED \u0932\u0948\u092C \u0930\u093F\u092A\u094B\u0930\u094D\u091F, \u092A\u094D\u0930\u093F\u0938\u094D\u0915\u094D\u0930\u093F\u092A\u094D\u0936\u0928 \u0914\u0930 \u092B\u0940\u0921\u092C\u0948\u0915 \u0926\u0947\u0916 \u0938\u0915\u0924\u0947 \u0939\u0948\u0902\u0964",
        "\u2022 \u0938\u094D\u091F\u093E\u092B AI \u0938\u0947\u0935\u093E\u090F\u0902 \u0930\u094B\u0917\u0940 \u092A\u094B\u0930\u094D\u091F\u0932 \u0938\u0947 \u092A\u0942\u0930\u0940 \u0924\u0930\u0939 \u092A\u0943\u0925\u0915 \u0939\u0948\u0902; \u092A\u094B\u0930\u094D\u091F\u0932 \u0915\u0947 \u0932\u093F\u090F \u0905\u0932\u0917 \u0930\u094B\u0917\u0940-\u0938\u0941\u0930\u0915\u094D\u0937\u093F\u0924 \u0938\u0939\u093E\u092F\u0915 \u0909\u092A\u0932\u092C\u094D\u0927 \u0939\u0948\u0964"
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2 (\u0AAE\u0AC7\u0AA8\u0AC2: \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2 (PWA) \u2192 /portal):",
        "\u2022 \u0AB0\u0A9C\u0ABF\u0AB8\u0ACD\u0A9F\u0AB0\u0ACD\u0AA1 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0\u0A93 \u0AAE\u0ABE\u0AA4\u0ACD\u0AB0 \u0AAA\u0ACB\u0AA4\u0ABE\u0AA8\u0AC0 \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F, RELEASED \u0AB2\u0AC7\u0AAC \u0AB0\u0ABF\u0AAA\u0ACB\u0AB0\u0ACD\u0A9F, \u0AAA\u0ACD\u0AB0\u0ABF\u0AB8\u0ACD\u0A95\u0ACD\u0AB0\u0ABF\u0AAA\u0ACD\u0AB6\u0AA8 \u0A85\u0AA8\u0AC7 \u0AAA\u0ACD\u0AB0\u0AA4\u0ABF\u0AB8\u0ABE\u0AA6 \u0A9C\u0ACB\u0A88 \u0AB6\u0A95\u0AC7 \u0A9B\u0AC7.",
        "\u2022 \u0AB8\u0ACD\u0A9F\u0ABE\u0AAB AI \u0AB8\u0AC7\u0AB5\u0ABE\u0A93 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2\u0AA5\u0AC0 \u0AB8\u0A82\u0AAA\u0AC2\u0AB0\u0ACD\u0AA3\u0AAA\u0AA3\u0AC7 \u0A85\u0AB2\u0A97 \u0A9B\u0AC7; \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2 \u0AAE\u0ABE\u0A9F\u0AC7 \u0A85\u0AB2\u0A97 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0-\u0AB8\u0AC1\u0AB0\u0A95\u0ACD\u0AB7\u0ABF\u0AA4 \u0AB8\u0AB9\u0ABE\u0AAF\u0A95 \u0A89\u0AAA\u0AB2\u0AAC\u0ACD\u0AA7 \u0A9B\u0AC7."
      ].join("\n")
    }
  },
  {
    id: "discharge_summary_checklist",
    route: "/ipd",
    menuLabel: "IPD & Nursing / EMR Encounter",
    kind: "clinical_draft",
    keywords: [
      "discharge summary",
      "discharge checklist",
      "routine stay",
      "discharge note",
      "\u0921\u093F\u0938\u094D\u091A\u093E\u0930\u094D\u091C \u0938\u092E\u0930\u0940",
      "\u0921\u093F\u0938\u094D\u091A\u093E\u0930\u094D\u091C \u091A\u0947\u0915\u0932\u093F\u0938\u094D\u091F",
      "\u0AA1\u0ABF\u0AB8\u0ACD\u0A9A\u0ABE\u0AB0\u0ACD\u0A9C \u0AB8\u0AAE\u0AB0\u0AC0",
      "\u0AA1\u0ABF\u0AB8\u0ACD\u0A9A\u0ABE\u0AB0\u0ACD\u0A9C \u0A9A\u0AC7\u0A95\u0AB2\u0ABF\u0AB8\u0ACD\u0A9F"
    ],
    answer: {
      en: [
        "CLINICAL DOCUMENTATION DRAFT \u2014 Requires treating clinician review & sign-off:",
        "Discharge Summary Checklist for a Routine Stay:",
        "\u2022 Patient identification, admission/discharge dates, and attending consultant.",
        "\u2022 Presenting complaints, brief hospital course, and confirmed final diagnosis (entered by clinician).",
        "\u2022 Key investigations (link only verified/released lab or radiology reports).",
        "\u2022 Discharge medications with duration/instructions (clinician-reviewed & signed \u2014 never auto-prescribed).",
        "\u2022 Warning signs, diet/activity advice, and follow-up date/department.",
        "Note: Actual clinical decisions, prescriptions, and final signing require a licensed clinician."
      ].join("\n"),
      hi: [
        "CLINICAL DOCUMENTATION DRAFT \u2014 \u091A\u093F\u0915\u093F\u0924\u094D\u0938\u0915 \u0938\u092E\u0940\u0915\u094D\u0937\u093E \u0914\u0930 \u0939\u0938\u094D\u0924\u093E\u0915\u094D\u0937\u0930 \u0906\u0935\u0936\u094D\u092F\u0915:",
        "\u0938\u093E\u092E\u093E\u0928\u094D\u092F \u092D\u0930\u094D\u0924\u0940 \u0915\u0947 \u0932\u093F\u090F \u0921\u093F\u0938\u094D\u091A\u093E\u0930\u094D\u091C \u0938\u092E\u0930\u0940 \u091A\u0947\u0915\u0932\u093F\u0938\u094D\u091F:",
        "\u2022 \u0930\u094B\u0917\u0940 \u092A\u0939\u091A\u093E\u0928, \u092D\u0930\u094D\u0924\u0940/\u0921\u093F\u0938\u094D\u091A\u093E\u0930\u094D\u091C \u0924\u093F\u0925\u093F \u0914\u0930 \u092A\u0930\u093E\u092E\u0930\u094D\u0936\u0926\u093E\u0924\u093E \u091A\u093F\u0915\u093F\u0924\u094D\u0938\u0915\u0964",
        "\u2022 \u092E\u0941\u0916\u094D\u092F \u0932\u0915\u094D\u0937\u0923, \u0905\u0938\u094D\u092A\u0924\u093E\u0932 \u0909\u092A\u091A\u093E\u0930 \u0935\u093F\u0935\u0930\u0923 \u0914\u0930 \u091A\u093F\u0915\u093F\u0924\u094D\u0938\u0915 \u0926\u094D\u0935\u093E\u0930\u093E \u092A\u0941\u0937\u094D\u091F \u0905\u0902\u0924\u093F\u092E \u0928\u093F\u0926\u093E\u0928\u0964",
        "\u2022 \u092A\u094D\u0930\u092E\u0941\u0916 \u091C\u093E\u0902\u091A (\u0915\u0947\u0935\u0932 RELEASED \u0930\u093F\u092A\u094B\u0930\u094D\u091F \u0936\u093E\u092E\u093F\u0932 \u0915\u0930\u0947\u0902)\u0964",
        "\u2022 \u0921\u093F\u0938\u094D\u091A\u093E\u0930\u094D\u091C \u0926\u0935\u093E\u090F\u0902, \u0938\u093E\u0935\u0927\u093E\u0928\u093F\u092F\u093E\u0902, \u0906\u0939\u093E\u0930 \u0938\u0932\u093E\u0939 \u0914\u0930 \u092B\u0949\u0932\u094B-\u0905\u092A \u0924\u093F\u0925\u093F\u0964"
      ].join("\n"),
      gu: [
        "CLINICAL DOCUMENTATION DRAFT \u2014 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0\u0AA8\u0AC0 \u0AB8\u0AAE\u0AC0\u0A95\u0ACD\u0AB7\u0ABE \u0A85\u0AA8\u0AC7 \u0AB8\u0AB9\u0AC0 \u0AAB\u0AB0\u0A9C\u0ABF\u0AAF\u0ABE\u0AA4:",
        "\u0AB8\u0ABE\u0AAE\u0ABE\u0AA8\u0ACD\u0AAF \u0AA6\u0ABE\u0A96\u0AB2\u0ABE \u0AAE\u0ABE\u0A9F\u0AC7 \u0AA1\u0ABF\u0AB8\u0ACD\u0A9A\u0ABE\u0AB0\u0ACD\u0A9C \u0AB8\u0AAE\u0AB0\u0AC0 \u0A9A\u0AC7\u0A95\u0AB2\u0ABF\u0AB8\u0ACD\u0A9F:",
        "\u2022 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0\u0AA8\u0AC0 \u0A93\u0AB3\u0A96, \u0AA6\u0ABE\u0A96\u0AB2/\u0AA1\u0ABF\u0AB8\u0ACD\u0A9A\u0ABE\u0AB0\u0ACD\u0A9C \u0AA4\u0ABE\u0AB0\u0AC0\u0A96 \u0A85\u0AA8\u0AC7 \u0AA8\u0ABF\u0AAF\u0AC1\u0A95\u0ACD\u0AA4 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0.",
        "\u2022 \u0AAE\u0AC1\u0A96\u0ACD\u0AAF \u0AB2\u0A95\u0ACD\u0AB7\u0AA3\u0ACB, \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2 \u0AB8\u0ABE\u0AB0\u0AB5\u0ABE\u0AB0\u0AA8\u0ACB \u0AB8\u0ABE\u0AB0\u0ABE\u0A82\u0AB6 \u0A85\u0AA8\u0AC7 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0AA6\u0ACD\u0AB5\u0ABE\u0AB0\u0ABE \u0AA8\u0ABF\u0AB6\u0ACD\u0A9A\u0ABF\u0AA4 \u0A85\u0A82\u0AA4\u0ABF\u0AAE \u0AA8\u0ABF\u0AA6\u0ABE\u0AA8.",
        "\u2022 \u0AAE\u0AC1\u0A96\u0ACD\u0AAF \u0AA4\u0AAA\u0ABE\u0AB8 (\u0AAE\u0ABE\u0AA4\u0ACD\u0AB0 RELEASED \u0AB0\u0ABF\u0AAA\u0ACB\u0AB0\u0ACD\u0A9F \u0A9C\u0ACB\u0AA1\u0ACB).",
        "\u2022 \u0AA1\u0ABF\u0AB8\u0ACD\u0A9A\u0ABE\u0AB0\u0ACD\u0A9C \u0AA6\u0AB5\u0ABE\u0A93, \u0A9A\u0AC7\u0AA4\u0AB5\u0AA3\u0AC0 \u0A9A\u0ABF\u0AB9\u0ACD\u0AA8\u0ACB, \u0A86\u0AB9\u0ABE\u0AB0 \u0AB8\u0AB2\u0ABE\u0AB9 \u0A85\u0AA8\u0AC7 \u0AAB\u0ACB\u0AB2\u0ACB-\u0A85\u0AAA \u0AA4\u0ABE\u0AB0\u0AC0\u0A96."
      ].join("\n")
    }
  },
  {
    id: "doctor_schedule_slots",
    route: "/opd/schedules",
    menuLabel: "Doctor Schedules",
    keywords: [
      "time slot",
      "doctor slot",
      "schedule slot",
      "opd schedule",
      "patient booking visibility",
      "\u091F\u093E\u0907\u092E \u0938\u094D\u0932\u0949\u091F",
      "\u0AB6\u0AC5\u0AA1\u0ACD\u0AAF\u0AC2\u0AB2",
      "\u0A9F\u0ABE\u0A87\u0AAE \u0AB8\u0ACD\u0AB2\u0ACB\u0A9F"
    ],
    answer: {
      en: [
        "Verified Doctor Schedules & Slot Visibility (Menu: Doctor Schedules \u2192 /opd/schedules):",
        "1. Configure clinic days, start/end times, slot duration, and teleconsult eligibility per hospital/branch.",
        "2. Reception OPD bookings (/opd/appointments) and authorized Patient Portal bookings (/portal) read active schedules hospital-wise.",
        "3. Verify active user status and matching hospital/branch membership if slots do not appear."
      ].join("\n"),
      hi: [
        "\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u0921\u0949\u0915\u094D\u091F\u0930 \u0936\u0947\u0921\u094D\u092F\u0942\u0932 \u0914\u0930 \u0938\u094D\u0932\u0949\u091F (\u092E\u0947\u0928\u0942: \u0921\u0949\u0915\u094D\u091F\u0930 \u0936\u0947\u0921\u094D\u092F\u0942\u0932 \u2192 /opd/schedules):",
        "1. \u092A\u094D\u0930\u0924\u094D\u092F\u0947\u0915 \u0905\u0938\u094D\u092A\u0924\u093E\u0932/\u0936\u093E\u0916\u093E \u0915\u0947 \u0932\u093F\u090F \u0926\u093F\u0928, \u0938\u092E\u092F, \u0938\u094D\u0932\u0949\u091F \u0905\u0935\u0927\u093F \u0914\u0930 \u091F\u0947\u0932\u0940\u0915\u0902\u0938\u0932\u094D\u091F \u092F\u094B\u0917\u094D\u092F\u0924\u093E \u0938\u0947\u091F \u0915\u0930\u0947\u0902\u0964",
        "2. \u0930\u093F\u0938\u0947\u092A\u094D\u0936\u0928 (/opd/appointments) \u0914\u0930 \u0930\u094B\u0917\u0940 \u092A\u094B\u0930\u094D\u091F\u0932 (/portal) \u0926\u094B\u0928\u094B\u0902 \u0938\u0915\u094D\u0930\u093F\u092F \u0936\u0947\u0921\u094D\u092F\u0942\u0932 \u0915\u093E \u0909\u092A\u092F\u094B\u0917 \u0915\u0930\u0924\u0947 \u0939\u0948\u0902\u0964"
      ].join("\n"),
      gu: [
        "\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0AB6\u0AC7\u0AA1\u0ACD\u0AAF\u0AC2\u0AB2 \u0A85\u0AA8\u0AC7 \u0AB8\u0ACD\u0AB2\u0ACB\u0A9F (\u0AAE\u0AC7\u0AA8\u0AC2: \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0AB6\u0AC7\u0AA1\u0ACD\u0AAF\u0AC2\u0AB2 \u2192 /opd/schedules):",
        "1. \u0AA6\u0AB0\u0AC7\u0A95 \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2/\u0AAC\u0ACD\u0AB0\u0ABE\u0AA8\u0ACD\u0A9A \u0AAE\u0ABE\u0A9F\u0AC7 \u0AA6\u0ABF\u0AB5\u0AB8, \u0AB8\u0AAE\u0AAF, \u0AB8\u0ACD\u0AB2\u0ACB\u0A9F \u0A85\u0AB5\u0AA7\u0ABF \u0A85\u0AA8\u0AC7 \u0A9F\u0AC7\u0AB2\u0ABF\u0AAE\u0AC7\u0AA1\u0ABF\u0AB8\u0ABF\u0AA8 \u0AAA\u0ABE\u0AA4\u0ACD\u0AB0\u0AA4\u0ABE \u0AB8\u0AC7\u0A9F \u0A95\u0AB0\u0ACB.",
        "2. \u0AB0\u0ABF\u0AB8\u0AC7\u0AAA\u0ACD\u0AB6\u0AA8 (/opd/appointments) \u0A85\u0AA8\u0AC7 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2 (/portal) \u0AAC\u0A82\u0AA8\u0AC7 \u0AB8\u0A95\u0ACD\u0AB0\u0ABF\u0AAF \u0AB6\u0AC7\u0AA1\u0ACD\u0AAF\u0AC2\u0AB2\u0AA8\u0ACB \u0A89\u0AAA\u0AAF\u0ACB\u0A97 \u0A95\u0AB0\u0AC7 \u0A9B\u0AC7."
      ].join("\n")
    }
  }
];
function matchVerifiedHmsKnowledge(query, language) {
  const q = query.toLowerCase().trim();
  if (!q) return null;
  let best = null;
  for (const topic of VERIFIED_HMS_TOPICS) {
    let score = 0;
    for (const kw of topic.keywords) {
      if (q.includes(kw.toLowerCase())) {
        score += kw.length >= 12 ? 6 : kw.length >= 6 ? 3 : 2;
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { topic, score };
    }
  }
  if (!best) return null;
  return {
    topic: best.topic,
    text: best.topic.answer[language] || best.topic.answer.en
  };
}
function buildVerifiedRouteSummaryForSystemPrompt() {
  return [
    "VERIFIED TAQVION HMS ROUTES & MENU NAMES (use ONLY these real routes, never invent menus):",
    "\u2022 Patient Directory & Registration: /patients",
    "\u2022 OPD & Appointments: /opd/appointments",
    "\u2022 Doctor Schedules: /opd/schedules",
    "\u2022 Telemedicine (Video): /telemedicine (doctor launch: /teleconsult/doctor/:appointmentId)",
    "\u2022 Doctor Home / EMR Encounter / Results Inbox: /emr/home, /emr/encounter/:appointmentId, /emr/results",
    "\u2022 Laboratory (LIS) & Catalog / PDFs: /lis (independent lifecycle: ORDERED \u2192 COLLECTED \u2192 RECEIVED \u2192 IN PROCESS \u2192 RESULTED \u2192 VERIFIED \u2192 VALIDATED \u2192 RELEASED)",
    "\u2022 Pharmacy & Narcotics (FEFO): /pharmacy",
    "\u2022 Central Store (tab: Item Master): /store",
    "\u2022 Billing & Accounts: /billing | Insurance / TPA: /insurance",
    "\u2022 IPD & Nursing: /ipd | Emergency: /er | ICU: /icu | Operation Theatre: /ot | Radiology: /radiology",
    "\u2022 Dietary & Kitchen: /support/dietary | Grievance & Feedback: /support/grievance",
    "\u2022 Patient Portal (PWA): /portal (shows RELEASED lab reports only; blocked from staff AI)",
    "\u2022 Owner KPI Analytics: /analytics/owner | Assistive AI Workbench: /ai-assistant",
    "\u2022 Hospitals, Depts & Beds (profile): /admin/organization",
    "\u2022 Users & Role Matrix (doctors & permissions): /admin/users-roles",
    "\u2022 Services & Pricing: /admin/services",
    "\u2022 Branding & Integrations (Logo & Branding, Billing & Payment QR, Doctor-Wise Manual Google Meet links, WhatsApp Cloud API): /admin/branding",
    "\u2022 Compliance & Audit: /governance/compliance, /governance/audit"
  ].join("\n");
}

// server/aiService.ts
var DEFAULT_GEMINI_MODEL_ID = "gemini-helium";
var GEMINI_PROVIDER_LABEL = "Google Gemini (Server-Side Interactions API)";
var DEMO_PROVIDER_LABEL = "MockAssistiveAiProvider (Explicit Demo Fallback)";
var DEMO_MODEL_ID = "taqvion-mock-assist-v1";
var DEPRECATED_MODEL_PATTERN = /^(?:gemini-1\.|gemini-2\.0|gemini-pro$|gemini-1\.5)/i;
function resolveGeminiModel() {
  const raw = String(process.env.GEMINI_MODEL || "").trim();
  if (!raw) return DEFAULT_GEMINI_MODEL_ID;
  if (DEPRECATED_MODEL_PATTERN.test(raw)) {
    throw new Error(
      `DEPRECATED_MODEL: Configured GEMINI_MODEL "${raw}" is deprecated. Use "${DEFAULT_GEMINI_MODEL_ID}" or a supported current model.`
    );
  }
  return raw;
}
var PANEL_ROLE_ALLOWLIST = {
  reception: ["super_admin", "hospital_owner", "hospital_admin", "tenant_admin", "reception", "receptionist", "front_desk", "opd_coordinator"],
  doctor: ["super_admin", "hospital_owner", "hospital_admin", "tenant_admin", "doctor", "resident", "consultant", "physician", "surgeon"],
  nursing: ["super_admin", "hospital_owner", "hospital_admin", "tenant_admin", "nurse", "nursing_supervisor", "ward_nurse", "doctor", "medical_director"],
  lab: ["super_admin", "hospital_owner", "hospital_admin", "tenant_admin", "lab_tech", "lab_technician", "pathologist", "lab_admin"],
  pharmacy: ["super_admin", "hospital_owner", "hospital_admin", "tenant_admin", "pharmacist", "pharmacy", "store_keeper", "inventory"],
  store: ["super_admin", "hospital_owner", "hospital_admin", "tenant_admin", "store_keeper", "store_manager", "inventory", "pharmacist", "owner", "medical_director"],
  billing: ["super_admin", "hospital_owner", "hospital_admin", "tenant_admin", "billing", "accountant", "billing_clerk", "cashier", "insurance"],
  owner: ["super_admin", "hospital_owner", "hospital_admin", "tenant_admin", "owner", "medical_director"],
  general: [
    "super_admin",
    "hospital_owner",
    "hospital_admin",
    "tenant_admin",
    "doctor",
    "resident",
    "consultant",
    "physician",
    "surgeon",
    "reception",
    "receptionist",
    "front_desk",
    "opd_coordinator",
    "nurse",
    "lab_tech",
    "lab_technician",
    "pathologist",
    "lab_admin",
    "pharmacist",
    "pharmacy",
    "store_keeper",
    "inventory",
    "billing",
    "accountant",
    "billing_clerk",
    "cashier",
    "insurance",
    "owner",
    "medical_director",
    "hr"
  ]
};
function normalizeRoleCode(roleCode) {
  return String(roleCode || "").trim().toLowerCase();
}
function isAuthorizedForAiPanel(roleCodes, panelContext) {
  const normalized = roleCodes.map(normalizeRoleCode).filter(Boolean);
  if (normalized.length === 0) return false;
  if (normalized.includes("patient_portal") && normalized.every((r) => r === "patient_portal")) {
    return false;
  }
  const allowlist = PANEL_ROLE_ALLOWLIST[panelContext] || PANEL_ROLE_ALLOWLIST.general;
  return normalized.some((r) => allowlist.includes(r));
}
function isStaffAuthorizedForAi(roleCodes) {
  return isAuthorizedForAiPanel(roleCodes, "general");
}
function redactPhiForAudit(text) {
  return String(text || "").replace(/\b\d{2}-\d{4}-\d{4}-\d{4}\b/g, "[ABHA-REDACTED]").replace(/\b[a-zA-Z0-9._-]+@(?:abdm|sbx)\b/gi, "[ABHA-ADDR-REDACTED]").replace(/\b[6-9]\d{9}\b/g, "[MOBILE-REDACTED]").replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[EMAIL-REDACTED]").replace(/\s+/g, " ").trim().slice(0, 120);
}
function buildPanelSystemInstruction(panelContext, hospitalName, language = "en") {
  const scopeDesc = {
    reception: "Reception & Front-Desk context: Assist ONLY with appointments, OPD check-in, registration checklists, queue flow, and patient communication templates.",
    doctor: "Doctor & Clinician context: Assist ONLY with structuring clinician-provided dictation into AI DRAFT SOAP notes, visit checklists, or discharge summary drafts.",
    nursing: "IPD & Nursing context: Assist ONLY with nursing handoff checklists, MAR verification steps, ward readiness, and dietary coordination guidance.",
    lab: "Laboratory (LIS) context: Assist ONLY with sample workflow steps, turnaround optimization, SOP checklists, and drafting review notes.",
    pharmacy: "Pharmacy & Inventory context: Assist ONLY with stock rotation, expiry review checklists, FEFO dispensing workflows, and purchase planning guidance.",
    store: "Central Store & Inventory context: Assist ONLY with Item Master setup, indent workflows, purchase orders, stock receipts, and reorder checklists.",
    billing: "Billing & RCM context: Assist ONLY with invoice reconciliation checklists, pre-discharge audit guidance, TPA claim documentation steps, and payment workflow help.",
    owner: "Hospital Owner Executive context: Assist ONLY using aggregated non-PHI operational KPIs provided in the request (revenue, collections, occupancy, ALOS, OPD volume, lab TAT, claim rejection, expiry value, satisfaction, attendance).",
    general: "Hospital Operations context: Provide concise workflow assistance scoped to the authorized staff member."
  };
  const langRule = language === "gu" ? "Respond in clear, natural Gujarati (\u0A97\u0AC1\u0A9C\u0AB0\u0ABE\u0AA4\u0AC0) while keeping exact HMS route paths (like /patients, /store, /lis) in English." : language === "hi" ? "Respond in clear, natural Hindi (\u0939\u093F\u0928\u094D\u0926\u0940) while keeping exact HMS route paths (like /patients, /store, /lis) in English." : "Respond in clear, concise English.";
  const hospLine = hospitalName ? `Active Hospital: ${hospitalName}.` : "";
  return [
    `You are the TAQVION AI Assistant. ${hospLine}`,
    `Current Screen Context (supporting hint only \u2014 NEVER override the user's explicit question): ${scopeDesc[panelContext] || scopeDesc.general}`,
    "CONTEXT PRIORITY ORDER:",
    "1. Authenticated role and authorization boundaries.",
    "2. Tenant/hospital isolation (never leak cross-hospital data).",
    "3. Explicit user question (answer what the user actually asked, even if it relates to another authorized HMS module, e.g. discharge checklist asked from Results Inbox).",
    "4. Current route/module as supporting context only.",
    "5. Verified HMS routes & menus below.",
    "6. Provided authorized operational data only.",
    langRule,
    buildVerifiedRouteSummaryForSystemPrompt(),
    "STRICT SAFETY & HONESTY RULES:",
    '1. Mark clinical documentation outputs strictly as "CLINICAL DOCUMENTATION DRAFT" requiring licensed clinician review and sign-off.',
    "2. NEVER diagnose a patient, prescribe medications, place clinical orders, release lab reports, modify bills, or alter patient records.",
    "3. NEVER fabricate patient records, lab values, UHIDs, invoice numbers, or statistics not explicitly provided in the user prompt/context.",
    "4. NEVER claim that you completed an action inside the HMS database or sent any message/order.",
    "5. Keep responses concise, structured, and actionable for Indian hospital staff workflows.",
    "6. If patient-specific data or live DB status is missing from the prompt, explicitly state that you cannot see or verify it and ask the staff member to verify in the HMS screen."
  ].join("\n");
}
function sanitizeContextSummary(panelContext, raw) {
  if (!raw || typeof raw !== "object") return {};
  const blockedKeys = /* @__PURE__ */ new Set([
    "patientname",
    "fullname",
    "mobile",
    "phone",
    "email",
    "abhanumber",
    "abhaaddress",
    "dob",
    "address",
    "password",
    "apikey",
    "token",
    "secret"
  ]);
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const lk = k.toLowerCase();
    if (blockedKeys.has(lk)) continue;
    if (panelContext === "owner" && (lk.includes("patient") || lk.includes("uhid"))) continue;
    if (typeof v === "string") {
      out[k] = v.slice(0, 400);
    } else if (typeof v === "number" || typeof v === "boolean" || v === null) {
      out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 12);
    } else if (typeof v === "object") {
      out[k] = JSON.parse(JSON.stringify(v).slice(0, 800));
    }
  }
  return out;
}
function getGeminiApiKeyPresence() {
  const key = process.env.GEMINI_API_KEY;
  return typeof key === "string" && key.trim().length > 10;
}
var lastVerifiedHealth = null;
function formatUpstreamError(err) {
  const msg = err instanceof Error ? err.message : String(err || "Unknown Gemini API error");
  if (/API_KEY_INVALID|401|403|PERMISSION_DENIED/i.test(msg)) {
    return "Gemini API rejected the server-side GEMINI_API_KEY. Verify the secret in Settings > Secrets.";
  }
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return "Gemini API rate limit or quota exceeded. Retry shortly or check API quota.";
  }
  if (/timeout|abort|ENOTFOUND|ECONNREFUSED|fetch failed/i.test(msg)) {
    return "Unable to reach Gemini API from the server (network/connectivity error).";
  }
  if (/400|INVALID_ARGUMENT/i.test(msg)) {
    return "Gemini API rejected the request payload format.";
  }
  return "Gemini API request failed on the server. Verify GEMINI_API_KEY and connectivity.";
}
function createGeminiClient() {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured in server environment.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
function isTransientUpstreamError(err) {
  const msg = err instanceof Error ? err.message : String(err || "");
  if (/API_KEY_INVALID|401|403|PERMISSION_DENIED|400|INVALID_ARGUMENT|DEPRECATED_MODEL/i.test(msg)) {
    return false;
  }
  return /503|502|500|UNAVAILABLE|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg);
}
async function checkGeminiHealth(options) {
  const configured = getGeminiApiKeyPresence();
  if (!configured) {
    lastVerifiedHealth = null;
    return {
      status: "DEMO MODE",
      provider: DEMO_PROVIDER_LABEL,
      model: DEMO_MODEL_ID,
      configured: false,
      connected: false,
      isDemoFallback: true,
      verifiedAt: null,
      reason: "GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets (server-side only) to enable live Gemini AI. Explicit demo fallback remains available."
    };
  }
  let activeModel = DEFAULT_GEMINI_MODEL_ID;
  try {
    activeModel = resolveGeminiModel();
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Invalid GEMINI_MODEL configured.";
    lastVerifiedHealth = { ok: false, verifiedAt: (/* @__PURE__ */ new Date()).toISOString(), reason };
    return {
      status: "AI UNAVAILABLE",
      provider: GEMINI_PROVIDER_LABEL,
      model: String(process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL_ID),
      configured: true,
      connected: false,
      isDemoFallback: false,
      verifiedAt: lastVerifiedHealth.verifiedAt,
      reason
    };
  }
  if (!options?.liveVerify) {
    if (lastVerifiedHealth) {
      return {
        status: lastVerifiedHealth.ok ? "AI CONNECTED" : "AI UNAVAILABLE",
        provider: GEMINI_PROVIDER_LABEL,
        model: activeModel,
        configured: true,
        connected: lastVerifiedHealth.ok,
        isDemoFallback: false,
        verifiedAt: lastVerifiedHealth.verifiedAt,
        reason: lastVerifiedHealth.reason
      };
    }
    return {
      status: "AI UNAVAILABLE",
      provider: GEMINI_PROVIDER_LABEL,
      model: activeModel,
      configured: true,
      connected: false,
      isDemoFallback: false,
      verifiedAt: null,
      reason: 'GEMINI_API_KEY is present on the server, but live connectivity has not been verified yet. Click "Verify AI Connection" to test.'
    };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12e3);
  try {
    const ai = createGeminiClient();
    const interaction = await Promise.race([
      ai.interactions.create({
        model: activeModel,
        input: "Reply with the single word READY.",
        store: false
      }),
      new Promise((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("timeout")));
      })
    ]);
    clearTimeout(timeout);
    const verifiedAt = (/* @__PURE__ */ new Date()).toISOString();
    const okText = String(interaction?.output_text || "").trim();
    if (!okText) {
      lastVerifiedHealth = {
        ok: false,
        verifiedAt,
        reason: "Gemini returned an empty health check response."
      };
      return {
        status: "AI UNAVAILABLE",
        provider: GEMINI_PROVIDER_LABEL,
        model: activeModel,
        configured: true,
        connected: false,
        isDemoFallback: false,
        verifiedAt,
        reason: lastVerifiedHealth.reason
      };
    }
    lastVerifiedHealth = {
      ok: true,
      verifiedAt,
      reason: `Authenticated server-side health check succeeded using ${activeModel}.`
    };
    return {
      status: "AI CONNECTED",
      provider: GEMINI_PROVIDER_LABEL,
      model: activeModel,
      configured: true,
      connected: true,
      isDemoFallback: false,
      verifiedAt,
      reason: lastVerifiedHealth.reason
    };
  } catch (err) {
    clearTimeout(timeout);
    const verifiedAt = (/* @__PURE__ */ new Date()).toISOString();
    const reason = formatUpstreamError(err);
    lastVerifiedHealth = { ok: false, verifiedAt, reason };
    return {
      status: "AI UNAVAILABLE",
      provider: GEMINI_PROVIDER_LABEL,
      model: activeModel,
      configured: true,
      connected: false,
      isDemoFallback: false,
      verifiedAt,
      reason
    };
  }
}
function buildDemoFallbackReply(input) {
  const cleanMsg = input.message.trim();
  const lang = input.language ?? detectLanguage(cleanMsg);
  const q = cleanMsg.toLowerCase();
  const headerFor = (kind) => {
    const labelMap = {
      en: {
        workflow_guidance: "[DEMO MODE \xB7 HMS Workflow Guidance \u2014 Not generated by live Gemini AI.]",
        operational_assistance: "[DEMO MODE \xB7 Operational Assistance \u2014 Verify live figures in HMS.]",
        clinical_draft: "[DEMO MODE \xB7 CLINICAL DRAFT \u2014 Clinician review required. Not live Gemini AI.]"
      },
      hi: {
        workflow_guidance: "[DEMO MODE \xB7 HMS \u0915\u093E\u0930\u094D\u092F\u092A\u094D\u0930\u0923\u093E\u0932\u0940 \u092E\u093E\u0930\u094D\u0917\u0926\u0930\u094D\u0936\u0928 \u2014 \u0932\u093E\u0907\u0935 Gemini AI \u0909\u0924\u094D\u0924\u0930 \u0928\u0939\u0940\u0902\u0964]",
        operational_assistance: "[DEMO MODE \xB7 \u092A\u0930\u093F\u091A\u093E\u0932\u0928 \u0938\u0939\u093E\u092F\u0924\u093E \u2014 \u0932\u093E\u0907\u0935 \u0906\u0902\u0915\u0921\u093C\u0947 HMS \u092E\u0947\u0902 \u091C\u093E\u0902\u091A\u0947\u0902\u0964]",
        clinical_draft: "[DEMO MODE \xB7 CLINICAL DRAFT \u2014 \u091A\u093F\u0915\u093F\u0924\u094D\u0938\u0915 \u0938\u092E\u0940\u0915\u094D\u0937\u093E \u0906\u0935\u0936\u094D\u092F\u0915\u0964 \u0932\u093E\u0907\u0935 Gemini AI \u0928\u0939\u0940\u0902\u0964]"
      },
      gu: {
        workflow_guidance: "[DEMO MODE \xB7 HMS \u0A95\u0ABE\u0AB0\u0ACD\u0AAF\u0AAA\u0ACD\u0AB0\u0AA3\u0ABE\u0AB2\u0AC0 \u0AAE\u0ABE\u0AB0\u0ACD\u0A97\u0AA6\u0AB0\u0ACD\u0AB6\u0AA8 \u2014 \u0AB2\u0ABE\u0A87\u0AB5 Gemini AI \u0A9C\u0AB5\u0ABE\u0AAC \u0AA8\u0AA5\u0AC0.]",
        operational_assistance: "[DEMO MODE \xB7 \u0A93\u0AAA\u0AB0\u0AC7\u0AB6\u0AA8\u0AB2 \u0AB8\u0AB9\u0ABE\u0AAF \u2014 \u0AB2\u0ABE\u0A87\u0AB5 \u0A86\u0A82\u0A95\u0AA1\u0ABE HMS \u0AAE\u0ABE\u0A82 \u0A9A\u0A95\u0ABE\u0AB8\u0ACB.]",
        clinical_draft: "[DEMO MODE \xB7 CLINICAL DRAFT \u2014 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0\u0AA8\u0AC0 \u0AB8\u0AAE\u0AC0\u0A95\u0ACD\u0AB7\u0ABE \u0AAB\u0AB0\u0A9C\u0ABF\u0AAF\u0ABE\u0AA4. \u0AB2\u0ABE\u0A87\u0AB5 Gemini AI \u0AA8\u0AA5\u0AC0.]"
      }
    };
    return labelMap[lang][kind];
  };
  const knowledgeHit = matchVerifiedHmsKnowledge(cleanMsg, lang);
  if (knowledgeHit) {
    const kind = knowledgeHit.topic.kind === "clinical_draft" ? "clinical_draft" : "workflow_guidance";
    return {
      reply: `${headerFor(kind)}
${knowledgeHit.text}`,
      responseKind: kind,
      requiresClinicianReview: kind === "clinical_draft"
    };
  }
  if (input.panelContext === "reception") {
    return {
      responseKind: "workflow_guidance",
      requiresClinicianReview: false,
      reply: [
        headerFor("workflow_guidance"),
        `Front-desk checklist for: "${cleanMsg.slice(0, 120)}"`,
        "\u2022 Confirm active hospital/branch and verify patient UHID or mobile in Patient Directory (/patients).",
        "\u2022 Check live doctor slot availability in OPD & Appointments (/opd/appointments) or Telemedicine (/telemedicine).",
        "\u2022 Verify consent status for new registrations and confirm payment mode at desk.",
        "Note: No appointment or registration was modified by this assistant."
      ].join("\n")
    };
  }
  if (input.panelContext === "doctor") {
    const sentences = cleanMsg.split(/[.!?\n]+/).map((s) => s.trim()).filter(Boolean);
    const lead = sentences[0] || cleanMsg;
    return {
      responseKind: "clinical_draft",
      requiresClinicianReview: true,
      reply: [
        headerFor("clinical_draft"),
        `Subjective: [CLINICAL DRAFT] ${lead}.`,
        "Objective: [CLINICAL DRAFT] Verify current vitals, allergies, and physical examination findings in Encounter Workspace.",
        "Assessment Consideration: [NOT A DIAGNOSIS] Clinician review required.",
        "Plan Checklist: [NO ORDERS OR RX ISSUED] Review investigations, medication plan, allergies, and follow-up precautions before signing."
      ].join("\n")
    };
  }
  if (input.panelContext === "nursing") {
    return {
      responseKind: "workflow_guidance",
      requiresClinicianReview: true,
      reply: [
        headerFor("workflow_guidance"),
        `IPD & Nursing workflow checklist for: "${cleanMsg.slice(0, 120)}"`,
        "\u2022 Verify bed assignment, active vitals, and MAR medication timings inside IPD & Nursing (/ipd).",
        "\u2022 Coordinate patient meal restrictions with Dietary & Kitchen (/support/dietary).",
        "\u2022 Escalate abnormal vitals immediately to the assigned physician. No clinical order was modified."
      ].join("\n")
    };
  }
  if (input.panelContext === "lab") {
    return {
      responseKind: "workflow_guidance",
      requiresClinicianReview: false,
      reply: [
        headerFor("workflow_guidance"),
        `LIS workflow checklist for: "${cleanMsg.slice(0, 120)}"`,
        "\u2022 Each investigation follows its own independent lifecycle: ORDERED \u2192 COLLECTED \u2192 RECEIVED \u2192 IN PROCESS \u2192 RESULTED \u2192 VERIFIED \u2192 VALIDATED \u2192 RELEASED (/lis).",
        "\u2022 Draft/Verified previews stay watermarked DRAFT - NOT RELEASED and hidden from the Patient Portal (/portal).",
        "\u2022 Authorized pathologist validation and release are required before final patient PDF access.",
        "Note: No lab status or result was modified by this assistant."
      ].join("\n")
    };
  }
  if (input.panelContext === "pharmacy") {
    return {
      responseKind: "workflow_guidance",
      requiresClinicianReview: false,
      reply: [
        headerFor("workflow_guidance"),
        `Pharmacy workflow guidance for: "${cleanMsg.slice(0, 120)}"`,
        "\u2022 Follow FEFO (First-Expiry-First-Out) batch selection inside Pharmacy & Narcotics (/pharmacy).",
        "\u2022 Flag batches expiring within 30/60/90 days for stock rotation or return review.",
        "\u2022 Verify active prescription signature and Schedule H/H1/X register requirements before dispensing.",
        "Note: No stock or dispensing record was changed by this assistant."
      ].join("\n")
    };
  }
  if (input.panelContext === "store") {
    return {
      responseKind: "workflow_guidance",
      requiresClinicianReview: false,
      reply: [
        headerFor("workflow_guidance"),
        `Central Store workflow guidance for: "${cleanMsg.slice(0, 120)}"`,
        '\u2022 Manage items inside Central Store (/store) \u2192 tab "Item Master".',
        "\u2022 Ensure items are marked active before raising indents or purchase orders.",
        "\u2022 I cannot verify live stock counts without attached DB context; check /store directly."
      ].join("\n")
    };
  }
  if (input.panelContext === "billing") {
    return {
      responseKind: "operational_assistance",
      requiresClinicianReview: false,
      reply: [
        headerFor("operational_assistance"),
        `Billing & RCM checklist for: "${cleanMsg.slice(0, 120)}"`,
        "\u2022 Run pre-discharge audit in Billing & Accounts (/billing) to spot unbilled bed days, MAR charges, or consumables.",
        "\u2022 Check stale unbilled charges (>7 days) and verify cancelled order reversals.",
        "\u2022 Confirm UTR/receipt reconciliation and TPA pre-auth attachments in Insurance / TPA (/insurance).",
        "Note: No invoice, payment, or claim was modified by this assistant."
      ].join("\n")
    };
  }
  if (input.panelContext === "owner") {
    const ctx = input.contextSummary || {};
    const stats = Object.entries(ctx).slice(0, 8).map(([k, v]) => `\u2022 ${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
    return {
      responseKind: "operational_assistance",
      requiresClinicianReview: false,
      reply: [
        headerFor("operational_assistance"),
        `Aggregate KPI review (Zero PHI sent) for: "${cleanMsg.slice(0, 120)}"`,
        ...stats.length > 0 ? stats : ["\u2022 No live aggregate KPI numbers were attached. Open Owner KPI Analytics (/analytics/owner) for reconciled figures."],
        q.includes("trend") ? "\u2022 Tip: Compare 7d vs 30d billed-to-collected ratio, bed occupancy, and lab TAT inside Owner Analytics." : "\u2022 Review underlying drill-down rows inside Owner KPI Analytics (/analytics/owner)."
      ].join("\n")
    };
  }
  if (lang === "gu") {
    return {
      responseKind: "workflow_guidance",
      requiresClinicianReview: false,
      reply: [
        headerFor("workflow_guidance"),
        `\u0AA4\u0AAE\u0ABE\u0AB0\u0ABE \u0AAA\u0ACD\u0AB0\u0AB6\u0ACD\u0AA8 \u0AAE\u0ABE\u0A9F\u0AC7 \u0AAE\u0ABE\u0AB0\u0ACD\u0A97\u0AA6\u0AB0\u0ACD\u0AB6\u0AA8: "${cleanMsg.slice(0, 120)}"`,
        "\u2022 \u0AB9\u0AC1\u0A82 \u0A86 \u0AB2\u0ABE\u0A87\u0AB5 \u0AA1\u0AC7\u0A9F\u0ABE \u0A85\u0AA5\u0AB5\u0ABE \u0A85\u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 \u0AB5\u0ABF\u0A97\u0AA4\u0AA8\u0AC0 \u0AAA\u0AC1\u0AB7\u0ACD\u0A9F\u0ABF \u0A95\u0AB0\u0AC0 \u0AB6\u0A95\u0AA4\u0ACB \u0AA8\u0AA5\u0AC0. \u0A95\u0AC3\u0AAA\u0ABE \u0A95\u0AB0\u0AC0\u0AA8\u0AC7 \u0AB8\u0A82\u0AAC\u0A82\u0AA7\u0ABF\u0AA4 HMS \u0AAE\u0AC7\u0AA8\u0AC2\u0AAE\u0ABE\u0A82 \u0A9A\u0A95\u0ABE\u0AB8\u0ACB.",
        "\u2022 \u0AB8\u0A9A\u0ACB\u0A9F \u0AB2\u0ABE\u0A87\u0AB5 AI \u0A9C\u0AB5\u0ABE\u0AAC\u0ACB \u0AAE\u0ABE\u0A9F\u0AC7 \u0AB8\u0AB0\u0ACD\u0AB5\u0AB0 \u0AAA\u0AB0 GEMINI_API_KEY \u0AB8\u0AC7\u0A9F \u0A95\u0AB0\u0ACB."
      ].join("\n")
    };
  }
  if (lang === "hi") {
    return {
      responseKind: "workflow_guidance",
      requiresClinicianReview: false,
      reply: [
        headerFor("workflow_guidance"),
        `\u0906\u092A\u0915\u0947 \u092A\u094D\u0930\u0936\u094D\u0928 \u0915\u0947 \u0932\u093F\u090F \u092E\u093E\u0930\u094D\u0917\u0926\u0930\u094D\u0936\u0928: "${cleanMsg.slice(0, 120)}"`,
        "\u2022 \u092E\u0948\u0902 \u0932\u093E\u0907\u0935 \u0921\u0947\u091F\u093E \u092F\u093E \u0905\u0938\u0924\u094D\u092F\u093E\u092A\u093F\u0924 \u091C\u093E\u0928\u0915\u093E\u0930\u0940 \u0915\u0940 \u092A\u0941\u0937\u094D\u091F\u093F \u0928\u0939\u0940\u0902 \u0915\u0930 \u0938\u0915\u0924\u093E\u0964 \u0915\u0943\u092A\u092F\u093E \u0938\u0902\u092C\u0902\u0927\u093F\u0924 HMS \u0938\u094D\u0915\u094D\u0930\u0940\u0928 \u092A\u0930 \u091C\u093E\u0902\u091A\u0947\u0902\u0964",
        "\u2022 \u0932\u093E\u0907\u0935 Gemini AI \u0909\u0924\u094D\u0924\u0930 \u0915\u0947 \u0932\u093F\u090F \u0938\u0930\u094D\u0935\u0930 \u092A\u0930 GEMINI_API_KEY \u0915\u0949\u0928\u094D\u092B\u093C\u093F\u0917\u0930 \u0915\u0930\u0947\u0902\u0964"
      ].join("\n")
    };
  }
  return {
    responseKind: "workflow_guidance",
    requiresClinicianReview: false,
    reply: [
      headerFor("workflow_guidance"),
      `Workflow guidance for: "${cleanMsg.slice(0, 120)}"`,
      "\u2022 I cannot verify live patient/database values or unverified workflows in Demo Mode. Enable GEMINI_API_KEY on the server for live AI drafts.",
      "\u2022 Verify all clinical, laboratory, billing, and operational facts directly in the authoritative HMS screen."
    ].join("\n")
  };
}
async function runAiChat(input) {
  const mode = input.mode === "demo" ? "demo" : "live";
  const cleanMessage = String(input.message || "").trim();
  if (!cleanMessage || cleanMessage.length < 2) {
    throw new Error("INVALID_MESSAGE: Enter a message (minimum 2 characters).");
  }
  if (cleanMessage.length > 4e3) {
    throw new Error("INVALID_MESSAGE: Message exceeds maximum length of 4,000 characters.");
  }
  const language = detectLanguage(cleanMessage, input.language);
  const safeContext = sanitizeContextSummary(input.panelContext, input.contextSummary);
  const warnings = [
    "AI DRAFT \u2014 Requires human review. Does not diagnose, prescribe, place orders, release results, or alter HMS records."
  ];
  if (mode === "demo") {
    const demo = buildDemoFallbackReply({
      panelContext: input.panelContext,
      message: cleanMessage,
      language,
      contextSummary: safeContext
    });
    warnings.push("DEMO MODE \u2014 Explicit deterministic demo fallback active (not live Gemini AI).");
    return {
      ok: true,
      status: "DEMO MODE",
      isDemoFallback: true,
      isAiDraft: demo.responseKind === "clinical_draft",
      responseKind: demo.responseKind,
      requiresClinicianReview: demo.requiresClinicianReview,
      provider: DEMO_PROVIDER_LABEL,
      model: DEMO_MODEL_ID,
      panelContext: input.panelContext,
      language,
      reply: demo.reply,
      warnings,
      generatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  if (!getGeminiApiKeyPresence()) {
    throw new Error(
      "GEMINI_NOT_CONFIGURED: Live Gemini AI is unavailable because GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets, or explicitly switch to Demo Mode."
    );
  }
  const activeModel = resolveGeminiModel();
  const historyLines = Array.isArray(input.history) ? input.history.slice(-6).filter((h) => h && (h.role === "user" || h.role === "assistant") && typeof h.text === "string").map((h) => `${h.role === "user" ? "Staff" : "Assistant"}: ${h.text.slice(0, 600)}`) : [];
  const contextBlock = Object.keys(safeContext).length > 0 ? `Authorized Panel Context (aggregate/non-secret only):
${JSON.stringify(safeContext, null, 2)}` : "";
  const promptParts = [
    contextBlock,
    historyLines.length > 0 ? `Recent Conversation:
${historyLines.join("\n")}` : "",
    `Current Staff Request:
${cleanMessage}`
  ].filter(Boolean);
  const systemInstruction = buildPanelSystemInstruction(input.panelContext, input.hospitalName, language);
  const fullInput = promptParts.join("\n\n");
  const callOnce = async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25e3);
    try {
      const ai = createGeminiClient();
      return await Promise.race([
        ai.interactions.create({
          model: activeModel,
          system_instruction: systemInstruction,
          input: fullInput,
          store: false
        }),
        new Promise((_, reject) => {
          controller.signal.addEventListener("abort", () => reject(new Error("timeout")));
        })
      ]);
    } finally {
      clearTimeout(timeout);
    }
  };
  try {
    let interaction;
    try {
      interaction = await callOnce();
    } catch (firstErr) {
      if (!isTransientUpstreamError(firstErr)) throw firstErr;
      await new Promise((r) => setTimeout(r, 600));
      interaction = await callOnce();
    }
    const outputText = String(interaction?.output_text || "").trim();
    if (!outputText) {
      throw new Error("Empty response returned from Gemini API.");
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    lastVerifiedHealth = {
      ok: true,
      verifiedAt: now,
      reason: `Live Gemini response verified via ${activeModel}.`
    };
    const isClinicalContext = input.panelContext === "doctor" || input.panelContext === "nursing" || /discharge|soap|visit note|clinical/i.test(cleanMessage);
    const liveKind = isClinicalContext ? "clinical_draft" : input.panelContext === "owner" || input.panelContext === "billing" ? "operational_assistance" : "workflow_guidance";
    const reply = isClinicalContext && !/^\[?(AI DRAFT|CLINICAL)/i.test(outputText) ? `[CLINICAL DRAFT]
${outputText}` : outputText;
    return {
      ok: true,
      status: "AI CONNECTED",
      isDemoFallback: false,
      isAiDraft: liveKind === "clinical_draft",
      responseKind: liveKind,
      requiresClinicianReview: liveKind === "clinical_draft",
      provider: GEMINI_PROVIDER_LABEL,
      model: activeModel,
      panelContext: input.panelContext,
      language,
      reply,
      warnings,
      generatedAt: now
    };
  } catch (err) {
    const reason = formatUpstreamError(err);
    lastVerifiedHealth = {
      ok: false,
      verifiedAt: (/* @__PURE__ */ new Date()).toISOString(),
      reason
    };
    throw new Error(`GEMINI_UNAVAILABLE: ${reason}`);
  }
}

// server/abdmService.ts
var ALLOWED_ABDM_HOSTS = /* @__PURE__ */ new Set([
  "dev.abdm.gov.in",
  "abhasbx.abdm.gov.in",
  "healthidsbx.abdm.gov.in",
  "live.abdm.gov.in",
  "abha.abdm.gov.in"
]);
function isPrivateOrLoopbackHost(hostname) {
  const h = hostname.toLowerCase().trim();
  if (!h || h === "localhost" || h === "::1" || h.endsWith(".local") || h.endsWith(".internal")) {
    return true;
  }
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) {
    return true;
  }
  const m172 = h.match(/^172\.(\d{1,3})\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}
function validateOfficialAbdmBaseUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return { ok: false, reason: "ABDM_SANDBOX_BASE_URL is not configured." };
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "ABDM_SANDBOX_BASE_URL must be a valid HTTPS URL." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "ABDM_SANDBOX_BASE_URL must use https://." };
  }
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLoopbackHost(host)) {
    return { ok: false, reason: "Private or loopback ABDM base URLs are blocked." };
  }
  if (!ALLOWED_ABDM_HOSTS.has(host)) {
    return {
      ok: false,
      reason: `Host "${host}" is not on the official ABDM gateway allowlist (${Array.from(ALLOWED_ABDM_HOSTS).join(", ")}).`
    };
  }
  return { ok: true, normalized: parsed.origin, host };
}
function validateCallbackBaseUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return { ok: true, value: void 0 };
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Callback Base URL must be a valid HTTPS URL." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Callback Base URL must use https://." };
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return { ok: false, reason: "Callback Base URL cannot point to localhost or a private IP range." };
  }
  return { ok: true, value: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}` };
}
function inspectAbdmEnv() {
  const clientIdConfigured = Boolean((process.env.ABDM_CLIENT_ID || "").trim());
  const clientSecretConfigured = Boolean((process.env.ABDM_CLIENT_SECRET || "").trim());
  const cmIdConfigured = Boolean((process.env.ABDM_CM_ID || "").trim());
  const rawBaseUrl = (process.env.ABDM_SANDBOX_BASE_URL || "").trim();
  const baseCheck = rawBaseUrl ? validateOfficialAbdmBaseUrl(rawBaseUrl) : { ok: false };
  const missingEnvVars = [];
  if (!clientIdConfigured) missingEnvVars.push("ABDM_CLIENT_ID");
  if (!clientSecretConfigured) missingEnvVars.push("ABDM_CLIENT_SECRET");
  if (!rawBaseUrl) missingEnvVars.push("ABDM_SANDBOX_BASE_URL");
  else if (!baseCheck.ok) missingEnvVars.push("ABDM_SANDBOX_BASE_URL (must be allowlisted official HTTPS host)");
  if (!cmIdConfigured) missingEnvVars.push("ABDM_CM_ID");
  return {
    clientIdConfigured,
    clientSecretConfigured,
    baseUrlConfigured: Boolean(rawBaseUrl),
    baseUrlHost: baseCheck.host || null,
    baseUrlNormalized: baseCheck.ok ? baseCheck.normalized : void 0,
    baseUrlAllowed: Boolean(baseCheck.ok),
    cmIdConfigured,
    missingEnvVars
  };
}
function buildAbdmStatusResponse(params) {
  const env = inspectAbdmEnv();
  const config = {
    environment: params.config?.environment === "production" ? "production" : "sandbox",
    hipId: params.config?.hipId || "",
    hipName: params.config?.hipName || params.hospitalName,
    facilityId: params.config?.facilityId || "",
    callbackBaseUrl: params.config?.callbackBaseUrl || "",
    updatedAt: params.config?.updatedAt,
    updatedByName: params.config?.updatedByName,
    lastSandboxVerifyAt: params.config?.lastSandboxVerifyAt,
    lastSandboxVerifyOk: Boolean(params.config?.lastSandboxVerifyOk),
    lastSandboxVerifyMessage: params.config?.lastSandboxVerifyMessage
  };
  const sandboxCredsReady = env.clientIdConfigured && env.clientSecretConfigured && env.baseUrlAllowed && env.cmIdConfigured;
  const sandboxConnected = Boolean(sandboxCredsReady && config.lastSandboxVerifyOk);
  const verifiedIntegration = false;
  const hipConfigured = Boolean(config.hipId && config.facilityId && config.callbackBaseUrl);
  const capabilities = [
    {
      key: "abha_verification",
      label: "ABHA Verification / Linking",
      uiReady: true,
      sandboxConnected: false,
      verifiedIntegration: false,
      statusLabel: "UI READY \xB7 NOT CONNECTED",
      detail: sandboxConnected ? "Gateway session reachable, but ABHA OTP/Aadhaar verification endpoints are not yet executed." : "Format validation and fields are ready; live ABHA M1 verification requires ABDM sandbox credentials."
    },
    {
      key: "hip_configuration",
      label: "HIP Configuration (Hospital-Wise)",
      uiReady: true,
      sandboxConnected,
      verifiedIntegration: false,
      statusLabel: sandboxConnected ? "SANDBOX CONNECTED" : "UI READY \xB7 NOT CONNECTED",
      detail: hipConfigured ? `Hospital HIP metadata saved (${config.hipId} / ${config.facilityId}). External HFR registration unverified.` : "Enter non-secret HIP ID, HFR Facility ID, and HTTPS callback URL for this hospital."
    },
    {
      key: "care_context_linking",
      label: "Care-Context Linking (M2)",
      uiReady: true,
      sandboxConnected: false,
      verifiedIntegration: false,
      statusLabel: "UI READY \xB7 NOT CONNECTED",
      detail: `${params.counts.careContexts} local care-context draft(s). Live /v0.5/links/link/add-contexts push is NOT CONNECTED.`
    },
    {
      key: "consent_management",
      label: "Consent Management (HIE-CM / M3)",
      uiReady: true,
      sandboxConnected: false,
      verifiedIntegration: false,
      statusLabel: "UI READY \xB7 NOT CONNECTED",
      detail: `${params.counts.consentArtefacts} local placeholder artefact(s). Cryptographic HIE-CM consent signing is NOT CONNECTED.`
    },
    {
      key: "fhir_r4_validation",
      label: "FHIR R4 Bundle Validation",
      uiReady: true,
      sandboxConnected: false,
      verifiedIntegration: false,
      statusLabel: "UI READY \xB7 LOCAL ONLY",
      detail: "Local structural R4 validator is active (Bundle, references, resource schemas). Official NHA NRCES IG validator is NOT CONNECTED."
    },
    {
      key: "integration_audit_logs",
      label: "Integration Audit Logs",
      uiReady: true,
      sandboxConnected,
      verifiedIntegration: false,
      statusLabel: "UI READY \xB7 LOCAL ONLY",
      detail: `${params.counts.auditEvents} compliance/ABDM audit event(s) logged locally with tenant/hospital scoping.`
    }
  ];
  return {
    ok: true,
    hospitalId: params.hospitalId,
    tenantId: params.tenantId,
    dataEnvironment: params.isDemoData ? "DEMO / TEST DATA" : "PRODUCTION",
    tiers: {
      uiReady: true,
      sandboxConnected,
      verifiedIntegration
    },
    overallStatus: verifiedIntegration ? "VERIFIED INTEGRATION" : sandboxConnected ? "SANDBOX CONNECTED" : "NOT CONNECTED",
    envStatus: {
      clientIdConfigured: env.clientIdConfigured,
      clientSecretConfigured: env.clientSecretConfigured,
      baseUrlConfigured: env.baseUrlConfigured,
      baseUrlHost: env.baseUrlHost,
      baseUrlAllowed: env.baseUrlAllowed,
      cmIdConfigured: env.cmIdConfigured,
      missingEnvVars: env.missingEnvVars
    },
    hospitalConfig: config,
    capabilities,
    certificationDisclaimer: "NOT ABDM/NHA CERTIFIED and NOT a guarantee of DPDP legal compliance. Do not represent sandbox or local validation checks as government certification.",
    counts: params.counts
  };
}
async function verifyAbdmSandboxSession() {
  const env = inspectAbdmEnv();
  const verifiedAt = (/* @__PURE__ */ new Date()).toISOString();
  if (env.missingEnvVars.length > 0 || !env.baseUrlNormalized) {
    return {
      ok: false,
      verifiedAt,
      missingEnvVars: env.missingEnvVars,
      message: `NOT CONNECTED \u2014 Missing server environment configuration: ${env.missingEnvVars.join(", ")}. Configure these in server environment / Settings > Secrets.`
    };
  }
  const targetUrl = `${env.baseUrlNormalized}/gateway/v0.5/sessions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12e3);
  try {
    const res = await fetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        clientId: process.env.ABDM_CLIENT_ID.trim(),
        clientSecret: process.env.ABDM_CLIENT_SECRET.trim()
      }),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) {
      return {
        ok: false,
        verifiedAt,
        httpStatus: res.status,
        message: `NOT CONNECTED \u2014 ABDM sandbox gateway (${env.baseUrlHost}) responded HTTP ${res.status}. Verify ABDM_CLIENT_ID / ABDM_CLIENT_SECRET and sandbox onboarding.`
      };
    }
    const payload = await res.json().catch(() => null);
    if (!payload?.accessToken) {
      return {
        ok: false,
        verifiedAt,
        httpStatus: res.status,
        message: `NOT CONNECTED \u2014 ABDM sandbox gateway responded HTTP ${res.status} without an accessToken.`
      };
    }
    return {
      ok: true,
      verifiedAt,
      httpStatus: res.status,
      message: `SANDBOX CONNECTED \u2014 Verified session token issued by ${env.baseUrlHost} (token discarded; not stored or returned).`
    };
  } catch (err) {
    clearTimeout(timer);
    const detail = err instanceof Error && err.name === "AbortError" ? "request timed out" : "network connectivity failed";
    return {
      ok: false,
      verifiedAt,
      message: `NOT CONNECTED \u2014 Could not reach official ABDM sandbox host (${env.baseUrlHost}): ${detail}.`
    };
  }
}

// server/demoAccess.ts
import crypto2 from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// src/data/demoPanels.ts
var DEMO_TENANT_ID = "ten-arogya";
var DEMO_HOSPITAL_ID = "hosp-arogya-1";
var DEMO_BRANCH_ID = "br-ahm";
var DEMO_PUBLIC_LOGIN_URL = "https://tacvnhms.site/demo-login";
var DEMO_PANEL_CATALOG = [
  {
    id: "hospital_owner",
    label: "Hospital Owner",
    shortLabel: "Owner",
    description: "Executive revenue KPIs, occupancy, multi-branch analytics, and operations overview.",
    category: "Management",
    backingRoleCode: "hospital_owner",
    backingUserId: "usr-arogya-owner",
    defaultRoute: "/analytics/owner",
    allowedRoutePrefixes: [
      "/",
      "/analytics/owner",
      "/analytics/data-quality",
      "/opd/reports",
      "/billing",
      "/insurance",
      "/patients",
      "/admin/organization",
      "/governance/audit",
      "/governance/break-glass",
      "/ai-assistant",
      "/ecosystem",
      "/training"
    ]
  },
  {
    id: "hospital_admin",
    label: "Hospital Admin",
    shortLabel: "Admin",
    description: "Departments, beds, tariffs, users/roles, branding, numbering, checklists & compliance.",
    category: "Management",
    backingRoleCode: "hospital_admin",
    backingUserId: "usr-arogya-admin",
    defaultRoute: "/admin/organization",
    allowedRoutePrefixes: [
      "/",
      "/admin/organization",
      "/admin/users-roles",
      "/admin/services",
      "/admin/numbering",
      "/admin/branding",
      "/admin/emr-templates",
      "/admin/checklist",
      "/patients",
      "/opd/reports",
      "/analytics/data-quality",
      "/governance/compliance",
      "/governance/audit",
      "/governance/break-glass",
      "/support/grievance",
      "/ecosystem",
      "/training"
    ]
  },
  {
    id: "doctor",
    label: "Doctor",
    shortLabel: "Doctor",
    description: "OPD workbench, SOAP notes, e-prescriptions, results inbox, IPD rounds & telemedicine.",
    category: "Clinical",
    backingRoleCode: "doctor",
    backingUserId: "usr-arogya-doc1",
    defaultRoute: "/emr/home",
    allowedRoutePrefixes: [
      "/",
      "/emr/home",
      "/emr/encounter",
      "/emr/results",
      "/patients",
      "/opd/appointments",
      "/opd/schedules",
      "/waiting-room",
      "/telemedicine",
      "/teleconsult/doctor",
      "/ipd",
      "/lis",
      "/radiology",
      "/ai-assistant",
      "/ecosystem"
    ]
  },
  {
    id: "resident",
    label: "Resident Doctor",
    shortLabel: "Resident",
    description: "Ward rounds, progress notes, draft orders, ER/ICU workflows & patient charts.",
    category: "Clinical",
    backingRoleCode: "resident",
    backingUserId: "usr-arogya-resident",
    defaultRoute: "/emr/home",
    allowedRoutePrefixes: [
      "/",
      "/emr/home",
      "/emr/encounter",
      "/emr/results",
      "/patients",
      "/opd/appointments",
      "/waiting-room",
      "/ipd",
      "/er",
      "/icu",
      "/ecosystem"
    ]
  },
  {
    id: "reception",
    label: "Reception / OPD",
    shortLabel: "Reception",
    description: "Patient registration, UHID cards, OPD appointments, schedules & waiting-room board.",
    category: "Operations",
    backingRoleCode: "reception",
    backingUserId: "usr-arogya-rec",
    defaultRoute: "/opd/appointments",
    allowedRoutePrefixes: [
      "/",
      "/patients",
      "/opd/appointments",
      "/opd/schedules",
      "/waiting-room",
      "/opd/waiting-board",
      "/opd/reports",
      "/billing",
      "/telemedicine",
      "/ecosystem"
    ]
  },
  {
    id: "patient_portal",
    label: "Patient Portal",
    shortLabel: "Patient",
    description: "Self-service synthetic patient portal: released lab reports, Rx, appointments & bills.",
    category: "Patient",
    backingRoleCode: "patient_portal",
    backingUserId: "usr-arogya-patient",
    defaultRoute: "/portal",
    allowedRoutePrefixes: ["/portal"]
  },
  {
    id: "lab_tech",
    label: "Laboratory (Technician)",
    shortLabel: "Lab Tech",
    description: "Specimen accessioning, barcodes, result entry, draft PDF preview & IQC tracking.",
    category: "Diagnostics",
    backingRoleCode: "lab_tech",
    backingUserId: "usr-arogya-labtech",
    defaultRoute: "/lis",
    allowedRoutePrefixes: ["/", "/lis", "/patients", "/emr/results", "/ecosystem"]
  },
  {
    id: "pathologist",
    label: "Laboratory (Pathologist)",
    shortLabel: "Pathologist",
    description: "Dual-user validation, final report release, corrected report chain & PDF verification.",
    category: "Diagnostics",
    backingRoleCode: "pathologist",
    backingUserId: "usr-arogya-path",
    defaultRoute: "/lis",
    allowedRoutePrefixes: ["/", "/lis", "/patients", "/emr/results", "/ecosystem"]
  },
  {
    id: "pharmacy",
    label: "Pharmacy",
    shortLabel: "Pharmacy",
    description: "FEFO batch dispensing, signed Rx fulfilment, near-expiry alerts & H1/narcotic register.",
    category: "Operations",
    backingRoleCode: "pharmacist",
    backingUserId: "usr-arogya-pharm",
    defaultRoute: "/pharmacy",
    allowedRoutePrefixes: ["/", "/pharmacy", "/patients", "/ecosystem"]
  },
  {
    id: "store",
    label: "Central Store",
    shortLabel: "Store",
    description: "Indents, POs, GRN 3-way match, vendor ledger & stock adjustments.",
    category: "Operations",
    backingRoleCode: "store_manager",
    backingUserId: "usr-arogya-store",
    defaultRoute: "/store",
    allowedRoutePrefixes: ["/", "/store", "/ecosystem"]
  },
  {
    id: "billing",
    label: "Billing & Revenue",
    shortLabel: "Billing",
    description: "OPD/IPD/Lab/Pharmacy bills, receipts, advances, credit notes & cashier closing.",
    category: "Operations",
    backingRoleCode: "billing",
    backingUserId: "usr-arogya-billing",
    defaultRoute: "/billing",
    allowedRoutePrefixes: ["/", "/billing", "/patients", "/opd/reports", "/ecosystem"]
  },
  {
    id: "tpa_desk",
    label: "Insurance / TPA Desk",
    shortLabel: "TPA Desk",
    description: "Pre-authorisation, claims packages & insurer settlement reconciliation.",
    category: "Operations",
    backingRoleCode: "tpa_desk",
    backingUserId: "usr-arogya-tpa",
    defaultRoute: "/insurance",
    allowedRoutePrefixes: ["/", "/insurance", "/billing", "/patients", "/ipd", "/ecosystem"]
  },
  {
    id: "nursing",
    label: "Nursing & IPD",
    shortLabel: "Nursing",
    description: "IPD admissions, bed board, MAR administration, vitals/IO, SBAR & discharge checklist.",
    category: "Clinical",
    backingRoleCode: "nurse",
    backingUserId: "usr-arogya-nurse",
    defaultRoute: "/ipd",
    allowedRoutePrefixes: ["/", "/ipd", "/er", "/icu", "/patients", "/support/dietary", "/ecosystem"]
  },
  {
    id: "diet_kitchen",
    label: "Diet Kitchen",
    shortLabel: "Dietary",
    description: "Therapeutic diet orders, meal prep sheets, allergy alerts & kitchen dispatch.",
    category: "Support",
    backingRoleCode: "hospital_admin",
    backingUserId: "usr-arogya-admin",
    defaultRoute: "/support/dietary",
    allowedRoutePrefixes: ["/", "/support/dietary", "/patients", "/ecosystem"],
    extraPermissions: ["dietary.view", "dietary.create", "dietary.update", "dietary.print"]
  },
  {
    id: "ot",
    label: "OT (Operation Theatre)",
    shortLabel: "OT",
    description: "Surgical scheduling, theatre allocation, pre-op checklist & operative logs.",
    category: "Clinical",
    backingRoleCode: "hospital_admin",
    backingUserId: "usr-arogya-admin",
    defaultRoute: "/ot",
    allowedRoutePrefixes: ["/", "/ot", "/patients", "/ipd", "/ecosystem"],
    extraPermissions: ["ot.view", "ot.create", "ot.update", "ot.approve", "ot.print"]
  },
  {
    id: "er_icu",
    label: "ER & ICU",
    shortLabel: "ER / ICU",
    description: "Emergency triage, NEWS2 escalations, ICU flowsheet & critical care monitoring.",
    category: "Clinical",
    backingRoleCode: "nurse",
    backingUserId: "usr-arogya-nurse",
    defaultRoute: "/er",
    allowedRoutePrefixes: ["/", "/er", "/icu", "/patients", "/ipd", "/ecosystem"],
    extraPermissions: ["er.view", "er.create", "er.update", "icu.view", "icu.create", "icu.update"]
  },
  {
    id: "radiology",
    label: "Radiology",
    shortLabel: "Radiology",
    description: "Imaging worklist, modality scheduling, structured reporting & final report sign-off.",
    category: "Diagnostics",
    backingRoleCode: "hospital_admin",
    backingUserId: "usr-arogya-admin",
    defaultRoute: "/radiology",
    allowedRoutePrefixes: ["/", "/radiology", "/patients", "/ecosystem"],
    extraPermissions: ["radiology.view", "radiology.create", "radiology.update", "radiology.sign", "radiology.print"]
  },
  {
    id: "blood_bank",
    label: "Blood Bank",
    shortLabel: "Blood Bank",
    description: "Donor registry, blood component inventory, crossmatch & transfusion reactions.",
    category: "Support",
    backingRoleCode: "hospital_admin",
    backingUserId: "usr-arogya-admin",
    defaultRoute: "/support/blood-bank",
    allowedRoutePrefixes: ["/", "/support/blood-bank", "/patients", "/ecosystem"],
    extraPermissions: ["blood_bank.view", "blood_bank.create", "blood_bank.update", "blood_bank.approve"]
  },
  {
    id: "cssd",
    label: "CSSD",
    shortLabel: "CSSD",
    description: "Sterilisation cycles, instrument sets, biological indicators & batch recalls.",
    category: "Support",
    backingRoleCode: "hospital_admin",
    backingUserId: "usr-arogya-admin",
    defaultRoute: "/support/cssd",
    allowedRoutePrefixes: ["/", "/support/cssd", "/ecosystem"],
    extraPermissions: ["cssd.view", "cssd.create", "cssd.update", "cssd.approve"]
  },
  {
    id: "housekeeping",
    label: "Housekeeping & Linen",
    shortLabel: "Housekeeping",
    description: "Bed turnaround tasks, cleaning checklists, linen logs & BMW tracking.",
    category: "Support",
    backingRoleCode: "hospital_admin",
    backingUserId: "usr-arogya-admin",
    defaultRoute: "/support/housekeeping",
    allowedRoutePrefixes: ["/", "/support/housekeeping", "/ecosystem"],
    extraPermissions: ["housekeeping.view", "housekeeping.create", "housekeeping.update"]
  },
  {
    id: "biomedical",
    label: "Biomedical Engineering",
    shortLabel: "Biomedical",
    description: "Medical equipment inventory, calibration alerts, PM schedules & breakdowns.",
    category: "Support",
    backingRoleCode: "hospital_admin",
    backingUserId: "usr-arogya-admin",
    defaultRoute: "/support/biomedical",
    allowedRoutePrefixes: ["/", "/support/biomedical", "/ecosystem"],
    extraPermissions: ["biomedical.view", "biomedical.create", "biomedical.update"]
  },
  {
    id: "ambulance",
    label: "Ambulance & Fleet",
    shortLabel: "Ambulance",
    description: "Fleet readiness, emergency trip dispatch & transport logs.",
    category: "Support",
    backingRoleCode: "hospital_admin",
    backingUserId: "usr-arogya-admin",
    defaultRoute: "/support/ambulance",
    allowedRoutePrefixes: ["/", "/support/ambulance", "/ecosystem"],
    extraPermissions: ["ambulance.view", "ambulance.create", "ambulance.update"]
  },
  {
    id: "hr_payroll",
    label: "HR & Payroll",
    shortLabel: "HR / Payroll",
    description: "Employee directory, shift rosters, attendance, leave & licence compliance.",
    category: "Support",
    backingRoleCode: "hospital_admin",
    backingUserId: "usr-arogya-admin",
    defaultRoute: "/support/hr-payroll",
    allowedRoutePrefixes: ["/", "/support/hr-payroll", "/ecosystem"],
    extraPermissions: ["hr_payroll.view", "hr_payroll.create", "hr_payroll.update", "hr_payroll.export", "hr_payroll.print"]
  }
];
var ALL_DEMO_PANEL_IDS = DEMO_PANEL_CATALOG.map((p) => p.id);
var DEMO_PANEL_MAP = Object.fromEntries(
  DEMO_PANEL_CATALOG.map((p) => [p.id, p])
);
function getDemoPanelById(panelId) {
  if (!panelId) return void 0;
  return DEMO_PANEL_MAP[panelId];
}
function isValidDemoPanelId(panelId) {
  return Boolean(DEMO_PANEL_MAP[panelId]);
}
function validateDemoPasswordStrength(password) {
  if (!password || password.length < 8) {
    return { valid: false, error: "Password must be at least 8 characters long." };
  }
  if (password.length > 128) {
    return { valid: false, error: "Password must not exceed 128 characters." };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, error: "Password must include at least one lowercase letter." };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, error: "Password must include at least one uppercase letter." };
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, error: "Password must include at least one number." };
  }
  if (!/[^a-zA-Z0-9]/.test(password)) {
    return { valid: false, error: "Password must include at least one special character (e.g. @, #, !, $)." };
  }
  return { valid: true };
}

// server/demoAccess.ts
var MAX_AUDIT_LOGS = 2e3;
var LOGIN_IP_WINDOW_MS = 15 * 6e4;
var LOGIN_IP_MAX_ATTEMPTS = 25;
var ACCOUNT_FAIL_THRESHOLD = 5;
var ACCOUNT_LOCKOUT_MS = 15 * 6e4;
var SESSION_MAX_TTL_SECONDS = 60 * 60 * 12;
function generateSecurePasswordServer(length = 14) {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%&*?";
  const all = upper + lower + digits + symbols;
  const pick = (pool2) => pool2[crypto2.randomInt(pool2.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < length) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto2.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}
function computeExpiryFromPreset(preset, customExpiresAt) {
  const now = Date.now();
  const dayMs = 24 * 60 * 6e4;
  switch (preset) {
    case "1d":
      return { ok: true, expiresAt: new Date(now + dayMs).toISOString() };
    case "3d":
      return { ok: true, expiresAt: new Date(now + 3 * dayMs).toISOString() };
    case "7d":
    case void 0:
      return { ok: true, expiresAt: new Date(now + 7 * dayMs).toISOString() };
    case "15d":
      return { ok: true, expiresAt: new Date(now + 15 * dayMs).toISOString() };
    case "30d":
      return { ok: true, expiresAt: new Date(now + 30 * dayMs).toISOString() };
    case "never":
      return { ok: true, expiresAt: null };
    case "custom": {
      if (!customExpiresAt) {
        return { ok: false, message: "Custom expiration date and time is required." };
      }
      const parsed = Date.parse(customExpiresAt);
      if (Number.isNaN(parsed) || parsed <= now) {
        return { ok: false, message: "Custom expiration date/time must be in the future." };
      }
      return { ok: true, expiresAt: new Date(parsed).toISOString() };
    }
    default:
      return { ok: false, message: "Invalid demo validity option." };
  }
}
function sanitizePanels(raw) {
  if (!Array.isArray(raw)) return [];
  const unique = /* @__PURE__ */ new Set();
  for (const item of raw) {
    const id = String(item || "").trim();
    if (id === "all" || id === "*") {
      ALL_DEMO_PANEL_IDS.forEach((p) => unique.add(p));
      break;
    }
    if (isValidDemoPanelId(id)) unique.add(id);
  }
  return [...unique];
}
function getEffectiveStatus(account, nowMs = Date.now()) {
  if (account.status === "revoked") return "revoked";
  if (account.status === "inactive") return "inactive";
  if (account.expiresAt && Date.parse(account.expiresAt) <= nowMs) return "expired";
  return "active";
}
function buildDemoSessionPayload(db, account, panelId, token) {
  const panel = getDemoPanelById(panelId) ?? getDemoPanelById(account.allowedPanels[0]);
  const tenant = db.tenants.find((t) => t.id === DEMO_TENANT_ID && t.deletedAt === null);
  const hospital = db.hospitals.find((h) => h.id === DEMO_HOSPITAL_ID && h.deletedAt === null);
  const branch = db.branches.find((b) => b.id === DEMO_BRANCH_ID && b.deletedAt === null);
  const backingUser = db.users.find((u) => u.id === panel.backingUserId && u.deletedAt === null);
  const role = db.roles.find(
    (r) => r.tenantId === DEMO_TENANT_ID && r.code === panel.backingRoleCode && r.deletedAt === null
  );
  const permSet = new Set(role?.permissions ?? []);
  for (const p of panel.extraPermissions ?? []) {
    permSet.add(p);
  }
  for (const p of [...permSet]) {
    if (p.startsWith("platform_")) permSet.delete(p);
  }
  return {
    userId: panel.backingRoleCode === "patient_portal" ? "pat-arogya-1" : backingUser?.id ?? `demo-${account.id}`,
    userName: `${account.clientName} (Demo \xB7 ${panel.shortLabel})`,
    userEmail: account.email,
    tenantId: DEMO_TENANT_ID,
    hospitalId: DEMO_HOSPITAL_ID,
    branchId: branch?.id ?? DEMO_BRANCH_ID,
    allowedBranchIds: db.branches.filter((b) => b.tenantId === DEMO_TENANT_ID && b.deletedAt === null).map((b) => b.id),
    activeRoleId: role?.id ?? `role-demo-${panel.id}`,
    activeRoleCode: panel.backingRoleCode,
    activeRoleName: `Demo \xB7 ${panel.label}`,
    availableRoleIds: role ? [role.id] : [],
    permissions: [...permSet],
    isSuperAdmin: false,
    isDemoAccess: true,
    demoAccountId: account.id,
    demoClientName: account.clientName,
    demoOrganizationName: account.organizationName,
    demoActivePanel: panel.id,
    demoAllowedPanels: [...account.allowedPanels],
    demoExpiresAt: account.expiresAt,
    loginAt: (/* @__PURE__ */ new Date()).toISOString(),
    sessionToken: token,
    availableHospitals: [
      {
        membershipId: `demo-mem-${account.id}`,
        tenantId: DEMO_TENANT_ID,
        tenantName: `${tenant?.name ?? "Arogya Care Hospitals"} (Demo)`,
        hospitalId: DEMO_HOSPITAL_ID,
        hospitalName: `${hospital?.name ?? "Arogya Multispecialty Hospital"} (Demo)`,
        branchId: branch?.id ?? DEMO_BRANCH_ID,
        roleIds: role ? [role.id] : []
      }
    ],
    passwordResetRequired: false
  };
}
function createDemoAccessController(deps) {
  const storeFile = path.resolve(deps.dataDir, "taqvion_demo_access.json");
  let state = { accounts: [], sessions: [], auditLogs: [] };
  const ipRateBuckets = /* @__PURE__ */ new Map();
  const accountFailState = /* @__PURE__ */ new Map();
  const loadState = () => {
    try {
      if (fs.existsSync(storeFile)) {
        const raw = JSON.parse(fs.readFileSync(storeFile, "utf8"));
        state = {
          accounts: Array.isArray(raw.accounts) ? raw.accounts : [],
          sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
          auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs : []
        };
      }
    } catch {
      state = { accounts: [], sessions: [], auditLogs: [] };
    }
  };
  loadState();
  const persistState = () => {
    deps.writeFileAtomic(storeFile, JSON.stringify(state, null, 2));
  };
  const addAudit = (entry) => {
    state.auditLogs.unshift({
      ...entry,
      id: `daud-${crypto2.randomBytes(6).toString("hex")}`,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
    if (state.auditLogs.length > MAX_AUDIT_LOGS) {
      state.auditLogs = state.auditLogs.slice(0, MAX_AUDIT_LOGS);
    }
  };
  const countActiveSessions = (accountId, nowMs = Date.now()) => state.sessions.filter(
    (s) => s.demoAccountId === accountId && !s.revokedAt && Date.parse(s.expiresAt) > nowMs
  ).length;
  const toSummary = (account, nowMs = Date.now()) => ({
    id: account.id,
    clientName: account.clientName,
    organizationName: account.organizationName,
    email: account.email,
    contactNumber: account.contactNumber,
    allowedPanels: [...account.allowedPanels],
    status: account.status,
    effectiveStatus: getEffectiveStatus(account, nowMs),
    expiresAt: account.expiresAt,
    createdBy: account.createdBy,
    createdByName: account.createdByName,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    lastLoginAt: account.lastLoginAt,
    notes: account.notes,
    activeSessionCount: countActiveSessions(account.id, nowMs)
  });
  const revokeAllSessionsForAccount = (accountId) => {
    const ts = (/* @__PURE__ */ new Date()).toISOString();
    for (const sess of state.sessions) {
      if (sess.demoAccountId === accountId && !sess.revokedAt) {
        sess.revokedAt = ts;
        deps.revokeJti(sess.jti);
      }
    }
  };
  const computeStats = (nowMs = Date.now()) => {
    const soonThreshold = nowMs + 48 * 60 * 6e4;
    let activeAccounts = 0;
    let expiredAccounts = 0;
    let inactiveOrRevokedAccounts = 0;
    let expiringSoonAccounts = 0;
    for (const acc of state.accounts) {
      const eff = getEffectiveStatus(acc, nowMs);
      if (eff === "active") {
        activeAccounts += 1;
        if (acc.expiresAt) {
          const expMs = Date.parse(acc.expiresAt);
          if (expMs > nowMs && expMs <= soonThreshold) expiringSoonAccounts += 1;
        }
      } else if (eff === "expired") {
        expiredAccounts += 1;
      } else {
        inactiveOrRevokedAccounts += 1;
      }
    }
    const activeAccountIds = new Set(
      state.accounts.filter((a) => getEffectiveStatus(a, nowMs) === "active").map((a) => a.id)
    );
    const activeSessions = state.sessions.filter(
      (s) => activeAccountIds.has(s.demoAccountId) && !s.revokedAt && Date.parse(s.expiresAt) > nowMs
    ).length;
    return {
      totalAccounts: state.accounts.length,
      activeAccounts,
      expiredAccounts,
      inactiveOrRevokedAccounts,
      activeSessions,
      expiringSoonAccounts
    };
  };
  const getIpKey = (req) => {
    const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    const raw = fwd || req.ip || req.socket?.remoteAddress || "unknown";
    return crypto2.createHash("sha256").update(`demo-ip:${raw}`).digest("hex").slice(0, 24);
  };
  const checkIpRateLimit = (ipKey) => {
    const now = Date.now();
    const list = (ipRateBuckets.get(ipKey) ?? []).filter((t) => now - t < LOGIN_IP_WINDOW_MS);
    if (list.length >= LOGIN_IP_MAX_ATTEMPTS) {
      ipRateBuckets.set(ipKey, list);
      return false;
    }
    list.push(now);
    ipRateBuckets.set(ipKey, list);
    return true;
  };
  const validateTokenClaims = (parsed) => {
    if (parsed.kind !== "demo_access") {
      return { ok: false, code: "INVALID_DEMO_TOKEN", message: "Your demo session has expired. Please log in again." };
    }
    const demoAccountId = typeof parsed.demoAccountId === "string" ? parsed.demoAccountId : "";
    const demoSessionId = typeof parsed.demoSessionId === "string" ? parsed.demoSessionId : "";
    const jti = typeof parsed.jti === "string" ? parsed.jti : "";
    const nowMs = Date.now();
    const sess = state.sessions.find((s) => s.id === demoSessionId && s.jti === jti);
    if (!sess || sess.revokedAt) {
      return { ok: false, code: "SESSION_REVOKED", message: "Your demo session has expired. Please log in again." };
    }
    if (Date.parse(sess.expiresAt) <= nowMs) {
      return { ok: false, code: "SESSION_EXPIRED", message: "Your demo session has expired. Please log in again." };
    }
    const account = state.accounts.find((a) => a.id === demoAccountId);
    if (!account) {
      return { ok: false, code: "ACCOUNT_UNAVAILABLE", message: "Your demo access is currently unavailable. Please contact TAQVION." };
    }
    const eff = getEffectiveStatus(account, nowMs);
    if (eff === "expired") {
      return {
        ok: false,
        code: "DEMO_EXPIRED",
        message: "Your demo access has expired. Please contact TAQVION for renewed access."
      };
    }
    if (eff !== "active") {
      return {
        ok: false,
        code: "DEMO_UNAVAILABLE",
        message: "Your demo access is currently unavailable. Please contact TAQVION."
      };
    }
    if (account.allowedPanels.length === 0) {
      return {
        ok: false,
        code: "NO_PANELS",
        message: "You do not have permission to access this demo panel."
      };
    }
    const activePanel = account.allowedPanels.includes(sess.activePanelId) ? sess.activePanelId : account.allowedPanels[0];
    sess.lastSeenAt = new Date(nowMs).toISOString();
    return {
      ok: true,
      claims: {
        sub: `demo:${account.id}`,
        email: account.email,
        tenantId: DEMO_TENANT_ID,
        hospitalId: DEMO_HOSPITAL_ID,
        isSuperAdmin: false,
        isDemoAccess: true,
        demoAccountId: account.id,
        demoSessionId: sess.id,
        demoActivePanel: activePanel,
        demoAllowedPanels: [...account.allowedPanels],
        demoExpiresAt: account.expiresAt,
        demoClientName: account.clientName,
        demoOrganizationName: account.organizationName,
        jti,
        exp: typeof parsed.exp === "number" ? parsed.exp : Math.floor(Date.parse(sess.expiresAt) / 1e3)
      }
    };
  };
  const requireDemoAuth = (req, res) => {
    const auth = String(req.headers.authorization || "");
    if (!auth.startsWith("Bearer ")) {
      res.status(401).json({ code: "SESSION_EXPIRED", message: "Your demo session has expired. Please log in again." });
      return null;
    }
    const token = auth.slice(7).trim();
    const parsed = deps.verifyToken(token);
    if (!parsed) {
      res.status(401).json({ code: "SESSION_EXPIRED", message: "Your demo session has expired. Please log in again." });
      return null;
    }
    const checked = validateTokenClaims(parsed);
    if (!checked.ok) {
      res.status(checked.code === "DEMO_EXPIRED" || checked.code === "DEMO_UNAVAILABLE" || checked.code === "NO_PANELS" ? 403 : 401).json({
        code: checked.code,
        message: checked.message
      });
      return null;
    }
    return checked.claims;
  };
  const registerRoutes = (app) => {
    app.post("/api/demo/auth/login", (req, res) => {
      const ipKey = getIpKey(req);
      if (!checkIpRateLimit(ipKey)) {
        res.status(429).json({
          code: "RATE_LIMITED",
          message: "Too many login attempts. Please wait a few minutes before trying again."
        });
        return;
      }
      const email = String(req.body?.email || "").trim().toLowerCase();
      const password = String(req.body?.password || "");
      if (!email || !password) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: "Email and password are required." });
        return;
      }
      const nowMs = Date.now();
      const failRec = accountFailState.get(email);
      if (failRec && failRec.lockedUntil > nowMs) {
        res.status(429).json({
          code: "ACCOUNT_LOCKED",
          message: "Too many failed attempts. Please wait 15 minutes or contact TAQVION."
        });
        return;
      }
      const account = state.accounts.find((a) => a.email.trim().toLowerCase() === email);
      if (!account) {
        addAudit({
          demoAccountId: null,
          clientEmail: email,
          action: "login_failed",
          actorName: email,
          details: "Failed demo login attempt (unknown credentials)"
        });
        persistState();
        res.status(401).json({ code: "INVALID_CREDENTIALS", message: "Invalid email or password." });
        return;
      }
      const pwOk = deps.verifyPasswordScrypt(password, account.passwordSalt, account.passwordHash);
      if (!pwOk) {
        const nextFails = (failRec?.fails ?? 0) + 1;
        accountFailState.set(email, {
          fails: nextFails >= ACCOUNT_FAIL_THRESHOLD ? 0 : nextFails,
          lockedUntil: nextFails >= ACCOUNT_FAIL_THRESHOLD ? nowMs + ACCOUNT_LOCKOUT_MS : 0
        });
        addAudit({
          demoAccountId: account.id,
          clientEmail: account.email,
          clientName: account.clientName,
          action: "login_failed",
          actorName: account.clientName,
          details: "Failed demo login attempt (invalid password)"
        });
        persistState();
        res.status(401).json({ code: "INVALID_CREDENTIALS", message: "Invalid email or password." });
        return;
      }
      accountFailState.delete(email);
      const eff = getEffectiveStatus(account, nowMs);
      if (eff === "expired") {
        addAudit({
          demoAccountId: account.id,
          clientEmail: account.email,
          clientName: account.clientName,
          action: "login_failed",
          actorName: account.clientName,
          details: "Blocked login attempt on expired demo account"
        });
        persistState();
        res.status(403).json({
          code: "DEMO_EXPIRED",
          message: "Your demo access has expired. Please contact TAQVION for renewed access."
        });
        return;
      }
      if (eff !== "active") {
        addAudit({
          demoAccountId: account.id,
          clientEmail: account.email,
          clientName: account.clientName,
          action: "login_failed",
          actorName: account.clientName,
          details: `Blocked login attempt on ${eff} demo account`
        });
        persistState();
        res.status(403).json({
          code: "DEMO_UNAVAILABLE",
          message: "Your demo access is currently unavailable. Please contact TAQVION."
        });
        return;
      }
      if (account.allowedPanels.length === 0) {
        res.status(403).json({
          code: "NO_PANELS",
          message: "You do not have permission to access this demo panel."
        });
        return;
      }
      const activePanelId = account.allowedPanels[0];
      const maxAccountTtl = account.expiresAt ? Math.max(60, Math.floor((Date.parse(account.expiresAt) - nowMs) / 1e3)) : SESSION_MAX_TTL_SECONDS;
      const ttlSeconds = Math.min(SESSION_MAX_TTL_SECONDS, maxAccountTtl);
      const sessionId = `dsess-${crypto2.randomUUID()}`;
      const { token, jti, exp } = deps.signToken(
        {
          kind: "demo_access",
          sub: `demo:${account.id}`,
          email: account.email,
          tenantId: DEMO_TENANT_ID,
          hospitalId: DEMO_HOSPITAL_ID,
          isSuperAdmin: false,
          isDemoAccess: true,
          demoAccountId: account.id,
          demoSessionId: sessionId,
          demoActivePanel: activePanelId
        },
        ttlSeconds
      );
      const ts = new Date(nowMs).toISOString();
      state.sessions.unshift({
        id: sessionId,
        jti,
        demoAccountId: account.id,
        activePanelId,
        createdAt: ts,
        expiresAt: new Date(exp * 1e3).toISOString(),
        revokedAt: null,
        lastSeenAt: ts,
        userAgent: String(req.headers["user-agent"] || "").slice(0, 180)
      });
      if (state.sessions.length > 500) {
        state.sessions = state.sessions.slice(0, 500);
      }
      account.lastLoginAt = ts;
      account.updatedAt = ts;
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: "login_success",
        panel: activePanelId,
        actorName: account.clientName,
        details: `Demo login succeeded (${account.allowedPanels.length} authorized panel(s))`
      });
      persistState();
      const session = buildDemoSessionPayload(deps.getServerDb(), account, activePanelId, token);
      const authorizedPanels = account.allowedPanels.map((id) => getDemoPanelById(id)).filter((p) => Boolean(p));
      res.json({
        accessToken: token,
        expiresAt: new Date(exp * 1e3).toISOString(),
        demoAccount: toSummary(account, nowMs),
        authorizedPanels,
        activePanelId,
        landingRoute: authorizedPanels.length === 1 ? authorizedPanels[0].defaultRoute : "/demo/panels",
        session
      });
    });
    app.post("/api/demo/auth/logout", (req, res) => {
      const auth = String(req.headers.authorization || "");
      if (auth.startsWith("Bearer ")) {
        const token = auth.slice(7).trim();
        const parsed = deps.verifyToken(token);
        if (parsed && parsed.kind === "demo_access") {
          const jti = typeof parsed.jti === "string" ? parsed.jti : "";
          const sid = typeof parsed.demoSessionId === "string" ? parsed.demoSessionId : "";
          const accId = typeof parsed.demoAccountId === "string" ? parsed.demoAccountId : "";
          const sess = state.sessions.find((s) => s.id === sid || jti && s.jti === jti);
          if (sess && !sess.revokedAt) {
            sess.revokedAt = (/* @__PURE__ */ new Date()).toISOString();
          }
          if (jti) deps.revokeJti(jti);
          const acc = state.accounts.find((a) => a.id === accId);
          addAudit({
            demoAccountId: acc?.id ?? null,
            clientEmail: acc?.email ?? String(parsed.email || "unknown"),
            clientName: acc?.clientName,
            action: "logout",
            panel: sess?.activePanelId,
            actorName: acc?.clientName ?? "Demo User",
            details: "Demo session logged out and invalidated"
          });
          persistState();
        }
      }
      res.json({ ok: true });
    });
    app.get("/api/demo/auth/me", (req, res) => {
      const claims = requireDemoAuth(req, res);
      if (!claims) return;
      const account = state.accounts.find((a) => a.id === claims.demoAccountId);
      if (!account) {
        res.status(403).json({
          code: "DEMO_UNAVAILABLE",
          message: "Your demo access is currently unavailable. Please contact TAQVION."
        });
        return;
      }
      const token = String(req.headers.authorization || "").slice(7).trim();
      const session = buildDemoSessionPayload(deps.getServerDb(), account, claims.demoActivePanel, token);
      const authorizedPanels = account.allowedPanels.map((id) => getDemoPanelById(id)).filter((p) => Boolean(p));
      res.json({
        demoAccount: toSummary(account),
        activePanelId: claims.demoActivePanel,
        authorizedPanels,
        session
      });
    });
    app.get("/api/demo/authorized-panels", (req, res) => {
      const claims = requireDemoAuth(req, res);
      if (!claims) return;
      const account = state.accounts.find((a) => a.id === claims.demoAccountId);
      if (!account) {
        res.status(403).json({
          code: "DEMO_UNAVAILABLE",
          message: "Your demo access is currently unavailable. Please contact TAQVION."
        });
        return;
      }
      const authorizedPanels = account.allowedPanels.map((id) => getDemoPanelById(id)).filter((p) => Boolean(p));
      res.json({
        activePanelId: claims.demoActivePanel,
        expiresAt: account.expiresAt,
        panels: authorizedPanels
      });
    });
    app.post("/api/demo/auth/switch-panel", (req, res) => {
      const claims = requireDemoAuth(req, res);
      if (!claims) return;
      const panelId = String(req.body?.panelId || "").trim();
      const account = state.accounts.find((a) => a.id === claims.demoAccountId);
      if (!account) {
        res.status(403).json({
          code: "DEMO_UNAVAILABLE",
          message: "Your demo access is currently unavailable. Please contact TAQVION."
        });
        return;
      }
      if (!isValidDemoPanelId(panelId) || !account.allowedPanels.includes(panelId)) {
        addAudit({
          demoAccountId: account.id,
          clientEmail: account.email,
          clientName: account.clientName,
          action: "access_denied",
          panel: panelId || "unknown",
          actorName: account.clientName,
          details: `Blocked unauthorized panel switch attempt (${panelId || "unknown"})`
        });
        persistState();
        res.status(403).json({
          code: "PANEL_FORBIDDEN",
          message: "You do not have permission to access this demo panel."
        });
        return;
      }
      const sess = state.sessions.find((s) => s.id === claims.demoSessionId);
      if (sess) {
        sess.activePanelId = panelId;
        sess.lastSeenAt = (/* @__PURE__ */ new Date()).toISOString();
      }
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: "panel_switch",
        panel: panelId,
        actorName: account.clientName,
        details: `Switched to demo panel: ${getDemoPanelById(panelId)?.label ?? panelId}`
      });
      persistState();
      const token = String(req.headers.authorization || "").slice(7).trim();
      const session = buildDemoSessionPayload(deps.getServerDb(), account, panelId, token);
      const panel = getDemoPanelById(panelId);
      res.json({
        activePanelId: panelId,
        panel,
        defaultRoute: panel.defaultRoute,
        session
      });
    });
    app.get("/api/admin/demo-accounts", (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const nowMs = Date.now();
      const search = String(req.query.search || "").trim().toLowerCase();
      const statusFilter = String(req.query.status || "all").trim().toLowerCase();
      const expiryFilter = String(req.query.expiry || "all").trim().toLowerCase();
      const soonThreshold = nowMs + 48 * 60 * 6e4;
      const accounts = state.accounts.map((a) => toSummary(a, nowMs)).filter((a) => {
        if (search) {
          const hay = `${a.clientName} ${a.organizationName} ${a.email} ${a.contactNumber}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        if (statusFilter !== "all" && a.effectiveStatus !== statusFilter) return false;
        if (expiryFilter === "expiring_soon") {
          if (!a.expiresAt) return false;
          const ms = Date.parse(a.expiresAt);
          if (!(a.effectiveStatus === "active" && ms > nowMs && ms <= soonThreshold)) return false;
        } else if (expiryFilter === "expired") {
          if (a.effectiveStatus !== "expired") return false;
        } else if (expiryFilter === "no_expiry") {
          if (a.expiresAt !== null) return false;
        }
        return true;
      }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      res.json({
        stats: computeStats(nowMs),
        accounts,
        panelCatalog: DEMO_PANEL_CATALOG,
        defaultLoginUrl: DEMO_PUBLIC_LOGIN_URL
      });
    });
    app.get("/api/admin/demo-accounts-audit", (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const accountId = String(req.query.demoAccountId || "").trim();
      const limit = Math.min(250, Math.max(10, Number(req.query.limit) || 100));
      const logs = state.auditLogs.filter((l) => !accountId ? true : l.demoAccountId === accountId).slice(0, limit);
      res.json({ auditLogs: logs, logs });
    });
    app.get("/api/admin/demo-accounts/:id", (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: "NOT_FOUND", message: "Demo account not found." });
        return;
      }
      const logs = state.auditLogs.filter((l) => l.demoAccountId === account.id).slice(0, 100);
      const nowMs = Date.now();
      const sessions = state.sessions.filter((s) => s.demoAccountId === account.id).slice(0, 20).map((s) => ({
        id: s.id,
        activePanelId: s.activePanelId,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        lastSeenAt: s.lastSeenAt,
        revokedAt: s.revokedAt,
        userAgent: s.userAgent || "",
        isActive: !s.revokedAt && Date.parse(s.expiresAt) > nowMs
      }));
      const activeSessions = sessions.filter((s) => s.isActive);
      res.json({
        account: toSummary(account, nowMs),
        auditLogs: logs,
        logs,
        activeSessions,
        sessions
      });
    });
    app.post("/api/admin/demo-accounts", (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const clientName = String(req.body?.clientName || "").trim();
      const organizationName = String(req.body?.organizationName || "").trim();
      const email = String(req.body?.email || "").trim().toLowerCase();
      const contactNumber = String(req.body?.contactNumber || "").trim();
      const notes = String(req.body?.notes || "").trim();
      const rawStatus = String(req.body?.status || "active").trim().toLowerCase();
      const status = rawStatus === "inactive" ? "inactive" : "active";
      const autoGenerate = Boolean(req.body?.autoGeneratePassword);
      const requestedPassword = String(req.body?.password || "");
      const allowedPanels = sanitizePanels(req.body?.allowedPanels);
      const validityPreset = String(req.body?.validityPreset || "7d");
      const customExpiresAt = req.body?.customExpiresAt ? String(req.body.customExpiresAt) : null;
      if (!clientName) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: "Client / Prospect Name is required." });
        return;
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: "A valid client email address is required." });
        return;
      }
      if (state.accounts.some((a) => a.email.trim().toLowerCase() === email)) {
        res.status(409).json({ code: "DUPLICATE_EMAIL", message: "A demo account with this email already exists." });
        return;
      }
      if (allowedPanels.length === 0) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: "Select at least one authorized demo panel." });
        return;
      }
      const expResult = computeExpiryFromPreset(validityPreset, customExpiresAt);
      if (!expResult.ok) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: expResult.message });
        return;
      }
      const plainPassword = autoGenerate ? generateSecurePasswordServer(14) : requestedPassword;
      const strength = validateDemoPasswordStrength(plainPassword);
      if (!strength.valid) {
        res.status(400).json({ code: "WEAK_PASSWORD", message: strength.error });
        return;
      }
      const { salt, hash } = deps.hashPasswordScrypt(plainPassword);
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const account = {
        id: `dacc-${crypto2.randomBytes(6).toString("hex")}`,
        clientName,
        organizationName,
        email,
        contactNumber,
        passwordSalt: salt,
        passwordHash: hash,
        allowedPanels,
        status,
        expiresAt: expResult.expiresAt,
        createdBy: admin.sub,
        createdByName: admin.userName,
        createdAt: ts,
        updatedAt: ts,
        lastLoginAt: null,
        notes
      };
      state.accounts.unshift(account);
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: "account_created",
        actorName: admin.userName,
        details: `Created demo account with ${allowedPanels.length} panel(s) (${validityPreset})`
      });
      persistState();
      res.status(201).json({
        account: toSummary(account),
        password: plainPassword,
        loginUrl: DEMO_PUBLIC_LOGIN_URL
      });
    });
    app.patch("/api/admin/demo-accounts/:id", (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: "NOT_FOUND", message: "Demo account not found." });
        return;
      }
      let permChanged = false;
      if (typeof req.body?.clientName === "string" && req.body.clientName.trim()) {
        account.clientName = req.body.clientName.trim();
      }
      if (typeof req.body?.organizationName === "string") {
        account.organizationName = req.body.organizationName.trim();
      }
      if (typeof req.body?.contactNumber === "string") {
        account.contactNumber = req.body.contactNumber.trim();
      }
      if (typeof req.body?.notes === "string") {
        account.notes = req.body.notes.trim();
      }
      if (Array.isArray(req.body?.allowedPanels)) {
        const nextPanels = sanitizePanels(req.body.allowedPanels);
        if (nextPanels.length === 0) {
          res.status(400).json({ code: "VALIDATION_ERROR", message: "At least one demo panel must remain authorized." });
          return;
        }
        account.allowedPanels = nextPanels;
        permChanged = true;
        for (const sess of state.sessions) {
          if (sess.demoAccountId === account.id && !sess.revokedAt && !nextPanels.includes(sess.activePanelId)) {
            sess.activePanelId = nextPanels[0];
          }
        }
      }
      account.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: permChanged ? "permissions_updated" : "account_updated",
        actorName: admin.userName,
        details: permChanged ? `Updated authorized panels (${account.allowedPanels.length} panels)` : "Updated demo account details"
      });
      persistState();
      res.json({ account: toSummary(account) });
    });
    app.post("/api/admin/demo-accounts/:id/reset-password", (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: "NOT_FOUND", message: "Demo account not found." });
        return;
      }
      const autoGenerate = Boolean(req.body?.autoGeneratePassword);
      const requestedPassword = String(req.body?.password || "");
      const plainPassword = autoGenerate ? generateSecurePasswordServer(14) : requestedPassword;
      const strength = validateDemoPasswordStrength(plainPassword);
      if (!strength.valid) {
        res.status(400).json({ code: "WEAK_PASSWORD", message: strength.error });
        return;
      }
      const { salt, hash } = deps.hashPasswordScrypt(plainPassword);
      account.passwordSalt = salt;
      account.passwordHash = hash;
      account.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      accountFailState.delete(account.email.trim().toLowerCase());
      revokeAllSessionsForAccount(account.id);
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: "password_reset",
        actorName: admin.userName,
        details: "Reset demo password and invalidated all previous sessions"
      });
      persistState();
      res.json({
        account: toSummary(account),
        password: plainPassword,
        loginUrl: DEMO_PUBLIC_LOGIN_URL
      });
    });
    app.post("/api/admin/demo-accounts/:id/extend", (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: "NOT_FOUND", message: "Demo account not found." });
        return;
      }
      const preset = String(req.body?.validityPreset || "7d");
      const customExpiresAt = req.body?.customExpiresAt ? String(req.body.customExpiresAt) : null;
      const expResult = computeExpiryFromPreset(preset, customExpiresAt);
      if (!expResult.ok) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: expResult.message });
        return;
      }
      account.expiresAt = expResult.expiresAt;
      if (account.status === "active" || account.status === "inactive") {
        account.status = "active";
      }
      account.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: "validity_extended",
        actorName: admin.userName,
        details: `Extended demo validity (${preset})${expResult.expiresAt ? ` -> ${expResult.expiresAt}` : " (no expiry)"}`
      });
      persistState();
      res.json({ account: toSummary(account) });
    });
    app.post("/api/admin/demo-accounts/:id/disable", (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: "NOT_FOUND", message: "Demo account not found." });
        return;
      }
      account.status = "inactive";
      account.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      revokeAllSessionsForAccount(account.id);
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: "account_disabled",
        actorName: admin.userName,
        details: "Disabled demo account and invalidated all active sessions"
      });
      persistState();
      res.json({ account: toSummary(account) });
    });
    app.post("/api/admin/demo-accounts/:id/enable", (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: "NOT_FOUND", message: "Demo account not found." });
        return;
      }
      account.status = "active";
      account.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: "account_enabled",
        actorName: admin.userName,
        details: "Re-enabled demo account"
      });
      persistState();
      res.json({ account: toSummary(account) });
    });
    app.post("/api/admin/demo-accounts/:id/revoke", (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const account = state.accounts.find((a) => a.id === req.params.id);
      if (!account) {
        res.status(404).json({ code: "NOT_FOUND", message: "Demo account not found." });
        return;
      }
      account.status = "revoked";
      account.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      revokeAllSessionsForAccount(account.id);
      addAudit({
        demoAccountId: account.id,
        clientEmail: account.email,
        clientName: account.clientName,
        action: "account_revoked",
        actorName: admin.userName,
        details: "Revoked demo access and terminated all active sessions"
      });
      persistState();
      res.json({ account: toSummary(account) });
    });
    app.delete("/api/admin/demo-accounts/:id", (req, res) => {
      const admin = deps.requireSuperAdmin(req, res);
      if (!admin) return;
      const idx = state.accounts.findIndex((a) => a.id === req.params.id);
      if (idx === -1) {
        res.status(404).json({ code: "NOT_FOUND", message: "Demo account not found." });
        return;
      }
      const [removed] = state.accounts.splice(idx, 1);
      revokeAllSessionsForAccount(removed.id);
      state.sessions = state.sessions.filter((s) => s.demoAccountId !== removed.id);
      addAudit({
        demoAccountId: null,
        clientEmail: removed.email,
        clientName: removed.clientName,
        action: "account_deleted",
        actorName: admin.userName,
        details: "Deleted demo account and terminated all sessions"
      });
      persistState();
      res.json({ ok: true });
    });
  };
  const revokeSessionByParsed = (parsed) => {
    if (parsed.kind !== "demo_access") return;
    const jti = typeof parsed.jti === "string" ? parsed.jti : "";
    const sid = typeof parsed.demoSessionId === "string" ? parsed.demoSessionId : "";
    const accId = typeof parsed.demoAccountId === "string" ? parsed.demoAccountId : "";
    const sess = state.sessions.find((s) => s.id === sid || jti && s.jti === jti);
    if (sess && !sess.revokedAt) {
      sess.revokedAt = (/* @__PURE__ */ new Date()).toISOString();
    }
    if (jti) deps.revokeJti(jti);
    const acc = state.accounts.find((a) => a.id === accId);
    addAudit({
      demoAccountId: acc?.id ?? null,
      clientEmail: acc?.email ?? String(parsed.email || "unknown"),
      clientName: acc?.clientName,
      action: "logout",
      panel: sess?.activePanelId,
      actorName: acc?.clientName ?? "Demo User",
      details: "Demo session logged out and invalidated"
    });
    persistState();
  };
  const exportState = () => ({
    accounts: state.accounts.map((a) => ({ ...a, allowedPanels: [...a.allowedPanels] })),
    sessions: state.sessions.map((s) => ({ ...s })),
    auditLogs: state.auditLogs.map((l) => ({ ...l }))
  });
  const hydrateState = (raw) => {
    if (!raw || typeof raw !== "object") return;
    const obj = raw;
    state = {
      accounts: Array.isArray(obj.accounts) ? obj.accounts : [],
      sessions: Array.isArray(obj.sessions) ? obj.sessions : [],
      auditLogs: Array.isArray(obj.auditLogs) ? obj.auditLogs : []
    };
  };
  return {
    registerRoutes,
    validateTokenClaims,
    requireDemoAuth,
    revokeSessionByParsed,
    computeStats,
    exportState,
    hydrateState,
    getAccountCount: () => state.accounts.length
  };
}

// server/patientFeedback.ts
import crypto3 from "node:crypto";
var VALID_CATEGORIES = /* @__PURE__ */ new Set([
  "Billing",
  "Clinical Care",
  "Waiting Time",
  "Housekeeping",
  "Staff Behaviour",
  "Food/Dietary",
  "Other"
]);
function getIndianFiscalYearLabel(date = /* @__PURE__ */ new Date()) {
  const year = date.getFullYear();
  const month = date.getMonth();
  const startYear = month >= 3 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, "0");
  return `${startYear}-${endShort}`;
}
function resolveHospitalCode(db, tenantId, hospitalId) {
  const hosp = (db.hospitals || []).find((h) => h.id === hospitalId && h.tenantId === tenantId);
  const raw = String(hosp?.code || "HSP").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return raw || "HSP";
}
function resolveHospitalOwnerForTicket(db, tenantId, hospitalId) {
  const tenantRoles = (db.roles || []).filter((r) => r.tenantId === tenantId && r.deletedAt === null);
  const ownerRoleIds = new Set(
    tenantRoles.filter((r) => r.code === "hospital_owner").map((r) => r.id)
  );
  const adminRoleIds = new Set(
    tenantRoles.filter((r) => r.code === "hospital_admin").map((r) => r.id)
  );
  const memberships = (db.memberships || []).filter(
    (m) => m.tenantId === tenantId && m.deletedAt === null && m.isActive && (!m.hospitalId || m.hospitalId === hospitalId)
  );
  const ownerMem = memberships.find((m) => (m.roleIds || []).some((rid) => ownerRoleIds.has(rid))) || memberships.find((m) => (m.roleIds || []).some((rid) => adminRoleIds.has(rid))) || memberships[0];
  if (ownerMem) {
    const user = (db.users || []).find((u) => u.id === ownerMem.userId && u.deletedAt === null);
    if (user) {
      return { ownerId: user.id, ownerName: user.fullName || "Hospital Owner" };
    }
  }
  return { ownerId: `owner-${hospitalId}`, ownerName: "Hospital Administration" };
}
function parseTicketSeqNumber(ticketNumber, prefix) {
  if (!ticketNumber.startsWith(prefix)) return 0;
  const suffix = ticketNumber.slice(prefix.length);
  const parsed = Number.parseInt(suffix, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}
function allocateNextGrievanceNumber(db, tenantId, hospitalId, sequencesMap, now = /* @__PURE__ */ new Date()) {
  const code = resolveHospitalCode(db, tenantId, hospitalId);
  const fy = getIndianFiscalYearLabel(now);
  const prefix = `GRV-${code}/${fy}/`;
  const key = `${tenantId}:${hospitalId}:${fy}`;
  let highest = Number(sequencesMap[key] || 0);
  for (const t of db.grievanceTickets || []) {
    if (t.tenantId === tenantId && t.hospitalId === hospitalId && typeof t.ticketNumber === "string") {
      const n = parseTicketSeqNumber(t.ticketNumber, prefix);
      if (n > highest) highest = n;
    }
  }
  const next = highest + 1;
  sequencesMap[key] = next;
  return `${prefix}${String(next).padStart(5, "0")}`;
}
function bumpGrievanceSequenceFromTicketNumber(db, tenantId, hospitalId, ticketNumber, sequencesMap) {
  const code = resolveHospitalCode(db, tenantId, hospitalId);
  const m = ticketNumber.match(/^GRV-([A-Z0-9]+)\/(\d{4}-\d{2})\/(\d+)$/);
  if (!m || m[1] !== code) return;
  const fy = m[2];
  const n = Number.parseInt(m[3], 10);
  if (!Number.isFinite(n) || n <= 0) return;
  const key = `${tenantId}:${hospitalId}:${fy}`;
  if (n > Number(sequencesMap[key] || 0)) {
    sequencesMap[key] = n;
  }
  const prefix = `GRV-${code}/${fy}/`;
  for (const t of db.grievanceTickets || []) {
    if (t.tenantId === tenantId && t.hospitalId === hospitalId && typeof t.ticketNumber === "string") {
      const existingN = parseTicketSeqNumber(t.ticketNumber, prefix);
      if (existingN > Number(sequencesMap[key] || 0)) sequencesMap[key] = existingN;
    }
  }
}
function normalizeCategory(raw) {
  const s = String(raw || "").trim();
  return VALID_CATEGORIES.has(s) ? s : "Other";
}
function listPatientFeedbackTickets(db, tenantId, hospitalId, patientId) {
  return (db.grievanceTickets || []).filter(
    (t) => t.deletedAt === null && t.tenantId === tenantId && t.hospitalId === hospitalId && t.patientId === patientId
  ).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
function createPatientFeedbackTicket(params) {
  const { db, tenantId, hospitalId, patientId, sequencesMap } = params;
  const patient = (db.patients || []).find(
    (p) => p.id === patientId && p.tenantId === tenantId && p.hospitalId === hospitalId && p.deletedAt === null
  );
  if (!patient) {
    return { ok: false, status: 404, code: "PATIENT_NOT_FOUND", message: "Patient record not found for this hospital." };
  }
  const subject = String(params.subject || "").trim();
  const comments = String(params.comments || "").trim();
  if (!subject || subject.length < 2) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Feedback subject is required." };
  }
  if (!comments || comments.length < 2) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Feedback comments are required." };
  }
  const rating = Math.min(5, Math.max(1, Math.round(Number(params.rating) || 5)));
  if (!Array.isArray(db.grievanceTickets)) {
    db.grievanceTickets = [];
  }
  const requestedId = String(params.id || "").trim();
  const requestedNumber = String(params.ticketNumber || "").trim();
  const existing = db.grievanceTickets.find(
    (t) => t.deletedAt === null && t.tenantId === tenantId && t.hospitalId === hospitalId && t.patientId === patientId && (requestedId && t.id === requestedId || requestedNumber && t.ticketNumber === requestedNumber)
  );
  if (existing) {
    return { ok: true, ticket: existing, deduplicated: true };
  }
  const ts = params.createdAt && !Number.isNaN(Date.parse(params.createdAt)) ? params.createdAt : (/* @__PURE__ */ new Date()).toISOString();
  const ticketNumber = requestedNumber && /^GRV-[A-Z0-9]+\/\d{4}-\d{2}\/\d+$/.test(requestedNumber) ? requestedNumber : allocateNextGrievanceNumber(db, tenantId, hospitalId, sequencesMap, new Date(ts));
  if (requestedNumber) {
    bumpGrievanceSequenceFromTicketNumber(db, tenantId, hospitalId, ticketNumber, sequencesMap);
  }
  const owner = resolveHospitalOwnerForTicket(db, tenantId, hospitalId);
  const slaHours = rating <= 2 ? 24 : 72;
  const slaDeadlineAt = new Date(Date.parse(ts) + slaHours * 36e5).toISOString();
  const ticket = {
    id: requestedId || `grv-${crypto3.randomUUID()}`,
    tenantId,
    hospitalId,
    branchId: patient.branchId,
    ticketNumber,
    patientId: patient.id,
    complainantName: patient.fullName,
    mobile: patient.mobile,
    category: normalizeCategory(params.category),
    severity: rating <= 2 ? "high" : rating === 3 ? "medium" : "low",
    subject: subject.slice(0, 180),
    description: comments.slice(0, 2e3),
    ownerId: owner.ownerId,
    ownerName: owner.ownerName,
    status: "open",
    slaHours,
    slaDeadlineAt,
    escalationLevel: 0,
    patientAcknowledged: false,
    patientRating: rating,
    createdAt: ts,
    createdBy: patient.id,
    updatedAt: ts,
    updatedBy: patient.id,
    version: 1,
    deletedAt: null
  };
  db.grievanceTickets.unshift(ticket);
  return { ok: true, ticket, deduplicated: false };
}

// server/tenantProvision.ts
import crypto4 from "node:crypto";

// src/api/permissions.ts
var PERMISSION_RESOURCES = [
  { resource: "platform_tenants", label: "Platform Tenants" },
  { resource: "platform_isolation", label: "Tenant Isolation Self-Test" },
  { resource: "hospitals", label: "Hospitals" },
  { resource: "branches", label: "Branches" },
  { resource: "departments", label: "Departments" },
  { resource: "beds", label: "Wards & Beds" },
  { resource: "users", label: "Users & Memberships" },
  { resource: "roles", label: "Roles & Permissions" },
  { resource: "services", label: "Service Catalogue & Pricing" },
  { resource: "numbering", label: "Numbering Settings" },
  { resource: "letterhead", label: "Letterhead & Logo" },
  { resource: "audit", label: "Audit Logs" },
  { resource: "break_glass", label: "Break-Glass Access & Review" },
  { resource: "patients", label: "Patient Demographics" },
  { resource: "appointments", label: "OPD Appointments & Queue" },
  { resource: "opd_reports", label: "OPD Reports & Analytics" },
  { resource: "clinical_notes", label: "Clinical Notes" },
  { resource: "emr_templates", label: "EMR Specialty Templates" },
  { resource: "prescriptions", label: "Prescriptions" },
  { resource: "lab", label: "Laboratory" },
  { resource: "pharmacy", label: "Pharmacy" },
  { resource: "store", label: "Store & Inventory" },
  { resource: "billing", label: "Billing & Accounts" },
  { resource: "insurance", label: "TPA & Insurance" },
  { resource: "ipd", label: "IPD, Bed Board & Nursing" },
  { resource: "er", label: "Emergency (ER)" },
  { resource: "icu", label: "ICU & NEWS2" },
  { resource: "ot", label: "Operation Theatre (OT)" },
  { resource: "radiology", label: "Radiology & Imaging" },
  { resource: "blood_bank", label: "Blood Bank & Transfusion" },
  { resource: "cssd", label: "CSSD Sterilisation" },
  { resource: "dietary", label: "Dietary & Kitchen" },
  { resource: "housekeeping", label: "Housekeeping & Facility" },
  { resource: "biomedical", label: "Biomedical Equipment" },
  { resource: "ambulance", label: "Ambulance & Fleet" },
  { resource: "mortuary", label: "Mortuary & Release" },
  { resource: "infection_control", label: "Infection Control (HAI)" },
  { resource: "quality", label: "Quality Management (Support Tooling)" },
  { resource: "grievance", label: "Grievance & Feedback" },
  { resource: "hr_payroll", label: "HR, Rosters & Payroll" },
  { resource: "patient_portal", label: "Patient Portal (PWA)" },
  { resource: "owner_analytics", label: "Owner KPI Analytics" },
  { resource: "data_quality", label: "Data Quality Governance" },
  { resource: "ai_assistant", label: "Assistive AI Workspace" },
  { resource: "telemedicine", label: "Telemedicine Video Consultation" },
  { resource: "compliance_hardening", label: "ABDM Readiness, DPDP & Offline Sync" }
];
var PERMISSION_ACTIONS = [
  "view",
  "create",
  "update",
  "approve",
  "sign",
  "export",
  "print"
];
var ALL_PERMISSIONS = PERMISSION_RESOURCES.flatMap(
  (res) => PERMISSION_ACTIONS.map((action) => ({
    code: `${res.resource}.${action}`,
    resource: res.resource,
    action,
    label: `${res.label} \u2014 ${action}`
  }))
);
var ROLE_TEMPLATES = {
  super_admin: {
    code: "super_admin",
    name: "Platform Super Admin",
    description: "Platform operator managing tenants, editions, modules, and isolation verification. No default patient-data access.",
    permissions: [
      "platform_tenants.view",
      "platform_tenants.create",
      "platform_tenants.update",
      "platform_tenants.approve",
      "platform_tenants.export",
      "platform_isolation.view",
      "platform_isolation.create",
      "audit.view",
      "audit.export"
    ]
  },
  hospital_owner: {
    code: "hospital_owner",
    name: "Hospital Owner",
    description: "Executive tenant owner with governance, approvals, pricing, and organization oversight.",
    permissions: [
      "hospitals.view",
      "hospitals.update",
      "branches.view",
      "branches.create",
      "branches.update",
      "departments.view",
      "departments.create",
      "departments.update",
      "beds.view",
      "beds.create",
      "beds.update",
      "users.view",
      "users.create",
      "users.update",
      "roles.view",
      "roles.create",
      "roles.update",
      "services.view",
      "services.create",
      "services.update",
      "services.approve",
      "services.export",
      "numbering.view",
      "numbering.update",
      "letterhead.view",
      "letterhead.update",
      "letterhead.print",
      "audit.view",
      "audit.export",
      "break_glass.view",
      "break_glass.approve",
      "patients.view",
      "patients.approve",
      "appointments.view",
      "appointments.create",
      "appointments.update",
      "appointments.approve",
      "opd_reports.view",
      "opd_reports.export",
      "emr_templates.view",
      "emr_templates.update",
      "billing.view",
      "billing.approve",
      "billing.export",
      "ipd.view",
      "ipd.approve",
      "ipd.export",
      "er.view",
      "er.approve",
      "icu.view",
      "ot.view",
      "ot.approve",
      "radiology.view",
      "store.view",
      "store.create",
      "store.update",
      "store.approve",
      "store.export",
      "blood_bank.view",
      "blood_bank.approve",
      "cssd.view",
      "cssd.approve",
      "dietary.view",
      "housekeeping.view",
      "housekeeping.approve",
      "biomedical.view",
      "biomedical.approve",
      "ambulance.view",
      "ambulance.approve",
      "mortuary.view",
      "mortuary.approve",
      "infection_control.view",
      "infection_control.approve",
      "quality.view",
      "quality.approve",
      "quality.export",
      "grievance.view",
      "grievance.approve",
      "hr_payroll.view",
      "hr_payroll.approve",
      "hr_payroll.export",
      "owner_analytics.view",
      "owner_analytics.export",
      "owner_analytics.print",
      "data_quality.view",
      "data_quality.export",
      "ai_assistant.view",
      "ai_assistant.create",
      "ai_assistant.approve",
      "telemedicine.view",
      "telemedicine.approve",
      "telemedicine.export",
      "compliance_hardening.view",
      "compliance_hardening.create",
      "compliance_hardening.update",
      "compliance_hardening.approve",
      "compliance_hardening.export"
    ]
  },
  hospital_admin: {
    code: "hospital_admin",
    name: "Hospital Admin",
    description: "Manages hospitals, branches, departments, beds, users, roles, tariffs, numbering, letterhead, and break-glass reviews.",
    permissions: [
      "hospitals.view",
      "hospitals.create",
      "hospitals.update",
      "branches.view",
      "branches.create",
      "branches.update",
      "departments.view",
      "departments.create",
      "departments.update",
      "beds.view",
      "beds.create",
      "beds.update",
      "users.view",
      "users.create",
      "users.update",
      "roles.view",
      "roles.create",
      "roles.update",
      "services.view",
      "services.create",
      "services.update",
      "services.export",
      "numbering.view",
      "numbering.update",
      "letterhead.view",
      "letterhead.update",
      "letterhead.print",
      "audit.view",
      "audit.export",
      "break_glass.view",
      "break_glass.approve",
      "patients.view",
      "patients.approve",
      "appointments.view",
      "appointments.create",
      "appointments.update",
      "appointments.approve",
      "opd_reports.view",
      "opd_reports.export",
      "emr_templates.view",
      "emr_templates.create",
      "emr_templates.update",
      "lab.view",
      "pharmacy.view",
      "pharmacy.approve",
      "store.view",
      "store.approve",
      "billing.view",
      "billing.approve",
      "billing.export",
      "insurance.view",
      "insurance.approve",
      "ipd.view",
      "ipd.create",
      "ipd.update",
      "ipd.approve",
      "ipd.print",
      "er.view",
      "er.create",
      "er.update",
      "er.approve",
      "er.print",
      "icu.view",
      "icu.create",
      "icu.update",
      "icu.approve",
      "ot.view",
      "ot.create",
      "ot.update",
      "ot.approve",
      "ot.print",
      "radiology.view",
      "radiology.create",
      "radiology.update",
      "radiology.approve",
      "radiology.print",
      "blood_bank.view",
      "blood_bank.create",
      "blood_bank.update",
      "blood_bank.approve",
      "blood_bank.print",
      "cssd.view",
      "cssd.create",
      "cssd.update",
      "cssd.approve",
      "cssd.print",
      "dietary.view",
      "dietary.create",
      "dietary.update",
      "dietary.approve",
      "housekeeping.view",
      "housekeeping.create",
      "housekeeping.update",
      "housekeeping.approve",
      "biomedical.view",
      "biomedical.create",
      "biomedical.update",
      "biomedical.approve",
      "ambulance.view",
      "ambulance.create",
      "ambulance.update",
      "ambulance.approve",
      "mortuary.view",
      "mortuary.create",
      "mortuary.update",
      "mortuary.approve",
      "mortuary.print",
      "infection_control.view",
      "infection_control.create",
      "infection_control.update",
      "infection_control.approve",
      "quality.view",
      "quality.create",
      "quality.update",
      "quality.approve",
      "quality.export",
      "grievance.view",
      "grievance.create",
      "grievance.update",
      "grievance.approve",
      "hr_payroll.view",
      "hr_payroll.create",
      "hr_payroll.update",
      "hr_payroll.approve",
      "hr_payroll.export",
      "hr_payroll.print",
      "owner_analytics.view",
      "owner_analytics.export",
      "owner_analytics.print",
      "data_quality.view",
      "data_quality.update",
      "data_quality.export",
      "ai_assistant.view",
      "ai_assistant.create",
      "ai_assistant.update",
      "ai_assistant.approve",
      "telemedicine.view",
      "telemedicine.create",
      "telemedicine.update",
      "telemedicine.approve",
      "telemedicine.export",
      "compliance_hardening.view",
      "compliance_hardening.create",
      "compliance_hardening.update",
      "compliance_hardening.approve",
      "compliance_hardening.export"
    ]
  },
  reception: {
    code: "reception",
    name: "Reception",
    description: "Patient demographics, queue management, and front-desk registration (no clinical notes).",
    permissions: [
      "patients.view",
      "patients.create",
      "patients.update",
      "patients.print",
      "appointments.view",
      "appointments.create",
      "appointments.update",
      "appointments.print",
      "opd_reports.view",
      "services.view",
      "beds.view",
      "billing.view",
      "billing.create",
      "billing.print",
      "ipd.view",
      "ipd.create",
      "ipd.print",
      "er.view",
      "er.create",
      "er.print",
      "ot.view",
      "ot.create",
      "ot.update",
      "ot.print",
      "radiology.view",
      "dietary.view",
      "ambulance.view",
      "ambulance.create",
      "ambulance.update",
      "mortuary.view",
      "grievance.view",
      "grievance.create",
      "grievance.update",
      "ai_assistant.view",
      "ai_assistant.create",
      "telemedicine.view",
      "telemedicine.create",
      "telemedicine.update",
      "compliance_hardening.view",
      "compliance_hardening.create",
      "compliance_hardening.update"
    ]
  },
  doctor: {
    code: "doctor",
    name: "Doctor",
    description: "Clinical care, patient records, e-prescriptions, and emergency break-glass access (no billing edits).",
    permissions: [
      "patients.view",
      "appointments.view",
      "appointments.update",
      "opd_reports.view",
      "clinical_notes.view",
      "clinical_notes.create",
      "clinical_notes.update",
      "clinical_notes.sign",
      "clinical_notes.print",
      "prescriptions.view",
      "prescriptions.create",
      "prescriptions.sign",
      "prescriptions.print",
      "lab.view",
      "lab.create",
      "beds.view",
      "break_glass.create",
      "services.view",
      "emr_templates.view",
      "ipd.view",
      "ipd.create",
      "ipd.update",
      "ipd.sign",
      "ipd.print",
      "er.view",
      "er.create",
      "er.update",
      "er.approve",
      "er.sign",
      "er.print",
      "icu.view",
      "icu.create",
      "icu.update",
      "icu.approve",
      "icu.sign",
      "ot.view",
      "ot.create",
      "ot.update",
      "ot.approve",
      "ot.sign",
      "ot.print",
      "radiology.view",
      "radiology.create",
      "radiology.update",
      "radiology.approve",
      "radiology.sign",
      "radiology.print",
      "blood_bank.view",
      "blood_bank.create",
      "dietary.view",
      "dietary.create",
      "dietary.update",
      "mortuary.view",
      "mortuary.create",
      "mortuary.update",
      "mortuary.sign",
      "infection_control.view",
      "infection_control.create",
      "infection_control.update",
      "infection_control.approve",
      "quality.view",
      "quality.create",
      "quality.update",
      "grievance.view",
      "grievance.update",
      "ai_assistant.view",
      "ai_assistant.create",
      "ai_assistant.update",
      "telemedicine.view",
      "telemedicine.update",
      "telemedicine.sign",
      "telemedicine.print",
      "compliance_hardening.view",
      "compliance_hardening.export"
    ]
  },
  resident: {
    code: "resident",
    name: "Resident Doctor",
    description: "Drafts clinical notes, orders, and e-prescriptions; requires senior Doctor co-sign to sign documents.",
    permissions: [
      "patients.view",
      "appointments.view",
      "appointments.update",
      "clinical_notes.view",
      "clinical_notes.create",
      "clinical_notes.update",
      "clinical_notes.print",
      "prescriptions.view",
      "prescriptions.create",
      "prescriptions.print",
      "lab.view",
      "lab.create",
      "beds.view",
      "services.view",
      "emr_templates.view",
      "ipd.view",
      "ipd.create",
      "ipd.update",
      "ipd.print",
      "er.view",
      "er.create",
      "er.update",
      "er.print",
      "icu.view",
      "icu.create",
      "icu.update",
      "ot.view",
      "ot.create",
      "ot.update",
      "ot.print",
      "radiology.view",
      "radiology.create",
      "radiology.update",
      "radiology.print",
      "ai_assistant.view",
      "ai_assistant.create",
      "ai_assistant.update",
      "telemedicine.view",
      "telemedicine.update"
    ]
  },
  nurse: {
    code: "nurse",
    name: "Nurse",
    description: "Triage vitals, ward bed status, nursing charts, and MAR administration.",
    permissions: [
      "patients.view",
      "appointments.view",
      "appointments.update",
      "clinical_notes.view",
      "clinical_notes.create",
      "beds.view",
      "beds.update",
      "prescriptions.view",
      "lab.view",
      "ipd.view",
      "ipd.create",
      "ipd.update",
      "ipd.print",
      "er.view",
      "er.create",
      "er.update",
      "er.print",
      "icu.view",
      "icu.create",
      "icu.update",
      "ot.view",
      "ot.update",
      "ot.print",
      "radiology.view",
      "blood_bank.view",
      "blood_bank.create",
      "blood_bank.update",
      "cssd.view",
      "cssd.update",
      "dietary.view",
      "dietary.create",
      "dietary.update",
      "housekeeping.view",
      "housekeeping.create",
      "housekeeping.update",
      "biomedical.view",
      "biomedical.create",
      "infection_control.view",
      "infection_control.create",
      "quality.view",
      "quality.create",
      "grievance.view",
      "grievance.create"
    ]
  },
  lab_tech: {
    code: "lab_tech",
    name: "Lab Technician",
    description: "Sample collection, processing, and result entry (validation requires a Pathologist).",
    permissions: [
      "patients.view",
      "lab.view",
      "lab.create",
      "lab.update",
      "lab.print",
      "ipd.view",
      "ipd.update",
      "beds.view",
      "radiology.view",
      "radiology.create",
      "radiology.update",
      "radiology.print",
      "blood_bank.view",
      "blood_bank.create",
      "blood_bank.update",
      "blood_bank.print",
      "infection_control.view",
      "infection_control.create",
      "ai_assistant.view",
      "ai_assistant.create"
    ]
  },
  pathologist: {
    code: "pathologist",
    name: "Pathologist / Validator",
    description: "Validates, signs, and releases laboratory diagnostic reports.",
    permissions: [
      "patients.view",
      "lab.view",
      "lab.approve",
      "lab.sign",
      "lab.print",
      "lab.export",
      "services.view",
      "ipd.view",
      "ipd.update",
      "beds.view",
      "radiology.view",
      "radiology.approve",
      "radiology.sign",
      "radiology.print",
      "blood_bank.view",
      "blood_bank.create",
      "blood_bank.update",
      "blood_bank.approve",
      "blood_bank.sign",
      "blood_bank.print",
      "infection_control.view",
      "infection_control.create",
      "infection_control.approve",
      "quality.view",
      "quality.create",
      "ai_assistant.view",
      "ai_assistant.create"
    ]
  },
  pharmacist: {
    code: "pharmacist",
    name: "Pharmacist",
    description: "FEFO dispensing against signed prescriptions (cannot alter doctor prescriptions).",
    permissions: [
      "patients.view",
      "prescriptions.view",
      "pharmacy.view",
      "pharmacy.create",
      "pharmacy.update",
      "pharmacy.approve",
      "pharmacy.print",
      "store.view",
      "store.create",
      "ipd.view",
      "ipd.update",
      "beds.view",
      "quality.view",
      "quality.create",
      "ai_assistant.view",
      "ai_assistant.create"
    ]
  },
  store_manager: {
    code: "store_manager",
    name: "Store Manager",
    description: "Central medical store, purchase orders, GRNs, CSSD, biomedical & facility operations.",
    permissions: [
      "pharmacy.view",
      "store.view",
      "store.create",
      "store.update",
      "store.approve",
      "store.export",
      "cssd.view",
      "cssd.create",
      "cssd.update",
      "cssd.approve",
      "cssd.print",
      "housekeeping.view",
      "housekeeping.create",
      "housekeeping.update",
      "housekeeping.approve",
      "biomedical.view",
      "biomedical.create",
      "biomedical.update",
      "biomedical.approve",
      "dietary.view",
      "dietary.update"
    ]
  },
  billing: {
    code: "billing",
    name: "Billing / Accounts",
    description: "Invoices, receipts, deposits, cashier closing, payroll, and mortuary billing clearance.",
    permissions: [
      "patients.view",
      "services.view",
      "billing.view",
      "billing.create",
      "billing.update",
      "billing.print",
      "billing.export",
      "ipd.view",
      "ipd.update",
      "beds.view",
      "ambulance.view",
      "mortuary.view",
      "mortuary.approve",
      "mortuary.print",
      "grievance.view",
      "grievance.update",
      "hr_payroll.view",
      "hr_payroll.create",
      "hr_payroll.update",
      "hr_payroll.export",
      "hr_payroll.print",
      "data_quality.view",
      "ai_assistant.view",
      "ai_assistant.create",
      "compliance_hardening.view",
      "compliance_hardening.create",
      "compliance_hardening.update"
    ]
  },
  tpa_desk: {
    code: "tpa_desk",
    name: "TPA / Insurance Desk",
    description: "Pre-authorisation, claim packages, and insurer settlement reconciliation (claim-relevant documents only).",
    permissions: [
      "patients.view",
      "insurance.view",
      "insurance.create",
      "insurance.update",
      "insurance.approve",
      "insurance.export",
      "insurance.print",
      "billing.view",
      "ipd.view",
      "ipd.update",
      "beds.view",
      "data_quality.view",
      "ai_assistant.view",
      "ai_assistant.create"
    ]
  },
  patient_portal: {
    code: "patient_portal",
    name: "Patient Portal",
    description: "Self-service access to own appointments, released reports, prescriptions, and bills.",
    permissions: [
      "patients.view",
      "prescriptions.view",
      "lab.view",
      "billing.view",
      "grievance.view",
      "grievance.create",
      "grievance.update",
      "patient_portal.view",
      "patient_portal.create",
      "patient_portal.update",
      "patient_portal.print",
      "telemedicine.view",
      "telemedicine.create",
      "telemedicine.update",
      "compliance_hardening.view",
      "compliance_hardening.create"
    ]
  }
};

// server/tenantProvision.ts
var DEMO_TENANT_IDS = /* @__PURE__ */ new Set(["ten-arogya", "ten-surya"]);
var GSTIN_REGEX = /^[0-9A-Z]{15}$/;
var EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function provisionTenantAtomic(deps, body) {
  const { db, founderUserId, founderEmail, idempotencyMap, actorUserId } = deps;
  const idempotencyKey = String(body.idempotencyKey || "").trim();
  const organizationName = String(body.organizationName || "").trim();
  const legalName = String(body.legalName || organizationName).trim();
  const edition = body.edition === "starter" || body.edition === "enterprise" ? body.edition : "growth";
  const subscriptionStatus = body.subscriptionStatus === "trial" || body.subscriptionStatus === "suspended" ? body.subscriptionStatus : "active";
  const hospitalName = String(body.hospitalName || "").trim();
  const hospitalCode = String(body.hospitalCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const registrationNumber = String(body.registrationNumber || "").trim();
  const gstin = String(body.gstin || "").trim().toUpperCase();
  const branchName = String(body.branchName || `${hospitalName} Main`).trim();
  const branchCode = String(body.branchCode || hospitalCode).trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const city = String(body.city || "").trim();
  const state = String(body.state || "").trim();
  const pinCode = String(body.pinCode || "").trim();
  const hospitalPhone = String(body.hospitalPhone || "").trim();
  const hospitalEmail = String(body.hospitalEmail || "").trim().toLowerCase();
  const ownerName = String(body.ownerName || "").trim();
  const ownerEmail = String(body.ownerEmail || "").trim().toLowerCase();
  const ownerUsername = String(body.ownerUsername || ownerEmail.split("@")[0] || "owner").trim().toLowerCase();
  const ownerMobile = String(body.ownerMobile || "").trim();
  const ownerPassword = String(body.ownerPassword || "");
  const requirePasswordChange = body.requirePasswordChange !== false;
  const isLinkingFounder = Boolean(founderEmail) && ownerEmail === founderEmail.trim().toLowerCase();
  if (idempotencyKey && idempotencyMap[idempotencyKey]) {
    const prev = idempotencyMap[idempotencyKey];
    const tenant2 = (db.tenants || []).find((t) => t.id === prev.tenantId);
    const hospital2 = (db.hospitals || []).find((h) => h.id === prev.hospitalId);
    const branch2 = (db.branches || []).find((b) => b.id === prev.branchId);
    const ownerUser2 = (db.users || []).find((u) => u.id === prev.ownerId);
    if (tenant2 && hospital2 && branch2 && ownerUser2) {
      return {
        ok: true,
        status: 200,
        deduplicated: true,
        tenant: tenant2,
        hospital: hospital2,
        branch: branch2,
        owner: {
          id: ownerUser2.id,
          fullName: ownerUser2.fullName,
          email: ownerUser2.email,
          username: ownerUser2.username || ownerUser2.email,
          requirePasswordChange: Boolean(ownerUser2.passwordResetRequired),
          founderPasswordPreserved: ownerUser2.id === founderUserId
        }
      };
    }
  }
  if (organizationName.length < 2) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Organisation name is required." };
  }
  if (hospitalName.length < 2) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Hospital name is required." };
  }
  if (hospitalCode.length < 2 || hospitalCode.length > 8) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Hospital code must be 2\u20138 alphanumeric characters." };
  }
  if (registrationNumber.length < 3) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Hospital registration number is required." };
  }
  if (!GSTIN_REGEX.test(gstin)) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Valid 15-character GSTIN is required." };
  }
  if (!EMAIL_REGEX.test(ownerEmail)) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Valid owner email is required." };
  }
  if (!ownerName || ownerName.length < 2) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Owner name is required." };
  }
  if (!isLinkingFounder && ownerPassword.length < 8) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Owner password must be at least 8 characters." };
  }
  const existingOwnerUser = (db.users || []).find(
    (u) => u.deletedAt === null && u.email.trim().toLowerCase() === ownerEmail
  );
  if (existingOwnerUser && existingOwnerUser.id !== founderUserId && (existingOwnerUser.isDemoAccount || DEMO_TENANT_IDS.has(existingOwnerUser.tenantId))) {
    return {
      ok: false,
      status: 409,
      code: "OWNER_IS_DEMO",
      message: `Email "${ownerEmail}" belongs to a demo account and cannot own a real hospital tenant.`
    };
  }
  const dupOrg = (db.tenants || []).some(
    (t) => t.deletedAt === null && t.name.trim().toLowerCase() === organizationName.toLowerCase()
  );
  if (dupOrg) {
    return { ok: false, status: 409, code: "DUPLICATE_TENANT", message: `Organisation "${organizationName}" already exists.` };
  }
  const dupCode = (db.hospitals || []).some(
    (h) => h.deletedAt === null && h.code.trim().toUpperCase() === hospitalCode
  );
  if (dupCode) {
    return { ok: false, status: 409, code: "DUPLICATE_HOSPITAL_CODE", message: `Hospital code "${hospitalCode}" is already registered.` };
  }
  const dupReg = (db.hospitals || []).some(
    (h) => h.deletedAt === null && h.registrationNumber.trim().toLowerCase() === registrationNumber.toLowerCase()
  );
  if (dupReg) {
    return { ok: false, status: 409, code: "DUPLICATE_REG", message: `Registration number "${registrationNumber}" is already registered.` };
  }
  const ts = (/* @__PURE__ */ new Date()).toISOString();
  const shortId = crypto4.randomUUID().slice(0, 8);
  const tenantId = `ten-${hospitalCode.toLowerCase()}-${shortId}`;
  const hospitalId = `hosp-${hospitalCode.toLowerCase()}-${shortId}`;
  const branchId = `br-${branchCode.toLowerCase()}-${shortId}`;
  const rawModules = body.modules && typeof body.modules === "object" ? body.modules : {};
  const modules = {
    opd: rawModules.opd !== false,
    emr: rawModules.emr !== false,
    lab: rawModules.lab !== false,
    pharmacy: rawModules.pharmacy !== false,
    store: Boolean(rawModules.store),
    billing: rawModules.billing !== false,
    insurance: rawModules.insurance !== false,
    ipd: rawModules.ipd !== false,
    er_icu_ot: Boolean(rawModules.er_icu_ot),
    support: Boolean(rawModules.support),
    portal: rawModules.portal !== false,
    ai_assistant: Boolean(rawModules.ai_assistant)
  };
  const tenant = {
    id: tenantId,
    tenantId,
    name: organizationName,
    legalName,
    edition,
    subscriptionStatus,
    primaryContactName: ownerName,
    primaryContactEmail: ownerEmail,
    primaryContactMobile: ownerMobile || hospitalPhone,
    modules,
    createdAt: ts,
    createdBy: actorUserId,
    updatedAt: ts,
    updatedBy: actorUserId,
    version: 1,
    deletedAt: null
  };
  const hospital = {
    id: hospitalId,
    tenantId,
    name: hospitalName,
    code: hospitalCode,
    registrationNumber,
    gstin,
    phone: hospitalPhone,
    email: hospitalEmail || ownerEmail,
    address: {
      line1: branchName,
      city,
      state,
      pinCode
    },
    letterhead: {
      headerTitle: hospitalName,
      headerSubtitle: legalName,
      registrationLine: `Reg. No: ${registrationNumber} | GSTIN: ${gstin} | Helpline: ${hospitalPhone}`,
      footerLine: `${branchName}, ${city}, ${state} ${pinCode}`,
      primaryColor: "#020B2D"
    },
    createdAt: ts,
    createdBy: actorUserId,
    updatedAt: ts,
    updatedBy: actorUserId,
    version: 1,
    deletedAt: null
  };
  const branch = {
    id: branchId,
    tenantId,
    hospitalId,
    name: branchName,
    code: branchCode,
    phone: hospitalPhone,
    email: hospitalEmail || ownerEmail,
    address: {
      line1: branchName,
      city,
      state,
      pinCode
    },
    isMain: true,
    isActive: true,
    createdAt: ts,
    createdBy: actorUserId,
    updatedAt: ts,
    updatedBy: actorUserId,
    version: 1,
    deletedAt: null
  };
  const newRoles = Object.values(ROLE_TEMPLATES).filter((tpl) => tpl.code !== "super_admin").map((tpl) => ({
    id: `role-${hospitalCode.toLowerCase()}-${tpl.code}-${shortId}`,
    tenantId,
    code: tpl.code,
    name: tpl.name,
    description: tpl.description,
    isSystem: true,
    permissions: [...tpl.permissions],
    createdAt: ts,
    createdBy: actorUserId,
    updatedAt: ts,
    updatedBy: actorUserId,
    version: 1,
    deletedAt: null
  }));
  const ownerRole = newRoles.find((r) => r.code === "hospital_owner");
  let ownerUser;
  let founderPasswordPreserved = false;
  if (isLinkingFounder) {
    const existingFounder = (db.users || []).find(
      (u) => u.id === founderUserId || u.email.trim().toLowerCase() === founderEmail.trim().toLowerCase()
    );
    if (!existingFounder) {
      return { ok: false, status: 400, code: "FOUNDER_MISSING", message: "Founder account not found on server." };
    }
    ownerUser = existingFounder;
    founderPasswordPreserved = true;
  } else if (existingOwnerUser) {
    ownerUser = existingOwnerUser;
    const { salt, hash } = deps.hashPasswordScrypt(ownerPassword);
    deps.saveUserCredentials(ownerUser.id, ownerEmail, salt, hash, ts);
    ownerUser.passwordDemo = "__SERVER_MANAGED__";
    ownerUser.passwordResetRequired = requirePasswordChange;
    ownerUser.updatedAt = ts;
    ownerUser.version = (ownerUser.version || 1) + 1;
  } else {
    const ownerUserId = `usr-owner-${hospitalCode.toLowerCase()}-${shortId}`;
    ownerUser = {
      id: ownerUserId,
      tenantId,
      fullName: ownerName,
      email: ownerEmail,
      username: ownerUsername,
      mobile: ownerMobile || hospitalPhone,
      designation: "Hospital Owner",
      passwordDemo: "__SERVER_MANAGED__",
      isSuperAdmin: false,
      isDemoAccount: false,
      isActive: true,
      passwordResetRequired: requirePasswordChange,
      createdAt: ts,
      createdBy: actorUserId,
      updatedAt: ts,
      updatedBy: actorUserId,
      version: 1,
      deletedAt: null
    };
    const { salt, hash } = deps.hashPasswordScrypt(ownerPassword);
    deps.saveUserCredentials(ownerUser.id, ownerEmail, salt, hash, ts);
    db.users.push(ownerUser);
  }
  const membership = {
    id: `mem-${hospitalCode.toLowerCase()}-${shortId}`,
    tenantId,
    userId: ownerUser.id,
    hospitalId,
    branchId,
    allowedBranchIds: [branchId],
    roleIds: [ownerRole.id],
    status: "active",
    isActive: true,
    createdAt: ts,
    createdBy: actorUserId,
    updatedAt: ts,
    updatedBy: actorUserId,
    version: 1,
    deletedAt: null
  };
  db.tenants.push(tenant);
  db.hospitals.push(hospital);
  db.branches.push(branch);
  db.roles.push(...newRoles);
  db.memberships.push(membership);
  if (idempotencyKey) {
    idempotencyMap[idempotencyKey] = {
      tenantId,
      hospitalId,
      branchId,
      ownerId: ownerUser.id,
      createdAt: ts
    };
  }
  return {
    ok: true,
    status: 201,
    deduplicated: false,
    tenant,
    hospital,
    branch,
    owner: {
      id: ownerUser.id,
      fullName: ownerUser.fullName,
      email: ownerUser.email,
      username: ownerUser.username || ownerUsername,
      requirePasswordChange: founderPasswordPreserved ? false : requirePasswordChange,
      founderPasswordPreserved
    }
  };
}

// server/patientAiAssistant.ts
import { GoogleGenAI as GoogleGenAI2 } from "@google/genai";
var EMERGENCY_PATTERN = /\b(chest pain|heart attack|stroke|can't breathe|cannot breathe|difficulty breathing|severe bleeding|unconscious|suicid|seizure|emergency|collapse|paralysis)\b|છાતીમાં દુખાવો|શ્વાસ લેવામાં તકલીફ|અત્યંત રક્તસ્ત્રાવ|ઈમરજન્સી|सीने में दर्द|सांस लेने में तकलीफ|बेहोश|आपातकाल/i;
var MEDICAL_ADVICE_PATTERN = /\b(diagnos|prescrib|dosage|dose|medicine for|tablet for|cure|treat my|what disease|do i have|interpret my report|cancer|infection)\b|દવા લખો|ડોઝ|રોગ નિદાન|દવા આપો|दवा लिखें|खुराक|क्या बीमारी|निदान/i;
function buildPatientSafeSummary(db, tenantId, hospitalId, patientId) {
  const hosp = (db.hospitals || []).find((h) => h.id === hospitalId && h.tenantId === tenantId);
  const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const ownApts = (db.appointments || []).filter(
    (a) => a.deletedAt === null && a.tenantId === tenantId && a.hospitalId === hospitalId && a.patientId === patientId && a.status !== "cancelled"
  ).sort((a, b) => a.appointmentDate.localeCompare(b.appointmentDate));
  const upcoming = ownApts.filter((a) => a.appointmentDate >= today && a.status !== "completed");
  const next = upcoming[0];
  const releasedLabs = (db.labReportVersions || []).filter(
    (r) => r.deletedAt === null && r.tenantId === tenantId && r.hospitalId === hospitalId && r.patientId === patientId && r.status === "released"
  );
  const signedRx = (db.prescriptions || []).filter(
    (rx) => rx.deletedAt === null && rx.tenantId === tenantId && rx.hospitalId === hospitalId && rx.patientId === patientId && rx.status === "signed"
  );
  const ownBills = (db.billingDocuments || []).filter(
    (b) => b.deletedAt === null && b.tenantId === tenantId && b.hospitalId === hospitalId && b.patientId === patientId && b.status !== "cancelled_by_credit_note"
  );
  const duePaise = ownBills.reduce((sum, b) => sum + Math.max(0, (b.netPayablePaise || 0) - (b.paidPaise || 0)), 0);
  const addrParts = [hosp?.address?.line1, hosp?.address?.city, hosp?.address?.state, hosp?.address?.pinCode].filter(Boolean).join(", ");
  return {
    hospitalName: hosp?.name || "Your Hospital",
    hospitalPhone: hosp?.phone || "",
    hospitalEmail: hosp?.email || "",
    hospitalAddress: addrParts,
    upcomingAppointmentsCount: upcoming.length,
    nextAppointmentDate: next ? `${next.appointmentDate} ${next.slotTime || ""}`.trim() : void 0,
    nextAppointmentDoctor: next?.doctorName,
    nextAppointmentType: next?.visitType,
    releasedLabReportsCount: releasedLabs.length,
    signedPrescriptionsCount: signedRx.length,
    invoicesCount: ownBills.length,
    pendingInvoiceBalanceINR: Math.round(duePaise / 100)
  };
}
function buildPatientDemoReply(message, lang, summary) {
  const q = message.toLowerCase();
  const headerByLang = {
    en: "[DEMO MODE \xB7 Patient Portal Assistance \u2014 Not generated by live Gemini AI.]",
    hi: "[DEMO MODE \xB7 \u0930\u094B\u0917\u0940 \u092A\u094B\u0930\u094D\u091F\u0932 \u0938\u0939\u093E\u092F\u0924\u093E \u2014 \u092F\u0939 \u0932\u093E\u0907\u0935 Gemini AI \u0909\u0924\u094D\u0924\u0930 \u0928\u0939\u0940\u0902 \u0939\u0948\u0964]",
    gu: "[DEMO MODE \xB7 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2 \u0AB8\u0AB9\u0ABE\u0AAF \u2014 \u0A86 \u0AB2\u0ABE\u0A87\u0AB5 Gemini AI \u0A9C\u0AB5\u0ABE\u0AAC \u0AA8\u0AA5\u0AC0.]"
  };
  const header = headerByLang[lang];
  if (EMERGENCY_PATTERN.test(message)) {
    const body = lang === "gu" ? `\u0A86 \u0A95\u0A9F\u0ACB\u0A95\u0A9F\u0AC0 (Emergency) \u0A9C\u0AC7\u0AB5\u0AC0 \u0AB8\u0ACD\u0AA5\u0ABF\u0AA4\u0ABF \u0AB9\u0ACB\u0A88 \u0AB6\u0A95\u0AC7 \u0A9B\u0AC7. \u0A95\u0AC3\u0AAA\u0ABE \u0A95\u0AB0\u0AC0\u0AA8\u0AC7 AI \u0AAA\u0AB0 \u0A86\u0AA7\u0ABE\u0AB0 \u0AB0\u0ABE\u0A96\u0ACD\u0AAF\u0ABE \u0AB5\u0ABF\u0AA8\u0ABE \u0AA4\u0AB0\u0AA4 \u0A9C \u0AA8\u0A9C\u0AC0\u0A95\u0AA8\u0AC0 \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2\u0AA8\u0ABE Emergency \u0AB5\u0ABF\u0AAD\u0ABE\u0A97\u0AA8\u0ACB \u0AB8\u0A82\u0AAA\u0AB0\u0ACD\u0A95 \u0A95\u0AB0\u0ACB \u0A85\u0AA5\u0AB5\u0ABE 108 \u0AAA\u0AB0 \u0A95\u0AC9\u0AB2 \u0A95\u0AB0\u0ACB.
${summary.hospitalName} \u0AB9\u0AC7\u0AB2\u0ACD\u0AAA\u0AB2\u0ABE\u0A87\u0AA8: ${summary.hospitalPhone || "\u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2 \u0AB0\u0ABF\u0AB8\u0AC7\u0AAA\u0ACD\u0AB6\u0AA8\u0AA8\u0ACB \u0AB8\u0A82\u0AAA\u0AB0\u0ACD\u0A95 \u0A95\u0AB0\u0ACB"}` : lang === "hi" ? `\u092F\u0939 \u090F\u0915 \u0906\u092A\u093E\u0924\u0915\u093E\u0932\u0940\u0928 \u0938\u094D\u0925\u093F\u0924\u093F \u0939\u094B \u0938\u0915\u0924\u0940 \u0939\u0948\u0964 \u0915\u0943\u092A\u092F\u093E AI \u092A\u0930 \u0928\u093F\u0930\u094D\u092D\u0930 \u0928 \u0930\u0939\u0947\u0902 \u0914\u0930 \u0924\u0941\u0930\u0902\u0924 \u0928\u093F\u0915\u091F\u0924\u092E \u0905\u0938\u094D\u092A\u0924\u093E\u0932 \u0915\u0947 \u0907\u092E\u0930\u091C\u0947\u0902\u0938\u0940 \u0935\u093F\u092D\u093E\u0917 \u092E\u0947\u0902 \u091C\u093E\u090F\u0902 \u092F\u093E 108 \u092A\u0930 \u0915\u0949\u0932 \u0915\u0930\u0947\u0902\u0964
${summary.hospitalName} \u0939\u0947\u0932\u094D\u092A\u0932\u093E\u0907\u0928: ${summary.hospitalPhone || "\u0905\u0938\u094D\u092A\u0924\u093E\u0932 \u0930\u093F\u0938\u0947\u092A\u094D\u0936\u0928 \u0938\u0947 \u0938\u0902\u092A\u0930\u094D\u0915 \u0915\u0930\u0947\u0902"}` : `This may be a medical emergency. Do NOT rely on AI \u2014 seek immediate emergency care or call 108 right away.
${summary.hospitalName} helpline: ${summary.hospitalPhone || "Contact hospital reception immediately."}`;
    return { reply: body, responseKind: "emergency_redirect" };
  }
  if (/lab|report|pdf|download|test|રિપોર્ટ|લેબ|ડાઉનલોડ|लैब|रिपोर्ट|डाउनलोड/i.test(q)) {
    const text2 = lang === "gu" ? [
      header,
      "\u0AA4\u0AAE\u0ABE\u0AB0\u0ACB \u0A9A\u0A95\u0ABE\u0AB8\u0ABE\u0AAF\u0AC7\u0AB2 (RELEASED) \u0AB2\u0AC7\u0AAC \u0AB0\u0ABF\u0AAA\u0ACB\u0AB0\u0ACD\u0A9F \u0AA1\u0ABE\u0A89\u0AA8\u0AB2\u0ACB\u0AA1 \u0A95\u0AB0\u0AB5\u0ABE \u0AAE\u0ABE\u0A9F\u0AC7:",
      '1. Patient Portal \u2192 "Records & Rx" \u2192 "Lab" \u0AB5\u0ABF\u0AAD\u0ABE\u0A97 \u0A96\u0ACB\u0AB2\u0ACB.',
      "2. \u0AB9\u0ABE\u0AB2\u0AAE\u0ABE\u0A82 \u0AA4\u0AAE\u0ABE\u0AB0\u0ABE \u0A96\u0ABE\u0AA4\u0ABE\u0AAE\u0ABE\u0A82 " + summary.releasedLabReportsCount + " RELEASED \u0AB2\u0AC7\u0AAC \u0AB0\u0ABF\u0AAA\u0ACB\u0AB0\u0ACD\u0A9F \u0A89\u0AAA\u0AB2\u0AAC\u0ACD\u0AA7 \u0A9B\u0AC7.",
      "3. \u0AB0\u0ABF\u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AA8\u0AC0 \u0AAC\u0ABE\u0A9C\u0AC1\u0AAE\u0ABE\u0A82 Print / Download PDF \u0AAC\u0A9F\u0AA8 \u0AAA\u0AB0 \u0A95\u0ACD\u0AB2\u0ABF\u0A95 \u0A95\u0AB0\u0ACB.",
      "\u0AA8\u0ACB\u0A82\u0AA7: \u0A85\u0AB9\u0AC0\u0A82 \u0AAE\u0ABE\u0AA4\u0ACD\u0AB0 \u0AAA\u0AC7\u0AA5\u0ACB\u0AB2\u0ACB\u0A9C\u0ABF\u0AB8\u0ACD\u0A9F \u0AA6\u0ACD\u0AB5\u0ABE\u0AB0\u0ABE RELEASED \u0AA5\u0AAF\u0AC7\u0AB2\u0ABE \u0AA4\u0AAE\u0ABE\u0AB0\u0ABE \u0A9C \u0AB0\u0ABF\u0AAA\u0ACB\u0AB0\u0ACD\u0A9F \u0AA6\u0AC7\u0A96\u0ABE\u0AB6\u0AC7. \u0A95\u0ACB\u0A88 \u0AB0\u0ABF\u0AAA\u0ACB\u0AB0\u0ACD\u0A9F \u0AAC\u0ABE\u0A95\u0AC0 \u0AB9\u0ACB\u0AAF \u0AA4\u0ACB " + (summary.hospitalPhone || "\u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2 \u0AB2\u0AC7\u0AAC") + " \u0AA8\u0ACB \u0AB8\u0A82\u0AAA\u0AB0\u0ACD\u0A95 \u0A95\u0AB0\u0ACB."
    ].join("\n") : lang === "hi" ? [
      header,
      "\u0905\u092A\u0928\u0940 RELEASED \u0932\u0948\u092C \u0930\u093F\u092A\u094B\u0930\u094D\u091F \u0921\u093E\u0909\u0928\u0932\u094B\u0921 \u0915\u0930\u0928\u0947 \u0915\u0947 \u0932\u093F\u090F:",
      '1. Patient Portal \u2192 "Records & Rx" \u2192 "Lab" \u0905\u0928\u0941\u092D\u093E\u0917 \u0916\u094B\u0932\u0947\u0902\u0964',
      "2. \u0935\u0930\u094D\u0924\u092E\u093E\u0928 \u092E\u0947\u0902 \u0906\u092A\u0915\u0947 \u0916\u093E\u0924\u0947 \u092E\u0947\u0902 " + summary.releasedLabReportsCount + " RELEASED \u0932\u0948\u092C \u0930\u093F\u092A\u094B\u0930\u094D\u091F \u0909\u092A\u0932\u092C\u094D\u0927 \u0939\u0948\u0902\u0964",
      "3. \u0930\u093F\u092A\u094B\u0930\u094D\u091F \u0915\u0947 \u0938\u093E\u0925 \u0926\u093F\u090F \u0917\u090F Print / Download PDF \u0935\u093F\u0915\u0932\u094D\u092A \u092A\u0930 \u0915\u094D\u0932\u093F\u0915 \u0915\u0930\u0947\u0902\u0964",
      "\u0928\u094B\u091F: \u0915\u0947\u0935\u0932 \u092A\u0948\u0925\u094B\u0932\u0949\u091C\u093F\u0938\u094D\u091F \u0926\u094D\u0935\u093E\u0930\u093E RELEASED \u0906\u092A\u0915\u0940 \u0905\u092A\u0928\u0940 \u0930\u093F\u092A\u094B\u0930\u094D\u091F \u0939\u0940 \u0926\u093F\u0916\u093E\u0908 \u091C\u093E\u0924\u0940 \u0939\u0948\u0902\u0964"
    ].join("\n") : [
      header,
      "To view and download your released lab reports:",
      '1. Open Patient Portal \u2192 "Records & Rx" \u2192 "Lab".',
      `2. You currently have ${summary.releasedLabReportsCount} RELEASED lab report(s) available in your account.`,
      "3. Click the Print / Download PDF button next to the released report.",
      "Note: Only your own pathologist-RELEASED reports appear here. Unreleased reports remain hidden until finalized."
    ].join("\n");
    return { reply: text2, responseKind: "patient_guidance" };
  }
  if (/tele|video|meet|google meet|call|join|વિડિયો|ટેલિ|ગૂગલ|मीट|वीडियो|टेली/i.test(q)) {
    const text2 = lang === "gu" ? [
      header,
      "\u0A9F\u0AC7\u0AB2\u0ABF\u0AAE\u0AC7\u0AA1\u0ABF\u0AB8\u0ABF\u0AA8 (\u0AB5\u0ABF\u0AA1\u0ABF\u0AAF\u0ACB \u0A95\u0AA8\u0ACD\u0AB8\u0AB2\u0ACD\u0A9F\u0AC7\u0AB6\u0AA8) \u0AAE\u0ABE\u0A82 \u0A9C\u0ACB\u0AA1\u0ABE\u0AB5\u0ABE \u0AAE\u0ABE\u0A9F\u0AC7:",
      '1. Patient Portal \u2192 "Telemedicine" \u0A85\u0AA5\u0AB5\u0ABE "Appointments" \u0AB5\u0ABF\u0AAD\u0ABE\u0A97 \u0A96\u0ACB\u0AB2\u0ACB.',
      '2. \u0AA4\u0AAE\u0ABE\u0AB0\u0AC0 \u0AAC\u0AC1\u0A95 \u0AA5\u0AAF\u0AC7\u0AB2 \u0AB5\u0ABF\u0AA1\u0ABF\u0AAF\u0ACB \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F \u0AAA\u0AB8\u0A82\u0AA6 \u0A95\u0AB0\u0AC0 "Join Call" \u0AAA\u0AB0 \u0A95\u0ACD\u0AB2\u0ABF\u0A95 \u0A95\u0AB0\u0ACB.',
      "3. \u0AA6\u0AB0\u0AC7\u0A95 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0AAE\u0ABE\u0A9F\u0AC7 \u0AB8\u0AC1\u0AB0\u0A95\u0ACD\u0AB7\u0ABF\u0AA4 \u0AB5\u0ACD\u0AAF\u0A95\u0ACD\u0AA4\u0ABF\u0A97\u0AA4 \u0AAE\u0AC0\u0A9F\u0ABF\u0A82\u0A97 \u0AB2\u0ABF\u0A82\u0A95 \u0AAC\u0AC1\u0A95\u0ABF\u0A82\u0A97 \u0AAA\u0A9B\u0AC0 \u0A9C \u0A89\u0AAA\u0AB2\u0AAC\u0ACD\u0AA7 \u0AA5\u0ABE\u0AAF \u0A9B\u0AC7."
    ].join("\n") : lang === "hi" ? [
      header,
      "\u091F\u0947\u0932\u0940\u092E\u0947\u0921\u093F\u0938\u093F\u0928 (\u0935\u0940\u0921\u093F\u092F\u094B \u092A\u0930\u093E\u092E\u0930\u094D\u0936) \u092E\u0947\u0902 \u091C\u0941\u0921\u093C\u0928\u0947 \u0915\u0947 \u0932\u093F\u090F:",
      '1. Patient Portal \u2192 "Telemedicine" \u092F\u093E "Appointments" \u0916\u094B\u0932\u0947\u0902\u0964',
      '2. \u0905\u092A\u0928\u0940 \u092C\u0941\u0915 \u0915\u0940 \u0917\u0908 \u0935\u0940\u0921\u093F\u092F\u094B \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F \u091A\u0941\u0928\u0947\u0902 \u0914\u0930 "Join Call" \u092A\u0930 \u0915\u094D\u0932\u093F\u0915 \u0915\u0930\u0947\u0902\u0964',
      "3. \u092A\u094D\u0930\u0924\u094D\u092F\u0947\u0915 \u0921\u0949\u0915\u094D\u091F\u0930 \u0915\u093E \u0938\u0941\u0930\u0915\u094D\u0937\u093F\u0924 \u092E\u0940\u091F\u093F\u0902\u0917 \u0932\u093F\u0902\u0915 \u092C\u0941\u0915\u093F\u0902\u0917 \u0915\u0947 \u092C\u093E\u0926 \u0939\u0940 \u0909\u092A\u0932\u092C\u094D\u0927 \u0939\u094B\u0924\u093E \u0939\u0948\u0964"
    ].join("\n") : [
      header,
      "To join your scheduled video teleconsultation:",
      '1. Open Patient Portal \u2192 "Telemedicine" or "Appointments".',
      '2. Select your confirmed video consultation and click "Join Call" at the scheduled time.',
      "3. Each doctor\u2019s private meeting link is only unlocked after your booking is confirmed."
    ].join("\n");
    return { reply: text2, responseKind: "patient_guidance" };
  }
  if (/appoint|book|slot|doctor|visit|schedule|એપોઇન્ટમેન્ટ|ડૉક્ટર|બુક|अपॉइंटमेंट|डॉक्टर|बुक/i.test(q)) {
    const nextLine = summary.nextAppointmentDate ? lang === "gu" ? `\u2022 \u0AA4\u0AAE\u0ABE\u0AB0\u0AC0 \u0A86\u0A97\u0ABE\u0AAE\u0AC0 \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F: ${summary.nextAppointmentDate} (${summary.nextAppointmentDoctor || "Doctor"})` : lang === "hi" ? `\u2022 \u0906\u092A\u0915\u0940 \u0905\u0917\u0932\u0940 \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F: ${summary.nextAppointmentDate} (${summary.nextAppointmentDoctor || "Doctor"})` : `\u2022 Your next appointment: ${summary.nextAppointmentDate} (${summary.nextAppointmentDoctor || "Doctor"})` : lang === "gu" ? "\u2022 \u0AB9\u0ABE\u0AB2\u0AAE\u0ABE\u0A82 \u0AA4\u0AAE\u0ABE\u0AB0\u0AC0 \u0A95\u0ACB\u0A88 \u0A86\u0A97\u0ABE\u0AAE\u0AC0 \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F \u0AA8\u0AA5\u0AC0." : lang === "hi" ? "\u2022 \u0935\u0930\u094D\u0924\u092E\u093E\u0928 \u092E\u0947\u0902 \u0906\u092A\u0915\u0940 \u0915\u094B\u0908 \u0906\u0917\u093E\u092E\u0940 \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F \u0928\u0939\u0940\u0902 \u0939\u0948\u0964" : "\u2022 You have no upcoming appointments currently scheduled.";
    const text2 = lang === "gu" ? [
      header,
      `\u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F \u0AAC\u0AC1\u0A95\u0ABF\u0A82\u0A97 \u0A85\u0AA8\u0AC7 \u0AB8\u0ACD\u0AA5\u0ABF\u0AA4\u0ABF (${summary.hospitalName}):`,
      nextLine,
      '\u2022 \u0AA8\u0AB5\u0AC0 \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F \u0AAE\u0ABE\u0A9F\u0AC7 Patient Portal \u2192 "Appointments" \u0A85\u0AA5\u0AB5\u0ABE "Telemedicine" \u0AB5\u0ABF\u0AAD\u0ABE\u0A97 \u0A96\u0ACB\u0AB2\u0ACB.',
      "\u2022 \u0AA4\u0AAE\u0ABE\u0AB0\u0ABE \u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2\u0AA8\u0ABE \u0AB8\u0A95\u0ACD\u0AB0\u0ABF\u0AAF \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0A85\u0AA8\u0AC7 \u0A89\u0AAA\u0AB2\u0AAC\u0ACD\u0AA7 \u0AB8\u0ACD\u0AB2\u0ACB\u0A9F \u0AAA\u0AB8\u0A82\u0AA6 \u0A95\u0AB0\u0AC0 \u0AAC\u0AC1\u0A95\u0ABF\u0A82\u0A97 \u0A95\u0AB0\u0ACB."
    ].join("\n") : lang === "hi" ? [
      header,
      `\u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F \u092C\u0941\u0915\u093F\u0902\u0917 \u0914\u0930 \u0938\u094D\u0925\u093F\u0924\u093F (${summary.hospitalName}):`,
      nextLine,
      '\u2022 \u0928\u0908 \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F \u0915\u0947 \u0932\u093F\u090F Patient Portal \u2192 "Appointments" \u092F\u093E "Telemedicine" \u0916\u094B\u0932\u0947\u0902\u0964',
      "\u2022 \u0905\u092A\u0928\u0947 \u0905\u0938\u094D\u092A\u0924\u093E\u0932 \u0915\u0947 \u0909\u092A\u0932\u092C\u094D\u0927 \u0921\u0949\u0915\u094D\u091F\u0930 \u0914\u0930 \u0938\u092E\u092F \u0938\u094D\u0932\u0949\u091F \u091A\u0941\u0928\u0947\u0902\u0964"
    ].join("\n") : [
      header,
      `Appointments & Booking (${summary.hospitalName}):`,
      nextLine,
      '\u2022 To book a visit, open Patient Portal \u2192 "Appointments" or "Telemedicine" and choose an available doctor and time slot.',
      `\u2022 Upcoming appointments in your account: ${summary.upcomingAppointmentsCount}.`
    ].join("\n");
    return { reply: text2, responseKind: "patient_guidance" };
  }
  if (/prescription|rx|medicine|medication|પ્રિસ્ક્રિપ્શન|દવા|प्रिस्क्रिप्शन|दवाई/i.test(q) && !MEDICAL_ADVICE_PATTERN.test(q)) {
    const text2 = lang === "gu" ? [
      header,
      `\u0AA4\u0AAE\u0ABE\u0AB0\u0ABE \u0AAA\u0ACD\u0AB0\u0ABF\u0AB8\u0ACD\u0A95\u0ACD\u0AB0\u0ABF\u0AAA\u0ACD\u0AB6\u0AA8 (${summary.signedPrescriptionsCount} Signed Rx):`,
      '\u2022 Patient Portal \u2192 "Records & Rx" \u0AB5\u0ABF\u0AAD\u0ABE\u0A97 \u0A96\u0ACB\u0AB2\u0AC0\u0AA8\u0AC7 \u0AA4\u0AAE\u0ABE\u0AB0\u0ABE \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0AA6\u0ACD\u0AB5\u0ABE\u0AB0\u0ABE \u0AB8\u0ABE\u0A87\u0AA8 \u0A95\u0AB0\u0AC7\u0AB2\u0ABE \u0AAA\u0ACD\u0AB0\u0ABF\u0AB8\u0ACD\u0A95\u0ACD\u0AB0\u0ABF\u0AAA\u0ACD\u0AB6\u0AA8 \u0A9C\u0AC1\u0A93.',
      "\u2022 \u0AA6\u0AB5\u0ABE\u0AA8\u0AC0 \u0AAE\u0ABE\u0AA4\u0ACD\u0AB0\u0ABE \u0A85\u0AA5\u0AB5\u0ABE \u0AAB\u0AC7\u0AB0\u0AAB\u0ABE\u0AB0 \u0AAE\u0ABE\u0A9F\u0AC7 \u0AB9\u0A82\u0AAE\u0AC7\u0AB6\u0ABE \u0AA4\u0AAE\u0ABE\u0AB0\u0ABE \u0AB8\u0ABE\u0AB0\u0AB5\u0ABE\u0AB0 \u0A95\u0AB0\u0AA8\u0ABE\u0AB0 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0\u0AA8\u0AC0 \u0AB8\u0AB2\u0ABE\u0AB9 \u0AB2\u0ACB."
    ].join("\n") : lang === "hi" ? [
      header,
      `\u0906\u092A\u0915\u0947 \u092A\u094D\u0930\u093F\u0938\u094D\u0915\u094D\u0930\u093F\u092A\u094D\u0936\u0928 (${summary.signedPrescriptionsCount} Signed Rx):`,
      '\u2022 Patient Portal \u2192 "Records & Rx" \u092E\u0947\u0902 \u0905\u092A\u0928\u0947 \u0921\u0949\u0915\u094D\u091F\u0930 \u0926\u094D\u0935\u093E\u0930\u093E \u0938\u093E\u0907\u0928 \u0915\u093F\u090F \u0917\u090F \u092A\u094D\u0930\u093F\u0938\u094D\u0915\u094D\u0930\u093F\u092A\u094D\u0936\u0928 \u0926\u0947\u0916\u0947\u0902\u0964',
      "\u2022 \u0926\u0935\u093E \u0915\u0940 \u0916\u0941\u0930\u093E\u0915 \u092F\u093E \u092C\u0926\u0932\u093E\u0935 \u0915\u0947 \u0932\u093F\u090F \u0939\u092E\u0947\u0936\u093E \u0905\u092A\u0928\u0947 \u0921\u0949\u0915\u094D\u091F\u0930 \u0938\u0947 \u092A\u0930\u093E\u092E\u0930\u094D\u0936 \u0932\u0947\u0902\u0964"
    ].join("\n") : [
      header,
      `Your Prescriptions (${summary.signedPrescriptionsCount} signed prescription(s)):`,
      '\u2022 Open Patient Portal \u2192 "Records & Rx" to view prescriptions signed by your treating doctor.',
      "\u2022 Never change medication doses without consulting your doctor."
    ].join("\n");
    return { reply: text2, responseKind: "patient_guidance" };
  }
  if (/bill|invoice|receipt|payment|due|pay|qr|બિલ|ચુકવણી|રસીદ|बिल|इनवॉइस|भुगतान/i.test(q)) {
    const text2 = lang === "gu" ? [
      header,
      `\u0AA4\u0AAE\u0ABE\u0AB0\u0ABE \u0AAC\u0ABF\u0AB2 \u0A85\u0AA8\u0AC7 \u0A87\u0AA8\u0ACD\u0AB5\u0ACB\u0A87\u0AB8 (${summary.invoicesCount} \u0AAC\u0ABF\u0AB2):`,
      `\u2022 \u0AA4\u0AAE\u0ABE\u0AB0\u0ABE \u0A96\u0ABE\u0AA4\u0ABE\u0AAE\u0ABE\u0A82 \u0AAC\u0ABE\u0A95\u0AC0 \u0AB0\u0A95\u0AAE: \u20B9${summary.pendingInvoiceBalanceINR}`,
      '\u2022 \u0AAC\u0ABF\u0AB2 \u0A85\u0AA8\u0AC7 \u0AB0\u0AB8\u0AC0\u0AA6 \u0A9C\u0ACB\u0AB5\u0ABE \u0AAE\u0ABE\u0A9F\u0AC7 Patient Portal \u2192 "Bills & Payments" \u0AB5\u0ABF\u0AAD\u0ABE\u0A97 \u0A96\u0ACB\u0AB2\u0ACB.',
      "\u2022 \u0AAA\u0AC7\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F \u0AB8\u0A82\u0AAC\u0A82\u0AA7\u0ABF\u0AA4 \u0AAE\u0AA6\u0AA6 \u0AAE\u0ABE\u0A9F\u0AC7 " + (summary.hospitalPhone || "\u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2 \u0AAC\u0ABF\u0AB2\u0ABF\u0A82\u0A97 \u0AA1\u0AC7\u0AB8\u0ACD\u0A95") + " \u0AA8\u0ACB \u0AB8\u0A82\u0AAA\u0AB0\u0ACD\u0A95 \u0A95\u0AB0\u0ACB."
    ].join("\n") : lang === "hi" ? [
      header,
      `\u0906\u092A\u0915\u0947 \u092C\u093F\u0932 \u0914\u0930 \u0907\u0928\u0935\u0949\u0907\u0938 (${summary.invoicesCount} \u092C\u093F\u0932):`,
      `\u2022 \u0906\u092A\u0915\u0947 \u0916\u093E\u0924\u0947 \u0915\u0940 \u092C\u0915\u093E\u092F\u093E \u0930\u093E\u0936\u093F: \u20B9${summary.pendingInvoiceBalanceINR}`,
      '\u2022 \u092C\u093F\u0932 \u0914\u0930 \u0930\u0938\u0940\u0926 \u0926\u0947\u0916\u0928\u0947 \u0915\u0947 \u0932\u093F\u090F Patient Portal \u2192 "Bills & Payments" \u0916\u094B\u0932\u0947\u0902\u0964'
    ].join("\n") : [
      header,
      `Your Invoices & Payments (${summary.invoicesCount} invoice(s)):`,
      `\u2022 Outstanding balance across your own invoices: \u20B9${summary.pendingInvoiceBalanceINR}.`,
      '\u2022 Open Patient Portal \u2192 "Bills & Payments" to review your invoices and receipts.',
      `\u2022 For billing support, contact ${summary.hospitalPhone || "hospital billing desk"}.`
    ].join("\n");
    return { reply: text2, responseKind: "patient_guidance" };
  }
  if (MEDICAL_ADVICE_PATTERN.test(message)) {
    const text2 = lang === "gu" ? [
      header,
      "\u0AB9\u0AC1\u0A82 \u0AB0\u0ACB\u0A97\u0AA8\u0AC1\u0A82 \u0AA8\u0ABF\u0AA6\u0ABE\u0AA8 \u0A95\u0AB0\u0AC0 \u0AB6\u0A95\u0AA4\u0ACB \u0AA8\u0AA5\u0AC0, \u0AA6\u0AB5\u0ABE \u0AB2\u0A96\u0AC0 \u0AB6\u0A95\u0AA4\u0ACB \u0AA8\u0AA5\u0AC0 \u0A95\u0AC7 \u0AA6\u0AB5\u0ABE\u0AA8\u0ACB \u0AA1\u0ACB\u0A9D \u0AB8\u0AC2\u0A9A\u0AB5\u0AC0 \u0AB6\u0A95\u0AA4\u0ACB \u0AA8\u0AA5\u0AC0.",
      "\u0A95\u0AC3\u0AAA\u0ABE \u0A95\u0AB0\u0AC0\u0AA8\u0AC7 \u0AA4\u0AAE\u0ABE\u0AB0\u0ABE \u0AB8\u0ABE\u0AB0\u0AB5\u0ABE\u0AB0 \u0A95\u0AB0\u0AA8\u0ABE\u0AB0 \u0AA1\u0AC9\u0A95\u0ACD\u0A9F\u0AB0 \u0AB8\u0ABE\u0AA5\u0AC7 OPD \u0A85\u0AA5\u0AB5\u0ABE Telemedicine \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F \u0AAC\u0AC1\u0A95 \u0A95\u0AB0\u0ACB.",
      summary.hospitalPhone ? `\u0AB9\u0ACB\u0AB8\u0ACD\u0AAA\u0ABF\u0A9F\u0AB2 \u0AB8\u0A82\u0AAA\u0AB0\u0ACD\u0A95: ${summary.hospitalPhone}` : ""
    ].filter(Boolean).join("\n") : lang === "hi" ? [
      header,
      "\u092E\u0948\u0902 \u0930\u094B\u0917 \u0915\u093E \u0928\u093F\u0926\u093E\u0928 \u0928\u0939\u0940\u0902 \u0915\u0930 \u0938\u0915\u0924\u093E, \u0926\u0935\u093E \u0928\u0939\u0940\u0902 \u0932\u093F\u0916 \u0938\u0915\u0924\u093E \u0914\u0930 \u0928 \u0939\u0940 \u0916\u0941\u0930\u093E\u0915 \u0915\u0940 \u0938\u0932\u093E\u0939 \u0926\u0947 \u0938\u0915\u0924\u093E \u0939\u0942\u0901\u0964",
      "\u0915\u0943\u092A\u092F\u093E \u0905\u092A\u0928\u0947 \u0921\u0949\u0915\u094D\u091F\u0930 \u0915\u0947 \u0938\u093E\u0925 OPD \u092F\u093E Telemedicine \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F \u092C\u0941\u0915 \u0915\u0930\u0947\u0902\u0964"
    ].join("\n") : [
      header,
      "I cannot diagnose conditions, prescribe medicines, recommend dosages, or interpret lab results as a confirmed diagnosis.",
      "Please book an OPD or Telemedicine consultation with your treating doctor for medical advice."
    ].join("\n");
    return { reply: text2, responseKind: "patient_guidance" };
  }
  const text = lang === "gu" ? [
    header,
    `${summary.hospitalName} \u2014 \u0AA6\u0AB0\u0ACD\u0AA6\u0AC0 \u0AAA\u0ACB\u0AB0\u0ACD\u0A9F\u0AB2 \u0AB8\u0AB9\u0ABE\u0AAF:`,
    summary.hospitalPhone ? `\u2022 \u0AAB\u0ACB\u0AA8: ${summary.hospitalPhone}` : "",
    summary.hospitalEmail ? `\u2022 \u0A88\u0AAE\u0AC7\u0AB2: ${summary.hospitalEmail}` : "",
    summary.hospitalAddress ? `\u2022 \u0AB8\u0AB0\u0AA8\u0ABE\u0AAE\u0AC1\u0A82: ${summary.hospitalAddress}` : "",
    `\u2022 \u0A86\u0A97\u0ABE\u0AAE\u0AC0 \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F: ${summary.upcomingAppointmentsCount} | RELEASED \u0AB2\u0AC7\u0AAC \u0AB0\u0ABF\u0AAA\u0ACB\u0AB0\u0ACD\u0A9F: ${summary.releasedLabReportsCount} | \u0AAA\u0ACD\u0AB0\u0ABF\u0AB8\u0ACD\u0A95\u0ACD\u0AB0\u0ABF\u0AAA\u0ACD\u0AB6\u0AA8: ${summary.signedPrescriptionsCount}`,
    "\u2022 \u0AA4\u0AAE\u0AC7 \u0AAE\u0AA8\u0AC7 \u0A8F\u0AAA\u0ACB\u0A87\u0AA8\u0ACD\u0A9F\u0AAE\u0AC7\u0AA8\u0ACD\u0A9F, \u0A9F\u0AC7\u0AB2\u0ABF\u0AAE\u0AC7\u0AA1\u0ABF\u0AB8\u0ABF\u0AA8, RELEASED \u0AB2\u0AC7\u0AAC \u0AB0\u0ABF\u0AAA\u0ACB\u0AB0\u0ACD\u0A9F, \u0AAA\u0ACD\u0AB0\u0ABF\u0AB8\u0ACD\u0A95\u0ACD\u0AB0\u0ABF\u0AAA\u0ACD\u0AB6\u0AA8 \u0A85\u0AA5\u0AB5\u0ABE \u0AAC\u0ABF\u0AB2 \u0AB5\u0ABF\u0AB6\u0AC7 \u0AAA\u0AC2\u0A9B\u0AC0 \u0AB6\u0A95\u0ACB \u0A9B\u0ACB."
  ].filter(Boolean).join("\n") : lang === "hi" ? [
    header,
    `${summary.hospitalName} \u2014 \u0930\u094B\u0917\u0940 \u092A\u094B\u0930\u094D\u091F\u0932 \u0938\u0939\u093E\u092F\u0924\u093E:`,
    summary.hospitalPhone ? `\u2022 \u092B\u094B\u0928: ${summary.hospitalPhone}` : "",
    summary.hospitalEmail ? `\u2022 \u0908\u092E\u0947\u0932: ${summary.hospitalEmail}` : "",
    summary.hospitalAddress ? `\u2022 \u092A\u0924\u093E: ${summary.hospitalAddress}` : "",
    `\u2022 \u0906\u0917\u093E\u092E\u0940 \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F: ${summary.upcomingAppointmentsCount} | RELEASED \u0932\u0948\u092C \u0930\u093F\u092A\u094B\u0930\u094D\u091F: ${summary.releasedLabReportsCount} | \u092A\u094D\u0930\u093F\u0938\u094D\u0915\u094D\u0930\u093F\u092A\u094D\u0936\u0928: ${summary.signedPrescriptionsCount}`,
    "\u2022 \u0906\u092A \u0905\u092A\u0949\u0907\u0902\u091F\u092E\u0947\u0902\u091F, \u091F\u0947\u0932\u0940\u092E\u0947\u0921\u093F\u0938\u093F\u0928, RELEASED \u0932\u0948\u092C \u0930\u093F\u092A\u094B\u0930\u094D\u091F, \u092A\u094D\u0930\u093F\u0938\u094D\u0915\u094D\u0930\u093F\u092A\u094D\u0936\u0928 \u092F\u093E \u092C\u093F\u0932 \u0915\u0947 \u092C\u093E\u0930\u0947 \u092E\u0947\u0902 \u092A\u0942\u091B \u0938\u0915\u0924\u0947 \u0939\u0948\u0902\u0964"
  ].filter(Boolean).join("\n") : [
    header,
    `${summary.hospitalName} \u2014 Patient Portal Assistance:`,
    summary.hospitalPhone ? `\u2022 Phone: ${summary.hospitalPhone}` : "",
    summary.hospitalEmail ? `\u2022 Email: ${summary.hospitalEmail}` : "",
    summary.hospitalAddress ? `\u2022 Address: ${summary.hospitalAddress}` : "",
    `\u2022 Your account: ${summary.upcomingAppointmentsCount} upcoming appointment(s), ${summary.releasedLabReportsCount} RELEASED lab report(s), ${summary.signedPrescriptionsCount} signed prescription(s), ${summary.invoicesCount} invoice(s).`,
    "\u2022 Ask about booking appointments, joining teleconsultations, downloading released lab reports, prescriptions, or invoices."
  ].filter(Boolean).join("\n");
  return { reply: text, responseKind: "patient_guidance" };
}
async function runPatientAiChat(params) {
  const cleanMessage = String(params.message || "").trim();
  if (!cleanMessage || cleanMessage.length < 2) {
    throw new Error("INVALID_MESSAGE: Enter a message (minimum 2 characters).");
  }
  if (cleanMessage.length > 2e3) {
    throw new Error("INVALID_MESSAGE: Message exceeds maximum length of 2,000 characters.");
  }
  const language = detectLanguage(cleanMessage, params.language);
  const warnings = [
    "General navigation and account assistance only \u2014 does not diagnose, prescribe, recommend dosages, or replace your doctor."
  ];
  if (EMERGENCY_PATTERN.test(cleanMessage)) {
    const emergency = buildPatientDemoReply(cleanMessage, language, params.summary);
    return {
      ok: true,
      status: getGeminiApiKeyPresence() ? "AI CONNECTED" : "DEMO MODE",
      isDemoFallback: !getGeminiApiKeyPresence(),
      responseKind: "emergency_redirect",
      provider: "TAQVION Patient Safety Guard",
      model: "safety-redirect-v1",
      language,
      reply: emergency.reply,
      warnings: ["Urgent symptoms detected \u2014 seek immediate emergency care or call 108."],
      generatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  const mode = params.mode === "demo" ? "demo" : "live";
  if (mode === "demo") {
    const demo = buildPatientDemoReply(cleanMessage, language, params.summary);
    return {
      ok: true,
      status: "DEMO MODE",
      isDemoFallback: true,
      responseKind: demo.responseKind,
      provider: DEMO_PROVIDER_LABEL,
      model: DEMO_MODEL_ID,
      language,
      reply: demo.reply,
      warnings: [...warnings, "DEMO MODE \u2014 Explicit patient portal demo fallback active (not live Gemini AI)."],
      generatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  if (!getGeminiApiKeyPresence()) {
    throw new Error(
      "GEMINI_NOT_CONFIGURED: Live Gemini AI is unavailable because GEMINI_API_KEY is not configured on the server. Switch to Demo Mode for guided portal help."
    );
  }
  const activeModel = resolveGeminiModel() || DEFAULT_GEMINI_MODEL_ID;
  const langRule = language === "gu" ? "Reply in clear, respectful Gujarati (\u0A97\u0AC1\u0A9C\u0AB0\u0ABE\u0AA4\u0AC0)." : language === "hi" ? "Reply in clear, respectful Hindi (\u0939\u093F\u0928\u094D\u0926\u0940)." : "Reply in clear, friendly English.";
  const systemInstruction = [
    `You are the TAQVION Patient Portal Assistant for ${params.summary.hospitalName}.`,
    langRule,
    "STRICT PATIENT SAFETY & ISOLATION RULES:",
    "1. ONLY help the patient navigate their own Patient Portal (/portal): booking appointments, joining teleconsultations, viewing RELEASED lab reports, viewing signed prescriptions, checking own invoices, and hospital contact details.",
    "2. NEVER mention staff-only routes (/lis, /store, /admin, /analytics, /governance), internal hospital notes, other patients, or hospital-wide financials.",
    "3. NEVER diagnose, prescribe, recommend medication dosages, override a doctor, or interpret a lab report as a confirmed diagnosis.",
    "4. For emergency symptoms, tell the patient to seek immediate emergency care / call 108.",
    "5. ONLY use the exact patient-safe counts provided below; never invent data.",
    `Authorized Patient-Safe Summary: ${JSON.stringify(params.summary)}`
  ].join("\n");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2e4);
  try {
    const ai = new GoogleGenAI2({
      apiKey: (process.env.GEMINI_API_KEY || "").trim(),
      httpOptions: { headers: { "User-Agent": "aistudio-build" } }
    });
    const interaction = await Promise.race([
      ai.interactions.create({
        model: activeModel,
        system_instruction: systemInstruction,
        input: cleanMessage,
        store: false
      }),
      new Promise((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("timeout")));
      })
    ]);
    const text = String(interaction?.output_text || "").trim();
    if (!text) throw new Error("Empty Gemini response");
    return {
      ok: true,
      status: "AI CONNECTED",
      isDemoFallback: false,
      responseKind: "patient_guidance",
      provider: GEMINI_PROVIDER_LABEL,
      model: activeModel,
      language,
      reply: text,
      warnings,
      generatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  } catch (err) {
    throw new Error(`GEMINI_UNAVAILABLE: ${err instanceof Error ? err.message : "Unable to reach Gemini API."}`);
  } finally {
    clearTimeout(timeout);
  }
}

// src/utils/fhirR4.ts
function validateFhirR4Bundle(bundle) {
  const errors = [];
  const warnings = [];
  const resourceCounts = {};
  if (!bundle || typeof bundle !== "object") {
    return { valid: false, errors: ["Bundle payload is empty or not an object."], warnings, resourceCounts };
  }
  if (bundle.resourceType !== "Bundle") {
    errors.push(`Expected resourceType "Bundle", got "${String(bundle.resourceType)}".`);
  }
  if (bundle.type !== "collection") {
    errors.push(`Expected Bundle.type "collection", got "${String(bundle.type)}".`);
  }
  if (!bundle.timestamp || Number.isNaN(Date.parse(bundle.timestamp))) {
    errors.push("Bundle.timestamp must be a valid ISO-8601 timestamp.");
  }
  if (!Array.isArray(bundle.entry)) {
    errors.push("Bundle.entry must be an array.");
    return { valid: false, errors, warnings, resourceCounts };
  }
  if (bundle.total !== bundle.entry.length) {
    errors.push(`Bundle.total (${bundle.total}) does not match entry length (${bundle.entry.length}).`);
  }
  const patientIds = /* @__PURE__ */ new Set();
  const seenFullUrls = /* @__PURE__ */ new Set();
  const seenResourceKeys = /* @__PURE__ */ new Set();
  for (const item of bundle.entry) {
    if (!item.fullUrl || !item.fullUrl.startsWith("urn:uuid:") && !item.fullUrl.startsWith("http")) {
      errors.push(`Entry missing valid fullUrl: "${String(item.fullUrl)}".`);
    } else if (seenFullUrls.has(item.fullUrl)) {
      errors.push(`Duplicate Bundle.entry.fullUrl detected: "${item.fullUrl}".`);
    } else {
      seenFullUrls.add(item.fullUrl);
    }
    const res = item.resource;
    if (!res || !res.resourceType || !res.id) {
      errors.push("Entry resource missing mandatory resourceType or id.");
      continue;
    }
    const resourceKey = `${res.resourceType}/${res.id}`;
    if (seenResourceKeys.has(resourceKey)) {
      errors.push(`Duplicate resource identifier in bundle: "${resourceKey}".`);
    } else {
      seenResourceKeys.add(resourceKey);
    }
    resourceCounts[res.resourceType] = (resourceCounts[res.resourceType] ?? 0) + 1;
    if (res.resourceType === "Patient") {
      patientIds.add(`Patient/${res.id}`);
      const gender = res.gender;
      if (!gender || !["male", "female", "other", "unknown"].includes(gender)) {
        errors.push(`Patient/${res.id} has invalid FHIR gender "${String(gender)}".`);
      }
      if (!Array.isArray(res.name) || res.name.length === 0) {
        errors.push(`Patient/${res.id} missing name array.`);
      }
      if (!Array.isArray(res.identifier) || res.identifier.length === 0) {
        errors.push(`Patient/${res.id} missing identifier array.`);
      } else {
        const hasAbha = res.identifier.some(
          (idn) => String(idn.system || "").includes("abdm") && Boolean(idn.value)
        );
        if (!hasAbha) {
          warnings.push(`Patient/${res.id} has no ABHA identifier (local UHID only).`);
        }
      }
      if (res.birthDate && Number.isNaN(Date.parse(String(res.birthDate)))) {
        errors.push(`Patient/${res.id} has invalid birthDate "${String(res.birthDate)}".`);
      }
    }
  }
  if (patientIds.size === 0) {
    errors.push("Bundle must contain at least one Patient resource.");
  }
  for (const item of bundle.entry) {
    const res = item.resource;
    if (!res || res.resourceType === "Patient") continue;
    const subj = res.subject ?? res.patient;
    if (!subj?.reference || !patientIds.has(subj.reference)) {
      errors.push(
        `${res.resourceType}/${res.id} references unknown patient "${String(subj?.reference)}".`
      );
    }
    if (res.resourceType === "AllergyIntolerance" && (!res.code || !res.clinicalStatus)) {
      errors.push(`AllergyIntolerance/${res.id} missing code or clinicalStatus.`);
    }
    if (res.resourceType === "Condition" && (!res.code || !res.clinicalStatus)) {
      errors.push(`Condition/${res.id} missing code or clinicalStatus.`);
    }
    if (res.resourceType === "Encounter" && (!res.status || !res.class)) {
      errors.push(`Encounter/${res.id} missing status or class.`);
    }
    if (res.resourceType === "MedicationRequest" && (!res.status || !res.intent || !res.medicationCodeableConcept)) {
      errors.push(`MedicationRequest/${res.id} missing status, intent, or medicationCodeableConcept.`);
    }
    if (res.resourceType === "DiagnosticReport" && (!res.status || !res.code)) {
      errors.push(`DiagnosticReport/${res.id} missing status or code.`);
    }
    if (res.resourceType === "Observation" && (!res.status || !res.code)) {
      errors.push(`Observation/${res.id} missing status or code.`);
    }
  }
  if (!bundle.meta?.profile || bundle.meta.profile.length === 0) {
    warnings.push("Bundle.meta.profile is not specified (expected NRCES DocumentBundle profile for ABDM).");
  }
  warnings.push("LOCAL ONLY: Structural FHIR R4 validation passed locally; official NHA NRCES IG validator is NOT CONNECTED.");
  warnings.push("DATA NOTE: Verify whether this bundle contains DEMO/TEST patient records before any external sandbox submission.");
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    resourceCounts
  };
}

// server/smsOtp.ts
import crypto5 from "node:crypto";
var MAX_STORED_CHALLENGES = 1e3;
var ALLOWED_LOG_META_KEYS = /* @__PURE__ */ new Set([
  "provider",
  "challengeId",
  "mobileLast4",
  "tenantId",
  "hospitalId",
  "deliveryStatus",
  "errorCode",
  "statusCode",
  "attempts",
  "resendCount",
  "expirySeconds",
  "reason",
  "matchedCount",
  "isDecoy",
  "dailyCount"
]);
function createEmptyOtpState() {
  return {
    version: 1,
    challenges: [],
    mobileLimits: {},
    ipLimits: {},
    dailyCounter: { dateKey: todayDateKey(), count: 0 }
  };
}
function todayDateKey() {
  return (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
}
function normalizeEnv(raw) {
  if (typeof raw !== "string") return "";
  let v = raw.trim();
  if (v.length >= 2 && (v.startsWith('"') && v.endsWith('"') || v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1).trim();
  }
  return v;
}
function clampInt(raw, fallback, min, max) {
  const cleaned = normalizeEnv(raw);
  if (!cleaned) return fallback;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}
function isProductionRuntime() {
  const nodeEnv = normalizeEnv(process.env.NODE_ENV).toLowerCase();
  const vercelEnv = normalizeEnv(process.env.VERCEL_ENV).toLowerCase();
  if (vercelEnv === "production") return true;
  if (nodeEnv === "production") return true;
  return false;
}
function loadOtpConfig() {
  const isProd = isProductionRuntime();
  const rawProvider = normalizeEnv(process.env.SMS_PROVIDER).toLowerCase();
  let providerName = "none";
  if (rawProvider === "twilio") {
    providerName = "twilio_verify";
  } else if (rawProvider === "msg91" || rawProvider === "fast2sms" || rawProvider === "twilio_verify" || rawProvider === "mock") {
    providerName = rawProvider;
  } else if (!rawProvider) {
    if (normalizeEnv(process.env.MSG91_AUTH_KEY) && normalizeEnv(process.env.MSG91_TEMPLATE_ID)) {
      providerName = "msg91";
    } else if (normalizeEnv(process.env.TWILIO_ACCOUNT_SID) && normalizeEnv(process.env.TWILIO_AUTH_TOKEN) && normalizeEnv(process.env.TWILIO_VERIFY_SERVICE_SID)) {
      providerName = "twilio_verify";
    } else if (normalizeEnv(process.env.FAST2SMS_API_KEY)) {
      providerName = "fast2sms";
    }
  }
  const allowMockInDev = !isProd && providerName === "mock";
  if (isProd && providerName === "mock") {
    providerName = "none";
  }
  return {
    providerName,
    expirySeconds: clampInt(process.env.OTP_EXPIRY_SECONDS, 300, 60, 300),
    resendCooldownSeconds: clampInt(process.env.OTP_RESEND_COOLDOWN_SECONDS, 60, 30, 300),
    maxAttempts: clampInt(process.env.OTP_MAX_ATTEMPTS, 5, 1, 10),
    lockoutSeconds: clampInt(process.env.OTP_LOCKOUT_MINUTES, 15, 1, 120) * 60,
    dailySmsLimit: clampInt(process.env.OTP_DAILY_SMS_LIMIT, 200, 1, 1e5),
    perMobileWindowSeconds: 15 * 60,
    perMobileWindowMax: clampInt(process.env.OTP_PER_MOBILE_LIMIT, 5, 1, 20),
    perIpWindowSeconds: 15 * 60,
    perIpWindowMax: clampInt(process.env.OTP_PER_IP_LIMIT, 12, 1, 100),
    webhookSecret: normalizeEnv(process.env.SMS_WEBHOOK_SECRET),
    isProduction: isProd,
    allowMockInDev,
    timeoutMs: 1e4
  };
}
function normalizeIndianMobile(raw) {
  if (typeof raw !== "string") {
    return { valid: false, mobile10: "", mobileE164: "" };
  }
  const cleaned = raw.trim().replace(/[\s\-().]/g, "");
  let digits = cleaned;
  if (digits.startsWith("+91")) digits = digits.slice(3);
  else if (digits.startsWith("0091")) digits = digits.slice(4);
  else if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits)) {
    return { valid: false, mobile10: "", mobileE164: "" };
  }
  return {
    valid: true,
    mobile10: digits,
    mobileE164: `+91${digits}`
  };
}
function generateSecureOtp() {
  return String(crypto5.randomInt(1e5, 1e6));
}
function hashOtpValue(challengeId, mobileE164, otpCode, secret) {
  return crypto5.createHmac("sha256", secret).update(`${challengeId}:${mobileE164}:${otpCode}`).digest("hex");
}
function hashIdentifier(value, secret) {
  return crypto5.createHmac("sha256", secret).update(`id:${value}`).digest("hex").slice(0, 32);
}
function timingSafeEqualHex(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto5.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return false;
  }
}
function verifyWebhookSignature(rawBody, headerSig, secret) {
  if (!secret || !headerSig) return false;
  const cleanSig = headerSig.replace(/^sha256=/i, "").trim();
  const expected = crypto5.createHmac("sha256", secret).update(rawBody).digest("hex");
  return timingSafeEqualHex(cleanSig, expected);
}
var customLogSink = null;
function safeOtpLog(level, event, meta) {
  const sanitizedMeta = {};
  if (meta) {
    for (const [k, v] of Object.entries(meta)) {
      if (!ALLOWED_LOG_META_KEYS.has(k)) continue;
      if (typeof v === "string") {
        sanitizedMeta[k] = v.replace(/(?:\+?91[-\s]?)?[6-9]\d{9}/g, "[REDACTED_MOBILE]").slice(0, 120);
      } else {
        sanitizedMeta[k] = v;
      }
    }
  }
  const entry = {
    ts: (/* @__PURE__ */ new Date()).toISOString(),
    level,
    event,
    ...Object.keys(sanitizedMeta).length > 0 ? { meta: sanitizedMeta } : {}
  };
  if (customLogSink) {
    customLogSink(entry);
  } else {
    const line = JSON.stringify(entry);
    if (level === "error") console.error("[taqvion-otp]", line);
    else if (level === "warn") console.warn("[taqvion-otp]", line);
    else console.info("[taqvion-otp]", line);
  }
  return entry;
}
async function fetchWithTimeout(url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
var MSG91Provider = class {
  constructor(opts) {
    this.name = "msg91";
    this.mode = "server_generated";
    this.authKey = normalizeEnv(opts?.authKey ?? process.env.MSG91_AUTH_KEY);
    this.templateId = normalizeEnv(opts?.templateId ?? process.env.MSG91_TEMPLATE_ID);
    this.senderId = normalizeEnv(opts?.senderId ?? process.env.MSG91_SENDER_ID);
    this.timeoutMs = opts?.timeoutMs ?? 1e4;
  }
  isConfigured() {
    return Boolean(this.authKey && this.templateId);
  }
  async sendOtp(params) {
    if (!this.isConfigured() || !params.otpCode) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "failed",
        errorCode: "NOT_CONFIGURED",
        safeMessage: "MSG91 credentials or template ID missing."
      };
    }
    const mobileDigits = `91${params.mobile10}`;
    const otpExpiryMinutes = Math.max(1, Math.round(params.expirySeconds / 60));
    const url = new URL("https://control.msg91.com/api/v5/otp");
    url.searchParams.set("template_id", this.templateId);
    url.searchParams.set("mobile", mobileDigits);
    url.searchParams.set("otp", params.otpCode);
    url.searchParams.set("otp_expiry", String(otpExpiryMinutes));
    url.searchParams.set("otp_length", "6");
    const payload = {};
    if (this.senderId) {
      payload.sender = this.senderId;
    }
    try {
      const res = await fetchWithTimeout(
        url.toString(),
        {
          method: "POST",
          headers: {
            authkey: this.authKey,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        },
        this.timeoutMs
      );
      const data = await res.json().catch(() => ({}));
      const type = String(data.type || "").toLowerCase();
      if (res.ok && type !== "error") {
        const reqId = typeof data.request_id === "string" ? data.request_id : void 0;
        return {
          accepted: true,
          provider: this.name,
          providerRequestId: reqId,
          deliveryStatus: "accepted_by_provider"
        };
      }
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "rejected",
        errorCode: "PROVIDER_REJECTED",
        safeMessage: `MSG91 rejected OTP request (HTTP ${res.status}).`
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "failed",
        errorCode: isAbort ? "PROVIDER_TIMEOUT" : "NETWORK_ERROR",
        safeMessage: isAbort ? "MSG91 request timed out." : "MSG91 network error."
      };
    }
  }
};
var Fast2SMSProvider = class {
  constructor(opts) {
    this.name = "fast2sms";
    this.mode = "server_generated";
    this.apiKey = normalizeEnv(opts?.apiKey ?? process.env.FAST2SMS_API_KEY);
    this.route = normalizeEnv(opts?.route ?? process.env.FAST2SMS_ROUTE) || "otp";
    this.senderId = normalizeEnv(opts?.senderId ?? process.env.FAST2SMS_SENDER_ID);
    this.templateId = normalizeEnv(opts?.templateId ?? process.env.FAST2SMS_TEMPLATE_ID);
    this.timeoutMs = opts?.timeoutMs ?? 1e4;
  }
  isConfigured() {
    if (!this.apiKey) return false;
    if (this.route === "dlt") return Boolean(this.senderId && this.templateId);
    return true;
  }
  async sendOtp(params) {
    if (!this.isConfigured() || !params.otpCode) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "failed",
        errorCode: "NOT_CONFIGURED",
        safeMessage: "Fast2SMS credentials missing."
      };
    }
    const body = this.route === "dlt" ? {
      route: "dlt",
      sender_id: this.senderId,
      message: this.templateId,
      variables_values: params.otpCode,
      numbers: params.mobile10
    } : {
      route: "otp",
      variables_values: params.otpCode,
      numbers: params.mobile10
    };
    try {
      const res = await fetchWithTimeout(
        "https://www.fast2sms.com/dev/bulkV2",
        {
          method: "POST",
          headers: {
            authorization: this.apiKey,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(body)
        },
        this.timeoutMs
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.return === true) {
        const reqId = typeof data.request_id === "string" ? data.request_id : void 0;
        return {
          accepted: true,
          provider: this.name,
          providerRequestId: reqId,
          deliveryStatus: "accepted_by_provider"
        };
      }
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "rejected",
        errorCode: "PROVIDER_REJECTED",
        safeMessage: `Fast2SMS rejected OTP request (HTTP ${res.status}).`
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "failed",
        errorCode: isAbort ? "PROVIDER_TIMEOUT" : "NETWORK_ERROR",
        safeMessage: isAbort ? "Fast2SMS request timed out." : "Fast2SMS network error."
      };
    }
  }
};
var TwilioVerifyProvider = class {
  constructor(opts) {
    this.name = "twilio_verify";
    this.mode = "provider_managed";
    this.accountSid = normalizeEnv(opts?.accountSid ?? process.env.TWILIO_ACCOUNT_SID);
    this.authToken = normalizeEnv(opts?.authToken ?? process.env.TWILIO_AUTH_TOKEN);
    this.serviceSid = normalizeEnv(opts?.serviceSid ?? process.env.TWILIO_VERIFY_SERVICE_SID);
    this.timeoutMs = opts?.timeoutMs ?? 1e4;
  }
  isConfigured() {
    return Boolean(this.accountSid && this.authToken && this.serviceSid);
  }
  getAuthHeader() {
    return `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString("base64")}`;
  }
  async sendOtp(params) {
    if (!this.isConfigured()) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "failed",
        errorCode: "NOT_CONFIGURED",
        safeMessage: "Twilio Verify credentials missing."
      };
    }
    const url = `https://verify.twilio.com/v2/Services/${encodeURIComponent(this.serviceSid)}/Verifications`;
    const form = new URLSearchParams({ To: params.mobileE164, Channel: "sms" });
    try {
      const res = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: {
            Authorization: this.getAuthHeader(),
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: form.toString()
        },
        this.timeoutMs
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && (data.status === "pending" || data.status === "approved")) {
        return {
          accepted: true,
          provider: this.name,
          providerRequestId: typeof data.sid === "string" ? data.sid : void 0,
          deliveryStatus: "accepted_by_provider"
        };
      }
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "rejected",
        errorCode: "PROVIDER_REJECTED",
        safeMessage: `Twilio Verify rejected OTP request (HTTP ${res.status}).`
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "failed",
        errorCode: isAbort ? "PROVIDER_TIMEOUT" : "NETWORK_ERROR",
        safeMessage: isAbort ? "Twilio Verify request timed out." : "Twilio Verify network error."
      };
    }
  }
  async verifyOtp(params) {
    if (!this.isConfigured()) {
      return { verified: false, reason: "unavailable", safeMessage: "Twilio Verify credentials missing." };
    }
    const url = `https://verify.twilio.com/v2/Services/${encodeURIComponent(this.serviceSid)}/VerificationCheck`;
    const form = new URLSearchParams({ To: params.mobileE164, Code: params.otpCode });
    try {
      const res = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: {
            Authorization: this.getAuthHeader(),
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: form.toString()
        },
        this.timeoutMs
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.status === "approved" && data.valid === true) {
        return { verified: true };
      }
      if (res.status === 404) {
        return { verified: false, reason: "expired" };
      }
      if (res.ok && data.status === "pending") {
        return { verified: false, reason: "incorrect" };
      }
      return { verified: false, reason: "provider_error" };
    } catch {
      return { verified: false, reason: "provider_error" };
    }
  }
};
var DevelopmentMockProvider = class {
  constructor(sink) {
    this.name = "mock";
    this.mode = "server_generated";
    this.sink = sink;
  }
  isConfigured() {
    return !isProductionRuntime();
  }
  async sendOtp(params) {
    if (isProductionRuntime()) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "rejected",
        errorCode: "NOT_CONFIGURED",
        safeMessage: "Mock SMS provider is disabled in production."
      };
    }
    if (this.sink && params.otpCode) {
      this.sink({ mobileE164: params.mobileE164, otpCode: params.otpCode });
    }
    return {
      accepted: true,
      provider: this.name,
      providerRequestId: `mock-${crypto5.randomUUID().slice(0, 8)}`,
      deliveryStatus: "accepted_by_provider"
    };
  }
};
var testProviderOverride = null;
function createSmsProvider(config) {
  if (!config.isProduction && testProviderOverride) {
    return testProviderOverride;
  }
  switch (config.providerName) {
    case "msg91":
      return new MSG91Provider({ timeoutMs: config.timeoutMs });
    case "fast2sms":
      return new Fast2SMSProvider({ timeoutMs: config.timeoutMs });
    case "twilio_verify":
      return new TwilioVerifyProvider({ timeoutMs: config.timeoutMs });
    case "mock":
      if (!config.isProduction && config.allowMockInDev) {
        return new DevelopmentMockProvider();
      }
      return null;
    default:
      return null;
  }
}
function pruneOtpState(store, nowMs = Date.now()) {
  const cutoff = nowMs - 24 * 60 * 60 * 1e3;
  store.challenges = store.challenges.filter((c) => {
    const created = Date.parse(c.createdAt) || 0;
    if (created < cutoff) return false;
    return true;
  }).slice(0, MAX_STORED_CHALLENGES);
  for (const map of [store.mobileLimits, store.ipLimits]) {
    for (const [k, bucket] of Object.entries(map)) {
      const recent = (bucket.timestamps || []).filter((ts) => ts >= nowMs - 36e5);
      const locked = bucket.lockedUntil && bucket.lockedUntil > nowMs ? bucket.lockedUntil : void 0;
      if (recent.length === 0 && !locked) {
        delete map[k];
      } else {
        map[k] = { timestamps: recent, ...locked ? { lockedUntil: locked } : {} };
      }
    }
  }
  const today = todayDateKey();
  if (!store.dailyCounter || store.dailyCounter.dateKey !== today) {
    store.dailyCounter = { dateKey: today, count: 0 };
  }
}
function checkAndRecordRateLimit(map, key, windowSeconds, maxRequests, nowMs = Date.now()) {
  const bucket = map[key] || { timestamps: [] };
  if (bucket.lockedUntil && bucket.lockedUntil > nowMs) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.lockedUntil - nowMs) / 1e3))
    };
  }
  const windowStart = nowMs - windowSeconds * 1e3;
  const recent = (bucket.timestamps || []).filter((t) => t >= windowStart);
  if (recent.length >= maxRequests) {
    const oldest = recent[0] ?? nowMs;
    const retry = Math.max(1, Math.ceil((oldest + windowSeconds * 1e3 - nowMs) / 1e3));
    map[key] = { timestamps: recent };
    return { allowed: false, retryAfterSeconds: retry };
  }
  recent.push(nowMs);
  map[key] = { timestamps: recent };
  return { allowed: true };
}

// server/whatsappOtp.ts
import crypto6 from "node:crypto";
var WHATSAPP_OTP_MESSAGES = {
  unavailable: "WhatsApp verification service is currently unavailable. Please contact the hospital.",
  invalidMobile: "Please enter a valid 10-digit Indian mobile number.",
  sent: "Your verification code has been sent to your registered WhatsApp number.",
  incorrect: "The OTP entered is incorrect.",
  expired: "Your OTP has expired. Please request a new OTP.",
  tooManyAttempts: "Too many attempts. Please try again later.",
  verified: "Verification successful. Opening your Patient Portal."
};
function normalizeEnv2(raw) {
  if (typeof raw !== "string") return "";
  let v = raw.trim();
  if (v.length >= 2 && (v.startsWith('"') && v.endsWith('"') || v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1).trim();
  }
  return v;
}
function clampInt2(raw, fallback, min, max) {
  const cleaned = normalizeEnv2(raw);
  if (!cleaned) return fallback;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}
async function fetchWithTimeout2(url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
function loadWhatsAppOtpConfig(hospitalOverride) {
  const isProd = isProductionRuntime();
  const rawProvider = normalizeEnv2(process.env.WHATSAPP_OTP_PROVIDER).toLowerCase();
  let providerName = "none";
  const hasMetaCreds = Boolean(
    (hospitalOverride?.accessToken || normalizeEnv2(process.env.WHATSAPP_ACCESS_TOKEN)) && (hospitalOverride?.phoneNumberId || normalizeEnv2(process.env.WHATSAPP_PHONE_NUMBER_ID))
  );
  const hasMsg91WaCreds = Boolean(
    normalizeEnv2(process.env.MSG91_AUTH_KEY) && normalizeEnv2(process.env.MSG91_WHATSAPP_INTEGRATED_NUMBER) && normalizeEnv2(process.env.MSG91_WHATSAPP_OTP_TEMPLATE)
  );
  if (rawProvider === "meta" || rawProvider === "meta_cloud") {
    providerName = "meta";
  } else if (rawProvider === "msg91" || rawProvider === "msg91_whatsapp") {
    providerName = "msg91_whatsapp";
  } else if (rawProvider === "mock") {
    providerName = "mock";
  } else if (!rawProvider) {
    if (hasMetaCreds) {
      providerName = "meta";
    } else if (hasMsg91WaCreds) {
      providerName = "msg91_whatsapp";
    }
  }
  const allowMockInDev = !isProd && providerName === "mock";
  if (isProd && providerName === "mock") {
    providerName = "none";
  }
  return {
    providerName,
    expirySeconds: clampInt2(process.env.OTP_EXPIRY_SECONDS, 300, 60, 300),
    resendCooldownSeconds: clampInt2(process.env.OTP_RESEND_COOLDOWN_SECONDS, 60, 30, 300),
    maxAttempts: clampInt2(process.env.OTP_MAX_ATTEMPTS, 5, 1, 10),
    lockoutSeconds: clampInt2(process.env.OTP_LOCKOUT_MINUTES, 15, 1, 120) * 60,
    dailyLimit: clampInt2(process.env.OTP_DAILY_LIMIT || process.env.OTP_DAILY_SMS_LIMIT, 250, 1, 1e5),
    perMobileWindowSeconds: 15 * 60,
    perMobileWindowMax: clampInt2(process.env.OTP_PER_MOBILE_LIMIT, 5, 1, 20),
    perIpWindowSeconds: 15 * 60,
    perIpWindowMax: clampInt2(process.env.OTP_PER_IP_LIMIT, 12, 1, 100),
    appSecret: normalizeEnv2(hospitalOverride?.appSecret || process.env.WHATSAPP_APP_SECRET),
    isProduction: isProd,
    allowMockInDev,
    timeoutMs: 1e4
  };
}
var MetaCloudAPIProvider = class {
  constructor(opts) {
    this.name = "meta";
    this.accessToken = normalizeEnv2(opts?.accessToken ?? process.env.WHATSAPP_ACCESS_TOKEN);
    this.phoneNumberId = normalizeEnv2(opts?.phoneNumberId ?? process.env.WHATSAPP_PHONE_NUMBER_ID);
    this.apiVersion = normalizeEnv2(opts?.apiVersion ?? process.env.WHATSAPP_API_VERSION) || "v21.0";
    this.templateName = normalizeEnv2(opts?.templateName ?? process.env.WHATSAPP_OTP_TEMPLATE_NAME) || "taqvion_patient_otp";
    this.languageCode = normalizeEnv2(opts?.languageCode ?? process.env.WHATSAPP_OTP_TEMPLATE_LANG) || "en";
    this.includeUrlCopyButton = opts?.includeUrlCopyButton ?? normalizeEnv2(process.env.WHATSAPP_OTP_TEMPLATE_HAS_BUTTON).toLowerCase() === "true";
    this.timeoutMs = opts?.timeoutMs ?? 1e4;
  }
  isConfigured() {
    return Boolean(this.accessToken && this.phoneNumberId && this.templateName);
  }
  async sendOtp(params) {
    if (!this.isConfigured()) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "rejected",
        errorCode: "NOT_CONFIGURED",
        safeMessage: "Meta WhatsApp Business Cloud API credentials missing."
      };
    }
    const components = [
      {
        type: "body",
        parameters: [{ type: "text", text: params.otpCode }]
      }
    ];
    if (this.includeUrlCopyButton) {
      components.push({
        type: "button",
        sub_type: "url",
        index: "0",
        parameters: [{ type: "text", text: params.otpCode }]
      });
    }
    const url = `https://graph.facebook.com/${encodeURIComponent(this.apiVersion)}/${encodeURIComponent(this.phoneNumberId)}/messages`;
    try {
      const res = await fetchWithTimeout2(
        url,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: params.mobileDigits.replace(/\D/g, ""),
            type: "template",
            template: {
              name: this.templateName,
              language: { code: this.languageCode },
              components
            }
          })
        },
        this.timeoutMs
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.messages?.[0]?.id) {
        return {
          accepted: false,
          provider: this.name,
          deliveryStatus: "rejected",
          errorCode: "PROVIDER_REJECTED",
          safeMessage: "Meta WhatsApp API rejected the OTP template request."
        };
      }
      return {
        accepted: true,
        provider: this.name,
        providerRequestId: json.messages[0].id,
        deliveryStatus: json.messages[0].message_status === "sent" ? "sent" : "accepted_by_provider"
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "failed",
        errorCode: isAbort ? "PROVIDER_TIMEOUT" : "NETWORK_ERROR",
        safeMessage: isAbort ? "Meta WhatsApp request timed out." : "Meta WhatsApp network error."
      };
    }
  }
};
var MSG91WhatsAppProvider = class {
  constructor(opts) {
    this.name = "msg91_whatsapp";
    this.authKey = normalizeEnv2(opts?.authKey ?? process.env.MSG91_AUTH_KEY);
    this.integratedNumber = normalizeEnv2(
      opts?.integratedNumber ?? process.env.MSG91_WHATSAPP_INTEGRATED_NUMBER
    ).replace(/\D/g, "");
    this.templateName = normalizeEnv2(opts?.templateName ?? process.env.MSG91_WHATSAPP_OTP_TEMPLATE);
    this.namespace = normalizeEnv2(opts?.namespace ?? process.env.MSG91_WHATSAPP_NAMESPACE);
    this.timeoutMs = opts?.timeoutMs ?? 1e4;
  }
  isConfigured() {
    return Boolean(this.authKey && this.integratedNumber && this.templateName);
  }
  async sendOtp(params) {
    if (!this.isConfigured()) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "rejected",
        errorCode: "NOT_CONFIGURED",
        safeMessage: "MSG91 WhatsApp credentials missing."
      };
    }
    const url = "https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/";
    const payload = {
      integrated_number: this.integratedNumber,
      content_type: "template",
      payload: {
        messaging_product: "whatsapp",
        type: "template",
        template: {
          name: this.templateName,
          language: { code: "en", policy: "deterministic" },
          ...this.namespace ? { namespace: this.namespace } : {},
          to_and_components: [
            {
              to: [params.mobileDigits.replace(/\D/g, "")],
              components: {
                body_1: { type: "text", value: params.otpCode },
                button_1: { subtype: "url", type: "text", value: params.otpCode }
              }
            }
          ]
        }
      }
    };
    try {
      const res = await fetchWithTimeout2(
        url,
        {
          method: "POST",
          headers: {
            authkey: this.authKey,
            "Content-Type": "application/json",
            Accept: "application/json"
          },
          body: JSON.stringify(payload)
        },
        this.timeoutMs
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.hasError || json.status === "fail") {
        return {
          accepted: false,
          provider: this.name,
          deliveryStatus: "rejected",
          errorCode: "PROVIDER_REJECTED",
          safeMessage: "MSG91 WhatsApp API rejected the OTP request."
        };
      }
      return {
        accepted: true,
        provider: this.name,
        providerRequestId: json.data?.request_id || json.request_id || `msg91wa-${crypto6.randomUUID().slice(0, 8)}`,
        deliveryStatus: "accepted_by_provider"
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "failed",
        errorCode: isAbort ? "PROVIDER_TIMEOUT" : "NETWORK_ERROR",
        safeMessage: isAbort ? "MSG91 WhatsApp request timed out." : "MSG91 WhatsApp network error."
      };
    }
  }
};
var DevelopmentMockWhatsAppProvider = class {
  constructor(sink) {
    this.name = "mock";
    this.sink = sink;
  }
  isConfigured() {
    return !isProductionRuntime();
  }
  async sendOtp(params) {
    if (isProductionRuntime()) {
      return {
        accepted: false,
        provider: this.name,
        deliveryStatus: "rejected",
        errorCode: "NOT_CONFIGURED",
        safeMessage: "Mock WhatsApp provider is disabled in production."
      };
    }
    const requestId = `wamock-${crypto6.randomUUID().slice(0, 8)}`;
    if (this.sink) {
      this.sink({ mobileE164: params.mobileE164, otpCode: params.otpCode, requestId });
    }
    return {
      accepted: true,
      provider: this.name,
      providerRequestId: requestId,
      deliveryStatus: "accepted_by_provider"
    };
  }
};
var testWhatsAppProviderOverride = null;
function createWhatsAppOtpProvider(config, hospitalOverride) {
  if (!config.isProduction && testWhatsAppProviderOverride) {
    return testWhatsAppProviderOverride;
  }
  if (config.providerName === "meta") {
    return new MetaCloudAPIProvider({
      accessToken: hospitalOverride?.accessToken,
      phoneNumberId: hospitalOverride?.phoneNumberId,
      apiVersion: hospitalOverride?.apiVersion,
      templateName: hospitalOverride?.otpTemplateName,
      timeoutMs: config.timeoutMs
    });
  }
  if (config.providerName === "msg91_whatsapp") {
    return new MSG91WhatsAppProvider({ timeoutMs: config.timeoutMs });
  }
  if (config.providerName === "mock" && config.allowMockInDev && !config.isProduction) {
    return new DevelopmentMockWhatsAppProvider();
  }
  return null;
}
function verifyMetaWebhookSignature(rawBody, headerSignature, appSecret) {
  if (!headerSignature || !appSecret) return false;
  const cleaned = headerSignature.trim().toLowerCase();
  const expected = `sha256=${crypto6.createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex")}`;
  const a = Buffer.from(cleaned, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto6.timingSafeEqual(a, b);
}
function mapWhatsAppDeliveryToOtpStatus(raw) {
  const s = raw.trim().toLowerCase();
  if (s === "delivered" || s === "read") return "delivered";
  if (s === "sent") return "accepted_by_provider";
  if (s === "failed" || s === "rejected") return "failed";
  return null;
}

// server/videoProviders.ts
import crypto7 from "node:crypto";

// src/utils/googleMeetValidation.ts
var GOOGLE_MEET_CODE_PATH_RE = /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/i;
function validateGoogleMeetUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return { valid: false, reason: "Google Meet URL is required." };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: "Google Meet URL is required." };
  }
  if (/[\u0000-\u001F\u007F\s]/.test(trimmed)) {
    return { valid: false, reason: "Google Meet URL contains invalid characters or spaces." };
  }
  if (!/^https:\/\//i.test(trimmed)) {
    return { valid: false, reason: "Only HTTPS Google Meet URLs (https://meet.google.com/...) are allowed." };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: "Enter a valid HTTPS Google Meet URL (e.g., https://meet.google.com/abc-defg-hij)." };
  }
  if (parsed.protocol !== "https:") {
    return { valid: false, reason: "Only HTTPS Google Meet URLs are allowed." };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: "Embedded credentials are not allowed in meeting URLs." };
  }
  if (parsed.port) {
    return { valid: false, reason: "Custom ports are not allowed in Google Meet URLs." };
  }
  if (parsed.hostname.toLowerCase() !== "meet.google.com") {
    return {
      valid: false,
      reason: "Only official Google Meet links on meet.google.com are allowed (no external redirects or lookalike domains)."
    };
  }
  if (parsed.search || parsed.hash) {
    return {
      valid: false,
      reason: "Remove query parameters or fragments from the Google Meet URL. Use only https://meet.google.com/xxx-xxxx-xxx."
    };
  }
  const match = parsed.pathname.match(GOOGLE_MEET_CODE_PATH_RE);
  if (!match) {
    return {
      valid: false,
      reason: "Invalid Google Meet room code. Expected format: https://meet.google.com/abc-defg-hij"
    };
  }
  const meetingCode = match[1].toLowerCase();
  const normalizedUrl = `https://meet.google.com/${meetingCode}`;
  return {
    valid: true,
    normalizedUrl,
    meetingCode,
    maskedUrl: maskMeetingUrl(normalizedUrl)
  };
}
function maskMeetingUrl(url) {
  if (!url) return "";
  const trimmed = String(url).trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const match = parsed.pathname.match(GOOGLE_MEET_CODE_PATH_RE);
    if (parsed.hostname.toLowerCase() === "meet.google.com" && match) {
      const code = match[1].toLowerCase();
      return `https://meet.google.com/${code.slice(0, 3)}-\u2022\u2022\u2022\u2022-${code.slice(-3)}`;
    }
    const seg = parsed.pathname.replace(/^\/+/, "");
    if (seg.length <= 6) return `${parsed.origin}/\u2022\u2022\u2022\u2022`;
    return `${parsed.origin}/${seg.slice(0, 3)}\u2022\u2022\u2022\u2022${seg.slice(-3)}`;
  } catch {
    return "\u2022\u2022\u2022\u2022";
  }
}

// server/videoProviders.ts
var DEFAULT_ALLOWED_MANUAL_HOSTS = [
  "meet.google.com",
  "meet.jit.si",
  "8x8.vc",
  "zoom.us",
  "daily.co"
];
function getEncryptionKey(serverSecret) {
  return crypto7.createHash("sha256").update(`taqvion-meeting-enc:${serverSecret}`).digest();
}
function encryptMeetingUrl(url, serverSecret) {
  const iv = crypto7.randomBytes(12);
  const key = getEncryptionKey(serverSecret);
  const cipher = crypto7.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(url, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${authTag.toString("base64url")}.${encrypted.toString("base64url")}`;
}
function decryptMeetingUrl(cipherText, serverSecret) {
  try {
    const parts = cipherText.split(".");
    if (parts.length !== 3) return null;
    const [ivB64, tagB64, dataB64] = parts;
    const key = getEncryptionKey(serverSecret);
    const decipher = crypto7.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final()
    ]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}
function generateOpaqueConsultToken() {
  return crypto7.randomBytes(24).toString("base64url");
}
function hashMeetingUrlForUniqueness(normalizedUrl, serverSecret) {
  return crypto7.createHmac("sha256", `taqvion-url-uniq:${serverSecret}`).update(normalizedUrl.trim().toLowerCase(), "utf8").digest("hex");
}
function normalizeJitsiBaseUrl(raw) {
  const value = (raw || process.env.JITSI_BASE_URL || "https://meet.jit.si").trim().replace(/\/+$/, "");
  try {
    const u = new URL(value);
    if (u.protocol !== "https:") return "https://meet.jit.si";
    return u.origin + u.pathname.replace(/\/+$/, "");
  } catch {
    return "https://meet.jit.si";
  }
}
function isAllowedManualMeetingUrl(rawUrl, customJitsiBaseUrl) {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: "Meeting URL is required." };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: "Enter a valid HTTPS video meeting URL." };
  }
  if (parsed.protocol !== "https:") {
    return { valid: false, reason: "Only HTTPS video meeting links are allowed." };
  }
  const host = parsed.hostname.toLowerCase();
  const allowedHosts = [...DEFAULT_ALLOWED_MANUAL_HOSTS];
  const jitsiHost = (() => {
    try {
      return new URL(normalizeJitsiBaseUrl(customJitsiBaseUrl)).hostname.toLowerCase();
    } catch {
      return "";
    }
  })();
  if (jitsiHost && !allowedHosts.includes(jitsiHost)) {
    allowedHosts.push(jitsiHost);
  }
  const extraHosts = (process.env.ALLOWED_MEETING_DOMAINS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  allowedHosts.push(...extraHosts);
  const isAllowed = allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  if (!isAllowed) {
    return {
      valid: false,
      reason: "Use a verified provider link (Google Meet, Jitsi Meet, Zoom, or Daily)."
    };
  }
  return { valid: true, normalizedUrl: parsed.toString() };
}
function createJitsiMeeting(ctx, baseUrl) {
  const origin = normalizeJitsiBaseUrl(baseUrl);
  const rawAppt = (ctx.appointmentId || ctx.teleconsultId || "VISIT").toUpperCase();
  const cleanAppt = rawAppt.replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20) || "VISIT";
  const secureRandom = crypto7.randomBytes(8).toString("hex").toUpperCase();
  const opaqueRoomId = `HMS-TELE-${cleanAppt}-${secureRandom}`;
  const roomUrl = `${origin}/${opaqueRoomId}#config.prejoinPageEnabled=true&config.startWithAudioMuted=false&config.startWithVideoMuted=false&config.disableDeepLinking=true&config.localRecording.disable=true&config.fileRecordingsEnabled=false&config.liveStreamingEnabled=false`;
  return {
    ok: true,
    provider: "jitsi",
    meetingId: opaqueRoomId,
    meetingUrl: roomUrl,
    status: "created"
  };
}
async function createGoogleMeetEvent(ctx, creds) {
  let accessToken = (creds.liveAccessToken || "").trim();
  const calendarId = (creds.calendarId || "primary").trim() || "primary";
  if (!accessToken) {
    if (!creds.clientId || !creds.clientSecret || !creds.refreshToken) {
      return {
        ok: false,
        provider: "google_meet",
        status: "not_configured",
        errorCode: "GOOGLE_NOT_CONNECTED",
        errorMessage: "Google Calendar & Meet is not connected for this hospital. Configure Google OAuth credentials in Admin \u2192 Branding & Integrations, switch to Jitsi Meet, or assign a verified manual link."
      };
    }
    try {
      const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
          refresh_token: creds.refreshToken,
          grant_type: "refresh_token"
        })
      });
      const tokenJson = await tokenResp.json().catch(() => ({}));
      if (!tokenResp.ok || !tokenJson.access_token) {
        return {
          ok: false,
          provider: "google_meet",
          status: "failed",
          errorCode: "GOOGLE_AUTH_FAILED",
          errorMessage: tokenJson.error_description || "Failed to exchange Google OAuth refresh token."
        };
      }
      accessToken = tokenJson.access_token;
    } catch (err) {
      return {
        ok: false,
        provider: "google_meet",
        status: "failed",
        errorCode: "GOOGLE_AUTH_ERROR",
        errorMessage: err instanceof Error ? err.message : "Network error reaching Google OAuth."
      };
    }
  }
  const startMs = new Date(ctx.startIso).getTime();
  const validStart = Number.isNaN(startMs) ? /* @__PURE__ */ new Date() : new Date(startMs);
  const validEnd = new Date(validStart.getTime() + Math.max(5, Math.min(180, ctx.durationMinutes || 20)) * 6e4);
  const requestId = `hms-${ctx.teleconsultId || crypto7.randomUUID()}-${Date.now()}`;
  try {
    const gResp = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?conferenceDataVersion=1`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          summary: ctx.summary,
          description: ctx.description,
          start: { dateTime: validStart.toISOString(), timeZone: ctx.timezone || "Asia/Kolkata" },
          end: { dateTime: validEnd.toISOString(), timeZone: ctx.timezone || "Asia/Kolkata" },
          attendees: (ctx.attendeeEmails || []).filter((e) => e.includes("@")).map((email) => ({ email })),
          conferenceData: {
            createRequest: {
              requestId,
              conferenceSolutionKey: { type: "hangoutsMeet" }
            }
          }
        })
      }
    );
    const eventJson = await gResp.json().catch(() => ({}));
    if (!gResp.ok) {
      return {
        ok: false,
        provider: "google_meet",
        status: "failed",
        errorCode: "GOOGLE_API_ERROR",
        errorMessage: eventJson?.error?.message || `Google Calendar API error (HTTP ${gResp.status})`
      };
    }
    const meetingUrl = eventJson.hangoutLink || eventJson.conferenceData?.entryPoints?.find((ep) => ep.entryPointType === "video")?.uri;
    if (!meetingUrl) {
      return {
        ok: false,
        provider: "google_meet",
        status: "failed",
        errorCode: "GOOGLE_MEET_MISSING",
        errorMessage: "Google Calendar event was created, but no Meet link was returned."
      };
    }
    return {
      ok: true,
      provider: "google_meet",
      meetingUrl,
      meetingId: eventJson.conferenceData?.conferenceId,
      calendarEventId: eventJson.id,
      status: "created"
    };
  } catch (err) {
    return {
      ok: false,
      provider: "google_meet",
      status: "failed",
      errorCode: "GOOGLE_API_ERROR",
      errorMessage: err instanceof Error ? err.message : "Network error calling Google Calendar API."
    };
  }
}
async function cancelGoogleMeetEvent(calendarEventId, creds) {
  if (!calendarEventId || !creds.clientId || !creds.clientSecret || !creds.refreshToken) {
    return { ok: false, error: "Google Calendar credentials or event ID missing." };
  }
  const calendarId = (creds.calendarId || "primary").trim() || "primary";
  try {
    const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: "refresh_token"
      })
    });
    const tokenJson = await tokenResp.json().catch(() => ({}));
    if (!tokenResp.ok || !tokenJson.access_token) {
      return { ok: false, error: "Failed to refresh Google OAuth token." };
    }
    const delResp = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(calendarEventId)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${tokenJson.access_token}` }
      }
    );
    if (!delResp.ok && delResp.status !== 404 && delResp.status !== 410) {
      return { ok: false, error: `Google Calendar cancel failed (HTTP ${delResp.status}).` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error cancelling event." };
  }
}

// src/api/storage.ts
var MemoryStorageAdapter = class {
  constructor() {
    this.map = /* @__PURE__ */ new Map();
  }
  getItem(key) {
    return this.map.get(key) ?? null;
  }
  setItem(key, value) {
    this.map.set(key, value);
  }
  removeItem(key) {
    this.map.delete(key);
  }
};
var memoryFallback = new MemoryStorageAdapter();
var activeAdapter = typeof window !== "undefined" && typeof window.localStorage !== "undefined" ? window.localStorage : memoryFallback;

// src/utils/validation.ts
function maskIdProof(raw) {
  const clean = raw.trim();
  if (!clean) return "";
  if (clean.length <= 4) return "XXXX";
  return `${"X".repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}
function calculateBmi(weightKg, heightCm) {
  if (weightKg <= 0 || heightCm <= 0) return 0;
  const hMeters = heightCm / 100;
  return Number((weightKg / (hMeters * hMeters)).toFixed(1));
}

// src/api/seedOpd.ts
var SEED_TS = "2026-04-01T09:00:00.000Z";
function base(id, tenantId, createdBy = "system") {
  return {
    id,
    tenantId,
    createdAt: SEED_TS,
    createdBy,
    updatedAt: SEED_TS,
    updatedBy: createdBy,
    version: 1,
    deletedAt: null
  };
}
function buildStep2SeedData(patients, services, priceVersions) {
  const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const twoDaysAgo = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
  const patientIdentifiers = [];
  const consents = [];
  patients.forEach((p, idx) => {
    p.idProofType = idx % 2 === 0 ? "aadhaar" : "pan";
    p.idProofNumberMasked = idx % 2 === 0 ? maskIdProof(`42108899${String(1e3 + idx)}`) : maskIdProof(`ABCDE${String(1e3 + idx)}F`);
    p.emergencyContactName = `Family of ${p.fullName.split(" ")[0]}`;
    p.emergencyContactMobile = `98980${String(1e4 + idx).slice(-5)}`;
    p.addressLine1 = `${12 + idx}, MG Road`;
    p.state = p.tenantId === "ten-arogya" ? "Gujarat" : "Maharashtra";
    p.mergedIntoPatientId = null;
    patientIdentifiers.push({
      ...base(`pid-${p.id}-uhid`, p.tenantId),
      patientId: p.id,
      identifierType: "uhid",
      valueMasked: p.uhid
    });
    ["treatment", "data_sharing", "communication"].forEach((ctype) => {
      consents.push({
        ...base(`con-${p.id}-${ctype}`, p.tenantId),
        patientId: p.id,
        consentType: ctype,
        consentVersion: "v1.0",
        language: p.tenantId === "ten-arogya" ? "gu" : "en",
        status: "active",
        grantedAt: SEED_TS,
        revokedAt: null,
        capturedBy: p.tenantId === "ten-arogya" ? "Priya Solanki" : "Dr. Arvind Kulkarni"
      });
    });
  });
  const doctorSchedules = [
    {
      ...base("sch-ahm-doc1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      roomNumber: "OPD-101",
      workingDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
      sessions: [
        { label: "Morning OPD", startTime: "09:00", endTime: "13:00" },
        { label: "Evening OPD", startTime: "16:30", endTime: "19:30" }
      ],
      slotLengthMinutes: 15,
      overbookLimit: 1,
      followUpFreeDays: 7,
      consultationServiceId: "srv-ten-arogya-1",
      isActive: true
    },
    {
      ...base("sch-ahm-doc2", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      doctorId: "usr-arogya-doc2",
      doctorName: "Dr. Rohan Mehta",
      departmentName: "Paediatrics",
      roomNumber: "OPD-102",
      workingDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
      sessions: [{ label: "Morning OPD", startTime: "09:30", endTime: "13:30" }],
      slotLengthMinutes: 15,
      overbookLimit: 0,
      followUpFreeDays: 5,
      consultationServiceId: "srv-ten-arogya-4",
      isActive: true
    },
    {
      ...base("sch-ahm-doc3", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      doctorId: "usr-arogya-doc3",
      doctorName: "Dr. Siddharth Nair",
      departmentName: "Cardiology",
      roomNumber: "OPD-201",
      workingDays: ["Mon", "Tue", "Wed", "Thu", "Fri"],
      sessions: [{ label: "Cardiology Clinic", startTime: "10:00", endTime: "14:00" }],
      slotLengthMinutes: 20,
      overbookLimit: 1,
      followUpFreeDays: 7,
      consultationServiceId: "srv-ten-arogya-3",
      isActive: true
    },
    {
      ...base("sch-ahm-doc4", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      doctorId: "usr-arogya-doc4",
      doctorName: "Dr. Vikramjeet Gill",
      departmentName: "Orthopaedics",
      roomNumber: "OPD-204",
      workingDays: ["Mon", "Wed", "Fri", "Sat"],
      sessions: [{ label: "Ortho OPD", startTime: "10:00", endTime: "13:30" }],
      slotLengthMinutes: 15,
      overbookLimit: 1,
      followUpFreeDays: 7,
      consultationServiceId: "srv-ten-arogya-5",
      isActive: true
    },
    {
      ...base("sch-srt-doc5", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-srt",
      doctorId: "usr-arogya-doc5",
      doctorName: "Dr. Nidhi Desai",
      departmentName: "Obstetrics & Gynaecology",
      roomNumber: "SRT-OPD-1",
      workingDays: ["Mon", "Tue", "Thu", "Fri", "Sat"],
      sessions: [{ label: "OBG Clinic", startTime: "09:30", endTime: "13:30" }],
      slotLengthMinutes: 15,
      overbookLimit: 1,
      followUpFreeDays: 7,
      consultationServiceId: "srv-ten-arogya-6",
      isActive: true
    },
    {
      ...base("sch-pun-doc1", "ten-surya"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      doctorId: "usr-surya-owner",
      doctorName: "Dr. Arvind Kulkarni",
      departmentName: "Interventional Cardiology",
      roomNumber: "CCU-OPD-1",
      workingDays: ["Mon", "Tue", "Wed", "Thu", "Fri"],
      sessions: [{ label: "Heart Clinic", startTime: "09:00", endTime: "13:00" }],
      slotLengthMinutes: 20,
      overbookLimit: 1,
      followUpFreeDays: 7,
      consultationServiceId: "srv-ten-surya-1",
      isActive: true
    },
    {
      ...base("sch-pun-doc2", "ten-surya"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      doctorId: "usr-surya-doc2",
      doctorName: "Dr. Sameer Joshi",
      departmentName: "Emergency & Trauma",
      roomNumber: "ER-OPD-1",
      workingDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
      sessions: [{ label: "Trauma Follow-up", startTime: "09:00", endTime: "17:00" }],
      slotLengthMinutes: 15,
      overbookLimit: 2,
      followUpFreeDays: 7,
      consultationServiceId: "srv-ten-surya-2",
      isActive: true
    }
  ];
  const doctorLeaves = [
    {
      ...base("lv-1", "ten-arogya"),
      branchId: "br-ahm",
      doctorId: "usr-arogya-doc2",
      doctorName: "Dr. Rohan Mehta",
      date: "2026-12-25",
      kind: "holiday",
      reason: "Christmas Public Holiday"
    }
  ];
  const ahmPats = patients.filter((p) => p.tenantId === "ten-arogya" && p.branchId === "br-ahm");
  const punPats = patients.filter((p) => p.tenantId === "ten-surya");
  const gmSrv = services.find((s) => s.id === "srv-ten-arogya-1");
  const gmCashPv = priceVersions.find((p) => p.serviceId === gmSrv.id && p.priceList === "cash");
  const cardSrv = services.find((s) => s.id === "srv-ten-arogya-3");
  const cardCashPv = priceVersions.find((p) => p.serviceId === cardSrv.id && p.priceList === "cash");
  const appointments = [
    // Completed 2 days ago for Aarav Vyas so follow-up free window can be tested immediately
    {
      ...base("apt-ahm-hist-1", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: ahmPats[0].id,
      patientName: ahmPats[0].fullName,
      patientUhid: ahmPats[0].uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      appointmentDate: twoDaysAgo,
      slotTime: "09:30",
      source: "reception",
      visitType: "new",
      status: "completed",
      chiefComplaint: "Fever & dry cough",
      bookedAt: `${twoDaysAgo}T08:45:00.000Z`,
      arrivedAt: `${twoDaysAgo}T09:15:00.000Z`,
      triagedAt: `${twoDaysAgo}T09:22:00.000Z`,
      consultStartedAt: `${twoDaysAgo}T09:32:00.000Z`,
      completedAt: `${twoDaysAgo}T09:48:00.000Z`,
      chargeId: "chg-seed-1"
    },
    {
      ...base("apt-ahm-1", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: ahmPats[1].id,
      patientName: ahmPats[1].fullName,
      patientUhid: ahmPats[1].uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      appointmentDate: today,
      slotTime: "09:00",
      source: "reception",
      visitType: "new",
      status: "in_consultation",
      chiefComplaint: "Persistent migraine & dizziness",
      bookedAt: `${today}T08:10:00.000Z`,
      arrivedAt: `${today}T08:50:00.000Z`,
      triagedAt: `${today}T08:56:00.000Z`,
      consultStartedAt: `${today}T09:04:00.000Z`,
      chargeId: "chg-seed-2"
    },
    {
      ...base("apt-ahm-2", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: ahmPats[2].id,
      patientName: ahmPats[2].fullName,
      patientUhid: ahmPats[2].uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      appointmentDate: today,
      slotTime: "09:15",
      source: "walk_in",
      visitType: "emergency",
      status: "triaged",
      chiefComplaint: "Acute chest tightness",
      bookedAt: `${today}T08:40:00.000Z`,
      arrivedAt: `${today}T08:42:00.000Z`,
      triagedAt: `${today}T08:48:00.000Z`,
      chargeId: "chg-seed-3"
    },
    {
      ...base("apt-ahm-3", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: ahmPats[3].id,
      patientName: ahmPats[3].fullName,
      patientUhid: ahmPats[3].uhid,
      doctorId: "usr-arogya-doc3",
      doctorName: "Dr. Siddharth Nair",
      departmentName: "Cardiology",
      appointmentDate: today,
      slotTime: "10:00",
      source: "phone",
      visitType: "new",
      status: "arrived",
      chiefComplaint: "Annual cardiac check & BP review",
      bookedAt: `${today}T08:00:00.000Z`,
      arrivedAt: `${today}T09:40:00.000Z`,
      chargeId: "chg-seed-4"
    },
    {
      ...base("apt-ahm-4", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: ahmPats[4].id,
      patientName: ahmPats[4].fullName,
      patientUhid: ahmPats[4].uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      appointmentDate: today,
      slotTime: "09:45",
      source: "portal",
      visitType: "new",
      status: "booked",
      chiefComplaint: "Seasonal viral fever",
      bookedAt: `${today}T07:30:00.000Z`
    },
    {
      ...base("apt-ahm-5", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: ahmPats[5].id,
      patientName: ahmPats[5].fullName,
      patientUhid: ahmPats[5].uhid,
      doctorId: "usr-arogya-doc2",
      doctorName: "Dr. Rohan Mehta",
      departmentName: "Paediatrics",
      appointmentDate: today,
      slotTime: "09:30",
      source: "phone",
      visitType: "new",
      status: "no_show",
      chiefComplaint: "Immunisation review",
      bookedAt: `${twoDaysAgo}T11:00:00.000Z`
    },
    {
      ...base("apt-pun-1", "ten-surya", "usr-surya-owner"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      patientId: punPats[0].id,
      patientName: punPats[0].fullName,
      patientUhid: punPats[0].uhid,
      doctorId: "usr-surya-owner",
      doctorName: "Dr. Arvind Kulkarni",
      departmentName: "Interventional Cardiology",
      appointmentDate: today,
      slotTime: "09:00",
      source: "reception",
      visitType: "follow_up",
      status: "triaged",
      chiefComplaint: "Post-angioplasty echo review",
      bookedAt: `${today}T08:15:00.000Z`,
      arrivedAt: `${today}T08:45:00.000Z`,
      triagedAt: `${today}T08:52:00.000Z`,
      chargeId: "chg-seed-5"
    }
  ];
  const queueTokens = [
    {
      ...base("tok-ahm-1", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      appointmentId: "apt-ahm-1",
      patientId: ahmPats[1].id,
      patientName: ahmPats[1].fullName,
      patientUhid: ahmPats[1].uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      roomNumber: "OPD-101",
      tokenNumber: "GM-01",
      priority: "routine",
      priorityRank: 4,
      queueDate: today,
      status: "in_consultation",
      issuedAt: `${today}T08:50:00.000Z`
    },
    {
      ...base("tok-ahm-2", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      appointmentId: "apt-ahm-2",
      patientId: ahmPats[2].id,
      patientName: ahmPats[2].fullName,
      patientUhid: ahmPats[2].uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      roomNumber: "OPD-101",
      tokenNumber: "E-01",
      priority: "emergency",
      priorityRank: 1,
      queueDate: today,
      status: "triaged",
      issuedAt: `${today}T08:42:00.000Z`
    },
    {
      ...base("tok-ahm-3", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      appointmentId: "apt-ahm-3",
      patientId: ahmPats[3].id,
      patientName: ahmPats[3].fullName,
      patientUhid: ahmPats[3].uhid,
      doctorId: "usr-arogya-doc3",
      doctorName: "Dr. Siddharth Nair",
      roomNumber: "OPD-201",
      tokenNumber: "CARD-01",
      priority: "routine",
      priorityRank: 4,
      queueDate: today,
      status: "arrived",
      issuedAt: `${today}T09:40:00.000Z`
    },
    {
      ...base("tok-pun-1", "ten-surya", "usr-surya-owner"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      appointmentId: "apt-pun-1",
      patientId: punPats[0].id,
      patientName: punPats[0].fullName,
      patientUhid: punPats[0].uhid,
      doctorId: "usr-surya-owner",
      doctorName: "Dr. Arvind Kulkarni",
      roomNumber: "CCU-OPD-1",
      tokenNumber: "IC-01",
      priority: "follow_up",
      priorityRank: 3,
      queueDate: today,
      status: "triaged",
      issuedAt: `${today}T08:45:00.000Z`
    }
  ];
  const vitals = [
    {
      ...base("vit-1", "ten-arogya", "usr-arogya-nurse"),
      branchId: "br-ahm",
      patientId: ahmPats[1].id,
      appointmentId: "apt-ahm-1",
      recordedAt: `${today}T08:56:00.000Z`,
      recordedByName: "Sister Lincy Thomas",
      bpSystolic: 124,
      bpDiastolic: 82,
      pulseBpm: 78,
      temperatureF: 98.4,
      spo2Percent: 99,
      weightKg: 58,
      heightCm: 162,
      bmi: calculateBmi(58, 162),
      painScore: 4,
      triageNotes: "Mild headache; photophobia reported."
    },
    {
      ...base("vit-2", "ten-arogya", "usr-arogya-nurse"),
      branchId: "br-ahm",
      patientId: ahmPats[2].id,
      appointmentId: "apt-ahm-2",
      recordedAt: `${today}T08:48:00.000Z`,
      recordedByName: "Sister Lincy Thomas",
      bpSystolic: 148,
      bpDiastolic: 94,
      pulseBpm: 102,
      temperatureF: 98.8,
      spo2Percent: 96,
      weightKg: 74,
      heightCm: 170,
      bmi: calculateBmi(74, 170),
      painScore: 7,
      triageNotes: "Priority emergency triage; ECG ordered."
    }
  ];
  const charges = [
    {
      ...base("chg-seed-1", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: ahmPats[0].id,
      appointmentId: "apt-ahm-hist-1",
      sourceRef: "appointment:apt-ahm-hist-1:consultation",
      serviceId: gmSrv.id,
      serviceName: gmSrv.name,
      priceVersionId: gmCashPv.id,
      priceList: "cash",
      quantity: 1,
      unitPricePaise: gmCashPv.amountPaise,
      gstPercent: 0,
      totalPaise: gmCashPv.amountPaise,
      description: "OPD Consultation at arrival",
      status: "billed"
    },
    {
      ...base("chg-seed-2", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: ahmPats[1].id,
      appointmentId: "apt-ahm-1",
      sourceRef: "appointment:apt-ahm-1:consultation",
      serviceId: gmSrv.id,
      serviceName: gmSrv.name,
      priceVersionId: gmCashPv.id,
      priceList: "cash",
      quantity: 1,
      unitPricePaise: gmCashPv.amountPaise,
      gstPercent: 0,
      totalPaise: gmCashPv.amountPaise,
      description: "OPD Consultation at arrival",
      status: "unbilled"
    },
    {
      ...base("chg-seed-3", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: ahmPats[2].id,
      appointmentId: "apt-ahm-2",
      sourceRef: "appointment:apt-ahm-2:consultation",
      serviceId: gmSrv.id,
      serviceName: gmSrv.name,
      priceVersionId: gmCashPv.id,
      priceList: "cash",
      quantity: 1,
      unitPricePaise: gmCashPv.amountPaise,
      gstPercent: 0,
      totalPaise: gmCashPv.amountPaise,
      description: "OPD Consultation at arrival",
      status: "unbilled"
    },
    {
      ...base("chg-seed-4", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: ahmPats[3].id,
      appointmentId: "apt-ahm-3",
      sourceRef: "appointment:apt-ahm-3:consultation",
      serviceId: cardSrv.id,
      serviceName: cardSrv.name,
      priceVersionId: cardCashPv.id,
      priceList: "cash",
      quantity: 1,
      unitPricePaise: cardCashPv.amountPaise,
      gstPercent: 0,
      totalPaise: cardCashPv.amountPaise,
      description: "OPD Consultation at arrival",
      status: "unbilled"
    }
  ];
  const waitlist = [
    {
      ...base("wl-1", "ten-arogya", "usr-arogya-rec"),
      branchId: "br-ahm",
      patientId: ahmPats[6].id,
      patientName: ahmPats[6].fullName,
      patientUhid: ahmPats[6].uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      preferredDate: today,
      notes: "Prefers morning slot if cancellation opens",
      status: "waiting"
    }
  ];
  return {
    patientIdentifiers,
    consents,
    doctorSchedules,
    doctorLeaves,
    appointments,
    waitlist,
    queueTokens,
    vitals,
    charges
  };
}

// src/utils/qr.ts
import QRCode from "qrcode";
function computeSignatureDigest(parts) {
  const input = parts.join("|");
  let h1 = 2166136261;
  let h2 = 2654435769;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 16777619);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 2246822507);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, "0").toUpperCase();
  const hex2 = (h2 >>> 0).toString(16).padStart(8, "0").toUpperCase();
  return `TQ-${hex1}-${hex2}`;
}

// src/api/seedEmr.ts
var SEED_TS2 = "2026-04-02T10:30:00.000Z";
function base2(id, tenantId, createdBy = "system") {
  return {
    id,
    tenantId,
    createdAt: SEED_TS2,
    createdBy,
    updatedAt: SEED_TS2,
    updatedBy: createdBy,
    version: 1,
    deletedAt: null
  };
}
var SPECIALTY_DEFS = [
  {
    specialtyCode: "general_medicine",
    specialtyName: "General Medicine",
    chiefComplaintPrompt: "Fever / cough / fatigue / chronic disease review duration & severity",
    historyChecklist: ["Fever pattern", "Appetite / sleep", "Diabetes / HTN compliance", "Travel / sick contact"],
    examFields: [
      { key: "general", label: "General & Pallor/Icterus", placeholder: "Conscious, oriented, no pallor/icterus/oedema" },
      { key: "cvs", label: "Cardiovascular (S1/S2)", placeholder: "S1 S2 normal, no murmur" },
      { key: "rs", label: "Respiratory (Air Entry)", placeholder: "B/L air entry equal, clear" },
      { key: "abdomen", label: "Per Abdomen", placeholder: "Soft, non-tender, no organomegaly" }
    ],
    defaultPlanChecklist: ["Hydration & rest", "CBC/CRP if fever >3 days", "Review SOS for red flags"]
  },
  {
    specialtyCode: "paediatrics",
    specialtyName: "Paediatrics",
    chiefComplaintPrompt: "Fever, feeding status, activity level, urine output, immunisation check",
    historyChecklist: ["Birth & perinatal history", "Feeding / diet intake", "Milestones appropriate", "Immunisation up-to-date"],
    examFields: [
      { key: "anthropometry", label: "Anthropometry & Fontanelle", placeholder: "Weight/height plotted on IAP chart; AF flat" },
      { key: "hydration", label: "Hydration & Cry", placeholder: "Active, playful, moist mucosa, CRT < 2s" },
      { key: "ent_throat", label: "Throat / Ears", placeholder: "Tympanic membranes normal, mild pharyngeal erythema" },
      { key: "chest", label: "Chest & Wheeze", placeholder: "No subcostal retractions, clear" }
    ],
    defaultPlanChecklist: ["Weight-based paracetamol", "ORS after loose stools", "Update IAP vaccine card"]
  },
  {
    specialtyCode: "obg",
    specialtyName: "Obstetrics & Gynaecology",
    chiefComplaintPrompt: "LMP, gestational age / menstrual cycle, bleeding, fetal movements",
    historyChecklist: ["Obs Score (G P L A)", "LMP & EDD", "TT/Tdap & Iron/Calcium", "GDM / PIH screening"],
    examFields: [
      { key: "obs_score", label: "Obstetric Score & LMP/EDD", placeholder: "G2P1L1 \xB7 LMP / EDD" },
      { key: "pa_fundus", label: "Per Abdomen / Fundal Height", placeholder: "Uterus size in weeks, FHR bpm" },
      { key: "pedal_oedema", label: "Pedal Oedema / BP Check", placeholder: "No pedal oedema, BP recorded" },
      { key: "speculum", label: "Local / Speculum (if indicated)", placeholder: "Deferred / normal" }
    ],
    defaultPlanChecklist: ["Continue Iron + Calcium", "Anomaly/Growth USG schedule", "Danger signs counselled"]
  },
  {
    specialtyCode: "orthopaedics",
    specialtyName: "Orthopaedics",
    chiefComplaintPrompt: "Site of joint/bone pain, trauma mechanism, swelling, weight-bearing status",
    historyChecklist: ["Trauma / fall history", "Morning stiffness", "Neurological tingling/numbness", "Prior X-ray/MRI"],
    examFields: [
      { key: "inspection", label: "Inspection & Swelling", placeholder: "No deformity, mild joint effusion" },
      { key: "palpation", label: "Tenderness & Crepitus", placeholder: "Medial joint line tenderness" },
      { key: "rom", label: "Range of Motion (ROM)", placeholder: "Flexion 0\u2013120 deg, painful terminal" },
      { key: "nv_status", label: "Distal Neurovascular Status", placeholder: "Intact pulses, sensation & motor intact" }
    ],
    defaultPlanChecklist: ["RICE protocol / bracing", "Physiotherapy strengthening", "X-ray AP/Lateral if persistent"]
  },
  {
    specialtyCode: "ent",
    specialtyName: "ENT (Ear, Nose & Throat)",
    chiefComplaintPrompt: "Ear pain/discharge, nasal block, sore throat, vertigo, voice change",
    historyChecklist: ["Allergy / dust trigger", "Hearing change / tinnitus", "Dysphagia / odynophagia", "Vocal strain"],
    examFields: [
      { key: "ears", label: "Otoscopy (R & L TM)", placeholder: "B/L Tympanic membrane intact, pearly grey" },
      { key: "nose", label: "Anterior Rhinoscopy", placeholder: "DNS mild to left, turbinates hypertrophied" },
      { key: "throat", label: "Oropharynx & Tonsils", placeholder: "Tonsils Grade I, posterior pharyngeal wall clear" },
      { key: "neck", label: "Neck Nodes / Tuning Fork", placeholder: "Rinne +ve B/L, no cervical lymphadenopathy" }
    ],
    defaultPlanChecklist: ["Saline nasal irrigation", "Steam inhalation", "Avoid cold triggers"]
  },
  {
    specialtyCode: "ophthalmology",
    specialtyName: "Ophthalmology",
    chiefComplaintPrompt: "Blurred vision, redness, watering, itching, glare, diabetes duration",
    historyChecklist: ["Spectacle history", "Diabetes / HTN", "Contact lens use", "Trauma / chemical splash"],
    examFields: [
      { key: "va_od_os", label: "Visual Acuity (OD / OS)", placeholder: "OD 6/6, OS 6/9 (with glasses)" },
      { key: "anterior", label: "Slit Lamp Anterior Segment", placeholder: "Conjunctiva clear, cornea clear, AC quiet" },
      { key: "iop", label: "IOP (mmHg)", placeholder: "OD 14 mmHg, OS 15 mmHg" },
      { key: "fundus", label: "Fundus / Optic Disc", placeholder: "C:D ratio 0.3, macula bright, no DR" }
    ],
    defaultPlanChecklist: ["Lubricating drops", "20-20-20 screen hygiene", "Annual dilated fundus check"]
  },
  {
    specialtyCode: "dermatology",
    specialtyName: "Dermatology",
    chiefComplaintPrompt: "Rash onset, distribution, itching, scaling, new cosmetic/drug exposure",
    historyChecklist: ["Duration & spread", "Pruritus severity", "Household contacts affected", "Prior OTC steroid cream use"],
    examFields: [
      { key: "morphology", label: "Lesion Morphology", placeholder: "Annular erythematous scaly plaques with central clearing" },
      { key: "distribution", label: "Distribution & Sites", placeholder: "Groin / trunk / flexures" },
      { key: "nails_scalp", label: "Scalp, Hair & Nails", placeholder: "No nail pitting or scalp scaling" },
      { key: "mucosa", label: "Mucous Membranes", placeholder: "Oral mucosa normal" }
    ],
    defaultPlanChecklist: ["Loose cotton clothing", "Avoid OTC steroid combinations", "Complete full antifungal course"]
  },
  {
    specialtyCode: "cardiology",
    specialtyName: "Cardiology",
    chiefComplaintPrompt: "Chest pain/tightness, dyspnoea (NYHA class), palpitations, syncope, orthopnoea",
    historyChecklist: ["NYHA Class (I-IV)", "HTN / DM / Dyslipidaemia", "Smoking / Family CAD", "Antiplatelet adherence"],
    examFields: [
      { key: "jvp_oedema", label: "JVP & Pedal Oedema", placeholder: "JVP not raised, no pitting pedal oedema" },
      { key: "precordium", label: "Precordium & Auscultation", placeholder: "Apex 5th ICS MCL; S1 S2 heard, no S3/murmur" },
      { key: "ecg_summary", label: "12-Lead ECG Interpretation", placeholder: "NSR 74 bpm, no acute ST-T changes" },
      { key: "echo_ef", label: "2D Echo / LVEF (if done)", placeholder: "LVEF 60%, no RWMA" }
    ],
    defaultPlanChecklist: ["Low-salt DASH diet (<5g/day)", "Home BP log morning/evening", "Lipid & renal monitoring"]
  },
  {
    specialtyCode: "dental",
    specialtyName: "Dental & Oral Surgery",
    chiefComplaintPrompt: "Toothache quadrant, thermal sensitivity, swelling, bleeding gums",
    historyChecklist: ["Cold/hot sensitivity", "Bleeding on brushing", "Anticoagulant / Diabetes status", "Drug allergies"],
    examFields: [
      { key: "tooth_chart", label: "FDI Tooth Notation & Quadrant", placeholder: "Tooth #36 / #46 \u2014 deep occlusal caries" },
      { key: "percussion", label: "Tenderness on Percussion (TOP)", placeholder: "Mild TOP +ve on #36" },
      { key: "gingiva", label: "Periodontal & Gingival Status", placeholder: "Mild calculus, no fluctuant abscess" },
      { key: "occlusion", label: "TMJ & Mouth Opening", placeholder: "Adequate mouth opening (42 mm)" }
    ],
    defaultPlanChecklist: ["Warm saline rinses", "IOPA X-ray review", "Soft diet for 48 hrs"]
  }
];
function buildStep3SeedData(patients, appointments, services, priceVersions) {
  const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const twoDaysAgo = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
  const tenDaysAgo = new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10);
  const thirtyDaysAgo = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const specialtyTemplates = ["ten-arogya", "ten-surya"].flatMap(
    (tid) => SPECIALTY_DEFS.map((def) => ({
      ...base2(`tpl-${tid}-${def.specialtyCode}`, tid),
      ...def,
      isActive: true
    }))
  );
  const pAarav = patients.find((p) => p.id === "pat-arogya-1") ?? patients[0];
  const pDiya = patients.find((p) => p.id === "pat-arogya-2") ?? patients[1];
  const pKishan = patients.find((p) => p.id === "pat-arogya-3") ?? patients[2];
  const pChild = patients.find((p) => p.id === "pat-arogya-4") ?? patients[3];
  pChild.ageYears = 6;
  pChild.dob = new Date(Date.now() - 6 * 365.25 * 864e5).toISOString().slice(0, 10);
  pChild.guardianName = "Harishbhai Jadeja";
  pChild.guardianRelation = "Father";
  const allergies = [
    {
      ...base2("alg-1", "ten-arogya", "usr-arogya-doc1"),
      patientId: pAarav.id,
      category: "drug",
      substance: "Penicillin",
      drugClass: "penicillin",
      severity: "severe",
      reaction: "Generalized urticaria & facial angioedema",
      status: "active",
      recordedByName: "Dr. Kavita Deshmukh"
    },
    {
      ...base2("alg-2", "ten-arogya", "usr-arogya-doc3"),
      patientId: pKishan.id,
      category: "drug",
      substance: "NSAID / Ibuprofen",
      drugClass: "nsaid",
      severity: "moderate",
      reaction: "Bronchospasm & gastritis",
      status: "active",
      recordedByName: "Dr. Siddharth Nair"
    },
    {
      ...base2("alg-3", "ten-arogya", "usr-arogya-doc1"),
      patientId: pDiya.id,
      category: "drug",
      substance: "Sulfa drugs",
      drugClass: "sulfa",
      severity: "mild",
      reaction: "Maculopapular rash",
      status: "active",
      recordedByName: "Dr. Kavita Deshmukh"
    }
  ];
  pAarav.allergies = ["Penicillin (Severe)"];
  pKishan.allergies = ["NSAID / Ibuprofen (Moderate)"];
  pDiya.allergies = ["Sulfa drugs (Mild)"];
  const problems = [
    {
      ...base2("prob-1", "ten-arogya", "usr-arogya-doc1"),
      patientId: pAarav.id,
      icd10Code: "I10",
      title: "Essential (primary) hypertension",
      status: "chronic",
      onsetDate: "2023-06-15",
      notes: "Controlled on Telmisartan 40 mg OD",
      recordedByName: "Dr. Kavita Deshmukh"
    },
    {
      ...base2("prob-2", "ten-arogya", "usr-arogya-doc1"),
      patientId: pAarav.id,
      icd10Code: "E11.9",
      title: "Type 2 diabetes mellitus without complications",
      status: "chronic",
      onsetDate: "2024-01-10",
      notes: "Diet + Metformin SR 500 BD",
      recordedByName: "Dr. Kavita Deshmukh"
    },
    {
      ...base2("prob-3", "ten-arogya", "usr-arogya-doc3"),
      patientId: pKishan.id,
      icd10Code: "I25.1",
      title: "Coronary artery disease (Post-PTCA LAD)",
      status: "chronic",
      onsetDate: "2022-11-02",
      recordedByName: "Dr. Siddharth Nair"
    }
  ];
  const vaccinations = [
    {
      ...base2("vac-1", "ten-arogya", "usr-arogya-doc2"),
      patientId: pChild.id,
      vaccineName: "DPT Booster-1",
      doseLabel: "Booster 1",
      administeredDate: "2025-02-14",
      lotNumber: "SII-DPT-8841",
      site: "Left anterolateral thigh / deltoid",
      nextDueDate: "2026-08-14",
      givenBy: "Dr. Rohan Mehta"
    },
    {
      ...base2("vac-2", "ten-arogya", "usr-arogya-doc2"),
      patientId: pChild.id,
      vaccineName: "MR (Measles-Rubella) Dose 2",
      doseLabel: "Dose 2",
      administeredDate: "2024-09-10",
      lotNumber: "SII-MR-3029",
      site: "Right upper arm SC",
      givenBy: "Sister Lincy Thomas"
    },
    {
      ...base2("vac-3", "ten-arogya", "usr-arogya-doc1"),
      patientId: pAarav.id,
      vaccineName: "Influenza Quadrivalent (Seasonal)",
      doseLabel: "Annual 2025-26",
      administeredDate: "2025-11-20",
      lotNumber: "FLU-IN-7712",
      site: "Left Deltoid IM",
      nextDueDate: "2026-11-20",
      givenBy: "Sister Lincy Thomas"
    }
  ];
  const healthReadings = [
    { ...base2("hr-1", "ten-arogya", "usr-arogya-doc1"), patientId: pAarav.id, recordedAt: `${thirtyDaysAgo}T09:30:00.000Z`, readingDate: thirtyDaysAgo, readingType: "bp", bpSystolic: 146, bpDiastolic: 92, weightKg: 76.5, fastingGlucoseMgDl: 138, ppGlucoseMgDl: 192, notes: "Before dose titration", recordedByName: "Sister Lincy Thomas" },
    { ...base2("hr-2", "ten-arogya", "usr-arogya-doc1"), patientId: pAarav.id, recordedAt: `${tenDaysAgo}T09:45:00.000Z`, readingDate: tenDaysAgo, readingType: "bp", bpSystolic: 134, bpDiastolic: 84, weightKg: 75.4, fastingGlucoseMgDl: 124, ppGlucoseMgDl: 168, notes: "Responding to Telmisartan", recordedByName: "Sister Lincy Thomas" },
    { ...base2("hr-3", "ten-arogya", "usr-arogya-doc1"), patientId: pAarav.id, recordedAt: `${today}T09:15:00.000Z`, readingDate: today, readingType: "bp", bpSystolic: 128, bpDiastolic: 80, weightKg: 74.8, fastingGlucoseMgDl: 114, ppGlucoseMgDl: 152, notes: "Clinic OPD check", recordedByName: "Sister Lincy Thomas" },
    // Paediatric longitudinal growth readings
    { ...base2("hr-c1", "ten-arogya", "usr-arogya-doc2"), patientId: pChild.id, recordedAt: "2024-04-01T10:00:00.000Z", readingDate: "2024-04-01", readingType: "weight_height", weightKg: 16.4, heightCm: 103, notes: "Age 4y checkup", recordedByName: "Dr. Rohan Mehta" },
    { ...base2("hr-c2", "ten-arogya", "usr-arogya-doc2"), patientId: pChild.id, recordedAt: "2025-04-01T10:00:00.000Z", readingDate: "2025-04-01", readingType: "weight_height", weightKg: 18.6, heightCm: 109, notes: "Age 5y checkup", recordedByName: "Dr. Rohan Mehta" },
    { ...base2("hr-c3", "ten-arogya", "usr-arogya-doc2"), patientId: pChild.id, recordedAt: `${today}T10:00:00.000Z`, readingDate: today, readingType: "weight_height", weightKg: 20.5, heightCm: 115, notes: "Age 6y OPD visit", recordedByName: "Dr. Rohan Mehta" }
  ];
  const aptCompleted = appointments.find((a) => a.id === "apt-ahm-hist-1") ?? appointments[0];
  const aptInConsult = appointments.find((a) => a.id === "apt-ahm-2") ?? appointments[2];
  const encounters = [
    {
      ...base2("enc-seed-1", "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      appointmentId: aptCompleted.id,
      patientId: aptCompleted.patientId,
      patientName: aptCompleted.patientName,
      patientUhid: aptCompleted.patientUhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      specialtyCode: "general_medicine",
      visitDate: twoDaysAgo,
      status: "signed",
      subjective: "Routine hypertension and diabetes follow-up; mild evening fatigue.",
      historyOfPresentIllness: "Adherent to Telmisartan 40 mg OD and Metformin SR 500 BD. No chest pain or hypoglycaemia.",
      pastMedicalHistory: "Essential HTN (3 yrs), Type 2 DM (2 yrs). Severe Penicillin allergy.",
      objective: "BP 134/84 mmHg, Pulse 76 bpm, Afebrile, SpO2 99% RA.",
      examinationFindings: "Cardiovascular S1/S2 normal; Chest B/L clear; no pedal oedema.",
      specialtyFields: {
        general: "No pallor, icterus or cyanosis",
        cvs: "S1 S2 normal, no murmur",
        rs: "B/L air entry equal, clear",
        abdomen: "Soft, non-tender"
      },
      assessment: "Controlled Essential Hypertension & Type 2 Diabetes Mellitus.",
      plan: "Continue current antihypertensive & OHA. Check HbA1c & KFT. Low-salt diet.",
      icd10Diagnoses: [
        { code: "I10", title: "Essential (primary) hypertension", isPrimary: true },
        { code: "E11.9", title: "Type 2 diabetes mellitus without complications", isPrimary: false }
      ],
      proceduresPerformed: [],
      followUpDate: today,
      followUpInstructions: "Return with fasting sugar and KFT report.",
      signedBy: "usr-arogya-doc1",
      signedByName: "Dr. Kavita Deshmukh",
      signedAt: `${twoDaysAgo}T11:20:00.000Z`,
      addenda: []
    },
    {
      ...base2("enc-seed-2", "ten-arogya", "usr-arogya-resident"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      appointmentId: aptInConsult.id,
      patientId: aptInConsult.patientId,
      patientName: aptInConsult.patientName,
      patientUhid: aptInConsult.patientUhid,
      doctorId: "usr-arogya-resident",
      doctorName: "Dr. Pooja Kulkarni",
      specialtyCode: "general_medicine",
      visitDate: today,
      status: "pending_cosign",
      subjective: "Dry cough and low-grade fever for 3 days; mild sore throat.",
      historyOfPresentIllness: "Onset 3 days ago, evening rise to 100.2 F, no breathlessness.",
      pastMedicalHistory: "Nil significant.",
      objective: "Temp 99.6 F, Pulse 88 bpm, SpO2 98% RA.",
      examinationFindings: "Mild pharyngeal congestion; chest auscultation clear.",
      specialtyFields: {
        general: "Alert, mild malaise",
        cvs: "S1 S2 normal",
        rs: "No crepitations or rhonchi",
        abdomen: "Soft"
      },
      assessment: "Acute upper respiratory tract infection (viral URI).",
      plan: "Symptomatic antipyretic, warm saline gargles, hydration. CBC if fever persists >4 days.",
      icd10Diagnoses: [{ code: "J06.9", title: "Acute upper respiratory infection, unspecified", isPrimary: true }],
      proceduresPerformed: [],
      cosignRequestedToDoctorId: "usr-arogya-doc1",
      cosignRequestedToDoctorName: "Dr. Kavita Deshmukh",
      addenda: []
    }
  ];
  const cbcSrv = services.find((s) => s.tenantId === "ten-arogya" && s.code === "LAB-CBC-01");
  const cbcPv = cbcSrv ? priceVersions.find((pv) => pv.serviceId === cbcSrv.id && pv.priceList === pAarav.payerClass && pv.isCurrent) ?? priceVersions.find((pv) => pv.serviceId === cbcSrv.id && pv.priceList === "cash" && pv.isCurrent) : void 0;
  const ordId = "ord-seed-1";
  const sourceRef = `order:${ordId}`;
  const chgId = "chg-ord-seed-1";
  const clinicalOrders = [
    {
      ...base2(ordId, "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      orderNumber: "ORD-AHM/2026-27/00001",
      encounterId: "enc-seed-1",
      appointmentId: aptCompleted.id,
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      orderedByDoctorId: "usr-arogya-doc1",
      orderedByDoctorName: "Dr. Kavita Deshmukh",
      orderType: "lab",
      serviceId: cbcSrv?.id,
      serviceName: cbcSrv?.name ?? "Complete Blood Count (CBC with ESR)",
      priority: "routine",
      clinicalIndication: "Baseline workup with HbA1c & annual screening",
      status: "completed",
      chargeId: chgId,
      sourceRef
    }
  ];
  const extraCharges = [
    {
      ...base2(chgId, "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: pAarav.id,
      appointmentId: aptCompleted.id,
      sourceRef,
      serviceId: cbcSrv?.id ?? "srv-cbc",
      serviceName: cbcSrv?.name ?? "Complete Blood Count (CBC with ESR)",
      priceVersionId: cbcPv?.id,
      priceList: pAarav.payerClass,
      quantity: 1,
      unitPricePaise: cbcPv?.amountPaise ?? 45e3,
      gstPercent: cbcSrv?.gstPercent ?? 0,
      totalPaise: cbcPv?.amountPaise ?? 45e3,
      description: `Clinical Order ORD-AHM/2026-27/00001 (${pAarav.payerClass.toUpperCase()} tariff)`,
      status: "unbilled"
    }
  ];
  const rxToken1 = "rx-verify-ahm-00001";
  const rxSignedAt = `${twoDaysAgo}T11:22:00.000Z`;
  const prescriptions = [
    {
      ...base2("rx-seed-1", "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      rxNumber: "RX-AHM/2026-27/00001",
      encounterId: "enc-seed-1",
      appointmentId: aptCompleted.id,
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      doctorQualification: "MD (General Medicine) \xB7 Reg. G-18492",
      status: "signed",
      items: [
        {
          id: "rxi-1",
          drugId: "drg-25",
          genericName: "Telmisartan",
          brandName: "Telma 40",
          drugClass: "ARB Antihypertensive",
          allergyGroup: "arb",
          dose: "1 tab (40 mg)",
          frequency: "OD",
          durationDays: 30,
          route: "Oral",
          timingInstruction: "After Food",
          notes: "Morning after breakfast"
        },
        {
          id: "rxi-2",
          drugId: "drg-29",
          genericName: "Metformin",
          brandName: "Glycomet SR 500",
          drugClass: "Biguanide Antidiabetic",
          allergyGroup: "biguanide",
          dose: "1 tab (500 mg)",
          frequency: "BD",
          durationDays: 30,
          route: "Oral",
          timingInstruction: "After Food"
        }
      ],
      generalAdvice: "Low-salt, low-glycaemic diet. Walk 30 mins daily. Monitor home BP.",
      followUpDate: today,
      printLanguage: "en",
      alertOverrides: [],
      verificationToken: rxToken1,
      signatureDigest: computeSignatureDigest(["RX-AHM/2026-27/00001", "usr-arogya-doc1", rxSignedAt]),
      signedBy: "usr-arogya-doc1",
      signedByName: "Dr. Kavita Deshmukh",
      signedAt: rxSignedAt,
      addenda: []
    }
  ];
  const prescriptionTemplates = [
    {
      ...base2("rxtpl-1", "ten-arogya", "usr-arogya-doc1"),
      doctorId: "usr-arogya-doc1",
      name: "Viral URI Adult Protocol",
      specialtyCode: "general_medicine",
      isFavourite: true,
      generalAdvice: "Steam inhalation twice daily, warm saline gargles, adequate oral fluids.",
      items: [
        {
          drugId: "drg-1",
          genericName: "Paracetamol",
          brandName: "Dolo 650",
          drugClass: "Analgesic / Antipyretic",
          allergyGroup: "paracetamol",
          dose: "1 tab",
          frequency: "SOS",
          durationDays: 3,
          route: "Oral",
          timingInstruction: "After Food",
          notes: "For fever > 100 F or body ache"
        },
        {
          drugId: "drg-41",
          genericName: "Levocetirizine + Montelukast",
          brandName: "Montair-LC",
          drugClass: "Antihistamine + Leukotriene Antagonist",
          allergyGroup: "antihistamine",
          dose: "1 tab",
          frequency: "HS",
          durationDays: 5,
          route: "Oral",
          timingInstruction: "At Bedtime"
        }
      ]
    },
    {
      ...base2("rxtpl-2", "ten-arogya", "usr-arogya-doc3"),
      doctorId: "usr-arogya-doc3",
      name: "Post-PTCA Dual Antiplatelet + Statin",
      specialtyCode: "cardiology",
      isFavourite: true,
      generalAdvice: "Do not stop antiplatelets without cardiologist review. Immediate ER if chest pain.",
      items: [
        {
          drugId: "drg-20",
          genericName: "Aspirin",
          brandName: "Ecosprin 75",
          drugClass: "Antiplatelet / Salicylate",
          allergyGroup: "nsaid",
          dose: "1 tab",
          frequency: "OD",
          durationDays: 30,
          route: "Oral",
          timingInstruction: "After Food"
        },
        {
          drugId: "drg-21",
          genericName: "Clopidogrel",
          brandName: "Clopilet 75",
          drugClass: "Antiplatelet",
          allergyGroup: "antiplatelet",
          dose: "1 tab",
          frequency: "OD",
          durationDays: 30,
          route: "Oral",
          timingInstruction: "After Food"
        },
        {
          drugId: "drg-22",
          genericName: "Atorvastatin",
          brandName: "Atorva 20",
          drugClass: "Statin",
          allergyGroup: "statin",
          dose: "1 tab",
          frequency: "HS",
          durationDays: 30,
          route: "Oral",
          timingInstruction: "At Bedtime"
        }
      ]
    }
  ];
  const clinicalDocuments = [
    {
      ...base2("cdoc-seed-1", "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      documentNumber: "DOC-AHM/2026-27/00001",
      docType: "medical_certificate",
      encounterId: "enc-seed-1",
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      title: "Medical Fitness Certificate",
      diagnosisSummary: "Controlled Hypertension & Type 2 Diabetes (Routine Review)",
      body: "This is to certify that Mr. Aarav Vyas was examined at Arogya Multispecialty Hospital OPD and is medically fit to resume regular office duties.",
      fitnessStatus: "fit",
      status: "signed",
      signedBy: "usr-arogya-doc1",
      signedByName: "Dr. Kavita Deshmukh",
      signedAt: `${twoDaysAgo}T11:25:00.000Z`,
      addenda: []
    }
  ];
  const labResults = [
    {
      ...base2("res-seed-1", "ten-arogya", "usr-arogya-path"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      orderId: ordId,
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      doctorId: "usr-arogya-doc1",
      testName: "Complete Blood Count (CBC with ESR)",
      category: "lab",
      resultSummary: "Hb 13.8 g/dL \xB7 WBC 7,400 /uL \xB7 Platelets 2.45 L/uL \xB7 ESR 14 mm/hr",
      referenceRange: "Hb 13-17 g/dL \xB7 WBC 4,000-11,000 /uL",
      resultStatus: "final",
      isCritical: false,
      reportedAt: `${twoDaysAgo}T16:10:00.000Z`,
      reportedByName: "Dr. Ananya Banerjee"
    },
    {
      ...base2("res-seed-2", "ten-arogya", "usr-arogya-path"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: pKishan.id,
      patientName: pKishan.fullName,
      patientUhid: pKishan.uhid,
      doctorId: "usr-arogya-doc1",
      testName: "Troponin-I Quantitative (High Sensitivity)",
      category: "lab",
      resultSummary: "Troponin-I: 185 ng/L (CRITICALLY ELEVATED)",
      referenceRange: "< 19 ng/L",
      resultStatus: "final",
      isCritical: true,
      reportedAt: `${today}T08:40:00.000Z`,
      reportedByName: "Dr. Ananya Banerjee"
    },
    {
      ...base2("res-seed-3", "ten-arogya", "usr-arogya-path"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: pDiya.id,
      patientName: pDiya.fullName,
      patientUhid: pDiya.uhid,
      doctorId: "usr-arogya-doc1",
      testName: "Serum Potassium (K+) \u2014 KFT Panel",
      category: "lab",
      resultSummary: "Serum K+: 6.3 mEq/L (CRITICAL HYPERKALAEMIA)",
      referenceRange: "3.5 - 5.1 mEq/L",
      resultStatus: "final",
      isCritical: true,
      reportedAt: `${today}T09:05:00.000Z`,
      reportedByName: "Dr. Ananya Banerjee"
    }
  ];
  return {
    specialtyTemplates,
    encounters,
    allergies,
    problems,
    vaccinations,
    healthReadings,
    clinicalOrders,
    prescriptions,
    prescriptionTemplates,
    clinicalDocuments,
    labResults,
    extraCharges
  };
}

// src/api/seedLabPharmStore.ts
var SEED_TS3 = "2026-04-02T10:30:00.000Z";
function base3(id, tenantId, createdBy = "system") {
  return {
    id,
    tenantId,
    createdAt: SEED_TS3,
    createdBy,
    updatedAt: SEED_TS3,
    updatedBy: createdBy,
    version: 1,
    deletedAt: null
  };
}
function addDaysIso(days) {
  return new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
}
function buildStep4SeedData(services, patients) {
  const srv = (code) => services.find((s) => s.tenantId === "ten-arogya" && s.code === code);
  const pAarav = patients.find((p) => p.id === "pat-arogya-1") ?? patients[0];
  const pDiya = patients.find((p) => p.id === "pat-arogya-2") ?? patients[1];
  const pKishan = patients.find((p) => p.id === "pat-arogya-3") ?? patients[2];
  const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const labTestCatalog = [
    {
      ...base3("lt-cbc", "ten-arogya"),
      code: "LAB-CBC-01",
      name: "Complete Blood Count (CBC with ESR)",
      category: "profile",
      isProfile: true,
      specimenType: "EDTA Blood",
      containerColor: "Lavender (EDTA)",
      tatMinutes: 120,
      isOutsourced: false,
      serviceId: srv("LAB-CBC-01")?.id,
      cashPricePaise: 45e3,
      isActive: true,
      parameters: [
        {
          id: "prm-hb",
          code: "HB",
          name: "Haemoglobin",
          unit: "g/dL",
          dataType: "numeric",
          ranges: [
            { sex: "M", minAgeYears: 12, maxAgeYears: 120, low: 13, high: 17, criticalLow: 7, criticalHigh: 20 },
            { sex: "F", minAgeYears: 12, maxAgeYears: 120, low: 12, high: 15.5, criticalLow: 7, criticalHigh: 20 },
            { sex: "Any", minAgeYears: 0, maxAgeYears: 11, low: 11, high: 14.5, criticalLow: 7, criticalHigh: 19 }
          ]
        },
        {
          id: "prm-wbc",
          code: "WBC",
          name: "Total Leucocyte Count (TLC)",
          unit: "/\xB5L",
          dataType: "numeric",
          ranges: [
            { sex: "Any", minAgeYears: 0, maxAgeYears: 120, low: 4e3, high: 11e3, criticalLow: 2e3, criticalHigh: 3e4 }
          ]
        },
        {
          id: "prm-plt",
          code: "PLT",
          name: "Platelet Count",
          unit: "\xD710\xB3/\xB5L",
          dataType: "numeric",
          ranges: [
            { sex: "Any", minAgeYears: 0, maxAgeYears: 120, low: 150, high: 450, criticalLow: 50, criticalHigh: 1e3 }
          ]
        }
      ]
    },
    {
      ...base3("lt-kft", "ten-arogya"),
      code: "LAB-KFT-01",
      name: "Kidney Function Test (KFT / RFT)",
      category: "profile",
      isProfile: true,
      specimenType: "Serum (SST)",
      containerColor: "Yellow (SST)",
      tatMinutes: 180,
      isOutsourced: false,
      serviceId: srv("LAB-KFT-01")?.id,
      cashPricePaise: 85e3,
      isActive: true,
      parameters: [
        {
          id: "prm-cr",
          code: "CREAT",
          name: "Serum Creatinine",
          unit: "mg/dL",
          dataType: "numeric",
          ranges: [
            { sex: "M", minAgeYears: 12, maxAgeYears: 120, low: 0.7, high: 1.3, criticalHigh: 5 },
            { sex: "F", minAgeYears: 12, maxAgeYears: 120, low: 0.5, high: 1.1, criticalHigh: 5 },
            { sex: "Any", minAgeYears: 0, maxAgeYears: 11, low: 0.3, high: 0.8, criticalHigh: 3.5 }
          ]
        },
        {
          id: "prm-k",
          code: "K",
          name: "Serum Potassium (K+)",
          unit: "mEq/L",
          dataType: "numeric",
          ranges: [
            { sex: "Any", minAgeYears: 0, maxAgeYears: 120, low: 3.5, high: 5.1, criticalLow: 2.8, criticalHigh: 6 }
          ]
        },
        {
          id: "prm-na",
          code: "NA",
          name: "Serum Sodium (Na+)",
          unit: "mEq/L",
          dataType: "numeric",
          ranges: [
            { sex: "Any", minAgeYears: 0, maxAgeYears: 120, low: 135, high: 145, criticalLow: 120, criticalHigh: 160 }
          ]
        }
      ]
    },
    {
      ...base3("lt-trop", "ten-arogya"),
      code: "LAB-TROP-01",
      name: "Troponin-I Quantitative (High Sensitivity)",
      category: "biochemistry",
      isProfile: false,
      specimenType: "Serum (SST)",
      containerColor: "Yellow (SST)",
      tatMinutes: 45,
      isOutsourced: false,
      serviceId: srv("LAB-TROP-01")?.id,
      cashPricePaise: 16e4,
      isActive: true,
      parameters: [
        {
          id: "prm-tropi",
          code: "TROPI",
          name: "hs-Troponin I",
          unit: "ng/L",
          dataType: "numeric",
          ranges: [
            { sex: "M", minAgeYears: 0, maxAgeYears: 120, low: 0, high: 19, criticalHigh: 50 },
            { sex: "F", minAgeYears: 0, maxAgeYears: 120, low: 0, high: 14, criticalHigh: 50 }
          ]
        }
      ]
    },
    {
      ...base3("lt-hba1c", "ten-arogya"),
      code: "LAB-HBA1C",
      name: "Glycosylated Haemoglobin (HbA1c)",
      category: "biochemistry",
      isProfile: false,
      specimenType: "EDTA Blood",
      containerColor: "Lavender (EDTA)",
      tatMinutes: 180,
      isOutsourced: false,
      serviceId: srv("LAB-HBA1C")?.id,
      cashPricePaise: 65e3,
      isActive: true,
      parameters: [
        {
          id: "prm-a1c",
          code: "HBA1C",
          name: "HbA1c (HPLC)",
          unit: "%",
          dataType: "numeric",
          ranges: [{ sex: "Any", minAgeYears: 0, maxAgeYears: 120, low: 4, high: 5.6, criticalHigh: 12 }]
        }
      ]
    },
    {
      ...base3("lt-fbs", "ten-arogya"),
      code: "LAB-FBS-01",
      name: "Fasting Blood Sugar (FBS)",
      category: "biochemistry",
      isProfile: false,
      specimenType: "Whole Blood",
      containerColor: "Grey (Fluoride)",
      tatMinutes: 60,
      isOutsourced: false,
      serviceId: srv("LAB-FBS-01")?.id,
      cashPricePaise: 12e3,
      isActive: true,
      parameters: [
        {
          id: "prm-fbs",
          code: "FBS",
          name: "Fasting Plasma Glucose",
          unit: "mg/dL",
          dataType: "numeric",
          ranges: [{ sex: "Any", minAgeYears: 0, maxAgeYears: 120, low: 70, high: 99, criticalLow: 45, criticalHigh: 400 }]
        }
      ]
    },
    {
      ...base3("lt-lft", "ten-arogya"),
      code: "LAB-LFT-01",
      name: "Liver Function Test (LFT Profile)",
      category: "profile",
      isProfile: true,
      specimenType: "Serum (SST)",
      containerColor: "Yellow (SST)",
      tatMinutes: 180,
      isOutsourced: false,
      serviceId: srv("LAB-LFT-01")?.id,
      cashPricePaise: 95e3,
      isActive: true,
      parameters: [
        {
          id: "prm-bili",
          code: "TBIL",
          name: "Total Bilirubin",
          unit: "mg/dL",
          dataType: "numeric",
          ranges: [{ sex: "Any", minAgeYears: 0, maxAgeYears: 120, low: 0.2, high: 1.2, criticalHigh: 10 }]
        },
        {
          id: "prm-sgpt",
          code: "ALT",
          name: "SGPT (ALT)",
          unit: "U/L",
          dataType: "numeric",
          ranges: [
            { sex: "M", minAgeYears: 0, maxAgeYears: 120, low: 7, high: 45, criticalHigh: 500 },
            { sex: "F", minAgeYears: 0, maxAgeYears: 120, low: 7, high: 35, criticalHigh: 500 }
          ]
        }
      ]
    },
    {
      ...base3("lt-vitd", "ten-arogya"),
      code: "LAB-VITD-01",
      name: "25-OH Vitamin D3 Assay",
      category: "serology",
      isProfile: false,
      specimenType: "Serum (SST)",
      containerColor: "Yellow (SST)",
      tatMinutes: 720,
      isOutsourced: true,
      outsourcedLabName: "Metropolis Reference Lab, Ahmedabad",
      serviceId: srv("LAB-VITD-01")?.id,
      cashPricePaise: 135e3,
      isActive: true,
      parameters: [
        {
          id: "prm-vitd",
          code: "VITD",
          name: "25-Hydroxy Vitamin D",
          unit: "ng/mL",
          dataType: "numeric",
          ranges: [{ sex: "Any", minAgeYears: 0, maxAgeYears: 120, low: 30, high: 100 }]
        }
      ]
    },
    {
      ...base3("lt-cult", "ten-arogya"),
      code: "LAB-CULT-01",
      name: "Blood Culture & Sensitivity (Automated)",
      category: "microbiology",
      isProfile: false,
      specimenType: "Whole Blood",
      containerColor: "BACTEC Bottle",
      tatMinutes: 2880,
      isOutsourced: false,
      serviceId: srv("LAB-CULT-01")?.id,
      cashPricePaise: 145e3,
      isActive: true,
      parameters: [
        {
          id: "prm-cult",
          code: "CULT",
          name: "Organism & Sensitivity",
          unit: "",
          dataType: "text",
          ranges: [{ sex: "Any", minAgeYears: 0, maxAgeYears: 120, textReference: "No growth after 48 hours" }]
        }
      ]
    }
  ];
  const labWorkOrders = [
    {
      ...base3("lwo-seed-1", "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      accessionNumber: "LAB-AHM/2026-27/00001",
      barcodeValue: "LAB-AHM/2026-27/00001",
      clinicalOrderId: "ord-seed-1",
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      patientAgeYears: pAarav.ageYears,
      patientSex: pAarav.sex,
      payerClass: pAarav.payerClass,
      orderingDoctorId: "usr-arogya-doc1",
      orderingDoctorName: "Dr. Kavita Deshmukh",
      testId: "lt-cbc",
      testCode: "LAB-CBC-01",
      testName: "Complete Blood Count (CBC with ESR)",
      specimenType: "EDTA Blood",
      containerColor: "Lavender (EDTA)",
      tatMinutes: 120,
      isOutsourced: false,
      priority: "routine",
      status: "released",
      collectedByName: "Harshad Parmar",
      collectedAt: `${today}T08:05:00.000Z`,
      receivedByName: "Harshad Parmar",
      receivedAt: `${today}T08:18:00.000Z`,
      recollectCount: 0,
      resultValues: [
        { parameterId: "prm-hb", code: "HB", name: "Haemoglobin", unit: "g/dL", valueText: "13.8", valueNumeric: 13.8, refRangeLabel: "13 \u2013 17", flag: "normal" },
        { parameterId: "prm-wbc", code: "WBC", name: "Total Leucocyte Count (TLC)", unit: "/\xB5L", valueText: "7400", valueNumeric: 7400, refRangeLabel: "4000 \u2013 11000", flag: "normal" },
        { parameterId: "prm-plt", code: "PLT", name: "Platelet Count", unit: "\xD710\xB3/\xB5L", valueText: "245", valueNumeric: 245, refRangeLabel: "150 \u2013 450", flag: "normal" }
      ],
      interpretation: "Normocytic normochromic blood picture within reference limits.",
      enteredBy: "usr-arogya-labtech",
      enteredByName: "Harshad Parmar",
      enteredAt: `${today}T08:50:00.000Z`,
      verifiedBy: "usr-arogya-labtech",
      verifiedByName: "Harshad Parmar",
      verifiedAt: `${today}T09:00:00.000Z`,
      validatedBy: "usr-arogya-path",
      validatedByName: "Dr. Ananya Banerjee",
      validatedAt: `${today}T09:15:00.000Z`,
      releasedAt: `${today}T09:18:00.000Z`,
      hasCriticalValue: false,
      chargeId: "chg-ord-seed-1",
      sourceRef: "order:ord-seed-1"
    },
    {
      ...base3("lwo-seed-2", "ten-arogya", "usr-arogya-doc3"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      accessionNumber: "LAB-AHM/2026-27/00002",
      barcodeValue: "LAB-AHM/2026-27/00002",
      patientId: pKishan.id,
      patientName: pKishan.fullName,
      patientUhid: pKishan.uhid,
      patientAgeYears: pKishan.ageYears,
      patientSex: pKishan.sex,
      payerClass: pKishan.payerClass,
      orderingDoctorId: "usr-arogya-doc3",
      orderingDoctorName: "Dr. Siddharth Nair",
      testId: "lt-kft",
      testCode: "LAB-KFT-01",
      testName: "Kidney Function Test (KFT / RFT)",
      specimenType: "Serum (SST)",
      containerColor: "Yellow (SST)",
      tatMinutes: 180,
      isOutsourced: false,
      priority: "stat",
      status: "verified",
      collectedByName: "Harshad Parmar",
      collectedAt: `${today}T09:05:00.000Z`,
      receivedByName: "Harshad Parmar",
      receivedAt: `${today}T09:12:00.000Z`,
      recollectCount: 0,
      resultValues: [
        { parameterId: "prm-cr", code: "CREAT", name: "Serum Creatinine", unit: "mg/dL", valueText: "1.9", valueNumeric: 1.9, refRangeLabel: "0.7 \u2013 1.3", flag: "high" },
        { parameterId: "prm-k", code: "K", name: "Serum Potassium (K+)", unit: "mEq/L", valueText: "6.3", valueNumeric: 6.3, refRangeLabel: "3.5 \u2013 5.1", flag: "critical_high" },
        { parameterId: "prm-na", code: "NA", name: "Serum Sodium (Na+)", unit: "mEq/L", valueText: "138", valueNumeric: 138, refRangeLabel: "135 \u2013 145", flag: "normal" }
      ],
      interpretation: "Critical hyperkalaemia (6.3 mEq/L) \u2014 urgent clinical correlation advised.",
      enteredBy: "usr-arogya-labtech",
      enteredByName: "Harshad Parmar",
      enteredAt: `${today}T09:28:00.000Z`,
      verifiedBy: "usr-arogya-labtech",
      verifiedByName: "Harshad Parmar",
      verifiedAt: `${today}T09:30:00.000Z`,
      hasCriticalValue: true,
      criticalDetectedAt: `${today}T09:28:00.000Z`,
      sourceRef: "lis:lwo-seed-2"
    },
    {
      ...base3("lwo-seed-3", "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      accessionNumber: "LAB-AHM/2026-27/00003",
      barcodeValue: "LAB-AHM/2026-27/00003",
      patientId: pDiya.id,
      patientName: pDiya.fullName,
      patientUhid: pDiya.uhid,
      patientAgeYears: pDiya.ageYears,
      patientSex: pDiya.sex,
      payerClass: pDiya.payerClass,
      orderingDoctorId: "usr-arogya-doc1",
      orderingDoctorName: "Dr. Kavita Deshmukh",
      testId: "lt-hba1c",
      testCode: "LAB-HBA1C",
      testName: "Glycosylated Haemoglobin (HbA1c)",
      specimenType: "EDTA Blood",
      containerColor: "Lavender (EDTA)",
      tatMinutes: 180,
      isOutsourced: false,
      priority: "routine",
      status: "ordered",
      recollectCount: 0,
      resultValues: [],
      hasCriticalValue: false,
      sourceRef: "lis:lwo-seed-3"
    }
  ];
  const labReportVersions = [
    {
      ...base3("lrpt-seed-1", "ten-arogya", "usr-arogya-path"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      labWorkOrderId: "lwo-seed-1",
      accessionNumber: "LAB-AHM/2026-27/00001",
      reportNumber: "RPT-AHM/2026-27/00001-V1",
      versionNumber: 1,
      status: "released",
      patientId: pAarav.id,
      patientName: pAarav.fullName,
      patientUhid: pAarav.uhid,
      patientAgeYears: pAarav.ageYears,
      patientSex: pAarav.sex,
      orderingDoctorId: "usr-arogya-doc1",
      orderingDoctorName: "Dr. Kavita Deshmukh",
      testName: "Complete Blood Count (CBC with ESR)",
      specimenType: "EDTA Blood",
      resultValues: labWorkOrders[0].resultValues,
      interpretation: "Normocytic normochromic blood picture within reference limits.",
      hasCriticalValue: false,
      verifiedByName: "Harshad Parmar",
      validatedByName: "Dr. Ananya Banerjee",
      releasedAt: `${today}T09:18:00.000Z`,
      verificationToken: "lab-verify-ahm-00001"
    }
  ];
  const labQcEntries = [
    { ...base3("qc-1", "ten-arogya", "usr-arogya-labtech"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", testId: "lt-cbc", parameterCode: "HB", parameterName: "Haemoglobin", unit: "g/dL", controlLevel: "Level 1 (Normal)", lotNumber: "BIO-QC-26A", targetMean: 13.5, targetSd: 0.3, measuredValue: 13.4, zScore: -0.33, westgardStatus: "in_control", measuredAt: "2026-04-01T08:00:00.000Z", performedByName: "Harshad Parmar" },
    { ...base3("qc-2", "ten-arogya", "usr-arogya-labtech"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", testId: "lt-cbc", parameterCode: "HB", parameterName: "Haemoglobin", unit: "g/dL", controlLevel: "Level 1 (Normal)", lotNumber: "BIO-QC-26A", targetMean: 13.5, targetSd: 0.3, measuredValue: 13.8, zScore: 1, westgardStatus: "in_control", measuredAt: "2026-04-02T08:00:00.000Z", performedByName: "Harshad Parmar" },
    { ...base3("qc-3", "ten-arogya", "usr-arogya-labtech"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", testId: "lt-cbc", parameterCode: "HB", parameterName: "Haemoglobin", unit: "g/dL", controlLevel: "Level 1 (Normal)", lotNumber: "BIO-QC-26A", targetMean: 13.5, targetSd: 0.3, measuredValue: 13.2, zScore: -1, westgardStatus: "in_control", measuredAt: "2026-04-03T08:00:00.000Z", performedByName: "Harshad Parmar" },
    { ...base3("qc-4", "ten-arogya", "usr-arogya-labtech"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", testId: "lt-cbc", parameterCode: "HB", parameterName: "Haemoglobin", unit: "g/dL", controlLevel: "Level 1 (Normal)", lotNumber: "BIO-QC-26A", targetMean: 13.5, targetSd: 0.3, measuredValue: 14.15, zScore: 2.17, westgardStatus: "warning_1_2s", measuredAt: `${today}T07:45:00.000Z`, performedByName: "Harshad Parmar" }
  ];
  const formularyDrugs = [
    { ...base3("fd-1", "ten-arogya"), code: "PH-DOLO650", genericName: "Paracetamol", brandName: "Dolo 650 (Micro Labs)", manufacturer: "Micro Labs", drugClass: "Analgesic / Antipyretic", allergyGroup: "paracetamol", scheduleClass: "OTC", gstPercent: 12, mrpPaise: 3400, packUnit: "Strip of 15", dispenseUnit: "Tablet", unitsPerPack: 15, unitMrpPaise: 227, reorderLevelUnits: 120, allowGenericSubstitution: true, substituteGroup: "PCM_650", isActive: true },
    { ...base3("fd-2", "ten-arogya"), code: "PH-AUG625", genericName: "Amoxicillin + Clavulanic Acid", brandName: "Augmentin 625 Duo", manufacturer: "GSK India", drugClass: "Beta-lactam Antibiotic", allergyGroup: "penicillin", scheduleClass: "H1", gstPercent: 12, mrpPaise: 22300, packUnit: "Strip of 10", dispenseUnit: "Tablet", unitsPerPack: 10, unitMrpPaise: 2230, reorderLevelUnits: 60, allowGenericSubstitution: true, substituteGroup: "AMOXCLAV_625", isActive: true },
    { ...base3("fd-3", "ten-arogya"), code: "PH-CLAVAM", genericName: "Amoxicillin + Clavulanic Acid", brandName: "Clavam 625 (Alkem)", manufacturer: "Alkem Laboratories", drugClass: "Beta-lactam Antibiotic", allergyGroup: "penicillin", scheduleClass: "H1", gstPercent: 12, mrpPaise: 19800, packUnit: "Strip of 10", dispenseUnit: "Tablet", unitsPerPack: 10, unitMrpPaise: 1980, reorderLevelUnits: 40, allowGenericSubstitution: true, substituteGroup: "AMOXCLAV_625", isActive: true },
    { ...base3("fd-4", "ten-arogya"), code: "PH-AZITH500", genericName: "Azithromycin", brandName: "Azithral 500 (Alembic)", manufacturer: "Alembic Pharma", drugClass: "Macrolide Antibiotic", allergyGroup: "macrolide", scheduleClass: "H1", gstPercent: 12, mrpPaise: 13200, packUnit: "Strip of 5", dispenseUnit: "Tablet", unitsPerPack: 5, unitMrpPaise: 2640, reorderLevelUnits: 50, allowGenericSubstitution: true, substituteGroup: "AZITH_500", isActive: true },
    { ...base3("fd-5", "ten-arogya"), code: "PH-TELMA40", genericName: "Telmisartan", brandName: "Telma 40 (Glenmark)", manufacturer: "Glenmark", drugClass: "ARB Antihypertensive", allergyGroup: "arb", scheduleClass: "H", gstPercent: 12, mrpPaise: 18500, packUnit: "Strip of 15", dispenseUnit: "Tablet", unitsPerPack: 15, unitMrpPaise: 1233, reorderLevelUnits: 90, allowGenericSubstitution: true, substituteGroup: "TELMI_40", isActive: true },
    { ...base3("fd-6", "ten-arogya"), code: "PH-GLYCO500", genericName: "Metformin", brandName: "Glycomet SR 500 (USV)", manufacturer: "USV Private Ltd", drugClass: "Biguanide Antidiabetic", allergyGroup: "biguanide", scheduleClass: "H", gstPercent: 5, mrpPaise: 4800, packUnit: "Strip of 20", dispenseUnit: "Tablet", unitsPerPack: 20, unitMrpPaise: 240, reorderLevelUnits: 150, allowGenericSubstitution: true, substituteGroup: "MET_500SR", isActive: true },
    { ...base3("fd-7", "ten-arogya"), code: "PH-PAN40", genericName: "Pantoprazole", brandName: "Pan 40 (Alkem)", manufacturer: "Alkem Laboratories", drugClass: "PPI", allergyGroup: "ppi", scheduleClass: "H", gstPercent: 12, mrpPaise: 15500, packUnit: "Strip of 15", dispenseUnit: "Tablet", unitsPerPack: 15, unitMrpPaise: 1033, reorderLevelUnits: 100, allowGenericSubstitution: true, substituteGroup: "PANTO_40", isActive: true },
    { ...base3("fd-8", "ten-arogya"), code: "PH-ALPRAX", genericName: "Alprazolam", brandName: "Alprax 0.25 (Torrent)", manufacturer: "Torrent Pharma", drugClass: "Benzodiazepine", allergyGroup: "benzodiazepine", scheduleClass: "H1", gstPercent: 12, mrpPaise: 3200, packUnit: "Strip of 15", dispenseUnit: "Tablet", unitsPerPack: 15, unitMrpPaise: 213, reorderLevelUnits: 30, allowGenericSubstitution: false, isActive: true },
    { ...base3("fd-9", "ten-arogya"), code: "PH-MORPH10", genericName: "Morphine Sulphate Inj", brandName: "Morcontin / Vermor 10 mg", manufacturer: "Modi-Mundi Pharma", drugClass: "Opioid Analgesic", allergyGroup: "opioid", scheduleClass: "X_Narcotic", gstPercent: 5, mrpPaise: 6200, packUnit: "1 mL Ampoule", dispenseUnit: "Ampoule", unitsPerPack: 1, unitMrpPaise: 6200, reorderLevelUnits: 15, allowGenericSubstitution: false, isActive: true },
    { ...base3("fd-10", "ten-arogya"), code: "PH-FENT50", genericName: "Fentanyl Citrate Inj", brandName: "Fendrop 50 mcg/mL", manufacturer: "Sun Pharma", drugClass: "Opioid Analgesic", allergyGroup: "opioid", scheduleClass: "X_Narcotic", gstPercent: 5, mrpPaise: 11500, packUnit: "2 mL Ampoule", dispenseUnit: "Ampoule", unitsPerPack: 1, unitMrpPaise: 11500, reorderLevelUnits: 10, allowGenericSubstitution: false, isActive: true }
  ];
  const stockBatches = [
    // Telmisartan FEFO pair (earlier batch 25 days left, later batch 320 days left)
    { ...base3("sb-1", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "pharmacy", itemType: "drug", drugId: "fd-5", itemCode: "PH-TELMA40", itemName: "Telma 40 (Glenmark)", batchNumber: "TEL-25A", expiryDate: addDaysIso(25), purchaseRatePaise: 850, mrpPaise: 1233, gstPercent: 12, qtyAvailable: 30 },
    { ...base3("sb-2", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "pharmacy", itemType: "drug", drugId: "fd-5", itemCode: "PH-TELMA40", itemName: "Telma 40 (Glenmark)", batchNumber: "TEL-26B", expiryDate: addDaysIso(320), purchaseRatePaise: 860, mrpPaise: 1233, gstPercent: 12, qtyAvailable: 150 },
    // Dolo 650 (50 days near expiry + 400 days)
    { ...base3("sb-3", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "pharmacy", itemType: "drug", drugId: "fd-1", itemCode: "PH-DOLO650", itemName: "Dolo 650 (Micro Labs)", batchNumber: "DOLO-101", expiryDate: addDaysIso(50), purchaseRatePaise: 140, mrpPaise: 227, gstPercent: 12, qtyAvailable: 90 },
    { ...base3("sb-4", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "pharmacy", itemType: "drug", drugId: "fd-1", itemCode: "PH-DOLO650", itemName: "Dolo 650 (Micro Labs)", batchNumber: "DOLO-202", expiryDate: addDaysIso(400), purchaseRatePaise: 145, mrpPaise: 227, gstPercent: 12, qtyAvailable: 300 },
    // Metformin (82 days near expiry)
    { ...base3("sb-5", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "pharmacy", itemType: "drug", drugId: "fd-6", itemCode: "PH-GLYCO500", itemName: "Glycomet SR 500 (USV)", batchNumber: "GLY-88C", expiryDate: addDaysIso(82), purchaseRatePaise: 150, mrpPaise: 240, gstPercent: 5, qtyAvailable: 240 },
    // Azithral low stock (below reorder 50)
    { ...base3("sb-6", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "pharmacy", itemType: "drug", drugId: "fd-4", itemCode: "PH-AZITH500", itemName: "Azithral 500 (Alembic)", batchNumber: "AZT-11", expiryDate: addDaysIso(250), purchaseRatePaise: 1850, mrpPaise: 2640, gstPercent: 12, qtyAvailable: 25 },
    // Clavam 625 (available for substitution if Augmentin out of stock or low)
    { ...base3("sb-7", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "pharmacy", itemType: "drug", drugId: "fd-3", itemCode: "PH-CLAVAM", itemName: "Clavam 625 (Alkem)", batchNumber: "CLV-40", expiryDate: addDaysIso(290), purchaseRatePaise: 1320, mrpPaise: 1980, gstPercent: 12, qtyAvailable: 100 },
    // Pan 40
    { ...base3("sb-8", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "pharmacy", itemType: "drug", drugId: "fd-7", itemCode: "PH-PAN40", itemName: "Pan 40 (Alkem)", batchNumber: "PAN-90", expiryDate: addDaysIso(310), purchaseRatePaise: 620, mrpPaise: 1033, gstPercent: 12, qtyAvailable: 180 },
    // Schedule H1 Alprax & X Narcotic Morphine/Fentanyl
    { ...base3("sb-9", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "pharmacy", itemType: "drug", drugId: "fd-8", itemCode: "PH-ALPRAX", itemName: "Alprax 0.25 (Torrent)", batchNumber: "ALP-19", expiryDate: addDaysIso(270), purchaseRatePaise: 130, mrpPaise: 213, gstPercent: 12, qtyAvailable: 45 },
    { ...base3("sb-10", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "pharmacy", itemType: "drug", drugId: "fd-9", itemCode: "PH-MORPH10", itemName: "Morcontin / Vermor 10 mg", batchNumber: "MOR-07", expiryDate: addDaysIso(360), purchaseRatePaise: 4200, mrpPaise: 6200, gstPercent: 5, qtyAvailable: 20 },
    { ...base3("sb-11", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "pharmacy", itemType: "drug", drugId: "fd-10", itemCode: "PH-FENT50", itemName: "Fendrop 50 mcg/mL", batchNumber: "FEN-03", expiryDate: addDaysIso(380), purchaseRatePaise: 7800, mrpPaise: 11500, gstPercent: 5, qtyAvailable: 12 },
    // Central Store reserve stock
    { ...base3("sb-cs-1", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "central_store", itemType: "drug", drugId: "fd-4", itemCode: "PH-AZITH500", itemName: "Azithral 500 (Alembic)", batchNumber: "AZT-CS-22", expiryDate: addDaysIso(420), purchaseRatePaise: 1820, mrpPaise: 2640, gstPercent: 12, qtyAvailable: 200 },
    { ...base3("sb-cs-2", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "central_store", itemType: "drug", drugId: "fd-1", itemCode: "PH-DOLO650", itemName: "Dolo 650 (Micro Labs)", batchNumber: "DOLO-CS-9", expiryDate: addDaysIso(480), purchaseRatePaise: 138, mrpPaise: 227, gstPercent: 12, qtyAvailable: 600 },
    { ...base3("sb-cs-3", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "central_store", itemType: "consumable", itemCode: "STR-EDTA-1", itemName: "BD Vacutainer EDTA 3 mL (Box/100)", batchNumber: "BD-V44", expiryDate: addDaysIso(540), purchaseRatePaise: 65e3, mrpPaise: 85e3, gstPercent: 12, qtyAvailable: 40 },
    { ...base3("sb-cs-4", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", location: "central_store", itemType: "consumable", itemCode: "STR-GLV-1", itemName: "Nitrile Examination Gloves M (Box/100)", batchNumber: "GLV-18", expiryDate: addDaysIso(600), purchaseRatePaise: 38e3, mrpPaise: 52e3, gstPercent: 12, qtyAvailable: 55 }
  ];
  const narcoticRegister = [
    {
      ...base3("narc-1", "ten-arogya", "usr-arogya-pharm"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      drugId: "fd-8",
      drugName: "Alprax 0.25 (Torrent)",
      scheduleClass: "H1",
      batchNumber: "ALP-19",
      entryType: "receipt",
      refNumber: "OPEN-FY26/001",
      patientOrVendorName: "Gujarat Pharma Distributors Pvt Ltd",
      openingBalance: 0,
      qtyIn: 45,
      qtyOut: 0,
      closingBalance: 45,
      makerId: "usr-arogya-pharm",
      makerName: "Manish Joshi",
      madeAt: SEED_TS3,
      checkerStatus: "verified",
      checkerId: "usr-arogya-pharm2",
      checkerName: "Ritu Dave",
      checkedAt: SEED_TS3,
      checkerNote: "Opening physical count verified"
    },
    {
      ...base3("narc-2", "ten-arogya", "usr-arogya-pharm"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      drugId: "fd-9",
      drugName: "Morcontin / Vermor 10 mg",
      scheduleClass: "X_Narcotic",
      batchNumber: "MOR-07",
      entryType: "receipt",
      refNumber: "OPEN-FY26/002",
      patientOrVendorName: "Medanta Surgicals & Narcotics Agency",
      openingBalance: 0,
      qtyIn: 20,
      qtyOut: 0,
      closingBalance: 20,
      makerId: "usr-arogya-pharm",
      makerName: "Manish Joshi",
      madeAt: SEED_TS3,
      checkerStatus: "verified",
      checkerId: "usr-arogya-pharm2",
      checkerName: "Ritu Dave",
      checkedAt: SEED_TS3,
      checkerNote: "Narcotic vault seal #MV-412 verified"
    },
    {
      ...base3("narc-3", "ten-arogya", "usr-arogya-pharm"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      drugId: "fd-10",
      drugName: "Fendrop 50 mcg/mL",
      scheduleClass: "X_Narcotic",
      batchNumber: "FEN-03",
      entryType: "receipt",
      refNumber: "OPEN-FY26/003",
      patientOrVendorName: "Medanta Surgicals & Narcotics Agency",
      openingBalance: 0,
      qtyIn: 12,
      qtyOut: 0,
      closingBalance: 12,
      makerId: "usr-arogya-pharm",
      makerName: "Manish Joshi",
      madeAt: SEED_TS3,
      checkerStatus: "verified",
      checkerId: "usr-arogya-pharm2",
      checkerName: "Ritu Dave",
      checkedAt: SEED_TS3,
      checkerNote: "Opening narcotic stock matched"
    },
    {
      ...base3("narc-4", "ten-arogya", "usr-arogya-pharm"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      drugId: "fd-3",
      drugName: "Clavam 625 (Alkem)",
      scheduleClass: "H1",
      batchNumber: "CLV-40",
      entryType: "receipt",
      refNumber: "OPEN-FY26/004",
      patientOrVendorName: "Gujarat Pharma Distributors Pvt Ltd",
      openingBalance: 0,
      qtyIn: 100,
      qtyOut: 0,
      closingBalance: 100,
      makerId: "usr-arogya-pharm",
      makerName: "Manish Joshi",
      madeAt: SEED_TS3,
      checkerStatus: "verified",
      checkerId: "usr-arogya-pharm2",
      checkerName: "Ritu Dave",
      checkedAt: SEED_TS3,
      checkerNote: "Schedule H1 antibiotic opening verified"
    },
    {
      ...base3("narc-5", "ten-arogya", "usr-arogya-pharm"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      drugId: "fd-4",
      drugName: "Azithral 500 (Alembic)",
      scheduleClass: "H1",
      batchNumber: "AZT-11",
      entryType: "receipt",
      refNumber: "OPEN-FY26/005",
      patientOrVendorName: "Gujarat Pharma Distributors Pvt Ltd",
      openingBalance: 0,
      qtyIn: 25,
      qtyOut: 0,
      closingBalance: 25,
      makerId: "usr-arogya-pharm",
      makerName: "Manish Joshi",
      madeAt: SEED_TS3,
      checkerStatus: "verified",
      checkerId: "usr-arogya-pharm2",
      checkerName: "Ritu Dave",
      checkedAt: SEED_TS3,
      checkerNote: "Schedule H1 antibiotic opening verified"
    }
  ];
  const vendors = [
    { ...base3("vnd-1", "ten-arogya"), code: "VND-GPD", name: "Gujarat Pharma Distributors Pvt Ltd", gstin: "24AAACG7812K1Z5", drugLicenseNo: "GJ-AHM-20B/21B-8812", contactPerson: "Bhavesh Patel", phone: "9825011900", email: "orders@gujaratpharma.in", city: "Ahmedabad", paymentTermsDays: 30, isActive: true },
    { ...base3("vnd-2", "ten-arogya"), code: "VND-MED", name: "Medanta Surgicals & Narcotics Agency", gstin: "24AABCM4410L1Z2", drugLicenseNo: "GJ-AHM-NDPS-409", contactPerson: "Suresh Shah", phone: "9825022900", email: "supply@medantasurgicals.in", city: "Vadodara", paymentTermsDays: 15, isActive: true },
    { ...base3("vnd-3", "ten-arogya"), code: "VND-DIAG", name: "BioLine Diagnostics Reagents India", gstin: "24AAACB1920P1Z9", drugLicenseNo: "DL-IVD-2026-119", contactPerson: "Kunal Deshmukh", phone: "9825033900", email: "billing@bioline.in", city: "Surat", paymentTermsDays: 45, isActive: true },
    { ...base3("vnd-4", "ten-surya"), code: "VND-PUN1", name: "Sahyadri Medical Supplies", gstin: "27AAACS9912A1Z1", drugLicenseNo: "MH-PUN-20B-7712", contactPerson: "Amol Kulkarni", phone: "9822088100", email: "sales@sahyadrimed.in", city: "Pune", paymentTermsDays: 30, isActive: true }
  ];
  const storeItems = [
    { ...base3("si-1", "ten-arogya"), code: "PH-AZITH500", name: "Azithral 500 (Alembic)", category: "drug", linkedDrugId: "fd-4", unit: "Tablet", reorderLevel: 100, gstPercent: 12 },
    { ...base3("si-2", "ten-arogya"), code: "PH-DOLO650", name: "Dolo 650 (Micro Labs)", category: "drug", linkedDrugId: "fd-1", unit: "Tablet", reorderLevel: 200, gstPercent: 12 },
    { ...base3("si-3", "ten-arogya"), code: "PH-TELMA40", name: "Telma 40 (Glenmark)", category: "drug", linkedDrugId: "fd-5", unit: "Tablet", reorderLevel: 120, gstPercent: 12 },
    { ...base3("si-4", "ten-arogya"), code: "STR-EDTA-1", name: "BD Vacutainer EDTA 3 mL (Box/100)", category: "lab_reagent", unit: "Box", reorderLevel: 15, gstPercent: 12 },
    { ...base3("si-5", "ten-arogya"), code: "STR-GLV-1", name: "Nitrile Examination Gloves M (Box/100)", category: "surgical_consumable", unit: "Box", reorderLevel: 20, gstPercent: 12 }
  ];
  const indents = [
    {
      ...base3("ind-seed-1", "ten-arogya", "usr-arogya-pharm"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      indentNumber: "IND-AHM/2026-27/00001",
      departmentName: "Pharmacy",
      requestedByName: "Manish Joshi",
      status: "submitted",
      items: [
        { itemId: "si-1", itemCode: "PH-AZITH500", itemName: "Azithral 500 (Alembic)", requestedQty: 50, approvedQty: 0, issuedQty: 0 }
      ]
    }
  ];
  const purchaseOrders = [
    {
      ...base3("po-seed-1", "ten-arogya", "usr-arogya-store"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      poNumber: "PO-AHM/2026-27/00001",
      vendorId: "vnd-1",
      vendorName: "Gujarat Pharma Distributors Pvt Ltd",
      status: "approved",
      items: [
        { itemId: "si-2", itemCode: "PH-DOLO650", itemName: "Dolo 650 (Micro Labs)", qtyOrdered: 300, qtyReceived: 0, unitCostPaise: 140, gstPercent: 12 }
      ],
      totalPaise: Math.round(300 * 140 * 1.12),
      approvedBy: "usr-arogya-admin",
      approvedByName: "Meera Trivedi",
      approvedAt: SEED_TS3
    }
  ];
  return {
    labTestCatalog,
    labWorkOrders,
    labReportVersions,
    labQcEntries,
    formularyDrugs,
    stockBatches,
    pharmacyDispenses: [],
    pharmacyReturns: [],
    narcoticRegister,
    vendors,
    storeItems,
    indents,
    purchaseOrders,
    grns: [],
    stockAdjustments: [],
    stockTakes: []
  };
}

// src/api/seedBillingInsurance.ts
var SEED_TS4 = "2026-04-02T10:00:00.000Z";
function base4(id, tenantId, createdBy = "usr-arogya-billing") {
  return {
    id,
    tenantId,
    createdAt: SEED_TS4,
    createdBy,
    updatedAt: SEED_TS4,
    updatedBy: createdBy,
    version: 1,
    deletedAt: null
  };
}
function buildStep5SeedData(patients) {
  const p1 = patients.find((p) => p.id === "pat-arogya-1");
  const p2 = patients.find((p) => p.id === "pat-arogya-2");
  const p3 = patients.find((p) => p.id === "pat-arogya-3");
  const p4 = patients.find((p) => p.id === "pat-arogya-4");
  const p5 = patients.find((p) => p.id === "pat-arogya-5");
  const p7 = patients.find((p) => p.id === "pat-arogya-7");
  const p8 = patients.find((p) => p.id === "pat-arogya-8");
  const p9 = patients.find((p) => p.id === "pat-arogya-9");
  const ps1 = patients.find((p) => p.id === "pat-surya-1");
  const packages = [
    {
      ...base4("pkg-del-std", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      code: "PKG-OBG-DEL",
      name: "Normal Delivery Package (3 Days Stay)",
      schemeType: "hospital_package",
      isUnverifiedPlaceholder: false,
      packagePricePaise: 38e5,
      gstPercent: 0,
      stayDaysIncluded: 3,
      inclusions: [
        "Labour Room & Delivery Suite Charges",
        "General Ward / Twin Sharing Bed (3 Days)",
        "Obstetrician & Duty Paediatrician Visits",
        "Routine Delivery Consumables & Sutures"
      ],
      exclusions: [
        "Epidural Analgesia Catheter",
        "Blood Products & Cross-Match",
        "NICU Stay beyond 24 hours"
      ],
      isActive: true
    },
    {
      ...base4("pkg-lap-chole", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      code: "PKG-SURG-LC",
      name: "Laparoscopic Cholecystectomy Package",
      schemeType: "hospital_package",
      isUnverifiedPlaceholder: false,
      packagePricePaise: 62e5,
      gstPercent: 0,
      stayDaysIncluded: 2,
      inclusions: [
        "OT Theatre & Laparoscopy Equipment Charges",
        "Surgeon & Anaesthetist Fees",
        "Twin Sharing Room (2 Days)"
      ],
      exclusions: [
        "ERCP / CBD Exploration",
        "Histopathology Biopsy",
        "ICU Stay or Special Implants"
      ],
      isActive: true
    },
    {
      ...base4("pkg-pmjay-ptca", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      code: "PMJAY-MC-014",
      name: "PTCA Single Stent Package (PM-JAY Placeholder)",
      schemeType: "pmjay_unverified",
      isUnverifiedPlaceholder: true,
      disclaimerNote: "UNVERIFIED PLACEHOLDER \u2014 Verify official NHA HBP 2.2 / PM-JAY tariff & exclusions before clinical billing.",
      packagePricePaise: 85e5,
      gstPercent: 0,
      stayDaysIncluded: 3,
      inclusions: ["Cath Lab Procedure", "Single DES Stent (Capped)", "Cardiac ICU (3 Days)"],
      exclusions: ["Additional Stents", "IVUS / FFR Diagnostics", "Post-discharge Medication"],
      isActive: true
    },
    {
      ...base4("pkg-state-cat", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      code: "STATE-OPH-002",
      name: "Phaco Cataract Surgery (State Scheme Placeholder)",
      schemeType: "state_scheme_unverified",
      isUnverifiedPlaceholder: true,
      disclaimerNote: "UNVERIFIED PLACEHOLDER \u2014 Verify official State Health Scheme package tariff schedule before live claim.",
      packagePricePaise: 185e4,
      gstPercent: 0,
      stayDaysIncluded: 1,
      inclusions: ["Daycare OT", "Standard Foldable IOL", "Surgeon Fee"],
      exclusions: ["Premium Toric / Multifocal IOL", "General Anaesthesia"],
      isActive: true
    },
    {
      ...base4("pkg-surya-cabg", "ten-surya", "usr-surya-owner"),
      hospitalId: "hosp-surya-1",
      code: "PMJAY-CTVS-01",
      name: "CABG Standard Package (PM-JAY Placeholder)",
      schemeType: "pmjay_unverified",
      isUnverifiedPlaceholder: true,
      disclaimerNote: "UNVERIFIED PLACEHOLDER \u2014 Verify official NHA / State HBP tariff before billing.",
      packagePricePaise: 135e5,
      gstPercent: 0,
      stayDaysIncluded: 7,
      inclusions: ["OT & Perfusion", "Cardiac ICU 4 Days", "Ward 3 Days"],
      exclusions: ["IABP Support", "Prolonged Ventilator > 48h"],
      isActive: true
    }
  ];
  const ipdStays = [
    {
      ...base4("stay-ahm-leak-1", "ten-arogya", "usr-arogya-nurse"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      ipdNumber: "IPD-AHM/2026-27/00101",
      patientId: p2.id,
      patientName: p2.fullName,
      patientUhid: p2.uhid,
      doctorId: "usr-arogya-doc3",
      doctorName: "Dr. Siddharth Nair",
      wardName: "Cardiac ICU",
      bedCode: "AHM-ICU-01",
      dailyBedRatePaise: 85e4,
      // ₹8,500/day
      admissionDate: "2026-04-06",
      expectedLosDays: 4,
      // Only 2 bed days billed -> Leak 1 (2 missing days = ₹17,000)
      administeredDrugs: [
        {
          drugName: "Inj Ceftriaxone 1g IV Vial",
          qtyAdministered: 6,
          sourceRef: "ipd_mar:IPD-101:ceftriaxone",
          // Unbilled -> Leak 2
          unitPricePaise: 18500
        },
        {
          drugName: "Inj Pantoprazole 40mg IV Vial",
          qtyAdministered: 4,
          sourceRef: "ipd_mar:IPD-101:panto",
          // Billed cleanly
          unitPricePaise: 9500
        }
      ],
      performedProcedures: [
        {
          procedureName: "Central Venous Line Insertion",
          requiredConsumables: [
            {
              name: "Triple Lumen CVC Kit + Sterile Drape Pack",
              qty: 1,
              sourceRef: "ipd_cons:IPD-101:cvc-kit",
              // Unbilled -> Leak 3
              unitPricePaise: 32e4
            }
          ]
        }
      ],
      orderedInvestigations: [
        {
          testName: "D-Dimer Quantitative",
          sourceRef: "ipd_inv:IPD-101:ddimer",
          // Unbilled -> Leak 4
          unitPricePaise: 14e4
        },
        {
          testName: "Complete Blood Count (CBC)",
          sourceRef: "ipd_inv:IPD-101:cbc",
          // Billed cleanly
          unitPricePaise: 45e3
        }
      ],
      status: "ready_for_discharge"
    },
    {
      ...base4("stay-ahm-clean-2", "ten-arogya", "usr-arogya-nurse"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      ipdNumber: "IPD-AHM/2026-27/00102",
      patientId: p7.id,
      patientName: p7.fullName,
      patientUhid: p7.uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      wardName: "Sardar General Ward",
      bedCode: "AHM-GW-01",
      dailyBedRatePaise: 18e4,
      admissionDate: "2026-04-08",
      expectedLosDays: 2,
      administeredDrugs: [],
      performedProcedures: [],
      orderedInvestigations: [
        {
          testName: "Liver Function Test (LFT)",
          sourceRef: "ipd_inv:IPD-102:lft",
          unitPricePaise: 95e3
        }
      ],
      status: "admitted"
    }
  ];
  const extraCharges = [
    {
      ...base4("chg-ipd-101-bed", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: p2.id,
      sourceRef: "ipd_bed:IPD-AHM/2026-27/00101:d1-2",
      serviceId: "srv-ten-arogya-40",
      serviceName: "Cardiac ICU Bed Charges (Days 1-2)",
      category: "room_bed",
      doctorId: "usr-arogya-doc3",
      doctorName: "Dr. Siddharth Nair",
      priceList: "tpa",
      quantity: 2,
      unitPricePaise: 85e4,
      gstPercent: 0,
      totalPaise: 17e5,
      description: "Days 1-2 Cardiac ICU stay (Days 3-4 missed deliberately for leak audit)",
      status: "billed",
      billingDocId: "bill-ipd-tpa-1"
    },
    {
      ...base4("chg-ipd-101-panto", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: p2.id,
      sourceRef: "ipd_mar:IPD-101:panto",
      serviceId: "srv-ten-arogya-34",
      serviceName: "Inj Pantoprazole 40mg IV Vial",
      category: "pharmacy",
      doctorId: "usr-arogya-doc3",
      doctorName: "Dr. Siddharth Nair",
      priceList: "tpa",
      quantity: 4,
      unitPricePaise: 9500,
      gstPercent: 12,
      totalPaise: 42560,
      description: "MAR IV drug administration",
      status: "billed",
      billingDocId: "bill-ipd-tpa-1"
    },
    {
      ...base4("chg-ipd-101-cbc", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: p2.id,
      sourceRef: "ipd_inv:IPD-101:cbc",
      serviceId: "srv-ten-arogya-8",
      serviceName: "Complete Blood Count (CBC)",
      category: "laboratory",
      doctorId: "usr-arogya-doc3",
      doctorName: "Dr. Siddharth Nair",
      priceList: "tpa",
      quantity: 1,
      unitPricePaise: 45e3,
      gstPercent: 0,
      totalPaise: 45e3,
      description: "IPD Lab Investigation",
      status: "billed",
      billingDocId: "bill-ipd-tpa-1"
    },
    {
      ...base4("chg-ipd-102-bed", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: p7.id,
      sourceRef: "ipd_bed:IPD-AHM/2026-27/00102:d1-2",
      serviceId: "srv-ten-arogya-37",
      serviceName: "Sardar General Ward Bed Charges (Days 1-2)",
      category: "room_bed",
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      priceList: "tpa",
      quantity: 2,
      unitPricePaise: 18e4,
      gstPercent: 0,
      totalPaise: 36e4,
      description: "Complete 2-day ward stay billed",
      status: "billed",
      billingDocId: "bill-ipd-tpa-2"
    },
    {
      ...base4("chg-ipd-102-lft", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: p7.id,
      sourceRef: "ipd_inv:IPD-102:lft",
      serviceId: "srv-ten-arogya-9",
      serviceName: "Liver Function Test (LFT)",
      category: "laboratory",
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      priceList: "tpa",
      quantity: 1,
      unitPricePaise: 95e3,
      gstPercent: 0,
      totalPaise: 95e3,
      description: "IPD Lab Investigation",
      status: "billed",
      billingDocId: "bill-ipd-tpa-2"
    },
    {
      ...base4("chg-opd-unbilled-1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: p5.id,
      sourceRef: "opd_consult:seed:p5:01",
      serviceId: "srv-ten-arogya-1",
      serviceName: "OPD Consultation \u2014 General Medicine (First Visit)",
      category: "consultation",
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      priceList: "cash",
      quantity: 1,
      unitPricePaise: 6e4,
      gstPercent: 0,
      totalPaise: 6e4,
      description: "OPD visit consultation fee",
      status: "unbilled"
    },
    {
      ...base4("chg-opd-unbilled-2", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: p5.id,
      sourceRef: "ord_lab:seed:p5:lipid",
      serviceId: "srv-ten-arogya-11",
      serviceName: "Fasting Lipid Profile",
      category: "laboratory",
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      priceList: "cash",
      quantity: 1,
      unitPricePaise: 75e3,
      gstPercent: 0,
      totalPaise: 75e3,
      description: "Lab order Lipid Profile",
      status: "unbilled"
    }
  ];
  const older35 = new Date(Date.now() - 35 * 864e5).toISOString();
  const older68 = new Date(Date.now() - 68 * 864e5).toISOString();
  const billingDocuments = [
    {
      ...base4("bill-opd-1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      billNumber: "OPD-AHM/2026-27/00001",
      seriesType: "opd",
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      payerClass: "cash",
      billedAt: "2026-04-04T10:15:00.000Z",
      dueDate: "2026-04-19",
      status: "paid",
      lines: [
        {
          id: "bln-s-1",
          serviceId: "srv-ten-arogya-1",
          serviceName: "OPD Consultation \u2014 General Medicine (First Visit)",
          category: "consultation",
          doctorId: "usr-arogya-doc1",
          doctorName: "Dr. Kavita Deshmukh",
          quantity: 1,
          unitPricePaise: 6e4,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 6e4,
          gstPaise: 0,
          lineTotalPaise: 6e4
        },
        {
          id: "bln-s-2",
          serviceId: "srv-ten-arogya-23",
          serviceName: "Digital X-Ray Chest PA View",
          category: "radiology",
          doctorId: "usr-arogya-doc1",
          doctorName: "Dr. Kavita Deshmukh",
          quantity: 1,
          unitPricePaise: 45e3,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 45e3,
          gstPaise: 0,
          lineTotalPaise: 45e3
        }
      ],
      grossPaise: 105e3,
      discountPaise: 0,
      taxablePaise: 105e3,
      gstPaise: 0,
      netPayablePaise: 105e3,
      paidPaise: 105e3,
      refundedPaise: 0,
      balanceDuePaise: 0,
      tpaReceivablePaise: 0
    },
    {
      ...base4("bill-pharm-1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      billNumber: "PHB-AHM/2026-27/00001",
      seriesType: "pharmacy",
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      payerClass: "cash",
      billedAt: older35,
      dueDate: older35.slice(0, 10),
      status: "issued",
      lines: [
        {
          id: "bln-s-3",
          serviceId: "drug-clavam",
          serviceName: "Tab Clavam 625 (Strip of 10)",
          category: "pharmacy",
          quantity: 2,
          unitPricePaise: 24e3,
          discountPaise: 0,
          gstPercent: 12,
          taxablePaise: 48e3,
          gstPaise: 5760,
          lineTotalPaise: 53760
        }
      ],
      grossPaise: 48e3,
      discountPaise: 0,
      taxablePaise: 48e3,
      gstPaise: 5760,
      netPayablePaise: 53760,
      paidPaise: 0,
      refundedPaise: 0,
      balanceDuePaise: 53760,
      tpaReceivablePaise: 0
    },
    {
      ...base4("bill-corp-1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      billNumber: "OPD-AHM/2026-27/00002",
      seriesType: "opd",
      patientId: p3.id,
      patientName: p3.fullName,
      patientUhid: p3.uhid,
      payerClass: "corporate",
      billedAt: older68,
      dueDate: older68.slice(0, 10),
      status: "issued",
      lines: [
        {
          id: "bln-s-4",
          serviceId: "srv-ten-arogya-26",
          serviceName: "CT Scan Brain Plain (Non-Contrast)",
          category: "radiology",
          doctorId: "usr-arogya-doc3",
          doctorName: "Dr. Siddharth Nair",
          quantity: 1,
          unitPricePaise: 32e4,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 32e4,
          gstPaise: 0,
          lineTotalPaise: 32e4
        }
      ],
      grossPaise: 32e4,
      discountPaise: 0,
      taxablePaise: 32e4,
      gstPaise: 0,
      netPayablePaise: 32e4,
      paidPaise: 0,
      refundedPaise: 0,
      balanceDuePaise: 32e4,
      tpaReceivablePaise: 0
    },
    {
      ...base4("bill-ipd-tpa-1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      billNumber: "IPB-AHM/2026-27/00001",
      seriesType: "ipd_interim",
      patientId: p2.id,
      patientName: p2.fullName,
      patientUhid: p2.uhid,
      payerClass: "tpa",
      billedAt: "2026-04-08T14:00:00.000Z",
      dueDate: "2026-04-23",
      status: "issued",
      lines: [
        {
          id: "bln-s-5",
          chargeId: "chg-ipd-101-bed",
          serviceId: "srv-ten-arogya-40",
          serviceName: "Cardiac ICU Bed Charges (Days 1-2)",
          category: "room_bed",
          doctorId: "usr-arogya-doc3",
          doctorName: "Dr. Siddharth Nair",
          quantity: 2,
          unitPricePaise: 85e4,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 17e5,
          gstPaise: 0,
          lineTotalPaise: 17e5
        },
        {
          id: "bln-s-6",
          serviceId: "srv-ten-arogya-36",
          serviceName: "Coronary Angiography (Radial Route)",
          category: "procedure",
          doctorId: "usr-arogya-doc3",
          doctorName: "Dr. Siddharth Nair",
          quantity: 1,
          unitPricePaise: 2462440,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 2462440,
          gstPaise: 0,
          lineTotalPaise: 2462440
        },
        {
          id: "bln-s-7",
          chargeId: "chg-ipd-101-panto",
          serviceId: "srv-ten-arogya-34",
          serviceName: "Inj Pantoprazole 40mg IV Vial",
          category: "pharmacy",
          doctorId: "usr-arogya-doc3",
          doctorName: "Dr. Siddharth Nair",
          quantity: 4,
          unitPricePaise: 9500,
          discountPaise: 0,
          gstPercent: 12,
          taxablePaise: 38e3,
          gstPaise: 4560,
          lineTotalPaise: 42560
        },
        {
          id: "bln-s-8",
          chargeId: "chg-ipd-101-cbc",
          serviceId: "srv-ten-arogya-8",
          serviceName: "Complete Blood Count (CBC)",
          category: "laboratory",
          doctorId: "usr-arogya-doc3",
          doctorName: "Dr. Siddharth Nair",
          quantity: 1,
          unitPricePaise: 45e3,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 45e3,
          gstPaise: 0,
          lineTotalPaise: 45e3
        }
      ],
      grossPaise: 4245440,
      discountPaise: 0,
      taxablePaise: 4245440,
      gstPaise: 4560,
      netPayablePaise: 425e4,
      paidPaise: 0,
      refundedPaise: 0,
      balanceDuePaise: 425e4,
      tpaReceivablePaise: 425e4,
      claimId: "clm-ahm-2"
    },
    {
      ...base4("bill-ipd-tpa-2", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      billNumber: "IPB-AHM/2026-27/00002",
      seriesType: "ipd_final",
      patientId: p7.id,
      patientName: p7.fullName,
      patientUhid: p7.uhid,
      payerClass: "tpa",
      billedAt: "2026-04-09T11:30:00.000Z",
      dueDate: "2026-04-24",
      status: "issued",
      lines: [
        {
          id: "bln-s-9",
          chargeId: "chg-ipd-102-bed",
          serviceId: "srv-ten-arogya-37",
          serviceName: "Sardar General Ward Bed Charges (Days 1-2)",
          category: "room_bed",
          doctorId: "usr-arogya-doc1",
          doctorName: "Dr. Kavita Deshmukh",
          quantity: 2,
          unitPricePaise: 18e4,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 36e4,
          gstPaise: 0,
          lineTotalPaise: 36e4
        },
        {
          id: "bln-s-10",
          chargeId: "chg-ipd-102-lft",
          serviceId: "srv-ten-arogya-9",
          serviceName: "Liver Function Test (LFT)",
          category: "laboratory",
          doctorId: "usr-arogya-doc1",
          doctorName: "Dr. Kavita Deshmukh",
          quantity: 1,
          unitPricePaise: 95e3,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 95e3,
          gstPaise: 0,
          lineTotalPaise: 95e3
        },
        {
          id: "bln-s-11",
          serviceId: "srv-ten-arogya-33",
          serviceName: "Inpatient Medical Management & Ward Procedures",
          category: "procedure",
          doctorId: "usr-arogya-doc1",
          doctorName: "Dr. Kavita Deshmukh",
          quantity: 1,
          unitPricePaise: 2385e3,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 2385e3,
          gstPaise: 0,
          lineTotalPaise: 2385e3
        }
      ],
      grossPaise: 284e4,
      discountPaise: 0,
      taxablePaise: 284e4,
      gstPaise: 0,
      netPayablePaise: 284e4,
      paidPaise: 0,
      refundedPaise: 0,
      balanceDuePaise: 284e4,
      tpaReceivablePaise: 284e4,
      claimId: "clm-ahm-3"
    }
  ];
  const deposits = [
    {
      ...base4("dep-seed-1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      receiptNumber: "RCPT-AHM/2026-27/00002",
      patientId: p2.id,
      patientName: p2.fullName,
      patientUhid: p2.uhid,
      originalAmountPaise: 15e5,
      balanceRemainingPaise: 15e5,
      mode: "upi",
      referenceNumber: "UPI4199823110",
      collectedByName: "Sneha Chawla",
      collectedAt: "2026-04-06T09:30:00.000Z"
    }
  ];
  const paymentRecords = [
    {
      ...base4("pay-seed-1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      receiptNumber: "RCPT-AHM/2026-27/00001",
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      billId: "bill-opd-1",
      billNumber: "OPD-AHM/2026-27/00001",
      kind: "bill_payment",
      splits: [
        { mode: "cash", amountPaise: 5e4 },
        { mode: "upi", amountPaise: 55e3, referenceNumber: "UPI4198221044" }
      ],
      totalAmountPaise: 105e3,
      collectedBy: "usr-arogya-billing",
      collectedByName: "Sneha Chawla",
      collectedAt: "2026-04-04T10:20:00.000Z",
      notes: "Split Cash + UPI settlement at OPD billing counter"
    },
    {
      ...base4("pay-seed-2", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      receiptNumber: "RCPT-AHM/2026-27/00002",
      patientId: p2.id,
      patientName: p2.fullName,
      patientUhid: p2.uhid,
      kind: "advance_deposit",
      splits: [{ mode: "upi", amountPaise: 15e5, referenceNumber: "UPI4199823110" }],
      totalAmountPaise: 15e5,
      collectedBy: "usr-arogya-billing",
      collectedByName: "Sneha Chawla",
      collectedAt: "2026-04-06T09:30:00.000Z",
      notes: "IPD Advance Security Deposit"
    }
  ];
  const discountRequests = [
    {
      ...base4("dsc-seed-1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: p3.id,
      patientName: p3.fullName,
      patientUhid: p3.uhid,
      grossPaise: 32e4,
      requestedDiscountPaise: 48e3,
      discountPercent: 15,
      reasonCode: "senior_citizen",
      reasonNote: "Senior citizen corporate hardship waiver requested (>10% needs supervisor)",
      status: "pending_approval",
      requestedBy: "usr-arogya-billing",
      requestedByName: "Sneha Chawla"
    }
  ];
  const refundRequests = [
    {
      ...base4("ref-seed-1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      refundNumber: "REF-AHM/2026-27/00001",
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      billId: "bill-opd-1",
      billNumber: "OPD-AHM/2026-27/00001",
      amountPaise: 45e3,
      mode: "upi",
      reason: "X-Ray Chest cancelled prior to imaging; awaiting second approver",
      status: "pending_approval",
      requestedBy: "usr-arogya-billing",
      requestedByName: "Sneha Chawla",
      requestedAt: "2026-04-09T12:00:00.000Z"
    }
  ];
  const creditNotes = [];
  const cashierClosings = [];
  const payers = [
    {
      ...base4("pyr-medi", "ten-arogya", "usr-arogya-tpa"),
      code: "MEDI-TPA",
      name: "Medi Assist India TPA Pvt Ltd",
      payerType: "tpa",
      isUnverifiedScheme: false,
      irdaiRegNo: "IRDAI-TPA-003",
      contactEmail: "cashless@mediassist.in",
      tollFree: "1800-419-9493",
      tatPreAuthHours: 4,
      tatSettlementDays: 21,
      requiredChecklistItems: [
        "Signed Pre-Auth Form",
        "Aadhaar & TPA E-Card Copy",
        "Admission Note & Clinical Summary",
        "Itemised Interim / Final Bill",
        "Discharge Summary & Lab Reports"
      ],
      isActive: true
    },
    {
      ...base4("pyr-star", "ten-arogya", "usr-arogya-tpa"),
      code: "STAR-HLT",
      name: "Star Health & Allied Insurance Co.",
      payerType: "insurer",
      isUnverifiedScheme: false,
      irdaiRegNo: "IRDAI-129",
      contactEmail: "claims@starhealth.in",
      tollFree: "1800-425-2255",
      tatPreAuthHours: 3,
      tatSettlementDays: 15,
      requiredChecklistItems: [
        "Star Cashless Pre-Auth Request",
        "Policy Copy & Photo ID",
        "Indoor Case Papers & Vitals Chart",
        "Final Detailed Bill & Pharmacy Breakup"
      ],
      isActive: true
    },
    {
      ...base4("pyr-hdfc", "ten-arogya", "usr-arogya-tpa"),
      code: "HDFC-ERG",
      name: "HDFC ERGO General Insurance",
      payerType: "insurer",
      isUnverifiedScheme: false,
      irdaiRegNo: "IRDAI-146",
      contactEmail: "healthclaims@hdfcergo.com",
      tollFree: "1800-266-0700",
      tatPreAuthHours: 4,
      tatSettlementDays: 18,
      requiredChecklistItems: [
        "Pre-Auth Form",
        "KYC & Policy Certificate",
        "Diagnostic Investigation Reports",
        "Signed Discharge Summary & Final Bill"
      ],
      isActive: true
    },
    {
      ...base4("pyr-pmjay", "ten-arogya", "usr-arogya-tpa"),
      code: "PMJAY-PH",
      name: "PM-JAY Ayushman Bharat [UNVERIFIED PLACEHOLDER]",
      payerType: "pmjay_unverified",
      isUnverifiedScheme: true,
      contactEmail: "tms-demo@unverified-placeholder.local",
      tollFree: "14555",
      tatPreAuthHours: 6,
      tatSettlementDays: 30,
      requiredChecklistItems: [
        "PM-JAY Beneficiary e-Card (Demo Field)",
        "Pre-Auth Clinical Photo & Consent",
        "HBP Package Selection [UNVERIFIED]",
        "Discharge Summary & Post-Op Photo"
      ],
      isActive: true
    },
    {
      ...base4("pyr-state", "ten-arogya", "usr-arogya-tpa"),
      code: "STATE-MA",
      name: "State Health Assurance Scheme [UNVERIFIED PLACEHOLDER]",
      payerType: "state_scheme_unverified",
      isUnverifiedScheme: true,
      contactEmail: "state-demo@unverified-placeholder.local",
      tollFree: "1800-233-1022",
      tatPreAuthHours: 8,
      tatSettlementDays: 30,
      requiredChecklistItems: [
        "State Scheme Ration / Family Card",
        "Pre-Auth Clinical Note",
        "Unverified Scheme Package Declaration"
      ],
      isActive: true
    },
    {
      ...base4("pyr-surya-star", "ten-surya", "usr-surya-owner"),
      code: "STAR-PUN",
      name: "Star Health Cardiac Care",
      payerType: "insurer",
      isUnverifiedScheme: false,
      irdaiRegNo: "IRDAI-129",
      contactEmail: "claims@starhealth.in",
      tollFree: "1800-425-2255",
      tatPreAuthHours: 3,
      tatSettlementDays: 15,
      requiredChecklistItems: ["Pre-Auth Form", "Cath Lab Report", "Final Bill"],
      isActive: true
    }
  ];
  const insurancePolicies = [
    {
      ...base4("pol-ahm-1", "ten-arogya", "usr-arogya-tpa"),
      patientId: p2.id,
      patientName: p2.fullName,
      patientUhid: p2.uhid,
      payerId: "pyr-medi",
      payerName: "Medi Assist India TPA Pvt Ltd",
      policyNumber: "MA-GJ-2026-88412",
      memberIdCard: "MAID-9920144",
      sumInsuredPaise: 5e7,
      // ₹5,00,000
      balanceAvailablePaise: 465e5,
      validFrom: "2026-01-01",
      validTo: "2026-12-31",
      eligibilityStatus: "verified_eligible",
      eligibilityCheckedAt: "2026-04-06T09:00:00.000Z",
      eligibilityRemarks: "Cashless ICU & Cardiology cover verified active."
    },
    {
      ...base4("pol-ahm-2", "ten-arogya", "usr-arogya-tpa"),
      patientId: p7.id,
      patientName: p7.fullName,
      patientUhid: p7.uhid,
      payerId: "pyr-star",
      payerName: "Star Health & Allied Insurance Co.",
      policyNumber: "SH-1122-449081",
      memberIdCard: "STAR-7741209",
      sumInsuredPaise: 3e7,
      // ₹3,00,000
      balanceAvailablePaise: 3e7,
      validFrom: "2025-11-01",
      validTo: "2026-10-31",
      eligibilityStatus: "verified_eligible",
      eligibilityCheckedAt: "2026-04-08T10:00:00.000Z",
      eligibilityRemarks: "Family Floater active; no waiting period."
    },
    {
      ...base4("pol-ahm-3", "ten-arogya", "usr-arogya-tpa"),
      patientId: p4.id,
      patientName: p4.fullName,
      patientUhid: p4.uhid,
      payerId: "pyr-pmjay",
      payerName: "PM-JAY Ayushman Bharat [UNVERIFIED PLACEHOLDER]",
      policyNumber: "PMJAY-GJ-4401928",
      memberIdCard: "AB-HHID-882190",
      sumInsuredPaise: 5e7,
      balanceAvailablePaise: 5e7,
      validFrom: "2026-01-01",
      validTo: "2026-12-31",
      eligibilityStatus: "pending"
    },
    {
      ...base4("pol-ahm-4", "ten-arogya", "usr-arogya-tpa"),
      patientId: p8.id,
      patientName: p8.fullName,
      patientUhid: p8.uhid,
      payerId: "pyr-hdfc",
      payerName: "HDFC ERGO General Insurance",
      policyNumber: "HE-90012-3318",
      memberIdCard: "HDFC-663210",
      sumInsuredPaise: 4e7,
      balanceAvailablePaise: 4e7,
      validFrom: "2026-01-01",
      validTo: "2026-12-31",
      eligibilityStatus: "verified_eligible"
    },
    {
      ...base4("pol-ahm-5", "ten-arogya", "usr-arogya-tpa"),
      patientId: p9.id,
      patientName: p9.fullName,
      patientUhid: p9.uhid,
      payerId: "pyr-medi",
      payerName: "Medi Assist India TPA Pvt Ltd",
      policyNumber: "MA-GJ-2026-77102",
      memberIdCard: "MAID-5519022",
      sumInsuredPaise: 3e7,
      balanceAvailablePaise: 2805e4,
      validFrom: "2026-01-01",
      validTo: "2026-12-31",
      eligibilityStatus: "verified_eligible"
    },
    {
      ...base4("pol-surya-1", "ten-surya", "usr-surya-owner"),
      patientId: ps1.id,
      patientName: ps1.fullName,
      patientUhid: ps1.uhid,
      payerId: "pyr-surya-star",
      payerName: "Star Health Cardiac Care",
      policyNumber: "SH-PUN-88120",
      memberIdCard: "STAR-PUN-1102",
      sumInsuredPaise: 5e7,
      balanceAvailablePaise: 5e7,
      validFrom: "2026-01-01",
      validTo: "2026-12-31",
      eligibilityStatus: "verified_eligible"
    }
  ];
  const insuranceClaims = [
    {
      ...base4("clm-ahm-1", "ten-arogya", "usr-arogya-tpa"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      claimNumber: "CLM-AHM/2026-27/00001",
      patientId: p4.id,
      patientName: p4.fullName,
      patientUhid: p4.uhid,
      policyId: "pol-ahm-3",
      payerId: "pyr-pmjay",
      payerName: "PM-JAY Ayushman Bharat [UNVERIFIED PLACEHOLDER]",
      policyNumber: "PMJAY-GJ-4401928",
      packageId: "pkg-pmjay-ptca",
      packageName: "PTCA Single Stent Package (PM-JAY Placeholder)",
      clinicalSummaryForClaim: "Acute coronary syndrome evaluated for single-vessel PTCA; provisional PM-JAY placeholder tariff.",
      estimatedAmountPaise: 85e5,
      preAuthApprovedPaise: 0,
      claimedAmountPaise: 0,
      approvedAmountPaise: 0,
      settledAmountPaise: 0,
      deductionDisallowedPaise: 0,
      tdsPaise: 0,
      status: "pre_auth_requested",
      checklist: [
        { id: "chk-1", label: "PM-JAY Beneficiary e-Card (Demo Field)", mandatory: true, uploaded: true, documentRef: "PMJ-ECARD-441", uploadedAt: SEED_TS4 },
        { id: "chk-2", label: "Pre-Auth Clinical Photo & Consent", mandatory: true, uploaded: true, documentRef: "PMJ-CONS-441", uploadedAt: SEED_TS4 },
        { id: "chk-3", label: "HBP Package Selection [UNVERIFIED]", mandatory: true, uploaded: true, documentRef: "PMJ-HBP-014", uploadedAt: SEED_TS4 },
        { id: "chk-4", label: "Discharge Summary & Post-Op Photo", mandatory: true, uploaded: false }
      ],
      completenessScore: 75,
      enhancements: [],
      preAuthRequestedAt: "2026-04-09T09:00:00.000Z",
      reconciledToBill: false
    },
    {
      ...base4("clm-ahm-2", "ten-arogya", "usr-arogya-tpa"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      claimNumber: "CLM-AHM/2026-27/00002",
      patientId: p2.id,
      patientName: p2.fullName,
      patientUhid: p2.uhid,
      policyId: "pol-ahm-1",
      payerId: "pyr-medi",
      payerName: "Medi Assist India TPA Pvt Ltd",
      policyNumber: "MA-GJ-2026-88412",
      billId: "bill-ipd-tpa-1",
      billNumber: "IPB-AHM/2026-27/00001",
      clinicalSummaryForClaim: "Unstable angina \u2014 Cardiac ICU admission and radial coronary angiography.",
      estimatedAmountPaise: 35e5,
      preAuthApprovedPaise: 35e5,
      claimedAmountPaise: 425e4,
      approvedAmountPaise: 0,
      settledAmountPaise: 0,
      deductionDisallowedPaise: 0,
      tdsPaise: 0,
      status: "pre_auth_approved",
      checklist: [
        { id: "chk-1", label: "Signed Pre-Auth Form", mandatory: true, uploaded: true, documentRef: "MA-PA-101", uploadedAt: SEED_TS4 },
        { id: "chk-2", label: "Aadhaar & TPA E-Card Copy", mandatory: true, uploaded: true, documentRef: "MA-KYC-101", uploadedAt: SEED_TS4 },
        { id: "chk-3", label: "Admission Note & Clinical Summary", mandatory: true, uploaded: true, documentRef: "MA-ADM-101", uploadedAt: SEED_TS4 },
        { id: "chk-4", label: "Itemised Interim / Final Bill", mandatory: true, uploaded: true, documentRef: "IPB-00001", uploadedAt: SEED_TS4 },
        { id: "chk-5", label: "Discharge Summary & Lab Reports", mandatory: true, uploaded: false }
      ],
      completenessScore: 80,
      enhancements: [
        {
          id: "enh-seed-1",
          requestedAt: "2026-04-08T15:30:00.000Z",
          requestedAmountPaise: 15e5,
          clinicalJustification: "Extended ICU stay + radial angiography monitoring beyond initial 2 days.",
          status: "requested"
        }
      ],
      preAuthRequestedAt: "2026-04-06T10:00:00.000Z",
      preAuthApprovedAt: "2026-04-06T13:30:00.000Z",
      reconciledToBill: false
    },
    {
      ...base4("clm-ahm-3", "ten-arogya", "usr-arogya-tpa"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      claimNumber: "CLM-AHM/2026-27/00003",
      patientId: p7.id,
      patientName: p7.fullName,
      patientUhid: p7.uhid,
      policyId: "pol-ahm-2",
      payerId: "pyr-star",
      payerName: "Star Health & Allied Insurance Co.",
      policyNumber: "SH-1122-449081",
      billId: "bill-ipd-tpa-2",
      billNumber: "IPB-AHM/2026-27/00002",
      clinicalSummaryForClaim: "Acute viral hepatitis & dehydration managed in General Ward (2 days).",
      estimatedAmountPaise: 284e4,
      preAuthApprovedPaise: 284e4,
      claimedAmountPaise: 284e4,
      approvedAmountPaise: 272e4,
      settledAmountPaise: 0,
      deductionDisallowedPaise: 0,
      tdsPaise: 0,
      status: "claim_approved",
      checklist: [
        { id: "chk-1", label: "Star Cashless Pre-Auth Request", mandatory: true, uploaded: true, documentRef: "ST-PA-301", uploadedAt: SEED_TS4 },
        { id: "chk-2", label: "Policy Copy & Photo ID", mandatory: true, uploaded: true, documentRef: "ST-KYC-301", uploadedAt: SEED_TS4 },
        { id: "chk-3", label: "Indoor Case Papers & Vitals Chart", mandatory: true, uploaded: true, documentRef: "ST-ICP-301", uploadedAt: SEED_TS4 },
        { id: "chk-4", label: "Final Detailed Bill & Pharmacy Breakup", mandatory: true, uploaded: true, documentRef: "IPB-00002", uploadedAt: SEED_TS4 }
      ],
      completenessScore: 100,
      enhancements: [],
      preAuthRequestedAt: "2026-04-08T10:00:00.000Z",
      preAuthApprovedAt: "2026-04-08T12:15:00.000Z",
      submittedAt: "2026-04-09T12:00:00.000Z",
      reconciledToBill: false
    },
    {
      ...base4("clm-ahm-4", "ten-arogya", "usr-arogya-tpa"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      claimNumber: "CLM-AHM/2026-27/00004",
      patientId: p8.id,
      patientName: p8.fullName,
      patientUhid: p8.uhid,
      policyId: "pol-ahm-4",
      payerId: "pyr-hdfc",
      payerName: "HDFC ERGO General Insurance",
      policyNumber: "HE-90012-3318",
      clinicalSummaryForClaim: "Daycare arthroscopic lavage.",
      estimatedAmountPaise: 24e5,
      preAuthApprovedPaise: 22e5,
      claimedAmountPaise: 22e5,
      approvedAmountPaise: 0,
      settledAmountPaise: 0,
      deductionDisallowedPaise: 0,
      tdsPaise: 0,
      status: "rejected",
      checklist: [
        { id: "chk-1", label: "Pre-Auth Form", mandatory: true, uploaded: true },
        { id: "chk-2", label: "KYC & Policy Certificate", mandatory: true, uploaded: true },
        { id: "chk-3", label: "Diagnostic Investigation Reports", mandatory: true, uploaded: false },
        { id: "chk-4", label: "Signed Discharge Summary & Final Bill", mandatory: true, uploaded: true }
      ],
      completenessScore: 75,
      enhancements: [],
      rejectionReasonCode: "insufficient_documents",
      rejectionRemarks: "Missing MRI pre-op film & surgeon operative notes within query TAT.",
      reconciledToBill: false
    },
    {
      ...base4("clm-ahm-5", "ten-arogya", "usr-arogya-tpa"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      claimNumber: "CLM-AHM/2026-27/00005",
      patientId: p9.id,
      patientName: p9.fullName,
      patientUhid: p9.uhid,
      policyId: "pol-ahm-5",
      payerId: "pyr-medi",
      payerName: "Medi Assist India TPA Pvt Ltd",
      policyNumber: "MA-GJ-2026-77102",
      clinicalSummaryForClaim: "Laparoscopic appendicectomy.",
      estimatedAmountPaise: 22e5,
      preAuthApprovedPaise: 22e5,
      claimedAmountPaise: 2295e3,
      approvedAmountPaise: 2145e3,
      settledAmountPaise: 195e4,
      deductionDisallowedPaise: 15e4,
      tdsPaise: 195e3,
      status: "settled",
      checklist: [
        { id: "chk-1", label: "Signed Pre-Auth Form", mandatory: true, uploaded: true },
        { id: "chk-2", label: "Aadhaar & TPA E-Card Copy", mandatory: true, uploaded: true },
        { id: "chk-3", label: "Admission Note & Clinical Summary", mandatory: true, uploaded: true },
        { id: "chk-4", label: "Itemised Interim / Final Bill", mandatory: true, uploaded: true },
        { id: "chk-5", label: "Discharge Summary & Lab Reports", mandatory: true, uploaded: true }
      ],
      completenessScore: 100,
      enhancements: [],
      settledAt: "2026-04-05T16:00:00.000Z",
      settlementUtr: "NEFT99201445",
      reconciledToBill: true
    }
  ];
  return {
    extraCharges,
    packages,
    ipdStays,
    billingDocuments,
    deposits,
    paymentRecords,
    discountRequests,
    refundRequests,
    creditNotes,
    cashierClosings,
    payers,
    insurancePolicies,
    insuranceClaims
  };
}

// src/api/seedIpdNursing.ts
var SEED_TS5 = "2026-04-08T09:00:00.000Z";
function base5(id, tenantId, createdBy = "usr-arogya-nurse") {
  return {
    id,
    tenantId,
    createdAt: SEED_TS5,
    createdBy,
    updatedAt: SEED_TS5,
    updatedBy: createdBy,
    version: 1,
    deletedAt: null
  };
}
function buildClearances(admissionId, tenantId, isInsurance, preCleared = []) {
  const defs = [
    { dept: "doctor_summary", label: "Doctor & Discharge Summary", role: "doctor" },
    { dept: "pharmacy_returns", label: "Pharmacy Returns & Pending Indents", role: "pharmacist" },
    { dept: "lab_dues", label: "Laboratory Reports & Dues", role: "lab_tech" },
    { dept: "billing_final", label: "Final Billing & Settlement", role: "billing" },
    { dept: "nursing", label: "Nursing Handover & IV Removal", role: "nurse" },
    { dept: "insurance_approval", label: "Insurance / TPA Final Approval", role: "tpa_desk" },
    { dept: "housekeeping", label: "Housekeeping & Bed Sanitisation", role: "nurse" }
  ];
  return defs.map((d) => {
    const isIns = d.dept === "insurance_approval";
    const done = preCleared.includes(d.dept) || isIns && !isInsurance;
    return {
      ...base5(`clr-${admissionId}-${d.dept}`, tenantId),
      admissionId,
      department: d.dept,
      departmentLabel: d.label,
      ownerRoleCode: d.role,
      mandatory: isIns ? isInsurance : true,
      status: done ? "cleared" : "pending",
      startedAt: SEED_TS5,
      clearedAt: done ? "2026-04-09T10:30:00.000Z" : void 0,
      clearedByName: done ? isIns && !isInsurance ? "System (Self-Pay N/A)" : "Department Duty Officer" : void 0
    };
  });
}
function buildStep6SeedData(patients) {
  const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const p2 = patients.find((p) => p.id === "pat-arogya-2");
  const p3 = patients.find((p) => p.id === "pat-arogya-3");
  const p4 = patients.find((p) => p.id === "pat-arogya-4");
  const p5 = patients.find((p) => p.id === "pat-arogya-5");
  const p7 = patients.find((p) => p.id === "pat-arogya-7");
  const ps1 = patients.find((p) => p.id === "pat-surya-1");
  const ipdAdmissions = [
    {
      ...base5("adm-ahm-101", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      ipdNumber: "IPD-AHM/2026-27/00101",
      patientId: p2.id,
      patientName: p2.fullName,
      patientUhid: p2.uhid,
      bedId: "bed-ahm-icu-1",
      bedCode: "AHM-ICU-01",
      wardName: "Cardiac ICU",
      wardType: "icu",
      admittingDoctorId: "usr-arogya-doc3",
      admittingDoctorName: "Dr. Siddharth Nair",
      departmentName: "Cardiology",
      admissionDiagnosis: "Unstable Angina / Post-Angiography Observation",
      payerClass: p2.payerClass,
      depositAmountPaise: 15e5,
      estimatedCostPaise: 45e5,
      consentSigned: true,
      attendantName: "Ramesh Parmar",
      attendantMobile: "9825044112",
      attendantRelation: "Spouse",
      isMlc: false,
      isInsurance: true,
      policyNumber: "MA-GJ-2026-88412",
      tpaName: "Medi Assist India TPA Pvt Ltd",
      vitalsFrequencyMinutes: 120,
      status: "discharge_planned",
      admittedAt: "2026-04-06T09:15:00.000Z",
      dischargePlannedAt: "2026-04-09T09:00:00.000Z",
      accruedDates: ["2026-04-06", "2026-04-07"]
    },
    {
      ...base5("adm-ahm-102", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      ipdNumber: "IPD-AHM/2026-27/00102",
      patientId: p7.id,
      patientName: p7.fullName,
      patientUhid: p7.uhid,
      bedId: "bed-ahm-gw-1",
      bedCode: "AHM-GW-01",
      wardName: "Sardar General Ward",
      wardType: "general",
      admittingDoctorId: "usr-arogya-doc1",
      admittingDoctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      admissionDiagnosis: "Acute Viral Hepatitis & Dehydration",
      payerClass: p7.payerClass,
      depositAmountPaise: 5e5,
      estimatedCostPaise: 28e5,
      consentSigned: true,
      attendantName: "Meena Chavda",
      attendantMobile: "9825066331",
      attendantRelation: "Wife",
      isMlc: false,
      isInsurance: true,
      policyNumber: "SH-1122-449081",
      tpaName: "Star Health & Allied Insurance Co.",
      vitalsFrequencyMinutes: 240,
      status: "clearances_pending",
      admittedAt: "2026-04-08T10:00:00.000Z",
      dischargePlannedAt: "2026-04-09T11:00:00.000Z",
      accruedDates: ["2026-04-08", "2026-04-09"]
    },
    {
      ...base5("adm-ahm-103", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      ipdNumber: "IPD-AHM/2026-27/00103",
      patientId: p5.id,
      patientName: p5.fullName,
      patientUhid: p5.uhid,
      bedId: "bed-ahm-gw-2",
      bedCode: "AHM-GW-02",
      wardName: "Sardar General Ward",
      wardType: "general",
      admittingDoctorId: "usr-arogya-doc1",
      admittingDoctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      admissionDiagnosis: "Community Acquired Pneumonia / DVT Prophylaxis",
      payerClass: p5.payerClass,
      depositAmountPaise: 8e5,
      estimatedCostPaise: 22e5,
      consentSigned: true,
      attendantName: "Suresh Dave",
      attendantMobile: "9825088771",
      attendantRelation: "Brother",
      isMlc: false,
      isInsurance: false,
      vitalsFrequencyMinutes: 180,
      status: "under_treatment",
      admittedAt: "2026-04-08T16:30:00.000Z",
      accruedDates: ["2026-04-08"]
    },
    {
      ...base5("adm-ahm-104", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      ipdNumber: "IPD-AHM/2026-27/00104",
      patientId: p4.id,
      patientName: p4.fullName,
      patientUhid: p4.uhid,
      bedId: "bed-ahm-gw-3",
      bedCode: "AHM-GW-03",
      wardName: "Sardar General Ward",
      wardType: "general",
      admittingDoctorId: "usr-arogya-doc3",
      admittingDoctorName: "Dr. Siddharth Nair",
      departmentName: "Cardiology",
      admissionDiagnosis: "Controlled Atrial Fibrillation Evaluation",
      payerClass: p4.payerClass,
      depositAmountPaise: 0,
      estimatedCostPaise: 35e5,
      consentSigned: true,
      attendantName: "Prakash Jadeja",
      attendantMobile: "9825033991",
      attendantRelation: "Son",
      isMlc: false,
      isInsurance: true,
      policyNumber: "PMJAY-GJ-4401928",
      tpaName: "PM-JAY Ayushman Bharat [UNVERIFIED PLACEHOLDER]",
      vitalsFrequencyMinutes: 240,
      status: "admitted",
      admittedAt: "2026-04-09T08:00:00.000Z",
      accruedDates: ["2026-04-09"]
    },
    {
      ...base5("adm-ahm-105", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      ipdNumber: "IPD-AHM/2026-27/00105",
      patientId: p3.id,
      patientName: p3.fullName,
      patientUhid: p3.uhid,
      bedId: "bed-ahm-icu-2",
      bedCode: "AHM-ICU-02",
      wardName: "Cardiac ICU",
      wardType: "icu",
      admittingDoctorId: "usr-arogya-doc4",
      admittingDoctorName: "Dr. Vikramjeet Gill",
      departmentName: "Orthopaedics",
      admissionDiagnosis: "Road Traffic Accident \u2014 Mild Head Injury & Clavicle Fracture",
      payerClass: p3.payerClass,
      depositAmountPaise: 2e6,
      estimatedCostPaise: 65e5,
      consentSigned: true,
      attendantName: "Nitin Modi",
      attendantMobile: "9825019283",
      attendantRelation: "Son",
      isMlc: true,
      mlcNumber: "MLC-AHM-2026-0419",
      policeStation: "Navrangpura Police Station",
      isInsurance: false,
      vitalsFrequencyMinutes: 60,
      status: "under_treatment",
      admittedAt: "2026-04-09T04:15:00.000Z",
      accruedDates: ["2026-04-09"]
    },
    {
      ...base5("adm-pun-1", "ten-surya", "usr-surya-owner"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      ipdNumber: "IPD-PUN/2026-27/00001",
      patientId: ps1.id,
      patientName: ps1.fullName,
      patientUhid: ps1.uhid,
      bedId: "bed-pun-icu-1",
      bedCode: "PUN-CCU-01",
      wardName: "Surya Coronary Care Unit",
      wardType: "icu",
      admittingDoctorId: "usr-surya-owner",
      admittingDoctorName: "Dr. Arvind Kulkarni",
      departmentName: "Interventional Cardiology",
      admissionDiagnosis: "Post-PTCA Monitoring",
      payerClass: ps1.payerClass,
      depositAmountPaise: 25e5,
      estimatedCostPaise: 12e6,
      consentSigned: true,
      attendantName: "Sneha Deshpande",
      attendantMobile: "9822012345",
      attendantRelation: "Spouse",
      isMlc: false,
      isInsurance: true,
      policyNumber: "SH-PUN-88120",
      tpaName: "Star Health Cardiac Care",
      vitalsFrequencyMinutes: 120,
      status: "under_treatment",
      admittedAt: "2026-04-09T07:00:00.000Z",
      accruedDates: ["2026-04-09"]
    }
  ];
  const bedTransfers = [
    {
      ...base5("trf-seed-1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      admissionId: "adm-ahm-101",
      ipdNumber: "IPD-AHM/2026-27/00101",
      patientName: p2.fullName,
      fromBedId: "bed-ahm-icu-1",
      fromBedCode: "AHM-ICU-01",
      toBedId: "bed-ahm-gw-5",
      toBedCode: "AHM-GW-05",
      toWardName: "Sardar General Ward",
      reason: "Haemodynamically stable post-angiography; step-down from Cardiac ICU to General Ward",
      status: "pending_approval",
      requestedBy: "usr-arogya-nurse",
      requestedByName: "Sister Lincy Thomas",
      requestedAt: "2026-04-09T11:15:00.000Z"
    }
  ];
  const ipdRoundNotes = [
    {
      ...base5("rnd-seed-1", "ten-arogya", "usr-arogya-doc3"),
      admissionId: "adm-ahm-101",
      patientId: p2.id,
      doctorId: "usr-arogya-doc3",
      doctorName: "Dr. Siddharth Nair",
      roundAt: "2026-04-09T08:30:00.000Z",
      progressNote: "Chest pain resolved. Radial puncture site clean, no haematoma. ECG stable.",
      clinicalOrdersText: "Continue dual antiplatelet therapy; step down to General Ward.",
      dietInstruction: "Low-salt cardiac soft diet",
      planForDay: "Plan discharge tomorrow pending final TPA approval."
    },
    {
      ...base5("rnd-seed-2", "ten-arogya", "usr-arogya-doc1"),
      admissionId: "adm-ahm-103",
      patientId: p5.id,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      roundAt: "2026-04-09T09:15:00.000Z",
      progressNote: "Afebrile overnight. Air entry improved bilaterally; SpO2 97% on room air.",
      clinicalOrdersText: "Continue IV Ceftriaxone & DVT prophylaxis Heparin SC.",
      dietInstruction: "High protein soft diet, oral fluids encouraged",
      planForDay: "Monitor CBC & CRP; plan oral switch tomorrow."
    }
  ];
  const nursingCarePlans = [
    {
      ...base5("ncp-seed-1", "ten-arogya"),
      admissionId: "adm-ahm-105",
      patientId: p3.id,
      nursingDiagnosis: "Acute pain & fall risk secondary to clavicle fracture and post-RTA agitation",
      goal: "Pain score <= 3/10; zero inpatient fall events",
      interventions: "Keep all 4 bed rails elevated; neuro-vitals q1h; arm sling immobilisation check",
      frequencyMinutes: 60,
      status: "active",
      authoredByName: "Sister Lincy Thomas"
    }
  ];
  const ipdVitalsIo = [
    {
      ...base5("vio-seed-1", "ten-arogya"),
      admissionId: "adm-ahm-101",
      patientId: p2.id,
      recordedAt: "2026-04-09T08:00:00.000Z",
      bpSystolic: 124,
      bpDiastolic: 78,
      pulse: 74,
      tempCelsius: 36.8,
      spo2: 98,
      respRate: 16,
      intakeOralMl: 650,
      intakeIvMl: 500,
      outputUrineMl: 920,
      outputDrainMl: 0,
      netFluidBalanceMl: 230,
      notes: "Radial band removed; distal pulse 2+",
      recordedByName: "Sister Lincy Thomas"
    },
    {
      ...base5("vio-seed-2", "ten-arogya"),
      admissionId: "adm-ahm-103",
      patientId: p5.id,
      recordedAt: "2026-04-09T07:30:00.000Z",
      bpSystolic: 118,
      bpDiastolic: 74,
      pulse: 82,
      tempCelsius: 37.1,
      spo2: 97,
      respRate: 18,
      intakeOralMl: 800,
      intakeIvMl: 1e3,
      outputUrineMl: 1450,
      outputDrainMl: 0,
      netFluidBalanceMl: 350,
      recordedByName: "Sister Lincy Thomas"
    }
  ];
  const marSchedules = [
    {
      ...base5("mar-seed-1", "ten-arogya", "usr-arogya-doc1"),
      admissionId: "adm-ahm-103",
      patientId: p5.id,
      drugName: "Inj Heparin Sodium 5000 IU (High-Alert Anticoagulant)",
      dose: "5000 IU",
      route: "SC",
      frequencyLabel: "BD (12-hourly)",
      scheduledTimes: ["08:00", "20:00"],
      isHighRisk: true,
      unitPricePaise: 22e3,
      orderedByName: "Dr. Kavita Deshmukh",
      isActive: true
    },
    {
      ...base5("mar-seed-2", "ten-arogya", "usr-arogya-doc1"),
      admissionId: "adm-ahm-103",
      patientId: p5.id,
      drugName: "Inj Ceftriaxone 1g IV",
      dose: "1g",
      route: "IV",
      frequencyLabel: "BD",
      scheduledTimes: ["08:00", "20:00"],
      isHighRisk: false,
      unitPricePaise: 18500,
      orderedByName: "Dr. Kavita Deshmukh",
      isActive: true
    },
    {
      ...base5("mar-seed-3", "ten-arogya", "usr-arogya-doc3"),
      admissionId: "adm-ahm-101",
      patientId: p2.id,
      drugName: "Tab Clopidogrel 75mg",
      dose: "75 mg",
      route: "PO",
      frequencyLabel: "OD",
      scheduledTimes: ["09:00"],
      isHighRisk: false,
      unitPricePaise: 4500,
      orderedByName: "Dr. Siddharth Nair",
      isActive: true
    }
  ];
  const marAdminRecords = [
    {
      ...base5("mrec-seed-1", "ten-arogya"),
      admissionId: "adm-ahm-103",
      scheduleId: "mar-seed-2",
      patientId: p5.id,
      drugName: "Inj Ceftriaxone 1g IV",
      dose: "1g",
      route: "IV",
      scheduledDate: today,
      scheduledTime: "08:00",
      doseKey: `mar-seed-2:${today}:08:00`,
      outcome: "given",
      isHighRisk: false,
      administeredById: "usr-arogya-nurse",
      administeredByName: "Sister Lincy Thomas",
      administeredAt: `${today}T08:05:00.000Z`
    }
  ];
  const nursingRiskAssessments = [
    {
      ...base5("rsk-seed-1", "ten-arogya"),
      admissionId: "adm-ahm-105",
      patientId: p3.id,
      assessedAt: "2026-04-09T06:00:00.000Z",
      fallRiskScore: 65,
      fallRiskBand: "high",
      pressureInjuryScore: 14,
      pressureInjuryBand: "moderate",
      precautions: "High Fall Risk: Bed rails up, call bell in reach, assisted ambulation only.",
      assessedByName: "Sister Lincy Thomas"
    }
  ];
  const sbarHandovers = [
    {
      ...base5("sbar-seed-1", "ten-arogya"),
      admissionId: "adm-ahm-105",
      branchId: "br-ahm",
      patientName: p3.fullName,
      bedCode: "AHM-ICU-02",
      shiftLabel: "Morning",
      situation: "61M post-RTA MLC admission in ICU-02 with clavicle fracture & mild concussion.",
      background: "Admitted 04:15 AM; CT Brain plain negative for bleed.",
      assessment: "GCS 15/15, vitals stable, high fall risk score 65.",
      recommendation: "Continue q1h neuro-vitals and Orthopaedic review at 11:00 AM.",
      handedOverBy: "usr-arogya-nurse",
      handedOverByName: "Sister Lincy Thomas",
      handedOverAt: "2026-04-09T07:00:00.000Z"
    }
  ];
  const dischargeClearances = [
    ...buildClearances("adm-ahm-101", "ten-arogya", true, ["nursing", "lab_dues"]),
    ...buildClearances("adm-ahm-102", "ten-arogya", true, [
      "doctor_summary",
      "pharmacy_returns",
      "lab_dues",
      "billing_final",
      "nursing",
      "insurance_approval"
    ]),
    // Only housekeeping pending -> ready to test blocking & completion!
    ...buildClearances("adm-ahm-103", "ten-arogya", false, []),
    ...buildClearances("adm-ahm-104", "ten-arogya", true, []),
    ...buildClearances("adm-ahm-105", "ten-arogya", false, []),
    ...buildClearances("adm-pun-1", "ten-surya", true, [])
  ];
  const dischargeSummaries = [
    {
      ...base5("dsum-seed-102", "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      admissionId: "adm-ahm-102",
      ipdNumber: "IPD-AHM/2026-27/00102",
      patientId: p7.id,
      patientName: p7.fullName,
      patientUhid: p7.uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      dischargeType: "routine",
      diagnosisSummary: "Acute Viral Hepatitis A (Recovering)",
      hospitalCourse: "Managed conservatively with IV hydration, antiemetics, and liver-supportive nutrition. Transaminases trending down.",
      proceduresDone: "None",
      conditionAtDischarge: "Afebrile, tolerating oral diet well, haemodynamically stable.",
      takeHomeRx: [
        {
          drugName: "Tab Ursodeoxycholic Acid 300mg",
          dose: "300 mg",
          frequency: "1-0-1 (BD)",
          durationDays: 14,
          instructions: "After meals"
        },
        {
          drugName: "Tab Pantoprazole 40mg",
          dose: "40 mg",
          frequency: "1-0-0 (OD)",
          durationDays: 14,
          instructions: "Before breakfast"
        }
      ],
      advice: "Avoid hepatotoxic drugs and fatty foods. Review with repeat LFT.",
      followUpDate: "2026-04-16",
      status: "signed",
      signedBy: "usr-arogya-doc1",
      signedByName: "Dr. Kavita Deshmukh",
      signedAt: "2026-04-09T10:30:00.000Z"
    }
  ];
  return {
    ipdAdmissions,
    bedTransfers,
    ipdRoundNotes,
    nursingCarePlans,
    ipdVitalsIo,
    marSchedules,
    marAdminRecords,
    nursingRiskAssessments,
    sbarHandovers,
    dischargeClearances,
    dischargeSummaries
  };
}

// src/utils/news2.ts
function scoreRespirationRate(rr) {
  if (rr <= 8) return 3;
  if (rr <= 11) return 1;
  if (rr <= 20) return 0;
  if (rr <= 24) return 2;
  return 3;
}
function scoreSpo2(spo2, isScale2, onSupplementalO2) {
  if (!isScale2) {
    if (spo2 <= 91) return 3;
    if (spo2 <= 93) return 2;
    if (spo2 <= 95) return 1;
    return 0;
  }
  if (spo2 <= 83) return 3;
  if (spo2 <= 85) return 2;
  if (spo2 <= 87) return 1;
  if (spo2 <= 92) return 0;
  if (!onSupplementalO2) return 0;
  if (spo2 <= 94) return 1;
  if (spo2 <= 96) return 2;
  return 3;
}
function scoreSystolicBp(sbp) {
  if (sbp <= 90) return 3;
  if (sbp <= 100) return 2;
  if (sbp <= 110) return 1;
  if (sbp <= 219) return 0;
  return 3;
}
function scoreHeartRate(hr) {
  if (hr <= 40) return 3;
  if (hr <= 50) return 1;
  if (hr <= 90) return 0;
  if (hr <= 110) return 1;
  if (hr <= 130) return 2;
  return 3;
}
function scoreConsciousness(avpu) {
  return avpu === "A" ? 0 : 3;
}
function scoreTemperature(tempC) {
  if (tempC <= 35) return 3;
  if (tempC <= 36) return 1;
  if (tempC <= 38) return 0;
  if (tempC <= 39) return 1;
  return 2;
}
function calculateNews2(input) {
  const componentScores = {
    respirationRate: scoreRespirationRate(input.respirationRate),
    spo2: scoreSpo2(input.spo2, input.isHypercapnicScale2, input.onSupplementalO2),
    airOrO2: input.onSupplementalO2 ? 2 : 0,
    systolicBp: scoreSystolicBp(input.systolicBp),
    heartRate: scoreHeartRate(input.heartRate),
    consciousness: scoreConsciousness(input.consciousness),
    temperature: scoreTemperature(input.tempCelsius)
  };
  const totalScore = componentScores.respirationRate + componentScores.spo2 + componentScores.airOrO2 + componentScores.systolicBp + componentScores.heartRate + componentScores.consciousness + componentScores.temperature;
  const hasExtremeSingleParam = Object.values(componentScores).some((v) => v === 3);
  let riskLevel;
  let escalationGuidance;
  if (totalScore >= 7) {
    riskLevel = "high";
    escalationGuidance = "HIGH RISK (Score >= 7): Immediate emergency assessment by Critical Care / Intensivist team; continuous bedside monitoring.";
  } else if (totalScore >= 5) {
    riskLevel = "medium";
    escalationGuidance = "MEDIUM RISK (Score 5-6): Key threshold \u2014 urgent clinician review within 30 mins, sepsis screen & consider ICU escalation.";
  } else if (hasExtremeSingleParam) {
    riskLevel = "low_medium";
    escalationGuidance = "LOW-MEDIUM RISK (Single parameter score 3): Urgent registered-nurse & duty-doctor bedside review within 1 hour.";
  } else {
    riskLevel = "low";
    escalationGuidance = "LOW RISK (Score 0-4): Continue routine ICU/ward observation frequency.";
  }
  return {
    totalScore,
    riskLevel,
    hasExtremeSingleParam,
    componentScores,
    escalationGuidance
  };
}

// src/api/seedErIcuOtRad.ts
var SEED_TS6 = "2026-04-09T09:00:00.000Z";
function base6(id, tenantId, createdBy = "usr-arogya-doc1") {
  return {
    id,
    tenantId,
    createdAt: SEED_TS6,
    createdBy,
    updatedAt: SEED_TS6,
    updatedBy: createdBy,
    version: 1,
    deletedAt: null
  };
}
function buildStep7SeedData(patients) {
  const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const p1 = patients.find((p) => p.id === "pat-arogya-1");
  const p2 = patients.find((p) => p.id === "pat-arogya-2");
  const p3 = patients.find((p) => p.id === "pat-arogya-3");
  const p6 = patients.find((p) => p.id === "pat-arogya-6");
  const extraStoreItems = [
    {
      ...base6("si-ot-1", "ten-arogya", "usr-arogya-store"),
      code: "OT-VICRYL20",
      name: "Vicryl 2-0 Absorbable Suture (Ethicon)",
      category: "surgical_consumable",
      unit: "Foil",
      reorderLevel: 10,
      gstPercent: 12
    },
    {
      ...base6("si-ot-2", "ten-arogya", "usr-arogya-store"),
      code: "OT-TI-CLAV7",
      name: "Titanium Clavicle Locking Plate 7-Hole (Implant)",
      category: "surgical_consumable",
      unit: "Piece",
      reorderLevel: 2,
      gstPercent: 12
    }
  ];
  const extraStockBatches = [
    {
      ...base6("sb-ot-1", "ten-arogya", "usr-arogya-store"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      location: "central_store",
      itemType: "consumable",
      storeItemId: "si-ot-1",
      itemCode: "OT-VICRYL20",
      itemName: "Vicryl 2-0 Absorbable Suture (Ethicon)",
      batchNumber: "VIC-2026-A1",
      expiryDate: "2028-03-31",
      purchaseRatePaise: 32e3,
      mrpPaise: 45e3,
      gstPercent: 12,
      qtyAvailable: 40
    },
    {
      ...base6("sb-ot-2", "ten-arogya", "usr-arogya-store"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      location: "central_store",
      itemType: "consumable",
      storeItemId: "si-ot-2",
      itemCode: "OT-TI-CLAV7",
      itemName: "Titanium Clavicle Locking Plate 7-Hole (Implant)",
      batchNumber: "IMP-TI-8841",
      expiryDate: "2030-12-31",
      purchaseRatePaise: 14e5,
      mrpPaise: 185e4,
      gstPercent: 12,
      qtyAvailable: 6
    }
  ];
  const unknownErPat = {
    ...base6("pat-er-unk-1", "ten-arogya", "usr-arogya-nurse"),
    hospitalId: "hosp-arogya-1",
    branchId: "br-ahm",
    uhid: "AHM/2026-27/00901",
    fullName: "Unknown Male (RTA SG Highway)",
    sex: "M",
    dob: "1988-01-01",
    ageYears: 38,
    isEstimatedAge: true,
    mobile: "9999900001",
    city: "Ahmedabad",
    pinCode: "380009",
    allergies: [],
    alerts: ["UNKNOWN_ER_PATIENT \u2014 Merge with verified UHID later"],
    payerClass: "cash"
  };
  const erEncounters = [
    {
      ...base6("er-seed-1", "ten-arogya", "usr-arogya-nurse"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      erNumber: "ER-AHM/2026-27/00001",
      patientId: unknownErPat.id,
      patientName: unknownErPat.fullName,
      patientUhid: unknownErPat.uhid,
      isUnknownPatient: true,
      triageLevel: 1,
      triageNote: "Level 1 Resuscitation: GCS 13/15, hypotension post-RTA",
      chiefComplaint: "Polytrauma post two-wheeler RTA near SG Highway",
      bayCode: "ER-RESUS-01",
      attendingDoctorId: "usr-arogya-doc4",
      attendingDoctorName: "Dr. Vikramjeet Gill",
      bpSystolic: 88,
      bpDiastolic: 54,
      pulse: 118,
      spo2: 91,
      tempCelsius: 36.4,
      isMlc: true,
      mlcNumber: "MLC-AHM-2026-0422",
      policeStation: "Vastrapur Police Station",
      broughtBy: "108 EMRI Ambulance",
      quickOrders: [
        { id: "erord-seed-1", name: "eFAST Ultrasound + Crossmatch 2U PRBC", orderedAt: `${today}T07:20:00.000Z` }
      ],
      status: "in_bay",
      arrivedAt: `${today}T07:10:00.000Z`,
      triagedAt: `${today}T07:12:00.000Z`
    },
    {
      ...base6("er-seed-2", "ten-arogya", "usr-arogya-nurse"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      erNumber: "ER-AHM/2026-27/00002",
      patientId: p6.id,
      patientName: p6.fullName,
      patientUhid: p6.uhid,
      isUnknownPatient: false,
      triageLevel: 2,
      triageNote: "Level 2 Emergent: Acute onset chest tightness",
      chiefComplaint: "Retrosternal chest pain radiating to left arm since 45 mins",
      bayCode: "ER-BAY-01",
      attendingDoctorId: "usr-arogya-doc3",
      attendingDoctorName: "Dr. Siddharth Nair",
      bpSystolic: 146,
      bpDiastolic: 92,
      pulse: 98,
      spo2: 95,
      tempCelsius: 36.9,
      isMlc: false,
      broughtBy: "Son",
      quickOrders: [
        { id: "erord-seed-2", name: "12-Lead ECG + STAT Troponin-I", orderedAt: `${today}T08:40:00.000Z` }
      ],
      status: "in_bay",
      arrivedAt: `${today}T08:35:00.000Z`,
      triagedAt: `${today}T08:37:00.000Z`
    }
  ];
  const icuInput1 = {
    respirationRate: 24,
    spo2: 92,
    isHypercapnicScale2: false,
    onSupplementalO2: true,
    tempCelsius: 38.4,
    systolicBp: 102,
    heartRate: 112,
    consciousness: "A"
  };
  const icuRes1 = calculateNews2(icuInput1);
  const icuInput2 = {
    respirationRate: 18,
    spo2: 97,
    isHypercapnicScale2: false,
    onSupplementalO2: false,
    tempCelsius: 36.8,
    systolicBp: 122,
    heartRate: 76,
    consciousness: "A"
  };
  const icuRes2 = calculateNews2(icuInput2);
  const icuFlowsheets = [
    {
      ...base6("icuf-seed-1", "ten-arogya", "usr-arogya-nurse"),
      admissionId: "adm-ahm-105",
      patientId: p3.id,
      patientName: p3.fullName,
      bedCode: "AHM-ICU-02",
      recordedAt: `${today}T08:30:00.000Z`,
      recordedByName: "Sister Lincy Thomas",
      news2Input: icuInput1,
      news2Result: icuRes1,
      ventMode: "HFNC",
      fio2Percent: 40,
      peepCmH2o: 5,
      setRr: 14,
      tidalVolumeMl: 450,
      infusionDrug: "Inj Paracetamol IV + Ringer Lactate",
      infusionRateMlHr: 80,
      infusionDoseLabel: "80 mL/hr",
      notes: "Tachypnoeic & febrile post-clavicle injury; Intensivist alerted."
    },
    {
      ...base6("icuf-seed-2", "ten-arogya", "usr-arogya-nurse"),
      admissionId: "adm-ahm-101",
      patientId: p2.id,
      patientName: p2.fullName,
      bedCode: "AHM-ICU-01",
      recordedAt: `${today}T08:00:00.000Z`,
      recordedByName: "Sister Lincy Thomas",
      news2Input: icuInput2,
      news2Result: icuRes2,
      ventMode: "None (Spontaneous)",
      notes: "Comfortable on room air; ready for step-down."
    }
  ];
  const news2Alerts = [
    {
      ...base6("newsal-seed-1", "ten-arogya", "usr-arogya-nurse"),
      admissionId: "adm-ahm-105",
      patientId: p3.id,
      patientName: p3.fullName,
      bedCode: "AHM-ICU-02",
      flowsheetEntryId: "icuf-seed-1",
      news2Score: icuRes1.totalScore,
      riskLevel: icuRes1.riskLevel,
      hasExtremeSingleParam: icuRes1.hasExtremeSingleParam,
      escalationTarget: "Critical Care / Intensivist Immediate Stat Review",
      triggeredAt: `${today}T08:30:00.000Z`,
      status: "active"
    }
  ];
  const otRooms = [
    { id: "ot-ahm-1", branchId: "br-ahm", name: "Modular OT-1 (Ortho & Neuro)", code: "OT-1", specialty: "Orthopaedics", isEmergencyDedicated: false },
    { id: "ot-ahm-2", branchId: "br-ahm", name: "Modular OT-2 (General & Lap)", code: "OT-2", specialty: "General Surgery", isEmergencyDedicated: false },
    { id: "ot-ahm-emg", branchId: "br-ahm", name: "Emergency Trauma OT-3", code: "OT-EMG", specialty: "Emergency & Trauma", isEmergencyDedicated: true }
  ];
  const otBookings = [
    {
      ...base6("ot-seed-1", "ten-arogya", "usr-arogya-doc4"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      otNumber: "OT-AHM/2026-27/00001",
      patientId: p3.id,
      patientName: p3.fullName,
      patientUhid: p3.uhid,
      payerClass: p3.payerClass,
      admissionId: "adm-ahm-105",
      procedureName: "ORIF Left Clavicle with Titanium Locking Plate",
      specialty: "Orthopaedics",
      otRoomId: "ot-ahm-1",
      otRoomName: "Modular OT-1 (Ortho & Neuro)",
      scheduledDate: today,
      startTime: "10:00",
      endTime: "12:00",
      isEmergency: false,
      surgeonId: "usr-arogya-doc4",
      surgeonName: "Dr. Vikramjeet Gill",
      anaesthetistId: "usr-arogya-doc1",
      anaesthetistName: "Dr. Kavita Deshmukh",
      nurseIds: ["usr-arogya-nurse"],
      nurseNames: ["Sister Lincy Thomas"],
      equipmentTags: ["C-Arm Fluoroscopy", "Orthopaedic Fracture Table"],
      status: "pre_op_ready",
      consentVerified: true,
      preOpChecklist: {
        fastingConfirmed: true,
        siteMarked: true,
        investigationsReviewed: true,
        bloodReserved: true
      },
      whoChecklist: {
        signInDone: true,
        signInByName: "Sister Lincy Thomas",
        signInAt: `${today}T09:15:00.000Z`,
        timeOutDone: false,
        // Deliberately false to demonstrate In-Theatre WHO gate!
        signOutDone: false
      },
      swabInstrumentCount: { swabsInitial: 12, swabsFinal: 12, instrumentsMatched: true },
      consumablesUsed: [],
      consumablesPosted: false,
      consumablesChargeIds: []
    },
    {
      ...base6("ot-seed-2", "ten-arogya", "usr-arogya-doc3"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      otNumber: "OT-AHM/2026-27/00002",
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      payerClass: p1.payerClass,
      procedureName: "Laparoscopic Cholecystectomy",
      specialty: "General Surgery",
      otRoomId: "ot-ahm-2",
      otRoomName: "Modular OT-2 (General & Lap)",
      scheduledDate: today,
      startTime: "14:00",
      endTime: "15:30",
      isEmergency: false,
      surgeonId: "usr-arogya-doc3",
      surgeonName: "Dr. Siddharth Nair",
      anaesthetistId: "usr-arogya-doc2",
      anaesthetistName: "Dr. Rohan Shah",
      nurseIds: [],
      nurseNames: [],
      equipmentTags: ["Laparoscopy Tower 4K"],
      status: "approved",
      consentVerified: true,
      preOpChecklist: { fastingConfirmed: true, siteMarked: true, investigationsReviewed: true, bloodReserved: false },
      whoChecklist: { signInDone: false, timeOutDone: false, signOutDone: false },
      swabInstrumentCount: { swabsInitial: 10, swabsFinal: 10, instrumentsMatched: true },
      consumablesUsed: [],
      consumablesPosted: false,
      consumablesChargeIds: []
    }
  ];
  const radReportTemplates = [
    {
      id: "radtpl-cxr",
      modality: "X-Ray",
      title: "Chest X-Ray PA View (Normal / Acute)",
      defaultFindings: "Both lung fields are clear. Costophrenic angles are sharp. Cardiac silhouette is within normal cardiothoracic ratio. Bony thorax intact.",
      defaultImpression: "No active cardiopulmonary abnormality detected."
    },
    {
      id: "radtpl-ct-brain",
      modality: "CT",
      title: "NCCT Brain (Trauma / Stroke Protocol)",
      defaultFindings: "No acute intracranial haemorrhage, midline shift, or territorial infarct seen. Ventricular system and basal cisterns are preserved. Calvarium intact.",
      defaultImpression: "Normal non-contrast CT Brain study; no acute bleed."
    },
    {
      id: "radtpl-usg-abd",
      modality: "USG",
      title: "Ultrasound Whole Abdomen & Pelvis",
      defaultFindings: "Liver normal in size and echotexture. Gallbladder distended with no calculi. Kidneys normal bilaterally with maintained CMD. No free fluid.",
      defaultImpression: "Unremarkable abdominal ultrasound."
    }
  ];
  const radOrders = [
    {
      ...base6("rad-seed-1", "ten-arogya", "usr-arogya-doc4"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      accessionNumber: "RAD-AHM/2026-27/00001",
      patientId: unknownErPat.id,
      patientName: unknownErPat.fullName,
      patientUhid: unknownErPat.uhid,
      payerClass: "cash",
      orderedByDoctorId: "usr-arogya-doc4",
      orderedByDoctorName: "Dr. Vikramjeet Gill",
      modality: "CT",
      studyName: "NCCT Brain + Cervical Spine Screening",
      priority: "stat",
      clinicalIndication: "Polytrauma RTA with GCS 13/15 \u2014 rule out intracranial bleed",
      status: "preliminary",
      scheduledAt: `${today}T07:25:00.000Z`,
      roomOrMachine: "CT 128-Slice Suite",
      orderedAt: `${today}T07:18:00.000Z`,
      criticalFinding: true,
      dicomViewerPlaceholderUrl: "pacs://viewer/RAD-AHM/2026-27/00001?status=integration_pending",
      pacsIntegrationNote: "DICOMweb / PACS viewer integration planned; placeholder study link active for demo.",
      reportVersions: [
        {
          versionNumber: 1,
          stage: "preliminary",
          findings: "Small 6 mm right frontal acute subdural haematoma with mild sulcal effacement. No significant midline shift.",
          impression: "CRITICAL: Small right frontal acute SDH \u2014 urgent neurosurgical correlation advised.",
          authoredById: "usr-arogya-res",
          authoredByName: "Dr. Priya Nair (Resident)",
          authoredAt: `${today}T07:42:00.000Z`
        }
      ]
    },
    {
      ...base6("rad-seed-2", "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      accessionNumber: "RAD-AHM/2026-27/00002",
      patientId: p2.id,
      patientName: p2.fullName,
      patientUhid: p2.uhid,
      payerClass: p2.payerClass,
      orderedByDoctorId: "usr-arogya-doc3",
      orderedByDoctorName: "Dr. Siddharth Nair",
      modality: "X-Ray",
      studyName: "Chest X-Ray AP Portable",
      priority: "routine",
      clinicalIndication: "Post-angiography baseline cardiopulmonary check",
      status: "ordered",
      orderedAt: `${today}T09:05:00.000Z`,
      criticalFinding: false,
      dicomViewerPlaceholderUrl: "pacs://viewer/RAD-AHM/2026-27/00002?status=integration_pending",
      pacsIntegrationNote: "DICOMweb / PACS viewer integration planned; placeholder study link active for demo.",
      reportVersions: []
    }
  ];
  return {
    extraStoreItems,
    extraStockBatches,
    unknownErPat,
    erEncounters,
    icuFlowsheets,
    news2Alerts,
    otRooms,
    otBookings,
    radReportTemplates,
    radOrders
  };
}

// src/api/seedSupport.ts
var SEED_TS7 = "2026-04-03T08:00:00.000Z";
function base7(id, tenantId = "ten-arogya", actor = "usr-arogya-admin") {
  return {
    id,
    tenantId,
    createdAt: SEED_TS7,
    createdBy: actor,
    updatedAt: SEED_TS7,
    updatedBy: actor,
    version: 1,
    deletedAt: null
  };
}
function addDaysIso2(days) {
  return new Date(Date.now() + days * 864e5).toISOString();
}
function buildStep8SeedData(patients) {
  const pat1 = patients.find((p) => p.id === "pat-arogya-1");
  const pat3 = patients.find((p) => p.id === "pat-arogya-3");
  const pat4 = patients.find((p) => p.id === "pat-arogya-4");
  const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const bloodDonors = [
    {
      ...base7("bdn-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      donorCode: "DON-0001",
      fullName: "Kunalbhai Parmar",
      age: 31,
      sex: "M",
      bloodGroup: "O+",
      mobile: "9825111001",
      lastDonationDate: today,
      eligibilityStatus: "eligible"
    },
    {
      ...base7("bdn-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      donorCode: "DON-0002",
      fullName: "Nisha Chudasama",
      age: 27,
      sex: "F",
      bloodGroup: "B+",
      mobile: "9825111002",
      lastDonationDate: today,
      eligibilityStatus: "eligible"
    },
    {
      ...base7("bdn-seed-3"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      donorCode: "DON-0003",
      fullName: "Hardik Patel",
      age: 34,
      sex: "M",
      bloodGroup: "A-",
      mobile: "9825111003",
      eligibilityStatus: "eligible"
    }
  ];
  const bloodUnits = [
    {
      ...base7("bbu-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      unitNumber: "BB-AHM/2026-27/00001",
      donorId: "bdn-seed-1",
      donorName: "Kunalbhai Parmar",
      bloodGroup: "O+",
      component: "PRBC",
      volumeMl: 350,
      collectedAt: addDaysIso2(-5),
      expiresAt: addDaysIso2(30),
      status: "available",
      screening: { hiv: "non_reactive", hbv: "non_reactive", hcv: "non_reactive", malaria: "non_reactive", syphilis: "non_reactive" },
      testedByName: "Dr. Ananya Banerjee",
      testedAt: addDaysIso2(-4)
    },
    {
      ...base7("bbu-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      unitNumber: "BB-AHM/2026-27/00002",
      donorId: "bdn-seed-2",
      donorName: "Nisha Chudasama",
      bloodGroup: "B+",
      component: "Platelet Concentrate",
      volumeMl: 60,
      collectedAt: addDaysIso2(-8),
      expiresAt: addDaysIso2(-2),
      // expired for expiry blocking verification
      status: "available",
      screening: { hiv: "non_reactive", hbv: "non_reactive", hcv: "non_reactive", malaria: "non_reactive", syphilis: "non_reactive" },
      testedByName: "Dr. Ananya Banerjee",
      testedAt: addDaysIso2(-7)
    },
    {
      ...base7("bbu-seed-3"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      unitNumber: "BB-AHM/2026-27/00003",
      donorId: "bdn-seed-3",
      donorName: "Hardik Patel",
      bloodGroup: "A-",
      component: "PRBC",
      volumeMl: 350,
      collectedAt: addDaysIso2(-1),
      expiresAt: addDaysIso2(34),
      status: "collected",
      screening: { hiv: "pending", hbv: "pending", hcv: "pending", malaria: "pending", syphilis: "pending" }
    },
    {
      ...base7("bbu-seed-4"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      unitNumber: "BB-AHM/2026-27/00004",
      donorId: "bdn-seed-1",
      donorName: "Kunalbhai Parmar",
      bloodGroup: "O+",
      component: "FFP",
      volumeMl: 220,
      collectedAt: addDaysIso2(-3),
      expiresAt: addDaysIso2(180),
      status: "reserved",
      screening: { hiv: "non_reactive", hbv: "non_reactive", hcv: "non_reactive", malaria: "non_reactive", syphilis: "non_reactive" },
      testedByName: "Dr. Ananya Banerjee",
      testedAt: addDaysIso2(-2),
      reservedForPatientId: pat1.id,
      reservedForPatientName: pat1.fullName,
      crossmatchId: "xm-seed-1"
    }
  ];
  const bloodCrossmatches = [
    {
      ...base7("xm-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      crossmatchNumber: "XM-00001",
      patientId: pat1.id,
      patientName: pat1.fullName,
      patientUhid: pat1.uhid,
      patientBloodGroup: "O+",
      unitId: "bbu-seed-4",
      unitNumber: "BB-AHM/2026-27/00004",
      unitBloodGroup: "O+",
      component: "FFP",
      compatibility: "compatible",
      testedById: "usr-arogya-labtech",
      testedByName: "Harshad Parmar",
      testedAt: addDaysIso2(0),
      validUntil: addDaysIso2(3),
      notes: "Major & minor crossmatch compatible at 37C AHG phase"
    }
  ];
  const transfusionReactions = [];
  const cssdCycles = [
    {
      ...base7("ccyc-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      cycleNumber: "CSSD-AHM/2026-27/00001",
      autoclaveId: "AUTOCLAVE-01",
      batchCode: "BATCH-2026-041",
      cycleDate: addDaysIso2(-1),
      temperatureC: 134,
      pressurePsi: 30,
      holdingMinutes: 18,
      chemicalIndicator: "pass",
      biologicalIndicator: "pass",
      status: "passed",
      setIds: ["cset-seed-1", "cset-seed-3"],
      setCodes: ["CSSD-LAP-01", "CSSD-OBG-01"],
      operatorName: "Dinesh Rathod"
    }
  ];
  const cssdSets = [
    {
      ...base7("cset-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      setCode: "CSSD-LAP-01",
      name: "Laparoscopic Cholecystectomy Set",
      department: "OT Complex",
      instruments: [
        { name: "Trocar 10mm", qty: 2 },
        { name: "Maryland Dissector", qty: 1 },
        { name: "Clip Applicator", qty: 1 }
      ],
      status: "sterile",
      currentCycleId: "ccyc-seed-1",
      currentBatchCode: "BATCH-2026-041"
    },
    {
      ...base7("cset-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      setCode: "CSSD-ORT-01",
      name: "Ortho Major Fracture Plating Tray",
      department: "Orthopaedics OT",
      instruments: [
        { name: "Bone Holding Forceps", qty: 4 },
        { name: "Periosteal Elevator", qty: 2 }
      ],
      status: "dirty"
    },
    {
      ...base7("cset-seed-3"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      setCode: "CSSD-OBG-01",
      name: "Normal Delivery & Episiotomy Pack",
      department: "Labour Room",
      instruments: [
        { name: "Cord Clamp Scissors", qty: 1 },
        { name: "Sponge Holder", qty: 2 }
      ],
      status: "issued",
      currentCycleId: "ccyc-seed-1",
      currentBatchCode: "BATCH-2026-041",
      issuedToLocation: "Labour Room 1",
      issuedAt: addDaysIso2(0),
      issuedByName: "Dinesh Rathod"
    }
  ];
  const dietOrders = [
    {
      ...base7("diet-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      orderNumber: "DIET-00001",
      patientId: pat3.id,
      patientName: pat3.fullName,
      patientUhid: pat3.uhid,
      admissionId: "adm-ahm-101",
      wardBed: "AHM-ICU-01",
      dietType: "Cardiac Low-Salt",
      isNpo: false,
      mealSlot: "Lunch",
      mealItems: ["Moong Dal Khichdi (Unsalted)", "Steamed Bottle Gourd", "Buttermilk"],
      calorieTarget: 1600,
      status: "delivered",
      kitchenTicketNumber: "KOT-00001",
      ticketGeneratedAt: addDaysIso2(0),
      deliveredAt: addDaysIso2(0),
      deliveredByName: "Dietary Attendant",
      billableMeal: false,
      mealChargePaise: 0
    },
    {
      ...base7("diet-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      orderNumber: "DIET-00002",
      patientId: pat1.id,
      patientName: pat1.fullName,
      patientUhid: pat1.uhid,
      wardBed: "Pre-Op Surgical",
      dietType: "NPO",
      isNpo: true,
      mealSlot: "Breakfast",
      mealItems: ["NPO \u2014 Nil Per Oral for Anaesthesia"],
      specialInstructions: "Strict NPO from midnight for scheduled procedure",
      status: "ordered",
      billableMeal: false,
      mealChargePaise: 0
    }
  ];
  const hkTasks = [
    {
      ...base7("hkt-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      taskNumber: "HK-AHM/2026-27/00001",
      taskKind: "bed_turnaround",
      bedId: "bed-ahm-gw-4",
      bedCode: "AHM-GW-04",
      wardName: "Sardar General Ward",
      priority: "urgent",
      assignedToName: "Rameshbhai Solanki",
      status: "pending",
      slaMinutes: 30,
      requestedAt: addDaysIso2(0),
      notes: "Terminal bed cleaning & linen change before next admission"
    },
    {
      ...base7("hkt-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      taskNumber: "HK-AHM/2026-27/00002",
      taskKind: "ot_terminal_clean",
      wardName: "Modular OT-1",
      priority: "urgent",
      assignedToName: "Kantibhai Parmar",
      status: "in_progress",
      slaMinutes: 45,
      requestedAt: addDaysIso2(0),
      startedAt: addDaysIso2(0),
      notes: "Carbolisation & HEPA filter check"
    }
  ];
  const linenLogs = [
    {
      ...base7("lin-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      logDate: today,
      wardName: "Cardiac ICU",
      itemName: "ICU Bedsheet & Drawsheet Set",
      dirtyQty: 12,
      cleanIssuedQty: 14,
      damagedQty: 1,
      status: "issued",
      handledByName: "Laundry Supervisor"
    }
  ];
  const bmwLogs = [
    {
      ...base7("bmw-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      logDate: today,
      wardName: "Pathology & Microbiology",
      yellowKg: 6.4,
      redKg: 9.2,
      whiteKg: 1.8,
      blueKg: 3.1,
      manifestNumber: "BMW-202604-0001",
      handedOverTo: "Gujarat Enviro CBWTF Van GJ-01-BW-4412",
      status: "dispatched"
    }
  ];
  const facilityTickets = [
    {
      ...base7("fac-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      ticketNumber: "FAC-00001",
      location: "Cardiac ICU \u2014 Bay 2",
      category: "HVAC",
      description: "Return air diffuser temperature fluctuating above 22\xB0C",
      priority: "urgent",
      assignedToName: "Mahesh Mistri (HVAC Tech)",
      status: "in_progress"
    }
  ];
  const biomedAssets = [
    {
      ...base7("bme-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      assetCode: "BME-ICU-001",
      name: "Multipara Patient Monitor (7-Para)",
      manufacturer: "Mindray",
      model: "BeneView T8",
      serialNumber: "MR-BV8-99412",
      department: "Cardiac ICU",
      location: "ICU Bed 01",
      purchaseDate: "2024-06-15",
      warrantyUntil: "2027-06-14",
      amcVendor: "Mindray India Care",
      amcExpiry: addDaysIso2(180).slice(0, 10),
      lastPmDate: addDaysIso2(-60).slice(0, 10),
      nextPmDate: addDaysIso2(120).slice(0, 10),
      lastCalibrationDate: addDaysIso2(-90).slice(0, 10),
      nextCalibrationDate: addDaysIso2(90).slice(0, 10),
      status: "operational"
    },
    {
      ...base7("bme-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      assetCode: "BME-ER-002",
      name: "Biphasic Defibrillator with Pacing",
      manufacturer: "Philips",
      model: "HeartStart MRx",
      serialNumber: "PH-DFB-44210",
      department: "Emergency (ER)",
      location: "ER-RESUS-01",
      purchaseDate: "2023-03-10",
      warrantyUntil: "2026-03-09",
      amcVendor: "MedTech Biomedical Services",
      amcExpiry: addDaysIso2(90).slice(0, 10),
      lastPmDate: addDaysIso2(-180).slice(0, 10),
      nextPmDate: addDaysIso2(10).slice(0, 10),
      lastCalibrationDate: addDaysIso2(-380).slice(0, 10),
      nextCalibrationDate: addDaysIso2(-15).slice(0, 10),
      // Overdue calibration flag
      status: "calibration_overdue"
    },
    {
      ...base7("bme-seed-3"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      assetCode: "BME-ICU-003",
      name: "ICU Invasive Ventilator",
      manufacturer: "Drager",
      model: "Evita V600",
      serialNumber: "DR-V600-77109",
      department: "Cardiac ICU",
      location: "ICU Bed 02",
      purchaseDate: "2025-01-20",
      warrantyUntil: "2028-01-19",
      amcVendor: "Drager Medical India",
      amcExpiry: addDaysIso2(300).slice(0, 10),
      lastPmDate: addDaysIso2(-30).slice(0, 10),
      nextPmDate: addDaysIso2(150).slice(0, 10),
      lastCalibrationDate: addDaysIso2(-45).slice(0, 10),
      nextCalibrationDate: addDaysIso2(135).slice(0, 10),
      status: "operational"
    }
  ];
  const biomedServiceLogs = [
    {
      ...base7("bml-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      assetId: "bme-seed-1",
      assetCode: "BME-ICU-001",
      assetName: "Multipara Patient Monitor (7-Para)",
      kind: "calibration",
      performedDate: addDaysIso2(-90).slice(0, 10),
      performedBy: "NABL CalibLab Engineer",
      certificateNo: "CAL-2026-1092",
      result: "pass",
      nextDueDate: addDaysIso2(90).slice(0, 10)
    }
  ];
  const biomedBreakdowns = [
    {
      ...base7("bmb-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      ticketNumber: "BME-BRK-0001",
      assetId: "bme-seed-3",
      assetCode: "BME-ICU-003",
      assetName: "ICU Invasive Ventilator",
      reportedByName: "Sister Lincy Thomas",
      faultDescription: "Expiratory valve calibration drift resolved after membrane swap",
      severity: "minor",
      status: "resolved",
      reportedAt: addDaysIso2(-2),
      resolvedAt: addDaysIso2(-1),
      downtimeHours: 4,
      repairCostPaise: 45e4,
      resolutionNotes: "Replaced expiratory cassette & verified tidal volume accuracy"
    }
  ];
  const ambulanceVehicles = [
    {
      ...base7("ambv-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      vehicleNumber: "GJ-01-AM-1081",
      vehicleType: "ALS",
      driverName: "Prakashbhai Makwana",
      driverMobile: "9825091081",
      emtName: "Vikas Chauhan (EMT)",
      odometerKm: 42180,
      status: "available"
    },
    {
      ...base7("ambv-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      vehicleNumber: "GJ-01-AM-1082",
      vehicleType: "BLS",
      driverName: "Sureshbhai Dabhi",
      driverMobile: "9825091082",
      emtName: "Komal Jadeja (EMT)",
      odometerKm: 31840,
      status: "available"
    }
  ];
  const ambulanceTrips = [
    {
      ...base7("ambt-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      tripNumber: "AMB-AHM/2026-27/00001",
      vehicleId: "ambv-seed-1",
      vehicleNumber: "GJ-01-AM-1081",
      vehicleType: "ALS",
      patientId: pat4.id,
      patientName: pat4.fullName,
      patientUhid: pat4.uhid,
      contactMobile: pat4.mobile,
      pickupLocation: "Satellite Cross Road, Ahmedabad",
      dropLocation: "Arogya Emergency Gate",
      tripKind: "incoming_er",
      status: "completed",
      bookedAt: addDaysIso2(-1),
      dispatchedAt: addDaysIso2(-1),
      completedAt: addDaysIso2(-1),
      startKm: 42168,
      endKm: 42180,
      distanceKm: 12,
      baseFarePaise: 25e4,
      perKmPaise: 6500,
      totalFarePaise: 328e3
    }
  ];
  const mortuaryRecords = [
    {
      ...base7("mort-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      mortuaryNumber: "MORT-AHM/2026-27/00001",
      patientId: "pat-arogya-8",
      deceasedName: "Nirali Acharya",
      patientUhid: "AHM/2026-27/00008",
      ageYears: 72,
      sex: "F",
      dateTimeOfDeath: addDaysIso2(0),
      causeOfDeath: "Refractory septic shock",
      isMlc: false,
      chamberCode: "MORT-CH-01",
      tagNumber: "TAG-2026-001",
      taggedByName: "Sister Lincy Thomas",
      taggedAt: addDaysIso2(0),
      deathCertificateNo: "MCCD-AHM-2026-0412",
      nocPoliceObtained: true,
      billingCleared: false,
      status: "awaiting_clearance"
    }
  ];
  const haiCases = [
    {
      ...base7("hai-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      caseNumber: "HAI-0001",
      patientId: pat3.id,
      patientName: pat3.fullName,
      patientUhid: pat3.uhid,
      wardName: "Cardiac ICU",
      bedCode: "AHM-ICU-01",
      infectionType: "CAUTI",
      organism: "ESBL Klebsiella pneumoniae",
      detectedAt: addDaysIso2(-2),
      status: "confirmed",
      isolationRequired: true,
      isolationType: "Contact",
      notes: "Foley changed; strict contact precautions & gowning posted at bay door"
    },
    {
      ...base7("hai-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      caseNumber: "HAI-0002",
      patientId: pat4.id,
      patientName: pat4.fullName,
      patientUhid: pat4.uhid,
      wardName: "Cardiac ICU",
      bedCode: "AHM-ICU-02",
      infectionType: "CAUTI",
      organism: "Pseudomonas aeruginosa (provisional)",
      detectedAt: addDaysIso2(-1),
      status: "suspected",
      isolationRequired: true,
      isolationType: "Contact",
      notes: "Triggered same-ward cluster surveillance"
    }
  ];
  const handHygieneAudits = [
    {
      ...base7("hha-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      auditDate: today,
      wardName: "Cardiac ICU",
      staffCategory: "Nurses",
      opportunitiesObserved: 40,
      compliantMoments: 36,
      compliancePercent: 90,
      auditorName: "Sister Lincy Thomas",
      remarks: "WHO 5 Moments observed during morning shift"
    }
  ];
  const qualityIndicators = [
    {
      ...base7("qind-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      code: "QI-FALL-01",
      name: "Inpatient Fall Rate (per 1000 patient-days)",
      category: "Patient Safety",
      targetValue: 1.5,
      actualValue: 0.8,
      unit: "/1000 days",
      period: today.slice(0, 7),
      status: "on_target"
    },
    {
      ...base7("qind-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      code: "QI-MED-02",
      name: "High-Risk Medication Near-Miss Rate",
      category: "Clinical",
      targetValue: 1,
      actualValue: 1.4,
      unit: "%",
      period: today.slice(0, 7),
      status: "breach"
    }
  ];
  const qualityIncidents = [
    {
      ...base7("qinc-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      incidentNumber: "INC-00001",
      reportedAt: addDaysIso2(-1),
      reportedByName: "Sister Lincy Thomas",
      location: "Sardar General Ward",
      category: "Near Miss",
      severity: "near_miss",
      description: "Sound-alike Inj Ceftriaxone / Cefoperazone tray placement corrected prior to administration",
      status: "rca_in_progress",
      rcaSummary: "Adjacent bin labelling without tall-man lettering"
    }
  ];
  const qualityChecklists = [
    {
      ...base7("qchk-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      title: "Crash Cart & Emergency Drug Readiness Audit",
      department: "Cardiac ICU",
      auditDate: today,
      auditorName: "Meera Trivedi",
      totalItems: 20,
      passedItems: 19,
      scorePercent: 95,
      status: "completed",
      findings: "1 backup laryngoscope bulb replaced immediately"
    }
  ];
  const controlledDocuments = [
    {
      ...base7("qdoc-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      docCode: "SOP-ICU-004",
      title: "High-Alert Medication Double-Check & LASA Policy",
      department: "Nursing & Pharmacy",
      versionNo: "2.1",
      effectiveDate: "2026-01-15",
      reviewDueDate: "2027-01-14",
      ownerName: "Dr. Kavita Deshmukh",
      status: "approved"
    },
    {
      ...base7("qdoc-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      docCode: "SOP-CSSD-002",
      title: "Autoclave Biological Indicator & Batch Recall Protocol",
      department: "CSSD",
      versionNo: "1.4",
      effectiveDate: "2026-02-01",
      reviewDueDate: "2027-01-31",
      ownerName: "Dinesh Rathod",
      status: "approved"
    }
  ];
  const grievanceTickets = [
    {
      ...base7("grv-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      ticketNumber: "GRV-AHM/2026-27/00001",
      patientId: pat1.id,
      complainantName: pat1.fullName,
      mobile: pat1.mobile,
      category: "Billing",
      severity: "high",
      subject: "Clarification on pre-auth room tariff difference",
      description: "Patient attendant requested itemised breakdown of twin-sharing vs general ward upgrade fee.",
      ownerId: "usr-arogya-billing",
      ownerName: "Sneha Chawla",
      status: "open",
      slaHours: 12,
      slaDeadlineAt: addDaysIso2(-0.25),
      // Already past SLA by 6 hours for immediate escalation timer testing
      escalationLevel: 0,
      patientAcknowledged: false
    },
    {
      ...base7("grv-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      ticketNumber: "GRV-AHM/2026-27/00002",
      patientId: pat4.id,
      complainantName: pat4.fullName,
      mobile: pat4.mobile,
      category: "Waiting Time",
      severity: "medium",
      subject: "OPD phlebotomy counter queue delay",
      description: "Morning fasting sample queue exceeded 25 minutes.",
      ownerId: "usr-arogya-admin",
      ownerName: "Meera Trivedi",
      status: "resolved",
      slaHours: 24,
      slaDeadlineAt: addDaysIso2(0.5),
      escalationLevel: 0,
      resolutionNote: "Opened second morning phlebotomy bay between 08:00 and 10:30.",
      resolvedByName: "Meera Trivedi",
      resolvedAt: addDaysIso2(0),
      patientAcknowledged: false
    }
  ];
  const hrEmployees = [
    {
      ...base7("emp-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      employeeCode: "EMP-0001",
      fullName: "Dr. Kavita Deshmukh",
      roleTitle: "Senior Physician (MD)",
      department: "General Medicine",
      mobile: "9825011226",
      email: "doctor@arogyacare.in",
      linkedUserId: "usr-arogya-doc1",
      joiningDate: "2021-05-01",
      basicSalaryPaise: 12e6,
      hraPaise: 4e6,
      allowancesPaise: 2e6,
      pfApplicable: true,
      esicApplicable: false,
      professionalTaxPaise: 2e4,
      revenueSharePercent: 25,
      licenceType: "GMC / NMC Medical Registration",
      licenceNumber: "G-44182",
      licenceExpiryDate: addDaysIso2(365).slice(0, 10),
      graceDays: 15,
      status: "active"
    },
    {
      ...base7("emp-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      employeeCode: "EMP-0002",
      fullName: "Sister Lincy Thomas",
      roleTitle: "Nursing Supervisor",
      department: "Nursing",
      mobile: "9825011231",
      email: "nurse@arogyacare.in",
      linkedUserId: "usr-arogya-nurse",
      joiningDate: "2022-02-15",
      basicSalaryPaise: 32e5,
      hraPaise: 12e5,
      allowancesPaise: 6e5,
      pfApplicable: true,
      esicApplicable: false,
      professionalTaxPaise: 2e4,
      revenueSharePercent: 0,
      licenceType: "Gujarat Nursing Council (GNC)",
      licenceNumber: "GNC-88120",
      licenceExpiryDate: addDaysIso2(240).slice(0, 10),
      graceDays: 15,
      status: "active"
    },
    {
      ...base7("emp-seed-3"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      employeeCode: "EMP-0003",
      fullName: "Rajeshwari Gohil",
      roleTitle: "OT & Anaesthesia Technician",
      department: "Operation Theatre",
      mobile: "9825011299",
      email: "rajeshwari.ot@arogyacare.in",
      joiningDate: "2023-08-01",
      basicSalaryPaise: 12e5,
      hraPaise: 4e5,
      allowancesPaise: 25e4,
      pfApplicable: true,
      esicApplicable: true,
      professionalTaxPaise: 2e4,
      revenueSharePercent: 0,
      licenceType: "Allied Health / OT Tech Registration",
      licenceNumber: "AHT-2023-554",
      licenceExpiryDate: addDaysIso2(-45).slice(0, 10),
      // Expired past 15-day grace period -> blocks scheduling
      graceDays: 15,
      status: "active"
    }
  ];
  const hrRosterShifts = [
    {
      ...base7("ros-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      employeeId: "emp-seed-1",
      employeeCode: "EMP-0001",
      employeeName: "Dr. Kavita Deshmukh",
      department: "General Medicine",
      shiftDate: today,
      shiftCode: "Morning",
      status: "scheduled"
    },
    {
      ...base7("ros-seed-2"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      employeeId: "emp-seed-2",
      employeeCode: "EMP-0002",
      employeeName: "Sister Lincy Thomas",
      department: "Nursing",
      shiftDate: today,
      shiftCode: "Morning",
      status: "scheduled"
    }
  ];
  const hrAttendance = [];
  const hrLeaves = [
    {
      ...base7("lv-seed-1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      employeeId: "emp-seed-2",
      employeeName: "Sister Lincy Thomas",
      leaveType: "CL",
      fromDate: addDaysIso2(5).slice(0, 10),
      toDate: addDaysIso2(6).slice(0, 10),
      days: 2,
      reason: "Family function in Vadodara",
      status: "pending"
    }
  ];
  const hrPayrollRuns = [];
  return {
    bloodDonors,
    bloodUnits,
    bloodCrossmatches,
    transfusionReactions,
    cssdSets,
    cssdCycles,
    dietOrders,
    hkTasks,
    linenLogs,
    bmwLogs,
    facilityTickets,
    biomedAssets,
    biomedServiceLogs,
    biomedBreakdowns,
    ambulanceVehicles,
    ambulanceTrips,
    mortuaryRecords,
    haiCases,
    handHygieneAudits,
    qualityIndicators,
    qualityIncidents,
    qualityChecklists,
    controlledDocuments,
    grievanceTickets,
    hrEmployees,
    hrRosterShifts,
    hrAttendance,
    hrLeaves,
    hrPayrollRuns
  };
}

// src/api/seedStep9.ts
var SEED_TS8 = "2026-04-03T08:00:00.000Z";
function base8(id, tenantId = "ten-arogya", actor = "usr-arogya-admin") {
  return {
    id,
    tenantId,
    createdAt: SEED_TS8,
    createdBy: actor,
    updatedAt: SEED_TS8,
    updatedBy: actor,
    version: 1,
    deletedAt: null
  };
}
function buildStep9SeedData() {
  const aiFeatureConfigs = [
    {
      ...base8("aiconf-arogya", "ten-arogya"),
      features: {
        visit_note_draft: true,
        chart_summary: true,
        billing_anomaly: true,
        no_show_risk: true,
        owner_kpi_qa: true
      },
      providerName: "MockAssistiveAiProvider (Offline Deterministic Mode \u2014 No Browser Key)",
      modelId: "taqvion-mock-assist-v1",
      isMockProvider: true
    },
    {
      ...base8("aiconf-surya", "ten-surya", "usr-surya-owner"),
      features: {
        visit_note_draft: true,
        chart_summary: true,
        billing_anomaly: true,
        no_show_risk: true,
        owner_kpi_qa: true
      },
      providerName: "MockAssistiveAiProvider (Offline Deterministic Mode \u2014 No Browser Key)",
      modelId: "taqvion-mock-assist-v1",
      isMockProvider: true
    }
  ];
  const aiInteractionLogs = [
    {
      ...base8("ailog-seed-1", "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      feature: "chart_summary",
      providerLabel: "MockAssistiveAiProvider (Client-Safe Deterministic)",
      model: "taqvion-mock-assist-v1",
      promptVersion: "chart-sum-v1.0",
      patientId: "pat-arogya-1",
      inputSummary: "Chart summary requested for UHID AHM/2026-27/00001 (Aarav Vyas)",
      outputText: "AI DRAFT \u2014 Longitudinal Summary: 42M with essential hypertension and Type 2 DM; severe Penicillin allergy flagged. Recent OPD follow-up notes BP stable; CBC & HbA1c released.",
      sourceLinks: [
        { label: "Patient 360", recordType: "patient", recordId: "pat-arogya-1", route: "/patients/pat-arogya-1" }
      ],
      isAiDraft: true,
      requiresClinicianSignoff: true,
      reviewerAction: "reviewed_noted",
      reviewerId: "usr-arogya-doc1",
      reviewerName: "Dr. Kavita Deshmukh",
      reviewedAt: SEED_TS8,
      reviewNote: "Verified against patient chart during OPD consult.",
      phiExcluded: false
    }
  ];
  const scheduledReports = [
    {
      ...base8("schrep-1", "ten-arogya", "usr-arogya-owner"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      name: "Daily Executive Revenue & Occupancy Digest",
      reportType: "owner_kpi_summary",
      cadence: "daily",
      format: "csv",
      recipients: "owner@arogyacare.in, admin@arogyacare.in",
      lastRunAt: SEED_TS8,
      isActive: true
    },
    {
      ...base8("schrep-2", "ten-arogya", "usr-arogya-owner"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      name: "Weekly Claim Rejections & Data Quality Audit",
      reportType: "data_quality_audit",
      cadence: "weekly",
      format: "pdf",
      recipients: "owner@arogyacare.in, billing@arogyacare.in",
      isActive: true
    }
  ];
  const patientPortalPrefs = [
    {
      patientId: "pat-arogya-1",
      language: "en",
      largeText: false,
      lowBandwidth: false,
      updatedAt: SEED_TS8
    }
  ];
  const otpChallenges = [];
  const familyMinorPatient = {
    ...base8("pat-arogya-minor-1", "ten-arogya", "usr-arogya-rec"),
    hospitalId: "hosp-arogya-1",
    branchId: "br-ahm",
    uhid: "AHM/2026-27/00091",
    fullName: "Reyansh Vyas",
    sex: "M",
    dob: "2017-08-14",
    ageYears: 8,
    mobile: "9825099001",
    city: "Ahmedabad",
    pinCode: "380009",
    bloodGroup: "O+",
    guardianName: "Aarav Vyas",
    guardianRelation: "Father",
    allergies: [],
    alerts: ["Paediatric growth follow-up"],
    payerClass: "cash"
  };
  const dqIncompletePatient = {
    ...base8("pat-arogya-dq-1", "ten-arogya", "usr-arogya-rec"),
    hospitalId: "hosp-arogya-1",
    branchId: "br-ahm",
    uhid: "AHM/2026-27/00092",
    fullName: "Kavya Pandya (DQ Sample)",
    sex: "F",
    dob: "2019-03-10",
    ageYears: 7,
    mobile: "9825099092",
    city: "Ahmedabad",
    pinCode: "",
    // deliberate missing PIN + missing guardian on minor
    bloodGroup: "A+",
    allergies: [],
    alerts: [],
    payerClass: "cash"
  };
  const extraConsents = [
    {
      ...base8("con-minor-1", "ten-arogya", "usr-arogya-rec"),
      patientId: familyMinorPatient.id,
      consentType: "treatment",
      consentVersion: "v2.1-GUJ",
      language: "en",
      status: "active",
      grantedAt: SEED_TS8,
      revokedAt: null,
      capturedBy: "Priya Solanki (Guardian Consent)"
    },
    {
      ...base8("con-minor-2", "ten-arogya", "usr-arogya-rec"),
      patientId: familyMinorPatient.id,
      consentType: "data_sharing",
      consentVersion: "v2.1-GUJ",
      language: "en",
      status: "active",
      grantedAt: SEED_TS8,
      revokedAt: null,
      capturedBy: "Priya Solanki (Guardian Consent)"
    }
  ];
  const staleDate = new Date(Date.now() - 12 * 864e5).toISOString();
  const extraCharges = [
    {
      id: "chg-dq-orphan-1",
      tenantId: "ten-arogya",
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: "pat-arogya-2",
      sourceRef: "orphan_sample:missing_bill_ref",
      serviceId: "srv-ten-arogya-5",
      serviceName: "Dressing & Minor Wound Care (Stale Unbilled)",
      category: "procedure",
      priceList: "cash",
      quantity: 1,
      unitPricePaise: 45e3,
      gstPercent: 0,
      totalPaise: 45e3,
      description: "Seeded stale unbilled orphan charge for Data Quality detection",
      status: "unbilled",
      createdAt: staleDate,
      createdBy: "usr-arogya-nurse",
      updatedAt: staleDate,
      updatedBy: "usr-arogya-nurse",
      version: 1,
      deletedAt: null
    }
  ];
  return {
    aiFeatureConfigs,
    aiInteractionLogs,
    scheduledReports,
    patientPortalPrefs,
    otpChallenges,
    extraPatients: [familyMinorPatient, dqIncompletePatient],
    extraConsents,
    extraCharges
  };
}

// src/api/seedStep9b.ts
var SEED_TS9 = "2026-04-01T09:00:00.000Z";
function base9(id, tenantId, createdBy = "system") {
  return {
    id,
    tenantId,
    createdAt: SEED_TS9,
    createdBy,
    updatedAt: SEED_TS9,
    updatedBy: createdBy,
    version: 1,
    deletedAt: null
  };
}
var TELEMEDICINE_LEGAL_DISCLAIMER = "UNVERIFIED DEMO POLICY: All configurable telemedicine rules below (consultation eligibility, drug schedule restrictions, follow-up limits, recording consent) are marked UNVERIFIED. Current NMC Telemedicine Practice Guidelines (India) and state medical council rules MUST be reviewed and signed off by the hospital\u2019s legal adviser before real clinical use.";
function buildStep9bSeedData(patients, services, priceVersions) {
  const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const extraServices = [
    {
      ...base9("srv-ten-arogya-tele-1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      code: "TELE-CONS-01",
      name: "Video Teleconsultation \u2014 General Medicine",
      category: "consultation",
      departmentName: "General Medicine",
      sacHsnCode: "999312",
      gstPercent: 0,
      isActive: true
    },
    {
      ...base9("srv-ten-arogya-tele-2", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      code: "TELE-CARD-01",
      name: "Video Teleconsultation \u2014 Senior Cardiologist",
      category: "consultation",
      departmentName: "Cardiology",
      sacHsnCode: "999312",
      gstPercent: 0,
      isActive: true
    },
    {
      ...base9("srv-ten-surya-tele-1", "ten-surya"),
      hospitalId: "hosp-surya-1",
      code: "SY-TELE-CARD",
      name: "Video Teleconsultation \u2014 Cardiology",
      category: "consultation",
      departmentName: "Interventional Cardiology",
      sacHsnCode: "999312",
      gstPercent: 0,
      isActive: true
    }
  ];
  const multipliers = {
    cash: 1,
    corporate: 0.9,
    tpa: 1.15,
    pmjay: 0.7,
    staff: 0.5
  };
  const baseRates = {
    "srv-ten-arogya-tele-1": 5e4,
    // ₹500
    "srv-ten-arogya-tele-2": 1e5,
    // ₹1000
    "srv-ten-surya-tele-1": 12e4
    // ₹1200
  };
  const extraPriceVersions = [];
  extraServices.forEach((srv) => {
    Object.keys(multipliers).forEach((plist) => {
      extraPriceVersions.push({
        ...base9(`pv-${srv.id}-${plist}-v1`, srv.tenantId),
        serviceId: srv.id,
        priceList: plist,
        amountPaise: Math.round(baseRates[srv.id] * multipliers[plist] / 100) * 100,
        effectiveFrom: SEED_TS9,
        supersededAt: null,
        changeReason: "Initial FY 2026-27 Teleconsultation tariff",
        isCurrent: true
      });
    });
  });
  const teleconsultSchedules = [
    {
      ...base9("telsch-ahm-doc1", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      workingDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
      sessions: [
        { label: "Morning Tele-OPD", startTime: "12:00", endTime: "13:30" },
        { label: "Evening Tele-OPD", startTime: "18:00", endTime: "19:30" }
      ],
      slotLengthMinutes: 15,
      maxSlotsPerSession: 6,
      teleconsultServiceId: "srv-ten-arogya-tele-1",
      feePaise: 5e4,
      isActive: true
    },
    {
      ...base9("telsch-ahm-doc3", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      doctorId: "usr-arogya-doc3",
      doctorName: "Dr. Siddharth Nair",
      departmentName: "Cardiology",
      workingDays: ["Mon", "Wed", "Fri", "Sat"],
      sessions: [{ label: "Cardiology Video Clinic", startTime: "15:00", endTime: "16:30" }],
      slotLengthMinutes: 20,
      maxSlotsPerSession: 4,
      teleconsultServiceId: "srv-ten-arogya-tele-2",
      feePaise: 1e5,
      isActive: true
    },
    {
      ...base9("telsch-pun-doc1", "ten-surya"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      doctorId: "usr-surya-owner",
      doctorName: "Dr. Arvind Kulkarni",
      departmentName: "Interventional Cardiology",
      workingDays: ["Mon", "Tue", "Thu", "Fri", "Sat"],
      sessions: [{ label: "Pune Heart Tele-Clinic", startTime: "16:00", endTime: "17:30" }],
      slotLengthMinutes: 20,
      maxSlotsPerSession: 4,
      teleconsultServiceId: "srv-ten-surya-tele-1",
      feePaise: 12e4,
      isActive: true
    }
  ];
  const teleconsultPolicies = [
    {
      ...base9("telpol-arogya", "ten-arogya", "usr-arogya-admin"),
      hospitalId: "hosp-arogya-1",
      recordingAllowedByTenant: false,
      // Recording OFF by default
      allowFirstConsultRoutine: true,
      maxFollowUpGapDays: 90,
      restrictedDrugClasses: ["X_Narcotic", "H1"],
      requirePreVisitPayment: true,
      legalDisclaimer: TELEMEDICINE_LEGAL_DISCLAIMER,
      rules: [
        {
          key: "first_consult_eligibility",
          label: "First-Consult Video Eligibility [UNVERIFIED]",
          description: "Allow non-emergency first consultations over video without physical examination.",
          enabled: true,
          valueText: "Routine / Chronic Screening Allowed (Exclude Red-Flag ER)",
          isUnverified: true
        },
        {
          key: "restricted_drug_classes",
          label: "Restricted Drug Classes (Schedule X / Narcotics / H1) [UNVERIFIED]",
          description: "Block or warn against prescribing Schedule X / Narcotics / H1 drugs during teleconsultation.",
          enabled: true,
          valueText: "X_Narcotic, H1",
          isUnverified: true
        },
        {
          key: "max_followup_gap",
          label: "Maximum Follow-Up Window (Days) [UNVERIFIED]",
          description: "Maximum gap since last physical visit to qualify as follow-up teleconsultation.",
          enabled: true,
          valueText: "90 days",
          isUnverified: true
        },
        {
          key: "recording_privacy_gate",
          label: "Session Video Recording Tenant Switch [UNVERIFIED]",
          description: "Tenant-wide master toggle; requires explicit patient recording consent before room recording can start.",
          enabled: false,
          valueText: "Disabled by default",
          isUnverified: true
        }
      ]
    },
    {
      ...base9("telpol-surya", "ten-surya", "usr-surya-owner"),
      hospitalId: "hosp-surya-1",
      recordingAllowedByTenant: false,
      allowFirstConsultRoutine: false,
      maxFollowUpGapDays: 60,
      restrictedDrugClasses: ["X_Narcotic", "H1"],
      requirePreVisitPayment: true,
      legalDisclaimer: TELEMEDICINE_LEGAL_DISCLAIMER,
      rules: [
        {
          key: "first_consult_eligibility",
          label: "First-Consult Video Eligibility [UNVERIFIED]",
          description: "Restrict teleconsultation to follow-up cardiac review unless emergency bypass approved.",
          enabled: false,
          valueText: "Follow-up only",
          isUnverified: true
        },
        {
          key: "restricted_drug_classes",
          label: "Restricted Drug Classes [UNVERIFIED]",
          description: "Disallow Schedule X / Narcotics / H1 on video prescriptions.",
          enabled: true,
          valueText: "X_Narcotic, H1",
          isUnverified: true
        },
        {
          key: "max_followup_gap",
          label: "Maximum Follow-Up Window [UNVERIFIED]",
          description: "Maximum gap since last in-person cardiac review.",
          enabled: true,
          valueText: "60 days",
          isUnverified: true
        }
      ]
    }
  ];
  const arogyaPat1 = patients.find((p) => p.id === "pat-arogya-1") ?? patients[0];
  const suryaPat1 = patients.find((p) => p.id === "pat-surya-1");
  const prevSrv = services.find((s) => s.id === "srv-ten-arogya-1");
  const prevPv = priceVersions.find((p) => p.serviceId === prevSrv?.id && p.priceList === "cash");
  void prevPv;
  const extraAppointments = [
    {
      ...base9("apt-tele-seed-1", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: arogyaPat1.id,
      patientName: arogyaPat1.fullName,
      patientUhid: arogyaPat1.uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      appointmentDate: today,
      slotTime: "12:15",
      source: "portal",
      visitType: "follow_up",
      appointmentType: "teleconsultation",
      status: "booked",
      chiefComplaint: "Review recent HbA1c and morning fasting sugar readings via video",
      bookedAt: `${today}T06:30:00.000Z`,
      chargeId: "chg-tele-seed-1"
    },
    {
      ...base9("apt-tele-seed-2", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: arogyaPat1.id,
      patientName: arogyaPat1.fullName,
      patientUhid: arogyaPat1.uhid,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      appointmentDate: "2026-04-04",
      slotTime: "12:00",
      source: "reception",
      visitType: "follow_up",
      appointmentType: "teleconsultation",
      status: "completed",
      chiefComplaint: "Follow-up headache & BP review",
      bookedAt: "2026-04-04T05:00:00.000Z",
      consultStartedAt: "2026-04-04T06:32:00.000Z",
      completedAt: "2026-04-04T06:48:00.000Z",
      chargeId: "chg-tele-seed-2"
    },
    {
      ...base9("apt-tele-seed-surya-1", "ten-surya", "usr-surya-owner"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      patientId: suryaPat1.id,
      patientName: suryaPat1.fullName,
      patientUhid: suryaPat1.uhid,
      doctorId: "usr-surya-owner",
      doctorName: "Dr. Arvind Kulkarni",
      departmentName: "Interventional Cardiology",
      appointmentDate: today,
      slotTime: "16:20",
      source: "portal",
      visitType: "follow_up",
      appointmentType: "teleconsultation",
      status: "booked",
      chiefComplaint: "Post-PTCA medication tolerance video check",
      bookedAt: `${today}T07:00:00.000Z`,
      chargeId: "chg-tele-seed-surya-1"
    }
  ];
  const extraCharges = [
    {
      ...base9("chg-tele-seed-1", "ten-arogya", "usr-arogya-patient"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: arogyaPat1.id,
      appointmentId: "apt-tele-seed-1",
      sourceRef: "teleconsult:tele-seed-1:fee",
      serviceId: "srv-ten-arogya-tele-1",
      serviceName: "Video Teleconsultation \u2014 General Medicine",
      category: "consultation",
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      priceVersionId: "pv-srv-ten-arogya-tele-1-cash-v1",
      priceList: "cash",
      quantity: 1,
      unitPricePaise: 5e4,
      gstPercent: 0,
      totalPaise: 5e4,
      description: "Pre-visit teleconsultation fee (12:15 slot)",
      billingDocId: "bdoc-tele-seed-1",
      status: "billed"
    },
    {
      ...base9("chg-tele-seed-2", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: arogyaPat1.id,
      appointmentId: "apt-tele-seed-2",
      sourceRef: "teleconsult:tele-seed-2:fee",
      serviceId: "srv-ten-arogya-tele-1",
      serviceName: "Video Teleconsultation \u2014 General Medicine",
      category: "consultation",
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      priceVersionId: "pv-srv-ten-arogya-tele-1-cash-v1",
      priceList: "cash",
      quantity: 1,
      unitPricePaise: 5e4,
      gstPercent: 0,
      totalPaise: 5e4,
      description: "Completed teleconsultation fee (2026-04-04)",
      billingDocId: "bdoc-tele-seed-2",
      status: "billed"
    },
    {
      ...base9("chg-tele-seed-surya-1", "ten-surya", "usr-surya-owner"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      patientId: suryaPat1.id,
      appointmentId: "apt-tele-seed-surya-1",
      sourceRef: "teleconsult:tele-seed-surya-1:fee",
      serviceId: "srv-ten-surya-tele-1",
      serviceName: "Video Teleconsultation \u2014 Cardiology",
      category: "consultation",
      doctorId: "usr-surya-owner",
      doctorName: "Dr. Arvind Kulkarni",
      priceVersionId: "pv-srv-ten-surya-tele-1-cash-v1",
      priceList: "cash",
      quantity: 1,
      unitPricePaise: 12e4,
      gstPercent: 0,
      totalPaise: 12e4,
      description: "Cardiology teleconsultation fee",
      billingDocId: "bdoc-tele-seed-surya-1",
      status: "billed"
    }
  ];
  const extraBillingDocs = [
    {
      ...base9("bdoc-tele-seed-1", "ten-arogya", "usr-arogya-patient"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      billNumber: `OPD-AHM/2026-27/00901`,
      seriesType: "opd",
      patientId: arogyaPat1.id,
      patientName: arogyaPat1.fullName,
      patientUhid: arogyaPat1.uhid,
      payerClass: arogyaPat1.payerClass,
      billedAt: `${today}T06:31:00.000Z`,
      dueDate: today,
      status: "paid",
      lines: [
        {
          id: "bl-tele-1",
          chargeId: "chg-tele-seed-1",
          sourceRef: "teleconsult:tele-seed-1:fee",
          serviceId: "srv-ten-arogya-tele-1",
          serviceName: "Video Teleconsultation \u2014 General Medicine",
          category: "consultation",
          quantity: 1,
          unitPricePaise: 5e4,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 5e4,
          gstPaise: 0,
          lineTotalPaise: 5e4
        }
      ],
      grossPaise: 5e4,
      discountPaise: 0,
      taxablePaise: 5e4,
      gstPaise: 0,
      netPayablePaise: 5e4,
      paidPaise: 5e4,
      refundedPaise: 0,
      balanceDuePaise: 0,
      tpaReceivablePaise: 0
    },
    {
      ...base9("bdoc-tele-seed-2", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      billNumber: `OPD-AHM/2026-27/00902`,
      seriesType: "opd",
      patientId: arogyaPat1.id,
      patientName: arogyaPat1.fullName,
      patientUhid: arogyaPat1.uhid,
      payerClass: arogyaPat1.payerClass,
      billedAt: "2026-04-04T05:05:00.000Z",
      dueDate: "2026-04-04",
      status: "paid",
      lines: [
        {
          id: "bl-tele-2",
          chargeId: "chg-tele-seed-2",
          sourceRef: "teleconsult:tele-seed-2:fee",
          serviceId: "srv-ten-arogya-tele-1",
          serviceName: "Video Teleconsultation \u2014 General Medicine",
          category: "consultation",
          quantity: 1,
          unitPricePaise: 5e4,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 5e4,
          gstPaise: 0,
          lineTotalPaise: 5e4
        }
      ],
      grossPaise: 5e4,
      discountPaise: 0,
      taxablePaise: 5e4,
      gstPaise: 0,
      netPayablePaise: 5e4,
      paidPaise: 5e4,
      refundedPaise: 0,
      balanceDuePaise: 0,
      tpaReceivablePaise: 0
    },
    {
      ...base9("bdoc-tele-seed-surya-1", "ten-surya", "usr-surya-owner"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      billNumber: `OPD-PUN/2026-27/00901`,
      seriesType: "opd",
      patientId: suryaPat1.id,
      patientName: suryaPat1.fullName,
      patientUhid: suryaPat1.uhid,
      payerClass: suryaPat1.payerClass,
      billedAt: `${today}T07:05:00.000Z`,
      dueDate: today,
      status: "issued",
      lines: [
        {
          id: "bl-tele-surya-1",
          chargeId: "chg-tele-seed-surya-1",
          sourceRef: "teleconsult:tele-seed-surya-1:fee",
          serviceId: "srv-ten-surya-tele-1",
          serviceName: "Video Teleconsultation \u2014 Cardiology",
          category: "consultation",
          quantity: 1,
          unitPricePaise: 12e4,
          discountPaise: 0,
          gstPercent: 0,
          taxablePaise: 12e4,
          gstPaise: 0,
          lineTotalPaise: 12e4
        }
      ],
      grossPaise: 12e4,
      discountPaise: 0,
      taxablePaise: 12e4,
      gstPaise: 0,
      netPayablePaise: 12e4,
      paidPaise: 0,
      refundedPaise: 0,
      balanceDuePaise: 12e4,
      tpaReceivablePaise: 0
    }
  ];
  const extraPayments = [
    {
      ...base9("pay-tele-seed-1", "ten-arogya", "usr-arogya-patient"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      receiptNumber: "RCPT-AHM/2026-27/00901",
      billId: "bdoc-tele-seed-1",
      billNumber: "OPD-AHM/2026-27/00901",
      patientId: arogyaPat1.id,
      patientName: arogyaPat1.fullName,
      patientUhid: arogyaPat1.uhid,
      kind: "bill_payment",
      totalAmountPaise: 5e4,
      splits: [{ mode: "upi", amountPaise: 5e4, referenceNumber: "UPI-PORTAL-TELE-901" }],
      collectedBy: "usr-arogya-patient",
      collectedByName: arogyaPat1.fullName,
      collectedAt: `${today}T06:32:00.000Z`
    },
    {
      ...base9("pay-tele-seed-2", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      receiptNumber: "RCPT-AHM/2026-27/00902",
      billId: "bdoc-tele-seed-2",
      billNumber: "OPD-AHM/2026-27/00902",
      patientId: arogyaPat1.id,
      patientName: arogyaPat1.fullName,
      patientUhid: arogyaPat1.uhid,
      kind: "bill_payment",
      totalAmountPaise: 5e4,
      splits: [{ mode: "upi", amountPaise: 5e4, referenceNumber: "UPI-DESK-TELE-902" }],
      collectedBy: "usr-arogya-rec",
      collectedByName: "Priya Solanki",
      collectedAt: "2026-04-04T05:06:00.000Z"
    }
  ];
  const teleconsultSessions = [
    {
      ...base9("tele-seed-1", "ten-arogya", "usr-arogya-patient"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      appointmentId: "apt-tele-seed-1",
      appointmentType: "teleconsultation",
      roomCode: "TELE-AHM-2026-001",
      patientId: arogyaPat1.id,
      patientName: arogyaPat1.fullName,
      patientUhid: arogyaPat1.uhid,
      patientAgeYears: arogyaPat1.ageYears,
      patientMobile: arogyaPat1.mobile,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      scheduledDate: today,
      slotTime: "12:15",
      bookingSource: "portal",
      chiefComplaint: "Review recent HbA1c and morning fasting sugar readings via video",
      status: "booked",
      serviceId: "srv-ten-arogya-tele-1",
      feePaise: 5e4,
      chargeId: "chg-tele-seed-1",
      billId: "bdoc-tele-seed-1",
      paymentId: "pay-tele-seed-1",
      paymentStatus: "paid",
      recordingEnabled: false,
      patientRecordingConsent: false
    },
    {
      ...base9("tele-seed-2", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      appointmentId: "apt-tele-seed-2",
      appointmentType: "teleconsultation",
      roomCode: "TELE-AHM-2026-002",
      patientId: arogyaPat1.id,
      patientName: arogyaPat1.fullName,
      patientUhid: arogyaPat1.uhid,
      patientAgeYears: arogyaPat1.ageYears,
      patientMobile: arogyaPat1.mobile,
      doctorId: "usr-arogya-doc1",
      doctorName: "Dr. Kavita Deshmukh",
      departmentName: "General Medicine",
      scheduledDate: "2026-04-04",
      slotTime: "12:00",
      bookingSource: "reception",
      chiefComplaint: "Follow-up headache & BP review",
      status: "completed",
      serviceId: "srv-ten-arogya-tele-1",
      feePaise: 5e4,
      chargeId: "chg-tele-seed-2",
      billId: "bdoc-tele-seed-2",
      paymentId: "pay-tele-seed-2",
      paymentStatus: "paid",
      preConsultConsent: {
        version: "v1.0-TELE-2026",
        language: "en",
        acceptedAt: "2026-04-04T06:28:00.000Z",
        acceptedByUserId: "usr-arogya-patient",
        acceptedByName: arogyaPat1.fullName,
        statement: "Patient consented to telemedicine video consultation and understood emergency limitations."
      },
      identityCheck: {
        confirmedAt: "2026-04-04T06:32:00.000Z",
        confirmedByDoctorId: "usr-arogya-doc1",
        confirmedByDoctorName: "Dr. Kavita Deshmukh",
        confirmedName: arogyaPat1.fullName,
        confirmedAgeYears: arogyaPat1.ageYears,
        confirmedUhid: arogyaPat1.uhid
      },
      recordingEnabled: false,
      patientRecordingConsent: false,
      patientJoinedAt: "2026-04-04T06:30:00.000Z",
      doctorJoinedAt: "2026-04-04T06:32:00.000Z",
      startedAt: "2026-04-04T06:32:00.000Z",
      endedAt: "2026-04-04T06:48:00.000Z",
      durationMinutes: 16,
      outcomeNotes: "BP controlled on Telma 40. Continue hydration and morning brisk walk."
    },
    {
      ...base9("tele-seed-surya-1", "ten-surya", "usr-surya-owner"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      appointmentId: "apt-tele-seed-surya-1",
      appointmentType: "teleconsultation",
      roomCode: "TELE-PUN-2026-001",
      patientId: suryaPat1.id,
      patientName: suryaPat1.fullName,
      patientUhid: suryaPat1.uhid,
      patientAgeYears: suryaPat1.ageYears,
      patientMobile: suryaPat1.mobile,
      doctorId: "usr-surya-owner",
      doctorName: "Dr. Arvind Kulkarni",
      departmentName: "Interventional Cardiology",
      scheduledDate: today,
      slotTime: "16:20",
      bookingSource: "portal",
      chiefComplaint: "Post-PTCA medication tolerance video check",
      status: "booked",
      serviceId: "srv-ten-surya-tele-1",
      feePaise: 12e4,
      chargeId: "chg-tele-seed-surya-1",
      billId: "bdoc-tele-seed-surya-1",
      paymentStatus: "pending",
      recordingEnabled: false,
      patientRecordingConsent: false
    }
  ];
  const teleconsultMessages = [
    {
      ...base9("telmsg-seed-1", "ten-arogya", "usr-arogya-patient"),
      teleconsultId: "tele-seed-2",
      senderUserId: "usr-arogya-patient",
      senderName: arogyaPat1.fullName,
      senderRole: "patient",
      message: "Namaste Doctor, sharing my morning BP reading 126/80 mmHg.",
      sentAt: "2026-04-04T06:33:00.000Z"
    },
    {
      ...base9("telmsg-seed-2", "ten-arogya", "usr-arogya-doc1"),
      teleconsultId: "tele-seed-2",
      senderUserId: "usr-arogya-doc1",
      senderName: "Dr. Kavita Deshmukh",
      senderRole: "doctor",
      message: "Good reading, Aarav. Please continue current dose and monitor twice weekly.",
      sentAt: "2026-04-04T06:35:00.000Z"
    }
  ];
  const teleconsultSharedFiles = [];
  const teleconsultNotifications = [
    {
      ...base9("telnotif-seed-1", "ten-arogya", "system"),
      teleconsultId: "tele-seed-1",
      recipientUserId: "usr-arogya-patient",
      recipientPatientId: arogyaPat1.id,
      kind: "reminder",
      title: "Upcoming Video Teleconsultation Today",
      message: `Reminder: Your video consultation with Dr. Kavita Deshmukh is scheduled for ${today} at 12:15.`,
      createdForDate: today
    }
  ];
  return {
    extraServices,
    extraPriceVersions,
    extraAppointments,
    extraCharges,
    extraBillingDocs,
    extraPayments,
    teleconsultSchedules,
    teleconsultPolicies,
    teleconsultSessions,
    teleconsultMessages,
    teleconsultSharedFiles,
    teleconsultNotifications
  };
}

// src/api/seedStep10.ts
var SEED_TS10 = "2026-04-12T10:00:00.000Z";
function base10(id, tenantId, createdBy = "system") {
  return {
    id,
    tenantId,
    createdAt: SEED_TS10,
    createdBy,
    updatedAt: SEED_TS10,
    updatedBy: createdBy,
    version: 1,
    deletedAt: null
  };
}
function buildStep10SeedData(patients) {
  const minorPatient = {
    ...base10("pat-arogya-minor1", "ten-arogya"),
    hospitalId: "hosp-arogya-1",
    branchId: "br-ahm",
    uhid: "AHM/2026-27/00090",
    fullName: "Vivaan Patel (Minor)",
    sex: "M",
    dob: "2018-06-15",
    ageYears: 8,
    mobile: "9825099001",
    city: "Ahmedabad",
    pinCode: "380009",
    bloodGroup: "B+",
    guardianName: "Aarav Vyas (Father)",
    guardianRelation: "Father",
    allergies: [],
    alerts: ["Paediatric \u2014 Verifiable Guardian Consent Required (DPDP)"],
    payerClass: "cash",
    isRestrictedScope: false
  };
  const p1 = patients[0];
  const p2 = patients[1] ?? patients[0];
  const suryaPat = patients.find((p) => p.tenantId === "ten-surya") ?? patients[0];
  const abdmCareContexts = [
    {
      ...base10("abdm-cc-1", "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      abhaNumber: p1.abhaNumber ?? "91-4421-8801-1000",
      abhaAddress: p1.abhaAddress ?? "aarav.vyas@abdm",
      careContextReference: `CC-${p1.uhid}-OPD-202604`,
      displayTitle: "General Medicine OPD Visit \u2014 Hypertension & Diabetes Review",
      linkedStatus: "sandbox_pending",
      hipEndpointMarker: "UNVERIFIED (/v0.5/links/link/add-contexts)",
      isUnverified: true,
      linkedAt: "2026-04-08T10:30:00.000Z"
    },
    {
      ...base10("abdm-cc-2", "ten-arogya", "usr-arogya-path"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      abhaNumber: p1.abhaNumber ?? "91-4421-8801-1000",
      abhaAddress: p1.abhaAddress ?? "aarav.vyas@abdm",
      careContextReference: `CC-${p1.uhid}-LAB-202604`,
      displayTitle: "Pathology Diagnostics \u2014 CBC & HbA1c Released Report",
      linkedStatus: "draft",
      hipEndpointMarker: "UNVERIFIED (/v0.5/links/link/add-contexts)",
      isUnverified: true,
      linkedAt: "2026-04-09T14:15:00.000Z"
    },
    {
      ...base10("abdm-cc-surya-1", "ten-surya", "usr-surya-owner"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      patientId: suryaPat.id,
      patientName: suryaPat.fullName,
      patientUhid: suryaPat.uhid,
      abhaNumber: suryaPat.abhaNumber ?? "91-5531-7201-2000",
      careContextReference: `CC-${suryaPat.uhid}-CARD-202604`,
      displayTitle: "Interventional Cardiology Outpatient Summary",
      linkedStatus: "draft",
      hipEndpointMarker: "UNVERIFIED (/v0.5/links/link/add-contexts)",
      isUnverified: true,
      linkedAt: "2026-04-10T11:00:00.000Z"
    }
  ];
  const abdmConsentArtefacts = [
    {
      ...base10("abdm-ca-1", "ten-arogya", "usr-arogya-doc1"),
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      artefactId: "ART-SBX-2026-000184",
      hiecmHandle: "aarav.vyas@sbx (UNVERIFIED)",
      purposeCode: "CAREMGT",
      purposeLabel: "Care Management",
      hiTypes: ["OPConsultation", "Prescription", "DiagnosticReport"],
      status: "granted",
      dateRangeFrom: "2026-01-01",
      dateRangeTo: "2026-12-31",
      expiryAt: "2026-12-31T18:29:59.000Z",
      verificationNote: "UNVERIFIED: Local placeholder artefact \u2014 not signed by NHA ABDM HIE-CM.",
      isUnverified: true
    },
    {
      ...base10("abdm-ca-2", "ten-arogya", "usr-arogya-rec"),
      patientId: p2.id,
      patientName: p2.fullName,
      patientUhid: p2.uhid,
      artefactId: "ART-SBX-2026-000199",
      hiecmHandle: "diya.parmar@sbx (UNVERIFIED)",
      purposeCode: "HPAYMT",
      purposeLabel: "Health Insurance / Claims Verification",
      hiTypes: ["DischargeSummary", "DiagnosticReport"],
      status: "requested",
      dateRangeFrom: "2026-03-01",
      dateRangeTo: "2026-06-30",
      expiryAt: "2026-06-30T18:29:59.000Z",
      verificationNote: "UNVERIFIED: Awaiting ABDM HIE-CM sandbox webhook callback.",
      isUnverified: true
    }
  ];
  const dpdpRetentionRules = [
    ...["ten-arogya", "ten-surya"].flatMap((tid) => [
      {
        ...base10(`ret-${tid}-opd`, tid),
        categoryCode: "opd_records",
        categoryLabel: "OPD Clinical Notes & Prescriptions",
        retentionYears: 5,
        legalBasisNote: "Hospital clinical continuity schedule (NMC/clinical practice guideline baseline \u2014 configurable).",
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true
      },
      {
        ...base10(`ret-${tid}-ipd`, tid),
        categoryCode: "ipd_records",
        categoryLabel: "IPD Case Sheets, MAR & Discharge Summaries",
        retentionYears: 5,
        legalBasisNote: "Inpatient medical record retention (Hospital Policy \u2014 configurable).",
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true
      },
      {
        ...base10(`ret-${tid}-mlc`, tid),
        categoryCode: "mlc_medico_legal",
        categoryLabel: "Medico-Legal (MLC), ER Trauma & Death Records",
        retentionYears: 10,
        legalBasisNote: "UNVERIFIED statutory minimum \u2014 judicial / police MLC records must not be erased while under legal hold.",
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true
      },
      {
        ...base10(`ret-${tid}-billing`, tid),
        categoryCode: "billing_gst",
        categoryLabel: "GST Tax Invoices, Credit Notes & Ledger",
        retentionYears: 8,
        legalBasisNote: "UNVERIFIED: CGST/Income Tax books retention window.",
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true
      },
      {
        ...base10(`ret-${tid}-paed`, tid),
        categoryCode: "paediatric_minor",
        categoryLabel: "Paediatric & Minor (<18y) Care Records",
        retentionYears: 18,
        minorRuleNote: "Retain until minor attains age 21 or configured retention years, whichever is later.",
        legalBasisNote: "DPDP Section 9 guardian protection + paediatric continuity.",
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true
      },
      {
        ...base10(`ret-${tid}-audit`, tid),
        categoryCode: "audit_logs",
        categoryLabel: "Immutable Security & Access Audit Trail",
        retentionYears: 7,
        legalBasisNote: "Security & accountability logs are append-only.",
        blocksErasureWhileActive: true,
        isUnverifiedStatutoryInterpretation: true
      }
    ])
  ];
  const dpdpRequests = [
    {
      ...base10("dpdp-req-1", "ten-arogya", "usr-arogya-patient"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      requestNumber: "DPDP/AHM/2026-27/00001",
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      isMinor: false,
      guardianVerified: true,
      requestType: "access",
      details: "Requesting consolidated summary of stored clinical records, consents, and billing disclosures.",
      status: "submitted",
      retentionHolds: []
    },
    {
      ...base10("dpdp-req-2", "ten-arogya", "usr-arogya-rec"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      requestNumber: "DPDP/AHM/2026-27/00002",
      patientId: minorPatient.id,
      patientName: minorPatient.fullName,
      patientUhid: minorPatient.uhid,
      isMinor: true,
      guardianName: "Aarav Vyas (Father)",
      guardianVerified: true,
      requestType: "correction",
      details: "Update emergency contact city spelling for paediatric profile.",
      correctionField: "city",
      correctionNewValue: "Ahmedabad West",
      status: "submitted",
      retentionHolds: []
    }
  ];
  const dpdpBreachLogs = [
    {
      ...base10("breach-1", "ten-arogya", "usr-arogya-admin"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      incidentNumber: "SEC-INC/AHM/2026-27/00001",
      title: "Misdirected OPD Prescription Print Pickup (Contained at Desk)",
      discoveredAt: "2026-04-06T12:20:00.000Z",
      category: "misdirected_print_or_message",
      severity: "low",
      affectedPatientCount: 1,
      dataCategoriesExposed: ["Patient Name", "OPD Rx Printout"],
      rootCause: "Shared reception printer tray picked up without UHID barcode verification.",
      containmentActions: "Retrieved physical printout within 3 minutes before patient exited; retrained counter staff.",
      dpbReportingDeadlineNote: "UNVERIFIED: Evaluate intimation threshold to Data Protection Board of India (DPB) & affected principal.",
      certInReportingNote: "UNVERIFIED: Evaluate CERT-In 6-hour cyber incident reporting applicability per official directions.",
      status: "contained",
      reportedByName: "Meera Trivedi"
    }
  ];
  return {
    extraMinorPatients: [minorPatient],
    abdmCareContexts,
    abdmConsentArtefacts,
    dpdpRequests,
    dpdpBreachLogs,
    dpdpRetentionRules,
    offlineSyncQueue: []
  };
}

// src/api/seed.ts
var SEED_TS11 = "2026-04-01T09:00:00.000Z";
function base11(id, tenantId, createdBy = "system") {
  return {
    id,
    tenantId,
    createdAt: SEED_TS11,
    createdBy,
    updatedAt: SEED_TS11,
    updatedBy: createdBy,
    version: 1,
    deletedAt: null
  };
}
function buildSeedDatabase() {
  const tenants = [
    {
      ...base11("ten-arogya", "ten-arogya"),
      name: "Arogya Care Hospitals",
      legalName: "Arogya Care Hospitals Pvt. Ltd.",
      edition: "enterprise",
      subscriptionStatus: "active",
      primaryContactName: "Rajeshbhai Patel",
      primaryContactEmail: "rajesh.patel@arogyacare.in",
      primaryContactMobile: "9825011223",
      modules: {
        opd: true,
        emr: true,
        lab: true,
        pharmacy: true,
        store: true,
        billing: true,
        insurance: true,
        ipd: true,
        er_icu_ot: true,
        support: true,
        portal: true,
        ai_assistant: false
      }
    },
    {
      ...base11("ten-surya", "ten-surya"),
      name: "Surya Health Foundation",
      legalName: "Surya Health & Research Foundation",
      edition: "growth",
      subscriptionStatus: "trial",
      primaryContactName: "Dr. Arvind Kulkarni",
      primaryContactEmail: "arvind.kulkarni@suryahealth.in",
      primaryContactMobile: "9822044556",
      trialEndsAt: "2026-12-31T18:29:59.000Z",
      modules: {
        opd: true,
        emr: true,
        lab: true,
        pharmacy: true,
        store: false,
        billing: true,
        insurance: true,
        ipd: true,
        er_icu_ot: false,
        support: false,
        portal: true,
        ai_assistant: false
      }
    }
  ];
  const hospitals = [
    {
      ...base11("hosp-arogya-1", "ten-arogya"),
      name: "Arogya Multispecialty Hospital",
      code: "AMH",
      registrationNumber: "GJ/AHM/HOSP/2019/04821",
      gstin: "24AABCA4321D1Z5",
      phone: "07926401100",
      email: "care@arogyacare.in",
      address: {
        line1: "14, C.G. Road, Near Swastik Cross Road",
        line2: "Navrangpura",
        city: "Ahmedabad",
        state: "Gujarat",
        pinCode: "380009"
      },
      letterhead: {
        headerTitle: "Arogya Multispecialty Hospital",
        headerSubtitle: "A Unit of Arogya Care Hospitals Pvt. Ltd. \xB7 Ahmedabad & Surat",
        registrationLine: "Reg. No: GJ/AHM/HOSP/2019/04821 | GSTIN: 24AABCA4321D1Z5 | Helpline: 079-2640-1100",
        footerLine: "14, C.G. Road, Navrangpura, Ahmedabad 380009 \xB7 24x7 Emergency & Trauma Care"
      }
    },
    {
      ...base11("hosp-surya-1", "ten-surya"),
      name: "Surya Heart & Trauma Centre",
      code: "SHTC",
      registrationNumber: "MH/PUN/HOSP/2021/09114",
      gstin: "27AADCS8891M1Z2",
      phone: "02025532200",
      email: "desk@suryahealth.in",
      address: {
        line1: "88, Fergusson College Road",
        line2: "Shivajinagar",
        city: "Pune",
        state: "Maharashtra",
        pinCode: "411005"
      },
      letterhead: {
        headerTitle: "Surya Heart & Trauma Centre",
        headerSubtitle: "Surya Health & Research Foundation \xB7 Pune",
        registrationLine: "Reg. No: MH/PUN/HOSP/2021/09114 | GSTIN: 27AADCS8891M1Z2 | Phone: 020-2553-2200",
        footerLine: "88, Fergusson College Road, Shivajinagar, Pune 411005"
      }
    }
  ];
  const branches = [
    {
      ...base11("br-ahm", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      name: "Ahmedabad \u2014 Navrangpura (Main)",
      code: "AHM",
      phone: "07926401100",
      email: "ahm@arogyacare.in",
      address: { line1: "14, C.G. Road, Navrangpura", city: "Ahmedabad", state: "Gujarat", pinCode: "380009" },
      isMain: true,
      isActive: true
    },
    {
      ...base11("br-srt", "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      name: "Surat \u2014 Adajan Diagnostics & Care",
      code: "SRT",
      phone: "02612784400",
      email: "surat@arogyacare.in",
      address: { line1: "21, Honey Park Road, Adajan", city: "Surat", state: "Gujarat", pinCode: "395009" },
      isMain: false,
      isActive: true
    },
    {
      ...base11("br-pun", "ten-surya"),
      hospitalId: "hosp-surya-1",
      name: "Pune \u2014 Shivajinagar Centre",
      code: "PUN",
      phone: "02025532200",
      email: "pune@suryahealth.in",
      address: { line1: "88, F.C. Road, Shivajinagar", city: "Pune", state: "Maharashtra", pinCode: "411005" },
      isMain: true,
      isActive: true
    }
  ];
  const departments = [
    { ...base11("dept-ahm-gm", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", name: "General Medicine", code: "GM", type: "clinical", headName: "Dr. Kavita Deshmukh", isActive: true },
    { ...base11("dept-ahm-paed", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", name: "Paediatrics", code: "PAED", type: "clinical", headName: "Dr. Rohan Mehta", isActive: true },
    { ...base11("dept-ahm-card", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", name: "Cardiology", code: "CARD", type: "clinical", headName: "Dr. Siddharth Nair", isActive: true },
    { ...base11("dept-ahm-ortho", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", name: "Orthopaedics", code: "ORTHO", type: "clinical", headName: "Dr. Vikramjeet Gill", isActive: true },
    { ...base11("dept-ahm-lab", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", name: "Pathology & Microbiology", code: "PATH", type: "diagnostic", headName: "Dr. Ananya Banerjee", isActive: true },
    { ...base11("dept-ahm-pharm", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-ahm", name: "Clinical Pharmacy", code: "PHARM", type: "support", headName: "Manish Joshi", isActive: true },
    { ...base11("dept-srt-gm", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-srt", name: "General Medicine", code: "GM", type: "clinical", headName: "Dr. Pratik Shah", isActive: true },
    { ...base11("dept-srt-obg", "ten-arogya"), hospitalId: "hosp-arogya-1", branchId: "br-srt", name: "Obstetrics & Gynaecology", code: "OBG", type: "clinical", headName: "Dr. Nidhi Desai", isActive: true },
    { ...base11("dept-pun-card", "ten-surya"), hospitalId: "hosp-surya-1", branchId: "br-pun", name: "Interventional Cardiology", code: "ICARD", type: "clinical", headName: "Dr. Arvind Kulkarni", isActive: true },
    { ...base11("dept-pun-er", "ten-surya"), hospitalId: "hosp-surya-1", branchId: "br-pun", name: "Emergency & Trauma", code: "ER", type: "clinical", headName: "Dr. Sameer Joshi", isActive: true },
    { ...base11("dept-pun-lab", "ten-surya"), hospitalId: "hosp-surya-1", branchId: "br-pun", name: "Central Diagnostics Lab", code: "LAB", type: "diagnostic", headName: "Dr. Pallavi Gokhale", isActive: true }
  ];
  const beds = [
    ...Array.from({ length: 8 }, (_, i) => ({
      ...base11(`bed-ahm-gw-${i + 1}`, "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      departmentId: "dept-ahm-gm",
      wardName: "Sardar General Ward",
      wardType: "general",
      roomNumber: "GW-101",
      bedCode: `AHM-GW-${String(i + 1).padStart(2, "0")}`,
      status: i < 3 ? "occupied" : i === 3 ? "cleaning" : "available",
      dailyRatePaise: 18e4
    })),
    ...Array.from({ length: 6 }, (_, i) => ({
      ...base11(`bed-ahm-icu-${i + 1}`, "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      departmentId: "dept-ahm-card",
      wardName: "Cardiac ICU",
      wardType: "icu",
      roomNumber: `ICU-${i + 1}`,
      bedCode: `AHM-ICU-${String(i + 1).padStart(2, "0")}`,
      status: i < 2 ? "occupied" : i === 2 ? "reserved" : "available",
      dailyRatePaise: 85e4
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      ...base11(`bed-srt-pvt-${i + 1}`, "ten-arogya"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-srt",
      departmentId: "dept-srt-obg",
      wardName: "Matrushri Deluxe Suite",
      wardType: "private",
      roomNumber: `PVT-20${i + 1}`,
      bedCode: `SRT-PVT-${String(i + 1).padStart(2, "0")}`,
      status: i === 0 ? "occupied" : "available",
      dailyRatePaise: 52e4
    })),
    ...Array.from({ length: 6 }, (_, i) => ({
      ...base11(`bed-pun-icu-${i + 1}`, "ten-surya"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      departmentId: "dept-pun-card",
      wardName: "Surya Coronary Care Unit",
      wardType: "icu",
      roomNumber: `CCU-${i + 1}`,
      bedCode: `PUN-CCU-${String(i + 1).padStart(2, "0")}`,
      status: i < 2 ? "occupied" : "available",
      dailyRatePaise: 92e4
    }))
  ];
  const roles = [
    {
      ...base11("role-platform-super", "platform"),
      code: ROLE_TEMPLATES.super_admin.code,
      name: ROLE_TEMPLATES.super_admin.name,
      description: ROLE_TEMPLATES.super_admin.description,
      isSystem: true,
      permissions: ROLE_TEMPLATES.super_admin.permissions
    },
    ...["ten-arogya", "ten-surya"].flatMap(
      (tid) => Object.entries(ROLE_TEMPLATES).filter(([k]) => k !== "super_admin").map(([key, tpl]) => ({
        ...base11(`role-${tid}-${key}`, tid),
        code: tpl.code,
        name: tpl.name,
        description: tpl.description,
        isSystem: true,
        permissions: [...tpl.permissions]
      }))
    )
  ];
  const users = [
    { ...base11("usr-founder-super", "platform"), fullName: "TAQVION Founder", email: "taqvion91@gmail.com", username: "taqvion.founder", mobile: "9900000000", passwordDemo: "__SERVER_MANAGED__", designation: "Founder & Platform Super Admin", isSuperAdmin: true, isActive: true, isDemoAccount: false },
    { ...base11("usr-arogya-owner", "ten-arogya"), fullName: "Rajeshbhai Patel", email: "owner@arogyacare.in", mobile: "9825011223", passwordDemo: "demo123", designation: "Managing Director", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-admin", "ten-arogya"), fullName: "Meera Trivedi", email: "admin@arogyacare.in", mobile: "9825011224", passwordDemo: "demo123", designation: "Medical Superintendent & Admin", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-rec", "ten-arogya"), fullName: "Priya Solanki", email: "reception@arogyacare.in", mobile: "9825011225", passwordDemo: "demo123", designation: "Front Desk Coordinator", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-doc1", "ten-arogya"), fullName: "Dr. Kavita Deshmukh", email: "doctor@arogyacare.in", mobile: "9825011226", passwordDemo: "demo123", designation: "Senior Physician (MD)", departmentName: "General Medicine", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-doc2", "ten-arogya"), fullName: "Dr. Rohan Mehta", email: "rohan.mehta@arogyacare.in", mobile: "9825011227", passwordDemo: "demo123", designation: "Consultant Paediatrician", departmentName: "Paediatrics", isSuperAdmin: false, isActive: true },
    { ...base11("usr-arogya-doc3", "ten-arogya"), fullName: "Dr. Siddharth Nair", email: "siddharth.nair@arogyacare.in", mobile: "9825011228", passwordDemo: "demo123", designation: "Senior Cardiologist", departmentName: "Cardiology", isSuperAdmin: false, isActive: true },
    { ...base11("usr-arogya-doc4", "ten-arogya"), fullName: "Dr. Vikramjeet Gill", email: "vikram.gill@arogyacare.in", mobile: "9825011229", passwordDemo: "demo123", designation: "Orthopaedic Surgeon", departmentName: "Orthopaedics", isSuperAdmin: false, isActive: true },
    { ...base11("usr-arogya-doc5", "ten-arogya"), fullName: "Dr. Nidhi Desai", email: "nidhi.desai@arogyacare.in", mobile: "9825011230", passwordDemo: "demo123", designation: "Consultant OBG", departmentName: "Obstetrics & Gynaecology", isSuperAdmin: false, isActive: true },
    { ...base11("usr-arogya-resident", "ten-arogya"), fullName: "Dr. Pooja Kulkarni", email: "resident@arogyacare.in", mobile: "9825011238", passwordDemo: "demo123", designation: "Junior Resident (MD Medicine)", departmentName: "General Medicine", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-nurse", "ten-arogya"), fullName: "Sister Lincy Thomas", email: "nurse@arogyacare.in", mobile: "9825011231", passwordDemo: "demo123", designation: "Nursing Supervisor", departmentName: "General Medicine", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-labtech", "ten-arogya"), fullName: "Harshad Parmar", email: "labtech@arogyacare.in", mobile: "9825011232", passwordDemo: "demo123", designation: "Senior Lab Technologist", departmentName: "Pathology & Microbiology", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-path", "ten-arogya"), fullName: "Dr. Ananya Banerjee", email: "pathologist@arogyacare.in", mobile: "9825011233", passwordDemo: "demo123", designation: "Chief Pathologist (MD)", departmentName: "Pathology & Microbiology", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-pharm", "ten-arogya"), fullName: "Manish Joshi", email: "pharmacy@arogyacare.in", mobile: "9825011234", passwordDemo: "demo123", designation: "Chief Pharmacist", departmentName: "Clinical Pharmacy", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-pharm2", "ten-arogya"), fullName: "Ritu Dave", email: "pharmacy2@arogyacare.in", mobile: "9825011239", passwordDemo: "demo123", designation: "Senior Duty Pharmacist", departmentName: "Clinical Pharmacy", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-store", "ten-arogya"), fullName: "Dinesh Rathod", email: "store@arogyacare.in", mobile: "9825011235", passwordDemo: "demo123", designation: "Central Store Manager", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-billing", "ten-arogya"), fullName: "Sneha Chawla", email: "billing@arogyacare.in", mobile: "9825011236", passwordDemo: "demo123", designation: "Billing & Revenue Officer", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-tpa", "ten-arogya"), fullName: "Karanveer Malhotra", email: "tpa@arogyacare.in", mobile: "9825011237", passwordDemo: "demo123", designation: "Insurance & TPA Coordinator", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-arogya-patient", "ten-arogya"), fullName: "Aarav Vyas (Patient)", email: "patient@arogyacare.in", mobile: "9825099001", passwordDemo: "demo123", designation: "Patient Portal User", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    // Surya Tenant Users (including 3 doctors)
    { ...base11("usr-surya-owner", "ten-surya"), fullName: "Dr. Arvind Kulkarni", email: "owner@suryahealth.in", mobile: "9822044556", passwordDemo: "demo123", designation: "Founder & Chief Cardiologist", departmentName: "Interventional Cardiology", isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base11("usr-surya-doc2", "ten-surya"), fullName: "Dr. Sameer Joshi", email: "sameer.joshi@suryahealth.in", mobile: "9822044557", passwordDemo: "demo123", designation: "Head of Emergency", departmentName: "Emergency & Trauma", isSuperAdmin: false, isActive: true },
    { ...base11("usr-surya-doc3", "ten-surya"), fullName: "Dr. Pallavi Gokhale", email: "pallavi.gokhale@suryahealth.in", mobile: "9822044558", passwordDemo: "demo123", designation: "Consultant Pathologist", departmentName: "Central Diagnostics Lab", isSuperAdmin: false, isActive: true }
  ];
  const memberships = [
    { ...base11("mem-founder-super", "platform"), userId: "usr-founder-super", hospitalId: "platform", branchId: "platform", allowedBranchIds: ["platform"], roleIds: ["role-platform-super"], isActive: true },
    // Multi-role owner (Owner + Hospital Admin)
    { ...base11("mem-arogya-owner", "ten-arogya"), userId: "usr-arogya-owner", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm", "br-srt"], roleIds: ["role-ten-arogya-hospital_owner", "role-ten-arogya-hospital_admin"], isActive: true },
    { ...base11("mem-arogya-admin", "ten-arogya"), userId: "usr-arogya-admin", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm", "br-srt"], roleIds: ["role-ten-arogya-hospital_admin"], isActive: true },
    { ...base11("mem-arogya-rec", "ten-arogya"), userId: "usr-arogya-rec", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-reception"], isActive: true },
    // Multi-role doctor (Doctor + Hospital Admin) to demonstrate role switcher easily
    { ...base11("mem-arogya-doc1", "ten-arogya"), userId: "usr-arogya-doc1", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm", "br-srt"], roleIds: ["role-ten-arogya-doctor", "role-ten-arogya-hospital_admin"], isActive: true },
    { ...base11("mem-arogya-doc2", "ten-arogya"), userId: "usr-arogya-doc2", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-doctor"], isActive: true },
    { ...base11("mem-arogya-doc3", "ten-arogya"), userId: "usr-arogya-doc3", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-doctor"], isActive: true },
    { ...base11("mem-arogya-doc4", "ten-arogya"), userId: "usr-arogya-doc4", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-doctor"], isActive: true },
    { ...base11("mem-arogya-doc5", "ten-arogya"), userId: "usr-arogya-doc5", hospitalId: "hosp-arogya-1", branchId: "br-srt", allowedBranchIds: ["br-srt"], roleIds: ["role-ten-arogya-doctor"], isActive: true },
    { ...base11("mem-arogya-resident", "ten-arogya"), userId: "usr-arogya-resident", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-resident"], isActive: true },
    { ...base11("mem-arogya-nurse", "ten-arogya"), userId: "usr-arogya-nurse", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-nurse"], isActive: true },
    { ...base11("mem-arogya-labtech", "ten-arogya"), userId: "usr-arogya-labtech", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-lab_tech"], isActive: true },
    { ...base11("mem-arogya-path", "ten-arogya"), userId: "usr-arogya-path", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm", "br-srt"], roleIds: ["role-ten-arogya-pathologist"], isActive: true },
    { ...base11("mem-arogya-pharm", "ten-arogya"), userId: "usr-arogya-pharm", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-pharmacist"], isActive: true },
    { ...base11("mem-arogya-pharm2", "ten-arogya"), userId: "usr-arogya-pharm2", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-pharmacist"], isActive: true },
    { ...base11("mem-arogya-store", "ten-arogya"), userId: "usr-arogya-store", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm", "br-srt"], roleIds: ["role-ten-arogya-store_manager"], isActive: true },
    { ...base11("mem-arogya-billing", "ten-arogya"), userId: "usr-arogya-billing", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-billing"], isActive: true },
    { ...base11("mem-arogya-tpa", "ten-arogya"), userId: "usr-arogya-tpa", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-tpa_desk"], isActive: true },
    { ...base11("mem-arogya-patient", "ten-arogya"), userId: "usr-arogya-patient", hospitalId: "hosp-arogya-1", branchId: "br-ahm", allowedBranchIds: ["br-ahm"], roleIds: ["role-ten-arogya-patient_portal"], isActive: true },
    // Surya memberships
    { ...base11("mem-surya-owner", "ten-surya"), userId: "usr-surya-owner", hospitalId: "hosp-surya-1", branchId: "br-pun", allowedBranchIds: ["br-pun"], roleIds: ["role-ten-surya-hospital_owner", "role-ten-surya-doctor"], isActive: true },
    { ...base11("mem-surya-doc2", "ten-surya"), userId: "usr-surya-doc2", hospitalId: "hosp-surya-1", branchId: "br-pun", allowedBranchIds: ["br-pun"], roleIds: ["role-ten-surya-doctor"], isActive: true },
    { ...base11("mem-surya-doc3", "ten-surya"), userId: "usr-surya-doc3", hospitalId: "hosp-surya-1", branchId: "br-pun", allowedBranchIds: ["br-pun"], roleIds: ["role-ten-surya-pathologist"], isActive: true }
  ];
  const arogyaCatalogSeed = [
    ["OPD-GM-01", "OPD Consultation \u2014 General Medicine (First Visit)", "consultation", "General Medicine", "999312", 0, 6e4],
    ["OPD-GM-02", "OPD Consultation \u2014 General Medicine (Follow-up)", "consultation", "General Medicine", "999312", 0, 4e4],
    ["OPD-CARD-01", "OPD Consultation \u2014 Senior Cardiologist", "consultation", "Cardiology", "999312", 0, 12e4],
    ["OPD-PAED-01", "OPD Consultation \u2014 Paediatrics", "consultation", "Paediatrics", "999312", 0, 7e4],
    ["OPD-ORTHO-01", "OPD Consultation \u2014 Orthopaedics", "consultation", "Orthopaedics", "999312", 0, 8e4],
    ["OPD-OBG-01", "OPD Consultation \u2014 Obstetrics & Gynaecology", "consultation", "Obstetrics & Gynaecology", "999312", 0, 8e4],
    ["OPD-ER-01", "Emergency Casualty Triage & Assessment", "consultation", "General Medicine", "999312", 0, 1e5],
    ["LAB-CBC-01", "Complete Blood Count (CBC with ESR)", "laboratory", "Pathology & Microbiology", "999319", 0, 45e3],
    ["LAB-LFT-01", "Liver Function Test (LFT Profile)", "laboratory", "Pathology & Microbiology", "999319", 0, 95e3],
    ["LAB-KFT-01", "Kidney Function Test (KFT / RFT)", "laboratory", "Pathology & Microbiology", "999319", 0, 85e3],
    ["LAB-LIP-01", "Fasting Lipid Profile", "laboratory", "Pathology & Microbiology", "999319", 0, 75e3],
    ["LAB-HBA1C", "Glycosylated Haemoglobin (HbA1c)", "laboratory", "Pathology & Microbiology", "999319", 0, 65e3],
    ["LAB-TSH-01", "Thyroid Profile Total (T3, T4, TSH)", "laboratory", "Pathology & Microbiology", "999319", 0, 9e4],
    ["LAB-FBS-01", "Fasting Blood Sugar (FBS)", "laboratory", "Pathology & Microbiology", "999319", 0, 12e3],
    ["LAB-PPBS-01", "Post Prandial Blood Sugar (PPBS)", "laboratory", "Pathology & Microbiology", "999319", 0, 12e3],
    ["LAB-CRP-01", "C-Reactive Protein (CRP Quantitative)", "laboratory", "Pathology & Microbiology", "999319", 0, 55e3],
    ["LAB-DENG-01", "Dengue NS1 Antigen + IgM/IgG Combo", "laboratory", "Pathology & Microbiology", "999319", 0, 12e4],
    ["LAB-URINE-01", "Urine Routine & Microscopy", "laboratory", "Pathology & Microbiology", "999319", 0, 22e3],
    ["LAB-CULT-01", "Blood Culture & Sensitivity (Automated)", "laboratory", "Pathology & Microbiology", "999319", 0, 145e3],
    ["LAB-TROP-01", "Troponin-I Quantitative (High Sensitivity)", "laboratory", "Pathology & Microbiology", "999319", 0, 16e4],
    ["LAB-VITD-01", "25-OH Vitamin D3 Assay", "laboratory", "Pathology & Microbiology", "999319", 0, 135e3],
    ["LAB-VITB12", "Vitamin B12 Cyanocobalamin", "laboratory", "Pathology & Microbiology", "999319", 0, 11e4],
    ["RAD-XRAY-01", "Digital X-Ray Chest PA View", "radiology", "General Medicine", "999319", 0, 45e3],
    ["RAD-XRAY-02", "Digital X-Ray Knee AP & Lateral", "radiology", "Orthopaedics", "999319", 0, 65e3],
    ["RAD-USG-01", "Ultrasound Whole Abdomen & Pelvis", "radiology", "General Medicine", "999319", 0, 16e4],
    ["RAD-CT-01", "CT Scan Brain Plain (Non-Contrast)", "radiology", "General Medicine", "999319", 0, 32e4],
    ["RAD-CT-02", "HRCT Chest (High Resolution)", "radiology", "General Medicine", "999319", 0, 48e4],
    ["RAD-MRI-01", "MRI Brain with Screening", "radiology", "General Medicine", "999319", 0, 75e4],
    ["RAD-ECHO-01", "2D Echocardiography with Colour Doppler", "radiology", "Cardiology", "999319", 0, 24e4],
    ["RAD-ECG-01", "12-Lead Resting ECG", "radiology", "Cardiology", "999319", 0, 35e3],
    ["PROC-NEB-01", "Nebulisation Sitting (With Medication)", "procedure", "General Medicine", "999311", 0, 25e3],
    ["PROC-DRESS-01", "Sterile Wound Dressing (Minor)", "procedure", "Orthopaedics", "999311", 0, 4e4],
    ["PROC-PLAST-01", "Below-Knee POP Cast Application", "procedure", "Orthopaedics", "999311", 0, 18e4],
    ["PROC-IV-01", "IV Cannulation & Infusion Administration", "procedure", "General Medicine", "999311", 0, 3e4],
    ["PROC-TMT-01", "Treadmill Stress Test (TMT)", "procedure", "Cardiology", "999311", 0, 22e4],
    ["PROC-CATH-01", "Coronary Angiography (Radial Route)", "procedure", "Cardiology", "999311", 0, 165e4],
    ["ROOM-GW-01", "General Ward Bed Charges (Per Day)", "room_bed", "General Medicine", "999311", 0, 18e4],
    ["ROOM-SEMI-01", "Twin-Sharing Semi-Private Room (Per Day)", "room_bed", "General Medicine", "999311", 0, 32e4],
    ["ROOM-PVT-01", "Private AC Room Charges (Per Day)", "room_bed", "Obstetrics & Gynaecology", "999311", 5, 52e4],
    ["ROOM-ICU-01", "Cardiac / Medical ICU Bed (Per Day)", "room_bed", "Cardiology", "999311", 0, 85e4],
    ["PKG-MHC-01", "Arogya Comprehensive Health Checkup", "package", "General Medicine", "999319", 0, 349900],
    ["PKG-CARD-01", "Executive Cardiac Screening Package", "package", "Cardiology", "999319", 0, 549900],
    ["PKG-DEL-01", "Normal Delivery Package (3 Days Stay)", "package", "Obstetrics & Gynaecology", "999311", 0, 38e5],
    ["PKG-LSCS-01", "Caesarean Section (LSCS) Standard Package", "package", "Obstetrics & Gynaecology", "999311", 0, 58e5],
    ["PKG-TKR-01", "Total Knee Replacement Package (Single)", "package", "Orthopaedics", "999311", 0, 165e5],
    ["PKG-CAT-01", "Phaco Cataract Surgery Package (Indian IOL)", "package", "General Medicine", "999311", 0, 22e5]
  ];
  const suryaCatalogSeed = [
    ["SY-OPD-CARD", "OPD Consultation \u2014 Interventional Cardiology", "consultation", "Interventional Cardiology", "999312", 0, 15e4],
    ["SY-OPD-ER", "Trauma & Emergency First Assessment", "consultation", "Emergency & Trauma", "999312", 0, 11e4],
    ["SY-LAB-CBC", "Complete Blood Count (CBC)", "laboratory", "Central Diagnostics Lab", "999319", 0, 42e3],
    ["SY-LAB-TROP", "High-Sensitivity Troponin T", "laboratory", "Central Diagnostics Lab", "999319", 0, 18e4],
    ["SY-LAB-DIMER", "D-Dimer Quantitative", "laboratory", "Central Diagnostics Lab", "999319", 0, 14e4],
    ["SY-LAB-PTINR", "Coagulation Profile (PT / INR)", "laboratory", "Central Diagnostics Lab", "999319", 0, 55e3],
    ["SY-LAB-ABG", "Arterial Blood Gas (ABG) Analysis", "laboratory", "Central Diagnostics Lab", "999319", 0, 12e4],
    ["SY-LAB-KFT", "Renal Function Panel (KFT)", "laboratory", "Central Diagnostics Lab", "999319", 0, 88e3],
    ["SY-LAB-LFT", "Hepatic Panel (LFT)", "laboratory", "Central Diagnostics Lab", "999319", 0, 92e3],
    ["SY-LAB-LIPID", "Lipid Profile Extended", "laboratory", "Central Diagnostics Lab", "999319", 0, 8e4],
    ["SY-RAD-ECG", "12-Lead Digital ECG", "radiology", "Interventional Cardiology", "999319", 0, 4e4],
    ["SY-RAD-ECHO", "2D Echo + Strain Imaging", "radiology", "Interventional Cardiology", "999319", 0, 28e4],
    ["SY-RAD-CTANG", "CT Coronary Angiogram (128-Slice)", "radiology", "Interventional Cardiology", "999319", 0, 95e4],
    ["SY-RAD-XRAY", "Portable Chest X-Ray (ICU)", "radiology", "Emergency & Trauma", "999319", 0, 65e3],
    ["SY-PROC-CAG", "Coronary Angiography", "procedure", "Interventional Cardiology", "999311", 0, 18e5],
    ["SY-PROC-PTCA", "Primary Angioplasty (Single Stent DES)", "procedure", "Interventional Cardiology", "999311", 0, 145e5],
    ["SY-PROC-HOLT", "24-Hour Holter ECG Monitoring", "procedure", "Interventional Cardiology", "999311", 0, 32e4],
    ["SY-ROOM-CCU", "Coronary Care Unit Bed (Per Day)", "room_bed", "Interventional Cardiology", "999311", 0, 92e4],
    ["SY-ROOM-PVT", "Deluxe Cardiac Recovery Room (Per Day)", "room_bed", "Interventional Cardiology", "999311", 5, 62e4],
    ["SY-PKG-HEART", "Surya Preventive Heart Checkup", "package", "Interventional Cardiology", "999319", 0, 65e4]
  ];
  const services = [];
  const priceVersions = [];
  const priceListMultipliers = {
    cash: 1,
    corporate: 0.9,
    tpa: 1.15,
    pmjay: 0.7,
    staff: 0.5
  };
  function seedServicesForTenant(tenantId, hospitalId, items) {
    items.forEach(([code, name, category, departmentName, sacHsnCode, gstPercent, basePaise], idx) => {
      const sid = `srv-${tenantId}-${idx + 1}`;
      services.push({
        ...base11(sid, tenantId),
        hospitalId,
        code,
        name,
        category,
        departmentName,
        sacHsnCode,
        gstPercent,
        isActive: true
      });
      Object.keys(priceListMultipliers).forEach((plist) => {
        const amt = Math.round(basePaise * priceListMultipliers[plist] / 100) * 100;
        priceVersions.push({
          ...base11(`pv-${sid}-${plist}-v1`, tenantId),
          serviceId: sid,
          priceList: plist,
          amountPaise: amt,
          effectiveFrom: SEED_TS11,
          supersededAt: null,
          changeReason: "Initial FY 2026-27 tariff schedule",
          isCurrent: true
        });
      });
    });
  }
  seedServicesForTenant("ten-arogya", "hosp-arogya-1", arogyaCatalogSeed);
  seedServicesForTenant("ten-surya", "hosp-surya-1", suryaCatalogSeed);
  const firstSrv = services[0];
  const firstPv = priceVersions.find((p) => p.serviceId === firstSrv.id && p.priceList === "cash");
  const labSrv = services[7];
  const labPv = priceVersions.find((p) => p.serviceId === labSrv.id && p.priceList === "cash");
  const invoices = [
    {
      ...base11("inv-ahm-0001", "ten-arogya", "usr-arogya-billing"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      invoiceNumber: "INV/AHM/2026-27/00001",
      patientName: "Aarav Vyas",
      uhid: "AHM/2026-27/00001",
      billedAt: "2026-04-02T11:30:00.000Z",
      status: "paid",
      totalPaise: firstPv.amountPaise + labPv.amountPaise
    }
  ];
  const invoiceLines = [
    {
      ...base11("invl-1", "ten-arogya", "usr-arogya-billing"),
      invoiceId: "inv-ahm-0001",
      serviceId: firstSrv.id,
      serviceName: firstSrv.name,
      priceVersionId: firstPv.id,
      priceList: "cash",
      quantity: 1,
      unitPricePaise: firstPv.amountPaise,
      gstPercent: firstSrv.gstPercent,
      lineTotalPaise: firstPv.amountPaise
    },
    {
      ...base11("invl-2", "ten-arogya", "usr-arogya-billing"),
      invoiceId: "inv-ahm-0001",
      serviceId: labSrv.id,
      serviceName: labSrv.name,
      priceVersionId: labPv.id,
      priceList: "cash",
      quantity: 1,
      unitPricePaise: labPv.amountPaise,
      gstPercent: labSrv.gstPercent,
      lineTotalPaise: labPv.amountPaise
    }
  ];
  const entityTypes = [
    { type: "uhid", suffix: "", next: 31 },
    { type: "bill", suffix: "INV-", next: 2 },
    { type: "opd_bill", suffix: "OPD-", next: 3 },
    { type: "pharm_bill", suffix: "PHB-", next: 2 },
    { type: "lab_bill", suffix: "LBB-", next: 1 },
    { type: "ipd_bill", suffix: "IPB-", next: 3 },
    { type: "receipt", suffix: "RCPT-", next: 3 },
    { type: "credit_note", suffix: "CN-", next: 1 },
    { type: "refund", suffix: "REF-", next: 2 },
    { type: "cashier_close", suffix: "CLS-", next: 1 },
    { type: "claim", suffix: "CLM-", next: 6 },
    { type: "lab_accession", suffix: "LAB-", next: 1 },
    { type: "ipd", suffix: "IPD-", next: 106 }
  ];
  const numberingConfigs = branches.flatMap(
    (b) => entityTypes.map((et) => ({
      ...base11(`num-${b.id}-${et.type}`, b.tenantId),
      hospitalId: b.hospitalId,
      branchId: b.id,
      entityType: et.type,
      prefix: `${et.suffix}${b.code}`,
      financialYear: "2026-27",
      padding: 5,
      nextSequence: et.next
    }))
  );
  const arogyaPatientNames = [
    "Aarav Vyas",
    "Diya Parmar",
    "Kishanbhai Modi",
    "Bhavna Jadeja",
    "Pranav Dave",
    "Riddhi Panchal",
    "Hitesh Chavda",
    "Nirali Acharya",
    "Yashwant Gohil",
    "Komal Rathod",
    "Dhruv Kansara",
    "Sonal Bhatt",
    "Jignesh Thakkar",
    "Mitali Soni",
    "Parthiv Trivedi",
    "Vaishali Chauhan",
    "Nikhil Pandya",
    "Heena Makwana",
    "Darshan Rajput",
    "Purvi Zala",
    "Chirag Kapadia",
    "Anjali Kothari",
    "Sanket Vaghela",
    "Tanvi Sheth",
    "Mahesh Prajapati",
    "Krupa Barot",
    "Rakesh Gandhi",
    "Shruti Oza"
  ];
  const suryaPatientNames = [
    "Omkar Deshpande",
    "Snehal Bhosale",
    "Rutuja Patwardhan",
    "Abhijit Sawant",
    "Pradnya Pawar",
    "Mandar Shinde",
    "Ashwini Mane",
    "Tushar Salunkhe",
    "Gauri Phadke",
    "Yogesh Kadam",
    "Tejaswini More",
    "Swapnil Gaikwad",
    "Pallavi Chitale",
    "Nitin Jadhav"
  ];
  const bloodGroups = ["O+", "B+", "A+", "AB+", "O-", "B-"];
  const payerClasses = ["cash", "tpa", "corporate", "pmjay", "cash"];
  const patients = [
    ...arogyaPatientNames.map((fullName, i) => {
      const isSurat = i >= 20;
      const branchId = isSurat ? "br-srt" : "br-ahm";
      const code = isSurat ? "SRT" : "AHM";
      return {
        ...base11(`pat-arogya-${i + 1}`, "ten-arogya"),
        hospitalId: "hosp-arogya-1",
        branchId,
        uhid: `${code}/2026-27/${String(i + 1).padStart(5, "0")}`,
        fullName,
        sex: i % 2 === 0 ? "M" : "F",
        dob: `${1965 + i % 45}-0${i % 9 + 1}-1${i % 9}`,
        ageYears: 2026 - (1965 + i % 45),
        mobile: `98250${String(99001 + i).padStart(5, "0")}`,
        city: isSurat ? "Surat" : "Ahmedabad",
        pinCode: isSurat ? "395009" : "380009",
        abhaNumber: i % 3 === 0 ? `91-4421-8801-${String(1e3 + i)}` : void 0,
        abhaAddress: i % 3 === 0 ? `${fullName.toLowerCase().replace(/\s+/g, ".")}@abdm` : void 0,
        bloodGroup: bloodGroups[i % bloodGroups.length],
        allergies: i % 4 === 0 ? ["Penicillin"] : i % 7 === 0 ? ["Sulfa drugs"] : [],
        alerts: i % 6 === 0 ? ["Diabetic \u2014 check fasting glucose"] : [],
        payerClass: payerClasses[i % payerClasses.length],
        isRestrictedScope: i >= 24
        // last 4 Surat patients flagged as restricted-scope for Break-Glass testing
      };
    }),
    ...suryaPatientNames.map((fullName, i) => ({
      ...base11(`pat-surya-${i + 1}`, "ten-surya"),
      hospitalId: "hosp-surya-1",
      branchId: "br-pun",
      uhid: `PUN/2026-27/${String(i + 1).padStart(5, "0")}`,
      fullName,
      sex: i % 2 === 0 ? "M" : "F",
      dob: `${1968 + i % 40}-0${i % 9 + 1}-1${i % 9}`,
      ageYears: 2026 - (1968 + i % 40),
      mobile: `98220${String(77001 + i).padStart(5, "0")}`,
      city: "Pune",
      pinCode: "411005",
      abhaNumber: i % 2 === 0 ? `91-5531-7201-${String(2e3 + i)}` : void 0,
      bloodGroup: bloodGroups[i % bloodGroups.length],
      allergies: i % 5 === 0 ? ["Aspirin sensitivity"] : [],
      alerts: i % 4 === 0 ? ["Post-PTCA follow-up"] : [],
      payerClass: payerClasses[i % payerClasses.length],
      isRestrictedScope: false
    }))
  ];
  const breakGlassEvents = [
    {
      ...base11("bg-1", "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      patientId: "pat-arogya-25",
      patientName: "Mahesh Prajapati",
      patientUhid: "SRT/2026-27/00025",
      actorId: "usr-arogya-doc1",
      actorName: "Dr. Kavita Deshmukh",
      actorRole: "Doctor",
      reason: "Emergency cardiac consult referral from Surat casualty; patient transferred to Ahmedabad.",
      accessedAt: "2026-04-03T06:45:00.000Z",
      status: "pending_review"
    }
  ];
  const auditEvents = [
    {
      ...base11("aud-1", "ten-arogya", "usr-arogya-doc1"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      actorId: "usr-arogya-doc1",
      actorName: "Dr. Kavita Deshmukh",
      actorRole: "Doctor",
      action: "break_glass",
      resource: "patients",
      recordId: "pat-arogya-25",
      summary: "Break-glass patient view granted for Mahesh Prajapati (SRT/2026-27/00025)",
      reason: "Emergency cardiac consult referral from Surat casualty; patient transferred to Ahmedabad.",
      timestamp: "2026-04-03T06:45:00.000Z",
      sequence: 2
    },
    {
      ...base11("aud-2", "ten-arogya", "usr-arogya-admin"),
      hospitalId: "hosp-arogya-1",
      branchId: "br-ahm",
      actorId: "usr-arogya-admin",
      actorName: "Meera Trivedi",
      actorRole: "Hospital Admin",
      action: "create",
      resource: "services",
      recordId: "srv-ten-arogya-1",
      summary: "Initialised FY 2026-27 Service Catalogue & Price Versions (46 services)",
      timestamp: SEED_TS11,
      sequence: 1
    }
  ];
  const step2 = buildStep2SeedData(patients, services, priceVersions);
  const step3 = buildStep3SeedData(patients, step2.appointments, services, priceVersions);
  const { extraCharges: step3Charges, ...step3Collections } = step3;
  step2.charges.push(...step3Charges);
  const step4 = buildStep4SeedData(services, patients);
  const step5 = buildStep5SeedData(patients);
  const { extraCharges: step5Charges, ...step5Collections } = step5;
  step2.charges.push(...step5Charges);
  const step6 = buildStep6SeedData(patients);
  const step7 = buildStep7SeedData(patients);
  patients.push(step7.unknownErPat);
  step4.storeItems.push(...step7.extraStoreItems);
  step4.stockBatches.push(...step7.extraStockBatches);
  const step8 = buildStep8SeedData(patients);
  const step9 = buildStep9SeedData();
  patients.push(...step9.extraPatients);
  step2.consents.push(...step9.extraConsents);
  step2.charges.push(...step9.extraCharges);
  const step9b = buildStep9bSeedData(patients, services, priceVersions);
  services.push(...step9b.extraServices);
  priceVersions.push(...step9b.extraPriceVersions);
  step2.appointments.push(...step9b.extraAppointments);
  step2.charges.push(...step9b.extraCharges);
  step5Collections.billingDocuments.push(...step9b.extraBillingDocs);
  step5Collections.paymentRecords.push(...step9b.extraPayments);
  const step10 = buildStep10SeedData(patients);
  patients.push(...step10.extraMinorPatients);
  return {
    schemaVersion: 11,
    auditSequence: 2,
    tenants,
    hospitals,
    branches,
    departments,
    beds,
    roles,
    users,
    memberships,
    services,
    priceVersions,
    invoices,
    invoiceLines,
    numberingConfigs,
    patients,
    ...step2,
    mergeRequests: [],
    ...step3Collections,
    ...step4,
    ...step5Collections,
    ...step6,
    erEncounters: step7.erEncounters,
    icuFlowsheets: step7.icuFlowsheets,
    news2Alerts: step7.news2Alerts,
    otRooms: step7.otRooms,
    otBookings: step7.otBookings,
    radReportTemplates: step7.radReportTemplates,
    radOrders: step7.radOrders,
    ...step8,
    aiFeatureConfigs: step9.aiFeatureConfigs,
    aiInteractionLogs: step9.aiInteractionLogs,
    scheduledReports: step9.scheduledReports,
    patientPortalPrefs: step9.patientPortalPrefs,
    otpChallenges: step9.otpChallenges,
    teleconsultSchedules: step9b.teleconsultSchedules,
    teleconsultPolicies: step9b.teleconsultPolicies,
    teleconsultSessions: step9b.teleconsultSessions,
    teleconsultMessages: step9b.teleconsultMessages,
    teleconsultSharedFiles: step9b.teleconsultSharedFiles,
    teleconsultNotifications: step9b.teleconsultNotifications,
    abdmCareContexts: step10.abdmCareContexts,
    abdmConsentArtefacts: step10.abdmConsentArtefacts,
    dpdpRequests: step10.dpdpRequests,
    dpdpBreachLogs: step10.dpdpBreachLogs,
    dpdpRetentionRules: step10.dpdpRetentionRules,
    offlineSyncQueue: step10.offlineSyncQueue,
    breakGlassEvents,
    auditEvents
  };
}

// src/utils/format.ts
var inrFormatter = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

// src/api/doctorDirectory.ts
var CANONICAL_TELEMEDICINE_LABEL = "Telemedicine / Video Consultation";
var TELEMEDICINE_DEPT_ALIASES = /* @__PURE__ */ new Set([
  "teleconsult",
  "teleconsultation",
  "tele-consult",
  "tele-opd",
  "teleopd",
  "telemedicine",
  "tele medicine",
  "video consult",
  "video consultation",
  "online consultation",
  "telemedicine / video consultation"
]);
function isTelemedicineDepartment(raw) {
  if (!raw) return false;
  const cleaned = raw.trim().toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ");
  const compact = cleaned.replace(/\s+/g, "");
  return TELEMEDICINE_DEPT_ALIASES.has(cleaned) || TELEMEDICINE_DEPT_ALIASES.has(compact) || compact.includes("teleconsult") || compact.includes("telemedicine");
}
function normalizeDepartmentLabel(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "General Medicine";
  return isTelemedicineDepartment(trimmed) ? CANONICAL_TELEMEDICINE_LABEL : trimmed;
}

// server-api.ts
var DJANGO_BACKEND_URL = (process.env.DJANGO_BACKEND_URL || "").trim().replace(/\/+$/, "");
var IS_VERCEL = Boolean(process.env.VERCEL);
var TOKEN_SECRET = process.env.JWT_SECRET || crypto8.randomBytes(32).toString("hex");
var DATA_DIR = IS_VERCEL ? path2.resolve("/tmp", "taqvion-data") : path2.resolve(process.cwd(), ".data");
var BACKUP_DIR = path2.resolve(DATA_DIR, "backups");
var DB_FILE = path2.resolve(DATA_DIR, "taqvion_server_db.json");
var CREDS_FILE = path2.resolve(DATA_DIR, "taqvion_server_creds.json");
var META_FILE = path2.resolve(DATA_DIR, "taqvion_server_meta.json");
var INTEGRATIONS_FILE = path2.resolve(DATA_DIR, "taqvion_server_integrations.json");
var OTP_STATE_FILE = path2.resolve(DATA_DIR, "taqvion_server_otp_state.json");
var LOCAL_SECRET_FILE = path2.resolve(DATA_DIR, ".local_signing_secret");
var FOUNDER_USER_ID = "usr-founder-super";
var FOUNDER_MEMBERSHIP_ID = "mem-founder-super";
var FOUNDER_USERNAME = "taqvion.founder";
var warnedShortFounderPassword = false;
function normalizeEnvValue(raw) {
  if (typeof raw !== "string") return "";
  let value = raw.trim();
  if (value.length >= 2 && (value.startsWith('"') && value.endsWith('"') || value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  return value;
}
function getFounderEmail() {
  const configured = normalizeEnvValue(process.env.FOUNDER_EMAIL).toLowerCase();
  return configured || "taqvion91@gmail.com";
}
function getFounderInitialPassword() {
  return normalizeEnvValue(process.env.FOUNDER_INITIAL_PASSWORD);
}
var MAX_ROLLING_BACKUPS = 30;
var AUTO_BACKUP_MIN_INTERVAL_MS = 2e4;
var lastAutoBackupRunMs = 0;
var sseClients = /* @__PURE__ */ new Set();
var revokedTokenJtis = /* @__PURE__ */ new Set();
function ensureDataDirs() {
  fs2.mkdirSync(BACKUP_DIR, { recursive: true });
}
function writeFileAtomic(targetPath, content) {
  const resolved = path2.resolve(targetPath);
  if (!resolved.startsWith(DATA_DIR + path2.sep)) {
    throw new Error("Refusing write outside data directory.");
  }
  if (resolved === DB_FILE) markPgDirty("db");
  else if (resolved === CREDS_FILE) markPgDirty("creds");
  else if (resolved === META_FILE) markPgDirty("meta");
  else if (resolved === INTEGRATIONS_FILE) markPgDirty("integrations");
  else if (resolved === OTP_STATE_FILE) markPgDirty("otp_state");
  try {
    fs2.mkdirSync(path2.dirname(resolved), { recursive: true });
    const tmpPath = `${resolved}.tmp-${process.pid}-${Date.now()}`;
    fs2.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 384 });
    fs2.renameSync(tmpPath, resolved);
  } catch (err) {
    if (!isPgEnabled()) {
      throw err;
    }
  }
}
function hashPasswordScrypt(password, salt) {
  const usedSalt = salt || crypto8.randomBytes(16).toString("hex");
  const derived = crypto8.scryptSync(password, usedSalt, 64).toString("hex");
  return { salt: usedSalt, hash: derived };
}
function isValidCredEntry(entry) {
  if (!entry || typeof entry.salt !== "string" || typeof entry.hash !== "string") return false;
  return entry.salt.length >= 16 && /^[0-9a-f]{128}$/i.test(entry.hash);
}
function verifyPasswordScrypt(password, salt, storedHash) {
  if (typeof password !== "string" || password.length === 0) return false;
  if (typeof salt !== "string" || salt.length === 0) return false;
  if (typeof storedHash !== "string" || !/^[0-9a-f]{128}$/i.test(storedHash)) return false;
  try {
    const derived = crypto8.scryptSync(password, salt, 64);
    const expected = Buffer.from(storedHash, "hex");
    if (derived.length !== expected.length) return false;
    return crypto8.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}
function signToken(payload) {
  const jti = crypto8.randomUUID();
  const exp = Math.floor(Date.now() / 1e3) + 60 * 60 * 12;
  const fullPayload = Buffer.from(JSON.stringify({ ...payload, jti, exp })).toString("base64url");
  const sig = crypto8.createHmac("sha256", TOKEN_SECRET).update(fullPayload).digest("base64url");
  return { token: `${fullPayload}.${sig}`, jti, exp };
}
function verifyToken(token) {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto8.createHmac("sha256", TOKEN_SECRET).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto8.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (typeof parsed.exp !== "number" || parsed.exp < Math.floor(Date.now() / 1e3)) return null;
    if (typeof parsed.jti === "string" && revokedTokenJtis.has(parsed.jti)) return null;
    return parsed;
  } catch {
    return null;
  }
}
var serverDb;
var serverCreds = {};
var serverMeta = { revision: 1, updatedAt: (/* @__PURE__ */ new Date()).toISOString(), processedMutations: [] };
var serverIntegrations = {};
var serverOtpState = createEmptyOtpState();
var pgLoaded = false;
var pgLastCredsUpdatedAt = null;
var pgLastMetaCheckAt = 0;
var PG_META_CHECK_TTL_MS = 5e3;
var pendingPgDirty = /* @__PURE__ */ new Set();
function getOtpHashSecret() {
  const fromEnv = normalizeEnvValue(process.env.OTP_HASH_SECRET);
  if (fromEnv) return fromEnv;
  return crypto8.createHash("sha256").update(`otp:${TOKEN_SECRET}`).digest("hex");
}
function persistOtpState() {
  pruneOtpState(serverOtpState);
  writeFileAtomic(OTP_STATE_FILE, JSON.stringify(serverOtpState));
}
function markPgDirty(key) {
  if (isPgEnabled()) pendingPgDirty.add(key);
}
async function flushPgWrites() {
  if (!isPgEnabled() || pendingPgDirty.size === 0) return;
  const keys = [...pendingPgDirty];
  pendingPgDirty.clear();
  const entries = [];
  for (const k of keys) {
    if (k === "db" && serverDb) entries.push({ key: "db", value: serverDb });
    if (k === "creds") entries.push({ key: "creds", value: serverCreds });
    if (k === "meta") entries.push({ key: "meta", value: serverMeta });
    if (k === "integrations") entries.push({ key: "integrations", value: serverIntegrations });
    if (k === "otp_state") entries.push({ key: "otp_state", value: serverOtpState });
  }
  try {
    await savePgEntries(entries);
  } catch (err) {
    keys.forEach((k) => pendingPgDirty.add(k));
    throw err;
  }
}
function getStorageMode() {
  if (isPgEnabled()) return "postgresql";
  return IS_VERCEL ? "ephemeral-tmp" : "local-disk";
}
function isFounderAccount(u) {
  if (!u) return false;
  return u.id === FOUNDER_USER_ID && typeof u.email === "string" && u.email.trim().toLowerCase() === getFounderEmail() && Boolean(u.isSuperAdmin);
}
function syncCredsFromUsers(users) {
  const founderEmail = getFounderEmail();
  let changed = false;
  for (const u of users) {
    const normEmail = u.email.trim().toLowerCase();
    if (u.id === FOUNDER_USER_ID || normEmail === founderEmail || u.isSuperAdmin) {
      continue;
    }
    if (u.id === "usr-super" || normEmail === "superadmin@taqvion.ai") {
      if (serverCreds[u.id]) {
        delete serverCreds[u.id];
        changed = true;
      }
      continue;
    }
    const rawPw = typeof u.passwordDemo === "string" ? u.passwordDemo : "";
    const hasRealIncomingPw = rawPw.length > 0 && rawPw !== "__SERVER_MANAGED__";
    if (!serverCreds[u.id] && hasRealIncomingPw) {
      const { salt, hash } = hashPasswordScrypt(rawPw);
      serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash, source: "sync", updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
      changed = true;
    } else if (!serverCreds[u.id] && !hasRealIncomingPw && u.isActive && u.isDemoAccount && !u.isSuperAdmin) {
      const { salt, hash } = hashPasswordScrypt("demo123");
      serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash, source: "sync", updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
      changed = true;
    } else if (serverCreds[u.id] && hasRealIncomingPw && serverCreds[u.id].source !== "changed") {
      if (!verifyPasswordScrypt(rawPw, serverCreds[u.id].salt, serverCreds[u.id].hash)) {
        const { salt, hash } = hashPasswordScrypt(rawPw);
        serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash, source: "sync", updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
        changed = true;
      } else if (serverCreds[u.id].email !== normEmail) {
        serverCreds[u.id].email = normEmail;
        changed = true;
      }
    } else if (serverCreds[u.id] && serverCreds[u.id].email !== normEmail) {
      serverCreds[u.id].email = normEmail;
      changed = true;
    }
  }
  if (changed) {
    writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));
  }
}
function reconcileFounderAccount() {
  const ts = (/* @__PURE__ */ new Date()).toISOString();
  const founderEmail = getFounderEmail();
  let dbChanged = false;
  let credsChanged = false;
  if (!serverDb.roles.some((r) => r.id === "role-platform-super" && r.deletedAt === null)) {
    const existingSuperRole = serverDb.roles.find((r) => r.id === "role-platform-super");
    if (existingSuperRole) {
      existingSuperRole.deletedAt = null;
      existingSuperRole.code = "super_admin";
      existingSuperRole.version = (existingSuperRole.version || 1) + 1;
      existingSuperRole.updatedAt = ts;
      dbChanged = true;
    } else {
      const template = buildSeedDatabase().roles.find((r) => r.id === "role-platform-super");
      if (template) {
        serverDb.roles.push(template);
        dbChanged = true;
      }
    }
  }
  let seenFounderId = false;
  const dedupedUsers = serverDb.users.filter((u) => {
    if (u.id !== FOUNDER_USER_ID) return true;
    if (!seenFounderId) {
      seenFounderId = true;
      return true;
    }
    dbChanged = true;
    return false;
  });
  if (dedupedUsers.length !== serverDb.users.length) {
    serverDb.users = dedupedUsers;
  }
  let founder = serverDb.users.find((u) => u.id === FOUNDER_USER_ID);
  if (!founder) {
    const byEmail = serverDb.users.find(
      (u) => u.email.trim().toLowerCase() === founderEmail && u.deletedAt === null
    );
    if (byEmail) {
      const previousId = byEmail.id;
      founder = byEmail;
      founder.id = FOUNDER_USER_ID;
      founder.tenantId = "platform";
      founder.email = founderEmail;
      founder.username = founder.username || FOUNDER_USERNAME;
      founder.isSuperAdmin = true;
      founder.isActive = true;
      founder.isDemoAccount = false;
      founder.passwordDemo = "__SERVER_MANAGED__";
      founder.deletedAt = null;
      founder.version = (founder.version || 1) + 1;
      founder.updatedAt = ts;
      if (previousId && previousId !== FOUNDER_USER_ID) {
        const oldCred = serverCreds[previousId];
        if (!isValidCredEntry(serverCreds[FOUNDER_USER_ID]) && isValidCredEntry(oldCred)) {
          serverCreds[FOUNDER_USER_ID] = { ...oldCred, userId: FOUNDER_USER_ID, email: founderEmail };
          credsChanged = true;
        }
        if (serverCreds[previousId]) {
          delete serverCreds[previousId];
          credsChanged = true;
        }
        for (const m of serverDb.memberships) {
          if (m.userId === previousId) {
            m.userId = FOUNDER_USER_ID;
            m.updatedAt = ts;
            m.version = (m.version || 1) + 1;
          }
        }
      }
      dbChanged = true;
    } else {
      founder = {
        id: FOUNDER_USER_ID,
        tenantId: "platform",
        fullName: "TAQVION Founder",
        email: founderEmail,
        username: FOUNDER_USERNAME,
        mobile: "9900000000",
        passwordDemo: "__SERVER_MANAGED__",
        designation: "Founder & Platform Super Admin",
        isSuperAdmin: true,
        isActive: true,
        isDemoAccount: false,
        passwordResetRequired: false,
        createdAt: ts,
        createdBy: "system",
        updatedAt: ts,
        updatedBy: "system",
        version: 1,
        deletedAt: null
      };
      serverDb.users.unshift(founder);
      dbChanged = true;
    }
  } else {
    if (founder.email.trim().toLowerCase() !== founderEmail || founder.tenantId !== "platform" || !founder.isSuperAdmin || !founder.isActive || founder.isDemoAccount || founder.deletedAt !== null || founder.passwordDemo !== "__SERVER_MANAGED__") {
      founder.email = founderEmail;
      founder.tenantId = "platform";
      founder.isSuperAdmin = true;
      founder.isActive = true;
      founder.isDemoAccount = false;
      founder.deletedAt = null;
      founder.passwordDemo = "__SERVER_MANAGED__";
      founder.version = (founder.version || 1) + 1;
      founder.updatedAt = ts;
      dbChanged = true;
    }
  }
  for (const u of serverDb.users) {
    if (u.id === FOUNDER_USER_ID) continue;
    const normEmail = u.email.trim().toLowerCase();
    const isLegacyDemoSuper = u.id === "usr-super" || normEmail === "superadmin@taqvion.ai";
    const isDuplicateFounderEmail = normEmail === founderEmail;
    const isUnauthorizedSuper = Boolean(u.isSuperAdmin);
    if (isLegacyDemoSuper || isDuplicateFounderEmail || isUnauthorizedSuper) {
      if (u.isSuperAdmin || u.isActive || u.isDemoAccount || u.passwordDemo !== "__SERVER_MANAGED__") {
        u.isSuperAdmin = false;
        u.isActive = false;
        u.isDemoAccount = false;
        u.passwordDemo = "__SERVER_MANAGED__";
        u.version = (u.version || 1) + 1;
        u.updatedAt = ts;
        dbChanged = true;
      }
      if (serverCreds[u.id]) {
        delete serverCreds[u.id];
        credsChanged = true;
      }
      for (const m of serverDb.memberships) {
        if (m.userId === u.id && (m.isActive || m.status !== "revoked")) {
          m.isActive = false;
          m.status = "revoked";
          m.revokedAt = ts;
          m.revokedReason = isDuplicateFounderEmail ? "Duplicate founder email account revoked" : "Legacy demo super admin access revoked";
          m.version = (m.version || 1) + 1;
          m.updatedAt = ts;
          dbChanged = true;
        }
      }
    }
  }
  let founderMem = serverDb.memberships.find((m) => m.id === FOUNDER_MEMBERSHIP_ID);
  if (!founderMem) {
    founderMem = {
      id: FOUNDER_MEMBERSHIP_ID,
      tenantId: "platform",
      userId: FOUNDER_USER_ID,
      hospitalId: "platform",
      branchId: "platform",
      allowedBranchIds: ["platform"],
      roleIds: ["role-platform-super"],
      isActive: true,
      status: "active",
      createdAt: ts,
      createdBy: "system",
      updatedAt: ts,
      updatedBy: "system",
      version: 1,
      deletedAt: null
    };
    serverDb.memberships.unshift(founderMem);
    dbChanged = true;
  } else if (founderMem.deletedAt !== null || !founderMem.isActive || founderMem.status === "inactive" || founderMem.status === "revoked" || founderMem.userId !== FOUNDER_USER_ID || founderMem.tenantId !== "platform" || !founderMem.roleIds.includes("role-platform-super")) {
    founderMem.tenantId = "platform";
    founderMem.userId = FOUNDER_USER_ID;
    founderMem.hospitalId = "platform";
    founderMem.branchId = "platform";
    founderMem.allowedBranchIds = ["platform"];
    founderMem.isActive = true;
    founderMem.status = "active";
    founderMem.deletedAt = null;
    founderMem.roleIds = ["role-platform-super"];
    founderMem.version = (founderMem.version || 1) + 1;
    founderMem.updatedAt = ts;
    dbChanged = true;
  }
  const existingCred = serverCreds[FOUNDER_USER_ID];
  if (existingCred && !isValidCredEntry(existingCred)) {
    delete serverCreds[FOUNDER_USER_ID];
    credsChanged = true;
  }
  const envFounderPassword = getFounderInitialPassword();
  const currentCred = serverCreds[FOUNDER_USER_ID];
  if (envFounderPassword.length >= 8) {
    const canSyncFromEnv = !currentCred || currentCred.source === "env" || currentCred.source !== "changed" && currentCred.source !== "setup";
    if (!currentCred || canSyncFromEnv && !verifyPasswordScrypt(envFounderPassword, currentCred.salt, currentCred.hash)) {
      const { salt, hash } = hashPasswordScrypt(envFounderPassword);
      serverCreds[FOUNDER_USER_ID] = {
        userId: FOUNDER_USER_ID,
        email: founderEmail,
        salt,
        hash,
        source: "env",
        updatedAt: ts
      };
      credsChanged = true;
      founder.passwordResetRequired = true;
      founder.updatedAt = ts;
      dbChanged = true;
    } else if (currentCred.email !== founderEmail) {
      currentCred.email = founderEmail;
      currentCred.updatedAt = ts;
      credsChanged = true;
    }
  } else {
    if (envFounderPassword.length > 0 && !warnedShortFounderPassword) {
      warnedShortFounderPassword = true;
      console.warn(
        "[taqvion] FOUNDER_INITIAL_PASSWORD is set but shorter than 8 characters; founder password was not initialized."
      );
    }
    if (currentCred && currentCred.email !== founderEmail) {
      currentCred.email = founderEmail;
      currentCred.updatedAt = ts;
      credsChanged = true;
    }
  }
  if (credsChanged) {
    writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));
  }
  if (dbChanged) {
    writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
  }
  return dbChanged || credsChanged;
}
function sanitizeDbForClient(db) {
  return {
    ...db,
    otpChallenges: [],
    users: (db.users || []).map((u) => ({
      ...u,
      passwordDemo: "__SERVER_MANAGED__"
    }))
  };
}
function listBackupFiles() {
  try {
    if (!fs2.existsSync(BACKUP_DIR)) return [];
    return fs2.readdirSync(BACKUP_DIR).filter((f) => f.endsWith(".json")).sort().reverse();
  } catch {
    return [];
  }
}
function sha256Hex(content) {
  return crypto8.createHash("sha256").update(content, "utf8").digest("hex");
}
function createBackupSnapshot(prefix = "auto", force = false) {
  if (IS_VERCEL && prefix === "auto") {
    return null;
  }
  const now = Date.now();
  if (!force && prefix === "auto" && now - lastAutoBackupRunMs < AUTO_BACKUP_MIN_INTERVAL_MS) {
    return null;
  }
  ensureDataDirs();
  const payload = JSON.stringify({
    meta: {
      revision: serverMeta.revision,
      exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
      type: prefix
    },
    db: serverDb
  });
  const checksum = sha256Hex(payload);
  const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
  const fileName = `${prefix}-rev${serverMeta.revision}-${stamp}.json`;
  const target = path2.resolve(BACKUP_DIR, fileName);
  writeFileAtomic(target, payload);
  const bytes = Buffer.byteLength(payload, "utf8");
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  const files = listBackupFiles();
  if (files.length > MAX_ROLLING_BACKUPS) {
    for (const stale of files.slice(MAX_ROLLING_BACKUPS)) {
      try {
        const stalePath = path2.resolve(BACKUP_DIR, stale);
        if (stalePath.startsWith(BACKUP_DIR + path2.sep)) {
          fs2.unlinkSync(stalePath);
        }
      } catch {
      }
    }
  }
  lastAutoBackupRunMs = now;
  serverMeta.lastBackupAt = createdAt;
  serverMeta.lastBackupFile = fileName;
  serverMeta.lastBackupBytes = bytes;
  serverMeta.lastBackupChecksum = checksum;
  serverMeta.backupCount = listBackupFiles().length;
  writeFileAtomic(META_FILE, JSON.stringify(serverMeta, null, 2));
  return { file: fileName, bytes, checksum, createdAt };
}
function getBackupStatusSummary() {
  const files = listBackupFiles();
  return {
    autoBackupEnabled: true,
    revision: serverMeta.revision,
    lastBackupAt: serverMeta.lastBackupAt ?? null,
    lastBackupFile: serverMeta.lastBackupFile ?? (files[0] || null),
    lastBackupBytes: serverMeta.lastBackupBytes ?? 0,
    lastBackupChecksum: serverMeta.lastBackupChecksum ?? null,
    backupCount: files.length,
    maxRollingBackups: MAX_ROLLING_BACKUPS,
    recentBackups: files.slice(0, 8).map((name) => {
      try {
        const st = fs2.statSync(path2.resolve(BACKUP_DIR, name));
        return { name, bytes: st.size, createdAt: st.mtime.toISOString() };
      } catch {
        return { name, bytes: 0, createdAt: "" };
      }
    })
  };
}
function loadServerState() {
  ensureDataDirs();
  if (!normalizeEnvValue(process.env.JWT_SECRET)) {
    try {
      if (fs2.existsSync(LOCAL_SECRET_FILE)) {
        const persisted = fs2.readFileSync(LOCAL_SECRET_FILE, "utf8").trim();
        if (persisted.length >= 32) {
          TOKEN_SECRET = persisted;
        } else {
          writeFileAtomic(LOCAL_SECRET_FILE, TOKEN_SECRET);
        }
      } else {
        writeFileAtomic(LOCAL_SECRET_FILE, TOKEN_SECRET);
      }
    } catch {
    }
  }
  if (fs2.existsSync(CREDS_FILE)) {
    try {
      serverCreds = JSON.parse(fs2.readFileSync(CREDS_FILE, "utf8"));
    } catch {
      serverCreds = {};
    }
  } else {
    serverCreds = {};
  }
  if (fs2.existsSync(INTEGRATIONS_FILE)) {
    try {
      serverIntegrations = JSON.parse(fs2.readFileSync(INTEGRATIONS_FILE, "utf8"));
    } catch {
      serverIntegrations = {};
    }
  } else {
    serverIntegrations = {};
  }
  if (fs2.existsSync(OTP_STATE_FILE)) {
    try {
      const rawOtp = JSON.parse(fs2.readFileSync(OTP_STATE_FILE, "utf8"));
      serverOtpState = {
        version: 1,
        challenges: Array.isArray(rawOtp.challenges) ? rawOtp.challenges : [],
        mobileLimits: rawOtp.mobileLimits && typeof rawOtp.mobileLimits === "object" ? rawOtp.mobileLimits : {},
        ipLimits: rawOtp.ipLimits && typeof rawOtp.ipLimits === "object" ? rawOtp.ipLimits : {},
        dailyCounter: rawOtp.dailyCounter && typeof rawOtp.dailyCounter.dateKey === "string" ? rawOtp.dailyCounter : { dateKey: todayDateKey(), count: 0 }
      };
    } catch {
      serverOtpState = createEmptyOtpState();
    }
  } else {
    serverOtpState = createEmptyOtpState();
  }
  if (fs2.existsSync(META_FILE)) {
    try {
      serverMeta = JSON.parse(fs2.readFileSync(META_FILE, "utf8"));
      if (!serverMeta.tombstones) serverMeta.tombstones = {};
      if (!Array.isArray(serverMeta.processedMutations)) serverMeta.processedMutations = [];
    } catch {
      serverMeta = { revision: 1, updatedAt: (/* @__PURE__ */ new Date()).toISOString(), processedMutations: [], tombstones: {} };
    }
  }
  if (fs2.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs2.readFileSync(DB_FILE, "utf8"));
      if (parsed && parsed.schemaVersion === 11 && Array.isArray(parsed.tenants)) {
        serverDb = parsed;
        syncCredsFromUsers(serverDb.users);
        reconcileFounderAccount();
        if (listBackupFiles().length === 0) {
          createBackupSnapshot("auto", true);
        }
        return;
      }
    } catch {
    }
  }
  serverDb = buildSeedDatabase();
  syncCredsFromUsers(serverDb.users);
  reconcileFounderAccount();
  writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
  writeFileAtomic(META_FILE, JSON.stringify(serverMeta, null, 2));
  createBackupSnapshot("auto", true);
}
async function ensurePgStateLoaded(forceCheck = true) {
  if (!isPgEnabled()) return;
  try {
    ensureDataDirs();
  } catch {
  }
  if (!pgLoaded) {
    if (!process.env.JWT_SECRET) {
      TOKEN_SECRET = await loadOrCreatePgSecret("jwt_secret", TOKEN_SECRET);
    }
    const bundle = await loadPgBundle();
    if (bundle) {
      const parsed = bundle.db;
      if (parsed && parsed.schemaVersion === 11 && Array.isArray(parsed.tenants)) {
        serverDb = parsed;
        serverCreds = bundle.creds || {};
        if (bundle.integrations && typeof bundle.integrations === "object") {
          serverIntegrations = bundle.integrations;
        }
        if (bundle.otp_state && typeof bundle.otp_state === "object") {
          const rawOtp = bundle.otp_state;
          serverOtpState = {
            version: 1,
            challenges: Array.isArray(rawOtp.challenges) ? rawOtp.challenges : [],
            mobileLimits: rawOtp.mobileLimits && typeof rawOtp.mobileLimits === "object" ? rawOtp.mobileLimits : {},
            ipLimits: rawOtp.ipLimits && typeof rawOtp.ipLimits === "object" ? rawOtp.ipLimits : {},
            dailyCounter: rawOtp.dailyCounter && typeof rawOtp.dailyCounter.dateKey === "string" ? rawOtp.dailyCounter : { dateKey: todayDateKey(), count: 0 }
          };
        }
        const m = bundle.meta || {};
        serverMeta = {
          revision: typeof m.revision === "number" ? m.revision : 1,
          updatedAt: typeof m.updatedAt === "string" ? m.updatedAt : (/* @__PURE__ */ new Date()).toISOString(),
          processedMutations: Array.isArray(m.processedMutations) ? m.processedMutations : [],
          tombstones: m.tombstones && typeof m.tombstones === "object" ? m.tombstones : {},
          lastBackupAt: m.lastBackupAt ?? null,
          lastBackupFile: m.lastBackupFile ?? null,
          lastBackupBytes: m.lastBackupBytes ?? 0,
          lastBackupChecksum: m.lastBackupChecksum ?? null,
          backupCount: m.backupCount ?? 0
        };
        const reconciled = reconcileFounderAccount();
        if (reconciled) {
          await flushPgWrites();
        }
        const info2 = await getPgMetaRevision();
        pgLastCredsUpdatedAt = info2?.credsUpdatedAt ?? null;
        pgLoaded = true;
        return;
      }
    }
    serverDb = buildSeedDatabase();
    serverCreds = {};
    serverMeta = { revision: 1, updatedAt: (/* @__PURE__ */ new Date()).toISOString(), processedMutations: [], tombstones: {} };
    syncCredsFromUsers(serverDb.users);
    reconcileFounderAccount();
    markPgDirty("db");
    markPgDirty("creds");
    markPgDirty("meta");
    await flushPgWrites();
    const info = await getPgMetaRevision();
    pgLastCredsUpdatedAt = info?.credsUpdatedAt ?? null;
    pgLoaded = true;
    return;
  }
  if (forceCheck) {
    const now = Date.now();
    if (now - pgLastMetaCheckAt < PG_META_CHECK_TTL_MS) {
      return;
    }
    pgLastMetaCheckAt = now;
    const info = await getPgMetaRevision();
    if (info && (info.revision > serverMeta.revision || info.credsUpdatedAt && info.credsUpdatedAt !== pgLastCredsUpdatedAt)) {
      const bundle = await loadPgBundle();
      if (bundle) {
        const parsed = bundle.db;
        if (parsed && parsed.schemaVersion === 11 && Array.isArray(parsed.tenants)) {
          serverDb = parsed;
          serverCreds = bundle.creds || {};
          if (bundle.integrations && typeof bundle.integrations === "object") {
            serverIntegrations = bundle.integrations;
          }
          if (bundle.otp_state && typeof bundle.otp_state === "object") {
            const rawOtp = bundle.otp_state;
            serverOtpState = {
              version: 1,
              challenges: Array.isArray(rawOtp.challenges) ? rawOtp.challenges : [],
              mobileLimits: rawOtp.mobileLimits && typeof rawOtp.mobileLimits === "object" ? rawOtp.mobileLimits : {},
              ipLimits: rawOtp.ipLimits && typeof rawOtp.ipLimits === "object" ? rawOtp.ipLimits : {},
              dailyCounter: rawOtp.dailyCounter && typeof rawOtp.dailyCounter.dateKey === "string" ? rawOtp.dailyCounter : { dateKey: todayDateKey(), count: 0 }
            };
          }
          const m = bundle.meta || {};
          serverMeta = {
            ...serverMeta,
            ...m,
            processedMutations: Array.isArray(m.processedMutations) ? m.processedMutations : [],
            tombstones: m.tombstones && typeof m.tombstones === "object" ? m.tombstones : {}
          };
          pgLastCredsUpdatedAt = info.credsUpdatedAt ?? pgLastCredsUpdatedAt;
          const reconciled = reconcileFounderAccount();
          if (reconciled) {
            await flushPgWrites();
            const refreshed = await getPgMetaRevision();
            pgLastCredsUpdatedAt = refreshed?.credsUpdatedAt ?? pgLastCredsUpdatedAt;
          }
        }
      }
    }
  }
}
function persistServerState(sourceClientId, affectedTenantIds, forceBackup = false) {
  serverMeta.revision += 1;
  serverMeta.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
  writeFileAtomic(META_FILE, JSON.stringify(serverMeta, null, 2));
  createBackupSnapshot("auto", forceBackup);
  broadcastRevision(sourceClientId, affectedTenantIds);
}
function broadcastRevision(sourceClientId, affectedTenantIds) {
  const payload = JSON.stringify({
    type: "revision",
    revision: serverMeta.revision,
    updatedAt: serverMeta.updatedAt,
    sourceClientId: sourceClientId || null,
    lastBackupAt: serverMeta.lastBackupAt ?? null,
    backupCount: serverMeta.backupCount ?? listBackupFiles().length,
    backend: DJANGO_BACKEND_URL ? "django-postgresql-rls-proxy" : "express-transactional-store"
  });
  for (const client of sseClients) {
    if (!client.isSuperAdmin && affectedTenantIds && affectedTenantIds.size > 0 && ![...affectedTenantIds].some((tid) => client.allowedTenantIds.has(tid))) {
      continue;
    }
    try {
      client.res.write(`data: ${payload}

`);
    } catch {
      sseClients.delete(client);
    }
  }
}
function analyzeDb(db) {
  const collectionCounts = {};
  let totalRecords = 0;
  for (const [k, v] of Object.entries(db)) {
    if (Array.isArray(v)) {
      collectionCounts[k] = v.length;
      totalRecords += v.length;
    }
  }
  const emailCounts = /* @__PURE__ */ new Map();
  for (const u of db.users || []) {
    if (u.deletedAt !== null) continue;
    const norm = u.email.trim().toLowerCase();
    emailCounts.set(norm, (emailCounts.get(norm) ?? 0) + 1);
  }
  const duplicateEmails = [...emailCounts.entries()].filter(([, c]) => c > 1).map(([e]) => e);
  const tenantIds = new Set((db.tenants || []).map((t) => t.id));
  const userIds = new Set((db.users || []).map((u) => u.id));
  const orphanMemberships = (db.memberships || []).filter((m) => m.tenantId !== "platform" && !tenantIds.has(m.tenantId) || !userIds.has(m.userId)).map((m) => m.id);
  const invalidScheduleDoctorRefs = (db.doctorSchedules || []).filter((s) => s.deletedAt === null && !userIds.has(s.doctorId)).map((s) => s.id);
  return {
    schemaVersion: db.schemaVersion,
    totalRecords,
    collectionCounts,
    duplicateEmails,
    orphanMemberships,
    invalidScheduleDoctorRefs
  };
}
function getAllowedTenantsForClaims(claims) {
  if (claims.isSuperAdmin) return null;
  const set = /* @__PURE__ */ new Set();
  for (const m of serverDb.memberships || []) {
    if (m.userId === claims.sub && m.deletedAt === null && m.isActive && m.status !== "revoked" && m.status !== "inactive") {
      set.add(m.tenantId);
    }
  }
  if (claims.tenantId) set.add(claims.tenantId);
  return set;
}
function extractAuthClaims(req, allowQueryToken = false) {
  const auth = String(req.headers.authorization || "");
  let token = "";
  if (auth.startsWith("Bearer ")) {
    token = auth.slice(7).trim();
  } else if (allowQueryToken && typeof req.query.token === "string") {
    token = req.query.token.trim();
  }
  if (!token) return null;
  const parsed = verifyToken(token);
  if (!parsed || typeof parsed.sub !== "string") return null;
  if (parsed.kind === "guest_consult" || parsed.kind === "patient_select") return null;
  if (parsed.kind === "patient_otp" || parsed.kind === "patient_portal") {
    const patientId = typeof parsed.patientId === "string" ? parsed.patientId : parsed.sub;
    const tenantId = String(parsed.tenantId || "");
    const hospitalId = String(parsed.hospitalId || "");
    const livePatient = (serverDb.patients || []).find(
      (p) => p.id === patientId && p.tenantId === tenantId && p.hospitalId === hospitalId && p.deletedAt === null && !p.mergedIntoPatientId && p.isActive !== false && p.status !== "blocked" && p.status !== "inactive"
    );
    if (!livePatient) return null;
    return {
      sub: parsed.sub,
      email: typeof parsed.email === "string" ? parsed.email : livePatient.email || `${livePatient.uhid}@portal.taqvion.in`,
      tenantId: livePatient.tenantId,
      hospitalId: livePatient.hospitalId,
      isSuperAdmin: false,
      isPatientPortal: true,
      patientId: livePatient.id,
      patientMobile: livePatient.mobile,
      jti: typeof parsed.jti === "string" ? parsed.jti : void 0,
      exp: typeof parsed.exp === "number" ? parsed.exp : void 0
    };
  }
  if (parsed.kind === "demo_access" || parsed.isDemoAccess === true) {
    return {
      sub: parsed.sub,
      email: typeof parsed.email === "string" ? parsed.email : "demo@taqvion.in",
      tenantId: String(parsed.tenantId || "ten-arogya"),
      hospitalId: String(parsed.hospitalId || "hosp-arogya-1"),
      isSuperAdmin: false,
      isDemoAccess: true,
      jti: typeof parsed.jti === "string" ? parsed.jti : void 0,
      exp: typeof parsed.exp === "number" ? parsed.exp : void 0
    };
  }
  const liveUser = (serverDb.users || []).find((u) => u.id === parsed.sub && u.deletedAt === null);
  if (!liveUser || !liveUser.isActive) return null;
  return {
    sub: liveUser.id,
    email: liveUser.email,
    tenantId: String(parsed.tenantId || ""),
    hospitalId: String(parsed.hospitalId || ""),
    isSuperAdmin: isFounderAccount(liveUser),
    jti: typeof parsed.jti === "string" ? parsed.jti : void 0,
    exp: typeof parsed.exp === "number" ? parsed.exp : void 0
  };
}
function isDoctorActiveForTeleconsultServer(db, tenantId, doctorId) {
  const membership = (db.memberships || []).find(
    (m) => m.userId === doctorId && m.tenantId === tenantId && m.deletedAt === null && m.isActive && m.status !== "revoked" && m.status !== "inactive"
  );
  if (!membership) return false;
  const user = (db.users || []).find(
    (u) => u.id === doctorId && u.deletedAt === null
  );
  if (!user || !user.isActive) return false;
  const hrEmp = (db.hrEmployees || []).find(
    (e) => e.tenantId === tenantId && e.linkedUserId === doctorId && e.deletedAt === null
  );
  if (hrEmp && hrEmp.status !== "active") return false;
  const roleIds = new Set(membership.roleIds || []);
  return (db.roles || []).some(
    (r) => r.tenantId === tenantId && r.deletedAt === null && roleIds.has(r.id) && (r.code === "doctor" || r.code === "resident")
  );
}
function resolveAuthorizedPatientHospitalId(db, claims, requestedHospitalId) {
  const selfPatient = claims.patientId ? (db.patients || []).find(
    (p) => p.id === claims.patientId && p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId
  ) : void 0;
  const targetHospitalId = (requestedHospitalId || "").trim() || claims.hospitalId || selfPatient?.hospitalId || "";
  if (!targetHospitalId) {
    return { ok: false, status: 400, message: "Hospital context could not be resolved." };
  }
  const hospital = (db.hospitals || []).find(
    (h) => h.id === targetHospitalId && h.tenantId === claims.tenantId && h.deletedAt === null
  );
  if (!hospital) {
    return { ok: false, status: 403, message: "You are not authorized to access doctors for this hospital." };
  }
  if (claims.isPatientPortal) {
    const allowedHospitalIds = /* @__PURE__ */ new Set();
    if (claims.hospitalId) allowedHospitalIds.add(claims.hospitalId);
    if (selfPatient?.hospitalId) allowedHospitalIds.add(selfPatient.hospitalId);
    const selfMob10 = normalizeIndianMobile(selfPatient?.mobile || claims.patientMobile || "").mobile10;
    if (selfMob10) {
      for (const p of db.patients || []) {
        if (p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId && normalizeIndianMobile(p.mobile || "").mobile10 === selfMob10 && p.hospitalId) {
          allowedHospitalIds.add(p.hospitalId);
        }
      }
    }
    if (allowedHospitalIds.size > 0 && !allowedHospitalIds.has(targetHospitalId)) {
      return { ok: false, status: 403, message: "You are not authorized to access doctors for this hospital." };
    }
  }
  return { ok: true, hospitalId: targetHospitalId };
}
function getHospitalTeleconsultDoctorsServer(db, tenantId, hospitalId, options) {
  const hospitalMap = new Map(
    (db.hospitals || []).filter((h) => h.tenantId === tenantId && h.deletedAt === null).map((h) => [h.id, h])
  );
  const branchMap = new Map(
    (db.branches || []).filter((b) => b.tenantId === tenantId && b.deletedAt === null && b.isActive).map((b) => [b.id, b])
  );
  const userMap = new Map(
    (db.users || []).filter((u) => u.deletedAt === null && u.isActive).map((u) => [u.id, u])
  );
  const deptFilter = (options?.department || "").trim().toLowerCase();
  const branchFilter = (options?.branchId || "").trim();
  const out = [];
  for (const sch of db.teleconsultSchedules || []) {
    if (sch.deletedAt !== null || !sch.isActive) continue;
    if (sch.tenantId !== tenantId) continue;
    const branch = branchMap.get(sch.branchId);
    const resolvedHospitalId = sch.hospitalId || branch?.hospitalId || "";
    if (resolvedHospitalId !== hospitalId) continue;
    if (branchFilter && sch.branchId !== branchFilter) continue;
    if (!isDoctorActiveForTeleconsultServer(db, tenantId, sch.doctorId)) continue;
    if (deptFilter && (sch.departmentName || "").trim().toLowerCase() !== deptFilter) continue;
    const hospital = hospitalMap.get(resolvedHospitalId);
    const user = userMap.get(sch.doctorId);
    out.push({
      doctorId: sch.doctorId,
      doctorName: sch.doctorName || user?.fullName || "Doctor",
      designation: user?.designation || "",
      departmentName: sch.departmentName || "General Medicine",
      hospitalId: resolvedHospitalId,
      hospitalName: hospital?.name || resolvedHospitalId,
      branchId: sch.branchId,
      branchName: branch?.name || sch.branchId,
      feePaise: sch.feePaise,
      slotLengthMinutes: sch.slotLengthMinutes,
      workingDays: [...sch.workingDays || []],
      scheduleId: sch.id,
      available: true
    });
  }
  return out.sort((a, b) => a.doctorName.localeCompare(b.doctorName));
}
var SERVER_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function parseHhmmMinutes(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}
function formatHhmmMinutes(total) {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
function computeServerTeleconsultSlots(db, tenantId, hospitalId, doctorId, date, branchId) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  if (!isDoctorActiveForTeleconsultServer(db, tenantId, doctorId)) return [];
  const branchMap = new Map(
    (db.branches || []).filter((b) => b.tenantId === tenantId && b.deletedAt === null && b.isActive).map((b) => [b.id, b])
  );
  const candidates = (db.teleconsultSchedules || []).filter((s) => {
    if (s.tenantId !== tenantId || s.doctorId !== doctorId || !s.isActive || s.deletedAt !== null) {
      return false;
    }
    const resolvedHospitalId = s.hospitalId || branchMap.get(s.branchId)?.hospitalId || "";
    return resolvedHospitalId === hospitalId;
  });
  const sch = (branchId ? candidates.find((s) => s.branchId === branchId) : void 0) ?? candidates[0];
  if (!sch) return [];
  const d = /* @__PURE__ */ new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return [];
  const dayName = SERVER_WEEKDAYS[d.getUTCDay()];
  if (!(sch.workingDays || []).includes(dayName)) return [];
  const onLeave = (db.doctorLeaves || []).some(
    (l) => l.tenantId === tenantId && l.date === date && (l.doctorId === doctorId || l.kind === "holiday") && l.deletedAt === null
  );
  if (onLeave) return [];
  const takenTimes = new Set(
    (db.teleconsultSessions || []).filter(
      (t) => t.tenantId === tenantId && t.doctorId === doctorId && t.scheduledDate === date && t.status !== "cancelled" && t.deletedAt === null
    ).map((t) => t.slotTime)
  );
  const out = [];
  for (const sess of sch.sessions || []) {
    let cur = parseHhmmMinutes(sess.startTime);
    const end = parseHhmmMinutes(sess.endTime);
    let count = 0;
    while (cur + sch.slotLengthMinutes <= end && count < sch.maxSlotsPerSession) {
      const hhmm = formatHhmmMinutes(cur);
      out.push({
        time: hhmm,
        available: !takenTimes.has(hhmm),
        sessionLabel: sess.label
      });
      cur += sch.slotLengthMinutes;
      count += 1;
    }
  }
  return out;
}
function filterDbForPatientSession(db, claims) {
  const sanitized = sanitizeDbForClient(db);
  const tid = claims.tenantId;
  const mobile = claims.patientMobile || "";
  const mobile10 = normalizeIndianMobile(mobile).mobile10;
  const selfPatient = (sanitized.patients || []).find(
    (p) => p.id === claims.patientId && p.tenantId === tid && p.deletedAt === null && !p.mergedIntoPatientId
  );
  const selfMobile10 = normalizeIndianMobile(selfPatient?.mobile || "").mobile10 || mobile10;
  const allowedPatients = selfPatient ? (sanitized.patients || []).filter(
    (p) => p.tenantId === tid && p.deletedAt === null && !p.mergedIntoPatientId && (p.id === selfPatient.id || Boolean(selfMobile10) && normalizeIndianMobile(p.mobile || "").mobile10 === selfMobile10)
  ) : [];
  const allowedPatientIds = new Set(allowedPatients.map((p) => p.id));
  const allowedPatientHospitalMap = new Map(allowedPatients.map((p) => [p.id, p.hospitalId]));
  const out = {
    schemaVersion: sanitized.schemaVersion,
    auditSequence: sanitized.auditSequence,
    otpChallenges: [],
    tenants: (sanitized.tenants || []).filter((t) => t.id === tid && t.deletedAt === null),
    hospitals: (sanitized.hospitals || []).filter((h) => h.tenantId === tid && h.deletedAt === null),
    branches: (sanitized.branches || []).filter((b) => b.tenantId === tid && b.deletedAt === null),
    departments: (sanitized.departments || []).filter((d) => d.tenantId === tid && d.deletedAt === null),
    roles: (sanitized.roles || []).filter((r) => r.tenantId === tid && r.code === "patient_portal" && r.deletedAt === null),
    users: (sanitized.users || []).filter((u) => u.id === claims.sub && u.tenantId === tid && u.deletedAt === null).map((u) => ({ ...u, passwordDemo: "__SERVER_MANAGED__", isSuperAdmin: false })),
    memberships: (sanitized.memberships || []).filter((m) => m.userId === claims.sub && m.tenantId === tid && m.deletedAt === null),
    patients: allowedPatients,
    doctorSchedules: (sanitized.doctorSchedules || []).filter((s) => s.tenantId === tid && s.deletedAt === null),
    doctorLeaves: (sanitized.doctorLeaves || []).filter((l) => l.tenantId === tid && l.deletedAt === null),
    appointments: (sanitized.appointments || []).filter((a) => a.tenantId === tid && allowedPatientIds.has(a.patientId) && a.deletedAt === null),
    queueTokens: (sanitized.queueTokens || []).filter((q) => q.tenantId === tid && allowedPatientIds.has(q.patientId) && q.deletedAt === null),
    // Never expose unreleased lab work orders to patient portal sessions
    labWorkOrders: [],
    labReportVersions: (sanitized.labReportVersions || []).filter((r) => {
      if (r.tenantId !== tid || r.deletedAt !== null) return false;
      if (!allowedPatientIds.has(r.patientId)) return false;
      if (String(r.status || "").toLowerCase() !== "released") return false;
      const patHospitalId = allowedPatientHospitalMap.get(r.patientId);
      if (patHospitalId && r.hospitalId && r.hospitalId !== patHospitalId) return false;
      return true;
    }),
    radOrders: (sanitized.radOrders || []).filter(
      (r) => r.tenantId === tid && allowedPatientIds.has(r.patientId) && r.status === "final" && r.deletedAt === null
    ),
    prescriptions: (sanitized.prescriptions || []).filter(
      (rx) => rx.tenantId === tid && allowedPatientIds.has(rx.patientId) && rx.status === "signed" && rx.deletedAt === null
    ),
    dischargeSummaries: (sanitized.dischargeSummaries || []).filter(
      (ds) => ds.tenantId === tid && allowedPatientIds.has(ds.patientId) && ds.status === "signed" && ds.deletedAt === null
    ),
    billingDocuments: (sanitized.billingDocuments || []).filter(
      (b) => b.tenantId === tid && allowedPatientIds.has(b.patientId) && b.deletedAt === null
    ),
    paymentRecords: (sanitized.paymentRecords || []).filter(
      (p) => p.tenantId === tid && allowedPatientIds.has(p.patientId) && p.deletedAt === null
    ),
    consents: (sanitized.consents || []).filter(
      (c) => c.tenantId === tid && allowedPatientIds.has(c.patientId) && c.deletedAt === null
    ),
    grievanceTickets: (sanitized.grievanceTickets || []).filter(
      (g) => g.tenantId === tid && g.patientId && allowedPatientIds.has(g.patientId) && g.deletedAt === null
    ),
    patientPortalPrefs: (sanitized.patientPortalPrefs || []).filter((pr) => allowedPatientIds.has(pr.patientId)),
    // Pre-validate doctor eligibility on the server since staff users/memberships/roles are omitted from patient snapshots.
    teleconsultSchedules: (sanitized.teleconsultSchedules || []).filter(
      (sch) => sch.tenantId === tid && sch.deletedAt === null && sch.isActive && (!selfPatient?.hospitalId || sch.hospitalId === selfPatient.hospitalId) && isDoctorActiveForTeleconsultServer(db, tid, sch.doctorId)
    ),
    teleconsultSessions: (sanitized.teleconsultSessions || []).filter(
      (tc) => tc.tenantId === tid && allowedPatientIds.has(tc.patientId) && tc.deletedAt === null
    ),
    auditEvents: []
  };
  for (const [key, val] of Object.entries(sanitized)) {
    if (!(key in out) && Array.isArray(val)) {
      out[key] = [];
    }
  }
  return out;
}
function requireAuth(req, res, allowQueryToken = false) {
  const claims = extractAuthClaims(req, allowQueryToken);
  if (!claims) {
    res.status(401).json({ code: "UNAUTHORIZED", message: "Valid session token required." });
    return null;
  }
  return claims;
}
function appendServerAudit(actor, action, resource, recordId, summary) {
  const ts = (/* @__PURE__ */ new Date()).toISOString();
  serverDb.auditSequence = (serverDb.auditSequence || 0) + 1;
  serverDb.auditEvents = serverDb.auditEvents || [];
  serverDb.auditEvents.unshift({
    id: `aud-${crypto8.randomBytes(6).toString("hex")}`,
    tenantId: actor.tenantId,
    hospitalId: actor.hospitalId,
    branchId: actor.branchId,
    actorId: actor.userId,
    actorName: actor.userName,
    actorRole: actor.actorRole,
    action,
    resource,
    recordId,
    summary,
    timestamp: ts,
    sequence: serverDb.auditSequence,
    createdAt: ts,
    createdBy: actor.userId,
    updatedAt: ts,
    updatedBy: actor.userId,
    version: 1,
    deletedAt: null
  });
}
function filterDbForAllowedTenants(db, allowedTenantIds) {
  const sanitized = sanitizeDbForClient(db);
  if (allowedTenantIds === null) return sanitized;
  const branchToTenant = /* @__PURE__ */ new Map();
  for (const br of sanitized.branches || []) {
    if (br?.id && br?.tenantId) branchToTenant.set(br.id, br.tenantId);
  }
  const allowedUserIds = /* @__PURE__ */ new Set();
  for (const m of sanitized.memberships || []) {
    if (allowedTenantIds.has(m.tenantId) && m.userId) allowedUserIds.add(m.userId);
  }
  const filtered = {
    schemaVersion: sanitized.schemaVersion,
    auditSequence: sanitized.auditSequence
  };
  for (const [key, value] of Object.entries(sanitized)) {
    if (!Array.isArray(value)) continue;
    if (key === "tenants") {
      filtered[key] = value.filter((t) => allowedTenantIds.has(t.id || ""));
    } else if (key === "users") {
      filtered[key] = value.filter((u) => {
        const usr = u;
        return usr.tenantId && allowedTenantIds.has(usr.tenantId) || usr.id && allowedUserIds.has(usr.id);
      });
    } else if (key === "otRooms") {
      filtered[key] = value.filter((r) => {
        const room = r;
        const tid = room.tenantId || (room.branchId ? branchToTenant.get(room.branchId) : void 0);
        return tid ? allowedTenantIds.has(tid) : false;
      });
    } else {
      filtered[key] = value.filter((row) => {
        const rec = row;
        if (typeof rec.tenantId === "string") {
          return allowedTenantIds.has(rec.tenantId) || rec.tenantId === "platform";
        }
        if (typeof rec.branchId === "string") {
          const tid = branchToTenant.get(rec.branchId);
          return tid ? allowedTenantIds.has(tid) : false;
        }
        return true;
      });
    }
  }
  return filtered;
}
function recordBelongsToAllowedTenants(collection, row, allowedTenantIds, branchToTenant) {
  if (allowedTenantIds === null) return true;
  if (collection === "tenants") {
    return typeof row.id === "string" && allowedTenantIds.has(row.id);
  }
  if (collection === "users") {
    const tidOk = typeof row.tenantId === "string" && allowedTenantIds.has(row.tenantId);
    const notFounder = row.id !== FOUNDER_USER_ID && row.id !== "usr-super" && !row.isSuperAdmin && (typeof row.email !== "string" || row.email.trim().toLowerCase() !== getFounderEmail());
    return tidOk && notFounder;
  }
  if (collection === "memberships") {
    if (row.tenantId === "platform" || row.id === FOUNDER_MEMBERSHIP_ID) return false;
    return typeof row.tenantId === "string" && allowedTenantIds.has(row.tenantId);
  }
  if (collection === "roles") {
    if (row.tenantId === "platform" || row.code === "super_admin") return false;
    return typeof row.tenantId === "string" && allowedTenantIds.has(row.tenantId);
  }
  if (typeof row.tenantId === "string") {
    return allowedTenantIds.has(row.tenantId);
  }
  if (typeof row.branchId === "string") {
    const tid = branchToTenant.get(row.branchId);
    return Boolean(tid && allowedTenantIds.has(tid));
  }
  return false;
}
function recordTime(row) {
  const s = row.updatedAt || row.timestamp || row.createdAt || "";
  const t = Date.parse(s);
  return Number.isNaN(t) ? 0 : t;
}
function mergeArrayById(existing, incoming, tombstoneIds, canOverwrite) {
  const map = /* @__PURE__ */ new Map();
  for (const row of existing) {
    if (!row?.id) continue;
    if (tombstoneIds && tombstoneIds[row.id]) continue;
    map.set(row.id, row);
  }
  let importedCount = 0;
  let conflictsResolved = 0;
  for (const row of incoming) {
    if (!row?.id) continue;
    if (tombstoneIds && tombstoneIds[row.id]) continue;
    if (canOverwrite && !canOverwrite(row)) continue;
    const prev = map.get(row.id);
    if (!prev) {
      map.set(row.id, row);
      importedCount += 1;
      continue;
    }
    const prevVer = prev.version ?? 0;
    const nextVer = row.version ?? 0;
    const prevTime = recordTime(prev);
    const nextTime = recordTime(row);
    if (row.deletedAt && !prev.deletedAt && nextVer >= prevVer) {
      map.set(row.id, row);
      importedCount += 1;
      continue;
    }
    if (prev.deletedAt && !row.deletedAt && prevVer >= nextVer) {
      continue;
    }
    if (nextVer > prevVer) {
      map.set(row.id, row);
      importedCount += 1;
    } else if (nextVer === prevVer) {
      if (nextTime > prevTime) {
        map.set(row.id, row);
        importedCount += 1;
      } else if (JSON.stringify(row) !== JSON.stringify(prev)) {
        conflictsResolved += 1;
      }
    } else if (nextVer < prevVer && nextTime > prevTime) {
      conflictsResolved += 1;
    }
  }
  return { merged: [...map.values()], importedCount, conflictsResolved };
}
function mergeTombstones(incomingTombstones) {
  if (!incomingTombstones || typeof incomingTombstones !== "object") return;
  if (!serverMeta.tombstones) serverMeta.tombstones = {};
  for (const [collection, idMap] of Object.entries(incomingTombstones)) {
    if (!idMap || typeof idMap !== "object") continue;
    if (!serverMeta.tombstones[collection]) serverMeta.tombstones[collection] = {};
    for (const [id, deletedAt] of Object.entries(idMap)) {
      if (typeof id === "string" && typeof deletedAt === "string") {
        serverMeta.tombstones[collection][id] = deletedAt;
      }
    }
    const entries = Object.entries(serverMeta.tombstones[collection]);
    if (entries.length > 500) {
      serverMeta.tombstones[collection] = Object.fromEntries(entries.slice(-500));
    }
  }
}
function isAdminClaims(claims) {
  if (claims.isSuperAdmin) return true;
  const mems = (serverDb.memberships || []).filter(
    (m) => m.userId === claims.sub && m.deletedAt === null && m.isActive && m.status !== "revoked"
  );
  for (const m of mems) {
    for (const rid of m.roleIds || []) {
      const role = (serverDb.roles || []).find((r) => r.id === rid && r.deletedAt === null);
      if (role && (role.code === "hospital_admin" || role.code === "hospital_owner" || role.code === "super_admin")) {
        return true;
      }
    }
  }
  return false;
}
async function createApiApp() {
  if (isPgEnabled()) {
    await ensurePgStateLoaded(false);
  } else {
    loadServerState();
  }
  const app = express();
  app.disable("x-powered-by");
  app.use(
    express.json({
      limit: "25mb",
      verify: (req, _res, buf) => {
        const url = String(req.url || "");
        if (buf && buf.length > 0 && (url.includes("/webhooks/sms/") || url.includes("/webhooks/whatsapp"))) {
          req.rawBody = buf.toString("utf8");
        }
      }
    })
  );
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    const allowedOrigins = normalizeEnvValue(process.env.FRONTEND_URL).split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
    const appUrl = normalizeEnvValue(process.env.APP_URL).replace(/\/+$/, "");
    if (appUrl && !allowedOrigins.includes(appUrl)) allowedOrigins.push(appUrl);
    if (origin && allowedOrigins.includes(origin.replace(/\/+$/, ""))) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Client-Id,X-Requested-With");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
    }
    next();
  });
  if (isPgEnabled() && !DJANGO_BACKEND_URL) {
    app.use("/api/v1", async (req, res, next) => {
      try {
        const skipReload = req.path === "/sync/events" || req.path === "/health" || req.path === "/ai/health" || req.path === "/patient-portal/ai/health";
        if (!skipReload) {
          await ensurePgStateLoaded(true);
        }
        const origJson = res.json.bind(res);
        res.json = ((body) => {
          if (pendingPgDirty.size === 0) {
            return origJson(body);
          }
          flushPgWrites().then(async () => {
            pgLastMetaCheckAt = Date.now();
            const info = await getPgMetaRevision().catch(() => null);
            if (info?.credsUpdatedAt) pgLastCredsUpdatedAt = info.credsUpdatedAt;
            origJson(body);
          }).catch((err) => {
            const quotaHit = isPgQuotaError(err);
            console.error("[taqvion] pg flush error:", quotaHit ? "DATABASE_QUOTA_EXCEEDED" : err);
            if (!res.headersSent) {
              res.status(quotaHit ? 503 : 500);
              origJson({
                code: quotaHit ? "DATABASE_QUOTA_EXCEEDED" : "STORAGE_ERROR",
                message: quotaHit ? "Database usage limit reached on the hosting provider. Please upgrade or reset the PostgreSQL quota, then retry." : "Failed to persist changes to database."
              });
            }
          });
          return res;
        });
        next();
      } catch (err) {
        const quotaHit = isPgQuotaError(err);
        console.error("[taqvion] pg sync error:", quotaHit ? "DATABASE_QUOTA_EXCEEDED" : err);
        res.status(503).json({
          code: quotaHit ? "DATABASE_QUOTA_EXCEEDED" : "DATABASE_UNAVAILABLE",
          message: quotaHit ? "Database usage limit reached on the hosting provider. Please upgrade or reset the PostgreSQL quota, then retry." : "Database temporarily unavailable. Please try again."
        });
      }
    });
  }
  if (DJANGO_BACKEND_URL) {
    app.use("/api/v1", async (req, res) => {
      try {
        const target = `${DJANGO_BACKEND_URL}/api/v1${req.url}`;
        const headers = { "content-type": "application/json" };
        if (typeof req.headers.authorization === "string") {
          headers.authorization = req.headers.authorization;
        }
        const upstream = await fetch(target, {
          method: req.method,
          headers,
          body: req.method !== "GET" && req.method !== "HEAD" ? JSON.stringify(req.body) : void 0
        });
        const text = await upstream.text();
        res.status(upstream.status).type(upstream.headers.get("content-type") || "application/json").send(text);
      } catch (err) {
        res.status(502).json({
          code: "BACKEND_UNAVAILABLE",
          message: err instanceof Error ? err.message : "Django backend unreachable."
        });
      }
    });
  } else {
    let isServerAiFeatureEnabled2 = function(tenantId, featureKey) {
      if (!ALLOWED_AI_FEATURE_KEYS.has(featureKey)) return true;
      const cfg = (serverDb.aiFeatureConfigs || []).find(
        (c) => c.tenantId === tenantId && c.deletedAt === null
      );
      if (!cfg) return true;
      const flag = cfg.features?.[featureKey];
      return flag !== false;
    };
    var isServerAiFeatureEnabled = isServerAiFeatureEnabled2;
    app.get("/api/v1/health", (_req, res) => {
      const backup = getBackupStatusSummary();
      res.json({
        status: "ok",
        backend: isPgEnabled() ? "vercel-postgresql-store" : "express-transactional-store",
        storageMode: getStorageMode(),
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        lastBackupAt: backup.lastBackupAt,
        backupCount: backup.backupCount,
        connectedClients: sseClients.size
      });
    });
    app.get("/api/v1/sync/revision", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const backup = getBackupStatusSummary();
      res.json({
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        lastBackupAt: backup.lastBackupAt,
        backupCount: backup.backupCount,
        lastBackupChecksum: backup.lastBackupChecksum,
        backend: "express-transactional-store"
      });
    });
    app.get("/api/v1/sync/events", (req, res) => {
      const claims = requireAuth(req, res, true);
      if (!claims) return;
      const allowed = getAllowedTenantsForClaims(claims);
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
      const client = {
        id: crypto8.randomUUID(),
        res,
        userId: claims.sub,
        isSuperAdmin: claims.isSuperAdmin,
        allowedTenantIds: allowed ?? /* @__PURE__ */ new Set()
      };
      sseClients.add(client);
      res.write(
        `data: ${JSON.stringify({
          type: "connected",
          revision: serverMeta.revision,
          updatedAt: serverMeta.updatedAt,
          lastBackupAt: serverMeta.lastBackupAt ?? null,
          backupCount: serverMeta.backupCount ?? listBackupFiles().length,
          backend: "express-transactional-store"
        })}

`
      );
      if (IS_VERCEL) {
        res.end();
        sseClients.delete(client);
        return;
      }
      const keepAlive = setInterval(() => {
        try {
          res.write(": keepalive\n\n");
        } catch {
          clearInterval(keepAlive);
          sseClients.delete(client);
        }
      }, 2e4);
      req.on("close", () => {
        clearInterval(keepAlive);
        sseClients.delete(client);
      });
    });
    app.get("/api/v1/auth/founder-status", (_req, res) => {
      const founderEmail = getFounderEmail();
      const envSet = getFounderInitialPassword().length >= 8;
      const hasCred = isValidCredEntry(serverCreds[FOUNDER_USER_ID]);
      res.json({
        needsSetup: !envSet && !hasCred,
        founderEmail,
        storageMode: getStorageMode()
      });
    });
    app.post("/api/v1/auth/founder-setup", (req, res) => {
      const founderEmail = getFounderEmail();
      const envSet = getFounderInitialPassword().length >= 8;
      if (envSet || isValidCredEntry(serverCreds[FOUNDER_USER_ID])) {
        res.status(409).json({
          code: "ALREADY_CONFIGURED",
          message: "Founder account is already configured. Please sign in normally."
        });
        return;
      }
      const email = String(req.body?.email || "").trim().toLowerCase();
      const password = String(req.body?.password || "");
      if (email !== founderEmail) {
        res.status(403).json({
          code: "FORBIDDEN",
          message: "Only the authorized TAQVION founder email can complete initial setup."
        });
        return;
      }
      if (password.length < 10) {
        res.status(400).json({
          code: "WEAK_PASSWORD",
          message: "Founder password must be at least 10 characters."
        });
        return;
      }
      reconcileFounderAccount();
      const founder = serverDb.users.find((u) => u.id === FOUNDER_USER_ID);
      const mem = serverDb.memberships.find((m) => m.id === FOUNDER_MEMBERSHIP_ID && m.deletedAt === null);
      const role = serverDb.roles.find((r) => r.id === "role-platform-super" && r.deletedAt === null);
      if (!founder || !mem || !role) {
        res.status(500).json({ code: "FOUNDER_MISSING", message: "Founder account initialization failed." });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const { salt, hash } = hashPasswordScrypt(password);
      serverCreds[FOUNDER_USER_ID] = {
        userId: FOUNDER_USER_ID,
        email: founderEmail,
        salt,
        hash,
        source: "setup",
        updatedAt: ts
      };
      writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));
      founder.passwordResetRequired = false;
      founder.lastPasswordResetAt = ts;
      founder.updatedAt = ts;
      founder.version = (founder.version || 1) + 1;
      appendServerAudit(
        { userId: founder.id, userName: founder.fullName, actorRole: role.name, tenantId: "platform", hospitalId: "platform", branchId: "platform" },
        "update",
        "auth",
        founder.id,
        "Completed one-time private founder password setup"
      );
      persistServerState(void 0, null, true);
      const { token, exp } = signToken({
        sub: founder.id,
        email: founder.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        isSuperAdmin: true
      });
      res.status(201).json({
        accessToken: token,
        expiresAt: new Date(exp * 1e3).toISOString(),
        session: {
          userId: founder.id,
          userName: founder.fullName,
          userEmail: founder.email,
          tenantId: mem.tenantId,
          hospitalId: mem.hospitalId,
          branchId: mem.branchId,
          allowedBranchIds: [...mem.allowedBranchIds],
          activeRoleId: role.id,
          activeRoleCode: role.code,
          activeRoleName: role.name,
          availableRoleIds: [...mem.roleIds],
          permissions: [...role.permissions],
          isSuperAdmin: true,
          loginAt: ts,
          sessionToken: token,
          availableHospitals: [
            {
              membershipId: mem.id,
              tenantId: mem.tenantId,
              tenantName: "TAQVION Platform",
              hospitalId: mem.hospitalId,
              hospitalName: "Platform Console",
              branchId: mem.branchId,
              roleIds: [...mem.roleIds]
            }
          ],
          passwordResetRequired: false
        }
      });
    });
    app.post("/api/v1/auth/login", (req, res) => {
      const identifier = String(req.body?.email || req.body?.identifier || req.body?.username || "").trim().toLowerCase();
      const password = String(req.body?.password || "");
      const preferredTenantId = String(req.body?.tenantId || "").trim() || void 0;
      if (!identifier || !password) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: "Email/username and password are required." });
        return;
      }
      if (identifier === "superadmin@taqvion.ai") {
        res.status(401).json({ code: "INVALID_CREDENTIALS", message: "Invalid email or password." });
        return;
      }
      const founderEmail = getFounderEmail();
      const isFounderAttempt = identifier === founderEmail || identifier === FOUNDER_USERNAME;
      if (isFounderAttempt) {
        reconcileFounderAccount();
      }
      const candidates = serverDb.users.filter(
        (u) => u.deletedAt === null && (u.email.trim().toLowerCase() === identifier || (u.username ? u.username.trim().toLowerCase() === identifier : false))
      ).sort((a, b) => {
        if (a.id === FOUNDER_USER_ID) return -1;
        if (b.id === FOUNDER_USER_ID) return 1;
        const aChanged = serverCreds[a.id]?.source === "changed" ? 1 : 0;
        const bChanged = serverCreds[b.id]?.source === "changed" ? 1 : 0;
        if (aChanged !== bChanged) return bChanged - aChanged;
        return (Date.parse(b.updatedAt || "") || 0) - (Date.parse(a.updatedAt || "") || 0);
      });
      if (candidates.length === 0) {
        res.status(401).json({ code: "INVALID_CREDENTIALS", message: "Invalid email/username or password." });
        return;
      }
      const scannable = isFounderAttempt ? candidates.filter((u) => u.id === FOUNDER_USER_ID) : candidates;
      const matchedUsers = scannable.filter((u) => {
        const cred = serverCreds[u.id];
        return isValidCredEntry(cred) ? verifyPasswordScrypt(password, cred.salt, cred.hash) : false;
      });
      const user = matchedUsers.find((u) => u.isActive) ?? matchedUsers[0];
      if (!user) {
        res.status(401).json({ code: "INVALID_CREDENTIALS", message: "Invalid email/username or password." });
        return;
      }
      if (!user.isActive) {
        res.status(403).json({ code: "ACCOUNT_INACTIVE", message: "This user account is deactivated." });
        return;
      }
      const verifiedSuperAdmin = isFounderAccount(user);
      const allMemberships = serverDb.memberships.filter(
        (m) => m.userId === user.id && m.deletedAt === null
      );
      const usableMems = allMemberships.filter((m) => {
        if (!m.isActive || m.status === "inactive" || m.status === "revoked") return false;
        if (!Array.isArray(m.roleIds) || m.roleIds.length === 0) return false;
        if (verifiedSuperAdmin) return true;
        if (m.tenantId === "platform") return false;
        const tenant = serverDb.tenants.find((t) => t.id === m.tenantId && t.deletedAt === null);
        return Boolean(tenant && tenant.subscriptionStatus !== "suspended");
      });
      if (usableMems.length === 0) {
        if (allMemberships.length > 0 && allMemberships.every((m) => m.status === "revoked")) {
          res.status(403).json({
            code: "MEMBERSHIP_REVOKED",
            message: "Your hospital access has been revoked. Contact the hospital administrator."
          });
          return;
        }
        if (!verifiedSuperAdmin && allMemberships.some((m) => m.isActive && m.status !== "revoked")) {
          res.status(403).json({
            code: "TENANT_SUSPENDED",
            message: "Tenant subscription is suspended. Contact TAQVION Platform Admin."
          });
          return;
        }
        res.status(403).json({
          code: "NO_ACTIVE_MEMBERSHIP",
          message: "No active branch or role membership assigned to this user."
        });
        return;
      }
      const mem = (preferredTenantId ? usableMems.find((m) => m.tenantId === preferredTenantId) : void 0) ?? usableMems[0];
      const activeRole = serverDb.roles.find(
        (r) => r.id === mem.roleIds[0] && r.deletedAt === null
      );
      if (!activeRole) {
        res.status(403).json({ code: "ROLE_MISSING", message: "Assigned role definition is missing." });
        return;
      }
      if (activeRole.code === "super_admin" && !verifiedSuperAdmin) {
        res.status(403).json({ code: "FORBIDDEN", message: "Platform Super Admin access is restricted." });
        return;
      }
      const { token, exp } = signToken({
        sub: user.id,
        email: user.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        isSuperAdmin: verifiedSuperAdmin
      });
      appendServerAudit(
        { userId: user.id, userName: user.fullName, actorRole: activeRole.name, tenantId: mem.tenantId, hospitalId: mem.hospitalId, branchId: mem.branchId },
        "login",
        "session",
        user.id,
        `Authenticated sign-in for ${user.email}`
      );
      try {
        writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
      } catch (err) {
        console.warn("[taqvion] non-fatal audit disk write skipped on login:", err instanceof Error ? err.message : "unknown");
      }
      const availableHospitals = usableMems.map((m) => {
        const tenant = serverDb.tenants.find((t) => t.id === m.tenantId);
        const hospital = serverDb.hospitals.find((h) => h.id === m.hospitalId);
        return {
          membershipId: m.id,
          tenantId: m.tenantId,
          tenantName: m.tenantId === "platform" ? "TAQVION Platform" : tenant?.name ?? m.tenantId,
          hospitalId: m.hospitalId,
          hospitalName: m.hospitalId === "platform" ? "Platform Console" : hospital?.name ?? m.hospitalId,
          branchId: m.branchId,
          roleIds: [...m.roleIds]
        };
      });
      const session = {
        userId: user.id,
        userName: user.fullName,
        userEmail: user.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        branchId: mem.branchId,
        allowedBranchIds: [...mem.allowedBranchIds],
        activeRoleId: activeRole.id,
        activeRoleCode: activeRole.code,
        activeRoleName: activeRole.name,
        availableRoleIds: [...mem.roleIds],
        permissions: [...activeRole.permissions],
        isSuperAdmin: verifiedSuperAdmin,
        loginAt: (/* @__PURE__ */ new Date()).toISOString(),
        sessionToken: token,
        availableHospitals,
        passwordResetRequired: Boolean(user.passwordResetRequired)
      };
      res.json({
        accessToken: token,
        expiresAt: new Date(exp * 1e3).toISOString(),
        userId: user.id,
        tenantId: mem.tenantId,
        session
      });
    });
    const isAllowedHospitalDemoUser = (u) => {
      if (u.deletedAt !== null || !u.isActive || !u.isDemoAccount) return false;
      if (u.isSuperAdmin || isFounderAccount(u)) return false;
      const normEmail = u.email.trim().toLowerCase();
      if (normEmail === getFounderEmail() || normEmail === "superadmin@taqvion.ai") return false;
      if (u.tenantId === "platform") return false;
      const usableMems = (serverDb.memberships || []).filter(
        (m) => m.userId === u.id && m.deletedAt === null && m.isActive && m.status !== "revoked"
      );
      const roleIds = new Set(usableMems.flatMap((m) => m.roleIds || []));
      const roles = (serverDb.roles || []).filter((r) => roleIds.has(r.id) && r.deletedAt === null);
      if (roles.length === 0) return false;
      if (roles.every((r) => r.code === "patient_portal")) return false;
      return true;
    };
    const getUsableHospitalMemberships = (userId) => serverDb.memberships.filter((m) => {
      if (m.userId !== userId || m.deletedAt !== null) return false;
      if (!m.isActive || m.status === "inactive" || m.status === "revoked") return false;
      if (!Array.isArray(m.roleIds) || m.roleIds.length === 0) return false;
      if (m.tenantId === "platform") return false;
      const tenant = serverDb.tenants.find((t) => t.id === m.tenantId && t.deletedAt === null);
      return Boolean(tenant && tenant.subscriptionStatus !== "suspended");
    });
    app.get("/api/v1/auth/demo-accounts", (_req, res) => {
      const accounts = serverDb.users.filter((u) => isAllowedHospitalDemoUser(u)).map((u) => {
        const usableMems = getUsableHospitalMemberships(u.id);
        const mem = usableMems[0];
        if (!mem) return null;
        const roles = mem.roleIds.map((rid) => serverDb.roles.find((r) => r.id === rid && r.deletedAt === null)).filter((r) => Boolean(r));
        if (roles.some((r) => r.code === "super_admin")) return null;
        const tenant = serverDb.tenants.find((t) => t.id === mem.tenantId);
        return {
          userId: u.id,
          fullName: u.fullName,
          email: u.email,
          roleLabel: roles.map((r) => r.name).join(" / ") || u.designation,
          tenantName: tenant?.name ?? mem.tenantId
        };
      }).filter((x) => Boolean(x));
      res.json({
        accounts,
        founderLocked: true,
        founderEmail: getFounderEmail()
      });
    });
    app.post("/api/v1/auth/demo-login", (req, res) => {
      const email = String(req.body?.email || "").trim().toLowerCase();
      if (!email) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: "Demo account email is required." });
        return;
      }
      if (email === getFounderEmail() || email === "superadmin@taqvion.ai") {
        res.status(403).json({
          code: "FOUNDER_LOCKED",
          message: "Platform Super Admin is locked. Sign in with your founder email and password."
        });
        return;
      }
      const user = serverDb.users.find(
        (u) => u.deletedAt === null && u.email.trim().toLowerCase() === email
      );
      if (!user || !isAllowedHospitalDemoUser(user)) {
        res.status(403).json({
          code: "DEMO_ACCESS_DENIED",
          message: "This account is not available for demo sign-in. Please use email and password."
        });
        return;
      }
      const usableMems = getUsableHospitalMemberships(user.id);
      if (usableMems.length === 0) {
        res.status(403).json({
          code: "NO_ACTIVE_MEMBERSHIP",
          message: "No active hospital membership found for this demo account."
        });
        return;
      }
      const mem = usableMems[0];
      const activeRole = serverDb.roles.find(
        (r) => r.id === mem.roleIds[0] && r.deletedAt === null
      );
      if (!activeRole || activeRole.code === "super_admin") {
        res.status(403).json({
          code: "FORBIDDEN",
          message: "Demo sign-in is restricted to hospital roles only."
        });
        return;
      }
      const { token, exp } = signToken({
        sub: user.id,
        email: user.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        isSuperAdmin: false
      });
      appendServerAudit(
        {
          userId: user.id,
          userName: user.fullName,
          actorRole: activeRole.name,
          tenantId: mem.tenantId,
          hospitalId: mem.hospitalId,
          branchId: mem.branchId
        },
        "login",
        "session",
        user.id,
        `Demo panel sign-in for ${user.email}`
      );
      writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
      const availableHospitals = usableMems.map((m) => {
        const tenant = serverDb.tenants.find((t) => t.id === m.tenantId);
        const hospital = serverDb.hospitals.find((h) => h.id === m.hospitalId);
        return {
          membershipId: m.id,
          tenantId: m.tenantId,
          tenantName: tenant?.name ?? m.tenantId,
          hospitalId: m.hospitalId,
          hospitalName: hospital?.name ?? m.hospitalId,
          branchId: m.branchId,
          roleIds: [...m.roleIds]
        };
      });
      const session = {
        userId: user.id,
        userName: user.fullName,
        userEmail: user.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        branchId: mem.branchId,
        allowedBranchIds: [...mem.allowedBranchIds],
        activeRoleId: activeRole.id,
        activeRoleCode: activeRole.code,
        activeRoleName: activeRole.name,
        availableRoleIds: [...mem.roleIds],
        permissions: [...activeRole.permissions],
        isSuperAdmin: false,
        loginAt: (/* @__PURE__ */ new Date()).toISOString(),
        sessionToken: token,
        availableHospitals,
        passwordResetRequired: false
      };
      res.json({
        accessToken: token,
        expiresAt: new Date(exp * 1e3).toISOString(),
        userId: user.id,
        tenantId: mem.tenantId,
        session
      });
    });
    app.post("/api/v1/auth/change-password", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const currentPassword = String(req.body?.currentPassword || "");
      const newPassword = String(req.body?.newPassword || "");
      if (newPassword.length < 8) {
        res.status(400).json({ code: "WEAK_PASSWORD", message: "New password must be at least 8 characters." });
        return;
      }
      const user = serverDb.users.find((u) => u.id === claims.sub && u.deletedAt === null);
      const cred = serverCreds[claims.sub];
      if (!user || !cred) {
        res.status(404).json({ code: "NOT_FOUND", message: "Account not found." });
        return;
      }
      if (!user.passwordResetRequired) {
        if (!currentPassword || !verifyPasswordScrypt(currentPassword, cred.salt, cred.hash)) {
          res.status(401).json({ code: "INVALID_PASSWORD", message: "Current password is incorrect." });
          return;
        }
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const { salt, hash } = hashPasswordScrypt(newPassword);
      serverCreds[user.id] = {
        userId: user.id,
        email: user.email.trim().toLowerCase(),
        salt,
        hash,
        source: "changed",
        updatedAt: ts
      };
      writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));
      user.passwordDemo = "__SERVER_MANAGED__";
      user.passwordResetRequired = false;
      user.lastPasswordResetAt = ts;
      user.updatedAt = ts;
      user.version = (user.version || 1) + 1;
      appendServerAudit(
        { userId: user.id, userName: user.fullName, actorRole: claims.isSuperAdmin ? "Platform Super Admin" : "User", tenantId: claims.tenantId, hospitalId: claims.hospitalId },
        "update",
        "auth",
        user.id,
        "User changed account password"
      );
      persistServerState(void 0, claims.isSuperAdmin ? null : /* @__PURE__ */ new Set([claims.tenantId]), true);
      res.json({ ok: true, changedAt: ts });
    });
    app.post("/api/v1/auth/admin-reset-password", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Administrator privilege required." });
        return;
      }
      const targetUserId = String(req.body?.userId || "").trim();
      const targetEmail = String(req.body?.email || "").trim().toLowerCase();
      const newPassword = String(req.body?.newPassword || "");
      const requireChangeOnNextLogin = req.body?.requireChangeOnNextLogin !== false;
      if (!targetUserId && !targetEmail || newPassword.length < 8) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: "Target user and password (min 8 chars) required." });
        return;
      }
      let target = targetUserId ? serverDb.users.find((u) => u.id === targetUserId && u.deletedAt === null) : void 0;
      if (!target && targetEmail) {
        target = serverDb.users.find(
          (u) => u.deletedAt === null && u.id !== FOUNDER_USER_ID && !u.isSuperAdmin && u.email.trim().toLowerCase() === targetEmail
        ) ?? serverDb.users.find(
          (u) => u.deletedAt === null && u.email.trim().toLowerCase() === targetEmail
        );
      }
      if (!target) {
        const refLabel = targetEmail || targetUserId;
        res.status(404).json({
          code: "NOT_FOUND",
          message: `User "${refLabel}" was not found on the server.`
        });
        return;
      }
      if (target.id === FOUNDER_USER_ID && !claims.isSuperAdmin) {
        res.status(403).json({ code: "FORBIDDEN", message: "Cannot reset Platform Super Admin password." });
        return;
      }
      if (!claims.isSuperAdmin) {
        if (target.isSuperAdmin || target.id === FOUNDER_USER_ID) {
          res.status(403).json({ code: "FORBIDDEN", message: "Cannot reset Platform Super Admin password." });
          return;
        }
        const allowed = getAllowedTenantsForClaims(claims) || /* @__PURE__ */ new Set();
        const sameTenant = serverDb.memberships.some(
          (m) => m.userId === target.id && allowed.has(m.tenantId) && m.deletedAt === null
        );
        if (!sameTenant && !allowed.has(target.tenantId)) {
          res.status(403).json({ code: "FORBIDDEN", message: "Cross-tenant password reset blocked." });
          return;
        }
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const { salt, hash } = hashPasswordScrypt(newPassword);
      serverCreds[target.id] = {
        userId: target.id,
        email: target.email.trim().toLowerCase(),
        salt,
        hash,
        source: "changed",
        updatedAt: ts
      };
      writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));
      target.passwordDemo = "__SERVER_MANAGED__";
      target.passwordResetRequired = requireChangeOnNextLogin;
      target.lastPasswordResetAt = ts;
      target.updatedAt = ts;
      target.version = (target.version || 1) + 1;
      appendServerAudit(
        { userId: claims.sub, userName: claims.email, actorRole: claims.isSuperAdmin ? "Platform Super Admin" : "Hospital Admin", tenantId: claims.tenantId, hospitalId: claims.hospitalId },
        "update",
        "users",
        target.id,
        `Reset password for ${target.email}`
      );
      persistServerState(void 0, claims.isSuperAdmin ? null : /* @__PURE__ */ new Set([claims.tenantId]), true);
      res.json({ ok: true, userId: target.id, resetAt: ts });
    });
    app.post("/api/v1/auth/logout", (req, res) => {
      const auth = String(req.headers.authorization || "");
      if (auth.startsWith("Bearer ")) {
        const claims = verifyToken(auth.slice(7).trim());
        if (claims && typeof claims.jti === "string") {
          revokedTokenJtis.add(claims.jti);
        }
      }
      res.json({ ok: true });
    });
    const getClientIpKey = (req) => {
      const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
      const ip = forwarded || req.ip || req.socket?.remoteAddress || "unknown";
      return hashIdentifier(`ip:${ip}`, getOtpHashSecret());
    };
    const findEligiblePatientsByMobile = (mobile10) => (serverDb.patients || []).filter(
      (p) => p.deletedAt === null && !p.mergedIntoPatientId && normalizeIndianMobile(p.mobile).mobile10 === mobile10
    );
    const portalLookupRateBuckets = /* @__PURE__ */ new Map();
    const PORTAL_LOOKUP_WINDOW_MS = 6e4;
    const PORTAL_LOOKUP_IP_MAX = Number(process.env.PATIENT_PORTAL_LOOKUP_IP_MAX) || 30;
    const PORTAL_LOOKUP_MOBILE_MAX = Number(process.env.PATIENT_PORTAL_LOOKUP_MOBILE_MAX) || 15;
    const checkPortalLookupRateLimit = (key, maxRequests, nowMs) => {
      const cutoff = nowMs - PORTAL_LOOKUP_WINDOW_MS;
      const prev = portalLookupRateBuckets.get(key) || [];
      const recent = prev.filter((ts) => ts > cutoff);
      if (recent.length >= maxRequests) {
        portalLookupRateBuckets.set(key, recent);
        return false;
      }
      recent.push(nowMs);
      portalLookupRateBuckets.set(key, recent);
      if (portalLookupRateBuckets.size > 5e3) {
        for (const [k, vals] of portalLookupRateBuckets.entries()) {
          const filtered = vals.filter((ts) => ts > cutoff);
          if (filtered.length === 0) portalLookupRateBuckets.delete(k);
          else portalLookupRateBuckets.set(k, filtered);
        }
      }
      return true;
    };
    const normalizePortalCountryCode = (raw) => {
      const digits = String(raw ?? "+91").replace(/\D+/g, "");
      if (!digits) return "91";
      return digits.slice(0, 4);
    };
    const normalizePortalMobileExact = (countryCodeRaw, mobileRaw) => {
      const countryCode = normalizePortalCountryCode(countryCodeRaw);
      const rawStr = String(mobileRaw ?? "").trim();
      const digits = rawStr.replace(/\D+/g, "");
      if (!rawStr || !digits || /[a-zA-Z]/.test(rawStr)) {
        return { valid: false, countryCode, nationalDigits: "", e164: "", message: "Please enter a valid mobile number." };
      }
      if (countryCode === "91") {
        let mobile10 = digits;
        if (digits.length === 12 && digits.startsWith("91")) {
          mobile10 = digits.slice(2);
        } else if (digits.length === 11 && digits.startsWith("0")) {
          mobile10 = digits.slice(1);
        }
        if (!/^[6-9]\d{9}$/.test(mobile10)) {
          return {
            valid: false,
            countryCode,
            nationalDigits: "",
            e164: "",
            message: "Please enter a valid 10-digit Indian mobile number."
          };
        }
        return { valid: true, countryCode, nationalDigits: mobile10, e164: `91${mobile10}` };
      }
      let national = digits;
      if (digits.startsWith(countryCode) && digits.length - countryCode.length >= 6) {
        national = digits.slice(countryCode.length);
      }
      const e164 = `${countryCode}${national}`;
      if (national.length < 6 || national.length > 14 || e164.length < 7 || e164.length > 15) {
        return {
          valid: false,
          countryCode,
          nationalDigits: "",
          e164: "",
          message: "Please enter a valid mobile number."
        };
      }
      return { valid: true, countryCode, nationalDigits: national, e164 };
    };
    const isPatientRecordActiveAndRegistered = (p) => {
      if (p.deletedAt !== null) return false;
      if (p.mergedIntoPatientId) return false;
      if (String(p.id || "").startsWith("pat-gst-")) return false;
      const createdBy = String(p.createdBy || "").trim().toLowerCase();
      if (createdBy === "public-guest" || createdBy === "anonymous" || createdBy === "guest") return false;
      const dyn = p;
      if (dyn.isActive === false) return false;
      if (dyn.isBlocked === true) return false;
      const status = typeof dyn.status === "string" ? dyn.status.trim().toLowerCase() : "";
      if (status && ["inactive", "blocked", "suspended", "deleted", "archived", "merged", "disabled"].includes(status)) {
        return false;
      }
      return true;
    };
    const lookupEligibleRegisteredPatientsByMobile = (params) => {
      const hosp = (serverDb.hospitals || []).find((h) => h.id === params.hospitalId && h.deletedAt === null);
      if (!hosp) return { hospital: null, matches: [] };
      const matches = (serverDb.patients || []).filter((p) => {
        if (p.tenantId !== hosp.tenantId || p.hospitalId !== hosp.id) return false;
        if (!isPatientRecordActiveAndRegistered(p)) return false;
        const rawMobile = String(p.mobile || "");
        const pDigits = rawMobile.replace(/\D+/g, "");
        if (!pDigits) return false;
        if (params.countryCode === "91") {
          const pNorm = normalizeIndianMobile(rawMobile);
          return pNorm.valid && pNorm.mobile10 === params.nationalDigits;
        }
        return pDigits === params.e164;
      });
      return { hospital: hosp, matches };
    };
    app.post("/api/v1/auth/patient/portal-access", (req, res) => {
      const nowMs = Date.now();
      const ipKey = `portal-ip:${getClientIpKey(req)}`;
      if (!checkPortalLookupRateLimit(ipKey, PORTAL_LOOKUP_IP_MAX, nowMs)) {
        res.status(429).json({
          eligible: false,
          code: "TOO_MANY_ATTEMPTS",
          message: "Too many attempts. Please wait a minute and try again."
        });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || "").trim();
      if (!hospitalId) {
        res.status(400).json({
          eligible: false,
          code: "HOSPITAL_REQUIRED",
          message: "Please select a hospital to continue."
        });
        return;
      }
      const normalized = normalizePortalMobileExact(req.body?.countryCode ?? "+91", req.body?.mobile);
      if (!normalized.valid) {
        res.status(400).json({
          eligible: false,
          code: "INVALID_MOBILE",
          message: normalized.message || "Please enter a valid mobile number."
        });
        return;
      }
      const mobileKey = `portal-mob:${hashIdentifier(`${hospitalId}:${normalized.e164}`, getOtpHashSecret())}`;
      if (!checkPortalLookupRateLimit(mobileKey, PORTAL_LOOKUP_MOBILE_MAX, nowMs)) {
        res.status(429).json({
          eligible: false,
          code: "TOO_MANY_ATTEMPTS",
          message: "Too many attempts for this number. Please wait a minute and try again."
        });
        return;
      }
      const { hospital, matches } = lookupEligibleRegisteredPatientsByMobile({
        hospitalId,
        countryCode: normalized.countryCode,
        nationalDigits: normalized.nationalDigits,
        e164: normalized.e164
      });
      const maskedMobile = `+${normalized.countryCode} ****${normalized.nationalDigits.slice(-4)}`;
      if (!hospital || matches.length === 0) {
        if (hospital) {
          appendServerAudit(
            {
              userId: "patient-portal-lookup",
              userName: "Patient Portal Check",
              actorRole: "Public",
              tenantId: hospital.tenantId,
              hospitalId: hospital.id
            },
            "access_denied",
            "patient_portal_access",
            "denied",
            `Denied Patient Portal entry for unregistered/ineligible number ${maskedMobile}`
          );
        }
        res.status(403).json({
          eligible: false,
          code: "PATIENT_NOT_REGISTERED",
          message: "Patient not registered with this hospital. Please contact hospital reception."
        });
        return;
      }
      appendServerAudit(
        {
          userId: "patient-portal-lookup",
          userName: "Patient Portal Check",
          actorRole: "Public",
          tenantId: hospital.tenantId,
          hospitalId: hospital.id
        },
        "login",
        "patient_portal_access",
        "limited_granted",
        `Granted limited non-sensitive Patient Portal view for registered mobile ${maskedMobile}`
      );
      res.json({
        eligible: true,
        accessLevel: "limited",
        verifiedIdentity: false,
        mobileVerified: false,
        message: "Registered patient record found. Limited Patient Portal access granted.",
        hospital: {
          id: hospital.id,
          name: hospital.name,
          phone: hospital.phone || "",
          email: hospital.email || "",
          website: hospital.website || "",
          addressLine1: hospital.address?.line1 || "",
          city: hospital.address?.city || "",
          state: hospital.address?.state || "",
          pinCode: hospital.address?.pinCode || "",
          logoDataUrl: hospital.letterhead?.logoDataUrl && (hospital.letterhead.logoDataUrl.startsWith("data:image/") || hospital.letterhead.logoDataUrl.startsWith("https://")) ? hospital.letterhead.logoDataUrl : ""
        },
        guidance: {
          appointmentAssistance: "Please contact hospital reception to book, reschedule, or confirm your appointment.",
          teleconsultationAccess: "To join an online video consultation, open the private appointment link sent by the hospital on WhatsApp.",
          medicalRecordsNotice: "Private medical records, prescriptions, UHID, and lab reports are protected and are not shown from a mobile number check alone."
        },
        services: [
          "OPD Consultation",
          "Online Video Consultation (Google Meet)",
          "Diagnostic Laboratory & Radiology",
          "Pharmacy Services",
          "Reception & Appointment Assistance"
        ],
        announcements: [
          {
            id: "ann-portal-limited",
            title: "Welcome to the Patient Portal",
            body: "For your privacy, medical records, prescriptions, lab reports, and UHID are protected and require hospital-verified access or your private appointment consultation link."
          },
          {
            id: "ann-portal-video",
            title: "Online Video Consultations",
            body: "Use the secure consultation link shared by hospital reception on WhatsApp to enter your doctor waiting room."
          }
        ]
      });
    });
    const buildPatientPortalSessionPayload = (patient, kind = "patient_otp") => {
      const portalRole = (serverDb.roles || []).find(
        (r) => r.tenantId === patient.tenantId && r.code === "patient_portal" && r.deletedAt === null
      );
      if (!portalRole) {
        return null;
      }
      const patMobile10 = normalizeIndianMobile(patient.mobile).mobile10;
      const linkedUser = (serverDb.users || []).find(
        (u) => u.tenantId === patient.tenantId && u.deletedAt === null && u.isActive && !u.isSuperAdmin && normalizeIndianMobile(u.mobile).mobile10 === patMobile10
      );
      const userEmail = linkedUser?.email ?? patient.email ?? `${patient.uhid}@portal.taqvion.in`;
      const subjectId = patient.id;
      const { token, exp } = signToken({
        kind,
        sub: subjectId,
        patientId: patient.id,
        email: userEmail,
        tenantId: patient.tenantId,
        hospitalId: patient.hospitalId,
        isSuperAdmin: false
      });
      const tenant = (serverDb.tenants || []).find((t) => t.id === patient.tenantId);
      const hospital = (serverDb.hospitals || []).find((h) => h.id === patient.hospitalId);
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const session = {
        userId: subjectId,
        userName: `${patient.fullName} (Portal)`,
        userEmail,
        tenantId: patient.tenantId,
        hospitalId: patient.hospitalId,
        branchId: patient.branchId,
        allowedBranchIds: [patient.branchId],
        activeRoleId: portalRole.id,
        activeRoleCode: portalRole.code,
        activeRoleName: portalRole.name,
        availableRoleIds: [portalRole.id],
        permissions: [...portalRole.permissions],
        isSuperAdmin: false,
        loginAt: ts,
        sessionToken: token,
        availableHospitals: [
          {
            membershipId: `portal-${patient.id}`,
            tenantId: patient.tenantId,
            tenantName: tenant?.name ?? patient.tenantId,
            hospitalId: patient.hospitalId,
            hospitalName: hospital?.name ?? patient.hospitalId,
            branchId: patient.branchId,
            roleIds: [portalRole.id]
          }
        ],
        passwordResetRequired: false
      };
      return { token, exp, session };
    };
    app.post("/api/v1/auth/patient/portal-login", (req, res) => {
      const nowMs = Date.now();
      const ipKey = `portal-login-ip:${getClientIpKey(req)}`;
      if (!checkPortalLookupRateLimit(ipKey, PORTAL_LOOKUP_IP_MAX, nowMs)) {
        res.status(429).json({
          ok: false,
          code: "TOO_MANY_ATTEMPTS",
          message: "Too many sign-in attempts. Please wait a minute and try again."
        });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || "").trim();
      if (!hospitalId) {
        res.status(400).json({
          ok: false,
          code: "HOSPITAL_REQUIRED",
          message: "Please select your hospital to continue."
        });
        return;
      }
      const normalized = normalizePortalMobileExact(req.body?.countryCode ?? "+91", req.body?.mobile);
      if (!normalized.valid) {
        res.status(400).json({
          ok: false,
          code: "INVALID_MOBILE",
          message: normalized.message || "Please enter a valid mobile number."
        });
        return;
      }
      const mobileKey = `portal-login-mob:${hashIdentifier(`${hospitalId}:${normalized.e164}`, getOtpHashSecret())}`;
      if (!checkPortalLookupRateLimit(mobileKey, PORTAL_LOOKUP_MOBILE_MAX, nowMs)) {
        res.status(429).json({
          ok: false,
          code: "TOO_MANY_ATTEMPTS",
          message: "Too many attempts for this mobile number. Please wait a minute and try again."
        });
        return;
      }
      const rawUhid = String(req.body?.uhid || "").trim();
      const rawDob = String(req.body?.dob || "").trim();
      if (!rawUhid && !rawDob) {
        res.status(400).json({
          ok: false,
          code: "VERIFICATION_REQUIRED",
          message: "Please enter your hospital UHID or Date of Birth along with your registered mobile number."
        });
        return;
      }
      const { hospital, matches } = lookupEligibleRegisteredPatientsByMobile({
        hospitalId,
        countryCode: normalized.countryCode,
        nationalDigits: normalized.nationalDigits,
        e164: normalized.e164
      });
      const maskedMobile = `+${normalized.countryCode} ****${normalized.nationalDigits.slice(-4)}`;
      if (!hospital || matches.length === 0) {
        if (hospital) {
          appendServerAudit(
            {
              userId: "patient-portal-login",
              userName: "Patient Portal Sign-In",
              actorRole: "Public",
              tenantId: hospital.tenantId,
              hospitalId: hospital.id
            },
            "access_denied",
            "patient_portal_login",
            "denied",
            `Denied Patient Portal sign-in for unregistered/ineligible number ${maskedMobile}`
          );
        }
        res.status(403).json({
          ok: false,
          code: "PATIENT_NOT_REGISTERED",
          message: "Patient not registered with this hospital. Please contact hospital reception."
        });
        return;
      }
      const normalizeUhid = (v) => v.replace(/\s+/g, "").toUpperCase();
      const normalizeDob = (v) => {
        const trimmed = v.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
        return "";
      };
      const safeEqual = (a, b) => {
        if (!a || !b) return false;
        const ba = Buffer.from(a, "utf8");
        const bb = Buffer.from(b, "utf8");
        if (ba.length !== bb.length) return false;
        return crypto8.timingSafeEqual(ba, bb);
      };
      const uhidNorm = rawUhid ? normalizeUhid(rawUhid) : "";
      const dobNorm = rawDob ? normalizeDob(rawDob) : "";
      if (rawDob && !dobNorm && !uhidNorm) {
        res.status(400).json({
          ok: false,
          code: "INVALID_DOB",
          message: "Please enter a valid Date of Birth (YYYY-MM-DD)."
        });
        return;
      }
      const verifiedMatches = matches.filter((p) => {
        if (uhidNorm && safeEqual(normalizeUhid(String(p.uhid || "")), uhidNorm)) return true;
        if (!uhidNorm && dobNorm && safeEqual(normalizeDob(String(p.dob || "")), dobNorm)) return true;
        return false;
      });
      if (verifiedMatches.length === 0) {
        appendServerAudit(
          {
            userId: "patient-portal-login",
            userName: "Patient Portal Sign-In",
            actorRole: "Public",
            tenantId: hospital.tenantId,
            hospitalId: hospital.id
          },
          "access_denied",
          "patient_portal_login",
          "verification_failed",
          `Rejected Patient Portal sign-in verification mismatch for ${maskedMobile}`
        );
        res.status(401).json({
          ok: false,
          code: "VERIFICATION_FAILED",
          message: "Verification details did not match a registered patient record. Please check your UHID or Date of Birth, or contact hospital reception."
        });
        return;
      }
      if (verifiedMatches.length > 1) {
        res.status(409).json({
          ok: false,
          code: "UHID_REQUIRED",
          message: "Multiple family profiles share this mobile number and date of birth. Please enter your specific hospital UHID to sign in."
        });
        return;
      }
      const matchedPatient = verifiedMatches[0];
      const built = buildPatientPortalSessionPayload(matchedPatient, "patient_portal");
      if (!built) {
        res.status(503).json({
          ok: false,
          code: "PORTAL_ROLE_MISSING",
          message: "Patient Portal is not configured for this hospital yet. Please contact hospital reception."
        });
        return;
      }
      appendServerAudit(
        {
          userId: matchedPatient.id,
          userName: matchedPatient.fullName,
          actorRole: "Patient",
          tenantId: matchedPatient.tenantId,
          hospitalId: matchedPatient.hospitalId,
          branchId: matchedPatient.branchId
        },
        "login",
        "patient_portal_login",
        matchedPatient.id,
        `Verified non-OTP Patient Portal sign-in for ${matchedPatient.uhid} (${maskedMobile})`
      );
      res.json({
        ok: true,
        accessToken: built.token,
        expiresAt: built.exp,
        message: "Welcome to your Patient & Family Health Portal.",
        session: built.session
      });
    });
    const handlePatientSendOrResendOtp = async (req, res, isResend) => {
      const secret = getOtpHashSecret();
      const ipKey = getClientIpKey(req);
      const norm = normalizeIndianMobile(req.body?.mobile);
      if (!norm.valid) {
        safeOtpLog("warn", "otp_validation_failed", { reason: "invalid_indian_mobile" });
        res.status(400).json({
          code: "INVALID_MOBILE",
          message: WHATSAPP_OTP_MESSAGES.invalidMobile
        });
        return;
      }
      const matchedPatients = findEligiblePatientsByMobile(norm.mobile10);
      const primaryHospitalId = matchedPatients[0]?.hospitalId || "";
      const hospWa = primaryHospitalId ? serverIntegrations[primaryHospitalId]?.whatsapp : void 0;
      const cfg = loadWhatsAppOtpConfig(hospWa);
      const waProvider = createWhatsAppOtpProvider(cfg, hospWa);
      if (!waProvider || !waProvider.isConfigured()) {
        safeOtpLog("error", "otp_provider_unconfigured", { provider: cfg.providerName });
        res.status(503).json({
          code: "WHATSAPP_UNAVAILABLE",
          message: WHATSAPP_OTP_MESSAGES.unavailable
        });
        return;
      }
      const nowMs = Date.now();
      pruneOtpState(serverOtpState, nowMs);
      const mobileKey = hashIdentifier(`mob:${norm.mobileE164}`, secret);
      const mobileLast4 = norm.mobile10.slice(-4);
      const existingBucket = serverOtpState.mobileLimits[mobileKey];
      if (existingBucket?.lockedUntil && existingBucket.lockedUntil > nowMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((existingBucket.lockedUntil - nowMs) / 1e3));
        safeOtpLog("warn", "otp_rate_limited", { mobileLast4, reason: "locked" });
        res.status(429).json({
          code: "TOO_MANY_ATTEMPTS",
          message: WHATSAPP_OTP_MESSAGES.tooManyAttempts,
          retryAfterSeconds
        });
        return;
      }
      const latestForMobile = serverOtpState.challenges.find(
        (c) => c.mobileHash === mobileKey && c.status !== "provider_failed"
      );
      if (latestForMobile) {
        const elapsedSec = Math.floor((nowMs - (Date.parse(latestForMobile.lastSentAt) || 0)) / 1e3);
        if (elapsedSec < cfg.resendCooldownSeconds) {
          const retryAfterSeconds = cfg.resendCooldownSeconds - elapsedSec;
          safeOtpLog("warn", "otp_resend_cooldown", { mobileLast4, reason: "cooldown_active" });
          res.status(429).json({
            code: "RESEND_COOLDOWN",
            message: `Please wait ${retryAfterSeconds} seconds before requesting a new OTP.`,
            retryAfterSeconds
          });
          return;
        }
      }
      const ipCheck = checkAndRecordRateLimit(
        serverOtpState.ipLimits,
        ipKey,
        cfg.perIpWindowSeconds,
        cfg.perIpWindowMax,
        nowMs
      );
      if (!ipCheck.allowed) {
        persistOtpState();
        safeOtpLog("warn", "otp_rate_limited", { reason: "ip_limit" });
        res.status(429).json({
          code: "RATE_LIMITED",
          message: WHATSAPP_OTP_MESSAGES.tooManyAttempts,
          retryAfterSeconds: ipCheck.retryAfterSeconds
        });
        return;
      }
      const mobCheck = checkAndRecordRateLimit(
        serverOtpState.mobileLimits,
        mobileKey,
        cfg.perMobileWindowSeconds,
        cfg.perMobileWindowMax,
        nowMs
      );
      if (!mobCheck.allowed) {
        persistOtpState();
        safeOtpLog("warn", "otp_rate_limited", { mobileLast4, reason: "mobile_limit" });
        res.status(429).json({
          code: "RATE_LIMITED",
          message: WHATSAPP_OTP_MESSAGES.tooManyAttempts,
          retryAfterSeconds: mobCheck.retryAfterSeconds
        });
        return;
      }
      if (serverOtpState.dailyCounter.count >= cfg.dailyLimit) {
        persistOtpState();
        safeOtpLog("error", "otp_daily_limit_reached", { dailyCount: serverOtpState.dailyCounter.count });
        res.status(429).json({
          code: "DAILY_LIMIT_EXCEEDED",
          message: WHATSAPP_OTP_MESSAGES.unavailable
        });
        return;
      }
      for (const ch of serverOtpState.challenges) {
        if (ch.mobileHash === mobileKey && ch.status === "pending") {
          ch.status = "invalidated";
        }
      }
      const challengeId = `potp-${crypto8.randomUUID()}`;
      const ts = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + cfg.expirySeconds * 1e3).toISOString();
      if (matchedPatients.length === 0) {
        const decoyChallenge = {
          id: challengeId,
          mobileHash: mobileKey,
          mobileLast4,
          mobileE164: norm.mobileE164,
          provider: "none",
          providerMode: "server_generated",
          deliveryStatus: "pending_provider",
          tenantId: "",
          hospitalId: "",
          patientIds: [],
          isDecoy: true,
          status: "pending",
          attempts: 0,
          maxAttempts: cfg.maxAttempts,
          resendCount: isResend ? (latestForMobile?.resendCount ?? 0) + 1 : 0,
          createdAt: ts,
          lastSentAt: ts,
          expiresAt
        };
        serverOtpState.challenges.unshift(decoyChallenge);
        persistOtpState();
        safeOtpLog("info", "otp_request_received", {
          challengeId,
          mobileLast4,
          isDecoy: true,
          matchedCount: 0,
          provider: waProvider.name
        });
        res.json({
          ok: true,
          challengeId,
          channel: "whatsapp",
          message: WHATSAPP_OTP_MESSAGES.sent,
          expiresInSeconds: cfg.expirySeconds,
          resendCooldownSeconds: cfg.resendCooldownSeconds,
          deliveryStatus: "accepted_by_provider"
        });
        return;
      }
      const otpCode = generateSecureOtp();
      const otpHash = hashOtpValue(challengeId, norm.mobileE164, otpCode, secret);
      const sendResult = await waProvider.sendOtp({
        mobileE164: norm.mobileE164,
        mobileDigits: norm.mobileE164.replace(/\D/g, ""),
        otpCode,
        expirySeconds: cfg.expirySeconds
      });
      const primary = matchedPatients[0];
      const mappedStatus = mapWhatsAppDeliveryToOtpStatus(sendResult.deliveryStatus) ?? "pending_provider";
      const record = {
        id: challengeId,
        mobileHash: mobileKey,
        mobileLast4,
        mobileE164: norm.mobileE164,
        otpHash,
        provider: waProvider.name === "mock" ? "mock" : "none",
        providerMode: "server_generated",
        providerRequestId: sendResult.providerRequestId,
        deliveryStatus: sendResult.accepted ? mappedStatus : "failed",
        tenantId: primary.tenantId,
        hospitalId: primary.hospitalId,
        patientIds: matchedPatients.map((p) => p.id),
        isDecoy: false,
        status: sendResult.accepted ? "pending" : "provider_failed",
        attempts: 0,
        maxAttempts: cfg.maxAttempts,
        resendCount: isResend ? (latestForMobile?.resendCount ?? 0) + 1 : 0,
        createdAt: ts,
        lastSentAt: ts,
        expiresAt
      };
      serverOtpState.challenges.unshift(record);
      if (!sendResult.accepted) {
        persistOtpState();
        safeOtpLog("error", sendResult.errorCode === "PROVIDER_TIMEOUT" ? "otp_provider_timeout" : "otp_provider_rejected", {
          challengeId,
          mobileLast4,
          provider: waProvider.name,
          errorCode: sendResult.errorCode,
          deliveryStatus: sendResult.deliveryStatus
        });
        res.status(503).json({
          code: "WHATSAPP_DELIVERY_FAILED",
          message: WHATSAPP_OTP_MESSAGES.unavailable
        });
        return;
      }
      serverOtpState.dailyCounter.count += 1;
      persistOtpState();
      safeOtpLog("info", "otp_provider_accepted", {
        challengeId,
        mobileLast4,
        provider: waProvider.name,
        tenantId: primary.tenantId,
        hospitalId: primary.hospitalId,
        matchedCount: matchedPatients.length,
        expirySeconds: cfg.expirySeconds,
        deliveryStatus: sendResult.deliveryStatus
      });
      res.json({
        ok: true,
        challengeId,
        channel: "whatsapp",
        message: WHATSAPP_OTP_MESSAGES.sent,
        expiresInSeconds: cfg.expirySeconds,
        resendCooldownSeconds: cfg.resendCooldownSeconds,
        deliveryStatus: sendResult.deliveryStatus
      });
    };
    app.post("/api/v1/auth/patient/send-otp", async (req, res) => {
      await handlePatientSendOrResendOtp(req, res, false);
    });
    app.post("/api/v1/auth/patient/resend-otp", async (req, res) => {
      await handlePatientSendOrResendOtp(req, res, true);
    });
    app.post("/api/v1/auth/patient/verify-otp", async (req, res) => {
      const secret = getOtpHashSecret();
      const nowMs = Date.now();
      pruneOtpState(serverOtpState, nowMs);
      const selectionToken = typeof req.body?.selectionToken === "string" ? req.body.selectionToken.trim() : "";
      const selectedPatientId = typeof req.body?.patientId === "string" ? req.body.patientId.trim() : "";
      if (selectionToken && selectedPatientId) {
        const selClaims = verifyToken(selectionToken);
        if (!selClaims || selClaims.kind !== "patient_select" || typeof selClaims.jti !== "string" || !Array.isArray(selClaims.allowedPatientIds)) {
          res.status(401).json({
            code: "INVALID_SELECTION_TOKEN",
            message: "Your verification session has expired. Please request a new OTP."
          });
          return;
        }
        const allowedIds = selClaims.allowedPatientIds.map((x) => String(x));
        if (!allowedIds.includes(selectedPatientId)) {
          res.status(403).json({
            code: "FORBIDDEN",
            message: "You are not authorized to open this patient profile."
          });
          return;
        }
        const patient2 = (serverDb.patients || []).find(
          (p) => p.id === selectedPatientId && p.deletedAt === null && !p.mergedIntoPatientId
        );
        if (!patient2) {
          res.status(404).json({ code: "PATIENT_NOT_FOUND", message: "Patient profile not found." });
          return;
        }
        const built2 = buildPatientPortalSessionPayload(patient2);
        if (!built2) {
          res.status(403).json({
            code: "ROLE_MISSING",
            message: "Patient Portal is not configured for this hospital."
          });
          return;
        }
        revokedTokenJtis.add(selClaims.jti);
        appendServerAudit(
          {
            userId: built2.session.userId,
            userName: patient2.fullName,
            actorRole: "Patient Portal",
            tenantId: patient2.tenantId,
            hospitalId: patient2.hospitalId,
            branchId: patient2.branchId
          },
          "login",
          "patient_portal",
          patient2.id,
          "Patient Portal SMS OTP login verified (profile selected)"
        );
        writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
        safeOtpLog("info", "otp_session_created", {
          tenantId: patient2.tenantId,
          hospitalId: patient2.hospitalId
        });
        res.json({
          ok: true,
          message: "Verification successful. Opening your Patient Portal.",
          accessToken: built2.token,
          expiresAt: new Date(built2.exp * 1e3).toISOString(),
          session: built2.session
        });
        return;
      }
      const norm = normalizeIndianMobile(req.body?.mobile);
      const otpCode = String(req.body?.otp || req.body?.otpCode || "").trim();
      const challengeId = typeof req.body?.challengeId === "string" ? req.body.challengeId.trim() : "";
      if (!norm.valid) {
        res.status(400).json({
          code: "INVALID_MOBILE",
          message: "Please enter a valid 10-digit Indian mobile number."
        });
        return;
      }
      if (!/^\d{6}$/.test(otpCode)) {
        res.status(400).json({
          code: "INVALID_OTP_FORMAT",
          message: WHATSAPP_OTP_MESSAGES.incorrect
        });
        return;
      }
      const cfg = loadOtpConfig();
      const mobileKey = hashIdentifier(`mob:${norm.mobileE164}`, secret);
      const mobileLast4 = norm.mobile10.slice(-4);
      const bucket = serverOtpState.mobileLimits[mobileKey];
      if (bucket?.lockedUntil && bucket.lockedUntil > nowMs) {
        safeOtpLog("warn", "otp_rate_limited", { mobileLast4, reason: "locked_verify" });
        res.status(429).json({
          code: "TOO_MANY_ATTEMPTS",
          message: "Too many attempts. Please try again later."
        });
        return;
      }
      const challenge = serverOtpState.challenges.find((c) => {
        if (challengeId && c.id !== challengeId) return false;
        return c.mobileHash === mobileKey && c.status !== "invalidated" && c.status !== "provider_failed";
      });
      if (!challenge) {
        safeOtpLog("warn", "otp_verify_failed", { mobileLast4, reason: "no_challenge" });
        res.status(400).json({
          code: "OTP_EXPIRED",
          message: "Your OTP has expired. Please request a new OTP."
        });
        return;
      }
      if (challenge.status === "consumed" || challenge.status === "consuming") {
        safeOtpLog("warn", "otp_verify_failed", { challengeId: challenge.id, mobileLast4, reason: "already_consumed" });
        res.status(400).json({
          code: "OTP_ALREADY_USED",
          message: "Your OTP has expired. Please request a new OTP."
        });
        return;
      }
      if (challenge.status === "locked" || challenge.attempts >= challenge.maxAttempts) {
        challenge.status = "locked";
        serverOtpState.mobileLimits[mobileKey] = {
          timestamps: bucket?.timestamps || [],
          lockedUntil: nowMs + cfg.lockoutSeconds * 1e3
        };
        persistOtpState();
        safeOtpLog("warn", "otp_rate_limited", { challengeId: challenge.id, mobileLast4, reason: "max_attempts" });
        res.status(429).json({
          code: "TOO_MANY_ATTEMPTS",
          message: "Too many attempts. Please try again later."
        });
        return;
      }
      if ((Date.parse(challenge.expiresAt) || 0) < nowMs) {
        challenge.status = "expired";
        persistOtpState();
        safeOtpLog("info", "otp_expired", { challengeId: challenge.id, mobileLast4 });
        res.status(400).json({
          code: "OTP_EXPIRED",
          message: "Your OTP has expired. Please request a new OTP."
        });
        return;
      }
      challenge.status = "consuming";
      let verified = false;
      let providerExpired = false;
      if (challenge.isDecoy) {
        verified = false;
      } else if (challenge.providerMode === "provider_managed") {
        const provider = createSmsProvider(cfg);
        if (!provider?.verifyOtp) {
          challenge.status = "pending";
          persistOtpState();
          res.status(503).json({
            code: "SMS_UNAVAILABLE",
            message: WHATSAPP_OTP_MESSAGES.unavailable
          });
          return;
        }
        const check = await provider.verifyOtp({ mobileE164: norm.mobileE164, otpCode });
        verified = check.verified;
        providerExpired = check.reason === "expired";
      } else {
        const candidateHash = hashOtpValue(challenge.id, norm.mobileE164, otpCode, secret);
        verified = Boolean(challenge.otpHash && timingSafeEqualHex(candidateHash, challenge.otpHash));
      }
      if (!verified) {
        if (providerExpired) {
          challenge.status = "expired";
          persistOtpState();
          res.status(400).json({
            code: "OTP_EXPIRED",
            message: "Your OTP has expired. Please request a new OTP."
          });
          return;
        }
        challenge.attempts += 1;
        if (challenge.attempts >= challenge.maxAttempts) {
          challenge.status = "locked";
          serverOtpState.mobileLimits[mobileKey] = {
            timestamps: bucket?.timestamps || [],
            lockedUntil: nowMs + cfg.lockoutSeconds * 1e3
          };
          persistOtpState();
          safeOtpLog("warn", "otp_verify_failed", { challengeId: challenge.id, mobileLast4, attempts: challenge.attempts, reason: "locked" });
          res.status(429).json({
            code: "TOO_MANY_ATTEMPTS",
            message: "Too many attempts. Please try again later."
          });
          return;
        }
        challenge.status = "pending";
        persistOtpState();
        safeOtpLog("warn", "otp_verify_failed", { challengeId: challenge.id, mobileLast4, attempts: challenge.attempts, reason: "incorrect" });
        res.status(401).json({
          code: "INVALID_OTP",
          message: WHATSAPP_OTP_MESSAGES.incorrect
        });
        return;
      }
      challenge.status = "consumed";
      challenge.consumedAt = new Date(nowMs).toISOString();
      challenge.otpHash = void 0;
      if (serverOtpState.mobileLimits[mobileKey]) {
        delete serverOtpState.mobileLimits[mobileKey].lockedUntil;
      }
      persistOtpState();
      const matchedPatients = challenge.patientIds.map(
        (id) => (serverDb.patients || []).find(
          (p) => p.id === id && p.deletedAt === null && !p.mergedIntoPatientId
        )
      ).filter((p) => Boolean(p));
      if (matchedPatients.length === 0) {
        res.status(401).json({
          code: "INVALID_OTP",
          message: WHATSAPP_OTP_MESSAGES.incorrect
        });
        return;
      }
      safeOtpLog("info", "otp_verified", {
        challengeId: challenge.id,
        mobileLast4,
        matchedCount: matchedPatients.length,
        provider: challenge.provider
      });
      if (matchedPatients.length > 1) {
        const { token: selToken, exp: selExp } = signToken({
          kind: "patient_select",
          sub: challenge.id,
          mobileE164: norm.mobileE164,
          allowedPatientIds: matchedPatients.map((p) => p.id),
          exp: Math.floor(Date.now() / 1e3) + 300
        });
        const profiles = matchedPatients.map((p) => {
          const hosp = (serverDb.hospitals || []).find((h) => h.id === p.hospitalId);
          return {
            patientId: p.id,
            fullName: p.fullName,
            uhid: p.uhid,
            ageYears: p.ageYears,
            relationLabel: p.ageYears < 18 ? "Minor / Dependent" : "Patient",
            hospitalName: hosp?.name ?? "Hospital"
          };
        });
        res.json({
          ok: true,
          requiresSelection: true,
          selectionToken: selToken,
          expiresAt: new Date(selExp * 1e3).toISOString(),
          message: "Verification successful. Please select the patient profile to open.",
          profiles
        });
        return;
      }
      const patient = matchedPatients[0];
      const built = buildPatientPortalSessionPayload(patient);
      if (!built) {
        res.status(403).json({
          code: "ROLE_MISSING",
          message: "Patient Portal is not configured for this hospital."
        });
        return;
      }
      appendServerAudit(
        {
          userId: built.session.userId,
          userName: patient.fullName,
          actorRole: "Patient Portal",
          tenantId: patient.tenantId,
          hospitalId: patient.hospitalId,
          branchId: patient.branchId
        },
        "login",
        "patient_portal",
        patient.id,
        "Patient Portal SMS OTP login verified"
      );
      writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
      safeOtpLog("info", "otp_session_created", {
        challengeId: challenge.id,
        tenantId: patient.tenantId,
        hospitalId: patient.hospitalId
      });
      res.json({
        ok: true,
        message: "Verification successful. Opening your Patient Portal.",
        accessToken: built.token,
        expiresAt: new Date(built.exp * 1e3).toISOString(),
        session: built.session
      });
    });
    app.get("/api/v1/auth/patient/session", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Patient Portal session required." });
        return;
      }
      const patient = (serverDb.patients || []).find(
        (p) => p.id === claims.patientId && p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId
      );
      if (!patient) {
        res.status(401).json({ code: "SESSION_INVALID", message: "Patient profile no longer active." });
        return;
      }
      const hosp = (serverDb.hospitals || []).find((h) => h.id === patient.hospitalId);
      res.json({
        authenticated: true,
        patientId: patient.id,
        uhid: patient.uhid,
        fullName: patient.fullName,
        tenantId: patient.tenantId,
        hospitalId: patient.hospitalId,
        hospitalName: hosp?.name ?? patient.hospitalId,
        expiresAt: claims.exp ? new Date(claims.exp * 1e3).toISOString() : null
      });
    });
    app.post("/api/v1/auth/patient/logout", (req, res) => {
      const auth = String(req.headers.authorization || "");
      if (auth.startsWith("Bearer ")) {
        const claims = verifyToken(auth.slice(7).trim());
        if (claims && typeof claims.jti === "string") {
          revokedTokenJtis.add(claims.jti);
        }
      }
      res.json({ ok: true });
    });
    app.post("/api/v1/webhooks/sms/delivery", (req, res) => {
      const cfg = loadOtpConfig();
      const rawBody = req.rawBody ?? JSON.stringify(req.body || {});
      const sigHeader = String(
        req.headers["x-sms-signature"] || req.headers["x-webhook-signature"] || ""
      ).trim();
      if (!cfg.webhookSecret || !verifyWebhookSignature(rawBody, sigHeader, cfg.webhookSecret)) {
        safeOtpLog("warn", "otp_delivery_webhook_rejected", { reason: "invalid_signature" });
        res.status(401).json({ code: "INVALID_SIGNATURE", message: "Invalid webhook signature." });
        return;
      }
      const reqId = String(req.body?.request_id || req.body?.requestId || req.body?.sid || "").trim();
      const rawStatus = String(req.body?.status || req.body?.deliveryStatus || "").trim().toLowerCase();
      if (!reqId) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: "Provider request ID required." });
        return;
      }
      const record = serverOtpState.challenges.find((c) => c.providerRequestId === reqId);
      if (record) {
        if (rawStatus === "delivered" || rawStatus === "delivrd") {
          record.deliveryStatus = "delivered";
        } else if (rawStatus === "failed" || rawStatus === "undelivered" || rawStatus === "rejected") {
          record.deliveryStatus = "failed";
        }
        record.deliveryUpdatedAt = (/* @__PURE__ */ new Date()).toISOString();
        persistOtpState();
        safeOtpLog("info", "otp_delivery_callback_received", {
          challengeId: record.id,
          deliveryStatus: record.deliveryStatus,
          provider: record.provider
        });
      }
      res.json({ ok: true });
    });
    app.get("/api/v1/state/snapshot", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const backup = getBackupStatusSummary();
      if (claims.isPatientPortal) {
        res.json({
          revision: serverMeta.revision,
          updatedAt: serverMeta.updatedAt,
          backend: "express-transactional-store",
          lastBackupAt: null,
          backupCount: 0,
          lastBackupChecksum: null,
          db: filterDbForPatientSession(serverDb, claims)
        });
        return;
      }
      const allowed = getAllowedTenantsForClaims(claims);
      res.json({
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        backend: "express-transactional-store",
        lastBackupAt: backup.lastBackupAt,
        backupCount: backup.backupCount,
        lastBackupChecksum: backup.lastBackupChecksum,
        db: filterDbForAllowedTenants(serverDb, allowed)
      });
    });
    app.post("/api/v1/state/sync", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({
          code: "FORBIDDEN",
          message: "Patient Portal sessions cannot sync full hospital datasets."
        });
        return;
      }
      const allowed = getAllowedTenantsForClaims(claims);
      const mutationId = String(req.body?.clientMutationId || "").trim();
      const sourceClientId = String(req.body?.clientId || req.headers["x-client-id"] || "").trim();
      const incoming = req.body?.db;
      const incomingTombstones = req.body?.tombstones;
      if (!incoming || incoming.schemaVersion !== 11 || !Array.isArray(incoming.tenants)) {
        res.status(400).json({ code: "INVALID_PAYLOAD", message: "Expected valid HmsDatabase v11 payload." });
        return;
      }
      if (mutationId && serverMeta.processedMutations.includes(mutationId)) {
        const backup2 = getBackupStatusSummary();
        res.json({
          revision: serverMeta.revision,
          updatedAt: serverMeta.updatedAt,
          deduplicated: true,
          conflictsResolved: 0,
          lastBackupAt: backup2.lastBackupAt,
          backupCount: backup2.backupCount,
          lastBackupChecksum: backup2.lastBackupChecksum,
          db: filterDbForAllowedTenants(serverDb, allowed)
        });
        return;
      }
      const branchToTenant = /* @__PURE__ */ new Map();
      for (const br of [...serverDb.branches || [], ...incoming.branches || []]) {
        if (br?.id && br?.tenantId) branchToTenant.set(br.id, br.tenantId);
      }
      const scopedTombstones = {};
      if (incomingTombstones && typeof incomingTombstones === "object") {
        for (const [col, idMap] of Object.entries(incomingTombstones)) {
          if (!idMap || typeof idMap !== "object") continue;
          const currentCol = Array.isArray(serverDb[col]) ? serverDb[col] : [];
          for (const [id, deletedAt] of Object.entries(idMap)) {
            if (typeof id !== "string" || typeof deletedAt !== "string") continue;
            const existingRow = currentCol.find((r) => r?.id === id);
            if (!existingRow || recordBelongsToAllowedTenants(col, existingRow, allowed, branchToTenant)) {
              if (!scopedTombstones[col]) scopedTombstones[col] = {};
              scopedTombstones[col][id] = deletedAt;
            }
          }
        }
      }
      mergeTombstones(scopedTombstones);
      const existingUsersById = new Map((serverDb.users || []).map((u) => [u.id, u]));
      const nextDb = {
        ...serverDb,
        schemaVersion: 11,
        auditSequence: Math.max(serverDb.auditSequence || 0, incoming.auditSequence || 0)
      };
      let totalMerged = 0;
      let totalConflictsResolved = 0;
      let credsOrUsersChanged = false;
      const affectedTenants = /* @__PURE__ */ new Set();
      for (const [key, value] of Object.entries(incoming)) {
        if (!Array.isArray(value)) continue;
        const currentArr = Array.isArray(serverDb[key]) ? serverDb[key] : [];
        const incomingArr = key === "users" ? value.map((u) => {
          const prev = u?.id ? existingUsersById.get(u.id) : void 0;
          const safeSuper = u.id === FOUNDER_USER_ID && u.email.trim().toLowerCase() === getFounderEmail() ? true : false;
          const sanitizedIncoming = {
            ...u,
            isSuperAdmin: safeSuper
          };
          if (u.id === FOUNDER_USER_ID && prev) {
            return prev;
          }
          if (u.passwordDemo === "__SERVER_MANAGED__" && prev && prev.passwordDemo !== "__SERVER_MANAGED__") {
            return { ...sanitizedIncoming, passwordDemo: prev.passwordDemo };
          }
          if (!prev || prev.passwordDemo !== u.passwordDemo || prev.email !== u.email) {
            credsOrUsersChanged = true;
          }
          return sanitizedIncoming;
        }) : value;
        const { merged, importedCount, conflictsResolved } = mergeArrayById(
          currentArr,
          incomingArr,
          serverMeta.tombstones?.[key],
          (row) => {
            const ok = recordBelongsToAllowedTenants(key, row, allowed, branchToTenant);
            if (ok) {
              const tid = key === "tenants" ? row.id || "" : row.tenantId || (row.branchId ? branchToTenant.get(row.branchId) || "" : "");
              if (tid) affectedTenants.add(tid);
            }
            return ok;
          }
        );
        nextDb[key] = merged;
        totalMerged += importedCount;
        totalConflictsResolved += conflictsResolved;
      }
      for (const [col, idMap] of Object.entries(serverMeta.tombstones || {})) {
        const arr = nextDb[col];
        if (Array.isArray(arr) && idMap) {
          const before = arr.length;
          nextDb[col] = arr.filter((r) => !(r && typeof r.id === "string" && idMap[r.id]));
          if (nextDb[col].length !== before) {
            totalMerged += before - nextDb[col].length;
          }
        }
      }
      serverDb = nextDb;
      syncCredsFromUsers(serverDb.users || []);
      if (mutationId) {
        serverMeta.processedMutations = [...serverMeta.processedMutations.slice(-500), mutationId];
      }
      if (totalMerged > 0 || Object.keys(scopedTombstones).length > 0 || totalConflictsResolved > 0) {
        persistServerState(sourceClientId, allowed === null ? null : affectedTenants, credsOrUsersChanged);
      }
      const backup = getBackupStatusSummary();
      res.json({
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        deduplicated: false,
        mergedCount: totalMerged,
        conflictsResolved: totalConflictsResolved,
        lastBackupAt: backup.lastBackupAt,
        backupCount: backup.backupCount,
        lastBackupChecksum: backup.lastBackupChecksum,
        db: filterDbForAllowedTenants(serverDb, allowed)
      });
    });
    app.get("/api/v1/backups/status", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const summary = getBackupStatusSummary();
      if (!claims.isSuperAdmin) {
        res.json({
          ...summary,
          lastBackupFile: null,
          recentBackups: []
        });
        return;
      }
      res.json(summary);
    });
    app.post("/api/v1/backups/run", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only Hospital Admin, Owner, or Super Admin can run backups." });
        return;
      }
      const created = createBackupSnapshot("manual", true);
      res.json({
        ok: true,
        backup: created,
        status: getBackupStatusSummary()
      });
    });
    app.post("/api/v1/backups/verify", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only Hospital Admin, Owner, or Super Admin can verify backups." });
        return;
      }
      const summary = getBackupStatusSummary();
      if (!summary.lastBackupFile) {
        res.status(404).json({ ok: false, message: "No backup file found yet." });
        return;
      }
      const target = path2.resolve(BACKUP_DIR, path2.basename(summary.lastBackupFile));
      if (!target.startsWith(BACKUP_DIR + path2.sep) || !fs2.existsSync(target)) {
        res.status(404).json({ ok: false, message: "Latest backup file is missing from disk." });
        return;
      }
      const raw = fs2.readFileSync(target, "utf8");
      const actualChecksum = sha256Hex2(raw);
      const parsed = JSON.parse(raw);
      const valid = Boolean(parsed?.db?.schemaVersion === 11 && Array.isArray(parsed.db.tenants));
      const checksumMatch = !summary.lastBackupChecksum || actualChecksum === summary.lastBackupChecksum;
      res.json({
        ok: valid && checksumMatch,
        file: claims.isSuperAdmin ? summary.lastBackupFile : "tenant-scoped-snapshot",
        checksumMatch,
        checksum: actualChecksum,
        bytes: Buffer.byteLength(raw, "utf8"),
        verifiedAt: (/* @__PURE__ */ new Date()).toISOString()
      });
    });
    app.get("/api/v1/backups/download", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only Hospital Admin, Owner, or Super Admin can download backups." });
        return;
      }
      const allowed = getAllowedTenantsForClaims(claims);
      const scopedDb = filterDbForAllowedTenants(serverDb, allowed);
      const exportPayload = JSON.stringify({
        meta: {
          exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
          revision: serverMeta.revision,
          scope: allowed === null ? "platform_full" : [...allowed]
        },
        db: scopedDb
      }, null, 2);
      const filename = `taqvion-hms-cloud-backup-rev${serverMeta.revision}-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.json`;
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(exportPayload);
    });
    app.post("/api/v1/migration/import", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only Hospital Admin, Owner, or Super Admin can migrate data." });
        return;
      }
      const allowed = getAllowedTenantsForClaims(claims);
      const incoming = req.body?.db;
      const sourceClientId = String(req.body?.clientId || "").trim();
      if (!incoming || incoming.schemaVersion !== 11 || !Array.isArray(incoming.tenants)) {
        res.status(400).json({
          code: "INVALID_BACKUP",
          message: "Backup payload must be a valid TAQVION HMS schemaVersion 11 object."
        });
        return;
      }
      const analysis = analyzeDb(incoming);
      if (analysis.duplicateEmails.length > 0) {
        res.status(409).json({
          code: "DUPLICATE_EMAILS",
          message: `Duplicate normalized emails found: ${analysis.duplicateEmails.join(", ")}`,
          analysis
        });
        return;
      }
      const preBackup = createBackupSnapshot("pre-migration", true);
      const branchToTenant = /* @__PURE__ */ new Map();
      for (const br of [...serverDb.branches || [], ...incoming.branches || []]) {
        if (br?.id && br?.tenantId) branchToTenant.set(br.id, br.tenantId);
      }
      const importedCounts = {};
      const nextDb = {
        ...serverDb,
        schemaVersion: 11,
        auditSequence: Math.max(serverDb.auditSequence || 0, incoming.auditSequence || 0)
      };
      const existingUsersById = new Map((serverDb.users || []).map((u) => [u.id, u]));
      for (const [key, value] of Object.entries(incoming)) {
        if (!Array.isArray(value)) continue;
        const currentArr = Array.isArray(serverDb[key]) ? serverDb[key] : [];
        const incomingArr = key === "users" ? value.map((u) => {
          const prev = u?.id ? existingUsersById.get(u.id) : void 0;
          if (u.id === FOUNDER_USER_ID && prev) {
            return prev;
          }
          const sanitized = {
            ...u,
            isSuperAdmin: u.id === FOUNDER_USER_ID && u.email.trim().toLowerCase() === getFounderEmail()
          };
          if (u.passwordDemo === "__SERVER_MANAGED__" && prev && prev.passwordDemo !== "__SERVER_MANAGED__") {
            return { ...sanitized, passwordDemo: prev.passwordDemo };
          }
          return sanitized;
        }) : value;
        const { merged, importedCount } = mergeArrayById(
          currentArr,
          incomingArr,
          serverMeta.tombstones?.[key],
          (row) => recordBelongsToAllowedTenants(key, row, allowed, branchToTenant)
        );
        nextDb[key] = merged;
        importedCounts[key] = importedCount;
      }
      serverDb = nextDb;
      syncCredsFromUsers(serverDb.users || []);
      persistServerState(sourceClientId, allowed, true);
      const postAnalysis = analyzeDb(filterDbForAllowedTenants(serverDb, allowed));
      res.json({
        status: "completed",
        backupFile: preBackup?.file,
        revision: serverMeta.revision,
        analysis,
        importedCounts,
        verifiedTotalServerRecords: postAnalysis.totalRecords,
        timestamp: serverMeta.updatedAt
      });
    });
    const DEFAULT_WA_TEMPLATES = {
      patient_otp: "taqvion_patient_otp",
      appointment_confirmation: "hms_appointment_confirmation",
      video_consultation_confirmation: "hms_video_consult_confirmation",
      appointment_rescheduled: "hms_appointment_rescheduled",
      appointment_cancelled: "hms_appointment_cancelled",
      appointment_reminder: "hms_appointment_reminder",
      doctor_delay: "hms_doctor_delay",
      doctor_ready: "hms_doctor_ready",
      join_teleconsultation: "hms_join_teleconsultation",
      consultation_completed: "hms_consultation_completed",
      followup_reminder: "hms_followup_reminder",
      payment_confirmation: "hms_payment_confirmation",
      prescription_available: "hms_prescription_available",
      lab_report_available: "hms_lab_report_available",
      guest_invite: "hms_guest_teleconsult_invite",
      guest_otp: "hms_guest_otp_code"
    };
    const canAccessHospital = (claims, hospitalId) => {
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      if (!hosp) return { ok: false };
      if (claims.isSuperAdmin) return { ok: true, tenantId: hosp.tenantId };
      const allowed = getAllowedTenantsForClaims(claims);
      if (allowed && !allowed.has(hosp.tenantId)) return { ok: false };
      return { ok: true, tenantId: hosp.tenantId };
    };
    const buildPublicIntegrationConfig = (hospitalId, tenantId) => {
      const rec = serverIntegrations[hospitalId];
      const envWaToken = (process.env.WHATSAPP_ACCESS_TOKEN || "").trim();
      const envWaPhoneId = (process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
      const envWaBizId = (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || "").trim();
      const envWaVersion = (process.env.WHATSAPP_API_VERSION || "v21.0").trim();
      const envWaVerify = (process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || "").trim();
      const waToken = rec?.whatsapp?.accessToken || envWaToken;
      const waSource = rec?.whatsapp?.accessToken ? "hospital" : envWaToken ? "env" : "none";
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
      const envGClientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
      const envGSecret = (process.env.GOOGLE_CLIENT_SECRET || "").trim();
      const envGRefresh = (process.env.GOOGLE_REFRESH_TOKEN || "").trim();
      const envGCalId = (process.env.GOOGLE_CALENDAR_ID || "primary").trim();
      const gClientId = rec?.google?.clientId || envGClientId;
      const gSecret = rec?.google?.clientSecret || envGSecret;
      const gRefresh = rec?.google?.refreshToken || envGRefresh;
      const gSource = rec?.google?.refreshToken || rec?.google?.clientId ? "hospital" : envGRefresh ? "env" : "none";
      const gConnected = Boolean(gClientId && gSecret && gRefresh);
      const envModeRaw = (process.env.VIDEO_PROVIDER || "").trim().toLowerCase();
      const allowedModes = ["google_meet_manual", "google_meet", "jitsi", "manual", "webrtc_ready"];
      const envDefaultMode = allowedModes.includes(envModeRaw) ? envModeRaw : "jitsi";
      const activeMode = rec?.google?.videoProviderMode || envDefaultMode;
      const jitsiEnabled = rec?.google?.jitsiEnabled !== false;
      const jitsiBaseUrl = normalizeJitsiBaseUrl(rec?.google?.jitsiBaseUrl || (process.env.JITSI_BASE_URL || "").trim() || "https://meet.jit.si");
      const allowedMeetingDomains = Array.from(
        /* @__PURE__ */ new Set([
          "meet.google.com",
          "meet.jit.si",
          "8x8.vc",
          "zoom.us",
          "daily.co",
          ...(process.env.ALLOWED_MEETING_DOMAINS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean)
        ])
      );
      const videoProviderStatus = activeMode === "google_meet_manual" ? "ready" : activeMode === "jitsi" ? jitsiEnabled ? "ready" : "not_configured" : activeMode === "manual" ? "ready" : activeMode === "google_meet" ? gConnected ? "ready" : "not_configured" : "future";
      return {
        hospitalId,
        tenantId,
        whatsapp: {
          enabled: rec?.whatsapp ? rec.whatsapp.enabled : Boolean(envWaToken && envWaPhoneId),
          phoneNumberId: rec?.whatsapp?.phoneNumberId || envWaPhoneId || "",
          businessAccountId: rec?.whatsapp?.businessAccountId || envWaBizId || "",
          apiVersion: rec?.whatsapp?.apiVersion || envWaVersion || "v21.0",
          senderName: rec?.whatsapp?.senderName || hosp?.name || "Hospital",
          receptionWhatsAppNumber: rec?.whatsapp?.receptionWhatsAppNumber || hosp?.phone || "",
          hasAccessToken: Boolean(waToken),
          tokenLast4: waToken ? waToken.slice(-4) : "",
          webhookVerifyTokenSet: Boolean(rec?.whatsapp?.webhookVerifyToken || envWaVerify),
          hasAppSecret: Boolean(rec?.whatsapp?.appSecret || process.env.WHATSAPP_APP_SECRET),
          otpTemplateName: rec?.whatsapp?.otpTemplateName || (process.env.WHATSAPP_OTP_TEMPLATE_NAME || "").trim() || "taqvion_patient_otp",
          templateLanguage: rec?.whatsapp?.templateLanguage || "en",
          consultLinkExpiryHours: Math.max(1, Math.min(168, rec?.whatsapp?.consultLinkExpiryHours || 24)),
          enableReminders: rec?.whatsapp?.enableReminders !== false,
          enableCancellationAlerts: rec?.whatsapp?.enableCancellationAlerts !== false,
          enableRescheduleAlerts: rec?.whatsapp?.enableRescheduleAlerts !== false,
          allowManualResend: rec?.whatsapp?.allowManualResend !== false,
          whatsappShareEnabled: rec?.whatsapp?.whatsappShareEnabled !== false,
          videoConsultEnabled: rec?.whatsapp?.videoConsultEnabled !== false,
          defaultCountryCode: (rec?.whatsapp?.defaultCountryCode || "+91").trim() || "+91",
          patientJoinBeforeMinutes: Math.max(5, Math.min(180, rec?.whatsapp?.patientJoinBeforeMinutes || 15)),
          doctorJoinBeforeMinutes: Math.max(5, Math.min(180, rec?.whatsapp?.doctorJoinBeforeMinutes || 15)),
          allowReceptionJoin: rec?.whatsapp?.allowReceptionJoin !== false,
          allowRescheduling: rec?.whatsapp?.allowRescheduling !== false,
          enableWaitingRoom: rec?.whatsapp?.enableWaitingRoom !== false,
          customShareTemplates: rec?.whatsapp?.customShareTemplates || {},
          templates: { ...DEFAULT_WA_TEMPLATES, ...rec?.whatsapp?.templates || {} },
          source: waSource,
          updatedAt: rec?.whatsapp?.updatedAt
        },
        google: {
          connected: gConnected,
          accountEmail: rec?.google?.accountEmail || "",
          calendarId: rec?.google?.calendarId || envGCalId || "primary",
          hasClientId: Boolean(gClientId),
          hasClientSecret: Boolean(gSecret),
          hasRefreshToken: Boolean(gRefresh),
          jitsiEnabled,
          jitsiBaseUrl,
          jitsiRecordingDisabled: rec?.google?.jitsiRecordingDisabled !== false,
          jitsiLiveStreamingDisabled: rec?.google?.jitsiLiveStreamingDisabled !== false,
          allowedMeetingDomains,
          videoProviderMode: activeMode,
          videoProviderStatus,
          source: gSource,
          lastConnectedAt: rec?.google?.lastConnectedAt,
          updatedAt: rec?.google?.updatedAt
        }
      };
    };
    const buildOperationalIntegrationConfig = (hospitalId, tenantId) => {
      const full = buildPublicIntegrationConfig(hospitalId, tenantId);
      return {
        hospitalId,
        tenantId,
        whatsapp: {
          enabled: full.whatsapp.enabled,
          configured: Boolean(full.whatsapp.enabled && full.whatsapp.hasAccessToken && full.whatsapp.phoneNumberId),
          phoneNumberId: "",
          businessAccountId: "",
          apiVersion: full.whatsapp.apiVersion,
          senderName: full.whatsapp.senderName,
          receptionWhatsAppNumber: full.whatsapp.receptionWhatsAppNumber,
          hasAccessToken: false,
          tokenLast4: "",
          webhookVerifyTokenSet: false,
          hasAppSecret: false,
          templateLanguage: full.whatsapp.templateLanguage,
          consultLinkExpiryHours: full.whatsapp.consultLinkExpiryHours,
          enableReminders: full.whatsapp.enableReminders,
          enableCancellationAlerts: full.whatsapp.enableCancellationAlerts,
          enableRescheduleAlerts: full.whatsapp.enableRescheduleAlerts,
          allowManualResend: full.whatsapp.allowManualResend,
          whatsappShareEnabled: full.whatsapp.whatsappShareEnabled,
          videoConsultEnabled: full.whatsapp.videoConsultEnabled,
          defaultCountryCode: full.whatsapp.defaultCountryCode,
          patientJoinBeforeMinutes: full.whatsapp.patientJoinBeforeMinutes,
          doctorJoinBeforeMinutes: full.whatsapp.doctorJoinBeforeMinutes,
          allowReceptionJoin: full.whatsapp.allowReceptionJoin,
          allowRescheduling: full.whatsapp.allowRescheduling,
          enableWaitingRoom: full.whatsapp.enableWaitingRoom,
          customShareTemplates: full.whatsapp.customShareTemplates,
          templates: full.whatsapp.templates,
          source: full.whatsapp.source,
          updatedAt: full.whatsapp.updatedAt
        },
        google: {
          connected: full.google.connected,
          accountEmail: "",
          calendarId: "primary",
          hasClientId: false,
          hasClientSecret: false,
          hasRefreshToken: false,
          jitsiEnabled: full.google.jitsiEnabled,
          jitsiBaseUrl: full.google.jitsiBaseUrl,
          jitsiRecordingDisabled: full.google.jitsiRecordingDisabled,
          jitsiLiveStreamingDisabled: full.google.jitsiLiveStreamingDisabled,
          allowedMeetingDomains: full.google.allowedMeetingDomains,
          videoProviderMode: full.google.videoProviderMode,
          videoProviderStatus: full.google.videoProviderStatus,
          source: full.google.source,
          updatedAt: full.google.updatedAt
        }
      };
    };
    const isHospitalStaffClaims = (claims, hospitalId) => {
      if (claims.isSuperAdmin) return true;
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      if (!hosp) return false;
      const mems = (serverDb.memberships || []).filter(
        (m) => m.userId === claims.sub && m.tenantId === hosp.tenantId && m.deletedAt === null && m.isActive && m.status !== "revoked"
      );
      if (mems.length === 0) return false;
      const roleIds = new Set(mems.flatMap((m) => m.roleIds));
      const roles = (serverDb.roles || []).filter((r) => roleIds.has(r.id) && r.deletedAt === null);
      return roles.some((r) => r.code !== "patient_portal");
    };
    const authorizeHospitalTelemedicineAction = (claims, hospitalId, requiredPermissions) => {
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        return { ok: false, isAdmin: false, message: "Access denied to this hospital." };
      }
      if (claims.isSuperAdmin) {
        return { ok: true, tenantId: access.tenantId, isAdmin: true };
      }
      const hospitalBranchIds = new Set(
        (serverDb.branches || []).filter((b) => b.hospitalId === hospitalId && b.tenantId === access.tenantId && b.deletedAt === null).map((b) => b.id)
      );
      const mems = (serverDb.memberships || []).filter(
        (m) => m.userId === claims.sub && m.tenantId === access.tenantId && m.deletedAt === null && m.isActive && m.status !== "revoked"
      );
      if (mems.length === 0) {
        return { ok: false, isAdmin: false, message: "No active hospital membership found for this account." };
      }
      const roleIds = new Set(mems.flatMap((m) => m.roleIds));
      const roles = (serverDb.roles || []).filter((r) => roleIds.has(r.id) && r.deletedAt === null && r.code !== "patient_portal");
      if (roles.length === 0) {
        return { ok: false, isAdmin: false, message: "This account does not have staff access for this operation." };
      }
      const isAdmin = isAdminClaims(claims) || roles.some((r) => ["hospital_owner", "hospital_admin", "tenant_admin", "super_admin"].includes(r.code));
      const assignedToHospital = isAdmin || mems.some(
        (m) => m.hospitalId === hospitalId || Array.isArray(m.allowedBranchIds) && m.allowedBranchIds.some((bid) => hospitalBranchIds.has(bid))
      );
      if (!assignedToHospital) {
        return { ok: false, isAdmin: false, message: "You are not assigned to this hospital." };
      }
      if (isAdmin) {
        return { ok: true, tenantId: access.tenantId, isAdmin: true };
      }
      const perms = new Set(roles.flatMap((r) => r.permissions || []));
      if (requiredPermissions.length === 0 || requiredPermissions.some((p) => perms.has(p))) {
        return { ok: true, tenantId: access.tenantId, isAdmin: false };
      }
      return {
        ok: false,
        isAdmin: false,
        message: "Your role does not have permission to perform this telemedicine action."
      };
    };
    const normalizePhoneE164 = (raw, fallbackCountryCode = "91") => {
      const trimmed = String(raw || "").trim();
      const digits = trimmed.replace(/\D+/g, "");
      if (!digits) return "";
      if (trimmed.startsWith("+") || trimmed.startsWith("00")) {
        const clean = digits.startsWith("00") ? digits.slice(2) : digits;
        return clean.replace(/^0+/, "");
      }
      const noLeadingZero = digits.replace(/^0+/, "");
      const cc = fallbackCountryCode.replace(/\D+/g, "") || "91";
      if (noLeadingZero.length === 10) {
        return `${cc}${noLeadingZero}`;
      }
      return noLeadingZero;
    };
    const isValidWhatsAppE164 = (digits) => {
      return /^[1-9]\d{6,14}$/.test(digits);
    };
    const sha256Hex2 = (value) => crypto8.createHash("sha256").update(value).digest("hex");
    const safeEqualsHex = (a, b) => {
      const bufA = Buffer.from(a, "utf8");
      const bufB = Buffer.from(b, "utf8");
      if (bufA.length !== bufB.length) return false;
      return crypto8.timingSafeEqual(bufA, bufB);
    };
    const getOriginForLinks = (req) => {
      const appUrl = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
      if (appUrl && /^https?:\/\//i.test(appUrl)) return appUrl;
      const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
      const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
      if (host && /^[a-z0-9.:-]+$/i.test(host)) {
        return `${proto === "http" ? "http" : "https"}://${host}`;
      }
      return "";
    };
    const findGuestInviteByToken = (rawToken, field) => {
      if (!rawToken || rawToken.length < 16) return null;
      const targetHash = sha256Hex2(rawToken);
      for (const [hospitalId, rec] of Object.entries(serverIntegrations)) {
        const list = rec.guestInvites || [];
        for (const invite of list) {
          if (invite[field] && safeEqualsHex(invite[field], targetHash)) {
            return { hospitalId, rec, invite };
          }
        }
      }
      return null;
    };
    const formatPreviewMessage = (templateKey, vars) => {
      const hosp = vars.hospitalName || "Hospital";
      const pat = vars.patientName || "Guest";
      const doc = vars.doctorName || "Doctor";
      const when = `${vars.date || ""} ${vars.time || ""}`.trim();
      const aptId = vars.appointmentId ? ` [${vars.appointmentId}]` : "";
      const link = vars.consultJoinUrl ? ` Join: ${vars.consultJoinUrl}` : vars.meetingUrl ? ` Link: ${vars.meetingUrl}` : vars.trackingUrl ? ` Track: ${vars.trackingUrl}` : "";
      switch (templateKey) {
        case "patient_otp":
          return `Your TAQVION HMS verification code is [6-digit code]. This code expires in 5 minutes. Do not share this code with anyone.`;
        case "appointment_confirmation":
          return `${hosp}: Confirmed appointment${aptId} for ${pat} with ${doc} on ${when} (${vars.type || "In-Person"}).${link}`;
        case "video_consultation_confirmation":
          return `${hosp}: Video consultation confirmed${aptId} for ${pat} with ${doc} on ${when}. Please join 5 minutes before your appointment.${link}`;
        case "appointment_rescheduled":
          return `${hosp}: Appointment${aptId} rescheduled for ${pat} with ${doc} to ${when}.${link}`;
        case "appointment_cancelled":
          return `${hosp}: Appointment${aptId} for ${pat} with ${doc} on ${when} has been cancelled.`;
        case "appointment_reminder":
          return `${hosp}: Reminder for ${pat}'s upcoming appointment with ${doc} on ${when}. Please join 5 minutes early.${link}`;
        case "doctor_delay":
          return `${hosp}: Update for appointment${aptId} \u2014 ${doc} is running slightly delayed. Updated estimate: ${vars.delayMinutes || "15"} minutes.`;
        case "doctor_ready":
          return `${hosp}: ${doc} is ready for your consultation${aptId}.${link}`;
        case "join_teleconsultation":
          return `${hosp}: Please join your online consultation with ${doc}.${link}`;
        case "guest_invite":
          return `${hosp}: Secure consultation invite${aptId} for ${pat} with ${doc} on ${when}. Open link & verify with OTP to enter waiting room.${link}`;
        case "guest_otp":
          return `${hosp}: Your one-time verification code for consultation access is [6-digit code]. Valid for 10 minutes. Do not share.`;
        case "consultation_completed":
          return `${hosp}: Your consultation${aptId} with ${doc} is completed. Thank you for visiting ${hosp}.`;
        case "followup_reminder":
          return `${hosp}: Follow-up reminder${aptId} for ${pat} with ${doc} on ${when}. Book or track securely in your Patient Portal.`;
        case "payment_confirmation":
          return `${hosp}: Payment received for appointment${aptId}. Receipt is available in your Patient Portal.`;
        case "prescription_available":
          return `${hosp}: Your digital prescription for consultation${aptId} is now available securely in your Patient Portal.`;
        case "lab_report_available":
          return `${hosp}: Your released lab report is now available securely in your Patient Portal.`;
        default:
          return `${hosp}: Notification for ${pat} regarding ${doc} (${when}).${link}`;
      }
    };
    const executeWhatsAppCloudSend = async (hospitalId, log) => {
      const rec = serverIntegrations[hospitalId];
      const enabled = rec?.whatsapp ? rec.whatsapp.enabled : Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
      const token = (rec?.whatsapp?.accessToken || process.env.WHATSAPP_ACCESS_TOKEN || "").trim();
      const phoneNumberId = (rec?.whatsapp?.phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
      const apiVersion = (rec?.whatsapp?.apiVersion || process.env.WHATSAPP_API_VERSION || "v21.0").trim();
      if (!enabled || !token || !phoneNumberId) {
        return {
          ok: false,
          status: "failed",
          error: "WhatsApp Business API is not configured. Please contact Hospital Administration."
        };
      }
      const toDigits = normalizePhoneE164(log.recipientPhone);
      if (!isValidWhatsAppE164(toDigits)) {
        return { ok: false, status: "failed", error: "Recipient WhatsApp number must be a valid international E.164 number with country code (7\u201315 digits)." };
      }
      const varsObj = log.variables || {};
      const canonicalOrder = log.templateKey === "video_consultation_confirmation" || log.templateKey === "appointment_confirmation" || log.templateKey === "join_teleconsultation" ? ["patientName", "doctorName", "date", "time", "type", "appointmentId", "meetingUrl", "hospitalName"] : null;
      const orderedValues = canonicalOrder ? [
        ...canonicalOrder.map((k) => varsObj[k]),
        ...Object.entries(varsObj).filter(([k]) => !canonicalOrder.includes(k)).map(([, v]) => v)
      ] : Object.values(varsObj);
      const paramsList = orderedValues.filter((v) => String(v || "").trim().length > 0).slice(0, 8).map((text) => ({ type: "text", text: String(text).slice(0, 300) }));
      const templateLanguage = (rec?.whatsapp?.templateLanguage || "en").trim() || "en";
      const bodyPayload = {
        messaging_product: "whatsapp",
        to: toDigits,
        type: "template",
        template: {
          name: log.templateName || DEFAULT_WA_TEMPLATES[log.templateKey] || "hms_appointment_confirmation",
          language: { code: templateLanguage },
          ...paramsList.length > 0 ? { components: [{ type: "body", parameters: paramsList }] } : {}
        }
      };
      try {
        const resp = await fetch(`https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/messages`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(bodyPayload)
        });
        const json = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          return {
            ok: false,
            status: "failed",
            error: json?.error?.message || `Meta WhatsApp API error (HTTP ${resp.status})`
          };
        }
        return {
          ok: true,
          status: "sent",
          providerMessageId: json?.messages?.[0]?.id
        };
      } catch (err) {
        return {
          ok: false,
          status: "failed",
          error: err instanceof Error ? err.message : "Network error calling WhatsApp Cloud API."
        };
      }
    };
    app.get("/api/v1/auth/public-hospitals", (_req, res) => {
      const hospitals = (serverDb.hospitals || []).filter((h) => h.deletedAt === null).map((h) => ({
        id: h.id,
        tenantId: h.tenantId,
        name: h.name,
        city: h.address?.city || "",
        state: h.address?.state || "",
        phone: h.phone || "",
        email: h.email || "",
        logoDataUrl: h.letterhead?.logoDataUrl && (h.letterhead.logoDataUrl.startsWith("data:image/") || h.letterhead.logoDataUrl.startsWith("https://")) ? h.letterhead.logoDataUrl : void 0
      }));
      res.json({ hospitals });
    });
    app.post("/api/v1/auth/patient-register", (_req, res) => {
      res.status(403).json({
        code: "SELF_REGISTRATION_DISABLED",
        message: "Patient self-registration is disabled. Please contact your hospital reception."
      });
    });
    app.get("/api/v1/integrations/config", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || "").trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        "telemedicine.view",
        "telemedicine.create",
        "telemedicine.update",
        "appointments.view",
        "appointments.create",
        "appointments.update"
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: auth.message || "Access denied to this hospital configuration." });
        return;
      }
      res.json(
        auth.isAdmin ? {
          ...buildPublicIntegrationConfig(hospitalId, auth.tenantId),
          whatsapp: {
            ...buildPublicIntegrationConfig(hospitalId, auth.tenantId).whatsapp,
            configured: Boolean(
              buildPublicIntegrationConfig(hospitalId, auth.tenantId).whatsapp.enabled && buildPublicIntegrationConfig(hospitalId, auth.tenantId).whatsapp.hasAccessToken && buildPublicIntegrationConfig(hospitalId, auth.tenantId).whatsapp.phoneNumberId
            )
          }
        } : buildOperationalIntegrationConfig(hospitalId, auth.tenantId)
      );
    });
    app.post("/api/v1/integrations/google", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only Hospital Admin or Owner can configure Google Meet." });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const existing = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      if (req.body?.disconnect) {
        existing.google = {
          connected: false,
          accountEmail: "",
          calendarId: "primary",
          jitsiEnabled: true,
          videoProviderMode: "jitsi",
          updatedAt: ts
        };
      } else {
        const prev = existing.google;
        const incomingClientId = String(req.body?.clientId ?? "").trim();
        if (incomingClientId && incomingClientId.includes("@")) {
          res.status(400).json({
            code: "INVALID_OAUTH_CLIENT_ID",
            message: "OAuth Client ID and Gmail address are different values. Enter a Google OAuth Client ID ending in .apps.googleusercontent.com (not an email address)."
          });
          return;
        }
        const rawJitsiInput = req.body?.jitsiBaseUrl !== void 0 ? String(req.body.jitsiBaseUrl).trim() : "";
        if (rawJitsiInput) {
          try {
            const parsedJitsi = new URL(rawJitsiInput);
            if (parsedJitsi.protocol !== "https:") {
              res.status(400).json({
                code: "INVALID_JITSI_URL",
                message: "Jitsi Base URL must use HTTPS (e.g., https://meet.jit.si)."
              });
              return;
            }
          } catch {
            res.status(400).json({
              code: "INVALID_JITSI_URL",
              message: "Enter a valid HTTPS Jitsi Base URL (e.g., https://meet.jit.si)."
            });
            return;
          }
        }
        const clientId = incomingClientId || prev?.clientId;
        const clientSecret = String(req.body?.clientSecret ?? "").trim() || prev?.clientSecret;
        const refreshToken = String(req.body?.refreshToken ?? "").trim() || prev?.refreshToken;
        const allowedModes = ["google_meet_manual", "google_meet", "jitsi", "manual", "webrtc_ready"];
        const rawMode = String(req.body?.videoProviderMode || prev?.videoProviderMode || "jitsi").trim();
        const videoProviderMode = allowedModes.includes(rawMode) ? rawMode : "jitsi";
        const jitsiEnabled = req.body?.jitsiEnabled !== void 0 ? Boolean(req.body.jitsiEnabled) : prev?.jitsiEnabled !== false;
        const jitsiRecordingDisabled = req.body?.jitsiRecordingDisabled !== void 0 ? Boolean(req.body.jitsiRecordingDisabled) : prev?.jitsiRecordingDisabled !== false;
        const jitsiLiveStreamingDisabled = req.body?.jitsiLiveStreamingDisabled !== void 0 ? Boolean(req.body.jitsiLiveStreamingDisabled) : prev?.jitsiLiveStreamingDisabled !== false;
        const isGoogleConnected = Boolean(clientId && !clientId.includes("@") && clientSecret && refreshToken);
        existing.google = {
          connected: isGoogleConnected,
          accountEmail: String(req.body?.accountEmail ?? prev?.accountEmail ?? "").trim(),
          calendarId: String(req.body?.calendarId ?? prev?.calendarId ?? "primary").trim() || "primary",
          clientId,
          clientSecret,
          refreshToken,
          jitsiEnabled,
          jitsiBaseUrl: rawJitsiInput ? normalizeJitsiBaseUrl(rawJitsiInput) : prev?.jitsiBaseUrl || void 0,
          jitsiRecordingDisabled,
          jitsiLiveStreamingDisabled,
          videoProviderMode,
          lastConnectedAt: isGoogleConnected ? ts : prev?.lastConnectedAt,
          updatedAt: ts
        };
      }
      serverIntegrations[hospitalId] = existing;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      res.json(buildPublicIntegrationConfig(hospitalId, access.tenantId));
    });
    app.post("/api/v1/integrations/video/test", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only Hospital Admin or Owner can test video configuration." });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      const cfg = buildPublicIntegrationConfig(hospitalId, access.tenantId).google;
      const targetProvider = String(req.body?.provider || cfg.videoProviderMode || "jitsi").trim();
      if (targetProvider === "google_meet_manual") {
        const activeCount = (serverIntegrations[hospitalId]?.doctorMeetingConfigs || []).filter(
          (c) => c.deletedAt === null && c.isActive
        ).length;
        res.json({
          ok: true,
          provider: "google_meet_manual",
          status: "ready",
          allowedDomains: ["meet.google.com"],
          message: `Doctor-Wise Manual Google Meet mode is ready (no Google OAuth or Calendar API required). Active doctor links configured: ${activeCount}.`
        });
        return;
      }
      if (targetProvider === "jitsi") {
        const candidate = String(req.body?.jitsiBaseUrl || cfg.jitsiBaseUrl || "https://meet.jit.si").trim();
        let parsed = null;
        try {
          parsed = new URL(candidate);
        } catch {
          parsed = null;
        }
        if (!parsed || parsed.protocol !== "https:") {
          res.status(400).json({
            ok: false,
            provider: "jitsi",
            status: "not_configured",
            message: "Jitsi Base URL must be a valid HTTPS URL (e.g., https://meet.jit.si)."
          });
          return;
        }
        res.json({
          ok: true,
          provider: "jitsi",
          status: cfg.jitsiEnabled === false ? "not_configured" : "ready",
          checkedUrl: normalizeJitsiBaseUrl(candidate),
          message: cfg.jitsiEnabled === false ? "Jitsi Base URL is valid, but Jitsi Meet is currently disabled. Enable Jitsi Meet and save settings." : `Jitsi Meet is ready using ${normalizeJitsiBaseUrl(candidate)}. Unique opaque rooms will be created with recording and live streaming disabled by default.`
        });
        return;
      }
      if (targetProvider === "manual") {
        res.json({
          ok: true,
          provider: "manual",
          status: "ready",
          allowedDomains: cfg.allowedMeetingDomains,
          message: `Manual Verified Meeting Link mode is ready. Allowed HTTPS domains: ${(cfg.allowedMeetingDomains || []).join(", ")}.`
        });
        return;
      }
      if (targetProvider === "google_meet") {
        if (!cfg.connected) {
          res.json({
            ok: false,
            provider: "google_meet",
            status: "not_configured",
            message: 'Google Calendar & Meet API is NOT CONNECTED. For zero-API setup, switch to "Google Meet (Doctor-Wise Manual Links)" or Jitsi Meet.'
          });
          return;
        }
        res.json({
          ok: true,
          provider: "google_meet",
          status: "ready",
          message: "Google OAuth credentials are configured on the backend. Ready to create Calendar + Meet events."
        });
        return;
      }
      res.json({
        ok: true,
        provider: "webrtc_ready",
        status: "future",
        message: "WebRTC SFU adapter is reserved for a future dedicated media server integration. Use Doctor-Wise Google Meet, Jitsi Meet, or Manual Verified Link today."
      });
    });
    const getActorName = (claims) => {
      const u = (serverDb.users || []).find((x) => x.id === claims.sub);
      return u?.fullName || claims.email || "Staff";
    };
    const getDoctorLinkAccessContext = (claims, hospitalId) => {
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        return { ok: false, message: "Access denied to this hospital." };
      }
      const tenantId = access.tenantId;
      const hospitalBranches = (serverDb.branches || []).filter(
        (b) => b.hospitalId === hospitalId && b.tenantId === tenantId && b.deletedAt === null
      );
      const hospitalBranchIds = new Set(hospitalBranches.map((b) => b.id));
      if (claims.isSuperAdmin) {
        return {
          ok: true,
          tenantId,
          isOwnerOrAdmin: false,
          isFounder: true,
          isDoctor: false,
          canManageLinks: false,
          canViewAllDoctors: true,
          canBookStatus: true,
          allowedBranchIds: new Set(hospitalBranches.map((b) => b.id)),
          roleCode: "super_admin"
        };
      }
      const mems = (serverDb.memberships || []).filter(
        (m) => m.userId === claims.sub && m.tenantId === tenantId && m.deletedAt === null && m.isActive && m.status !== "revoked"
      );
      if (mems.length === 0) {
        return { ok: false, message: "No active hospital membership found for this account." };
      }
      const roleIds = new Set(mems.flatMap((m) => m.roleIds));
      const roles = (serverDb.roles || []).filter((r) => roleIds.has(r.id) && r.deletedAt === null && r.code !== "patient_portal");
      if (roles.length === 0) {
        return { ok: false, message: "Patient accounts cannot manage doctor meeting links." };
      }
      const roleCodes = roles.map((r) => r.code);
      const perms = new Set(roles.flatMap((r) => r.permissions || []));
      const isOwnerOrAdmin = roleCodes.some((c) => ["hospital_owner", "hospital_admin", "tenant_admin"].includes(c));
      const isDoctor = roleCodes.some((c) => ["doctor", "resident"].includes(c));
      const assignedToHospital = isOwnerOrAdmin || mems.some(
        (m) => m.hospitalId === hospitalId || Array.isArray(m.allowedBranchIds) && m.allowedBranchIds.some((bid) => hospitalBranchIds.has(bid))
      );
      if (!assignedToHospital) {
        return { ok: false, message: "You are not assigned to this hospital." };
      }
      const allowedBranchIds = isOwnerOrAdmin ? new Set(hospitalBranches.map((b) => b.id)) : new Set(
        mems.flatMap((m) => [...m.allowedBranchIds || [], m.branchId].filter(Boolean)).filter((bid) => hospitalBranchIds.has(bid))
      );
      const canManageLinks = isOwnerOrAdmin || perms.has("telemedicine.approve");
      const canBookStatus = canManageLinks || perms.has("telemedicine.view") || perms.has("telemedicine.create") || perms.has("appointments.create") || isDoctor;
      const canViewAllDoctors = canManageLinks || perms.has("appointments.create") || perms.has("telemedicine.create");
      return {
        ok: true,
        tenantId,
        isOwnerOrAdmin,
        isFounder: false,
        isDoctor,
        canManageLinks,
        canViewAllDoctors,
        canBookStatus,
        allowedBranchIds,
        roleCode: roleCodes[0] || "staff"
      };
    };
    const getHospitalDoctors = (tenantId, hospitalId, branchFilterIds) => {
      const branches = (serverDb.branches || []).filter(
        (b) => b.tenantId === tenantId && b.hospitalId === hospitalId && b.deletedAt === null && b.isActive
      );
      const branchMap = new Map(branches.map((b) => [b.id, b]));
      const out = [];
      const seenDoctorBranch = /* @__PURE__ */ new Set();
      for (const mem of serverDb.memberships || []) {
        if (mem.tenantId !== tenantId || mem.deletedAt !== null || !mem.isActive || mem.status === "revoked" || mem.status === "inactive") {
          continue;
        }
        const roleIds = new Set(mem.roleIds || []);
        const isDoc = (serverDb.roles || []).some(
          (r) => roleIds.has(r.id) && r.deletedAt === null && (r.code === "doctor" || r.code === "resident")
        );
        if (!isDoc) continue;
        const user = (serverDb.users || []).find((u) => u.id === mem.userId && u.deletedAt === null && u.isActive);
        if (!user) continue;
        const hrEmp = (serverDb.hrEmployees || []).find(
          (e) => e.tenantId === tenantId && e.linkedUserId === user.id && e.deletedAt === null
        );
        if (hrEmp && hrEmp.status !== "active") continue;
        const rawDept = mem.departmentName || hrEmp?.department || user.departmentName || "General Medicine";
        const deptName = normalizeDepartmentLabel(rawDept);
        const docBranches = [...new Set([...mem.allowedBranchIds || [], mem.branchId].filter(Boolean))].filter(
          (bid) => branchMap.has(bid)
        );
        for (const bid of docBranches) {
          if (branchFilterIds && !branchFilterIds.has(bid)) continue;
          const key = `${user.id}::${bid}`;
          if (seenDoctorBranch.has(key)) continue;
          seenDoctorBranch.add(key);
          const br = branchMap.get(bid);
          out.push({
            doctorId: user.id,
            doctorName: user.fullName,
            departmentName: deptName,
            branchId: bid,
            branchName: br.name,
            allowedBranchIds: docBranches
          });
        }
      }
      return out.sort((a, b) => a.doctorName.localeCompare(b.doctorName) || a.branchName.localeCompare(b.branchName));
    };
    const findDoctorMeetingConfig = (hospitalId, tenantId, doctorId, branchId) => {
      const configs = (serverIntegrations[hospitalId]?.doctorMeetingConfigs || []).filter(
        (c) => c.deletedAt === null && c.tenantId === tenantId && c.hospitalId === hospitalId && c.doctorId === doctorId
      );
      if (configs.length === 0) return void 0;
      if (branchId) {
        const exact = configs.find((c) => c.branchId === branchId);
        if (exact) return exact;
        return void 0;
      }
      return configs.find((c) => c.isActive) || configs[0];
    };
    const evaluateDoctorMeetHostStatus = (cfg) => {
      if (!cfg || !cfg.isActive) {
        return {
          organizerAccountType: "unknown",
          hostPermissionStatus: "not_configured",
          hostPermissionMessage: cfg ? "Google Meet link is disabled." : "Google Meet link is not configured for this doctor."
        };
      }
      const docEmail = (cfg.doctorGoogleEmail || "").trim().toLowerCase();
      const orgEmail = (cfg.meetingOrganizerEmail || "").trim().toLowerCase();
      const isPersonalGmail = (email) => /@(gmail\.com|googlemail\.com)$/i.test(email);
      const organizerAccountType = !orgEmail ? "unknown" : isPersonalGmail(orgEmail) ? "personal_gmail" : "google_workspace";
      if (orgEmail && docEmail && orgEmail !== docEmail && isPersonalGmail(orgEmail)) {
        return {
          organizerAccountType: "personal_gmail",
          hostPermissionStatus: "requires_attention",
          hostPermissionMessage: `Blocker: Meeting is owned by personal Gmail (${orgEmail}), not this doctor (${docEmail}). Google does not allow co-hosts on personal Gmail, so only ${orgEmail} receives "Ask to Join" requests. Assign a Meet link created by ${docEmail}, or use a supported Google Workspace account with co-hosts.`
        };
      }
      if (orgEmail && docEmail && orgEmail === docEmail) {
        return {
          organizerAccountType,
          hostPermissionStatus: "organizer_info_available",
          hostPermissionMessage: `Organizer email matches doctor (${orgEmail}). Host permission is not API-verified; doctor must sign into Google Meet with ${orgEmail} to receive and admit "Ask to Join" requests.`
        };
      }
      if (orgEmail && docEmail && orgEmail !== docEmail && organizerAccountType === "google_workspace") {
        return {
          organizerAccountType: "google_workspace",
          hostPermissionStatus: "not_verified",
          hostPermissionMessage: `Organizer (${orgEmail}) differs from doctor (${docEmail}). Co-host admission requires a supported Google Workspace edition with this doctor added as a co-host in Google Meet. Not API-verified by HMS.`
        };
      }
      return {
        organizerAccountType,
        hostPermissionStatus: "not_verified",
        hostPermissionMessage: "Google Meet link configured, but host/co-host admission is not verified. Enter both Doctor Google Email and Meeting Organizer Email so HMS can flag personal Gmail ownership mismatches."
      };
    };
    const toPublicDoctorConfig = (doc, tenantId, hospitalId, cfg, opts) => {
      const hostInfo = evaluateDoctorMeetHostStatus(cfg);
      return {
        id: cfg?.id ?? null,
        tenantId,
        hospitalId,
        branchId: doc.branchId,
        branchName: doc.branchName,
        doctorId: doc.doctorId,
        doctorName: doc.doctorName,
        departmentName: doc.departmentName,
        provider: "google_meet_manual",
        maskedUrl: cfg ? cfg.maskedUrl : "",
        isActive: cfg ? cfg.isActive : false,
        configStatus: !cfg ? "not_configured" : cfg.isActive ? "configured" : "disabled",
        doctorGoogleEmail: cfg?.doctorGoogleEmail || void 0,
        meetingOrganizerEmail: cfg?.meetingOrganizerEmail || void 0,
        organizerAccountType: hostInfo.organizerAccountType,
        hostPermissionStatus: hostInfo.hostPermissionStatus,
        hostPermissionMessage: hostInfo.hostPermissionMessage,
        createdAt: cfg?.createdAt,
        updatedAt: cfg?.updatedAt,
        createdBy: cfg?.createdBy,
        createdByName: cfg?.createdByName,
        updatedBy: cfg?.updatedBy,
        updatedByName: cfg?.updatedByName,
        canEdit: opts.canEdit,
        canReveal: opts.canReveal && Boolean(cfg),
        canRemove: opts.canRemove && Boolean(cfg)
      };
    };
    const findOtherActiveConsultationForDoctor = (tenantId, hospitalId, doctorId, excludeTeleconsultId) => {
      return (serverDb.teleconsultSessions || []).find(
        (s) => s.deletedAt === null && s.tenantId === tenantId && s.hospitalId === hospitalId && s.doctorId === doctorId && s.id !== excludeTeleconsultId && s.status === "in_consultation"
      );
    };
    const hasOtherActiveConsultationForDoctor = (tenantId, hospitalId, doctorId, excludeTeleconsultId) => Boolean(findOtherActiveConsultationForDoctor(tenantId, hospitalId, doctorId, excludeTeleconsultId));
    const provisionUniqueJitsiRoomForSession = (params) => {
      const { hospitalId, tenantId, tc, appt } = params;
      const rec = serverIntegrations[hospitalId]?.google;
      if (rec?.jitsiEnabled === false) {
        return {
          ok: false,
          provider: "jitsi",
          message: "Video consultation (Jitsi Meet) is currently disabled in hospital settings."
        };
      }
      const existingUrl = (tc.meetingUrlEncrypted ? decryptMeetingUrl(tc.meetingUrlEncrypted, getOtpHashSecret()) : "") || (tc.meetingUrl && /^https:\/\//i.test(tc.meetingUrl) ? tc.meetingUrl : "");
      const hospRec = serverIntegrations[hospitalId] || { hospitalId, tenantId };
      const existingTokens = hospRec.consultJoinTokens || [];
      const nowMs = Date.now();
      const activeTok = [...existingTokens].reverse().find(
        (tok) => tok.teleconsultId === tc.id && tok.hospitalId === hospitalId && tok.tenantId === tenantId && !tok.revokedAt && Date.parse(tok.expiresAt) > nowMs
      );
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const expiryHours = Math.max(1, Math.min(168, Number(hospRec.whatsapp?.consultLinkExpiryHours) || 24));
      const expiresAt = activeTok?.expiresAt || new Date(Date.now() + expiryHours * 60 * 60 * 1e3).toISOString();
      const origin = params.origin || "";
      if (existingUrl && tc.videoProvider !== "google_meet_manual") {
        const provider = tc.videoProvider && tc.videoProvider !== "browser_room" ? tc.videoProvider : "jitsi";
        const encryptedUrl2 = tc.meetingUrlEncrypted || encryptMeetingUrl(existingUrl, getOtpHashSecret());
        let consultJoinUrl2 = tc.consultJoinUrl || "";
        let patientJoinUrl2 = "";
        if (!activeTok || !consultJoinUrl2) {
          const opaqueJoinToken2 = generateOpaqueConsultToken();
          const tokenHash2 = crypto8.createHash("sha256").update(opaqueJoinToken2, "utf8").digest("hex");
          existingTokens.push({
            id: `cjt-${crypto8.randomUUID().slice(0, 12)}`,
            tokenHash: tokenHash2,
            tenantId,
            hospitalId,
            branchId: tc.branchId || appt?.branchId || "",
            teleconsultId: tc.id,
            appointmentId: tc.appointmentId || appt?.id || "",
            patientId: tc.patientId || appt?.patientId,
            patientName: String(tc.patientName || appt?.patientName || "Patient").trim().slice(0, 80),
            doctorId: tc.doctorId || appt?.doctorId,
            doctorName: tc.doctorName || appt?.doctorName || "Consultant Doctor",
            departmentName: normalizeDepartmentLabel(tc.departmentName || appt?.departmentName || CANONICAL_TELEMEDICINE_LABEL),
            appointmentCode: tc.roomCode || (appt?.id ? appt.id.slice(-8).toUpperCase() : void 0) || tc.appointmentId || "CONSULT",
            appointmentDate: tc.scheduledDate || appt?.appointmentDate || ts.slice(0, 10),
            slotTime: tc.slotTime || appt?.slotTime || "09:00",
            provider,
            encryptedMeetingUrl: encryptedUrl2,
            recordingDisabledByDefault: true,
            expiresAt,
            createdAt: ts,
            auditEvents: []
          });
          hospRec.consultJoinTokens = existingTokens.slice(-500);
          serverIntegrations[hospitalId] = hospRec;
          writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
          consultJoinUrl2 = `${origin}/consult/join/${opaqueJoinToken2}`;
          patientJoinUrl2 = `${origin}/teleconsult/patient/${opaqueJoinToken2}`;
          tc.consultJoinUrl = consultJoinUrl2;
          tc.meetingUrlEncrypted = encryptedUrl2;
          tc.meetingUrl = existingUrl;
          tc.meetingProviderStatus = "created";
          tc.meetingRoomStatus = "ready";
          tc.meetingProviderError = void 0;
          tc.roomLastError = void 0;
          tc.updatedAt = ts;
          tc.version = (tc.version || 1) + 1;
          persistServerState("video-meeting-reuse", /* @__PURE__ */ new Set([tenantId]), false);
        } else {
          const decryptedActive = decryptMeetingUrl(activeTok.encryptedMeetingUrl, getOtpHashSecret());
          const decryptedTc = tc.meetingUrlEncrypted ? decryptMeetingUrl(tc.meetingUrlEncrypted, getOtpHashSecret()) : null;
          if (!decryptedActive || !decryptedTc) {
            const refreshedEncrypted = encryptMeetingUrl(existingUrl, getOtpHashSecret());
            if (!decryptedActive) {
              activeTok.encryptedMeetingUrl = refreshedEncrypted;
              hospRec.consultJoinTokens = existingTokens.slice(-500);
              serverIntegrations[hospitalId] = hospRec;
              writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
            }
            if (!decryptedTc) {
              tc.meetingUrlEncrypted = refreshedEncrypted;
              tc.updatedAt = ts;
              tc.version = (tc.version || 1) + 1;
              persistServerState("video-meeting-reencrypt", /* @__PURE__ */ new Set([tenantId]), false);
            }
          }
          const tokPart = consultJoinUrl2.split("/").pop() || "";
          patientJoinUrl2 = tokPart ? `${origin}/teleconsult/patient/${tokPart}` : "";
        }
        return {
          ok: true,
          provider,
          meetingId: tc.meetingId,
          meetingUrl: existingUrl,
          maskedUrl: maskMeetingUrl(existingUrl),
          consultJoinUrl: consultJoinUrl2,
          patientJoinUrl: patientJoinUrl2,
          expiresAt,
          message: "Appointment video room is ready."
        };
      }
      const startIso = `${tc.scheduledDate || appt?.appointmentDate || ts.slice(0, 10)}T${tc.slotTime || appt?.slotTime || "09:00"}:00+05:30`;
      const created = createJitsiMeeting(
        {
          hospitalId,
          teleconsultId: tc.id,
          appointmentId: tc.roomCode || tc.appointmentId || appt?.id || tc.id,
          summary: `TAQVION Video Consultation [${tc.roomCode || tc.appointmentId || tc.id}]`,
          description: "Online medical consultation via TAQVION HMS",
          startIso,
          durationMinutes: 20,
          attendeeEmails: []
        },
        rec?.jitsiBaseUrl
      );
      if (!created.ok || !created.meetingUrl) {
        return {
          ok: false,
          provider: "jitsi",
          message: created.errorMessage || "Unable to prepare the video consultation room right now."
        };
      }
      const encryptedUrl = encryptMeetingUrl(created.meetingUrl, getOtpHashSecret());
      for (const tok of existingTokens) {
        if (tok.teleconsultId === tc.id && !tok.revokedAt) {
          tok.revokedAt = ts;
        }
      }
      const opaqueJoinToken = generateOpaqueConsultToken();
      const tokenHash = crypto8.createHash("sha256").update(opaqueJoinToken, "utf8").digest("hex");
      existingTokens.push({
        id: `cjt-${crypto8.randomUUID().slice(0, 12)}`,
        tokenHash,
        tenantId,
        hospitalId,
        branchId: tc.branchId || appt?.branchId || "",
        teleconsultId: tc.id,
        appointmentId: tc.appointmentId || appt?.id || "",
        patientId: tc.patientId || appt?.patientId,
        patientName: String(tc.patientName || appt?.patientName || "Patient").trim().slice(0, 80),
        doctorId: tc.doctorId || appt?.doctorId,
        doctorName: tc.doctorName || appt?.doctorName || "Consultant Doctor",
        departmentName: normalizeDepartmentLabel(tc.departmentName || appt?.departmentName || CANONICAL_TELEMEDICINE_LABEL),
        appointmentCode: tc.roomCode || (appt?.id ? appt.id.slice(-8).toUpperCase() : void 0) || tc.appointmentId || "CONSULT",
        appointmentDate: tc.scheduledDate || appt?.appointmentDate || ts.slice(0, 10),
        slotTime: tc.slotTime || appt?.slotTime || "09:00",
        provider: "jitsi",
        encryptedMeetingUrl: encryptedUrl,
        recordingDisabledByDefault: true,
        expiresAt,
        createdAt: ts,
        auditEvents: []
      });
      hospRec.consultJoinTokens = existingTokens.slice(-500);
      serverIntegrations[hospitalId] = hospRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      const consultJoinUrl = `${origin}/consult/join/${opaqueJoinToken}`;
      const patientJoinUrl = `${origin}/teleconsult/patient/${opaqueJoinToken}`;
      tc.videoProvider = "jitsi";
      tc.meetingId = created.meetingId;
      tc.meetingUrl = created.meetingUrl;
      tc.meetingUrlEncrypted = encryptedUrl;
      tc.consultJoinUrl = consultJoinUrl;
      tc.linkVersion = (tc.linkVersion || 0) + 1;
      tc.meetingExpiresAt = expiresAt;
      tc.meetingCancelledAt = void 0;
      tc.meetingProviderStatus = "created";
      tc.meetingRoomStatus = "ready";
      tc.meetingProviderError = void 0;
      tc.roomLastError = void 0;
      tc.updatedAt = ts;
      tc.version = (tc.version || 1) + 1;
      persistServerState("video-meeting-auto", /* @__PURE__ */ new Set([tenantId]), false);
      return {
        ok: true,
        provider: "jitsi",
        meetingId: created.meetingId,
        meetingUrl: created.meetingUrl,
        maskedUrl: maskMeetingUrl(created.meetingUrl),
        consultJoinUrl,
        patientJoinUrl,
        expiresAt,
        message: "Appointment video room is ready."
      };
    };
    const resolveDoctorMeeting = (params) => {
      const tc = params.teleconsultId ? (serverDb.teleconsultSessions || []).find(
        (s) => s.deletedAt === null && (s.id === params.teleconsultId || s.appointmentId === params.teleconsultId)
      ) : void 0;
      const appt = params.appointmentId ? (serverDb.appointments || []).find((a) => a.id === params.appointmentId && a.deletedAt === null) : tc?.appointmentId ? (serverDb.appointments || []).find((a) => a.id === tc.appointmentId && a.deletedAt === null) : void 0;
      const resolveDoctorIds = (tenantId, idOrUserId) => {
        const ids = /* @__PURE__ */ new Set();
        if (!idOrUserId) return ids;
        ids.add(idOrUserId);
        for (const emp of serverDb.hrEmployees || []) {
          if (emp.tenantId !== tenantId || emp.deletedAt !== null) continue;
          if (emp.linkedUserId === idOrUserId) ids.add(emp.id);
          else if (emp.id === idOrUserId && emp.linkedUserId) ids.add(emp.linkedUserId);
        }
        return ids;
      };
      const resolveFamilyPatientIds = (tenantId, hospitalId, patientId) => {
        const allowed = /* @__PURE__ */ new Set();
        if (!patientId) return allowed;
        const primary = (serverDb.patients || []).find(
          (p) => p.id === patientId && p.tenantId === tenantId && p.hospitalId === hospitalId && p.deletedAt === null && !p.mergedIntoPatientId
        );
        if (!primary) return allowed;
        const primaryMob10 = normalizeIndianMobile(primary.mobile || "").mobile10;
        for (const p of serverDb.patients || []) {
          if (p.tenantId !== tenantId || p.hospitalId !== hospitalId || p.deletedAt !== null || p.mergedIntoPatientId) {
            continue;
          }
          if (p.id === primary.id || primaryMob10 && normalizeIndianMobile(p.mobile || "").mobile10 === primaryMob10) {
            allowed.add(p.id);
          }
        }
        return allowed;
      };
      const hasMinorGuardianConsent = (tenantId, patientId) => {
        if (!patientId) return false;
        const pat = (serverDb.patients || []).find((p) => p.id === patientId && p.tenantId === tenantId && p.deletedAt === null);
        if (!pat) return false;
        if (pat.ageYears >= 18) return true;
        if (!pat.guardianName?.trim()) return false;
        return (serverDb.consents || []).some(
          (c) => c.tenantId === tenantId && c.patientId === pat.id && (c.consentType === "treatment" || c.consentType === "data_sharing") && c.status === "active" && c.deletedAt === null
        );
      };
      if (tc && (tc.tenantId !== params.tenantId || tc.hospitalId !== params.hospitalId)) {
        console.warn("[teleconsult-auth]", {
          appointmentFound: Boolean(appt),
          consultationFound: true,
          activeRole: params.actorRole,
          doctorProfileResolved: false,
          patientProfileResolved: false,
          assignedDoctorMatches: false,
          linkedPatientMatches: false,
          tenantMatches: false,
          allowed: false,
          reason: "cross_hospital_or_tenant"
        });
        appendServerAudit(
          { userId: params.actorUserId, userName: params.actorName, actorRole: params.actorRole, tenantId: params.tenantId, hospitalId: params.hospitalId },
          "access_denied",
          "telemedicine",
          params.teleconsultId || params.appointmentId || "meeting",
          "Blocked cross-hospital meeting resolution attempt"
        );
        return {
          ok: false,
          status: 403,
          provider: "google_meet_manual",
          state: "forbidden",
          message: "You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.",
          recordingDisabledByDefault: true
        };
      }
      if (appt && (appt.tenantId !== params.tenantId || appt.hospitalId && appt.hospitalId !== params.hospitalId)) {
        return {
          ok: false,
          status: 403,
          provider: "google_meet_manual",
          state: "forbidden",
          message: "You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.",
          recordingDisabledByDefault: true
        };
      }
      const effectiveDoctorId = tc?.doctorId || appt?.doctorId || params.doctorId;
      const effectiveBranchId = params.branchId || tc?.branchId || appt?.branchId;
      if (params.actorRole === "patient") {
        if (!tc && !appt) {
          return {
            ok: false,
            status: 403,
            provider: "google_meet_manual",
            state: "forbidden",
            message: "Appointment record required for patient access.",
            recordingDisabledByDefault: true
          };
        }
        const linkedPatientId = tc?.patientId || appt?.patientId;
        const allowedFamily = resolveFamilyPatientIds(params.tenantId, params.hospitalId, params.patientId);
        if (!linkedPatientId || !allowedFamily.has(linkedPatientId)) {
          console.warn("[teleconsult-auth]", {
            appointmentFound: Boolean(appt),
            consultationFound: Boolean(tc),
            activeRole: params.actorRole,
            doctorProfileResolved: false,
            patientProfileResolved: allowedFamily.size > 0,
            assignedDoctorMatches: false,
            linkedPatientMatches: false,
            tenantMatches: true,
            allowed: false,
            reason: "patient_mismatch"
          });
          return {
            ok: false,
            status: 403,
            provider: "google_meet_manual",
            state: "forbidden",
            message: "You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.",
            recordingDisabledByDefault: true
          };
        }
        if (!hasMinorGuardianConsent(params.tenantId, linkedPatientId)) {
          console.warn("[teleconsult-auth]", {
            appointmentFound: Boolean(appt),
            consultationFound: Boolean(tc),
            activeRole: params.actorRole,
            doctorProfileResolved: false,
            patientProfileResolved: true,
            assignedDoctorMatches: false,
            linkedPatientMatches: true,
            tenantMatches: true,
            allowed: false,
            reason: "minor_guardian_consent_missing"
          });
          return {
            ok: false,
            status: 403,
            provider: "google_meet_manual",
            state: "forbidden",
            message: "Active guardian consent is required before joining this minor patient consultation. Please contact hospital reception.",
            recordingDisabledByDefault: true
          };
        }
      } else if (params.actorRole === "doctor") {
        const actorDocIds = resolveDoctorIds(params.tenantId, params.actorUserId);
        const doctorMatches = actorDocIds.has(effectiveDoctorId) || (appt?.doctorId ? actorDocIds.has(appt.doctorId) : false);
        if (!doctorMatches) {
          console.warn("[teleconsult-auth]", {
            appointmentFound: Boolean(appt),
            consultationFound: Boolean(tc),
            activeRole: params.actorRole,
            doctorProfileResolved: true,
            patientProfileResolved: false,
            assignedDoctorMatches: false,
            linkedPatientMatches: false,
            tenantMatches: true,
            allowed: false,
            reason: "assigned_doctor_mismatch"
          });
          return {
            ok: false,
            status: 403,
            provider: "google_meet_manual",
            state: "forbidden",
            message: "You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.",
            recordingDisabledByDefault: true
          };
        }
      }
      const effectiveStatus = tc?.status || appt?.status;
      if (effectiveStatus === "cancelled" || effectiveStatus === "completed" || effectiveStatus === "no_show") {
        return {
          ok: false,
          status: 410,
          provider: tc?.videoProvider && tc.videoProvider !== "browser_room" ? tc.videoProvider : "google_meet_manual",
          state: "closed",
          message: `This consultation is ${effectiveStatus.replace("_", " ")} and cannot be joined.`,
          recordingDisabledByDefault: true
        };
      }
      const cfg = findDoctorMeetingConfig(params.hospitalId, params.tenantId, effectiveDoctorId, effectiveBranchId);
      const hospVideoMode = serverIntegrations[params.hospitalId]?.google?.videoProviderMode || (process.env.DEFAULT_VIDEO_PROVIDER || "").trim() || "";
      const prefersGoogleMeet = hospVideoMode === "google_meet_manual" || hospVideoMode === "google_meet" || tc?.videoProvider === "google_meet_manual" || tc?.videoProvider === "google_meet";
      if (!cfg && tc && !prefersGoogleMeet) {
        const provisioned = provisionUniqueJitsiRoomForSession({
          hospitalId: params.hospitalId,
          tenantId: params.tenantId,
          tc,
          appt,
          origin: params.origin
        });
        if (provisioned.ok && provisioned.meetingUrl) {
          return {
            ok: true,
            status: 200,
            provider: provisioned.provider,
            meetingId: provisioned.meetingId,
            consultJoinUrl: provisioned.consultJoinUrl,
            state: "ready",
            meetingUrl: provisioned.meetingUrl,
            maskedUrl: provisioned.maskedUrl,
            message: provisioned.message,
            recordingDisabledByDefault: true
          };
        }
        return {
          ok: false,
          status: 422,
          provider: provisioned.provider,
          state: "not_configured",
          message: provisioned.message,
          recordingDisabledByDefault: true
        };
      }
      if (!cfg) {
        return {
          ok: false,
          status: 422,
          provider: "google_meet_manual",
          state: "not_configured",
          message: "Google Meet link is not configured for this doctor.",
          recordingDisabledByDefault: true
        };
      }
      if (!cfg.isActive) {
        return {
          ok: false,
          status: 422,
          provider: "google_meet_manual",
          state: "disabled",
          configId: cfg.id,
          maskedUrl: cfg.maskedUrl,
          message: "This doctor Google Meet link is currently disabled by hospital administration.",
          recordingDisabledByDefault: true
        };
      }
      if (params.actorRole === "patient" && hasOtherActiveConsultationForDoctor(params.tenantId, params.hospitalId, effectiveDoctorId, tc?.id)) {
        return {
          ok: true,
          status: 200,
          provider: "google_meet_manual",
          configId: cfg.id,
          state: "waiting_previous_consultation",
          message: "The doctor is currently completing another patient consultation. Please stay in the HMS virtual waiting room \u2014 your Google Meet link will unlock when the doctor admits you.",
          recordingDisabledByDefault: true
        };
      }
      if (params.actorRole === "patient" && !params.allowBeforeStart && tc && tc.status !== "in_consultation") {
        return {
          ok: true,
          status: 200,
          provider: "google_meet_manual",
          configId: cfg.id,
          state: "waiting_for_doctor",
          message: "You are in the HMS virtual waiting room. Please wait for your doctor to start the consultation and admit you.",
          recordingDisabledByDefault: true
        };
      }
      const decrypted = decryptMeetingUrl(cfg.meetingUrlEncrypted, getOtpHashSecret());
      if (!decrypted) {
        return {
          ok: false,
          status: 500,
          provider: "google_meet_manual",
          state: "not_configured",
          configId: cfg.id,
          message: "Unable to decrypt doctor Google Meet link. Please ask Hospital Admin to save the link again.",
          recordingDisabledByDefault: true
        };
      }
      const recheck = validateGoogleMeetUrl(decrypted);
      if (!recheck.valid || !recheck.normalizedUrl) {
        return {
          ok: false,
          status: 422,
          provider: "google_meet_manual",
          state: "not_configured",
          configId: cfg.id,
          message: "Configured Google Meet URL failed validation. Please ask Hospital Admin to update it.",
          recordingDisabledByDefault: true
        };
      }
      appendServerAudit(
        {
          userId: params.actorUserId,
          userName: params.actorName,
          actorRole: params.actorRole,
          tenantId: params.tenantId,
          hospitalId: params.hospitalId,
          branchId: effectiveBranchId
        },
        "update",
        "telemedicine",
        tc?.id || cfg.id,
        `Resolved doctor-wise Google Meet configuration (${cfg.maskedUrl}) for ${params.actorRole}`
      );
      return {
        ok: true,
        status: 200,
        provider: "google_meet_manual",
        configId: cfg.id,
        state: "ready",
        meetingUrl: recheck.normalizedUrl,
        maskedUrl: cfg.maskedUrl,
        message: "Doctor Google Meet link is ready. Google Meet host admission controls apply inside Meet.",
        recordingDisabledByDefault: true
      };
    };
    app.get("/api/v1/telemedicine/doctor-meeting-links", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || "").trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok) {
        res.status(403).json({ code: "FORBIDDEN", message: ctx.message });
        return;
      }
      if (!ctx.canViewAllDoctors && !ctx.isDoctor) {
        res.status(403).json({ code: "FORBIDDEN", message: "You do not have permission to view doctor meeting configurations." });
        return;
      }
      const branchIdParam = String(req.query.branchId || "").trim();
      if (branchIdParam && !ctx.allowedBranchIds.has(branchIdParam)) {
        res.status(403).json({ code: "BRANCH_ACCESS_DENIED", message: "You do not have access to this branch." });
        return;
      }
      const branchFilter = branchIdParam ? /* @__PURE__ */ new Set([branchIdParam]) : ctx.allowedBranchIds;
      const allHospitalDocs = getHospitalDoctors(ctx.tenantId, hospitalId, branchFilter);
      const visibleDocs = ctx.canViewAllDoctors ? allHospitalDocs : allHospitalDocs.filter((d) => d.doctorId === claims.sub);
      const departments = Array.from(new Set(visibleDocs.map((d) => d.departmentName))).sort();
      const branches = (serverDb.branches || []).filter((b) => b.tenantId === ctx.tenantId && b.hospitalId === hospitalId && b.deletedAt === null && ctx.allowedBranchIds.has(b.id)).map((b) => ({ id: b.id, name: b.name }));
      let rows = visibleDocs.map((doc) => {
        const cfg = findDoctorMeetingConfig(hospitalId, ctx.tenantId, doc.doctorId, doc.branchId);
        const isSelfDoctor = ctx.isDoctor && doc.doctorId === claims.sub;
        return toPublicDoctorConfig(doc, ctx.tenantId, hospitalId, cfg, {
          canEdit: ctx.canManageLinks,
          canReveal: ctx.canManageLinks || isSelfDoctor,
          canRemove: ctx.canManageLinks
        });
      });
      const summary = {
        totalDoctors: rows.length,
        configuredCount: rows.filter((r) => r.configStatus === "configured").length,
        disabledCount: rows.filter((r) => r.configStatus === "disabled").length,
        notConfiguredCount: rows.filter((r) => r.configStatus === "not_configured").length
      };
      const search = String(req.query.search || "").trim().toLowerCase();
      const deptFilter = String(req.query.department || "").trim().toLowerCase();
      const statusFilter = String(req.query.status || "").trim().toLowerCase();
      if (search) {
        rows = rows.filter(
          (r) => r.doctorName.toLowerCase().includes(search) || r.doctorId.toLowerCase().includes(search) || r.departmentName.toLowerCase().includes(search)
        );
      }
      if (deptFilter && deptFilter !== "all") {
        rows = rows.filter((r) => r.departmentName.toLowerCase() === deptFilter);
      }
      if (statusFilter && statusFilter !== "all") {
        rows = rows.filter((r) => r.configStatus === statusFilter);
      }
      res.json({
        ok: true,
        hospitalId,
        branchId: branchIdParam || void 0,
        canManageLinks: ctx.canManageLinks,
        doctors: rows,
        departments,
        branches,
        summary
      });
    });
    app.get("/api/v1/telemedicine/doctor-meeting-links/status", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || "").trim();
      const branchId = String(req.query.branchId || "").trim() || void 0;
      const doctorId = String(req.query.doctorId || "").trim();
      if (!doctorId) {
        res.status(400).json({ code: "DOCTOR_ID_REQUIRED", message: "doctorId is required." });
        return;
      }
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok || !ctx.canBookStatus) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to check doctor meeting status." });
        return;
      }
      if (branchId && !ctx.allowedBranchIds.has(branchId)) {
        res.status(403).json({ code: "BRANCH_ACCESS_DENIED", message: "You do not have access to this branch." });
        return;
      }
      const docInfo = getHospitalDoctors(ctx.tenantId, hospitalId, branchId ? /* @__PURE__ */ new Set([branchId]) : ctx.allowedBranchIds).find(
        (d) => d.doctorId === doctorId
      );
      if (!docInfo) {
        res.status(404).json({ code: "DOCTOR_NOT_FOUND", message: "Doctor not found in this hospital/branch." });
        return;
      }
      const cfg = findDoctorMeetingConfig(hospitalId, ctx.tenantId, doctorId, docInfo.branchId);
      const configured = Boolean(cfg);
      const isActive = Boolean(cfg?.isActive);
      const configStatus = !cfg ? "not_configured" : cfg.isActive ? "configured" : "disabled";
      const roomStatus = !cfg ? "not_configured" : cfg.isActive ? "ready" : "disabled";
      const message = !cfg ? "Google Meet link is not configured for this doctor." : !cfg.isActive ? "Google Meet link for this doctor is currently disabled." : evaluateDoctorMeetHostStatus(cfg).hostPermissionMessage;
      res.json({
        doctorId: docInfo.doctorId,
        doctorName: docInfo.doctorName,
        departmentName: docInfo.departmentName,
        branchId: docInfo.branchId,
        provider: "google_meet_manual",
        providerLabel: "Google Meet",
        configured,
        isActive,
        configStatus,
        roomStatus,
        message,
        canConfigure: ctx.canManageLinks
      });
    });
    app.get("/api/v1/telemedicine/doctor-meeting-links/:doctorId/reveal", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || "").trim();
      const branchId = String(req.query.branchId || "").trim() || void 0;
      const doctorId = String(req.params.doctorId || "").trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok) {
        res.status(403).json({ code: "FORBIDDEN", message: ctx.message });
        return;
      }
      const isSelfDoctor = ctx.isDoctor && doctorId === claims.sub;
      if (!ctx.canManageLinks && !isSelfDoctor) {
        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId },
          "access_denied",
          "telemedicine",
          doctorId,
          "Blocked unauthorized attempt to reveal doctor Google Meet URL"
        );
        res.status(403).json({ code: "FORBIDDEN", message: "You do not have permission to view this doctor Google Meet link." });
        return;
      }
      if (branchId && !ctx.allowedBranchIds.has(branchId)) {
        res.status(403).json({ code: "BRANCH_ACCESS_DENIED", message: "You do not have access to this branch." });
        return;
      }
      const cfg = findDoctorMeetingConfig(hospitalId, ctx.tenantId, doctorId, branchId);
      if (!cfg) {
        res.status(404).json({ code: "NOT_FOUND", message: "Google Meet link is not configured for this doctor." });
        return;
      }
      const decrypted = decryptMeetingUrl(cfg.meetingUrlEncrypted, getOtpHashSecret());
      if (!decrypted) {
        res.status(500).json({ code: "DECRYPT_FAILED", message: "Unable to read stored meeting URL. Please re-save it." });
        return;
      }
      res.json({
        ok: true,
        meetingUrl: decrypted,
        maskedUrl: cfg.maskedUrl,
        isActive: cfg.isActive
      });
    });
    app.post("/api/v1/telemedicine/doctor-meeting-links", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok || !ctx.canManageLinks) {
        res.status(403).json({
          code: "FORBIDDEN",
          message: "Only Hospital Owner, Hospital Admin, or Reception with explicit link-management permission can configure doctor Google Meet links."
        });
        return;
      }
      const doctorId = String(req.body?.doctorId || "").trim();
      const rawUrl = String(req.body?.meetingUrl || "").trim();
      const requestedBranchId = String(req.body?.branchId || "").trim();
      const isActive = req.body?.isActive !== void 0 ? Boolean(req.body.isActive) : true;
      const doctorGoogleEmailRaw = req.body?.doctorGoogleEmail !== void 0 ? String(req.body.doctorGoogleEmail || "").trim().toLowerCase() : void 0;
      const meetingOrganizerEmailRaw = req.body?.meetingOrganizerEmail !== void 0 ? String(req.body.meetingOrganizerEmail || "").trim().toLowerCase() : void 0;
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (doctorGoogleEmailRaw && !emailRegex.test(doctorGoogleEmailRaw)) {
        res.status(400).json({ code: "INVALID_DOCTOR_EMAIL", message: "Enter a valid Doctor Google Email address." });
        return;
      }
      if (meetingOrganizerEmailRaw && !emailRegex.test(meetingOrganizerEmailRaw)) {
        res.status(400).json({ code: "INVALID_ORGANIZER_EMAIL", message: "Enter a valid Meeting Organizer Email address." });
        return;
      }
      if (!doctorId) {
        res.status(400).json({ code: "DOCTOR_ID_REQUIRED", message: "Select a doctor." });
        return;
      }
      const validation = validateGoogleMeetUrl(rawUrl);
      if (!validation.valid || !validation.normalizedUrl || !validation.maskedUrl) {
        res.status(400).json({
          code: "INVALID_GOOGLE_MEET_URL",
          message: validation.reason || "Enter a valid HTTPS Google Meet link (e.g., https://meet.google.com/abc-defg-hij)."
        });
        return;
      }
      const branchFilter = requestedBranchId ? /* @__PURE__ */ new Set([requestedBranchId]) : ctx.allowedBranchIds;
      if (requestedBranchId && !ctx.allowedBranchIds.has(requestedBranchId)) {
        res.status(403).json({ code: "BRANCH_ACCESS_DENIED", message: "You do not have access to this branch." });
        return;
      }
      const docInfo = getHospitalDoctors(ctx.tenantId, hospitalId, branchFilter).find((d) => d.doctorId === doctorId);
      if (!docInfo) {
        res.status(404).json({ code: "DOCTOR_NOT_FOUND", message: "Selected active doctor was not found in this hospital/branch." });
        return;
      }
      const hospRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: ctx.tenantId };
      const list = hospRec.doctorMeetingConfigs || [];
      const urlHash = hashMeetingUrlForUniqueness(validation.normalizedUrl, getOtpHashSecret());
      const duplicate = list.find(
        (c) => c.deletedAt === null && c.isActive && c.hospitalId === hospitalId && c.urlHash === urlHash && c.doctorId !== doctorId
      );
      if (duplicate && isActive) {
        res.status(409).json({
          code: "DUPLICATE_MEETING_URL",
          message: `This Google Meet link is already assigned to ${duplicate.doctorName}. Each doctor must have a unique Google Meet link to prevent consultation overlap.`
        });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const actorName = getActorName(claims);
      const encrypted = encryptMeetingUrl(validation.normalizedUrl, getOtpHashSecret());
      const existing = list.find(
        (c) => c.deletedAt === null && c.tenantId === ctx.tenantId && c.hospitalId === hospitalId && c.branchId === docInfo.branchId && c.doctorId === docInfo.doctorId
      );
      let saved;
      if (existing) {
        existing.doctorName = docInfo.doctorName;
        existing.departmentName = docInfo.departmentName;
        existing.meetingUrlEncrypted = encrypted;
        existing.urlHash = urlHash;
        existing.maskedUrl = validation.maskedUrl;
        existing.isActive = isActive;
        if (doctorGoogleEmailRaw !== void 0) existing.doctorGoogleEmail = doctorGoogleEmailRaw || void 0;
        if (meetingOrganizerEmailRaw !== void 0) existing.meetingOrganizerEmail = meetingOrganizerEmailRaw || void 0;
        existing.updatedAt = ts;
        existing.updatedBy = claims.sub;
        existing.updatedByName = actorName;
        saved = existing;
        appendServerAudit(
          { userId: claims.sub, userName: actorName, actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId, branchId: docInfo.branchId },
          "update",
          "telemedicine",
          saved.id,
          `Updated doctor Google Meet config for ${docInfo.doctorName} (${saved.maskedUrl}, Active=${isActive})`
        );
      } else {
        saved = {
          id: `dmc-${crypto8.randomUUID().slice(0, 12)}`,
          tenantId: ctx.tenantId,
          hospitalId,
          branchId: docInfo.branchId,
          doctorId: docInfo.doctorId,
          doctorName: docInfo.doctorName,
          departmentName: docInfo.departmentName,
          provider: "google_meet_manual",
          meetingUrlEncrypted: encrypted,
          urlHash,
          maskedUrl: validation.maskedUrl,
          isActive,
          doctorGoogleEmail: doctorGoogleEmailRaw || void 0,
          meetingOrganizerEmail: meetingOrganizerEmailRaw || void 0,
          createdAt: ts,
          createdBy: claims.sub,
          createdByName: actorName,
          updatedAt: ts,
          updatedBy: claims.sub,
          updatedByName: actorName,
          deletedAt: null
        };
        list.push(saved);
        appendServerAudit(
          { userId: claims.sub, userName: actorName, actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId, branchId: docInfo.branchId },
          "create",
          "telemedicine",
          saved.id,
          `Created doctor Google Meet config for ${docInfo.doctorName} (${saved.maskedUrl}, Active=${isActive})`
        );
      }
      hospRec.doctorMeetingConfigs = list;
      serverIntegrations[hospitalId] = hospRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      persistServerState("doctor-meeting-link", /* @__PURE__ */ new Set([ctx.tenantId]), false);
      res.json({
        ok: true,
        config: toPublicDoctorConfig(docInfo, ctx.tenantId, hospitalId, saved, {
          canEdit: true,
          canReveal: true,
          canRemove: true
        })
      });
    });
    app.patch("/api/v1/telemedicine/doctor-meeting-links/:configId/toggle", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok || !ctx.canManageLinks) {
        res.status(403).json({ code: "FORBIDDEN", message: "You do not have permission to update doctor Google Meet links." });
        return;
      }
      const configId = String(req.params.configId || "").trim();
      const hospRec = serverIntegrations[hospitalId];
      const cfg = (hospRec?.doctorMeetingConfigs || []).find(
        (c) => c.id === configId && c.deletedAt === null && c.tenantId === ctx.tenantId && c.hospitalId === hospitalId
      );
      if (!cfg) {
        res.status(404).json({ code: "NOT_FOUND", message: "Doctor meeting configuration not found." });
        return;
      }
      if (!ctx.allowedBranchIds.has(cfg.branchId)) {
        res.status(403).json({ code: "BRANCH_ACCESS_DENIED", message: "You do not have access to this branch." });
        return;
      }
      const nextActive = Boolean(req.body?.isActive);
      if (nextActive) {
        const dup = (hospRec.doctorMeetingConfigs || []).find(
          (c) => c.id !== cfg.id && c.deletedAt === null && c.isActive && c.urlHash === cfg.urlHash && c.doctorId !== cfg.doctorId
        );
        if (dup) {
          res.status(409).json({
            code: "DUPLICATE_MEETING_URL",
            message: `Cannot re-enable: this Google Meet link is now assigned to ${dup.doctorName}.`
          });
          return;
        }
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const actorName = getActorName(claims);
      cfg.isActive = nextActive;
      cfg.updatedAt = ts;
      cfg.updatedBy = claims.sub;
      cfg.updatedByName = actorName;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      appendServerAudit(
        { userId: claims.sub, userName: actorName, actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId, branchId: cfg.branchId },
        "update",
        "telemedicine",
        cfg.id,
        `${nextActive ? "Enabled" : "Disabled"} doctor Google Meet config for ${cfg.doctorName} (${cfg.maskedUrl})`
      );
      persistServerState("doctor-meeting-link-toggle", /* @__PURE__ */ new Set([ctx.tenantId]), false);
      const branch = (serverDb.branches || []).find((b) => b.id === cfg.branchId);
      res.json({
        ok: true,
        config: toPublicDoctorConfig(
          {
            doctorId: cfg.doctorId,
            doctorName: cfg.doctorName,
            departmentName: cfg.departmentName,
            branchId: cfg.branchId,
            branchName: branch?.name || cfg.branchId
          },
          ctx.tenantId,
          hospitalId,
          cfg,
          { canEdit: true, canReveal: true, canRemove: true }
        )
      });
    });
    app.delete("/api/v1/telemedicine/doctor-meeting-links/:configId", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || req.body?.hospitalId || claims.hospitalId || "").trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok || !ctx.canManageLinks) {
        res.status(403).json({ code: "FORBIDDEN", message: "You do not have permission to remove doctor Google Meet links." });
        return;
      }
      const configId = String(req.params.configId || "").trim();
      const hospRec = serverIntegrations[hospitalId];
      const cfg = (hospRec?.doctorMeetingConfigs || []).find(
        (c) => c.id === configId && c.deletedAt === null && c.tenantId === ctx.tenantId && c.hospitalId === hospitalId
      );
      if (!cfg) {
        res.status(404).json({ code: "NOT_FOUND", message: "Doctor meeting configuration not found." });
        return;
      }
      if (!ctx.allowedBranchIds.has(cfg.branchId)) {
        res.status(403).json({ code: "BRANCH_ACCESS_DENIED", message: "You do not have access to this branch." });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const actorName = getActorName(claims);
      cfg.isActive = false;
      cfg.deletedAt = ts;
      cfg.updatedAt = ts;
      cfg.updatedBy = claims.sub;
      cfg.updatedByName = actorName;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      appendServerAudit(
        { userId: claims.sub, userName: actorName, actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId, branchId: cfg.branchId },
        "update",
        "telemedicine",
        cfg.id,
        `Removed doctor Google Meet config for ${cfg.doctorName} (${cfg.maskedUrl})`
      );
      persistServerState("doctor-meeting-link-delete", /* @__PURE__ */ new Set([ctx.tenantId]), false);
      res.json({ ok: true, removed: true });
    });
    app.post("/api/v1/telemedicine/meetings/resolve", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const teleconsultId = String(req.body?.teleconsultId || "").trim();
      const appointmentId = String(req.body?.appointmentId || "").trim() || void 0;
      if (!teleconsultId && !appointmentId) {
        res.status(400).json({ code: "ID_REQUIRED", message: "teleconsultId or appointmentId is required." });
        return;
      }
      const tc = teleconsultId ? (serverDb.teleconsultSessions || []).find(
        (s) => s.deletedAt === null && (s.id === teleconsultId || s.appointmentId === teleconsultId)
      ) : (serverDb.teleconsultSessions || []).find(
        (s) => s.appointmentId === appointmentId && s.deletedAt === null
      );
      if (!tc) {
        res.status(404).json({ code: "NOT_FOUND", message: "Teleconsultation session not found." });
        return;
      }
      if (tc.hospitalId !== hospitalId) {
        res.status(403).json({ code: "CROSS_HOSPITAL_DENIED", message: "Teleconsultation does not belong to this hospital." });
        return;
      }
      if (claims.isPatientPortal) {
        const result2 = resolveDoctorMeeting({
          hospitalId,
          tenantId: claims.tenantId,
          branchId: tc.branchId,
          doctorId: tc.doctorId,
          teleconsultId: tc.id,
          appointmentId: tc.appointmentId,
          actorRole: "patient",
          actorUserId: claims.sub,
          actorName: claims.email,
          patientId: claims.patientId,
          origin: getOriginForLinks(req)
        });
        res.status(result2.status).json(result2);
        return;
      }
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok) {
        res.status(403).json({ code: "FORBIDDEN", message: ctx.message });
        return;
      }
      const actorRole = ctx.isOwnerOrAdmin ? "admin" : ctx.isDoctor ? "doctor" : "reception";
      if (actorRole === "doctor" && tc.branchId && ctx.allowedBranchIds.size > 0 && !ctx.allowedBranchIds.has(tc.branchId)) {
        res.status(403).json({ code: "CROSS_BRANCH_DENIED", message: "You do not have access to this branch consultation." });
        return;
      }
      if (actorRole === "reception" && !ctx.canManageLinks) {
        res.status(403).json({ code: "FORBIDDEN", message: "Reception cannot reveal the raw doctor Google Meet link without permission. Share the secure patient join link instead." });
        return;
      }
      const result = resolveDoctorMeeting({
        hospitalId,
        tenantId: ctx.tenantId,
        branchId: tc.branchId,
        doctorId: tc.doctorId,
        teleconsultId: tc.id,
        appointmentId: tc.appointmentId,
        actorRole,
        actorUserId: claims.sub,
        actorName: getActorName(claims),
        origin: getOriginForLinks(req)
      });
      res.status(result.status).json(result);
    });
    app.post("/api/v1/telemedicine/consultations/start", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const teleconsultId = String(req.body?.teleconsultId || "").trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok) {
        res.status(403).json({ code: "FORBIDDEN", message: ctx.message });
        return;
      }
      const tc = (serverDb.teleconsultSessions || []).find(
        (s) => s.deletedAt === null && s.tenantId === ctx.tenantId && (s.id === teleconsultId || s.appointmentId === teleconsultId)
      );
      if (!tc) {
        res.status(404).json({ code: "NOT_FOUND", message: "Teleconsultation session not found." });
        return;
      }
      if (tc.hospitalId !== hospitalId) {
        res.status(403).json({ code: "CROSS_HOSPITAL_DENIED", message: "You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error." });
        return;
      }
      if (tc.branchId && ctx.allowedBranchIds.size > 0 && !ctx.allowedBranchIds.has(tc.branchId)) {
        res.status(403).json({ code: "CROSS_BRANCH_DENIED", message: "You do not have access to start a consultation in this branch." });
        return;
      }
      const actorDoctorIds = /* @__PURE__ */ new Set([claims.sub]);
      for (const emp of serverDb.hrEmployees || []) {
        if (emp.tenantId !== ctx.tenantId || emp.deletedAt !== null) continue;
        if (emp.linkedUserId === claims.sub) actorDoctorIds.add(emp.id);
        else if (emp.id === claims.sub && emp.linkedUserId) actorDoctorIds.add(emp.linkedUserId);
      }
      const apptForStart = (serverDb.appointments || []).find(
        (a) => a.id === tc.appointmentId && a.tenantId === ctx.tenantId && a.deletedAt === null
      );
      const isAssignedDoctorForStart = ctx.isDoctor && (actorDoctorIds.has(tc.doctorId) || (apptForStart?.doctorId ? actorDoctorIds.has(apptForStart.doctorId) : false));
      if (!isAssignedDoctorForStart) {
        console.warn("[teleconsult-auth]", {
          appointmentFound: Boolean(apptForStart),
          consultationFound: true,
          activeRole: ctx.roleCode,
          doctorProfileResolved: ctx.isDoctor,
          patientProfileResolved: false,
          assignedDoctorMatches: false,
          linkedPatientMatches: false,
          tenantMatches: true,
          allowed: false,
          reason: ctx.isDoctor ? "assigned_doctor_mismatch" : "non_doctor_start"
        });
        res.status(403).json({
          code: "FORBIDDEN",
          message: "You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error."
        });
        return;
      }
      if (tc.status === "cancelled" || tc.status === "completed" || tc.status === "no_show") {
        res.status(410).json({ code: "SESSION_CLOSED", message: `Cannot start a ${tc.status.replace("_", " ")} consultation.` });
        return;
      }
      const doctorManualCfg = findDoctorMeetingConfig(hospitalId, ctx.tenantId, tc.doctorId, tc.branchId);
      const isReusableManualMeet = Boolean(doctorManualCfg || tc.videoProvider === "google_meet_manual");
      const otherActiveTc = isReusableManualMeet ? findOtherActiveConsultationForDoctor(ctx.tenantId, hospitalId, tc.doctorId, tc.id) : void 0;
      if (otherActiveTc) {
        res.status(409).json({
          code: "PREVIOUS_CONSULTATION_ACTIVE",
          message: `Please complete your currently active consultation (${otherActiveTc.patientName} \xB7 ${otherActiveTc.roomCode || otherActiveTc.appointmentId}) before admitting the next patient to your Google Meet room.`,
          activeConsultation: {
            id: otherActiveTc.id,
            appointmentId: otherActiveTc.appointmentId,
            patientName: otherActiveTc.patientName,
            roomCode: otherActiveTc.roomCode,
            scheduledDate: otherActiveTc.scheduledDate,
            slotTime: otherActiveTc.slotTime,
            startedAt: otherActiveTc.startedAt || otherActiveTc.doctorJoinedAt || otherActiveTc.updatedAt
          }
        });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const meeting = resolveDoctorMeeting({
        hospitalId,
        tenantId: ctx.tenantId,
        branchId: tc.branchId,
        doctorId: tc.doctorId,
        teleconsultId: tc.id,
        appointmentId: tc.appointmentId,
        actorRole: "doctor",
        actorUserId: claims.sub,
        actorName: getActorName(claims),
        origin: getOriginForLinks(req)
      });
      if (meeting.provider === "google_meet_manual" && (!meeting.ok || !meeting.meetingUrl)) {
        tc.meetingRoomStatus = meeting.state === "disabled" ? "disabled" : "room_pending";
        tc.meetingProviderStatus = "not_configured";
        tc.meetingProviderError = meeting.message;
        tc.updatedAt = ts;
        tc.version = (tc.version || 1) + 1;
        persistServerState("consultation-start-blocked", /* @__PURE__ */ new Set([ctx.tenantId]), false);
        const errorCode = meeting.state === "disabled" ? "DOCTOR_MEETING_DISABLED" : meeting.state === "forbidden" ? "FORBIDDEN" : "DOCTOR_MEETING_NOT_CONFIGURED";
        res.status(meeting.status || 422).json({
          ok: false,
          code: errorCode,
          message: meeting.message,
          meeting
        });
        return;
      }
      const wasAlreadyInProgress = tc.status === "in_consultation";
      const wasPatientWaiting = tc.status === "patient_waiting";
      tc.status = "in_consultation";
      tc.doctorJoinedAt = tc.doctorJoinedAt || ts;
      tc.startedAt = tc.startedAt || ts;
      if (meeting.provider === "google_meet_manual" && meeting.ok && meeting.meetingUrl) {
        const encryptedLatest = encryptMeetingUrl(meeting.meetingUrl, getOtpHashSecret());
        tc.videoProvider = "google_meet_manual";
        tc.meetingUrl = meeting.meetingUrl;
        tc.consultJoinUrl = meeting.meetingUrl;
        tc.meetingUrlEncrypted = encryptedLatest;
        tc.doctorMeetingConfigId = meeting.configId;
        tc.meetingProviderStatus = "created";
        tc.meetingProviderError = void 0;
        tc.roomLastError = void 0;
        tc.meetingRoomStatus = "ready";
        const hospRec = serverIntegrations[hospitalId];
        if (hospRec?.consultJoinTokens?.length) {
          let tokenUpdated = false;
          const nowMs = Date.now();
          for (const tok of hospRec.consultJoinTokens) {
            if (tok.teleconsultId === tc.id && !tok.revokedAt && Date.parse(tok.expiresAt) > nowMs && tok.doctorId === tc.doctorId) {
              tok.provider = "google_meet_manual";
              tok.encryptedMeetingUrl = encryptedLatest;
              tok.doctorMeetingConfigId = meeting.configId;
              tokenUpdated = true;
            }
          }
          if (tokenUpdated) {
            writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
          }
        }
      } else if (meeting.ok && meeting.meetingUrl) {
        tc.videoProvider = meeting.provider;
        tc.meetingUrl = meeting.meetingUrl;
        tc.meetingUrlEncrypted = encryptMeetingUrl(meeting.meetingUrl, getOtpHashSecret());
        if (meeting.meetingId) tc.meetingId = meeting.meetingId;
        if (meeting.consultJoinUrl) tc.consultJoinUrl = meeting.consultJoinUrl;
        tc.meetingProviderStatus = "created";
        tc.meetingProviderError = void 0;
        tc.roomLastError = void 0;
        tc.meetingRoomStatus = "ready";
      } else {
        tc.meetingRoomStatus = "room_pending";
      }
      tc.updatedAt = ts;
      tc.version = (tc.version || 1) + 1;
      const appt = (serverDb.appointments || []).find((a) => a.id === tc.appointmentId && a.tenantId === ctx.tenantId);
      if (appt) {
        appt.status = "in_consultation";
        appt.consultStartedAt = appt.consultStartedAt || ts;
      }
      appendServerAudit(
        { userId: claims.sub, userName: getActorName(claims), actorRole: "doctor", tenantId: ctx.tenantId, hospitalId, branchId: tc.branchId },
        "update",
        "telemedicine",
        tc.id,
        wasAlreadyInProgress ? `Doctor rejoined consultation Google Meet room for ${tc.roomCode}` : `Doctor started consultation and admitted patient for ${tc.roomCode}`
      );
      persistServerState("consultation-start", /* @__PURE__ */ new Set([ctx.tenantId]), false);
      res.json({
        ok: true,
        teleconsultId: tc.id,
        appointmentId: tc.appointmentId,
        doctorId: tc.doctorId,
        status: tc.status,
        doctorStarted: true,
        rejoined: wasAlreadyInProgress,
        patientWasWaiting: wasPatientWaiting,
        meeting
      });
    });
    app.post("/api/v1/telemedicine/consultations/complete", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const teleconsultId = String(req.body?.teleconsultId || "").trim();
      const notes = String(req.body?.notes || "").trim();
      if (!teleconsultId) {
        res.status(400).json({ code: "TELECONSULT_ID_REQUIRED", message: "teleconsultId is required." });
        return;
      }
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok) {
        res.status(403).json({ code: "FORBIDDEN", message: ctx.message });
        return;
      }
      const tc = (serverDb.teleconsultSessions || []).find(
        (s) => (s.id === teleconsultId || s.appointmentId === teleconsultId) && s.deletedAt === null
      );
      if (!tc) {
        res.status(404).json({ code: "NOT_FOUND", message: "Teleconsultation session not found." });
        return;
      }
      if (tc.tenantId !== ctx.tenantId || tc.hospitalId !== hospitalId) {
        res.status(403).json({ code: "CROSS_HOSPITAL_DENIED", message: "Consultation does not belong to this hospital." });
        return;
      }
      if (tc.branchId && ctx.allowedBranchIds.size > 0 && !ctx.allowedBranchIds.has(tc.branchId)) {
        res.status(403).json({ code: "CROSS_BRANCH_DENIED", message: "You do not have access to complete a consultation in this branch." });
        return;
      }
      const actorDoctorIds = /* @__PURE__ */ new Set([claims.sub]);
      for (const emp of serverDb.hrEmployees || []) {
        if (emp.tenantId !== ctx.tenantId || emp.deletedAt !== null) continue;
        if (emp.linkedUserId === claims.sub) actorDoctorIds.add(emp.id);
        else if (emp.id === claims.sub && emp.linkedUserId) actorDoctorIds.add(emp.linkedUserId);
      }
      const apptForComplete = (serverDb.appointments || []).find(
        (a) => a.id === tc.appointmentId && a.tenantId === ctx.tenantId && a.deletedAt === null
      );
      const isAssignedDoc = actorDoctorIds.has(tc.doctorId) || (apptForComplete?.doctorId ? actorDoctorIds.has(apptForComplete.doctorId) : false);
      const isHospitalAdmin = ctx.roleCode === "hospital_owner" || ctx.roleCode === "hospital_admin" || claims.isSuperAdmin;
      if (!isAssignedDoc && !isHospitalAdmin) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only the assigned doctor or hospital administrator can complete this consultation." });
        return;
      }
      if (tc.status === "cancelled" || tc.status === "no_show") {
        res.status(409).json({ code: "INVALID_STATUS", message: `Cannot complete a ${tc.status.replace("_", " ")} consultation.` });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const alreadyCompleted = tc.status === "completed";
      if (!alreadyCompleted) {
        tc.status = "completed";
        tc.endedAt = tc.endedAt || ts;
        tc.recordingEnabled = false;
        const startMs = tc.startedAt ? Date.parse(tc.startedAt) : NaN;
        if (!Number.isNaN(startMs)) {
          tc.durationMinutes = Math.max(1, Math.round((Date.now() - startMs) / 6e4));
        }
        if (notes) tc.outcomeNotes = notes;
        tc.updatedAt = ts;
        tc.version = (tc.version || 1) + 1;
        const appt = (serverDb.appointments || []).find((a) => a.id === tc.appointmentId && a.tenantId === ctx.tenantId);
        if (appt && appt.status !== "completed") {
          appt.status = "completed";
          appt.completedAt = appt.completedAt || ts;
          appt.updatedAt = ts;
          appt.version = (appt.version || 1) + 1;
        }
        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId, branchId: tc.branchId },
          "update",
          "telemedicine",
          tc.id,
          `Completed teleconsultation ${tc.roomCode || tc.id}${notes ? ` \u2014 ${notes}` : ""}`
        );
        persistServerState("consultation-complete", /* @__PURE__ */ new Set([ctx.tenantId]), false);
      }
      res.json({
        ok: true,
        teleconsultId: tc.id,
        appointmentId: tc.appointmentId,
        status: tc.status,
        endedAt: tc.endedAt,
        durationMinutes: tc.durationMinutes,
        alreadyCompleted
      });
    });
    const RTC_ICE_SERVERS = [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" }
    ];
    const rtcRooms = /* @__PURE__ */ new Map();
    const pruneRtcRooms = (nowMs = Date.now()) => {
      for (const [k, room] of rtcRooms.entries()) {
        for (const [pid, p] of room.peers.entries()) {
          if (nowMs - p.lastSeenMs > 45e3) room.peers.delete(pid);
        }
        room.events = room.events.filter((ev) => nowMs - ev.atMs < 9e4).slice(-250);
        if (room.peers.size === 0 && nowMs - room.updatedMs > 10 * 6e4) {
          rtcRooms.delete(k);
        }
      }
    };
    const getOrCreateRtcRoom = (roomKey) => {
      let room = rtcRooms.get(roomKey);
      if (!room) {
        room = { roomKey, peers: /* @__PURE__ */ new Map(), events: [], seq: 0, updatedMs: Date.now() };
        rtcRooms.set(roomKey, room);
      }
      return room;
    };
    const authorizeRtcParticipant = (claims, teleconsultId, hospitalIdHint) => {
      const tc = (serverDb.teleconsultSessions || []).find(
        (s) => s.deletedAt === null && (s.id === teleconsultId || s.appointmentId === teleconsultId)
      );
      if (!tc) {
        return { ok: false, status: 404, code: "NOT_FOUND", message: "Teleconsultation session not found." };
      }
      if (hospitalIdHint && tc.hospitalId !== hospitalIdHint) {
        return {
          ok: false,
          status: 403,
          code: "CROSS_HOSPITAL_DENIED",
          message: "You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error."
        };
      }
      if (tc.status === "cancelled" || tc.status === "completed" || tc.status === "no_show") {
        return {
          ok: false,
          status: 410,
          code: "SESSION_CLOSED",
          message: `This consultation is ${tc.status.replace("_", " ")} and cannot be joined.`
        };
      }
      if (claims.isPatientPortal) {
        if (tc.tenantId !== claims.tenantId) {
          return {
            ok: false,
            status: 403,
            code: "FORBIDDEN",
            message: "You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error."
          };
        }
        const primary = (serverDb.patients || []).find(
          (p) => p.id === claims.patientId && p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId
        );
        const mob10 = normalizeIndianMobile(primary?.mobile || claims.patientMobile || "").mobile10;
        const targetPat = (serverDb.patients || []).find(
          (p) => p.id === tc.patientId && p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId
        );
        const matchesFamily = Boolean(
          primary && targetPat && (targetPat.id === primary.id || mob10 && normalizeIndianMobile(targetPat.mobile || "").mobile10 === mob10)
        );
        if (!matchesFamily || !targetPat) {
          return {
            ok: false,
            status: 403,
            code: "FORBIDDEN",
            message: "You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error."
          };
        }
        if (targetPat.ageYears < 18) {
          const hasConsent = Boolean(targetPat.guardianName?.trim()) && (serverDb.consents || []).some(
            (c) => c.tenantId === claims.tenantId && c.patientId === targetPat.id && (c.consentType === "treatment" || c.consentType === "data_sharing") && c.status === "active" && c.deletedAt === null
          );
          if (!hasConsent) {
            return {
              ok: false,
              status: 403,
              code: "GUARDIAN_CONSENT_REQUIRED",
              message: "Active guardian consent is required before joining this minor patient consultation."
            };
          }
        }
        return {
          ok: true,
          roomKey: `${tc.tenantId}:${tc.id}`,
          tc,
          role: "patient",
          displayName: targetPat.fullName || "Patient"
        };
      }
      const ctx = getDoctorLinkAccessContext(claims, tc.hospitalId);
      if (!ctx.ok || tc.tenantId !== ctx.tenantId) {
        return {
          ok: false,
          status: 403,
          code: "FORBIDDEN",
          message: "You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error."
        };
      }
      const actorDoctorIds = /* @__PURE__ */ new Set([claims.sub]);
      for (const emp of serverDb.hrEmployees || []) {
        if (emp.tenantId !== ctx.tenantId || emp.deletedAt !== null) continue;
        if (emp.linkedUserId === claims.sub) actorDoctorIds.add(emp.id);
        else if (emp.id === claims.sub && emp.linkedUserId) actorDoctorIds.add(emp.linkedUserId);
      }
      const apptForRtc = (serverDb.appointments || []).find(
        (a) => a.id === tc.appointmentId && a.tenantId === ctx.tenantId && a.deletedAt === null
      );
      const isDocMatch = ctx.isDoctor && (actorDoctorIds.has(tc.doctorId) || (apptForRtc?.doctorId ? actorDoctorIds.has(apptForRtc.doctorId) : false));
      if (!isDocMatch) {
        return {
          ok: false,
          status: 403,
          code: "FORBIDDEN",
          message: "You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error."
        };
      }
      return {
        ok: true,
        roomKey: `${tc.tenantId}:${tc.id}`,
        tc,
        role: "doctor",
        displayName: getActorName(claims) || tc.doctorName || "Doctor"
      };
    };
    const handleRtcJoin = (roomKey, role, displayName, res, tc) => {
      const nowMs = Date.now();
      pruneRtcRooms(nowMs);
      const room = getOrCreateRtcRoom(roomKey);
      for (const [existingId, p] of room.peers.entries()) {
        if (p.role === role && nowMs - p.lastSeenMs > 12e3) {
          room.peers.delete(existingId);
        }
      }
      const peerId = `${role === "doctor" ? "doc" : "pat"}-${crypto8.randomBytes(6).toString("hex")}`;
      const peerSecret = crypto8.randomBytes(18).toString("base64url");
      room.peers.set(peerId, { peerId, peerSecret, role, displayName, lastSeenMs: nowMs });
      room.updatedMs = nowMs;
      if (tc) {
        const ts = (/* @__PURE__ */ new Date()).toISOString();
        if (role === "patient") {
          tc.patientJoinedAt = tc.patientJoinedAt || ts;
          if (tc.status === "booked") tc.status = "patient_waiting";
          tc.updatedAt = ts;
          tc.version = (tc.version || 1) + 1;
          persistServerState("rtc-patient-join", /* @__PURE__ */ new Set([tc.tenantId]), false);
        } else if (role === "doctor") {
          tc.doctorJoinedAt = tc.doctorJoinedAt || ts;
          if (tc.status === "booked" || tc.status === "patient_waiting") tc.status = "in_consultation";
          tc.startedAt = tc.startedAt || ts;
          tc.updatedAt = ts;
          tc.version = (tc.version || 1) + 1;
          persistServerState("rtc-doctor-join", /* @__PURE__ */ new Set([tc.tenantId]), false);
        }
      }
      const otherPeers = [...room.peers.values()].filter((p) => p.peerId !== peerId).map((p) => ({ peerId: p.peerId, role: p.role, displayName: p.displayName }));
      res.json({
        ok: true,
        peerId,
        peerSecret,
        role,
        displayName,
        iceServers: RTC_ICE_SERVERS,
        peers: otherPeers,
        lastSeq: room.seq,
        sessionStatus: tc?.status || "in_consultation"
      });
    };
    const handleRtcSignal = (roomKey, req, res) => {
      const nowMs = Date.now();
      pruneRtcRooms(nowMs);
      const room = rtcRooms.get(roomKey);
      if (!room) {
        res.status(404).json({ code: "ROOM_NOT_FOUND", message: "Video room session expired. Please reconnect." });
        return;
      }
      const peerId = String(req.body?.peerId || "").trim();
      const peerSecret = String(req.body?.peerSecret || "").trim();
      const peer = room.peers.get(peerId);
      if (!peer || peer.peerSecret !== peerSecret) {
        res.status(403).json({ code: "INVALID_PEER", message: "Video room peer session invalid. Please reconnect." });
        return;
      }
      peer.lastSeenMs = nowMs;
      room.updatedMs = nowMs;
      const type = String(req.body?.type || "").trim();
      if (!["offer", "answer", "ice", "leave", "heartbeat"].includes(type)) {
        res.status(400).json({ code: "INVALID_SIGNAL", message: "Unsupported signal type." });
        return;
      }
      if (type === "leave") {
        room.peers.delete(peerId);
      }
      if (type !== "heartbeat") {
        room.seq += 1;
        const toPeerId = typeof req.body?.toPeerId === "string" && req.body.toPeerId.trim() ? req.body.toPeerId.trim() : void 0;
        room.events.push({
          seq: room.seq,
          fromPeerId: peerId,
          fromRole: peer.role,
          toPeerId,
          type,
          payload: req.body?.payload ?? null,
          atMs: nowMs
        });
        if (room.events.length > 300) room.events = room.events.slice(-250);
      }
      res.json({ ok: true, seq: room.seq });
    };
    const handleRtcPoll = (roomKey, req, res, sessionStatus) => {
      const nowMs = Date.now();
      pruneRtcRooms(nowMs);
      const room = rtcRooms.get(roomKey);
      if (!room) {
        res.status(404).json({ code: "ROOM_NOT_FOUND", message: "Video room session expired. Please reconnect." });
        return;
      }
      const peerId = String(req.query.peerId || "").trim();
      const peerSecret = String(req.header("x-rtc-peer-secret") || req.query.peerSecret || "").trim();
      const since = Math.max(0, Number(req.query.since) || 0);
      const peer = room.peers.get(peerId);
      if (!peer || peer.peerSecret !== peerSecret) {
        res.status(403).json({ code: "INVALID_PEER", message: "Video room peer session invalid. Please reconnect." });
        return;
      }
      peer.lastSeenMs = nowMs;
      room.updatedMs = nowMs;
      const events = room.events.filter(
        (ev) => ev.seq > since && ev.fromPeerId !== peerId && (!ev.toPeerId || ev.toPeerId === peerId)
      );
      const peers = [...room.peers.values()].filter((p) => p.peerId !== peerId).map((p) => ({ peerId: p.peerId, role: p.role, displayName: p.displayName }));
      const doctorOnline = [...room.peers.values()].some((p) => p.role === "doctor");
      const patientOnline = [...room.peers.values()].some((p) => p.role === "patient");
      res.json({
        ok: true,
        events,
        peers,
        doctorOnline,
        patientOnline,
        lastSeq: room.seq,
        sessionStatus: sessionStatus || "in_consultation"
      });
    };
    app.post("/api/v1/telemedicine/rtc/:teleconsultId/join", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const auth = authorizeRtcParticipant(
        claims,
        String(req.params.teleconsultId || "").trim(),
        String(req.body?.hospitalId || "").trim() || void 0
      );
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      handleRtcJoin(auth.roomKey, auth.role, auth.displayName, res, auth.tc);
    });
    app.post("/api/v1/telemedicine/rtc/:teleconsultId/signal", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const auth = authorizeRtcParticipant(
        claims,
        String(req.params.teleconsultId || "").trim(),
        String(req.body?.hospitalId || "").trim() || void 0
      );
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      handleRtcSignal(auth.roomKey, req, res);
    });
    app.get("/api/v1/telemedicine/rtc/:teleconsultId/poll", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const auth = authorizeRtcParticipant(
        claims,
        String(req.params.teleconsultId || "").trim(),
        String(req.query.hospitalId || "").trim() || void 0
      );
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      handleRtcPoll(auth.roomKey, req, res, auth.tc.status);
    });
    app.get("/api/v1/patient/telemedicine/doctors", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const requestedHospitalId = String(req.query.hospitalId || "").trim() || void 0;
      const branchId = String(req.query.branchId || "").trim() || void 0;
      const department = String(req.query.department || "").trim() || void 0;
      const resolvedHospital = resolveAuthorizedPatientHospitalId(serverDb, claims, requestedHospitalId);
      if (!resolvedHospital.ok) {
        res.status(resolvedHospital.status).json({ code: "FORBIDDEN", message: resolvedHospital.message });
        return;
      }
      const doctors = getHospitalTeleconsultDoctorsServer(serverDb, claims.tenantId, resolvedHospital.hospitalId, {
        branchId,
        department
      });
      const allForDepts = department ? getHospitalTeleconsultDoctorsServer(serverDb, claims.tenantId, resolvedHospital.hospitalId, { branchId }) : doctors;
      const departments = Array.from(new Set(allForDepts.map((d) => d.departmentName).filter(Boolean))).sort();
      res.json({
        ok: true,
        hospitalId: resolvedHospital.hospitalId,
        doctors,
        departments
      });
    });
    app.get("/api/v1/patient/telemedicine/slots", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const doctorId = String(req.query.doctorId || "").trim();
      const date = String(req.query.date || "").trim();
      const requestedHospitalId = String(req.query.hospitalId || "").trim() || void 0;
      const branchId = String(req.query.branchId || "").trim() || void 0;
      if (!doctorId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        res.status(400).json({ code: "INVALID_QUERY", message: "Valid doctorId and YYYY-MM-DD date are required." });
        return;
      }
      const resolvedHospital = resolveAuthorizedPatientHospitalId(serverDb, claims, requestedHospitalId);
      if (!resolvedHospital.ok) {
        res.status(resolvedHospital.status).json({ code: "FORBIDDEN", message: resolvedHospital.message });
        return;
      }
      const slots = computeServerTeleconsultSlots(
        serverDb,
        claims.tenantId,
        resolvedHospital.hospitalId,
        doctorId,
        date,
        branchId
      );
      res.json({
        ok: true,
        hospitalId: resolvedHospital.hospitalId,
        doctorId,
        date,
        slots
      });
    });
    const buildServerHospitalMeta = (tenantId, hospitalId) => {
      const hosp = (serverDb.hospitals || []).find(
        (h) => h.id === hospitalId && h.tenantId === tenantId && h.deletedAt === null
      );
      if (!hosp) return void 0;
      const addr = hosp.address ? [hosp.address.line1, hosp.address.line2, hosp.address.city, hosp.address.state, hosp.address.pinCode].filter(Boolean).join(", ") : void 0;
      return {
        hospitalName: hosp.name,
        phone: hosp.phone,
        email: hosp.email,
        address: addr,
        letterhead: hosp.letterhead
      };
    };
    const resolveAllowedPatientFamily = (claims) => {
      const tid = claims.tenantId;
      const selfPatient = claims.patientId ? (serverDb.patients || []).find(
        (p) => p.id === claims.patientId && p.tenantId === tid && p.deletedAt === null && !p.mergedIntoPatientId
      ) : void 0;
      const user = !selfPatient ? (serverDb.users || []).find((u) => u.id === claims.sub && u.tenantId === tid && u.deletedAt === null) : void 0;
      const mob10 = normalizeIndianMobile(selfPatient?.mobile || claims.patientMobile || user?.mobile || "").mobile10;
      const primary = selfPatient ?? (mob10 ? (serverDb.patients || []).find(
        (p) => p.tenantId === tid && p.deletedAt === null && !p.mergedIntoPatientId && normalizeIndianMobile(p.mobile || "").mobile10 === mob10
      ) : void 0);
      if (!primary) return { primary: void 0, family: [] };
      const primaryMob10 = normalizeIndianMobile(primary.mobile || "").mobile10;
      const family = (serverDb.patients || []).filter(
        (p) => p.tenantId === tid && p.deletedAt === null && !p.mergedIntoPatientId && (p.id === primary.id || Boolean(primaryMob10) && normalizeIndianMobile(p.mobile || "").mobile10 === primaryMob10)
      );
      return { primary, family };
    };
    const isMinorConsentBlockedServer = (tenantId, patient) => {
      if (patient.ageYears >= 18) return false;
      const hasGuardian = Boolean(patient.guardianName?.trim());
      const hasActiveConsent = (serverDb.consents || []).some(
        (c) => c.tenantId === tenantId && c.patientId === patient.id && (c.consentType === "treatment" || c.consentType === "data_sharing") && c.status === "active" && c.deletedAt === null
      );
      return !hasGuardian || !hasActiveConsent;
    };
    app.get("/api/v1/patient/lab-reports", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const requestedPatientId = String(req.query.patientId || "").trim() || void 0;
      const requestedHospitalId = String(req.query.hospitalId || "").trim() || void 0;
      const { primary, family } = resolveAllowedPatientFamily(claims);
      if (!primary) {
        res.status(404).json({ code: "PATIENT_NOT_FOUND", message: "No linked patient profile found." });
        return;
      }
      const activePatient = requestedPatientId ? family.find((p) => p.id === requestedPatientId) : primary;
      if (!activePatient) {
        res.status(403).json({ code: "FORBIDDEN", message: "You are not authorized to view reports for this patient." });
        return;
      }
      if (requestedHospitalId && activePatient.hospitalId && requestedHospitalId !== activePatient.hospitalId) {
        res.status(403).json({ code: "FORBIDDEN", message: "You are not authorized to view reports for this hospital." });
        return;
      }
      const guardianConsentBlocked = isMinorConsentBlockedServer(claims.tenantId, activePatient);
      const reports = guardianConsentBlocked ? [] : (serverDb.labReportVersions || []).filter(
        (r) => r.tenantId === claims.tenantId && (!activePatient.hospitalId || !r.hospitalId || r.hospitalId === activePatient.hospitalId) && r.patientId === activePatient.id && String(r.status || "").toLowerCase() === "released" && r.deletedAt === null
      ).sort((a, b) => (b.releasedAt || b.createdAt).localeCompare(a.releasedAt || a.createdAt));
      res.json({
        ok: true,
        patientId: activePatient.id,
        hospitalId: activePatient.hospitalId,
        guardianConsentBlocked,
        count: reports.length,
        reports,
        hospitalMeta: buildServerHospitalMeta(claims.tenantId, activePatient.hospitalId)
      });
    });
    app.get("/api/v1/patient/lab-reports/:reportId", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const reportId = String(req.params.reportId || "").trim();
      const report = (serverDb.labReportVersions || []).find(
        (r) => r.id === reportId && r.deletedAt === null
      );
      if (!report) {
        res.status(404).json({ code: "REPORT_NOT_FOUND", message: "Lab report not found." });
        return;
      }
      if (report.tenantId !== claims.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "You are not authorized to access this report." });
        return;
      }
      if (String(report.status || "").toLowerCase() !== "released") {
        res.status(403).json({ code: "UNRELEASED_REPORT", message: "This report has not been released yet." });
        return;
      }
      const { family } = resolveAllowedPatientFamily(claims);
      const pat = family.find((p) => p.id === report.patientId);
      if (!pat) {
        res.status(403).json({ code: "FORBIDDEN", message: "You are not authorized to access another patient report." });
        return;
      }
      if (pat.hospitalId && report.hospitalId && report.hospitalId !== pat.hospitalId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Cross-hospital report access denied." });
        return;
      }
      if (isMinorConsentBlockedServer(claims.tenantId, pat)) {
        res.status(403).json({ code: "GUARDIAN_CONSENT_REQUIRED", message: "Active guardian consent is required for minor reports." });
        return;
      }
      res.json({
        ok: true,
        report,
        hospitalMeta: buildServerHospitalMeta(claims.tenantId, report.hospitalId)
      });
    });
    app.post("/api/v1/patient/teleconsultations/book", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal) {
        res.status(403).json({ code: "FORBIDDEN", message: "Patient portal session required." });
        return;
      }
      const patientId = String(req.body?.patientId || claims.patientId || "").trim();
      const doctorId = String(req.body?.doctorId || "").trim();
      const scheduledDate = String(req.body?.scheduledDate || "").trim();
      const slotTime = String(req.body?.slotTime || "").trim();
      const requestedHospitalId = String(req.body?.hospitalId || "").trim() || void 0;
      const chiefComplaint = String(req.body?.chiefComplaint || "Video Teleconsultation from Portal").trim().slice(0, 300);
      if (!patientId || !doctorId || !/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate) || !/^\d{2}:\d{2}$/.test(slotTime)) {
        res.status(400).json({ code: "INVALID_BOOKING", message: "Select a doctor, date, and valid time slot." });
        return;
      }
      const selfPat = (serverDb.patients || []).find(
        (p) => p.id === claims.patientId && p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId
      );
      const targetPat = (serverDb.patients || []).find(
        (p) => p.id === patientId && p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId
      );
      const selfMob10 = normalizeIndianMobile(selfPat?.mobile || claims.patientMobile || "").mobile10;
      if (!selfPat || !targetPat || targetPat.id !== selfPat.id && (!selfMob10 || normalizeIndianMobile(targetPat.mobile || "").mobile10 !== selfMob10)) {
        res.status(403).json({ code: "FORBIDDEN", message: "You can only book appointments for your own linked family profiles." });
        return;
      }
      if (targetPat.ageYears < 18) {
        const hasConsent = Boolean(targetPat.guardianName?.trim()) && (serverDb.consents || []).some(
          (c) => c.tenantId === claims.tenantId && c.patientId === targetPat.id && (c.consentType === "treatment" || c.consentType === "data_sharing") && c.status === "active" && c.deletedAt === null
        );
        if (!hasConsent) {
          res.status(403).json({ code: "GUARDIAN_CONSENT_REQUIRED", message: "Active guardian consent is required for minor patients." });
          return;
        }
      }
      const resolvedHospital = resolveAuthorizedPatientHospitalId(
        serverDb,
        claims,
        requestedHospitalId || targetPat.hospitalId
      );
      if (!resolvedHospital.ok) {
        res.status(resolvedHospital.status).json({ code: "FORBIDDEN", message: resolvedHospital.message });
        return;
      }
      if (!isDoctorActiveForTeleconsultServer(serverDb, claims.tenantId, doctorId)) {
        res.status(400).json({ code: "DOCTOR_INACTIVE", message: "Selected doctor is currently unavailable for teleconsultation." });
        return;
      }
      const sch = (serverDb.teleconsultSchedules || []).find(
        (s) => s.tenantId === claims.tenantId && s.hospitalId === resolvedHospital.hospitalId && s.doctorId === doctorId && s.deletedAt === null && s.isActive
      );
      if (!sch) {
        res.status(404).json({ code: "SCHEDULE_NOT_FOUND", message: "Selected doctor does not have an active online consultation schedule at this hospital." });
        return;
      }
      const serverSlots = computeServerTeleconsultSlots(
        serverDb,
        claims.tenantId,
        resolvedHospital.hospitalId,
        doctorId,
        scheduledDate,
        sch.branchId
      );
      const slotExists = serverSlots.find((sl) => sl.time === slotTime);
      if (!slotExists) {
        res.status(400).json({ code: "INVALID_SLOT", message: `Slot ${slotTime} on ${scheduledDate} is not offered by this doctor.` });
        return;
      }
      const existingSamePatient = (serverDb.teleconsultSessions || []).find(
        (s) => s.tenantId === claims.tenantId && s.patientId === targetPat.id && s.doctorId === doctorId && s.scheduledDate === scheduledDate && s.slotTime === slotTime && s.deletedAt === null && s.status !== "cancelled" && s.status !== "no_show"
      );
      if (existingSamePatient) {
        const existingAppt = (serverDb.appointments || []).find(
          (a) => a.id === existingSamePatient.appointmentId && a.tenantId === claims.tenantId && a.deletedAt === null
        );
        res.status(200).json({ ok: true, reused: true, teleconsult: existingSamePatient, appointment: existingAppt });
        return;
      }
      const existingConflict = (serverDb.teleconsultSessions || []).some(
        (s) => s.tenantId === claims.tenantId && s.doctorId === doctorId && s.scheduledDate === scheduledDate && s.slotTime === slotTime && s.deletedAt === null && s.status !== "cancelled" && s.status !== "no_show"
      );
      if (existingConflict) {
        res.status(409).json({ code: "SLOT_TAKEN", message: `Slot ${slotTime} on ${scheduledDate} is already booked. Please choose another slot.` });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const teleconsultId = `tele-${crypto8.randomBytes(6).toString("hex")}`;
      const appointmentId = `apt-${crypto8.randomBytes(6).toString("hex")}`;
      const roomCode = `TELE-${(sch.branchId || "HOSP").replace("br-", "").toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
      const appt = {
        id: appointmentId,
        tenantId: claims.tenantId,
        hospitalId: sch.hospitalId,
        branchId: sch.branchId,
        patientId: targetPat.id,
        patientName: targetPat.fullName,
        patientUhid: targetPat.uhid,
        doctorId: sch.doctorId,
        doctorName: sch.doctorName,
        departmentName: sch.departmentName,
        appointmentDate: scheduledDate,
        slotTime,
        source: "portal",
        visitType: "follow_up",
        appointmentType: "teleconsultation",
        status: "booked",
        chiefComplaint,
        bookedAt: ts,
        createdAt: ts,
        createdBy: claims.sub,
        updatedAt: ts,
        updatedBy: claims.sub,
        version: 1,
        deletedAt: null
      };
      const tc = {
        id: teleconsultId,
        tenantId: claims.tenantId,
        hospitalId: sch.hospitalId,
        branchId: sch.branchId,
        appointmentId,
        appointmentType: "teleconsultation",
        roomCode,
        patientId: targetPat.id,
        patientName: targetPat.fullName,
        patientUhid: targetPat.uhid,
        patientAgeYears: targetPat.ageYears,
        patientMobile: targetPat.mobile,
        doctorId: sch.doctorId,
        doctorName: sch.doctorName,
        departmentName: sch.departmentName,
        scheduledDate,
        slotTime,
        bookingSource: "portal",
        chiefComplaint,
        status: "booked",
        serviceId: sch.teleconsultServiceId,
        feePaise: sch.feePaise,
        paymentStatus: sch.feePaise === 0 ? "paid" : "pending",
        recordingEnabled: false,
        patientRecordingConsent: false,
        createdAt: ts,
        createdBy: claims.sub,
        updatedAt: ts,
        updatedBy: claims.sub,
        version: 1,
        deletedAt: null
      };
      serverDb.appointments = [appt, ...serverDb.appointments || []];
      serverDb.teleconsultSessions = [tc, ...serverDb.teleconsultSessions || []];
      const hospVideoMode = serverIntegrations[sch.hospitalId]?.google?.videoProviderMode || (process.env.DEFAULT_VIDEO_PROVIDER || "").trim() || "";
      const prefersGoogleMeet = hospVideoMode === "google_meet_manual" || hospVideoMode === "google_meet";
      const doctorCfg = findDoctorMeetingConfig(sch.hospitalId, claims.tenantId, sch.doctorId, sch.branchId);
      const origin = getOriginForLinks(req);
      if (doctorCfg) {
        tc.videoProvider = "google_meet_manual";
        tc.doctorMeetingConfigId = doctorCfg.id;
        if (doctorCfg.isActive) {
          const doctorUrl = decryptMeetingUrl(doctorCfg.meetingUrlEncrypted, getOtpHashSecret());
          const urlCheck = doctorUrl ? validateGoogleMeetUrl(doctorUrl) : { valid: false };
          if (urlCheck.valid && urlCheck.normalizedUrl) {
            const canonicalMeetUrl = urlCheck.normalizedUrl;
            const hospRec = serverIntegrations[sch.hospitalId] || { hospitalId: sch.hospitalId, tenantId: claims.tenantId };
            const existingTokens = hospRec.consultJoinTokens || [];
            const expiryHours = Math.max(1, Math.min(168, Number(hospRec.whatsapp?.consultLinkExpiryHours) || 24));
            const expiresAt = new Date(Date.now() + expiryHours * 60 * 60 * 1e3).toISOString();
            const opaqueJoinToken = generateOpaqueConsultToken();
            const tokenHash = crypto8.createHash("sha256").update(opaqueJoinToken, "utf8").digest("hex");
            const encryptedUrl = encryptMeetingUrl(canonicalMeetUrl, getOtpHashSecret());
            existingTokens.push({
              id: `cjt-${crypto8.randomUUID().slice(0, 12)}`,
              tokenHash,
              tenantId: claims.tenantId,
              hospitalId: sch.hospitalId,
              branchId: sch.branchId,
              teleconsultId: tc.id,
              appointmentId,
              patientId: targetPat.id,
              patientName: String(targetPat.fullName || "Patient").trim().slice(0, 80),
              doctorId: sch.doctorId,
              doctorName: sch.doctorName,
              departmentName: normalizeDepartmentLabel(sch.departmentName || CANONICAL_TELEMEDICINE_LABEL),
              appointmentCode: roomCode,
              appointmentDate: scheduledDate,
              slotTime,
              provider: "google_meet_manual",
              encryptedMeetingUrl: encryptedUrl,
              doctorMeetingConfigId: doctorCfg.id,
              recordingDisabledByDefault: true,
              expiresAt,
              createdAt: ts,
              auditEvents: []
            });
            hospRec.consultJoinTokens = existingTokens.slice(-500);
            serverIntegrations[sch.hospitalId] = hospRec;
            writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
            tc.meetingUrl = canonicalMeetUrl;
            tc.meetingUrlEncrypted = encryptedUrl;
            tc.consultJoinUrl = canonicalMeetUrl;
            tc.linkVersion = 1;
            tc.meetingExpiresAt = expiresAt;
            tc.meetingProviderStatus = "created";
            tc.meetingRoomStatus = "ready";
          } else {
            tc.meetingRoomStatus = "room_pending";
            tc.meetingProviderStatus = "not_configured";
            tc.meetingProviderError = "Doctor Google Meet link needs to be re-saved by hospital administration.";
          }
        } else {
          tc.meetingRoomStatus = "disabled";
          tc.meetingProviderStatus = "not_configured";
          tc.meetingProviderError = "This doctor Google Meet link is currently disabled by hospital administration.";
        }
        persistServerState("patient-teleconsult-book", /* @__PURE__ */ new Set([claims.tenantId]), false);
      } else if (prefersGoogleMeet) {
        tc.videoProvider = hospVideoMode === "google_meet" ? "google_meet" : "google_meet_manual";
        tc.meetingRoomStatus = "room_pending";
        tc.meetingProviderStatus = "not_configured";
        tc.meetingProviderError = "Google Meet is not configured for this doctor yet. Please contact hospital reception to configure the meeting link.";
        persistServerState("patient-teleconsult-book", /* @__PURE__ */ new Set([claims.tenantId]), false);
      } else {
        provisionUniqueJitsiRoomForSession({
          hospitalId: sch.hospitalId,
          tenantId: claims.tenantId,
          tc,
          appt,
          origin
        });
      }
      appendServerAudit(
        { userId: claims.sub, userName: targetPat.fullName, actorRole: "patient", tenantId: claims.tenantId, hospitalId: sch.hospitalId, branchId: sch.branchId },
        "create",
        "telemedicine",
        tc.id,
        `Patient booked teleconsultation ${tc.roomCode} with ${sch.doctorName} (${scheduledDate} ${slotTime})`
      );
      res.status(201).json({ ok: true, teleconsult: tc, appointment: appt });
    });
    app.post("/api/v1/integrations/google/create-meet", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const teleconsultId = String(req.body?.teleconsultId || "").trim();
      const summary = String(req.body?.summary || "TAQVION Teleconsultation").trim();
      const description = String(req.body?.description || "Online medical consultation").trim();
      const startIso = String(req.body?.startIso || (/* @__PURE__ */ new Date()).toISOString());
      const durationMinutes = Math.max(5, Math.min(180, Number(req.body?.durationMinutes) || 20));
      const attendeeEmails = Array.isArray(req.body?.attendeeEmails) ? req.body.attendeeEmails.filter((e) => typeof e === "string" && e.includes("@")) : [];
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      let accessToken = String(req.headers["x-google-access-token"] || "").trim();
      const rec = serverIntegrations[hospitalId]?.google;
      const clientId = rec?.clientId || (process.env.GOOGLE_CLIENT_ID || "").trim();
      const clientSecret = rec?.clientSecret || (process.env.GOOGLE_CLIENT_SECRET || "").trim();
      const refreshToken = rec?.refreshToken || (process.env.GOOGLE_REFRESH_TOKEN || "").trim();
      const calendarId = rec?.calendarId || (process.env.GOOGLE_CALENDAR_ID || "primary").trim() || "primary";
      if (!accessToken) {
        if (!clientId || !clientSecret || !refreshToken) {
          res.status(422).json({
            code: "GOOGLE_NOT_CONNECTED",
            message: "Google Calendar & Meet is not connected for this hospital. Add Google OAuth Client ID, Client Secret, and Refresh Token in Admin \u2192 Branding & Integrations (or env vars). Fake Meet links are never generated."
          });
          return;
        }
        try {
          const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              client_id: clientId,
              client_secret: clientSecret,
              refresh_token: refreshToken,
              grant_type: "refresh_token"
            })
          });
          const tokenJson = await tokenResp.json().catch(() => ({}));
          if (!tokenResp.ok || !tokenJson.access_token) {
            res.status(502).json({
              code: "GOOGLE_AUTH_FAILED",
              message: tokenJson.error_description || "Failed to exchange Google OAuth refresh token."
            });
            return;
          }
          accessToken = tokenJson.access_token;
        } catch (err) {
          res.status(502).json({
            code: "GOOGLE_AUTH_ERROR",
            message: err instanceof Error ? err.message : "Network error reaching Google OAuth."
          });
          return;
        }
      }
      const startMs = new Date(startIso).getTime();
      const validStart = Number.isNaN(startMs) ? /* @__PURE__ */ new Date() : new Date(startMs);
      const validEnd = new Date(validStart.getTime() + durationMinutes * 6e4);
      const requestId = `hms-${teleconsultId || crypto8.randomUUID()}-${Date.now()}`;
      try {
        const gResp = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?conferenceDataVersion=1`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              summary,
              description,
              start: { dateTime: validStart.toISOString() },
              end: { dateTime: validEnd.toISOString() },
              attendees: attendeeEmails.map((email) => ({ email })),
              conferenceData: {
                createRequest: {
                  requestId,
                  conferenceSolutionKey: { type: "hangoutsMeet" }
                }
              }
            })
          }
        );
        const eventJson = await gResp.json().catch(() => ({}));
        if (!gResp.ok) {
          res.status(502).json({
            code: "GOOGLE_API_ERROR",
            message: eventJson?.error?.message || `Google Calendar API error (HTTP ${gResp.status})`
          });
          return;
        }
        const meetingUrl = eventJson.hangoutLink || eventJson.conferenceData?.entryPoints?.find((ep) => ep.entryPointType === "video")?.uri;
        if (!meetingUrl) {
          res.status(502).json({
            code: "GOOGLE_MEET_MISSING",
            message: "Google Calendar event was created, but no Meet link was returned."
          });
          return;
        }
        const tc = (serverDb.teleconsultSessions || []).find((t) => t.id === teleconsultId && t.tenantId === access.tenantId);
        if (tc) {
          tc.videoProvider = "google_meet";
          tc.meetingUrl = meetingUrl;
          tc.meetingId = eventJson.conferenceData?.conferenceId;
          tc.calendarEventId = eventJson.id;
          tc.meetingProviderStatus = "created";
          tc.meetingProviderError = void 0;
          tc.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          tc.version = (tc.version || 1) + 1;
          persistServerState("google-meet", /* @__PURE__ */ new Set([access.tenantId]), false);
        }
        res.json({
          meetingUrl,
          meetingId: eventJson.conferenceData?.conferenceId,
          calendarEventId: eventJson.id || "",
          provider: "google_meet"
        });
      } catch (err) {
        res.status(502).json({
          code: "GOOGLE_API_ERROR",
          message: err instanceof Error ? err.message : "Network error calling Google Calendar API."
        });
      }
    });
    app.post("/api/v1/telemedicine/meeting/generate", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        "telemedicine.create",
        "telemedicine.update",
        "appointments.create",
        "appointments.update"
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({
          code: "FORBIDDEN",
          message: auth.message || "Only authorized hospital staff can generate video meetings."
        });
        return;
      }
      const access = { ok: true, tenantId: auth.tenantId };
      const teleconsultId = String(req.body?.teleconsultId || "").trim();
      const appointmentId = String(req.body?.appointmentId || teleconsultId || "").trim();
      const forceRegenerate = Boolean(req.body?.forceRegenerate);
      const rec = serverIntegrations[hospitalId]?.google;
      const tc = teleconsultId ? (serverDb.teleconsultSessions || []).find(
        (t) => t.tenantId === access.tenantId && t.deletedAt === null && (t.id === teleconsultId || t.appointmentId === teleconsultId)
      ) : void 0;
      if (tc && tc.hospitalId !== hospitalId) {
        res.status(403).json({
          code: "CROSS_HOSPITAL_DENIED",
          message: "Teleconsultation session does not belong to this hospital."
        });
        return;
      }
      const linkedAppt = (serverDb.appointments || []).find(
        (a) => (a.id === appointmentId || tc?.appointmentId && a.id === tc.appointmentId) && a.tenantId === access.tenantId
      );
      if (linkedAppt && linkedAppt.hospitalId !== hospitalId) {
        res.status(403).json({
          code: "CROSS_HOSPITAL_DENIED",
          message: "Appointment does not belong to this hospital."
        });
        return;
      }
      const linkCtx = getDoctorLinkAccessContext(claims, hospitalId);
      const targetBranchId = tc?.branchId || linkedAppt?.branchId || "";
      if (linkCtx.ok && !linkCtx.isOwnerOrAdmin && targetBranchId && linkCtx.allowedBranchIds.size > 0 && !linkCtx.allowedBranchIds.has(targetBranchId)) {
        res.status(403).json({
          code: "CROSS_BRANCH_DENIED",
          message: "You do not have access to generate a meeting for this branch."
        });
        return;
      }
      const existingSessionStatus = tc?.status || linkedAppt?.status;
      if (existingSessionStatus === "completed" || existingSessionStatus === "cancelled" || existingSessionStatus === "no_show") {
        res.status(410).json({
          code: "SESSION_CLOSED",
          message: `Cannot generate or repair a video link for a ${existingSessionStatus.replace("_", " ")} consultation.`
        });
        return;
      }
      const assignedDoctorId = tc?.doctorId || linkedAppt?.doctorId || String(req.body?.doctorId || "").trim();
      const assignedBranchId = targetBranchId;
      const doctorManualCfg = assignedDoctorId ? findDoctorMeetingConfig(hospitalId, access.tenantId, assignedDoctorId, assignedBranchId) : void 0;
      const explicitProvider = String(req.body?.provider || "").trim();
      const envVideoDefault = (process.env.VIDEO_PROVIDER || "").trim().toLowerCase();
      const requestedProvider = explicitProvider || (doctorManualCfg ? "google_meet_manual" : "") || rec?.videoProviderMode || (["google_meet_manual", "google_meet", "jitsi", "manual", "webrtc_ready"].includes(envVideoDefault) ? envVideoDefault : "jitsi");
      if (!forceRegenerate && requestedProvider !== "manual" && teleconsultId) {
        const nowMs = Date.now();
        const existingActiveTok = [...serverIntegrations[hospitalId]?.consultJoinTokens || []].reverse().find(
          (tok) => tok.teleconsultId === teleconsultId && !tok.revokedAt && Date.parse(tok.expiresAt) > nowMs && (!explicitProvider || tok.provider === requestedProvider)
        );
        if (existingActiveTok && tc?.meetingProviderStatus === "created") {
          if (requestedProvider === "google_meet_manual") {
            const rawSavedUrl = (tc.meetingUrl && validateGoogleMeetUrl(tc.meetingUrl).valid ? tc.meetingUrl : "") || decryptMeetingUrl(existingActiveTok.encryptedMeetingUrl, getOtpHashSecret()) || (doctorManualCfg?.isActive ? decryptMeetingUrl(doctorManualCfg.meetingUrlEncrypted, getOtpHashSecret()) : "") || "";
            const checked = rawSavedUrl ? validateGoogleMeetUrl(rawSavedUrl) : { valid: false };
            if (checked.valid && checked.normalizedUrl) {
              const canonicalMeetUrl = checked.normalizedUrl;
              if (tc.meetingUrl !== canonicalMeetUrl || tc.consultJoinUrl !== canonicalMeetUrl || tc.meetingRoomStatus !== "ready") {
                tc.meetingUrl = canonicalMeetUrl;
                tc.consultJoinUrl = canonicalMeetUrl;
                tc.meetingRoomStatus = "ready";
                tc.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
                tc.version = (tc.version || 1) + 1;
                persistServerState("video-meeting-canonical-sync", /* @__PURE__ */ new Set([access.tenantId]), false);
              }
              res.json({
                ok: true,
                provider: "google_meet_manual",
                meetingId: tc.meetingId,
                meetingUrl: canonicalMeetUrl,
                maskedUrl: maskMeetingUrl(canonicalMeetUrl),
                doctorMeetingConfigId: existingActiveTok.doctorMeetingConfigId,
                calendarEventId: "",
                consultJoinUrl: canonicalMeetUrl,
                patientJoinUrl: canonicalMeetUrl,
                doctorJoinPath: `/teleconsult/doctor/${encodeURIComponent(teleconsultId || appointmentId)}`,
                status: "READY",
                roomStatus: "ready",
                expiresAt: existingActiveTok.expiresAt,
                recordingDisabledByDefault: true,
                reused: true
              });
              return;
            }
          }
          if (tc?.meetingUrl) {
            const decrypted = decryptMeetingUrl(existingActiveTok.encryptedMeetingUrl, getOtpHashSecret());
            if (decrypted) {
              const isGoogleMeet = existingActiveTok.provider === "google_meet" || existingActiveTok.provider === "google_meet_manual";
              res.json({
                ok: true,
                provider: existingActiveTok.provider,
                meetingId: tc.meetingId,
                meetingUrl: decrypted,
                calendarEventId: tc.calendarEventId || "",
                consultJoinUrl: isGoogleMeet ? decrypted : tc.consultJoinUrl,
                patientJoinUrl: isGoogleMeet ? decrypted : void 0,
                status: "READY",
                expiresAt: existingActiveTok.expiresAt,
                recordingDisabledByDefault: true,
                reused: true
              });
              return;
            }
          }
        }
      }
      const summary = String(req.body?.summary || `TAQVION Video Consultation${appointmentId ? ` [${appointmentId}]` : ""}`).trim();
      const description = String(req.body?.description || "Online medical consultation via TAQVION HMS").trim();
      const startIso = String(req.body?.startIso || (/* @__PURE__ */ new Date()).toISOString());
      const durationMinutes = Math.max(5, Math.min(180, Number(req.body?.durationMinutes) || 20));
      const attendeeEmails = Array.isArray(req.body?.attendeeEmails) ? req.body.attendeeEmails.filter((e) => typeof e === "string" && e.includes("@")) : [];
      let result;
      if (requestedProvider === "google_meet_manual") {
        if (!assignedDoctorId || !doctorManualCfg) {
          result = {
            ok: false,
            provider: "google_meet_manual",
            status: "not_configured",
            errorCode: "DOCTOR_MEETING_NOT_CONFIGURED",
            errorMessage: "Google Meet link is not configured for this doctor."
          };
        } else if (!doctorManualCfg.isActive) {
          result = {
            ok: false,
            provider: "google_meet_manual",
            status: "not_configured",
            errorCode: "DOCTOR_MEETING_DISABLED",
            errorMessage: "Google Meet link is currently disabled for this doctor."
          };
        } else {
          const dec = decryptMeetingUrl(doctorManualCfg.meetingUrlEncrypted, getOtpHashSecret());
          const check = dec ? validateGoogleMeetUrl(dec) : { valid: false, reason: "Unable to read stored Google Meet URL." };
          if (!check.valid || !check.normalizedUrl) {
            result = {
              ok: false,
              provider: "google_meet_manual",
              status: "failed",
              errorCode: "INVALID_DOCTOR_MEET_URL",
              errorMessage: check.reason || "Configured Google Meet URL is invalid."
            };
          } else {
            result = {
              ok: true,
              provider: "google_meet_manual",
              meetingId: doctorManualCfg.id,
              meetingUrl: check.normalizedUrl,
              doctorMeetingConfigId: doctorManualCfg.id,
              status: "created"
            };
          }
        }
      } else if (requestedProvider === "manual") {
        const check = isAllowedManualMeetingUrl(String(req.body?.manualUrl || ""), rec?.jitsiBaseUrl);
        if (!check.valid || !check.normalizedUrl) {
          res.status(400).json({ code: "INVALID_MEETING_URL", message: check.reason || "Invalid meeting link." });
          return;
        }
        result = {
          ok: true,
          provider: "manual",
          meetingId: `manual-${crypto8.randomBytes(6).toString("hex")}`,
          meetingUrl: check.normalizedUrl,
          status: "created"
        };
      } else if (requestedProvider === "jitsi" || requestedProvider === "webrtc_ready") {
        if (requestedProvider === "jitsi" && rec?.jitsiEnabled === false) {
          if (tc) {
            tc.roomRetryCount = (tc.roomRetryCount || 0) + 1;
            tc.roomLastError = "Jitsi Meet is disabled for this hospital. Enable Jitsi Meet in Admin \u2192 Settings \u2192 Telemedicine.";
            tc.meetingProviderStatus = "failed";
            tc.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          }
          res.status(422).json({
            code: "JITSI_DISABLED",
            provider: "jitsi",
            message: "Jitsi Meet is disabled for this hospital. Enable Jitsi Meet in Admin \u2192 Settings \u2192 Telemedicine."
          });
          return;
        }
        result = createJitsiMeeting(
          { hospitalId, teleconsultId, appointmentId, summary, description, startIso, durationMinutes, attendeeEmails },
          rec?.jitsiBaseUrl
        );
      } else {
        const gClientIdCandidate = rec?.clientId || (process.env.GOOGLE_CLIENT_ID || "").trim();
        if (gClientIdCandidate && gClientIdCandidate.includes("@")) {
          result = {
            ok: false,
            provider: "google_meet",
            status: "failed",
            errorCode: "INVALID_OAUTH_CLIENT_ID",
            errorMessage: 'Google OAuth Client ID is invalid (it looks like an email address). Switch Video Provider to "Google Meet (Doctor-Wise Manual Links)" or Jitsi Meet in Admin settings to run without Google OAuth.'
          };
        } else {
          const liveAccessToken = String(req.headers["x-google-access-token"] || "").trim();
          result = await createGoogleMeetEvent(
            { hospitalId, teleconsultId, appointmentId, summary, description, startIso, durationMinutes, attendeeEmails },
            {
              clientId: gClientIdCandidate,
              clientSecret: rec?.clientSecret || (process.env.GOOGLE_CLIENT_SECRET || "").trim(),
              refreshToken: rec?.refreshToken || (process.env.GOOGLE_REFRESH_TOKEN || "").trim(),
              calendarId: rec?.calendarId || (process.env.GOOGLE_CALENDAR_ID || "primary").trim() || "primary",
              liveAccessToken
            }
          );
        }
      }
      if (!result.ok || !result.meetingUrl) {
        if (tc) {
          tc.meetingProviderStatus = result.status === "not_configured" ? "not_configured" : "failed";
          tc.meetingRoomStatus = result.errorCode === "DOCTOR_MEETING_DISABLED" ? "disabled" : result.status === "not_configured" ? "room_pending" : "not_configured";
          tc.meetingProviderError = result.errorMessage;
          tc.roomLastError = result.errorMessage;
          tc.roomRetryCount = (tc.roomRetryCount || 0) + 1;
          tc.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          tc.version = (tc.version || 1) + 1;
          persistServerState("video-meeting-error", /* @__PURE__ */ new Set([access.tenantId]), false);
        }
        res.status(result.status === "not_configured" ? 422 : 502).json({
          code: result.errorCode || "MEETING_CREATE_FAILED",
          provider: result.provider,
          message: result.errorMessage || "Unable to create video meeting."
        });
        return;
      }
      const encryptedUrl = encryptMeetingUrl(result.meetingUrl, getOtpHashSecret());
      const origin = getOriginForLinks(req);
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const expiryHours = Math.max(1, Math.min(168, Number(serverIntegrations[hospitalId]?.whatsapp?.consultLinkExpiryHours) || 24));
      const expiresAt = new Date(Date.now() + expiryHours * 60 * 60 * 1e3).toISOString();
      const isManualDoctorMeet = result.provider === "google_meet_manual";
      const doctorJoinPath = `/teleconsult/doctor/${encodeURIComponent(teleconsultId || appointmentId)}`;
      const hospRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      const existingTokens = hospRec.consultJoinTokens || [];
      const existingUrlToken = tc?.consultJoinUrl?.match(/\/(?:consult\/join|teleconsult\/patient)\/([A-Za-z0-9_-]+)/)?.[1] || "";
      const existingUrlHash = existingUrlToken ? crypto8.createHash("sha256").update(existingUrlToken, "utf8").digest("hex") : "";
      const nowMsForPreserve = Date.now();
      const canPreserveToken = Boolean(
        isManualDoctorMeet && existingUrlToken && existingUrlHash && teleconsultId && tc && (tc.status === "booked" || tc.status === "patient_waiting" || tc.status === "in_consultation")
      );
      const preservedTok = canPreserveToken ? existingTokens.find(
        (tok) => tok.teleconsultId === teleconsultId && tok.hospitalId === hospitalId && tok.tenantId === access.tenantId && tok.doctorId === assignedDoctorId && !tok.revokedAt && Date.parse(tok.expiresAt) > nowMsForPreserve && tok.tokenHash.length === existingUrlHash.length && crypto8.timingSafeEqual(Buffer.from(tok.tokenHash, "hex"), Buffer.from(existingUrlHash, "hex"))
      ) : void 0;
      let opaqueJoinToken;
      let tokenPreserved = false;
      const previousProvider = tc?.videoProvider;
      if (preservedTok) {
        opaqueJoinToken = existingUrlToken;
        tokenPreserved = true;
        preservedTok.provider = result.provider;
        preservedTok.encryptedMeetingUrl = encryptedUrl;
        preservedTok.doctorMeetingConfigId = result.doctorMeetingConfigId;
        preservedTok.expiresAt = Date.parse(preservedTok.expiresAt) > Date.parse(expiresAt) ? preservedTok.expiresAt : expiresAt;
        preservedTok.auditEvents = [
          ...(preservedTok.auditEvents || []).slice(-49),
          { at: ts, action: "lookup", reason: "repaired_to_google_meet_manual" }
        ];
      } else {
        opaqueJoinToken = generateOpaqueConsultToken();
        const tokenHash = crypto8.createHash("sha256").update(opaqueJoinToken, "utf8").digest("hex");
        for (const tok of existingTokens) {
          if (teleconsultId && tok.teleconsultId === teleconsultId && !tok.revokedAt) {
            tok.revokedAt = ts;
          }
        }
        const scheduledDate = tc?.scheduledDate || linkedAppt?.appointmentDate || ts.slice(0, 10);
        const slotTime = tc?.slotTime || linkedAppt?.slotTime || "09:00";
        const safePatientName = String(tc?.patientName || linkedAppt?.patientName || req.body?.patientName || "Patient").trim().slice(0, 80);
        existingTokens.push({
          id: `cjt-${crypto8.randomUUID().slice(0, 12)}`,
          tokenHash,
          tenantId: access.tenantId,
          hospitalId,
          branchId: tc?.branchId || linkedAppt?.branchId || "",
          teleconsultId: teleconsultId || appointmentId || `tc-${crypto8.randomUUID().slice(0, 8)}`,
          appointmentId: appointmentId || tc?.appointmentId || "",
          patientId: tc?.patientId || linkedAppt?.patientId,
          patientName: safePatientName,
          doctorId: assignedDoctorId || tc?.doctorId || linkedAppt?.doctorId,
          doctorName: tc?.doctorName || linkedAppt?.doctorName || "Consultant Doctor",
          departmentName: normalizeDepartmentLabel(tc?.departmentName || linkedAppt?.departmentName || CANONICAL_TELEMEDICINE_LABEL),
          appointmentCode: tc?.roomCode || (linkedAppt?.id ? linkedAppt.id.slice(-8).toUpperCase() : void 0) || appointmentId || "CONSULT",
          appointmentDate: scheduledDate,
          slotTime,
          provider: result.provider,
          encryptedMeetingUrl: encryptedUrl,
          doctorMeetingConfigId: result.doctorMeetingConfigId,
          recordingDisabledByDefault: true,
          expiresAt,
          createdAt: ts,
          auditEvents: []
        });
      }
      const legacyConsultJoinUrl = tokenPreserved && tc?.consultJoinUrl && !isManualDoctorMeet ? tc.consultJoinUrl : `${origin || ""}/consult/join/${opaqueJoinToken}`;
      const legacyPatientJoinUrl = `${origin || ""}/teleconsult/patient/${opaqueJoinToken}`;
      const isGoogleMeetProvider = result.provider === "google_meet_manual" || result.provider === "google_meet";
      const canonicalJoinUrl = isGoogleMeetProvider ? result.meetingUrl : legacyConsultJoinUrl;
      const canonicalPatientJoinUrl = isGoogleMeetProvider ? result.meetingUrl : legacyPatientJoinUrl;
      hospRec.consultJoinTokens = existingTokens.slice(-500);
      serverIntegrations[hospitalId] = hospRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      if (tc) {
        tc.videoProvider = result.provider;
        tc.meetingUrl = result.meetingUrl;
        tc.meetingUrlEncrypted = encryptedUrl;
        tc.doctorMeetingConfigId = result.doctorMeetingConfigId;
        tc.meetingRoomStatus = "ready";
        tc.meetingId = result.meetingId;
        tc.calendarEventId = result.calendarEventId;
        tc.consultJoinUrl = canonicalJoinUrl;
        tc.linkVersion = (tc.linkVersion || 0) + 1;
        tc.meetingExpiresAt = preservedTok ? preservedTok.expiresAt : expiresAt;
        tc.meetingCancelledAt = void 0;
        tc.meetingProviderStatus = "created";
        tc.meetingProviderError = void 0;
        tc.roomLastError = void 0;
        tc.updatedAt = ts;
        tc.version = (tc.version || 1) + 1;
        persistServerState("video-meeting", /* @__PURE__ */ new Set([access.tenantId]), false);
      }
      res.json({
        ok: true,
        provider: result.provider,
        meetingId: result.meetingId,
        meetingUrl: result.meetingUrl,
        maskedUrl: isManualDoctorMeet ? maskMeetingUrl(result.meetingUrl) : void 0,
        doctorMeetingConfigId: result.doctorMeetingConfigId,
        calendarEventId: result.calendarEventId || "",
        consultJoinUrl: canonicalJoinUrl,
        patientJoinUrl: canonicalPatientJoinUrl,
        doctorJoinPath,
        status: "READY",
        roomStatus: "ready",
        expiresAt: preservedTok ? preservedTok.expiresAt : expiresAt,
        recordingDisabledByDefault: true,
        tokenPreserved,
        repairedFromProvider: tokenPreserved && previousProvider && previousProvider !== result.provider ? previousProvider : void 0
      });
    });
    app.post("/api/v1/telemedicine/meeting/cancel", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        "telemedicine.update",
        "appointments.update"
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({
          code: "FORBIDDEN",
          message: auth.message || "Only authorized hospital staff can cancel video meetings."
        });
        return;
      }
      const access = { ok: true, tenantId: auth.tenantId };
      const teleconsultId = String(req.body?.teleconsultId || "").trim();
      const tc = (serverDb.teleconsultSessions || []).find(
        (t) => t.id === teleconsultId && t.tenantId === access.tenantId
      );
      if (!tc) {
        res.status(404).json({ code: "NOT_FOUND", message: "Teleconsultation session not found." });
        return;
      }
      if (tc.hospitalId !== hospitalId) {
        res.status(403).json({ code: "CROSS_HOSPITAL_DENIED", message: "Teleconsultation does not belong to this hospital." });
        return;
      }
      if (tc.videoProvider === "google_meet" && tc.calendarEventId) {
        const rec = serverIntegrations[hospitalId]?.google;
        await cancelGoogleMeetEvent(tc.calendarEventId, {
          clientId: rec?.clientId || (process.env.GOOGLE_CLIENT_ID || "").trim(),
          clientSecret: rec?.clientSecret || (process.env.GOOGLE_CLIENT_SECRET || "").trim(),
          refreshToken: rec?.refreshToken || (process.env.GOOGLE_REFRESH_TOKEN || "").trim(),
          calendarId: rec?.calendarId || (process.env.GOOGLE_CALENDAR_ID || "primary").trim() || "primary"
        });
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const hospRec = serverIntegrations[hospitalId];
      if (hospRec?.consultJoinTokens) {
        for (const tok of hospRec.consultJoinTokens) {
          if (tok.teleconsultId === teleconsultId && !tok.revokedAt) {
            tok.revokedAt = ts;
            tok.auditEvents.push({ at: ts, action: "lookup_denied", reason: "cancelled_by_staff" });
          }
        }
        writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      }
      tc.meetingUrl = void 0;
      tc.meetingUrlEncrypted = void 0;
      tc.consultJoinUrl = void 0;
      tc.meetingCancelledAt = ts;
      tc.meetingProviderStatus = "cancelled";
      tc.updatedAt = ts;
      tc.version = (tc.version || 1) + 1;
      persistServerState("video-meeting-cancel", /* @__PURE__ */ new Set([access.tenantId]), false);
      res.json({ ok: true, status: "cancelled" });
    });
    const resolveConsultJoinToken = (rawToken) => {
      const cleaned = String(rawToken || "").trim();
      if (cleaned.length < 16) return null;
      const hashHex = crypto8.createHash("sha256").update(cleaned, "utf8").digest("hex");
      for (const [hospitalId, rec] of Object.entries(serverIntegrations)) {
        const tok = (rec.consultJoinTokens || []).find(
          (t) => t.tokenHash.length === hashHex.length && crypto8.timingSafeEqual(Buffer.from(t.tokenHash, "hex"), Buffer.from(hashHex, "hex"))
        );
        if (tok) {
          return { hospitalId, rec, tok };
        }
      }
      return null;
    };
    const evaluateConsultJoinAccess = (tok) => {
      const nowMs = Date.now();
      if (tok.revokedAt) {
        return { ok: false, status: 410, code: "TOKEN_REVOKED", message: "This consultation link has been cancelled or replaced." };
      }
      const expMs = new Date(tok.expiresAt).getTime();
      if (Number.isNaN(expMs) || expMs <= nowMs) {
        return { ok: false, status: 410, code: "TOKEN_EXPIRED", message: "This consultation link has expired." };
      }
      const tc = (serverDb.teleconsultSessions || []).find(
        (t) => t.id === tok.teleconsultId && t.tenantId === tok.tenantId && t.hospitalId === tok.hospitalId
      );
      if (tc && (tc.status === "cancelled" || tc.status === "completed" || tc.status === "no_show" || tc.meetingProviderStatus === "cancelled")) {
        return { ok: false, status: 410, code: "SESSION_CLOSED", message: `This consultation is ${tc.status.replace("_", " ")} and can no longer be joined.` };
      }
      const appt = (serverDb.appointments || []).find(
        (a) => a.id === tok.appointmentId && a.tenantId === tok.tenantId
      );
      if (appt && (appt.status === "cancelled" || appt.status === "completed" || appt.status === "no_show")) {
        return { ok: false, status: 410, code: "APPOINTMENT_CLOSED", message: `This appointment is ${appt.status.replace("_", " ")} and can no longer be joined.` };
      }
      if (tok.provider === "google_meet_manual") {
        const scheduledIso = `${tok.appointmentDate}T${tok.slotTime || "09:00"}:00+05:30`;
        const schedMs = new Date(scheduledIso).getTime();
        if (!Number.isNaN(schedMs)) {
          const earliestMs = schedMs - 24 * 60 * 60 * 1e3;
          const latestMs = schedMs + 6 * 60 * 60 * 1e3;
          const isLive = tc?.status === "in_consultation" || tc?.status === "patient_waiting";
          if (!isLive && nowMs < earliestMs) {
            return {
              ok: false,
              status: 403,
              code: "CONSULT_TOO_EARLY",
              message: `This consultation link is valid, but joining opens 24 hours before your scheduled appointment (${tok.appointmentDate} ${tok.slotTime}).`
            };
          }
          if (!isLive && nowMs > latestMs) {
            return {
              ok: false,
              status: 403,
              code: "OUTSIDE_CONSULT_WINDOW",
              message: `The joining window for this consultation (${tok.appointmentDate} ${tok.slotTime}) has ended. Please contact hospital reception.`
            };
          }
        }
      }
      return { ok: true, tc, appt };
    };
    app.get("/api/v1/public/consult/join/:token", (req, res) => {
      const found = resolveConsultJoinToken(String(req.params.token || ""));
      if (!found) {
        res.status(404).json({ code: "INVALID_JOIN_TOKEN", message: "Consultation join link is invalid or not found." });
        return;
      }
      const { hospitalId, tok } = found;
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const access = evaluateConsultJoinAccess(tok);
      if (!access.ok) {
        tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: "lookup_denied", reason: access.code }];
        writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
        res.status(access.status).json({ code: access.code, message: access.message });
        return;
      }
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.tenantId === tok.tenantId);
      if (!hosp) {
        res.status(404).json({ code: "HOSPITAL_NOT_FOUND", message: "Hospital record not found." });
        return;
      }
      tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: "lookup" }];
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      const sessionStatus = access.tc?.status || "booked";
      const apptStatus = access.appt?.status || (sessionStatus === "completed" ? "completed" : sessionStatus === "cancelled" ? "cancelled" : "confirmed");
      const isManualDoctorMeet = tok.provider === "google_meet_manual";
      const otherActive = isManualDoctorMeet && tok.doctorId ? hasOtherActiveConsultationForDoctor(tok.tenantId, hospitalId, tok.doctorId, tok.teleconsultId) : false;
      const doctorCfg = isManualDoctorMeet && tok.doctorId ? findDoctorMeetingConfig(hospitalId, tok.tenantId, tok.doctorId, tok.branchId) : void 0;
      const waitingReason = otherActive ? "previous_consultation_active" : isManualDoctorMeet && (!doctorCfg || !doctorCfg.isActive) ? "doctor_link_unavailable" : sessionStatus !== "in_consultation" ? "waiting_for_doctor" : void 0;
      const meetingReadyToJoin = isManualDoctorMeet ? sessionStatus === "in_consultation" && !otherActive && Boolean(doctorCfg?.isActive) : true;
      res.json({
        ok: true,
        hospital: {
          id: hosp.id,
          name: hosp.name,
          phone: hosp.phone,
          logoDataUrl: hosp.letterhead?.logoDataUrl
        },
        patientName: tok.patientName || access.tc?.patientName || access.appt?.patientName || "Patient",
        doctorName: tok.doctorName,
        departmentName: tok.departmentName,
        appointmentDate: tok.appointmentDate,
        slotTime: tok.slotTime,
        appointmentCode: tok.appointmentCode,
        appointmentStatus: apptStatus,
        provider: tok.provider,
        sessionStatus,
        doctorJoined: Boolean(access.tc?.doctorJoinedAt || sessionStatus === "in_consultation"),
        consultationEnded: sessionStatus === "completed" || sessionStatus === "cancelled",
        waitingForDoctor: !meetingReadyToJoin,
        waitingReason,
        meetingReadyToJoin,
        requiresConsent: true,
        consentAccepted: Boolean(tok.consentAcceptedAt),
        recordingDisabledByDefault: tok.recordingDisabledByDefault,
        expiresAt: tok.expiresAt
      });
    });
    app.post("/api/v1/public/consult/join/:token/consent", (req, res) => {
      const found = resolveConsultJoinToken(String(req.params.token || ""));
      if (!found) {
        res.status(404).json({ code: "INVALID_JOIN_TOKEN", message: "Consultation join link is invalid or not found." });
        return;
      }
      const { hospitalId, tok } = found;
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const access = evaluateConsultJoinAccess(tok);
      if (!access.ok) {
        tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: "lookup_denied", reason: access.code }];
        writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
        res.status(access.status).json({ code: access.code, message: access.message });
        return;
      }
      if (req.body?.consentAccepted !== true) {
        res.status(400).json({ code: "CONSENT_REQUIRED", message: "You must accept the informed consent before joining the video consultation." });
        return;
      }
      const viewerName = String(req.body?.viewerName || "").trim().slice(0, 80) || void 0;
      tok.consentAcceptedAt = tok.consentAcceptedAt || ts;
      if (access.tc) {
        access.tc.patientJoinedAt = access.tc.patientJoinedAt || ts;
        if (access.tc.status === "booked") {
          access.tc.status = "patient_waiting";
        }
        access.tc.updatedAt = ts;
        access.tc.version = (access.tc.version || 1) + 1;
        persistServerState("patient-join", /* @__PURE__ */ new Set([tok.tenantId]), false);
      }
      if (tok.provider === "google_meet_manual") {
        const currentCfg = tok.doctorId ? findDoctorMeetingConfig(hospitalId, tok.tenantId, tok.doctorId, tok.branchId) : void 0;
        if (!currentCfg || !currentCfg.isActive) {
          tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: "lookup_denied", reason: "doctor_link_unavailable", viewerName }];
          writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
          res.status(422).json({
            code: "DOCTOR_MEETING_UNAVAILABLE",
            message: "The doctor video consultation link is currently unavailable. Please contact hospital reception."
          });
          return;
        }
        const otherActive = tok.doctorId ? hasOtherActiveConsultationForDoctor(tok.tenantId, hospitalId, tok.doctorId, tok.teleconsultId) : false;
        if (otherActive) {
          tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: "consent_accepted", viewerName }];
          writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
          res.json({
            ok: true,
            provider: "google_meet_manual",
            meetingReleased: false,
            waitingForDoctor: true,
            waitingReason: "previous_consultation_active",
            message: "You are in the HMS virtual waiting room. The doctor is finishing another consultation \u2014 your link will unlock once admitted.",
            recordingDisabledByDefault: true
          });
          return;
        }
        if (access.tc && access.tc.status !== "in_consultation") {
          tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: "consent_accepted", viewerName }];
          writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
          res.json({
            ok: true,
            provider: "google_meet_manual",
            meetingReleased: false,
            waitingForDoctor: true,
            waitingReason: "waiting_for_doctor",
            message: "Consent recorded. Please stay in the HMS virtual waiting room until your doctor starts the consultation and admits you.",
            recordingDisabledByDefault: true
          });
          return;
        }
        const decryptedLatest = decryptMeetingUrl(currentCfg.meetingUrlEncrypted, getOtpHashSecret());
        if (!decryptedLatest) {
          res.status(500).json({ code: "MEETING_UNAVAILABLE", message: "Unable to unlock the consultation room. Please contact reception." });
          return;
        }
        tok.auditEvents = [
          ...(tok.auditEvents || []).slice(-49),
          { at: ts, action: "consent_accepted", viewerName },
          { at: ts, action: "join_granted", viewerName }
        ];
        writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
        appendServerAudit(
          { userId: tok.patientId || "guest", userName: viewerName || tok.patientName || "Patient", actorRole: "patient", tenantId: tok.tenantId, hospitalId, branchId: tok.branchId },
          "update",
          "telemedicine",
          tok.teleconsultId,
          `Patient access authorized to Google Meet room (${currentCfg.maskedUrl})`
        );
        res.json({
          ok: true,
          provider: "google_meet_manual",
          meetingReleased: true,
          waitingForDoctor: false,
          meetingUrl: decryptedLatest,
          recordingDisabledByDefault: true
        });
        return;
      }
      let meetingUrl = decryptMeetingUrl(tok.encryptedMeetingUrl, getOtpHashSecret());
      if (!meetingUrl && access.tc?.meetingUrl && /^https:\/\//i.test(access.tc.meetingUrl)) {
        const candidateUrl = access.tc.meetingUrl.trim();
        if (!/^https:\/\/meet\.google\.com\//i.test(candidateUrl)) {
          meetingUrl = candidateUrl;
          const reencrypted = encryptMeetingUrl(candidateUrl, getOtpHashSecret());
          tok.encryptedMeetingUrl = reencrypted;
          access.tc.meetingUrlEncrypted = reencrypted;
          console.warn("[teleconsult-consent] Recovered non-manual room URL encryption after key rotation");
          persistServerState("video-meeting-reencrypt", /* @__PURE__ */ new Set([tok.tenantId]), false);
        }
      }
      if (!meetingUrl) {
        res.status(500).json({ code: "MEETING_UNAVAILABLE", message: "Unable to unlock the consultation room. Please ask the doctor to regenerate the link." });
        return;
      }
      tok.auditEvents = [
        ...(tok.auditEvents || []).slice(-49),
        { at: ts, action: "consent_accepted", viewerName },
        { at: ts, action: "join_granted", viewerName }
      ];
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      const doctorJoined = Boolean(access.tc?.doctorJoinedAt || access.tc?.status === "in_consultation");
      res.json({
        ok: true,
        provider: tok.provider,
        meetingReleased: true,
        waitingForDoctor: !doctorJoined,
        meetingUrl,
        recordingDisabledByDefault: true
      });
    });
    const authorizePublicRtcToken = (rawToken) => {
      const found = resolveConsultJoinToken(rawToken);
      if (!found) {
        return { ok: false, status: 404, code: "INVALID_JOIN_TOKEN", message: "Consultation join link is invalid or not found." };
      }
      const { tok } = found;
      const access = evaluateConsultJoinAccess(tok);
      if (!access.ok) {
        return { ok: false, status: access.status, code: access.code, message: access.message };
      }
      if (!tok.consentAcceptedAt) {
        return {
          ok: false,
          status: 403,
          code: "CONSENT_REQUIRED",
          message: "Please accept the informed consent before joining the video consultation."
        };
      }
      return {
        ok: true,
        roomKey: `${tok.tenantId}:${tok.teleconsultId}`,
        tok,
        tc: access.tc
      };
    };
    app.post("/api/v1/public/consult/join/:token/rtc/join", (req, res) => {
      const auth = authorizePublicRtcToken(String(req.params.token || ""));
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      const displayName = String(req.body?.displayName || auth.tok.patientName || "Patient").trim().slice(0, 60) || "Patient";
      handleRtcJoin(auth.roomKey, "patient", displayName, res, auth.tc);
    });
    app.post("/api/v1/public/consult/join/:token/rtc/signal", (req, res) => {
      const auth = authorizePublicRtcToken(String(req.params.token || ""));
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      handleRtcSignal(auth.roomKey, req, res);
    });
    app.get("/api/v1/public/consult/join/:token/rtc/poll", (req, res) => {
      const auth = authorizePublicRtcToken(String(req.params.token || ""));
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      handleRtcPoll(auth.roomKey, req, res, auth.tc?.status);
    });
    app.post("/api/v1/telemedicine/whatsapp-share-event", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        "telemedicine.create",
        "telemedicine.update",
        "appointments.create",
        "appointments.update"
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: auth.message || "Access denied." });
        return;
      }
      const allowedStatuses = [
        "message_prepared",
        "whatsapp_opened",
        "sharing_attempted",
        "manually_confirmed_sent"
      ];
      const rawStatus = String(req.body?.status || "whatsapp_opened").trim();
      const status = allowedStatuses.includes(rawStatus) ? rawStatus : "sharing_attempted";
      const teleconsultId = String(req.body?.teleconsultId || "").trim();
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const tc = teleconsultId ? (serverDb.teleconsultSessions || []).find((t) => t.id === teleconsultId && t.tenantId === auth.tenantId) : void 0;
      if (tc && tc.hospitalId !== hospitalId) {
        res.status(403).json({ code: "CROSS_HOSPITAL_DENIED", message: "Teleconsultation does not belong to this hospital." });
        return;
      }
      if (tc) {
        tc.whatsappShareStatus = status;
        tc.whatsappShareAttemptedAt = ts;
        tc.whatsappShareAttemptedBy = claims.sub;
        tc.updatedAt = ts;
        tc.version = (tc.version || 1) + 1;
        persistServerState("wa-share-event", /* @__PURE__ */ new Set([auth.tenantId]), false);
      }
      res.json({
        ok: true,
        teleconsultId,
        whatsappShareStatus: status,
        whatsappShareAttemptedAt: ts,
        whatsappShareAttemptedBy: claims.sub
      });
    });
    app.post("/api/v1/integrations/whatsapp", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only Hospital Admin or Owner can configure WhatsApp." });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const existing = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      const prev = existing.whatsapp;
      const incomingToken = String(req.body?.accessToken ?? "").trim();
      const incomingVerify = String(req.body?.webhookVerifyToken ?? "").trim();
      existing.whatsapp = {
        enabled: Boolean(req.body?.enabled),
        phoneNumberId: String(req.body?.phoneNumberId ?? prev?.phoneNumberId ?? "").trim(),
        businessAccountId: String(req.body?.businessAccountId ?? prev?.businessAccountId ?? "").trim(),
        apiVersion: String(req.body?.apiVersion ?? prev?.apiVersion ?? "v21.0").trim() || "v21.0",
        senderName: String(req.body?.senderName ?? prev?.senderName ?? "").trim(),
        receptionWhatsAppNumber: String(req.body?.receptionWhatsAppNumber ?? prev?.receptionWhatsAppNumber ?? "").trim(),
        accessToken: incomingToken || prev?.accessToken,
        webhookVerifyToken: incomingVerify || prev?.webhookVerifyToken,
        appSecret: String(req.body?.appSecret ?? "").trim() || prev?.appSecret,
        otpTemplateName: String(req.body?.otpTemplateName ?? prev?.otpTemplateName ?? "").trim() || prev?.otpTemplateName,
        templateLanguage: String(req.body?.templateLanguage ?? prev?.templateLanguage ?? "en").trim() || "en",
        consultLinkExpiryHours: Math.max(1, Math.min(168, Number(req.body?.consultLinkExpiryHours ?? prev?.consultLinkExpiryHours) || 24)),
        enableReminders: req.body?.enableReminders !== void 0 ? Boolean(req.body.enableReminders) : prev?.enableReminders !== false,
        enableCancellationAlerts: req.body?.enableCancellationAlerts !== void 0 ? Boolean(req.body.enableCancellationAlerts) : prev?.enableCancellationAlerts !== false,
        enableRescheduleAlerts: req.body?.enableRescheduleAlerts !== void 0 ? Boolean(req.body.enableRescheduleAlerts) : prev?.enableRescheduleAlerts !== false,
        allowManualResend: req.body?.allowManualResend !== void 0 ? Boolean(req.body.allowManualResend) : prev?.allowManualResend !== false,
        whatsappShareEnabled: req.body?.whatsappShareEnabled !== void 0 ? Boolean(req.body.whatsappShareEnabled) : prev?.whatsappShareEnabled !== false,
        videoConsultEnabled: req.body?.videoConsultEnabled !== void 0 ? Boolean(req.body.videoConsultEnabled) : prev?.videoConsultEnabled !== false,
        defaultCountryCode: String(req.body?.defaultCountryCode ?? prev?.defaultCountryCode ?? "+91").trim() || "+91",
        patientJoinBeforeMinutes: Math.max(5, Math.min(180, Number(req.body?.patientJoinBeforeMinutes ?? prev?.patientJoinBeforeMinutes) || 15)),
        doctorJoinBeforeMinutes: Math.max(5, Math.min(180, Number(req.body?.doctorJoinBeforeMinutes ?? prev?.doctorJoinBeforeMinutes) || 15)),
        allowReceptionJoin: req.body?.allowReceptionJoin !== void 0 ? Boolean(req.body.allowReceptionJoin) : prev?.allowReceptionJoin !== false,
        allowRescheduling: req.body?.allowRescheduling !== void 0 ? Boolean(req.body.allowRescheduling) : prev?.allowRescheduling !== false,
        enableWaitingRoom: req.body?.enableWaitingRoom !== void 0 ? Boolean(req.body.enableWaitingRoom) : prev?.enableWaitingRoom !== false,
        customShareTemplates: {
          ...prev?.customShareTemplates || {},
          ...req.body?.customShareTemplates && typeof req.body.customShareTemplates === "object" ? req.body.customShareTemplates : {}
        },
        templates: {
          ...DEFAULT_WA_TEMPLATES,
          ...prev?.templates || {},
          ...req.body?.templates && typeof req.body.templates === "object" ? req.body.templates : {}
        },
        updatedAt: ts
      };
      serverIntegrations[hospitalId] = existing;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      res.json(buildPublicIntegrationConfig(hospitalId, access.tenantId));
    });
    app.post("/api/v1/integrations/whatsapp/test", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only Hospital Admin or Owner can test WhatsApp configuration." });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      const pub = buildPublicIntegrationConfig(hospitalId, access.tenantId).whatsapp;
      if (!pub.enabled || !pub.hasAccessToken || !pub.phoneNumberId) {
        res.json({
          ok: false,
          status: "not_configured",
          message: "WhatsApp Business API is not configured. Please contact Hospital Administration."
        });
        return;
      }
      res.json({
        ok: true,
        status: "configured",
        message: `WhatsApp Cloud API configuration verified locally (Phone ID set, Token \u2022\u2022\u2022\u2022${pub.tokenLast4}, Template Language: ${pub.templateLanguage}). Confirm template approval and webhook verification inside Meta Business Manager.`
      });
    });
    app.get("/api/v1/telemedicine/whatsapp-status", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || "").trim();
      const appointmentId = String(req.query.appointmentId || "").trim();
      const teleconsultId = String(req.query.teleconsultId || "").trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        "telemedicine.view",
        "telemedicine.create",
        "telemedicine.update",
        "appointments.view",
        "appointments.create",
        "appointments.update"
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: auth.message || "Access denied to this hospital." });
        return;
      }
      const access = { ok: true, tenantId: auth.tenantId };
      const maskPhone = (p) => {
        const d = String(p || "").replace(/\D+/g, "");
        if (d.length < 4) return "\u2022\u2022\u2022\u2022";
        return `+${d.slice(0, 2)}${"\u2022".repeat(Math.max(2, d.length - 6))}${d.slice(-4)}`;
      };
      const logs = (serverDb.whatsappLogs || []).filter(
        (l) => l.tenantId === access.tenantId && l.hospitalId === hospitalId && l.deletedAt === null && (appointmentId && l.appointmentId === appointmentId || teleconsultId && l.teleconsultId === teleconsultId)
      ).slice(0, 20).map((l) => ({
        id: l.id,
        maskedPhone: maskPhone(l.recipientPhone),
        templateName: l.templateName,
        templateKey: l.templateKey,
        status: l.status,
        providerMessageId: l.providerMessageId,
        attempts: l.attempts,
        lastError: l.lastError,
        technicalError: auth.isAdmin ? l.lastError : void 0,
        sentAt: l.lastAttemptAt || l.createdAt,
        deliveredAt: l.deliveredAt,
        readAt: l.readAt,
        sentBy: l.createdBy
      }));
      res.json({ ok: true, logs });
    });
    app.get("/api/v1/integrations/whatsapp/logs", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || "").trim();
      const allowed = getAllowedTenantsForClaims(claims);
      const logs = (serverDb.whatsappLogs || []).filter((l) => {
        if (allowed && !allowed.has(l.tenantId)) return false;
        if (hospitalId && l.hospitalId !== hospitalId) return false;
        return l.deletedAt === null;
      });
      res.json({ logs: logs.slice(0, 150) });
    });
    app.post("/api/v1/integrations/whatsapp/send", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        "telemedicine.create",
        "telemedicine.update",
        "appointments.create",
        "appointments.update"
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: auth.message || "Access denied to this hospital." });
        return;
      }
      const access = { ok: true, tenantId: auth.tenantId };
      const allowedRoles = ["patient", "doctor", "reception", "admin", "staff", "guest", "external"];
      const templateKey = String(req.body?.templateKey || "appointment_confirmation").trim();
      const rawRole = String(req.body?.recipientRole || "patient").trim();
      const recipientRole = allowedRoles.includes(rawRole) ? rawRole : "external";
      const recipientName = String(req.body?.recipientName || "Recipient").trim();
      const recipientPhone = String(req.body?.recipientPhone || "").trim();
      const appointmentId = req.body?.appointmentId ? String(req.body.appointmentId).trim() : void 0;
      const teleconsultId = req.body?.teleconsultId ? String(req.body.teleconsultId).trim() : void 0;
      const rawVars = req.body?.variables && typeof req.body.variables === "object" ? req.body.variables : {};
      const variables = { ...rawVars };
      const isResend = Boolean(req.body?.isResend);
      const explicitConsent = req.body?.consentConfirmed;
      if (explicitConsent === false) {
        res.status(400).json({
          code: "CONSENT_REQUIRED",
          message: "Patient WhatsApp opt-in consent is required before sending notifications."
        });
        return;
      }
      if (!isValidWhatsAppE164(normalizePhoneE164(recipientPhone))) {
        res.status(400).json({
          code: "INVALID_WHATSAPP_NUMBER",
          message: "Please provide a valid WhatsApp mobile number with country code (E.164 format)."
        });
        return;
      }
      const linkedTc = teleconsultId ? (serverDb.teleconsultSessions || []).find((t) => t.id === teleconsultId && t.deletedAt === null) : void 0;
      if (linkedTc && (linkedTc.tenantId !== access.tenantId || linkedTc.hospitalId !== hospitalId)) {
        res.status(403).json({ code: "CROSS_HOSPITAL_DENIED", message: "Teleconsultation does not belong to this hospital." });
        return;
      }
      const linkedAppt = appointmentId ? (serverDb.appointments || []).find((a) => a.id === appointmentId && a.deletedAt === null) : void 0;
      if (linkedAppt && (linkedAppt.tenantId !== access.tenantId || linkedAppt.hospitalId && linkedAppt.hospitalId !== hospitalId)) {
        res.status(403).json({ code: "CROSS_HOSPITAL_DENIED", message: "Appointment does not belong to this hospital." });
        return;
      }
      if (!variables.meetingUrl && linkedTc && (templateKey === "video_consultation_confirmation" || templateKey === "join_teleconsultation")) {
        const directMeetUrl = linkedTc.meetingUrl && validateGoogleMeetUrl(linkedTc.meetingUrl).valid ? validateGoogleMeetUrl(linkedTc.meetingUrl).normalizedUrl : "";
        if (directMeetUrl) {
          variables.meetingUrl = directMeetUrl;
        } else if (linkedTc.videoProvider !== "google_meet_manual" && linkedTc.consultJoinUrl) {
          variables.meetingUrl = linkedTc.consultJoinUrl;
        }
      }
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      if (hosp?.name) {
        variables.hospitalName = hosp.name;
      }
      const rec = serverIntegrations[hospitalId];
      if (isResend && !auth.isAdmin && rec?.whatsapp?.allowManualResend === false) {
        res.status(403).json({
          code: "RESEND_DISABLED",
          message: "Manual resend is disabled by Hospital Administration."
        });
        return;
      }
      if (!serverDb.whatsappLogs) serverDb.whatsappLogs = [];
      const idempotencyKey = `${hospitalId}:${appointmentId || teleconsultId || recipientPhone}:${templateKey}:${recipientRole}`;
      if (!isResend) {
        const existing = serverDb.whatsappLogs.find(
          (l) => l.idempotencyKey === idempotencyKey && (l.status === "sent" || l.status === "delivered" || l.status === "read")
        );
        if (existing) {
          res.json({
            log: existing,
            accepted: true,
            delivered: existing.status === "delivered" || existing.status === "read",
            deduplicated: true,
            message: "Appointment message was already submitted to WhatsApp."
          });
          return;
        }
      }
      const templateName = rec?.whatsapp?.templates?.[templateKey] || DEFAULT_WA_TEMPLATES[templateKey] || templateKey;
      const messagePreview = formatPreviewMessage(templateKey, variables);
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const result = await executeWhatsAppCloudSend(hospitalId, {
        templateKey,
        templateName,
        recipientName,
        recipientPhone,
        messagePreview,
        variables
      });
      const logEntry = {
        id: `wa-${crypto8.randomUUID().slice(0, 10)}`,
        tenantId: access.tenantId,
        hospitalId,
        branchId: req.body?.branchId ? String(req.body.branchId) : void 0,
        idempotencyKey,
        templateKey,
        templateName,
        recipientRole,
        recipientName,
        recipientPhone,
        appointmentId,
        teleconsultId,
        messagePreview,
        status: result.status,
        providerMessageId: result.providerMessageId,
        attempts: 1,
        lastError: result.error,
        lastAttemptAt: ts,
        createdAt: ts,
        createdBy: claims.sub,
        updatedAt: ts,
        updatedBy: claims.sub,
        version: 1,
        deletedAt: null
      };
      serverDb.whatsappLogs.unshift(logEntry);
      if (serverDb.whatsappLogs.length > 500) {
        serverDb.whatsappLogs = serverDb.whatsappLogs.slice(0, 500);
      }
      persistServerState("whatsapp", /* @__PURE__ */ new Set([access.tenantId]), false);
      res.json({
        log: logEntry,
        accepted: result.ok,
        delivered: false,
        // Never mark delivered merely because the API accepted the request; wait for verified webhook
        message: result.ok ? "Appointment message successfully submitted to WhatsApp." : result.error || "Message could not be sent. Please verify the WhatsApp configuration or retry."
      });
    });
    app.post("/api/v1/integrations/whatsapp/retry/:logId", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const logId = String(req.params.logId || "").trim();
      const log = (serverDb.whatsappLogs || []).find((l) => l.id === logId && l.deletedAt === null);
      if (!log) {
        res.status(404).json({ code: "NOT_FOUND", message: "Notification log not found." });
        return;
      }
      const auth = authorizeHospitalTelemedicineAction(claims, log.hospitalId, [
        "telemedicine.create",
        "telemedicine.update",
        "appointments.create",
        "appointments.update"
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: auth.message || "Access denied." });
        return;
      }
      const access = { ok: true, tenantId: auth.tenantId };
      if (!auth.isAdmin && serverIntegrations[log.hospitalId]?.whatsapp?.allowManualResend === false) {
        res.status(403).json({ code: "RESEND_DISABLED", message: "Manual resend is disabled by Hospital Administration." });
        return;
      }
      if ((log.attempts || 0) >= 3) {
        res.status(429).json({ code: "MAX_RETRIES", message: "Maximum 3 delivery attempts reached." });
        return;
      }
      const result = await executeWhatsAppCloudSend(log.hospitalId, {
        templateKey: log.templateKey,
        templateName: log.templateName,
        recipientName: log.recipientName,
        recipientPhone: log.recipientPhone,
        messagePreview: log.messagePreview
      });
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      log.attempts = (log.attempts || 0) + 1;
      log.status = result.status;
      log.providerMessageId = result.providerMessageId ?? log.providerMessageId;
      log.lastError = result.error;
      log.lastAttemptAt = ts;
      log.updatedAt = ts;
      log.version = (log.version || 1) + 1;
      persistServerState("whatsapp-retry", /* @__PURE__ */ new Set([access.tenantId]), false);
      res.json({
        log,
        accepted: result.ok,
        delivered: false,
        message: result.ok ? "Appointment message successfully submitted to WhatsApp." : result.error || "Message could not be sent. Please verify the WhatsApp configuration or retry."
      });
    });
    app.get("/api/v1/webhooks/whatsapp", (req, res) => {
      const mode = String(req.query["hub.mode"] || "");
      const verifyToken2 = String(req.query["hub.verify_token"] || "");
      const challenge = String(req.query["hub.challenge"] || "");
      const expectedEnv = (process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || "").trim();
      const matchesHospital = Object.values(serverIntegrations).some(
        (rec) => rec.whatsapp?.webhookVerifyToken && rec.whatsapp.webhookVerifyToken === verifyToken2
      );
      if (mode === "subscribe" && verifyToken2 && (verifyToken2 === expectedEnv || matchesHospital)) {
        res.status(200).send(challenge);
        return;
      }
      res.status(403).send("Verification failed");
    });
    app.post("/api/v1/webhooks/whatsapp", (req, res) => {
      const envAppSecret = normalizeEnvValue(process.env.WHATSAPP_APP_SECRET);
      const hospAppSecret = Object.values(serverIntegrations).find((r) => r.whatsapp?.appSecret)?.whatsapp?.appSecret;
      const appSecret = envAppSecret || hospAppSecret || "";
      if (appSecret) {
        const rawBody = req.rawBody ?? JSON.stringify(req.body || {});
        const sigHeader = String(req.headers["x-hub-signature-256"] || "");
        if (!verifyMetaWebhookSignature(rawBody, sigHeader, appSecret)) {
          safeOtpLog("warn", "whatsapp_webhook_rejected", { reason: "invalid_signature" });
          res.status(401).json({ code: "INVALID_SIGNATURE", message: "Invalid WhatsApp webhook signature." });
          return;
        }
      }
      try {
        const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
        let touchedDb = false;
        let touchedOtp = false;
        const ts = (/* @__PURE__ */ new Date()).toISOString();
        for (const entry of entries) {
          const changes = Array.isArray(entry?.changes) ? entry.changes : [];
          for (const ch of changes) {
            const statuses = Array.isArray(ch?.value?.statuses) ? ch.value.statuses : [];
            for (const st of statuses) {
              const msgId = String(st?.id || "");
              const state = String(st?.status || "");
              if (!msgId || !["sent", "delivered", "read", "failed"].includes(state)) continue;
              const log = (serverDb.whatsappLogs || []).find((l) => l.providerMessageId === msgId);
              if (log) {
                log.status = state;
                if (state === "delivered") log.deliveredAt = ts;
                if (state === "read") log.readAt = ts;
                if (state === "failed") {
                  log.lastError = st?.errors?.[0]?.title || st?.errors?.[0]?.message || "Delivery failed";
                }
                log.updatedAt = ts;
                log.version = (log.version || 1) + 1;
                touchedDb = true;
              }
              const otpChallenge = serverOtpState.challenges.find((c) => c.providerRequestId === msgId);
              if (otpChallenge) {
                const mapped = mapWhatsAppDeliveryToOtpStatus(state);
                if (mapped) {
                  otpChallenge.deliveryStatus = mapped;
                  otpChallenge.deliveryUpdatedAt = ts;
                  touchedOtp = true;
                }
              }
            }
          }
        }
        if (touchedDb) {
          persistServerState("whatsapp-webhook", null, false);
        }
        if (touchedOtp) {
          persistOtpState();
        }
      } catch {
      }
      res.sendStatus(200);
    });
    const logAndSendUniversalWhatsApp = async (input) => {
      if (!serverDb.whatsappLogs) serverDb.whatsappLogs = [];
      const normalizedPhone = normalizePhoneE164(input.recipientPhone);
      const idempotencyKey = `${input.hospitalId}:${input.appointmentId || input.teleconsultId || normalizedPhone}:${input.templateKey}:${input.recipientRole}:${normalizedPhone}`;
      if (!input.forceSend) {
        const existing = serverDb.whatsappLogs.find(
          (l) => l.idempotencyKey === idempotencyKey && (l.status === "sent" || l.status === "delivered" || l.status === "read")
        );
        if (existing) return { log: existing, delivered: true, deduplicated: true };
      }
      const rec = serverIntegrations[input.hospitalId];
      const templateName = rec?.whatsapp?.templates?.[input.templateKey] || DEFAULT_WA_TEMPLATES[input.templateKey] || input.templateKey;
      const messagePreview = formatPreviewMessage(input.templateKey, input.variables);
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const result = await executeWhatsAppCloudSend(input.hospitalId, {
        templateKey: input.templateKey,
        templateName,
        recipientName: input.recipientName,
        recipientPhone: normalizedPhone,
        messagePreview,
        variables: input.variables
      });
      const logEntry = {
        id: `wa-${crypto8.randomUUID().slice(0, 10)}`,
        tenantId: input.tenantId,
        hospitalId: input.hospitalId,
        branchId: input.branchId,
        idempotencyKey,
        templateKey: input.templateKey,
        templateName,
        recipientRole: input.recipientRole,
        recipientName: input.recipientName,
        recipientPhone: normalizedPhone ? `+${normalizedPhone}` : input.recipientPhone,
        appointmentId: input.appointmentId,
        teleconsultId: input.teleconsultId,
        messagePreview,
        status: result.status,
        providerMessageId: result.providerMessageId,
        attempts: 1,
        lastError: result.error,
        lastAttemptAt: ts,
        createdAt: ts,
        createdBy: input.actorId,
        updatedAt: ts,
        updatedBy: input.actorId,
        version: 1,
        deletedAt: null
      };
      serverDb.whatsappLogs.unshift(logEntry);
      if (serverDb.whatsappLogs.length > 500) {
        serverDb.whatsappLogs = serverDb.whatsappLogs.slice(0, 500);
      }
      persistServerState("whatsapp-universal", /* @__PURE__ */ new Set([input.tenantId]), false);
      return { log: logEntry, delivered: result.ok, deduplicated: false };
    };
    app.post("/api/v1/integrations/whatsapp/send-any", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId || !isHospitalStaffClaims(claims, hospitalId)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only authorized hospital staff can send universal WhatsApp notifications." });
        return;
      }
      const recipientPhone = String(req.body?.recipientPhone || "").trim();
      const normalized = normalizePhoneE164(recipientPhone);
      if (!isValidWhatsAppE164(normalized)) {
        res.status(400).json({
          code: "INVALID_PHONE",
          message: "Enter a valid WhatsApp number with country code (e.g. +919876543210, 7\u201315 digits)."
        });
        return;
      }
      if (req.body?.consentConfirmed !== true) {
        res.status(400).json({
          code: "CONSENT_REQUIRED",
          message: "Recipient WhatsApp messaging consent must be confirmed before sending."
        });
        return;
      }
      const allowedRoles = ["patient", "doctor", "reception", "admin", "staff", "guest", "external"];
      const rawRole = String(req.body?.recipientRole || "external").trim();
      const recipientRole = allowedRoles.includes(rawRole) ? rawRole : "external";
      const templateKey = String(req.body?.templateKey || "appointment_confirmation").trim();
      const recipientName = String(req.body?.recipientName || "Recipient").trim();
      const variables = req.body?.variables && typeof req.body.variables === "object" ? req.body.variables : {};
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
      const result = await logAndSendUniversalWhatsApp({
        hospitalId,
        tenantId: access.tenantId,
        branchId: req.body?.branchId ? String(req.body.branchId) : void 0,
        templateKey,
        recipientRole,
        recipientName,
        recipientPhone: `+${normalized}`,
        appointmentId: req.body?.appointmentId ? String(req.body.appointmentId).trim() : void 0,
        teleconsultId: req.body?.teleconsultId ? String(req.body.teleconsultId).trim() : void 0,
        variables: {
          hospitalName: hosp?.name || "Hospital",
          hospitalPhone: hosp?.phone || "",
          ...variables
        },
        actorId: claims.sub,
        forceSend: true
      });
      res.json(result);
    });
    app.get("/api/v1/public/hospitals/:hospitalId/doctors", (req, res) => {
      const hospitalId = String(req.params.hospitalId || "").trim();
      const dateStr = String(req.query.date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10)).slice(0, 10);
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      if (!hosp) {
        res.status(404).json({ code: "NOT_FOUND", message: "Hospital not found." });
        return;
      }
      const branches = (serverDb.branches || []).filter(
        (b) => b.tenantId === hosp.tenantId && b.hospitalId === hosp.id && b.deletedAt === null && b.isActive
      );
      const roleIds = new Set(
        (serverDb.roles || []).filter((r) => r.tenantId === hosp.tenantId && r.deletedAt === null && (r.code === "doctor" || r.code === "resident")).map((r) => r.id)
      );
      const docUserIds = new Set(
        (serverDb.memberships || []).filter((m) => m.tenantId === hosp.tenantId && m.hospitalId === hosp.id && m.deletedAt === null && m.isActive && m.roleIds.some((rid) => roleIds.has(rid))).map((m) => m.userId)
      );
      const defaultSlots = ["09:30", "10:00", "10:30", "11:00", "11:30", "12:00", "14:30", "15:00", "15:30", "16:00", "16:30", "17:00"];
      const doctors = (serverDb.users || []).filter((u) => u.deletedAt === null && u.isActive && docUserIds.has(u.id)).map((doc) => {
        const opdSch = (serverDb.doctorSchedules || []).find(
          (s) => s.tenantId === hosp.tenantId && s.doctorId === doc.id && s.deletedAt === null && s.isActive
        );
        const teleSch = (serverDb.teleconsultSchedules || []).find(
          (s) => s.tenantId === hosp.tenantId && s.doctorId === doc.id && s.deletedAt === null && s.isActive
        );
        const bookedSlots = new Set(
          (serverDb.appointments || []).filter(
            (a) => a.tenantId === hosp.tenantId && a.doctorId === doc.id && a.appointmentDate === dateStr && a.deletedAt === null && a.status !== "cancelled"
          ).map((a) => a.slotTime)
        );
        const slots = defaultSlots.map((time) => ({ time, available: !bookedSlots.has(time) }));
        const rawDept = opdSch?.departmentName || teleSch?.departmentName || doc.departmentName || "General Medicine";
        const normalizedDept = normalizeDepartmentLabel(rawDept);
        const hasOnlineSchedule = Boolean(teleSch && teleSch.isActive);
        const supportsOnline = hasOnlineSchedule || Boolean(opdSch);
        const ineligibilityReason = !supportsOnline ? "No active OPD or video consultation schedule configured." : !hasOnlineSchedule ? "Available for clinic visits; enable a Telemedicine schedule for dedicated online slots." : void 0;
        return {
          doctorId: doc.id,
          fullName: doc.fullName,
          departmentName: normalizedDept,
          canonicalServiceLabel: CANONICAL_TELEMEDICINE_LABEL,
          designation: doc.designation || "Consultant Doctor",
          supportsOnline,
          hasVideoSchedule: hasOnlineSchedule,
          ineligibilityReason,
          consultationFeePaise: teleSch?.feePaise ?? 5e4,
          slots
        };
      });
      res.json({
        hospital: {
          id: hosp.id,
          name: hosp.name,
          phone: hosp.phone,
          email: hosp.email,
          website: hosp.website || hosp.letterhead?.website || "",
          city: hosp.address?.city || "",
          state: hosp.address?.state || "",
          logoDataUrl: hosp.letterhead?.logoDataUrl && (hosp.letterhead.logoDataUrl.startsWith("data:image/") || hosp.letterhead.logoDataUrl.startsWith("https://")) ? hosp.letterhead.logoDataUrl : void 0
        },
        branches: branches.map((b) => ({ id: b.id, name: b.name, code: b.code })),
        doctors
      });
    });
    app.post("/api/v1/public/appointments", async (req, res) => {
      const fullName = String(req.body?.fullName || "").trim();
      const countryCode = String(req.body?.countryCode || "91").replace(/\D+/g, "") || "91";
      const mobileRaw = String(req.body?.mobile || "").trim();
      const whatsappRaw = String(req.body?.whatsappNumber || mobileRaw).trim();
      const email = String(req.body?.email || "").trim().toLowerCase();
      const hospitalId = String(req.body?.hospitalId || "").trim();
      const doctorId = String(req.body?.doctorId || "").trim();
      const departmentNameInput = String(req.body?.departmentName || "").trim();
      const appointmentDate = String(req.body?.appointmentDate || "").slice(0, 10);
      const slotTime = String(req.body?.slotTime || "").trim();
      const appointmentType = req.body?.appointmentType === "teleconsultation" ? "teleconsultation" : "in_person";
      const reason = String(req.body?.reason || "").trim();
      const whatsappConsent = Boolean(req.body?.whatsappConsent);
      const mobileE164 = normalizePhoneE164(mobileRaw, countryCode);
      const waE164 = normalizePhoneE164(whatsappRaw, countryCode);
      if (fullName.length < 2) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: "Full name is required." });
        return;
      }
      if (!isValidWhatsAppE164(mobileE164) || !isValidWhatsAppE164(waE164)) {
        res.status(400).json({
          code: "INVALID_PHONE",
          message: "Please enter a valid mobile and WhatsApp number with country code (7\u201315 digits)."
        });
        return;
      }
      if (!hospitalId || !doctorId || !/^\d{4}-\d{2}-\d{2}$/.test(appointmentDate) || !slotTime) {
        res.status(400).json({
          code: "VALIDATION_ERROR",
          message: "Please select hospital, doctor, appointment date, and time slot."
        });
        return;
      }
      if (email && !email.includes("@")) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: "Please enter a valid email address or leave it blank." });
        return;
      }
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      if (!hosp) {
        res.status(404).json({ code: "NOT_FOUND", message: "Selected hospital not found." });
        return;
      }
      const branch = (serverDb.branches || []).find((b) => b.tenantId === hosp.tenantId && b.hospitalId === hosp.id && b.deletedAt === null && b.isActive) || (serverDb.branches || []).find((b) => b.tenantId === hosp.tenantId && b.deletedAt === null);
      if (!branch) {
        res.status(400).json({ code: "NO_BRANCH", message: "Hospital has no active branch configured." });
        return;
      }
      const doctor = (serverDb.users || []).find((u) => u.id === doctorId && u.deletedAt === null && u.isActive);
      if (!doctor) {
        res.status(404).json({ code: "NOT_FOUND", message: "Selected doctor not found." });
        return;
      }
      const slotTaken = (serverDb.appointments || []).find(
        (a) => a.tenantId === hosp.tenantId && a.doctorId === doctor.id && a.appointmentDate === appointmentDate && a.slotTime === slotTime && a.deletedAt === null && a.status !== "cancelled"
      );
      if (slotTaken) {
        res.status(409).json({
          code: "SLOT_TAKEN",
          message: `The ${slotTime} slot on ${appointmentDate} with ${doctor.fullName} is already booked. Please choose another time.`
        });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const opdSch = (serverDb.doctorSchedules || []).find(
        (s) => s.tenantId === hosp.tenantId && s.doctorId === doctor.id && s.deletedAt === null
      );
      const departmentName = departmentNameInput || opdSch?.departmentName || doctor.departmentName || "General Medicine";
      const guestPatId = `pat-gst-${crypto8.randomUUID().slice(0, 8)}`;
      const uhidSeq = (serverDb.patients || []).filter((p) => p.tenantId === hosp.tenantId).length + 1;
      const uhid = `${branch.code}/GST/${String(uhidSeq).padStart(5, "0")}`;
      const newPatient = {
        id: guestPatId,
        tenantId: hosp.tenantId,
        hospitalId: hosp.id,
        branchId: branch.id,
        uhid,
        fullName,
        mobile: `+${mobileE164}`,
        email: email || void 0,
        gender: "other",
        ageYears: 0,
        payerClass: "cash",
        bloodGroup: "unknown",
        address: { line1: "Guest Booking", city: hosp.address?.city || "", state: hosp.address?.state || "", pinCode: hosp.address?.pinCode || "000000" },
        emergencyContact: { name: fullName, relation: "Self", mobile: `+${mobileE164}` },
        idProofs: [],
        allergies: [],
        allergyStatus: "unverified",
        alerts: [],
        createdAt: ts,
        createdBy: "public-guest",
        updatedAt: ts,
        updatedBy: "public-guest",
        version: 1,
        deletedAt: null
      };
      serverDb.patients.unshift(newPatient);
      const aptId = `apt-gst-${crypto8.randomUUID().slice(0, 8)}`;
      const newApt = {
        id: aptId,
        tenantId: hosp.tenantId,
        hospitalId: hosp.id,
        branchId: branch.id,
        patientId: guestPatId,
        patientName: fullName,
        patientUhid: uhid,
        doctorId: doctor.id,
        doctorName: doctor.fullName,
        departmentName,
        appointmentDate,
        slotTime,
        source: "portal",
        visitType: "new",
        appointmentType,
        status: "booked",
        chiefComplaint: reason || "General consultation",
        bookedAt: ts,
        createdAt: ts,
        createdBy: "public-guest",
        updatedAt: ts,
        updatedBy: "public-guest",
        version: 1,
        deletedAt: null
      };
      serverDb.appointments.unshift(newApt);
      let teleconsultId;
      if (appointmentType === "teleconsultation") {
        const teleSch = (serverDb.teleconsultSchedules || []).find(
          (s) => s.tenantId === hosp.tenantId && s.doctorId === doctor.id && s.deletedAt === null
        );
        teleconsultId = `tc-gst-${crypto8.randomUUID().slice(0, 8)}`;
        const roomCode = `GST-${crypto8.randomBytes(3).toString("hex").toUpperCase()}`;
        serverDb.teleconsultSessions.unshift({
          id: teleconsultId,
          tenantId: hosp.tenantId,
          hospitalId: hosp.id,
          branchId: branch.id,
          appointmentId: aptId,
          appointmentType: "teleconsultation",
          roomCode,
          patientId: guestPatId,
          patientName: fullName,
          patientUhid: uhid,
          patientAgeYears: 0,
          patientMobile: `+${mobileE164}`,
          doctorId: doctor.id,
          doctorName: doctor.fullName,
          departmentName,
          scheduledDate: appointmentDate,
          slotTime,
          bookingSource: "portal",
          chiefComplaint: reason || "Online consultation",
          status: "booked",
          serviceId: teleSch?.teleconsultServiceId || "svc-tele",
          feePaise: teleSch?.feePaise ?? 5e4,
          paymentStatus: "pending",
          recordingEnabled: false,
          patientRecordingConsent: false,
          createdAt: ts,
          createdBy: "public-guest",
          updatedAt: ts,
          updatedBy: "public-guest",
          version: 1,
          deletedAt: null
        });
      }
      const rawTrackingToken = crypto8.randomBytes(24).toString("base64url");
      const rawInviteToken = crypto8.randomBytes(24).toString("base64url");
      const expiresAt = new Date(Date.now() + 1e3 * 60 * 60 * 24 * 7).toISOString();
      const handoffCode = String(crypto8.randomInt(1e5, 999999));
      const inviteRecord = {
        id: `ginv-${crypto8.randomUUID().slice(0, 8)}`,
        tenantId: hosp.tenantId,
        hospitalId: hosp.id,
        branchId: branch.id,
        appointmentId: aptId,
        teleconsultId,
        tokenHash: sha256Hex2(rawInviteToken),
        trackingTokenHash: sha256Hex2(rawTrackingToken),
        guestName: fullName,
        guestPhoneE164: `+${mobileE164}`,
        guestWhatsAppE164: `+${waE164}`,
        guestEmail: email || void 0,
        doctorId: doctor.id,
        doctorName: doctor.fullName,
        departmentName,
        appointmentDate,
        slotTime,
        appointmentType,
        reason: reason || void 0,
        whatsappConsent,
        consentCapturedAt: whatsappConsent ? ts : void 0,
        expiresAt,
        otpAttempts: 0,
        staffHandoffCode: handoffCode,
        doctorApprovalStatus: "pending_verification",
        createdAt: ts,
        updatedAt: ts
      };
      const intRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: hosp.tenantId };
      if (!intRec.guestInvites) intRec.guestInvites = [];
      intRec.guestInvites.unshift(inviteRecord);
      if (intRec.guestInvites.length > 500) intRec.guestInvites = intRec.guestInvites.slice(0, 500);
      serverIntegrations[hospitalId] = intRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      persistServerState("public-booking", /* @__PURE__ */ new Set([hosp.tenantId]), false);
      const origin = getOriginForLinks(req);
      const trackingPath = `/track/${rawTrackingToken}`;
      const consultPath = `/guest-consult/${rawInviteToken}`;
      const trackingUrl = origin ? `${origin}${trackingPath}` : trackingPath;
      const consultUrl = origin ? `${origin}${consultPath}` : consultPath;
      const aptCode = aptId.slice(-8).toUpperCase();
      const baseVars = {
        hospitalName: hosp.name,
        hospitalPhone: hosp.phone || "",
        patientName: fullName,
        doctorName: doctor.fullName,
        date: appointmentDate,
        time: slotTime,
        type: appointmentType === "teleconsultation" ? "Online Video" : "In-Person",
        appointmentId: aptCode,
        meetingUrl: appointmentType === "teleconsultation" ? consultUrl : trackingUrl,
        trackingUrl
      };
      const notificationResults = {};
      if (whatsappConsent) {
        const patWa = await logAndSendUniversalWhatsApp({
          hospitalId: hosp.id,
          tenantId: hosp.tenantId,
          branchId: branch.id,
          templateKey: appointmentType === "teleconsultation" ? "guest_invite" : "appointment_confirmation",
          recipientRole: "guest",
          recipientName: fullName,
          recipientPhone: `+${waE164}`,
          appointmentId: aptId,
          teleconsultId,
          variables: baseVars,
          actorId: "public-guest"
        });
        notificationResults.patient = {
          delivered: patWa.delivered,
          status: patWa.log.status,
          error: patWa.log.lastError
        };
      } else {
        notificationResults.patient = { delivered: false, status: "skipped_no_consent" };
      }
      if (doctor.mobile) {
        const docWa = await logAndSendUniversalWhatsApp({
          hospitalId: hosp.id,
          tenantId: hosp.tenantId,
          branchId: branch.id,
          templateKey: "appointment_confirmation",
          recipientRole: "doctor",
          recipientName: doctor.fullName,
          recipientPhone: doctor.mobile,
          appointmentId: aptId,
          teleconsultId,
          variables: baseVars,
          actorId: "public-guest"
        });
        notificationResults.doctor = {
          delivered: docWa.delivered,
          status: docWa.log.status,
          error: docWa.log.lastError
        };
      }
      const receptionPhone = intRec.whatsapp?.receptionWhatsAppNumber || hosp.phone || "";
      const receptionNormalized = normalizePhoneE164(receptionPhone);
      if (receptionNormalized && isValidWhatsAppE164(receptionNormalized)) {
        const recWa = await logAndSendUniversalWhatsApp({
          hospitalId: hosp.id,
          tenantId: hosp.tenantId,
          branchId: branch.id,
          templateKey: "appointment_confirmation",
          recipientRole: "reception",
          recipientName: `${hosp.name} Reception`,
          recipientPhone: `+${receptionNormalized}`,
          appointmentId: aptId,
          teleconsultId,
          variables: baseVars,
          actorId: "public-guest"
        });
        notificationResults.reception = {
          delivered: recWa.delivered,
          status: recWa.log.status,
          error: recWa.log.lastError
        };
      } else {
        notificationResults.reception = {
          delivered: false,
          status: "skipped_no_reception_phone",
          error: "Configure Reception WhatsApp Number in Admin \u2192 Branding & Integrations."
        };
      }
      res.status(201).json({
        appointmentId: aptId,
        appointmentCode: aptCode,
        teleconsultId,
        status: "booked",
        hospital: {
          id: hosp.id,
          name: hosp.name,
          phone: hosp.phone,
          logoDataUrl: hosp.letterhead?.logoDataUrl
        },
        doctorName: doctor.fullName,
        departmentName,
        appointmentDate,
        slotTime,
        appointmentType,
        trackingPath,
        trackingUrl,
        consultPath,
        consultUrl,
        expiresAt,
        notifications: notificationResults
      });
    });
    app.get("/api/v1/public/appointments/track/:token", (req, res) => {
      const found = findGuestInviteByToken(String(req.params.token || "").trim(), "trackingTokenHash");
      if (!found) {
        res.status(404).json({ code: "NOT_FOUND", message: "Tracking link not found or invalid." });
        return;
      }
      const { invite, hospitalId } = found;
      if (new Date(invite.expiresAt).getTime() < Date.now()) {
        res.status(410).json({ code: "LINK_EXPIRED", message: "This appointment link has expired." });
        return;
      }
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
      const apt = (serverDb.appointments || []).find((a) => a.id === invite.appointmentId && a.deletedAt === null);
      const tc = invite.teleconsultId ? (serverDb.teleconsultSessions || []).find((t) => t.id === invite.teleconsultId && t.deletedAt === null) : void 0;
      const sameDocQueue = (serverDb.appointments || []).filter(
        (a) => a.tenantId === invite.tenantId && a.doctorId === invite.doctorId && a.appointmentDate === invite.appointmentDate && a.deletedAt === null && (a.status === "booked" || a.status === "arrived" || a.status === "in_consultation")
      );
      const queueIdx = sameDocQueue.findIndex((a) => a.id === invite.appointmentId);
      res.json({
        appointmentCode: invite.appointmentId.slice(-8).toUpperCase(),
        status: apt?.status || "booked",
        guestName: invite.guestName,
        doctorName: invite.doctorName,
        departmentName: invite.departmentName,
        appointmentDate: invite.appointmentDate,
        slotTime: invite.slotTime,
        appointmentType: invite.appointmentType,
        queuePosition: queueIdx >= 0 ? queueIdx + 1 : null,
        totalInQueue: sameDocQueue.length,
        teleconsultStatus: tc?.status || null,
        doctorApprovalStatus: invite.doctorApprovalStatus,
        hospital: hosp ? {
          id: hosp.id,
          name: hosp.name,
          phone: hosp.phone,
          email: hosp.email,
          logoDataUrl: hosp.letterhead?.logoDataUrl && (hosp.letterhead.logoDataUrl.startsWith("data:image/") || hosp.letterhead.logoDataUrl.startsWith("https://")) ? hosp.letterhead.logoDataUrl : void 0
        } : null
      });
    });
    app.post("/api/v1/public/guest/request-otp", async (req, res) => {
      const rawToken = String(req.body?.inviteToken || "").trim();
      const found = findGuestInviteByToken(rawToken, "tokenHash");
      if (!found) {
        res.status(404).json({ code: "INVALID_INVITE", message: "Invalid consultation link." });
        return;
      }
      const { invite, hospitalId } = found;
      if (new Date(invite.expiresAt).getTime() < Date.now()) {
        res.status(410).json({ code: "LINK_EXPIRED", message: "This consultation link has expired." });
        return;
      }
      if (invite.otpLastSentAt && Date.now() - new Date(invite.otpLastSentAt).getTime() < 3e4) {
        res.status(429).json({ code: "RATE_LIMITED", message: "Please wait 30 seconds before requesting another OTP." });
        return;
      }
      const otpCode = String(crypto8.randomInt(1e5, 999999));
      const salt = crypto8.randomBytes(16).toString("hex");
      const otpHash = sha256Hex2(`${salt}:${otpCode}`);
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      invite.otpHash = otpHash;
      invite.otpSalt = salt;
      invite.otpExpiresAt = new Date(Date.now() + 10 * 6e4).toISOString();
      invite.otpAttempts = 0;
      invite.otpLastSentAt = ts;
      invite.staffHandoffCode = otpCode;
      invite.updatedAt = ts;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
      const waOut = await logAndSendUniversalWhatsApp({
        hospitalId,
        tenantId: invite.tenantId,
        branchId: invite.branchId,
        templateKey: "guest_otp",
        recipientRole: "guest",
        recipientName: invite.guestName,
        recipientPhone: invite.guestWhatsAppE164,
        appointmentId: invite.appointmentId,
        teleconsultId: invite.teleconsultId,
        variables: {
          hospitalName: hosp?.name || "Hospital",
          patientName: invite.guestName,
          otpCode
        },
        actorId: "guest-otp",
        forceSend: true
      });
      const maskedPhone = `${invite.guestWhatsAppE164.slice(0, 4)}****${invite.guestWhatsAppE164.slice(-3)}`;
      res.json({
        sentViaWhatsApp: waOut.delivered,
        maskedPhone,
        expiresInMinutes: 10,
        message: waOut.delivered ? `A 6-digit verification code was sent to your WhatsApp (${maskedPhone}).` : "WhatsApp Cloud API is not active for this hospital yet. Ask reception or your doctor for the 6-digit guest verification code shown on their waiting room screen."
      });
    });
    app.post("/api/v1/public/guest/verify-otp", (req, res) => {
      const rawToken = String(req.body?.inviteToken || "").trim();
      const enteredName = String(req.body?.guestName || "").trim();
      const enteredOtp = String(req.body?.otpCode || "").replace(/\D+/g, "");
      if (enteredName.length < 2 || enteredOtp.length !== 6) {
        res.status(400).json({ code: "VALIDATION_ERROR", message: "Enter your full name and the 6-digit verification code." });
        return;
      }
      const found = findGuestInviteByToken(rawToken, "tokenHash");
      if (!found) {
        res.status(404).json({ code: "INVALID_INVITE", message: "Invalid consultation link." });
        return;
      }
      const { invite } = found;
      if (new Date(invite.expiresAt).getTime() < Date.now()) {
        res.status(410).json({ code: "LINK_EXPIRED", message: "This consultation link has expired." });
        return;
      }
      if ((invite.otpAttempts || 0) >= 5) {
        res.status(429).json({ code: "TOO_MANY_ATTEMPTS", message: "Too many invalid attempts. Please request a new code." });
        return;
      }
      const hasValidOtpHash = invite.otpHash && invite.otpSalt && invite.otpExpiresAt && new Date(invite.otpExpiresAt).getTime() >= Date.now() && safeEqualsHex(sha256Hex2(`${invite.otpSalt}:${enteredOtp}`), invite.otpHash);
      const hasValidHandoff = Boolean(invite.staffHandoffCode) && safeEqualsHex(sha256Hex2(enteredOtp), sha256Hex2(invite.staffHandoffCode));
      if (!hasValidOtpHash && !hasValidHandoff) {
        invite.otpAttempts = (invite.otpAttempts || 0) + 1;
        invite.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
        writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
        res.status(401).json({ code: "INVALID_OTP", message: "Invalid or expired verification code." });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      invite.verifiedAt = ts;
      invite.verifiedName = enteredName;
      invite.checkedInAt = invite.checkedInAt || ts;
      invite.otpHash = void 0;
      invite.otpSalt = void 0;
      invite.otpExpiresAt = void 0;
      invite.otpAttempts = 0;
      if (invite.doctorApprovalStatus === "pending_verification") {
        invite.doctorApprovalStatus = "waiting_approval";
      }
      invite.updatedAt = ts;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      const apt = (serverDb.appointments || []).find((a) => a.id === invite.appointmentId && a.deletedAt === null);
      if (apt && apt.status === "booked") {
        apt.status = "arrived";
        apt.arrivedAt = apt.arrivedAt || ts;
        apt.updatedAt = ts;
      }
      if (invite.teleconsultId) {
        const tc = (serverDb.teleconsultSessions || []).find((t) => t.id === invite.teleconsultId && t.deletedAt === null);
        if (tc && tc.status === "booked") {
          tc.status = "patient_waiting";
          tc.patientJoinedAt = tc.patientJoinedAt || ts;
          tc.updatedAt = ts;
        }
      }
      persistServerState("guest-checkin", /* @__PURE__ */ new Set([invite.tenantId]), false);
      const { token: guestToken } = signToken({
        kind: "guest_consult",
        inviteId: invite.id,
        hospitalId: invite.hospitalId,
        tenantId: invite.tenantId,
        appointmentId: invite.appointmentId,
        teleconsultId: invite.teleconsultId || "",
        guestName: enteredName
      });
      res.json({
        guestToken,
        guestName: enteredName,
        doctorApprovalStatus: invite.doctorApprovalStatus
      });
    });
    const extractGuestClaims = (req, res) => {
      const auth = String(req.headers.authorization || "");
      const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : String(req.headers["x-guest-token"] || "").trim();
      if (!token) {
        res.status(401).json({ code: "UNAUTHORIZED", message: "Guest verification token required." });
        return null;
      }
      const parsed = verifyToken(token);
      if (!parsed || parsed.kind !== "guest_consult" || typeof parsed.inviteId !== "string" || typeof parsed.hospitalId !== "string") {
        res.status(401).json({ code: "UNAUTHORIZED", message: "Invalid or expired guest session." });
        return null;
      }
      const rec = serverIntegrations[parsed.hospitalId];
      const invite = rec?.guestInvites?.find((i) => i.id === parsed.inviteId);
      if (!invite || new Date(invite.expiresAt).getTime() < Date.now()) {
        res.status(410).json({ code: "LINK_EXPIRED", message: "Guest consultation invite has expired." });
        return null;
      }
      return { invite, hospitalId: parsed.hospitalId };
    };
    app.get("/api/v1/public/guest/session", (req, res) => {
      const ctx = extractGuestClaims(req, res);
      if (!ctx) return;
      const { invite, hospitalId } = ctx;
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
      const apt = (serverDb.appointments || []).find((a) => a.id === invite.appointmentId && a.deletedAt === null);
      const tc = invite.teleconsultId ? (serverDb.teleconsultSessions || []).find((t) => t.id === invite.teleconsultId && t.deletedAt === null) : void 0;
      const docAvail = (serverDb.doctorAvailability || []).find(
        (d) => d.tenantId === invite.tenantId && d.doctorId === invite.doctorId
      );
      const sameDocQueue = (serverDb.appointments || []).filter(
        (a) => a.tenantId === invite.tenantId && a.doctorId === invite.doctorId && a.appointmentDate === invite.appointmentDate && a.deletedAt === null && (a.status === "booked" || a.status === "arrived" || a.status === "in_consultation")
      );
      const queueIdx = sameDocQueue.findIndex((a) => a.id === invite.appointmentId);
      const isApproved = invite.doctorApprovalStatus === "approved";
      const safeMeetUrl = isApproved && tc?.meetingUrl && /^https:\/\//i.test(tc.meetingUrl) ? tc.meetingUrl : void 0;
      res.json({
        appointmentCode: invite.appointmentId.slice(-8).toUpperCase(),
        guestName: invite.verifiedName || invite.guestName,
        doctorName: invite.doctorName,
        departmentName: invite.departmentName,
        appointmentDate: invite.appointmentDate,
        slotTime: invite.slotTime,
        appointmentType: invite.appointmentType,
        appointmentStatus: apt?.status || "booked",
        teleconsultStatus: tc?.status || null,
        doctorAvailability: docAvail?.status || "available",
        doctorApprovalStatus: invite.doctorApprovalStatus,
        approvedAt: invite.approvedAt,
        queuePosition: queueIdx >= 0 ? queueIdx + 1 : null,
        estimatedWaitMinutes: queueIdx >= 0 ? queueIdx * 10 : 0,
        meetingUrl: safeMeetUrl,
        meetingProviderStatus: tc?.meetingProviderStatus || "not_configured",
        hospital: hosp ? {
          id: hosp.id,
          name: hosp.name,
          phone: hosp.phone,
          logoDataUrl: hosp.letterhead?.logoDataUrl && (hosp.letterhead.logoDataUrl.startsWith("data:image/") || hosp.letterhead.logoDataUrl.startsWith("https://")) ? hosp.letterhead.logoDataUrl : void 0
        } : null
      });
    });
    app.post("/api/v1/public/guest/check-in", (req, res) => {
      const ctx = extractGuestClaims(req, res);
      if (!ctx) return;
      const { invite } = ctx;
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      invite.checkedInAt = invite.checkedInAt || ts;
      if (invite.doctorApprovalStatus === "pending_verification") {
        invite.doctorApprovalStatus = "waiting_approval";
      }
      invite.updatedAt = ts;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      res.json({ ok: true, doctorApprovalStatus: invite.doctorApprovalStatus });
    });
    app.get("/api/v1/telemedicine/guest-invites", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId || !isHospitalStaffClaims(claims, hospitalId)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only authorized hospital staff can view guest invites." });
        return;
      }
      const list = (serverIntegrations[hospitalId]?.guestInvites || []).map((inv) => ({
        id: inv.id,
        appointmentId: inv.appointmentId,
        teleconsultId: inv.teleconsultId,
        guestName: inv.verifiedName || inv.guestName,
        guestPhoneE164: inv.guestPhoneE164,
        guestWhatsAppE164: inv.guestWhatsAppE164,
        doctorId: inv.doctorId,
        doctorName: inv.doctorName,
        departmentName: inv.departmentName,
        appointmentDate: inv.appointmentDate,
        slotTime: inv.slotTime,
        appointmentType: inv.appointmentType,
        expiresAt: inv.expiresAt,
        verifiedAt: inv.verifiedAt,
        checkedInAt: inv.checkedInAt,
        doctorApprovalStatus: inv.doctorApprovalStatus,
        approvedByDoctorName: inv.approvedByDoctorName,
        approvedAt: inv.approvedAt,
        staffHandoffCode: inv.staffHandoffCode
      }));
      res.json({ invites: list.slice(0, 150) });
    });
    app.post("/api/v1/telemedicine/guest-invite", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const appointmentId = String(req.body?.appointmentId || "").trim();
      const recipientPhoneOverride = String(req.body?.whatsappNumber || "").trim();
      const sendWhatsApp = req.body?.sendWhatsApp !== false;
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId || !isHospitalStaffClaims(claims, hospitalId)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only authorized hospital staff can issue guest consultation invites." });
        return;
      }
      const apt = (serverDb.appointments || []).find(
        (a) => a.id === appointmentId && a.tenantId === access.tenantId && a.deletedAt === null
      );
      if (!apt) {
        res.status(404).json({ code: "NOT_FOUND", message: "Appointment not found." });
        return;
      }
      const pat = (serverDb.patients || []).find((p) => p.id === apt.patientId);
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
      const tc = (serverDb.teleconsultSessions || []).find((t) => t.appointmentId === apt.id && t.deletedAt === null);
      const rawInviteToken = crypto8.randomBytes(24).toString("base64url");
      const rawTrackingToken = crypto8.randomBytes(24).toString("base64url");
      const handoffCode = String(crypto8.randomInt(1e5, 999999));
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const expiresAt = new Date(Date.now() + 1e3 * 60 * 60 * 24 * 7).toISOString();
      const waPhone = normalizePhoneE164(recipientPhoneOverride || pat?.mobile || "");
      const intRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      if (!intRec.guestInvites) intRec.guestInvites = [];
      let invite = intRec.guestInvites.find((i) => i.appointmentId === apt.id);
      if (invite) {
        invite.tokenHash = sha256Hex2(rawInviteToken);
        invite.trackingTokenHash = sha256Hex2(rawTrackingToken);
        invite.staffHandoffCode = handoffCode;
        invite.expiresAt = expiresAt;
        if (isValidWhatsAppE164(waPhone)) invite.guestWhatsAppE164 = `+${waPhone}`;
        invite.updatedAt = ts;
      } else {
        invite = {
          id: `ginv-${crypto8.randomUUID().slice(0, 8)}`,
          tenantId: access.tenantId,
          hospitalId,
          branchId: apt.branchId,
          appointmentId: apt.id,
          teleconsultId: tc?.id,
          tokenHash: sha256Hex2(rawInviteToken),
          trackingTokenHash: sha256Hex2(rawTrackingToken),
          guestName: apt.patientName,
          guestPhoneE164: isValidWhatsAppE164(waPhone) ? `+${waPhone}` : pat?.mobile || "",
          guestWhatsAppE164: isValidWhatsAppE164(waPhone) ? `+${waPhone}` : pat?.mobile || "",
          guestEmail: pat?.email,
          doctorId: apt.doctorId,
          doctorName: apt.doctorName,
          departmentName: apt.departmentName,
          appointmentDate: apt.appointmentDate,
          slotTime: apt.slotTime,
          appointmentType: apt.appointmentType || (tc ? "teleconsultation" : "in_person"),
          reason: apt.chiefComplaint,
          whatsappConsent: true,
          consentCapturedAt: ts,
          expiresAt,
          otpAttempts: 0,
          staffHandoffCode: handoffCode,
          doctorApprovalStatus: "pending_verification",
          createdAt: ts,
          updatedAt: ts
        };
        intRec.guestInvites.unshift(invite);
      }
      serverIntegrations[hospitalId] = intRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      const origin = getOriginForLinks(req);
      const consultPath = `/guest-consult/${rawInviteToken}`;
      const trackingPath = `/track/${rawTrackingToken}`;
      const consultUrl = origin ? `${origin}${consultPath}` : consultPath;
      const trackingUrl = origin ? `${origin}${trackingPath}` : trackingPath;
      let waDelivered = false;
      let waError;
      if (sendWhatsApp && isValidWhatsAppE164(waPhone)) {
        const waOut = await logAndSendUniversalWhatsApp({
          hospitalId,
          tenantId: access.tenantId,
          branchId: apt.branchId,
          templateKey: "guest_invite",
          recipientRole: "guest",
          recipientName: apt.patientName,
          recipientPhone: `+${waPhone}`,
          appointmentId: apt.id,
          teleconsultId: tc?.id,
          variables: {
            hospitalName: hosp?.name || "Hospital",
            patientName: apt.patientName,
            doctorName: apt.doctorName,
            date: apt.appointmentDate,
            time: apt.slotTime,
            appointmentId: apt.id.slice(-8).toUpperCase(),
            meetingUrl: consultUrl
          },
          actorId: claims.sub,
          forceSend: true
        });
        waDelivered = waOut.delivered;
        waError = waOut.log.lastError;
      }
      res.json({
        inviteId: invite.id,
        consultPath,
        consultUrl,
        trackingPath,
        trackingUrl,
        staffHandoffCode: handoffCode,
        expiresAt,
        whatsappDelivered: waDelivered,
        whatsappError: waError
      });
    });
    app.post("/api/v1/telemedicine/guest-approve", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const inviteId = String(req.body?.inviteId || "").trim();
      const decision = req.body?.decision === "denied" ? "denied" : "approved";
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId || !isHospitalStaffClaims(claims, hospitalId)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only authorized doctors or hospital staff can approve guest entry." });
        return;
      }
      const invite = (serverIntegrations[hospitalId]?.guestInvites || []).find((i) => i.id === inviteId);
      if (!invite) {
        res.status(404).json({ code: "NOT_FOUND", message: "Guest invite not found." });
        return;
      }
      const actorUser = (serverDb.users || []).find((u) => u.id === claims.sub);
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      invite.doctorApprovalStatus = decision;
      invite.approvedByDoctorId = claims.sub;
      invite.approvedByDoctorName = actorUser?.fullName || claims.email;
      invite.approvedAt = ts;
      invite.updatedAt = ts;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      if (decision === "approved") {
        const apt = (serverDb.appointments || []).find((a) => a.id === invite.appointmentId && a.deletedAt === null);
        if (apt && (apt.status === "booked" || apt.status === "arrived")) {
          apt.status = "in_consultation";
          apt.consultStartedAt = apt.consultStartedAt || ts;
          apt.updatedAt = ts;
        }
        const tc = invite.teleconsultId ? (serverDb.teleconsultSessions || []).find((t) => t.id === invite.teleconsultId && t.deletedAt === null) : void 0;
        if (tc) {
          tc.status = "in_consultation";
          tc.doctorJoinedAt = tc.doctorJoinedAt || ts;
          tc.updatedAt = ts;
        }
        persistServerState("guest-approve", /* @__PURE__ */ new Set([access.tenantId]), false);
        if (tc?.meetingUrl && invite.whatsappConsent && invite.guestWhatsAppE164) {
          const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
          void logAndSendUniversalWhatsApp({
            hospitalId,
            tenantId: access.tenantId,
            branchId: invite.branchId,
            templateKey: "doctor_ready",
            recipientRole: "guest",
            recipientName: invite.guestName,
            recipientPhone: invite.guestWhatsAppE164,
            appointmentId: invite.appointmentId,
            teleconsultId: tc.id,
            variables: {
              hospitalName: hosp?.name || "Hospital",
              patientName: invite.guestName,
              doctorName: invite.doctorName,
              appointmentId: invite.appointmentId.slice(-8).toUpperCase(),
              meetingUrl: tc.meetingUrl
            },
            actorId: claims.sub
          });
        }
      }
      res.json({
        ok: true,
        inviteId: invite.id,
        doctorApprovalStatus: invite.doctorApprovalStatus,
        approvedByDoctorName: invite.approvedByDoctorName,
        approvedAt: invite.approvedAt
      });
    });
    const VALID_PAYMENT_METHODS = /* @__PURE__ */ new Set(["upi_qr", "cash", "bank_transfer", "card", "online_gateway"]);
    const UPI_ID_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;
    const MAX_QR_BYTES = 1024 * 1024;
    const validateQrDataUrl = (raw) => {
      const trimmed = String(raw || "").trim();
      const match = trimmed.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/);
      if (!match) {
        return { ok: false, message: "Only PNG, JPEG, or WebP QR images are allowed (SVG/HTML/external URLs are rejected)." };
      }
      const subtype = match[1].toLowerCase();
      const base64Body = match[2].replace(/\s+/g, "");
      let buf;
      try {
        buf = Buffer.from(base64Body, "base64");
      } catch {
        return { ok: false, message: "Invalid QR image encoding." };
      }
      if (buf.length < 16 || buf.length > MAX_QR_BYTES) {
        return { ok: false, message: "QR image size must be between 16 bytes and 1 MB." };
      }
      const isPng = buf[0] === 137 && buf[1] === 80 && buf[2] === 78 && buf[3] === 71;
      const isJpeg = buf[0] === 255 && buf[1] === 216 && buf[2] === 255;
      const isWebp = buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP";
      if (subtype === "png" && !isPng || (subtype === "jpeg" || subtype === "jpg") && !isJpeg || subtype === "webp" && !isWebp) {
        return { ok: false, message: "Uploaded file content does not match the declared image format." };
      }
      const normalizedMime = subtype === "jpg" ? "image/jpeg" : `image/${subtype}`;
      return { ok: true, value: `data:${normalizedMime};base64,${base64Body}` };
    };
    const resolvePaymentActorRoles = (claims, tenantId) => {
      if (claims.isPatientPortal) return ["patient_portal"];
      if (claims.isSuperAdmin) return ["super_admin"];
      const mems = (serverDb.memberships || []).filter(
        (m) => m.userId === claims.sub && m.tenantId === tenantId && m.deletedAt === null && m.isActive && m.status !== "revoked"
      );
      const roleIds = new Set(mems.flatMap((m) => m.roleIds || []));
      return (serverDb.roles || []).filter((r) => roleIds.has(r.id) && r.deletedAt === null).map((r) => (r.code || "").toLowerCase());
    };
    const isHospitalAdminForTenant = (claims, tenantId) => {
      if (claims.isPatientPortal) return false;
      const roles = resolvePaymentActorRoles(claims, tenantId);
      return roles.some((r) => r === "super_admin" || r === "hospital_owner" || r === "hospital_admin" || r === "tenant_admin");
    };
    const canManageHospitalPayments = (claims, hospitalId) => {
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) return false;
      if (claims.isPatientPortal) return false;
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      return roles.some(
        (r) => ["super_admin", "hospital_owner", "hospital_admin", "tenant_admin", "billing", "accountant", "billing_clerk", "cashier"].includes(r)
      );
    };
    const getAuthorizedPatientIdsForClaims = (claims, tenantId, hospitalId) => {
      const ids = /* @__PURE__ */ new Set();
      if (claims.isPatientPortal && claims.patientId) {
        const linked = (serverDb.patients || []).find(
          (p) => p.id === claims.patientId && p.tenantId === tenantId && p.hospitalId === hospitalId && p.deletedAt === null && !p.mergedIntoPatientId
        );
        if (linked) ids.add(linked.id);
      }
      const user = (serverDb.users || []).find((u) => u.id === claims.sub && u.deletedAt === null);
      const mob10 = normalizeIndianMobile(user?.mobile || claims.patientMobile || "").mobile10;
      const email = (user?.email || claims.email || "").trim().toLowerCase();
      for (const p of serverDb.patients || []) {
        if (p.tenantId !== tenantId || p.hospitalId !== hospitalId || p.deletedAt !== null || p.mergedIntoPatientId) continue;
        const pMob10 = normalizeIndianMobile(p.mobile || "").mobile10;
        const pEmail = (p.email || "").trim().toLowerCase();
        if (p.id === claims.sub || mob10 && pMob10 === mob10 || email && pEmail && pEmail === email) {
          ids.add(p.id);
        }
      }
      return ids;
    };
    const defaultPaymentSettings = (hospitalId, tenantId) => {
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      return {
        hospitalId,
        tenantId,
        qrEnabled: false,
        qrImageDataUrl: void 0,
        displayName: hosp?.name || "Hospital Billing Desk",
        upiId: void 0,
        instructions: "Scan the hospital UPI QR using any UPI app (GPay, PhonePe, Paytm, BHIM), then submit your UTR reference number for billing verification.",
        enabledMethods: ["upi_qr", "cash", "bank_transfer"]
      };
    };
    app.get("/api/v1/hospitals/:hospitalId/payment-settings", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.params.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital payment configuration." });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      const allowed = roles.some(
        (r) => ["super_admin", "hospital_owner", "hospital_admin", "tenant_admin", "billing", "accountant", "billing_clerk", "reception", "receptionist", "cashier"].includes(r)
      );
      if (!allowed) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only authorized hospital staff can view billing payment settings." });
        return;
      }
      const saved = serverIntegrations[hospitalId]?.paymentSettings;
      const settings = saved ? { hospitalId, tenantId: access.tenantId, ...saved } : defaultPaymentSettings(hospitalId, access.tenantId);
      res.json({ ok: true, settings });
    });
    app.put("/api/v1/hospitals/:hospitalId/payment-settings", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.params.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      if (!isHospitalAdminForTenant(claims, access.tenantId)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only Hospital Owner or Hospital Admin can update payment QR settings." });
        return;
      }
      const body = req.body || {};
      const qrEnabled = Boolean(body.qrEnabled);
      const displayName = String(body.displayName || "").trim().slice(0, 120);
      if (!displayName) {
        res.status(400).json({ code: "DISPLAY_NAME_REQUIRED", message: "Hospital payment display name is required." });
        return;
      }
      const rawUpi = String(body.upiId || "").trim();
      if (rawUpi && !UPI_ID_RE.test(rawUpi)) {
        res.status(400).json({ code: "INVALID_UPI_ID", message: "Enter a valid UPI ID format (e.g., hospitalname@bank)." });
        return;
      }
      const instructions = String(body.instructions || "").trim().slice(0, 600);
      const rawMethods = Array.isArray(body.enabledMethods) ? body.enabledMethods : ["upi_qr", "cash"];
      const enabledMethods = Array.from(
        new Set(rawMethods.map((m) => String(m || "").trim()).filter((m) => VALID_PAYMENT_METHODS.has(m)))
      );
      if (enabledMethods.length === 0) {
        res.status(400).json({ code: "METHODS_REQUIRED", message: "Select at least one payment method." });
        return;
      }
      const existing = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      let nextQrImage = existing.paymentSettings?.qrImageDataUrl;
      if (body.qrImageDataUrl === null || body.qrImageDataUrl === "") {
        nextQrImage = void 0;
      } else if (typeof body.qrImageDataUrl === "string" && body.qrImageDataUrl.trim()) {
        const checked = validateQrDataUrl(body.qrImageDataUrl);
        if (!checked.ok) {
          res.status(400).json({ code: "INVALID_QR_IMAGE", message: checked.message });
          return;
        }
        nextQrImage = checked.value;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const actorName = getActorName(claims);
      const actorRoles = resolvePaymentActorRoles(claims, access.tenantId);
      existing.paymentSettings = {
        qrEnabled,
        qrImageDataUrl: nextQrImage,
        displayName,
        upiId: rawUpi || void 0,
        instructions: instructions || void 0,
        enabledMethods,
        updatedAt: ts,
        updatedBy: claims.sub,
        updatedByName: actorName
      };
      serverIntegrations[hospitalId] = existing;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      appendServerAudit(
        { userId: claims.sub, userName: actorName, actorRole: actorRoles[0] || "admin", tenantId: access.tenantId, hospitalId },
        "update",
        "billing",
        hospitalId,
        `Updated hospital payment QR settings (QR enabled: ${qrEnabled}, image set: ${Boolean(nextQrImage)})`
      );
      res.json({ ok: true, settings: { hospitalId, tenantId: access.tenantId, ...existing.paymentSettings } });
    });
    app.get("/api/v1/hospitals/:hospitalId/payment-qr/patient", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.params.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "CROSS_HOSPITAL_DENIED", message: "You cannot view payment QR details for another hospital." });
        return;
      }
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      const saved = serverIntegrations[hospitalId]?.paymentSettings;
      const base12 = saved ? saved : defaultPaymentSettings(hospitalId, access.tenantId);
      res.json({
        ok: true,
        paymentQr: {
          hospitalId,
          hospitalName: hosp?.name || base12.displayName,
          contactPhone: hosp?.phone || void 0,
          qrEnabled: Boolean(base12.qrEnabled && base12.qrImageDataUrl),
          qrImageDataUrl: base12.qrEnabled ? base12.qrImageDataUrl : void 0,
          displayName: base12.displayName,
          upiId: base12.qrEnabled ? base12.upiId : void 0,
          instructions: base12.instructions,
          enabledMethods: base12.enabledMethods
        }
      });
    });
    app.get("/api/v1/billing/payment-submissions", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || "").trim();
      const billIdFilter = String(req.query.billId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      const all = (serverIntegrations[hospitalId]?.paymentSubmissions || []).filter(
        (s) => s.tenantId === access.tenantId && s.hospitalId === hospitalId
      );
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      const isPatient = Boolean(claims.isPatientPortal) || roles.length > 0 && roles.every((r) => r === "patient_portal");
      let visible = all;
      if (isPatient) {
        const myPatIds = getAuthorizedPatientIdsForClaims(claims, access.tenantId, hospitalId);
        visible = all.filter((s) => s.submittedByUserId === claims.sub || myPatIds.has(s.patientId));
      } else if (!canManageHospitalPayments(claims, hospitalId)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Not authorized to view payment verification queue." });
        return;
      }
      if (billIdFilter) {
        visible = visible.filter((s) => s.billId === billIdFilter);
      }
      res.json({ ok: true, submissions: visible.slice().sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)) });
    });
    app.post("/api/v1/billing/payment-submissions", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const body = req.body || {};
      const hospitalId = String(body.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "CROSS_HOSPITAL_DENIED", message: "Access denied to this hospital." });
        return;
      }
      const billId = String(body.billId || "").trim();
      const billNumber = String(body.billNumber || "").trim().slice(0, 60);
      const patientId = String(body.patientId || "").trim();
      const patientName = String(body.patientName || "").trim().slice(0, 120);
      const patientUhid = String(body.patientUhid || "").trim().slice(0, 40) || void 0;
      const amountPaise = Math.round(Number(body.amountPaise) || 0);
      const paymentMethod = body.paymentMethod === "bank_transfer" ? "bank_transfer" : "upi_qr";
      const utrReference = String(body.utrReference || "").trim().replace(/\s+/g, "").toUpperCase().slice(0, 64);
      const proofNote = String(body.proofNote || "").trim().slice(0, 300) || void 0;
      if (!billId || !billNumber || !patientId || amountPaise <= 0) {
        res.status(400).json({ code: "INVALID_SUBMISSION", message: "Bill, patient, and a valid positive payment amount are required." });
        return;
      }
      if (!utrReference || utrReference.length < 6) {
        res.status(400).json({ code: "INVALID_UTR", message: "Please enter a valid UTR / transaction reference number (minimum 6 characters)." });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      const isPatient = Boolean(claims.isPatientPortal) || roles.length > 0 && roles.every((r) => r === "patient_portal");
      if (isPatient) {
        const myPatIds = getAuthorizedPatientIdsForClaims(claims, access.tenantId, hospitalId);
        if (!myPatIds.has(patientId)) {
          res.status(403).json({ code: "PATIENT_MISMATCH", message: "You can only submit payment references for your own or linked family bills." });
          return;
        }
      }
      const existingRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      const subs = existingRec.paymentSubmissions || [];
      const dup = subs.find(
        (s) => s.tenantId === access.tenantId && s.utrReference === utrReference && s.status !== "rejected"
      );
      if (dup) {
        res.status(409).json({
          code: "DUPLICATE_UTR",
          message: `Transaction reference ${utrReference} has already been submitted (${dup.status.replace("_", " ")}).`
        });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const submission = {
        id: `pmsub-${crypto8.randomUUID().slice(0, 12)}`,
        tenantId: access.tenantId,
        hospitalId,
        branchId: String(body.branchId || "").trim() || void 0,
        billId,
        billNumber,
        patientId,
        patientName: patientName || "Patient",
        patientUhid,
        amountPaise,
        paymentMethod,
        utrReference,
        proofNote,
        status: "pending_verification",
        submittedByUserId: claims.sub,
        submittedByName: getActorName(claims),
        submittedAt: ts
      };
      existingRec.paymentSubmissions = [submission, ...subs].slice(0, 1e3);
      serverIntegrations[hospitalId] = existingRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      appendServerAudit(
        { userId: claims.sub, userName: submission.submittedByName, actorRole: roles[0] || "patient_portal", tenantId: access.tenantId, hospitalId, branchId: submission.branchId },
        "create",
        "billing",
        submission.id,
        `Submitted manual payment reference ${utrReference} for bill ${billNumber} (pending staff verification)`
      );
      res.status(201).json({ ok: true, submission });
    });
    app.post("/api/v1/billing/payment-submissions/:submissionId/review", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const submissionId = String(req.params.submissionId || "").trim();
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const decision = req.body?.decision === "verify" ? "verify" : req.body?.decision === "reject" ? "reject" : "";
      const reviewNote = String(req.body?.reviewNote || "").trim().slice(0, 300) || void 0;
      const receiptNumber = String(req.body?.receiptNumber || "").trim().slice(0, 60) || void 0;
      if (!decision) {
        res.status(400).json({ code: "INVALID_DECISION", message: "Decision must be verify or reject." });
        return;
      }
      if (!canManageHospitalPayments(claims, hospitalId)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only authorized billing staff or hospital admins can verify payments." });
        return;
      }
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      if (decision === "reject" && (!reviewNote || reviewNote.length < 3)) {
        res.status(400).json({ code: "REASON_REQUIRED", message: "Please provide a brief reason when rejecting a payment submission." });
        return;
      }
      const existingRec = serverIntegrations[hospitalId];
      const sub = (existingRec?.paymentSubmissions || []).find(
        (s) => s.id === submissionId && s.tenantId === access.tenantId && s.hospitalId === hospitalId
      );
      if (!sub) {
        res.status(404).json({ code: "NOT_FOUND", message: "Payment submission not found." });
        return;
      }
      if (sub.status !== "pending_verification") {
        res.status(409).json({ code: "ALREADY_REVIEWED", message: `Submission has already been ${sub.status}.` });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      const reviewerName = getActorName(claims);
      const reviewerRoles = resolvePaymentActorRoles(claims, access.tenantId);
      sub.status = decision === "verify" ? "verified" : "rejected";
      sub.reviewedByUserId = claims.sub;
      sub.reviewedByName = reviewerName;
      sub.reviewedAt = ts;
      sub.reviewNote = reviewNote;
      if (receiptNumber) sub.receiptNumber = receiptNumber;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      appendServerAudit(
        { userId: claims.sub, userName: reviewerName, actorRole: reviewerRoles[0] || "admin", tenantId: access.tenantId, hospitalId, branchId: sub.branchId },
        "update",
        "billing",
        sub.id,
        `${decision === "verify" ? "Verified" : "Rejected"} manual payment ${sub.utrReference} for bill ${sub.billNumber}`
      );
      res.json({ ok: true, submission: sub });
    });
    const ALLOWED_AI_PANELS = /* @__PURE__ */ new Set([
      "reception",
      "doctor",
      "nursing",
      "lab",
      "pharmacy",
      "store",
      "billing",
      "owner",
      "general"
    ]);
    const ALLOWED_AI_FEATURE_KEYS = /* @__PURE__ */ new Set([
      "visit_note_draft",
      "chart_summary",
      "billing_anomaly",
      "no_show_risk",
      "owner_kpi_qa"
    ]);
    app.get("/api/v1/ai/health", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: "FORBIDDEN", message: "Staff session required for Assistive AI health check." });
        return;
      }
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      if (!isStaffAuthorizedForAi(roles)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Your role does not have access to the Assistive AI Workbench." });
        return;
      }
      const liveVerify = req.query.verify === "1" || req.query.verify === "true";
      const health = await checkGeminiHealth({ liveVerify });
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, ...health, hospitalId });
    });
    app.get("/api/v1/ai/features", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: "FORBIDDEN", message: "Staff session required." });
        return;
      }
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital tenant." });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      if (!isStaffAuthorizedForAi(roles)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Unauthorized role." });
        return;
      }
      const cfg = (serverDb.aiFeatureConfigs || []).find(
        (c) => c.tenantId === access.tenantId && c.deletedAt === null
      );
      const features = {
        visit_note_draft: true,
        chart_summary: true,
        billing_anomaly: true,
        no_show_risk: true,
        owner_kpi_qa: true,
        ...cfg?.features || {}
      };
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, tenantId: access.tenantId, hospitalId, features });
    });
    app.post("/api/v1/ai/feature-toggle", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: "FORBIDDEN", message: "Staff session required." });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital tenant." });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      if (!isAuthorizedForAiPanel(roles, "owner")) {
        res.status(403).json({ code: "FORBIDDEN", message: "Owner or Admin role required to toggle AI features." });
        return;
      }
      const feature = String(req.body?.feature || "").trim();
      if (!ALLOWED_AI_FEATURE_KEYS.has(feature)) {
        res.status(400).json({ code: "INVALID_FEATURE", message: `Unknown AI feature "${feature}".` });
        return;
      }
      const enabled = Boolean(req.body?.enabled);
      if (!Array.isArray(serverDb.aiFeatureConfigs)) {
        serverDb.aiFeatureConfigs = [];
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      let cfg = serverDb.aiFeatureConfigs.find(
        (c) => c.tenantId === access.tenantId && c.deletedAt === null
      );
      if (!cfg) {
        cfg = {
          id: `aiconf-${Date.now()}`,
          tenantId: access.tenantId,
          features: {
            visit_note_draft: true,
            chart_summary: true,
            billing_anomaly: true,
            no_show_risk: true,
            owner_kpi_qa: true
          },
          providerName: "Server AI Policy",
          modelId: "policy",
          isMockProvider: false,
          createdAt: now,
          createdBy: claims.sub,
          updatedAt: now,
          updatedBy: claims.sub,
          version: 1,
          deletedAt: null
        };
        serverDb.aiFeatureConfigs.push(cfg);
      }
      cfg.features[feature] = enabled;
      cfg.updatedAt = now;
      cfg.updatedBy = claims.sub;
      cfg.version = (cfg.version || 1) + 1;
      appendServerAudit(
        { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || "admin", tenantId: access.tenantId, hospitalId },
        "update",
        "ai_assistant",
        cfg.id,
        `${enabled ? "Enabled" : "Disabled"} AI feature "${feature}" for tenant`
      );
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, tenantId: access.tenantId, feature, enabled, features: cfg.features });
    });
    app.post("/api/v1/ai/chat", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: "FORBIDDEN", message: "Staff session required for Assistive AI." });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital tenant." });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      const rawPanel = String(req.body?.panelContext || "general").trim().toLowerCase();
      const panelContext = ALLOWED_AI_PANELS.has(rawPanel) ? rawPanel : "general";
      if (!isAuthorizedForAiPanel(roles, panelContext)) {
        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || "unknown", tenantId: access.tenantId, hospitalId },
          "access_denied",
          "ai_assistant",
          hospitalId,
          `Denied AI chat access for panel=${panelContext}`
        );
        res.status(403).json({
          code: "FORBIDDEN",
          message: `Your role is not authorized to use AI context "${panelContext}".`
        });
        return;
      }
      if (panelContext === "owner" && !isServerAiFeatureEnabled2(access.tenantId, "owner_kpi_qa")) {
        res.status(403).json({
          code: "FEATURE_DISABLED",
          message: 'AI feature "owner_kpi_qa" is disabled for this hospital tenant.'
        });
        return;
      }
      const mode = req.body?.mode === "demo" ? "demo" : "live";
      const language = typeof req.body?.language === "string" ? req.body.language : void 0;
      const message = String(req.body?.message || "");
      const history = Array.isArray(req.body?.history) ? req.body.history : [];
      const contextSummary = req.body?.contextSummary && typeof req.body.contextSummary === "object" ? req.body.contextSummary : void 0;
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.tenantId === access.tenantId);
      let enrichedContext = contextSummary;
      if (panelContext === "owner") {
        const tenantBills = (serverDb.billingDocuments || []).filter(
          (b) => b.tenantId === access.tenantId && b.hospitalId === hospitalId && b.deletedAt === null && b.status !== "cancelled_by_credit_note"
        );
        const tenantBeds = (serverDb.beds || []).filter(
          (b) => b.tenantId === access.tenantId && b.hospitalId === hospitalId && b.deletedAt === null && b.status !== "maintenance" && b.status !== "blocked"
        );
        const occupiedBeds = tenantBeds.filter((b) => b.status === "occupied").length;
        const tenantApts = (serverDb.appointments || []).filter(
          (a) => a.tenantId === access.tenantId && a.hospitalId === hospitalId && a.deletedAt === null
        );
        const billedPaise = tenantBills.reduce((s, b) => s + (b.netPayablePaise || 0), 0);
        const paidPaise = tenantBills.reduce((s, b) => s + (b.paidPaise || 0), 0);
        enrichedContext = {
          ...contextSummary || {},
          totalBilledINR: Math.round(billedPaise / 100),
          totalCollectedINR: Math.round(paidPaise / 100),
          collectionRatioPercent: billedPaise > 0 ? Math.round(paidPaise / billedPaise * 100) : 0,
          activeOperationalBeds: tenantBeds.length,
          occupiedBeds,
          occupancyPercent: tenantBeds.length > 0 ? Math.round(occupiedBeds / tenantBeds.length * 100) : 0,
          appointmentsCount: tenantApts.length,
          phiIncluded: false
        };
      }
      try {
        const out = await runAiChat({
          panelContext,
          message,
          mode,
          language,
          history,
          contextSummary: enrichedContext,
          hospitalName: hosp?.name,
          roleCode: roles[0]
        });
        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || "staff", tenantId: access.tenantId, hospitalId },
          "create",
          "ai_assistant",
          hospitalId,
          `AI chat (${panelContext}, lang=${out.language}, mode=${out.isDemoFallback ? "demo" : "live"}, model=${out.model}, promptLen=${message.trim().length}, topic="${redactPhiForAudit(message).slice(0, 48)}")`
        );
        res.setHeader("Cache-Control", "no-store");
        res.json(out);
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : "AI request failed.";
        const isQuota = /429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMsg);
        const status = rawMsg.startsWith("INVALID_MESSAGE:") ? 400 : rawMsg.startsWith("GEMINI_NOT_CONFIGURED:") ? 503 : rawMsg.startsWith("DEPRECATED_MODEL:") ? 503 : isQuota ? 429 : 502;
        const code = rawMsg.startsWith("INVALID_MESSAGE:") ? "INVALID_MESSAGE" : rawMsg.startsWith("GEMINI_NOT_CONFIGURED:") ? "GEMINI_NOT_CONFIGURED" : rawMsg.startsWith("DEPRECATED_MODEL:") ? "DEPRECATED_MODEL" : isQuota ? "GEMINI_QUOTA_EXCEEDED" : "GEMINI_UNAVAILABLE";
        const messageClean = rawMsg.replace(/^[A-Z_]+:\s*/, "");
        res.status(status).json({
          ok: false,
          code,
          status: code === "GEMINI_NOT_CONFIGURED" ? "DEMO MODE" : "AI UNAVAILABLE",
          message: messageClean
        });
      }
    });
    app.post("/api/v1/ai/draft", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: "FORBIDDEN", message: "Staff session required." });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital tenant." });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      const feature = String(req.body?.feature || "general").trim();
      const panelMap = {
        visit_note_draft: "doctor",
        chart_summary: "doctor",
        billing_anomaly: "billing",
        no_show_risk: "reception",
        owner_kpi_qa: "owner"
      };
      const panelContext = panelMap[feature] || "general";
      if (!isAuthorizedForAiPanel(roles, panelContext)) {
        res.status(403).json({ code: "FORBIDDEN", message: `Role not authorized for AI draft feature "${feature}".` });
        return;
      }
      if (ALLOWED_AI_FEATURE_KEYS.has(feature) && !isServerAiFeatureEnabled2(access.tenantId, feature)) {
        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || "staff", tenantId: access.tenantId, hospitalId },
          "access_denied",
          "ai_assistant",
          hospitalId,
          `Blocked disabled AI feature "${feature}"`
        );
        res.status(403).json({
          code: "FEATURE_DISABLED",
          message: `AI feature "${feature.replace(/_/g, " ")}" is turned off for this hospital tenant.`
        });
        return;
      }
      const mode = req.body?.mode === "demo" ? "demo" : "live";
      const language = typeof req.body?.language === "string" ? req.body.language : void 0;
      const prompt = String(req.body?.prompt || "").trim();
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.tenantId === access.tenantId);
      try {
        const out = await runAiChat({
          panelContext,
          message: prompt,
          mode,
          language,
          contextSummary: req.body?.contextSummary && typeof req.body.contextSummary === "object" ? req.body.contextSummary : void 0,
          hospitalName: hosp?.name,
          roleCode: roles[0]
        });
        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || "staff", tenantId: access.tenantId, hospitalId },
          "create",
          "ai_assistant",
          hospitalId,
          `AI draft (${feature}, lang=${out.language}, mode=${out.isDemoFallback ? "demo" : "live"}, model=${out.model}, promptLen=${prompt.length})`
        );
        res.setHeader("Cache-Control", "no-store");
        res.json({ ...out, feature });
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : "AI draft failed.";
        const isQuota = /429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMsg);
        const status = rawMsg.startsWith("INVALID_MESSAGE:") ? 400 : rawMsg.startsWith("GEMINI_NOT_CONFIGURED:") ? 503 : rawMsg.startsWith("DEPRECATED_MODEL:") ? 503 : isQuota ? 429 : 502;
        const code = rawMsg.startsWith("INVALID_MESSAGE:") ? "INVALID_MESSAGE" : rawMsg.startsWith("GEMINI_NOT_CONFIGURED:") ? "GEMINI_NOT_CONFIGURED" : rawMsg.startsWith("DEPRECATED_MODEL:") ? "DEPRECATED_MODEL" : isQuota ? "GEMINI_QUOTA_EXCEEDED" : "GEMINI_UNAVAILABLE";
        res.status(status).json({
          ok: false,
          code,
          status: code === "GEMINI_NOT_CONFIGURED" ? "DEMO MODE" : "AI UNAVAILABLE",
          message: rawMsg.replace(/^[A-Z_]+:\s*/, "")
        });
      }
    });
    app.get("/api/v1/abdm/status", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: "FORBIDDEN", message: "Staff session required." });
        return;
      }
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital ABDM status." });
        return;
      }
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.tenantId === access.tenantId);
      const pats = (serverDb.patients || []).filter(
        (p) => p.tenantId === access.tenantId && p.hospitalId === hospitalId && p.deletedAt === null && !p.mergedIntoPatientId
      );
      const ccs = (serverDb.abdmCareContexts || []).filter(
        (c) => c.tenantId === access.tenantId && (!c.hospitalId || c.hospitalId === hospitalId) && c.deletedAt === null
      );
      const arts = (serverDb.abdmConsentArtefacts || []).filter(
        (a) => a.tenantId === access.tenantId && a.deletedAt === null
      );
      const audits = (serverDb.auditEvents || []).filter(
        (a) => a.tenantId === access.tenantId && (!a.hospitalId || a.hospitalId === hospitalId) && (a.resource === "compliance_hardening" || a.resource === "abdm")
      );
      const isDemoData = process.env.NODE_ENV !== "production" || access.tenantId === "ten-arogya" || access.tenantId === "ten-surya";
      const statusPayload = buildAbdmStatusResponse({
        hospitalId,
        tenantId: access.tenantId,
        hospitalName: hosp?.name || "TAQVION Hospital",
        config: serverIntegrations[hospitalId]?.abdmConfig,
        isDemoData,
        counts: {
          totalPatients: pats.length,
          abhaFieldsPopulated: pats.filter((p) => Boolean(p.abhaNumber)).length,
          careContexts: ccs.length,
          consentArtefacts: arts.length,
          auditEvents: audits.length
        }
      });
      res.setHeader("Cache-Control", "no-store");
      res.json(statusPayload);
    });
    app.post("/api/v1/abdm/config", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: "FORBIDDEN", message: "Admin authorization required." });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      if (!isHospitalAdminForTenant(claims, access.tenantId)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only Hospital Owner or Hospital Admin can update ABDM HIP configuration." });
        return;
      }
      const hipId = String(req.body?.hipId || "").trim().slice(0, 80);
      const hipName = String(req.body?.hipName || "").trim().slice(0, 120);
      const facilityId = String(req.body?.facilityId || "").trim().slice(0, 80);
      const environment = req.body?.environment === "production" ? "production" : "sandbox";
      const cbCheck = validateCallbackBaseUrl(req.body?.callbackBaseUrl);
      if (!cbCheck.ok) {
        res.status(400).json({ code: "INVALID_CALLBACK_URL", message: cbCheck.reason });
        return;
      }
      const actorName = getActorName(claims);
      const existingRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      const prevConfig = existingRec.abdmConfig;
      const nextConfig = {
        hipId,
        hipName,
        facilityId,
        environment,
        callbackBaseUrl: cbCheck.value || "",
        updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
        updatedByName: actorName,
        // Never preserve verified sandbox state when config changes
        lastSandboxVerifyAt: prevConfig?.lastSandboxVerifyAt,
        lastSandboxVerifyOk: false,
        lastSandboxVerifyMessage: "Configuration updated \u2014 re-verify ABDM sandbox connectivity."
      };
      existingRec.abdmConfig = nextConfig;
      serverIntegrations[hospitalId] = existingRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      appendServerAudit(
        { userId: claims.sub, userName: actorName, actorRole: "admin", tenantId: access.tenantId, hospitalId },
        "update",
        "abdm",
        hospitalId,
        `Updated ABDM HIP metadata (env=${environment}, hipIdSet=${Boolean(hipId)}, facilityIdSet=${Boolean(facilityId)})`
      );
      res.json({ ok: true, hospitalConfig: nextConfig });
    });
    app.post("/api/v1/abdm/verify-sandbox", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: "FORBIDDEN", message: "Admin authorization required." });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      if (!isHospitalAdminForTenant(claims, access.tenantId)) {
        res.status(403).json({ code: "FORBIDDEN", message: "Only Hospital Owner or Hospital Admin can verify ABDM sandbox connectivity." });
        return;
      }
      const verifyRes = await verifyAbdmSandboxSession();
      const existingRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      existingRec.abdmConfig = {
        environment: existingRec.abdmConfig?.environment || "sandbox",
        ...existingRec.abdmConfig || {},
        lastSandboxVerifyAt: verifyRes.verifiedAt,
        lastSandboxVerifyOk: verifyRes.ok,
        lastSandboxVerifyMessage: verifyRes.message
      };
      serverIntegrations[hospitalId] = existingRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      appendServerAudit(
        { userId: claims.sub, userName: getActorName(claims), actorRole: "admin", tenantId: access.tenantId, hospitalId },
        "update",
        "abdm",
        hospitalId,
        `ABDM sandbox verification attempt -> ${verifyRes.ok ? "SANDBOX CONNECTED" : "NOT CONNECTED"}`
      );
      res.setHeader("Cache-Control", "no-store");
      res.status(verifyRes.ok ? 200 : 503).json({
        ...verifyRes,
        status: verifyRes.ok ? "SANDBOX CONNECTED" : "NOT CONNECTED"
      });
    });
    app.post("/api/v1/abdm/validate-fhir", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: "FORBIDDEN", message: "Staff session required." });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || "").trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Access denied to this hospital." });
        return;
      }
      const bundle = req.body?.bundle;
      if (!bundle || typeof bundle !== "object") {
        res.status(400).json({ code: "INVALID_BUNDLE", message: "FHIR R4 bundle JSON object is required." });
        return;
      }
      const validation = validateFhirR4Bundle(bundle);
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      appendServerAudit(
        { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || "staff", tenantId: access.tenantId, hospitalId },
        "create",
        "abdm",
        String(bundle.id || "fhir-bundle"),
        `Server-validated FHIR R4 bundle (valid=${validation.valid}, resources=${Object.values(validation.resourceCounts).reduce((a, b) => a + b, 0)}, errors=${validation.errors.length})`
      );
      res.json({
        ok: true,
        validation,
        validatorScope: "LOCAL_STRUCTURAL_R4_ONLY",
        nhaValidatorConnected: false
      });
    });
    const demoAccess = createDemoAccessController({
      dataDir: DATA_DIR,
      getServerDb: () => serverDb,
      hashPasswordScrypt,
      verifyPasswordScrypt,
      signToken: (payload, ttlSeconds) => {
        const jti = crypto8.randomUUID();
        const ttl = typeof ttlSeconds === "number" && ttlSeconds > 0 ? ttlSeconds : 60 * 60 * 12;
        const exp = Math.floor(Date.now() / 1e3) + ttl;
        const fullPayload = Buffer.from(JSON.stringify({ ...payload, jti, exp })).toString("base64url");
        const sig = crypto8.createHmac("sha256", TOKEN_SECRET).update(fullPayload).digest("base64url");
        return { token: `${fullPayload}.${sig}`, jti, exp };
      },
      verifyToken,
      revokeJti: (jti) => {
        revokedTokenJtis.add(jti);
      },
      requireSuperAdmin: (req, res) => {
        const claims = requireAuth(req, res);
        if (!claims) return null;
        if (!claims.isSuperAdmin || claims.isDemoAccess) {
          res.status(403).json({ code: "FORBIDDEN", message: "Founder / Platform Super Admin privilege required." });
          return null;
        }
        return { sub: claims.sub, email: claims.email, userName: getActorName(claims) };
      },
      writeFileAtomic
    });
    demoAccess.registerRoutes(app);
    app.post("/api/v1/platform/tenants/provision", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isSuperAdmin || claims.isDemoAccess) {
        res.status(403).json({
          code: "FORBIDDEN",
          message: "Only Platform Super Admin (Founder) can provision real hospital tenants."
        });
        return;
      }
      if (!serverMeta.provisionedIdempotency) {
        serverMeta.provisionedIdempotency = {};
      }
      const result = provisionTenantAtomic(
        {
          db: serverDb,
          founderUserId: FOUNDER_USER_ID,
          founderEmail: getFounderEmail(),
          hashPasswordScrypt,
          saveUserCredentials: (userId, email, salt, hash, ts) => {
            serverCreds[userId] = { userId, email, salt, hash, source: "setup", updatedAt: ts };
            writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));
          },
          idempotencyMap: serverMeta.provisionedIdempotency,
          actorUserId: claims.sub
        },
        req.body && typeof req.body === "object" ? req.body : {}
      );
      if (!result.ok) {
        res.status(result.status).json({ ok: false, code: result.code, message: result.message });
        return;
      }
      if (!result.deduplicated) {
        appendServerAudit(
          {
            userId: claims.sub,
            userName: getActorName(claims),
            actorRole: "Platform Super Admin",
            tenantId: result.tenant.id,
            hospitalId: result.hospital.id,
            branchId: result.branch.id
          },
          "create",
          "tenants",
          result.tenant.id,
          `Provisioned hospital tenant "${result.tenant.name}" (${result.hospital.code})`
        );
        persistServerState(void 0, null, true);
      }
      res.status(result.status).json({
        ok: true,
        deduplicated: result.deduplicated,
        tenant: result.tenant,
        hospital: result.hospital,
        branch: result.branch,
        owner: result.owner,
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        db: filterDbForAllowedTenants(serverDb, null)
      });
    });
    app.get("/api/v1/patient-portal/feedback", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Patient portal session required." });
        return;
      }
      const requestedPatientId = String(req.query.patientId || claims.patientId).trim();
      if (requestedPatientId !== claims.patientId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Cannot access another patient\u2019s feedback records." });
        return;
      }
      const tickets = listPatientFeedbackTickets(serverDb, claims.tenantId, claims.hospitalId, claims.patientId);
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, tickets });
    });
    app.post("/api/v1/patient-portal/feedback", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Patient portal session required." });
        return;
      }
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const requestedPatientId = String(body.patientId || claims.patientId).trim();
      if (requestedPatientId !== claims.patientId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Cannot submit feedback for another patient." });
        return;
      }
      if (!serverMeta.grievanceSequences) {
        serverMeta.grievanceSequences = {};
      }
      const out = createPatientFeedbackTicket({
        db: serverDb,
        tenantId: claims.tenantId,
        hospitalId: claims.hospitalId,
        patientId: claims.patientId,
        sequencesMap: serverMeta.grievanceSequences,
        rating: Number(body.rating ?? 5),
        category: body.category,
        subject: String(body.subject || ""),
        comments: String(body.comments || body.description || ""),
        id: typeof body.id === "string" ? body.id : void 0,
        ticketNumber: typeof body.ticketNumber === "string" ? body.ticketNumber : void 0,
        createdAt: typeof body.createdAt === "string" ? body.createdAt : void 0
      });
      if (!out.ok) {
        res.status(out.status).json({ ok: false, code: out.code, message: out.message });
        return;
      }
      if (!out.deduplicated) {
        appendServerAudit(
          {
            userId: claims.patientId,
            userName: out.ticket.complainantName,
            actorRole: "patient_portal",
            tenantId: claims.tenantId,
            hospitalId: claims.hospitalId,
            branchId: out.ticket.branchId
          },
          "create",
          "grievance",
          out.ticket.id,
          `Patient feedback submitted (${out.ticket.ticketNumber})`
        );
        persistServerState(void 0, /* @__PURE__ */ new Set([claims.tenantId]), false);
      }
      res.status(out.deduplicated ? 200 : 201).json({
        ok: true,
        ticket: out.ticket,
        deduplicated: out.deduplicated
      });
    });
    app.post("/api/v1/patient-portal/feedback/reconcile", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Patient portal session required." });
        return;
      }
      if (!serverMeta.grievanceSequences) {
        serverMeta.grievanceSequences = {};
      }
      const incoming = Array.isArray(req.body?.tickets) ? req.body.tickets : [];
      let migratedCount = 0;
      let skippedCount = 0;
      for (const raw of incoming) {
        if (!raw || typeof raw !== "object") {
          skippedCount += 1;
          continue;
        }
        const item = raw;
        const targetPid = String(item.patientId || "").trim();
        if (targetPid && targetPid !== claims.patientId) {
          skippedCount += 1;
          continue;
        }
        const out = createPatientFeedbackTicket({
          db: serverDb,
          tenantId: claims.tenantId,
          hospitalId: claims.hospitalId,
          patientId: claims.patientId,
          sequencesMap: serverMeta.grievanceSequences,
          rating: Number(item.patientRating ?? item.rating ?? 5),
          category: item.category,
          subject: String(item.subject || "Patient Feedback"),
          comments: String(item.description || item.comments || "Migrated feedback"),
          id: typeof item.id === "string" ? item.id : void 0,
          ticketNumber: typeof item.ticketNumber === "string" ? item.ticketNumber : void 0,
          createdAt: typeof item.createdAt === "string" ? item.createdAt : void 0
        });
        if (!out.ok || out.deduplicated) {
          skippedCount += 1;
          if (out.ok && out.ticket.ticketNumber) {
            bumpGrievanceSequenceFromTicketNumber(
              serverDb,
              claims.tenantId,
              claims.hospitalId,
              out.ticket.ticketNumber,
              serverMeta.grievanceSequences
            );
          }
        } else {
          migratedCount += 1;
        }
      }
      if (migratedCount > 0) {
        persistServerState(void 0, /* @__PURE__ */ new Set([claims.tenantId]), false);
      }
      const tickets = listPatientFeedbackTickets(serverDb, claims.tenantId, claims.hospitalId, claims.patientId);
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, migratedCount, skippedCount, tickets });
    });
    app.post("/api/v1/patient-portal/feedback/:ticketId/acknowledge", (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Patient portal session required." });
        return;
      }
      const ticketId = String(req.params.ticketId || "").trim();
      const ticket = (serverDb.grievanceTickets || []).find(
        (t) => t.id === ticketId && t.deletedAt === null && t.tenantId === claims.tenantId && t.hospitalId === claims.hospitalId && t.patientId === claims.patientId
      );
      if (!ticket) {
        res.status(404).json({ code: "NOT_FOUND", message: "Feedback ticket not found for this patient." });
        return;
      }
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      ticket.status = "acknowledged";
      ticket.patientAcknowledged = true;
      ticket.patientAcknowledgedAt = ts;
      if (typeof req.body?.rating === "number" && Number.isFinite(req.body.rating)) {
        ticket.patientRating = Math.min(5, Math.max(1, Math.round(req.body.rating)));
      }
      if (typeof req.body?.comment === "string" && req.body.comment.trim()) {
        ticket.patientFeedbackComment = req.body.comment.trim().slice(0, 1e3);
      }
      ticket.updatedAt = ts;
      ticket.updatedBy = claims.patientId;
      ticket.version = (ticket.version || 1) + 1;
      persistServerState(void 0, /* @__PURE__ */ new Set([claims.tenantId]), false);
      res.json({ ok: true, ticket });
    });
    app.get("/api/v1/patient-portal/ai/health", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Patient portal session required." });
        return;
      }
      const health = await checkGeminiHealth({ liveVerify: false });
      res.setHeader("Cache-Control", "no-store");
      res.json({
        ok: true,
        status: health.status,
        configured: health.configured,
        isDemoFallback: health.isDemoFallback,
        reason: health.reason
      });
    });
    app.post("/api/v1/patient-portal/ai/chat", async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: "FORBIDDEN", message: "Patient portal session required." });
        return;
      }
      const requestedPatientId = String(req.body?.patientId || claims.patientId).trim();
      const requestedHospitalId = String(req.body?.hospitalId || claims.hospitalId).trim();
      if (requestedPatientId !== claims.patientId || requestedHospitalId !== claims.hospitalId) {
        res.status(403).json({
          code: "FORBIDDEN",
          message: "Patient assistant can only access your own hospital account."
        });
        return;
      }
      const summary = buildPatientSafeSummary(
        serverDb,
        claims.tenantId,
        claims.hospitalId,
        claims.patientId
      );
      try {
        const out = await runPatientAiChat({
          message: String(req.body?.message || ""),
          language: typeof req.body?.language === "string" ? req.body.language : void 0,
          mode: req.body?.mode === "demo" ? "demo" : "live",
          summary
        });
        appendServerAudit(
          {
            userId: claims.patientId,
            userName: "Patient Portal User",
            actorRole: "patient_portal",
            tenantId: claims.tenantId,
            hospitalId: claims.hospitalId
          },
          "create",
          "patient_portal",
          claims.patientId,
          `Patient AI (${out.responseKind}, lang=${out.language}, mode=${out.isDemoFallback ? "demo" : "live"})`
        );
        res.setHeader("Cache-Control", "no-store");
        res.json(out);
      } catch (err) {
        const raw = err instanceof Error ? err.message : "Patient assistant error.";
        const isQuota = /429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw);
        const status = raw.startsWith("INVALID_MESSAGE:") ? 400 : raw.startsWith("GEMINI_NOT_CONFIGURED:") ? 503 : isQuota ? 429 : 502;
        const code = raw.startsWith("INVALID_MESSAGE:") ? "INVALID_MESSAGE" : raw.startsWith("GEMINI_NOT_CONFIGURED:") ? "GEMINI_NOT_CONFIGURED" : isQuota ? "GEMINI_QUOTA_EXCEEDED" : "GEMINI_UNAVAILABLE";
        res.status(status).json({
          ok: false,
          code,
          status: code === "GEMINI_NOT_CONFIGURED" ? "DEMO MODE" : "AI UNAVAILABLE",
          message: raw.replace(/^[A-Z_]+:\s*/, "")
        });
      }
    });
  }
  return app;
}
export {
  createApiApp
};
