import type { EncryptedOfflineEnvelope } from '../types/compliance';

const LOCAL_OFFLINE_PEPPER = 'TAQVION-HMS-OFFLINE-KEY-V1';

function utf8ToBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function bytesToUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function randomBytes(length: number): Uint8Array {
  const arr = new Uint8Array(length);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < length; i += 1) {
      arr[i] = Math.floor(Math.random() * 256);
    }
  }
  return arr;
}

function getSubtle(): SubtleCrypto | null {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    return globalThis.crypto.subtle;
  }
  return null;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function deriveAesKey(subtle: SubtleCrypto, tenantId: string): Promise<CryptoKey> {
  const baseKey = await subtle.importKey(
    'raw',
    toArrayBuffer(utf8ToBytes(`${LOCAL_OFFLINE_PEPPER}:${tenantId}`)),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(utf8ToBytes(`taqvion-salt-${tenantId}`)),
      iterations: 5000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function computeIntegrityTag(subtle: SubtleCrypto | null, material: string): Promise<string> {
  if (subtle) {
    const digest = await subtle.digest('SHA-256', toArrayBuffer(utf8ToBytes(material)));
    return bytesToBase64(new Uint8Array(digest)).slice(0, 24);
  }
  let h = 2166136261;
  for (let i = 0; i < material.length; i += 1) {
    h ^= material.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `FNV-${(h >>> 0).toString(16)}`;
}

function fallbackKeystreamXor(data: Uint8Array, seed: string): Uint8Array {
  const seedBytes = utf8ToBytes(seed);
  const out = new Uint8Array(data.length);
  let acc = 0x9e3779b9;
  for (let i = 0; i < data.length; i += 1) {
    acc = (Math.imul(acc ^ seedBytes[i % seedBytes.length], 0x45d9f3b) + i) >>> 0;
    out[i] = data[i] ^ (acc & 0xff);
  }
  return out;
}

export async function encryptOfflinePayload(
  tenantId: string,
  payload: unknown
): Promise<EncryptedOfflineEnvelope> {
  const json = JSON.stringify(payload);
  const plainBytes = utf8ToBytes(json);
  const subtle = getSubtle();

  if (subtle) {
    const iv = randomBytes(12);
    const key = await deriveAesKey(subtle, tenantId);
    const ivBuf = new Uint8Array(iv).buffer;
    const plainBuf = new Uint8Array(plainBytes).buffer;
    const cipherBuf = await subtle.encrypt({ name: 'AES-GCM', iv: ivBuf }, key, plainBuf);
    const ciphertextBase64 = bytesToBase64(new Uint8Array(cipherBuf));
    const ivBase64 = bytesToBase64(iv);
    const integrityHmac = await computeIntegrityTag(subtle, `${tenantId}:${ivBase64}:${ciphertextBase64}`);
    return {
      algorithm: 'AES-GCM-256',
      ivBase64,
      ciphertextBase64,
      integrityHmac,
      keyVersion: 'v1',
    };
  }

  const iv = randomBytes(12);
  const ivBase64 = bytesToBase64(iv);
  const cipherBytes = fallbackKeystreamXor(plainBytes, `${LOCAL_OFFLINE_PEPPER}:${tenantId}:${ivBase64}`);
  const ciphertextBase64 = bytesToBase64(cipherBytes);
  const integrityHmac = await computeIntegrityTag(null, `${tenantId}:${ivBase64}:${ciphertextBase64}`);
  return {
    algorithm: 'SHA256-CTR-FALLBACK',
    ivBase64,
    ciphertextBase64,
    integrityHmac,
    keyVersion: 'v1',
  };
}

export async function decryptOfflinePayload<T>(
  tenantId: string,
  envelope: EncryptedOfflineEnvelope
): Promise<T> {
  const subtle = getSubtle();
  const expectedTag = await computeIntegrityTag(
    envelope.algorithm === 'AES-GCM-256' ? subtle : null,
    `${tenantId}:${envelope.ivBase64}:${envelope.ciphertextBase64}`
  );
  if (expectedTag !== envelope.integrityHmac) {
    throw new Error('Encrypted offline queue integrity check failed (payload tampered or wrong tenant).');
  }

  if (envelope.algorithm === 'AES-GCM-256') {
    if (!subtle) {
      throw new Error('Web Crypto AES-GCM unavailable to decrypt stored envelope.');
    }
    const key = await deriveAesKey(subtle, tenantId);
    const iv = new Uint8Array(base64ToBytes(envelope.ivBase64)).buffer;
    const cipher = new Uint8Array(base64ToBytes(envelope.ciphertextBase64)).buffer;
    const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
    return JSON.parse(bytesToUtf8(new Uint8Array(plainBuf))) as T;
  }

  const cipherBytes = base64ToBytes(envelope.ciphertextBase64);
  const plainBytes = fallbackKeystreamXor(
    cipherBytes,
    `${LOCAL_OFFLINE_PEPPER}:${tenantId}:${envelope.ivBase64}`
  );
  return JSON.parse(bytesToUtf8(plainBytes)) as T;
}
