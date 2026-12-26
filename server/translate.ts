import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import multer from 'multer';
import { GoogleGenAI } from '@google/genai';
import { DATA_DIR, db } from './db.ts';
import { jobFetch, jobSleep, raceJobAbort, runWithJobSignal, currentJobSignal } from './jobSignal.ts';
import { stripTagsPreservingBreaks } from '../shared/translationFormat.ts';
import { detectMessageLanguage } from '../shared/languages.ts';
import {
  CHAT_MODEL_PRIORITY,
  CompanionApiError,
  LITE_MODEL_PRIORITY,
  callGroqChatCompletion,
  getCandidateModels,
  getGroqApiKey,
  isGroqRateLimited,
  isMikoGroqConfigured,
  parseJsonObject,
} from './mikoClient.ts';
import {
  appendSetCookie,
  hashSecretSha256,
  parseCookies,
  rateLimit,
  requireAdmin,
  timingSafeEqualStr,
  verifyPersistentDeviceCookieAsync,
  verifySessionToken,
} from './auth.ts';
import { getPlatformConfig } from './config.ts';
import {
  cancelB2LargeFile,
  deleteFileVersionFromB2,
  downloadFileFromB2ById,
  findB2FileByName,
  finishB2LargeFile,
  isB2Configured,
  listB2UnfinishedLargeFiles,
  startB2LargeFile,
  uploadB2LargeFilePart,
  uploadBufferToB2,
} from './b2.ts';
import {
  decodeDevicePayload,
  DEVICE_EPUB_MAX_BYTES,
  DEVICE_EPUB_MAX_MB,
  DEVICE_PART_BYTES,
  DEVICE_PAYLOAD_MAX_BYTES,
  DEVICE_WHOLE_MAX_BYTES,
  DevicePayloadError,
  deviceUploadPartLength,
  deviceUploadTotalParts,
  validateDeviceBook,
  type DeviceOriginalInfo,
} from './deviceEpub.ts';
import { sendBufferWithoutLargeLength, streamFileWithoutLargeLength } from './httpLimits.ts';
import { sendPushNotificationToUser } from './push.ts';
import { rememberFactDirect } from './gbrain.ts';
import { saveMessageToUserSelfChat } from './savedMessages.ts';
import {
  hydrateTranslateJobFilesFromCloud,
  isCloudSqlActive,
  persistPlatformSettingKeyToCloudBg,
  persistTranslateCodeToCloudBg,
  persistTranslateCooldownToCloudBg,
  persistTranslateDailyClaimToCloudBg,
  persistTranslateJobFilesToCloud,
  persistTranslateJobFilesToCloudBg,
  persistTranslateJobToCloud,
  persistTranslateJobToCloudBg,
  removeTranslateCodeFromCloudBg,
  removeTranslateJobFromCloud,
  syncTranslateDataFromCloud,
  setCloudJobStopSignal,
  readCloudJobStopSignal,
  clearCloudJobStopSignal,
} from './cloudSync.ts';
import { isCloudSqlConfigured } from '../src/db/index.ts';
import {
  BOOK_BRAIN_REVIEW_MILESTONES,
  BOOK_BRAIN_TOTAL_RUNS,
  applyBookBrainReviewResponse,
  buildBookBrainPrompt,
  buildBookBrainReviewPrompt,
  parseBookBrainResponse,
  buildCoreGlossaryBlock,
  buildSceneCastBlock,
  selectReviewPairs,
  type BrainReviewPair,
} from './bookBrain.ts';
import {
  buildSampleJapaneseNovelEpub,
  exportTranslatedEpub,
  MAX_EPUB_BYTES,
  MAX_EPUB_MB,
  parseEpubBuffer,
  sanitizeTranslatedInlineHtml,
  stripRubyFurigana,
  SUPPORTED_LANGUAGES,
  type EpubAssetCounts,
  type EpubChapter,
  type EpubSegment,
  type SupportedLanguage,
} from './epub.ts';
import {
  getEngineConfig,
  saveEngineConfig,
  resetEngineConfig,
  getEngineHistory,
  restoreEngineVersion,
  refreshEngineConfigFromCloud,
  buildEngineSystemPrompt,
  getHonorificInstructions,
  getBookBrainModelConfig,
  saveBookBrainModelConfig,
  getDefaultTranslationPrompt,
  getDefaultGlossaryPrompt,
  getLockedFormatPreview,
  fillPromptPlaceholders,
  type ConfigurableEngine,
  type EngineConfig,
} from './translateEngineConfig.ts';
import { refreshAdminSecretsFromCloud } from './adminSecrets.ts';
import {
  listCustomEngines,
  getCustomEngine,
  createCustomEngine,
  updateCustomEngine,
  addCustomEngineKey,
  updateCustomEngineKey,
  deleteCustomEngineKey,
  setCustomEngineStatus,
  deleteCustomEngine,
  duplicateCustomEngine,
  getCustomEngineHistory,
  restoreCustomEngineVersion,
  getCustomEngineStats,
  resetCustomEngineStats,
  getEngineTombstoneName,
  ENGINE_PRESETS,
  decryptApiKey,
  scrubSecretsFromString,
  type CustomEngine,
} from './customEngines.ts';
import { callCustomEngineOnce, CustomEngineFatalError } from './customEngineClient.ts';
import { OWN_KEY_DEVICE_WAIT_MESSAGE, onOwnKeyDeviceOnline } from './ownKeyRelay.ts';
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';
import { getBookBrainTargetRules } from './translationStyle.ts';
import {
  freeCodePrefix,
  getFreeDailyPromo,
  refreshFreeDailyPromo,
  saveFreeDailyPromo,
} from './freeDailyPromo.ts';
import {
  activateUserApiKey,
  adminDeleteUserApiKey,
  adminListUserApiKeys,
  deactivateUserApiKey,
  getActiveUserKeyAccess,
  getUserApiKey,
  isUserKeyEngineId,
  noteUserKeyJobCompleted,
  removeUserApiKey,
  submitUserApiKey,
  userKeyForRequest,
} from './userApiKeys.ts';
import {
  withKiraKeyLease,
  releaseKiraJob,
  parkKiraKey,
  hasHealthyKiraKey,
  getConfiguredKiraKeyNames,
  getFirstKiraApiKey,
  getAllKiraApiKeys,
  getKiraKeyPoolStatus,
  kiraKeySlotNumber,
  withNovaKeyLease,
  releaseNovaJob,
  parkNovaKey,
  hasHealthyNovaKey,
  getConfiguredNovaKeyNames,
  getFirstNovaApiKey,
  getAllNovaApiKeys,
  getNovaKeyPoolStatus,
  novaKeySlotNumber,
} from './kiraKeyPool.ts';
import {
  checkAiLimitByKey,
  checkTranslateStartLimit,
  extractClientIp,
  getSessionUserIdFast,
  recordSecurityBlock,
  sendRateLimit429,
  strike,
} from './security.ts';

export type BuiltInTier = 'pro' | 'lite_pro' | 'lite_max' | 'spitze' | 'bunny' | 'poop' | 'nova';
export type EngineTier = BuiltInTier | `custom_${string}`;
export type TranslationMode = 'bilingual' | 'only';

export function isCustomTier(t: string): t is `custom_${string}` {
  return typeof t === 'string' && t.startsWith('custom_');
}

export function isBuiltInTier(t: string): t is BuiltInTier {
  return (
    t === 'pro' ||
    t === 'lite_pro' ||
    t === 'lite_max' ||
    t === 'spitze' ||
    t === 'bunny' ||
    t === 'poop' ||
    t === 'nova'
  );
}

export function isJsonPipelineTier(t: string): boolean {
  return t === 'poop' || t === 'nova' || isCustomTier(t);
}

// Strictly masked labels for user-facing studio & API responses (NEVER reveal underlying AI/provider)
const TIER_PUBLIC_LABELS: Record<BuiltInTier, string> = {
  pro: 'Pro',
  lite_pro: 'Lite Pro',
  lite_max: 'Lite Max',
  spitze: 'Spitze',
  bunny: 'Bunny',
  poop: 'Poop💩 (beta)',
  nova: 'Nova',
};

// Admin-only labels shown inside /khuljasimsim so admin always knows which AI powers each tier
const ADMIN_TIER_LABELS: Record<BuiltInTier, string> = {
  pro: 'Pro (Gemini Hydrogen)',
  lite_pro: 'Lite Pro (Gemini Flash-Lite)',
  lite_max: 'Lite Max (DeepL API)',
  spitze: 'Miko (Groq)',
  bunny: 'Bunny (A2Agent DeepSeek)',
  poop: 'Poop💩 (beta) (Kira)',
  nova: 'Nova (SubQ AI)',
};

export function getTierPublicLabel(t: string): string {
  if (isBuiltInTier(t)) {
    return TIER_PUBLIC_LABELS[t];
  }
  if (isCustomTier(t)) {
    const custom = getCustomEngine(t);
    if (custom) return custom.publicName;
    const tombstone = getEngineTombstoneName(t);
    if (tombstone) return tombstone;
  }
  return 'Engine';
}

export function getTierAdminLabel(t: string): string {
  const promo = getFreeDailyPromo();
  const freeNote = promo.enabled && promo.tier === t ? ' · FREE DAILY' : '';
  return baseTierAdminLabel(t) + freeNote;
}

function baseTierAdminLabel(t: string): string {
  if (isBuiltInTier(t)) {
    return ADMIN_TIER_LABELS[t];
  }
  if (isCustomTier(t)) {
    const custom = getCustomEngine(t);
    if (custom) return `${custom.publicName} (${custom.adminName})`;
    const tombstone = getEngineTombstoneName(t);
    if (tombstone) return `${tombstone} (Deleted)`;
  }
  return `Custom (${t})`;
}

export function parseTierInput(raw: unknown): EngineTier | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (isBuiltInTier(trimmed)) return trimmed;
  if (isCustomTier(trimmed)) {
    const custom = getCustomEngine(trimmed);
    if (custom && custom.status !== 'disabled') {
      return trimmed as `custom_${string}`;
    }
  }
  return null;
}

export interface BookCharacter {
  name: string;
  translatedName: string;
  role: string;
  speechStyle: string;
  // Book Brain fields (optional; older checkpoints do not have them)
  gender?: 'f' | 'm' | 'u';
  aliases?: string[];
  voice?: string;
  addressing?: string;
  mentions?: number;
}

export interface BookGlossaryEntry {
  source: string;
  target: string;
  note: string;
}

export interface BookContext {
  translatedTitle: string;
  summary: string;
  characters: BookCharacter[];
  glossary: BookGlossaryEntry[];
  styleGuidelines: string;
  brainVersion?: number;
  narration?: string;
}

interface CheckpointFile {
  opfPath: string;
  chapters: EpubChapter[];
  bookContext: BookContext;
  contextReady: boolean;
  /** Round 33: set when the book was parsed on the user's device; the original EPUB is uploaded to B2 by the device. */
  deviceOriginal?: DeviceOriginalInfo;
  /** Completed 20% milestone reviews ([20, 40, 60, 80]). Initial 0% run + 4 reviews = 5 total agent runs. */
  completedReviewMilestones?: number[];
  /** Currently executing milestone review percentage (e.g. 20, 40, 60, 80) while phase === 'reviewing'. */
  activeReviewMilestone?: number | null;
  /** Short summary of the most recent milestone review pass. */
  lastReviewNote?: string | null;
}

export const TRANSLATE_DIR = path.resolve(DATA_DIR, 'translate');
export const TRANSLATE_JOBS_DIR = path.resolve(TRANSLATE_DIR, 'jobs');
fs.mkdirSync(TRANSLATE_JOBS_DIR, { recursive: true });

export const DEVICE_COOKIE_NAME = 'p2p_translate_device';
const DEVICE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

const TIER_TO_MODEL: Record<'pro' | 'lite_pro', string> = {
  pro: 'gemini-4-hydrogen',
  lite_pro: 'gemini-3.1-flash-lite',
};

function isHttpsReq(req: Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || xfProto.includes('https');
}

function buildDeviceCookieHeader(req: Request, value: string): string {
  const expiresStr = new Date(Date.now() + DEVICE_COOKIE_MAX_AGE_SECONDS * 1000).toUTCString();
  const parts = [
    `${DEVICE_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${DEVICE_COOKIE_MAX_AGE_SECONDS}`,
    `Expires=${expiresStr}`,
    'HttpOnly',
  ];
  if (isHttpsReq(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

function readDeviceToken(req: Request): string | null {
  const cookies = parseCookies(req);
  const token = cookies[DEVICE_COOKIE_NAME];
  if (!token || typeof token !== 'string' || token.trim().length < 16 || token.trim().length > 256) {
    return null;
  }
  return token.trim();
}

function getOrProvisionDeviceHash(req: Request, res: Response): string {
  let token = readDeviceToken(req);
  if (!token) {
    token = crypto.randomBytes(32).toString('base64url');
    appendSetCookie(res, buildDeviceCookieHeader(req, token));
  }
  return hashSecretSha256(token);
}

function getExistingDeviceHash(req: Request): string | null {
  const token = readDeviceToken(req);
  if (!token) return null;
  return hashSecretSha256(token);
}

export interface TranslateClientContext {
  deviceHash?: string | null;
  ipHash?: string | null;
}

export function getClientIpHash(req: Request): string | null {
  const normalized = extractClientIp(req);
  if (!normalized || normalized === 'unknown') return null;
  return hashSecretSha256(`p2p-ip-v1:${normalized}`);
}

export function extractTranslateClientContext(
  req: Request,
  res?: Response
): { deviceHash: string | null; ipHash: string | null } {
  const deviceHash = res ? getOrProvisionDeviceHash(req, res) : getExistingDeviceHash(req);
  const ipHash = getClientIpHash(req);
  return { deviceHash, ipHash };
}

function getJobDir(jobId: string): string {
  const safe = path.basename(jobId);
  return path.resolve(TRANSLATE_JOBS_DIR, safe);
}

let cachedDownloadSigningSecret: string | null = null;

function getDownloadSigningSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16) {
    return process.env.SESSION_SECRET.trim();
  }
  if (cachedDownloadSigningSecret) return cachedDownloadSigningSecret;

  const existing = db
    .prepare("SELECT value FROM platform_settings WHERE key = 'internal_session_secret'")
    .get() as { value?: string } | undefined;
  if (existing?.value && existing.value.length >= 16) {
    cachedDownloadSigningSecret = existing.value;
    return existing.value;
  }

  const dlRow = db
    .prepare("SELECT value FROM platform_settings WHERE key = 'translate_download_secret'")
    .get() as { value?: string } | undefined;
  if (dlRow?.value && dlRow.value.length >= 16) {
    cachedDownloadSigningSecret = dlRow.value;
    return dlRow.value;
  }

  const generated = crypto.randomBytes(32).toString('hex');
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO platform_settings (key, value, updated_at)
     VALUES ('translate_download_secret', ?, ?)`
  ).run(generated, nowIso);
  persistPlatformSettingKeyToCloudBg('translate_download_secret');
  cachedDownloadSigningSecret = generated;
  return generated;
}

function signCloudDownloadToken(jobId: string, expiresAtMs: number): string {
  const secret = getDownloadSigningSecret();
  const payload = `${jobId}:${expiresAtMs}`;
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`translate-dl:${payload}`)
    .digest('base64url');
  return `${expiresAtMs}.${sig}`;
}

function verifyCloudDownloadToken(jobId: string, rawToken: string | undefined): boolean {
  if (!rawToken || typeof rawToken !== 'string') return false;
  const dotIdx = rawToken.indexOf('.');
  if (dotIdx <= 0) return false;
  const expStr = rawToken.slice(0, dotIdx);
  const sig = rawToken.slice(dotIdx + 1);
  const expMs = Number.parseInt(expStr, 10);
  if (!Number.isFinite(expMs) || expMs <= Date.now() || !sig) return false;

  const secret = getDownloadSigningSecret();
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`translate-dl:${jobId}:${expMs}`)
    .digest('base64url');
  return timingSafeEqualStr(sig, expectedSig);
}

let lastCapturedPublicOrigin: string | null = null;

function capturePublicOriginFromRequest(req: Request): void {
  try {
    let candidate = '';
    const originHdr = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (originHdr && /^https?:\/\/[^/\s]+/i.test(originHdr)) {
      candidate = originHdr.replace(/\/+$/, '');
    } else {
      const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
        .split(',')[0]
        .trim();
      if (rawHost) {
        const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
          .split(',')[0]
          .trim()
          .toLowerCase();
        const isLocal = rawHost.startsWith('localhost') || rawHost.startsWith('127.0.0.1');
        const proto = rawProto === 'http' && isLocal ? 'http' : 'https';
        candidate = `${proto}://${rawHost}`;
      }
    }
    if (!candidate) return;
    const isLocalCandidate = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(candidate);
    const existing = db
      .prepare("SELECT value FROM platform_settings WHERE key = 'public_app_origin'")
      .get() as { value?: string } | undefined;
    const existingIsPublic =
      Boolean(existing?.value) &&
      !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(String(existing?.value));
    if (isLocalCandidate && existingIsPublic) return;

    if (existing?.value !== candidate) {
      db.prepare(
        `INSERT INTO platform_settings (key, value, updated_at)
         VALUES ('public_app_origin', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(candidate, new Date().toISOString());
    }
    if (lastCapturedPublicOrigin !== candidate) {
      lastCapturedPublicOrigin = candidate;
      persistPlatformSettingKeyToCloudBg('public_app_origin');
    }
  } catch {
    // Non-fatal
  }
}

export function getSavedPublicOrigin(): string {
  const envOrigin = (process.env.APP_URL || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (envOrigin && /^https?:\/\//i.test(envOrigin)) {
    return envOrigin;
  }
  const row = db
    .prepare("SELECT value FROM platform_settings WHERE key = 'public_app_origin'")
    .get() as { value?: string } | undefined;
  return row?.value ? String(row.value).trim().replace(/\/+$/, '') : '';
}

export function formatSavedBookLinkMessage(params: {
  downloadPath: string;
  bookTitle: string;
  origin?: string | null;
}): string {
  const cleanTitle = (params.bookTitle || 'Translated Book')
    .replace(/\.epub$/i, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/🔗/g, '')
    .trim();
  const baseOrigin = (params.origin ?? getSavedPublicOrigin()).trim().replace(/\/+$/, '');
  const fullUrl = /^https?:\/\//i.test(params.downloadPath)
    ? params.downloadPath
    : baseOrigin
      ? `${baseOrigin}${params.downloadPath}`
      : params.downloadPath;
  return `[${cleanTitle || 'Translated Book'} 🔗](${fullUrl})`;
}

async function getAuthenticatedUserId(req: Request): Promise<string | null> {
  let userId: string | null = null;
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const payload = verifySessionToken(header.slice(7).trim());
    if (payload?.sub) userId = payload.sub;
  }
  if (!userId) {
    const cookieAuth = await verifyPersistentDeviceCookieAsync(req).catch(() => null);
    if (cookieAuth?.userId) userId = cookieAuth.userId;
  }
  if (!userId) return null;

  const user = db
    .prepare('SELECT id, account_status FROM profiles WHERE id = ?')
    .get(userId) as { id: string; account_status: string } | undefined;
  if (!user || user.account_status !== 'active') return null;
  return user.id;
}

export function isUserEffectivePremium(userId: string | null | undefined): boolean {
  if (!userId) return false;
  const row = db
    .prepare('SELECT is_premium FROM profiles WHERE id = ?')
    .get(userId) as { is_premium?: number } | undefined;
  const cfg = getPlatformConfig();
  return Boolean(row?.is_premium) && cfg.premiumStorageEnabled && cfg.premiumPrivilegesEnabled;
}

function resolveUserRetentionPolicy(userId: string | null | undefined): {
  accountTier: 'basic' | 'premium';
  retentionDays: number;
} {
  const isPremium = isUserEffectivePremium(userId);
  return {
    accountTier: isPremium ? 'premium' : 'basic',
    retentionDays: isPremium ? 30 : 7,
  };
}

async function verifyJobOwnershipAsync(
  req: Request,
  jobId: string
): Promise<{ ownerHash: string; userId: string | null; row: TranslateJobRow } | null> {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(jobId)) return null;

  let row = db
    .prepare('SELECT * FROM translate_jobs WHERE id = ?')
    .get(jobId) as TranslateJobRow | undefined;
  if (!row && isCloudSqlActive()) {
    await syncTranslateDataFromCloud();
    row = db
      .prepare('SELECT * FROM translate_jobs WHERE id = ?')
      .get(jobId) as TranslateJobRow | undefined;
  }
  if (!row) return null;

  const currentUserId = await getAuthenticatedUserId(req);
  const deviceHash = getExistingDeviceHash(req);

  if (row.owner_user_id) {
    if (currentUserId && timingSafeEqualStr(row.owner_user_id, currentUserId)) {
      return { ownerHash: deviceHash || row.owner_device_hash, userId: currentUserId, row };
    }
    return null;
  }

  if (!deviceHash || !timingSafeEqualStr(row.owner_device_hash, deviceHash)) return null;

  const ownerTxtPath = path.resolve(getJobDir(jobId), 'owner.txt');
  if (!fs.existsSync(ownerTxtPath)) {
    await hydrateTranslateJobFilesFromCloud(jobId, { includeCheckpoint: false });
  }
  if (!fs.existsSync(ownerTxtPath)) {
    // Job row exists in synced DB with matching deviceHash; recreate marker safely
    fs.mkdirSync(getJobDir(jobId), { recursive: true });
    fs.writeFileSync(ownerTxtPath, row.owner_device_hash, 'utf8');
  }
  const diskOwnerHash = fs.readFileSync(ownerTxtPath, 'utf8').trim();
  if (!diskOwnerHash || !timingSafeEqualStr(diskOwnerHash, deviceHash)) return null;

  return { ownerHash: deviceHash, userId: currentUserId, row };
}

interface TranslateCodeRow {
  id: string;
  code: string;
  tier: EngineTier;
  duration_minutes: number;
  label: string;
  status: 'draft' | 'live' | 'revoked';
  redeemed_by_device_hash: string | null;
  redeemed_by_user_id?: string | null;
  redeemed_ip_hash?: string | null;
  redeemed_at: string | null;
  expires_at: string | null;
  assigned_user_id?: string | null;
  created_at: string;
  updated_at: string;
}

interface TranslateJobRow {
  id: string;
  owner_device_hash: string;
  owner_user_id?: string | null;
  file_name: string;
  file_size_bytes: number;
  is_sample: number;
  title: string;
  author: string;
  detected_language: string;
  source_language: string;
  target_language: string;
  mode: TranslationMode | null;
  engine_tier: EngineTier | null;
  status: 'parsed' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  phase: string;
  total_chapters: number;
  completed_chapters: number;
  total_paragraphs: number;
  completed_paragraphs: number;
  asset_counts_json: string;
  cover_href: string | null;
  book_context_json: string;
  error_message: string | null;
  b2_file_id?: string | null;
  b2_file_name?: string | null;
  b2_bucket_id?: string | null;
  b2_cloud_status?: string | null;
  b2_uploaded_at?: string | null;
  b2_expires_at?: string | null;
  retention_days?: number | null;
  account_tier_at_export?: string | null;
  b2_error?: string | null;
  created_at: string;
  updated_at: string;
}

function getDeviceActiveAccess(deviceHash: string, userId?: string | null): {
  unlocked: boolean;
  codeId: string | null;
  tier: EngineTier | null;
  tierLabel: string | null;
  expiresAt: string | null;
  remainingSeconds: number;
  label: string | null;
  ownKey?: boolean;
} {
  // The user's own API key (Translate Studio → "Use your own API key") wins over access codes.
  const own = getActiveUserKeyAccess(userId);
  if (own) {
    return {
      unlocked: true,
      codeId: null,
      tier: own.tier,
      tierLabel: own.tierLabel,
      expiresAt: null,
      remainingSeconds: 0,
      label: own.apiUrl,
      ownKey: true,
    };
  }
  const nowMs = Date.now();
  const rows = (
    userId
      ? db
          .prepare(
            `SELECT * FROM translate_access_codes
             WHERE (redeemed_by_device_hash = ? OR redeemed_by_user_id = ?)
               AND status = 'live' AND expires_at IS NOT NULL
             ORDER BY COALESCE(redeemed_at, updated_at, expires_at) DESC, expires_at DESC`
          )
          .all(deviceHash, userId)
      : db
          .prepare(
            `SELECT * FROM translate_access_codes
             WHERE redeemed_by_device_hash = ? AND status = 'live' AND expires_at IS NOT NULL
             ORDER BY COALESCE(redeemed_at, updated_at, expires_at) DESC, expires_at DESC`
          )
          .all(deviceHash)
  ) as unknown as TranslateCodeRow[];

  for (const row of rows) {
    if (!row.expires_at) continue;
    const expMs = Date.parse(row.expires_at);
    if (Number.isFinite(expMs) && expMs > nowMs) {
      return {
        unlocked: true,
        codeId: row.id,
        tier: row.tier,
        tierLabel: getTierPublicLabel(row.tier),
        expiresAt: row.expires_at,
        remainingSeconds: Math.max(0, Math.floor((expMs - nowMs) / 1000)),
        label: row.label || null,
      };
    }
  }

  return {
    unlocked: false,
    codeId: null,
    tier: null,
    tierLabel: null,
    expiresAt: null,
    remainingSeconds: 0,
    label: null,
  };
}

function supersedeOtherActiveCodes(
  keepCodeId: string,
  deviceHash: string,
  userId: string | null | undefined,
  nowIso: string
): void {
  const others = (
    userId
      ? db
          .prepare(
            `SELECT id FROM translate_access_codes
             WHERE id != ? AND status = 'live'
               AND (redeemed_by_device_hash = ? OR redeemed_by_user_id = ?)`
          )
          .all(keepCodeId, deviceHash, userId)
      : db
          .prepare(
            `SELECT id FROM translate_access_codes
             WHERE id != ? AND status = 'live'
               AND redeemed_by_device_hash = ?`
          )
          .all(keepCodeId, deviceHash)
  ) as Array<{ id: string }>;

  if (others.length === 0) return;

  const revokeStmt = db.prepare(
    `UPDATE translate_access_codes
     SET status = 'revoked', updated_at = ?
     WHERE id = ?`
  );
  for (const other of others) {
    revokeStmt.run(nowIso, other.id);
    persistTranslateCodeToCloudBg(other.id);
  }
}

// SSE client registry per jobId AND per deviceHash (so +Time pushes live countdown updates!)
const jobSseSubscribers = new Map<string, Set<Response>>();
const deviceSseSubscribers = new Map<string, Set<Response>>();

function sendSseEvent(res: Response, event: string, data: unknown): void {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // Ignore closed socket
  }
}

function broadcastJobEvent(jobId: string, event: string, data: unknown): void {
  const set = jobSseSubscribers.get(jobId);
  if (!set) return;
  for (const res of set) {
    sendSseEvent(res, event, data);
  }
}

function broadcastDeviceAccessEvent(deviceHash: string, userId?: string | null): void {
  const set = deviceSseSubscribers.get(deviceHash);
  if (!set) return;
  const access = getDeviceActiveAccess(deviceHash, userId);
  for (const res of set) {
    sendSseEvent(res, 'timer', access);
  }
}

function readCheckpoint(jobId: string): CheckpointFile | null {
  const cpPath = path.resolve(getJobDir(jobId), 'checkpoint.json');
  if (!fs.existsSync(cpPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(cpPath, 'utf8')) as CheckpointFile;
  } catch {
    return null;
  }
}

async function readCheckpointWithCloudHydration(jobId: string): Promise<CheckpointFile | null> {
  const local = readCheckpoint(jobId);
  if (local) return local;
  await hydrateTranslateJobFilesFromCloud(jobId, {
    includeCheckpoint: true,
    includeOriginal: false,
  });
  return readCheckpoint(jobId);
}

function writeCheckpointAtomic(jobId: string, checkpoint: CheckpointFile): void {
  const dir = getJobDir(jobId);
  fs.mkdirSync(dir, { recursive: true });
  const cpPath = path.resolve(dir, 'checkpoint.json');
  const tmpPath = `${cpPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(checkpoint), 'utf8');
  fs.renameSync(tmpPath, cpPath);
}

function serializeJobSummary(row: TranslateJobRow, checkpoint?: CheckpointFile | null) {
  let assetCounts: EpubAssetCounts = { images: 0, stylesheets: 0, fonts: 0, htmlChapters: row.total_chapters, totalFiles: 0 };
  try {
    assetCounts = JSON.parse(row.asset_counts_json) as EpubAssetCounts;
  } catch {
    // Ignore
  }
  let bookContext: BookContext = {
    translatedTitle: '',
    summary: '',
    characters: [],
    glossary: [],
    styleGuidelines: '',
  };
  try {
    const parsed = JSON.parse(row.book_context_json) as Partial<BookContext>;
    bookContext = {
      translatedTitle: parsed.translatedTitle || '',
      summary: parsed.summary || '',
      characters: Array.isArray(parsed.characters) ? parsed.characters : [],
      glossary: Array.isArray(parsed.glossary) ? parsed.glossary : [],
      styleGuidelines: parsed.styleGuidelines || '',
    };
  } catch {
    // Ignore
  }

  const expiresAtMs = row.b2_expires_at ? Date.parse(row.b2_expires_at) : null;
  const isCloudExpired = Boolean(expiresAtMs && Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now());
  const tokenExpMs =
    expiresAtMs && Number.isFinite(expiresAtMs) && expiresAtMs > Date.now()
      ? expiresAtMs
      : Date.now() + 7 * 86400_000;
  const downloadUrl =
    row.status === 'completed' && !isCloudExpired
      ? `/api/translate/jobs/${row.id}/download?dl=${encodeURIComponent(
          signCloudDownloadToken(row.id, tokenExpMs)
        )}`
      : null;

  return {
    id: row.id,
    fileName: row.file_name,
    fileSizeBytes: row.file_size_bytes,
    isSample: Boolean(row.is_sample),
    title: row.title,
    author: row.author,
    detectedLanguage: row.detected_language,
    sourceLanguage: row.source_language,
    targetLanguage: row.target_language,
    mode: row.mode,
    engineTier: row.engine_tier,
    engineTierLabel: row.engine_tier ? getTierPublicLabel(row.engine_tier) : null,
    status: row.status,
    phase: row.phase,
    totalChapters: row.total_chapters,
    completedChapters: row.completed_chapters,
    totalParagraphs: row.total_paragraphs,
    completedParagraphs: row.completed_paragraphs,
    progressPercent:
      row.total_paragraphs > 0
        ? Math.min(100, Math.round((row.completed_paragraphs / row.total_paragraphs) * 100))
        : 0,
    assetCounts,
    hasCover: Boolean(row.cover_href),
    coverUrl: row.cover_href ? `/api/translate/jobs/${row.id}/cover` : null,
    bookContext,
    brainRunsCompleted: checkpoint
      ? Math.min(
          BOOK_BRAIN_TOTAL_RUNS,
          (checkpoint.contextReady ? 1 : 0) + (checkpoint.completedReviewMilestones?.length || 0)
        )
      : undefined,
    brainRunsTotal: BOOK_BRAIN_TOTAL_RUNS,
    reviewMilestone: checkpoint?.activeReviewMilestone ?? null,
    lastReviewNote: checkpoint?.lastReviewNote || null,
    errorMessage: row.error_message,
    cloudBackup: {
      status: isCloudExpired ? 'expired' : row.b2_cloud_status || 'none',
      hasFile: Boolean(row.b2_file_id) && !isCloudExpired,
      retentionDays: row.retention_days ?? null,
      accountTier:
        row.account_tier_at_export === 'premium' || row.account_tier_at_export === 'basic'
          ? row.account_tier_at_export
          : null,
      uploadedAt: row.b2_uploaded_at || null,
      expiresAt: row.b2_expires_at || null,
      expired: isCloudExpired,
      downloadUrl,
      error: row.b2_error || null,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deviceOriginal: checkpoint?.deviceOriginal
      ? { size: checkpoint.deviceOriginal.size, sha256: checkpoint.deviceOriginal.sha256 }
      : undefined,
    chapters: checkpoint
      ? checkpoint.chapters.map((c) => ({
          index: c.index,
          id: c.id,
          title: c.title,
          paragraphCount: c.segments.length,
          translatedCount: c.segments.filter((s) => s.translatedHtml !== null).length,
          status: c.status,
        }))
      : undefined,
  };
}

// ============================================================================
// TWO-PASS LITERARY TRANSLATION ENGINE (callGemini + runWithAutoResume)
// ============================================================================

const activeJobControllers = new Map<
  string,
  {
    paused: boolean;
    cancelled: boolean;
    running: boolean;
    checkpoint?: CheckpointFile;
    /** Aborted by Pause / Stop: cancels in-flight provider requests and retry waits at once. */
    abort?: AbortController;
    /** Settles when this run has fully wound down. */
    done?: Promise<void>;
  }
>();

/** Pause / Stop: flag the run and abort whatever it is waiting for right now. */
function stopActiveJob(jobId: string, kind: 'pause' | 'cancel'): boolean {
  const ctrl = activeJobControllers.get(jobId);
  if (!ctrl) return false;
  if (kind === 'cancel') ctrl.cancelled = true;
  else ctrl.paused = true;
  try {
    ctrl.abort?.abort(new Error(kind === 'cancel' ? 'JOB_CANCELLED' : 'JOB_PAUSED'));
  } catch {
    // already aborted
  }
  return true;
}

function sleepMs(ms: number): Promise<void> {
  // Ends at once (with JOB_PAUSED / JOB_CANCELLED) when the running job is paused or stopped.
  return jobSleep(ms);
}

function isTransientAiError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err || '');
  return /\b(429|500|502|503|504|529)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE_EXCEEDED|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|network|rate limit|overloaded/i.test(
    msg
  );
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Translation engine API credentials are not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

async function callGemini(params: {
  tier: 'pro' | 'lite_pro';
  systemInstruction: string;
  prompt: string;
  responseMimeType?: string;
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
}): Promise<string> {
  const ai = getGeminiClient();
  const savedCfg = getEngineConfig(params.tier);
  const cfg = params.draftOverride ? { ...savedCfg, ...params.draftOverride } : savedCfg;
  const model = cfg.model || TIER_TO_MODEL[params.tier];
  const retryDelaysMs = [800, 1600, 3200, 6400, 12000];

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }

    try {
      const config: Record<string, unknown> = {
        systemInstruction: params.systemInstruction,
      };
      if (params.responseMimeType) {
        config.responseMimeType = params.responseMimeType;
      }
      const jobSignal = currentJobSignal();
      if (jobSignal) config.abortSignal = jobSignal;
      // Note: Do NOT pass temperature/topP/topK/candidateCount to gemini-4-hydrogen
      const response = await raceJobAbort(
        ai.models.generateContent({
          model,
          contents: params.prompt,
          config,
        })
      );

      const text = response.text;
      if (!text || !text.trim()) {
        throw new Error('Empty response returned by translation engine.');
      }
      return text;
    } catch (err) {
      lastErr = err;
      if (attempt < retryDelaysMs.length && isTransientAiError(err)) {
        await sleepMs(retryDelaysMs[attempt]);
        continue;
      }
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Translation engine request failed.');
}

const SPITZE_MODEL_PRIORITY = [
  ...LITE_MODEL_PRIORITY,
  ...CHAT_MODEL_PRIORITY.filter((m) => !LITE_MODEL_PRIORITY.includes(m)),
];

function parseGroqRetryWaitMs(rawMsg: string, retryAfterHeader: string | null): number {
  if (retryAfterHeader) {
    const hdr = Number(retryAfterHeader);
    if (Number.isFinite(hdr) && hdr > 0) {
      return Math.min(60000, Math.max(1500, Math.ceil(hdr * 1000)));
    }
  }
  const match = rawMsg.match(/(?:retry|try again)\s+in\s+(?:(\d+)m)?(\d+(?:\.\d+)?)s/i);
  if (match) {
    const mins = Number(match[1] || 0);
    const secs = Number(match[2] || 0);
    return Math.min(60000, Math.max(1500, Math.ceil((mins * 60 + secs) * 1000)));
  }
  return 15000;
}

async function callGroqTranslate(params: {
  systemInstruction: string;
  prompt: string;
  responseMimeType?: string;
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
}): Promise<string> {
  // Throws clear CompanionApiError when GROQ_API_KEY is missing.
  getGroqApiKey();

  const savedCfg = getEngineConfig('spitze');
  const cfg = params.draftOverride ? { ...savedCfg, ...params.draftOverride } : savedCfg;
  const userFallback =
    cfg.fallbackModels && cfg.fallbackModels.length > 0 ? cfg.fallbackModels : SPITZE_MODEL_PRIORITY;
  const baseList = cfg.model ? [cfg.model, ...userFallback] : userFallback;

  const rateLimited = isGroqRateLimited();
  const candidates = await getCandidateModels('lite', {
    preferredModels: baseList,
    allowAutoDiscovery: cfg.allowAutoDiscovery !== false && !rateLimited,
    fetchImpl: jobFetch,
  });

  const wantJson = params.responseMimeType === 'application/json';
  // Degrade to a single short-timeout attempt while chat is hitting Groq 429s
  const maxPasses = rateLimited ? 1 : 2;
  const timeoutMs = rateLimited ? 6000 : 18000;
  const modelsPerPass = rateLimited ? candidates.slice(0, 1) : candidates.slice(0, 4);

  let lastErr: unknown;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }

    let minWaitMs = 4000;

    for (const model of modelsPerPass) {
      if (params.controller.paused || params.controller.cancelled) {
        throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
      }

      try {
        const rawContent = await callGroqChatCompletion({
          model,
          messages: [
            { role: 'system', content: params.systemInstruction },
            { role: 'user', content: params.prompt },
          ],
          temperature: cfg.temperature ?? 0.35,
          maxCompletionTokens: model.includes('qwen3') ? 750 : 2048,
          useJsonMode: wantJson,
          reasoningEffort: 'low',
          timeoutMs,
          fetchImpl: jobFetch,
          userAgent: 'aistudio-build',
        });

        const content = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        if (!content) {
          throw new Error('Empty response returned by translation engine.');
        }
        return content;
      } catch (err) {
        lastErr = err;
        if (err instanceof CompanionApiError) {
          if (err.status === 403) {
            throw new Error('Miko (Groq) API key (GROQ_API_KEY) is invalid or unauthorized.');
          }
          if (err.status === 429) {
            minWaitMs = Math.min(minWaitMs, (err.retryAfterSeconds ?? 15) * 1000);
            if (rateLimited) throw err;
            continue;
          }
        }
        if (rateLimited) throw err;
        // Transient/empty/model-unavailable error: try next model
        continue;
      }
    }

    if (pass < maxPasses - 1) {
      await sleepMs(Math.min(Math.max(minWaitMs, 1500), 25000));
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Miko (Groq) translation request failed.');
}

const A2AGENT_CHAT_URL = 'https://api.a2agent.me/v1/chat/completions';
const A2AGENT_MODELS_URL = 'https://api.a2agent.me/v1/models';
const BUNNY_MODEL_PRIORITY = [
  'deepseek-chat',
  'deepseek-v3',
  'deepseek-v4-pro',
  'deepseek-reasoner',
];
const BUNNY_NON_CHAT_RE = /(?:whisper|tts|stt|embed|image|vision-only|audio)/i;
const bunnyModelBlockedUntil = new Map<string, number>();
let bunnyModelsCache: { models: string[]; expiresAt: number } | null = null;

function isBunnyModelBlocked(model: string): boolean {
  const until = bunnyModelBlockedUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    bunnyModelBlockedUntil.delete(model);
    return false;
  }
  return true;
}

