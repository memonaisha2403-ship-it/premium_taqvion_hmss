import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { getPgMetaRevision, isPgEnabled, isPgQuotaError, loadOrCreatePgSecret, loadPgBundle, savePgEntries } from './server/pgStore';
import {
  checkGeminiHealth,
  isAuthorizedForAiPanel,
  isStaffAuthorizedForAi,
  redactPhiForAudit,
  runAiChat,
  type AiPanelContext,
} from './server/aiService';
import {
  buildAbdmStatusResponse,
  validateCallbackBaseUrl,
  verifyAbdmSandboxSession,
  type AbdmHospitalConfig,
} from './server/abdmService';
import { createDemoAccessController } from './server/demoAccess';
import {
  bumpGrievanceSequenceFromTicketNumber,
  createPatientFeedbackTicket,
  listPatientFeedbackTickets,
} from './server/patientFeedback';
import { provisionTenantAtomic } from './server/tenantProvision';
import { buildPatientSafeSummary, runPatientAiChat } from './server/patientAiAssistant';
import { validateFhirR4Bundle } from './src/utils/fhirR4';
import type { FhirR4Bundle } from './src/types/compliance';
import {
  checkAndRecordRateLimit,
  createEmptyOtpState,
  createSmsProvider,
  generateSecureOtp,
  hashIdentifier,
  hashOtpValue,
  loadOtpConfig,
  normalizeIndianMobile,
  pruneOtpState,
  safeOtpLog,
  timingSafeEqualHex,
  todayDateKey,
  verifyWebhookSignature,
  type OtpChallengeRecord,
  type OtpStateStore,
} from './server/smsOtp';
import {
  WHATSAPP_OTP_MESSAGES,
  createWhatsAppOtpProvider,
  loadWhatsAppOtpConfig,
  mapWhatsAppDeliveryToOtpStatus,
  verifyMetaWebhookSignature,
} from './server/whatsappOtp';
import {
  cancelGoogleMeetEvent,
  createGoogleMeetEvent,
  createJitsiMeeting,
  decryptMeetingUrl,
  encryptMeetingUrl,
  generateOpaqueConsultToken,
  hashMeetingUrlForUniqueness,
  isAllowedManualMeetingUrl,
  maskMeetingUrl,
  normalizeJitsiBaseUrl,
  validateGoogleMeetUrl,
  type VideoProviderType,
} from './server/videoProviders';
import { CANONICAL_TELEMEDICINE_LABEL, normalizeDepartmentLabel } from './src/api/doctorDirectory';
import { buildSeedDatabase } from './src/api/seed';
import type { HmsDatabase } from './src/api/store';

const DJANGO_BACKEND_URL = (process.env.DJANGO_BACKEND_URL || '').trim().replace(/\/+$/, '');
const IS_VERCEL = Boolean(process.env.VERCEL);
let TOKEN_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const DATA_DIR = IS_VERCEL ? path.resolve('/tmp', 'taqvion-data') : path.resolve(process.cwd(), '.data');
const BACKUP_DIR = path.resolve(DATA_DIR, 'backups');
const DB_FILE = path.resolve(DATA_DIR, 'taqvion_server_db.json');
const CREDS_FILE = path.resolve(DATA_DIR, 'taqvion_server_creds.json');
const META_FILE = path.resolve(DATA_DIR, 'taqvion_server_meta.json');
const INTEGRATIONS_FILE = path.resolve(DATA_DIR, 'taqvion_server_integrations.json');
const OTP_STATE_FILE = path.resolve(DATA_DIR, 'taqvion_server_otp_state.json');
const LOCAL_SECRET_FILE = path.resolve(DATA_DIR, '.local_signing_secret');

const FOUNDER_USER_ID = 'usr-founder-super';
const FOUNDER_MEMBERSHIP_ID = 'mem-founder-super';
const FOUNDER_USERNAME = 'taqvion.founder';
let warnedShortFounderPassword = false;

function normalizeEnvValue(raw: string | undefined): string {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function getFounderEmail(): string {
  const configured = normalizeEnvValue(process.env.FOUNDER_EMAIL).toLowerCase();
  return configured || 'taqvion91@gmail.com';
}

function getFounderInitialPassword(): string {
  return normalizeEnvValue(process.env.FOUNDER_INITIAL_PASSWORD);
}

interface ServerCredEntry {
  userId: string;
  email: string;
  salt: string;
  hash: string;
  source?: 'env' | 'setup' | 'changed' | 'sync';
  updatedAt?: string;
}

interface ServerMeta {
  revision: number;
  updatedAt: string;
  processedMutations: string[];
  tombstones?: Record<string, Record<string, string>>;
  lastBackupAt?: string | null;
  lastBackupFile?: string | null;
  lastBackupBytes?: number;
  lastBackupChecksum?: string | null;
  backupCount?: number;
  grievanceSequences?: Record<string, number>;
  provisionedIdempotency?: Record<string, { tenantId: string; hospitalId: string; branchId: string; ownerId: string; createdAt: string }>;
}

interface AuthClaims {
  sub: string;
  email: string;
  tenantId: string;
  hospitalId: string;
  isSuperAdmin: boolean;
  isDemoAccess?: boolean;
  isPatientPortal?: boolean;
  patientId?: string;
  patientMobile?: string;
  jti?: string;
  exp?: number;
}

interface SseClient {
  id: string;
  res: Response;
  userId: string;
  isSuperAdmin: boolean;
  allowedTenantIds: Set<string>;
}

const MAX_ROLLING_BACKUPS = 30;
const AUTO_BACKUP_MIN_INTERVAL_MS = 20_000;
let lastAutoBackupRunMs = 0;

const sseClients = new Set<SseClient>();
const revokedTokenJtis = new Set<string>();

function ensureDataDirs(): void {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function writeFileAtomic(targetPath: string, content: string): void {
  const resolved = path.resolve(targetPath);
  if (!resolved.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Refusing write outside data directory.');
  }
  if (resolved === DB_FILE) markPgDirty('db');
  else if (resolved === CREDS_FILE) markPgDirty('creds');
  else if (resolved === META_FILE) markPgDirty('meta');
  else if (resolved === INTEGRATIONS_FILE) markPgDirty('integrations');
  else if (resolved === OTP_STATE_FILE) markPgDirty('otp_state');

  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const tmpPath = `${resolved}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    // When PostgreSQL is enabled, it is the authoritative store — don't fail a serverless request on /tmp disk errors
    if (!isPgEnabled()) {
      throw err;
    }
  }
}

function hashPasswordScrypt(password: string, salt?: string): { salt: string; hash: string } {
  const usedSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, usedSalt, 64).toString('hex');
  return { salt: usedSalt, hash: derived };
}

function isValidCredEntry(entry: ServerCredEntry | undefined | null): entry is ServerCredEntry {
  if (!entry || typeof entry.salt !== 'string' || typeof entry.hash !== 'string') return false;
  return entry.salt.length >= 16 && /^[0-9a-f]{128}$/i.test(entry.hash);
}

function verifyPasswordScrypt(password: string, salt: string, storedHash: string): boolean {
  if (typeof password !== 'string' || password.length === 0) return false;
  if (typeof salt !== 'string' || salt.length === 0) return false;
  if (typeof storedHash !== 'string' || !/^[0-9a-f]{128}$/i.test(storedHash)) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(storedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function signToken(payload: Record<string, unknown>): { token: string; jti: string; exp: number } {
  const jti = crypto.randomUUID();
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 12;
  const fullPayload = Buffer.from(JSON.stringify({ ...payload, jti, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(fullPayload).digest('base64url');
  return { token: `${fullPayload}.${sig}`, jti, exp };
}

function verifyToken(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (typeof parsed.jti === 'string' && revokedTokenJtis.has(parsed.jti)) return null;
    return parsed;
  } catch {
    return null;
  }
}

interface GuestInviteSecretRecord {
  id: string;
  tenantId: string;
  hospitalId: string;
  branchId: string;
  appointmentId: string;
  teleconsultId?: string;
  tokenHash: string;
  trackingTokenHash: string;
  guestName: string;
  guestPhoneE164: string;
  guestWhatsAppE164: string;
  guestEmail?: string;
  doctorId: string;
  doctorName: string;
  departmentName: string;
  appointmentDate: string;
  slotTime: string;
  appointmentType: 'in_person' | 'teleconsultation';
  reason?: string;
  whatsappConsent: boolean;
  consentCapturedAt?: string;
  expiresAt: string;
  otpHash?: string;
  otpSalt?: string;
  otpExpiresAt?: string;
  otpAttempts: number;
  otpLastSentAt?: string;
  staffHandoffCode?: string;
  verifiedAt?: string;
  verifiedName?: string;
  checkedInAt?: string;
  doctorApprovalStatus: 'pending_verification' | 'waiting_approval' | 'approved' | 'denied';
  approvedByDoctorId?: string;
  approvedByDoctorName?: string;
  approvedAt?: string;
  createdAt: string;
  updatedAt: string;
}

interface ConsultJoinAuditEvent {
  at: string;
  action: 'lookup' | 'lookup_denied' | 'consent_accepted' | 'join_granted';
  reason?: string;
  viewerName?: string;
}

interface ConsultJoinTokenRecord {
  id: string;
  tokenHash: string;
  tenantId: string;
  hospitalId: string;
  branchId: string;
  teleconsultId: string;
  appointmentId: string;
  patientId?: string;
  patientName?: string;
  doctorId?: string;
  doctorName: string;
  departmentName: string;
  appointmentCode: string;
  appointmentDate: string;
  slotTime: string;
  provider: VideoProviderType;
  encryptedMeetingUrl: string;
  doctorMeetingConfigId?: string;
  recordingDisabledByDefault: boolean;
  consentAcceptedAt?: string;
  expiresAt: string;
  revokedAt?: string;
  createdAt: string;
  auditEvents: ConsultJoinAuditEvent[];
}

interface DoctorVideoMeetingConfigSecretRecord {
  id: string;
  tenantId: string;
  hospitalId: string;
  branchId: string;
  doctorId: string;
  doctorName: string;
  departmentName: string;
  provider: 'google_meet_manual';
  meetingUrlEncrypted: string;
  urlHash: string;
  maskedUrl: string;
  isActive: boolean;
  doctorGoogleEmail?: string;
  meetingOrganizerEmail?: string;
  createdAt: string;
  createdBy: string;
  createdByName: string;
  updatedAt: string;
  updatedBy: string;
  updatedByName: string;
  deletedAt: string | null;
}

interface HospitalIntegrationSecretRecord {
  hospitalId: string;
  tenantId: string;
  whatsapp?: {
    enabled: boolean;
    phoneNumberId: string;
    businessAccountId: string;
    apiVersion: string;
    senderName: string;
    receptionWhatsAppNumber?: string;
    accessToken?: string;
    webhookVerifyToken?: string;
    appSecret?: string;
    otpTemplateName?: string;
    templateLanguage?: string;
    consultLinkExpiryHours?: number;
    enableReminders?: boolean;
    enableCancellationAlerts?: boolean;
    enableRescheduleAlerts?: boolean;
    allowManualResend?: boolean;
    whatsappShareEnabled?: boolean;
    videoConsultEnabled?: boolean;
    defaultCountryCode?: string;
    patientJoinBeforeMinutes?: number;
    doctorJoinBeforeMinutes?: number;
    allowReceptionJoin?: boolean;
    allowRescheduling?: boolean;
    enableWaitingRoom?: boolean;
    customShareTemplates?: { en?: string; hi?: string; gu?: string };
    templates: Record<string, string>;
    updatedAt?: string;
  };
  google?: {
    connected: boolean;
    accountEmail: string;
    calendarId: string;
    clientId?: string;
    clientSecret?: string;
    refreshToken?: string;
    jitsiEnabled?: boolean;
    jitsiBaseUrl?: string;
    jitsiRecordingDisabled?: boolean;
    jitsiLiveStreamingDisabled?: boolean;
    videoProviderMode: 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready';
    lastConnectedAt?: string;
    updatedAt?: string;
  };
  guestInvites?: GuestInviteSecretRecord[];
  consultJoinTokens?: ConsultJoinTokenRecord[];
  doctorMeetingConfigs?: DoctorVideoMeetingConfigSecretRecord[];
  paymentSettings?: {
    qrEnabled: boolean;
    qrImageDataUrl?: string;
    displayName: string;
    upiId?: string;
    instructions?: string;
    enabledMethods: ('upi_qr' | 'cash' | 'bank_transfer' | 'card' | 'online_gateway')[];
    updatedAt?: string;
    updatedBy?: string;
    updatedByName?: string;
  };
  abdmConfig?: AbdmHospitalConfig;
  paymentSubmissions?: {
    id: string;
    tenantId: string;
    hospitalId: string;
    branchId?: string;
    billId: string;
    billNumber: string;
    patientId: string;
    patientName: string;
    patientUhid?: string;
    amountPaise: number;
    paymentMethod: 'upi_qr' | 'bank_transfer';
    utrReference: string;
    proofNote?: string;
    status: 'pending_verification' | 'verified' | 'rejected';
    submittedByUserId: string;
    submittedByName: string;
    submittedAt: string;
    reviewedByUserId?: string;
    reviewedByName?: string;
    reviewedAt?: string;
    reviewNote?: string;
    receiptNumber?: string;
  }[];
}

let serverDb: HmsDatabase;
let serverCreds: Record<string, ServerCredEntry> = {};
let serverMeta: ServerMeta = { revision: 1, updatedAt: new Date().toISOString(), processedMutations: [] };
let serverIntegrations: Record<string, HospitalIntegrationSecretRecord> = {};
let serverOtpState: OtpStateStore = createEmptyOtpState();
let pgLoaded = false;
let pgLastCredsUpdatedAt: string | null = null;
let pgLastMetaCheckAt = 0;
const PG_META_CHECK_TTL_MS = 5_000;
const pendingPgDirty = new Set<'db' | 'creds' | 'meta' | 'integrations' | 'otp_state'>();

function getOtpHashSecret(): string {
  const fromEnv = normalizeEnvValue(process.env.OTP_HASH_SECRET);
  if (fromEnv) return fromEnv;
  return crypto.createHash('sha256').update(`otp:${TOKEN_SECRET}`).digest('hex');
}

function persistOtpState(): void {
  pruneOtpState(serverOtpState);
  writeFileAtomic(OTP_STATE_FILE, JSON.stringify(serverOtpState));
}

function markPgDirty(key: 'db' | 'creds' | 'meta' | 'integrations' | 'otp_state'): void {
  if (isPgEnabled()) pendingPgDirty.add(key);
}

async function flushPgWrites(): Promise<void> {
  if (!isPgEnabled() || pendingPgDirty.size === 0) return;
  const keys = [...pendingPgDirty];
  pendingPgDirty.clear();
  const entries: { key: 'db' | 'creds' | 'meta' | 'integrations' | 'otp_state'; value: unknown }[] = [];
  for (const k of keys) {
    if (k === 'db' && serverDb) entries.push({ key: 'db', value: serverDb });
    if (k === 'creds') entries.push({ key: 'creds', value: serverCreds });
    if (k === 'meta') entries.push({ key: 'meta', value: serverMeta });
    if (k === 'integrations') entries.push({ key: 'integrations', value: serverIntegrations });
    if (k === 'otp_state') entries.push({ key: 'otp_state', value: serverOtpState });
  }
  try {
    await savePgEntries(entries);
  } catch (err) {
    keys.forEach((k) => pendingPgDirty.add(k));
    throw err;
  }
}

function getStorageMode(): 'postgresql' | 'ephemeral-tmp' | 'local-disk' {
  if (isPgEnabled()) return 'postgresql';
  return IS_VERCEL ? 'ephemeral-tmp' : 'local-disk';
}

function isFounderAccount(u: { id?: string; email?: string; isSuperAdmin?: boolean } | undefined): boolean {
  if (!u) return false;
  return (
    u.id === FOUNDER_USER_ID &&
    typeof u.email === 'string' &&
    u.email.trim().toLowerCase() === getFounderEmail() &&
    Boolean(u.isSuperAdmin)
  );
}

function syncCredsFromUsers(users: HmsDatabase['users']): void {
  const founderEmail = getFounderEmail();
  let changed = false;
  for (const u of users) {
    const normEmail = u.email.trim().toLowerCase();
    // Never auto-provision or overwrite the private founder account from client sync payloads
    if (u.id === FOUNDER_USER_ID || normEmail === founderEmail || u.isSuperAdmin) {
      continue;
    }
    // Never keep active credentials for legacy demo super admin
    if (u.id === 'usr-super' || normEmail === 'superadmin@taqvion.ai') {
      if (serverCreds[u.id]) {
        delete serverCreds[u.id];
        changed = true;
      }
      continue;
    }
    const rawPw = typeof u.passwordDemo === 'string' ? u.passwordDemo : '';
    const hasRealIncomingPw = rawPw.length > 0 && rawPw !== '__SERVER_MANAGED__';
    if (!serverCreds[u.id] && hasRealIncomingPw) {
      const { salt, hash } = hashPasswordScrypt(rawPw);
      serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash, source: 'sync', updatedAt: new Date().toISOString() };
      changed = true;
    } else if (!serverCreds[u.id] && !hasRealIncomingPw && u.isActive && u.isDemoAccount && !u.isSuperAdmin) {
      // Only legacy hospital demo accounts fall back to default demo credentials
      const { salt, hash } = hashPasswordScrypt('demo123');
      serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash, source: 'sync', updatedAt: new Date().toISOString() };
      changed = true;
    } else if (serverCreds[u.id] && hasRealIncomingPw && serverCreds[u.id].source !== 'changed') {
      // Never overwrite an authoritative password set via change-password or admin-reset-password
      if (!verifyPasswordScrypt(rawPw, serverCreds[u.id].salt, serverCreds[u.id].hash)) {
        const { salt, hash } = hashPasswordScrypt(rawPw);
        serverCreds[u.id] = { userId: u.id, email: normEmail, salt, hash, source: 'sync', updatedAt: new Date().toISOString() };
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

function reconcileFounderAccount(): boolean {
  const ts = new Date().toISOString();
  const founderEmail = getFounderEmail();
  let dbChanged = false;
  let credsChanged = false;

  // Ensure platform super_admin role exists
  if (!serverDb.roles.some((r) => r.id === 'role-platform-super' && r.deletedAt === null)) {
    const existingSuperRole = serverDb.roles.find((r) => r.id === 'role-platform-super');
    if (existingSuperRole) {
      existingSuperRole.deletedAt = null;
      existingSuperRole.code = 'super_admin';
      existingSuperRole.version = (existingSuperRole.version || 1) + 1;
      existingSuperRole.updatedAt = ts;
      dbChanged = true;
    } else {
      const template = buildSeedDatabase().roles.find((r) => r.id === 'role-platform-super');
      if (template) {
        serverDb.roles.push(template);
        dbChanged = true;
      }
    }
  }

  // Deduplicate any duplicate records carrying FOUNDER_USER_ID (keep the first canonical record)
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

  // Ensure the single permanent founder account exists (restore if soft-deleted)
  let founder = serverDb.users.find((u) => u.id === FOUNDER_USER_ID);
  if (!founder) {
    // Also check if an existing record already uses founderEmail
    const byEmail = serverDb.users.find(
      (u) => u.email.trim().toLowerCase() === founderEmail && u.deletedAt === null
    );
    if (byEmail) {
      const previousId = byEmail.id;
      founder = byEmail;
      founder.id = FOUNDER_USER_ID;
      founder.tenantId = 'platform';
      founder.email = founderEmail;
      founder.username = founder.username || FOUNDER_USERNAME;
      founder.isSuperAdmin = true;
      founder.isActive = true;
      founder.isDemoAccount = false;
      founder.passwordDemo = '__SERVER_MANAGED__';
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
        tenantId: 'platform',
        fullName: 'TAQVION Founder',
        email: founderEmail,
        username: FOUNDER_USERNAME,
        mobile: '9900000000',
        passwordDemo: '__SERVER_MANAGED__',
        designation: 'Founder & Platform Super Admin',
        isSuperAdmin: true,
        isActive: true,
        isDemoAccount: false,
        passwordResetRequired: false,
        createdAt: ts,
        createdBy: 'system',
        updatedAt: ts,
        updatedBy: 'system',
        version: 1,
        deletedAt: null,
      };
      serverDb.users.unshift(founder);
      dbChanged = true;
    }
  } else {
    if (
      founder.email.trim().toLowerCase() !== founderEmail ||
      founder.tenantId !== 'platform' ||
      !founder.isSuperAdmin ||
      !founder.isActive ||
      founder.isDemoAccount ||
      founder.deletedAt !== null ||
      founder.passwordDemo !== '__SERVER_MANAGED__'
    ) {
      founder.email = founderEmail;
      founder.tenantId = 'platform';
      founder.isSuperAdmin = true;
      founder.isActive = true;
      founder.isDemoAccount = false;
      founder.deletedAt = null;
      founder.passwordDemo = '__SERVER_MANAGED__';
      founder.version = (founder.version || 1) + 1;
      founder.updatedAt = ts;
      dbChanged = true;
    }
  }

  // Demote and deactivate legacy demo super admin, unauthorized super_admin accounts, and duplicate founder-email records
  for (const u of serverDb.users) {
    if (u.id === FOUNDER_USER_ID) continue;
    const normEmail = u.email.trim().toLowerCase();
    const isLegacyDemoSuper = u.id === 'usr-super' || normEmail === 'superadmin@taqvion.ai';
    const isDuplicateFounderEmail = normEmail === founderEmail;
    const isUnauthorizedSuper = Boolean(u.isSuperAdmin);
    if (isLegacyDemoSuper || isDuplicateFounderEmail || isUnauthorizedSuper) {
      if (u.isSuperAdmin || u.isActive || u.isDemoAccount || u.passwordDemo !== '__SERVER_MANAGED__') {
        u.isSuperAdmin = false;
        u.isActive = false;
        u.isDemoAccount = false;
        u.passwordDemo = '__SERVER_MANAGED__';
        u.version = (u.version || 1) + 1;
        u.updatedAt = ts;
        dbChanged = true;
      }
      if (serverCreds[u.id]) {
        delete serverCreds[u.id];
        credsChanged = true;
      }
      for (const m of serverDb.memberships) {
        if (m.userId === u.id && (m.isActive || m.status !== 'revoked')) {
          m.isActive = false;
          m.status = 'revoked';
          m.revokedAt = ts;
          m.revokedReason = isDuplicateFounderEmail
            ? 'Duplicate founder email account revoked'
            : 'Legacy demo super admin access revoked';
          m.version = (m.version || 1) + 1;
          m.updatedAt = ts;
          dbChanged = true;
        }
      }
    }
  }

  // Ensure founder active platform membership exists (restore if soft-deleted or inactive)
  let founderMem = serverDb.memberships.find((m) => m.id === FOUNDER_MEMBERSHIP_ID);
  if (!founderMem) {
    founderMem = {
      id: FOUNDER_MEMBERSHIP_ID,
      tenantId: 'platform',
      userId: FOUNDER_USER_ID,
      hospitalId: 'platform',
      branchId: 'platform',
      allowedBranchIds: ['platform'],
      roleIds: ['role-platform-super'],
      isActive: true,
      status: 'active',
      createdAt: ts,
      createdBy: 'system',
      updatedAt: ts,
      updatedBy: 'system',
      version: 1,
      deletedAt: null,
    };
    serverDb.memberships.unshift(founderMem);
    dbChanged = true;
  } else if (
    founderMem.deletedAt !== null ||
    !founderMem.isActive ||
    founderMem.status === 'inactive' ||
    founderMem.status === 'revoked' ||
    founderMem.userId !== FOUNDER_USER_ID ||
    founderMem.tenantId !== 'platform' ||
    !founderMem.roleIds.includes('role-platform-super')
  ) {
    founderMem.tenantId = 'platform';
    founderMem.userId = FOUNDER_USER_ID;
    founderMem.hospitalId = 'platform';
    founderMem.branchId = 'platform';
    founderMem.allowedBranchIds = ['platform'];
    founderMem.isActive = true;
    founderMem.status = 'active';
    founderMem.deletedAt = null;
    founderMem.roleIds = ['role-platform-super'];
    founderMem.version = (founderMem.version || 1) + 1;
    founderMem.updatedAt = ts;
    dbChanged = true;
  }

  // Discard corrupt founder credential entries so env secret or first-time setup can recover cleanly
  const existingCred = serverCreds[FOUNDER_USER_ID];
  if (existingCred && !isValidCredEntry(existingCred)) {
    delete serverCreds[FOUNDER_USER_ID];
    credsChanged = true;
  }

  // Hash FOUNDER_INITIAL_PASSWORD from server-only env secret if provided.
  // Never overwrite a password intentionally changed in-app ('changed') or claimed via one-time setup ('setup').
  const envFounderPassword = getFounderInitialPassword();
  const currentCred = serverCreds[FOUNDER_USER_ID];
  if (envFounderPassword.length >= 8) {
    const canSyncFromEnv =
      !currentCred ||
      currentCred.source === 'env' ||
      (currentCred.source !== 'changed' && currentCred.source !== 'setup');

    if (
      !currentCred ||
      (canSyncFromEnv && !verifyPasswordScrypt(envFounderPassword, currentCred.salt, currentCred.hash))
    ) {
      const { salt, hash } = hashPasswordScrypt(envFounderPassword);
      serverCreds[FOUNDER_USER_ID] = {
        userId: FOUNDER_USER_ID,
        email: founderEmail,
        salt,
        hash,
        source: 'env',
        updatedAt: ts,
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
        '[taqvion] FOUNDER_INITIAL_PASSWORD is set but shorter than 8 characters; founder password was not initialized.'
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

function sanitizeDbForClient(db: HmsDatabase): HmsDatabase {
  // Never leak any password, secret, or OTP challenge outside the server boundary
  return {
    ...db,
    otpChallenges: [],
    users: (db.users || []).map((u) => ({
      ...u,
      passwordDemo: '__SERVER_MANAGED__',
    })),
  };
}

function listBackupFiles(): string[] {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return [];
    return fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function createBackupSnapshot(prefix: 'auto' | 'manual' | 'pre-migration' = 'auto', force = false): {
  file: string;
  bytes: number;
  checksum: string;
  createdAt: string;
} | null {
  if (IS_VERCEL && prefix === 'auto') {
    return null;
  }
  const now = Date.now();
  if (!force && prefix === 'auto' && now - lastAutoBackupRunMs < AUTO_BACKUP_MIN_INTERVAL_MS) {
    return null;
  }
  ensureDataDirs();
  const payload = JSON.stringify({
    meta: {
      revision: serverMeta.revision,
      exportedAt: new Date().toISOString(),
      type: prefix,
    },
    db: serverDb,
  });
  const checksum = sha256Hex(payload);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `${prefix}-rev${serverMeta.revision}-${stamp}.json`;
  const target = path.resolve(BACKUP_DIR, fileName);
  writeFileAtomic(target, payload);
  const bytes = Buffer.byteLength(payload, 'utf8');
  const createdAt = new Date().toISOString();

  // Keep rolling backup count bounded
  const files = listBackupFiles();
  if (files.length > MAX_ROLLING_BACKUPS) {
    for (const stale of files.slice(MAX_ROLLING_BACKUPS)) {
      try {
        const stalePath = path.resolve(BACKUP_DIR, stale);
        if (stalePath.startsWith(BACKUP_DIR + path.sep)) {
          fs.unlinkSync(stalePath);
        }
      } catch {
        // ignore cleanup error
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
        const st = fs.statSync(path.resolve(BACKUP_DIR, name));
        return { name, bytes: st.size, createdAt: st.mtime.toISOString() };
      } catch {
        return { name, bytes: 0, createdAt: '' };
      }
    }),
  };
}

function loadServerState(): void {
  ensureDataDirs();
  if (!normalizeEnvValue(process.env.JWT_SECRET)) {
    try {
      if (fs.existsSync(LOCAL_SECRET_FILE)) {
        const persisted = fs.readFileSync(LOCAL_SECRET_FILE, 'utf8').trim();
        if (persisted.length >= 32) {
          TOKEN_SECRET = persisted;
        } else {
          writeFileAtomic(LOCAL_SECRET_FILE, TOKEN_SECRET);
        }
      } else {
        writeFileAtomic(LOCAL_SECRET_FILE, TOKEN_SECRET);
      }
    } catch {
      // Fall back to in-memory CSPRNG TOKEN_SECRET if disk write is unavailable
    }
  }
  if (fs.existsSync(CREDS_FILE)) {
    try {
      serverCreds = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'));
    } catch {
      serverCreds = {};
    }
  } else {
    serverCreds = {};
  }
  if (fs.existsSync(INTEGRATIONS_FILE)) {
    try {
      serverIntegrations = JSON.parse(fs.readFileSync(INTEGRATIONS_FILE, 'utf8'));
    } catch {
      serverIntegrations = {};
    }
  } else {
    serverIntegrations = {};
  }
  if (fs.existsSync(OTP_STATE_FILE)) {
    try {
      const rawOtp = JSON.parse(fs.readFileSync(OTP_STATE_FILE, 'utf8')) as Partial<OtpStateStore>;
      serverOtpState = {
        version: 1,
        challenges: Array.isArray(rawOtp.challenges) ? rawOtp.challenges : [],
        mobileLimits: rawOtp.mobileLimits && typeof rawOtp.mobileLimits === 'object' ? rawOtp.mobileLimits : {},
        ipLimits: rawOtp.ipLimits && typeof rawOtp.ipLimits === 'object' ? rawOtp.ipLimits : {},
        dailyCounter:
          rawOtp.dailyCounter && typeof rawOtp.dailyCounter.dateKey === 'string'
            ? rawOtp.dailyCounter
            : { dateKey: todayDateKey(), count: 0 },
      };
    } catch {
      serverOtpState = createEmptyOtpState();
    }
  } else {
    serverOtpState = createEmptyOtpState();
  }
  if (fs.existsSync(META_FILE)) {
    try {
      serverMeta = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
      if (!serverMeta.tombstones) serverMeta.tombstones = {};
      if (!Array.isArray(serverMeta.processedMutations)) serverMeta.processedMutations = [];
    } catch {
      serverMeta = { revision: 1, updatedAt: new Date().toISOString(), processedMutations: [], tombstones: {} };
    }
  }
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) as HmsDatabase;
      if (parsed && parsed.schemaVersion === 11 && Array.isArray(parsed.tenants)) {
        serverDb = parsed;
        syncCredsFromUsers(serverDb.users);
        reconcileFounderAccount();
        if (listBackupFiles().length === 0) {
          createBackupSnapshot('auto', true);
        }
        return;
      }
    } catch {
      // fall back to fresh seed below
    }
  }
  serverDb = buildSeedDatabase();
  syncCredsFromUsers(serverDb.users);
  reconcileFounderAccount();
  writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
  writeFileAtomic(META_FILE, JSON.stringify(serverMeta, null, 2));
  createBackupSnapshot('auto', true);
}

async function ensurePgStateLoaded(forceCheck = true): Promise<void> {
  if (!isPgEnabled()) return;
  try {
    ensureDataDirs();
  } catch {
    // Ignore read-only/ephemeral disk errors when Postgres is authoritative
  }
  if (!pgLoaded) {
    if (!process.env.JWT_SECRET) {
      TOKEN_SECRET = await loadOrCreatePgSecret('jwt_secret', TOKEN_SECRET);
    }
    const bundle = await loadPgBundle();
    if (bundle) {
      const parsed = bundle.db as HmsDatabase;
      if (parsed && parsed.schemaVersion === 11 && Array.isArray(parsed.tenants)) {
        serverDb = parsed;
        serverCreds = (bundle.creds || {}) as Record<string, ServerCredEntry>;
        if (bundle.integrations && typeof bundle.integrations === 'object') {
          serverIntegrations = bundle.integrations as Record<string, HospitalIntegrationSecretRecord>;
        }
        if (bundle.otp_state && typeof bundle.otp_state === 'object') {
          const rawOtp = bundle.otp_state as Partial<OtpStateStore>;
          serverOtpState = {
            version: 1,
            challenges: Array.isArray(rawOtp.challenges) ? rawOtp.challenges : [],
            mobileLimits: rawOtp.mobileLimits && typeof rawOtp.mobileLimits === 'object' ? rawOtp.mobileLimits : {},
            ipLimits: rawOtp.ipLimits && typeof rawOtp.ipLimits === 'object' ? rawOtp.ipLimits : {},
            dailyCounter:
              rawOtp.dailyCounter && typeof rawOtp.dailyCounter.dateKey === 'string'
                ? rawOtp.dailyCounter
                : { dateKey: todayDateKey(), count: 0 },
          };
        }
        const m = (bundle.meta || {}) as Partial<ServerMeta>;
        serverMeta = {
          revision: typeof m.revision === 'number' ? m.revision : 1,
          updatedAt: typeof m.updatedAt === 'string' ? m.updatedAt : new Date().toISOString(),
          processedMutations: Array.isArray(m.processedMutations) ? m.processedMutations : [],
          tombstones: m.tombstones && typeof m.tombstones === 'object' ? m.tombstones : {},
          lastBackupAt: m.lastBackupAt ?? null,
          lastBackupFile: m.lastBackupFile ?? null,
          lastBackupBytes: m.lastBackupBytes ?? 0,
          lastBackupChecksum: m.lastBackupChecksum ?? null,
          backupCount: m.backupCount ?? 0,
        };
        const reconciled = reconcileFounderAccount();
        if (reconciled) {
          await flushPgWrites();
        }
        const info = await getPgMetaRevision();
        pgLastCredsUpdatedAt = info?.credsUpdatedAt ?? null;
        pgLoaded = true;
        return;
      }
    }
    // First-ever boot on empty PostgreSQL database: seed and save cleanly
    serverDb = buildSeedDatabase();
    serverCreds = {};
    serverMeta = { revision: 1, updatedAt: new Date().toISOString(), processedMutations: [], tombstones: {} };
    syncCredsFromUsers(serverDb.users);
    reconcileFounderAccount();
    markPgDirty('db');
    markPgDirty('creds');
    markPgDirty('meta');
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
    if (info && (info.revision > serverMeta.revision || (info.credsUpdatedAt && info.credsUpdatedAt !== pgLastCredsUpdatedAt))) {
      const bundle = await loadPgBundle();
      if (bundle) {
        const parsed = bundle.db as HmsDatabase;
        if (parsed && parsed.schemaVersion === 11 && Array.isArray(parsed.tenants)) {
          serverDb = parsed;
          serverCreds = (bundle.creds || {}) as Record<string, ServerCredEntry>;
          if (bundle.integrations && typeof bundle.integrations === 'object') {
            serverIntegrations = bundle.integrations as Record<string, HospitalIntegrationSecretRecord>;
          }
          if (bundle.otp_state && typeof bundle.otp_state === 'object') {
            const rawOtp = bundle.otp_state as Partial<OtpStateStore>;
            serverOtpState = {
              version: 1,
              challenges: Array.isArray(rawOtp.challenges) ? rawOtp.challenges : [],
              mobileLimits: rawOtp.mobileLimits && typeof rawOtp.mobileLimits === 'object' ? rawOtp.mobileLimits : {},
              ipLimits: rawOtp.ipLimits && typeof rawOtp.ipLimits === 'object' ? rawOtp.ipLimits : {},
              dailyCounter:
                rawOtp.dailyCounter && typeof rawOtp.dailyCounter.dateKey === 'string'
                  ? rawOtp.dailyCounter
                  : { dateKey: todayDateKey(), count: 0 },
            };
          }
          const m = (bundle.meta || {}) as Partial<ServerMeta>;
          serverMeta = {
            ...serverMeta,
            ...m,
            processedMutations: Array.isArray(m.processedMutations) ? m.processedMutations : [],
            tombstones: m.tombstones && typeof m.tombstones === 'object' ? m.tombstones : {},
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

function persistServerState(
  sourceClientId?: string,
  affectedTenantIds?: Set<string> | null,
  forceBackup = false
): void {
  serverMeta.revision += 1;
  serverMeta.updatedAt = new Date().toISOString();
  writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
  writeFileAtomic(META_FILE, JSON.stringify(serverMeta, null, 2));
  createBackupSnapshot('auto', forceBackup);
  broadcastRevision(sourceClientId, affectedTenantIds);
}

function broadcastRevision(sourceClientId?: string, affectedTenantIds?: Set<string> | null): void {
  const payload = JSON.stringify({
    type: 'revision',
    revision: serverMeta.revision,
    updatedAt: serverMeta.updatedAt,
    sourceClientId: sourceClientId || null,
    lastBackupAt: serverMeta.lastBackupAt ?? null,
    backupCount: serverMeta.backupCount ?? listBackupFiles().length,
    backend: DJANGO_BACKEND_URL ? 'django-postgresql-rls-proxy' : 'express-transactional-store',
  });
  for (const client of sseClients) {
    // Only notify Super Admin or clients authorized for at least one affected tenant
    if (
      !client.isSuperAdmin &&
      affectedTenantIds &&
      affectedTenantIds.size > 0 &&
      ![...affectedTenantIds].some((tid) => client.allowedTenantIds.has(tid))
    ) {
      continue;
    }
    try {
      client.res.write(`data: ${payload}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }
}

function analyzeDb(db: HmsDatabase) {
  const collectionCounts: Record<string, number> = {};
  let totalRecords = 0;
  for (const [k, v] of Object.entries(db)) {
    if (Array.isArray(v)) {
      collectionCounts[k] = v.length;
      totalRecords += v.length;
    }
  }
  const emailCounts = new Map<string, number>();
  for (const u of db.users || []) {
    if (u.deletedAt !== null) continue;
    const norm = u.email.trim().toLowerCase();
    emailCounts.set(norm, (emailCounts.get(norm) ?? 0) + 1);
  }
  const duplicateEmails = [...emailCounts.entries()].filter(([, c]) => c > 1).map(([e]) => e);
  const tenantIds = new Set((db.tenants || []).map((t) => t.id));
  const userIds = new Set((db.users || []).map((u) => u.id));
  const orphanMemberships = (db.memberships || [])
    .filter((m) => (m.tenantId !== 'platform' && !tenantIds.has(m.tenantId)) || !userIds.has(m.userId))
    .map((m) => m.id);
  const invalidScheduleDoctorRefs = (db.doctorSchedules || [])
    .filter((s) => s.deletedAt === null && !userIds.has(s.doctorId))
    .map((s) => s.id);
  return {
    schemaVersion: db.schemaVersion,
    totalRecords,
    collectionCounts,
    duplicateEmails,
    orphanMemberships,
    invalidScheduleDoctorRefs,
  };
}

function getAllowedTenantsForClaims(claims: AuthClaims): Set<string> | null {
  if (claims.isSuperAdmin) return null; // null = unrestricted (platform operator)
  const set = new Set<string>();
  for (const m of serverDb.memberships || []) {
    if (m.userId === claims.sub && m.deletedAt === null && m.isActive && m.status !== 'revoked' && m.status !== 'inactive') {
      set.add(m.tenantId);
    }
  }
  if (claims.tenantId) set.add(claims.tenantId);
  return set;
}

function extractAuthClaims(req: Request, allowQueryToken = false): AuthClaims | null {
  const auth = String(req.headers.authorization || '');
  let token = '';
  if (auth.startsWith('Bearer ')) {
    token = auth.slice(7).trim();
  } else if (allowQueryToken && typeof req.query.token === 'string') {
    token = req.query.token.trim();
  }
  if (!token) return null;
  const parsed = verifyToken(token);
  if (!parsed || typeof parsed.sub !== 'string') return null;
  if (parsed.kind === 'guest_consult' || parsed.kind === 'patient_select') return null;

  // Dedicated patient portal sessions are validated against the live patient record (never elevated to staff/super_admin)
  if (parsed.kind === 'patient_otp' || parsed.kind === 'patient_portal') {
    const patientId = typeof parsed.patientId === 'string' ? parsed.patientId : parsed.sub;
    const tenantId = String(parsed.tenantId || '');
    const hospitalId = String(parsed.hospitalId || '');
    const livePatient = (serverDb.patients || []).find(
      (p) =>
        p.id === patientId &&
        p.tenantId === tenantId &&
        p.hospitalId === hospitalId &&
        p.deletedAt === null &&
        !p.mergedIntoPatientId &&
        (p as { isActive?: boolean }).isActive !== false &&
        (p as { status?: string }).status !== 'blocked' &&
        (p as { status?: string }).status !== 'inactive'
    );
    if (!livePatient) return null;
    return {
      sub: parsed.sub,
      email: typeof parsed.email === 'string' ? parsed.email : livePatient.email || `${livePatient.uhid}@portal.taqvion.in`,
      tenantId: livePatient.tenantId,
      hospitalId: livePatient.hospitalId,
      isSuperAdmin: false,
      isPatientPortal: true,
      patientId: livePatient.id,
      patientMobile: livePatient.mobile,
      jti: typeof parsed.jti === 'string' ? parsed.jti : undefined,
      exp: typeof parsed.exp === 'number' ? parsed.exp : undefined,
    };
  }

  // Demo access sessions are strictly non-super-admin and scoped to demo tenant only
  if (parsed.kind === 'demo_access' || parsed.isDemoAccess === true) {
    return {
      sub: parsed.sub,
      email: typeof parsed.email === 'string' ? parsed.email : 'demo@taqvion.in',
      tenantId: String(parsed.tenantId || 'ten-arogya'),
      hospitalId: String(parsed.hospitalId || 'hosp-arogya-1'),
      isSuperAdmin: false,
      isDemoAccess: true,
      jti: typeof parsed.jti === 'string' ? parsed.jti : undefined,
      exp: typeof parsed.exp === 'number' ? parsed.exp : undefined,
    };
  }

  // Always re-verify active user and genuine founder super_admin status against server DB
  const liveUser = (serverDb.users || []).find((u) => u.id === parsed.sub && u.deletedAt === null);
  if (!liveUser || !liveUser.isActive) return null;
  return {
    sub: liveUser.id,
    email: liveUser.email,
    tenantId: String(parsed.tenantId || ''),
    hospitalId: String(parsed.hospitalId || ''),
    isSuperAdmin: isFounderAccount(liveUser),
    jti: typeof parsed.jti === 'string' ? parsed.jti : undefined,
    exp: typeof parsed.exp === 'number' ? parsed.exp : undefined,
  };
}

function isDoctorActiveForTeleconsultServer(
  db: HmsDatabase,
  tenantId: string,
  doctorId: string
): boolean {
  const membership = (db.memberships || []).find(
    (m) =>
      m.userId === doctorId &&
      m.tenantId === tenantId &&
      m.deletedAt === null &&
      m.isActive &&
      m.status !== 'revoked' &&
      m.status !== 'inactive'
  );
  if (!membership) return false;
  const user = (db.users || []).find(
    (u) => u.id === doctorId && u.deletedAt === null
  );
  if (!user || !user.isActive) return false;
  const hrEmp = (db.hrEmployees || []).find(
    (e) => e.tenantId === tenantId && e.linkedUserId === doctorId && e.deletedAt === null
  );
  if (hrEmp && hrEmp.status !== 'active') return false;
  const roleIds = new Set(membership.roleIds || []);
  return (db.roles || []).some(
    (r) =>
      r.tenantId === tenantId &&
      r.deletedAt === null &&
      roleIds.has(r.id) &&
      (r.code === 'doctor' || r.code === 'resident')
  );
}

interface PatientSafeTeleconsultDoctor {
  doctorId: string;
  doctorName: string;
  designation: string;
  departmentName: string;
  hospitalId: string;
  hospitalName: string;
  branchId: string;
  branchName: string;
  feePaise: number;
  slotLengthMinutes: number;
  workingDays: string[];
  scheduleId: string;
  available: boolean;
}

function resolveAuthorizedPatientHospitalId(
  db: HmsDatabase,
  claims: AuthClaims,
  requestedHospitalId?: string
): { ok: true; hospitalId: string } | { ok: false; status: number; message: string } {
  const selfPatient = claims.patientId
    ? (db.patients || []).find(
        (p) => p.id === claims.patientId && p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId
      )
    : undefined;
  const targetHospitalId = (requestedHospitalId || '').trim() || claims.hospitalId || selfPatient?.hospitalId || '';
  if (!targetHospitalId) {
    return { ok: false, status: 400, message: 'Hospital context could not be resolved.' };
  }
  const hospital = (db.hospitals || []).find(
    (h) => h.id === targetHospitalId && h.tenantId === claims.tenantId && h.deletedAt === null
  );
  if (!hospital) {
    return { ok: false, status: 403, message: 'You are not authorized to access doctors for this hospital.' };
  }
  if (claims.isPatientPortal) {
    const allowedHospitalIds = new Set<string>();
    if (claims.hospitalId) allowedHospitalIds.add(claims.hospitalId);
    if (selfPatient?.hospitalId) allowedHospitalIds.add(selfPatient.hospitalId);
    // Allow same-tenant hospitals explicitly assigned to the patient's family profiles
    const selfMob10 = normalizeIndianMobile(selfPatient?.mobile || claims.patientMobile || '').mobile10;
    if (selfMob10) {
      for (const p of db.patients || []) {
        if (
          p.tenantId === claims.tenantId &&
          p.deletedAt === null &&
          !p.mergedIntoPatientId &&
          normalizeIndianMobile(p.mobile || '').mobile10 === selfMob10 &&
          p.hospitalId
        ) {
          allowedHospitalIds.add(p.hospitalId);
        }
      }
    }
    if (allowedHospitalIds.size > 0 && !allowedHospitalIds.has(targetHospitalId)) {
      return { ok: false, status: 403, message: 'You are not authorized to access doctors for this hospital.' };
    }
  }
  return { ok: true, hospitalId: targetHospitalId };
}

function getHospitalTeleconsultDoctorsServer(
  db: HmsDatabase,
  tenantId: string,
  hospitalId: string,
  options?: { branchId?: string; department?: string }
): PatientSafeTeleconsultDoctor[] {
  const hospitalMap = new Map(
    (db.hospitals || [])
      .filter((h) => h.tenantId === tenantId && h.deletedAt === null)
      .map((h) => [h.id, h])
  );
  const branchMap = new Map(
    (db.branches || [])
      .filter((b) => b.tenantId === tenantId && b.deletedAt === null && b.isActive)
      .map((b) => [b.id, b])
  );
  const userMap = new Map(
    (db.users || [])
      .filter((u) => u.deletedAt === null && u.isActive)
      .map((u) => [u.id, u])
  );
  const deptFilter = (options?.department || '').trim().toLowerCase();
  const branchFilter = (options?.branchId || '').trim();

  const out: PatientSafeTeleconsultDoctor[] = [];
  for (const sch of db.teleconsultSchedules || []) {
    if (sch.deletedAt !== null || !sch.isActive) continue;
    if (sch.tenantId !== tenantId) continue;
    const branch = branchMap.get(sch.branchId);
    const resolvedHospitalId = sch.hospitalId || branch?.hospitalId || '';
    if (resolvedHospitalId !== hospitalId) continue;
    if (branchFilter && sch.branchId !== branchFilter) continue;
    if (!isDoctorActiveForTeleconsultServer(db, tenantId, sch.doctorId)) continue;
    if (deptFilter && (sch.departmentName || '').trim().toLowerCase() !== deptFilter) continue;

    const hospital = hospitalMap.get(resolvedHospitalId);
    const user = userMap.get(sch.doctorId);
    out.push({
      doctorId: sch.doctorId,
      doctorName: sch.doctorName || user?.fullName || 'Doctor',
      designation: user?.designation || '',
      departmentName: sch.departmentName || 'General Medicine',
      hospitalId: resolvedHospitalId,
      hospitalName: hospital?.name || resolvedHospitalId,
      branchId: sch.branchId,
      branchName: branch?.name || sch.branchId,
      feePaise: sch.feePaise,
      slotLengthMinutes: sch.slotLengthMinutes,
      workingDays: [...(sch.workingDays || [])],
      scheduleId: sch.id,
      available: true,
    });
  }
  return out.sort((a, b) => a.doctorName.localeCompare(b.doctorName));
}

const SERVER_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function parseHhmmMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function formatHhmmMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function computeServerTeleconsultSlots(
  db: HmsDatabase,
  tenantId: string,
  hospitalId: string,
  doctorId: string,
  date: string,
  branchId?: string
): { time: string; available: boolean; sessionLabel: string }[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  if (!isDoctorActiveForTeleconsultServer(db, tenantId, doctorId)) return [];

  const branchMap = new Map(
    (db.branches || [])
      .filter((b) => b.tenantId === tenantId && b.deletedAt === null && b.isActive)
      .map((b) => [b.id, b])
  );
  const candidates = (db.teleconsultSchedules || []).filter((s) => {
    if (s.tenantId !== tenantId || s.doctorId !== doctorId || !s.isActive || s.deletedAt !== null) {
      return false;
    }
    const resolvedHospitalId = s.hospitalId || branchMap.get(s.branchId)?.hospitalId || '';
    return resolvedHospitalId === hospitalId;
  });
  const sch =
    (branchId ? candidates.find((s) => s.branchId === branchId) : undefined) ??
    candidates[0];
  if (!sch) return [];

  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return [];
  const dayName = SERVER_WEEKDAYS[d.getUTCDay()];
  if (!(sch.workingDays || []).includes(dayName as never)) return [];

  const onLeave = (db.doctorLeaves || []).some(
    (l) =>
      l.tenantId === tenantId &&
      l.date === date &&
      (l.doctorId === doctorId || l.kind === 'holiday') &&
      l.deletedAt === null
  );
  if (onLeave) return [];

  const takenTimes = new Set(
    (db.teleconsultSessions || [])
      .filter(
        (t) =>
          t.tenantId === tenantId &&
          t.doctorId === doctorId &&
          t.scheduledDate === date &&
          t.status !== 'cancelled' &&
          t.deletedAt === null
      )
      .map((t) => t.slotTime)
  );

  const out: { time: string; available: boolean; sessionLabel: string }[] = [];
  for (const sess of sch.sessions || []) {
    let cur = parseHhmmMinutes(sess.startTime);
    const end = parseHhmmMinutes(sess.endTime);
    let count = 0;
    while (cur + sch.slotLengthMinutes <= end && count < sch.maxSlotsPerSession) {
      const hhmm = formatHhmmMinutes(cur);
      out.push({
        time: hhmm,
        available: !takenTimes.has(hhmm),
        sessionLabel: sess.label,
      });
      cur += sch.slotLengthMinutes;
      count += 1;
    }
  }
  return out;
}

function filterDbForPatientSession(db: HmsDatabase, claims: AuthClaims): HmsDatabase {
  const sanitized = sanitizeDbForClient(db);
  const tid = claims.tenantId;
  const mobile = claims.patientMobile || '';
  const mobile10 = normalizeIndianMobile(mobile).mobile10;
  const selfPatient = (sanitized.patients || []).find(
    (p) => p.id === claims.patientId && p.tenantId === tid && p.deletedAt === null && !p.mergedIntoPatientId
  );
  const selfMobile10 = normalizeIndianMobile(selfPatient?.mobile || '').mobile10 || mobile10;
  const allowedPatients = selfPatient
    ? (sanitized.patients || []).filter(
        (p) =>
          p.tenantId === tid &&
          p.deletedAt === null &&
          !p.mergedIntoPatientId &&
          (p.id === selfPatient.id ||
            (Boolean(selfMobile10) && normalizeIndianMobile(p.mobile || '').mobile10 === selfMobile10))
      )
    : [];
  const allowedPatientIds = new Set(allowedPatients.map((p) => p.id));
  const allowedPatientHospitalMap = new Map(allowedPatients.map((p) => [p.id, p.hospitalId]));

  const out: Record<string, unknown> = {
    schemaVersion: sanitized.schemaVersion,
    auditSequence: sanitized.auditSequence,
    otpChallenges: [],
    tenants: (sanitized.tenants || []).filter((t) => t.id === tid && t.deletedAt === null),
    hospitals: (sanitized.hospitals || []).filter((h) => h.tenantId === tid && h.deletedAt === null),
    branches: (sanitized.branches || []).filter((b) => b.tenantId === tid && b.deletedAt === null),
    departments: (sanitized.departments || []).filter((d) => d.tenantId === tid && d.deletedAt === null),
    roles: (sanitized.roles || []).filter((r) => r.tenantId === tid && r.code === 'patient_portal' && r.deletedAt === null),
    users: (sanitized.users || [])
      .filter((u) => u.id === claims.sub && u.tenantId === tid && u.deletedAt === null)
      .map((u) => ({ ...u, passwordDemo: '__SERVER_MANAGED__', isSuperAdmin: false })),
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
      if (String(r.status || '').toLowerCase() !== 'released') return false;
      const patHospitalId = allowedPatientHospitalMap.get(r.patientId);
      if (patHospitalId && r.hospitalId && r.hospitalId !== patHospitalId) return false;
      return true;
    }),
    radOrders: (sanitized.radOrders || []).filter(
      (r) => r.tenantId === tid && allowedPatientIds.has(r.patientId) && r.status === 'final' && r.deletedAt === null
    ),
    prescriptions: (sanitized.prescriptions || []).filter(
      (rx) => rx.tenantId === tid && allowedPatientIds.has(rx.patientId) && rx.status === 'signed' && rx.deletedAt === null
    ),
    dischargeSummaries: (sanitized.dischargeSummaries || []).filter(
      (ds) => ds.tenantId === tid && allowedPatientIds.has(ds.patientId) && ds.status === 'signed' && ds.deletedAt === null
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
      (sch) =>
        sch.tenantId === tid &&
        sch.deletedAt === null &&
        sch.isActive &&
        (!selfPatient?.hospitalId || sch.hospitalId === selfPatient.hospitalId) &&
        isDoctorActiveForTeleconsultServer(db, tid, sch.doctorId)
    ),
    teleconsultSessions: (sanitized.teleconsultSessions || []).filter(
      (tc) => tc.tenantId === tid && allowedPatientIds.has(tc.patientId) && tc.deletedAt === null
    ),
    auditEvents: [],
  };

  for (const [key, val] of Object.entries(sanitized)) {
    if (!(key in out) && Array.isArray(val)) {
      out[key] = [];
    }
  }
  return out as unknown as HmsDatabase;
}

function requireAuth(req: Request, res: Response, allowQueryToken = false): AuthClaims | null {
  const claims = extractAuthClaims(req, allowQueryToken);
  if (!claims) {
    res.status(401).json({ code: 'UNAUTHORIZED', message: 'Valid session token required.' });
    return null;
  }
  return claims;
}

function appendServerAudit(
  actor: { userId: string; userName: string; actorRole: string; tenantId: string; hospitalId?: string; branchId?: string },
  action: 'create' | 'update' | 'login' | 'logout' | 'access_denied',
  resource: string,
  recordId: string,
  summary: string
): void {
  const ts = new Date().toISOString();
  serverDb.auditSequence = (serverDb.auditSequence || 0) + 1;
  serverDb.auditEvents = serverDb.auditEvents || [];
  serverDb.auditEvents.unshift({
    id: `aud-${crypto.randomBytes(6).toString('hex')}`,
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
    deletedAt: null,
  });
}

function filterDbForAllowedTenants(db: HmsDatabase, allowedTenantIds: Set<string> | null): HmsDatabase {
  const sanitized = sanitizeDbForClient(db);
  if (allowedTenantIds === null) return sanitized; // Super Admin sees all

  const branchToTenant = new Map<string, string>();
  for (const br of sanitized.branches || []) {
    if (br?.id && br?.tenantId) branchToTenant.set(br.id, br.tenantId);
  }

  const allowedUserIds = new Set<string>();
  for (const m of sanitized.memberships || []) {
    if (allowedTenantIds.has(m.tenantId) && m.userId) allowedUserIds.add(m.userId);
  }

  const filtered: Record<string, unknown> = {
    schemaVersion: sanitized.schemaVersion,
    auditSequence: sanitized.auditSequence,
  };

  for (const [key, value] of Object.entries(sanitized)) {
    if (!Array.isArray(value)) continue;
    if (key === 'tenants') {
      filtered[key] = value.filter((t) => allowedTenantIds.has((t as { id?: string }).id || ''));
    } else if (key === 'users') {
      // Only include users belonging to or holding membership in the allowed tenant(s)
      filtered[key] = value.filter((u) => {
        const usr = u as { id?: string; tenantId?: string };
        return (usr.tenantId && allowedTenantIds.has(usr.tenantId)) || (usr.id && allowedUserIds.has(usr.id));
      });
    } else if (key === 'otRooms') {
      filtered[key] = value.filter((r) => {
        const room = r as { tenantId?: string; branchId?: string };
        const tid = room.tenantId || (room.branchId ? branchToTenant.get(room.branchId) : undefined);
        return tid ? allowedTenantIds.has(tid) : false;
      });
    } else {
      filtered[key] = value.filter((row) => {
        const rec = row as { tenantId?: string; branchId?: string };
        if (typeof rec.tenantId === 'string') {
          return allowedTenantIds.has(rec.tenantId) || rec.tenantId === 'platform';
        }
        if (typeof rec.branchId === 'string') {
          const tid = branchToTenant.get(rec.branchId);
          return tid ? allowedTenantIds.has(tid) : false;
        }
        return true;
      });
    }
  }

  return filtered as unknown as HmsDatabase;
}

function recordBelongsToAllowedTenants(
  collection: string,
  row: Record<string, unknown>,
  allowedTenantIds: Set<string> | null,
  branchToTenant: Map<string, string>
): boolean {
  if (allowedTenantIds === null) return true;
  if (collection === 'tenants') {
    return typeof row.id === 'string' && allowedTenantIds.has(row.id);
  }
  if (collection === 'users') {
    // Non-super-admins can only modify users inside their allowed tenant(s), never founder/super admins
    const tidOk = typeof row.tenantId === 'string' && allowedTenantIds.has(row.tenantId);
    const notFounder =
      row.id !== FOUNDER_USER_ID &&
      row.id !== 'usr-super' &&
      !row.isSuperAdmin &&
      (typeof row.email !== 'string' || row.email.trim().toLowerCase() !== getFounderEmail());
    return tidOk && notFounder;
  }
  if (collection === 'memberships') {
    if (row.tenantId === 'platform' || row.id === FOUNDER_MEMBERSHIP_ID) return false;
    return typeof row.tenantId === 'string' && allowedTenantIds.has(row.tenantId);
  }
  if (collection === 'roles') {
    if (row.tenantId === 'platform' || row.code === 'super_admin') return false;
    return typeof row.tenantId === 'string' && allowedTenantIds.has(row.tenantId);
  }
  if (typeof row.tenantId === 'string') {
    return allowedTenantIds.has(row.tenantId);
  }
  if (typeof row.branchId === 'string') {
    const tid = branchToTenant.get(row.branchId);
    return Boolean(tid && allowedTenantIds.has(tid));
  }
  return false;
}

function recordTime(row: { updatedAt?: string; createdAt?: string; timestamp?: string }): number {
  const s = row.updatedAt || row.timestamp || row.createdAt || '';
  const t = Date.parse(s);
  return Number.isNaN(t) ? 0 : t;
}

function mergeArrayById<T extends { id?: string; version?: number; updatedAt?: string; deletedAt?: string | null }>(
  existing: T[],
  incoming: T[],
  tombstoneIds?: Record<string, string>,
  canOverwrite?: (row: T) => boolean
): { merged: T[]; importedCount: number; conflictsResolved: number } {
  const map = new Map<string, T>();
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
    const prevTime = recordTime(prev as { updatedAt?: string; createdAt?: string; timestamp?: string });
    const nextTime = recordTime(row as { updatedAt?: string; createdAt?: string; timestamp?: string });

    // Soft-delete always wins if newer or equal version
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
        // Deterministic conflict resolution: keep newer timestamp; count resolved conflict
        conflictsResolved += 1;
      }
    } else if (nextVer < prevVer && nextTime > prevTime) {
      conflictsResolved += 1;
    }
  }
  return { merged: [...map.values()], importedCount, conflictsResolved };
}

function mergeTombstones(
  incomingTombstones: Record<string, Record<string, string>> | undefined
): void {
  if (!incomingTombstones || typeof incomingTombstones !== 'object') return;
  if (!serverMeta.tombstones) serverMeta.tombstones = {};
  for (const [collection, idMap] of Object.entries(incomingTombstones)) {
    if (!idMap || typeof idMap !== 'object') continue;
    if (!serverMeta.tombstones[collection]) serverMeta.tombstones[collection] = {};
    for (const [id, deletedAt] of Object.entries(idMap)) {
      if (typeof id === 'string' && typeof deletedAt === 'string') {
        serverMeta.tombstones[collection][id] = deletedAt;
      }
    }
    // Bound tombstone map size per collection to last 500 entries
    const entries = Object.entries(serverMeta.tombstones[collection]);
    if (entries.length > 500) {
      serverMeta.tombstones[collection] = Object.fromEntries(entries.slice(-500));
    }
  }
}

function isAdminClaims(claims: AuthClaims): boolean {
  if (claims.isSuperAdmin) return true;
  const mems = (serverDb.memberships || []).filter(
    (m) => m.userId === claims.sub && m.deletedAt === null && m.isActive && m.status !== 'revoked'
  );
  for (const m of mems) {
    for (const rid of m.roleIds || []) {
      const role = (serverDb.roles || []).find((r) => r.id === rid && r.deletedAt === null);
      if (role && (role.code === 'hospital_admin' || role.code === 'hospital_owner' || role.code === 'super_admin')) {
        return true;
      }
    }
  }
  return false;
}

export async function createApiApp(): Promise<express.Express> {
  if (isPgEnabled()) {
    await ensurePgStateLoaded(false);
  } else {
    loadServerState();
  }
  const app = express();
  app.disable('x-powered-by');
  app.use(
    express.json({
      limit: '25mb',
      verify: (req, _res, buf) => {
        const url = String(req.url || '');
        if (buf && buf.length > 0 && (url.includes('/webhooks/sms/') || url.includes('/webhooks/whatsapp'))) {
          (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
        }
      },
    })
  );

  // Basic security headers + restricted CORS allowlist (never wildcard on authenticated routes)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const allowedOrigins = normalizeEnvValue(process.env.FRONTEND_URL)
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean);
    const appUrl = normalizeEnvValue(process.env.APP_URL).replace(/\/+$/, '');
    if (appUrl && !allowedOrigins.includes(appUrl)) allowedOrigins.push(appUrl);
    if (origin && allowedOrigins.includes(origin.replace(/\/+$/, ''))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Client-Id,X-Requested-With');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  // Keep serverless instances synchronized with PostgreSQL and flush pending writes before response ends
  if (isPgEnabled() && !DJANGO_BACKEND_URL) {
    app.use('/api/v1', async (req: Request, res: Response, next) => {
      try {
        const skipReload =
          req.path === '/sync/events' ||
          req.path === '/health' ||
          req.path === '/ai/health' ||
          req.path === '/patient-portal/ai/health';
        if (!skipReload) {
          await ensurePgStateLoaded(true);
        }
        const origJson = res.json.bind(res);
        res.json = ((body: unknown) => {
          if (pendingPgDirty.size === 0) {
            return origJson(body);
          }
          flushPgWrites()
            .then(async () => {
              pgLastMetaCheckAt = Date.now();
              const info = await getPgMetaRevision().catch(() => null);
              if (info?.credsUpdatedAt) pgLastCredsUpdatedAt = info.credsUpdatedAt;
              origJson(body);
            })
            .catch((err) => {
              const quotaHit = isPgQuotaError(err);
              console.error('[taqvion] pg flush error:', quotaHit ? 'DATABASE_QUOTA_EXCEEDED' : err);
              if (!res.headersSent) {
                res.status(quotaHit ? 503 : 500);
                origJson({
                  code: quotaHit ? 'DATABASE_QUOTA_EXCEEDED' : 'STORAGE_ERROR',
                  message: quotaHit
                    ? 'Database usage limit reached on the hosting provider. Please upgrade or reset the PostgreSQL quota, then retry.'
                    : 'Failed to persist changes to database.',
                });
              }
            });
          return res;
        }) as typeof res.json;
        next();
      } catch (err) {
        const quotaHit = isPgQuotaError(err);
        console.error('[taqvion] pg sync error:', quotaHit ? 'DATABASE_QUOTA_EXCEEDED' : err);
        res.status(503).json({
          code: quotaHit ? 'DATABASE_QUOTA_EXCEEDED' : 'DATABASE_UNAVAILABLE',
          message: quotaHit
            ? 'Database usage limit reached on the hosting provider. Please upgrade or reset the PostgreSQL quota, then retry.'
            : 'Database temporarily unavailable. Please try again.',
        });
      }
    });
  }

  // Transparent proxy when DJANGO_BACKEND_URL is configured (PostgreSQL RLS production mode)
  if (DJANGO_BACKEND_URL) {
    app.use('/api/v1', async (req: Request, res: Response) => {
      try {
        const target = `${DJANGO_BACKEND_URL}/api/v1${req.url}`;
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (typeof req.headers.authorization === 'string') {
          headers.authorization = req.headers.authorization;
        }
        const upstream = await fetch(target, {
          method: req.method,
          headers,
          body: req.method !== 'GET' && req.method !== 'HEAD' ? JSON.stringify(req.body) : undefined,
        });
        const text = await upstream.text();
        res.status(upstream.status).type(upstream.headers.get('content-type') || 'application/json').send(text);
      } catch (err) {
        res.status(502).json({
          code: 'BACKEND_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Django backend unreachable.',
        });
      }
    });
  } else {
    app.get('/api/v1/health', (_req, res) => {
      const backup = getBackupStatusSummary();
      res.json({
        status: 'ok',
        backend: isPgEnabled() ? 'vercel-postgresql-store' : 'express-transactional-store',
        storageMode: getStorageMode(),
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        lastBackupAt: backup.lastBackupAt,
        backupCount: backup.backupCount,
        connectedClients: sseClients.size,
      });
    });

    app.get('/api/v1/sync/revision', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const backup = getBackupStatusSummary();
      res.json({
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        lastBackupAt: backup.lastBackupAt,
        backupCount: backup.backupCount,
        lastBackupChecksum: backup.lastBackupChecksum,
        backend: 'express-transactional-store',
      });
    });

    app.get('/api/v1/sync/events', (req, res) => {
      const claims = requireAuth(req, res, true);
      if (!claims) return;
      const allowed = getAllowedTenantsForClaims(claims);

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const client: SseClient = {
        id: crypto.randomUUID(),
        res,
        userId: claims.sub,
        isSuperAdmin: claims.isSuperAdmin,
        allowedTenantIds: allowed ?? new Set<string>(),
      };
      sseClients.add(client);
      res.write(
        `data: ${JSON.stringify({
          type: 'connected',
          revision: serverMeta.revision,
          updatedAt: serverMeta.updatedAt,
          lastBackupAt: serverMeta.lastBackupAt ?? null,
          backupCount: serverMeta.backupCount ?? listBackupFiles().length,
          backend: 'express-transactional-store',
        })}\n\n`
      );

      if (IS_VERCEL) {
        res.end();
        sseClients.delete(client);
        return;
      }
      const keepAlive = setInterval(() => {
        try {
          res.write(': keepalive\n\n');
        } catch {
          clearInterval(keepAlive);
          sseClients.delete(client);
        }
      }, 20000);

      req.on('close', () => {
        clearInterval(keepAlive);
        sseClients.delete(client);
      });
    });

    app.get('/api/v1/auth/founder-status', (_req, res) => {
      const founderEmail = getFounderEmail();
      const envSet = getFounderInitialPassword().length >= 8;
      const hasCred = isValidCredEntry(serverCreds[FOUNDER_USER_ID]);
      res.json({
        needsSetup: !envSet && !hasCred,
        founderEmail,
        storageMode: getStorageMode(),
      });
    });

    app.post('/api/v1/auth/founder-setup', (req, res) => {
      const founderEmail = getFounderEmail();
      const envSet = getFounderInitialPassword().length >= 8;
      if (envSet || isValidCredEntry(serverCreds[FOUNDER_USER_ID])) {
        res.status(409).json({
          code: 'ALREADY_CONFIGURED',
          message: 'Founder account is already configured. Please sign in normally.',
        });
        return;
      }
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (email !== founderEmail) {
        res.status(403).json({
          code: 'FORBIDDEN',
          message: 'Only the authorized TAQVION founder email can complete initial setup.',
        });
        return;
      }
      if (password.length < 10) {
        res.status(400).json({
          code: 'WEAK_PASSWORD',
          message: 'Founder password must be at least 10 characters.',
        });
        return;
      }

      reconcileFounderAccount();
      const founder = serverDb.users.find((u) => u.id === FOUNDER_USER_ID);
      const mem = serverDb.memberships.find((m) => m.id === FOUNDER_MEMBERSHIP_ID && m.deletedAt === null);
      const role = serverDb.roles.find((r) => r.id === 'role-platform-super' && r.deletedAt === null);
      if (!founder || !mem || !role) {
        res.status(500).json({ code: 'FOUNDER_MISSING', message: 'Founder account initialization failed.' });
        return;
      }

      const ts = new Date().toISOString();
      const { salt, hash } = hashPasswordScrypt(password);
      serverCreds[FOUNDER_USER_ID] = {
        userId: FOUNDER_USER_ID,
        email: founderEmail,
        salt,
        hash,
        source: 'setup',
        updatedAt: ts,
      };
      writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));

      founder.passwordResetRequired = false;
      founder.lastPasswordResetAt = ts;
      founder.updatedAt = ts;
      founder.version = (founder.version || 1) + 1;
      appendServerAudit(
        { userId: founder.id, userName: founder.fullName, actorRole: role.name, tenantId: 'platform', hospitalId: 'platform', branchId: 'platform' },
        'update',
        'auth',
        founder.id,
        'Completed one-time private founder password setup'
      );
      persistServerState(undefined, null, true);

      const { token, exp } = signToken({
        sub: founder.id,
        email: founder.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        isSuperAdmin: true,
      });

      res.status(201).json({
        accessToken: token,
        expiresAt: new Date(exp * 1000).toISOString(),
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
              tenantName: 'TAQVION Platform',
              hospitalId: mem.hospitalId,
              hospitalName: 'Platform Console',
              branchId: mem.branchId,
              roleIds: [...mem.roleIds],
            },
          ],
          passwordResetRequired: false,
        },
      });
    });

    app.post('/api/v1/auth/login', (req, res) => {
      const identifier = String(req.body?.email || req.body?.identifier || req.body?.username || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const preferredTenantId = String(req.body?.tenantId || '').trim() || undefined;

      if (!identifier || !password) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Email/username and password are required.' });
        return;
      }

      // Explicitly block legacy demo super admin
      if (identifier === 'superadmin@taqvion.ai') {
        res.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
        return;
      }

      const founderEmail = getFounderEmail();
      const isFounderAttempt = identifier === founderEmail || identifier === FOUNDER_USERNAME;
      if (isFounderAttempt) {
        reconcileFounderAccount();
      }

      const candidates = serverDb.users
        .filter(
          (u) =>
            u.deletedAt === null &&
            (u.email.trim().toLowerCase() === identifier ||
              (u.username ? u.username.trim().toLowerCase() === identifier : false))
        )
        .sort((a, b) => {
          // Always prioritize the permanent founder record for FOUNDER_EMAIL
          if (a.id === FOUNDER_USER_ID) return -1;
          if (b.id === FOUNDER_USER_ID) return 1;
          // Prefer records with an authoritative changed credential
          const aChanged = serverCreds[a.id]?.source === 'changed' ? 1 : 0;
          const bChanged = serverCreds[b.id]?.source === 'changed' ? 1 : 0;
          if (aChanged !== bChanged) return bChanged - aChanged;
          // Prefer newer updated accounts
          return (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0);
        });

      if (candidates.length === 0) {
        res.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email/username or password.' });
        return;
      }

      // If identifier is FOUNDER_EMAIL or FOUNDER_USERNAME, only accept the real founder account (never a stale duplicate)
      const scannable = isFounderAttempt
        ? candidates.filter((u) => u.id === FOUNDER_USER_ID)
        : candidates;

      const matchedUsers = scannable.filter((u) => {
        const cred = serverCreds[u.id];
        return isValidCredEntry(cred) ? verifyPasswordScrypt(password, cred.salt, cred.hash) : false;
      });

      const user = matchedUsers.find((u) => u.isActive) ?? matchedUsers[0];
      if (!user) {
        res.status(401).json({ code: 'INVALID_CREDENTIALS', message: 'Invalid email/username or password.' });
        return;
      }
      if (!user.isActive) {
        res.status(403).json({ code: 'ACCOUNT_INACTIVE', message: 'This user account is deactivated.' });
        return;
      }

      const verifiedSuperAdmin = isFounderAccount(user);
      const allMemberships = serverDb.memberships.filter(
        (m) => m.userId === user.id && m.deletedAt === null
      );
      const usableMems = allMemberships.filter((m) => {
        if (!m.isActive || m.status === 'inactive' || m.status === 'revoked') return false;
        if (!Array.isArray(m.roleIds) || m.roleIds.length === 0) return false;
        if (verifiedSuperAdmin) return true;
        if (m.tenantId === 'platform') return false;
        const tenant = serverDb.tenants.find((t) => t.id === m.tenantId && t.deletedAt === null);
        return Boolean(tenant && tenant.subscriptionStatus !== 'suspended');
      });

      if (usableMems.length === 0) {
        if (allMemberships.length > 0 && allMemberships.every((m) => m.status === 'revoked')) {
          res.status(403).json({
            code: 'MEMBERSHIP_REVOKED',
            message: 'Your hospital access has been revoked. Contact the hospital administrator.',
          });
          return;
        }
        if (!verifiedSuperAdmin && allMemberships.some((m) => m.isActive && m.status !== 'revoked')) {
          res.status(403).json({
            code: 'TENANT_SUSPENDED',
            message: 'Tenant subscription is suspended. Contact TAQVION Platform Admin.',
          });
          return;
        }
        res.status(403).json({
          code: 'NO_ACTIVE_MEMBERSHIP',
          message: 'No active branch or role membership assigned to this user.',
        });
        return;
      }

      const mem =
        (preferredTenantId ? usableMems.find((m) => m.tenantId === preferredTenantId) : undefined) ??
        usableMems[0];

      const activeRole = serverDb.roles.find(
        (r) => r.id === mem.roleIds[0] && r.deletedAt === null
      );
      if (!activeRole) {
        res.status(403).json({ code: 'ROLE_MISSING', message: 'Assigned role definition is missing.' });
        return;
      }
      if (activeRole.code === 'super_admin' && !verifiedSuperAdmin) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Platform Super Admin access is restricted.' });
        return;
      }

      const { token, exp } = signToken({
        sub: user.id,
        email: user.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        isSuperAdmin: verifiedSuperAdmin,
      });

      appendServerAudit(
        { userId: user.id, userName: user.fullName, actorRole: activeRole.name, tenantId: mem.tenantId, hospitalId: mem.hospitalId, branchId: mem.branchId },
        'login',
        'session',
        user.id,
        `Authenticated sign-in for ${user.email}`
      );
      try {
        writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
      } catch (err) {
        console.warn('[taqvion] non-fatal audit disk write skipped on login:', err instanceof Error ? err.message : 'unknown');
      }

      const availableHospitals = usableMems.map((m) => {
        const tenant = serverDb.tenants.find((t) => t.id === m.tenantId);
        const hospital = serverDb.hospitals.find((h) => h.id === m.hospitalId);
        return {
          membershipId: m.id,
          tenantId: m.tenantId,
          tenantName: m.tenantId === 'platform' ? 'TAQVION Platform' : tenant?.name ?? m.tenantId,
          hospitalId: m.hospitalId,
          hospitalName: m.hospitalId === 'platform' ? 'Platform Console' : hospital?.name ?? m.hospitalId,
          branchId: m.branchId,
          roleIds: [...m.roleIds],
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
        loginAt: new Date().toISOString(),
        sessionToken: token,
        availableHospitals,
        passwordResetRequired: Boolean(user.passwordResetRequired),
      };

      res.json({
        accessToken: token,
        expiresAt: new Date(exp * 1000).toISOString(),
        userId: user.id,
        tenantId: mem.tenantId,
        session,
      });
    });

    const isAllowedHospitalDemoUser = (u: HmsDatabase['users'][number]): boolean => {
      if (u.deletedAt !== null || !u.isActive || !u.isDemoAccount) return false;
      if (u.isSuperAdmin || isFounderAccount(u)) return false;
      const normEmail = u.email.trim().toLowerCase();
      if (normEmail === getFounderEmail() || normEmail === 'superadmin@taqvion.ai') return false;
      if (u.tenantId === 'platform') return false;
      const usableMems = (serverDb.memberships || []).filter(
        (m) => m.userId === u.id && m.deletedAt === null && m.isActive && m.status !== 'revoked'
      );
      const roleIds = new Set(usableMems.flatMap((m) => m.roleIds || []));
      const roles = (serverDb.roles || []).filter((r) => roleIds.has(r.id) && r.deletedAt === null);
      if (roles.length === 0) return false;
      if (roles.every((r) => r.code === 'patient_portal')) return false;
      return true;
    };

    const getUsableHospitalMemberships = (userId: string) =>
      serverDb.memberships.filter((m) => {
        if (m.userId !== userId || m.deletedAt !== null) return false;
        if (!m.isActive || m.status === 'inactive' || m.status === 'revoked') return false;
        if (!Array.isArray(m.roleIds) || m.roleIds.length === 0) return false;
        if (m.tenantId === 'platform') return false;
        const tenant = serverDb.tenants.find((t) => t.id === m.tenantId && t.deletedAt === null);
        return Boolean(tenant && tenant.subscriptionStatus !== 'suspended');
      });

    app.get('/api/v1/auth/demo-accounts', (_req, res) => {
      const accounts = serverDb.users
        .filter((u) => isAllowedHospitalDemoUser(u))
        .map((u) => {
          const usableMems = getUsableHospitalMemberships(u.id);
          const mem = usableMems[0];
          if (!mem) return null;
          const roles = mem.roleIds
            .map((rid) => serverDb.roles.find((r) => r.id === rid && r.deletedAt === null))
            .filter((r): r is NonNullable<typeof r> => Boolean(r));
          if (roles.some((r) => r.code === 'super_admin')) return null;
          const tenant = serverDb.tenants.find((t) => t.id === mem.tenantId);
          return {
            userId: u.id,
            fullName: u.fullName,
            email: u.email,
            roleLabel: roles.map((r) => r.name).join(' / ') || u.designation,
            tenantName: tenant?.name ?? mem.tenantId,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      res.json({
        accounts,
        founderLocked: true,
        founderEmail: getFounderEmail(),
      });
    });

    app.post('/api/v1/auth/demo-login', (req, res) => {
      const email = String(req.body?.email || '').trim().toLowerCase();
      if (!email) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Demo account email is required.' });
        return;
      }

      if (email === getFounderEmail() || email === 'superadmin@taqvion.ai') {
        res.status(403).json({
          code: 'FOUNDER_LOCKED',
          message: 'Platform Super Admin is locked. Sign in with your founder email and password.',
        });
        return;
      }

      const user = serverDb.users.find(
        (u) => u.deletedAt === null && u.email.trim().toLowerCase() === email
      );
      if (!user || !isAllowedHospitalDemoUser(user)) {
        res.status(403).json({
          code: 'DEMO_ACCESS_DENIED',
          message: 'This account is not available for demo sign-in. Please use email and password.',
        });
        return;
      }

      const usableMems = getUsableHospitalMemberships(user.id);
      if (usableMems.length === 0) {
        res.status(403).json({
          code: 'NO_ACTIVE_MEMBERSHIP',
          message: 'No active hospital membership found for this demo account.',
        });
        return;
      }

      const mem = usableMems[0];
      const activeRole = serverDb.roles.find(
        (r) => r.id === mem.roleIds[0] && r.deletedAt === null
      );
      if (!activeRole || activeRole.code === 'super_admin') {
        res.status(403).json({
          code: 'FORBIDDEN',
          message: 'Demo sign-in is restricted to hospital roles only.',
        });
        return;
      }

      const { token, exp } = signToken({
        sub: user.id,
        email: user.email,
        tenantId: mem.tenantId,
        hospitalId: mem.hospitalId,
        isSuperAdmin: false,
      });

      appendServerAudit(
        {
          userId: user.id,
          userName: user.fullName,
          actorRole: activeRole.name,
          tenantId: mem.tenantId,
          hospitalId: mem.hospitalId,
          branchId: mem.branchId,
        },
        'login',
        'session',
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
          roleIds: [...m.roleIds],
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
        loginAt: new Date().toISOString(),
        sessionToken: token,
        availableHospitals,
        passwordResetRequired: false,
      };

      res.json({
        accessToken: token,
        expiresAt: new Date(exp * 1000).toISOString(),
        userId: user.id,
        tenantId: mem.tenantId,
        session,
      });
    });

    app.post('/api/v1/auth/change-password', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const currentPassword = String(req.body?.currentPassword || '');
      const newPassword = String(req.body?.newPassword || '');
      if (newPassword.length < 8) {
        res.status(400).json({ code: 'WEAK_PASSWORD', message: 'New password must be at least 8 characters.' });
        return;
      }

      const user = serverDb.users.find((u) => u.id === claims.sub && u.deletedAt === null);
      const cred = serverCreds[claims.sub];
      if (!user || !cred) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Account not found.' });
        return;
      }

      if (!user.passwordResetRequired) {
        if (!currentPassword || !verifyPasswordScrypt(currentPassword, cred.salt, cred.hash)) {
          res.status(401).json({ code: 'INVALID_PASSWORD', message: 'Current password is incorrect.' });
          return;
        }
      }

      const ts = new Date().toISOString();
      const { salt, hash } = hashPasswordScrypt(newPassword);
      serverCreds[user.id] = {
        userId: user.id,
        email: user.email.trim().toLowerCase(),
        salt,
        hash,
        source: 'changed',
        updatedAt: ts,
      };
      writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));

      user.passwordDemo = '__SERVER_MANAGED__';
      user.passwordResetRequired = false;
      user.lastPasswordResetAt = ts;
      user.updatedAt = ts;
      user.version = (user.version || 1) + 1;
      appendServerAudit(
        { userId: user.id, userName: user.fullName, actorRole: claims.isSuperAdmin ? 'Platform Super Admin' : 'User', tenantId: claims.tenantId, hospitalId: claims.hospitalId },
        'update',
        'auth',
        user.id,
        'User changed account password'
      );
      persistServerState(undefined, claims.isSuperAdmin ? null : new Set([claims.tenantId]), true);
      res.json({ ok: true, changedAt: ts });
    });

    app.post('/api/v1/auth/admin-reset-password', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Administrator privilege required.' });
        return;
      }
      const targetUserId = String(req.body?.userId || '').trim();
      const targetEmail = String(req.body?.email || '').trim().toLowerCase();
      const newPassword = String(req.body?.newPassword || '');
      const requireChangeOnNextLogin = req.body?.requireChangeOnNextLogin !== false;
      if ((!targetUserId && !targetEmail) || newPassword.length < 8) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Target user and password (min 8 chars) required.' });
        return;
      }
      let target = targetUserId
        ? serverDb.users.find((u) => u.id === targetUserId && u.deletedAt === null)
        : undefined;
      if (!target && targetEmail) {
        target =
          serverDb.users.find(
            (u) =>
              u.deletedAt === null &&
              u.id !== FOUNDER_USER_ID &&
              !u.isSuperAdmin &&
              u.email.trim().toLowerCase() === targetEmail
          ) ??
          serverDb.users.find(
            (u) => u.deletedAt === null && u.email.trim().toLowerCase() === targetEmail
          );
      }
      if (!target) {
        const refLabel = targetEmail || targetUserId;
        res.status(404).json({
          code: 'NOT_FOUND',
          message: `User "${refLabel}" was not found on the server.`,
        });
        return;
      }
      if (target.id === FOUNDER_USER_ID && !claims.isSuperAdmin) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Cannot reset Platform Super Admin password.' });
        return;
      }
      if (!claims.isSuperAdmin) {
        if (target.isSuperAdmin || target.id === FOUNDER_USER_ID) {
          res.status(403).json({ code: 'FORBIDDEN', message: 'Cannot reset Platform Super Admin password.' });
          return;
        }
        const allowed = getAllowedTenantsForClaims(claims) || new Set<string>();
        const sameTenant = serverDb.memberships.some(
          (m) => m.userId === target!.id && allowed.has(m.tenantId) && m.deletedAt === null
        );
        if (!sameTenant && !allowed.has(target.tenantId)) {
          res.status(403).json({ code: 'FORBIDDEN', message: 'Cross-tenant password reset blocked.' });
          return;
        }
      }

      const ts = new Date().toISOString();
      const { salt, hash } = hashPasswordScrypt(newPassword);
      serverCreds[target.id] = {
        userId: target.id,
        email: target.email.trim().toLowerCase(),
        salt,
        hash,
        source: 'changed',
        updatedAt: ts,
      };
      writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));

      target.passwordDemo = '__SERVER_MANAGED__';
      target.passwordResetRequired = requireChangeOnNextLogin;
      target.lastPasswordResetAt = ts;
      target.updatedAt = ts;
      target.version = (target.version || 1) + 1;
      appendServerAudit(
        { userId: claims.sub, userName: claims.email, actorRole: claims.isSuperAdmin ? 'Platform Super Admin' : 'Hospital Admin', tenantId: claims.tenantId, hospitalId: claims.hospitalId },
        'update',
        'users',
        target.id,
        `Reset password for ${target.email}`
      );
      persistServerState(undefined, claims.isSuperAdmin ? null : new Set([claims.tenantId]), true);
      res.json({ ok: true, userId: target.id, resetAt: ts });
    });

    app.post('/api/v1/auth/logout', (req, res) => {
      const auth = String(req.headers.authorization || '');
      if (auth.startsWith('Bearer ')) {
        const claims = verifyToken(auth.slice(7).trim());
        if (claims && typeof claims.jti === 'string') {
          revokedTokenJtis.add(claims.jti);
        }
      }
      res.json({ ok: true });
    });

    // =========================================================================
    // PATIENT PORTAL REAL SMS OTP AUTHENTICATION
    // (MSG91 / Fast2SMS / Twilio Verify / non-production dev mock)
    // =========================================================================

    const getClientIpKey = (req: Request): string => {
      const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      const ip = forwarded || req.ip || req.socket?.remoteAddress || 'unknown';
      return hashIdentifier(`ip:${ip}`, getOtpHashSecret());
    };

    const findEligiblePatientsByMobile = (mobile10: string) =>
      (serverDb.patients || []).filter(
        (p) =>
          p.deletedAt === null &&
          !p.mergedIntoPatientId &&
          normalizeIndianMobile(p.mobile).mobile10 === mobile10
      );

    // =========================================================================
    // REGISTERED-PATIENT-ONLY LIMITED PORTAL ENTRY (NO OTP, NO FULL AUTH)
    // =========================================================================
    const portalLookupRateBuckets = new Map<string, number[]>();
    const PORTAL_LOOKUP_WINDOW_MS = 60_000;
    const PORTAL_LOOKUP_IP_MAX = Number(process.env.PATIENT_PORTAL_LOOKUP_IP_MAX) || 30;
    const PORTAL_LOOKUP_MOBILE_MAX = Number(process.env.PATIENT_PORTAL_LOOKUP_MOBILE_MAX) || 15;

    const checkPortalLookupRateLimit = (key: string, maxRequests: number, nowMs: number): boolean => {
      const cutoff = nowMs - PORTAL_LOOKUP_WINDOW_MS;
      const prev = portalLookupRateBuckets.get(key) || [];
      const recent = prev.filter((ts) => ts > cutoff);
      if (recent.length >= maxRequests) {
        portalLookupRateBuckets.set(key, recent);
        return false;
      }
      recent.push(nowMs);
      portalLookupRateBuckets.set(key, recent);
      if (portalLookupRateBuckets.size > 5000) {
        for (const [k, vals] of portalLookupRateBuckets.entries()) {
          const filtered = vals.filter((ts) => ts > cutoff);
          if (filtered.length === 0) portalLookupRateBuckets.delete(k);
          else portalLookupRateBuckets.set(k, filtered);
        }
      }
      return true;
    };

    const normalizePortalCountryCode = (raw: unknown): string => {
      const digits = String(raw ?? '+91').replace(/\D+/g, '');
      if (!digits) return '91';
      return digits.slice(0, 4);
    };

    const normalizePortalMobileExact = (
      countryCodeRaw: unknown,
      mobileRaw: unknown
    ): { valid: boolean; countryCode: string; nationalDigits: string; e164: string; message?: string } => {
      const countryCode = normalizePortalCountryCode(countryCodeRaw);
      const rawStr = String(mobileRaw ?? '').trim();
      const digits = rawStr.replace(/\D+/g, '');

      if (!rawStr || !digits || /[a-zA-Z]/.test(rawStr)) {
        return { valid: false, countryCode, nationalDigits: '', e164: '', message: 'Please enter a valid mobile number.' };
      }

      if (countryCode === '91') {
        let mobile10 = digits;
        if (digits.length === 12 && digits.startsWith('91')) {
          mobile10 = digits.slice(2);
        } else if (digits.length === 11 && digits.startsWith('0')) {
          mobile10 = digits.slice(1);
        }
        if (!/^[6-9]\d{9}$/.test(mobile10)) {
          return {
            valid: false,
            countryCode,
            nationalDigits: '',
            e164: '',
            message: 'Please enter a valid 10-digit Indian mobile number.',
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
          nationalDigits: '',
          e164: '',
          message: 'Please enter a valid mobile number.',
        };
      }
      return { valid: true, countryCode, nationalDigits: national, e164 };
    };

    const isPatientRecordActiveAndRegistered = (p: HmsDatabase['patients'][number]): boolean => {
      if (p.deletedAt !== null) return false;
      if (p.mergedIntoPatientId) return false;
      // Guest / anonymous public bookings do not grant Patient Portal access
      if (String(p.id || '').startsWith('pat-gst-')) return false;
      const createdBy = String(p.createdBy || '').trim().toLowerCase();
      if (createdBy === 'public-guest' || createdBy === 'anonymous' || createdBy === 'guest') return false;
      const dyn = p as unknown as Record<string, unknown>;
      if (dyn.isActive === false) return false;
      if (dyn.isBlocked === true) return false;
      const status = typeof dyn.status === 'string' ? dyn.status.trim().toLowerCase() : '';
      if (
        status &&
        ['inactive', 'blocked', 'suspended', 'deleted', 'archived', 'merged', 'disabled'].includes(status)
      ) {
        return false;
      }
      return true;
    };

    const lookupEligibleRegisteredPatientsByMobile = (params: {
      hospitalId: string;
      countryCode: string;
      nationalDigits: string;
      e164: string;
    }) => {
      const hosp = (serverDb.hospitals || []).find((h) => h.id === params.hospitalId && h.deletedAt === null);
      if (!hosp) return { hospital: null, matches: [] as HmsDatabase['patients'] };

      const matches = (serverDb.patients || []).filter((p) => {
        if (p.tenantId !== hosp.tenantId || p.hospitalId !== hosp.id) return false;
        if (!isPatientRecordActiveAndRegistered(p)) return false;

        const rawMobile = String(p.mobile || '');
        const pDigits = rawMobile.replace(/\D+/g, '');
        if (!pDigits) return false;

        if (params.countryCode === '91') {
          const pNorm = normalizeIndianMobile(rawMobile);
          return pNorm.valid && pNorm.mobile10 === params.nationalDigits;
        }
        return pDigits === params.e164;
      });

      return { hospital: hosp, matches };
    };

    app.post('/api/v1/auth/patient/portal-access', (req, res) => {
      const nowMs = Date.now();
      const ipKey = `portal-ip:${getClientIpKey(req)}`;
      if (!checkPortalLookupRateLimit(ipKey, PORTAL_LOOKUP_IP_MAX, nowMs)) {
        res.status(429).json({
          eligible: false,
          code: 'TOO_MANY_ATTEMPTS',
          message: 'Too many attempts. Please wait a minute and try again.',
        });
        return;
      }

      const hospitalId = String(req.body?.hospitalId || '').trim();
      if (!hospitalId) {
        res.status(400).json({
          eligible: false,
          code: 'HOSPITAL_REQUIRED',
          message: 'Please select a hospital to continue.',
        });
        return;
      }

      const normalized = normalizePortalMobileExact(req.body?.countryCode ?? '+91', req.body?.mobile);
      if (!normalized.valid) {
        res.status(400).json({
          eligible: false,
          code: 'INVALID_MOBILE',
          message: normalized.message || 'Please enter a valid mobile number.',
        });
        return;
      }

      const mobileKey = `portal-mob:${hashIdentifier(`${hospitalId}:${normalized.e164}`, getOtpHashSecret())}`;
      if (!checkPortalLookupRateLimit(mobileKey, PORTAL_LOOKUP_MOBILE_MAX, nowMs)) {
        res.status(429).json({
          eligible: false,
          code: 'TOO_MANY_ATTEMPTS',
          message: 'Too many attempts for this number. Please wait a minute and try again.',
        });
        return;
      }

      // Note: Any frontend-supplied patientId / uhid / role is intentionally ignored.
      const { hospital, matches } = lookupEligibleRegisteredPatientsByMobile({
        hospitalId,
        countryCode: normalized.countryCode,
        nationalDigits: normalized.nationalDigits,
        e164: normalized.e164,
      });

      const maskedMobile = `+${normalized.countryCode} ****${normalized.nationalDigits.slice(-4)}`;

      if (!hospital || matches.length === 0) {
        if (hospital) {
          appendServerAudit(
            {
              userId: 'patient-portal-lookup',
              userName: 'Patient Portal Check',
              actorRole: 'Public',
              tenantId: hospital.tenantId,
              hospitalId: hospital.id,
            },
            'access_denied',
            'patient_portal_access',
            'denied',
            `Denied Patient Portal entry for unregistered/ineligible number ${maskedMobile}`
          );
        }
        res.status(403).json({
          eligible: false,
          code: 'PATIENT_NOT_REGISTERED',
          message: 'Patient not registered with this hospital. Please contact hospital reception.',
        });
        return;
      }

      // Registration check is NOT identity verification:
      // NEVER issue an auth token or full session, NEVER mark mobile verified,
      // and NEVER return patientId, UHID, fullName, duplicate match details, or clinical records.
      appendServerAudit(
        {
          userId: 'patient-portal-lookup',
          userName: 'Patient Portal Check',
          actorRole: 'Public',
          tenantId: hospital.tenantId,
          hospitalId: hospital.id,
        },
        'login',
        'patient_portal_access',
        'limited_granted',
        `Granted limited non-sensitive Patient Portal view for registered mobile ${maskedMobile}`
      );

      res.json({
        eligible: true,
        accessLevel: 'limited',
        verifiedIdentity: false,
        mobileVerified: false,
        message: 'Registered patient record found. Limited Patient Portal access granted.',
        hospital: {
          id: hospital.id,
          name: hospital.name,
          phone: hospital.phone || '',
          email: hospital.email || '',
          website: hospital.website || '',
          addressLine1: hospital.address?.line1 || '',
          city: hospital.address?.city || '',
          state: hospital.address?.state || '',
          pinCode: hospital.address?.pinCode || '',
          logoDataUrl:
            hospital.letterhead?.logoDataUrl &&
            (hospital.letterhead.logoDataUrl.startsWith('data:image/') ||
              hospital.letterhead.logoDataUrl.startsWith('https://'))
              ? hospital.letterhead.logoDataUrl
              : '',
        },
        guidance: {
          appointmentAssistance:
            'Please contact hospital reception to book, reschedule, or confirm your appointment.',
          teleconsultationAccess:
            'To join an online video consultation, open the private appointment link sent by the hospital on WhatsApp.',
          medicalRecordsNotice:
            'Private medical records, prescriptions, UHID, and lab reports are protected and are not shown from a mobile number check alone.',
        },
        services: [
          'OPD Consultation',
          'Online Video Consultation (Google Meet)',
          'Diagnostic Laboratory & Radiology',
          'Pharmacy Services',
          'Reception & Appointment Assistance',
        ],
        announcements: [
          {
            id: 'ann-portal-limited',
            title: 'Welcome to the Patient Portal',
            body: 'For your privacy, medical records, prescriptions, lab reports, and UHID are protected and require hospital-verified access or your private appointment consultation link.',
          },
          {
            id: 'ann-portal-video',
            title: 'Online Video Consultations',
            body: 'Use the secure consultation link shared by hospital reception on WhatsApp to enter your doctor waiting room.',
          },
        ],
      });
    });

    const buildPatientPortalSessionPayload = (
      patient: HmsDatabase['patients'][number],
      kind: 'patient_portal' | 'patient_otp' = 'patient_otp'
    ) => {
      const portalRole = (serverDb.roles || []).find(
        (r) => r.tenantId === patient.tenantId && r.code === 'patient_portal' && r.deletedAt === null
      );
      if (!portalRole) {
        return null;
      }
      const patMobile10 = normalizeIndianMobile(patient.mobile).mobile10;
      const linkedUser = (serverDb.users || []).find(
        (u) =>
          u.tenantId === patient.tenantId &&
          u.deletedAt === null &&
          u.isActive &&
          !u.isSuperAdmin &&
          normalizeIndianMobile(u.mobile).mobile10 === patMobile10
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
        isSuperAdmin: false,
      });
      const tenant = (serverDb.tenants || []).find((t) => t.id === patient.tenantId);
      const hospital = (serverDb.hospitals || []).find((h) => h.id === patient.hospitalId);
      const ts = new Date().toISOString();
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
            roleIds: [portalRole.id],
          },
        ],
        passwordResetRequired: false,
      };
      return { token, exp, session };
    };

    // Secure non-OTP registered patient login: requires hospitalId + exact registered mobile + verification factor (UHID or Date of Birth).
    // Bare mobile numbers never unlock confidential patient records. Zero OTP, zero self-registration, zero PII leaked on failure.
    app.post('/api/v1/auth/patient/portal-login', (req, res) => {
      const nowMs = Date.now();
      const ipKey = `portal-login-ip:${getClientIpKey(req)}`;
      if (!checkPortalLookupRateLimit(ipKey, PORTAL_LOOKUP_IP_MAX, nowMs)) {
        res.status(429).json({
          ok: false,
          code: 'TOO_MANY_ATTEMPTS',
          message: 'Too many sign-in attempts. Please wait a minute and try again.',
        });
        return;
      }

      const hospitalId = String(req.body?.hospitalId || '').trim();
      if (!hospitalId) {
        res.status(400).json({
          ok: false,
          code: 'HOSPITAL_REQUIRED',
          message: 'Please select your hospital to continue.',
        });
        return;
      }

      const normalized = normalizePortalMobileExact(req.body?.countryCode ?? '+91', req.body?.mobile);
      if (!normalized.valid) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_MOBILE',
          message: normalized.message || 'Please enter a valid mobile number.',
        });
        return;
      }

      const mobileKey = `portal-login-mob:${hashIdentifier(`${hospitalId}:${normalized.e164}`, getOtpHashSecret())}`;
      if (!checkPortalLookupRateLimit(mobileKey, PORTAL_LOOKUP_MOBILE_MAX, nowMs)) {
        res.status(429).json({
          ok: false,
          code: 'TOO_MANY_ATTEMPTS',
          message: 'Too many attempts for this mobile number. Please wait a minute and try again.',
        });
        return;
      }

      const rawUhid = String(req.body?.uhid || '').trim();
      const rawDob = String(req.body?.dob || '').trim();
      if (!rawUhid && !rawDob) {
        res.status(400).json({
          ok: false,
          code: 'VERIFICATION_REQUIRED',
          message: 'Please enter your hospital UHID or Date of Birth along with your registered mobile number.',
        });
        return;
      }

      const { hospital, matches } = lookupEligibleRegisteredPatientsByMobile({
        hospitalId,
        countryCode: normalized.countryCode,
        nationalDigits: normalized.nationalDigits,
        e164: normalized.e164,
      });
      const maskedMobile = `+${normalized.countryCode} ****${normalized.nationalDigits.slice(-4)}`;

      if (!hospital || matches.length === 0) {
        if (hospital) {
          appendServerAudit(
            {
              userId: 'patient-portal-login',
              userName: 'Patient Portal Sign-In',
              actorRole: 'Public',
              tenantId: hospital.tenantId,
              hospitalId: hospital.id,
            },
            'access_denied',
            'patient_portal_login',
            'denied',
            `Denied Patient Portal sign-in for unregistered/ineligible number ${maskedMobile}`
          );
        }
        res.status(403).json({
          ok: false,
          code: 'PATIENT_NOT_REGISTERED',
          message: 'Patient not registered with this hospital. Please contact hospital reception.',
        });
        return;
      }

      const normalizeUhid = (v: string) => v.replace(/\s+/g, '').toUpperCase();
      const normalizeDob = (v: string) => {
        const trimmed = v.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
        return '';
      };

      const safeEqual = (a: string, b: string) => {
        if (!a || !b) return false;
        const ba = Buffer.from(a, 'utf8');
        const bb = Buffer.from(b, 'utf8');
        if (ba.length !== bb.length) return false;
        return crypto.timingSafeEqual(ba, bb);
      };

      const uhidNorm = rawUhid ? normalizeUhid(rawUhid) : '';
      const dobNorm = rawDob ? normalizeDob(rawDob) : '';
      if (rawDob && !dobNorm && !uhidNorm) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_DOB',
          message: 'Please enter a valid Date of Birth (YYYY-MM-DD).',
        });
        return;
      }

      const verifiedMatches = matches.filter((p) => {
        if (uhidNorm && safeEqual(normalizeUhid(String(p.uhid || '')), uhidNorm)) return true;
        if (!uhidNorm && dobNorm && safeEqual(normalizeDob(String(p.dob || '')), dobNorm)) return true;
        return false;
      });

      if (verifiedMatches.length === 0) {
        appendServerAudit(
          {
            userId: 'patient-portal-login',
            userName: 'Patient Portal Sign-In',
            actorRole: 'Public',
            tenantId: hospital.tenantId,
            hospitalId: hospital.id,
          },
          'access_denied',
          'patient_portal_login',
          'verification_failed',
          `Rejected Patient Portal sign-in verification mismatch for ${maskedMobile}`
        );
        res.status(401).json({
          ok: false,
          code: 'VERIFICATION_FAILED',
          message: 'Verification details did not match a registered patient record. Please check your UHID or Date of Birth, or contact hospital reception.',
        });
        return;
      }

      if (verifiedMatches.length > 1) {
        res.status(409).json({
          ok: false,
          code: 'UHID_REQUIRED',
          message: 'Multiple family profiles share this mobile number and date of birth. Please enter your specific hospital UHID to sign in.',
        });
        return;
      }

      const matchedPatient = verifiedMatches[0];
      const built = buildPatientPortalSessionPayload(matchedPatient, 'patient_portal');
      if (!built) {
        res.status(503).json({
          ok: false,
          code: 'PORTAL_ROLE_MISSING',
          message: 'Patient Portal is not configured for this hospital yet. Please contact hospital reception.',
        });
        return;
      }

      appendServerAudit(
        {
          userId: matchedPatient.id,
          userName: matchedPatient.fullName,
          actorRole: 'Patient',
          tenantId: matchedPatient.tenantId,
          hospitalId: matchedPatient.hospitalId,
          branchId: matchedPatient.branchId,
        },
        'login',
        'patient_portal_login',
        matchedPatient.id,
        `Verified non-OTP Patient Portal sign-in for ${matchedPatient.uhid} (${maskedMobile})`
      );

      res.json({
        ok: true,
        accessToken: built.token,
        expiresAt: built.exp,
        message: 'Welcome to your Patient & Family Health Portal.',
        session: built.session,
      });
    });

    const handlePatientSendOrResendOtp = async (req: Request, res: Response, isResend: boolean) => {
      const secret = getOtpHashSecret();
      const ipKey = getClientIpKey(req);
      const norm = normalizeIndianMobile(req.body?.mobile);

      if (!norm.valid) {
        safeOtpLog('warn', 'otp_validation_failed', { reason: 'invalid_indian_mobile' });
        res.status(400).json({
          code: 'INVALID_MOBILE',
          message: WHATSAPP_OTP_MESSAGES.invalidMobile,
        });
        return;
      }

      const matchedPatients = findEligiblePatientsByMobile(norm.mobile10);
      const primaryHospitalId = matchedPatients[0]?.hospitalId || '';
      const hospWa = primaryHospitalId ? serverIntegrations[primaryHospitalId]?.whatsapp : undefined;
      const cfg = loadWhatsAppOtpConfig(hospWa);
      const waProvider = createWhatsAppOtpProvider(cfg, hospWa);

      if (!waProvider || !waProvider.isConfigured()) {
        safeOtpLog('error', 'otp_provider_unconfigured', { provider: cfg.providerName });
        res.status(503).json({
          code: 'WHATSAPP_UNAVAILABLE',
          message: WHATSAPP_OTP_MESSAGES.unavailable,
        });
        return;
      }

      const nowMs = Date.now();
      pruneOtpState(serverOtpState, nowMs);

      const mobileKey = hashIdentifier(`mob:${norm.mobileE164}`, secret);
      const mobileLast4 = norm.mobile10.slice(-4);

      // Check lockout / cooldown first
      const existingBucket = serverOtpState.mobileLimits[mobileKey];
      if (existingBucket?.lockedUntil && existingBucket.lockedUntil > nowMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((existingBucket.lockedUntil - nowMs) / 1000));
        safeOtpLog('warn', 'otp_rate_limited', { mobileLast4, reason: 'locked' });
        res.status(429).json({
          code: 'TOO_MANY_ATTEMPTS',
          message: WHATSAPP_OTP_MESSAGES.tooManyAttempts,
          retryAfterSeconds,
        });
        return;
      }

      // Enforce per-mobile resend cooldown against latest challenge
      const latestForMobile = serverOtpState.challenges.find(
        (c) => c.mobileHash === mobileKey && c.status !== 'provider_failed'
      );
      if (latestForMobile) {
        const elapsedSec = Math.floor((nowMs - (Date.parse(latestForMobile.lastSentAt) || 0)) / 1000);
        if (elapsedSec < cfg.resendCooldownSeconds) {
          const retryAfterSeconds = cfg.resendCooldownSeconds - elapsedSec;
          safeOtpLog('warn', 'otp_resend_cooldown', { mobileLast4, reason: 'cooldown_active' });
          res.status(429).json({
            code: 'RESEND_COOLDOWN',
            message: `Please wait ${retryAfterSeconds} seconds before requesting a new OTP.`,
            retryAfterSeconds,
          });
          return;
        }
      }

      // Per-IP and per-mobile sliding-window limits
      const ipCheck = checkAndRecordRateLimit(
        serverOtpState.ipLimits,
        ipKey,
        cfg.perIpWindowSeconds,
        cfg.perIpWindowMax,
        nowMs
      );
      if (!ipCheck.allowed) {
        persistOtpState();
        safeOtpLog('warn', 'otp_rate_limited', { reason: 'ip_limit' });
        res.status(429).json({
          code: 'RATE_LIMITED',
          message: WHATSAPP_OTP_MESSAGES.tooManyAttempts,
          retryAfterSeconds: ipCheck.retryAfterSeconds,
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
        safeOtpLog('warn', 'otp_rate_limited', { mobileLast4, reason: 'mobile_limit' });
        res.status(429).json({
          code: 'RATE_LIMITED',
          message: WHATSAPP_OTP_MESSAGES.tooManyAttempts,
          retryAfterSeconds: mobCheck.retryAfterSeconds,
        });
        return;
      }

      // Daily WhatsApp OTP safety cap (pumping protection)
      if (serverOtpState.dailyCounter.count >= cfg.dailyLimit) {
        persistOtpState();
        safeOtpLog('error', 'otp_daily_limit_reached', { dailyCount: serverOtpState.dailyCounter.count });
        res.status(429).json({
          code: 'DAILY_LIMIT_EXCEEDED',
          message: WHATSAPP_OTP_MESSAGES.unavailable,
        });
        return;
      }

      // Invalidate any previous pending challenges for this mobile
      for (const ch of serverOtpState.challenges) {
        if (ch.mobileHash === mobileKey && ch.status === 'pending') {
          ch.status = 'invalidated';
        }
      }

      const challengeId = `potp-${crypto.randomUUID()}`;
      const ts = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + cfg.expirySeconds * 1000).toISOString();

      // Anti-enumeration: never send WhatsApp message to unregistered numbers and never reveal registration status
      if (matchedPatients.length === 0) {
        const decoyChallenge: OtpChallengeRecord = {
          id: challengeId,
          mobileHash: mobileKey,
          mobileLast4,
          mobileE164: norm.mobileE164,
          provider: 'none',
          providerMode: 'server_generated',
          deliveryStatus: 'pending_provider',
          tenantId: '',
          hospitalId: '',
          patientIds: [],
          isDecoy: true,
          status: 'pending',
          attempts: 0,
          maxAttempts: cfg.maxAttempts,
          resendCount: isResend ? (latestForMobile?.resendCount ?? 0) + 1 : 0,
          createdAt: ts,
          lastSentAt: ts,
          expiresAt,
        };
        serverOtpState.challenges.unshift(decoyChallenge);
        persistOtpState();
        safeOtpLog('info', 'otp_request_received', {
          challengeId,
          mobileLast4,
          isDecoy: true,
          matchedCount: 0,
          provider: waProvider.name,
        });
        res.json({
          ok: true,
          challengeId,
          channel: 'whatsapp',
          message: WHATSAPP_OTP_MESSAGES.sent,
          expiresInSeconds: cfg.expirySeconds,
          resendCooldownSeconds: cfg.resendCooldownSeconds,
          deliveryStatus: 'accepted_by_provider',
        });
        return;
      }

      const otpCode = generateSecureOtp();
      const otpHash = hashOtpValue(challengeId, norm.mobileE164, otpCode, secret);
      const sendResult = await waProvider.sendOtp({
        mobileE164: norm.mobileE164,
        mobileDigits: norm.mobileE164.replace(/\D/g, ''),
        otpCode,
        expirySeconds: cfg.expirySeconds,
      });

      const primary = matchedPatients[0];
      const mappedStatus = mapWhatsAppDeliveryToOtpStatus(sendResult.deliveryStatus) ?? 'pending_provider';
      const record: OtpChallengeRecord = {
        id: challengeId,
        mobileHash: mobileKey,
        mobileLast4,
        mobileE164: norm.mobileE164,
        otpHash,
        provider: waProvider.name === 'mock' ? 'mock' : 'none',
        providerMode: 'server_generated',
        providerRequestId: sendResult.providerRequestId,
        deliveryStatus: sendResult.accepted ? mappedStatus : 'failed',
        tenantId: primary.tenantId,
        hospitalId: primary.hospitalId,
        patientIds: matchedPatients.map((p) => p.id),
        isDecoy: false,
        status: sendResult.accepted ? 'pending' : 'provider_failed',
        attempts: 0,
        maxAttempts: cfg.maxAttempts,
        resendCount: isResend ? (latestForMobile?.resendCount ?? 0) + 1 : 0,
        createdAt: ts,
        lastSentAt: ts,
        expiresAt,
      };
      serverOtpState.challenges.unshift(record);

      if (!sendResult.accepted) {
        persistOtpState();
        safeOtpLog('error', sendResult.errorCode === 'PROVIDER_TIMEOUT' ? 'otp_provider_timeout' : 'otp_provider_rejected', {
          challengeId,
          mobileLast4,
          provider: waProvider.name,
          errorCode: sendResult.errorCode,
          deliveryStatus: sendResult.deliveryStatus,
        });
        res.status(503).json({
          code: 'WHATSAPP_DELIVERY_FAILED',
          message: WHATSAPP_OTP_MESSAGES.unavailable,
        });
        return;
      }

      serverOtpState.dailyCounter.count += 1;
      persistOtpState();
      safeOtpLog('info', 'otp_provider_accepted', {
        challengeId,
        mobileLast4,
        provider: waProvider.name,
        tenantId: primary.tenantId,
        hospitalId: primary.hospitalId,
        matchedCount: matchedPatients.length,
        expirySeconds: cfg.expirySeconds,
        deliveryStatus: sendResult.deliveryStatus,
      });

      // NEVER return the OTP code, patient name, or UHID before verification
      res.json({
        ok: true,
        challengeId,
        channel: 'whatsapp',
        message: WHATSAPP_OTP_MESSAGES.sent,
        expiresInSeconds: cfg.expirySeconds,
        resendCooldownSeconds: cfg.resendCooldownSeconds,
        deliveryStatus: sendResult.deliveryStatus,
      });
    };

    app.post('/api/v1/auth/patient/send-otp', async (req, res) => {
      await handlePatientSendOrResendOtp(req, res, false);
    });

    app.post('/api/v1/auth/patient/resend-otp', async (req, res) => {
      await handlePatientSendOrResendOtp(req, res, true);
    });

    app.post('/api/v1/auth/patient/verify-otp', async (req, res) => {
      const secret = getOtpHashSecret();
      const nowMs = Date.now();
      pruneOtpState(serverOtpState, nowMs);

      // Step B (for shared/duplicate mobile numbers): finalize patient selection with signed selectionToken
      const selectionToken = typeof req.body?.selectionToken === 'string' ? req.body.selectionToken.trim() : '';
      const selectedPatientId = typeof req.body?.patientId === 'string' ? req.body.patientId.trim() : '';
      if (selectionToken && selectedPatientId) {
        const selClaims = verifyToken(selectionToken);
        if (
          !selClaims ||
          selClaims.kind !== 'patient_select' ||
          typeof selClaims.jti !== 'string' ||
          !Array.isArray(selClaims.allowedPatientIds)
        ) {
          res.status(401).json({
            code: 'INVALID_SELECTION_TOKEN',
            message: 'Your verification session has expired. Please request a new OTP.',
          });
          return;
        }
        const allowedIds = selClaims.allowedPatientIds.map((x) => String(x));
        if (!allowedIds.includes(selectedPatientId)) {
          res.status(403).json({
            code: 'FORBIDDEN',
            message: 'You are not authorized to open this patient profile.',
          });
          return;
        }
        const patient = (serverDb.patients || []).find(
          (p) => p.id === selectedPatientId && p.deletedAt === null && !p.mergedIntoPatientId
        );
        if (!patient) {
          res.status(404).json({ code: 'PATIENT_NOT_FOUND', message: 'Patient profile not found.' });
          return;
        }
        const built = buildPatientPortalSessionPayload(patient);
        if (!built) {
          res.status(403).json({
            code: 'ROLE_MISSING',
            message: 'Patient Portal is not configured for this hospital.',
          });
          return;
        }
        revokedTokenJtis.add(selClaims.jti);
        appendServerAudit(
          {
            userId: built.session.userId,
            userName: patient.fullName,
            actorRole: 'Patient Portal',
            tenantId: patient.tenantId,
            hospitalId: patient.hospitalId,
            branchId: patient.branchId,
          },
          'login',
          'patient_portal',
          patient.id,
          'Patient Portal SMS OTP login verified (profile selected)'
        );
        writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
        safeOtpLog('info', 'otp_session_created', {
          tenantId: patient.tenantId,
          hospitalId: patient.hospitalId,
        });
        res.json({
          ok: true,
          message: 'Verification successful. Opening your Patient Portal.',
          accessToken: built.token,
          expiresAt: new Date(built.exp * 1000).toISOString(),
          session: built.session,
        });
        return;
      }

      // Step A: verify 6-digit OTP against server challenge
      const norm = normalizeIndianMobile(req.body?.mobile);
      const otpCode = String(req.body?.otp || req.body?.otpCode || '').trim();
      const challengeId = typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';

      if (!norm.valid) {
        res.status(400).json({
          code: 'INVALID_MOBILE',
          message: 'Please enter a valid 10-digit Indian mobile number.',
        });
        return;
      }
      if (!/^\d{6}$/.test(otpCode)) {
        res.status(400).json({
          code: 'INVALID_OTP_FORMAT',
          message: WHATSAPP_OTP_MESSAGES.incorrect,
        });
        return;
      }

      const cfg = loadOtpConfig();
      const mobileKey = hashIdentifier(`mob:${norm.mobileE164}`, secret);
      const mobileLast4 = norm.mobile10.slice(-4);
      const bucket = serverOtpState.mobileLimits[mobileKey];
      if (bucket?.lockedUntil && bucket.lockedUntil > nowMs) {
        safeOtpLog('warn', 'otp_rate_limited', { mobileLast4, reason: 'locked_verify' });
        res.status(429).json({
          code: 'TOO_MANY_ATTEMPTS',
          message: 'Too many attempts. Please try again later.',
        });
        return;
      }

      const challenge = serverOtpState.challenges.find((c) => {
        if (challengeId && c.id !== challengeId) return false;
        return c.mobileHash === mobileKey && c.status !== 'invalidated' && c.status !== 'provider_failed';
      });

      if (!challenge) {
        safeOtpLog('warn', 'otp_verify_failed', { mobileLast4, reason: 'no_challenge' });
        res.status(400).json({
          code: 'OTP_EXPIRED',
          message: 'Your OTP has expired. Please request a new OTP.',
        });
        return;
      }

      if (challenge.status === 'consumed' || challenge.status === 'consuming') {
        safeOtpLog('warn', 'otp_verify_failed', { challengeId: challenge.id, mobileLast4, reason: 'already_consumed' });
        res.status(400).json({
          code: 'OTP_ALREADY_USED',
          message: 'Your OTP has expired. Please request a new OTP.',
        });
        return;
      }

      if (challenge.status === 'locked' || challenge.attempts >= challenge.maxAttempts) {
        challenge.status = 'locked';
        serverOtpState.mobileLimits[mobileKey] = {
          timestamps: bucket?.timestamps || [],
          lockedUntil: nowMs + cfg.lockoutSeconds * 1000,
        };
        persistOtpState();
        safeOtpLog('warn', 'otp_rate_limited', { challengeId: challenge.id, mobileLast4, reason: 'max_attempts' });
        res.status(429).json({
          code: 'TOO_MANY_ATTEMPTS',
          message: 'Too many attempts. Please try again later.',
        });
        return;
      }

      if ((Date.parse(challenge.expiresAt) || 0) < nowMs) {
        challenge.status = 'expired';
        persistOtpState();
        safeOtpLog('info', 'otp_expired', { challengeId: challenge.id, mobileLast4 });
        res.status(400).json({
          code: 'OTP_EXPIRED',
          message: 'Your OTP has expired. Please request a new OTP.',
        });
        return;
      }

      // Atomic consumption guard prevents concurrent verification race conditions
      challenge.status = 'consuming';

      let verified = false;
      let providerExpired = false;
      if (challenge.isDecoy) {
        verified = false;
      } else if (challenge.providerMode === 'provider_managed') {
        const provider = createSmsProvider(cfg);
        if (!provider?.verifyOtp) {
          challenge.status = 'pending';
          persistOtpState();
          res.status(503).json({
            code: 'SMS_UNAVAILABLE',
            message: WHATSAPP_OTP_MESSAGES.unavailable,
          });
          return;
        }
        const check = await provider.verifyOtp({ mobileE164: norm.mobileE164, otpCode });
        verified = check.verified;
        providerExpired = check.reason === 'expired';
      } else {
        const candidateHash = hashOtpValue(challenge.id, norm.mobileE164, otpCode, secret);
        verified = Boolean(challenge.otpHash && timingSafeEqualHex(candidateHash, challenge.otpHash));
      }

      if (!verified) {
        if (providerExpired) {
          challenge.status = 'expired';
          persistOtpState();
          res.status(400).json({
            code: 'OTP_EXPIRED',
            message: 'Your OTP has expired. Please request a new OTP.',
          });
          return;
        }
        challenge.attempts += 1;
        if (challenge.attempts >= challenge.maxAttempts) {
          challenge.status = 'locked';
          serverOtpState.mobileLimits[mobileKey] = {
            timestamps: bucket?.timestamps || [],
            lockedUntil: nowMs + cfg.lockoutSeconds * 1000,
          };
          persistOtpState();
          safeOtpLog('warn', 'otp_verify_failed', { challengeId: challenge.id, mobileLast4, attempts: challenge.attempts, reason: 'locked' });
          res.status(429).json({
            code: 'TOO_MANY_ATTEMPTS',
            message: 'Too many attempts. Please try again later.',
          });
          return;
        }
        challenge.status = 'pending';
        persistOtpState();
        safeOtpLog('warn', 'otp_verify_failed', { challengeId: challenge.id, mobileLast4, attempts: challenge.attempts, reason: 'incorrect' });
        res.status(401).json({
          code: 'INVALID_OTP',
          message: WHATSAPP_OTP_MESSAGES.incorrect,
        });
        return;
      }

      // OTP verified — consume immediately (one-time use) and clear lockout history
      challenge.status = 'consumed';
      challenge.consumedAt = new Date(nowMs).toISOString();
      challenge.otpHash = undefined;
      if (serverOtpState.mobileLimits[mobileKey]) {
        delete serverOtpState.mobileLimits[mobileKey].lockedUntil;
      }
      persistOtpState();

      const matchedPatients = challenge.patientIds
        .map((id) =>
          (serverDb.patients || []).find(
            (p) => p.id === id && p.deletedAt === null && !p.mergedIntoPatientId
          )
        )
        .filter((p): p is NonNullable<typeof p> => Boolean(p));

      if (matchedPatients.length === 0) {
        res.status(401).json({
          code: 'INVALID_OTP',
          message: WHATSAPP_OTP_MESSAGES.incorrect,
        });
        return;
      }

      safeOtpLog('info', 'otp_verified', {
        challengeId: challenge.id,
        mobileLast4,
        matchedCount: matchedPatients.length,
        provider: challenge.provider,
      });

      // Safe multi-patient selection when multiple records share the same mobile number
      if (matchedPatients.length > 1) {
        const { token: selToken, exp: selExp } = signToken({
          kind: 'patient_select',
          sub: challenge.id,
          mobileE164: norm.mobileE164,
          allowedPatientIds: matchedPatients.map((p) => p.id),
          exp: Math.floor(Date.now() / 1000) + 300,
        });
        const profiles = matchedPatients.map((p) => {
          const hosp = (serverDb.hospitals || []).find((h) => h.id === p.hospitalId);
          return {
            patientId: p.id,
            fullName: p.fullName,
            uhid: p.uhid,
            ageYears: p.ageYears,
            relationLabel: p.ageYears < 18 ? 'Minor / Dependent' : 'Patient',
            hospitalName: hosp?.name ?? 'Hospital',
          };
        });
        res.json({
          ok: true,
          requiresSelection: true,
          selectionToken: selToken,
          expiresAt: new Date(selExp * 1000).toISOString(),
          message: 'Verification successful. Please select the patient profile to open.',
          profiles,
        });
        return;
      }

      const patient = matchedPatients[0];
      const built = buildPatientPortalSessionPayload(patient);
      if (!built) {
        res.status(403).json({
          code: 'ROLE_MISSING',
          message: 'Patient Portal is not configured for this hospital.',
        });
        return;
      }

      appendServerAudit(
        {
          userId: built.session.userId,
          userName: patient.fullName,
          actorRole: 'Patient Portal',
          tenantId: patient.tenantId,
          hospitalId: patient.hospitalId,
          branchId: patient.branchId,
        },
        'login',
        'patient_portal',
        patient.id,
        'Patient Portal SMS OTP login verified'
      );
      writeFileAtomic(DB_FILE, JSON.stringify(serverDb));
      safeOtpLog('info', 'otp_session_created', {
        challengeId: challenge.id,
        tenantId: patient.tenantId,
        hospitalId: patient.hospitalId,
      });

      res.json({
        ok: true,
        message: 'Verification successful. Opening your Patient Portal.',
        accessToken: built.token,
        expiresAt: new Date(built.exp * 1000).toISOString(),
        session: built.session,
      });
    });

    app.get('/api/v1/auth/patient/session', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Patient Portal session required.' });
        return;
      }
      const patient = (serverDb.patients || []).find(
        (p) =>
          p.id === claims.patientId &&
          p.tenantId === claims.tenantId &&
          p.deletedAt === null &&
          !p.mergedIntoPatientId
      );
      if (!patient) {
        res.status(401).json({ code: 'SESSION_INVALID', message: 'Patient profile no longer active.' });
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
        expiresAt: claims.exp ? new Date(claims.exp * 1000).toISOString() : null,
      });
    });

    app.post('/api/v1/auth/patient/logout', (req, res) => {
      const auth = String(req.headers.authorization || '');
      if (auth.startsWith('Bearer ')) {
        const claims = verifyToken(auth.slice(7).trim());
        if (claims && typeof claims.jti === 'string') {
          revokedTokenJtis.add(claims.jti);
        }
      }
      res.json({ ok: true });
    });

    app.post('/api/v1/webhooks/sms/delivery', (req, res) => {
      const cfg = loadOtpConfig();
      const rawBody = (req as Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body || {});
      const sigHeader = String(
        req.headers['x-sms-signature'] || req.headers['x-webhook-signature'] || ''
      ).trim();
      if (!cfg.webhookSecret || !verifyWebhookSignature(rawBody, sigHeader, cfg.webhookSecret)) {
        safeOtpLog('warn', 'otp_delivery_webhook_rejected', { reason: 'invalid_signature' });
        res.status(401).json({ code: 'INVALID_SIGNATURE', message: 'Invalid webhook signature.' });
        return;
      }
      const reqId = String(req.body?.request_id || req.body?.requestId || req.body?.sid || '').trim();
      const rawStatus = String(req.body?.status || req.body?.deliveryStatus || '').trim().toLowerCase();
      if (!reqId) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Provider request ID required.' });
        return;
      }
      const record = serverOtpState.challenges.find((c) => c.providerRequestId === reqId);
      if (record) {
        if (rawStatus === 'delivered' || rawStatus === 'delivrd') {
          record.deliveryStatus = 'delivered';
        } else if (rawStatus === 'failed' || rawStatus === 'undelivered' || rawStatus === 'rejected') {
          record.deliveryStatus = 'failed';
        }
        record.deliveryUpdatedAt = new Date().toISOString();
        persistOtpState();
        safeOtpLog('info', 'otp_delivery_callback_received', {
          challengeId: record.id,
          deliveryStatus: record.deliveryStatus,
          provider: record.provider,
        });
      }
      res.json({ ok: true });
    });

    app.get('/api/v1/state/snapshot', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const backup = getBackupStatusSummary();
      if (claims.isPatientPortal) {
        res.json({
          revision: serverMeta.revision,
          updatedAt: serverMeta.updatedAt,
          backend: 'express-transactional-store',
          lastBackupAt: null,
          backupCount: 0,
          lastBackupChecksum: null,
          db: filterDbForPatientSession(serverDb, claims),
        });
        return;
      }
      const allowed = getAllowedTenantsForClaims(claims);
      res.json({
        revision: serverMeta.revision,
        updatedAt: serverMeta.updatedAt,
        backend: 'express-transactional-store',
        lastBackupAt: backup.lastBackupAt,
        backupCount: backup.backupCount,
        lastBackupChecksum: backup.lastBackupChecksum,
        db: filterDbForAllowedTenants(serverDb, allowed),
      });
    });

    app.post('/api/v1/state/sync', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({
          code: 'FORBIDDEN',
          message: 'Patient Portal sessions cannot sync full hospital datasets.',
        });
        return;
      }
      const allowed = getAllowedTenantsForClaims(claims);

      const mutationId = String(req.body?.clientMutationId || '').trim();
      const sourceClientId = String(req.body?.clientId || req.headers['x-client-id'] || '').trim();
      const incoming = req.body?.db as HmsDatabase | undefined;
      const incomingTombstones = req.body?.tombstones as Record<string, Record<string, string>> | undefined;

      if (!incoming || incoming.schemaVersion !== 11 || !Array.isArray(incoming.tenants)) {
        res.status(400).json({ code: 'INVALID_PAYLOAD', message: 'Expected valid HmsDatabase v11 payload.' });
        return;
      }

      if (mutationId && serverMeta.processedMutations.includes(mutationId)) {
        const backup = getBackupStatusSummary();
        res.json({
          revision: serverMeta.revision,
          updatedAt: serverMeta.updatedAt,
          deduplicated: true,
          conflictsResolved: 0,
          lastBackupAt: backup.lastBackupAt,
          backupCount: backup.backupCount,
          lastBackupChecksum: backup.lastBackupChecksum,
          db: filterDbForAllowedTenants(serverDb, allowed),
        });
        return;
      }

      // Build branch -> tenant lookup across both existing and incoming records
      const branchToTenant = new Map<string, string>();
      for (const br of [...(serverDb.branches || []), ...(incoming.branches || [])]) {
        if (br?.id && br?.tenantId) branchToTenant.set(br.id, br.tenantId);
      }

      // Only accept tombstones for records actually owned by caller's allowed tenant(s)
      const scopedTombstones: Record<string, Record<string, string>> = {};
      if (incomingTombstones && typeof incomingTombstones === 'object') {
        for (const [col, idMap] of Object.entries(incomingTombstones)) {
          if (!idMap || typeof idMap !== 'object') continue;
          const currentCol = Array.isArray((serverDb as unknown as Record<string, unknown>)[col])
            ? ((serverDb as unknown as Record<string, unknown>)[col] as Record<string, unknown>[])
            : [];
          for (const [id, deletedAt] of Object.entries(idMap)) {
            if (typeof id !== 'string' || typeof deletedAt !== 'string') continue;
            const existingRow = currentCol.find((r) => r?.id === id);
            if (!existingRow || recordBelongsToAllowedTenants(col, existingRow, allowed, branchToTenant)) {
              if (!scopedTombstones[col]) scopedTombstones[col] = {};
              scopedTombstones[col][id] = deletedAt;
            }
          }
        }
      }
      mergeTombstones(scopedTombstones);

      // Record-level merge with LWW conflict resolution + tenant isolation
      const existingUsersById = new Map((serverDb.users || []).map((u) => [u.id, u]));
      const nextDb: Record<string, unknown> = {
        ...serverDb,
        schemaVersion: 11,
        auditSequence: Math.max(serverDb.auditSequence || 0, incoming.auditSequence || 0),
      };

      let totalMerged = 0;
      let totalConflictsResolved = 0;
      let credsOrUsersChanged = false;
      const affectedTenants = new Set<string>();

      for (const [key, value] of Object.entries(incoming)) {
        if (!Array.isArray(value)) continue;
        const currentArr = Array.isArray((serverDb as unknown as Record<string, unknown>)[key])
          ? ((serverDb as unknown as Record<string, unknown>)[key] as ({ id?: string; version?: number; updatedAt?: string; deletedAt?: string | null; tenantId?: string; branchId?: string })[])
          : [];
        const incomingArr =
          key === 'users'
            ? (value as HmsDatabase['users']).map((u) => {
                const prev = u?.id ? existingUsersById.get(u.id) : undefined;
                // Protect founder and block client-driven privilege escalation to super_admin
                const safeSuper = u.id === FOUNDER_USER_ID && u.email.trim().toLowerCase() === getFounderEmail()
                  ? true
                  : false;
                const sanitizedIncoming = {
                  ...u,
                  isSuperAdmin: safeSuper,
                };
                if (u.id === FOUNDER_USER_ID && prev) {
                  return prev;
                }
                if (u.passwordDemo === '__SERVER_MANAGED__' && prev && prev.passwordDemo !== '__SERVER_MANAGED__') {
                  return { ...sanitizedIncoming, passwordDemo: prev.passwordDemo };
                }
                if (!prev || prev.passwordDemo !== u.passwordDemo || prev.email !== u.email) {
                  credsOrUsersChanged = true;
                }
                return sanitizedIncoming;
              })
            : (value as ({ id?: string; version?: number; updatedAt?: string; deletedAt?: string | null; tenantId?: string; branchId?: string })[]);

        const { merged, importedCount, conflictsResolved } = mergeArrayById(
          currentArr,
          incomingArr,
          serverMeta.tombstones?.[key],
          (row) => {
            const ok = recordBelongsToAllowedTenants(key, row as unknown as Record<string, unknown>, allowed, branchToTenant);
            if (ok) {
              const tid =
                key === 'tenants'
                  ? (row.id || '')
                  : row.tenantId || (row.branchId ? branchToTenant.get(row.branchId) || '' : '');
              if (tid) affectedTenants.add(tid);
            }
            return ok;
          }
        );

        nextDb[key] = merged;
        totalMerged += importedCount;
        totalConflictsResolved += conflictsResolved;
      }

      // Also honor tombstones on collections that may have been omitted in incoming
      for (const [col, idMap] of Object.entries(serverMeta.tombstones || {})) {
        const arr = nextDb[col];
        if (Array.isArray(arr) && idMap) {
          const before = arr.length;
          nextDb[col] = arr.filter((r) => !(r && typeof (r as { id?: string }).id === 'string' && idMap[(r as { id: string }).id]));
          if ((nextDb[col] as unknown[]).length !== before) {
            totalMerged += before - (nextDb[col] as unknown[]).length;
          }
        }
      }

      serverDb = nextDb as unknown as HmsDatabase;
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
        db: filterDbForAllowedTenants(serverDb, allowed),
      });
    });

    app.get('/api/v1/backups/status', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const summary = getBackupStatusSummary();
      if (!claims.isSuperAdmin) {
        // Hide raw platform snapshot filenames from tenant-level users
        res.json({
          ...summary,
          lastBackupFile: null,
          recentBackups: [],
        });
        return;
      }
      res.json(summary);
    });

    app.post('/api/v1/backups/run', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin, Owner, or Super Admin can run backups.' });
        return;
      }
      const created = createBackupSnapshot('manual', true);
      res.json({
        ok: true,
        backup: created,
        status: getBackupStatusSummary(),
      });
    });

    app.post('/api/v1/backups/verify', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin, Owner, or Super Admin can verify backups.' });
        return;
      }
      const summary = getBackupStatusSummary();
      if (!summary.lastBackupFile) {
        res.status(404).json({ ok: false, message: 'No backup file found yet.' });
        return;
      }
      const target = path.resolve(BACKUP_DIR, path.basename(summary.lastBackupFile));
      if (!target.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(target)) {
        res.status(404).json({ ok: false, message: 'Latest backup file is missing from disk.' });
        return;
      }
      const raw = fs.readFileSync(target, 'utf8');
      const actualChecksum = sha256Hex(raw);
      const parsed = JSON.parse(raw) as { meta?: { revision?: number }; db?: HmsDatabase };
      const valid = Boolean(parsed?.db?.schemaVersion === 11 && Array.isArray(parsed.db.tenants));
      const checksumMatch = !summary.lastBackupChecksum || actualChecksum === summary.lastBackupChecksum;
      res.json({
        ok: valid && checksumMatch,
        file: claims.isSuperAdmin ? summary.lastBackupFile : 'tenant-scoped-snapshot',
        checksumMatch,
        checksum: actualChecksum,
        bytes: Buffer.byteLength(raw, 'utf8'),
        verifiedAt: new Date().toISOString(),
      });
    });

    app.get('/api/v1/backups/download', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin, Owner, or Super Admin can download backups.' });
        return;
      }
      const allowed = getAllowedTenantsForClaims(claims);
      const scopedDb = filterDbForAllowedTenants(serverDb, allowed);
      const exportPayload = JSON.stringify({
        meta: {
          exportedAt: new Date().toISOString(),
          revision: serverMeta.revision,
          scope: allowed === null ? 'platform_full' : [...allowed],
        },
        db: scopedDb,
      }, null, 2);
      const filename = `taqvion-hms-cloud-backup-rev${serverMeta.revision}-${new Date().toISOString().slice(0, 10)}.json`;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(exportPayload);
    });

    app.post('/api/v1/migration/import', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin, Owner, or Super Admin can migrate data.' });
        return;
      }
      const allowed = getAllowedTenantsForClaims(claims);

      const incoming = req.body?.db as HmsDatabase | undefined;
      const sourceClientId = String(req.body?.clientId || '').trim();
      if (!incoming || incoming.schemaVersion !== 11 || !Array.isArray(incoming.tenants)) {
        res.status(400).json({
          code: 'INVALID_BACKUP',
          message: 'Backup payload must be a valid TAQVION HMS schemaVersion 11 object.',
        });
        return;
      }

      const analysis = analyzeDb(incoming);
      if (analysis.duplicateEmails.length > 0) {
        res.status(409).json({
          code: 'DUPLICATE_EMAILS',
          message: `Duplicate normalized emails found: ${analysis.duplicateEmails.join(', ')}`,
          analysis,
        });
        return;
      }

      // Create verified timestamped pre-migration backup snapshot (never lose existing server data)
      const preBackup = createBackupSnapshot('pre-migration', true);

      const branchToTenant = new Map<string, string>();
      for (const br of [...(serverDb.branches || []), ...(incoming.branches || [])]) {
        if (br?.id && br?.tenantId) branchToTenant.set(br.id, br.tenantId);
      }

      const importedCounts: Record<string, number> = {};
      const nextDb: Record<string, unknown> = {
        ...serverDb,
        schemaVersion: 11,
        auditSequence: Math.max(serverDb.auditSequence || 0, incoming.auditSequence || 0),
      };

      const existingUsersById = new Map((serverDb.users || []).map((u) => [u.id, u]));

      for (const [key, value] of Object.entries(incoming)) {
        if (!Array.isArray(value)) continue;
        const currentArr = Array.isArray((serverDb as unknown as Record<string, unknown>)[key])
          ? ((serverDb as unknown as Record<string, unknown>)[key] as ({ id?: string; version?: number; updatedAt?: string; deletedAt?: string | null })[])
          : [];
        const incomingArr =
          key === 'users'
            ? (value as HmsDatabase['users']).map((u) => {
                const prev = u?.id ? existingUsersById.get(u.id) : undefined;
                if (u.id === FOUNDER_USER_ID && prev) {
                  return prev;
                }
                const sanitized = {
                  ...u,
                  isSuperAdmin: u.id === FOUNDER_USER_ID && u.email.trim().toLowerCase() === getFounderEmail(),
                };
                if (u.passwordDemo === '__SERVER_MANAGED__' && prev && prev.passwordDemo !== '__SERVER_MANAGED__') {
                  return { ...sanitized, passwordDemo: prev.passwordDemo };
                }
                return sanitized;
              })
            : (value as ({ id?: string; version?: number; updatedAt?: string; deletedAt?: string | null })[]);
        const { merged, importedCount } = mergeArrayById(
          currentArr,
          incomingArr,
          serverMeta.tombstones?.[key],
          (row) => recordBelongsToAllowedTenants(key, row as unknown as Record<string, unknown>, allowed, branchToTenant)
        );
        nextDb[key] = merged;
        importedCounts[key] = importedCount;
      }

      serverDb = nextDb as unknown as HmsDatabase;
      syncCredsFromUsers(serverDb.users || []);
      persistServerState(sourceClientId, allowed, true);

      const postAnalysis = analyzeDb(filterDbForAllowedTenants(serverDb, allowed));
      res.json({
        status: 'completed',
        backupFile: preBackup?.file,
        revision: serverMeta.revision,
        analysis,
        importedCounts,
        verifiedTotalServerRecords: postAnalysis.totalRecords,
        timestamp: serverMeta.updatedAt,
      });
    });

    // =========================================================================
    // ADVANCED HMS FEATURES: Public Hospitals, Patient Self-Registration,
    // Hospital-Scoped Google Calendar/Meet API, Official WhatsApp Cloud API
    // =========================================================================
    const DEFAULT_WA_TEMPLATES: Record<string, string> = {
      patient_otp: 'taqvion_patient_otp',
      appointment_confirmation: 'hms_appointment_confirmation',
      video_consultation_confirmation: 'hms_video_consult_confirmation',
      appointment_rescheduled: 'hms_appointment_rescheduled',
      appointment_cancelled: 'hms_appointment_cancelled',
      appointment_reminder: 'hms_appointment_reminder',
      doctor_delay: 'hms_doctor_delay',
      doctor_ready: 'hms_doctor_ready',
      join_teleconsultation: 'hms_join_teleconsultation',
      consultation_completed: 'hms_consultation_completed',
      followup_reminder: 'hms_followup_reminder',
      payment_confirmation: 'hms_payment_confirmation',
      prescription_available: 'hms_prescription_available',
      lab_report_available: 'hms_lab_report_available',
      guest_invite: 'hms_guest_teleconsult_invite',
      guest_otp: 'hms_guest_otp_code',
    };

    const canAccessHospital = (claims: AuthClaims, hospitalId: string): { ok: boolean; tenantId?: string } => {
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      if (!hosp) return { ok: false };
      if (claims.isSuperAdmin) return { ok: true, tenantId: hosp.tenantId };
      const allowed = getAllowedTenantsForClaims(claims);
      if (allowed && !allowed.has(hosp.tenantId)) return { ok: false };
      return { ok: true, tenantId: hosp.tenantId };
    };

    const buildPublicIntegrationConfig = (hospitalId: string, tenantId: string) => {
      const rec = serverIntegrations[hospitalId];
      const envWaToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
      const envWaPhoneId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
      const envWaBizId = (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim();
      const envWaVersion = (process.env.WHATSAPP_API_VERSION || 'v21.0').trim();
      const envWaVerify = (process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim();

      const waToken = rec?.whatsapp?.accessToken || envWaToken;
      const waSource = rec?.whatsapp?.accessToken ? 'hospital' : envWaToken ? 'env' : 'none';
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);

      const envGClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
      const envGSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
      const envGRefresh = (process.env.GOOGLE_REFRESH_TOKEN || '').trim();
      const envGCalId = (process.env.GOOGLE_CALENDAR_ID || 'primary').trim();

      const gClientId = rec?.google?.clientId || envGClientId;
      const gSecret = rec?.google?.clientSecret || envGSecret;
      const gRefresh = rec?.google?.refreshToken || envGRefresh;
      const gSource = rec?.google?.refreshToken || rec?.google?.clientId ? 'hospital' : envGRefresh ? 'env' : 'none';
      const gConnected = Boolean(gClientId && gSecret && gRefresh);

      const envModeRaw = (process.env.VIDEO_PROVIDER || '').trim().toLowerCase();
      const allowedModes = ['google_meet_manual', 'google_meet', 'jitsi', 'manual', 'webrtc_ready'] as const;
      const envDefaultMode = (allowedModes as readonly string[]).includes(envModeRaw)
        ? (envModeRaw as (typeof allowedModes)[number])
        : 'jitsi';
      const activeMode = rec?.google?.videoProviderMode || envDefaultMode;
      const jitsiEnabled = rec?.google?.jitsiEnabled !== false;
      const jitsiBaseUrl = normalizeJitsiBaseUrl(rec?.google?.jitsiBaseUrl || (process.env.JITSI_BASE_URL || '').trim() || 'https://meet.jit.si');
      const allowedMeetingDomains = Array.from(
        new Set([
          'meet.google.com',
          'meet.jit.si',
          '8x8.vc',
          'zoom.us',
          'daily.co',
          ...(process.env.ALLOWED_MEETING_DOMAINS || '')
            .split(',')
            .map((h) => h.trim().toLowerCase())
            .filter(Boolean),
        ])
      );
      const videoProviderStatus: 'ready' | 'not_configured' | 'future' =
        activeMode === 'google_meet_manual'
          ? 'ready'
          : activeMode === 'jitsi'
            ? jitsiEnabled
              ? 'ready'
              : 'not_configured'
            : activeMode === 'manual'
              ? 'ready'
              : activeMode === 'google_meet'
                ? gConnected
                  ? 'ready'
                  : 'not_configured'
                : 'future';

      return {
        hospitalId,
        tenantId,
        whatsapp: {
          enabled: rec?.whatsapp ? rec.whatsapp.enabled : Boolean(envWaToken && envWaPhoneId),
          phoneNumberId: rec?.whatsapp?.phoneNumberId || envWaPhoneId || '',
          businessAccountId: rec?.whatsapp?.businessAccountId || envWaBizId || '',
          apiVersion: rec?.whatsapp?.apiVersion || envWaVersion || 'v21.0',
          senderName: rec?.whatsapp?.senderName || hosp?.name || 'Hospital',
          receptionWhatsAppNumber: rec?.whatsapp?.receptionWhatsAppNumber || hosp?.phone || '',
          hasAccessToken: Boolean(waToken),
          tokenLast4: waToken ? waToken.slice(-4) : '',
          webhookVerifyTokenSet: Boolean(rec?.whatsapp?.webhookVerifyToken || envWaVerify),
          hasAppSecret: Boolean(rec?.whatsapp?.appSecret || process.env.WHATSAPP_APP_SECRET),
          otpTemplateName:
            rec?.whatsapp?.otpTemplateName ||
            (process.env.WHATSAPP_OTP_TEMPLATE_NAME || '').trim() ||
            'taqvion_patient_otp',
          templateLanguage: rec?.whatsapp?.templateLanguage || 'en',
          consultLinkExpiryHours: Math.max(1, Math.min(168, rec?.whatsapp?.consultLinkExpiryHours || 24)),
          enableReminders: rec?.whatsapp?.enableReminders !== false,
          enableCancellationAlerts: rec?.whatsapp?.enableCancellationAlerts !== false,
          enableRescheduleAlerts: rec?.whatsapp?.enableRescheduleAlerts !== false,
          allowManualResend: rec?.whatsapp?.allowManualResend !== false,
          whatsappShareEnabled: rec?.whatsapp?.whatsappShareEnabled !== false,
          videoConsultEnabled: rec?.whatsapp?.videoConsultEnabled !== false,
          defaultCountryCode: (rec?.whatsapp?.defaultCountryCode || '+91').trim() || '+91',
          patientJoinBeforeMinutes: Math.max(5, Math.min(180, rec?.whatsapp?.patientJoinBeforeMinutes || 15)),
          doctorJoinBeforeMinutes: Math.max(5, Math.min(180, rec?.whatsapp?.doctorJoinBeforeMinutes || 15)),
          allowReceptionJoin: rec?.whatsapp?.allowReceptionJoin !== false,
          allowRescheduling: rec?.whatsapp?.allowRescheduling !== false,
          enableWaitingRoom: rec?.whatsapp?.enableWaitingRoom !== false,
          customShareTemplates: rec?.whatsapp?.customShareTemplates || {},
          templates: { ...DEFAULT_WA_TEMPLATES, ...(rec?.whatsapp?.templates || {}) },
          source: waSource,
          updatedAt: rec?.whatsapp?.updatedAt,
        },
        google: {
          connected: gConnected,
          accountEmail: rec?.google?.accountEmail || '',
          calendarId: rec?.google?.calendarId || envGCalId || 'primary',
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
          updatedAt: rec?.google?.updatedAt,
        },
      };
    };

    const buildOperationalIntegrationConfig = (hospitalId: string, tenantId: string) => {
      const full = buildPublicIntegrationConfig(hospitalId, tenantId);
      return {
        hospitalId,
        tenantId,
        whatsapp: {
          enabled: full.whatsapp.enabled,
          configured: Boolean(full.whatsapp.enabled && full.whatsapp.hasAccessToken && full.whatsapp.phoneNumberId),
          phoneNumberId: '',
          businessAccountId: '',
          apiVersion: full.whatsapp.apiVersion,
          senderName: full.whatsapp.senderName,
          receptionWhatsAppNumber: full.whatsapp.receptionWhatsAppNumber,
          hasAccessToken: false,
          tokenLast4: '',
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
          updatedAt: full.whatsapp.updatedAt,
        },
        google: {
          connected: full.google.connected,
          accountEmail: '',
          calendarId: 'primary',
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
          updatedAt: full.google.updatedAt,
        },
      };
    };

    const isHospitalStaffClaims = (claims: AuthClaims, hospitalId: string): boolean => {
      if (claims.isSuperAdmin) return true;
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      if (!hosp) return false;
      const mems = (serverDb.memberships || []).filter(
        (m) => m.userId === claims.sub && m.tenantId === hosp.tenantId && m.deletedAt === null && m.isActive && m.status !== 'revoked'
      );
      if (mems.length === 0) return false;
      const roleIds = new Set(mems.flatMap((m) => m.roleIds));
      const roles = (serverDb.roles || []).filter((r) => roleIds.has(r.id) && r.deletedAt === null);
      return roles.some((r) => r.code !== 'patient_portal');
    };

    const authorizeHospitalTelemedicineAction = (
      claims: AuthClaims,
      hospitalId: string,
      requiredPermissions: string[]
    ): { ok: boolean; tenantId?: string; isAdmin: boolean; message?: string } => {
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        return { ok: false, isAdmin: false, message: 'Access denied to this hospital.' };
      }
      if (claims.isSuperAdmin) {
        return { ok: true, tenantId: access.tenantId, isAdmin: true };
      }
      const hospitalBranchIds = new Set(
        (serverDb.branches || [])
          .filter((b) => b.hospitalId === hospitalId && b.tenantId === access.tenantId && b.deletedAt === null)
          .map((b) => b.id)
      );
      const mems = (serverDb.memberships || []).filter(
        (m) => m.userId === claims.sub && m.tenantId === access.tenantId && m.deletedAt === null && m.isActive && m.status !== 'revoked'
      );
      if (mems.length === 0) {
        return { ok: false, isAdmin: false, message: 'No active hospital membership found for this account.' };
      }
      const roleIds = new Set(mems.flatMap((m) => m.roleIds));
      const roles = (serverDb.roles || []).filter((r) => roleIds.has(r.id) && r.deletedAt === null && r.code !== 'patient_portal');
      if (roles.length === 0) {
        return { ok: false, isAdmin: false, message: 'This account does not have staff access for this operation.' };
      }
      const isAdmin =
        isAdminClaims(claims) ||
        roles.some((r) => ['hospital_owner', 'hospital_admin', 'tenant_admin', 'super_admin'].includes(r.code));
      const assignedToHospital =
        isAdmin ||
        mems.some(
          (m) =>
            m.hospitalId === hospitalId ||
            (Array.isArray(m.allowedBranchIds) && m.allowedBranchIds.some((bid) => hospitalBranchIds.has(bid)))
        );
      if (!assignedToHospital) {
        return { ok: false, isAdmin: false, message: 'You are not assigned to this hospital.' };
      }
      if (isAdmin) {
        return { ok: true, tenantId: access.tenantId, isAdmin: true };
      }
      const perms = new Set(roles.flatMap((r) => r.permissions || []));
      if (requiredPermissions.length === 0 || requiredPermissions.some((p) => perms.has(p as never))) {
        return { ok: true, tenantId: access.tenantId, isAdmin: false };
      }
      return {
        ok: false,
        isAdmin: false,
        message: 'Your role does not have permission to perform this telemedicine action.',
      };
    };

    const normalizePhoneE164 = (raw: string, fallbackCountryCode = '91'): string => {
      const trimmed = String(raw || '').trim();
      const digits = trimmed.replace(/\D+/g, '');
      if (!digits) return '';
      if (trimmed.startsWith('+') || trimmed.startsWith('00')) {
        const clean = digits.startsWith('00') ? digits.slice(2) : digits;
        return clean.replace(/^0+/, '');
      }
      const noLeadingZero = digits.replace(/^0+/, '');
      const cc = fallbackCountryCode.replace(/\D+/g, '') || '91';
      if (noLeadingZero.length === 10) {
        return `${cc}${noLeadingZero}`;
      }
      return noLeadingZero;
    };

    const isValidWhatsAppE164 = (digits: string): boolean => {
      return /^[1-9]\d{6,14}$/.test(digits);
    };

    const sha256Hex = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');

    const safeEqualsHex = (a: string, b: string): boolean => {
      const bufA = Buffer.from(a, 'utf8');
      const bufB = Buffer.from(b, 'utf8');
      if (bufA.length !== bufB.length) return false;
      return crypto.timingSafeEqual(bufA, bufB);
    };

    const getOriginForLinks = (req: Request): string => {
      const appUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
      if (appUrl && /^https?:\/\//i.test(appUrl)) return appUrl;
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      if (host && /^[a-z0-9.:-]+$/i.test(host)) {
        return `${proto === 'http' ? 'http' : 'https'}://${host}`;
      }
      return '';
    };

    const findGuestInviteByToken = (
      rawToken: string,
      field: 'tokenHash' | 'trackingTokenHash'
    ): { hospitalId: string; rec: HospitalIntegrationSecretRecord; invite: GuestInviteSecretRecord } | null => {
      if (!rawToken || rawToken.length < 16) return null;
      const targetHash = sha256Hex(rawToken);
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

    const formatPreviewMessage = (templateKey: string, vars: Record<string, string>): string => {
      const hosp = vars.hospitalName || 'Hospital';
      const pat = vars.patientName || 'Guest';
      const doc = vars.doctorName || 'Doctor';
      const when = `${vars.date || ''} ${vars.time || ''}`.trim();
      const aptId = vars.appointmentId ? ` [${vars.appointmentId}]` : '';
      const link = vars.consultJoinUrl
        ? ` Join: ${vars.consultJoinUrl}`
        : vars.meetingUrl
          ? ` Link: ${vars.meetingUrl}`
          : vars.trackingUrl
            ? ` Track: ${vars.trackingUrl}`
            : '';
      switch (templateKey) {
        case 'patient_otp':
          return `Your TAQVION HMS verification code is [6-digit code]. This code expires in 5 minutes. Do not share this code with anyone.`;
        case 'appointment_confirmation':
          return `${hosp}: Confirmed appointment${aptId} for ${pat} with ${doc} on ${when} (${vars.type || 'In-Person'}).${link}`;
        case 'video_consultation_confirmation':
          return `${hosp}: Video consultation confirmed${aptId} for ${pat} with ${doc} on ${when}. Please join 5 minutes before your appointment.${link}`;
        case 'appointment_rescheduled':
          return `${hosp}: Appointment${aptId} rescheduled for ${pat} with ${doc} to ${when}.${link}`;
        case 'appointment_cancelled':
          return `${hosp}: Appointment${aptId} for ${pat} with ${doc} on ${when} has been cancelled.`;
        case 'appointment_reminder':
          return `${hosp}: Reminder for ${pat}'s upcoming appointment with ${doc} on ${when}. Please join 5 minutes early.${link}`;
        case 'doctor_delay':
          return `${hosp}: Update for appointment${aptId} — ${doc} is running slightly delayed. Updated estimate: ${vars.delayMinutes || '15'} minutes.`;
        case 'doctor_ready':
          return `${hosp}: ${doc} is ready for your consultation${aptId}.${link}`;
        case 'join_teleconsultation':
          return `${hosp}: Please join your online consultation with ${doc}.${link}`;
        case 'guest_invite':
          return `${hosp}: Secure consultation invite${aptId} for ${pat} with ${doc} on ${when}. Open link & verify with OTP to enter waiting room.${link}`;
        case 'guest_otp':
          return `${hosp}: Your one-time verification code for consultation access is [6-digit code]. Valid for 10 minutes. Do not share.`;
        case 'consultation_completed':
          return `${hosp}: Your consultation${aptId} with ${doc} is completed. Thank you for visiting ${hosp}.`;
        case 'followup_reminder':
          return `${hosp}: Follow-up reminder${aptId} for ${pat} with ${doc} on ${when}. Book or track securely in your Patient Portal.`;
        case 'payment_confirmation':
          return `${hosp}: Payment received for appointment${aptId}. Receipt is available in your Patient Portal.`;
        case 'prescription_available':
          return `${hosp}: Your digital prescription for consultation${aptId} is now available securely in your Patient Portal.`;
        case 'lab_report_available':
          return `${hosp}: Your released lab report is now available securely in your Patient Portal.`;
        default:
          return `${hosp}: Notification for ${pat} regarding ${doc} (${when}).${link}`;
      }
    };

    const executeWhatsAppCloudSend = async (
      hospitalId: string,
      log: {
        templateKey: string;
        templateName: string;
        recipientName: string;
        recipientPhone: string;
        messagePreview: string;
        variables?: Record<string, string>;
      }
    ): Promise<{ ok: boolean; providerMessageId?: string; error?: string; status: 'sent' | 'failed' }> => {
      const rec = serverIntegrations[hospitalId];
      const enabled = rec?.whatsapp ? rec.whatsapp.enabled : Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
      const token = (rec?.whatsapp?.accessToken || process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
      const phoneNumberId = (rec?.whatsapp?.phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
      const apiVersion = (rec?.whatsapp?.apiVersion || process.env.WHATSAPP_API_VERSION || 'v21.0').trim();

      if (!enabled || !token || !phoneNumberId) {
        return {
          ok: false,
          status: 'failed',
          error: 'WhatsApp Business API is not configured. Please contact Hospital Administration.',
        };
      }

      const toDigits = normalizePhoneE164(log.recipientPhone);
      if (!isValidWhatsAppE164(toDigits)) {
        return { ok: false, status: 'failed', error: 'Recipient WhatsApp number must be a valid international E.164 number with country code (7–15 digits).' };
      }

      const varsObj = log.variables || {};
      const canonicalOrder =
        log.templateKey === 'video_consultation_confirmation' ||
        log.templateKey === 'appointment_confirmation' ||
        log.templateKey === 'join_teleconsultation'
          ? ['patientName', 'doctorName', 'date', 'time', 'type', 'appointmentId', 'meetingUrl', 'hospitalName']
          : null;
      const orderedValues = canonicalOrder
        ? [
            ...canonicalOrder.map((k) => varsObj[k]),
            ...Object.entries(varsObj)
              .filter(([k]) => !canonicalOrder.includes(k))
              .map(([, v]) => v),
          ]
        : Object.values(varsObj);

      const paramsList = orderedValues
        .filter((v) => String(v || '').trim().length > 0)
        .slice(0, 8)
        .map((text) => ({ type: 'text', text: String(text).slice(0, 300) }));

      const templateLanguage = (rec?.whatsapp?.templateLanguage || 'en').trim() || 'en';
      const bodyPayload = {
        messaging_product: 'whatsapp',
        to: toDigits,
        type: 'template',
        template: {
          name: log.templateName || DEFAULT_WA_TEMPLATES[log.templateKey] || 'hms_appointment_confirmation',
          language: { code: templateLanguage },
          ...(paramsList.length > 0
            ? { components: [{ type: 'body', parameters: paramsList }] }
            : {}),
        },
      };

      try {
        const resp = await fetch(`https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/messages`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(bodyPayload),
        });
        const json = (await resp.json().catch(() => ({}))) as {
          messages?: { id?: string }[];
          error?: { message?: string };
        };
        if (!resp.ok) {
          return {
            ok: false,
            status: 'failed',
            error: json?.error?.message || `Meta WhatsApp API error (HTTP ${resp.status})`,
          };
        }
        return {
          ok: true,
          status: 'sent',
          providerMessageId: json?.messages?.[0]?.id,
        };
      } catch (err) {
        return {
          ok: false,
          status: 'failed',
          error: err instanceof Error ? err.message : 'Network error calling WhatsApp Cloud API.',
        };
      }
    };

    // Public hospital picker for Registered-Patient-Only Patient Portal (non-secret fields only)
    app.get('/api/v1/auth/public-hospitals', (_req, res) => {
      const hospitals = (serverDb.hospitals || [])
        .filter((h) => h.deletedAt === null)
        .map((h) => ({
          id: h.id,
          tenantId: h.tenantId,
          name: h.name,
          city: h.address?.city || '',
          state: h.address?.state || '',
          phone: h.phone || '',
          email: h.email || '',
          logoDataUrl:
            h.letterhead?.logoDataUrl &&
            (h.letterhead.logoDataUrl.startsWith('data:image/') || h.letterhead.logoDataUrl.startsWith('https://'))
              ? h.letterhead.logoDataUrl
              : undefined,
        }));
      res.json({ hospitals });
    });

    // Patient self-registration is disabled: only authorized hospital staff may register patients.
    app.post('/api/v1/auth/patient-register', (_req, res) => {
      res.status(403).json({
        code: 'SELF_REGISTRATION_DISABLED',
        message: 'Patient self-registration is disabled. Please contact your hospital reception.',
      });
    });

    app.get('/api/v1/integrations/config', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || '').trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        'telemedicine.view',
        'telemedicine.create',
        'telemedicine.update',
        'appointments.view',
        'appointments.create',
        'appointments.update',
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: auth.message || 'Access denied to this hospital configuration.' });
        return;
      }
      res.json(
        auth.isAdmin
          ? {
              ...buildPublicIntegrationConfig(hospitalId, auth.tenantId),
              whatsapp: {
                ...buildPublicIntegrationConfig(hospitalId, auth.tenantId).whatsapp,
                configured: Boolean(
                  buildPublicIntegrationConfig(hospitalId, auth.tenantId).whatsapp.enabled &&
                    buildPublicIntegrationConfig(hospitalId, auth.tenantId).whatsapp.hasAccessToken &&
                    buildPublicIntegrationConfig(hospitalId, auth.tenantId).whatsapp.phoneNumberId
                ),
              },
            }
          : buildOperationalIntegrationConfig(hospitalId, auth.tenantId)
      );
    });

    app.post('/api/v1/integrations/google', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin or Owner can configure Google Meet.' });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }
      const ts = new Date().toISOString();
      const existing = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      if (req.body?.disconnect) {
        existing.google = {
          connected: false,
          accountEmail: '',
          calendarId: 'primary',
          jitsiEnabled: true,
          videoProviderMode: 'jitsi',
          updatedAt: ts,
        };
      } else {
        const prev = existing.google;
        const incomingClientId = String(req.body?.clientId ?? '').trim();
        if (incomingClientId && incomingClientId.includes('@')) {
          res.status(400).json({
            code: 'INVALID_OAUTH_CLIENT_ID',
            message: 'OAuth Client ID and Gmail address are different values. Enter a Google OAuth Client ID ending in .apps.googleusercontent.com (not an email address).',
          });
          return;
        }
        const rawJitsiInput = req.body?.jitsiBaseUrl !== undefined ? String(req.body.jitsiBaseUrl).trim() : '';
        if (rawJitsiInput) {
          try {
            const parsedJitsi = new URL(rawJitsiInput);
            if (parsedJitsi.protocol !== 'https:') {
              res.status(400).json({
                code: 'INVALID_JITSI_URL',
                message: 'Jitsi Base URL must use HTTPS (e.g., https://meet.jit.si).',
              });
              return;
            }
          } catch {
            res.status(400).json({
              code: 'INVALID_JITSI_URL',
              message: 'Enter a valid HTTPS Jitsi Base URL (e.g., https://meet.jit.si).',
            });
            return;
          }
        }
        const clientId = incomingClientId || prev?.clientId;
        const clientSecret = String(req.body?.clientSecret ?? '').trim() || prev?.clientSecret;
        const refreshToken = String(req.body?.refreshToken ?? '').trim() || prev?.refreshToken;
        const allowedModes = ['google_meet_manual', 'google_meet', 'jitsi', 'manual', 'webrtc_ready'] as const;
        const rawMode = String(req.body?.videoProviderMode || prev?.videoProviderMode || 'jitsi').trim();
        const videoProviderMode = (allowedModes as readonly string[]).includes(rawMode)
          ? (rawMode as (typeof allowedModes)[number])
          : 'jitsi';
        const jitsiEnabled = req.body?.jitsiEnabled !== undefined ? Boolean(req.body.jitsiEnabled) : (prev?.jitsiEnabled !== false);
        const jitsiRecordingDisabled =
          req.body?.jitsiRecordingDisabled !== undefined ? Boolean(req.body.jitsiRecordingDisabled) : (prev?.jitsiRecordingDisabled !== false);
        const jitsiLiveStreamingDisabled =
          req.body?.jitsiLiveStreamingDisabled !== undefined
            ? Boolean(req.body.jitsiLiveStreamingDisabled)
            : (prev?.jitsiLiveStreamingDisabled !== false);
        const isGoogleConnected = Boolean(clientId && !clientId.includes('@') && clientSecret && refreshToken);
        existing.google = {
          connected: isGoogleConnected,
          accountEmail: String(req.body?.accountEmail ?? prev?.accountEmail ?? '').trim(),
          calendarId: String(req.body?.calendarId ?? prev?.calendarId ?? 'primary').trim() || 'primary',
          clientId,
          clientSecret,
          refreshToken,
          jitsiEnabled,
          jitsiBaseUrl: rawJitsiInput ? normalizeJitsiBaseUrl(rawJitsiInput) : (prev?.jitsiBaseUrl || undefined),
          jitsiRecordingDisabled,
          jitsiLiveStreamingDisabled,
          videoProviderMode,
          lastConnectedAt: isGoogleConnected ? ts : prev?.lastConnectedAt,
          updatedAt: ts,
        };
      }
      serverIntegrations[hospitalId] = existing;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      res.json(buildPublicIntegrationConfig(hospitalId, access.tenantId));
    });

    app.post('/api/v1/integrations/video/test', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin or Owner can test video configuration.' });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }
      const cfg = buildPublicIntegrationConfig(hospitalId, access.tenantId).google;
      const targetProvider = String(req.body?.provider || cfg.videoProviderMode || 'jitsi').trim() as
        | 'google_meet_manual'
        | 'google_meet'
        | 'jitsi'
        | 'manual'
        | 'webrtc_ready';

      if (targetProvider === 'google_meet_manual') {
        const activeCount = (serverIntegrations[hospitalId]?.doctorMeetingConfigs || []).filter(
          (c) => c.deletedAt === null && c.isActive
        ).length;
        res.json({
          ok: true,
          provider: 'google_meet_manual',
          status: 'ready',
          allowedDomains: ['meet.google.com'],
          message: `Doctor-Wise Manual Google Meet mode is ready (no Google OAuth or Calendar API required). Active doctor links configured: ${activeCount}.`,
        });
        return;
      }

      if (targetProvider === 'jitsi') {
        const candidate = String(req.body?.jitsiBaseUrl || cfg.jitsiBaseUrl || 'https://meet.jit.si').trim();
        let parsed: URL | null = null;
        try {
          parsed = new URL(candidate);
        } catch {
          parsed = null;
        }
        if (!parsed || parsed.protocol !== 'https:') {
          res.status(400).json({
            ok: false,
            provider: 'jitsi',
            status: 'not_configured',
            message: 'Jitsi Base URL must be a valid HTTPS URL (e.g., https://meet.jit.si).',
          });
          return;
        }
        res.json({
          ok: true,
          provider: 'jitsi',
          status: cfg.jitsiEnabled === false ? 'not_configured' : 'ready',
          checkedUrl: normalizeJitsiBaseUrl(candidate),
          message:
            cfg.jitsiEnabled === false
              ? 'Jitsi Base URL is valid, but Jitsi Meet is currently disabled. Enable Jitsi Meet and save settings.'
              : `Jitsi Meet is ready using ${normalizeJitsiBaseUrl(candidate)}. Unique opaque rooms will be created with recording and live streaming disabled by default.`,
        });
        return;
      }

      if (targetProvider === 'manual') {
        res.json({
          ok: true,
          provider: 'manual',
          status: 'ready',
          allowedDomains: cfg.allowedMeetingDomains,
          message: `Manual Verified Meeting Link mode is ready. Allowed HTTPS domains: ${(cfg.allowedMeetingDomains || []).join(', ')}.`,
        });
        return;
      }

      if (targetProvider === 'google_meet') {
        if (!cfg.connected) {
          res.json({
            ok: false,
            provider: 'google_meet',
            status: 'not_configured',
            message: 'Google Calendar & Meet API is NOT CONNECTED. For zero-API setup, switch to "Google Meet (Doctor-Wise Manual Links)" or Jitsi Meet.',
          });
          return;
        }
        res.json({
          ok: true,
          provider: 'google_meet',
          status: 'ready',
          message: 'Google OAuth credentials are configured on the backend. Ready to create Calendar + Meet events.',
        });
        return;
      }

      res.json({
        ok: true,
        provider: 'webrtc_ready',
        status: 'future',
        message: 'WebRTC SFU adapter is reserved for a future dedicated media server integration. Use Doctor-Wise Google Meet, Jitsi Meet, or Manual Verified Link today.',
      });
    });

    // =========================================================================
    // DOCTOR-WISE INDIVIDUAL GOOGLE MEET LINK MANAGEMENT (NO-API MODE)
    // =========================================================================
    const getActorName = (claims: AuthClaims): string => {
      const u = (serverDb.users || []).find((x) => x.id === claims.sub);
      return u?.fullName || claims.email || 'Staff';
    };

    const getDoctorLinkAccessContext = (claims: AuthClaims, hospitalId: string) => {
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        return { ok: false as const, message: 'Access denied to this hospital.' };
      }
      const tenantId = access.tenantId;
      const hospitalBranches = (serverDb.branches || []).filter(
        (b) => b.hospitalId === hospitalId && b.tenantId === tenantId && b.deletedAt === null
      );
      const hospitalBranchIds = new Set(hospitalBranches.map((b) => b.id));
      if (claims.isSuperAdmin) {
        // Platform Founder oversight only: can view masked list, no cross-tenant raw link edits by default
        return {
          ok: true as const,
          tenantId,
          isOwnerOrAdmin: false,
          isFounder: true,
          isDoctor: false,
          canManageLinks: false,
          canViewAllDoctors: true,
          canBookStatus: true,
          allowedBranchIds: new Set(hospitalBranches.map((b) => b.id)),
          roleCode: 'super_admin',
        };
      }
      const mems = (serverDb.memberships || []).filter(
        (m) =>
          m.userId === claims.sub &&
          m.tenantId === tenantId &&
          m.deletedAt === null &&
          m.isActive &&
          m.status !== 'revoked'
      );
      if (mems.length === 0) {
        return { ok: false as const, message: 'No active hospital membership found for this account.' };
      }
      const roleIds = new Set(mems.flatMap((m) => m.roleIds));
      const roles = (serverDb.roles || []).filter((r) => roleIds.has(r.id) && r.deletedAt === null && r.code !== 'patient_portal');
      if (roles.length === 0) {
        return { ok: false as const, message: 'Patient accounts cannot manage doctor meeting links.' };
      }
      const roleCodes = roles.map((r) => r.code);
      const perms = new Set(roles.flatMap((r) => r.permissions || []));
      const isOwnerOrAdmin = roleCodes.some((c) => ['hospital_owner', 'hospital_admin', 'tenant_admin'].includes(c));
      const isDoctor = roleCodes.some((c) => ['doctor', 'resident'].includes(c));
      const assignedToHospital =
        isOwnerOrAdmin ||
        mems.some(
          (m) =>
            m.hospitalId === hospitalId ||
            (Array.isArray(m.allowedBranchIds) && m.allowedBranchIds.some((bid) => hospitalBranchIds.has(bid)))
        );
      if (!assignedToHospital) {
        return { ok: false as const, message: 'You are not assigned to this hospital.' };
      }
      const allowedBranchIds = isOwnerOrAdmin
        ? new Set(hospitalBranches.map((b) => b.id))
        : new Set(
            mems
              .flatMap((m) => [...(m.allowedBranchIds || []), m.branchId].filter(Boolean))
              .filter((bid) => hospitalBranchIds.has(bid))
          );
      // Explicit permission gate: Owner/Admin OR staff (e.g., Reception) explicitly granted telemedicine.approve
      const canManageLinks = isOwnerOrAdmin || perms.has('telemedicine.approve' as never);
      const canBookStatus =
        canManageLinks ||
        perms.has('telemedicine.view' as never) ||
        perms.has('telemedicine.create' as never) ||
        perms.has('appointments.create' as never) ||
        isDoctor;
      const canViewAllDoctors = canManageLinks || perms.has('appointments.create' as never) || perms.has('telemedicine.create' as never);
      return {
        ok: true as const,
        tenantId,
        isOwnerOrAdmin,
        isFounder: false,
        isDoctor,
        canManageLinks,
        canViewAllDoctors,
        canBookStatus,
        allowedBranchIds,
        roleCode: roleCodes[0] || 'staff',
      };
    };

    const getHospitalDoctors = (tenantId: string, hospitalId: string, branchFilterIds?: Set<string>) => {
      const branches = (serverDb.branches || []).filter(
        (b) => b.tenantId === tenantId && b.hospitalId === hospitalId && b.deletedAt === null && b.isActive
      );
      const branchMap = new Map(branches.map((b) => [b.id, b]));
      const out: {
        doctorId: string;
        doctorName: string;
        departmentName: string;
        branchId: string;
        branchName: string;
        allowedBranchIds: string[];
      }[] = [];
      const seenDoctorBranch = new Set<string>();
      for (const mem of serverDb.memberships || []) {
        if (mem.tenantId !== tenantId || mem.deletedAt !== null || !mem.isActive || mem.status === 'revoked' || mem.status === 'inactive') {
          continue;
        }
        const roleIds = new Set(mem.roleIds || []);
        const isDoc = (serverDb.roles || []).some(
          (r) => roleIds.has(r.id) && r.deletedAt === null && (r.code === 'doctor' || r.code === 'resident')
        );
        if (!isDoc) continue;
        const user = (serverDb.users || []).find((u) => u.id === mem.userId && u.deletedAt === null && u.isActive);
        if (!user) continue;
        const hrEmp = (serverDb.hrEmployees || []).find(
          (e) => e.tenantId === tenantId && e.linkedUserId === user.id && e.deletedAt === null
        );
        if (hrEmp && hrEmp.status !== 'active') continue;
        const rawDept = mem.departmentName || hrEmp?.department || user.departmentName || 'General Medicine';
        const deptName = normalizeDepartmentLabel(rawDept);
        const docBranches = [...new Set([...(mem.allowedBranchIds || []), mem.branchId].filter(Boolean))].filter((bid) =>
          branchMap.has(bid)
        );
        for (const bid of docBranches) {
          if (branchFilterIds && !branchFilterIds.has(bid)) continue;
          const key = `${user.id}::${bid}`;
          if (seenDoctorBranch.has(key)) continue;
          seenDoctorBranch.add(key);
          const br = branchMap.get(bid)!;
          out.push({
            doctorId: user.id,
            doctorName: user.fullName,
            departmentName: deptName,
            branchId: bid,
            branchName: br.name,
            allowedBranchIds: docBranches,
          });
        }
      }
      return out.sort((a, b) => a.doctorName.localeCompare(b.doctorName) || a.branchName.localeCompare(b.branchName));
    };

    const findDoctorMeetingConfig = (
      hospitalId: string,
      tenantId: string,
      doctorId: string,
      branchId?: string
    ): DoctorVideoMeetingConfigSecretRecord | undefined => {
      const configs = (serverIntegrations[hospitalId]?.doctorMeetingConfigs || []).filter(
        (c) => c.deletedAt === null && c.tenantId === tenantId && c.hospitalId === hospitalId && c.doctorId === doctorId
      );
      if (configs.length === 0) return undefined;
      if (branchId) {
        const exact = configs.find((c) => c.branchId === branchId);
        if (exact) return exact;
        // Strict branch scoping: do NOT silently borrow another branch's config unless doctor has only one config & explicitly shares branch
        return undefined;
      }
      return configs.find((c) => c.isActive) || configs[0];
    };

    const evaluateDoctorMeetHostStatus = (
      cfg: DoctorVideoMeetingConfigSecretRecord | undefined
    ): {
      organizerAccountType: 'personal_gmail' | 'google_workspace' | 'unknown';
      hostPermissionStatus: 'not_configured' | 'verified' | 'organizer_info_available' | 'not_verified' | 'requires_attention';
      hostPermissionMessage: string;
    } => {
      if (!cfg || !cfg.isActive) {
        return {
          organizerAccountType: 'unknown',
          hostPermissionStatus: 'not_configured',
          hostPermissionMessage: cfg ? 'Google Meet link is disabled.' : 'Google Meet link is not configured for this doctor.',
        };
      }
      const docEmail = (cfg.doctorGoogleEmail || '').trim().toLowerCase();
      const orgEmail = (cfg.meetingOrganizerEmail || '').trim().toLowerCase();
      const isPersonalGmail = (email: string) => /@(gmail\.com|googlemail\.com)$/i.test(email);
      const organizerAccountType: 'personal_gmail' | 'google_workspace' | 'unknown' = !orgEmail
        ? 'unknown'
        : isPersonalGmail(orgEmail)
          ? 'personal_gmail'
          : 'google_workspace';

      if (orgEmail && docEmail && orgEmail !== docEmail && isPersonalGmail(orgEmail)) {
        return {
          organizerAccountType: 'personal_gmail',
          hostPermissionStatus: 'requires_attention',
          hostPermissionMessage: `Blocker: Meeting is owned by personal Gmail (${orgEmail}), not this doctor (${docEmail}). Google does not allow co-hosts on personal Gmail, so only ${orgEmail} receives "Ask to Join" requests. Assign a Meet link created by ${docEmail}, or use a supported Google Workspace account with co-hosts.`,
        };
      }
      if (orgEmail && docEmail && orgEmail === docEmail) {
        return {
          organizerAccountType,
          hostPermissionStatus: 'organizer_info_available',
          hostPermissionMessage: `Organizer email matches doctor (${orgEmail}). Host permission is not API-verified; doctor must sign into Google Meet with ${orgEmail} to receive and admit "Ask to Join" requests.`,
        };
      }
      if (orgEmail && docEmail && orgEmail !== docEmail && organizerAccountType === 'google_workspace') {
        return {
          organizerAccountType: 'google_workspace',
          hostPermissionStatus: 'not_verified',
          hostPermissionMessage: `Organizer (${orgEmail}) differs from doctor (${docEmail}). Co-host admission requires a supported Google Workspace edition with this doctor added as a co-host in Google Meet. Not API-verified by HMS.`,
        };
      }
      return {
        organizerAccountType,
        hostPermissionStatus: 'not_verified',
        hostPermissionMessage:
          'Google Meet link configured, but host/co-host admission is not verified. Enter both Doctor Google Email and Meeting Organizer Email so HMS can flag personal Gmail ownership mismatches.',
      };
    };

    const toPublicDoctorConfig = (
      doc: { doctorId: string; doctorName: string; departmentName: string; branchId: string; branchName: string },
      tenantId: string,
      hospitalId: string,
      cfg: DoctorVideoMeetingConfigSecretRecord | undefined,
      opts: { canEdit: boolean; canReveal: boolean; canRemove: boolean }
    ) => {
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
        provider: 'google_meet_manual' as const,
        maskedUrl: cfg ? cfg.maskedUrl : '',
        isActive: cfg ? cfg.isActive : false,
        configStatus: !cfg ? ('not_configured' as const) : cfg.isActive ? ('configured' as const) : ('disabled' as const),
        doctorGoogleEmail: cfg?.doctorGoogleEmail || undefined,
        meetingOrganizerEmail: cfg?.meetingOrganizerEmail || undefined,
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
        canRemove: opts.canRemove && Boolean(cfg),
      };
    };

    const findOtherActiveConsultationForDoctor = (
      tenantId: string,
      hospitalId: string,
      doctorId: string,
      excludeTeleconsultId?: string
    ) => {
      return (serverDb.teleconsultSessions || []).find(
        (s) =>
          s.deletedAt === null &&
          s.tenantId === tenantId &&
          s.hospitalId === hospitalId &&
          s.doctorId === doctorId &&
          s.id !== excludeTeleconsultId &&
          s.status === 'in_consultation'
      );
    };

    const hasOtherActiveConsultationForDoctor = (
      tenantId: string,
      hospitalId: string,
      doctorId: string,
      excludeTeleconsultId?: string
    ): boolean => Boolean(findOtherActiveConsultationForDoctor(tenantId, hospitalId, doctorId, excludeTeleconsultId));

    /**
     * Centralized backend meeting resolution service (Phase 8).
     * Never uses an implicit hospital-wide fallback for manual doctor-wise Google Meet mode.
     * Never logs raw meeting URLs or opaque consultation tokens.
     */
    const provisionUniqueJitsiRoomForSession = (params: {
      hospitalId: string;
      tenantId: string;
      tc: NonNullable<typeof serverDb.teleconsultSessions>[number];
      appt?: NonNullable<typeof serverDb.appointments>[number];
      origin?: string;
    }): {
      ok: boolean;
      provider: VideoProviderType;
      meetingId?: string;
      meetingUrl?: string;
      maskedUrl?: string;
      consultJoinUrl?: string;
      patientJoinUrl?: string;
      expiresAt?: string;
      message: string;
    } => {
      const { hospitalId, tenantId, tc, appt } = params;
      const rec = serverIntegrations[hospitalId]?.google;
      if (rec?.jitsiEnabled === false) {
        return {
          ok: false,
          provider: 'jitsi',
          message: 'Video consultation (Jitsi Meet) is currently disabled in hospital settings.',
        };
      }
      const existingUrl =
        (tc.meetingUrlEncrypted ? decryptMeetingUrl(tc.meetingUrlEncrypted, getOtpHashSecret()) : '') ||
        (tc.meetingUrl && /^https:\/\//i.test(tc.meetingUrl) ? tc.meetingUrl : '');
      const hospRec = serverIntegrations[hospitalId] || { hospitalId, tenantId };
      const existingTokens = hospRec.consultJoinTokens || [];
      const nowMs = Date.now();
      const activeTok = [...existingTokens]
        .reverse()
        .find(
          (tok) =>
            tok.teleconsultId === tc.id &&
            tok.hospitalId === hospitalId &&
            tok.tenantId === tenantId &&
            !tok.revokedAt &&
            Date.parse(tok.expiresAt) > nowMs
        );
      const ts = new Date().toISOString();
      const expiryHours = Math.max(1, Math.min(168, Number(hospRec.whatsapp?.consultLinkExpiryHours) || 24));
      const expiresAt = activeTok?.expiresAt || new Date(Date.now() + expiryHours * 60 * 60 * 1000).toISOString();
      const origin = params.origin || '';

      if (existingUrl && tc.videoProvider !== 'google_meet_manual') {
        const provider: VideoProviderType =
          tc.videoProvider && tc.videoProvider !== 'browser_room' ? tc.videoProvider : 'jitsi';
        const encryptedUrl = tc.meetingUrlEncrypted || encryptMeetingUrl(existingUrl, getOtpHashSecret());
        let consultJoinUrl = tc.consultJoinUrl || '';
        let patientJoinUrl = '';
        if (!activeTok || !consultJoinUrl) {
          const opaqueJoinToken = generateOpaqueConsultToken();
          const tokenHash = crypto.createHash('sha256').update(opaqueJoinToken, 'utf8').digest('hex');
          existingTokens.push({
            id: `cjt-${crypto.randomUUID().slice(0, 12)}`,
            tokenHash,
            tenantId,
            hospitalId,
            branchId: tc.branchId || appt?.branchId || '',
            teleconsultId: tc.id,
            appointmentId: tc.appointmentId || appt?.id || '',
            patientId: tc.patientId || appt?.patientId,
            patientName: String(tc.patientName || appt?.patientName || 'Patient').trim().slice(0, 80),
            doctorId: tc.doctorId || appt?.doctorId,
            doctorName: tc.doctorName || appt?.doctorName || 'Consultant Doctor',
            departmentName: normalizeDepartmentLabel(tc.departmentName || appt?.departmentName || CANONICAL_TELEMEDICINE_LABEL),
            appointmentCode: tc.roomCode || (appt?.id ? appt.id.slice(-8).toUpperCase() : undefined) || tc.appointmentId || 'CONSULT',
            appointmentDate: tc.scheduledDate || appt?.appointmentDate || ts.slice(0, 10),
            slotTime: tc.slotTime || appt?.slotTime || '09:00',
            provider,
            encryptedMeetingUrl: encryptedUrl,
            recordingDisabledByDefault: true,
            expiresAt,
            createdAt: ts,
            auditEvents: [],
          });
          hospRec.consultJoinTokens = existingTokens.slice(-500);
          serverIntegrations[hospitalId] = hospRec;
          writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
          consultJoinUrl = `${origin}/consult/join/${opaqueJoinToken}`;
          patientJoinUrl = `${origin}/teleconsult/patient/${opaqueJoinToken}`;
          tc.consultJoinUrl = consultJoinUrl;
          tc.meetingUrlEncrypted = encryptedUrl;
          tc.meetingUrl = existingUrl;
          tc.meetingProviderStatus = 'created';
          tc.meetingRoomStatus = 'ready';
          tc.meetingProviderError = undefined;
          tc.roomLastError = undefined;
          tc.updatedAt = ts;
          tc.version = (tc.version || 1) + 1;
          persistServerState('video-meeting-reuse', new Set([tenantId]), false);
        } else {
          const decryptedActive = decryptMeetingUrl(activeTok.encryptedMeetingUrl, getOtpHashSecret());
          const decryptedTc = tc.meetingUrlEncrypted
            ? decryptMeetingUrl(tc.meetingUrlEncrypted, getOtpHashSecret())
            : null;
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
              persistServerState('video-meeting-reencrypt', new Set([tenantId]), false);
            }
          }
          const tokPart = consultJoinUrl.split('/').pop() || '';
          patientJoinUrl = tokPart ? `${origin}/teleconsult/patient/${tokPart}` : '';
        }
        return {
          ok: true,
          provider,
          meetingId: tc.meetingId,
          meetingUrl: existingUrl,
          maskedUrl: maskMeetingUrl(existingUrl),
          consultJoinUrl,
          patientJoinUrl,
          expiresAt,
          message: 'Appointment video room is ready.',
        };
      }

      const startIso = `${tc.scheduledDate || appt?.appointmentDate || ts.slice(0, 10)}T${tc.slotTime || appt?.slotTime || '09:00'}:00+05:30`;
      const created = createJitsiMeeting(
        {
          hospitalId,
          teleconsultId: tc.id,
          appointmentId: tc.roomCode || tc.appointmentId || appt?.id || tc.id,
          summary: `TAQVION Video Consultation [${tc.roomCode || tc.appointmentId || tc.id}]`,
          description: 'Online medical consultation via TAQVION HMS',
          startIso,
          durationMinutes: 20,
          attendeeEmails: [],
        },
        rec?.jitsiBaseUrl
      );
      if (!created.ok || !created.meetingUrl) {
        return {
          ok: false,
          provider: 'jitsi',
          message: created.errorMessage || 'Unable to prepare the video consultation room right now.',
        };
      }

      const encryptedUrl = encryptMeetingUrl(created.meetingUrl, getOtpHashSecret());
      for (const tok of existingTokens) {
        if (tok.teleconsultId === tc.id && !tok.revokedAt) {
          tok.revokedAt = ts;
        }
      }
      const opaqueJoinToken = generateOpaqueConsultToken();
      const tokenHash = crypto.createHash('sha256').update(opaqueJoinToken, 'utf8').digest('hex');
      existingTokens.push({
        id: `cjt-${crypto.randomUUID().slice(0, 12)}`,
        tokenHash,
        tenantId,
        hospitalId,
        branchId: tc.branchId || appt?.branchId || '',
        teleconsultId: tc.id,
        appointmentId: tc.appointmentId || appt?.id || '',
        patientId: tc.patientId || appt?.patientId,
        patientName: String(tc.patientName || appt?.patientName || 'Patient').trim().slice(0, 80),
        doctorId: tc.doctorId || appt?.doctorId,
        doctorName: tc.doctorName || appt?.doctorName || 'Consultant Doctor',
        departmentName: normalizeDepartmentLabel(tc.departmentName || appt?.departmentName || CANONICAL_TELEMEDICINE_LABEL),
        appointmentCode: tc.roomCode || (appt?.id ? appt.id.slice(-8).toUpperCase() : undefined) || tc.appointmentId || 'CONSULT',
        appointmentDate: tc.scheduledDate || appt?.appointmentDate || ts.slice(0, 10),
        slotTime: tc.slotTime || appt?.slotTime || '09:00',
        provider: 'jitsi',
        encryptedMeetingUrl: encryptedUrl,
        recordingDisabledByDefault: true,
        expiresAt,
        createdAt: ts,
        auditEvents: [],
      });
      hospRec.consultJoinTokens = existingTokens.slice(-500);
      serverIntegrations[hospitalId] = hospRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));

      const consultJoinUrl = `${origin}/consult/join/${opaqueJoinToken}`;
      const patientJoinUrl = `${origin}/teleconsult/patient/${opaqueJoinToken}`;
      tc.videoProvider = 'jitsi';
      tc.meetingId = created.meetingId;
      tc.meetingUrl = created.meetingUrl;
      tc.meetingUrlEncrypted = encryptedUrl;
      tc.consultJoinUrl = consultJoinUrl;
      tc.linkVersion = (tc.linkVersion || 0) + 1;
      tc.meetingExpiresAt = expiresAt;
      tc.meetingCancelledAt = undefined;
      tc.meetingProviderStatus = 'created';
      tc.meetingRoomStatus = 'ready';
      tc.meetingProviderError = undefined;
      tc.roomLastError = undefined;
      tc.updatedAt = ts;
      tc.version = (tc.version || 1) + 1;
      persistServerState('video-meeting-auto', new Set([tenantId]), false);

      return {
        ok: true,
        provider: 'jitsi',
        meetingId: created.meetingId,
        meetingUrl: created.meetingUrl,
        maskedUrl: maskMeetingUrl(created.meetingUrl),
        consultJoinUrl,
        patientJoinUrl,
        expiresAt,
        message: 'Appointment video room is ready.',
      };
    };

    const resolveDoctorMeeting = (params: {
      hospitalId: string;
      tenantId: string;
      branchId?: string;
      doctorId: string;
      teleconsultId?: string;
      appointmentId?: string;
      actorRole: 'doctor' | 'patient' | 'admin' | 'reception' | 'staff';
      actorUserId: string;
      actorName: string;
      patientId?: string;
      allowBeforeStart?: boolean;
      origin?: string;
    }): {
      ok: boolean;
      status: number;
      provider: VideoProviderType;
      configId?: string;
      meetingId?: string;
      consultJoinUrl?: string;
      state:
        | 'ready'
        | 'waiting_for_doctor'
        | 'waiting_previous_consultation'
        | 'not_configured'
        | 'disabled'
        | 'closed'
        | 'outside_window'
        | 'forbidden';
      meetingUrl?: string;
      maskedUrl?: string;
      message: string;
      recordingDisabledByDefault: boolean;
    } => {
      const tc = params.teleconsultId
        ? (serverDb.teleconsultSessions || []).find(
            (s) => s.deletedAt === null && (s.id === params.teleconsultId || s.appointmentId === params.teleconsultId)
          )
        : undefined;
      const appt = params.appointmentId
        ? (serverDb.appointments || []).find((a) => a.id === params.appointmentId && a.deletedAt === null)
        : tc?.appointmentId
          ? (serverDb.appointments || []).find((a) => a.id === tc.appointmentId && a.deletedAt === null)
          : undefined;

      const resolveDoctorIds = (tenantId: string, idOrUserId: string): Set<string> => {
        const ids = new Set<string>();
        if (!idOrUserId) return ids;
        ids.add(idOrUserId);
        for (const emp of serverDb.hrEmployees || []) {
          if (emp.tenantId !== tenantId || emp.deletedAt !== null) continue;
          if (emp.linkedUserId === idOrUserId) ids.add(emp.id);
          else if (emp.id === idOrUserId && emp.linkedUserId) ids.add(emp.linkedUserId);
        }
        return ids;
      };

      const resolveFamilyPatientIds = (tenantId: string, hospitalId: string, patientId?: string): Set<string> => {
        const allowed = new Set<string>();
        if (!patientId) return allowed;
        const primary = (serverDb.patients || []).find(
          (p) =>
            p.id === patientId &&
            p.tenantId === tenantId &&
            p.hospitalId === hospitalId &&
            p.deletedAt === null &&
            !p.mergedIntoPatientId
        );
        if (!primary) return allowed;
        const primaryMob10 = normalizeIndianMobile(primary.mobile || '').mobile10;
        for (const p of serverDb.patients || []) {
          if (p.tenantId !== tenantId || p.hospitalId !== hospitalId || p.deletedAt !== null || p.mergedIntoPatientId) {
            continue;
          }
          if (p.id === primary.id || (primaryMob10 && normalizeIndianMobile(p.mobile || '').mobile10 === primaryMob10)) {
            allowed.add(p.id);
          }
        }
        return allowed;
      };

      const hasMinorGuardianConsent = (tenantId: string, patientId?: string): boolean => {
        if (!patientId) return false;
        const pat = (serverDb.patients || []).find((p) => p.id === patientId && p.tenantId === tenantId && p.deletedAt === null);
        if (!pat) return false;
        if (pat.ageYears >= 18) return true;
        if (!pat.guardianName?.trim()) return false;
        return (serverDb.consents || []).some(
          (c) =>
            c.tenantId === tenantId &&
            c.patientId === pat.id &&
            (c.consentType === 'treatment' || c.consentType === 'data_sharing') &&
            c.status === 'active' &&
            c.deletedAt === null
        );
      };

      if (tc && (tc.tenantId !== params.tenantId || tc.hospitalId !== params.hospitalId)) {
        console.warn('[teleconsult-auth]', {
          appointmentFound: Boolean(appt),
          consultationFound: true,
          activeRole: params.actorRole,
          doctorProfileResolved: false,
          patientProfileResolved: false,
          assignedDoctorMatches: false,
          linkedPatientMatches: false,
          tenantMatches: false,
          allowed: false,
          reason: 'cross_hospital_or_tenant',
        });
        appendServerAudit(
          { userId: params.actorUserId, userName: params.actorName, actorRole: params.actorRole, tenantId: params.tenantId, hospitalId: params.hospitalId },
          'access_denied',
          'telemedicine',
          params.teleconsultId || params.appointmentId || 'meeting',
          'Blocked cross-hospital meeting resolution attempt'
        );
        return {
          ok: false,
          status: 403,
          provider: 'google_meet_manual',
          state: 'forbidden',
          message: 'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.',
          recordingDisabledByDefault: true,
        };
      }
      if (appt && (appt.tenantId !== params.tenantId || (appt.hospitalId && appt.hospitalId !== params.hospitalId))) {
        return {
          ok: false,
          status: 403,
          provider: 'google_meet_manual',
          state: 'forbidden',
          message: 'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.',
          recordingDisabledByDefault: true,
        };
      }

      const effectiveDoctorId = tc?.doctorId || appt?.doctorId || params.doctorId;
      const effectiveBranchId = params.branchId || tc?.branchId || appt?.branchId;

      // Participant authorization
      if (params.actorRole === 'patient') {
        if (!tc && !appt) {
          return {
            ok: false,
            status: 403,
            provider: 'google_meet_manual',
            state: 'forbidden',
            message: 'Appointment record required for patient access.',
            recordingDisabledByDefault: true,
          };
        }
        const linkedPatientId = tc?.patientId || appt?.patientId;
        const allowedFamily = resolveFamilyPatientIds(params.tenantId, params.hospitalId, params.patientId);
        if (!linkedPatientId || !allowedFamily.has(linkedPatientId)) {
          console.warn('[teleconsult-auth]', {
            appointmentFound: Boolean(appt),
            consultationFound: Boolean(tc),
            activeRole: params.actorRole,
            doctorProfileResolved: false,
            patientProfileResolved: allowedFamily.size > 0,
            assignedDoctorMatches: false,
            linkedPatientMatches: false,
            tenantMatches: true,
            allowed: false,
            reason: 'patient_mismatch',
          });
          return {
            ok: false,
            status: 403,
            provider: 'google_meet_manual',
            state: 'forbidden',
            message: 'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.',
            recordingDisabledByDefault: true,
          };
        }
        if (!hasMinorGuardianConsent(params.tenantId, linkedPatientId)) {
          console.warn('[teleconsult-auth]', {
            appointmentFound: Boolean(appt),
            consultationFound: Boolean(tc),
            activeRole: params.actorRole,
            doctorProfileResolved: false,
            patientProfileResolved: true,
            assignedDoctorMatches: false,
            linkedPatientMatches: true,
            tenantMatches: true,
            allowed: false,
            reason: 'minor_guardian_consent_missing',
          });
          return {
            ok: false,
            status: 403,
            provider: 'google_meet_manual',
            state: 'forbidden',
            message: 'Active guardian consent is required before joining this minor patient consultation. Please contact hospital reception.',
            recordingDisabledByDefault: true,
          };
        }
      } else if (params.actorRole === 'doctor') {
        const actorDocIds = resolveDoctorIds(params.tenantId, params.actorUserId);
        const doctorMatches =
          actorDocIds.has(effectiveDoctorId) || (appt?.doctorId ? actorDocIds.has(appt.doctorId) : false);
        if (!doctorMatches) {
          console.warn('[teleconsult-auth]', {
            appointmentFound: Boolean(appt),
            consultationFound: Boolean(tc),
            activeRole: params.actorRole,
            doctorProfileResolved: true,
            patientProfileResolved: false,
            assignedDoctorMatches: false,
            linkedPatientMatches: false,
            tenantMatches: true,
            allowed: false,
            reason: 'assigned_doctor_mismatch',
          });
          return {
            ok: false,
            status: 403,
            provider: 'google_meet_manual',
            state: 'forbidden',
            message: 'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.',
            recordingDisabledByDefault: true,
          };
        }
      }

      // Appointment lifecycle gate
      const effectiveStatus = tc?.status || appt?.status;
      if (effectiveStatus === 'cancelled' || effectiveStatus === 'completed' || effectiveStatus === 'no_show') {
        return {
          ok: false,
          status: 410,
          provider: tc?.videoProvider && tc.videoProvider !== 'browser_room' ? tc.videoProvider : 'google_meet_manual',
          state: 'closed',
          message: `This consultation is ${effectiveStatus.replace('_', ' ')} and cannot be joined.`,
          recordingDisabledByDefault: true,
        };
      }

      // Look up assigned-doctor meeting config first so configured/disabled doctor-wise Google Meet
      // always takes precedence over legacy/stale Jitsi or hospital-wide links (NO silent fallback).
      const cfg = findDoctorMeetingConfig(params.hospitalId, params.tenantId, effectiveDoctorId, effectiveBranchId);

      const hospVideoMode =
        serverIntegrations[params.hospitalId]?.google?.videoProviderMode ||
        ((process.env.DEFAULT_VIDEO_PROVIDER || '').trim() as string) ||
        '';
      const prefersGoogleMeet =
        hospVideoMode === 'google_meet_manual' ||
        hospVideoMode === 'google_meet' ||
        tc?.videoProvider === 'google_meet_manual' ||
        tc?.videoProvider === 'google_meet';

      // Keep explicit non-manual providers (e.g., Jitsi) working when no doctor-wise Meet config exists
      // and neither the hospital nor session is configured for Google Meet (NO silent fallback from Google Meet).
      if (!cfg && tc && !prefersGoogleMeet) {
        const provisioned = provisionUniqueJitsiRoomForSession({
          hospitalId: params.hospitalId,
          tenantId: params.tenantId,
          tc,
          appt,
          origin: params.origin,
        });
        if (provisioned.ok && provisioned.meetingUrl) {
          return {
            ok: true,
            status: 200,
            provider: provisioned.provider,
            meetingId: provisioned.meetingId,
            consultJoinUrl: provisioned.consultJoinUrl,
            state: 'ready',
            meetingUrl: provisioned.meetingUrl,
            maskedUrl: provisioned.maskedUrl,
            message: provisioned.message,
            recordingDisabledByDefault: true,
          };
        }
        return {
          ok: false,
          status: 422,
          provider: provisioned.provider,
          state: 'not_configured',
          message: provisioned.message,
          recordingDisabledByDefault: true,
        };
      }

      // Priority: Assigned-doctor Google Meet configuration (NO implicit hospital-wide or Jitsi fallback!)
      if (!cfg) {
        return {
          ok: false,
          status: 422,
          provider: 'google_meet_manual',
          state: 'not_configured',
          message: 'Google Meet link is not configured for this doctor.',
          recordingDisabledByDefault: true,
        };
      }
      if (!cfg.isActive) {
        return {
          ok: false,
          status: 422,
          provider: 'google_meet_manual',
          state: 'disabled',
          configId: cfg.id,
          maskedUrl: cfg.maskedUrl,
          message: 'This doctor Google Meet link is currently disabled by hospital administration.',
          recordingDisabledByDefault: true,
        };
      }

      // Admission control for patients on reusable doctor-wise Google Meet links:
      // 1) Block release if another patient is currently in consultation with this doctor.
      if (
        params.actorRole === 'patient' &&
        hasOtherActiveConsultationForDoctor(params.tenantId, params.hospitalId, effectiveDoctorId, tc?.id)
      ) {
        return {
          ok: true,
          status: 200,
          provider: 'google_meet_manual',
          configId: cfg.id,
          state: 'waiting_previous_consultation',
          message: 'The doctor is currently completing another patient consultation. Please stay in the HMS virtual waiting room — your Google Meet link will unlock when the doctor admits you.',
          recordingDisabledByDefault: true,
        };
      }

      // 2) Do not release the raw Google Meet link to patients until doctor explicitly starts this consultation.
      if (params.actorRole === 'patient' && !params.allowBeforeStart && tc && tc.status !== 'in_consultation') {
        return {
          ok: true,
          status: 200,
          provider: 'google_meet_manual',
          configId: cfg.id,
          state: 'waiting_for_doctor',
          message: 'You are in the HMS virtual waiting room. Please wait for your doctor to start the consultation and admit you.',
          recordingDisabledByDefault: true,
        };
      }

      const decrypted = decryptMeetingUrl(cfg.meetingUrlEncrypted, getOtpHashSecret());
      if (!decrypted) {
        return {
          ok: false,
          status: 500,
          provider: 'google_meet_manual',
          state: 'not_configured',
          configId: cfg.id,
          message: 'Unable to decrypt doctor Google Meet link. Please ask Hospital Admin to save the link again.',
          recordingDisabledByDefault: true,
        };
      }
      const recheck = validateGoogleMeetUrl(decrypted);
      if (!recheck.valid || !recheck.normalizedUrl) {
        return {
          ok: false,
          status: 422,
          provider: 'google_meet_manual',
          state: 'not_configured',
          configId: cfg.id,
          message: 'Configured Google Meet URL failed validation. Please ask Hospital Admin to update it.',
          recordingDisabledByDefault: true,
        };
      }

      appendServerAudit(
        {
          userId: params.actorUserId,
          userName: params.actorName,
          actorRole: params.actorRole,
          tenantId: params.tenantId,
          hospitalId: params.hospitalId,
          branchId: effectiveBranchId,
        },
        'update',
        'telemedicine',
        tc?.id || cfg.id,
        `Resolved doctor-wise Google Meet configuration (${cfg.maskedUrl}) for ${params.actorRole}`
      );

      return {
        ok: true,
        status: 200,
        provider: 'google_meet_manual',
        configId: cfg.id,
        state: 'ready',
        meetingUrl: recheck.normalizedUrl,
        maskedUrl: cfg.maskedUrl,
        message: 'Doctor Google Meet link is ready. Google Meet host admission controls apply inside Meet.',
        recordingDisabledByDefault: true,
      };
    };

    // GET list of active doctors + masked Google Meet config status
    app.get('/api/v1/telemedicine/doctor-meeting-links', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || '').trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok) {
        res.status(403).json({ code: 'FORBIDDEN', message: ctx.message });
        return;
      }
      if (!ctx.canViewAllDoctors && !ctx.isDoctor) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'You do not have permission to view doctor meeting configurations.' });
        return;
      }

      const branchIdParam = String(req.query.branchId || '').trim();
      if (branchIdParam && !ctx.allowedBranchIds.has(branchIdParam)) {
        res.status(403).json({ code: 'BRANCH_ACCESS_DENIED', message: 'You do not have access to this branch.' });
        return;
      }
      const branchFilter = branchIdParam ? new Set([branchIdParam]) : ctx.allowedBranchIds;

      const allHospitalDocs = getHospitalDoctors(ctx.tenantId, hospitalId, branchFilter);
      const visibleDocs = ctx.canViewAllDoctors
        ? allHospitalDocs
        : allHospitalDocs.filter((d) => d.doctorId === claims.sub);

      const departments = Array.from(new Set(visibleDocs.map((d) => d.departmentName))).sort();
      const branches = (serverDb.branches || [])
        .filter((b) => b.tenantId === ctx.tenantId && b.hospitalId === hospitalId && b.deletedAt === null && ctx.allowedBranchIds.has(b.id))
        .map((b) => ({ id: b.id, name: b.name }));

      let rows = visibleDocs.map((doc) => {
        const cfg = findDoctorMeetingConfig(hospitalId, ctx.tenantId, doc.doctorId, doc.branchId);
        const isSelfDoctor = ctx.isDoctor && doc.doctorId === claims.sub;
        return toPublicDoctorConfig(doc, ctx.tenantId, hospitalId, cfg, {
          canEdit: ctx.canManageLinks,
          canReveal: ctx.canManageLinks || isSelfDoctor,
          canRemove: ctx.canManageLinks,
        });
      });

      const summary = {
        totalDoctors: rows.length,
        configuredCount: rows.filter((r) => r.configStatus === 'configured').length,
        disabledCount: rows.filter((r) => r.configStatus === 'disabled').length,
        notConfiguredCount: rows.filter((r) => r.configStatus === 'not_configured').length,
      };

      const search = String(req.query.search || '').trim().toLowerCase();
      const deptFilter = String(req.query.department || '').trim().toLowerCase();
      const statusFilter = String(req.query.status || '').trim().toLowerCase();

      if (search) {
        rows = rows.filter(
          (r) =>
            r.doctorName.toLowerCase().includes(search) ||
            r.doctorId.toLowerCase().includes(search) ||
            r.departmentName.toLowerCase().includes(search)
        );
      }
      if (deptFilter && deptFilter !== 'all') {
        rows = rows.filter((r) => r.departmentName.toLowerCase() === deptFilter);
      }
      if (statusFilter && statusFilter !== 'all') {
        rows = rows.filter((r) => r.configStatus === statusFilter);
      }

      res.json({
        ok: true,
        hospitalId,
        branchId: branchIdParam || undefined,
        canManageLinks: ctx.canManageLinks,
        doctors: rows,
        departments,
        branches,
        summary,
      });
    });

    // GET lightweight booking status for Reception (NEVER exposes meeting URL before booking!)
    app.get('/api/v1/telemedicine/doctor-meeting-links/status', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || '').trim();
      const branchId = String(req.query.branchId || '').trim() || undefined;
      const doctorId = String(req.query.doctorId || '').trim();
      if (!doctorId) {
        res.status(400).json({ code: 'DOCTOR_ID_REQUIRED', message: 'doctorId is required.' });
        return;
      }
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok || !ctx.canBookStatus) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to check doctor meeting status.' });
        return;
      }
      if (branchId && !ctx.allowedBranchIds.has(branchId)) {
        res.status(403).json({ code: 'BRANCH_ACCESS_DENIED', message: 'You do not have access to this branch.' });
        return;
      }
      const docInfo = getHospitalDoctors(ctx.tenantId, hospitalId, branchId ? new Set([branchId]) : ctx.allowedBranchIds).find(
        (d) => d.doctorId === doctorId
      );
      if (!docInfo) {
        res.status(404).json({ code: 'DOCTOR_NOT_FOUND', message: 'Doctor not found in this hospital/branch.' });
        return;
      }
      const cfg = findDoctorMeetingConfig(hospitalId, ctx.tenantId, doctorId, docInfo.branchId);
      const configured = Boolean(cfg);
      const isActive = Boolean(cfg?.isActive);
      const configStatus = !cfg ? 'not_configured' : cfg.isActive ? 'configured' : 'disabled';
      const roomStatus = !cfg ? 'not_configured' : cfg.isActive ? 'ready' : 'disabled';
      const message = !cfg
        ? 'Google Meet link is not configured for this doctor.'
        : !cfg.isActive
          ? 'Google Meet link for this doctor is currently disabled.'
          : evaluateDoctorMeetHostStatus(cfg).hostPermissionMessage;
      res.json({
        doctorId: docInfo.doctorId,
        doctorName: docInfo.doctorName,
        departmentName: docInfo.departmentName,
        branchId: docInfo.branchId,
        provider: 'google_meet_manual',
        providerLabel: 'Google Meet',
        configured,
        isActive,
        configStatus,
        roomStatus,
        message,
        canConfigure: ctx.canManageLinks,
      });
    });

    // GET reveal decrypted URL for authorized Test Link / Edit prefill (or doctor's own config)
    app.get('/api/v1/telemedicine/doctor-meeting-links/:doctorId/reveal', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || '').trim();
      const branchId = String(req.query.branchId || '').trim() || undefined;
      const doctorId = String(req.params.doctorId || '').trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok) {
        res.status(403).json({ code: 'FORBIDDEN', message: ctx.message });
        return;
      }
      const isSelfDoctor = ctx.isDoctor && doctorId === claims.sub;
      if (!ctx.canManageLinks && !isSelfDoctor) {
        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId },
          'access_denied',
          'telemedicine',
          doctorId,
          'Blocked unauthorized attempt to reveal doctor Google Meet URL'
        );
        res.status(403).json({ code: 'FORBIDDEN', message: 'You do not have permission to view this doctor Google Meet link.' });
        return;
      }
      if (branchId && !ctx.allowedBranchIds.has(branchId)) {
        res.status(403).json({ code: 'BRANCH_ACCESS_DENIED', message: 'You do not have access to this branch.' });
        return;
      }
      const cfg = findDoctorMeetingConfig(hospitalId, ctx.tenantId, doctorId, branchId);
      if (!cfg) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Google Meet link is not configured for this doctor.' });
        return;
      }
      const decrypted = decryptMeetingUrl(cfg.meetingUrlEncrypted, getOtpHashSecret());
      if (!decrypted) {
        res.status(500).json({ code: 'DECRYPT_FAILED', message: 'Unable to read stored meeting URL. Please re-save it.' });
        return;
      }
      res.json({
        ok: true,
        meetingUrl: decrypted,
        maskedUrl: cfg.maskedUrl,
        isActive: cfg.isActive,
      });
    });

    // POST create/update doctor-wise manual Google Meet link
    app.post('/api/v1/telemedicine/doctor-meeting-links', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok || !ctx.canManageLinks) {
        res.status(403).json({
          code: 'FORBIDDEN',
          message: 'Only Hospital Owner, Hospital Admin, or Reception with explicit link-management permission can configure doctor Google Meet links.',
        });
        return;
      }
      const doctorId = String(req.body?.doctorId || '').trim();
      const rawUrl = String(req.body?.meetingUrl || '').trim();
      const requestedBranchId = String(req.body?.branchId || '').trim();
      const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : true;
      const doctorGoogleEmailRaw = req.body?.doctorGoogleEmail !== undefined ? String(req.body.doctorGoogleEmail || '').trim().toLowerCase() : undefined;
      const meetingOrganizerEmailRaw = req.body?.meetingOrganizerEmail !== undefined ? String(req.body.meetingOrganizerEmail || '').trim().toLowerCase() : undefined;
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (doctorGoogleEmailRaw && !emailRegex.test(doctorGoogleEmailRaw)) {
        res.status(400).json({ code: 'INVALID_DOCTOR_EMAIL', message: 'Enter a valid Doctor Google Email address.' });
        return;
      }
      if (meetingOrganizerEmailRaw && !emailRegex.test(meetingOrganizerEmailRaw)) {
        res.status(400).json({ code: 'INVALID_ORGANIZER_EMAIL', message: 'Enter a valid Meeting Organizer Email address.' });
        return;
      }

      if (!doctorId) {
        res.status(400).json({ code: 'DOCTOR_ID_REQUIRED', message: 'Select a doctor.' });
        return;
      }

      const validation = validateGoogleMeetUrl(rawUrl);
      if (!validation.valid || !validation.normalizedUrl || !validation.maskedUrl) {
        res.status(400).json({
          code: 'INVALID_GOOGLE_MEET_URL',
          message: validation.reason || 'Enter a valid HTTPS Google Meet link (e.g., https://meet.google.com/abc-defg-hij).',
        });
        return;
      }

      const branchFilter = requestedBranchId ? new Set([requestedBranchId]) : ctx.allowedBranchIds;
      if (requestedBranchId && !ctx.allowedBranchIds.has(requestedBranchId)) {
        res.status(403).json({ code: 'BRANCH_ACCESS_DENIED', message: 'You do not have access to this branch.' });
        return;
      }
      const docInfo = getHospitalDoctors(ctx.tenantId, hospitalId, branchFilter).find((d) => d.doctorId === doctorId);
      if (!docInfo) {
        res.status(404).json({ code: 'DOCTOR_NOT_FOUND', message: 'Selected active doctor was not found in this hospital/branch.' });
        return;
      }

      const hospRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: ctx.tenantId };
      const list = hospRec.doctorMeetingConfigs || [];
      const urlHash = hashMeetingUrlForUniqueness(validation.normalizedUrl, getOtpHashSecret());

      // Prevent accidental reuse of the same active meeting URL across different doctors in the same hospital
      const duplicate = list.find(
        (c) =>
          c.deletedAt === null &&
          c.isActive &&
          c.hospitalId === hospitalId &&
          c.urlHash === urlHash &&
          c.doctorId !== doctorId
      );
      if (duplicate && isActive) {
        res.status(409).json({
          code: 'DUPLICATE_MEETING_URL',
          message: `This Google Meet link is already assigned to ${duplicate.doctorName}. Each doctor must have a unique Google Meet link to prevent consultation overlap.`,
        });
        return;
      }

      const ts = new Date().toISOString();
      const actorName = getActorName(claims);
      const encrypted = encryptMeetingUrl(validation.normalizedUrl, getOtpHashSecret());
      const existing = list.find(
        (c) =>
          c.deletedAt === null &&
          c.tenantId === ctx.tenantId &&
          c.hospitalId === hospitalId &&
          c.branchId === docInfo.branchId &&
          c.doctorId === docInfo.doctorId
      );

      let saved: DoctorVideoMeetingConfigSecretRecord;
      if (existing) {
        existing.doctorName = docInfo.doctorName;
        existing.departmentName = docInfo.departmentName;
        existing.meetingUrlEncrypted = encrypted;
        existing.urlHash = urlHash;
        existing.maskedUrl = validation.maskedUrl;
        existing.isActive = isActive;
        if (doctorGoogleEmailRaw !== undefined) existing.doctorGoogleEmail = doctorGoogleEmailRaw || undefined;
        if (meetingOrganizerEmailRaw !== undefined) existing.meetingOrganizerEmail = meetingOrganizerEmailRaw || undefined;
        existing.updatedAt = ts;
        existing.updatedBy = claims.sub;
        existing.updatedByName = actorName;
        saved = existing;
        appendServerAudit(
          { userId: claims.sub, userName: actorName, actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId, branchId: docInfo.branchId },
          'update',
          'telemedicine',
          saved.id,
          `Updated doctor Google Meet config for ${docInfo.doctorName} (${saved.maskedUrl}, Active=${isActive})`
        );
      } else {
        saved = {
          id: `dmc-${crypto.randomUUID().slice(0, 12)}`,
          tenantId: ctx.tenantId,
          hospitalId,
          branchId: docInfo.branchId,
          doctorId: docInfo.doctorId,
          doctorName: docInfo.doctorName,
          departmentName: docInfo.departmentName,
          provider: 'google_meet_manual',
          meetingUrlEncrypted: encrypted,
          urlHash,
          maskedUrl: validation.maskedUrl,
          isActive,
          doctorGoogleEmail: doctorGoogleEmailRaw || undefined,
          meetingOrganizerEmail: meetingOrganizerEmailRaw || undefined,
          createdAt: ts,
          createdBy: claims.sub,
          createdByName: actorName,
          updatedAt: ts,
          updatedBy: claims.sub,
          updatedByName: actorName,
          deletedAt: null,
        };
        list.push(saved);
        appendServerAudit(
          { userId: claims.sub, userName: actorName, actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId, branchId: docInfo.branchId },
          'create',
          'telemedicine',
          saved.id,
          `Created doctor Google Meet config for ${docInfo.doctorName} (${saved.maskedUrl}, Active=${isActive})`
        );
      }

      hospRec.doctorMeetingConfigs = list;
      serverIntegrations[hospitalId] = hospRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      persistServerState('doctor-meeting-link', new Set([ctx.tenantId]), false);

      res.json({
        ok: true,
        config: toPublicDoctorConfig(docInfo, ctx.tenantId, hospitalId, saved, {
          canEdit: true,
          canReveal: true,
          canRemove: true,
        }),
      });
    });

    // PATCH enable/disable doctor meeting link
    app.patch('/api/v1/telemedicine/doctor-meeting-links/:configId/toggle', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok || !ctx.canManageLinks) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'You do not have permission to update doctor Google Meet links.' });
        return;
      }
      const configId = String(req.params.configId || '').trim();
      const hospRec = serverIntegrations[hospitalId];
      const cfg = (hospRec?.doctorMeetingConfigs || []).find(
        (c) => c.id === configId && c.deletedAt === null && c.tenantId === ctx.tenantId && c.hospitalId === hospitalId
      );
      if (!cfg) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Doctor meeting configuration not found.' });
        return;
      }
      if (!ctx.allowedBranchIds.has(cfg.branchId)) {
        res.status(403).json({ code: 'BRANCH_ACCESS_DENIED', message: 'You do not have access to this branch.' });
        return;
      }
      const nextActive = Boolean(req.body?.isActive);
      if (nextActive) {
        const dup = (hospRec.doctorMeetingConfigs || []).find(
          (c) => c.id !== cfg.id && c.deletedAt === null && c.isActive && c.urlHash === cfg.urlHash && c.doctorId !== cfg.doctorId
        );
        if (dup) {
          res.status(409).json({
            code: 'DUPLICATE_MEETING_URL',
            message: `Cannot re-enable: this Google Meet link is now assigned to ${dup.doctorName}.`,
          });
          return;
        }
      }
      const ts = new Date().toISOString();
      const actorName = getActorName(claims);
      cfg.isActive = nextActive;
      cfg.updatedAt = ts;
      cfg.updatedBy = claims.sub;
      cfg.updatedByName = actorName;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      appendServerAudit(
        { userId: claims.sub, userName: actorName, actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId, branchId: cfg.branchId },
        'update',
        'telemedicine',
        cfg.id,
        `${nextActive ? 'Enabled' : 'Disabled'} doctor Google Meet config for ${cfg.doctorName} (${cfg.maskedUrl})`
      );
      persistServerState('doctor-meeting-link-toggle', new Set([ctx.tenantId]), false);
      const branch = (serverDb.branches || []).find((b) => b.id === cfg.branchId);
      res.json({
        ok: true,
        config: toPublicDoctorConfig(
          {
            doctorId: cfg.doctorId,
            doctorName: cfg.doctorName,
            departmentName: cfg.departmentName,
            branchId: cfg.branchId,
            branchName: branch?.name || cfg.branchId,
          },
          ctx.tenantId,
          hospitalId,
          cfg,
          { canEdit: true, canReveal: true, canRemove: true }
        ),
      });
    });

    // DELETE soft-remove doctor meeting link
    app.delete('/api/v1/telemedicine/doctor-meeting-links/:configId', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || req.body?.hospitalId || claims.hospitalId || '').trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok || !ctx.canManageLinks) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'You do not have permission to remove doctor Google Meet links.' });
        return;
      }
      const configId = String(req.params.configId || '').trim();
      const hospRec = serverIntegrations[hospitalId];
      const cfg = (hospRec?.doctorMeetingConfigs || []).find(
        (c) => c.id === configId && c.deletedAt === null && c.tenantId === ctx.tenantId && c.hospitalId === hospitalId
      );
      if (!cfg) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Doctor meeting configuration not found.' });
        return;
      }
      if (!ctx.allowedBranchIds.has(cfg.branchId)) {
        res.status(403).json({ code: 'BRANCH_ACCESS_DENIED', message: 'You do not have access to this branch.' });
        return;
      }
      const ts = new Date().toISOString();
      const actorName = getActorName(claims);
      cfg.isActive = false;
      cfg.deletedAt = ts;
      cfg.updatedAt = ts;
      cfg.updatedBy = claims.sub;
      cfg.updatedByName = actorName;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      appendServerAudit(
        { userId: claims.sub, userName: actorName, actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId, branchId: cfg.branchId },
        'update',
        'telemedicine',
        cfg.id,
        `Removed doctor Google Meet config for ${cfg.doctorName} (${cfg.maskedUrl})`
      );
      persistServerState('doctor-meeting-link-delete', new Set([ctx.tenantId]), false);
      res.json({ ok: true, removed: true });
    });

    // POST centralized meeting resolution endpoint (authenticated Doctor / Patient / Admin)
    app.post('/api/v1/telemedicine/meetings/resolve', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const teleconsultId = String(req.body?.teleconsultId || '').trim();
      const appointmentId = String(req.body?.appointmentId || '').trim() || undefined;
      if (!teleconsultId && !appointmentId) {
        res.status(400).json({ code: 'ID_REQUIRED', message: 'teleconsultId or appointmentId is required.' });
        return;
      }
      const tc = teleconsultId
        ? (serverDb.teleconsultSessions || []).find(
            (s) => s.deletedAt === null && (s.id === teleconsultId || s.appointmentId === teleconsultId)
          )
        : (serverDb.teleconsultSessions || []).find(
            (s) => s.appointmentId === appointmentId && s.deletedAt === null
          );
      if (!tc) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Teleconsultation session not found.' });
        return;
      }
      if (tc.hospitalId !== hospitalId) {
        res.status(403).json({ code: 'CROSS_HOSPITAL_DENIED', message: 'Teleconsultation does not belong to this hospital.' });
        return;
      }
      if (claims.isPatientPortal) {
        const result = resolveDoctorMeeting({
          hospitalId,
          tenantId: claims.tenantId,
          branchId: tc.branchId,
          doctorId: tc.doctorId,
          teleconsultId: tc.id,
          appointmentId: tc.appointmentId,
          actorRole: 'patient',
          actorUserId: claims.sub,
          actorName: claims.email,
          patientId: claims.patientId,
          origin: getOriginForLinks(req),
        });
        res.status(result.status).json(result);
        return;
      }
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok) {
        res.status(403).json({ code: 'FORBIDDEN', message: ctx.message });
        return;
      }
      const actorRole = ctx.isOwnerOrAdmin ? 'admin' : ctx.isDoctor ? 'doctor' : 'reception';
      if (
        actorRole === 'doctor' &&
        tc.branchId &&
        ctx.allowedBranchIds.size > 0 &&
        !ctx.allowedBranchIds.has(tc.branchId)
      ) {
        res.status(403).json({ code: 'CROSS_BRANCH_DENIED', message: 'You do not have access to this branch consultation.' });
        return;
      }
      if (actorRole === 'reception' && !ctx.canManageLinks) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Reception cannot reveal the raw doctor Google Meet link without permission. Share the secure patient join link instead.' });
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
        origin: getOriginForLinks(req),
      });
      res.status(result.status).json(result);
    });

    // POST doctor starts consultation & admits waiting patient (enforces no simultaneous patient overlap)
    app.post('/api/v1/telemedicine/consultations/start', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const teleconsultId = String(req.body?.teleconsultId || '').trim();
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok) {
        res.status(403).json({ code: 'FORBIDDEN', message: ctx.message });
        return;
      }
      const tc = (serverDb.teleconsultSessions || []).find(
        (s) =>
          s.deletedAt === null &&
          s.tenantId === ctx.tenantId &&
          (s.id === teleconsultId || s.appointmentId === teleconsultId)
      );
      if (!tc) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Teleconsultation session not found.' });
        return;
      }
      if (tc.hospitalId !== hospitalId) {
        res.status(403).json({ code: 'CROSS_HOSPITAL_DENIED', message: 'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.' });
        return;
      }
      if (tc.branchId && ctx.allowedBranchIds.size > 0 && !ctx.allowedBranchIds.has(tc.branchId)) {
        res.status(403).json({ code: 'CROSS_BRANCH_DENIED', message: 'You do not have access to start a consultation in this branch.' });
        return;
      }
      const actorDoctorIds = new Set<string>([claims.sub]);
      for (const emp of serverDb.hrEmployees || []) {
        if (emp.tenantId !== ctx.tenantId || emp.deletedAt !== null) continue;
        if (emp.linkedUserId === claims.sub) actorDoctorIds.add(emp.id);
        else if (emp.id === claims.sub && emp.linkedUserId) actorDoctorIds.add(emp.linkedUserId);
      }
      const apptForStart = (serverDb.appointments || []).find(
        (a) => a.id === tc.appointmentId && a.tenantId === ctx.tenantId && a.deletedAt === null
      );
      const isAssignedDoctorForStart =
        ctx.isDoctor &&
        (actorDoctorIds.has(tc.doctorId) || (apptForStart?.doctorId ? actorDoctorIds.has(apptForStart.doctorId) : false));
      if (!isAssignedDoctorForStart) {
        console.warn('[teleconsult-auth]', {
          appointmentFound: Boolean(apptForStart),
          consultationFound: true,
          activeRole: ctx.roleCode,
          doctorProfileResolved: ctx.isDoctor,
          patientProfileResolved: false,
          assignedDoctorMatches: false,
          linkedPatientMatches: false,
          tenantMatches: true,
          allowed: false,
          reason: ctx.isDoctor ? 'assigned_doctor_mismatch' : 'non_doctor_start',
        });
        res.status(403).json({
          code: 'FORBIDDEN',
          message: 'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.',
        });
        return;
      }
      if (tc.status === 'cancelled' || tc.status === 'completed' || tc.status === 'no_show') {
        res.status(410).json({ code: 'SESSION_CLOSED', message: `Cannot start a ${tc.status.replace('_', ' ')} consultation.` });
        return;
      }
      const doctorManualCfg = findDoctorMeetingConfig(hospitalId, ctx.tenantId, tc.doctorId, tc.branchId);
      const isReusableManualMeet = Boolean(doctorManualCfg || tc.videoProvider === 'google_meet_manual');
      const otherActiveTc = isReusableManualMeet
        ? findOtherActiveConsultationForDoctor(ctx.tenantId, hospitalId, tc.doctorId, tc.id)
        : undefined;
      if (otherActiveTc) {
        res.status(409).json({
          code: 'PREVIOUS_CONSULTATION_ACTIVE',
          message: `Please complete your currently active consultation (${otherActiveTc.patientName} · ${otherActiveTc.roomCode || otherActiveTc.appointmentId}) before admitting the next patient to your Google Meet room.`,
          activeConsultation: {
            id: otherActiveTc.id,
            appointmentId: otherActiveTc.appointmentId,
            patientName: otherActiveTc.patientName,
            roomCode: otherActiveTc.roomCode,
            scheduledDate: otherActiveTc.scheduledDate,
            slotTime: otherActiveTc.slotTime,
            startedAt: otherActiveTc.startedAt || otherActiveTc.doctorJoinedAt || otherActiveTc.updatedAt,
          },
        });
        return;
      }
      const ts = new Date().toISOString();
      const meeting = resolveDoctorMeeting({
        hospitalId,
        tenantId: ctx.tenantId,
        branchId: tc.branchId,
        doctorId: tc.doctorId,
        teleconsultId: tc.id,
        appointmentId: tc.appointmentId,
        actorRole: 'doctor',
        actorUserId: claims.sub,
        actorName: getActorName(claims),
        origin: getOriginForLinks(req),
      });

      // Strict gate: NEVER transition to in_consultation or unlock waiting room if doctor's Google Meet link is missing, disabled, or invalid!
      if (meeting.provider === 'google_meet_manual' && (!meeting.ok || !meeting.meetingUrl)) {
        tc.meetingRoomStatus = meeting.state === 'disabled' ? 'disabled' : 'room_pending';
        tc.meetingProviderStatus = 'not_configured';
        tc.meetingProviderError = meeting.message;
        tc.updatedAt = ts;
        tc.version = (tc.version || 1) + 1;
        persistServerState('consultation-start-blocked', new Set([ctx.tenantId]), false);
        const errorCode =
          meeting.state === 'disabled'
            ? 'DOCTOR_MEETING_DISABLED'
            : meeting.state === 'forbidden'
              ? 'FORBIDDEN'
              : 'DOCTOR_MEETING_NOT_CONFIGURED';
        res.status(meeting.status || 422).json({
          ok: false,
          code: errorCode,
          message: meeting.message,
          meeting,
        });
        return;
      }

      const wasAlreadyInProgress = tc.status === 'in_consultation';
      const wasPatientWaiting = tc.status === 'patient_waiting';
      tc.status = 'in_consultation';
      tc.doctorJoinedAt = tc.doctorJoinedAt || ts;
      tc.startedAt = tc.startedAt || ts;
      if (meeting.provider === 'google_meet_manual' && meeting.ok && meeting.meetingUrl) {
        const encryptedLatest = encryptMeetingUrl(meeting.meetingUrl, getOtpHashSecret());
        tc.videoProvider = 'google_meet_manual';
        tc.meetingUrl = meeting.meetingUrl;
        tc.consultJoinUrl = meeting.meetingUrl;
        tc.meetingUrlEncrypted = encryptedLatest;
        tc.doctorMeetingConfigId = meeting.configId;
        tc.meetingProviderStatus = 'created';
        tc.meetingProviderError = undefined;
        tc.roomLastError = undefined;
        tc.meetingRoomStatus = 'ready';
        // Seamlessly upgrade any existing active opaque patient token for this session to google_meet_manual
        const hospRec = serverIntegrations[hospitalId];
        if (hospRec?.consultJoinTokens?.length) {
          let tokenUpdated = false;
          const nowMs = Date.now();
          for (const tok of hospRec.consultJoinTokens) {
            if (
              tok.teleconsultId === tc.id &&
              !tok.revokedAt &&
              Date.parse(tok.expiresAt) > nowMs &&
              tok.doctorId === tc.doctorId
            ) {
              tok.provider = 'google_meet_manual';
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
        tc.meetingProviderStatus = 'created';
        tc.meetingProviderError = undefined;
        tc.roomLastError = undefined;
        tc.meetingRoomStatus = 'ready';
      } else {
        tc.meetingRoomStatus = 'room_pending';
      }
      tc.updatedAt = ts;
      tc.version = (tc.version || 1) + 1;
      const appt = (serverDb.appointments || []).find((a) => a.id === tc.appointmentId && a.tenantId === ctx.tenantId);
      if (appt) {
        appt.status = 'in_consultation';
        appt.consultStartedAt = appt.consultStartedAt || ts;
      }
      appendServerAudit(
        { userId: claims.sub, userName: getActorName(claims), actorRole: 'doctor', tenantId: ctx.tenantId, hospitalId, branchId: tc.branchId },
        'update',
        'telemedicine',
        tc.id,
        wasAlreadyInProgress
          ? `Doctor rejoined consultation Google Meet room for ${tc.roomCode}`
          : `Doctor started consultation and admitted patient for ${tc.roomCode}`
      );
      persistServerState('consultation-start', new Set([ctx.tenantId]), false);
      res.json({
        ok: true,
        teleconsultId: tc.id,
        appointmentId: tc.appointmentId,
        doctorId: tc.doctorId,
        status: tc.status,
        doctorStarted: true,
        rejoined: wasAlreadyInProgress,
        patientWasWaiting: wasPatientWaiting,
        meeting,
      });
    });

    // POST authorized consultation completion (explicit doctor/admin action; preserves clinical records, Rx, billing & history)
    app.post('/api/v1/telemedicine/consultations/complete', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const teleconsultId = String(req.body?.teleconsultId || '').trim();
      const notes = String(req.body?.notes || '').trim();
      if (!teleconsultId) {
        res.status(400).json({ code: 'TELECONSULT_ID_REQUIRED', message: 'teleconsultId is required.' });
        return;
      }
      const ctx = getDoctorLinkAccessContext(claims, hospitalId);
      if (!ctx.ok) {
        res.status(403).json({ code: 'FORBIDDEN', message: ctx.message });
        return;
      }
      const tc = (serverDb.teleconsultSessions || []).find(
        (s) => (s.id === teleconsultId || s.appointmentId === teleconsultId) && s.deletedAt === null
      );
      if (!tc) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Teleconsultation session not found.' });
        return;
      }
      if (tc.tenantId !== ctx.tenantId || tc.hospitalId !== hospitalId) {
        res.status(403).json({ code: 'CROSS_HOSPITAL_DENIED', message: 'Consultation does not belong to this hospital.' });
        return;
      }
      if (tc.branchId && ctx.allowedBranchIds.size > 0 && !ctx.allowedBranchIds.has(tc.branchId)) {
        res.status(403).json({ code: 'CROSS_BRANCH_DENIED', message: 'You do not have access to complete a consultation in this branch.' });
        return;
      }
      const actorDoctorIds = new Set<string>([claims.sub]);
      for (const emp of serverDb.hrEmployees || []) {
        if (emp.tenantId !== ctx.tenantId || emp.deletedAt !== null) continue;
        if (emp.linkedUserId === claims.sub) actorDoctorIds.add(emp.id);
        else if (emp.id === claims.sub && emp.linkedUserId) actorDoctorIds.add(emp.linkedUserId);
      }
      const apptForComplete = (serverDb.appointments || []).find(
        (a) => a.id === tc.appointmentId && a.tenantId === ctx.tenantId && a.deletedAt === null
      );
      const isAssignedDoc =
        actorDoctorIds.has(tc.doctorId) ||
        (apptForComplete?.doctorId ? actorDoctorIds.has(apptForComplete.doctorId) : false);
      const isHospitalAdmin = ctx.roleCode === 'hospital_owner' || ctx.roleCode === 'hospital_admin' || claims.isSuperAdmin;
      if (!isAssignedDoc && !isHospitalAdmin) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only the assigned doctor or hospital administrator can complete this consultation.' });
        return;
      }
      if (tc.status === 'cancelled' || tc.status === 'no_show') {
        res.status(409).json({ code: 'INVALID_STATUS', message: `Cannot complete a ${tc.status.replace('_', ' ')} consultation.` });
        return;
      }
      const ts = new Date().toISOString();
      const alreadyCompleted = tc.status === 'completed';
      if (!alreadyCompleted) {
        tc.status = 'completed';
        tc.endedAt = tc.endedAt || ts;
        tc.recordingEnabled = false;
        const startMs = tc.startedAt ? Date.parse(tc.startedAt) : NaN;
        if (!Number.isNaN(startMs)) {
          tc.durationMinutes = Math.max(1, Math.round((Date.now() - startMs) / 60000));
        }
        if (notes) tc.outcomeNotes = notes;
        tc.updatedAt = ts;
        tc.version = (tc.version || 1) + 1;
        const appt = (serverDb.appointments || []).find((a) => a.id === tc.appointmentId && a.tenantId === ctx.tenantId);
        if (appt && appt.status !== 'completed') {
          appt.status = 'completed';
          appt.completedAt = appt.completedAt || ts;
          appt.updatedAt = ts;
          appt.version = (appt.version || 1) + 1;
        }
        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: ctx.roleCode, tenantId: ctx.tenantId, hospitalId, branchId: tc.branchId },
          'update',
          'telemedicine',
          tc.id,
          `Completed teleconsultation ${tc.roomCode || tc.id}${notes ? ` — ${notes}` : ''}`
        );
        persistServerState('consultation-complete', new Set([ctx.tenantId]), false);
      }
      res.json({
        ok: true,
        teleconsultId: tc.id,
        appointmentId: tc.appointmentId,
        status: tc.status,
        endedAt: tc.endedAt,
        durationMinutes: tc.durationMinutes,
        alreadyCompleted,
      });
    });

    // --- Built-in Zero-Login WebRTC Signaling (ephemeral, strictly authorized, zero-PHI) ---
    type RtcSignalType = 'offer' | 'answer' | 'ice' | 'leave' | 'heartbeat';
    interface RtcPeerState {
      peerId: string;
      peerSecret: string;
      role: 'doctor' | 'patient';
      displayName: string;
      lastSeenMs: number;
    }
    interface RtcSignalEvent {
      seq: number;
      fromPeerId: string;
      fromRole: 'doctor' | 'patient';
      toPeerId?: string;
      type: RtcSignalType;
      payload: unknown;
      atMs: number;
    }
    interface RtcRoomState {
      roomKey: string;
      peers: Map<string, RtcPeerState>;
      events: RtcSignalEvent[];
      seq: number;
      updatedMs: number;
    }
    const RTC_ICE_SERVERS = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ];
    const rtcRooms = new Map<string, RtcRoomState>();
    const pruneRtcRooms = (nowMs = Date.now()) => {
      for (const [k, room] of rtcRooms.entries()) {
        for (const [pid, p] of room.peers.entries()) {
          if (nowMs - p.lastSeenMs > 45_000) room.peers.delete(pid);
        }
        room.events = room.events.filter((ev) => nowMs - ev.atMs < 90_000).slice(-250);
        if (room.peers.size === 0 && nowMs - room.updatedMs > 10 * 60_000) {
          rtcRooms.delete(k);
        }
      }
    };
    const getOrCreateRtcRoom = (roomKey: string): RtcRoomState => {
      let room = rtcRooms.get(roomKey);
      if (!room) {
        room = { roomKey, peers: new Map(), events: [], seq: 0, updatedMs: Date.now() };
        rtcRooms.set(roomKey, room);
      }
      return room;
    };
    const authorizeRtcParticipant = (
      claims: AuthClaims,
      teleconsultId: string,
      hospitalIdHint?: string
    ):
      | {
          ok: true;
          roomKey: string;
          tc: NonNullable<typeof serverDb.teleconsultSessions>[number];
          role: 'doctor' | 'patient';
          displayName: string;
        }
      | { ok: false; status: number; code: string; message: string } => {
      const tc = (serverDb.teleconsultSessions || []).find(
        (s) => s.deletedAt === null && (s.id === teleconsultId || s.appointmentId === teleconsultId)
      );
      if (!tc) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Teleconsultation session not found.' };
      }
      if (hospitalIdHint && tc.hospitalId !== hospitalIdHint) {
        return {
          ok: false,
          status: 403,
          code: 'CROSS_HOSPITAL_DENIED',
          message: 'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.',
        };
      }
      if (tc.status === 'cancelled' || tc.status === 'completed' || tc.status === 'no_show') {
        return {
          ok: false,
          status: 410,
          code: 'SESSION_CLOSED',
          message: `This consultation is ${tc.status.replace('_', ' ')} and cannot be joined.`,
        };
      }
      if (claims.isPatientPortal) {
        if (tc.tenantId !== claims.tenantId) {
          return {
            ok: false,
            status: 403,
            code: 'FORBIDDEN',
            message: 'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.',
          };
        }
        const primary = (serverDb.patients || []).find(
          (p) => p.id === claims.patientId && p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId
        );
        const mob10 = normalizeIndianMobile(primary?.mobile || claims.patientMobile || '').mobile10;
        const targetPat = (serverDb.patients || []).find(
          (p) => p.id === tc.patientId && p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId
        );
        const matchesFamily = Boolean(
          primary &&
            targetPat &&
            (targetPat.id === primary.id || (mob10 && normalizeIndianMobile(targetPat.mobile || '').mobile10 === mob10))
        );
        if (!matchesFamily || !targetPat) {
          return {
            ok: false,
            status: 403,
            code: 'FORBIDDEN',
            message: 'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.',
          };
        }
        if (targetPat.ageYears < 18) {
          const hasConsent =
            Boolean(targetPat.guardianName?.trim()) &&
            (serverDb.consents || []).some(
              (c) =>
                c.tenantId === claims.tenantId &&
                c.patientId === targetPat.id &&
                (c.consentType === 'treatment' || c.consentType === 'data_sharing') &&
                c.status === 'active' &&
                c.deletedAt === null
            );
          if (!hasConsent) {
            return {
              ok: false,
              status: 403,
              code: 'GUARDIAN_CONSENT_REQUIRED',
              message: 'Active guardian consent is required before joining this minor patient consultation.',
            };
          }
        }
        return {
          ok: true,
          roomKey: `${tc.tenantId}:${tc.id}`,
          tc,
          role: 'patient',
          displayName: targetPat.fullName || 'Patient',
        };
      }
      const ctx = getDoctorLinkAccessContext(claims, tc.hospitalId);
      if (!ctx.ok || tc.tenantId !== ctx.tenantId) {
        return {
          ok: false,
          status: 403,
          code: 'FORBIDDEN',
          message: 'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.',
        };
      }
      const actorDoctorIds = new Set<string>([claims.sub]);
      for (const emp of serverDb.hrEmployees || []) {
        if (emp.tenantId !== ctx.tenantId || emp.deletedAt !== null) continue;
        if (emp.linkedUserId === claims.sub) actorDoctorIds.add(emp.id);
        else if (emp.id === claims.sub && emp.linkedUserId) actorDoctorIds.add(emp.linkedUserId);
      }
      const apptForRtc = (serverDb.appointments || []).find(
        (a) => a.id === tc.appointmentId && a.tenantId === ctx.tenantId && a.deletedAt === null
      );
      const isDocMatch =
        ctx.isDoctor &&
        (actorDoctorIds.has(tc.doctorId) || (apptForRtc?.doctorId ? actorDoctorIds.has(apptForRtc.doctorId) : false));
      if (!isDocMatch) {
        return {
          ok: false,
          status: 403,
          code: 'FORBIDDEN',
          message: 'You are not authorized to join this appointment. Please contact hospital reception if you believe this is an error.',
        };
      }
      return {
        ok: true,
        roomKey: `${tc.tenantId}:${tc.id}`,
        tc,
        role: 'doctor',
        displayName: getActorName(claims) || tc.doctorName || 'Doctor',
      };
    };

    const handleRtcJoin = (
      roomKey: string,
      role: 'doctor' | 'patient',
      displayName: string,
      res: Response,
      tc?: NonNullable<typeof serverDb.teleconsultSessions>[number]
    ) => {
      const nowMs = Date.now();
      pruneRtcRooms(nowMs);
      const room = getOrCreateRtcRoom(roomKey);
      // Replace any stale peer from same role so reconnects cleanly handshake
      for (const [existingId, p] of room.peers.entries()) {
        if (p.role === role && nowMs - p.lastSeenMs > 12_000) {
          room.peers.delete(existingId);
        }
      }
      const peerId = `${role === 'doctor' ? 'doc' : 'pat'}-${crypto.randomBytes(6).toString('hex')}`;
      const peerSecret = crypto.randomBytes(18).toString('base64url');
      room.peers.set(peerId, { peerId, peerSecret, role, displayName, lastSeenMs: nowMs });
      room.updatedMs = nowMs;
      if (tc) {
        const ts = new Date().toISOString();
        if (role === 'patient') {
          tc.patientJoinedAt = tc.patientJoinedAt || ts;
          if (tc.status === 'booked') tc.status = 'patient_waiting';
          tc.updatedAt = ts;
          tc.version = (tc.version || 1) + 1;
          persistServerState('rtc-patient-join', new Set([tc.tenantId]), false);
        } else if (role === 'doctor') {
          tc.doctorJoinedAt = tc.doctorJoinedAt || ts;
          if (tc.status === 'booked' || tc.status === 'patient_waiting') tc.status = 'in_consultation';
          tc.startedAt = tc.startedAt || ts;
          tc.updatedAt = ts;
          tc.version = (tc.version || 1) + 1;
          persistServerState('rtc-doctor-join', new Set([tc.tenantId]), false);
        }
      }
      const otherPeers = [...room.peers.values()]
        .filter((p) => p.peerId !== peerId)
        .map((p) => ({ peerId: p.peerId, role: p.role, displayName: p.displayName }));
      res.json({
        ok: true,
        peerId,
        peerSecret,
        role,
        displayName,
        iceServers: RTC_ICE_SERVERS,
        peers: otherPeers,
        lastSeq: room.seq,
        sessionStatus: tc?.status || 'in_consultation',
      });
    };

    const handleRtcSignal = (roomKey: string, req: Request, res: Response) => {
      const nowMs = Date.now();
      pruneRtcRooms(nowMs);
      const room = rtcRooms.get(roomKey);
      if (!room) {
        res.status(404).json({ code: 'ROOM_NOT_FOUND', message: 'Video room session expired. Please reconnect.' });
        return;
      }
      const peerId = String(req.body?.peerId || '').trim();
      const peerSecret = String(req.body?.peerSecret || '').trim();
      const peer = room.peers.get(peerId);
      if (!peer || peer.peerSecret !== peerSecret) {
        res.status(403).json({ code: 'INVALID_PEER', message: 'Video room peer session invalid. Please reconnect.' });
        return;
      }
      peer.lastSeenMs = nowMs;
      room.updatedMs = nowMs;
      const type = String(req.body?.type || '').trim() as RtcSignalType;
      if (!['offer', 'answer', 'ice', 'leave', 'heartbeat'].includes(type)) {
        res.status(400).json({ code: 'INVALID_SIGNAL', message: 'Unsupported signal type.' });
        return;
      }
      if (type === 'leave') {
        room.peers.delete(peerId);
      }
      if (type !== 'heartbeat') {
        room.seq += 1;
        const toPeerId = typeof req.body?.toPeerId === 'string' && req.body.toPeerId.trim() ? req.body.toPeerId.trim() : undefined;
        room.events.push({
          seq: room.seq,
          fromPeerId: peerId,
          fromRole: peer.role,
          toPeerId,
          type,
          payload: req.body?.payload ?? null,
          atMs: nowMs,
        });
        if (room.events.length > 300) room.events = room.events.slice(-250);
      }
      res.json({ ok: true, seq: room.seq });
    };

    const handleRtcPoll = (roomKey: string, req: Request, res: Response, sessionStatus?: string) => {
      const nowMs = Date.now();
      pruneRtcRooms(nowMs);
      const room = rtcRooms.get(roomKey);
      if (!room) {
        res.status(404).json({ code: 'ROOM_NOT_FOUND', message: 'Video room session expired. Please reconnect.' });
        return;
      }
      const peerId = String(req.query.peerId || '').trim();
      const peerSecret = String(req.header('x-rtc-peer-secret') || req.query.peerSecret || '').trim();
      const since = Math.max(0, Number(req.query.since) || 0);
      const peer = room.peers.get(peerId);
      if (!peer || peer.peerSecret !== peerSecret) {
        res.status(403).json({ code: 'INVALID_PEER', message: 'Video room peer session invalid. Please reconnect.' });
        return;
      }
      peer.lastSeenMs = nowMs;
      room.updatedMs = nowMs;
      const events = room.events.filter(
        (ev) => ev.seq > since && ev.fromPeerId !== peerId && (!ev.toPeerId || ev.toPeerId === peerId)
      );
      const peers = [...room.peers.values()]
        .filter((p) => p.peerId !== peerId)
        .map((p) => ({ peerId: p.peerId, role: p.role, displayName: p.displayName }));
      const doctorOnline = [...room.peers.values()].some((p) => p.role === 'doctor');
      const patientOnline = [...room.peers.values()].some((p) => p.role === 'patient');
      res.json({
        ok: true,
        events,
        peers,
        doctorOnline,
        patientOnline,
        lastSeq: room.seq,
        sessionStatus: sessionStatus || 'in_consultation',
      });
    };

    app.post('/api/v1/telemedicine/rtc/:teleconsultId/join', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const auth = authorizeRtcParticipant(
        claims,
        String(req.params.teleconsultId || '').trim(),
        String(req.body?.hospitalId || '').trim() || undefined
      );
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      handleRtcJoin(auth.roomKey, auth.role, auth.displayName, res, auth.tc);
    });

    app.post('/api/v1/telemedicine/rtc/:teleconsultId/signal', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const auth = authorizeRtcParticipant(
        claims,
        String(req.params.teleconsultId || '').trim(),
        String(req.body?.hospitalId || '').trim() || undefined
      );
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      handleRtcSignal(auth.roomKey, req, res);
    });

    app.get('/api/v1/telemedicine/rtc/:teleconsultId/poll', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const auth = authorizeRtcParticipant(
        claims,
        String(req.params.teleconsultId || '').trim(),
        String(req.query.hospitalId || '').trim() || undefined
      );
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      handleRtcPoll(auth.roomKey, req, res, auth.tc.status);
    });

    // Patient-safe hospital-wise teleconsult doctor discovery (never exposes Google Meet URLs, emails, or internal config)
    app.get('/api/v1/patient/telemedicine/doctors', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const requestedHospitalId = String(req.query.hospitalId || '').trim() || undefined;
      const branchId = String(req.query.branchId || '').trim() || undefined;
      const department = String(req.query.department || '').trim() || undefined;

      const resolvedHospital = resolveAuthorizedPatientHospitalId(serverDb, claims, requestedHospitalId);
      if (!resolvedHospital.ok) {
        res.status(resolvedHospital.status).json({ code: 'FORBIDDEN', message: resolvedHospital.message });
        return;
      }
      const doctors = getHospitalTeleconsultDoctorsServer(serverDb, claims.tenantId, resolvedHospital.hospitalId, {
        branchId,
        department,
      });
      const allForDepts = department
        ? getHospitalTeleconsultDoctorsServer(serverDb, claims.tenantId, resolvedHospital.hospitalId, { branchId })
        : doctors;
      const departments = Array.from(new Set(allForDepts.map((d) => d.departmentName).filter(Boolean))).sort();
      res.json({
        ok: true,
        hospitalId: resolvedHospital.hospitalId,
        doctors,
        departments,
      });
    });

    // Patient-safe doctor slot availability computed on server against all booked sessions and leaves
    app.get('/api/v1/patient/telemedicine/slots', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const doctorId = String(req.query.doctorId || '').trim();
      const date = String(req.query.date || '').trim();
      const requestedHospitalId = String(req.query.hospitalId || '').trim() || undefined;
      const branchId = String(req.query.branchId || '').trim() || undefined;

      if (!doctorId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        res.status(400).json({ code: 'INVALID_QUERY', message: 'Valid doctorId and YYYY-MM-DD date are required.' });
        return;
      }
      const resolvedHospital = resolveAuthorizedPatientHospitalId(serverDb, claims, requestedHospitalId);
      if (!resolvedHospital.ok) {
        res.status(resolvedHospital.status).json({ code: 'FORBIDDEN', message: resolvedHospital.message });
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
        slots,
      });
    });

    // Patient-safe released laboratory reports endpoints (strict tenant, hospital, self/guardian & released-only gates)
    const buildServerHospitalMeta = (tenantId: string, hospitalId: string) => {
      const hosp = (serverDb.hospitals || []).find(
        (h) => h.id === hospitalId && h.tenantId === tenantId && h.deletedAt === null
      );
      if (!hosp) return undefined;
      const addr = hosp.address
        ? [hosp.address.line1, hosp.address.line2, hosp.address.city, hosp.address.state, hosp.address.pinCode]
            .filter(Boolean)
            .join(', ')
        : undefined;
      return {
        hospitalName: hosp.name,
        phone: hosp.phone,
        email: hosp.email,
        address: addr,
        letterhead: hosp.letterhead,
      };
    };

    const resolveAllowedPatientFamily = (claims: AuthClaims) => {
      const tid = claims.tenantId;
      const selfPatient = claims.patientId
        ? (serverDb.patients || []).find(
            (p) => p.id === claims.patientId && p.tenantId === tid && p.deletedAt === null && !p.mergedIntoPatientId
          )
        : undefined;
      const user = !selfPatient
        ? (serverDb.users || []).find((u) => u.id === claims.sub && u.tenantId === tid && u.deletedAt === null)
        : undefined;
      const mob10 = normalizeIndianMobile(selfPatient?.mobile || claims.patientMobile || user?.mobile || '').mobile10;
      const primary =
        selfPatient ??
        (mob10
          ? (serverDb.patients || []).find(
              (p) =>
                p.tenantId === tid &&
                p.deletedAt === null &&
                !p.mergedIntoPatientId &&
                normalizeIndianMobile(p.mobile || '').mobile10 === mob10
            )
          : undefined);
      if (!primary) return { primary: undefined, family: [] };
      const primaryMob10 = normalizeIndianMobile(primary.mobile || '').mobile10;
      const family = (serverDb.patients || []).filter(
        (p) =>
          p.tenantId === tid &&
          p.deletedAt === null &&
          !p.mergedIntoPatientId &&
          (p.id === primary.id || (Boolean(primaryMob10) && normalizeIndianMobile(p.mobile || '').mobile10 === primaryMob10))
      );
      return { primary, family };
    };

    const isMinorConsentBlockedServer = (tenantId: string, patient: { id: string; ageYears: number; guardianName?: string }) => {
      if (patient.ageYears >= 18) return false;
      const hasGuardian = Boolean(patient.guardianName?.trim());
      const hasActiveConsent = (serverDb.consents || []).some(
        (c) =>
          c.tenantId === tenantId &&
          c.patientId === patient.id &&
          (c.consentType === 'treatment' || c.consentType === 'data_sharing') &&
          c.status === 'active' &&
          c.deletedAt === null
      );
      return !hasGuardian || !hasActiveConsent;
    };

    app.get('/api/v1/patient/lab-reports', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const requestedPatientId = String(req.query.patientId || '').trim() || undefined;
      const requestedHospitalId = String(req.query.hospitalId || '').trim() || undefined;

      const { primary, family } = resolveAllowedPatientFamily(claims);
      if (!primary) {
        res.status(404).json({ code: 'PATIENT_NOT_FOUND', message: 'No linked patient profile found.' });
        return;
      }
      const activePatient = requestedPatientId ? family.find((p) => p.id === requestedPatientId) : primary;
      if (!activePatient) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'You are not authorized to view reports for this patient.' });
        return;
      }
      if (requestedHospitalId && activePatient.hospitalId && requestedHospitalId !== activePatient.hospitalId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'You are not authorized to view reports for this hospital.' });
        return;
      }
      const guardianConsentBlocked = isMinorConsentBlockedServer(claims.tenantId, activePatient);
      const reports = guardianConsentBlocked
        ? []
        : (serverDb.labReportVersions || [])
            .filter(
              (r) =>
                r.tenantId === claims.tenantId &&
                (!activePatient.hospitalId || !r.hospitalId || r.hospitalId === activePatient.hospitalId) &&
                r.patientId === activePatient.id &&
                String(r.status || '').toLowerCase() === 'released' &&
                r.deletedAt === null
            )
            .sort((a, b) => (b.releasedAt || b.createdAt).localeCompare(a.releasedAt || a.createdAt));

      res.json({
        ok: true,
        patientId: activePatient.id,
        hospitalId: activePatient.hospitalId,
        guardianConsentBlocked,
        count: reports.length,
        reports,
        hospitalMeta: buildServerHospitalMeta(claims.tenantId, activePatient.hospitalId),
      });
    });

    app.get('/api/v1/patient/lab-reports/:reportId', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const reportId = String(req.params.reportId || '').trim();
      const report = (serverDb.labReportVersions || []).find(
        (r) => r.id === reportId && r.deletedAt === null
      );
      if (!report) {
        res.status(404).json({ code: 'REPORT_NOT_FOUND', message: 'Lab report not found.' });
        return;
      }
      if (report.tenantId !== claims.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'You are not authorized to access this report.' });
        return;
      }
      if (String(report.status || '').toLowerCase() !== 'released') {
        res.status(403).json({ code: 'UNRELEASED_REPORT', message: 'This report has not been released yet.' });
        return;
      }
      const { family } = resolveAllowedPatientFamily(claims);
      const pat = family.find((p) => p.id === report.patientId);
      if (!pat) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'You are not authorized to access another patient report.' });
        return;
      }
      if (pat.hospitalId && report.hospitalId && report.hospitalId !== pat.hospitalId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Cross-hospital report access denied.' });
        return;
      }
      if (isMinorConsentBlockedServer(claims.tenantId, pat)) {
        res.status(403).json({ code: 'GUARDIAN_CONSENT_REQUIRED', message: 'Active guardian consent is required for minor reports.' });
        return;
      }
      res.json({
        ok: true,
        report,
        hospitalMeta: buildServerHospitalMeta(claims.tenantId, report.hospitalId),
      });
    });

    // Narrow patient-portal booking endpoint (keeps /api/v1/state/sync strictly blocked for patients)
    app.post('/api/v1/patient/teleconsultations/book', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Patient portal session required.' });
        return;
      }
      const patientId = String(req.body?.patientId || claims.patientId || '').trim();
      const doctorId = String(req.body?.doctorId || '').trim();
      const scheduledDate = String(req.body?.scheduledDate || '').trim();
      const slotTime = String(req.body?.slotTime || '').trim();
      const requestedHospitalId = String(req.body?.hospitalId || '').trim() || undefined;
      const chiefComplaint = String(req.body?.chiefComplaint || 'Video Teleconsultation from Portal').trim().slice(0, 300);
      if (!patientId || !doctorId || !/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate) || !/^\d{2}:\d{2}$/.test(slotTime)) {
        res.status(400).json({ code: 'INVALID_BOOKING', message: 'Select a doctor, date, and valid time slot.' });
        return;
      }
      const selfPat = (serverDb.patients || []).find(
        (p) => p.id === claims.patientId && p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId
      );
      const targetPat = (serverDb.patients || []).find(
        (p) => p.id === patientId && p.tenantId === claims.tenantId && p.deletedAt === null && !p.mergedIntoPatientId
      );
      const selfMob10 = normalizeIndianMobile(selfPat?.mobile || claims.patientMobile || '').mobile10;
      if (
        !selfPat ||
        !targetPat ||
        (targetPat.id !== selfPat.id && (!selfMob10 || normalizeIndianMobile(targetPat.mobile || '').mobile10 !== selfMob10))
      ) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'You can only book appointments for your own linked family profiles.' });
        return;
      }
      if (targetPat.ageYears < 18) {
        const hasConsent =
          Boolean(targetPat.guardianName?.trim()) &&
          (serverDb.consents || []).some(
            (c) =>
              c.tenantId === claims.tenantId &&
              c.patientId === targetPat.id &&
              (c.consentType === 'treatment' || c.consentType === 'data_sharing') &&
              c.status === 'active' &&
              c.deletedAt === null
          );
        if (!hasConsent) {
          res.status(403).json({ code: 'GUARDIAN_CONSENT_REQUIRED', message: 'Active guardian consent is required for minor patients.' });
          return;
        }
      }
      const resolvedHospital = resolveAuthorizedPatientHospitalId(
        serverDb,
        claims,
        requestedHospitalId || targetPat.hospitalId
      );
      if (!resolvedHospital.ok) {
        res.status(resolvedHospital.status).json({ code: 'FORBIDDEN', message: resolvedHospital.message });
        return;
      }
      if (!isDoctorActiveForTeleconsultServer(serverDb, claims.tenantId, doctorId)) {
        res.status(400).json({ code: 'DOCTOR_INACTIVE', message: 'Selected doctor is currently unavailable for teleconsultation.' });
        return;
      }
      const sch = (serverDb.teleconsultSchedules || []).find(
        (s) =>
          s.tenantId === claims.tenantId &&
          s.hospitalId === resolvedHospital.hospitalId &&
          s.doctorId === doctorId &&
          s.deletedAt === null &&
          s.isActive
      );
      if (!sch) {
        res.status(404).json({ code: 'SCHEDULE_NOT_FOUND', message: 'Selected doctor does not have an active online consultation schedule at this hospital.' });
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
        res.status(400).json({ code: 'INVALID_SLOT', message: `Slot ${slotTime} on ${scheduledDate} is not offered by this doctor.` });
        return;
      }
      // Idempotency guard: if the same patient already has an active appointment with this doctor/date/slot, return it directly.
      const existingSamePatient = (serverDb.teleconsultSessions || []).find(
        (s) =>
          s.tenantId === claims.tenantId &&
          s.patientId === targetPat.id &&
          s.doctorId === doctorId &&
          s.scheduledDate === scheduledDate &&
          s.slotTime === slotTime &&
          s.deletedAt === null &&
          s.status !== 'cancelled' &&
          s.status !== 'no_show'
      );
      if (existingSamePatient) {
        const existingAppt = (serverDb.appointments || []).find(
          (a) => a.id === existingSamePatient.appointmentId && a.tenantId === claims.tenantId && a.deletedAt === null
        );
        res.status(200).json({ ok: true, reused: true, teleconsult: existingSamePatient, appointment: existingAppt });
        return;
      }

      const existingConflict = (serverDb.teleconsultSessions || []).some(
        (s) =>
          s.tenantId === claims.tenantId &&
          s.doctorId === doctorId &&
          s.scheduledDate === scheduledDate &&
          s.slotTime === slotTime &&
          s.deletedAt === null &&
          s.status !== 'cancelled' &&
          s.status !== 'no_show'
      );
      if (existingConflict) {
        res.status(409).json({ code: 'SLOT_TAKEN', message: `Slot ${slotTime} on ${scheduledDate} is already booked. Please choose another slot.` });
        return;
      }
      const ts = new Date().toISOString();
      const teleconsultId = `tele-${crypto.randomBytes(6).toString('hex')}`;
      const appointmentId = `apt-${crypto.randomBytes(6).toString('hex')}`;
      const roomCode = `TELE-${(sch.branchId || 'HOSP').replace('br-', '').toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
      const appt: NonNullable<typeof serverDb.appointments>[number] = {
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
        source: 'portal',
        visitType: 'follow_up',
        appointmentType: 'teleconsultation',
        status: 'booked',
        chiefComplaint,
        bookedAt: ts,
        createdAt: ts,
        createdBy: claims.sub,
        updatedAt: ts,
        updatedBy: claims.sub,
        version: 1,
        deletedAt: null,
      };
      const tc: NonNullable<typeof serverDb.teleconsultSessions>[number] = {
        id: teleconsultId,
        tenantId: claims.tenantId,
        hospitalId: sch.hospitalId,
        branchId: sch.branchId,
        appointmentId,
        appointmentType: 'teleconsultation',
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
        bookingSource: 'portal',
        chiefComplaint,
        status: 'booked',
        serviceId: sch.teleconsultServiceId,
        feePaise: sch.feePaise,
        paymentStatus: sch.feePaise === 0 ? 'paid' : 'pending',
        recordingEnabled: false,
        patientRecordingConsent: false,
        createdAt: ts,
        createdBy: claims.sub,
        updatedAt: ts,
        updatedBy: claims.sub,
        version: 1,
        deletedAt: null,
      };
      serverDb.appointments = [appt, ...(serverDb.appointments || [])];
      serverDb.teleconsultSessions = [tc, ...(serverDb.teleconsultSessions || [])];

      const hospVideoMode =
        serverIntegrations[sch.hospitalId]?.google?.videoProviderMode ||
        ((process.env.DEFAULT_VIDEO_PROVIDER || '').trim() as string) ||
        '';
      const prefersGoogleMeet = hospVideoMode === 'google_meet_manual' || hospVideoMode === 'google_meet';
      const doctorCfg = findDoctorMeetingConfig(sch.hospitalId, claims.tenantId, sch.doctorId, sch.branchId);
      const origin = getOriginForLinks(req);

      if (doctorCfg) {
        tc.videoProvider = 'google_meet_manual';
        tc.doctorMeetingConfigId = doctorCfg.id;
        if (doctorCfg.isActive) {
          const doctorUrl = decryptMeetingUrl(doctorCfg.meetingUrlEncrypted, getOtpHashSecret());
          const urlCheck = doctorUrl ? validateGoogleMeetUrl(doctorUrl) : { valid: false as const };
          if (urlCheck.valid && urlCheck.normalizedUrl) {
            const canonicalMeetUrl = urlCheck.normalizedUrl;
            const hospRec = serverIntegrations[sch.hospitalId] || { hospitalId: sch.hospitalId, tenantId: claims.tenantId };
            const existingTokens = hospRec.consultJoinTokens || [];
            const expiryHours = Math.max(1, Math.min(168, Number(hospRec.whatsapp?.consultLinkExpiryHours) || 24));
            const expiresAt = new Date(Date.now() + expiryHours * 60 * 60 * 1000).toISOString();
            const opaqueJoinToken = generateOpaqueConsultToken();
            const tokenHash = crypto.createHash('sha256').update(opaqueJoinToken, 'utf8').digest('hex');
            const encryptedUrl = encryptMeetingUrl(canonicalMeetUrl, getOtpHashSecret());
            existingTokens.push({
              id: `cjt-${crypto.randomUUID().slice(0, 12)}`,
              tokenHash,
              tenantId: claims.tenantId,
              hospitalId: sch.hospitalId,
              branchId: sch.branchId,
              teleconsultId: tc.id,
              appointmentId,
              patientId: targetPat.id,
              patientName: String(targetPat.fullName || 'Patient').trim().slice(0, 80),
              doctorId: sch.doctorId,
              doctorName: sch.doctorName,
              departmentName: normalizeDepartmentLabel(sch.departmentName || CANONICAL_TELEMEDICINE_LABEL),
              appointmentCode: roomCode,
              appointmentDate: scheduledDate,
              slotTime,
              provider: 'google_meet_manual',
              encryptedMeetingUrl: encryptedUrl,
              doctorMeetingConfigId: doctorCfg.id,
              recordingDisabledByDefault: true,
              expiresAt,
              createdAt: ts,
              auditEvents: [],
            });
            hospRec.consultJoinTokens = existingTokens.slice(-500);
            serverIntegrations[sch.hospitalId] = hospRec;
            writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));

            // One canonical Google Meet URL everywhere (Doctor Panel, Patient Portal, Reception, WhatsApp)
            tc.meetingUrl = canonicalMeetUrl;
            tc.meetingUrlEncrypted = encryptedUrl;
            tc.consultJoinUrl = canonicalMeetUrl;
            tc.linkVersion = 1;
            tc.meetingExpiresAt = expiresAt;
            tc.meetingProviderStatus = 'created';
            tc.meetingRoomStatus = 'ready';
          } else {
            tc.meetingRoomStatus = 'room_pending';
            tc.meetingProviderStatus = 'not_configured';
            tc.meetingProviderError = 'Doctor Google Meet link needs to be re-saved by hospital administration.';
          }
        } else {
          tc.meetingRoomStatus = 'disabled';
          tc.meetingProviderStatus = 'not_configured';
          tc.meetingProviderError = 'This doctor Google Meet link is currently disabled by hospital administration.';
        }
        persistServerState('patient-teleconsult-book', new Set([claims.tenantId]), false);
      } else if (prefersGoogleMeet) {
        // Strict rule: NEVER silently fall back from Google Meet to Jitsi when hospital is configured for Google Meet.
        tc.videoProvider = hospVideoMode === 'google_meet' ? 'google_meet' : 'google_meet_manual';
        tc.meetingRoomStatus = 'room_pending';
        tc.meetingProviderStatus = 'not_configured';
        tc.meetingProviderError =
          'Google Meet is not configured for this doctor yet. Please contact hospital reception to configure the meeting link.';
        persistServerState('patient-teleconsult-book', new Set([claims.tenantId]), false);
      } else {
        provisionUniqueJitsiRoomForSession({
          hospitalId: sch.hospitalId,
          tenantId: claims.tenantId,
          tc,
          appt,
          origin,
        });
      }

      appendServerAudit(
        { userId: claims.sub, userName: targetPat.fullName, actorRole: 'patient', tenantId: claims.tenantId, hospitalId: sch.hospitalId, branchId: sch.branchId },
        'create',
        'telemedicine',
        tc.id,
        `Patient booked teleconsultation ${tc.roomCode} with ${sch.doctorName} (${scheduledDate} ${slotTime})`
      );
      res.status(201).json({ ok: true, teleconsult: tc, appointment: appt });
    });

    app.post('/api/v1/integrations/google/create-meet', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const teleconsultId = String(req.body?.teleconsultId || '').trim();
      const summary = String(req.body?.summary || 'TAQVION Teleconsultation').trim();
      const description = String(req.body?.description || 'Online medical consultation').trim();
      const startIso = String(req.body?.startIso || new Date().toISOString());
      const durationMinutes = Math.max(5, Math.min(180, Number(req.body?.durationMinutes) || 20));
      const attendeeEmails = Array.isArray(req.body?.attendeeEmails)
        ? req.body.attendeeEmails.filter((e: unknown) => typeof e === 'string' && e.includes('@'))
        : [];

      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }

      // Accept either a live client OAuth Bearer token header or server-side stored refresh token
      let accessToken = String(req.headers['x-google-access-token'] || '').trim();
      const rec = serverIntegrations[hospitalId]?.google;
      const clientId = rec?.clientId || (process.env.GOOGLE_CLIENT_ID || '').trim();
      const clientSecret = rec?.clientSecret || (process.env.GOOGLE_CLIENT_SECRET || '').trim();
      const refreshToken = rec?.refreshToken || (process.env.GOOGLE_REFRESH_TOKEN || '').trim();
      const calendarId = rec?.calendarId || (process.env.GOOGLE_CALENDAR_ID || 'primary').trim() || 'primary';

      if (!accessToken) {
        if (!clientId || !clientSecret || !refreshToken) {
          res.status(422).json({
            code: 'GOOGLE_NOT_CONNECTED',
            message:
              'Google Calendar & Meet is not connected for this hospital. Add Google OAuth Client ID, Client Secret, and Refresh Token in Admin → Branding & Integrations (or env vars). Fake Meet links are never generated.',
          });
          return;
        }
        try {
          const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              client_id: clientId,
              client_secret: clientSecret,
              refresh_token: refreshToken,
              grant_type: 'refresh_token',
            }),
          });
          const tokenJson = (await tokenResp.json().catch(() => ({}))) as {
            access_token?: string;
            error_description?: string;
          };
          if (!tokenResp.ok || !tokenJson.access_token) {
            res.status(502).json({
              code: 'GOOGLE_AUTH_FAILED',
              message: tokenJson.error_description || 'Failed to exchange Google OAuth refresh token.',
            });
            return;
          }
          accessToken = tokenJson.access_token;
        } catch (err) {
          res.status(502).json({
            code: 'GOOGLE_AUTH_ERROR',
            message: err instanceof Error ? err.message : 'Network error reaching Google OAuth.',
          });
          return;
        }
      }

      const startMs = new Date(startIso).getTime();
      const validStart = Number.isNaN(startMs) ? new Date() : new Date(startMs);
      const validEnd = new Date(validStart.getTime() + durationMinutes * 60_000);
      const requestId = `hms-${teleconsultId || crypto.randomUUID()}-${Date.now()}`;

      try {
        const gResp = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?conferenceDataVersion=1`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              summary,
              description,
              start: { dateTime: validStart.toISOString() },
              end: { dateTime: validEnd.toISOString() },
              attendees: attendeeEmails.map((email: string) => ({ email })),
              conferenceData: {
                createRequest: {
                  requestId,
                  conferenceSolutionKey: { type: 'hangoutsMeet' },
                },
              },
            }),
          }
        );
        const eventJson = (await gResp.json().catch(() => ({}))) as {
          id?: string;
          hangoutLink?: string;
          conferenceData?: { conferenceId?: string; entryPoints?: { entryPointType?: string; uri?: string }[] };
          error?: { message?: string };
        };
        if (!gResp.ok) {
          res.status(502).json({
            code: 'GOOGLE_API_ERROR',
            message: eventJson?.error?.message || `Google Calendar API error (HTTP ${gResp.status})`,
          });
          return;
        }
        const meetingUrl =
          eventJson.hangoutLink ||
          eventJson.conferenceData?.entryPoints?.find((ep) => ep.entryPointType === 'video')?.uri;
        if (!meetingUrl) {
          res.status(502).json({
            code: 'GOOGLE_MEET_MISSING',
            message: 'Google Calendar event was created, but no Meet link was returned.',
          });
          return;
        }

        // Persist link on the teleconsult session in server DB
        const tc = (serverDb.teleconsultSessions || []).find((t) => t.id === teleconsultId && t.tenantId === access.tenantId);
        if (tc) {
          tc.videoProvider = 'google_meet';
          tc.meetingUrl = meetingUrl;
          tc.meetingId = eventJson.conferenceData?.conferenceId;
          tc.calendarEventId = eventJson.id;
          tc.meetingProviderStatus = 'created';
          tc.meetingProviderError = undefined;
          tc.updatedAt = new Date().toISOString();
          tc.version = (tc.version || 1) + 1;
          persistServerState('google-meet', new Set([access.tenantId]), false);
        }

        res.json({
          meetingUrl,
          meetingId: eventJson.conferenceData?.conferenceId,
          calendarEventId: eventJson.id || '',
          provider: 'google_meet',
        });
      } catch (err) {
        res.status(502).json({
          code: 'GOOGLE_API_ERROR',
          message: err instanceof Error ? err.message : 'Network error calling Google Calendar API.',
        });
      }
    });

    // Configurable VideoProvider endpoint: Google Meet, Jitsi Meet (opaque room), or validated manual HTTPS link
    app.post('/api/v1/telemedicine/meeting/generate', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        'telemedicine.create',
        'telemedicine.update',
        'appointments.create',
        'appointments.update',
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({
          code: 'FORBIDDEN',
          message: auth.message || 'Only authorized hospital staff can generate video meetings.',
        });
        return;
      }
      const access = { ok: true, tenantId: auth.tenantId };

      const teleconsultId = String(req.body?.teleconsultId || '').trim();
      const appointmentId = String(req.body?.appointmentId || teleconsultId || '').trim();
      const forceRegenerate = Boolean(req.body?.forceRegenerate);
      const rec = serverIntegrations[hospitalId]?.google;
      const tc = teleconsultId
        ? (serverDb.teleconsultSessions || []).find(
            (t) =>
              t.tenantId === access.tenantId &&
              t.deletedAt === null &&
              (t.id === teleconsultId || t.appointmentId === teleconsultId)
          )
        : undefined;
      if (tc && tc.hospitalId !== hospitalId) {
        res.status(403).json({
          code: 'CROSS_HOSPITAL_DENIED',
          message: 'Teleconsultation session does not belong to this hospital.',
        });
        return;
      }
      const linkedAppt = (serverDb.appointments || []).find(
        (a) => (a.id === appointmentId || (tc?.appointmentId && a.id === tc.appointmentId)) && a.tenantId === access.tenantId
      );
      if (linkedAppt && linkedAppt.hospitalId !== hospitalId) {
        res.status(403).json({
          code: 'CROSS_HOSPITAL_DENIED',
          message: 'Appointment does not belong to this hospital.',
        });
        return;
      }
      const linkCtx = getDoctorLinkAccessContext(claims, hospitalId);
      const targetBranchId = tc?.branchId || linkedAppt?.branchId || '';
      if (linkCtx.ok && !linkCtx.isOwnerOrAdmin && targetBranchId && linkCtx.allowedBranchIds.size > 0 && !linkCtx.allowedBranchIds.has(targetBranchId)) {
        res.status(403).json({
          code: 'CROSS_BRANCH_DENIED',
          message: 'You do not have access to generate a meeting for this branch.',
        });
        return;
      }
      const existingSessionStatus = tc?.status || linkedAppt?.status;
      if (
        existingSessionStatus === 'completed' ||
        existingSessionStatus === 'cancelled' ||
        existingSessionStatus === 'no_show'
      ) {
        res.status(410).json({
          code: 'SESSION_CLOSED',
          message: `Cannot generate or repair a video link for a ${existingSessionStatus.replace('_', ' ')} consultation.`,
        });
        return;
      }
      const assignedDoctorId = tc?.doctorId || linkedAppt?.doctorId || String(req.body?.doctorId || '').trim();
      const assignedBranchId = targetBranchId;
      const doctorManualCfg = assignedDoctorId
        ? findDoctorMeetingConfig(hospitalId, access.tenantId, assignedDoctorId, assignedBranchId)
        : undefined;
      const explicitProvider = String(req.body?.provider || '').trim() as VideoProviderType | '';
      const envVideoDefault = (process.env.VIDEO_PROVIDER || '').trim().toLowerCase();
      // Priority:
      // 1) Explicit caller provider (e.g. Reception explicitly choosing google_meet_manual)
      // 2) Assigned doctor's DoctorVideoMeetingConfig (even if disabled — NEVER silently fall back to Jitsi!)
      // 3) Hospital videoProviderMode setting
      // 4) Environment VIDEO_PROVIDER default or jitsi (no OAuth required!)
      const requestedProvider = (
        explicitProvider ||
        (doctorManualCfg ? 'google_meet_manual' : '') ||
        rec?.videoProviderMode ||
        (['google_meet_manual', 'google_meet', 'jitsi', 'manual', 'webrtc_ready'].includes(envVideoDefault) ? envVideoDefault : 'jitsi')
      ) as VideoProviderType;

      // Duplicate room prevention: reuse an existing valid room for the same teleconsult unless forceRegenerate is requested
      if (!forceRegenerate && requestedProvider !== 'manual' && teleconsultId) {
        const nowMs = Date.now();
        const existingActiveTok = [...(serverIntegrations[hospitalId]?.consultJoinTokens || [])]
          .reverse()
          .find(
            (tok) =>
              tok.teleconsultId === teleconsultId &&
              !tok.revokedAt &&
              Date.parse(tok.expiresAt) > nowMs &&
              (!explicitProvider || tok.provider === requestedProvider)
          );
        if (existingActiveTok && tc?.meetingProviderStatus === 'created') {
          if (requestedProvider === 'google_meet_manual') {
            const rawSavedUrl =
              (tc.meetingUrl && validateGoogleMeetUrl(tc.meetingUrl).valid ? tc.meetingUrl : '') ||
              decryptMeetingUrl(existingActiveTok.encryptedMeetingUrl, getOtpHashSecret()) ||
              (doctorManualCfg?.isActive ? decryptMeetingUrl(doctorManualCfg.meetingUrlEncrypted, getOtpHashSecret()) : '') ||
              '';
            const checked = rawSavedUrl ? validateGoogleMeetUrl(rawSavedUrl) : { valid: false as const };
            if (checked.valid && checked.normalizedUrl) {
              const canonicalMeetUrl = checked.normalizedUrl;
              // Repair any legacy internal HMS link stored on the appointment record to the exact Google Meet URL
              if (tc.meetingUrl !== canonicalMeetUrl || tc.consultJoinUrl !== canonicalMeetUrl || tc.meetingRoomStatus !== 'ready') {
                tc.meetingUrl = canonicalMeetUrl;
                tc.consultJoinUrl = canonicalMeetUrl;
                tc.meetingRoomStatus = 'ready';
                tc.updatedAt = new Date().toISOString();
                tc.version = (tc.version || 1) + 1;
                persistServerState('video-meeting-canonical-sync', new Set([access.tenantId]), false);
              }
              res.json({
                ok: true,
                provider: 'google_meet_manual',
                meetingId: tc.meetingId,
                meetingUrl: canonicalMeetUrl,
                maskedUrl: maskMeetingUrl(canonicalMeetUrl),
                doctorMeetingConfigId: existingActiveTok.doctorMeetingConfigId,
                calendarEventId: '',
                consultJoinUrl: canonicalMeetUrl,
                patientJoinUrl: canonicalMeetUrl,
                doctorJoinPath: `/teleconsult/doctor/${encodeURIComponent(teleconsultId || appointmentId)}`,
                status: 'READY',
                roomStatus: 'ready',
                expiresAt: existingActiveTok.expiresAt,
                recordingDisabledByDefault: true,
                reused: true,
              });
              return;
            }
          }
          if (tc?.meetingUrl) {
            const decrypted = decryptMeetingUrl(existingActiveTok.encryptedMeetingUrl, getOtpHashSecret());
            if (decrypted) {
              const isGoogleMeet =
                existingActiveTok.provider === 'google_meet' || existingActiveTok.provider === 'google_meet_manual';
              res.json({
                ok: true,
                provider: existingActiveTok.provider,
                meetingId: tc.meetingId,
                meetingUrl: decrypted,
                calendarEventId: tc.calendarEventId || '',
                consultJoinUrl: isGoogleMeet ? decrypted : tc.consultJoinUrl,
                patientJoinUrl: isGoogleMeet ? decrypted : undefined,
                status: 'READY',
                expiresAt: existingActiveTok.expiresAt,
                recordingDisabledByDefault: true,
                reused: true,
              });
              return;
            }
          }
        }
      }

      const summary = String(req.body?.summary || `TAQVION Video Consultation${appointmentId ? ` [${appointmentId}]` : ''}`).trim();
      const description = String(req.body?.description || 'Online medical consultation via TAQVION HMS').trim();
      const startIso = String(req.body?.startIso || new Date().toISOString());
      const durationMinutes = Math.max(5, Math.min(180, Number(req.body?.durationMinutes) || 20));
      const attendeeEmails = Array.isArray(req.body?.attendeeEmails)
        ? req.body.attendeeEmails.filter((e: unknown) => typeof e === 'string' && e.includes('@'))
        : [];

      let result: {
        ok: boolean;
        provider: VideoProviderType;
        meetingId?: string;
        meetingUrl?: string;
        calendarEventId?: string;
        doctorMeetingConfigId?: string;
        status: 'created' | 'failed' | 'not_configured';
        errorCode?: string;
        errorMessage?: string;
      };

      if (requestedProvider === 'google_meet_manual') {
        // Zero-API doctor-wise manual Google Meet mode: NEVER runs OAuth and NEVER falls back to hospital-wide link
        if (!assignedDoctorId || !doctorManualCfg) {
          result = {
            ok: false,
            provider: 'google_meet_manual',
            status: 'not_configured',
            errorCode: 'DOCTOR_MEETING_NOT_CONFIGURED',
            errorMessage: 'Google Meet link is not configured for this doctor.',
          };
        } else if (!doctorManualCfg.isActive) {
          result = {
            ok: false,
            provider: 'google_meet_manual',
            status: 'not_configured',
            errorCode: 'DOCTOR_MEETING_DISABLED',
            errorMessage: 'Google Meet link is currently disabled for this doctor.',
          };
        } else {
          const dec = decryptMeetingUrl(doctorManualCfg.meetingUrlEncrypted, getOtpHashSecret());
          const check = dec ? validateGoogleMeetUrl(dec) : { valid: false as const, reason: 'Unable to read stored Google Meet URL.' };
          if (!check.valid || !check.normalizedUrl) {
            result = {
              ok: false,
              provider: 'google_meet_manual',
              status: 'failed',
              errorCode: 'INVALID_DOCTOR_MEET_URL',
              errorMessage: check.reason || 'Configured Google Meet URL is invalid.',
            };
          } else {
            result = {
              ok: true,
              provider: 'google_meet_manual',
              meetingId: doctorManualCfg.id,
              meetingUrl: check.normalizedUrl,
              doctorMeetingConfigId: doctorManualCfg.id,
              status: 'created',
            };
          }
        }
      } else if (requestedProvider === 'manual') {
        const check = isAllowedManualMeetingUrl(String(req.body?.manualUrl || ''), rec?.jitsiBaseUrl);
        if (!check.valid || !check.normalizedUrl) {
          res.status(400).json({ code: 'INVALID_MEETING_URL', message: check.reason || 'Invalid meeting link.' });
          return;
        }
        result = {
          ok: true,
          provider: 'manual',
          meetingId: `manual-${crypto.randomBytes(6).toString('hex')}`,
          meetingUrl: check.normalizedUrl,
          status: 'created',
        };
      } else if (requestedProvider === 'jitsi' || requestedProvider === 'webrtc_ready') {
        if (requestedProvider === 'jitsi' && rec?.jitsiEnabled === false) {
          if (tc) {
            tc.roomRetryCount = (tc.roomRetryCount || 0) + 1;
            tc.roomLastError = 'Jitsi Meet is disabled for this hospital. Enable Jitsi Meet in Admin → Settings → Telemedicine.';
            tc.meetingProviderStatus = 'failed';
            tc.updatedAt = new Date().toISOString();
          }
          res.status(422).json({
            code: 'JITSI_DISABLED',
            provider: 'jitsi',
            message: 'Jitsi Meet is disabled for this hospital. Enable Jitsi Meet in Admin → Settings → Telemedicine.',
          });
          return;
        }
        result = createJitsiMeeting(
          { hospitalId, teleconsultId, appointmentId, summary, description, startIso, durationMinutes, attendeeEmails },
          rec?.jitsiBaseUrl
        );
      } else {
        const gClientIdCandidate = (rec?.clientId || (process.env.GOOGLE_CLIENT_ID || '').trim());
        if (gClientIdCandidate && gClientIdCandidate.includes('@')) {
          result = {
            ok: false,
            provider: 'google_meet',
            status: 'failed',
            errorCode: 'INVALID_OAUTH_CLIENT_ID',
            errorMessage: 'Google OAuth Client ID is invalid (it looks like an email address). Switch Video Provider to "Google Meet (Doctor-Wise Manual Links)" or Jitsi Meet in Admin settings to run without Google OAuth.',
          };
        } else {
          const liveAccessToken = String(req.headers['x-google-access-token'] || '').trim();
          result = await createGoogleMeetEvent(
            { hospitalId, teleconsultId, appointmentId, summary, description, startIso, durationMinutes, attendeeEmails },
            {
              clientId: gClientIdCandidate,
              clientSecret: rec?.clientSecret || (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
              refreshToken: rec?.refreshToken || (process.env.GOOGLE_REFRESH_TOKEN || '').trim(),
              calendarId: rec?.calendarId || (process.env.GOOGLE_CALENDAR_ID || 'primary').trim() || 'primary',
              liveAccessToken,
            }
          );
        }
      }

      if (!result.ok || !result.meetingUrl) {
        if (tc) {
          tc.meetingProviderStatus = result.status === 'not_configured' ? 'not_configured' : 'failed';
          tc.meetingRoomStatus = result.errorCode === 'DOCTOR_MEETING_DISABLED' ? 'disabled' : result.status === 'not_configured' ? 'room_pending' : 'not_configured';
          tc.meetingProviderError = result.errorMessage;
          tc.roomLastError = result.errorMessage;
          tc.roomRetryCount = (tc.roomRetryCount || 0) + 1;
          tc.updatedAt = new Date().toISOString();
          tc.version = (tc.version || 1) + 1;
          persistServerState('video-meeting-error', new Set([access.tenantId]), false);
        }
        res.status(result.status === 'not_configured' ? 422 : 502).json({
          code: result.errorCode || 'MEETING_CREATE_FAILED',
          provider: result.provider,
          message: result.errorMessage || 'Unable to create video meeting.',
        });
        return;
      }

      const encryptedUrl = encryptMeetingUrl(result.meetingUrl, getOtpHashSecret());
      const origin = getOriginForLinks(req);
      const ts = new Date().toISOString();
      const expiryHours = Math.max(1, Math.min(168, Number(serverIntegrations[hospitalId]?.whatsapp?.consultLinkExpiryHours) || 24));
      const expiresAt = new Date(Date.now() + expiryHours * 60 * 60 * 1000).toISOString();
      const isManualDoctorMeet = result.provider === 'google_meet_manual';
      const doctorJoinPath = `/teleconsult/doctor/${encodeURIComponent(teleconsultId || appointmentId)}`;

      // Store hashed opaque join token securely.
      // When repairing an eligible upcoming session to doctor-wise Google Meet (and the existing opaque token
      // is still active, unrevoked, unexpired, and belongs to the same teleconsult/hospital/doctor),
      // preserve that opaque token in-place so already-sent WhatsApp links continue working and now resolve to Google Meet.
      const hospRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      const existingTokens = hospRec.consultJoinTokens || [];
      const existingUrlToken = tc?.consultJoinUrl?.match(/\/(?:consult\/join|teleconsult\/patient)\/([A-Za-z0-9_-]+)/)?.[1] || '';
      const existingUrlHash = existingUrlToken
        ? crypto.createHash('sha256').update(existingUrlToken, 'utf8').digest('hex')
        : '';
      const nowMsForPreserve = Date.now();
      const canPreserveToken = Boolean(
        isManualDoctorMeet &&
          existingUrlToken &&
          existingUrlHash &&
          teleconsultId &&
          tc &&
          (tc.status === 'booked' || tc.status === 'patient_waiting' || tc.status === 'in_consultation')
      );
      const preservedTok = canPreserveToken
        ? existingTokens.find(
            (tok) =>
              tok.teleconsultId === teleconsultId &&
              tok.hospitalId === hospitalId &&
              tok.tenantId === access.tenantId &&
              tok.doctorId === assignedDoctorId &&
              !tok.revokedAt &&
              Date.parse(tok.expiresAt) > nowMsForPreserve &&
              tok.tokenHash.length === existingUrlHash.length &&
              crypto.timingSafeEqual(Buffer.from(tok.tokenHash, 'hex'), Buffer.from(existingUrlHash, 'hex'))
          )
        : undefined;

      let opaqueJoinToken: string;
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
          { at: ts, action: 'lookup', reason: 'repaired_to_google_meet_manual' },
        ];
      } else {
        opaqueJoinToken = generateOpaqueConsultToken();
        const tokenHash = crypto.createHash('sha256').update(opaqueJoinToken, 'utf8').digest('hex');
        for (const tok of existingTokens) {
          if (teleconsultId && tok.teleconsultId === teleconsultId && !tok.revokedAt) {
            tok.revokedAt = ts;
          }
        }
        const scheduledDate = tc?.scheduledDate || linkedAppt?.appointmentDate || ts.slice(0, 10);
        const slotTime = tc?.slotTime || linkedAppt?.slotTime || '09:00';
        const safePatientName = String(tc?.patientName || linkedAppt?.patientName || req.body?.patientName || 'Patient').trim().slice(0, 80);
        existingTokens.push({
          id: `cjt-${crypto.randomUUID().slice(0, 12)}`,
          tokenHash,
          tenantId: access.tenantId,
          hospitalId,
          branchId: tc?.branchId || linkedAppt?.branchId || '',
          teleconsultId: teleconsultId || appointmentId || `tc-${crypto.randomUUID().slice(0, 8)}`,
          appointmentId: appointmentId || tc?.appointmentId || '',
          patientId: tc?.patientId || linkedAppt?.patientId,
          patientName: safePatientName,
          doctorId: assignedDoctorId || tc?.doctorId || linkedAppt?.doctorId,
          doctorName: tc?.doctorName || linkedAppt?.doctorName || 'Consultant Doctor',
          departmentName: normalizeDepartmentLabel(tc?.departmentName || linkedAppt?.departmentName || CANONICAL_TELEMEDICINE_LABEL),
          appointmentCode: tc?.roomCode || (linkedAppt?.id ? linkedAppt.id.slice(-8).toUpperCase() : undefined) || appointmentId || 'CONSULT',
          appointmentDate: scheduledDate,
          slotTime,
          provider: result.provider,
          encryptedMeetingUrl: encryptedUrl,
          doctorMeetingConfigId: result.doctorMeetingConfigId,
          recordingDisabledByDefault: true,
          expiresAt,
          createdAt: ts,
          auditEvents: [],
        });
      }

      const legacyConsultJoinUrl = tokenPreserved && tc?.consultJoinUrl && !isManualDoctorMeet
        ? tc.consultJoinUrl
        : `${origin || ''}/consult/join/${opaqueJoinToken}`;
      const legacyPatientJoinUrl = `${origin || ''}/teleconsult/patient/${opaqueJoinToken}`;
      const isGoogleMeetProvider = result.provider === 'google_meet_manual' || result.provider === 'google_meet';
      // Single canonical appointment URL: for Google Meet, EVERY surface (Doctor, Patient Portal, Reception, WhatsApp)
      // MUST receive the exact selected doctor's configured Google Meet URL — NEVER the internal HMS waiting room URL.
      const canonicalJoinUrl = isGoogleMeetProvider ? result.meetingUrl : legacyConsultJoinUrl;
      const canonicalPatientJoinUrl = isGoogleMeetProvider ? result.meetingUrl : legacyPatientJoinUrl;

      // Keep bounded history per hospital (most recent 500 tokens)
      hospRec.consultJoinTokens = existingTokens.slice(-500);
      serverIntegrations[hospitalId] = hospRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));

      if (tc) {
        tc.videoProvider = result.provider;
        tc.meetingUrl = result.meetingUrl;
        tc.meetingUrlEncrypted = encryptedUrl;
        tc.doctorMeetingConfigId = result.doctorMeetingConfigId;
        tc.meetingRoomStatus = 'ready';
        tc.meetingId = result.meetingId;
        tc.calendarEventId = result.calendarEventId;
        tc.consultJoinUrl = canonicalJoinUrl;
        tc.linkVersion = (tc.linkVersion || 0) + 1;
        tc.meetingExpiresAt = preservedTok ? preservedTok.expiresAt : expiresAt;
        tc.meetingCancelledAt = undefined;
        tc.meetingProviderStatus = 'created';
        tc.meetingProviderError = undefined;
        tc.roomLastError = undefined;
        tc.updatedAt = ts;
        tc.version = (tc.version || 1) + 1;
        persistServerState('video-meeting', new Set([access.tenantId]), false);
      }

      res.json({
        ok: true,
        provider: result.provider,
        meetingId: result.meetingId,
        meetingUrl: result.meetingUrl,
        maskedUrl: isManualDoctorMeet ? maskMeetingUrl(result.meetingUrl) : undefined,
        doctorMeetingConfigId: result.doctorMeetingConfigId,
        calendarEventId: result.calendarEventId || '',
        consultJoinUrl: canonicalJoinUrl,
        patientJoinUrl: canonicalPatientJoinUrl,
        doctorJoinPath,
        status: 'READY',
        roomStatus: 'ready',
        expiresAt: preservedTok ? preservedTok.expiresAt : expiresAt,
        recordingDisabledByDefault: true,
        tokenPreserved,
        repairedFromProvider: tokenPreserved && previousProvider && previousProvider !== result.provider ? previousProvider : undefined,
      });
    });

    app.post('/api/v1/telemedicine/meeting/cancel', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        'telemedicine.update',
        'appointments.update',
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({
          code: 'FORBIDDEN',
          message: auth.message || 'Only authorized hospital staff can cancel video meetings.',
        });
        return;
      }
      const access = { ok: true, tenantId: auth.tenantId };
      const teleconsultId = String(req.body?.teleconsultId || '').trim();
      const tc = (serverDb.teleconsultSessions || []).find(
        (t) => t.id === teleconsultId && t.tenantId === access.tenantId
      );
      if (!tc) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Teleconsultation session not found.' });
        return;
      }
      if (tc.hospitalId !== hospitalId) {
        res.status(403).json({ code: 'CROSS_HOSPITAL_DENIED', message: 'Teleconsultation does not belong to this hospital.' });
        return;
      }
      if (tc.videoProvider === 'google_meet' && tc.calendarEventId) {
        const rec = serverIntegrations[hospitalId]?.google;
        await cancelGoogleMeetEvent(tc.calendarEventId, {
          clientId: rec?.clientId || (process.env.GOOGLE_CLIENT_ID || '').trim(),
          clientSecret: rec?.clientSecret || (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
          refreshToken: rec?.refreshToken || (process.env.GOOGLE_REFRESH_TOKEN || '').trim(),
          calendarId: rec?.calendarId || (process.env.GOOGLE_CALENDAR_ID || 'primary').trim() || 'primary',
        });
      }
      const ts = new Date().toISOString();
      const hospRec = serverIntegrations[hospitalId];
      if (hospRec?.consultJoinTokens) {
        for (const tok of hospRec.consultJoinTokens) {
          if (tok.teleconsultId === teleconsultId && !tok.revokedAt) {
            tok.revokedAt = ts;
            tok.auditEvents.push({ at: ts, action: 'lookup_denied', reason: 'cancelled_by_staff' });
          }
        }
        writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      }
      tc.meetingUrl = undefined;
      tc.meetingUrlEncrypted = undefined;
      tc.consultJoinUrl = undefined;
      tc.meetingCancelledAt = ts;
      tc.meetingProviderStatus = 'cancelled';
      tc.updatedAt = ts;
      tc.version = (tc.version || 1) + 1;
      persistServerState('video-meeting-cancel', new Set([access.tenantId]), false);
      res.json({ ok: true, status: 'cancelled' });
    });

    // Helper: lookup & validate an opaque /consult/join/:token record across hospitals
    const resolveConsultJoinToken = (rawToken: string) => {
      const cleaned = String(rawToken || '').trim();
      if (cleaned.length < 16) return null;
      const hashHex = crypto.createHash('sha256').update(cleaned, 'utf8').digest('hex');
      for (const [hospitalId, rec] of Object.entries(serverIntegrations)) {
        const tok = (rec.consultJoinTokens || []).find((t) =>
          t.tokenHash.length === hashHex.length &&
          crypto.timingSafeEqual(Buffer.from(t.tokenHash, 'hex'), Buffer.from(hashHex, 'hex'))
        );
        if (tok) {
          return { hospitalId, rec, tok };
        }
      }
      return null;
    };

    const evaluateConsultJoinAccess = (tok: ConsultJoinTokenRecord) => {
      const nowMs = Date.now();
      if (tok.revokedAt) {
        return { ok: false as const, status: 410, code: 'TOKEN_REVOKED', message: 'This consultation link has been cancelled or replaced.' };
      }
      const expMs = new Date(tok.expiresAt).getTime();
      if (Number.isNaN(expMs) || expMs <= nowMs) {
        return { ok: false as const, status: 410, code: 'TOKEN_EXPIRED', message: 'This consultation link has expired.' };
      }
      const tc = (serverDb.teleconsultSessions || []).find(
        (t) => t.id === tok.teleconsultId && t.tenantId === tok.tenantId && t.hospitalId === tok.hospitalId
      );
      if (tc && (tc.status === 'cancelled' || tc.status === 'completed' || tc.status === 'no_show' || tc.meetingProviderStatus === 'cancelled')) {
        return { ok: false as const, status: 410, code: 'SESSION_CLOSED', message: `This consultation is ${tc.status.replace('_', ' ')} and can no longer be joined.` };
      }
      const appt = (serverDb.appointments || []).find(
        (a) => a.id === tok.appointmentId && a.tenantId === tok.tenantId
      );
      if (appt && (appt.status === 'cancelled' || appt.status === 'completed' || appt.status === 'no_show')) {
        return { ok: false as const, status: 410, code: 'APPOINTMENT_CLOSED', message: `This appointment is ${appt.status.replace('_', ' ')} and can no longer be joined.` };
      }
      // Consultation time window check applies to reusable doctor-wise Google Meet links.
      // Unique per-appointment rooms (e.g. Jitsi) allow confirmed appointments to enter directly without time-window blocking.
      if (tok.provider === 'google_meet_manual') {
        const scheduledIso = `${tok.appointmentDate}T${tok.slotTime || '09:00'}:00+05:30`;
        const schedMs = new Date(scheduledIso).getTime();
        if (!Number.isNaN(schedMs)) {
          const earliestMs = schedMs - 24 * 60 * 60 * 1000;
          const latestMs = schedMs + 6 * 60 * 60 * 1000;
          // Skip future lock if doctor already started or session is live
          const isLive = tc?.status === 'in_consultation' || tc?.status === 'patient_waiting';
          if (!isLive && nowMs < earliestMs) {
            return {
              ok: false as const,
              status: 403,
              code: 'CONSULT_TOO_EARLY',
              message: `This consultation link is valid, but joining opens 24 hours before your scheduled appointment (${tok.appointmentDate} ${tok.slotTime}).`,
            };
          }
          if (!isLive && nowMs > latestMs) {
            return {
              ok: false as const,
              status: 403,
              code: 'OUTSIDE_CONSULT_WINDOW',
              message: `The joining window for this consultation (${tok.appointmentDate} ${tok.slotTime}) has ended. Please contact hospital reception.`,
            };
          }
        }
      }
      return { ok: true as const, tc, appt };
    };

    // Public Secure Join Gateway: metadata only (NEVER returns meetingUrl before consent!)
    app.get('/api/v1/public/consult/join/:token', (req, res) => {
      const found = resolveConsultJoinToken(String(req.params.token || ''));
      if (!found) {
        res.status(404).json({ code: 'INVALID_JOIN_TOKEN', message: 'Consultation join link is invalid or not found.' });
        return;
      }
      const { hospitalId, tok } = found;
      const ts = new Date().toISOString();
      const access = evaluateConsultJoinAccess(tok);
      if (!access.ok) {
        tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: 'lookup_denied', reason: access.code }];
        writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
        res.status(access.status).json({ code: access.code, message: access.message });
        return;
      }
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.tenantId === tok.tenantId);
      if (!hosp) {
        res.status(404).json({ code: 'HOSPITAL_NOT_FOUND', message: 'Hospital record not found.' });
        return;
      }
      tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: 'lookup' }];
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      const sessionStatus = access.tc?.status || 'booked';
      const apptStatus = access.appt?.status || (sessionStatus === 'completed' ? 'completed' : sessionStatus === 'cancelled' ? 'cancelled' : 'confirmed');
      const isManualDoctorMeet = tok.provider === 'google_meet_manual';
      const otherActive = isManualDoctorMeet && tok.doctorId
        ? hasOtherActiveConsultationForDoctor(tok.tenantId, hospitalId, tok.doctorId, tok.teleconsultId)
        : false;
      const doctorCfg = isManualDoctorMeet && tok.doctorId
        ? findDoctorMeetingConfig(hospitalId, tok.tenantId, tok.doctorId, tok.branchId)
        : undefined;
      const waitingReason = otherActive
        ? 'previous_consultation_active'
        : isManualDoctorMeet && (!doctorCfg || !doctorCfg.isActive)
          ? 'doctor_link_unavailable'
          : sessionStatus !== 'in_consultation'
            ? 'waiting_for_doctor'
            : undefined;
      const meetingReadyToJoin = isManualDoctorMeet
        ? sessionStatus === 'in_consultation' && !otherActive && Boolean(doctorCfg?.isActive)
        : true;
      res.json({
        ok: true,
        hospital: {
          id: hosp.id,
          name: hosp.name,
          phone: hosp.phone,
          logoDataUrl: hosp.letterhead?.logoDataUrl,
        },
        patientName: tok.patientName || access.tc?.patientName || access.appt?.patientName || 'Patient',
        doctorName: tok.doctorName,
        departmentName: tok.departmentName,
        appointmentDate: tok.appointmentDate,
        slotTime: tok.slotTime,
        appointmentCode: tok.appointmentCode,
        appointmentStatus: apptStatus,
        provider: tok.provider,
        sessionStatus,
        doctorJoined: Boolean(access.tc?.doctorJoinedAt || sessionStatus === 'in_consultation'),
        consultationEnded: sessionStatus === 'completed' || sessionStatus === 'cancelled',
        waitingForDoctor: !meetingReadyToJoin,
        waitingReason,
        meetingReadyToJoin,
        requiresConsent: true,
        consentAccepted: Boolean(tok.consentAcceptedAt),
        recordingDisabledByDefault: tok.recordingDisabledByDefault,
        expiresAt: tok.expiresAt,
      });
    });

    // Public Secure Join Gateway: record explicit informed consent & unlock decrypted provider URL ONLY when admission rules allow
    app.post('/api/v1/public/consult/join/:token/consent', (req, res) => {
      const found = resolveConsultJoinToken(String(req.params.token || ''));
      if (!found) {
        res.status(404).json({ code: 'INVALID_JOIN_TOKEN', message: 'Consultation join link is invalid or not found.' });
        return;
      }
      const { hospitalId, tok } = found;
      const ts = new Date().toISOString();
      const access = evaluateConsultJoinAccess(tok);
      if (!access.ok) {
        tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: 'lookup_denied', reason: access.code }];
        writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
        res.status(access.status).json({ code: access.code, message: access.message });
        return;
      }
      if (req.body?.consentAccepted !== true) {
        res.status(400).json({ code: 'CONSENT_REQUIRED', message: 'You must accept the informed consent before joining the video consultation.' });
        return;
      }
      const viewerName = String(req.body?.viewerName || '').trim().slice(0, 80) || undefined;
      tok.consentAcceptedAt = tok.consentAcceptedAt || ts;

      if (access.tc) {
        access.tc.patientJoinedAt = access.tc.patientJoinedAt || ts;
        if (access.tc.status === 'booked') {
          access.tc.status = 'patient_waiting';
        }
        access.tc.updatedAt = ts;
        access.tc.version = (access.tc.version || 1) + 1;
        persistServerState('patient-join', new Set([tok.tenantId]), false);
      }

      // Strict admission gate for reusable doctor-wise Google Meet links:
      // NEVER release the external Google Meet URL until the assigned doctor explicitly starts this consultation
      // AND no other patient is currently in consultation with the same doctor.
      if (tok.provider === 'google_meet_manual') {
        const currentCfg = tok.doctorId
          ? findDoctorMeetingConfig(hospitalId, tok.tenantId, tok.doctorId, tok.branchId)
          : undefined;
        if (!currentCfg || !currentCfg.isActive) {
          tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: 'lookup_denied', reason: 'doctor_link_unavailable', viewerName }];
          writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
          res.status(422).json({
            code: 'DOCTOR_MEETING_UNAVAILABLE',
            message: 'The doctor video consultation link is currently unavailable. Please contact hospital reception.',
          });
          return;
        }
        const otherActive = tok.doctorId
          ? hasOtherActiveConsultationForDoctor(tok.tenantId, hospitalId, tok.doctorId, tok.teleconsultId)
          : false;
        if (otherActive) {
          tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: 'consent_accepted', viewerName }];
          writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
          res.json({
            ok: true,
            provider: 'google_meet_manual',
            meetingReleased: false,
            waitingForDoctor: true,
            waitingReason: 'previous_consultation_active',
            message: 'You are in the HMS virtual waiting room. The doctor is finishing another consultation — your link will unlock once admitted.',
            recordingDisabledByDefault: true,
          });
          return;
        }
        if (access.tc && access.tc.status !== 'in_consultation') {
          tok.auditEvents = [...(tok.auditEvents || []).slice(-49), { at: ts, action: 'consent_accepted', viewerName }];
          writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
          res.json({
            ok: true,
            provider: 'google_meet_manual',
            meetingReleased: false,
            waitingForDoctor: true,
            waitingReason: 'waiting_for_doctor',
            message: 'Consent recorded. Please stay in the HMS virtual waiting room until your doctor starts the consultation and admits you.',
            recordingDisabledByDefault: true,
          });
          return;
        }
        const decryptedLatest = decryptMeetingUrl(currentCfg.meetingUrlEncrypted, getOtpHashSecret());
        if (!decryptedLatest) {
          res.status(500).json({ code: 'MEETING_UNAVAILABLE', message: 'Unable to unlock the consultation room. Please contact reception.' });
          return;
        }
        tok.auditEvents = [
          ...(tok.auditEvents || []).slice(-49),
          { at: ts, action: 'consent_accepted', viewerName },
          { at: ts, action: 'join_granted', viewerName },
        ];
        writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
        appendServerAudit(
          { userId: tok.patientId || 'guest', userName: viewerName || tok.patientName || 'Patient', actorRole: 'patient', tenantId: tok.tenantId, hospitalId, branchId: tok.branchId },
          'update',
          'telemedicine',
          tok.teleconsultId,
          `Patient access authorized to Google Meet room (${currentCfg.maskedUrl})`
        );
        res.json({
          ok: true,
          provider: 'google_meet_manual',
          meetingReleased: true,
          waitingForDoctor: false,
          meetingUrl: decryptedLatest,
          recordingDisabledByDefault: true,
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
          console.warn('[teleconsult-consent] Recovered non-manual room URL encryption after key rotation');
          persistServerState('video-meeting-reencrypt', new Set([tok.tenantId]), false);
        }
      }
      if (!meetingUrl) {
        res.status(500).json({ code: 'MEETING_UNAVAILABLE', message: 'Unable to unlock the consultation room. Please ask the doctor to regenerate the link.' });
        return;
      }
      tok.auditEvents = [
        ...(tok.auditEvents || []).slice(-49),
        { at: ts, action: 'consent_accepted', viewerName },
        { at: ts, action: 'join_granted', viewerName },
      ];
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      const doctorJoined = Boolean(access.tc?.doctorJoinedAt || access.tc?.status === 'in_consultation');
      res.json({
        ok: true,
        provider: tok.provider,
        meetingReleased: true,
        waitingForDoctor: !doctorJoined,
        meetingUrl,
        recordingDisabledByDefault: true,
      });
    });

    // Public Opaque Token WebRTC Signaling (requires accepted consent & active non-expired token)
    const authorizePublicRtcToken = (rawToken: string) => {
      const found = resolveConsultJoinToken(rawToken);
      if (!found) {
        return { ok: false as const, status: 404, code: 'INVALID_JOIN_TOKEN', message: 'Consultation join link is invalid or not found.' };
      }
      const { tok } = found;
      const access = evaluateConsultJoinAccess(tok);
      if (!access.ok) {
        return { ok: false as const, status: access.status, code: access.code, message: access.message };
      }
      if (!tok.consentAcceptedAt) {
        return {
          ok: false as const,
          status: 403,
          code: 'CONSENT_REQUIRED',
          message: 'Please accept the informed consent before joining the video consultation.',
        };
      }
      return {
        ok: true as const,
        roomKey: `${tok.tenantId}:${tok.teleconsultId}`,
        tok,
        tc: access.tc,
      };
    };

    app.post('/api/v1/public/consult/join/:token/rtc/join', (req, res) => {
      const auth = authorizePublicRtcToken(String(req.params.token || ''));
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      const displayName = String(req.body?.displayName || auth.tok.patientName || 'Patient').trim().slice(0, 60) || 'Patient';
      handleRtcJoin(auth.roomKey, 'patient', displayName, res, auth.tc);
    });

    app.post('/api/v1/public/consult/join/:token/rtc/signal', (req, res) => {
      const auth = authorizePublicRtcToken(String(req.params.token || ''));
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      handleRtcSignal(auth.roomKey, req, res);
    });

    app.get('/api/v1/public/consult/join/:token/rtc/poll', (req, res) => {
      const auth = authorizePublicRtcToken(String(req.params.token || ''));
      if (!auth.ok) {
        res.status(auth.status).json({ code: auth.code, message: auth.message });
        return;
      }
      handleRtcPoll(auth.roomKey, req, res, auth.tc?.status);
    });

    // Zero-API Click-to-WhatsApp share event tracking (honest statuses only — never falsely marks delivered/read)
    app.post('/api/v1/telemedicine/whatsapp-share-event', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        'telemedicine.create',
        'telemedicine.update',
        'appointments.create',
        'appointments.update',
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: auth.message || 'Access denied.' });
        return;
      }
      const allowedStatuses = [
        'message_prepared',
        'whatsapp_opened',
        'sharing_attempted',
        'manually_confirmed_sent',
      ] as const;
      const rawStatus = String(req.body?.status || 'whatsapp_opened').trim();
      const status = (allowedStatuses as readonly string[]).includes(rawStatus)
        ? (rawStatus as (typeof allowedStatuses)[number])
        : 'sharing_attempted';
      const teleconsultId = String(req.body?.teleconsultId || '').trim();
      const ts = new Date().toISOString();
      const tc = teleconsultId
        ? (serverDb.teleconsultSessions || []).find((t) => t.id === teleconsultId && t.tenantId === auth.tenantId)
        : undefined;
      if (tc && tc.hospitalId !== hospitalId) {
        res.status(403).json({ code: 'CROSS_HOSPITAL_DENIED', message: 'Teleconsultation does not belong to this hospital.' });
        return;
      }
      if (tc) {
        tc.whatsappShareStatus = status;
        tc.whatsappShareAttemptedAt = ts;
        tc.whatsappShareAttemptedBy = claims.sub;
        tc.updatedAt = ts;
        tc.version = (tc.version || 1) + 1;
        persistServerState('wa-share-event', new Set([auth.tenantId]), false);
      }
      res.json({
        ok: true,
        teleconsultId,
        whatsappShareStatus: status,
        whatsappShareAttemptedAt: ts,
        whatsappShareAttemptedBy: claims.sub,
      });
    });

    app.post('/api/v1/integrations/whatsapp', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin or Owner can configure WhatsApp.' });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }
      const ts = new Date().toISOString();
      const existing = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      const prev = existing.whatsapp;
      const incomingToken = String(req.body?.accessToken ?? '').trim();
      const incomingVerify = String(req.body?.webhookVerifyToken ?? '').trim();
      existing.whatsapp = {
        enabled: Boolean(req.body?.enabled),
        phoneNumberId: String(req.body?.phoneNumberId ?? prev?.phoneNumberId ?? '').trim(),
        businessAccountId: String(req.body?.businessAccountId ?? prev?.businessAccountId ?? '').trim(),
        apiVersion: String(req.body?.apiVersion ?? prev?.apiVersion ?? 'v21.0').trim() || 'v21.0',
        senderName: String(req.body?.senderName ?? prev?.senderName ?? '').trim(),
        receptionWhatsAppNumber: String(req.body?.receptionWhatsAppNumber ?? prev?.receptionWhatsAppNumber ?? '').trim(),
        accessToken: incomingToken || prev?.accessToken,
        webhookVerifyToken: incomingVerify || prev?.webhookVerifyToken,
        appSecret: String(req.body?.appSecret ?? '').trim() || prev?.appSecret,
        otpTemplateName: String(req.body?.otpTemplateName ?? prev?.otpTemplateName ?? '').trim() || prev?.otpTemplateName,
        templateLanguage: String(req.body?.templateLanguage ?? prev?.templateLanguage ?? 'en').trim() || 'en',
        consultLinkExpiryHours: Math.max(1, Math.min(168, Number(req.body?.consultLinkExpiryHours ?? prev?.consultLinkExpiryHours) || 24)),
        enableReminders: req.body?.enableReminders !== undefined ? Boolean(req.body.enableReminders) : (prev?.enableReminders !== false),
        enableCancellationAlerts:
          req.body?.enableCancellationAlerts !== undefined ? Boolean(req.body.enableCancellationAlerts) : (prev?.enableCancellationAlerts !== false),
        enableRescheduleAlerts:
          req.body?.enableRescheduleAlerts !== undefined ? Boolean(req.body.enableRescheduleAlerts) : (prev?.enableRescheduleAlerts !== false),
        allowManualResend: req.body?.allowManualResend !== undefined ? Boolean(req.body.allowManualResend) : (prev?.allowManualResend !== false),
        whatsappShareEnabled:
          req.body?.whatsappShareEnabled !== undefined ? Boolean(req.body.whatsappShareEnabled) : (prev?.whatsappShareEnabled !== false),
        videoConsultEnabled:
          req.body?.videoConsultEnabled !== undefined ? Boolean(req.body.videoConsultEnabled) : (prev?.videoConsultEnabled !== false),
        defaultCountryCode: String(req.body?.defaultCountryCode ?? prev?.defaultCountryCode ?? '+91').trim() || '+91',
        patientJoinBeforeMinutes: Math.max(5, Math.min(180, Number(req.body?.patientJoinBeforeMinutes ?? prev?.patientJoinBeforeMinutes) || 15)),
        doctorJoinBeforeMinutes: Math.max(5, Math.min(180, Number(req.body?.doctorJoinBeforeMinutes ?? prev?.doctorJoinBeforeMinutes) || 15)),
        allowReceptionJoin:
          req.body?.allowReceptionJoin !== undefined ? Boolean(req.body.allowReceptionJoin) : (prev?.allowReceptionJoin !== false),
        allowRescheduling:
          req.body?.allowRescheduling !== undefined ? Boolean(req.body.allowRescheduling) : (prev?.allowRescheduling !== false),
        enableWaitingRoom:
          req.body?.enableWaitingRoom !== undefined ? Boolean(req.body.enableWaitingRoom) : (prev?.enableWaitingRoom !== false),
        customShareTemplates: {
          ...(prev?.customShareTemplates || {}),
          ...(req.body?.customShareTemplates && typeof req.body.customShareTemplates === 'object' ? req.body.customShareTemplates : {}),
        },
        templates: {
          ...DEFAULT_WA_TEMPLATES,
          ...(prev?.templates || {}),
          ...(req.body?.templates && typeof req.body.templates === 'object' ? req.body.templates : {}),
        },
        updatedAt: ts,
      };
      serverIntegrations[hospitalId] = existing;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      res.json(buildPublicIntegrationConfig(hospitalId, access.tenantId));
    });

    app.post('/api/v1/integrations/whatsapp/test', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!isAdminClaims(claims)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Admin or Owner can test WhatsApp configuration.' });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }
      const pub = buildPublicIntegrationConfig(hospitalId, access.tenantId).whatsapp;
      if (!pub.enabled || !pub.hasAccessToken || !pub.phoneNumberId) {
        res.json({
          ok: false,
          status: 'not_configured',
          message: 'WhatsApp Business API is not configured. Please contact Hospital Administration.',
        });
        return;
      }
      res.json({
        ok: true,
        status: 'configured',
        message: `WhatsApp Cloud API configuration verified locally (Phone ID set, Token ••••${pub.tokenLast4}, Template Language: ${pub.templateLanguage}). Confirm template approval and webhook verification inside Meta Business Manager.`,
      });
    });

    app.get('/api/v1/telemedicine/whatsapp-status', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || '').trim();
      const appointmentId = String(req.query.appointmentId || '').trim();
      const teleconsultId = String(req.query.teleconsultId || '').trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        'telemedicine.view',
        'telemedicine.create',
        'telemedicine.update',
        'appointments.view',
        'appointments.create',
        'appointments.update',
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: auth.message || 'Access denied to this hospital.' });
        return;
      }
      const access = { ok: true, tenantId: auth.tenantId };
      const maskPhone = (p: string) => {
        const d = String(p || '').replace(/\D+/g, '');
        if (d.length < 4) return '••••';
        return `+${d.slice(0, 2)}${'•'.repeat(Math.max(2, d.length - 6))}${d.slice(-4)}`;
      };
      const logs = (serverDb.whatsappLogs || [])
        .filter(
          (l) =>
            l.tenantId === access.tenantId &&
            l.hospitalId === hospitalId &&
            l.deletedAt === null &&
            ((appointmentId && l.appointmentId === appointmentId) || (teleconsultId && l.teleconsultId === teleconsultId))
        )
        .slice(0, 20)
        .map((l) => ({
          id: l.id,
          maskedPhone: maskPhone(l.recipientPhone),
          templateName: l.templateName,
          templateKey: l.templateKey,
          status: l.status,
          providerMessageId: l.providerMessageId,
          attempts: l.attempts,
          lastError: l.lastError,
          technicalError: auth.isAdmin ? l.lastError : undefined,
          sentAt: l.lastAttemptAt || l.createdAt,
          deliveredAt: l.deliveredAt,
          readAt: l.readAt,
          sentBy: l.createdBy,
        }));
      res.json({ ok: true, logs });
    });

    app.get('/api/v1/integrations/whatsapp/logs', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || '').trim();
      const allowed = getAllowedTenantsForClaims(claims);
      const logs = (serverDb.whatsappLogs || []).filter((l) => {
        if (allowed && !allowed.has(l.tenantId)) return false;
        if (hospitalId && l.hospitalId !== hospitalId) return false;
        return l.deletedAt === null;
      });
      res.json({ logs: logs.slice(0, 150) });
    });

    app.post('/api/v1/integrations/whatsapp/send', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const auth = authorizeHospitalTelemedicineAction(claims, hospitalId, [
        'telemedicine.create',
        'telemedicine.update',
        'appointments.create',
        'appointments.update',
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: auth.message || 'Access denied to this hospital.' });
        return;
      }
      const access = { ok: true, tenantId: auth.tenantId };

      const allowedRoles = ['patient', 'doctor', 'reception', 'admin', 'staff', 'guest', 'external'];
      const templateKey = String(req.body?.templateKey || 'appointment_confirmation').trim();
      const rawRole = String(req.body?.recipientRole || 'patient').trim();
      const recipientRole = (allowedRoles.includes(rawRole) ? rawRole : 'external') as 'patient' | 'doctor';
      const recipientName = String(req.body?.recipientName || 'Recipient').trim();
      const recipientPhone = String(req.body?.recipientPhone || '').trim();
      const appointmentId = req.body?.appointmentId ? String(req.body.appointmentId).trim() : undefined;
      const teleconsultId = req.body?.teleconsultId ? String(req.body.teleconsultId).trim() : undefined;
      const rawVars = req.body?.variables && typeof req.body.variables === 'object' ? (req.body.variables as Record<string, string>) : {};
      const variables: Record<string, string> = { ...rawVars };
      const isResend = Boolean(req.body?.isResend);
      const explicitConsent = req.body?.consentConfirmed;
      if (explicitConsent === false) {
        res.status(400).json({
          code: 'CONSENT_REQUIRED',
          message: 'Patient WhatsApp opt-in consent is required before sending notifications.',
        });
        return;
      }

      if (!isValidWhatsAppE164(normalizePhoneE164(recipientPhone))) {
        res.status(400).json({
          code: 'INVALID_WHATSAPP_NUMBER',
          message: 'Please provide a valid WhatsApp mobile number with country code (E.164 format).',
        });
        return;
      }

      // Cross-hospital ownership check for referenced teleconsultation / appointment
      const linkedTc = teleconsultId
        ? (serverDb.teleconsultSessions || []).find((t) => t.id === teleconsultId && t.deletedAt === null)
        : undefined;
      if (linkedTc && (linkedTc.tenantId !== access.tenantId || linkedTc.hospitalId !== hospitalId)) {
        res.status(403).json({ code: 'CROSS_HOSPITAL_DENIED', message: 'Teleconsultation does not belong to this hospital.' });
        return;
      }
      const linkedAppt = appointmentId
        ? (serverDb.appointments || []).find((a) => a.id === appointmentId && a.deletedAt === null)
        : undefined;
      if (linkedAppt && (linkedAppt.tenantId !== access.tenantId || (linkedAppt.hospitalId && linkedAppt.hospitalId !== hospitalId))) {
        res.status(403).json({ code: 'CROSS_HOSPITAL_DENIED', message: 'Appointment does not belong to this hospital.' });
        return;
      }

      // Attach valid active consultation join link from server when omitted (before hospitalName so order stays canonical)
      if (!variables.meetingUrl && linkedTc && (templateKey === 'video_consultation_confirmation' || templateKey === 'join_teleconsultation')) {
        const directMeetUrl =
          linkedTc.meetingUrl && validateGoogleMeetUrl(linkedTc.meetingUrl).valid
            ? validateGoogleMeetUrl(linkedTc.meetingUrl).normalizedUrl
            : '';
        if (directMeetUrl) {
          variables.meetingUrl = directMeetUrl;
        } else if (linkedTc.videoProvider !== 'google_meet_manual' && linkedTc.consultJoinUrl) {
          variables.meetingUrl = linkedTc.consultJoinUrl;
        }
      }
      // Resolve hospitalName authoritatively on backend so Reception never needs hospitals.view permission
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      if (hosp?.name) {
        variables.hospitalName = hosp.name;
      }

      const rec = serverIntegrations[hospitalId];
      if (isResend && !auth.isAdmin && rec?.whatsapp?.allowManualResend === false) {
        res.status(403).json({
          code: 'RESEND_DISABLED',
          message: 'Manual resend is disabled by Hospital Administration.',
        });
        return;
      }

      if (!serverDb.whatsappLogs) serverDb.whatsappLogs = [];
      const idempotencyKey = `${hospitalId}:${appointmentId || teleconsultId || recipientPhone}:${templateKey}:${recipientRole}`;
      if (!isResend) {
        const existing = serverDb.whatsappLogs.find(
          (l) => l.idempotencyKey === idempotencyKey && (l.status === 'sent' || l.status === 'delivered' || l.status === 'read')
        );
        if (existing) {
          res.json({
            log: existing,
            accepted: true,
            delivered: existing.status === 'delivered' || existing.status === 'read',
            deduplicated: true,
            message: 'Appointment message was already submitted to WhatsApp.',
          });
          return;
        }
      }

      const templateName = rec?.whatsapp?.templates?.[templateKey] || DEFAULT_WA_TEMPLATES[templateKey] || templateKey;
      const messagePreview = formatPreviewMessage(templateKey, variables);
      const ts = new Date().toISOString();

      const result = await executeWhatsAppCloudSend(hospitalId, {
        templateKey,
        templateName,
        recipientName,
        recipientPhone,
        messagePreview,
        variables,
      });

      const logEntry = {
        id: `wa-${crypto.randomUUID().slice(0, 10)}`,
        tenantId: access.tenantId,
        hospitalId,
        branchId: req.body?.branchId ? String(req.body.branchId) : undefined,
        idempotencyKey,
        templateKey: templateKey as HmsDatabase['whatsappLogs'] extends (infer U)[] | undefined ? U extends { templateKey: infer K } ? K : never : never,
        templateName,
        recipientRole: recipientRole as 'patient' | 'doctor',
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
        deletedAt: null,
      };
      serverDb.whatsappLogs.unshift(logEntry as NonNullable<HmsDatabase['whatsappLogs']>[number]);
      if (serverDb.whatsappLogs.length > 500) {
        serverDb.whatsappLogs = serverDb.whatsappLogs.slice(0, 500);
      }
      persistServerState('whatsapp', new Set([access.tenantId]), false);
      res.json({
        log: logEntry,
        accepted: result.ok,
        delivered: false, // Never mark delivered merely because the API accepted the request; wait for verified webhook
        message: result.ok
          ? 'Appointment message successfully submitted to WhatsApp.'
          : result.error || 'Message could not be sent. Please verify the WhatsApp configuration or retry.',
      });
    });

    app.post('/api/v1/integrations/whatsapp/retry/:logId', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const logId = String(req.params.logId || '').trim();
      const log = (serverDb.whatsappLogs || []).find((l) => l.id === logId && l.deletedAt === null);
      if (!log) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Notification log not found.' });
        return;
      }
      const auth = authorizeHospitalTelemedicineAction(claims, log.hospitalId, [
        'telemedicine.create',
        'telemedicine.update',
        'appointments.create',
        'appointments.update',
      ]);
      if (!auth.ok || !auth.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: auth.message || 'Access denied.' });
        return;
      }
      const access = { ok: true, tenantId: auth.tenantId };
      if (!auth.isAdmin && serverIntegrations[log.hospitalId]?.whatsapp?.allowManualResend === false) {
        res.status(403).json({ code: 'RESEND_DISABLED', message: 'Manual resend is disabled by Hospital Administration.' });
        return;
      }
      if ((log.attempts || 0) >= 3) {
        res.status(429).json({ code: 'MAX_RETRIES', message: 'Maximum 3 delivery attempts reached.' });
        return;
      }
      const result = await executeWhatsAppCloudSend(log.hospitalId, {
        templateKey: log.templateKey,
        templateName: log.templateName,
        recipientName: log.recipientName,
        recipientPhone: log.recipientPhone,
        messagePreview: log.messagePreview,
      });
      const ts = new Date().toISOString();
      log.attempts = (log.attempts || 0) + 1;
      log.status = result.status;
      log.providerMessageId = result.providerMessageId ?? log.providerMessageId;
      log.lastError = result.error;
      log.lastAttemptAt = ts;
      log.updatedAt = ts;
      log.version = (log.version || 1) + 1;
      persistServerState('whatsapp-retry', new Set([access.tenantId]), false);
      res.json({
        log,
        accepted: result.ok,
        delivered: false,
        message: result.ok
          ? 'Appointment message successfully submitted to WhatsApp.'
          : result.error || 'Message could not be sent. Please verify the WhatsApp configuration or retry.',
      });
    });

    // Meta WhatsApp Webhook verification
    app.get('/api/v1/webhooks/whatsapp', (req, res) => {
      const mode = String(req.query['hub.mode'] || '');
      const verifyToken = String(req.query['hub.verify_token'] || '');
      const challenge = String(req.query['hub.challenge'] || '');
      const expectedEnv = (process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '').trim();
      const matchesHospital = Object.values(serverIntegrations).some(
        (rec) => rec.whatsapp?.webhookVerifyToken && rec.whatsapp.webhookVerifyToken === verifyToken
      );
      if (mode === 'subscribe' && verifyToken && (verifyToken === expectedEnv || matchesHospital)) {
        res.status(200).send(challenge);
        return;
      }
      res.status(403).send('Verification failed');
    });

    // Meta WhatsApp delivery status webhook (signature verified when WHATSAPP_APP_SECRET is set)
    app.post('/api/v1/webhooks/whatsapp', (req, res) => {
      const envAppSecret = normalizeEnvValue(process.env.WHATSAPP_APP_SECRET);
      const hospAppSecret = Object.values(serverIntegrations).find((r) => r.whatsapp?.appSecret)?.whatsapp?.appSecret;
      const appSecret = envAppSecret || hospAppSecret || '';
      if (appSecret) {
        const rawBody = (req as Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body || {});
        const sigHeader = String(req.headers['x-hub-signature-256'] || '');
        if (!verifyMetaWebhookSignature(rawBody, sigHeader, appSecret)) {
          safeOtpLog('warn', 'whatsapp_webhook_rejected', { reason: 'invalid_signature' });
          res.status(401).json({ code: 'INVALID_SIGNATURE', message: 'Invalid WhatsApp webhook signature.' });
          return;
        }
      }

      try {
        const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
        let touchedDb = false;
        let touchedOtp = false;
        const ts = new Date().toISOString();
        for (const entry of entries) {
          const changes = Array.isArray(entry?.changes) ? entry.changes : [];
          for (const ch of changes) {
            const statuses = Array.isArray(ch?.value?.statuses) ? ch.value.statuses : [];
            for (const st of statuses) {
              const msgId = String(st?.id || '');
              const state = String(st?.status || '');
              if (!msgId || !['sent', 'delivered', 'read', 'failed'].includes(state)) continue;

              const log = (serverDb.whatsappLogs || []).find((l) => l.providerMessageId === msgId);
              if (log) {
                log.status = state as 'sent' | 'delivered' | 'read' | 'failed';
                if (state === 'delivered') log.deliveredAt = ts;
                if (state === 'read') log.readAt = ts;
                if (state === 'failed') {
                  log.lastError = st?.errors?.[0]?.title || st?.errors?.[0]?.message || 'Delivery failed';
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
          persistServerState('whatsapp-webhook', null, false);
        }
        if (touchedOtp) {
          persistOtpState();
        }
      } catch {
        // Always acknowledge verified webhook with 200 to prevent Meta retry storm
      }
      res.sendStatus(200);
    });

    // =========================================================================
    // UNIVERSAL PUBLIC BOOKING, TRACKING, WHATSAPP ANY-NUMBER & GUEST TELEMEDICINE
    // =========================================================================

    const logAndSendUniversalWhatsApp = async (input: {
      hospitalId: string;
      tenantId: string;
      branchId?: string;
      templateKey: string;
      recipientRole: 'patient' | 'doctor' | 'reception' | 'admin' | 'staff' | 'guest' | 'external';
      recipientName: string;
      recipientPhone: string;
      appointmentId?: string;
      teleconsultId?: string;
      variables: Record<string, string>;
      actorId: string;
      forceSend?: boolean;
    }) => {
      if (!serverDb.whatsappLogs) serverDb.whatsappLogs = [];
      const normalizedPhone = normalizePhoneE164(input.recipientPhone);
      const idempotencyKey = `${input.hospitalId}:${input.appointmentId || input.teleconsultId || normalizedPhone}:${input.templateKey}:${input.recipientRole}:${normalizedPhone}`;
      if (!input.forceSend) {
        const existing = serverDb.whatsappLogs.find(
          (l) => l.idempotencyKey === idempotencyKey && (l.status === 'sent' || l.status === 'delivered' || l.status === 'read')
        );
        if (existing) return { log: existing, delivered: true, deduplicated: true };
      }

      const rec = serverIntegrations[input.hospitalId];
      const templateName = rec?.whatsapp?.templates?.[input.templateKey] || DEFAULT_WA_TEMPLATES[input.templateKey] || input.templateKey;
      const messagePreview = formatPreviewMessage(input.templateKey, input.variables);
      const ts = new Date().toISOString();

      const result = await executeWhatsAppCloudSend(input.hospitalId, {
        templateKey: input.templateKey,
        templateName,
        recipientName: input.recipientName,
        recipientPhone: normalizedPhone,
        messagePreview,
        variables: input.variables,
      });

      const logEntry = {
        id: `wa-${crypto.randomUUID().slice(0, 10)}`,
        tenantId: input.tenantId,
        hospitalId: input.hospitalId,
        branchId: input.branchId,
        idempotencyKey,
        templateKey: input.templateKey as NonNullable<HmsDatabase['whatsappLogs']>[number]['templateKey'],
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
        deletedAt: null,
      };
      serverDb.whatsappLogs.unshift(logEntry as NonNullable<HmsDatabase['whatsappLogs']>[number]);
      if (serverDb.whatsappLogs.length > 500) {
        serverDb.whatsappLogs = serverDb.whatsappLogs.slice(0, 500);
      }
      persistServerState('whatsapp-universal', new Set([input.tenantId]), false);
      return { log: logEntry, delivered: result.ok, deduplicated: false };
    };

    // Authenticated staff route: send approved WhatsApp template to ANY valid E.164 WhatsApp number
    app.post('/api/v1/integrations/whatsapp/send-any', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId || !isHospitalStaffClaims(claims, hospitalId)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only authorized hospital staff can send universal WhatsApp notifications.' });
        return;
      }

      const recipientPhone = String(req.body?.recipientPhone || '').trim();
      const normalized = normalizePhoneE164(recipientPhone);
      if (!isValidWhatsAppE164(normalized)) {
        res.status(400).json({
          code: 'INVALID_PHONE',
          message: 'Enter a valid WhatsApp number with country code (e.g. +919876543210, 7–15 digits).',
        });
        return;
      }
      if (req.body?.consentConfirmed !== true) {
        res.status(400).json({
          code: 'CONSENT_REQUIRED',
          message: 'Recipient WhatsApp messaging consent must be confirmed before sending.',
        });
        return;
      }

      const allowedRoles = ['patient', 'doctor', 'reception', 'admin', 'staff', 'guest', 'external'] as const;
      const rawRole = String(req.body?.recipientRole || 'external').trim();
      const recipientRole = (allowedRoles as readonly string[]).includes(rawRole)
        ? (rawRole as (typeof allowedRoles)[number])
        : 'external';
      const templateKey = String(req.body?.templateKey || 'appointment_confirmation').trim();
      const recipientName = String(req.body?.recipientName || 'Recipient').trim();
      const variables =
        req.body?.variables && typeof req.body.variables === 'object'
          ? (req.body.variables as Record<string, string>)
          : {};

      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
      const result = await logAndSendUniversalWhatsApp({
        hospitalId,
        tenantId: access.tenantId,
        branchId: req.body?.branchId ? String(req.body.branchId) : undefined,
        templateKey,
        recipientRole,
        recipientName,
        recipientPhone: `+${normalized}`,
        appointmentId: req.body?.appointmentId ? String(req.body.appointmentId).trim() : undefined,
        teleconsultId: req.body?.teleconsultId ? String(req.body.teleconsultId).trim() : undefined,
        variables: {
          hospitalName: hosp?.name || 'Hospital',
          hospitalPhone: hosp?.phone || '',
          ...variables,
        },
        actorId: claims.sub,
        forceSend: true,
      });

      res.json(result);
    });

    // Public: list non-PHI doctors, departments, and open slots for a hospital
    app.get('/api/v1/public/hospitals/:hospitalId/doctors', (req, res) => {
      const hospitalId = String(req.params.hospitalId || '').trim();
      const dateStr = String(req.query.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      if (!hosp) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Hospital not found.' });
        return;
      }

      const branches = (serverDb.branches || []).filter(
        (b) => b.tenantId === hosp.tenantId && b.hospitalId === hosp.id && b.deletedAt === null && b.isActive
      );
      const roleIds = new Set(
        (serverDb.roles || [])
          .filter((r) => r.tenantId === hosp.tenantId && r.deletedAt === null && (r.code === 'doctor' || r.code === 'resident'))
          .map((r) => r.id)
      );
      const docUserIds = new Set(
        (serverDb.memberships || [])
          .filter((m) => m.tenantId === hosp.tenantId && m.hospitalId === hosp.id && m.deletedAt === null && m.isActive && m.roleIds.some((rid) => roleIds.has(rid)))
          .map((m) => m.userId)
      );

      const defaultSlots = ['09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00'];
      const doctors = (serverDb.users || [])
        .filter((u) => u.deletedAt === null && u.isActive && docUserIds.has(u.id))
        .map((doc) => {
          const opdSch = (serverDb.doctorSchedules || []).find(
            (s) => s.tenantId === hosp.tenantId && s.doctorId === doc.id && s.deletedAt === null && s.isActive
          );
          const teleSch = (serverDb.teleconsultSchedules || []).find(
            (s) => s.tenantId === hosp.tenantId && s.doctorId === doc.id && s.deletedAt === null && s.isActive
          );
          const bookedSlots = new Set(
            (serverDb.appointments || [])
              .filter(
                (a) =>
                  a.tenantId === hosp.tenantId &&
                  a.doctorId === doc.id &&
                  a.appointmentDate === dateStr &&
                  a.deletedAt === null &&
                  a.status !== 'cancelled'
              )
              .map((a) => a.slotTime)
          );
          const slots = defaultSlots.map((time) => ({ time, available: !bookedSlots.has(time) }));
          const rawDept = opdSch?.departmentName || teleSch?.departmentName || doc.departmentName || 'General Medicine';
          const normalizedDept = normalizeDepartmentLabel(rawDept);
          const hasOnlineSchedule = Boolean(teleSch && teleSch.isActive);
          const supportsOnline = hasOnlineSchedule || Boolean(opdSch);
          const ineligibilityReason = !supportsOnline
            ? 'No active OPD or video consultation schedule configured.'
            : !hasOnlineSchedule
              ? 'Available for clinic visits; enable a Telemedicine schedule for dedicated online slots.'
              : undefined;
          return {
            doctorId: doc.id,
            fullName: doc.fullName,
            departmentName: normalizedDept,
            canonicalServiceLabel: CANONICAL_TELEMEDICINE_LABEL,
            designation: doc.designation || 'Consultant Doctor',
            supportsOnline,
            hasVideoSchedule: hasOnlineSchedule,
            ineligibilityReason,
            consultationFeePaise: teleSch?.feePaise ?? 50000,
            slots,
          };
        });

      res.json({
        hospital: {
          id: hosp.id,
          name: hosp.name,
          phone: hosp.phone,
          email: hosp.email,
          website: hosp.website || hosp.letterhead?.website || '',
          city: hosp.address?.city || '',
          state: hosp.address?.state || '',
          logoDataUrl:
            hosp.letterhead?.logoDataUrl &&
            (hosp.letterhead.logoDataUrl.startsWith('data:image/') || hosp.letterhead.logoDataUrl.startsWith('https://'))
              ? hosp.letterhead.logoDataUrl
              : undefined,
        },
        branches: branches.map((b) => ({ id: b.id, name: b.name, code: b.code })),
        doctors,
      });
    });

    // Public: universal appointment booking (NO HMS account required!)
    app.post('/api/v1/public/appointments', async (req, res) => {
      const fullName = String(req.body?.fullName || '').trim();
      const countryCode = String(req.body?.countryCode || '91').replace(/\D+/g, '') || '91';
      const mobileRaw = String(req.body?.mobile || '').trim();
      const whatsappRaw = String(req.body?.whatsappNumber || mobileRaw).trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const hospitalId = String(req.body?.hospitalId || '').trim();
      const doctorId = String(req.body?.doctorId || '').trim();
      const departmentNameInput = String(req.body?.departmentName || '').trim();
      const appointmentDate = String(req.body?.appointmentDate || '').slice(0, 10);
      const slotTime = String(req.body?.slotTime || '').trim();
      const appointmentType = req.body?.appointmentType === 'teleconsultation' ? 'teleconsultation' : 'in_person';
      const reason = String(req.body?.reason || '').trim();
      const whatsappConsent = Boolean(req.body?.whatsappConsent);

      const mobileE164 = normalizePhoneE164(mobileRaw, countryCode);
      const waE164 = normalizePhoneE164(whatsappRaw, countryCode);

      if (fullName.length < 2) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Full name is required.' });
        return;
      }
      if (!isValidWhatsAppE164(mobileE164) || !isValidWhatsAppE164(waE164)) {
        res.status(400).json({
          code: 'INVALID_PHONE',
          message: 'Please enter a valid mobile and WhatsApp number with country code (7–15 digits).',
        });
        return;
      }
      if (!hospitalId || !doctorId || !/^\d{4}-\d{2}-\d{2}$/.test(appointmentDate) || !slotTime) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: 'Please select hospital, doctor, appointment date, and time slot.',
        });
        return;
      }
      if (email && !email.includes('@')) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Please enter a valid email address or leave it blank.' });
        return;
      }

      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      if (!hosp) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Selected hospital not found.' });
        return;
      }
      const branch =
        (serverDb.branches || []).find((b) => b.tenantId === hosp.tenantId && b.hospitalId === hosp.id && b.deletedAt === null && b.isActive) ||
        (serverDb.branches || []).find((b) => b.tenantId === hosp.tenantId && b.deletedAt === null);
      if (!branch) {
        res.status(400).json({ code: 'NO_BRANCH', message: 'Hospital has no active branch configured.' });
        return;
      }
      const doctor = (serverDb.users || []).find((u) => u.id === doctorId && u.deletedAt === null && u.isActive);
      if (!doctor) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Selected doctor not found.' });
        return;
      }

      // Prevent duplicate active booking on same doctor + date + slot
      const slotTaken = (serverDb.appointments || []).find(
        (a) =>
          a.tenantId === hosp.tenantId &&
          a.doctorId === doctor.id &&
          a.appointmentDate === appointmentDate &&
          a.slotTime === slotTime &&
          a.deletedAt === null &&
          a.status !== 'cancelled'
      );
      if (slotTaken) {
        res.status(409).json({
          code: 'SLOT_TAKEN',
          message: `The ${slotTime} slot on ${appointmentDate} with ${doctor.fullName} is already booked. Please choose another time.`,
        });
        return;
      }

      const ts = new Date().toISOString();
      const opdSch = (serverDb.doctorSchedules || []).find(
        (s) => s.tenantId === hosp.tenantId && s.doctorId === doctor.id && s.deletedAt === null
      );
      const departmentName = departmentNameInput || opdSch?.departmentName || doctor.departmentName || 'General Medicine';

      // Create minimal guest patient record scoped strictly inside this hospital (no account needed, no enumeration)
      const guestPatId = `pat-gst-${crypto.randomUUID().slice(0, 8)}`;
      const uhidSeq = (serverDb.patients || []).filter((p) => p.tenantId === hosp.tenantId).length + 1;
      const uhid = `${branch.code}/GST/${String(uhidSeq).padStart(5, '0')}`;
      const newPatient = {
        id: guestPatId,
        tenantId: hosp.tenantId,
        hospitalId: hosp.id,
        branchId: branch.id,
        uhid,
        fullName,
        mobile: `+${mobileE164}`,
        email: email || undefined,
        gender: 'other' as const,
        ageYears: 0,
        payerClass: 'cash' as const,
        bloodGroup: 'unknown' as const,
        address: { line1: 'Guest Booking', city: hosp.address?.city || '', state: hosp.address?.state || '', pinCode: hosp.address?.pinCode || '000000' },
        emergencyContact: { name: fullName, relation: 'Self', mobile: `+${mobileE164}` },
        idProofs: [],
        allergies: [],
        allergyStatus: 'unverified' as const,
        alerts: [],
        createdAt: ts,
        createdBy: 'public-guest',
        updatedAt: ts,
        updatedBy: 'public-guest',
        version: 1,
        deletedAt: null,
      };
      serverDb.patients.unshift(newPatient as unknown as HmsDatabase['patients'][number]);

      const aptId = `apt-gst-${crypto.randomUUID().slice(0, 8)}`;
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
        source: 'portal' as const,
        visitType: 'new' as const,
        appointmentType,
        status: 'booked' as const,
        chiefComplaint: reason || 'General consultation',
        bookedAt: ts,
        createdAt: ts,
        createdBy: 'public-guest',
        updatedAt: ts,
        updatedBy: 'public-guest',
        version: 1,
        deletedAt: null,
      };
      serverDb.appointments.unshift(newApt as HmsDatabase['appointments'][number]);

      let teleconsultId: string | undefined;
      if (appointmentType === 'teleconsultation') {
        const teleSch = (serverDb.teleconsultSchedules || []).find(
          (s) => s.tenantId === hosp.tenantId && s.doctorId === doctor.id && s.deletedAt === null
        );
        teleconsultId = `tc-gst-${crypto.randomUUID().slice(0, 8)}`;
        const roomCode = `GST-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        serverDb.teleconsultSessions.unshift({
          id: teleconsultId,
          tenantId: hosp.tenantId,
          hospitalId: hosp.id,
          branchId: branch.id,
          appointmentId: aptId,
          appointmentType: 'teleconsultation',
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
          bookingSource: 'portal',
          chiefComplaint: reason || 'Online consultation',
          status: 'booked',
          serviceId: teleSch?.teleconsultServiceId || 'svc-tele',
          feePaise: teleSch?.feePaise ?? 50000,
          paymentStatus: 'pending',
          recordingEnabled: false,
          patientRecordingConsent: false,
          createdAt: ts,
          createdBy: 'public-guest',
          updatedAt: ts,
          updatedBy: 'public-guest',
          version: 1,
          deletedAt: null,
        });
      }

      // Generate opaque CSPRNG tokens (stored SHA-256 hashed at rest in serverIntegrations)
      const rawTrackingToken = crypto.randomBytes(24).toString('base64url');
      const rawInviteToken = crypto.randomBytes(24).toString('base64url');
      const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7).toISOString(); // 7 days
      const handoffCode = String(crypto.randomInt(100000, 999999));
      const inviteRecord: GuestInviteSecretRecord = {
        id: `ginv-${crypto.randomUUID().slice(0, 8)}`,
        tenantId: hosp.tenantId,
        hospitalId: hosp.id,
        branchId: branch.id,
        appointmentId: aptId,
        teleconsultId,
        tokenHash: sha256Hex(rawInviteToken),
        trackingTokenHash: sha256Hex(rawTrackingToken),
        guestName: fullName,
        guestPhoneE164: `+${mobileE164}`,
        guestWhatsAppE164: `+${waE164}`,
        guestEmail: email || undefined,
        doctorId: doctor.id,
        doctorName: doctor.fullName,
        departmentName,
        appointmentDate,
        slotTime,
        appointmentType,
        reason: reason || undefined,
        whatsappConsent,
        consentCapturedAt: whatsappConsent ? ts : undefined,
        expiresAt,
        otpAttempts: 0,
        staffHandoffCode: handoffCode,
        doctorApprovalStatus: 'pending_verification',
        createdAt: ts,
        updatedAt: ts,
      };

      const intRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: hosp.tenantId };
      if (!intRec.guestInvites) intRec.guestInvites = [];
      intRec.guestInvites.unshift(inviteRecord);
      if (intRec.guestInvites.length > 500) intRec.guestInvites = intRec.guestInvites.slice(0, 500);
      serverIntegrations[hospitalId] = intRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      persistServerState('public-booking', new Set([hosp.tenantId]), false);

      const origin = getOriginForLinks(req);
      const trackingPath = `/track/${rawTrackingToken}`;
      const consultPath = `/guest-consult/${rawInviteToken}`;
      const trackingUrl = origin ? `${origin}${trackingPath}` : trackingPath;
      const consultUrl = origin ? `${origin}${consultPath}` : consultPath;

      const aptCode = aptId.slice(-8).toUpperCase();
      const baseVars = {
        hospitalName: hosp.name,
        hospitalPhone: hosp.phone || '',
        patientName: fullName,
        doctorName: doctor.fullName,
        date: appointmentDate,
        time: slotTime,
        type: appointmentType === 'teleconsultation' ? 'Online Video' : 'In-Person',
        appointmentId: aptCode,
        meetingUrl: appointmentType === 'teleconsultation' ? consultUrl : trackingUrl,
        trackingUrl,
      };

      // Dispatch WhatsApp notifications to patient (if consented), doctor, and hospital reception
      const notificationResults: Record<string, { delivered: boolean; status: string; error?: string }> = {};
      if (whatsappConsent) {
        const patWa = await logAndSendUniversalWhatsApp({
          hospitalId: hosp.id,
          tenantId: hosp.tenantId,
          branchId: branch.id,
          templateKey: appointmentType === 'teleconsultation' ? 'guest_invite' : 'appointment_confirmation',
          recipientRole: 'guest',
          recipientName: fullName,
          recipientPhone: `+${waE164}`,
          appointmentId: aptId,
          teleconsultId,
          variables: baseVars,
          actorId: 'public-guest',
        });
        notificationResults.patient = {
          delivered: patWa.delivered,
          status: patWa.log.status,
          error: patWa.log.lastError,
        };
      } else {
        notificationResults.patient = { delivered: false, status: 'skipped_no_consent' };
      }

      if (doctor.mobile) {
        const docWa = await logAndSendUniversalWhatsApp({
          hospitalId: hosp.id,
          tenantId: hosp.tenantId,
          branchId: branch.id,
          templateKey: 'appointment_confirmation',
          recipientRole: 'doctor',
          recipientName: doctor.fullName,
          recipientPhone: doctor.mobile,
          appointmentId: aptId,
          teleconsultId,
          variables: baseVars,
          actorId: 'public-guest',
        });
        notificationResults.doctor = {
          delivered: docWa.delivered,
          status: docWa.log.status,
          error: docWa.log.lastError,
        };
      }

      const receptionPhone = intRec.whatsapp?.receptionWhatsAppNumber || hosp.phone || '';
      const receptionNormalized = normalizePhoneE164(receptionPhone);
      if (receptionNormalized && isValidWhatsAppE164(receptionNormalized)) {
        const recWa = await logAndSendUniversalWhatsApp({
          hospitalId: hosp.id,
          tenantId: hosp.tenantId,
          branchId: branch.id,
          templateKey: 'appointment_confirmation',
          recipientRole: 'reception',
          recipientName: `${hosp.name} Reception`,
          recipientPhone: `+${receptionNormalized}`,
          appointmentId: aptId,
          teleconsultId,
          variables: baseVars,
          actorId: 'public-guest',
        });
        notificationResults.reception = {
          delivered: recWa.delivered,
          status: recWa.log.status,
          error: recWa.log.lastError,
        };
      } else {
        notificationResults.reception = {
          delivered: false,
          status: 'skipped_no_reception_phone',
          error: 'Configure Reception WhatsApp Number in Admin → Branding & Integrations.',
        };
      }

      res.status(201).json({
        appointmentId: aptId,
        appointmentCode: aptCode,
        teleconsultId,
        status: 'booked',
        hospital: {
          id: hosp.id,
          name: hosp.name,
          phone: hosp.phone,
          logoDataUrl: hosp.letterhead?.logoDataUrl,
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
        notifications: notificationResults,
      });
    });

    // Public: zero-PHI appointment tracking link
    app.get('/api/v1/public/appointments/track/:token', (req, res) => {
      const found = findGuestInviteByToken(String(req.params.token || '').trim(), 'trackingTokenHash');
      if (!found) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Tracking link not found or invalid.' });
        return;
      }
      const { invite, hospitalId } = found;
      if (new Date(invite.expiresAt).getTime() < Date.now()) {
        res.status(410).json({ code: 'LINK_EXPIRED', message: 'This appointment link has expired.' });
        return;
      }
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
      const apt = (serverDb.appointments || []).find((a) => a.id === invite.appointmentId && a.deletedAt === null);
      const tc = invite.teleconsultId
        ? (serverDb.teleconsultSessions || []).find((t) => t.id === invite.teleconsultId && t.deletedAt === null)
        : undefined;

      const sameDocQueue = (serverDb.appointments || []).filter(
        (a) =>
          a.tenantId === invite.tenantId &&
          a.doctorId === invite.doctorId &&
          a.appointmentDate === invite.appointmentDate &&
          a.deletedAt === null &&
          (a.status === 'booked' || a.status === 'arrived' || a.status === 'in_consultation')
      );
      const queueIdx = sameDocQueue.findIndex((a) => a.id === invite.appointmentId);

      res.json({
        appointmentCode: invite.appointmentId.slice(-8).toUpperCase(),
        status: apt?.status || 'booked',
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
        hospital: hosp
          ? {
              id: hosp.id,
              name: hosp.name,
              phone: hosp.phone,
              email: hosp.email,
              logoDataUrl:
                hosp.letterhead?.logoDataUrl &&
                (hosp.letterhead.logoDataUrl.startsWith('data:image/') || hosp.letterhead.logoDataUrl.startsWith('https://'))
                  ? hosp.letterhead.logoDataUrl
                  : undefined,
            }
          : null,
      });
    });

    // Public: request OTP for guest consultation access (never returns plaintext OTP!)
    app.post('/api/v1/public/guest/request-otp', async (req, res) => {
      const rawToken = String(req.body?.inviteToken || '').trim();
      const found = findGuestInviteByToken(rawToken, 'tokenHash');
      if (!found) {
        res.status(404).json({ code: 'INVALID_INVITE', message: 'Invalid consultation link.' });
        return;
      }
      const { invite, hospitalId } = found;
      if (new Date(invite.expiresAt).getTime() < Date.now()) {
        res.status(410).json({ code: 'LINK_EXPIRED', message: 'This consultation link has expired.' });
        return;
      }
      if (invite.otpLastSentAt && Date.now() - new Date(invite.otpLastSentAt).getTime() < 30_000) {
        res.status(429).json({ code: 'RATE_LIMITED', message: 'Please wait 30 seconds before requesting another OTP.' });
        return;
      }

      const otpCode = String(crypto.randomInt(100000, 999999));
      const salt = crypto.randomBytes(16).toString('hex');
      const otpHash = sha256Hex(`${salt}:${otpCode}`);
      const ts = new Date().toISOString();
      invite.otpHash = otpHash;
      invite.otpSalt = salt;
      invite.otpExpiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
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
        templateKey: 'guest_otp',
        recipientRole: 'guest',
        recipientName: invite.guestName,
        recipientPhone: invite.guestWhatsAppE164,
        appointmentId: invite.appointmentId,
        teleconsultId: invite.teleconsultId,
        variables: {
          hospitalName: hosp?.name || 'Hospital',
          patientName: invite.guestName,
          otpCode,
        },
        actorId: 'guest-otp',
        forceSend: true,
      });

      const maskedPhone = `${invite.guestWhatsAppE164.slice(0, 4)}****${invite.guestWhatsAppE164.slice(-3)}`;
      res.json({
        sentViaWhatsApp: waOut.delivered,
        maskedPhone,
        expiresInMinutes: 10,
        message: waOut.delivered
          ? `A 6-digit verification code was sent to your WhatsApp (${maskedPhone}).`
          : 'WhatsApp Cloud API is not active for this hospital yet. Ask reception or your doctor for the 6-digit guest verification code shown on their waiting room screen.',
      });
    });

    // Public: verify guest OTP & issue scoped short-lived guest_consult token (NO HMS account created)
    app.post('/api/v1/public/guest/verify-otp', (req, res) => {
      const rawToken = String(req.body?.inviteToken || '').trim();
      const enteredName = String(req.body?.guestName || '').trim();
      const enteredOtp = String(req.body?.otpCode || '').replace(/\D+/g, '');

      if (enteredName.length < 2 || enteredOtp.length !== 6) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: 'Enter your full name and the 6-digit verification code.' });
        return;
      }

      const found = findGuestInviteByToken(rawToken, 'tokenHash');
      if (!found) {
        res.status(404).json({ code: 'INVALID_INVITE', message: 'Invalid consultation link.' });
        return;
      }
      const { invite } = found;
      if (new Date(invite.expiresAt).getTime() < Date.now()) {
        res.status(410).json({ code: 'LINK_EXPIRED', message: 'This consultation link has expired.' });
        return;
      }
      if ((invite.otpAttempts || 0) >= 5) {
        res.status(429).json({ code: 'TOO_MANY_ATTEMPTS', message: 'Too many invalid attempts. Please request a new code.' });
        return;
      }

      const hasValidOtpHash =
        invite.otpHash &&
        invite.otpSalt &&
        invite.otpExpiresAt &&
        new Date(invite.otpExpiresAt).getTime() >= Date.now() &&
        safeEqualsHex(sha256Hex(`${invite.otpSalt}:${enteredOtp}`), invite.otpHash);

      const hasValidHandoff =
        Boolean(invite.staffHandoffCode) && safeEqualsHex(sha256Hex(enteredOtp), sha256Hex(invite.staffHandoffCode!));

      if (!hasValidOtpHash && !hasValidHandoff) {
        invite.otpAttempts = (invite.otpAttempts || 0) + 1;
        invite.updatedAt = new Date().toISOString();
        writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
        res.status(401).json({ code: 'INVALID_OTP', message: 'Invalid or expired verification code.' });
        return;
      }

      const ts = new Date().toISOString();
      invite.verifiedAt = ts;
      invite.verifiedName = enteredName;
      invite.checkedInAt = invite.checkedInAt || ts;
      invite.otpHash = undefined;
      invite.otpSalt = undefined;
      invite.otpExpiresAt = undefined;
      invite.otpAttempts = 0;
      if (invite.doctorApprovalStatus === 'pending_verification') {
        invite.doctorApprovalStatus = 'waiting_approval';
      }
      invite.updatedAt = ts;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));

      // Move appointment & teleconsult into waiting room automatically
      const apt = (serverDb.appointments || []).find((a) => a.id === invite.appointmentId && a.deletedAt === null);
      if (apt && apt.status === 'booked') {
        apt.status = 'arrived';
        apt.arrivedAt = apt.arrivedAt || ts;
        apt.updatedAt = ts;
      }
      if (invite.teleconsultId) {
        const tc = (serverDb.teleconsultSessions || []).find((t) => t.id === invite.teleconsultId && t.deletedAt === null);
        if (tc && tc.status === 'booked') {
          tc.status = 'patient_waiting';
          tc.patientJoinedAt = tc.patientJoinedAt || ts;
          tc.updatedAt = ts;
        }
      }
      persistServerState('guest-checkin', new Set([invite.tenantId]), false);

      const { token: guestToken } = signToken({
        kind: 'guest_consult',
        inviteId: invite.id,
        hospitalId: invite.hospitalId,
        tenantId: invite.tenantId,
        appointmentId: invite.appointmentId,
        teleconsultId: invite.teleconsultId || '',
        guestName: enteredName,
      });

      res.json({
        guestToken,
        guestName: enteredName,
        doctorApprovalStatus: invite.doctorApprovalStatus,
      });
    });

    const extractGuestClaims = (req: Request, res: Response): { invite: GuestInviteSecretRecord; hospitalId: string } | null => {
      const auth = String(req.headers.authorization || '');
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : String(req.headers['x-guest-token'] || '').trim();
      if (!token) {
        res.status(401).json({ code: 'UNAUTHORIZED', message: 'Guest verification token required.' });
        return null;
      }
      const parsed = verifyToken(token);
      if (!parsed || parsed.kind !== 'guest_consult' || typeof parsed.inviteId !== 'string' || typeof parsed.hospitalId !== 'string') {
        res.status(401).json({ code: 'UNAUTHORIZED', message: 'Invalid or expired guest session.' });
        return null;
      }
      const rec = serverIntegrations[parsed.hospitalId];
      const invite = rec?.guestInvites?.find((i) => i.id === parsed.inviteId);
      if (!invite || new Date(invite.expiresAt).getTime() < Date.now()) {
        res.status(410).json({ code: 'LINK_EXPIRED', message: 'Guest consultation invite has expired.' });
        return null;
      }
      return { invite, hospitalId: parsed.hospitalId };
    };

    // Guest-token-only: live waiting room state (NO medical records, Meet link revealed ONLY when doctor approved!)
    app.get('/api/v1/public/guest/session', (req, res) => {
      const ctx = extractGuestClaims(req, res);
      if (!ctx) return;
      const { invite, hospitalId } = ctx;
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
      const apt = (serverDb.appointments || []).find((a) => a.id === invite.appointmentId && a.deletedAt === null);
      const tc = invite.teleconsultId
        ? (serverDb.teleconsultSessions || []).find((t) => t.id === invite.teleconsultId && t.deletedAt === null)
        : undefined;
      const docAvail = (serverDb.doctorAvailability || []).find(
        (d) => d.tenantId === invite.tenantId && d.doctorId === invite.doctorId
      );
      const sameDocQueue = (serverDb.appointments || []).filter(
        (a) =>
          a.tenantId === invite.tenantId &&
          a.doctorId === invite.doctorId &&
          a.appointmentDate === invite.appointmentDate &&
          a.deletedAt === null &&
          (a.status === 'booked' || a.status === 'arrived' || a.status === 'in_consultation')
      );
      const queueIdx = sameDocQueue.findIndex((a) => a.id === invite.appointmentId);

      // Gate genuine Google Meet URL behind explicit doctor approval!
      const isApproved = invite.doctorApprovalStatus === 'approved';
      const safeMeetUrl =
        isApproved && tc?.meetingUrl && /^https:\/\//i.test(tc.meetingUrl) ? tc.meetingUrl : undefined;

      res.json({
        appointmentCode: invite.appointmentId.slice(-8).toUpperCase(),
        guestName: invite.verifiedName || invite.guestName,
        doctorName: invite.doctorName,
        departmentName: invite.departmentName,
        appointmentDate: invite.appointmentDate,
        slotTime: invite.slotTime,
        appointmentType: invite.appointmentType,
        appointmentStatus: apt?.status || 'booked',
        teleconsultStatus: tc?.status || null,
        doctorAvailability: docAvail?.status || 'available',
        doctorApprovalStatus: invite.doctorApprovalStatus,
        approvedAt: invite.approvedAt,
        queuePosition: queueIdx >= 0 ? queueIdx + 1 : null,
        estimatedWaitMinutes: queueIdx >= 0 ? queueIdx * 10 : 0,
        meetingUrl: safeMeetUrl,
        meetingProviderStatus: tc?.meetingProviderStatus || 'not_configured',
        hospital: hosp
          ? {
              id: hosp.id,
              name: hosp.name,
              phone: hosp.phone,
              logoDataUrl:
                hosp.letterhead?.logoDataUrl &&
                (hosp.letterhead.logoDataUrl.startsWith('data:image/') || hosp.letterhead.logoDataUrl.startsWith('https://'))
                  ? hosp.letterhead.logoDataUrl
                  : undefined,
            }
          : null,
      });
    });

    // Guest-token-only: re-ping check-in in waiting room
    app.post('/api/v1/public/guest/check-in', (req, res) => {
      const ctx = extractGuestClaims(req, res);
      if (!ctx) return;
      const { invite } = ctx;
      const ts = new Date().toISOString();
      invite.checkedInAt = invite.checkedInAt || ts;
      if (invite.doctorApprovalStatus === 'pending_verification') {
        invite.doctorApprovalStatus = 'waiting_approval';
      }
      invite.updatedAt = ts;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      res.json({ ok: true, doctorApprovalStatus: invite.doctorApprovalStatus });
    });

    // Authenticated staff: list active guest invites for hospital waiting room
    app.get('/api/v1/telemedicine/guest-invites', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId || !isHospitalStaffClaims(claims, hospitalId)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only authorized hospital staff can view guest invites.' });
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
        staffHandoffCode: inv.staffHandoffCode,
      }));
      res.json({ invites: list.slice(0, 150) });
    });

    // Authenticated staff: create/refresh secure guest consultation invite for any appointment & send on WhatsApp
    app.post('/api/v1/telemedicine/guest-invite', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const appointmentId = String(req.body?.appointmentId || '').trim();
      const recipientPhoneOverride = String(req.body?.whatsappNumber || '').trim();
      const sendWhatsApp = req.body?.sendWhatsApp !== false;

      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId || !isHospitalStaffClaims(claims, hospitalId)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only authorized hospital staff can issue guest consultation invites.' });
        return;
      }
      const apt = (serverDb.appointments || []).find(
        (a) => a.id === appointmentId && a.tenantId === access.tenantId && a.deletedAt === null
      );
      if (!apt) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Appointment not found.' });
        return;
      }
      const pat = (serverDb.patients || []).find((p) => p.id === apt.patientId);
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
      const tc = (serverDb.teleconsultSessions || []).find((t) => t.appointmentId === apt.id && t.deletedAt === null);

      const rawInviteToken = crypto.randomBytes(24).toString('base64url');
      const rawTrackingToken = crypto.randomBytes(24).toString('base64url');
      const handoffCode = String(crypto.randomInt(100000, 999999));
      const ts = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7).toISOString();
      const waPhone = normalizePhoneE164(recipientPhoneOverride || pat?.mobile || '');

      const intRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      if (!intRec.guestInvites) intRec.guestInvites = [];
      let invite = intRec.guestInvites.find((i) => i.appointmentId === apt.id);
      if (invite) {
        invite.tokenHash = sha256Hex(rawInviteToken);
        invite.trackingTokenHash = sha256Hex(rawTrackingToken);
        invite.staffHandoffCode = handoffCode;
        invite.expiresAt = expiresAt;
        if (isValidWhatsAppE164(waPhone)) invite.guestWhatsAppE164 = `+${waPhone}`;
        invite.updatedAt = ts;
      } else {
        invite = {
          id: `ginv-${crypto.randomUUID().slice(0, 8)}`,
          tenantId: access.tenantId,
          hospitalId,
          branchId: apt.branchId,
          appointmentId: apt.id,
          teleconsultId: tc?.id,
          tokenHash: sha256Hex(rawInviteToken),
          trackingTokenHash: sha256Hex(rawTrackingToken),
          guestName: apt.patientName,
          guestPhoneE164: isValidWhatsAppE164(waPhone) ? `+${waPhone}` : pat?.mobile || '',
          guestWhatsAppE164: isValidWhatsAppE164(waPhone) ? `+${waPhone}` : pat?.mobile || '',
          guestEmail: pat?.email,
          doctorId: apt.doctorId,
          doctorName: apt.doctorName,
          departmentName: apt.departmentName,
          appointmentDate: apt.appointmentDate,
          slotTime: apt.slotTime,
          appointmentType: apt.appointmentType || (tc ? 'teleconsultation' : 'in_person'),
          reason: apt.chiefComplaint,
          whatsappConsent: true,
          consentCapturedAt: ts,
          expiresAt,
          otpAttempts: 0,
          staffHandoffCode: handoffCode,
          doctorApprovalStatus: 'pending_verification',
          createdAt: ts,
          updatedAt: ts,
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
      let waError: string | undefined;
      if (sendWhatsApp && isValidWhatsAppE164(waPhone)) {
        const waOut = await logAndSendUniversalWhatsApp({
          hospitalId,
          tenantId: access.tenantId,
          branchId: apt.branchId,
          templateKey: 'guest_invite',
          recipientRole: 'guest',
          recipientName: apt.patientName,
          recipientPhone: `+${waPhone}`,
          appointmentId: apt.id,
          teleconsultId: tc?.id,
          variables: {
            hospitalName: hosp?.name || 'Hospital',
            patientName: apt.patientName,
            doctorName: apt.doctorName,
            date: apt.appointmentDate,
            time: apt.slotTime,
            appointmentId: apt.id.slice(-8).toUpperCase(),
            meetingUrl: consultUrl,
          },
          actorId: claims.sub,
          forceSend: true,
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
        whatsappError: waError,
      });
    });

    // Authenticated doctor/staff: approve/admit or deny a guest in the digital waiting room
    app.post('/api/v1/telemedicine/guest-approve', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const inviteId = String(req.body?.inviteId || '').trim();
      const decision = req.body?.decision === 'denied' ? 'denied' : 'approved';

      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId || !isHospitalStaffClaims(claims, hospitalId)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only authorized doctors or hospital staff can approve guest entry.' });
        return;
      }
      const invite = (serverIntegrations[hospitalId]?.guestInvites || []).find((i) => i.id === inviteId);
      if (!invite) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Guest invite not found.' });
        return;
      }

      const actorUser = (serverDb.users || []).find((u) => u.id === claims.sub);
      const ts = new Date().toISOString();
      invite.doctorApprovalStatus = decision;
      invite.approvedByDoctorId = claims.sub;
      invite.approvedByDoctorName = actorUser?.fullName || claims.email;
      invite.approvedAt = ts;
      invite.updatedAt = ts;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));

      if (decision === 'approved') {
        const apt = (serverDb.appointments || []).find((a) => a.id === invite.appointmentId && a.deletedAt === null);
        if (apt && (apt.status === 'booked' || apt.status === 'arrived')) {
          apt.status = 'in_consultation';
          apt.consultStartedAt = apt.consultStartedAt || ts;
          apt.updatedAt = ts;
        }
        const tc = invite.teleconsultId
          ? (serverDb.teleconsultSessions || []).find((t) => t.id === invite.teleconsultId && t.deletedAt === null)
          : undefined;
        if (tc) {
          tc.status = 'in_consultation';
          tc.doctorJoinedAt = tc.doctorJoinedAt || ts;
          tc.updatedAt = ts;
        }
        persistServerState('guest-approve', new Set([access.tenantId]), false);

        // If a genuine Meet link exists, alert guest via WhatsApp
        if (tc?.meetingUrl && invite.whatsappConsent && invite.guestWhatsAppE164) {
          const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId);
          void logAndSendUniversalWhatsApp({
            hospitalId,
            tenantId: access.tenantId,
            branchId: invite.branchId,
            templateKey: 'doctor_ready',
            recipientRole: 'guest',
            recipientName: invite.guestName,
            recipientPhone: invite.guestWhatsAppE164,
            appointmentId: invite.appointmentId,
            teleconsultId: tc.id,
            variables: {
              hospitalName: hosp?.name || 'Hospital',
              patientName: invite.guestName,
              doctorName: invite.doctorName,
              appointmentId: invite.appointmentId.slice(-8).toUpperCase(),
              meetingUrl: tc.meetingUrl,
            },
            actorId: claims.sub,
          });
        }
      }

      res.json({
        ok: true,
        inviteId: invite.id,
        doctorApprovalStatus: invite.doctorApprovalStatus,
        approvedByDoctorName: invite.approvedByDoctorName,
        approvedAt: invite.approvedAt,
      });
    });

    // --- Hospital-Specific Payment QR & Manual Verification Workflow (Tenant-Isolated) ---
    const VALID_PAYMENT_METHODS = new Set(['upi_qr', 'cash', 'bank_transfer', 'card', 'online_gateway']);
    const UPI_ID_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;
    const MAX_QR_BYTES = 1024 * 1024; // 1 MB

    const validateQrDataUrl = (raw: string): { ok: true; value: string } | { ok: false; message: string } => {
      const trimmed = String(raw || '').trim();
      const match = trimmed.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/);
      if (!match) {
        return { ok: false, message: 'Only PNG, JPEG, or WebP QR images are allowed (SVG/HTML/external URLs are rejected).' };
      }
      const subtype = match[1].toLowerCase();
      const base64Body = match[2].replace(/\s+/g, '');
      let buf: Buffer;
      try {
        buf = Buffer.from(base64Body, 'base64');
      } catch {
        return { ok: false, message: 'Invalid QR image encoding.' };
      }
      if (buf.length < 16 || buf.length > MAX_QR_BYTES) {
        return { ok: false, message: 'QR image size must be between 16 bytes and 1 MB.' };
      }
      // Verify actual magic bytes so disguised HTML/SVG cannot pass as an image
      const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
      const isWebp = buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
      if ((subtype === 'png' && !isPng) || ((subtype === 'jpeg' || subtype === 'jpg') && !isJpeg) || (subtype === 'webp' && !isWebp)) {
        return { ok: false, message: 'Uploaded file content does not match the declared image format.' };
      }
      const normalizedMime = subtype === 'jpg' ? 'image/jpeg' : `image/${subtype}`;
      return { ok: true, value: `data:${normalizedMime};base64,${base64Body}` };
    };

    const resolvePaymentActorRoles = (claims: AuthClaims, tenantId: string): string[] => {
      if (claims.isPatientPortal) return ['patient_portal'];
      if (claims.isSuperAdmin) return ['super_admin'];
      const mems = (serverDb.memberships || []).filter(
        (m) =>
          m.userId === claims.sub &&
          m.tenantId === tenantId &&
          m.deletedAt === null &&
          m.isActive &&
          m.status !== 'revoked'
      );
      const roleIds = new Set(mems.flatMap((m) => m.roleIds || []));
      return (serverDb.roles || [])
        .filter((r) => roleIds.has(r.id) && r.deletedAt === null)
        .map((r) => (r.code || '').toLowerCase());
    };

    const isHospitalAdminForTenant = (claims: AuthClaims, tenantId: string): boolean => {
      if (claims.isPatientPortal) return false;
      const roles = resolvePaymentActorRoles(claims, tenantId);
      return roles.some((r) => r === 'super_admin' || r === 'hospital_owner' || r === 'hospital_admin' || r === 'tenant_admin');
    };

    const canManageHospitalPayments = (claims: AuthClaims, hospitalId: string): boolean => {
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) return false;
      if (claims.isPatientPortal) return false;
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      return roles.some((r) =>
        ['super_admin', 'hospital_owner', 'hospital_admin', 'tenant_admin', 'billing', 'accountant', 'billing_clerk', 'cashier'].includes(r)
      );
    };

    const getAuthorizedPatientIdsForClaims = (claims: AuthClaims, tenantId: string, hospitalId: string): Set<string> => {
      const ids = new Set<string>();
      if (claims.isPatientPortal && claims.patientId) {
        const linked = (serverDb.patients || []).find(
          (p) => p.id === claims.patientId && p.tenantId === tenantId && p.hospitalId === hospitalId && p.deletedAt === null && !p.mergedIntoPatientId
        );
        if (linked) ids.add(linked.id);
      }
      const user = (serverDb.users || []).find((u) => u.id === claims.sub && u.deletedAt === null);
      const mob10 = normalizeIndianMobile(user?.mobile || claims.patientMobile || '').mobile10;
      const email = (user?.email || claims.email || '').trim().toLowerCase();
      for (const p of serverDb.patients || []) {
        if (p.tenantId !== tenantId || p.hospitalId !== hospitalId || p.deletedAt !== null || p.mergedIntoPatientId) continue;
        const pMob10 = normalizeIndianMobile(p.mobile || '').mobile10;
        const pEmail = (p.email || '').trim().toLowerCase();
        if (p.id === claims.sub || (mob10 && pMob10 === mob10) || (email && pEmail && pEmail === email)) {
          ids.add(p.id);
        }
      }
      return ids;
    };

    const defaultPaymentSettings = (hospitalId: string, tenantId: string) => {
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      return {
        hospitalId,
        tenantId,
        qrEnabled: false,
        qrImageDataUrl: undefined,
        displayName: hosp?.name || 'Hospital Billing Desk',
        upiId: undefined,
        instructions: 'Scan the hospital UPI QR using any UPI app (GPay, PhonePe, Paytm, BHIM), then submit your UTR reference number for billing verification.',
        enabledMethods: ['upi_qr', 'cash', 'bank_transfer'] as ('upi_qr' | 'cash' | 'bank_transfer' | 'card' | 'online_gateway')[],
      };
    };

    app.get('/api/v1/hospitals/:hospitalId/payment-settings', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.params.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital payment configuration.' });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      const allowed = roles.some((r) =>
        ['super_admin', 'hospital_owner', 'hospital_admin', 'tenant_admin', 'billing', 'accountant', 'billing_clerk', 'reception', 'receptionist', 'cashier'].includes(r)
      );
      if (!allowed) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only authorized hospital staff can view billing payment settings.' });
        return;
      }
      const saved = serverIntegrations[hospitalId]?.paymentSettings;
      const settings = saved
        ? { hospitalId, tenantId: access.tenantId, ...saved }
        : defaultPaymentSettings(hospitalId, access.tenantId);
      res.json({ ok: true, settings });
    });

    app.put('/api/v1/hospitals/:hospitalId/payment-settings', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.params.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }
      if (!isHospitalAdminForTenant(claims, access.tenantId)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Owner or Hospital Admin can update payment QR settings.' });
        return;
      }
      const body = req.body || {};
      const qrEnabled = Boolean(body.qrEnabled);
      const displayName = String(body.displayName || '').trim().slice(0, 120);
      if (!displayName) {
        res.status(400).json({ code: 'DISPLAY_NAME_REQUIRED', message: 'Hospital payment display name is required.' });
        return;
      }
      const rawUpi = String(body.upiId || '').trim();
      if (rawUpi && !UPI_ID_RE.test(rawUpi)) {
        res.status(400).json({ code: 'INVALID_UPI_ID', message: 'Enter a valid UPI ID format (e.g., hospitalname@bank).' });
        return;
      }
      const instructions = String(body.instructions || '').trim().slice(0, 600);
      const rawMethods = Array.isArray(body.enabledMethods) ? body.enabledMethods : ['upi_qr', 'cash'];
      const enabledMethods = Array.from(
        new Set(rawMethods.map((m: unknown) => String(m || '').trim()).filter((m: string) => VALID_PAYMENT_METHODS.has(m)))
      ) as ('upi_qr' | 'cash' | 'bank_transfer' | 'card' | 'online_gateway')[];
      if (enabledMethods.length === 0) {
        res.status(400).json({ code: 'METHODS_REQUIRED', message: 'Select at least one payment method.' });
        return;
      }

      const existing = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      let nextQrImage: string | undefined = existing.paymentSettings?.qrImageDataUrl;
      if (body.qrImageDataUrl === null || body.qrImageDataUrl === '') {
        nextQrImage = undefined;
      } else if (typeof body.qrImageDataUrl === 'string' && body.qrImageDataUrl.trim()) {
        const checked = validateQrDataUrl(body.qrImageDataUrl);
        if (!checked.ok) {
          res.status(400).json({ code: 'INVALID_QR_IMAGE', message: checked.message });
          return;
        }
        nextQrImage = checked.value;
      }

      const ts = new Date().toISOString();
      const actorName = getActorName(claims);
      const actorRoles = resolvePaymentActorRoles(claims, access.tenantId);
      existing.paymentSettings = {
        qrEnabled,
        qrImageDataUrl: nextQrImage,
        displayName,
        upiId: rawUpi || undefined,
        instructions: instructions || undefined,
        enabledMethods,
        updatedAt: ts,
        updatedBy: claims.sub,
        updatedByName: actorName,
      };
      serverIntegrations[hospitalId] = existing;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));

      appendServerAudit(
        { userId: claims.sub, userName: actorName, actorRole: actorRoles[0] || 'admin', tenantId: access.tenantId, hospitalId },
        'update',
        'billing',
        hospitalId,
        `Updated hospital payment QR settings (QR enabled: ${qrEnabled}, image set: ${Boolean(nextQrImage)})`
      );
      res.json({ ok: true, settings: { hospitalId, tenantId: access.tenantId, ...existing.paymentSettings } });
    });

    app.get('/api/v1/hospitals/:hospitalId/payment-qr/patient', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.params.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'CROSS_HOSPITAL_DENIED', message: 'You cannot view payment QR details for another hospital.' });
        return;
      }
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.deletedAt === null);
      const saved = serverIntegrations[hospitalId]?.paymentSettings;
      const base = saved ? saved : defaultPaymentSettings(hospitalId, access.tenantId);
      res.json({
        ok: true,
        paymentQr: {
          hospitalId,
          hospitalName: hosp?.name || base.displayName,
          contactPhone: hosp?.phone || undefined,
          qrEnabled: Boolean(base.qrEnabled && base.qrImageDataUrl),
          qrImageDataUrl: base.qrEnabled ? base.qrImageDataUrl : undefined,
          displayName: base.displayName,
          upiId: base.qrEnabled ? base.upiId : undefined,
          instructions: base.instructions,
          enabledMethods: base.enabledMethods,
        },
      });
    });

    app.get('/api/v1/billing/payment-submissions', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || '').trim();
      const billIdFilter = String(req.query.billId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }
      const all = (serverIntegrations[hospitalId]?.paymentSubmissions || []).filter(
        (s) => s.tenantId === access.tenantId && s.hospitalId === hospitalId
      );
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      const isPatient = Boolean(claims.isPatientPortal) || (roles.length > 0 && roles.every((r) => r === 'patient_portal'));
      let visible = all;
      if (isPatient) {
        const myPatIds = getAuthorizedPatientIdsForClaims(claims, access.tenantId, hospitalId);
        visible = all.filter((s) => s.submittedByUserId === claims.sub || myPatIds.has(s.patientId));
      } else if (!canManageHospitalPayments(claims, hospitalId)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Not authorized to view payment verification queue.' });
        return;
      }
      if (billIdFilter) {
        visible = visible.filter((s) => s.billId === billIdFilter);
      }
      res.json({ ok: true, submissions: visible.slice().sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)) });
    });

    app.post('/api/v1/billing/payment-submissions', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const body = req.body || {};
      const hospitalId = String(body.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'CROSS_HOSPITAL_DENIED', message: 'Access denied to this hospital.' });
        return;
      }
      const billId = String(body.billId || '').trim();
      const billNumber = String(body.billNumber || '').trim().slice(0, 60);
      const patientId = String(body.patientId || '').trim();
      const patientName = String(body.patientName || '').trim().slice(0, 120);
      const patientUhid = String(body.patientUhid || '').trim().slice(0, 40) || undefined;
      const amountPaise = Math.round(Number(body.amountPaise) || 0);
      const paymentMethod: 'bank_transfer' | 'upi_qr' = body.paymentMethod === 'bank_transfer' ? 'bank_transfer' : 'upi_qr';
      const utrReference = String(body.utrReference || '').trim().replace(/\s+/g, '').toUpperCase().slice(0, 64);
      const proofNote = String(body.proofNote || '').trim().slice(0, 300) || undefined;

      if (!billId || !billNumber || !patientId || amountPaise <= 0) {
        res.status(400).json({ code: 'INVALID_SUBMISSION', message: 'Bill, patient, and a valid positive payment amount are required.' });
        return;
      }
      if (!utrReference || utrReference.length < 6) {
        res.status(400).json({ code: 'INVALID_UTR', message: 'Please enter a valid UTR / transaction reference number (minimum 6 characters).' });
        return;
      }

      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      const isPatient = Boolean(claims.isPatientPortal) || (roles.length > 0 && roles.every((r) => r === 'patient_portal'));
      if (isPatient) {
        const myPatIds = getAuthorizedPatientIdsForClaims(claims, access.tenantId, hospitalId);
        if (!myPatIds.has(patientId)) {
          res.status(403).json({ code: 'PATIENT_MISMATCH', message: 'You can only submit payment references for your own or linked family bills.' });
          return;
        }
      }

      const existingRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      const subs = existingRec.paymentSubmissions || [];
      const dup = subs.find(
        (s) => s.tenantId === access.tenantId && s.utrReference === utrReference && s.status !== 'rejected'
      );
      if (dup) {
        res.status(409).json({
          code: 'DUPLICATE_UTR',
          message: `Transaction reference ${utrReference} has already been submitted (${dup.status.replace('_', ' ')}).`,
        });
        return;
      }

      const ts = new Date().toISOString();
      const submission = {
        id: `pmsub-${crypto.randomUUID().slice(0, 12)}`,
        tenantId: access.tenantId,
        hospitalId,
        branchId: String(body.branchId || '').trim() || undefined,
        billId,
        billNumber,
        patientId,
        patientName: patientName || 'Patient',
        patientUhid,
        amountPaise,
        paymentMethod,
        utrReference,
        proofNote,
        status: 'pending_verification' as const,
        submittedByUserId: claims.sub,
        submittedByName: getActorName(claims),
        submittedAt: ts,
      };
      existingRec.paymentSubmissions = [submission, ...subs].slice(0, 1000);
      serverIntegrations[hospitalId] = existingRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));

      appendServerAudit(
        { userId: claims.sub, userName: submission.submittedByName, actorRole: roles[0] || 'patient_portal', tenantId: access.tenantId, hospitalId, branchId: submission.branchId },
        'create',
        'billing',
        submission.id,
        `Submitted manual payment reference ${utrReference} for bill ${billNumber} (pending staff verification)`
      );
      res.status(201).json({ ok: true, submission });
    });

    app.post('/api/v1/billing/payment-submissions/:submissionId/review', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const submissionId = String(req.params.submissionId || '').trim();
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const decision = req.body?.decision === 'verify' ? 'verify' : req.body?.decision === 'reject' ? 'reject' : '';
      const reviewNote = String(req.body?.reviewNote || '').trim().slice(0, 300) || undefined;
      const receiptNumber = String(req.body?.receiptNumber || '').trim().slice(0, 60) || undefined;

      if (!decision) {
        res.status(400).json({ code: 'INVALID_DECISION', message: 'Decision must be verify or reject.' });
        return;
      }
      if (!canManageHospitalPayments(claims, hospitalId)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only authorized billing staff or hospital admins can verify payments.' });
        return;
      }
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }
      if (decision === 'reject' && (!reviewNote || reviewNote.length < 3)) {
        res.status(400).json({ code: 'REASON_REQUIRED', message: 'Please provide a brief reason when rejecting a payment submission.' });
        return;
      }
      const existingRec = serverIntegrations[hospitalId];
      const sub = (existingRec?.paymentSubmissions || []).find(
        (s) => s.id === submissionId && s.tenantId === access.tenantId && s.hospitalId === hospitalId
      );
      if (!sub) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Payment submission not found.' });
        return;
      }
      if (sub.status !== 'pending_verification') {
        res.status(409).json({ code: 'ALREADY_REVIEWED', message: `Submission has already been ${sub.status}.` });
        return;
      }
      const ts = new Date().toISOString();
      const reviewerName = getActorName(claims);
      const reviewerRoles = resolvePaymentActorRoles(claims, access.tenantId);
      sub.status = decision === 'verify' ? 'verified' : 'rejected';
      sub.reviewedByUserId = claims.sub;
      sub.reviewedByName = reviewerName;
      sub.reviewedAt = ts;
      sub.reviewNote = reviewNote;
      if (receiptNumber) sub.receiptNumber = receiptNumber;

      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));
      appendServerAudit(
        { userId: claims.sub, userName: reviewerName, actorRole: reviewerRoles[0] || 'admin', tenantId: access.tenantId, hospitalId, branchId: sub.branchId },
        'update',
        'billing',
        sub.id,
        `${decision === 'verify' ? 'Verified' : 'Rejected'} manual payment ${sub.utrReference} for bill ${sub.billNumber}`
      );
      res.json({ ok: true, submission: sub });
    });

    // =========================================================================
    // Assistive AI Assistant (Server-Side Gemini + Honest Health + Explicit Demo)
    // =========================================================================
    const ALLOWED_AI_PANELS = new Set<AiPanelContext>([
      'reception',
      'doctor',
      'nursing',
      'lab',
      'pharmacy',
      'store',
      'billing',
      'owner',
      'general',
    ]);

    const ALLOWED_AI_FEATURE_KEYS = new Set([
      'visit_note_draft',
      'chart_summary',
      'billing_anomaly',
      'no_show_risk',
      'owner_kpi_qa',
    ]);

    function isServerAiFeatureEnabled(tenantId: string, featureKey: string): boolean {
      if (!ALLOWED_AI_FEATURE_KEYS.has(featureKey)) return true;
      const cfg = (serverDb.aiFeatureConfigs || []).find(
        (c) => c.tenantId === tenantId && c.deletedAt === null
      );
      if (!cfg) return true;
      const flag = (cfg.features as Record<string, boolean> | undefined)?.[featureKey];
      return flag !== false;
    }

    app.get('/api/v1/ai/health', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Staff session required for Assistive AI health check.' });
        return;
      }
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      if (!isStaffAuthorizedForAi(roles)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Your role does not have access to the Assistive AI Workbench.' });
        return;
      }
      const liveVerify = req.query.verify === '1' || req.query.verify === 'true';
      const health = await checkGeminiHealth({ liveVerify });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, ...health, hospitalId });
    });

    app.get('/api/v1/ai/features', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Staff session required.' });
        return;
      }
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital tenant.' });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      if (!isStaffAuthorizedForAi(roles)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Unauthorized role.' });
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
        ...(cfg?.features || {}),
      };
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, tenantId: access.tenantId, hospitalId, features });
    });

    app.post('/api/v1/ai/feature-toggle', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Staff session required.' });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital tenant.' });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      if (!isAuthorizedForAiPanel(roles, 'owner')) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Owner or Admin role required to toggle AI features.' });
        return;
      }
      const feature = String(req.body?.feature || '').trim();
      if (!ALLOWED_AI_FEATURE_KEYS.has(feature)) {
        res.status(400).json({ code: 'INVALID_FEATURE', message: `Unknown AI feature "${feature}".` });
        return;
      }
      const enabled = Boolean(req.body?.enabled);
      if (!Array.isArray(serverDb.aiFeatureConfigs)) {
        serverDb.aiFeatureConfigs = [];
      }
      const now = new Date().toISOString();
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
            owner_kpi_qa: true,
          },
          providerName: 'Server AI Policy',
          modelId: 'policy',
          isMockProvider: false,
          createdAt: now,
          createdBy: claims.sub,
          updatedAt: now,
          updatedBy: claims.sub,
          version: 1,
          deletedAt: null,
        };
        serverDb.aiFeatureConfigs.push(cfg);
      }
      (cfg.features as Record<string, boolean>)[feature] = enabled;
      cfg.updatedAt = now;
      cfg.updatedBy = claims.sub;
      cfg.version = (cfg.version || 1) + 1;
      appendServerAudit(
        { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || 'admin', tenantId: access.tenantId, hospitalId },
        'update',
        'ai_assistant',
        cfg.id,
        `${enabled ? 'Enabled' : 'Disabled'} AI feature "${feature}" for tenant`
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, tenantId: access.tenantId, feature, enabled, features: cfg.features });
    });

    app.post('/api/v1/ai/chat', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Staff session required for Assistive AI.' });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital tenant.' });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      const rawPanel = String(req.body?.panelContext || 'general').trim().toLowerCase() as AiPanelContext;
      const panelContext: AiPanelContext = ALLOWED_AI_PANELS.has(rawPanel) ? rawPanel : 'general';

      if (!isAuthorizedForAiPanel(roles, panelContext)) {
        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || 'unknown', tenantId: access.tenantId, hospitalId },
          'access_denied',
          'ai_assistant',
          hospitalId,
          `Denied AI chat access for panel=${panelContext}`
        );
        res.status(403).json({
          code: 'FORBIDDEN',
          message: `Your role is not authorized to use AI context "${panelContext}".`,
        });
        return;
      }

      if (panelContext === 'owner' && !isServerAiFeatureEnabled(access.tenantId, 'owner_kpi_qa')) {
        res.status(403).json({
          code: 'FEATURE_DISABLED',
          message: 'AI feature "owner_kpi_qa" is disabled for this hospital tenant.',
        });
        return;
      }

      const mode = req.body?.mode === 'demo' ? 'demo' : 'live';
      const language = typeof req.body?.language === 'string' ? req.body.language : undefined;
      const message = String(req.body?.message || '');
      const history = Array.isArray(req.body?.history) ? req.body.history : [];
      const contextSummary =
        req.body?.contextSummary && typeof req.body.contextSummary === 'object'
          ? (req.body.contextSummary as Record<string, unknown>)
          : undefined;

      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.tenantId === access.tenantId);

      // Attach server-verified aggregate KPIs for owner panel (ZERO PHI)
      let enrichedContext = contextSummary;
      if (panelContext === 'owner') {
        const tenantBills = (serverDb.billingDocuments || []).filter(
          (b) => b.tenantId === access.tenantId && b.hospitalId === hospitalId && b.deletedAt === null && b.status !== 'cancelled_by_credit_note'
        );
        const tenantBeds = (serverDb.beds || []).filter(
          (b) => b.tenantId === access.tenantId && b.hospitalId === hospitalId && b.deletedAt === null && b.status !== 'maintenance' && b.status !== 'blocked'
        );
        const occupiedBeds = tenantBeds.filter((b) => b.status === 'occupied').length;
        const tenantApts = (serverDb.appointments || []).filter(
          (a) => a.tenantId === access.tenantId && a.hospitalId === hospitalId && a.deletedAt === null
        );
        const billedPaise = tenantBills.reduce((s, b) => s + (b.netPayablePaise || 0), 0);
        const paidPaise = tenantBills.reduce((s, b) => s + (b.paidPaise || 0), 0);
        enrichedContext = {
          ...(contextSummary || {}),
          totalBilledINR: Math.round(billedPaise / 100),
          totalCollectedINR: Math.round(paidPaise / 100),
          collectionRatioPercent: billedPaise > 0 ? Math.round((paidPaise / billedPaise) * 100) : 0,
          activeOperationalBeds: tenantBeds.length,
          occupiedBeds,
          occupancyPercent: tenantBeds.length > 0 ? Math.round((occupiedBeds / tenantBeds.length) * 100) : 0,
          appointmentsCount: tenantApts.length,
          phiIncluded: false,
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
          roleCode: roles[0],
        });

        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || 'staff', tenantId: access.tenantId, hospitalId },
          'create',
          'ai_assistant',
          hospitalId,
          `AI chat (${panelContext}, lang=${out.language}, mode=${out.isDemoFallback ? 'demo' : 'live'}, model=${out.model}, promptLen=${message.trim().length}, topic="${redactPhiForAudit(message).slice(0, 48)}")`
        );
        res.setHeader('Cache-Control', 'no-store');
        res.json(out);
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : 'AI request failed.';
        const isQuota = /429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMsg);
        const status = rawMsg.startsWith('INVALID_MESSAGE:')
          ? 400
          : rawMsg.startsWith('GEMINI_NOT_CONFIGURED:')
            ? 503
            : rawMsg.startsWith('DEPRECATED_MODEL:')
              ? 503
              : isQuota
                ? 429
                : 502;
        const code = rawMsg.startsWith('INVALID_MESSAGE:')
          ? 'INVALID_MESSAGE'
          : rawMsg.startsWith('GEMINI_NOT_CONFIGURED:')
            ? 'GEMINI_NOT_CONFIGURED'
            : rawMsg.startsWith('DEPRECATED_MODEL:')
              ? 'DEPRECATED_MODEL'
              : isQuota
                ? 'GEMINI_QUOTA_EXCEEDED'
                : 'GEMINI_UNAVAILABLE';
        const messageClean = rawMsg.replace(/^[A-Z_]+:\s*/, '');
        res.status(status).json({
          ok: false,
          code,
          status: code === 'GEMINI_NOT_CONFIGURED' ? 'DEMO MODE' : 'AI UNAVAILABLE',
          message: messageClean,
        });
      }
    });

    app.post('/api/v1/ai/draft', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Staff session required.' });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital tenant.' });
        return;
      }
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      const feature = String(req.body?.feature || 'general').trim();
      const panelMap: Record<string, AiPanelContext> = {
        visit_note_draft: 'doctor',
        chart_summary: 'doctor',
        billing_anomaly: 'billing',
        no_show_risk: 'reception',
        owner_kpi_qa: 'owner',
      };
      const panelContext = panelMap[feature] || 'general';
      if (!isAuthorizedForAiPanel(roles, panelContext)) {
        res.status(403).json({ code: 'FORBIDDEN', message: `Role not authorized for AI draft feature "${feature}".` });
        return;
      }

      if (ALLOWED_AI_FEATURE_KEYS.has(feature) && !isServerAiFeatureEnabled(access.tenantId, feature)) {
        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || 'staff', tenantId: access.tenantId, hospitalId },
          'access_denied',
          'ai_assistant',
          hospitalId,
          `Blocked disabled AI feature "${feature}"`
        );
        res.status(403).json({
          code: 'FEATURE_DISABLED',
          message: `AI feature "${feature.replace(/_/g, ' ')}" is turned off for this hospital tenant.`,
        });
        return;
      }

      const mode = req.body?.mode === 'demo' ? 'demo' : 'live';
      const language = typeof req.body?.language === 'string' ? req.body.language : undefined;
      const prompt = String(req.body?.prompt || '').trim();
      const hosp = (serverDb.hospitals || []).find((h) => h.id === hospitalId && h.tenantId === access.tenantId);

      try {
        const out = await runAiChat({
          panelContext,
          message: prompt,
          mode,
          language,
          contextSummary:
            req.body?.contextSummary && typeof req.body.contextSummary === 'object'
              ? (req.body.contextSummary as Record<string, unknown>)
              : undefined,
          hospitalName: hosp?.name,
          roleCode: roles[0],
        });
        appendServerAudit(
          { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || 'staff', tenantId: access.tenantId, hospitalId },
          'create',
          'ai_assistant',
          hospitalId,
          `AI draft (${feature}, lang=${out.language}, mode=${out.isDemoFallback ? 'demo' : 'live'}, model=${out.model}, promptLen=${prompt.length})`
        );
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ...out, feature });
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : 'AI draft failed.';
        const isQuota = /429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMsg);
        const status = rawMsg.startsWith('INVALID_MESSAGE:')
          ? 400
          : rawMsg.startsWith('GEMINI_NOT_CONFIGURED:')
            ? 503
            : rawMsg.startsWith('DEPRECATED_MODEL:')
              ? 503
              : isQuota
                ? 429
                : 502;
        const code = rawMsg.startsWith('INVALID_MESSAGE:')
          ? 'INVALID_MESSAGE'
          : rawMsg.startsWith('GEMINI_NOT_CONFIGURED:')
            ? 'GEMINI_NOT_CONFIGURED'
            : rawMsg.startsWith('DEPRECATED_MODEL:')
              ? 'DEPRECATED_MODEL'
              : isQuota
                ? 'GEMINI_QUOTA_EXCEEDED'
                : 'GEMINI_UNAVAILABLE';
        res.status(status).json({
          ok: false,
          code,
          status: code === 'GEMINI_NOT_CONFIGURED' ? 'DEMO MODE' : 'AI UNAVAILABLE',
          message: rawMsg.replace(/^[A-Z_]+:\s*/, ''),
        });
      }
    });

    // =========================================================================
    // ABDM Sandbox Configuration, Verification & FHIR R4 Validation
    // =========================================================================
    app.get('/api/v1/abdm/status', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Staff session required.' });
        return;
      }
      const hospitalId = String(req.query.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital ABDM status.' });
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
        (a) =>
          a.tenantId === access.tenantId &&
          (!a.hospitalId || a.hospitalId === hospitalId) &&
          (a.resource === 'compliance_hardening' || a.resource === 'abdm')
      );

      const isDemoData =
        process.env.NODE_ENV !== 'production' ||
        access.tenantId === 'ten-arogya' ||
        access.tenantId === 'ten-surya';

      const statusPayload = buildAbdmStatusResponse({
        hospitalId,
        tenantId: access.tenantId,
        hospitalName: hosp?.name || 'TAQVION Hospital',
        config: serverIntegrations[hospitalId]?.abdmConfig,
        isDemoData,
        counts: {
          totalPatients: pats.length,
          abhaFieldsPopulated: pats.filter((p) => Boolean(p.abhaNumber)).length,
          careContexts: ccs.length,
          consentArtefacts: arts.length,
          auditEvents: audits.length,
        },
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(statusPayload);
    });

    app.post('/api/v1/abdm/config', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Admin authorization required.' });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }
      if (!isHospitalAdminForTenant(claims, access.tenantId)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Owner or Hospital Admin can update ABDM HIP configuration.' });
        return;
      }

      const hipId = String(req.body?.hipId || '').trim().slice(0, 80);
      const hipName = String(req.body?.hipName || '').trim().slice(0, 120);
      const facilityId = String(req.body?.facilityId || '').trim().slice(0, 80);
      const environment: 'sandbox' | 'production' = req.body?.environment === 'production' ? 'production' : 'sandbox';
      const cbCheck = validateCallbackBaseUrl(req.body?.callbackBaseUrl);
      if (!cbCheck.ok) {
        res.status(400).json({ code: 'INVALID_CALLBACK_URL', message: cbCheck.reason });
        return;
      }

      const actorName = getActorName(claims);
      const existingRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      const prevConfig = existingRec.abdmConfig;
      const nextConfig: AbdmHospitalConfig = {
        hipId,
        hipName,
        facilityId,
        environment,
        callbackBaseUrl: cbCheck.value || '',
        updatedAt: new Date().toISOString(),
        updatedByName: actorName,
        // Never preserve verified sandbox state when config changes
        lastSandboxVerifyAt: prevConfig?.lastSandboxVerifyAt,
        lastSandboxVerifyOk: false,
        lastSandboxVerifyMessage: 'Configuration updated — re-verify ABDM sandbox connectivity.',
      };
      existingRec.abdmConfig = nextConfig;
      serverIntegrations[hospitalId] = existingRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));

      appendServerAudit(
        { userId: claims.sub, userName: actorName, actorRole: 'admin', tenantId: access.tenantId, hospitalId },
        'update',
        'abdm',
        hospitalId,
        `Updated ABDM HIP metadata (env=${environment}, hipIdSet=${Boolean(hipId)}, facilityIdSet=${Boolean(facilityId)})`
      );
      res.json({ ok: true, hospitalConfig: nextConfig });
    });

    app.post('/api/v1/abdm/verify-sandbox', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Admin authorization required.' });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }
      if (!isHospitalAdminForTenant(claims, access.tenantId)) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Only Hospital Owner or Hospital Admin can verify ABDM sandbox connectivity.' });
        return;
      }

      const verifyRes = await verifyAbdmSandboxSession();
      const existingRec = serverIntegrations[hospitalId] || { hospitalId, tenantId: access.tenantId };
      existingRec.abdmConfig = {
        environment: existingRec.abdmConfig?.environment || 'sandbox',
        ...(existingRec.abdmConfig || {}),
        lastSandboxVerifyAt: verifyRes.verifiedAt,
        lastSandboxVerifyOk: verifyRes.ok,
        lastSandboxVerifyMessage: verifyRes.message,
      };
      serverIntegrations[hospitalId] = existingRec;
      writeFileAtomic(INTEGRATIONS_FILE, JSON.stringify(serverIntegrations, null, 2));

      appendServerAudit(
        { userId: claims.sub, userName: getActorName(claims), actorRole: 'admin', tenantId: access.tenantId, hospitalId },
        'update',
        'abdm',
        hospitalId,
        `ABDM sandbox verification attempt -> ${verifyRes.ok ? 'SANDBOX CONNECTED' : 'NOT CONNECTED'}`
      );
      res.setHeader('Cache-Control', 'no-store');
      res.status(verifyRes.ok ? 200 : 503).json({
        ...verifyRes,
        status: verifyRes.ok ? 'SANDBOX CONNECTED' : 'NOT CONNECTED',
      });
    });

    app.post('/api/v1/abdm/validate-fhir', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (claims.isPatientPortal) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Staff session required.' });
        return;
      }
      const hospitalId = String(req.body?.hospitalId || claims.hospitalId || '').trim();
      const access = canAccessHospital(claims, hospitalId);
      if (!access.ok || !access.tenantId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Access denied to this hospital.' });
        return;
      }
      const bundle = req.body?.bundle as FhirR4Bundle | undefined;
      if (!bundle || typeof bundle !== 'object') {
        res.status(400).json({ code: 'INVALID_BUNDLE', message: 'FHIR R4 bundle JSON object is required.' });
        return;
      }
      const validation = validateFhirR4Bundle(bundle);
      const roles = resolvePaymentActorRoles(claims, access.tenantId);
      appendServerAudit(
        { userId: claims.sub, userName: getActorName(claims), actorRole: roles[0] || 'staff', tenantId: access.tenantId, hospitalId },
        'create',
        'abdm',
        String(bundle.id || 'fhir-bundle'),
        `Server-validated FHIR R4 bundle (valid=${validation.valid}, resources=${Object.values(validation.resourceCounts).reduce((a, b) => a + b, 0)}, errors=${validation.errors.length})`
      );
      res.json({
        ok: true,
        validation,
        validatorScope: 'LOCAL_STRUCTURAL_R4_ONLY',
        nhaValidatorConnected: false,
      });
    });

    // =========================================================================
    // Demo Access Management (Founder-only admin routes + Demo login/panel APIs)
    // =========================================================================
    const demoAccess = createDemoAccessController({
      dataDir: DATA_DIR,
      getServerDb: () => serverDb,
      hashPasswordScrypt,
      verifyPasswordScrypt,
      signToken: (payload, ttlSeconds) => {
        const jti = crypto.randomUUID();
        const ttl = typeof ttlSeconds === 'number' && ttlSeconds > 0 ? ttlSeconds : 60 * 60 * 12;
        const exp = Math.floor(Date.now() / 1000) + ttl;
        const fullPayload = Buffer.from(JSON.stringify({ ...payload, jti, exp })).toString('base64url');
        const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(fullPayload).digest('base64url');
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
          res.status(403).json({ code: 'FORBIDDEN', message: 'Founder / Platform Super Admin privilege required.' });
          return null;
        }
        return { sub: claims.sub, email: claims.email, userName: getActorName(claims) };
      },
      writeFileAtomic,
    });
    demoAccess.registerRoutes(app);

    // =========================================================================
    // Founder Atomic Tenant Provisioning
    // =========================================================================
    app.post('/api/v1/platform/tenants/provision', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isSuperAdmin || claims.isDemoAccess) {
        res.status(403).json({
          code: 'FORBIDDEN',
          message: 'Only Platform Super Admin (Founder) can provision real hospital tenants.',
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
            serverCreds[userId] = { userId, email, salt, hash, source: 'setup', updatedAt: ts };
            writeFileAtomic(CREDS_FILE, JSON.stringify(serverCreds, null, 2));
          },
          idempotencyMap: serverMeta.provisionedIdempotency,
          actorUserId: claims.sub,
        },
        (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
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
            actorRole: 'Platform Super Admin',
            tenantId: result.tenant.id,
            hospitalId: result.hospital.id,
            branchId: result.branch.id,
          },
          'create',
          'tenants',
          result.tenant.id,
          `Provisioned hospital tenant "${result.tenant.name}" (${result.hospital.code})`
        );
        persistServerState(undefined, null, true);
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
        db: filterDbForAllowedTenants(serverDb, null),
      });
    });

    // =========================================================================
    // Patient Portal Feedback & Grievance Endpoints (Patient-Scoped Only)
    // =========================================================================
    app.get('/api/v1/patient-portal/feedback', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Patient portal session required.' });
        return;
      }
      const requestedPatientId = String(req.query.patientId || claims.patientId).trim();
      if (requestedPatientId !== claims.patientId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Cannot access another patient’s feedback records.' });
        return;
      }
      const tickets = listPatientFeedbackTickets(serverDb, claims.tenantId, claims.hospitalId, claims.patientId);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, tickets });
    });

    app.post('/api/v1/patient-portal/feedback', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Patient portal session required.' });
        return;
      }
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const requestedPatientId = String(body.patientId || claims.patientId).trim();
      if (requestedPatientId !== claims.patientId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Cannot submit feedback for another patient.' });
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
        subject: String(body.subject || ''),
        comments: String(body.comments || body.description || ''),
        id: typeof body.id === 'string' ? body.id : undefined,
        ticketNumber: typeof body.ticketNumber === 'string' ? body.ticketNumber : undefined,
        createdAt: typeof body.createdAt === 'string' ? body.createdAt : undefined,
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
            actorRole: 'patient_portal',
            tenantId: claims.tenantId,
            hospitalId: claims.hospitalId,
            branchId: out.ticket.branchId,
          },
          'create',
          'grievance',
          out.ticket.id,
          `Patient feedback submitted (${out.ticket.ticketNumber})`
        );
        persistServerState(undefined, new Set([claims.tenantId]), false);
      }
      res.status(out.deduplicated ? 200 : 201).json({
        ok: true,
        ticket: out.ticket,
        deduplicated: out.deduplicated,
      });
    });

    app.post('/api/v1/patient-portal/feedback/reconcile', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Patient portal session required.' });
        return;
      }
      if (!serverMeta.grievanceSequences) {
        serverMeta.grievanceSequences = {};
      }
      const incoming = Array.isArray(req.body?.tickets) ? req.body.tickets : [];
      let migratedCount = 0;
      let skippedCount = 0;

      for (const raw of incoming) {
        if (!raw || typeof raw !== 'object') {
          skippedCount += 1;
          continue;
        }
        const item = raw as Record<string, unknown>;
        const targetPid = String(item.patientId || '').trim();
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
          subject: String(item.subject || 'Patient Feedback'),
          comments: String(item.description || item.comments || 'Migrated feedback'),
          id: typeof item.id === 'string' ? item.id : undefined,
          ticketNumber: typeof item.ticketNumber === 'string' ? item.ticketNumber : undefined,
          createdAt: typeof item.createdAt === 'string' ? item.createdAt : undefined,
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
        persistServerState(undefined, new Set([claims.tenantId]), false);
      }

      const tickets = listPatientFeedbackTickets(serverDb, claims.tenantId, claims.hospitalId, claims.patientId);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, migratedCount, skippedCount, tickets });
    });

    app.post('/api/v1/patient-portal/feedback/:ticketId/acknowledge', (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Patient portal session required.' });
        return;
      }
      const ticketId = String(req.params.ticketId || '').trim();
      const ticket = (serverDb.grievanceTickets || []).find(
        (t) =>
          t.id === ticketId &&
          t.deletedAt === null &&
          t.tenantId === claims.tenantId &&
          t.hospitalId === claims.hospitalId &&
          t.patientId === claims.patientId
      );
      if (!ticket) {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Feedback ticket not found for this patient.' });
        return;
      }
      const ts = new Date().toISOString();
      ticket.status = 'acknowledged';
      ticket.patientAcknowledged = true;
      ticket.patientAcknowledgedAt = ts;
      if (typeof req.body?.rating === 'number' && Number.isFinite(req.body.rating)) {
        ticket.patientRating = Math.min(5, Math.max(1, Math.round(req.body.rating)));
      }
      if (typeof req.body?.comment === 'string' && req.body.comment.trim()) {
        ticket.patientFeedbackComment = req.body.comment.trim().slice(0, 1000);
      }
      ticket.updatedAt = ts;
      ticket.updatedBy = claims.patientId;
      ticket.version = (ticket.version || 1) + 1;
      persistServerState(undefined, new Set([claims.tenantId]), false);
      res.json({ ok: true, ticket });
    });

    // =========================================================================
    // Patient Portal AI Assistant (Strictly Patient-Scoped, Zero Staff Access)
    // =========================================================================
    app.get('/api/v1/patient-portal/ai/health', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Patient portal session required.' });
        return;
      }
      const health = await checkGeminiHealth({ liveVerify: false });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        status: health.status,
        configured: health.configured,
        isDemoFallback: health.isDemoFallback,
        reason: health.reason,
      });
    });

    app.post('/api/v1/patient-portal/ai/chat', async (req, res) => {
      const claims = requireAuth(req, res);
      if (!claims) return;
      if (!claims.isPatientPortal || !claims.patientId) {
        res.status(403).json({ code: 'FORBIDDEN', message: 'Patient portal session required.' });
        return;
      }
      const requestedPatientId = String(req.body?.patientId || claims.patientId).trim();
      const requestedHospitalId = String(req.body?.hospitalId || claims.hospitalId).trim();
      if (requestedPatientId !== claims.patientId || requestedHospitalId !== claims.hospitalId) {
        res.status(403).json({
          code: 'FORBIDDEN',
          message: 'Patient assistant can only access your own hospital account.',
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
          message: String(req.body?.message || ''),
          language: typeof req.body?.language === 'string' ? req.body.language : undefined,
          mode: req.body?.mode === 'demo' ? 'demo' : 'live',
          summary,
        });
        appendServerAudit(
          {
            userId: claims.patientId,
            userName: 'Patient Portal User',
            actorRole: 'patient_portal',
            tenantId: claims.tenantId,
            hospitalId: claims.hospitalId,
          },
          'create',
          'patient_portal',
          claims.patientId,
          `Patient AI (${out.responseKind}, lang=${out.language}, mode=${out.isDemoFallback ? 'demo' : 'live'})`
        );
        res.setHeader('Cache-Control', 'no-store');
        res.json(out);
      } catch (err) {
        const raw = err instanceof Error ? err.message : 'Patient assistant error.';
        const isQuota = /429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw);
        const status = raw.startsWith('INVALID_MESSAGE:')
          ? 400
          : raw.startsWith('GEMINI_NOT_CONFIGURED:')
            ? 503
            : isQuota
              ? 429
              : 502;
        const code = raw.startsWith('INVALID_MESSAGE:')
          ? 'INVALID_MESSAGE'
          : raw.startsWith('GEMINI_NOT_CONFIGURED:')
            ? 'GEMINI_NOT_CONFIGURED'
            : isQuota
              ? 'GEMINI_QUOTA_EXCEEDED'
              : 'GEMINI_UNAVAILABLE';
        res.status(status).json({
          ok: false,
          code,
          status: code === 'GEMINI_NOT_CONFIGURED' ? 'DEMO MODE' : 'AI UNAVAILABLE',
          message: raw.replace(/^[A-Z_]+:\s*/, ''),
        });
      }
    });
  }

  return app;
}