async function discoverBunnyDeepSeekModels(apiKey: string): Promise<string[]> {
  if (bunnyModelsCache && bunnyModelsCache.expiresAt > Date.now()) {
    return bunnyModelsCache.models;
  }
  try {
    const res = await jobFetch(A2AGENT_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    const models = (data.data || [])
      .map((m) => m?.id)
      .filter(
        (id): id is string =>
          typeof id === 'string' &&
          id.length > 0 &&
          /deepseek/i.test(id) &&
          !BUNNY_NON_CHAT_RE.test(id)
      );
    if (models.length > 0) {
      bunnyModelsCache = { models, expiresAt: Date.now() + 10 * 60 * 1000 };
    }
    return models;
  } catch {
    return [];
  }
}

async function callA2AgentDeepSeek(params: {
  systemInstruction: string;
  prompt: string;
  responseMimeType?: string;
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
}): Promise<string> {
  const apiKey = process.env.A2AGENT_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Bunny translation engine API credentials are not configured on the server.');
  }

  const savedCfg = getEngineConfig('bunny');
  const cfg = params.draftOverride ? { ...savedCfg, ...params.draftOverride } : savedCfg;
  const userFallback = cfg.fallbackModels && cfg.fallbackModels.length > 0 ? cfg.fallbackModels : BUNNY_MODEL_PRIORITY;
  const discovered = cfg.allowAutoDiscovery !== false ? await discoverBunnyDeepSeekModels(apiKey) : [];

  const baseList = cfg.model ? [cfg.model, ...userFallback] : userFallback;
  const ordered: string[] = [];
  for (const m of baseList) {
    if (!ordered.includes(m)) ordered.push(m);
  }
  if (cfg.allowAutoDiscovery !== false) {
    for (const m of discovered) {
      if (!ordered.includes(m)) ordered.push(m);
    }
  }

  const wantJson = params.responseMimeType === 'application/json';
  const maxPasses = 4;

  let lastErr: unknown;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }

    const candidates = ordered.filter((m) => !isBunnyModelBlocked(m));
    const modelsToTry =
      candidates.length > 0
        ? candidates
        : [...ordered].sort((a, b) => (bunnyModelBlockedUntil.get(a) ?? 0) - (bunnyModelBlockedUntil.get(b) ?? 0));

    let minWaitMs = 4000;

    for (const model of modelsToTry) {
      if (params.controller.paused || params.controller.cancelled) {
        throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
      }

      const executeRequest = async (useJsonMode: boolean, includeTemperature: boolean): Promise<string> => {
        const body: Record<string, unknown> = {
          model,
          messages: [
            { role: 'system', content: params.systemInstruction },
            { role: 'user', content: params.prompt },
          ],
          max_tokens: 4096,
        };
        if (includeTemperature && !model.includes('reasoner')) {
          body.temperature = cfg.temperature ?? 0.35;
        }
        if (useJsonMode && !model.includes('reasoner')) {
          body.response_format = { type: 'json_object' };
        }

        const res = await jobFetch(A2AGENT_CHAT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'User-Agent': 'aistudio-build',
          },
          body: JSON.stringify(body),
        });

        const retryHdr = res.headers.get('retry-after');
        const rawText = await res.text();
        if (!res.ok) {
          const lower = rawText.toLowerCase();
          if (
            res.status === 400 &&
            useJsonMode &&
            (lower.includes('response_format') || lower.includes('json'))
          ) {
            return executeRequest(false, includeTemperature);
          }
          if (res.status === 400 && includeTemperature && lower.includes('temperature')) {
            return executeRequest(useJsonMode, false);
          }
          const err = new Error(rawText || `HTTP ${res.status}`) as Error & {
            httpStatus?: number;
            retryWaitMs?: number;
          };
          err.httpStatus = res.status;
          err.retryWaitMs = parseGroqRetryWaitMs(rawText, retryHdr);
          throw err;
        }

        const parsed = JSON.parse(rawText) as {
          choices?: Array<{ message?: { content?: string | null } }>;
        };
        const content = (parsed.choices?.[0]?.message?.content || '')
          .replace(/<think>[\s\S]*?<\/think>/gi, '')
          .trim();
        if (!content) {
          throw new Error('Empty response returned by translation engine.');
        }
        return content;
      };

      try {
        return await executeRequest(wantJson, true);
      } catch (err) {
        lastErr = err;
        const status = (err as { httpStatus?: number })?.httpStatus;
        const lower = (err instanceof Error ? err.message : String(err)).toLowerCase();

        if (status === 401 || status === 403 || lower.includes('invalid_api_key') || lower.includes('unauthorized')) {
          throw new Error('Bunny translation engine API credentials are invalid or unauthorized.');
        }
        if (
          status === 404 ||
          lower.includes('model_not_found') ||
          lower.includes('does not exist') ||
          lower.includes('do not have access')
        ) {
          bunnyModelBlockedUntil.set(model, Date.now() + 10 * 60 * 1000);
          bunnyModelsCache = null;
          continue;
        }
        if (status === 429 || lower.includes('rate_limit') || lower.includes('rate limit')) {
          const waitMs = (err as { retryWaitMs?: number })?.retryWaitMs ?? 15000;
          bunnyModelBlockedUntil.set(model, Date.now() + waitMs);
          minWaitMs = Math.min(minWaitMs, waitMs);
          continue;
        }
        continue;
      }
    }

    if (pass < maxPasses - 1) {
      await sleepMs(Math.min(Math.max(minWaitMs, 1500), 25000));
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Bunny translation engine request failed.');
}

// ============================================================================
// "Poop💩 (beta)" TRANSLATION ENGINE (Strictly isolated to tier === 'poop')
// ============================================================================

const KIRA_CONNECT_TIMEOUT_MS = 30_000;
const KIRA_TOTAL_TIMEOUT_MS = 300_000;

type KiraReasoningEffort = 'low' | 'medium' | 'high';

function getKiraModelId(): string {
  return getEngineConfig('poop').model || (process.env.KIRA_MODEL || '').trim() || 'subq-savant-1.4';
}

function getKiraReasoningEffort(): KiraReasoningEffort {
  const cfg = getEngineConfig('poop');
  if (cfg.reasoningEffort === 'low' || cfg.reasoningEffort === 'medium' || cfg.reasoningEffort === 'high') {
    return cfg.reasoningEffort;
  }
  const raw = process.env.KIRA_REASONING_EFFORT?.trim().toLowerCase();
  if (raw === 'low' || raw === 'medium' || raw === 'high') {
    return raw;
  }
  return 'medium'; // NEVER "minimal"
}

function getKiraConcurrency(): number {
  const cfg = getEngineConfig('poop');
  if (typeof cfg.concurrency === 'number' && cfg.concurrency >= 1 && cfg.concurrency <= 8) {
    return cfg.concurrency;
  }
  const raw = Number.parseInt(process.env.KIRA_CONCURRENCY || '8', 10);
  if (!Number.isFinite(raw)) return 8;
  return Math.min(8, Math.max(1, raw));
}

class KiraFatalConfigError extends Error {
  /** true when the Poop API rejected the key itself (HTTP 401/403). */
  authFailed = false;
  constructor(message: string) {
    super(message);
    this.name = 'KiraFatalConfigError';
  }
}

function resolveKiraEndpointUrl(): string {
  const raw = (process.env.KIRA_API_URL || process.env.KIRA_BASE_URL || '').trim();
  if (!raw) {
    throw new KiraFatalConfigError('Poop💩 (beta) translation engine endpoint is not configured on the server.');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new KiraFatalConfigError('Poop💩 (beta) translation engine URL is invalid.');
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new KiraFatalConfigError('Poop💩 (beta) translation engine URL must use HTTPS.');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.endsWith('/chat/completions') || cleanPath.endsWith('/completions')) {
    return parsed.toString();
  }
  if (cleanPath.endsWith('/v1')) {
    parsed.pathname = `${cleanPath}/chat/completions`;
    return parsed.toString();
  }
  parsed.pathname = `${cleanPath}/v1/chat/completions`;
  return parsed.toString();
}

function getKiraCredentials(): { apiKey: string; endpointUrl: string } {
  const apiKey = getFirstKiraApiKey();
  if (!apiKey) {
    throw new KiraFatalConfigError('Poop💩 (beta) translation engine API credentials are not configured on the server.');
  }
  const endpointUrl = resolveKiraEndpointUrl();
  return { apiKey, endpointUrl };
}

function getNovaModelId(): string {
  return getEngineConfig('nova').model || (process.env.NOVA_MODEL || '').trim() || 'subq-savant-1.4';
}

function getNovaReasoningEffort(): KiraReasoningEffort {
  const cfg = getEngineConfig('nova');
  if (cfg.reasoningEffort === 'low' || cfg.reasoningEffort === 'medium' || cfg.reasoningEffort === 'high') {
    return cfg.reasoningEffort;
  }
  const raw = process.env.NOVA_REASONING_EFFORT?.trim().toLowerCase();
  if (raw === 'low' || raw === 'medium' || raw === 'high') {
    return raw;
  }
  return 'medium'; // NEVER "minimal"
}

function getNovaConcurrency(): number {
  const cfg = getEngineConfig('nova');
  if (typeof cfg.concurrency === 'number' && cfg.concurrency >= 1 && cfg.concurrency <= 8) {
    return cfg.concurrency;
  }
  const raw = Number.parseInt(process.env.NOVA_CONCURRENCY || '8', 10);
  if (!Number.isFinite(raw)) return 8;
  return Math.min(8, Math.max(1, raw));
}

function resolveNovaEndpointUrl(): string {
  const raw = (process.env.NOVA_API_URL || process.env.NOVA_BASE_URL || '').trim() || 'https://api.subq.ai/v1';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new KiraFatalConfigError('Nova translation engine URL is invalid.');
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new KiraFatalConfigError('Nova translation engine URL must use HTTPS.');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.endsWith('/chat/completions') || cleanPath.endsWith('/completions')) {
    return parsed.toString();
  }
  if (cleanPath.endsWith('/v1')) {
    parsed.pathname = `${cleanPath}/chat/completions`;
    return parsed.toString();
  }
  parsed.pathname = `${cleanPath}/v1/chat/completions`;
  return parsed.toString();
}

function getNovaCredentials(): { apiKey: string; endpointUrl: string } {
  const apiKey = getFirstNovaApiKey();
  if (!apiKey) {
    throw new KiraFatalConfigError('Nova translation engine API credentials are not configured on the server.');
  }
  const endpointUrl = resolveNovaEndpointUrl();
  return { apiKey, endpointUrl };
}

function stripMarkdownJsonFences(raw: string): string {
  return raw
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
}

function extractFirstJsonObject(raw: string): string | null {
  const cleaned = stripMarkdownJsonFences(raw);
  const start = cleaned.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return cleaned.slice(start, i + 1);
      }
    }
  }

  const lastBrace = cleaned.lastIndexOf('}');
  if (lastBrace > start) {
    return cleaned.slice(start, lastBrace + 1);
  }
  return null;
}

function buildKiraGlossaryBlock(bookContext: BookContext): string {
  const lines: string[] = [];
  for (const ch of bookContext.characters.slice(0, 35)) {
    const src = (ch.name || '').trim();
    const tgt = (ch.translatedName || '').trim();
    if (!src || !tgt) continue;
    const roleLower = `${ch.role || ''} ${ch.speechStyle || ''}`.toLowerCase();
    const genderTag = /\b(?:female|girl|woman|mother|sister|she|her)\b/.test(roleLower)
      ? ' (f)'
      : /\b(?:male|boy|man|father|brother|he|him)\b/.test(roleLower)
        ? ' (m)'
        : '';
    const extra = [ch.role, ch.speechStyle].filter(Boolean).join(', ');
    lines.push(`${src}${genderTag} → ${tgt}${extra ? ` [${extra}]` : ''}`);
  }
  for (const g of bookContext.glossary.slice(0, 45)) {
    const src = (g.source || '').trim();
    const tgt = (g.target || '').trim();
    if (!src || !tgt) continue;
    lines.push(`${src} → ${tgt}${g.note ? ` [${g.note}]` : ''}`);
  }
  return lines.length > 0 ? lines.join('\n') : 'none';
}

function buildKiraSystemPrompt(
  sourceLanguage: string,
  targetLanguage: SupportedLanguage,
  glossaryText: string
): string {
  return buildEngineSystemPrompt('poop', {
    sourceLanguage,
    targetLanguage,
    glossaryText,
  });
}

function getNonLatinScriptRegex(targetLanguage: SupportedLanguage): RegExp | null {
  switch (targetLanguage) {
    case 'Urdu':
      return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
    case 'Hindi':
      return /[\u0900-\u097F]/g;
    case 'Chinese':
      return /[\u4E00-\u9FFF\u3400-\u4DBF]/g;
    case 'Japanese':
      return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF\u3400-\u4DBF]/g;
    default:
      return null;
  }
}

const KIRA_PREAMBLE_RE =
  /^(?:here(?:'s| is)\s+(?:the\s+)?(?:translated\s+)?(?:text|translation|paragraphs?|json)|below\s+is\s+(?:the\s+)?translation|sure[,!:]\s*(?:here)?|certainly[,!:]\s*(?:here)?|translation\s*:|translated\s+text\s*:)/i;

const STRUCTURAL_LINE_RE =
  /^(?:chapter|part|book|volume|section|act|scene|episode|prologue|epilogue|interlude|afterword|contents|table of contents|appendix)\b[\s\divxlcdm.:_-]*$/i;

export function validateAndParseKiraBatch(
  raw: string,
  items: { id: string; sourceText: string }[],
  targetLanguage: SupportedLanguage,
  sourceLanguage = 'auto'
): {
  ok: boolean;
  translations: Map<string, string>;
  invalidReasons: Map<string, string>;
  reason: string;
} {
  const translations = new Map<string, string>();
  const invalidReasons = new Map<string, string>();
  const jsonText = extractFirstJsonObject(raw);
  if (!jsonText) {
    return { ok: false, translations, invalidReasons, reason: 'Response did not contain a JSON object' };
  }

  let parsed: { t?: Array<{ id?: unknown; text?: unknown }> };
  try {
    parsed = JSON.parse(jsonText) as { t?: Array<{ id?: unknown; text?: unknown }> };
  } catch {
    return { ok: false, translations, invalidReasons, reason: 'Malformed JSON in translation response' };
  }

  if (!parsed || !Array.isArray(parsed.t)) {
    return { ok: false, translations, invalidReasons, reason: 'Missing "t" array in translation JSON' };
  }

  const byId = new Map<string, string>();
  for (const entry of parsed.t) {
    if (!entry || typeof entry.text !== 'string') continue;
    const rawId =
      typeof entry.id === 'string' || typeof entry.id === 'number'
        ? String(entry.id).trim()
        : items.length === 1 && parsed.t.length === 1
          ? items[0].id
          : '';
    const trText = entry.text.trim();
    if (!rawId || !trText) continue;
    if (!byId.has(rawId)) {
      byId.set(rawId, trText);
    }
  }

  // Fallback for single-item responses where the model slightly altered the id string
  if (items.length === 1 && !byId.has(items[0].id) && parsed.t.length === 1 && typeof parsed.t[0]?.text === 'string') {
    const soloText = parsed.t[0].text.trim();
    if (soloText) {
      byId.set(items[0].id, soloText);
    }
  }

  const scriptRe = getNonLatinScriptRegex(targetLanguage);
  const sameSourceAndTarget = Boolean(sourceLanguage && sourceLanguage === targetLanguage);

  for (const item of items) {
    const tr = byId.get(item.id) || '';
    if (!tr) {
      invalidReasons.set(item.id, `Missing translation for id ${item.id}`);
      continue;
    }

    const plainSrc = item.sourceText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const plainTr = tr.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const srcNoUrls = plainSrc.replace(/https?:\/\/\S+|\S+@\S+/gi, ' ').replace(/\s+/g, ' ').trim();
    const trNoUrls = plainTr.replace(/https?:\/\/\S+|\S+@\S+/gi, ' ').replace(/\s+/g, ' ').trim();

    if (!plainTr) {
      invalidReasons.set(item.id, `Empty translated text for id ${item.id}`);
      continue;
    }
    if (KIRA_PREAMBLE_RE.test(plainTr) && !KIRA_PREAMBLE_RE.test(plainSrc)) {
      invalidReasons.set(item.id, `Preamble text detected in id ${item.id}`);
      continue;
    }

    const letterMatches = srcNoUrls.match(/\p{L}/gu);
    const srcHasTargetScript = scriptRe ? Boolean(srcNoUrls.match(scriptRe)?.length) : false;
    if (!sameSourceAndTarget && letterMatches && plainTr.toLowerCase() === plainSrc.toLowerCase()) {
      const tooLongUntranslated =
        (scriptRe && !srcHasTargetScript && letterMatches.length >= 10) ||
        (letterMatches.length >= 16 && !STRUCTURAL_LINE_RE.test(srcNoUrls));
      if (tooLongUntranslated) {
        invalidReasons.set(item.id, `Translation identical to source for id ${item.id}`);
        continue;
      }
    }

    const srcLen = plainSrc.length;
    const trLen = plainTr.length;
    const isCjkSource = /[\u3040-\u30FF\u4E00-\u9FFF]/.test(plainSrc);
    const isCjkTarget = targetLanguage === 'Japanese' || targetLanguage === 'Chinese';

    if (srcLen >= 6) {
      let minAllowed: number;
      let maxAllowed: number;
      if (isCjkSource && !isCjkTarget) {
        minAllowed = srcLen * 0.3;
        maxAllowed = Math.max(srcLen * 7.5, 110);
      } else if (!isCjkSource && isCjkTarget) {
        minAllowed = Math.max(1, srcLen * 0.1);
        maxAllowed = Math.max(srcLen * 3.0, 60);
      } else if (srcLen < 25) {
        minAllowed = Math.max(1, srcLen * 0.2);
        maxAllowed = Math.max(srcLen * 5.5, 110);
      } else {
        minAllowed = srcLen * 0.22;
        maxAllowed = srcLen * 4.5;
      }

      if (trLen < minAllowed || trLen > maxAllowed) {
        invalidReasons.set(item.id, `Length ratio out of range (${trLen}/${srcLen}) for id ${item.id}`);
        continue;
      }
    } else if (trLen < 1 || trLen > 80) {
      invalidReasons.set(item.id, `Short paragraph length out of range (${trLen}/${srcLen}) for id ${item.id}`);
      continue;
    }

    if (scriptRe) {
      const trLetters = trNoUrls.match(/\p{L}/gu);
      if (trLetters && trLetters.length >= 8) {
        const targetScriptLetters = trNoUrls.match(scriptRe);
        const count = targetScriptLetters?.length || 0;
        const ratio = count / trLetters.length;
        if (count < 2 || ratio < 0.28) {
          invalidReasons.set(
            item.id,
            `Target script ratio too low (${ratio.toFixed(2)}) for id ${item.id}`
          );
          continue;
        }
      }
    }

    translations.set(item.id, tr);
  }

  const firstReason = invalidReasons.values().next().value || '';
  return {
    ok: translations.size === items.length && invalidReasons.size === 0,
    translations,
    invalidReasons,
    reason: firstReason || (translations.size < items.length ? `Expected ${items.length} translations, got ${translations.size}` : ''),
  };
}

async function callPoolEngineStreamingOnce(
  engine: 'poop' | 'nova',
  params: {
    systemPrompt: string;
    userPrompt: string;
    controller: { paused: boolean; cancelled: boolean };
    draftOverride?: Partial<EngineConfig>;
    apiKeyOverride?: string;
  }
): Promise<string> {
  const displayLabel = engine === 'nova' ? 'Nova' : 'Poop💩 (beta)';
  const creds = engine === 'nova' ? getNovaCredentials() : getKiraCredentials();
  const apiKey = params.apiKeyOverride || creds.apiKey;
  const endpointUrl = creds.endpointUrl;

  const totalAbort = new AbortController();
  let connectTimedOut = false;
  let totalTimedOut = false;
  let connected = false;

  const totalTimer = setTimeout(() => {
    totalTimedOut = true;
    totalAbort.abort(new Error('KIRA_TOTAL_TIMEOUT'));
  }, KIRA_TOTAL_TIMEOUT_MS);

  const connectTimer = setTimeout(() => {
    if (!connected) {
      connectTimedOut = true;
      totalAbort.abort(new Error('KIRA_CONNECT_TIMEOUT'));
    }
  }, KIRA_CONNECT_TIMEOUT_MS);

  const pauseWatch = setInterval(() => {
    if (params.controller.paused || params.controller.cancelled) {
      totalAbort.abort(new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED'));
    }
  }, 250);

  try {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }

    const savedCfg = getEngineConfig(engine);
    const cfg = params.draftOverride ? { ...savedCfg, ...params.draftOverride } : savedCfg;
    const defaultModelId = engine === 'nova' ? getNovaModelId() : getKiraModelId();
    const defaultEffort = engine === 'nova' ? getNovaReasoningEffort() : getKiraReasoningEffort();
    const payload = {
      model: cfg.model || defaultModelId,
      stream: true,
      temperature: cfg.temperature ?? 0.3,
      reasoning_effort: cfg.reasoningEffort || defaultEffort,
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
      ],
    };

    const res = await jobFetch(endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
        'User-Agent': 'aistudio-build',
      },
      body: JSON.stringify(payload),
      signal: totalAbort.signal,
    });

    connected = true;
    clearTimeout(connectTimer);

    if (!res.ok) {
      const errBytes = await res.arrayBuffer().catch(() => new ArrayBuffer(0));
      const errBody = new TextDecoder('utf-8').decode(errBytes);
      if (res.status === 401 || res.status === 403) {
        const authErr = new KiraFatalConfigError(
          `${displayLabel} translation engine API credentials are invalid or unauthorized.`
        );
        authErr.authFailed = true;
        throw authErr;
      }
      const transientErr = new Error(errBody || `HTTP ${res.status}`) as Error & { httpStatus?: number };
      transientErr.httpStatus = res.status;
      throw transientErr;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/event-stream')) {
      const bytes = await res.arrayBuffer();
      const rawJsonText = new TextDecoder('utf-8').decode(bytes);
      const parsed = JSON.parse(rawJsonText) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const content = typeof parsed?.choices?.[0]?.message?.content === 'string'
        ? parsed.choices[0].message.content
        : '';
      if (!content.trim()) {
        throw new Error(`Empty response returned by ${displayLabel} translation engine.`);
      }
      return content;
    }

    if (!res.body) {
      throw new Error(`Empty SSE stream body returned by ${displayLabel} translation engine.`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuffer = '';
    let accumulatedContent = '';
    let sawDone = false;

    let streamErrorMsg: string | null = null;
    const processLine = (rawLine: string) => {
      const line = rawLine.replace(/\r$/, '');
      if (!line.startsWith('data:')) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr) return;
      if (dataStr === '[DONE]') {
        sawDone = true;
        return;
      }
      try {
        const chunk = JSON.parse(dataStr) as {
          error?: { message?: unknown } | string;
          choices?: Array<{
            delta?: { content?: unknown };
            message?: { content?: unknown };
          }>;
        };
        if (chunk?.error) {
          const msg =
            typeof chunk.error === 'string'
              ? chunk.error
              : typeof chunk.error.message === 'string'
                ? chunk.error.message
                : `${displayLabel} stream error`;
          streamErrorMsg = msg;
        }
        const deltaContent = chunk?.choices?.[0]?.delta?.content;
        if (typeof deltaContent === 'string' && deltaContent.length > 0) {
          accumulatedContent += deltaContent;
        } else if (typeof chunk?.choices?.[0]?.message?.content === 'string') {
          accumulatedContent += chunk.choices[0].message.content;
        }
      } catch {
        // Ignore non-JSON/comment SSE frames or partial metadata
      }
    };

    while (!sawDone) {
      if (params.controller.paused || params.controller.cancelled) {
        await reader.cancel().catch(() => {});
        throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
      }
      const { value, done } = await reader.read();
      if (done) break;
      lineBuffer += decoder.decode(value, { stream: true });

      let nlIdx = lineBuffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = lineBuffer.slice(0, nlIdx);
        lineBuffer = lineBuffer.slice(nlIdx + 1);
        processLine(line);
        if (sawDone) break;
        nlIdx = lineBuffer.indexOf('\n');
      }
    }

    lineBuffer += decoder.decode();
    if (!sawDone && lineBuffer.trim()) {
      for (const rem of lineBuffer.split('\n')) {
        processLine(rem);
        if (sawDone) break;
      }
    }

    if (sawDone) {
      await reader.cancel().catch(() => {});
    }

    if (!accumulatedContent.trim()) {
      throw new Error(streamErrorMsg || `Empty streamed content from ${displayLabel} translation engine.`);
    }
    return accumulatedContent;
  } catch (err) {
    if (params.controller.cancelled) throw new Error('JOB_CANCELLED');
    if (params.controller.paused) throw new Error('JOB_PAUSED');
    if (err instanceof KiraFatalConfigError) throw err;
    if (connectTimedOut) throw new Error(`ETIMEDOUT: ${displayLabel} connect timeout after 30s`);
    if (totalTimedOut) throw new Error(`ETIMEDOUT: ${displayLabel} stream timeout after 300s`);
    throw err;
  } finally {
    clearTimeout(connectTimer);
    clearTimeout(totalTimer);
    clearInterval(pauseWatch);
  }
}

async function callKiraStreamingOnce(params: {
  systemPrompt: string;
  userPrompt: string;
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
  /** Key chosen by the Poop key pool. Defaults to the first configured key. */
  apiKeyOverride?: string;
}): Promise<string> {
  return callPoolEngineStreamingOnce('poop', params);
}

async function callNovaStreamingOnce(params: {
  systemPrompt: string;
  userPrompt: string;
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
  /** Key chosen by the Nova key pool. Defaults to the first configured key. */
  apiKeyOverride?: string;
}): Promise<string> {
  return callPoolEngineStreamingOnce('nova', params);
}

async function callKiraWithRetry<T>(params: {
  controller: { paused: boolean; cancelled: boolean };
  execute: () => Promise<T>;
  maxRetries?: number;
}): Promise<T> {
  const max = params.maxRetries ?? 2;
  const backoffsMs = [2000, 6000, 15000, 30000].slice(0, max);
  let lastErr: unknown;

  for (let attempt = 0; attempt <= backoffsMs.length; attempt += 1) {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }
    try {
      return await params.execute();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err || '');
      if (
        msg === 'JOB_PAUSED' ||
        msg === 'JOB_CANCELLED' ||
        err instanceof KiraFatalConfigError ||
        err instanceof CustomEngineFatalError
      ) {
        throw err;
      }
      if (attempt < backoffsMs.length) {
        const jitterMs = Math.floor(Math.random() * 600);
        await sleepMs(backoffsMs[attempt] + jitterMs);
        continue;
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Translation request failed.');
}

async function callLlmEngine(params: {
  tier: 'pro' | 'lite_pro' | 'spitze' | 'bunny';
  systemInstruction: string;
  prompt: string;
  responseMimeType?: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<string> {
  if (params.tier === 'bunny') {
    return callA2AgentDeepSeek({
      systemInstruction: params.systemInstruction,
      prompt: params.prompt,
      responseMimeType: params.responseMimeType,
      controller: params.controller,
    });
  }
  if (params.tier === 'spitze') {
    return callGroqTranslate({
      systemInstruction: params.systemInstruction,
      prompt: params.prompt,
      responseMimeType: params.responseMimeType,
      controller: params.controller,
    });
  }
  return callGemini({
    tier: params.tier,
    systemInstruction: params.systemInstruction,
    prompt: params.prompt,
    responseMimeType: params.responseMimeType,
    controller: params.controller,
  });
}

function mapTargetLanguageToDeepL(lang: SupportedLanguage): string {
  switch (lang) {
    case 'German':
      return 'DE';
    case 'English':
      return 'EN-US';
    case 'Urdu':
      return 'UR';
    case 'Hindi':
      return 'HI';
    case 'Japanese':
      return 'JA';
    case 'Chinese':
      return 'ZH-HANS';
    case 'French':
      return 'FR';
    case 'Spanish':
      return 'ES';
    default:
      return 'DE';
  }
}

function mapSourceLanguageToDeepL(lang: string): string | undefined {
  switch (lang) {
    case 'German':
      return 'DE';
    case 'English':
      return 'EN';
    case 'Urdu':
      return 'UR';
    case 'Hindi':
      return 'HI';
    case 'Japanese':
      return 'JA';
    case 'Chinese':
      return 'ZH';
    case 'French':
      return 'FR';
    case 'Spanish':
      return 'ES';
    default:
      return undefined;
  }
}

async function callDeepL(params: {
  texts: string[];
  sourceLanguage?: string;
  targetLanguage: SupportedLanguage;
  context?: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<string[]> {
  const apiKey = process.env.DEEPL_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Translation engine API credentials are not configured on the server.');
  }

  const endpoint = apiKey.endsWith(':fx')
    ? 'https://api-free.deepl.com/v2/translate'
    : 'https://api.deepl.com/v2/translate';

  const targetLangCode = mapTargetLanguageToDeepL(params.targetLanguage);
  const sourceLangCode = params.sourceLanguage ? mapSourceLanguageToDeepL(params.sourceLanguage) : undefined;
  const retryDelaysMs = [800, 1600, 3200, 6400, 12000];

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }

    try {
      const payload: Record<string, unknown> = {
        text: params.texts,
        target_lang: targetLangCode,
        tag_handling: 'html',
        preserve_formatting: true,
      };
      if (sourceLangCode) {
        payload.source_lang = sourceLangCode;
      }
      if (params.context && params.context.trim()) {
        payload.context = params.context.trim().slice(0, 1200);
      }

      const response = await jobFetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `DeepL-Auth-Key ${apiKey}`,
          'Content-Type': 'application/json',
          'User-Agent': 'aistudio-build',
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        if (response.status === 429 || response.status === 529 || response.status >= 500) {
          throw new Error(`HTTP ${response.status} transient engine error`);
        }
        if (response.status === 401 || response.status === 403) {
          throw new Error('Translation engine API credentials are invalid or unauthorized.');
        }
        if (response.status === 456) {
          throw new Error('Translation engine quota limit has been reached.');
        }
        throw new Error(`Translation engine request failed (${response.status}).`);
      }

      const data = (await response.json()) as { translations?: Array<{ text?: string }> };
      const list = Array.isArray(data.translations) ? data.translations.map((t) => String(t?.text || '')) : [];
      if (list.length !== params.texts.length) {
        throw new Error('Incomplete response returned by translation engine.');
      }
      return list;
    } catch (err) {
      lastErr = err;
      if (attempt < retryDelaysMs.length && isTransientAiError(err)) {
        await sleepMs(retryDelaysMs[attempt]);
        continue;
      }
      throw err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Translation engine request failed.');
}

async function generateBookContextPass1(params: {
  tier: EngineTier;
  title: string;
  author: string;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  sampleExcerpt: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<BookContext> {
  if (params.tier === 'lite_max') {
    const snippet = params.sampleExcerpt.trim().slice(0, 650);
    const texts = snippet ? [params.title, snippet] : [params.title];
    const translated = await callDeepL({
      texts,
      sourceLanguage: params.sourceLanguage,
      targetLanguage: params.targetLanguage,
      controller: params.controller,
    });
    return {
      translatedTitle: sanitizeTranslatedInlineHtml(translated[0] || '') || params.title,
      summary: translated[1] ? sanitizeTranslatedInlineHtml(translated[1]) : '',
      characters: [],
      glossary: [],
      styleGuidelines: 'Lite Max high-accuracy neural translation with HTML formatting preservation.',
    };
  }

  if (isJsonPipelineTier(params.tier)) {
    const emptyFallback: BookContext = {
      translatedTitle: params.title,
      summary: '',
      characters: [],
      glossary: [],
      styleGuidelines: '',
    };
    const prompt = [
      `Analyze the opening material of this book (${params.sourceLanguage} -> ${params.targetLanguage}) and build a consistent Book Context & Glossary.`,
      `Title: ${params.title}`,
      `Author: ${params.author}`,
      `Opening Excerpt:\n${params.sampleExcerpt}`,
      '',
      'Return ONLY valid JSON with this exact shape:',
      '{',
      '  "translatedTitle": "translated book title in target language",',
      '  "summary": "2-3 sentence literary summary",',
      '  "characters": [{ "name": "original name", "translatedName": "target name keeping honorifics", "role": "short role + (f)/(m) if clear", "speechStyle": "tone/register" }],',
      '  "glossary": [{ "source": "key term/place/magic/item", "target": "canonical target translation", "note": "context note" }],',
      '  "styleGuidelines": "prose tone, dialogue register, honorifics handling"',
      '}',
    ].join('\n');

    try {
      const runtime = getJsonRuntime(params.tier);
      const rawText = await callKiraWithRetry({
        controller: params.controller,
        maxRetries: runtime.maxRetries,
        execute: async () => {
          const text = await runtime.callOnce({
            systemPrompt: runtime.glossarySystemPrompt(params.targetLanguage),
            userPrompt: prompt,
            controller: params.controller,
          });
          const extracted = extractFirstJsonObject(text);
          if (!extracted) throw new Error('Invalid Pass-1 JSON');
          JSON.parse(extracted);
          return extracted;
        },
      });
      const parsed = JSON.parse(rawText) as Partial<BookContext>;
      return {
        translatedTitle:
          typeof parsed.translatedTitle === 'string' && parsed.translatedTitle.trim()
            ? parsed.translatedTitle.trim()
            : params.title,
        summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
        characters: Array.isArray(parsed.characters)
          ? parsed.characters
              .filter((c) => c && typeof c.name === 'string')
              .map((c) => ({
                name: String(c.name || ''),
                translatedName: String(c.translatedName || c.name || ''),
                role: String(c.role || ''),
                speechStyle: String(c.speechStyle || ''),
              }))
          : [],
        glossary: Array.isArray(parsed.glossary)
          ? parsed.glossary
              .filter((g) => g && typeof g.source === 'string')
              .map((g) => ({
                source: String(g.source || ''),
                target: String(g.target || ''),
                note: String(g.note || ''),
              }))
          : [],
        styleGuidelines: typeof parsed.styleGuidelines === 'string' ? parsed.styleGuidelines.trim() : '',
      };
    } catch (err) {
      if (
        err instanceof KiraFatalConfigError ||
        err instanceof CustomEngineFatalError ||
        (err instanceof Error && (err.message === 'JOB_PAUSED' || err.message === 'JOB_CANCELLED'))
      ) {
        throw err;
      }
      return emptyFallback;
    }
  }

  const cfg = (params.tier === 'pro' || params.tier === 'lite_pro' || params.tier === 'spitze' || params.tier === 'bunny')
    ? getEngineConfig(params.tier)
    : null;
  const rawGlossaryPrompt = cfg?.glossaryPrompt || getDefaultGlossaryPrompt(params.tier);
  const systemInstruction = fillPromptPlaceholders(rawGlossaryPrompt, {
    targetLanguage: params.targetLanguage,
    title: params.title,
    isPoopOrJson: false,
  });

  const prompt = [
    `Analyze the opening material of this book (${params.sourceLanguage} -> ${params.targetLanguage}) and build a consistent Book Context & Glossary.`,
    `Title: ${params.title}`,
    `Author: ${params.author}`,
    `Opening Excerpt:\n${params.sampleExcerpt}`,
    '',
    'Return valid JSON with this exact shape:',
    '{',
    '  "translatedTitle": "translated book title in target language",',
    '  "summary": "2-3 sentence literary summary in target language or concise English",',
    '  "characters": [{ "name": "original name", "translatedName": "target name WITH honorific rule applied if any", "role": "short role", "speechStyle": "tone/register" }],',
    '  "glossary": [{ "source": "key term/place/magic/item", "target": "canonical target translation", "note": "context note" }],',
    '  "styleGuidelines": "prose tone, dialogue register, honorifics handling"',
    '}',
  ].join('\n');

  const rawText = await callLlmEngine({
    tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
    systemInstruction,
    prompt,
    responseMimeType: 'application/json',
    controller: params.controller,
  });

  const cleaned = rawText.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  const parsed = JSON.parse(cleaned) as Partial<BookContext>;
  return {
    translatedTitle: typeof parsed.translatedTitle === 'string' && parsed.translatedTitle.trim() ? parsed.translatedTitle.trim() : params.title,
    summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
    characters: Array.isArray(parsed.characters)
      ? parsed.characters
          .filter((c) => c && typeof c.name === 'string')
          .map((c) => ({
            name: String(c.name || ''),
            translatedName: String(c.translatedName || c.name || ''),
            role: String(c.role || ''),
            speechStyle: String(c.speechStyle || ''),
          }))
      : [],
    glossary: Array.isArray(parsed.glossary)
      ? parsed.glossary
          .filter((g) => g && typeof g.source === 'string')
          .map((g) => ({
            source: String(g.source || ''),
            target: String(g.target || ''),
            note: String(g.note || ''),
          }))
      : [],
    styleGuidelines: typeof parsed.styleGuidelines === 'string' ? parsed.styleGuidelines.trim() : '',
  };
}

/**
 * Book Brain pass (see server/bookBrain.ts): one analysis request over a dossier of the whole book.
 * Returns null when it fails, so the caller falls back to the classic opening-excerpt pass.
 */
async function generateBookBrainContext(params: {
  tier: EngineTier;
  title: string;
  author: string;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  chapters: EpubChapter[];
  controller: { paused: boolean; cancelled: boolean };
}): Promise<BookContext | null> {
  if (params.tier === 'lite_max') return null;

  // Optional admin-chosen Book Brain model (stronger model only for the analysis). When it is not
  // set — or it fails — the job's own engine runs Book Brain exactly as before.
  const override = getBookBrainModelConfig();
  if (override.engine) {
    const ovSizes: ('small' | 'medium' | 'large')[] =
      override.size === 'auto' ? ['large', 'medium'] : [override.size];
    for (const size of ovSizes) {
      try {
        const { system, user } = buildBookBrainPrompt({
          chapters: params.chapters,
          title: params.title,
          author: params.author,
          sourceLanguage: params.sourceLanguage,
          targetLanguage: params.targetLanguage,
          size,
        });
        const raw = await callBookBrainOverrideModel(override, system, user, params.controller);
        const ctx = parseBookBrainResponse(raw, params.title, params.chapters);
        console.log(
          `[translate] Book Brain via admin model ${override.engine}${override.model ? `/${override.model}` : ''} (${size}) ready: ${ctx.characters.length} characters, ${ctx.glossary.length} terms`
        );
        return ctx as BookContext;
      } catch (err) {
        if (err instanceof Error && (err.message === 'JOB_PAUSED' || err.message === 'JOB_CANCELLED')) throw err;
        console.warn(
          `[translate] Book Brain admin model ${override.engine} (${size}) failed, using the job engine:`,
          err instanceof Error ? err.message : err
        );
      }
    }
  }

  const isJson = isJsonPipelineTier(params.tier);
  const firstSize: 'small' | 'medium' | 'large' =
    params.tier === 'spitze' ? 'small' : params.tier === 'pro' || params.tier === 'lite_pro' || params.tier === 'bunny' ? 'large' : 'medium';
  const sizes: ('small' | 'medium' | 'large')[] = firstSize === 'small' ? ['small'] : [firstSize, 'small'];
  for (const size of sizes) {
    try {
      const { system, user } = buildBookBrainPrompt({
        chapters: params.chapters,
        title: params.title,
        author: params.author,
        sourceLanguage: params.sourceLanguage,
        targetLanguage: params.targetLanguage,
        size,
      });
      let raw: string;
      if (isJson) {
        const runtime = getJsonRuntime(params.tier);
        raw = await callKiraWithRetry({
          controller: params.controller,
          maxRetries: Math.min(2, runtime.maxRetries),
          execute: async () => {
            const text = await runtime.callOnce({ systemPrompt: system, userPrompt: user, controller: params.controller });
            if (!text || text.indexOf('{') < 0) throw new Error('Invalid Book Brain JSON');
            return text;
          },
        });
      } else {
        raw = await callLlmEngine({
          tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
          systemInstruction: system,
          prompt: user,
          responseMimeType: 'application/json',
          controller: params.controller,
        });
      }
      const ctx = parseBookBrainResponse(raw, params.title, params.chapters);
      console.log(
        `[translate] Book Brain (${size}) ready: ${ctx.characters.length} characters, ${ctx.glossary.length} terms`
      );
      return ctx as BookContext;
    } catch (err) {
      if (
        err instanceof KiraFatalConfigError ||
        err instanceof CustomEngineFatalError ||
        (err instanceof Error && (err.message === 'JOB_PAUSED' || err.message === 'JOB_CANCELLED'))
      ) {
        throw err;
      }
      console.warn(`[translate] Book Brain (${size}) failed:`, err instanceof Error ? err.message : err);
    }
  }
  return null;
}

/** One Book Brain request through the admin-selected engine (built-in tier or custom engine). */
async function callBookBrainOverrideModel(
  cfg: { engine: string; model: string },
  system: string,
  user: string,
  controller: { paused: boolean; cancelled: boolean }
): Promise<string> {
  const engine = cfg.engine;
  let text = '';
  if (isCustomTier(engine)) {
    const custom = getCustomEngine(engine);
    if (!custom || custom.status === 'disabled') throw new Error(`Book Brain engine ${engine} is disabled or missing`);
    const res = await callCustomEngineOnce({
      engine: custom,
      modelOverride: cfg.model || undefined,
      systemPrompt: system,
      userPrompt: user,
      controller,
    });
    text = res.content;
  } else if (engine === 'poop' || engine === 'nova') {
    text = await getJsonRuntime(engine).callOnce({ systemPrompt: system, userPrompt: user, controller });
  } else if (engine === 'pro' || engine === 'lite_pro' || engine === 'spitze' || engine === 'bunny') {
    text = await callLlmEngine({
      tier: engine,
      systemInstruction: system,
      prompt: user,
      responseMimeType: 'application/json',
      controller,
    });
  } else {
    throw new Error(`Unknown Book Brain engine ${engine}`);
  }
  if (!text || text.indexOf('{') < 0) throw new Error('Invalid Book Brain JSON');
  return text;
}

/**
 * Milestone Book Brain accuracy review pass (runs at 20%, 40%, 60%, 80% — combined with the initial
 * 0% pass, the translation agent runs 5 times across a full 100% translation).
 * Checks sampled translated paragraphs against the source and book bible, fixes character/glossary/
 * style drift for the remaining chapters, and repairs mistranslated paragraphs in the sample.
 */
async function runBookBrainMilestoneReview(params: {
  jobId: string;
  tier: EngineTier;
  title: string;
  author: string;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  checkpoint: CheckpointFile;
  milestonePct: number;
  rangeStartFlatIdx: number;
  rangeEndFlatIdx: number;
  allPtrs: { chIdx: number; segIdx: number }[];
  controller: { paused: boolean; cancelled: boolean };
  persistAndBroadcast: (phase: string, eventName: 'progress' | 'context') => void;
}): Promise<boolean> {
  const { jobId, tier, checkpoint, milestonePct, allPtrs, controller, persistAndBroadcast } = params;
  if (tier === 'lite_max') return false;

  const done = new Set<number>(checkpoint.completedReviewMilestones || []);
  if (done.has(milestonePct)) return false;

  const markMilestonesDone = () => {
    for (const m of BOOK_BRAIN_REVIEW_MILESTONES) {
      if (m <= milestonePct) done.add(m);
    }
    checkpoint.completedReviewMilestones = Array.from(done).sort((a, b) => a - b);
  };

  // Collect translated paragraphs inside the reviewed window
  const candidates: (BrainReviewPair & { chIdx: number; segIdx: number })[] = [];
  const start = Math.max(0, params.rangeStartFlatIdx);
  const end = Math.min(allPtrs.length, params.rangeEndFlatIdx);
  for (let i = start; i < end; i += 1) {
    const ptr = allPtrs[i];
    const seg = checkpoint.chapters[ptr.chIdx]?.segments[ptr.segIdx];
    if (!seg || !seg.translatedHtml) continue;
    const source = stripTagsPreservingBreaks(stripRubyFurigana(seg.plainText || seg.sourceHtml)).trim();
    const translated = seg.translatedHtml.trim();
    if (!source || !translated || !/\p{L}/u.test(source)) continue;
    candidates.push({
      id: `${ptr.chIdx}_${seg.index}`,
      chIdx: ptr.chIdx,
      segIdx: ptr.segIdx,
      source,
      translated,
    });
  }

  if (candidates.length === 0) {
    markMilestonesDone();
    return false;
  }

  const runNumber = Math.min(
    BOOK_BRAIN_TOTAL_RUNS,
    1 + (checkpoint.completedReviewMilestones?.length || 0) + 1
  );
  const isJson = isJsonPipelineTier(tier);
  const override = getBookBrainModelConfig();
  const baseSize: 'small' | 'medium' | 'large' =
    tier === 'spitze' ? 'small' : tier === 'pro' || tier === 'lite_pro' || tier === 'bunny' ? 'large' : 'medium';

  const invokeReview = async (size: 'small' | 'medium' | 'large', useOverride: boolean): Promise<string> => {
    const sampled = selectReviewPairs(candidates, checkpoint.bookContext, size);
    if (sampled.length === 0) throw new Error('No reviewable pairs');
    const { system, user } = buildBookBrainReviewPrompt({
      existingContext: checkpoint.bookContext,
      pairs: sampled,
      milestonePct,
      runNumber,
      totalRuns: BOOK_BRAIN_TOTAL_RUNS,
      title: params.title,
      author: params.author,
      sourceLanguage: params.sourceLanguage,
      targetLanguage: params.targetLanguage,
    });
    if (useOverride) {
      return callBookBrainOverrideModel(override, system, user, controller);
    }
    if (isJson) {
      const runtime = getJsonRuntime(tier);
      return callKiraWithRetry({
        controller,
        maxRetries: Math.min(2, runtime.maxRetries),
        execute: async () => {
          const text = await runtime.callOnce({ systemPrompt: system, userPrompt: user, controller });
          if (!text || text.indexOf('{') < 0) throw new Error('Invalid Book Brain review JSON');
          return text;
        },
      });
    }
    return callLlmEngine({
      tier: tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
      systemInstruction: system,
      prompt: user,
      responseMimeType: 'application/json',
      controller,
    });
  };

  checkpoint.activeReviewMilestone = milestonePct;
  persistAndBroadcast('reviewing', 'progress');

  try {
    let raw: string | null = null;
    let usedSize: 'small' | 'medium' | 'large' = baseSize;
    let usedSampled: (BrainReviewPair & { chIdx: number; segIdx: number })[] = [];

    if (override.engine) {
      const ovSizes: ('small' | 'medium' | 'large')[] =
        override.size === 'auto' ? ['large', 'medium'] : [override.size];
      for (const sz of ovSizes) {
        try {
          usedSampled = selectReviewPairs(candidates, checkpoint.bookContext, sz);
          raw = await invokeReview(sz, true);
          usedSize = sz;
          break;
        } catch (err) {
          if (err instanceof Error && (err.message === 'JOB_PAUSED' || err.message === 'JOB_CANCELLED')) throw err;
          console.warn(
            `[translate] Book Brain review (${milestonePct}%, admin model ${override.engine}/${sz}) failed:`,
            err instanceof Error ? err.message : err
          );
        }
      }
    }

    if (!raw) {
      const fallbackSizes: ('small' | 'medium' | 'large')[] = baseSize === 'small' ? ['small'] : [baseSize, 'small'];
      for (const sz of fallbackSizes) {
        try {
          usedSampled = selectReviewPairs(candidates, checkpoint.bookContext, sz);
          raw = await invokeReview(sz, false);
          usedSize = sz;
          break;
        } catch (err) {
          if (
            err instanceof KiraFatalConfigError ||
            err instanceof CustomEngineFatalError ||
            (err instanceof Error && (err.message === 'JOB_PAUSED' || err.message === 'JOB_CANCELLED'))
          ) {
            throw err;
          }
          console.warn(
            `[translate] Book Brain review (${milestonePct}%, ${sz}) failed:`,
            err instanceof Error ? err.message : err
          );
        }
      }
    }

    if (!raw) {
      markMilestonesDone();
      checkpoint.lastReviewNote = `${milestonePct}% review skipped (engine busy)`;
      return false;
    }

    const sampledById = new Map(usedSampled.map((p) => [p.id, p]));
    const result = applyBookBrainReviewResponse(raw, checkpoint.bookContext, usedSampled);
    checkpoint.bookContext = result.context as BookContext;

    let appliedFixes = 0;
    for (const fix of result.fixes) {
      const target = sampledById.get(fix.id);
      if (!target) continue;
      const seg = checkpoint.chapters[target.chIdx]?.segments[target.segIdx];
      if (!seg) continue;
      const sanitized = sanitizeTranslatedInlineHtml(fix.text);
      if (!sanitized) continue;
      seg.translatedHtml = sanitized;
      appliedFixes += 1;
    }

    markMilestonesDone();
    const parts: string[] = [];
    if (result.updatedChars > 0) parts.push(`${result.updatedChars} char${result.updatedChars === 1 ? '' : 's'}`);
    if (result.updatedTerms > 0) parts.push(`${result.updatedTerms} term${result.updatedTerms === 1 ? '' : 's'}`);
    if (result.styleUpdated) parts.push('style updated');
    if (appliedFixes > 0) parts.push(`${appliedFixes} fix${appliedFixes === 1 ? '' : 'es'}`);
    const details = parts.length ? parts.join(', ') : 'no errors found';
    checkpoint.lastReviewNote = `Check ${checkpoint.completedReviewMilestones!.length + 1}/${BOOK_BRAIN_TOTAL_RUNS} (${milestonePct}%): ${details}`;
    console.log(
      `[translate] Book Brain review ${milestonePct}% (${usedSize}, job ${jobId.slice(0, 8)}): ${details}`
    );
    return true;
  } finally {
    checkpoint.activeReviewMilestone = null;
    writeCheckpointAtomic(jobId, checkpoint);
    maybeSyncCheckpointToCloud(jobId, checkpoint, true);
    persistAndBroadcast('translating', 'context');
  }
}

async function enrichGlossaryForChapter(params: {
  tier: EngineTier;
  targetLanguage: SupportedLanguage;
  chapterTitle: string;
  chapterSample: string;
  existingContext: BookContext;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<BookContext> {
  if (params.tier === 'lite_max' || isJsonPipelineTier(params.tier) || !params.chapterSample.trim()) {
    return params.existingContext;
  }
  const knownTerms = new Set([
    ...params.existingContext.characters.map((c) => c.name.toLowerCase()),
    ...params.existingContext.glossary.map((g) => g.source.toLowerCase()),
  ]);

  const systemInstruction = [
    `Maintain glossary consistency for a literary ${params.targetLanguage} translation.`,
    getHonorificInstructions(params.targetLanguage),
    getBookBrainTargetRules(params.targetLanguage),
    'Return ONLY valid JSON: { "newCharacters": [...], "newTerms": [...] } with entries NOT already listed.',
  ].join('\n');

  const prompt = [
    `Existing Characters: ${JSON.stringify(params.existingContext.characters.slice(0, 25))}`,
    `Existing Glossary: ${JSON.stringify(params.existingContext.glossary.slice(0, 35))}`,
    `Chapter Title: ${params.chapterTitle}`,
    `Chapter Excerpt:\n${params.chapterSample.slice(0, 2600)}`,
    'Identify ONLY newly introduced characters or recurring proper nouns/magic terms in this chapter (empty arrays if none).',
    'JSON format: { "newCharacters": [{ "name": "", "translatedName": "", "gender": "f|m|u", "role": "", "speechStyle": "" }], "newTerms": [{ "source": "", "target": "", "note": "" }] }',
  ].join('\n');

  try {
    const raw = await callLlmEngine({
      tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
      systemInstruction,
      prompt,
      responseMimeType: 'application/json',
      controller: params.controller,
    });
    const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned) as {
      newCharacters?: BookCharacter[];
      newTerms?: BookGlossaryEntry[];
    };
    const nextChars = [...params.existingContext.characters];
    const nextGlossary = [...params.existingContext.glossary];

    for (const c of parsed.newCharacters || []) {
      if (c?.name && !knownTerms.has(c.name.toLowerCase())) {
        knownTerms.add(c.name.toLowerCase());
        const gs = String(c.gender || '').toLowerCase();
        const g: 'f' | 'm' | 'u' = gs.startsWith('f') ? 'f' : gs.startsWith('m') ? 'm' : 'u';
        nextChars.push({
          name: String(c.name),
          translatedName: String(c.translatedName || c.name),
          role: String(c.role || ''),
          speechStyle: [g === 'f' ? 'female' : g === 'm' ? 'male' : '', String(c.speechStyle || '')].filter(Boolean).join('; '),
          gender: g,
        });
      }
    }
    for (const g of parsed.newTerms || []) {
      if (g?.source && !knownTerms.has(g.source.toLowerCase())) {
        knownTerms.add(g.source.toLowerCase());
        nextGlossary.push({
          source: String(g.source),
          target: String(g.target || ''),
          note: String(g.note || ''),
        });
      }
    }

    return {
      ...params.existingContext,
      characters: nextChars,
      glossary: nextGlossary,
    };
  } catch (err) {
    if (err instanceof Error && (err.message === 'JOB_PAUSED' || err.message === 'JOB_CANCELLED')) {
      throw err;
    }
    return params.existingContext;
  }
}

function parseBlockTaggedResponse(raw: string, expectedIndices: number[]): Map<number, string> {
  const result = new Map<number, string>();
  const re = /\[\[(\d+)\]\]\s*([\s\S]*?)\s*\[\[\/\1\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const idx = Number.parseInt(m[1], 10);
    if (expectedIndices.includes(idx)) {
      result.set(idx, sanitizeTranslatedInlineHtml(m[2]));
    }
  }
  return result;
}

async function translateBatchSegments(params: {
  tier: EngineTier;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  bookContext: BookContext;
  chapterTitle: string;
  continuitySegments: { source: string; translated: string | null }[];
  batchSegments: { localIdx: number; sourceHtml: string }[];
  controller: { paused: boolean; cancelled: boolean };
}): Promise<Map<number, string>> {
  if (params.tier === 'lite_max') {
    const cleanedInputs = params.batchSegments.map((s) => stripRubyFurigana(s.sourceHtml));
    const contextText = [
      params.chapterTitle,
      ...params.continuitySegments.map((c) => c.source),
    ]
      .filter(Boolean)
      .join(' ')
      .slice(-1100);

    const translatedTexts = await callDeepL({
      texts: cleanedInputs,
      sourceLanguage: params.sourceLanguage,
      targetLanguage: params.targetLanguage,
      context: contextText,
      controller: params.controller,
    });

    const map = new Map<number, string>();
    for (let idx = 0; idx < params.batchSegments.length; idx += 1) {
      const seg = params.batchSegments[idx];
      const safe = sanitizeTranslatedInlineHtml(translatedTexts[idx] || '');
      if (safe) {
        map.set(seg.localIdx, safe);
      } else if (cleanedInputs[idx].trim()) {
        const retrySingle = await callDeepL({
          texts: [cleanedInputs[idx]],
          sourceLanguage: params.sourceLanguage,
          targetLanguage: params.targetLanguage,
          controller: params.controller,
        });
        const retrySafe = sanitizeTranslatedInlineHtml(retrySingle[0] || '');
        if (retrySafe) map.set(seg.localIdx, retrySafe);
      }
    }
    return map;
  }

  const systemInstruction = buildEngineSystemPrompt(params.tier, {
    sourceLanguage: params.sourceLanguage,
    targetLanguage: params.targetLanguage,
  });

  const continuityBlock =
    params.continuitySegments.length > 0
      ? [
          'PRECEDING CONTINUITY PARAGRAPHS (READ-ONLY CONTEXT — DO NOT OUTPUT):',
          ...params.continuitySegments.map(
            (c, i) => `Prev-${params.continuitySegments.length - i}: ${c.source}${c.translated ? `\n  -> ${c.translated}` : ''}`
          ),
          '',
        ].join('\n')
      : '';

  const brainBlock = params.bookContext.brainVersion
    ? [
        buildCoreGlossaryBlock(params.bookContext),
        buildSceneCastBlock(
          params.bookContext,
          [...params.continuitySegments.map((c) => c.source), ...params.batchSegments.map((s) => s.sourceHtml)].join('\n')
        ),
      ]
        .filter(Boolean)
        .join('\n')
    : '';
  const glossarySnapshot = {
    translatedTitle: params.bookContext.translatedTitle,
    characters: params.bookContext.characters.slice(0, 30),
    glossary: params.bookContext.glossary.slice(0, 40),
    styleGuidelines: params.bookContext.styleGuidelines,
  };
  const contextBlock = brainBlock
    ? `BOOK CONTEXT & GLOSSARY:\n${brainBlock}`
    : `BOOK CONTEXT & GLOSSARY:\n${JSON.stringify(glossarySnapshot)}`;

  const prompt = [
    contextBlock,
    `CHAPTER: ${params.chapterTitle}`,
    continuityBlock,
    `TRANSLATE THESE ${params.batchSegments.length} PARAGRAPHS INTO ${params.targetLanguage}:`,
    params.batchSegments.map((s) => `[[${s.localIdx}]]${s.sourceHtml}[[/${s.localIdx}]]`).join('\n\n'),
  ]
    .filter(Boolean)
    .join('\n\n');

  const expectedIndices = params.batchSegments.map((s) => s.localIdx);
  const raw = await callLlmEngine({
    tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
    systemInstruction,
    prompt,
    controller: params.controller,
  });

  const parsed = parseBlockTaggedResponse(raw, expectedIndices);
  const missing = params.batchSegments.filter((s) => !parsed.has(s.localIdx) || !parsed.get(s.localIdx)?.trim());

  if (missing.length > 0) {
    if (missing.length === 1 && params.batchSegments.length === 1) {
      const cleanedSingle = sanitizeTranslatedInlineHtml(
        raw.replace(/\[\[\/?\d+\]\]/g, '').trim()
      );
      if (cleanedSingle) {
        parsed.set(missing[0].localIdx, cleanedSingle);
        return parsed;
      }
    }

    // Retry only missing paragraphs individually so nothing is skipped
    for (const seg of missing) {
      const singleRaw = await callLlmEngine({
        tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
        systemInstruction,
        prompt: [
          contextBlock,
          `CHAPTER: ${params.chapterTitle}`,
          `TRANSLATE THIS SINGLE PARAGRAPH INTO ${params.targetLanguage} AS [[${seg.localIdx}]]...[[/${seg.localIdx}]]:`,
          `[[${seg.localIdx}]]${seg.sourceHtml}[[/${seg.localIdx}]]`,
        ].join('\n\n'),
        controller: params.controller,
      });
      const singleMap = parseBlockTaggedResponse(singleRaw, [seg.localIdx]);
      const fallbackText =
        singleMap.get(seg.localIdx) ||
        sanitizeTranslatedInlineHtml(singleRaw.replace(/\[\[\/?\d+\]\]/g, '').trim());
      if (fallbackText) {
        parsed.set(seg.localIdx, fallbackText);
      }
    }
  }

  return parsed;
}

const lastJobMetaCloudSyncAt = new Map<string, number>();
const lastCheckpointCloudSyncAt = new Map<string, number>();

function maybeSyncCheckpointToCloud(jobId: string, checkpoint: CheckpointFile, force = false): void {
  if (!isCloudSqlActive()) return;
  const now = Date.now();
  const prev = lastCheckpointCloudSyncAt.get(jobId) || 0;
  if (!force && now - prev < 12_000) return;
  lastCheckpointCloudSyncAt.set(jobId, now);
  persistTranslateJobFilesToCloudBg(jobId, {
    checkpointJson: JSON.stringify(checkpoint),
  });
}

function persistJobProgressToDb(jobId: string, checkpoint: CheckpointFile, extra?: Partial<{
  status: TranslateJobRow['status'];
  phase: string;
  errorMessage: string | null;
  engineTier: EngineTier;
}>): TranslateJobRow {
  // A batch that finishes just after Pause / Stop must not flip the job back to "running".
  if (extra?.status === 'running') {
    const c = activeJobControllers.get(jobId);
    if (c && (c.paused || c.cancelled)) {
      const st = c.cancelled ? 'cancelled' : 'paused';
      extra = { ...extra, status: st, phase: st };
    }
  }
  const totalChapters = checkpoint.chapters.length;
  let completedChapters = 0;
  let totalParagraphs = 0;
  let completedParagraphs = 0;

  for (const ch of checkpoint.chapters) {
    totalParagraphs += ch.segments.length;
    const chDone = ch.segments.filter((s) => s.translatedHtml !== null).length;
    ch.translatedCount = chDone;
    completedParagraphs += chDone;
    if (ch.segments.length === 0 || chDone === ch.segments.length) {
      ch.status = 'done';
      completedChapters += 1;
    }
  }

  const now = new Date().toISOString();
  const sets: string[] = [
    'completed_chapters = ?',
    'total_chapters = ?',
    'completed_paragraphs = ?',
    'total_paragraphs = ?',
    'book_context_json = ?',
    'updated_at = ?',
  ];
  const args: (string | number | null)[] = [
    completedChapters,
    totalChapters,
    completedParagraphs,
    totalParagraphs,
    JSON.stringify(checkpoint.bookContext),
    now,
  ];

  if (extra?.status) {
    sets.push('status = ?');
    args.push(extra.status);
  }
  if (extra?.phase) {
    sets.push('phase = ?');
    args.push(extra.phase);
  }
  if (extra && 'errorMessage' in extra) {
    sets.push('error_message = ?');
    args.push(extra.errorMessage ?? null);
  }
  if (extra?.engineTier) {
    sets.push('engine_tier = ?');
    args.push(extra.engineTier);
  }

  args.push(jobId);
  db.prepare(`UPDATE translate_jobs SET ${sets.join(', ')} WHERE id = ?`).run(...args);

  if (isCloudSqlActive()) {
    const isTerminalOrPhaseChange =
      Boolean(extra?.status && extra.status !== 'running') ||
      extra?.phase === 'context' ||
      extra?.phase === 'reviewing' ||
      extra?.phase === 'packaging';
    const nowMs = Date.now();
    const prevSync = lastJobMetaCloudSyncAt.get(jobId) || 0;
    if (isTerminalOrPhaseChange || nowMs - prevSync >= 4000) {
      lastJobMetaCloudSyncAt.set(jobId, nowMs);
      persistTranslateJobToCloudBg(jobId);
    }
  }

  return db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as unknown as TranslateJobRow;
}

function buildKiraUserPrompt(params: {
  targetLanguage: SupportedLanguage;
  continuity: { source: string; translated: string }[];
  items: { id: string; text: string }[];
  bookContext?: BookContext;
}): string {
  const scene = params.bookContext
    ? buildSceneCastBlock(
        params.bookContext,
        [...params.continuity.slice(-3).map((c) => c.source), ...params.items.map((i) => i.text)].join('\n')
      )
    : '';
  const prevLines =
    params.continuity.length > 0
      ? params.continuity
          .slice(-3)
          .map((c) => `${c.source}\n→ ${c.translated}`)
          .join('\n')
      : 'none';

  return [
    ...(scene ? [scene, ''] : []),
    'Previous context (DO NOT translate, for continuity only):',
    prevLines,
    '',
    `Translate the following paragraphs into ${params.targetLanguage}.`,
    'Return ONLY: {"t":[{"id":"...","text":"..."}]}, same ids, same order.',
    JSON.stringify({ p: params.items }),
  ].join('\n');
}

export interface JsonEngineRuntime {
  callOnce: (params: {
    systemPrompt: string;
    userPrompt: string;
    controller: { paused: boolean; cancelled: boolean };
  }) => Promise<string>;
  concurrency: number;
  batchParagraphs: number;
  batchMaxChars: number;
  maxRetries: number;
  buildSystemPrompt: (sourceLanguage: string, targetLanguage: SupportedLanguage, glossaryText: string) => string;
  glossarySystemPrompt: (targetLanguage: SupportedLanguage) => string;
  label: string;
  engineId: EngineTier;
}

/**
 * One Poop request through the key pool: the job's own key, inside the job's fair share.
 * A rejected key (401/403) is paused for 10 minutes and the request is retried on another key;
 * a rate-limited key (429) is paused for 30 seconds.
 */
async function callKiraPooled(p: {
  systemPrompt: string;
  userPrompt: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<string> {
  return withKiraKeyLease(p.controller, getKiraConcurrency(), async (apiKey, keyName) => {
    try {
      return await callKiraStreamingOnce({ ...p, apiKeyOverride: apiKey || undefined });
    } catch (err) {
      if (keyName && err instanceof KiraFatalConfigError && err.authFailed) {
        parkKiraKey(keyName, 10 * 60_000, 'key rejected');
        if (hasHealthyKiraKey()) {
          throw new Error('Poop💩 (beta) key unavailable, retrying on another key.');
        }
      }
      const status = (err as { httpStatus?: number } | null)?.httpStatus;
      if (keyName && status === 429) {
        parkKiraKey(keyName, 30_000, 'rate limited');
      }
      throw err;
    }
  });
}

async function callNovaPooled(p: {
  systemPrompt: string;
  userPrompt: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<string> {
  return withNovaKeyLease(p.controller, getNovaConcurrency(), async (apiKey, keyName) => {
    try {
      return await callNovaStreamingOnce({ ...p, apiKeyOverride: apiKey || undefined });
    } catch (err) {
      if (keyName && err instanceof KiraFatalConfigError && err.authFailed) {
        parkNovaKey(keyName, 10 * 60_000, 'key rejected');
        if (hasHealthyNovaKey()) {
          throw new Error('Nova key unavailable, retrying on another key.');
        }
      }
      const status = (err as { httpStatus?: number } | null)?.httpStatus;
      if (keyName && status === 429) {
        parkNovaKey(keyName, 30_000, 'rate limited');
      }
      throw err;
    }
  });
}

function novaRuntime(): JsonEngineRuntime {
  return {
    callOnce: async (p) => callNovaPooled(p),
    concurrency: getNovaConcurrency(),
    batchParagraphs: 3,
    batchMaxChars: 2000,
    maxRetries: 4,
    buildSystemPrompt: (src, tgt, gloss) =>
      buildEngineSystemPrompt('nova', { sourceLanguage: src, targetLanguage: tgt, glossaryText: gloss }),
    glossarySystemPrompt: (tgt) =>
      fillPromptPlaceholders(getEngineConfig('nova').glossaryPrompt || getDefaultGlossaryPrompt('nova'), {
        targetLanguage: tgt,
        isPoopOrJson: true,
      }),
    label: 'Nova',
    engineId: 'nova',
  };
}

function kiraRuntime(): JsonEngineRuntime {
  return {
    callOnce: async (p) => callKiraPooled(p),
    concurrency: getKiraConcurrency(),
    batchParagraphs: 3,
    batchMaxChars: 2000,
    maxRetries: 4,
    buildSystemPrompt: (src, tgt, gloss) =>
      buildEngineSystemPrompt('poop', { sourceLanguage: src, targetLanguage: tgt, glossaryText: gloss }),
    glossarySystemPrompt: (tgt) =>
      fillPromptPlaceholders(getEngineConfig('poop').glossaryPrompt || getDefaultGlossaryPrompt('poop'), {
        targetLanguage: tgt,
        isPoopOrJson: true,
      }),
    label: 'Poop💩 (beta)',
    engineId: 'poop',
  };
}

function customRuntime(engine: CustomEngine): JsonEngineRuntime {
  const ownKey = isUserKeyEngineId(engine.id);
  return {
    callOnce: async (p) => {
      const res = await callCustomEngineOnce({
        engine,
        systemPrompt: p.systemPrompt,
        userPrompt: p.userPrompt,
        controller: p.controller,
        // A user's own API key: re-checked on every request (stops at once if they removed it).
        keyOverride: ownKey ? userKeyForRequest(engine.id) : undefined,
      });
      return res.content;
    },
    concurrency: engine.concurrency,
    batchParagraphs: engine.batchParagraphs,
    batchMaxChars: engine.batchMaxChars,
    maxRetries: engine.maxRetries,
    buildSystemPrompt: (src, tgt, gloss) =>
      buildEngineSystemPrompt(engine.id, {
        sourceLanguage: src,
        targetLanguage: tgt,
        glossaryText: gloss,
        customPromptOverride: engine.translationPrompt,
      }),
    glossarySystemPrompt: (tgt) =>
      fillPromptPlaceholders(engine.glossaryPrompt || getDefaultGlossaryPrompt(engine.id), {
        targetLanguage: tgt,
        isPoopOrJson: true,
      }),
    label: engine.publicName,
    engineId: engine.id as EngineTier,
  };
}

export function getJsonRuntime(tier: EngineTier): JsonEngineRuntime {
  if (tier === 'nova') {
    return novaRuntime();
  }
  if (tier === 'poop') {
    return kiraRuntime();
  }
  if (isCustomTier(tier)) {
    const custom = getCustomEngine(tier);
    if (!custom || custom.status === 'disabled') {
      throw new CustomEngineFatalError(
        `Translation engine "${custom?.publicName || tier}" is currently disabled or unavailable.`
      );
    }
    return customRuntime(custom);
  }
  throw new Error(`Tier ${tier} is not a JSON batch pipeline engine.`);
}

async function runJsonBatchTranslation(params: {
  jobId: string;
  row: TranslateJobRow;
  checkpoint: CheckpointFile;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  controller: { paused: boolean; cancelled: boolean };
  runtime: JsonEngineRuntime;
}): Promise<void> {
  const { jobId, row, checkpoint, sourceLanguage, targetLanguage, controller, runtime } = params;
  const buildCurrentSystemPrompt = () => {
    const gText = checkpoint.bookContext.brainVersion
      ? buildCoreGlossaryBlock(checkpoint.bookContext)
      : buildKiraGlossaryBlock(checkpoint.bookContext);
    return runtime.buildSystemPrompt(sourceLanguage, targetLanguage, gText);
  };
  let systemPrompt = buildCurrentSystemPrompt();

  type SegPointer = { chIdx: number; segIdx: number };
  const pending: SegPointer[] = [];

  for (let chIdx = 0; chIdx < checkpoint.chapters.length; chIdx += 1) {
    const ch = checkpoint.chapters[chIdx];
    for (let segIdx = 0; segIdx < ch.segments.length; segIdx += 1) {
      const seg = ch.segments[segIdx];
      if (seg.translatedHtml === null) {
        const cleanPlain = (seg.plainText || stripRubyFurigana(seg.sourceHtml).replace(/<[^>]+>/g, '')).trim();
        if (!cleanPlain || !/\p{L}/u.test(cleanPlain)) {
          seg.translatedHtml = seg.sourceHtml;
        } else {
          pending.push({ chIdx, segIdx });
        }
      }
    }
  }

  if (pending.length === 0) {
    return;
  }

  // Mark chapters with pending segments as translating
  for (const ch of checkpoint.chapters) {
    const rem = ch.segments.filter((s) => s.translatedHtml === null).length;
    ch.status = rem === 0 ? 'done' : 'translating';
  }
  const initRow = persistJobProgressToDb(jobId, checkpoint, {
    status: 'running',
    phase: 'translating',
    errorMessage: null,
    engineTier: runtime.engineId,
  });
  broadcastJobEvent(jobId, 'progress', serializeJobSummary(initRow, checkpoint));

  const configuredConcurrency = runtime.concurrency;
  const workerCount = Math.min(configuredConcurrency, Math.max(1, pending.length));
  const sliceSize = Math.ceil(pending.length / workerCount);

  let translatedInRun = 0;
  const failedSet = new Set<string>();
  const failedPtrMap = new Map<string, SegPointer>();
  let lastErrorReason = '';

  const segKey = (ptr: SegPointer) => `${ptr.chIdx}:${ptr.segIdx}`;

  let lastBroadcastAt = 0;
  const persistCheckpointProgress = (forceBroadcast = false) => {
    writeCheckpointAtomic(jobId, checkpoint);
    maybeSyncCheckpointToCloud(jobId, checkpoint, forceBroadcast);
    const updated = persistJobProgressToDb(jobId, checkpoint, {
      status: 'running',
      phase: 'translating',
      errorMessage: null,
      engineTier: runtime.engineId,
    });
    const now = Date.now();
    if (forceBroadcast || now - lastBroadcastAt >= 450) {
      lastBroadcastAt = now;
      broadcastJobEvent(jobId, 'progress', serializeJobSummary(updated, checkpoint));
    }
  };

  const makeItemForPtr = (ptr: SegPointer) => {
    const seg = checkpoint.chapters[ptr.chIdx].segments[ptr.segIdx];
    const sourceText = stripTagsPreservingBreaks(stripRubyFurigana(seg.plainText || seg.sourceHtml));
    return {
      ptr,
      seg,
      id: `${ptr.chIdx}_${seg.index}`,
      sourceText,
    };
  };

  const translateOneItemAlone = async (
    item: ReturnType<typeof makeItemForPtr>,
    continuity: { source: string; translated: string }[],
    extraDirective?: string
  ): Promise<boolean> => {
    if (controller.paused || controller.cancelled) {
      throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }
    try {
      const singleTranslations = await callKiraWithRetry({
        controller,
        maxRetries: runtime.maxRetries,
        execute: async () => {
          const basePrompt = buildKiraUserPrompt({
            targetLanguage,
            continuity,
            items: [{ id: item.id, text: item.sourceText }],
            bookContext: checkpoint.bookContext,
          });
          const userPrompt = extraDirective ? `${extraDirective}\n\n${basePrompt}` : basePrompt;
          const raw = await runtime.callOnce({
            systemPrompt,
            userPrompt,
            controller,
          });
          const check = validateAndParseKiraBatch(
            raw,
            [{ id: item.id, sourceText: item.sourceText }],
            targetLanguage,
            sourceLanguage
          );
          if (!check.ok) {
            throw new Error(`Validation failed: ${check.reason}`);
          }
          return check.translations;
        },
      });

      const trText = singleTranslations.get(item.id) || '';
      const sanitized = sanitizeTranslatedInlineHtml(trText);
      if (!sanitized) {
        throw new Error(`Empty sanitized output for id ${item.id}`);
      }
      item.seg.translatedHtml = sanitized;
      (item.seg as EpubSegment).failed = false;
      const k = segKey(item.ptr);
      failedSet.delete(k);
      failedPtrMap.delete(k);
      translatedInRun += 1;
      continuity.push({ source: item.sourceText, translated: trText });
      if (continuity.length > 3) continuity.shift();
      return true;
    } catch (singleErr) {
      if (
        singleErr instanceof KiraFatalConfigError ||
        singleErr instanceof CustomEngineFatalError ||
        (singleErr instanceof Error &&
          (singleErr.message === 'JOB_PAUSED' || singleErr.message === 'JOB_CANCELLED'))
      ) {
        throw singleErr;
      }
      const errMsg = singleErr instanceof Error ? singleErr.message : String(singleErr || 'Unknown error');
      lastErrorReason = errMsg
        .replace(/stealth-tinsel-alpha|subq(?:\.ai)?|kira/gi, 'engine')
        .slice(0, 180);
      console.warn(
        `[translate-json] Single paragraph ${item.id} failed after retries:`,
        lastErrorReason
      );
      (item.seg as EpubSegment).failed = true;
      item.seg.translatedHtml = null;
      const k = segKey(item.ptr);
      failedSet.add(k);
      failedPtrMap.set(k, item.ptr);
      return false;
    }
  };

  const runWorker = async (slice: SegPointer[]): Promise<void> => {
    if (slice.length === 0) return;

    // Seed continuity from up to 3 preceding paragraphs before slice[0]
    const continuity: { source: string; translated: string }[] = [];
    const first = slice[0];
    const firstCh = checkpoint.chapters[first.chIdx];
    for (let prevIdx = Math.max(0, first.segIdx - 3); prevIdx < first.segIdx; prevIdx += 1) {
      const prevSeg = firstCh.segments[prevIdx];
      const trPlain = prevSeg.translatedHtml ? prevSeg.translatedHtml.replace(/<[^>]+>/g, '').trim() : '';
      if (prevSeg.plainText.trim() && trPlain) {
        continuity.push({ source: prevSeg.plainText.trim(), translated: trPlain });
      }
    }

    let cursor = 0;
    while (cursor < slice.length) {
      if (controller.paused || controller.cancelled) {
        throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
      }

      const freshAccess = getDeviceActiveAccess(row.owner_device_hash, row.owner_user_id);
      if (!freshAccess.unlocked || !freshAccess.tier) {
        throw new Error('ACCESS_EXPIRED');
      }

      // Build batch of at most runtime.batchParagraphs contiguous paragraphs & ~batchMaxChars budget
      const batchPtrs: SegPointer[] = [];
      const currentChIdx = slice[cursor].chIdx;
      let batchChars = 0;
      while (
        cursor < slice.length &&
        batchPtrs.length < runtime.batchParagraphs &&
        slice[cursor].chIdx === currentChIdx
      ) {
        const cand = checkpoint.chapters[slice[cursor].chIdx].segments[slice[cursor].segIdx];
        const candLen = (cand.plainText || cand.sourceHtml || '').length;
        if (batchPtrs.length > 0 && (batchChars + candLen > runtime.batchMaxChars || candLen > 1200)) {
          break;
        }
        batchPtrs.push(slice[cursor]);
        batchChars += candLen;
        cursor += 1;
        if (candLen > 1200) break;
      }

      // Reset continuity when entering a brand new chapter boundary inside this slice
      if (batchPtrs[0].segIdx === 0 && continuity.length > 0 && batchPtrs[0] !== slice[0]) {
        continuity.length = 0;
      }

      const batchItems = batchPtrs.map(makeItemForPtr);

      if (batchItems.length === 1) {
        await translateOneItemAlone(batchItems[0], continuity);
      } else {
        const rescuedFromBatch = new Set<string>();
        try {
          const batchTranslations = await callKiraWithRetry({
            controller,
            maxRetries: runtime.maxRetries,
            execute: async () => {
              const userPrompt = buildKiraUserPrompt({
                targetLanguage,
                continuity,
                items: batchItems.map((it) => ({ id: it.id, text: it.sourceText })),
                bookContext: checkpoint.bookContext,
              });
              const raw = await runtime.callOnce({
                systemPrompt,
                userPrompt,
                controller,
              });
              const check = validateAndParseKiraBatch(
                raw,
                batchItems.map((it) => ({ id: it.id, sourceText: it.sourceText })),
                targetLanguage,
                sourceLanguage
              );
              // Partial-batch rescue: apply every valid paragraph immediately so we only retry failures!
              for (const item of batchItems) {
                const candidate = check.translations.get(item.id);
                if (candidate) {
                  const sanitized = sanitizeTranslatedInlineHtml(candidate);
                  if (sanitized) {
                    item.seg.translatedHtml = sanitized;
                    (item.seg as EpubSegment).failed = false;
                    if (!rescuedFromBatch.has(item.id)) {
                      rescuedFromBatch.add(item.id);
                      translatedInRun += 1;
                    }
                  }
                }
              }
              if (!check.ok) {
                throw new Error(`Validation failed: ${check.reason}`);
              }
              return check.translations;
            },
          });

          for (const item of batchItems) {
            if (rescuedFromBatch.has(item.id) && item.seg.translatedHtml) {
              continuity.push({ source: item.sourceText, translated: batchTranslations.get(item.id) || '' });
              if (continuity.length > 3) continuity.shift();
              continue;
            }
            const trText = batchTranslations.get(item.id) || '';
            const sanitized = sanitizeTranslatedInlineHtml(trText);
            if (!sanitized) {
              throw new Error(`Empty sanitized output in batch for id ${item.id}`);
            }
            item.seg.translatedHtml = sanitized;
            (item.seg as EpubSegment).failed = false;
            translatedInRun += 1;
            continuity.push({ source: item.sourceText, translated: trText });
            if (continuity.length > 3) continuity.shift();
          }
        } catch (batchErr) {
          if (
            batchErr instanceof KiraFatalConfigError ||
            batchErr instanceof CustomEngineFatalError ||
            (batchErr instanceof Error &&
              (batchErr.message === 'JOB_PAUSED' || batchErr.message === 'JOB_CANCELLED'))
          ) {
            throw batchErr;
          }
          const remainingItems = batchItems.filter((it) => !it.seg.translatedHtml);
          if (remainingItems.length > 0) {
            const bMsg = batchErr instanceof Error ? batchErr.message : String(batchErr || '');
            console.warn(
              `[translate-json] Batch fallback -> retrying ${remainingItems.length}/${batchItems.length} remaining paragraphs:`,
              bMsg.replace(/stealth-tinsel-alpha|subq(?:\.ai)?|kira/gi, 'engine').slice(0, 160)
            );
            for (const item of remainingItems) {
              await translateOneItemAlone(item, continuity);
            }
          }
        }
      }

      persistCheckpointProgress(false);
    }
  };

  // Partition work into 20% milestone bands so the Book Brain review agent runs at 20%, 40%, 60%,
  // and 80% (5 total agent runs including the initial 0% pass). Inside each 20% band all parallel
  // workers run at full concurrency, and the updated book bible governs the next band immediately.
  const allPtrs: SegPointer[] = [];
  for (let chIdx = 0; chIdx < checkpoint.chapters.length; chIdx += 1) {
    const ch = checkpoint.chapters[chIdx];
    for (let segIdx = 0; segIdx < ch.segments.length; segIdx += 1) {
      allPtrs.push({ chIdx, segIdx });
    }
  }
  const totalBookParagraphs = allPtrs.length;
  const flatIdxOf = (ptr: SegPointer) => {
    let idx = 0;
    for (let c = 0; c < ptr.chIdx; c += 1) idx += checkpoint.chapters[c].segments.length;
    return idx + ptr.segIdx;
  };
  const pendingWithFlat = pending.map((ptr) => ({ ptr, flatIdx: flatIdxOf(ptr) }));
  const boundaries = [...BOOK_BRAIN_REVIEW_MILESTONES, 100] as const;

  let prevCutoff = 0;
  let lastReviewedFlatIdx = 0;
  for (const pct of boundaries) {
    const cutoff =
      pct === 100 ? totalBookParagraphs : Math.max(prevCutoff, Math.ceil((totalBookParagraphs * pct) / 100));
    const bandPending = pendingWithFlat
      .filter((entry) => entry.flatIdx >= prevCutoff && entry.flatIdx < cutoff)
      .map((entry) => entry.ptr);

    if (bandPending.length > 0) {
      const bandWorkers = Math.min(configuredConcurrency, Math.max(1, bandPending.length));
      const bandSliceSize = Math.ceil(bandPending.length / bandWorkers);
      const bandSlices: SegPointer[][] = [];
      for (let w = 0; w < bandWorkers; w += 1) {
        const slice = bandPending.slice(w * bandSliceSize, (w + 1) * bandSliceSize);
        if (slice.length > 0) bandSlices.push(slice);
      }
      await Promise.all(bandSlices.map((slice) => runWorker(slice)));
    }

    // Trigger Book Brain accuracy review at 20%, 40%, 60%, 80% when this band has translated text
    // and this milestone hasn't already been reviewed (e.g. on resume).
    const isReviewMilestone = pct < 100;
    const alreadyDone = (checkpoint.completedReviewMilestones || []).includes(pct);
    if (isReviewMilestone && alreadyDone) {
      lastReviewedFlatIdx = Math.max(lastReviewedFlatIdx, cutoff);
    } else if (isReviewMilestone && !alreadyDone && cutoff > lastReviewedFlatIdx) {
      const hasTranslatedInBand = bandPending.length > 0 || (cutoff === totalBookParagraphs && pending.length > 0);
      const hasAnyTranslatedSoFar = allPtrs
        .slice(lastReviewedFlatIdx, cutoff)
        .some((p) => checkpoint.chapters[p.chIdx]?.segments[p.segIdx]?.translatedHtml !== null);
      if (hasTranslatedInBand || (hasAnyTranslatedSoFar && pendingWithFlat[0]?.flatIdx >= cutoff)) {
        // Wait only on the highest crossed already-translated milestone during mid-book resume
        const firstPendingFlat = pendingWithFlat[0]?.flatIdx ?? totalBookParagraphs;
        const nextBoundaryPct = boundaries.find((b) => b > pct) ?? 100;
        const nextCutoff =
          nextBoundaryPct === 100 ? totalBookParagraphs : Math.ceil((totalBookParagraphs * nextBoundaryPct) / 100);
        const shouldRunNow = bandPending.length > 0 || firstPendingFlat < nextCutoff;
        if (shouldRunNow) {
          await runBookBrainMilestoneReview({
            jobId,
            tier: runtime.engineId,
            title: row.title,
            author: row.author,
            sourceLanguage,
            targetLanguage,
            checkpoint,
            milestonePct: pct,
            rangeStartFlatIdx: lastReviewedFlatIdx,
            rangeEndFlatIdx: cutoff,
            allPtrs,
            controller,
            persistAndBroadcast: (phase, eventName) => {
              const updated = persistJobProgressToDb(jobId, checkpoint, {
                status: 'running',
                phase,
                errorMessage: null,
                engineTier: runtime.engineId,
              });
              broadcastJobEvent(jobId, eventName, serializeJobSummary(updated, checkpoint));
            },
          });
          lastReviewedFlatIdx = cutoff;
          systemPrompt = buildCurrentSystemPrompt();
        }
      }
    }

    prevCutoff = cutoff;
  }

  // Pass 2: Rescue sweep for any individual failed paragraphs with explicit corrective directive
  if (failedPtrMap.size > 0) {
    const rescueList = Array.from(failedPtrMap.values());
    console.log(`[translate-json] Running rescue sweep for ${rescueList.length} failed paragraphs...`);
    const rescueWorkers = Math.min(2, rescueList.length);
    let rCursor = 0;
    const runRescueWorker = async () => {
      while (rCursor < rescueList.length) {
        const ptr = rescueList[rCursor];
        rCursor += 1;
        if (controller.paused || controller.cancelled) {
          throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
        }
        const item = makeItemForPtr(ptr);
        const ch = checkpoint.chapters[ptr.chIdx];
        const prevSeg = ptr.segIdx > 0 ? ch.segments[ptr.segIdx - 1] : null;
        const prevContext: { source: string; translated: string }[] = [];
        if (prevSeg && prevSeg.translatedHtml) {
          prevContext.push({
            source: prevSeg.plainText || '',
            translated: prevSeg.translatedHtml.replace(/<[^>]+>/g, '').trim(),
          });
        }
        const directive =
          'CRITICAL: Return ONLY {"t":[{"id":"' +
          item.id +
          '","text":"..."}]}. DO NOT explain, summarize, or output preamble.';
        await translateOneItemAlone(item, prevContext, directive);
        persistCheckpointProgress(false);
      }
    };
    await Promise.all(Array.from({ length: rescueWorkers }, () => runRescueWorker()));
  }

  const remainingFailed = Array.from(failedPtrMap.values());
  const tooManyFailures =
    translatedInRun === 0 ||
    (pending.length <= 20 && remainingFailed.length > 0) ||
    remainingFailed.length > Math.max(2, Math.floor(pending.length * 0.05));

  if (tooManyFailures) {
    for (const ptr of remainingFailed) {
      const seg = checkpoint.chapters[ptr.chIdx]?.segments[ptr.segIdx];
      if (seg) {
        seg.translatedHtml = null;
        delete (seg as EpubSegment).failed;
      }
    }
    throw new Error(
      lastErrorReason
        ? `${runtime.label} could not translate ${remainingFailed.length}/${pending.length} paragraphs (${translatedInRun} succeeded): ${lastErrorReason}`
        : `${runtime.label} translation incomplete (${translatedInRun}/${pending.length} succeeded).`
    );
  }

  // Rare tiny residue (<5% on large books) after Pass 1 + Pass 2 keeps source text without corrupting counts
  for (const ptr of remainingFailed) {
    const seg = checkpoint.chapters[ptr.chIdx]?.segments[ptr.segIdx];
    if (seg && seg.translatedHtml === null) {
      (seg as EpubSegment).failed = true;
      seg.translatedHtml = seg.sourceHtml;
    }
  }

  for (const ch of checkpoint.chapters) {
    const remaining = ch.segments.filter((s) => s.translatedHtml === null).length;
    if (remaining === 0) ch.status = 'done';
  }
  persistCheckpointProgress(true);
}

export async function runKiraBookTranslation(params: {
  jobId: string;
  row: TranslateJobRow;
  checkpoint: CheckpointFile;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<void> {
  return runJsonBatchTranslation({
    ...params,
    runtime: kiraRuntime(),
  });
}

async function runWithAutoResume(jobId: string): Promise<void> {
  const existingCtrl = activeJobControllers.get(jobId);
  if (existingCtrl?.running) {
    // Resume pressed while the paused run is still winding down: wait for it (normally a few ms
    // because Pause aborts the in-flight requests), then start a fresh run.
    if (!(existingCtrl.paused || existingCtrl.cancelled) || !existingCtrl.done) return;
    await Promise.race([existingCtrl.done.catch(() => {}), new Promise((r) => setTimeout(r, 15_000))]);
    if (activeJobControllers.get(jobId)?.running) return;
  }

  void refreshEngineConfigFromCloud().catch(() => {});
  void refreshAdminSecretsFromCloud().catch(() => {});

  const controller: {
    paused: boolean;
    cancelled: boolean;
    running: boolean;
    checkpoint?: CheckpointFile;
    abort: AbortController;
    done?: Promise<void>;
  } = {
    paused: false,
    cancelled: false,
    running: true,
    abort: new AbortController(),
  };
  activeJobControllers.set(jobId, controller);
  // Cross-instance Pause/Stop: when the button was pressed on another server instance, that
  // instance writes a signal to Cloud SQL; check it every 3 s while this run is alive.
  const runStartedAt = Date.now();
  let stopPollBusy = false;
  const stopPoll = isCloudSqlConfigured()
    ? setInterval(() => {
        if (stopPollBusy || !controller.running || controller.paused || controller.cancelled) return;
        stopPollBusy = true;
        void readCloudJobStopSignal(jobId)
          .then((sig) => {
            if (sig && sig.at > runStartedAt && controller.running) {
              console.log(`[translate] job ${jobId}: ${sig.kind} signal from another instance`);
              stopActiveJob(jobId, sig.kind);
            }
          })
          .finally(() => {
            stopPollBusy = false;
          });
      }, 3000)
    : null;
  const done = runWithJobSignal(controller.abort.signal, () => runTranslationJob(jobId, controller)).finally(() => {
    if (stopPoll) clearInterval(stopPoll);
  });
  controller.done = done;
  return done;
}

async function runTranslationJob(
  jobId: string,
  controller: { paused: boolean; cancelled: boolean; running: boolean; checkpoint?: CheckpointFile }
): Promise<void> {
  try {
    const row = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as unknown as TranslateJobRow | undefined;
    if (!row || row.status === 'completed') return;

    const origPath = path.resolve(getJobDir(jobId), 'original.epub');
    let checkpoint = readCheckpoint(jobId);
    if (!checkpoint || !fs.existsSync(origPath)) {
      await hydrateTranslateJobFilesFromCloud(jobId, {
        includeOriginal: true,
        includeCheckpoint: true,
        includeCover: true,
      });
      checkpoint = readCheckpoint(jobId);
    }

    if (!checkpoint) {
      db.prepare("UPDATE translate_jobs SET status = 'failed', phase = 'error', error_message = ?, updated_at = ? WHERE id = ?")
        .run('Translation checkpoint file is missing.', new Date().toISOString(), jobId);
      await persistTranslateJobToCloud(jobId).catch(() => {});
      return;
    }

    controller.checkpoint = checkpoint;

    const totalExtractableSegments = checkpoint.chapters.reduce((sum, ch) => sum + ch.segments.length, 0);
    if (totalExtractableSegments === 0) {
      throw new Error('No readable text paragraphs were found in this EPUB file. The archive may be image-only, DRM-protected, or empty.');
    }

    // Every paragraph already has a result (e.g. the run only waited for the original EPUB from the
    // user's device): no AI call is needed, so go straight to packaging even if access has expired.
    const alreadyTranslated =
      checkpoint.contextReady && checkpoint.chapters.every((ch) => ch.segments.every((s) => s.translatedHtml !== null));

    const activeAccess = getDeviceActiveAccess(row.owner_device_hash, row.owner_user_id);
    if ((!activeAccess.unlocked || !activeAccess.tier) && !(alreadyTranslated && row.engine_tier)) {
      const updated = persistJobProgressToDb(jobId, checkpoint, {
        status: 'paused',
        phase: 'paused',
        errorMessage: 'Access time expired. Enter an access code or extend time to resume from your saved checkpoint.',
      });
      await persistTranslateJobToCloud(jobId).catch(() => {});
      broadcastJobEvent(jobId, 'paused', serializeJobSummary(updated, checkpoint));
      return;
    }

    const tier: EngineTier = (activeAccess.tier || row.engine_tier) as EngineTier;
    const targetLanguage = (SUPPORTED_LANGUAGES.includes(row.target_language as SupportedLanguage)
      ? row.target_language
      : 'German') as SupportedLanguage;
    const sourceLanguage =
      row.source_language && row.source_language !== 'auto' ? row.source_language : row.detected_language;
    const mode: TranslationMode = row.mode === 'only' ? 'only' : 'bilingual';

    // Pass 1: Book Context if not yet built
    if (!checkpoint.contextReady && !alreadyTranslated) {
      const ctxRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'running',
        phase: 'context',
        errorMessage: null,
        engineTier: tier,
      });
      broadcastJobEvent(jobId, 'progress', serializeJobSummary(ctxRow, checkpoint));

      const sampleExcerpt = checkpoint.chapters
        .slice(0, 2)
        .flatMap((c) => c.segments.slice(0, 16).map((s) => s.plainText))
        .join('\n')
        .slice(0, 5500);

      const brain = await generateBookBrainContext({
        tier,
        title: row.title,
        author: row.author,
        sourceLanguage,
        targetLanguage,
        chapters: checkpoint.chapters,
        controller,
      });
      checkpoint.bookContext =
        brain ||
        (await generateBookContextPass1({
          tier,
          title: row.title,
          author: row.author,
          sourceLanguage,
          targetLanguage,
          sampleExcerpt,
          controller,
        }));
      checkpoint.contextReady = true;
      writeCheckpointAtomic(jobId, checkpoint);
      maybeSyncCheckpointToCloud(jobId, checkpoint, true);

      const postCtxRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'running',
        phase: 'translating',
        errorMessage: null,
        engineTier: tier,
      });
      broadcastJobEvent(jobId, 'context', serializeJobSummary(postCtxRow, checkpoint));
    }

    // Pass 2: Strictly isolated JSON batch pipeline for 'poop' or custom engines
    if (alreadyTranslated) {
      // Nothing left to translate.
    } else if (isJsonPipelineTier(tier)) {
      const runtime = getJsonRuntime(tier);
      await runJsonBatchTranslation({
        jobId,
        row,
        checkpoint,
        sourceLanguage,
        targetLanguage,
        controller,
        runtime,
      });
    } else {
      // Pass 2: Sequential chapter-by-chapter & batch translation (existing engines unchanged)
      for (let chIdx = 0; chIdx < checkpoint.chapters.length; chIdx += 1) {
        const chapter = checkpoint.chapters[chIdx];
        const untranslatedCount = chapter.segments.filter((s) => s.translatedHtml === null).length;
        if (untranslatedCount === 0) {
          chapter.status = 'done';
          continue;
        }

        if (controller.paused || controller.cancelled) {
          throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
        }

        const freshAccess = getDeviceActiveAccess(row.owner_device_hash, row.owner_user_id);
        if (!freshAccess.unlocked || !freshAccess.tier) {
          throw new Error('ACCESS_EXPIRED');
        }
        if (isJsonPipelineTier(freshAccess.tier)) {
          const runtime = getJsonRuntime(freshAccess.tier);
          await runJsonBatchTranslation({
            jobId,
            row,
            checkpoint,
            sourceLanguage,
            targetLanguage,
            controller,
            runtime,
          });
          break;
        }

        chapter.status = 'translating';
        const startChRow = persistJobProgressToDb(jobId, checkpoint, {
          status: 'running',
          phase: 'translating',
          errorMessage: null,
          engineTier: freshAccess.tier,
        });
        broadcastJobEvent(jobId, 'progress', serializeJobSummary(startChRow, checkpoint));

        // Per-chapter dynamic glossary enrichment if beyond chapter 0
        if (chIdx > 0 && chapter.translatedCount === 0) {
          const chapterSample = chapter.segments.slice(0, 14).map((s) => s.plainText).join('\n');
          checkpoint.bookContext = await enrichGlossaryForChapter({
            tier: freshAccess.tier,
            targetLanguage,
            chapterTitle: chapter.title,
            chapterSample,
            existingContext: checkpoint.bookContext,
            controller,
          });
          writeCheckpointAtomic(jobId, checkpoint);
        }

        // Build batches of pending segments (~10 paragraphs or ~2800 chars max per request)
        let i = 0;
        while (i < chapter.segments.length) {
          if (chapter.segments[i].translatedHtml !== null) {
            i += 1;
            continue;
          }

          if (controller.paused || controller.cancelled) {
            throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
          }

          const stepAccess = getDeviceActiveAccess(row.owner_device_hash, row.owner_user_id);
          if (!stepAccess.unlocked || !stepAccess.tier) {
            throw new Error('ACCESS_EXPIRED');
          }
          if (isJsonPipelineTier(stepAccess.tier)) {
            break;
          }

          const batchStart = i;
          const batch: { localIdx: number; segIdx: number; sourceHtml: string }[] = [];
          const maxBatchItems = stepAccess.tier === 'spitze' ? 6 : 10;
          const maxBatchChars = stepAccess.tier === 'spitze' ? 1600 : 2800;
          let charBudget = 0;
          while (i < chapter.segments.length && batch.length < maxBatchItems && charBudget < maxBatchChars) {
            const seg = chapter.segments[i];
            if (seg.translatedHtml !== null) break;
            batch.push({
              localIdx: batch.length,
              segIdx: i,
              sourceHtml: seg.sourceHtml,
            });
            charBudget += seg.plainText.length;
            i += 1;
          }

          // 2 preceding continuity paragraphs for literary flow
          const continuitySegments: { source: string; translated: string | null }[] = [];
          for (let prevIdx = Math.max(0, batchStart - 2); prevIdx < batchStart; prevIdx += 1) {
            const prevSeg = chapter.segments[prevIdx];
            continuitySegments.push({
              source: prevSeg.plainText,
              translated: prevSeg.translatedHtml ? prevSeg.translatedHtml.replace(/<[^>]+>/g, '') : null,
            });
          }

          const BATCH_TIMEOUT_MS = 90_000;
          let batchTimer: ReturnType<typeof setTimeout> | undefined;
          const translatedMap = await Promise.race([
            translateBatchSegments({
              tier: stepAccess.tier,
              sourceLanguage,
              targetLanguage,
              bookContext: checkpoint.bookContext,
              chapterTitle: chapter.title,
              continuitySegments,
              batchSegments: batch.map((b) => ({ localIdx: b.localIdx, sourceHtml: b.sourceHtml })),
              controller,
            }),
            new Promise<never>((_, reject) => {
              batchTimer = setTimeout(() => {
                reject(
                  new Error(
                    'Translation batch timed out after 90s (engine rate-limited or unreachable). Your checkpoint is saved — tap Resume to continue from the same paragraph.'
                  )
                );
              }, BATCH_TIMEOUT_MS);
            }),
          ]).finally(() => {
            if (batchTimer) clearTimeout(batchTimer);
          });

          for (const item of batch) {
            const tr = translatedMap.get(item.localIdx);
            if (tr) {
              chapter.segments[item.segIdx].translatedHtml = tr;
            }
          }

          writeCheckpointAtomic(jobId, checkpoint);
          maybeSyncCheckpointToCloud(jobId, checkpoint, false);
          const batchRow = persistJobProgressToDb(jobId, checkpoint, {
            status: 'running',
            phase: 'translating',
            errorMessage: null,
          });
          broadcastJobEvent(jobId, 'progress', serializeJobSummary(batchRow, checkpoint));

          // Check 20% milestone reviews (20%, 40%, 60%, 80%) for sequential LLM engines
          if (stepAccess.tier !== 'lite_max') {
            const allPtrs: { chIdx: number; segIdx: number }[] = [];
            let doneCount = 0;
            for (let c = 0; c < checkpoint.chapters.length; c += 1) {
              const segs = checkpoint.chapters[c].segments;
              for (let s = 0; s < segs.length; s += 1) {
                allPtrs.push({ chIdx: c, segIdx: s });
                if (segs[s].translatedHtml !== null) doneCount += 1;
              }
            }
            const pctNow = allPtrs.length > 0 ? Math.floor((doneCount / allPtrs.length) * 100) : 0;
            const doneSet = new Set(checkpoint.completedReviewMilestones || []);
            const crossed = BOOK_BRAIN_REVIEW_MILESTONES.filter((m) => pctNow >= m && !doneSet.has(m));
            if (crossed.length > 0) {
              const milestonePct = crossed[crossed.length - 1];
              const prevMax = doneSet.size > 0 ? Math.max(...Array.from(doneSet)) : 0;
              const startFlat = Math.floor((allPtrs.length * prevMax) / 100);
              const endFlat = doneCount;
              const activeStepTier = stepAccess.tier;
              await runBookBrainMilestoneReview({
                jobId,
                tier: activeStepTier,
                title: row.title,
                author: row.author,
                sourceLanguage,
                targetLanguage,
                checkpoint,
                milestonePct,
                rangeStartFlatIdx: startFlat,
                rangeEndFlatIdx: endFlat,
                allPtrs,
                controller,
                persistAndBroadcast: (phase, eventName) => {
                  const updated = persistJobProgressToDb(jobId, checkpoint, {
                    status: 'running',
                    phase,
                    errorMessage: null,
                    engineTier: activeStepTier,
                  });
                  broadcastJobEvent(jobId, eventName, serializeJobSummary(updated, checkpoint));
                },
              });
            }
          }

          if (stepAccess.tier === 'spitze' && i < chapter.segments.length) {
            await sleepMs(250);
          }
        }

        if (chapter.segments.every((s) => s.translatedHtml !== null)) {
          chapter.status = 'done';
          writeCheckpointAtomic(jobId, checkpoint);
          maybeSyncCheckpointToCloud(jobId, checkpoint, true);
          const chDoneRow = persistJobProgressToDb(jobId, checkpoint, {
            status: 'running',
            phase: 'translating',
          });
          broadcastJobEvent(jobId, 'chapter_done', serializeJobSummary(chDoneRow, checkpoint));
        }
      }
    }

    // Packaging real EPUB archive
    const packagingRow = persistJobProgressToDb(jobId, checkpoint, {
      status: 'running',
      phase: 'packaging',
      errorMessage: null,
    });
    broadcastJobEvent(jobId, 'progress', serializeJobSummary(packagingRow, checkpoint));

    let origBuf: Buffer;
    if (checkpoint.deviceOriginal && !fs.existsSync(origPath)) {
      // Round 33: the original EPUB comes from the user's device through Backblaze B2.
      const fromDevice = await waitForDeviceOriginal(jobId, checkpoint, controller);
      if (!fromDevice) return; // paused while waiting; status already saved
      origBuf = fromDevice;
      const resumedRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'running',
        phase: 'packaging',
        errorMessage: null,
      });
      broadcastJobEvent(jobId, 'progress', serializeJobSummary(resumedRow, checkpoint));
    } else {
      if (!fs.existsSync(origPath)) {
        await hydrateTranslateJobFilesFromCloud(jobId, { includeOriginal: true });
      }
      origBuf = fs.readFileSync(origPath);
    }
    const outEpubBuf = await exportTranslatedEpub({
      originalBuffer: origBuf,
      opfPath: checkpoint.opfPath,
      targetLanguage,
      mode,
      chapters: checkpoint.chapters,
      translatedTitle: checkpoint.bookContext.translatedTitle,
    });

    const outPath = path.resolve(getJobDir(jobId), 'output.epub');
    const tmpOut = `${outPath}.tmp`;
    fs.writeFileSync(tmpOut, outEpubBuf);
    fs.renameSync(tmpOut, outPath);

    // Determine retention policy from user account tier (7 days Basic, 30 days Premium)
    const latestRow = db
      .prepare('SELECT owner_user_id, owner_device_hash, file_name, title FROM translate_jobs WHERE id = ?')
      .get(jobId) as
      | { owner_user_id?: string | null; owner_device_hash: string; file_name: string; title: string }
      | undefined;

    const ownerUserId = latestRow?.owner_user_id || row.owner_user_id || null;
    const policy = resolveUserRetentionPolicy(ownerUserId);
    const nowCloudIso = new Date().toISOString();
    const expiresAtIso = new Date(Date.now() + policy.retentionDays * 86400_000).toISOString();
    const cleanBase = (latestRow?.file_name || row.file_name)
      .replace(/\.epub$/i, '')
      .replace(/[^\w.-]+/g, '_');
    const cloudFilename = `${cleanBase}_${targetLanguage}_${mode}.epub`;

    if (isB2Configured()) {
      db.prepare(
        `UPDATE translate_jobs
         SET b2_cloud_status = 'uploading', retention_days = ?, account_tier_at_export = ?,
             b2_expires_at = ?, b2_error = NULL, updated_at = ?
         WHERE id = ?`
      ).run(policy.retentionDays, policy.accountTier, expiresAtIso, nowCloudIso, jobId);

      const uploadingRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'running',
        phase: 'uploading_cloud',
        errorMessage: null,
      });
      broadcastJobEvent(jobId, 'progress', serializeJobSummary(uploadingRow, checkpoint));

      try {
        const ownerScope = ownerUserId || row.owner_device_hash.slice(0, 16);
        const objectPath = `epubs/${ownerScope}/${jobId}/${cloudFilename}`;
        const uploaded = await uploadBufferToB2({
          fileName: objectPath,
          buffer: outEpubBuf,
          contentType: 'application/epub+zip',
        });

        db.prepare(
          `UPDATE translate_jobs
           SET b2_file_id = ?, b2_file_name = ?, b2_bucket_id = ?,
               b2_cloud_status = 'ready', b2_uploaded_at = ?, b2_expires_at = ?,
               retention_days = ?, account_tier_at_export = ?, b2_error = NULL, updated_at = ?
           WHERE id = ?`
        ).run(
          uploaded.fileId,
          uploaded.fileName,
          uploaded.bucketId,
          new Date().toISOString(),
          expiresAtIso,
          policy.retentionDays,
          policy.accountTier,
          new Date().toISOString(),
          jobId
        );
      } catch (b2Err) {
        const b2ErrMsg = b2Err instanceof Error ? b2Err.message : 'Cloud upload error';
        console.warn(`[translate-b2] Backblaze B2 upload warning for job ${jobId}:`, b2ErrMsg);
        db.prepare(
          `UPDATE translate_jobs
           SET b2_cloud_status = 'failed', b2_error = ?, retention_days = ?,
               account_tier_at_export = ?, b2_expires_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          'Cloud backup upload failed; direct download remains available.',
          policy.retentionDays,
          policy.accountTier,
          expiresAtIso,
          new Date().toISOString(),
          jobId
        );
      }
    } else {
      db.prepare(
        `UPDATE translate_jobs
         SET b2_cloud_status = 'not_configured', retention_days = ?, account_tier_at_export = ?,
             b2_expires_at = ?, b2_error = NULL, updated_at = ?
         WHERE id = ?`
      ).run(policy.retentionDays, policy.accountTier, expiresAtIso, nowCloudIso, jobId);
    }

    const doneRow = persistJobProgressToDb(jobId, checkpoint, {
      status: 'completed',
      phase: 'done',
      errorMessage: null,
    });
    noteUserKeyJobCompleted(doneRow.engine_tier);
    await persistTranslateJobToCloud(jobId).catch((syncErr) => {
      console.warn('[cloudsql-sync] persist completed job warning:', syncErr instanceof Error ? syncErr.message : syncErr);
    });
    // Device-flow books can be much bigger than 32 MB; their finished EPUB lives in B2, so the
    // Cloud SQL copy is skipped when B2 has it (or when it is too big for a base64 row).
    const doneB2Ready =
      (db.prepare('SELECT b2_cloud_status FROM translate_jobs WHERE id = ?').get(jobId) as { b2_cloud_status?: string } | undefined)
        ?.b2_cloud_status === 'ready';
    const skipCloudSqlOutput = Boolean(checkpoint.deviceOriginal) && (doneB2Ready || outEpubBuf.length > MAX_EPUB_BYTES);
    await persistTranslateJobFilesToCloud(jobId, {
      checkpointJson: JSON.stringify(checkpoint),
      outputEpub: skipCloudSqlOutput ? undefined : outEpubBuf,
    }).catch((syncErr) => {
      console.warn('[cloudsql-sync] persist completed epub warning:', syncErr instanceof Error ? syncErr.message : syncErr);
    });

    const serializedDone = serializeJobSummary(doneRow, checkpoint);
    broadcastJobEvent(jobId, 'completed', serializedDone);

    if (ownerUserId) {
      try {
        const dlPath =
          serializedDone.cloudBackup?.downloadUrl ||
          `/api/translate/jobs/${jobId}/download?dl=${encodeURIComponent(
            signCloudDownloadToken(jobId, Date.now() + policy.retentionDays * 86400_000)
          )}`;
        const bookName =
          (latestRow?.title || row.title || '').trim() ||
          (checkpoint.bookContext?.translatedTitle || '').trim() ||
          latestRow?.file_name ||
          row.file_name ||
          'Translated Book';
        const savedText = formatSavedBookLinkMessage({
          downloadPath: dlPath,
          bookTitle: bookName,
        });
        await saveMessageToUserSelfChat({
          userId: ownerUserId,
          text: savedText,
        });
      } catch (saveErr) {
        console.warn(
          `[translate-saved-msg] Auto-save warning for job ${jobId}:`,
          saveErr instanceof Error ? saveErr.message : saveErr
        );
      }

      void sendPushNotificationToUser(ownerUserId, {
        type: 'message',
        title: 'AI Translation Ready',
        body: `"${latestRow?.title || row.title}" (${targetLanguage}) is ready to download in your account.`,
        tag: `translate-${jobId}`,
        url: '/chats',
      }).catch(() => {});
    }
  } catch (err) {
    const checkpoint = readCheckpoint(jobId);
    const rawMsg = err instanceof Error ? err.message : 'Translation interrupted.';
    // Pause / Stop abort in-flight requests, so the error can be any abort/network error: the
    // user's choice decides the outcome.
    const msg = controller.cancelled ? 'JOB_CANCELLED' : controller.paused ? 'JOB_PAUSED' : rawMsg;

    if (msg === 'JOB_PAUSED' || msg === 'JOB_CANCELLED' || msg === 'ACCESS_EXPIRED') {
      const nextStatus = msg === 'JOB_CANCELLED' ? 'cancelled' : 'paused';
      const friendlyMsg =
        msg === 'ACCESS_EXPIRED'
          ? 'Access timer expired. Redeem a code or ask admin for + Time to resume cleanly from your saved progress.'
          : msg === 'JOB_CANCELLED'
            ? 'Translation stopped cleanly. Completed chapters are preserved.'
            : 'Paused cleanly at latest checkpoint.';

      if (checkpoint) {
        writeCheckpointAtomic(jobId, checkpoint);
        maybeSyncCheckpointToCloud(jobId, checkpoint, true);
        const updated = persistJobProgressToDb(jobId, checkpoint, {
          status: nextStatus,
          phase: nextStatus,
          errorMessage: msg === 'ACCESS_EXPIRED' ? friendlyMsg : null,
        });
        await persistTranslateJobToCloud(jobId).catch(() => {});
        broadcastJobEvent(jobId, nextStatus === 'cancelled' ? 'cancelled' : 'paused', {
          ...serializeJobSummary(updated, checkpoint),
          reason: friendlyMsg,
        });
      }
      return;
    }

    if (checkpoint) {
      for (const ch of checkpoint.chapters) {
        if (ch.status === 'translating') ch.status = 'pending';
      }
      writeCheckpointAtomic(jobId, checkpoint);
      maybeSyncCheckpointToCloud(jobId, checkpoint, true);
      const isCustomFatal = err instanceof CustomEngineFatalError;
      const isKeyErr = msg.includes('API credentials') || msg.includes('not configured');
      const errDisplay = isCustomFatal
        ? msg === OWN_KEY_DEVICE_WAIT_MESSAGE
          ? OWN_KEY_DEVICE_WAIT_MESSAGE
          : 'Engine temporarily unavailable — your progress is saved.'
        : isKeyErr
          ? msg
          : `Auto-paused after retries (${msg}). Your chapter progress is saved—press Resume anytime.`;
      const errRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'paused',
        phase: 'paused',
        errorMessage: errDisplay,
      });
      await persistTranslateJobToCloud(jobId).catch(() => {});
      broadcastJobEvent(jobId, 'paused', serializeJobSummary(errRow, checkpoint));
    }
  } finally {
    controller.running = false;
    releaseKiraJob(controller);
    releaseNovaJob(controller);
    if (activeJobControllers.get(jobId) === controller) activeJobControllers.delete(jobId);
    lastJobMetaCloudSyncAt.delete(jobId);
    lastCheckpointCloudSyncAt.delete(jobId);
  }
}

async function cleanupExpiredBackblazeFiles(): Promise<void> {
  try {
    const nowIso = new Date().toISOString();
    const expiredRows = db
      .prepare(
        `SELECT id, b2_file_id, b2_file_name
         FROM translate_jobs
         WHERE b2_expires_at IS NOT NULL
           AND b2_expires_at <= ?
           AND (b2_file_id IS NOT NULL OR b2_cloud_status = 'ready')`
      )
      .all(nowIso) as Array<{ id: string; b2_file_id: string | null; b2_file_name: string | null }>;

    for (const item of expiredRows) {
      if (item.b2_file_id && item.b2_file_name) {
        await deleteFileVersionFromB2(item.b2_file_id, item.b2_file_name).catch((err) => {
          console.warn(`[translate-b2] Cleanup warning for ${item.id}:`, err instanceof Error ? err.message : err);
        });
      }
      db.prepare(
        `UPDATE translate_jobs
         SET b2_file_id = NULL, b2_file_name = NULL, b2_bucket_id = NULL,
             b2_cloud_status = 'expired', updated_at = ?
         WHERE id = ?`
      ).run(new Date().toISOString(), item.id);
      persistTranslateJobToCloudBg(item.id);

      const outPath = path.resolve(getJobDir(item.id), 'output.epub');
      if (fs.existsSync(outPath)) {
        fs.rmSync(outPath, { force: true });
      }
      // Round 33: the original uploaded from the device expires together with the translation.
      await deleteDeviceOriginalFromB2(item.id).catch(() => {});
      writeDeviceOriginalMarker(item.id, null);
    }
  } catch (err) {
    console.warn('[translate-b2] Expiry sweep warning:', err instanceof Error ? err.message : err);
  }
}

// Own API key through the user's device: jobs paused while no device was online continue as soon
// as one of the user's P2P apps connects again.
const ownKeyResumeAt = new Map<string, number>();
onOwnKeyDeviceOnline((userId) => {
  const last = ownKeyResumeAt.get(userId) || 0;
  if (Date.now() - last < 10_000) return;
  ownKeyResumeAt.set(userId, Date.now());
  try {
    const rows = db
      .prepare(
        "SELECT id, owner_device_hash, owner_user_id, engine_tier FROM translate_jobs WHERE owner_user_id = ? AND status = 'paused' AND error_message = ?"
      )
      .all(userId, OWN_KEY_DEVICE_WAIT_MESSAGE) as Array<{
      id: string;
      owner_device_hash: string;
      owner_user_id: string | null;
      engine_tier: string | null;
    }>;
    for (const r of rows) {
      if (activeJobControllers.get(r.id)?.running) continue;
      const acc = getDeviceActiveAccess(r.owner_device_hash, r.owner_user_id);
      if (!acc.unlocked || !acc.tier || acc.tier !== r.engine_tier) continue; // key removed / changed
      db.prepare(
        "UPDATE translate_jobs SET status = 'running', phase = 'translating', error_message = NULL, updated_at = ? WHERE id = ?"
      ).run(new Date().toISOString(), r.id);
      void persistTranslateJobToCloud(r.id).catch(() => {});
      void runWithAutoResume(r.id);
    }
  } catch (err) {
    console.warn('[translate] Own-key resume warning:', err instanceof Error ? err.message : err);
  }
});

// Auto-resume interrupted 'running' jobs after Cloud SQL hydration completes, otherwise pause cleanly
export async function resumeInterruptedTranslateJobsOnBoot(): Promise<void> {
  try {
    const runningRows = db
      .prepare("SELECT id, owner_device_hash, owner_user_id, phase FROM translate_jobs WHERE status = 'running'")
      .all() as Array<{ id: string; owner_device_hash: string; owner_user_id: string | null; phase?: string }>;

    for (const r of runningRows) {
      const acc = getDeviceActiveAccess(r.owner_device_hash, r.owner_user_id);
      if (r.phase === 'waiting_original' && !(acc.unlocked && acc.tier)) {
        // Translation is finished; only the device upload is missing. Pause so the upload resumes it.
        db.prepare(
          "UPDATE translate_jobs SET status = 'paused', phase = 'waiting_original', error_message = ?, updated_at = ? WHERE id = ?"
        ).run(DEVICE_ORIGINAL_WAIT_MESSAGE, new Date().toISOString(), r.id);
        await persistTranslateJobToCloud(r.id).catch(() => {});
        continue;
      }
      if (acc.unlocked && acc.tier) {
        await hydrateTranslateJobFilesFromCloud(r.id, {
          includeOriginal: true,
          includeCheckpoint: true,
          includeCover: true,
        }).catch(() => false);
        setTimeout(() => {
          void runWithAutoResume(r.id);
        }, 1200).unref();
      } else {
        db.prepare(
          "UPDATE translate_jobs SET status = 'paused', phase = 'paused', updated_at = ? WHERE id = ?"
        ).run(new Date().toISOString(), r.id);
        await persistTranslateJobToCloud(r.id).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[translate] Boot resume warning:', err instanceof Error ? err.message : err);
  }
}

// Schedule periodic Backblaze B2 retention cleanup (7 days Basic / 30 days Premium)
setTimeout(() => {
  void cleanupExpiredBackblazeFiles();
}, 15_000).unref();
setInterval(() => {
  void cleanupExpiredBackblazeFiles();
}, 6 * 60 * 60 * 1000).unref();

// ============================================================================
// USER ROUTER (/api/translate/*)
// ============================================================================

// ============================================================================
// Round 33: the book stays on the user's device. Only the parsed text is sent to the server; the
// original EPUB is uploaded by the device to Backblaze B2 in parts while the translation runs and
// is downloaded once, at the end, to build the translated EPUB.
// ============================================================================

const DEVICE_ORIGINAL_WAIT_MESSAGE =
  'Waiting for the book upload from your device. Open p2p on the device where you added this book to finish.';
/** How long a finished translation waits (running) for the device upload before it pauses. */
const DEVICE_ORIGINAL_WAIT_MS = Math.max(60_000, Number(process.env.TRANSLATE_DEVICE_WAIT_MS) || 20 * 60 * 1000);

function isDeviceUploadEnabled(): boolean {
  return isB2Configured() && (process.env.TRANSLATE_DEVICE_UPLOAD || '').trim().toLowerCase() !== 'off';
}

/** Fixed B2 name per job: any server instance can find the upload without shared state. */
function deviceOriginalB2Name(jobId: string): string {
  return `epubs/_orig/${path.basename(jobId)}/original.epub`;
}

function signDeviceUpload(jobId: string, fileId: string): string {
  return crypto
    .createHmac('sha256', getDownloadSigningSecret())
    .update(`translate-orig:${jobId}:${fileId}`)
    .digest('base64url');
}

function verifyDeviceUploadSig(jobId: string, fileId: unknown, sig: unknown): fileId is string {
  if (typeof fileId !== 'string' || typeof sig !== 'string' || !fileId || fileId.length > 300 || !sig) return false;
  return timingSafeEqualStr(signDeviceUpload(jobId, fileId), sig);
}

interface DeviceOriginalRef {
  fileId: string;
  fileName: string;
}

function readDeviceOriginalMarker(jobId: string): DeviceOriginalRef | null {
  try {
    const p = path.resolve(getJobDir(jobId), 'original-b2.json');
    if (!fs.existsSync(p)) return null;
    const v = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<DeviceOriginalRef>;
    if (typeof v.fileId === 'string' && v.fileId && v.fileName === deviceOriginalB2Name(jobId)) {
      return { fileId: v.fileId, fileName: v.fileName };
    }
  } catch {
    // ignore
  }
  return null;
}

function writeDeviceOriginalMarker(jobId: string, ref: DeviceOriginalRef | null): void {
  const p = path.resolve(getJobDir(jobId), 'original-b2.json');
  try {
    if (!ref) {
      fs.rmSync(p, { force: true });
      return;
    }
    fs.mkdirSync(getJobDir(jobId), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(ref), 'utf8');
  } catch {
    // ignore (B2 lookup is the fallback)
  }
}

/** Where the device-uploaded original is, or null if the upload is not finished yet. */
async function findDeviceOriginal(
  jobId: string,
  checkpoint: CheckpointFile | null,
  allowRemote: boolean
): Promise<DeviceOriginalRef | null> {
  const marker = readDeviceOriginalMarker(jobId);
  if (marker) return marker;
  const info = checkpoint?.deviceOriginal;
  if (info?.b2FileId && info.b2FileName === deviceOriginalB2Name(jobId)) {
    return { fileId: info.b2FileId, fileName: info.b2FileName };
  }
  if (!allowRemote || !isB2Configured()) return null;
  try {
    const hit = await findB2FileByName(deviceOriginalB2Name(jobId));
    if (hit) {
      const ref = { fileId: hit.fileId, fileName: hit.fileName };
      writeDeviceOriginalMarker(jobId, ref);
      return ref;
    }
  } catch (err) {
    console.warn(`[translate-device] B2 lookup warning for ${jobId}:`, err instanceof Error ? err.message : err);
  }
  return null;
}

class DeviceOriginalMismatchError extends Error {}

/** Downloads the device-uploaded original from B2 and checks it is exactly the parsed book. */
async function loadDeviceOriginalBuffer(jobId: string, checkpoint: CheckpointFile): Promise<Buffer | null> {
  const info = checkpoint.deviceOriginal;
  if (!info) return null;
  const ref = await findDeviceOriginal(jobId, checkpoint, true);
  if (!ref) return null;
  const res = await downloadFileFromB2ById(ref.fileId);
  if (res.status === 404) {
    writeDeviceOriginalMarker(jobId, null);
    return null;
  }
  if (!res.ok) throw new Error(`Book download from cloud storage failed (${res.status}).`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (buf.length !== info.size || sha !== info.sha256) {
    // Not the book that was parsed on the device: remove it so the device can upload it again.
    writeDeviceOriginalMarker(jobId, null);
    await deleteFileVersionFromB2(ref.fileId, ref.fileName).catch(() => {});
    throw new DeviceOriginalMismatchError('The book uploaded from your device does not match. Please add the EPUB again.');
  }
  return buf;
}

/**
 * Original EPUB for (re)building the translated book: local file / Cloud SQL copy (classic
 * uploads) or B2 (device uploads). Null when not available (yet).
 */
async function loadOriginalEpubForExport(jobId: string, checkpoint: CheckpointFile | null): Promise<Buffer | null> {
  const origPath = path.resolve(getJobDir(jobId), 'original.epub');
  if (fs.existsSync(origPath)) return fs.readFileSync(origPath);
  if (checkpoint?.deviceOriginal) {
    try {
      return await loadDeviceOriginalBuffer(jobId, checkpoint);
    } catch (err) {
      console.warn(`[translate-device] original load warning for ${jobId}:`, err instanceof Error ? err.message : err);
      return null;
    }
  }
  if (isCloudSqlActive()) {
    await hydrateTranslateJobFilesFromCloud(jobId, { includeOriginal: true }).catch(() => false);
  }
  return fs.existsSync(origPath) ? fs.readFileSync(origPath) : null;
}

/**
 * Translation is done but the device has not finished uploading the original yet: wait (the job
 * stays "running" with phase waiting_original). After DEVICE_ORIGINAL_WAIT_MS it pauses with
 * DEVICE_ORIGINAL_WAIT_MESSAGE; the upload-finish route resumes it.
 */
async function waitForDeviceOriginal(
  jobId: string,
  checkpoint: CheckpointFile,
  controller: { paused: boolean; cancelled: boolean }
): Promise<Buffer | null> {
  const startedAt = Date.now();
  let lastRemoteAt = 0;
  let announced = false;
  let downloadFailures = 0;
  for (;;) {
    if (controller.paused || controller.cancelled) {
      throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }
    const allowRemote = Date.now() - lastRemoteAt >= 30_000;
    if (allowRemote) lastRemoteAt = Date.now();
    const ref = await findDeviceOriginal(jobId, checkpoint, allowRemote);
    if (ref) {
      try {
        const buf = await loadDeviceOriginalBuffer(jobId, checkpoint);
        if (buf) return buf;
      } catch (err) {
        if (err instanceof DeviceOriginalMismatchError) throw err;
        downloadFailures += 1;
        console.warn(`[translate-device] download attempt ${downloadFailures} for ${jobId}:`, err instanceof Error ? err.message : err);
        if (downloadFailures >= 5) throw err;
      }
    }
    if (!announced) {
      announced = true;
      const waitRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'running',
        phase: 'waiting_original',
        errorMessage: null,
      });
      void persistTranslateJobToCloud(jobId).catch(() => {});
      broadcastJobEvent(jobId, 'progress', serializeJobSummary(waitRow, checkpoint));
    }
    if (Date.now() - startedAt > DEVICE_ORIGINAL_WAIT_MS) {
      const pausedRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'paused',
        phase: 'waiting_original',
        errorMessage: DEVICE_ORIGINAL_WAIT_MESSAGE,
      });
      await persistTranslateJobToCloud(jobId).catch(() => {});
      broadcastJobEvent(jobId, 'paused', serializeJobSummary(pausedRow, checkpoint));
      return null;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/** The device finished its upload: continue a job that paused while waiting for it. */
async function resumeJobWaitingForDeviceOriginal(jobId: string): Promise<boolean> {
  const row = db
    .prepare('SELECT status, error_message FROM translate_jobs WHERE id = ?')
    .get(jobId) as { status?: string; error_message?: string | null } | undefined;
  if (!row || row.status !== 'paused' || row.error_message !== DEVICE_ORIGINAL_WAIT_MESSAGE) return false;
  if (activeJobControllers.get(jobId)?.running) return false;
  db.prepare(
    "UPDATE translate_jobs SET status = 'running', phase = 'packaging', error_message = NULL, updated_at = ? WHERE id = ? AND status = 'paused'"
  ).run(new Date().toISOString(), jobId);
  await persistTranslateJobToCloud(jobId).catch(() => {});
  void clearCloudJobStopSignal(jobId);
  void runWithAutoResume(jobId);
  return true;
}

function noteDeviceOriginalUploaded(jobId: string, ref: DeviceOriginalRef): void {
  writeDeviceOriginalMarker(jobId, ref);
  // A run on this instance keeps its checkpoint in memory and saves it with its progress.
  const ctrl = activeJobControllers.get(jobId) as { checkpoint?: CheckpointFile } | undefined;
  if (ctrl?.checkpoint?.deviceOriginal) {
    ctrl.checkpoint.deviceOriginal.b2FileId = ref.fileId;
    ctrl.checkpoint.deviceOriginal.b2FileName = ref.fileName;
    ctrl.checkpoint.deviceOriginal.uploadedAt = new Date().toISOString();
  }
  void resumeJobWaitingForDeviceOriginal(jobId).catch(() => {});
}

/** Removes the device-uploaded original (finished or unfinished) of a job from B2. Best effort. */
async function deleteDeviceOriginalFromB2(jobId: string): Promise<void> {
  if (!isB2Configured()) return;
  const name = deviceOriginalB2Name(jobId);
  try {
    const hit = readDeviceOriginalMarker(jobId) || (await findB2FileByName(name));
    if (hit) await deleteFileVersionFromB2(hit.fileId, name);
  } catch {
    // ignore
  }
  for (const f of await listB2UnfinishedLargeFiles(name)) {
    if (f.fileName === name) await cancelB2LargeFile(f.fileId);
  }
}

const uploadEpubMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_EPUB_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const nameLower = (file.originalname || '').toLowerCase();
    if (!nameLower.endsWith('.epub')) {
      cb(new Error(`Only .epub files are supported (max ${MAX_EPUB_MB} MB).`));
      return;
    }
    cb(null, true);
  },
});

/** New uploads whose small cloud copy (row + checkpoint) may still be in flight; see createJobFromEpubBuffer. */
const pendingNewJobCloudSync = new Map<string, Promise<void>>();
const NEW_JOB_CLOUD_WAIT_MS = 4_000;

async function createJobFromEpubBuffer(params: {
  ownerHash: string;
  ownerUserId: string | null;
  fileName: string;
  buffer: Buffer;
  isSample: boolean;
}) {
  const parsed = await parseEpubBuffer(params.buffer);
  return createJobRecord({
    ownerHash: params.ownerHash,
    ownerUserId: params.ownerUserId,
    fileName: params.fileName,
    fileSize: params.buffer.length,
    isSample: params.isSample,
    parsed,
    originalBuffer: params.buffer,
  });
}

/**
 * Shared by the classic upload (whole EPUB on the server) and the Round 33 device flow (only the
 * parsed text arrives; originalBuffer is null and the device uploads the EPUB to B2 later).
 */
async function createJobRecord(params: {
  ownerHash: string;
  ownerUserId: string | null;
  fileName: string;
  fileSize: number;
  isSample: boolean;
  parsed: {
    title: string;
    author: string;
    detectedLanguage: string;
    opfPath: string;
    coverZipPath: string | null;
    coverMime: string | null;
    coverData: Buffer | null;
    assetCounts: EpubAssetCounts;
    chapters: EpubChapter[];
  };
  originalBuffer: Buffer | null;
  deviceOriginal?: DeviceOriginalInfo;
}) {
  const parsed = params.parsed;
  const jobId = `tr_${crypto.randomBytes(10).toString('hex')}`;
  const jobDir = getJobDir(jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  // Disk-level per-device privacy marker
  fs.writeFileSync(path.resolve(jobDir, 'owner.txt'), params.ownerHash, 'utf8');
  if (params.originalBuffer) {
    fs.writeFileSync(path.resolve(jobDir, 'original.epub'), params.originalBuffer);
  }

  let coverHref: string | null = null;
  if (parsed.coverData && parsed.coverMime) {
    fs.writeFileSync(path.resolve(jobDir, 'cover.bin'), parsed.coverData);
    fs.writeFileSync(path.resolve(jobDir, 'cover.mime'), parsed.coverMime, 'utf8');
    coverHref = parsed.coverZipPath || 'cover';
  }

  const totalParagraphs = parsed.chapters.reduce((sum, ch) => sum + ch.segments.length, 0);
  const checkpoint: CheckpointFile = {
    opfPath: parsed.opfPath,
    chapters: parsed.chapters,
    bookContext: {
      translatedTitle: '',
      summary: '',
      characters: [],
      glossary: [],
      styleGuidelines: '',
    },
    contextReady: false,
    ...(params.deviceOriginal ? { deviceOriginal: params.deviceOriginal } : {}),
  };
  writeCheckpointAtomic(jobId, checkpoint);

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO translate_jobs (
      id, owner_device_hash, owner_user_id, file_name, file_size_bytes, is_sample,
      title, author, detected_language, source_language, target_language,
      mode, engine_tier, status, phase, total_chapters, completed_chapters,
      total_paragraphs, completed_paragraphs, asset_counts_json, cover_href,
      book_context_json, error_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    jobId,
    params.ownerHash,
    params.ownerUserId,
    params.fileName,
    params.fileSize,
    params.isSample ? 1 : 0,
    parsed.title,
    parsed.author,
    parsed.detectedLanguage,
    'auto',
    'German',
    null,
    null,
    'parsed',
    'ready',
    parsed.chapters.length,
    0,
    totalParagraphs,
    0,
    JSON.stringify(parsed.assetCounts),
    coverHref,
    JSON.stringify(checkpoint.bookContext),
    null,
    now,
    now
  );

  const row = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as unknown as TranslateJobRow;

  if (isCloudSqlActive()) {
    // Cloud copy of a new upload. Writing the whole EPUB as base64 into Cloud SQL took 35-115 s
    // on production for 12-30 MB books and the upload request (and the user's spinner) waited for
    // it. Now: step A (job row + checkpoint + cover, small) is awaited for at most a few seconds;
    // step B (the original EPUB, big) always runs in the background after step A. Step B never
    // touches checkpointJson, so it cannot overwrite newer progress written by a started job.
    const stepA = (async () => {
      await persistTranslateJobToCloud(jobId).catch((err) => {
        console.warn('[cloudsql-sync] persist new translate job warning:', err instanceof Error ? err.message : err);
      });
      await persistTranslateJobFilesToCloud(jobId, {
        checkpointJson: JSON.stringify(checkpoint),
        coverBin: parsed.coverData || undefined,
        coverMime: parsed.coverMime || undefined,
      }).catch((err) => {
        console.warn('[cloudsql-sync] persist new translate checkpoint warning:', err instanceof Error ? err.message : err);
      });
    })();
    const tracked = stepA.finally(() => {
      if (pendingNewJobCloudSync.get(jobId) === tracked) pendingNewJobCloudSync.delete(jobId);
    });
    pendingNewJobCloudSync.set(jobId, tracked);
    const originalEpub = params.originalBuffer;
    const t0 = Date.now();
    // Device-flow jobs have no original here (it goes to B2 from the device): no base64 copy.
    if (originalEpub) {
      void stepA
        .then(() => persistTranslateJobFilesToCloud(jobId, { originalEpub }))
        .then(() => {
          console.log(`[cloudsql-sync] original EPUB for ${jobId} saved in background (${Math.round((Date.now() - t0) / 1000)} s)`);
        })
        .catch((err) => {
          console.warn('[cloudsql-sync] persist new translate EPUB warning:', err instanceof Error ? err.message : err);
        });
    }
    await Promise.race([stepA, new Promise<void>((resolve) => setTimeout(resolve, NEW_JOB_CLOUD_WAIT_MS))]);
  }

  return serializeJobSummary(row, checkpoint);
}

export function createTranslateRouter(): express.Router {
  const router = express.Router();

  router.use((req, _res, next) => {
    capturePublicOriginFromRequest(req);
    next();
  });

  const enforceTranslateAiLimit = (
    req: Request,
    res: Response,
    next: express.NextFunction
  ): void => {
    const ip = extractClientIp(req);
    const fastUserId = getSessionUserIdFast(req);
    const devHash = !fastUserId ? getExistingDeviceHash(req) : null;
    const key = fastUserId ? `u:${fastUserId}` : devHash ? `d:${devHash}` : `ip:${ip}`;
    const isAnon = !fastUserId;
    const aiCheck = checkAiLimitByKey(key, { isAnonymous: isAnon });
    if (!aiCheck.ok) {
      if (isAnon && !devHash) strike(ip, 1);
      recordSecurityBlock('aiLimit', ip);
      sendRateLimit429(
        res,
        aiCheck.retryAfterSec,
        aiCheck.reason === 'daily'
          ? 'Daily translation limit reached. Please try again tomorrow.'
          : undefined
      );
      return;
    }
    next();
  };

  const enforceTranslateStartJobLimit = (
    req: Request,
    res: Response,
    next: express.NextFunction
  ): void => {
    const ip = extractClientIp(req);
    const fastUserId = getSessionUserIdFast(req);
    const devHash = !fastUserId ? getExistingDeviceHash(req) : null;
    const key = fastUserId ? `u:${fastUserId}` : devHash ? `d:${devHash}` : `ip:${ip}`;
    const isAnon = !fastUserId;
    const hit = checkTranslateStartLimit(key, isAnon);
    if (!hit.ok) {
      if (isAnon && !devHash) strike(ip, 1);
      recordSecurityBlock('aiLimit', ip);
      sendRateLimit429(res, hit.retryAfterSec);
      return;
    }
    next();
  };

  router.get('/session', async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);
    if (isCloudSqlActive()) {
      await syncTranslateDataFromCloud();
    }
    const access = getDeviceActiveAccess(deviceHash, userId);
    res.json(access);
  });

  // ---- Use your own API key (BYOK) -------------------------------------------------------
  router.get('/own-key', async (req, res) => {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      res.json({ key: null, signInRequired: true });
      return;
    }
    res.json({ key: await getUserApiKey(userId), signInRequired: false });
  });

  router.post('/own-key', rateLimit('translate_own_key', 20, 10 * 60 * 1000), async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Please sign in to use your own API key.' });
      return;
    }
    try {
      const body = (req.body || {}) as { apiUrl?: unknown; apiKey?: unknown };
      const result = await submitUserApiKey({
        userId,
        deviceHash,
        apiUrl: typeof body.apiUrl === 'string' ? body.apiUrl : '',
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : '',
      });
      if (result.error) {
        res.status(400).json({ error: `Could not load models for this key: ${result.error}`, key: result.key });
        return;
      }
      res.json({ key: result.key });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save this API key.' });
    }
  });

  router.post('/own-key/activate', async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Please sign in to use your own API key.' });
      return;
    }
    try {
      const model = typeof req.body?.model === 'string' ? req.body.model : '';
      const key = await activateUserApiKey(userId, model);
      broadcastDeviceAccessEvent(deviceHash, userId);
      res.json({ key, access: getDeviceActiveAccess(deviceHash, userId) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to activate this API key.' });
    }
  });

  router.delete('/own-key', async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Please sign in first.' });
      return;
    }
    await removeUserApiKey(userId);
    broadcastDeviceAccessEvent(deviceHash, userId);
    res.json({ ok: true, access: getDeviceActiveAccess(deviceHash, userId) });
  });

  router.post('/redeem', rateLimit('translate_redeem', 25, 10 * 60 * 1000), async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const ipHash = getClientIpHash(req);
    const currentUserId = await getAuthenticatedUserId(req);
    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    if (!rawCode || rawCode.length < 4 || rawCode.length > 64) {
      res.status(400).json({ error: 'Please enter a valid access code.' });
      return;
    }

    const row = db
      .prepare('SELECT * FROM translate_access_codes WHERE UPPER(code) = ?')
      .get(rawCode) as unknown as TranslateCodeRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Access code not found.' });
      return;
    }
    if (row.assigned_user_id && !row.redeemed_at && !(await refreshFreeDailyPromo()).enabled) {
      res.status(403).json({ error: 'Free daily keys are paused right now. Please check again later.' });
      return;
    }
    if (row.assigned_user_id) {
      if (!currentUserId || !timingSafeEqualStr(row.assigned_user_id, currentUserId)) {
        res.status(403).json({
          error: `This daily ${getTierPublicLabel(row.tier)} key belongs to another account. Ask Miko for your own key!`,
        });
        return;
      }
      // Enforce 24-hour rolling anti-laundering cooldown on free daily keys across accounts/device/IP
      const activeBlock = findActiveFreeCooldown({
        userId: currentUserId,
        deviceHash,
        ipHash,
        excludeCodeId: row.id,
      });
      if (activeBlock) {
        const remSecs = Math.max(0, Math.floor((Date.parse(activeBlock.cooldown_until) - Date.now()) / 1000));
        res.status(403).json({
          error: `A free ${getTierPublicLabel(row.tier)} pass was already used recently on this account, device, or network. Please wait ${formatCooldownRemaining(remSecs)} before activating another free key.`,
        });
        return;
      }
    }
    if (row.status === 'draft') {
      res.status(403).json({ error: 'This access code is currently in Draft status and not active yet.' });
      return;
    }
    if (row.status === 'revoked') {
      res.status(403).json({ error: 'This access code has been revoked by the administrator.' });
      return;
    }

    const nowMs = Date.now();
    if (row.redeemed_by_device_hash && !timingSafeEqualStr(row.redeemed_by_device_hash, deviceHash)) {
      res.status(403).json({ error: 'This single-use code has already been redeemed on another device.' });
      return;
    }

    if (row.redeemed_at && row.expires_at) {
      const expMs = Date.parse(row.expires_at);
      if (!Number.isFinite(expMs) || expMs <= nowMs) {
        res.status(403).json({ error: 'This access code has expired.' });
        return;
      }
      const nowIso = new Date(nowMs).toISOString();
      supersedeOtherActiveCodes(row.id, deviceHash, currentUserId, nowIso);
      const switchedFromOwnKey = await deactivateUserApiKey(currentUserId);
      db.prepare(
        `UPDATE translate_access_codes
         SET redeemed_by_user_id = COALESCE(redeemed_by_user_id, ?),
             redeemed_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(currentUserId, nowIso, nowIso, row.id);
      persistTranslateCodeToCloudBg(row.id);

      const access = getDeviceActiveAccess(deviceHash, currentUserId);
      broadcastDeviceAccessEvent(deviceHash, currentUserId);
      res.json({ ok: true, access, switchedFromOwnKey });
      return;
    }

    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(nowMs + row.duration_minutes * 60_000).toISOString();

    supersedeOtherActiveCodes(row.id, deviceHash, currentUserId, nowIso);
    const switchedFromOwnKey = await deactivateUserApiKey(currentUserId);

    db.prepare(
      `UPDATE translate_access_codes
       SET redeemed_by_device_hash = ?, redeemed_by_user_id = ?, redeemed_ip_hash = ?,
           redeemed_at = ?, expires_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(deviceHash, currentUserId, ipHash, nowIso, expiresAtIso, nowIso, row.id);
    persistTranslateCodeToCloudBg(row.id);

    if (row.assigned_user_id) {
      const cooldownUntilIso = new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
      const targetUserId = row.assigned_user_id;
      db.prepare(
        `UPDATE translate_poop_daily_claims
         SET redeemed_at = COALESCE(redeemed_at, ?),
             cooldown_until = ?,
             device_hash = COALESCE(device_hash, ?),
             ip_hash = COALESCE(ip_hash, ?)
         WHERE code_id = ?`
      ).run(nowIso, cooldownUntilIso, deviceHash, ipHash, row.id);

      const claimRow = db
        .prepare('SELECT id FROM translate_poop_daily_claims WHERE code_id = ? LIMIT 1')
        .get(row.id) as { id?: string } | undefined;
      if (claimRow?.id) {
        persistTranslateDailyClaimToCloudBg(claimRow.id);
      }

      recordFreeCooldownLedger({
        userId: targetUserId,
        deviceHash,
        ipHash,
        codeId: row.id,
        actionType: 'redeemed',
        cooldownUntilIso,
        createdAtIso: nowIso,
      });

      void rememberFactDirect({
        userId: targetUserId,
        kind: 'event',
        provenance: `free-redeem:${row.id}`,
        fact: `User activated and used their free ${getTierPublicLabel(row.tier)} translation pass at ${nowIso}. Their next free pass cooldown lasts 24 hours until ${cooldownUntilIso}.`,
      }).catch(() => {});
    }

    const access = getDeviceActiveAccess(deviceHash, currentUserId);
    broadcastDeviceAccessEvent(deviceHash, currentUserId);
    res.json({ ok: true, access, switchedFromOwnKey });
  });

  // Daily free "Nova" key status & issuance via Miko (Poop free daily pass is OFF; 24h rolling cooldown)
  router.get('/daily-poop-key', async (req, res) => {
    try {
      // Admin switch: when the free daily key is OFF, the "Ask Miko for Free Key" row disappears for everyone.
      const promo = await refreshFreeDailyPromo();
      if (!promo.enabled) {
        res.json({ promoEnabled: false, tier: promo.tier, tierLabel: getTierPublicLabel(promo.tier) });
        return;
      }
      const userId = await getAuthenticatedUserId(req);
      if (!userId) {
        res.status(401).json({ error: 'Sign in required to view your daily Nova key.' });
        return;
      }
      if (isCloudSqlActive()) {
        await syncTranslateDataFromCloud();
      }
      const ctx = extractTranslateClientContext(req);
      res.json(getDailyPoopKeyStatus(userId, ctx));
    } catch (err) {
      console.error('[translate-nova] GET /daily-poop-key error:', err);
      res.status(500).json({ error: 'Unable to load daily Nova key status.' });
    }
  });

  router.post(
    '/daily-poop-key',
    rateLimit('translate_daily_poop', 20, 10 * 60 * 1000),
    enforceTranslateAiLimit,
    async (req, res) => {
      try {
        const userId = await getAuthenticatedUserId(req);
        if (!userId) {
          res.status(401).json({
            error: 'Please sign in to ask Miko for your daily free Nova translation key.',
          });
          return;
        }

        const promo = await refreshFreeDailyPromo();
        if (!promo.enabled) {
          res.status(403).json({ error: 'Free daily keys are paused right now. Please check again later.', promoEnabled: false });
          return;
        }
        if (isCloudSqlActive()) {
          await syncTranslateDataFromCloud();
        }
        const ctx = extractTranslateClientContext(req, res);
        const result = claimOrGetDailyPoopKey(userId, ctx);
        try {
          const companionMod = await import('./companion.ts');
          await companionMod.deliverDailyPoopKeyMessageToUser(userId, result);
        } catch (err) {
          console.warn(
            '[translate-nova] Miko chat delivery warning:',
            err instanceof Error ? err.message : err
          );
        }
        res.json(result);
      } catch (err) {
        console.error('[translate-nova] POST /daily-poop-key error:', err);
        res.status(500).json({ error: 'Unable to issue daily Nova key right now.' });
      }
    }
  );

  // Device-scoped SSE stream for live access-code countdown sync (+Time updates)
  router.get('/access-events', async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let set = deviceSseSubscribers.get(deviceHash);
    if (!set) {
      set = new Set();
      deviceSseSubscribers.set(deviceHash, set);
    }
    set.add(res);

    sendSseEvent(res, 'timer', getDeviceActiveAccess(deviceHash, userId));

    const heartbeat = setInterval(() => {
      sendSseEvent(res, 'ping', { t: Date.now() });
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      set?.delete(res);
      if (set && set.size === 0) deviceSseSubscribers.delete(deviceHash);
    });
  });

  router.get('/jobs', async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);

    if (isCloudSqlActive()) {
      await syncTranslateDataFromCloud();
    }

    const rows = (
      userId
        ? db
            .prepare(
              `SELECT * FROM translate_jobs
               WHERE owner_user_id = ?
                  OR (owner_user_id IS NULL AND owner_device_hash = ?)
               ORDER BY updated_at DESC LIMIT 40`
            )
            .all(userId, deviceHash)
        : db
            .prepare(
              `SELECT * FROM translate_jobs
               WHERE owner_user_id IS NULL AND owner_device_hash = ?
               ORDER BY updated_at DESC LIMIT 30`
            )
            .all(deviceHash)
    ) as unknown as TranslateJobRow[];

    res.json({
      jobs: rows.map((r) => serializeJobSummary(r)),
    });
  });

  router.post('/upload', enforceTranslateAiLimit, async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const ownerUserId = await getAuthenticatedUserId(req);
    uploadEpubMiddleware.single('epub')(req, res, async (err: unknown) => {
      if (err) {
        const msg =
          err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
            ? `File exceeds the ${MAX_EPUB_MB} MB maximum EPUB limit.`
            : err instanceof Error
              ? err.message
              : 'EPUB upload failed.';
        res.status(400).json({ error: msg });
        return;
      }

      if (!req.file || !req.file.buffer) {
        res.status(400).json({ error: 'Please select a .epub file to upload.' });
        return;
      }

      try {
        const job = await createJobFromEpubBuffer({
          ownerHash: deviceHash,
          ownerUserId,
          fileName: path.basename(req.file.originalname || 'book.epub'),
          buffer: req.file.buffer,
          isSample: false,
        });
        res.status(201).json({ job });
      } catch (parseErr) {
        res.status(400).json({
          error: parseErr instanceof Error ? parseErr.message : 'Unable to parse EPUB archive.',
        });
      }
    });
  });

  router.post('/sample', enforceTranslateAiLimit, async (req, res) => {
    try {
      const deviceHash = getOrProvisionDeviceHash(req, res);
      const ownerUserId = await getAuthenticatedUserId(req);
      const buf = await buildSampleJapaneseNovelEpub();
      const job = await createJobFromEpubBuffer({
        ownerHash: deviceHash,
        ownerUserId,
        fileName: 'Starfall_Library_Sample.epub',
        buffer: buf,
        isSample: true,
      });
      res.status(201).json({ job });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to generate sample novel EPUB.',
      });
    }
  });

  // --------------------------------------------------------------------------
  // Round 33 device flow: the EPUB is parsed on the user's device; only its text comes here.
  // The original EPUB is uploaded later by the device to B2 (whole or in 8 MiB parts).
  // --------------------------------------------------------------------------
  router.get('/device-upload/config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      enabled: isDeviceUploadEnabled(),
      maxBytes: DEVICE_EPUB_MAX_BYTES,
      maxMb: DEVICE_EPUB_MAX_MB,
      partBytes: DEVICE_PART_BYTES,
      wholeMaxBytes: DEVICE_WHOLE_MAX_BYTES,
      payloadMaxBytes: DEVICE_PAYLOAD_MAX_BYTES,
    });
  });

  /** express.raw with a clean JSON answer for too-big / interrupted bodies (no "Unhandled server error"). */
  const rawBody = (limit: number): express.RequestHandler => {
    const parser = express.raw({ type: () => true, limit });
    return (req, res, next) => {
      parser(req, res, (err?: unknown) => {
        if (err) {
          const e = err as { type?: string; status?: number };
          if (!res.headersSent) {
            res
              .status(e.type === 'entity.too.large' ? 413 : 400)
              .json({ error: e.type === 'entity.too.large' ? 'Upload is too large.' : 'Upload was interrupted.' });
          }
          return;
        }
        next();
      });
    };
  };
  const rawPayloadBody = rawBody(DEVICE_PAYLOAD_MAX_BYTES);
  router.post('/upload-parsed', enforceTranslateAiLimit, rawPayloadBody, async (req, res) => {
    if (!isDeviceUploadEnabled()) {
      res.status(503).json({ error: 'Device upload is not available right now.', fallback: true });
      return;
    }
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const ownerUserId = await getAuthenticatedUserId(req);
    try {
      const raw = await decodeDevicePayload(req.body as Buffer, req.get('x-payload-encoding') || undefined);
      const book = validateDeviceBook(raw, DEVICE_EPUB_MAX_BYTES);
      const job = await createJobRecord({
        ownerHash: deviceHash,
        ownerUserId,
        fileName: book.fileName,
        fileSize: book.fileSize,
        isSample: false,
        parsed: book,
        originalBuffer: null,
        deviceOriginal: { size: book.fileSize, sha256: book.sha256 },
      });
      res.status(201).json({ job });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to read this book.';
      // fallback: the client may retry with the classic upload (whole file) when it is small enough.
      res.status(400).json({ error: msg, fallback: err instanceof DevicePayloadError });
    }
  });

  /** Owner + device-flow checks shared by the original-upload routes. */
  const getDeviceOriginalJob = async (
    req: Request,
    res: Response
  ): Promise<{ jobId: string; checkpoint: CheckpointFile; info: DeviceOriginalInfo } | null> => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return null;
    }
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    if (!checkpoint?.deviceOriginal) {
      res.status(409).json({ error: 'This book was not added from a device.', code: 'not_device' });
      return null;
    }
    if (!isB2Configured()) {
      res.status(503).json({ error: 'Cloud storage is not available right now. Try again later.' });
      return null;
    }
    return { jobId: owned.row.id, checkpoint, info: checkpoint.deviceOriginal };
  };

  router.get('/jobs/:jobId/original/status', async (req, res) => {
    const ctx = await getDeviceOriginalJob(req, res);
    if (!ctx) return;
    const ref = await findDeviceOriginal(ctx.jobId, ctx.checkpoint, true);
    if (ref) void resumeJobWaitingForDeviceOriginal(ctx.jobId).catch(() => {});
    res.json({ done: Boolean(ref), size: ctx.info.size });
  });

  router.post('/jobs/:jobId/original/begin', rateLimit('translate_orig_begin', 60, 10 * 60 * 1000), async (req, res) => {
    const ctx = await getDeviceOriginalJob(req, res);
    if (!ctx) return;
    try {
      const existing = await findDeviceOriginal(ctx.jobId, ctx.checkpoint, true);
      if (existing) {
        noteDeviceOriginalUploaded(ctx.jobId, existing);
        res.json({ done: true });
        return;
      }
      if (ctx.info.size <= DEVICE_WHOLE_MAX_BYTES) {
        res.json({ done: false, mode: 'whole' });
        return;
      }
      const started = await startB2LargeFile({
        fileName: deviceOriginalB2Name(ctx.jobId),
        contentType: 'application/epub+zip',
      });
      res.json({
        done: false,
        mode: 'parts',
        fileId: started.fileId,
        sig: signDeviceUpload(ctx.jobId, started.fileId),
        partBytes: DEVICE_PART_BYTES,
        totalParts: deviceUploadTotalParts(ctx.info.size),
      });
    } catch (err) {
      console.warn('[translate-device] begin warning:', err instanceof Error ? err.message : err);
      res.status(502).json({ error: 'Cloud storage is busy. The upload will retry.' });
    }
  });

  const rawWholeBody = rawBody(DEVICE_WHOLE_MAX_BYTES + 1024);
  router.put('/jobs/:jobId/original/whole', rateLimit('translate_orig_whole', 60, 10 * 60 * 1000), rawWholeBody, async (req, res) => {
    const ctx = await getDeviceOriginalJob(req, res);
    if (!ctx) return;
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length !== ctx.info.size || ctx.info.size > DEVICE_WHOLE_MAX_BYTES) {
      res.status(400).json({ error: 'Upload size does not match the book.', code: 'restart' });
      return;
    }
    const sha = crypto.createHash('sha256').update(body).digest('hex');
    if (sha !== ctx.info.sha256) {
      res.status(400).json({ error: 'This is not the same book file.', code: 'mismatch' });
      return;
    }
    try {
      const existing = await findDeviceOriginal(ctx.jobId, ctx.checkpoint, true);
      const ref =
        existing ||
        (await uploadBufferToB2({
          fileName: deviceOriginalB2Name(ctx.jobId),
          buffer: body,
          contentType: 'application/epub+zip',
        }));
      noteDeviceOriginalUploaded(ctx.jobId, { fileId: ref.fileId, fileName: deviceOriginalB2Name(ctx.jobId) });
      res.json({ done: true });
    } catch (err) {
      console.warn('[translate-device] whole upload warning:', err instanceof Error ? err.message : err);
      res.status(502).json({ error: 'Cloud storage is busy. The upload will retry.' });
    }
  });

  const rawPartBody = rawBody(DEVICE_PART_BYTES + 1024);
  router.put('/jobs/:jobId/original/part', rateLimit('translate_orig_part', 400, 10 * 60 * 1000), rawPartBody, async (req, res) => {
    const ctx = await getDeviceOriginalJob(req, res);
    if (!ctx) return;
    const fileId = req.get('x-b2-file-id');
    if (!verifyDeviceUploadSig(ctx.jobId, fileId, req.get('x-upload-sig'))) {
      res.status(400).json({ error: 'Upload session expired.', code: 'restart' });
      return;
    }
    const partNumber = Number(req.query.n);
    const expectedLen = Number.isInteger(partNumber) ? deviceUploadPartLength(ctx.info.size, partNumber) : -1;
    const body = req.body as Buffer;
    if (expectedLen <= 0 || !Buffer.isBuffer(body) || body.length !== expectedLen) {
      res.status(400).json({ error: 'Invalid upload part.', code: 'restart' });
      return;
    }
    try {
      const part = await uploadB2LargeFilePart({ fileId, partNumber, buffer: body });
      res.json({ ok: true, partNumber, sha1: part.contentSha1 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      console.warn('[translate-device] part upload warning:', msg);
      // B2 no longer knows this large file (cancelled / already finished): start over.
      if (/\(400\)|\(404\)|bad_request|not_found|no such file/i.test(msg)) {
        res.status(400).json({ error: 'Upload session expired.', code: 'restart' });
        return;
      }
      res.status(502).json({ error: 'Cloud storage is busy. The upload will retry.' });
    }
  });

  router.post('/jobs/:jobId/original/finish', rateLimit('translate_orig_finish', 60, 10 * 60 * 1000), async (req, res) => {
    const ctx = await getDeviceOriginalJob(req, res);
    if (!ctx) return;
    const body = (req.body || {}) as { fileId?: unknown; sig?: unknown; sha1s?: unknown };
    try {
      const existing = await findDeviceOriginal(ctx.jobId, ctx.checkpoint, true);
      if (existing) {
        noteDeviceOriginalUploaded(ctx.jobId, existing);
        res.json({ done: true });
        return;
      }
      if (!verifyDeviceUploadSig(ctx.jobId, body.fileId, body.sig)) {
        res.status(400).json({ error: 'Upload session expired.', code: 'restart' });
        return;
      }
      const total = deviceUploadTotalParts(ctx.info.size);
      const sha1s = Array.isArray(body.sha1s) ? body.sha1s : [];
      if (sha1s.length !== total || !sha1s.every((h) => typeof h === 'string' && /^[0-9a-f]{40}$/.test(h))) {
        res.status(400).json({ error: 'Upload is incomplete.', code: 'restart' });
        return;
      }
      const fileId = body.fileId as string;
      const finished = await finishB2LargeFile({ fileId, partSha1Array: sha1s as string[] });
      const expectedName = deviceOriginalB2Name(ctx.jobId);
      if ((finished.fileName && finished.fileName !== expectedName) || (finished.sizeBytes && finished.sizeBytes !== ctx.info.size)) {
        await deleteFileVersionFromB2(finished.fileId, finished.fileName || expectedName).catch(() => {});
        res.status(400).json({ error: 'Upload does not match the book.', code: 'restart' });
        return;
      }
      noteDeviceOriginalUploaded(ctx.jobId, { fileId: finished.fileId, fileName: expectedName });
      res.json({ done: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      console.warn('[translate-device] finish warning:', msg);
      if (/\(400\)|\(404\)|bad_request|not_found/i.test(msg)) {
        res.status(400).json({ error: 'Upload session expired.', code: 'restart' });
        return;
      }
      res.status(502).json({ error: 'Cloud storage is busy. The upload will retry.' });
    }
  });

  /** Client hint: the device's upload is done; continue a job that paused while waiting. */
  router.post('/jobs/:jobId/original/resume', async (req, res) => {
    const ctx = await getDeviceOriginalJob(req, res);
    if (!ctx) return;
    const ref = await findDeviceOriginal(ctx.jobId, ctx.checkpoint, true);
    const resumed = ref ? await resumeJobWaitingForDeviceOriginal(ctx.jobId) : false;
    res.json({ done: Boolean(ref), resumed });
  });

  // Strict 404 isolation for ALL single-job routes below
  router.get('/jobs/:jobId', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    res.json({ job: serializeJobSummary(owned.row, checkpoint) });
  });

  router.get('/jobs/:jobId/cover', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Cover not found.' });
      return;
    }
    const jobDir = getJobDir(owned.row.id);
    const binPath = path.resolve(jobDir, 'cover.bin');
    const mimePath = path.resolve(jobDir, 'cover.mime');
    if (!fs.existsSync(binPath)) {
      await hydrateTranslateJobFilesFromCloud(owned.row.id, {
        includeCheckpoint: false,
        includeCover: true,
      });
    }
    if (!fs.existsSync(binPath)) {
      res.status(404).json({ error: 'Cover not found.' });
      return;
    }
    const mime = fs.existsSync(mimePath) ? fs.readFileSync(mimePath, 'utf8').trim() : 'image/jpeg';
    res.setHeader('Content-Type', mime || 'image/jpeg');
    // Covers are only shown as <img>; an SVG cover opened directly must never run scripts.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(binPath);
  });

  router.get('/jobs/:jobId/chapters/:chapterIndex', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const activeCtrl = activeJobControllers.get(owned.row.id);
    const checkpoint = activeCtrl?.checkpoint || (await readCheckpointWithCloudHydration(owned.row.id));
    const idx = Number.parseInt(req.params.chapterIndex, 10);
    if (!checkpoint || !Number.isFinite(idx) || idx < 0 || idx >= checkpoint.chapters.length) {
      res.status(404).json({ error: 'Chapter not found.' });
      return;
    }
    const chapter = checkpoint.chapters[idx];
    res.json({
      index: chapter.index,
      title: chapter.title,
      chapterStatus: chapter.status,
      targetLanguage: owned.row.target_language,
      segments: chapter.segments.map((s) => ({
        id: s.id,
        index: s.index,
        tagName: s.tagName,
        originalText: s.plainText,
        originalHtml: s.sourceHtml,
        translatedHtml: s.translatedHtml,
      })),
    });
  });

  router.patch('/jobs/:jobId/chapters/:chapterIndex/segments/:segmentId', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }

    const activeCtrl = activeJobControllers.get(owned.row.id);
    const checkpoint = activeCtrl?.checkpoint || (await readCheckpointWithCloudHydration(owned.row.id));
    const idx = Number.parseInt(req.params.chapterIndex, 10);
    if (!checkpoint || !Number.isFinite(idx) || idx < 0 || idx >= checkpoint.chapters.length) {
      res.status(404).json({ error: 'Chapter not found.' });
      return;
    }

    const chapter = checkpoint.chapters[idx];
    const segId = String(req.params.segmentId || '').trim();
    const seg = chapter.segments.find((s) => s.id === segId);
    if (!seg) {
      res.status(404).json({ error: 'Paragraph not found.' });
      return;
    }

    const isBookDone = owned.row.status === 'completed';
    const isChapterDone = chapter.status === 'done';
    if (!isBookDone && !isChapterDone && seg.translatedHtml === null) {
      res.status(409).json({ error: 'Wait until this line or chapter finishes translating before editing.' });
      return;
    }

    const body = (req.body || {}) as { translatedText?: unknown };
    if (typeof body.translatedText !== 'string') {
      res.status(400).json({ error: 'Edited translation text is required.' });
      return;
    }

    const rawTrimmed = body.translatedText.replace(/\r\n?/g, '\n').trim();
    if (!rawTrimmed) {
      res.status(400).json({ error: 'Translated text cannot be empty.' });
      return;
    }

    const escapedLines = rawTrimmed
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .split('\n')
      .map((line) => line.trimEnd())
      .join('<br/>');
    const formattedHtml = sanitizeTranslatedInlineHtml(escapedLines);
    if (!formattedHtml) {
      res.status(400).json({ error: 'Translated text cannot be empty.' });
      return;
    }

    seg.translatedHtml = formattedHtml;
    delete (seg as EpubSegment).failed;

    writeCheckpointAtomic(owned.row.id, checkpoint);
    const nowIso = new Date().toISOString();

    if (isBookDone) {
      const updatedRow = persistJobProgressToDb(owned.row.id, checkpoint, {
        status: 'completed',
        phase: 'done',
      });
      persistTranslateJobToCloudBg(owned.row.id);

      const jobDir = getJobDir(owned.row.id);
      const outPath = path.resolve(jobDir, 'output.epub');

      // Classic uploads: local file / Cloud SQL copy. Device uploads (Round 33): from B2.
      const editOrigBuf = await loadOriginalEpubForExport(owned.row.id, checkpoint);

      if (editOrigBuf) {
        try {
          const origBuf = editOrigBuf;
          const targetLanguage = (SUPPORTED_LANGUAGES.includes(updatedRow.target_language as SupportedLanguage)
            ? updatedRow.target_language
            : 'German') as SupportedLanguage;
          const mode: TranslationMode = updatedRow.mode === 'only' ? 'only' : 'bilingual';
          const outEpubBuf = await exportTranslatedEpub({
            originalBuffer: origBuf,
            opfPath: checkpoint.opfPath,
            targetLanguage,
            mode,
            chapters: checkpoint.chapters,
            translatedTitle: checkpoint.bookContext.translatedTitle,
          });
          const tmpOut = `${outPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
          fs.writeFileSync(tmpOut, outEpubBuf);
          fs.renameSync(tmpOut, outPath);

          persistTranslateJobFilesToCloudBg(owned.row.id, {
            checkpointJson: JSON.stringify(checkpoint),
            outputEpub:
              checkpoint.deviceOriginal && (updatedRow.b2_cloud_status === 'ready' || outEpubBuf.length > MAX_EPUB_BYTES)
                ? undefined
                : outEpubBuf,
          });

          if (isB2Configured() && updatedRow.b2_cloud_status === 'ready') {
            const oldFileId = updatedRow.b2_file_id;
            const oldFileName = updatedRow.b2_file_name;
            const ownerScope = updatedRow.owner_user_id || updatedRow.owner_device_hash.slice(0, 16);
            const cleanBase = updatedRow.file_name.replace(/\.epub$/i, '').replace(/[^\w.-]+/g, '_');
            const objectPath = `epubs/${ownerScope}/${owned.row.id}/${cleanBase}_${targetLanguage}_${mode}.epub`;
            void uploadBufferToB2({
              fileName: objectPath,
              buffer: outEpubBuf,
              contentType: 'application/epub+zip',
            })
              .then((uploaded) => {
                db.prepare(
                  `UPDATE translate_jobs SET b2_file_id = ?, b2_file_name = ?, b2_bucket_id = ?, updated_at = ? WHERE id = ?`
                ).run(uploaded.fileId, uploaded.fileName, uploaded.bucketId, new Date().toISOString(), owned.row.id);
                persistTranslateJobToCloudBg(owned.row.id);
                if (oldFileId && oldFileName && oldFileId !== uploaded.fileId) {
                  void deleteFileVersionFromB2(oldFileId, oldFileName).catch(() => {});
                }
              })
              .catch(() => {});
          }
        } catch (rebuildErr) {
          console.warn(
            `[translate-edit] EPUB rebuild warning for ${owned.row.id}:`,
            rebuildErr instanceof Error ? rebuildErr.message : rebuildErr
          );
          if (fs.existsSync(outPath)) {
            fs.rmSync(outPath, { force: true });
          }
          persistTranslateJobFilesToCloudBg(owned.row.id, {
            checkpointJson: JSON.stringify(checkpoint),
          });
        }
      } else {
        if (fs.existsSync(outPath)) {
          fs.rmSync(outPath, { force: true });
        }
        persistTranslateJobFilesToCloudBg(owned.row.id, {
          checkpointJson: JSON.stringify(checkpoint),
        });
      }
    } else {
      maybeSyncCheckpointToCloud(owned.row.id, checkpoint, true);
      db.prepare('UPDATE translate_jobs SET updated_at = ? WHERE id = ?').run(nowIso, owned.row.id);
      if (!activeCtrl?.running) {
        persistJobProgressToDb(owned.row.id, checkpoint, {});
      }
    }

    res.json({
      ok: true,
      segment: {
        id: seg.id,
        index: seg.index,
        tagName: seg.tagName,
        originalText: seg.plainText,
        originalHtml: seg.sourceHtml,
        translatedHtml: seg.translatedHtml,
      },
    });
  });

  router.patch('/jobs/:jobId/settings', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    if (owned.row.status === 'running') {
      res.status(409).json({ error: 'Pause translation before changing language or mode settings.' });
      return;
    }

    const body = (req.body || {}) as {
      sourceLanguage?: unknown;
      targetLanguage?: unknown;
      mode?: unknown;
    };

    const nextSource =
      typeof body.sourceLanguage === 'string' &&
      (body.sourceLanguage === 'auto' || SUPPORTED_LANGUAGES.includes(body.sourceLanguage as SupportedLanguage))
        ? body.sourceLanguage
        : owned.row.source_language;

    const nextTarget =
      typeof body.targetLanguage === 'string' &&
      SUPPORTED_LANGUAGES.includes(body.targetLanguage as SupportedLanguage)
        ? body.targetLanguage
        : owned.row.target_language;

    const nextMode =
      body.mode === 'bilingual' || body.mode === 'only'
        ? body.mode
        : owned.row.mode;

    const nextOwnerUserId = owned.row.owner_user_id || owned.userId || null;
    db.prepare(
      'UPDATE translate_jobs SET owner_user_id = ?, source_language = ?, target_language = ?, mode = ?, updated_at = ? WHERE id = ?'
    ).run(nextOwnerUserId, nextSource, nextTarget, nextMode, new Date().toISOString(), owned.row.id);

    await persistTranslateJobToCloud(owned.row.id).catch(() => {});

    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    res.json({ job: serializeJobSummary(updated, checkpoint) });
  });

  router.post('/jobs/:jobId/start', enforceTranslateStartJobLimit, enforceTranslateAiLimit, async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const pendingCloud = pendingNewJobCloudSync.get(owned.row.id);
    if (pendingCloud) {
      await Promise.race([pendingCloud, new Promise<void>((resolve) => setTimeout(resolve, 15_000))]);
    }

    const nextOwnerUserId = owned.row.owner_user_id || owned.userId || null;
    const access = getDeviceActiveAccess(owned.ownerHash, nextOwnerUserId);
    if (!access.unlocked || !access.tier) {
      res.status(403).json({
        error: 'Access locked. Please redeem an active time-limited access code first.',
      });
      return;
    }

    const body = (req.body || {}) as {
      mode?: unknown;
      targetLanguage?: unknown;
      sourceLanguage?: unknown;
    };

    const selectedMode =
      body.mode === 'bilingual' || body.mode === 'only' ? body.mode : owned.row.mode;
    if (!selectedMode) {
      res.status(400).json({
        error: 'Please select either Bilingual Translation or Only Translation mode before starting.',
      });
      return;
    }

    const targetLang =
      typeof body.targetLanguage === 'string' &&
      SUPPORTED_LANGUAGES.includes(body.targetLanguage as SupportedLanguage)
        ? body.targetLanguage
        : owned.row.target_language || 'German';

    const sourceLang =
      typeof body.sourceLanguage === 'string' &&
      (body.sourceLanguage === 'auto' || SUPPORTED_LANGUAGES.includes(body.sourceLanguage as SupportedLanguage))
        ? body.sourceLanguage
        : owned.row.source_language || 'auto';

    if (owned.row.status === 'completed') {
      const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
      res.json({ job: serializeJobSummary(owned.row, checkpoint) });
      return;
    }

    await hydrateTranslateJobFilesFromCloud(owned.row.id, {
      includeOriginal: true,
      includeCheckpoint: true,
      includeCover: true,
    });

    db.prepare(
      `UPDATE translate_jobs
       SET owner_user_id = ?, mode = ?, target_language = ?, source_language = ?, engine_tier = ?,
           status = 'running', phase = 'translating', error_message = NULL, updated_at = ?
       WHERE id = ?`
    ).run(nextOwnerUserId, selectedMode, targetLang, sourceLang, access.tier, new Date().toISOString(), owned.row.id);

    await persistTranslateJobToCloud(owned.row.id).catch(() => {});
    void clearCloudJobStopSignal(owned.row.id);

    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    void runWithAutoResume(owned.row.id);

    res.json({ job: serializeJobSummary(updated, checkpoint) });
  });

  router.post('/jobs/:jobId/pause', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const hadRun = stopActiveJob(owned.row.id, 'pause');
    if (!hadRun && owned.row.status === 'running') {
      // The run may be on another server instance: tell it through Cloud SQL.
      await setCloudJobStopSignal(owned.row.id, 'pause').catch(() => {});
    }
    if (hadRun || owned.row.status === 'running') {
      // Shown as paused right away; the run saves its checkpoint in the background.
      db.prepare(
        "UPDATE translate_jobs SET status = 'paused', phase = 'paused', updated_at = ? WHERE id = ? AND status = 'running'"
      ).run(new Date().toISOString(), owned.row.id);
      persistTranslateJobToCloudBg(owned.row.id);
    }
    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    const summary = serializeJobSummary(updated, checkpoint);
    if (summary.status === 'paused') broadcastJobEvent(owned.row.id, 'paused', summary);
    res.json({ job: summary });
  });

  router.post('/jobs/:jobId/cancel', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const hadRun = stopActiveJob(owned.row.id, 'cancel');
    if (!hadRun && owned.row.status === 'running') {
      await setCloudJobStopSignal(owned.row.id, 'cancel').catch(() => {});
    }
    // Stop also works on a paused job (before, Stop on a paused job did nothing).
    if (hadRun || owned.row.status === 'running' || owned.row.status === 'paused') {
      db.prepare(
        "UPDATE translate_jobs SET status = 'cancelled', phase = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('running', 'paused')"
      ).run(new Date().toISOString(), owned.row.id);
      persistTranslateJobToCloudBg(owned.row.id);
    }
    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    const summary = serializeJobSummary(updated, checkpoint);
    broadcastJobEvent(owned.row.id, 'cancelled', summary);
    res.json({ job: summary });
  });

  router.delete('/jobs/:jobId', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    stopActiveJob(owned.row.id, 'cancel');

    if (owned.row.b2_file_id && owned.row.b2_file_name) {
      await deleteFileVersionFromB2(owned.row.b2_file_id, owned.row.b2_file_name).catch(() => {});
    }
    // Round 33: the original uploaded from the device (finished or half-uploaded). Read the marker
    // before the job folder is removed; the B2 calls run in the background.
    {
      const delJobId = owned.row.id;
      const marker = readDeviceOriginalMarker(delJobId);
      void (async () => {
        if (marker) await deleteFileVersionFromB2(marker.fileId, marker.fileName).catch(() => {});
        await deleteDeviceOriginalFromB2(delJobId);
      })().catch(() => {});
    }

    db.prepare('DELETE FROM translate_jobs WHERE id = ?').run(owned.row.id);
    await removeTranslateJobFromCloud(owned.row.id);
    const dir = getJobDir(owned.row.id);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    res.json({ ok: true });
  });

  router.get('/jobs/:jobId/events', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const jobId = owned.row.id;
    let set = jobSseSubscribers.get(jobId);
    if (!set) {
      set = new Set();
      jobSseSubscribers.set(jobId, set);
    }
    set.add(res);

    const checkpoint = await readCheckpointWithCloudHydration(jobId);
    sendSseEvent(res, 'snapshot', serializeJobSummary(owned.row, checkpoint));

    const heartbeat = setInterval(() => {
      sendSseEvent(res, 'ping', { t: Date.now() });
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      set?.delete(res);
      if (set && set.size === 0) jobSseSubscribers.delete(jobId);
    });
  });

  router.get('/jobs/:jobId/download', async (req, res) => {
    const jobId = req.params.jobId;
    const dlParam = typeof req.query.dl === 'string' ? req.query.dl : undefined;
    const owned = await verifyJobOwnershipAsync(req, jobId);

    let row: TranslateJobRow | undefined = owned?.row;
    if (!row && dlParam && /^[a-zA-Z0-9_-]{8,64}$/.test(jobId) && verifyCloudDownloadToken(jobId, dlParam)) {
      row = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as TranslateJobRow | undefined;
      if (!row && isCloudSqlActive()) {
        await syncTranslateDataFromCloud(true);
        row = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as TranslateJobRow | undefined;
      }
    }

    if (!row) {
      res.status(404).json({ error: 'Translated EPUB not found.' });
      return;
    }

    if (row.b2_expires_at && Date.parse(row.b2_expires_at) <= Date.now()) {
      void cleanupExpiredBackblazeFiles();
      res.status(410).json({ error: 'This cloud translation link has expired after its retention period.' });
      return;
    }

    const targetLanguage = (SUPPORTED_LANGUAGES.includes(row.target_language as SupportedLanguage)
      ? row.target_language
      : 'German') as SupportedLanguage;
    const mode: TranslationMode = row.mode === 'only' ? 'only' : 'bilingual';
    const baseName = row.file_name.replace(/\.epub$/i, '').replace(/[^\w.-]+/g, '_');
    const outName = `${baseName}_${targetLanguage}_${mode}.epub`;

    const jobDir = getJobDir(row.id);
    const outPath = path.resolve(jobDir, 'output.epub');

    // 1. Prefer cached local output if present
    if (fs.existsSync(outPath)) {
      const stat = fs.statSync(outPath);
      res.setHeader('Content-Type', 'application/epub+zip');
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      streamFileWithoutLargeLength(res, outPath, { size: stat.size, includeFileSizeHeader: true });
      return;
    }

    // 2. Restore the translated EPUB from Cloud SQL persistent storage. Only the finished EPUB is
    //    fetched first — pulling the original book + the big checkpoint too made "Download" and
    //    "Open in P2P Books" very slow after a server restart. Those come only if the EPUB is missing.
    if (isCloudSqlActive()) {
      await hydrateTranslateJobFilesFromCloud(row.id, {
        includeOutput: true,
        includeCheckpoint: false,
        includeOriginal: false,
      });
      if (!fs.existsSync(outPath)) {
        await hydrateTranslateJobFilesFromCloud(row.id, {
          includeOutput: true,
          includeCheckpoint: true,
          includeOriginal: true,
        });
      }
      if (fs.existsSync(outPath)) {
        const stat = fs.statSync(outPath);
        res.setHeader('Content-Type', 'application/epub+zip');
        res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
        streamFileWithoutLargeLength(res, outPath, { size: stat.size, includeFileSizeHeader: true });
        return;
      }
    }

    // 3. Fetch directly from Backblaze B2 private storage if configured
    if (row.b2_file_id && isB2Configured()) {
      try {
        const b2Res = await downloadFileFromB2ById(row.b2_file_id);
        if (b2Res.ok) {
          const arrayBuf = await b2Res.arrayBuffer();
          const buf = Buffer.from(arrayBuf);
          res.setHeader('Content-Type', 'application/epub+zip');
          res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
          sendBufferWithoutLargeLength(res, buf);
          return;
        }
      } catch (b2Err) {
        console.warn('[translate-b2] Download fallback warning:', b2Err instanceof Error ? b2Err.message : b2Err);
      }
    }

    // 4. Fallback: re-assemble from original.epub + checkpoint.json if present
    const checkpoint = await readCheckpointWithCloudHydration(row.id);
    const fallbackOrig = checkpoint ? await loadOriginalEpubForExport(row.id, checkpoint) : null;
    if (!checkpoint || !fallbackOrig) {
      res.status(404).json({ error: 'Translated EPUB file is no longer available.' });
      return;
    }

    try {
      const origBuf = fallbackOrig;
      const epubBuffer = await exportTranslatedEpub({
        originalBuffer: origBuf,
        opfPath: checkpoint.opfPath,
        targetLanguage,
        mode,
        chapters: checkpoint.chapters,
        translatedTitle: checkpoint.bookContext.translatedTitle,
      });
      fs.mkdirSync(jobDir, { recursive: true });
      fs.writeFileSync(outPath, epubBuffer);
      if (!checkpoint.deviceOriginal || epubBuffer.length <= MAX_EPUB_BYTES) {
        persistTranslateJobFilesToCloudBg(row.id, { outputEpub: epubBuffer });
      }

      res.setHeader('Content-Type', 'application/epub+zip');
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      sendBufferWithoutLargeLength(res, epubBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to assemble translated EPUB.',
      });
    }
  });

  return router;
}

// ============================================================================
// ADMIN ROUTER (/api/khuljasimsim/translate/*)
// ============================================================================

function generateHumanReadableCode(prefix = 'ITR'): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = (len: number) =>
    Array.from({ length: len }, () => alphabet[crypto.randomInt(0, alphabet.length)]).join('');
  return `${prefix}-${pick(4)}-${pick(4)}`;
}

const FREE_POOP_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export function formatCooldownRemaining(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  return `${Math.max(1, mins)}m`;
}

export interface DailyPoopKeyStatus {
  claimDay: string;
  claimedToday: boolean;
  claimedNow: boolean;
  alreadyClaimed: boolean;
  alreadyUsed: boolean;
  blockedByDeviceOrIp: boolean;
  code: string | null;
  codeId: string | null;
  tier: string;
  tierLabel: string;
  durationMinutes: number;
  isPremium: boolean;
  /** Admin switch "Free daily key": false = promotion paused, no free keys are handed out. */
  promoEnabled: boolean;
  redeemed: boolean;
  redeemedAt: string | null;
  expiresAt: string | null;
  isExpired: boolean;
  remainingSeconds: number;
  cooldownUntil: string | null;
  cooldownRemainingSeconds: number;
  nextResetAt: string;
}

interface DailyPoopClaimRow {
  id: string;
  user_id: string;
  claim_day: string;
  code_id: string;
  code: string;
  duration_minutes: number;
  is_premium_at_claim: number;
  device_hash?: string | null;
  ip_hash?: string | null;
  redeemed_at?: string | null;
  cooldown_until?: string | null;
  created_at: string;
}

interface FreeCooldownLedgerRow {
  id: string;
  user_id: string;
  device_hash: string | null;
  ip_hash: string | null;
  code_id: string;
  action_type: 'claimed' | 'redeemed';
  cooldown_until: string;
  created_at: string;
}

function recordFreeCooldownLedger(params: {
  userId: string;
  deviceHash?: string | null;
  ipHash?: string | null;
  codeId: string;
  actionType: 'claimed' | 'redeemed';
  cooldownUntilIso: string;
  createdAtIso?: string;
}): void {
  const id = crypto.randomUUID();
  const createdAt = params.createdAtIso || new Date().toISOString();
  db.prepare(
    `INSERT INTO translate_free_cooldowns (
      id, user_id, device_hash, ip_hash, code_id, action_type, cooldown_until, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.userId,
    params.deviceHash || null,
    params.ipHash || null,
    params.codeId,
    params.actionType,
    params.cooldownUntilIso,
    createdAt
  );
  persistTranslateCooldownToCloudBg(id);
}

function getProfileAntiLaunderHashes(userId: string): {
  signupDeviceHash: string | null;
  signupIpHash: string | null;
} {
  try {
    const row = db
      .prepare('SELECT signup_device_hash, signup_ip_hash FROM profiles WHERE id = ?')
      .get(userId) as
      | { signup_device_hash?: string | null; signup_ip_hash?: string | null }
      | undefined;
    return {
      signupDeviceHash: row?.signup_device_hash || null,
      signupIpHash: row?.signup_ip_hash || null,
    };
  } catch {
    return { signupDeviceHash: null, signupIpHash: null };
  }
}

function findActiveFreeCooldown(params: {
  userId: string;
  deviceHash?: string | null;
  ipHash?: string | null;
  excludeCodeId?: string | null;
}): FreeCooldownLedgerRow | undefined {
  const nowIso = new Date().toISOString();
  const profileHashes = getProfileAntiLaunderHashes(params.userId);
  const deviceCandidates = Array.from(
    new Set([params.deviceHash, profileHashes.signupDeviceHash].filter((v): v is string => Boolean(v)))
  );
  const ipCandidates = Array.from(
    new Set([params.ipHash, profileHashes.signupIpHash].filter((v): v is string => Boolean(v)))
  );

  const clauses: string[] = ['user_id = ?'];
  const values: (string | number)[] = [params.userId];

  for (const d of deviceCandidates) {
    clauses.push('device_hash = ?');
    values.push(d);
  }
  for (const ip of ipCandidates) {
    clauses.push('ip_hash = ?');
    values.push(ip);
  }

  const excludeSql = params.excludeCodeId ? ' AND code_id <> ?' : '';
  if (params.excludeCodeId) {
    values.push(params.excludeCodeId);
  }
  values.push(nowIso);

  // Ordered by 'redeemed' first (strongest lock) and latest cooldown_until
  const sql = `SELECT * FROM translate_free_cooldowns
               WHERE (${clauses.join(' OR ')}) ${excludeSql} AND cooldown_until > ?
               ORDER BY CASE WHEN action_type = 'redeemed' THEN 0 ELSE 1 END, cooldown_until DESC
               LIMIT 1`;
  // Wait: put nowIso before excludeCodeId? No! Parameter order must match SQL placeholders:
  // clauses first, then excludeCodeId (if any), then nowIso. Matches `values` order above!
  const hit = db.prepare(sql).get(...values) as unknown as FreeCooldownLedgerRow | undefined;
  if (hit) return hit;

  // Backward-compatible fallback against older daily claims created before translate_free_cooldowns existed
  const cutoffIso = new Date(Date.now() - FREE_POOP_COOLDOWN_MS).toISOString();
  const oldClaim = db
    .prepare(
      `SELECT * FROM translate_poop_daily_claims
       WHERE user_id = ? AND (cooldown_until > ? OR created_at > ?)
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(params.userId, nowIso, cutoffIso) as unknown as DailyPoopClaimRow | undefined;

  if (!oldClaim || (params.excludeCodeId && oldClaim.code_id === params.excludeCodeId)) {
    return undefined;
  }

  const codeRow = db
    .prepare('SELECT redeemed_at FROM translate_access_codes WHERE id = ?')
    .get(oldClaim.code_id) as { redeemed_at?: string | null } | undefined;
  const baseTs = Date.parse(oldClaim.redeemed_at || codeRow?.redeemed_at || oldClaim.created_at) || Date.now();
  const derivedUntil = oldClaim.cooldown_until || new Date(baseTs + FREE_POOP_COOLDOWN_MS).toISOString();
  if (Date.parse(derivedUntil) <= Date.now()) {
    return undefined;
  }

  return {
    id: oldClaim.id,
    user_id: oldClaim.user_id,
    device_hash: oldClaim.device_hash || null,
    ip_hash: oldClaim.ip_hash || null,
    code_id: oldClaim.code_id,
    action_type: oldClaim.redeemed_at || codeRow?.redeemed_at ? 'redeemed' : 'claimed',
    cooldown_until: derivedUntil,
    created_at: oldClaim.created_at,
  };
}

function hydrateDailyPoopClaimStatus(
  userId: string,
  claim: DailyPoopClaimRow | undefined,
  flags: {
    claimedNow: boolean;
    alreadyClaimed: boolean;
    blockedByDeviceOrIp?: boolean;
    cooldownUntilOverride?: string | null;
  }
): DailyPoopKeyStatus {
  const nowMs = Date.now();
  const claimDay = new Date(nowMs).toISOString().slice(0, 10);
  const currentPremium = isUserEffectivePremium(userId);
  const blockedByDeviceOrIp = Boolean(flags.blockedByDeviceOrIp);
  const promo = getFreeDailyPromo();
  const promoMinutes = currentPremium ? promo.premiumMinutes : promo.basicMinutes;

  if (blockedByDeviceOrIp) {
    const cdUntil = flags.cooldownUntilOverride || new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
    const cdMs = Date.parse(cdUntil);
    const cdRem = Number.isFinite(cdMs) && cdMs > nowMs ? Math.max(0, Math.floor((cdMs - nowMs) / 1000)) : 0;
    return {
      claimDay,
      claimedToday: true,
      claimedNow: false,
      alreadyClaimed: true,
      alreadyUsed: true,
      blockedByDeviceOrIp: true,
      code: null,
      codeId: null,
      tier: promo.tier,
      tierLabel: getTierPublicLabel(promo.tier),
      durationMinutes: promoMinutes,
      isPremium: currentPremium,
      promoEnabled: promo.enabled,
      redeemed: true,
      redeemedAt: null,
      expiresAt: null,
      isExpired: true,
      remainingSeconds: 0,
      cooldownUntil: cdUntil,
      cooldownRemainingSeconds: cdRem,
      nextResetAt: cdUntil,
    };
  }

  if (!claim) {
    const nextResetAt = new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
    return {
      claimDay,
      claimedToday: false,
      claimedNow: false,
      alreadyClaimed: false,
      alreadyUsed: false,
      blockedByDeviceOrIp: false,
      code: null,
      codeId: null,
      tier: promo.tier,
      tierLabel: getTierPublicLabel(promo.tier),
      durationMinutes: promoMinutes,
      isPremium: currentPremium,
      promoEnabled: promo.enabled,
      redeemed: false,
      redeemedAt: null,
      expiresAt: null,
      isExpired: false,
      remainingSeconds: 0,
      cooldownUntil: null,
      cooldownRemainingSeconds: 0,
      nextResetAt,
    };
  }

  const codeRow = db
    .prepare('SELECT * FROM translate_access_codes WHERE id = ?')
    .get(claim.code_id) as unknown as TranslateCodeRow | undefined;

  const redeemed = Boolean(claim.redeemed_at || codeRow?.redeemed_at || codeRow?.redeemed_by_device_hash);
  const expMs = codeRow?.expires_at ? Date.parse(codeRow.expires_at) : null;
  const isExpired = Boolean(expMs && Number.isFinite(expMs) && expMs <= nowMs) || codeRow?.status === 'revoked';
  const remainingSeconds =
    expMs && Number.isFinite(expMs) && expMs > nowMs && codeRow?.status === 'live'
      ? Math.max(0, Math.floor((expMs - nowMs) / 1000))
      : 0;

  const baseCooldownMs = Date.parse(claim.redeemed_at || codeRow?.redeemed_at || claim.created_at) || nowMs;
  const cooldownUntil =
    flags.cooldownUntilOverride ||
    claim.cooldown_until ||
    new Date(baseCooldownMs + FREE_POOP_COOLDOWN_MS).toISOString();
  const cdMs = Date.parse(cooldownUntil);
  const cooldownRemainingSeconds =
    Number.isFinite(cdMs) && cdMs > nowMs ? Math.max(0, Math.floor((cdMs - nowMs) / 1000)) : 0;

  // NEVER expose/re-display the key once it has been redeemed/used or expired!
  const alreadyUsed = redeemed || isExpired;
  const visibleCode = !alreadyUsed ? codeRow?.code || claim.code : null;
  const claimTier: string = codeRow?.tier || promo.tier;

  return {
    claimDay: claim.claim_day,
    claimedToday: true,
    claimedNow: flags.claimedNow,
    alreadyClaimed: flags.alreadyClaimed,
    alreadyUsed,
    blockedByDeviceOrIp: false,
    code: visibleCode,
    codeId: claim.code_id,
    tier: claimTier,
    tierLabel: getTierPublicLabel(claimTier),
    durationMinutes: codeRow?.duration_minutes ?? claim.duration_minutes,
    isPremium: Boolean(claim.is_premium_at_claim) || currentPremium,
    promoEnabled: promo.enabled,
    redeemed,
    redeemedAt: claim.redeemed_at || codeRow?.redeemed_at || null,
    expiresAt: codeRow?.expires_at || null,
    isExpired,
    remainingSeconds,
    cooldownUntil,
    cooldownRemainingSeconds,
    nextResetAt: cooldownUntil,
  };
}

export function getDailyPoopKeyStatus(
  userId: string,
  clientCtx?: TranslateClientContext
): DailyPoopKeyStatus {
  const activeCooldown = findActiveFreeCooldown({
    userId,
    deviceHash: clientCtx?.deviceHash,
    ipHash: clientCtx?.ipHash,
  });

  if (activeCooldown && !timingSafeEqualStr(activeCooldown.user_id, userId)) {
    return hydrateDailyPoopClaimStatus(userId, undefined, {
      claimedNow: false,
      alreadyClaimed: true,
      blockedByDeviceOrIp: true,
      cooldownUntilOverride: activeCooldown.cooldown_until,
    });
  }

  if (activeCooldown) {
    const claim = db
      .prepare('SELECT * FROM translate_poop_daily_claims WHERE code_id = ? LIMIT 1')
      .get(activeCooldown.code_id) as unknown as DailyPoopClaimRow | undefined;
    if (claim) {
      return hydrateDailyPoopClaimStatus(userId, claim, {
        claimedNow: false,
        alreadyClaimed: true,
        cooldownUntilOverride: activeCooldown.cooldown_until,
      });
    }
  }

  return hydrateDailyPoopClaimStatus(userId, undefined, {
    claimedNow: false,
    alreadyClaimed: false,
  });
}

export function claimOrGetDailyPoopKey(
  userId: string,
  clientCtx?: TranslateClientContext
): DailyPoopKeyStatus {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const claimDay = nowIso.slice(0, 10);
  const cooldownUntilIso = new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
  const isPremium = isUserEffectivePremium(userId);
  const promo = getFreeDailyPromo();
  // Admin switched the free daily key OFF: never hand out a new or a still-unused free key.
  if (!promo.enabled) {
    return { ...hydrateDailyPoopClaimStatus(userId, undefined, { claimedNow: false, alreadyClaimed: false }), code: null, codeId: null, promoEnabled: false };
  }
  const freeTier = parseTierInput(promo.tier) || 'nova';
  const durationMinutes = isPremium ? promo.premiumMinutes : promo.basicMinutes;
  const profileHashes = getProfileAntiLaunderHashes(userId);
  const effDeviceHash = clientCtx?.deviceHash || profileHashes.signupDeviceHash || null;
  const effIpHash = clientCtx?.ipHash || profileHashes.signupIpHash || null;

  db.exec('BEGIN IMMEDIATE');
  try {
    const activeCooldown = findActiveFreeCooldown({
      userId,
      deviceHash: clientCtx?.deviceHash,
      ipHash: clientCtx?.ipHash,
    });

    if (activeCooldown) {
      db.exec('COMMIT');
      if (!timingSafeEqualStr(activeCooldown.user_id, userId)) {
        return hydrateDailyPoopClaimStatus(userId, undefined, {
          claimedNow: false,
          alreadyClaimed: true,
          blockedByDeviceOrIp: true,
          cooldownUntilOverride: activeCooldown.cooldown_until,
        });
      }
      const existingClaim = db
        .prepare('SELECT * FROM translate_poop_daily_claims WHERE code_id = ? LIMIT 1')
        .get(activeCooldown.code_id) as unknown as DailyPoopClaimRow | undefined;
      return hydrateDailyPoopClaimStatus(userId, existingClaim, {
        claimedNow: false,
        alreadyClaimed: true,
        cooldownUntilOverride: activeCooldown.cooldown_until,
      });
    }

    const codeId = crypto.randomUUID();
    const prefix = freeCodePrefix(freeTier);
    let codeStr = generateHumanReadableCode(prefix);
    while (db.prepare('SELECT 1 FROM translate_access_codes WHERE code = ?').get(codeStr)) {
      codeStr = generateHumanReadableCode(prefix);
    }

    const label = `Miko Daily ${getTierPublicLabel(freeTier)} (${isPremium ? 'Premium' : 'Basic'} ${durationMinutes}m)`;

    db.prepare(
      `INSERT INTO translate_access_codes (
        id, code, tier, duration_minutes, label, status,
        redeemed_by_device_hash, redeemed_at, expires_at, assigned_user_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'live', NULL, NULL, NULL, ?, ?, ?)`
    ).run(codeId, codeStr, freeTier, durationMinutes, label, userId, nowIso, nowIso);

    const claimId = crypto.randomUUID();
    db.prepare(
      `INSERT OR REPLACE INTO translate_poop_daily_claims (
        id, user_id, claim_day, code_id, code, duration_minutes, is_premium_at_claim,
        device_hash, ip_hash, redeemed_at, cooldown_until, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    ).run(
      claimId,
      userId,
      claimDay,
      codeId,
      codeStr,
      durationMinutes,
      isPremium ? 1 : 0,
      effDeviceHash,
      effIpHash,
      cooldownUntilIso,
      nowIso
    );

    recordFreeCooldownLedger({
      userId,
      deviceHash: effDeviceHash,
      ipHash: effIpHash,
      codeId,
      actionType: 'claimed',
      cooldownUntilIso,
      createdAtIso: nowIso,
    });

    const createdClaim = db
      .prepare('SELECT * FROM translate_poop_daily_claims WHERE id = ?')
      .get(claimId) as unknown as DailyPoopClaimRow;

    db.exec('COMMIT');

    persistTranslateCodeToCloudBg(codeId);
    persistTranslateDailyClaimToCloudBg(claimId);

    void rememberFactDirect({
      userId,
      kind: 'event',
      provenance: `nova-claim:${codeId}`,
      fact: `User claimed their free daily Nova translation key (${isPremium ? '2 hours Premium' : '1 hour Basic'}) at ${nowIso}. Strictly 1 free key per 24-hour cooldown until ${cooldownUntilIso}. Poop free daily pass is OFF.`,
    }).catch(() => {});

    return hydrateDailyPoopClaimStatus(userId, createdClaim, {
      claimedNow: true,
      alreadyClaimed: false,
      cooldownUntilOverride: cooldownUntilIso,
    });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failure
    }
    const activeCooldown = findActiveFreeCooldown({
      userId,
      deviceHash: clientCtx?.deviceHash,
      ipHash: clientCtx?.ipHash,
    });
    if (activeCooldown) {
      if (!timingSafeEqualStr(activeCooldown.user_id, userId)) {
        return hydrateDailyPoopClaimStatus(userId, undefined, {
          claimedNow: false,
          alreadyClaimed: true,
          blockedByDeviceOrIp: true,
          cooldownUntilOverride: activeCooldown.cooldown_until,
        });
      }
      const existing = db
        .prepare('SELECT * FROM translate_poop_daily_claims WHERE code_id = ? LIMIT 1')
        .get(activeCooldown.code_id) as unknown as DailyPoopClaimRow | undefined;
      return hydrateDailyPoopClaimStatus(userId, existing, {
        claimedNow: false,
        alreadyClaimed: true,
        cooldownUntilOverride: activeCooldown.cooldown_until,
      });
    }
    throw err;
  }
}

function serializeAdminCode(row: TranslateCodeRow) {
  const nowMs = Date.now();
  const expMs = row.expires_at ? Date.parse(row.expires_at) : null;
  const isExpired = Boolean(expMs && expMs <= nowMs);
  const remainingSeconds =
    expMs && expMs > nowMs && row.status === 'live' ? Math.floor((expMs - nowMs) / 1000) : 0;

  return {
    id: row.id,
    code: row.code,
    tier: row.tier,
    tierLabel: getTierPublicLabel(row.tier),
    adminTierLabel: getTierAdminLabel(row.tier),
    durationMinutes: row.duration_minutes,
    label: row.label,
    status: row.status,
    redeemed: Boolean(row.redeemed_by_device_hash),
    redeemedAt: row.redeemed_at,
    expiresAt: row.expires_at,
    isExpired,
    remainingSeconds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createKhuljasimsimTranslateRouter(): express.Router {
  const router = express.Router();
  router.use(requireAdmin);

  // Free daily key ("Ask Miko for Free Key"): ON/OFF switch + which engine is given away for free.
  const freeDailyPayload = async () => {
    const promo = await refreshFreeDailyPromo(true);
    const builtIns: BuiltInTier[] = ['nova', 'poop', 'pro', 'lite_pro', 'lite_max', 'spitze', 'bunny'];
    const engines = [
      ...builtIns.map((id) => ({ id, label: getTierAdminLabel(id), publicLabel: getTierPublicLabel(id), status: 'live' })),
      ...listCustomEngines()
        .filter((e) => e.status !== 'disabled')
        .map((e) => ({ id: e.id, label: getTierAdminLabel(e.id), publicLabel: e.publicName, status: e.status })),
    ];
    return { promo, publicLabel: getTierPublicLabel(promo.tier), engines };
  };

  router.get('/free-daily', async (_req, res) => {
    res.json(await freeDailyPayload());
  });

  router.put('/free-daily', async (req, res) => {
    try {
      const body = (req.body || {}) as { enabled?: unknown; tier?: unknown; basicMinutes?: unknown; premiumMinutes?: unknown };
      const patch: { enabled?: boolean; tier?: string; basicMinutes?: number; premiumMinutes?: number } = {};
      if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
      if (body.tier !== undefined) {
        const tier = parseTierInput(body.tier);
        if (!tier || isUserKeyEngineId(tier)) {
          res.status(400).json({ error: 'Please choose a valid, enabled translation engine.' });
          return;
        }
        patch.tier = tier;
      }
      if (body.basicMinutes !== undefined) patch.basicMinutes = Number(body.basicMinutes);
      if (body.premiumMinutes !== undefined) patch.premiumMinutes = Number(body.premiumMinutes);
      const adminId = (req as Request & { adminEmail?: string }).adminEmail || null;
      await saveFreeDailyPromo(patch, adminId);
      res.json(await freeDailyPayload());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to save the free daily key setting.' });
    }
  });

  // "Users API": every API key users entered in Translate Studio, with its API URL.
  router.get('/users-api', async (_req, res) => {
    try {
      res.json({ keys: await adminListUserApiKeys() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load user API keys.' });
    }
  });

  router.delete('/users-api/:id', async (req, res) => {
    try {
      await adminDeleteUserApiKey(String(req.params.id || ''));
      res.json({ keys: await adminListUserApiKeys() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to delete this key record.' });
    }
  });

  // Poop💩 (beta) key pool: live usage per key (key values are never returned)
  router.get('/poop-key-pool', (_req, res) => {
    const capacity = getKiraConcurrency();
    res.json({ capacity, keys: getKiraKeyPoolStatus(capacity) });
  });

  // Poop💩 (beta) key pool: send one tiny request with every configured key
  router.post('/poop-key-pool/test', async (_req, res) => {
    const names = getConfiguredKiraKeyNames();
    const allKeys = getAllKiraApiKeys();
    const results = await Promise.all(
      names.map(async (name) => {
        const started = Date.now();
        const ctrl = { paused: false, cancelled: false };
        const timer = setTimeout(() => {
          ctrl.cancelled = true;
        }, 45_000);
        try {
          await callKiraStreamingOnce({
            systemPrompt: 'Reply with the single word OK.',
            userPrompt: 'OK',
            controller: ctrl,
            apiKeyOverride: (process.env[name] || '').trim(),
          });
          return { slot: kiraKeySlotNumber(name), ok: true, ms: Date.now() - started };
        } catch (err) {
          const raw = ctrl.cancelled ? 'No answer within 45 seconds.' : err instanceof Error ? err.message : String(err);
          return {
            slot: kiraKeySlotNumber(name),
            ok: false,
            ms: Date.now() - started,
            error: scrubSecretsFromString(raw, allKeys).slice(0, 300),
          };
        } finally {
          clearTimeout(timer);
        }
      })
    );
    res.json({ results });
  });

  // Nova (SubQ AI · Free Daily) key pool: live usage per key
  router.get('/nova-key-pool', (_req, res) => {
    const capacity = getNovaConcurrency();
    res.json({ capacity, keys: getNovaKeyPoolStatus(capacity) });
  });

  // Nova key pool: send one tiny request with every configured key
  router.post('/nova-key-pool/test', async (_req, res) => {
    const names = getConfiguredNovaKeyNames();
    const allKeys = getAllNovaApiKeys();
    const results = await Promise.all(
      names.map(async (name) => {
        const started = Date.now();
        const ctrl = { paused: false, cancelled: false };
        const timer = setTimeout(() => {
          ctrl.cancelled = true;
        }, 45_000);
        try {
          await callNovaStreamingOnce({
            systemPrompt: 'Reply with the single word OK.',
            userPrompt: 'OK',
            controller: ctrl,
            apiKeyOverride: (process.env[name] || '').trim(),
          });
          return { slot: novaKeySlotNumber(name), ok: true, ms: Date.now() - started };
        } catch (err) {
          const raw = ctrl.cancelled ? 'No answer within 45 seconds.' : err instanceof Error ? err.message : String(err);
          return {
            slot: novaKeySlotNumber(name),
            ok: false,
            ms: Date.now() - started,
            error: scrubSecretsFromString(raw, allKeys).slice(0, 300),
          };
        } finally {
          clearTimeout(timer);
        }
      })
    );
    res.json({ results });
  });

  // Optional separate model for Book Brain (book analysis only). Empty engine = automatic.
  router.get('/book-brain-model', (_req, res) => {
    res.json({ config: getBookBrainModelConfig() });
  });

  router.put('/book-brain-model', (req, res) => {
    try {
      const body = (req.body || {}) as { engine?: unknown; model?: unknown; size?: unknown };
      const engine = typeof body.engine === 'string' ? body.engine.trim() : '';
      if (isCustomTier(engine) && !getCustomEngine(engine)) {
        res.status(400).json({ error: 'That custom engine does not exist.' });
        return;
      }
      res.json({ config: saveBookBrainModelConfig(body, 'admin') });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Mount Admin Translation Engine management routes
  router.use(
    '/engines',
    createEnginesRouter({
      getKiraModelId,
      getKiraReasoningEffort,
      getKiraConcurrency,
      resolveKiraEndpointUrl,
      getKiraCredentials,
      callKiraStreamingOnce,
      getNovaModelId,
      getNovaReasoningEffort,
      getNovaConcurrency,
      resolveNovaEndpointUrl,
      getNovaCredentials,
      callNovaStreamingOnce,
      validateAndParseKiraBatch,
      buildKiraUserPrompt,
      callGemini,
      callGroqTranslate,
      callA2AgentDeepSeek,
      getGeminiClient,
    })
  );

  router.use(
    '/custom-engines',
    createCustomEnginesRouter({
      buildKiraUserPrompt,
      validateAndParseKiraBatch,
    })
  );

  router.get('/codes', (_req, res) => {
    const rows = db
      .prepare('SELECT * FROM translate_access_codes ORDER BY created_at DESC LIMIT 200')
      .all() as unknown as TranslateCodeRow[];
    res.json({
      codes: rows.map(serializeAdminCode),
      engineStatus: {
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
        deeplConfigured: Boolean(process.env.DEEPL_API_KEY?.trim()),
        groqTranslateConfigured: isMikoGroqConfigured(),
        a2agentConfigured: Boolean(process.env.A2AGENT_API_KEY?.trim()),
        kiraConfigured: Boolean(
          getFirstKiraApiKey() &&
            (process.env.KIRA_API_URL?.trim() || process.env.KIRA_BASE_URL?.trim())
        ),
        novaConfigured: Boolean(getFirstNovaApiKey()),
        poopFreeEnabled: getFreeDailyPromo().enabled && getFreeDailyPromo().tier === 'poop',
        freeDailyTier: getFreeDailyPromo().tier,
        freeDailyEnabled: getFreeDailyPromo().enabled,
        b2Configured: isB2Configured(),
        engineModels: {
          pro: getEngineConfig('pro').model || TIER_TO_MODEL.pro,
          lite_pro: getEngineConfig('lite_pro').model || TIER_TO_MODEL.lite_pro,
          spitze: getEngineConfig('spitze').model || SPITZE_MODEL_PRIORITY[0],
          bunny: getEngineConfig('bunny').model || BUNNY_MODEL_PRIORITY[0],
          poop: getKiraModelId(),
          nova: getNovaModelId(),
        },
      },
    });
  });

  router.post('/codes', (req, res) => {
    const body = (req.body || {}) as {
      count?: unknown;
      tier?: unknown;
      durationMinutes?: unknown;
      label?: unknown;
      status?: unknown;
    };

    const count =
      typeof body.count === 'number' && Number.isFinite(body.count)
        ? Math.min(50, Math.max(1, Math.floor(body.count)))
        : 1;

    const parsedTier = parseTierInput(body.tier);
    if (!parsedTier) {
      res.status(400).json({ error: 'Invalid or unknown translation engine tier.' });
      return;
    }
    const tier: EngineTier = parsedTier;

    const durationMinutes =
      typeof body.durationMinutes === 'number' && Number.isFinite(body.durationMinutes)
        ? Math.min(14400, Math.max(1, Math.floor(body.durationMinutes)))
        : 10;

    const status: 'draft' | 'live' = body.status === 'draft' ? 'draft' : 'live';
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : '';

    const now = new Date().toISOString();
    const created: ReturnType<typeof serializeAdminCode>[] = [];
    const insert = db.prepare(
      `INSERT INTO translate_access_codes (
        id, code, tier, duration_minutes, label, status,
        redeemed_by_device_hash, redeemed_at, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`
    );

    for (let i = 0; i < count; i += 1) {
      const id = crypto.randomUUID();
      let codeStr = generateHumanReadableCode();
      while (db.prepare('SELECT 1 FROM translate_access_codes WHERE code = ?').get(codeStr)) {
        codeStr = generateHumanReadableCode();
      }
      insert.run(id, codeStr, tier, durationMinutes, label, status, now, now);
      persistTranslateCodeToCloudBg(id);
      const row = db.prepare('SELECT * FROM translate_access_codes WHERE id = ?').get(id) as unknown as TranslateCodeRow;
      created.push(serializeAdminCode(row));
    }

    res.status(201).json({ codes: created });
  });

  router.patch('/codes/:codeId', (req, res) => {
    const row = db
      .prepare('SELECT * FROM translate_access_codes WHERE id = ?')
      .get(req.params.codeId) as unknown as TranslateCodeRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Access code not found.' });
      return;
    }

    const body = (req.body || {}) as {
      status?: unknown;
      addMinutes?: unknown;
      label?: unknown;
    };

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    let nextStatus = row.status;
    let nextDuration = row.duration_minutes;
    let nextExpires = row.expires_at;
    let nextLabel = row.label;

    if (body.status === 'draft' || body.status === 'live' || body.status === 'revoked') {
      nextStatus = body.status;
    }
    if (typeof body.label === 'string') {
      nextLabel = body.label.trim().slice(0, 80);
    }

    if (typeof body.addMinutes === 'number' && Number.isFinite(body.addMinutes) && body.addMinutes > 0) {
      const addMins = Math.min(1440, Math.floor(body.addMinutes));
      nextDuration += addMins;
      if (row.redeemed_by_device_hash) {
        const baseMs = row.expires_at ? Math.max(nowMs, Date.parse(row.expires_at) || nowMs) : nowMs;
        nextExpires = new Date(baseMs + addMins * 60_000).toISOString();
        if (nextStatus === 'draft') nextStatus = 'live';
      }
    }

    db.prepare(
      `UPDATE translate_access_codes
       SET status = ?, duration_minutes = ?, expires_at = ?, label = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextStatus, nextDuration, nextExpires, nextLabel, nowIso, row.id);
    persistTranslateCodeToCloudBg(row.id);

    if (row.redeemed_by_device_hash) {
      broadcastDeviceAccessEvent(row.redeemed_by_device_hash, row.redeemed_by_user_id);
    }

    const updated = db
      .prepare('SELECT * FROM translate_access_codes WHERE id = ?')
      .get(row.id) as unknown as TranslateCodeRow;
    res.json({ code: serializeAdminCode(updated) });
  });

  router.delete('/codes/:codeId', (req, res) => {
    const row = db
      .prepare('SELECT * FROM translate_access_codes WHERE id = ?')
      .get(req.params.codeId) as unknown as TranslateCodeRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Access code not found.' });
      return;
    }

    db.prepare('DELETE FROM translate_access_codes WHERE id = ?').run(row.id);
    removeTranslateCodeFromCloudBg(row.id);
    if (row.redeemed_by_device_hash) {
      broadcastDeviceAccessEvent(row.redeemed_by_device_hash, row.redeemed_by_user_id);
    }
    res.json({ ok: true });
  });

  return router;
}

const FAST_CHAT_TRANSLATE_MODELS = [
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'openai/gpt-oss-20b',
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
];

const SHORT_TRANSLATE_GEMINI_MODELS: Array<{
  model: string;
  thinkingLevel: 'minimal' | 'low';
}> = [
  { model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal' },
  { model: 'gemini-helium', thinkingLevel: 'low' },
];

const SHORT_TRANSLATE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'The translated message text.' },
    detected: { type: 'string', description: 'The detected source language name in English.' },
  },
  required: ['text', 'detected'],
};

const SHORT_TRANSLATE_DEEPL_TARGETS: Record<string, string> = {
  en: 'EN-US',
  english: 'EN-US',
  'en-us': 'EN-US',
  'en-gb': 'EN-GB',
  de: 'DE',
  german: 'DE',
  fr: 'FR',
  french: 'FR',
  ja: 'JA',
  japanese: 'JA',
  zh: 'ZH-HANS',
  chinese: 'ZH-HANS',
  'zh-cn': 'ZH-HANS',
  'zh-hans': 'ZH-HANS',
  'zh-tw': 'ZH-HANT',
  'zh-hant': 'ZH-HANT',
  es: 'ES',
  spanish: 'ES',
  it: 'IT',
  italian: 'IT',
  pt: 'PT-PT',
  portuguese: 'PT-PT',
  'pt-br': 'PT-BR',
  nl: 'NL',
  dutch: 'NL',
  pl: 'PL',
  polish: 'PL',
  ru: 'RU',
  russian: 'RU',
  ko: 'KO',
  korean: 'KO',
  tr: 'TR',
  turkish: 'TR',
  ar: 'AR',
  arabic: 'AR',
  id: 'ID',
  indonesian: 'ID',
  uk: 'UK',
  ukrainian: 'UK',
  sv: 'SV',
  swedish: 'SV',
  ur: 'UR',
  urdu: 'UR',
  hi: 'HI',
  hindi: 'HI',
};

function mapChatTargetToDeepL(targetLang: string): string | null {
  const key = targetLang.trim().toLowerCase();
  return SHORT_TRANSLATE_DEEPL_TARGETS[key] || null;
}

function summarizeProviderError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || 'unknown error');
  return msg.replace(/\s+/g, ' ').trim().slice(0, 140);
}

function stripThinking(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .trim();
}

function parseShortTranslationOutput(
  raw: string,
  localDetected: { name?: string; isRomanUrdu?: boolean } | null | undefined
): { text: string; detected: string } | null {
  const cleaned = stripThinking(raw);
  if (!cleaned) return null;

  try {
    const parsed = parseJsonObject<{ text?: unknown; detected?: unknown }>(cleaned);
    const translated = typeof parsed.text === 'string' ? parsed.text.trim() : '';
    let detected =
      typeof parsed.detected === 'string' && parsed.detected.trim()
        ? parsed.detected.trim().slice(0, 48)
        : localDetected?.name || 'auto';
    if (localDetected?.isRomanUrdu && detected.toLowerCase() === 'english') {
      detected = 'Urdu';
    }
    if (!translated) return null;
    return { text: translated, detected };
  } catch {
    return { text: cleaned, detected: localDetected?.name || 'auto' };
  }
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  const clamped = Math.max(1200, timeoutMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), clamped);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callOpenAiCompatibleShortTranslate(params: {
  endpointUrl: string;
  apiKey: string;
  model: string;
  systemInstruction: string;
  text: string;
  timeoutMs: number;
  extraHeaders?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  allowJsonMode?: boolean;
  temperature?: number | null;
  maxTokens?: number;
  reasoningEffort?: 'low' | 'medium' | 'high' | null;
}): Promise<string> {
  const buildBody = (useJsonMode: boolean, includeTemp: boolean, includeReasoning: boolean) => {
    const body: Record<string, unknown> = {
      ...(params.extraBody || {}),
      model: params.model,
      messages: [
        { role: 'system', content: params.systemInstruction },
        { role: 'user', content: params.text },
      ],
      stream: false,
      max_tokens: params.maxTokens ?? 1024,
    };
    const isReasoner = /reasoner/i.test(params.model);
    if (includeTemp && !isReasoner && params.temperature !== null) {
      body.temperature = params.temperature ?? 0.2;
    }
    if (useJsonMode && !isReasoner) {
      body.response_format = { type: 'json_object' };
    }
    if (includeReasoning && params.reasoningEffort && !isReasoner) {
      body.reasoning_effort = params.reasoningEffort;
    }
    return body;
  };

  const deadlineAt = Date.now() + Math.max(1500, params.timeoutMs);
  let useJsonMode = params.allowJsonMode !== false;
  let includeTemp = true;
  let includeReasoning = Boolean(params.reasoningEffort);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs < 900) {
      throw new Error('Request timed out');
    }
    const res = await fetch(params.endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
        'User-Agent': 'aistudio-build',
        ...(params.extraHeaders || {}),
      },
      body: JSON.stringify(buildBody(useJsonMode, includeTemp, includeReasoning)),
      signal: AbortSignal.timeout(Math.max(1200, remainingMs)),
    });
    const rawBody = await res.text();
    if (!res.ok) {
      const lower = rawBody.toLowerCase();
      if (res.status === 400 && attempt === 0) {
        let adjusted = false;
        if (useJsonMode && (lower.includes('response_format') || lower.includes('json_object') || lower.includes('json_validate'))) {
          useJsonMode = false;
          adjusted = true;
        }
        if (includeReasoning && lower.includes('reasoning_effort')) {
          includeReasoning = false;
          adjusted = true;
        }
        if (includeTemp && lower.includes('temperature')) {
          includeTemp = false;
          adjusted = true;
        }
        if (adjusted) continue;
      }
      throw new Error(`HTTP ${res.status}`);
    }
    const data = JSON.parse(rawBody) as {
      choices?: Array<{ message?: { content?: string | Array<{ text?: string }> | null } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
      return content
        .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
        .join('')
        .trim();
    }
    return '';
  }

  throw new Error('Request failed');
}

async function callAnthropicShortTranslate(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemInstruction: string;
  text: string;
  timeoutMs: number;
  extraHeaders?: Record<string, string>;
}): Promise<string> {
  let endpoint = params.baseUrl.trim().replace(/\/+$/, '');
  if (!endpoint.endsWith('/v1/messages')) {
    endpoint = endpoint.endsWith('/v1') ? `${endpoint}/messages` : `${endpoint}/v1/messages`;
  }
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'x-api-key': params.apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
      'User-Agent': 'aistudio-build',
      ...(params.extraHeaders || {}),
    },
    body: JSON.stringify({
      model: params.model,
      max_tokens: 1024,
      system: params.systemInstruction,
      messages: [{ role: 'user', content: params.text }],
    }),
    signal: AbortSignal.timeout(Math.max(1200, params.timeoutMs)),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  return (data.content || [])
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('')
    .trim();
}

async function callCustomGeminiShortTranslate(params: {
  apiKey: string;
  model: string;
  systemInstruction: string;
  text: string;
  timeoutMs: number;
}): Promise<string> {
  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      timeout: Math.max(1500, params.timeoutMs),
    },
  });
  const interaction = await runWithTimeout(
    ai.interactions.create({
      model: params.model,
      input: params.text,
      system_instruction: params.systemInstruction,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: SHORT_TRANSLATE_JSON_SCHEMA,
      },
    }),
    params.timeoutMs,
    `custom-gemini:${params.model}`
  );
  return (interaction.output_text || '').trim();
}

function normalizeCustomOpenAiUrl(rawBaseUrl: string): string {
  const parsed = new URL(rawBaseUrl.trim());
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.endsWith('/chat/completions') || cleanPath.endsWith('/completions')) {
    return parsed.toString();
  }
  if (cleanPath === '') {
    parsed.pathname = '/v1/chat/completions';
    return parsed.toString();
  }
  if (cleanPath.endsWith('/v1')) {
    parsed.pathname = `${cleanPath}/chat/completions`;
    return parsed.toString();
  }
  parsed.pathname = `${cleanPath}/chat/completions`;
  return parsed.toString();
}

export async function translateShortChatMessage(params: {
  text: string;
  to: string;
}): Promise<{ text: string; detected: string }> {
  const cleanText = String(params.text || '').trim();
  const targetLang = String(params.to || 'English').trim().slice(0, 64) || 'English';
  if (!cleanText) {
    throw new Error('Text is required.');
  }
  if (cleanText.length > 4000) {
    throw new Error('Text exceeds 4000 characters.');
  }

  const deadlineAt = Date.now() + 32000;
  const localDetected = detectMessageLanguage(cleanText);
  const systemInstruction = [
    'You are a concise, accurate chat message translator.',
    `Translate the user message into ${targetLang}.`,
    'Recognize Roman Urdu (Urdu written in Latin script like "kya haal hai") as Urdu, not English.',
    'Preserve line breaks, tone, names, links, and emoji.',
    'Respond ONLY with valid JSON: {"text":"<translated message>","detected":"<source language name in English>"}.',
  ].join(' ');

  const failures: string[] = [];
  let attempted = 0;

  const remaining = () => deadlineAt - Date.now();
  const hasBudget = (minMs = 1500) => remaining() >= minMs;

  // 1 & 2. Gemini default (gemini-3.5-flash-lite) -> Gemini Flash latest (gemini-helium) via Interactions API
  const geminiKey = process.env.GEMINI_API_KEY?.trim() || '';
  if (geminiKey) {
    for (const entry of SHORT_TRANSLATE_GEMINI_MODELS) {
      if (!hasBudget()) break;
      attempted += 1;
      const attemptTimeout = Math.min(7500, remaining());
      try {
        const ai = new GoogleGenAI({
          apiKey: geminiKey,
          httpOptions: {
            headers: { 'User-Agent': 'aistudio-build' },
            timeout: Math.max(1500, attemptTimeout),
          },
        });
        const interaction = await runWithTimeout(
          ai.interactions.create({
            model: entry.model,
            input: cleanText,
            system_instruction: systemInstruction,
            store: false,
            generation_config: { thinking_level: entry.thinkingLevel },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: SHORT_TRANSLATE_JSON_SCHEMA,
            },
          }),
          attemptTimeout,
          entry.model
        );
        const parsed = parseShortTranslationOutput(interaction.output_text || '', localDetected);
        if (parsed) return parsed;
        failures.push(`${entry.model}: empty response`);
      } catch (err) {
        failures.push(`${entry.model}: ${summarizeProviderError(err)}`);
      }
    }
  }

  // 3 & 4. Groq keys (GROQ_TRANSLATE_API_KEY, then GROQ_API_KEY if distinct)
  const groqKeys: Array<{ label: string; key: string; isDefault: boolean }> = [];
  const groqTranslateKey = process.env.GROQ_TRANSLATE_API_KEY?.trim() || '';
  const groqDefaultKey = process.env.GROQ_API_KEY?.trim() || '';
  if (groqTranslateKey) {
    groqKeys.push({
      label: 'GROQ_TRANSLATE_API_KEY',
      key: groqTranslateKey,
      isDefault: groqTranslateKey === groqDefaultKey,
    });
  }
  if (groqDefaultKey && groqDefaultKey !== groqTranslateKey) {
    groqKeys.push({
      label: 'GROQ_API_KEY',
      key: groqDefaultKey,
      isDefault: true,
    });
  }

  for (const groqEntry of groqKeys) {
    if (!hasBudget()) break;
    const rateLimited = groqEntry.isDefault && isGroqRateLimited();
    let modelsToTry = FAST_CHAT_TRANSLATE_MODELS.slice(0, rateLimited ? 1 : 2);
    if (!rateLimited) {
      try {
        const candidates = await getCandidateModels('lite', {
          preferredModels: FAST_CHAT_TRANSLATE_MODELS,
          allowAutoDiscovery: true,
          discoveryTimeoutMs: Math.min(2500, remaining()),
          apiKeyOverride: groqEntry.key,
        });
        if (candidates.length > 0) {
          modelsToTry = candidates.slice(0, 2);
        }
      } catch {
        // Keep static priority list
      }
    }

    for (const model of modelsToTry) {
      if (!hasBudget()) break;
      attempted += 1;
      const perModelTimeout = Math.min(rateLimited ? 4000 : 6000, remaining());
      const isQwen3 = model.includes('qwen3');
      try {
        const raw = await callGroqChatCompletion({
          model,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: cleanText },
          ],
          temperature: 0.25,
          maxCompletionTokens: isQwen3 ? 750 : 1024,
          useJsonMode: !isQwen3,
          reasoningEffort: 'low',
          timeoutMs: perModelTimeout,
          deadlineAt,
          apiKeyOverride: groqEntry.key,
        });
        const parsed = parseShortTranslationOutput(raw, localDetected);
        if (parsed) return parsed;
        failures.push(`${groqEntry.label}/${model}: empty response`);
      } catch (err) {
        failures.push(`${groqEntry.label}/${model}: ${summarizeProviderError(err)}`);
        if (err instanceof CompanionApiError && (err.status === 401 || err.status === 403)) {
          break;
        }
        if (rateLimited) break;
      }
    }
  }

  // 5. DeepL (DEEPL_API_KEY) when target language is supported and input is not Roman Urdu
  const deeplKey = process.env.DEEPL_API_KEY?.trim() || '';
  const deeplTarget = !localDetected?.isRomanUrdu ? mapChatTargetToDeepL(targetLang) : null;
  if (deeplKey && deeplTarget && hasBudget()) {
    attempted += 1;
    try {
      const endpoint = deeplKey.endsWith(':fx')
        ? 'https://api-free.deepl.com/v2/translate'
        : 'https://api.deepl.com/v2/translate';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `DeepL-Auth-Key ${deeplKey}`,
          'Content-Type': 'application/json',
          'User-Agent': 'aistudio-build',
        },
        body: JSON.stringify({
          text: [cleanText],
          target_lang: deeplTarget,
          preserve_formatting: true,
        }),
        signal: AbortSignal.timeout(Math.min(6000, remaining())),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        translations?: Array<{ text?: string; detected_source_language?: string }>;
      };
      const hit = data.translations?.[0];
      const translated = typeof hit?.text === 'string' ? hit.text.trim() : '';
      if (translated) {
        const detected =
          typeof hit?.detected_source_language === 'string' && hit.detected_source_language.trim()
            ? hit.detected_source_language.trim().toUpperCase()
            : localDetected?.name || 'auto';
        return { text: translated, detected };
      }
      failures.push('DEEPL_API_KEY: empty response');
    } catch (err) {
      failures.push(`DEEPL_API_KEY: ${summarizeProviderError(err)}`);
    }
  }

  // 6. A2Agent / Bunny / DeepSeek (A2AGENT_API_KEY)
  const a2Key = process.env.A2AGENT_API_KEY?.trim() || '';
  if (a2Key && hasBudget()) {
    const bunnyCfg = getEngineConfig('bunny');
    const bunnyModels = Array.from(
      new Set(
        [
          bunnyCfg.model,
          ...(bunnyCfg.fallbackModels && bunnyCfg.fallbackModels.length > 0
            ? bunnyCfg.fallbackModels
            : ['deepseek-chat', 'deepseek-v3']),
        ]
          .map((m) => String(m || '').trim())
          .filter(Boolean)
      )
    ).slice(0, 2);

    for (const model of bunnyModels) {
      if (!hasBudget()) break;
      attempted += 1;
      try {
        const raw = await callOpenAiCompatibleShortTranslate({
          endpointUrl: A2AGENT_CHAT_URL,
          apiKey: a2Key,
          model,
          systemInstruction,
          text: cleanText,
          timeoutMs: Math.min(6000, remaining()),
          temperature: 0.2,
          allowJsonMode: !/reasoner/i.test(model),
        });
        const parsed = parseShortTranslationOutput(raw, localDetected);
        if (parsed) return parsed;
        failures.push(`A2AGENT/${model}: empty response`);
      } catch (err) {
        failures.push(`A2AGENT/${model}: ${summarizeProviderError(err)}`);
        if (/HTTP (401|403)\b/.test(summarizeProviderError(err))) break;
      }
    }
  }

  // 7. Poop / Kira key pool (KIRA_API_KEY, KIRA_API_KEY_2..50)
  const kiraKeys = getAllKiraApiKeys();
  if (kiraKeys.length > 0 && hasBudget()) {
    let kiraEndpoint = '';
    try {
      kiraEndpoint = resolveKiraEndpointUrl();
    } catch (err) {
      failures.push(`KIRA: ${summarizeProviderError(err)}`);
    }
    if (kiraEndpoint) {
      const kiraModel = getKiraModelId();
      const kiraReasoning = getKiraReasoningEffort();
      for (let i = 0; i < kiraKeys.length; i += 1) {
        if (!hasBudget()) break;
        attempted += 1;
        try {
          const raw = await callOpenAiCompatibleShortTranslate({
            endpointUrl: kiraEndpoint,
            apiKey: kiraKeys[i],
            model: kiraModel,
            systemInstruction,
            text: cleanText,
            timeoutMs: Math.min(5500, remaining()),
            temperature: 0.2,
            reasoningEffort: kiraReasoning === 'high' ? 'low' : kiraReasoning,
          });
          const parsed = parseShortTranslationOutput(raw, localDetected);
          if (parsed) return parsed;
          failures.push(`KIRA#${i + 1}: empty response`);
        } catch (err) {
          failures.push(`KIRA#${i + 1}: ${summarizeProviderError(err)}`);
        }
      }
    }
  }

  // 8. Nova key pool (NOVA_API_KEY, NOVA_API_KEY_2..50)
  const novaKeys = getAllNovaApiKeys();
  if (novaKeys.length > 0 && hasBudget()) {
    let novaEndpoint = '';
    try {
      novaEndpoint = resolveNovaEndpointUrl();
    } catch (err) {
      failures.push(`NOVA: ${summarizeProviderError(err)}`);
    }
    if (novaEndpoint) {
      const novaModel = getNovaModelId();
      const novaReasoning = getNovaReasoningEffort();
      for (let i = 0; i < novaKeys.length; i += 1) {
        if (!hasBudget()) break;
        attempted += 1;
        try {
          const raw = await callOpenAiCompatibleShortTranslate({
            endpointUrl: novaEndpoint,
            apiKey: novaKeys[i],
            model: novaModel,
            systemInstruction,
            text: cleanText,
            timeoutMs: Math.min(5500, remaining()),
            temperature: 0.2,
            reasoningEffort: novaReasoning === 'high' ? 'low' : novaReasoning,
          });
          const parsed = parseShortTranslationOutput(raw, localDetected);
          if (parsed) return parsed;
          failures.push(`NOVA#${i + 1}: empty response`);
        } catch (err) {
          failures.push(`NOVA#${i + 1}: ${summarizeProviderError(err)}`);
        }
      }
    }
  }

  // 9. Enabled Admin Custom Engines (openai_compatible, anthropic, gemini)
  const customEngines = listCustomEngines().filter(
    (eng) => eng && eng.status !== 'disabled' && eng.model && eng.keys.some((k) => k.enabled)
  );
  for (const engine of customEngines) {
    if (!hasBudget()) break;
    const enabledKeys = engine.keys.filter((k) => k.enabled);
    for (let i = 0; i < enabledKeys.length; i += 1) {
      if (!hasBudget()) break;
      let plainKey = '';
      try {
        plainKey = decryptApiKey(enabledKeys[i].encrypted).trim();
      } catch {
        failures.push(`${engine.id}#${i + 1}: key decrypt failed`);
        continue;
      }
      if (!plainKey) continue;

      attempted += 1;
      const attemptTimeout = Math.min(5500, remaining());
      try {
        let raw = '';
        if (engine.provider === 'anthropic') {
          raw = await callAnthropicShortTranslate({
            baseUrl: engine.baseUrl,
            apiKey: plainKey,
            model: engine.model,
            systemInstruction,
            text: cleanText,
            timeoutMs: attemptTimeout,
            extraHeaders: engine.extraHeaders,
          });
        } else if (engine.provider === 'gemini') {
          raw = await callCustomGeminiShortTranslate({
            apiKey: plainKey,
            model: engine.model,
            systemInstruction,
            text: cleanText,
            timeoutMs: attemptTimeout,
          });
        } else {
          const endpointUrl = normalizeCustomOpenAiUrl(engine.baseUrl);
          raw = await callOpenAiCompatibleShortTranslate({
            endpointUrl,
            apiKey: plainKey,
            model: engine.model,
            systemInstruction,
            text: cleanText,
            timeoutMs: attemptTimeout,
            extraHeaders: engine.extraHeaders,
            extraBody: engine.extraBody,
            allowJsonMode: engine.jsonMode !== false,
            temperature: engine.temperature ?? 0.2,
            reasoningEffort: engine.reasoningEffort,
          });
        }
        const parsed = parseShortTranslationOutput(raw, localDetected);
        if (parsed) return parsed;
        failures.push(`${engine.id}#${i + 1}: empty response`);
      } catch (err) {
        failures.push(`${engine.id}#${i + 1}: ${summarizeProviderError(err)}`);
      }
    }
  }

  if (attempted === 0) {
    throw new Error('Translation service is not configured right now.');
  }

  console.warn('[translate] All configured providers failed:', failures.slice(0, 12).join(' | '));
  throw new Error('All configured translation providers failed. Please try again in a moment.');
}

