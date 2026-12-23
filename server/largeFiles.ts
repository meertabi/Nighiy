import crypto from 'node:crypto';
import express from 'express';
import {
  cancelB2LargeFile,
  deleteFileVersionFromB2,
  downloadFileFromB2ById,
  finishB2LargeFile,
  getB2UploadPartUrl,
  isB2Configured,
  startB2LargeFile,
} from './b2.ts';
import { db } from './db.ts';
import { type AuthedRequest, rateLimit, requireAuth, verifyCookieCsrf } from './auth.ts';

const DEFAULT_THRESHOLD_MB = 30;
const DEFAULT_MAX_MB = 500;
const DEFAULT_LINK_DAYS = 7;
const DEFAULT_USER_QUOTA_GB = 5;
const DEFAULT_PART_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB (B2 minimum is 5 MiB)
const MIN_B2_PART_BYTES = 5 * 1024 * 1024;

export function getLargeFileConfig() {
  const thresholdMb = Math.max(5, Math.min(200, Number(process.env.LARGE_FILE_THRESHOLD_MB) || DEFAULT_THRESHOLD_MB));
  const maxMb = Math.max(thresholdMb, Math.min(2048, Number(process.env.LARGE_FILE_MAX_MB) || DEFAULT_MAX_MB));
  const linkDays = Math.max(1, Math.min(30, Number(process.env.LARGE_FILE_LINK_DAYS) || DEFAULT_LINK_DAYS));
  const userQuotaGb = Math.max(1, Math.min(50, Number(process.env.LARGE_FILE_USER_QUOTA_GB) || DEFAULT_USER_QUOTA_GB));
  return {
    thresholdMb,
    thresholdBytes: thresholdMb * 1024 * 1024,
    maxMb,
    maxBytes: maxMb * 1024 * 1024,
    linkDays,
    userQuotaGb,
    userQuotaBytes: userQuotaGb * 1024 * 1024 * 1024,
    partSizeBytes: DEFAULT_PART_SIZE_BYTES,
  };
}

function getUserLargeFileUsageBytes(userId: string): number {
  const attRow = db
    .prepare(
      `SELECT COALESCE(SUM(file_size_bytes), 0) AS total
       FROM attachments
       WHERE uploader_id = ? AND is_large_link = 1 AND storage_provider <> 'purged'`
    )
    .get(userId) as { total: number } | undefined;
  const pendRow = db
    .prepare(
      `SELECT COALESCE(SUM(expected_size), 0) AS total
       FROM large_uploads
       WHERE uploader_id = ? AND status = 'uploading'`
    )
    .get(userId) as { total: number } | undefined;
  return (attRow?.total || 0) + (pendRow?.total || 0);
}

function safeDownloadFileName(raw: string): string {
  const base = (raw || 'file.bin').replace(/[\r\n\0"\\/:*?<>|]+/g, '_').trim().slice(0, 120) || 'file.bin';
  return base.endsWith('.p2p') ? base : `${base}.p2p`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export async function sweepExpiredLargeFiles(): Promise<number> {
  const nowIso = new Date().toISOString();
  let cleaned = 0;

  // 1. Expired download links
  const expiredLinks = db
    .prepare(
      `SELECT token, attachment_id, b2_file_id, b2_file_name
       FROM large_file_links
       WHERE expires_at <= ?
       LIMIT 100`
    )
    .all(nowIso) as Array<{
      token: string;
      attachment_id: string;
      b2_file_id: string;
      b2_file_name: string;
    }>;

  for (const row of expiredLinks) {
    if (isB2Configured() && row.b2_file_id && row.b2_file_name) {
      await deleteFileVersionFromB2(row.b2_file_id, row.b2_file_name).catch(() => undefined);
    }
    db.prepare(
      `UPDATE attachments
       SET storage_provider = 'purged', b2_file_id = NULL, b2_file_name = NULL, b2_download_url = NULL
       WHERE id = ?`
    ).run(row.attachment_id);
    db.prepare('DELETE FROM large_file_links WHERE token = ?').run(row.token);
    cleaned += 1;
  }

  // 2. Stale unfinished large uploads
  const staleUploads = db
    .prepare(
      `SELECT id, b2_file_id
       FROM large_uploads
       WHERE status = 'uploading' AND expires_at <= ?
       LIMIT 100`
    )
    .all(nowIso) as Array<{ id: string; b2_file_id: string }>;

  for (const up of staleUploads) {
    if (isB2Configured() && up.b2_file_id) {
      await cancelB2LargeFile(up.b2_file_id).catch(() => undefined);
    }
    db.prepare("UPDATE large_uploads SET status = 'expired', updated_at = ? WHERE id = ?").run(nowIso, up.id);
    cleaned += 1;
  }

  return cleaned;
}

export async function handlePublicDownloadLink(
  req: express.Request,
  res: express.Response
): Promise<void> {
  const token = String(req.params.token || '').trim();
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');

  if (!token || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
    res
      .status(404)
      .type('html')
      .send(
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>File not found</title></head>' +
          '<body style="font-family:system-ui,sans-serif;background:#0b141a;color:#e9edef;text-align:center;padding:56px 16px;"><h1>Link not found</h1><p style="color:#8696a0;">This file link is invalid or has been deleted.</p></body></html>'
      );
    return;
  }

  const row = db
    .prepare(
      `SELECT l.token, l.attachment_id, l.conversation_id, l.uploader_id,
              l.b2_file_id, l.b2_file_name, l.file_name_hint, l.size_bytes,
              l.mime_type, l.expires_at, l.created_at,
              p.display_name AS sender_name, p.username AS sender_username
       FROM large_file_links l
       LEFT JOIN profiles p ON p.id = l.uploader_id
       WHERE l.token = ?`
    )
    .get(token) as
    | {
        token: string;
        attachment_id: string;
        conversation_id: string;
        uploader_id: string;
        b2_file_id: string;
        b2_file_name: string;
        file_name_hint: string;
        size_bytes: number;
        mime_type: string;
        expires_at: string;
        created_at: string;
        sender_name: string | null;
        sender_username: string | null;
      }
    | undefined;

  if (!row) {
    res
      .status(404)
      .type('html')
      .send(
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link not found</title></head>' +
          '<body style="font-family:system-ui,sans-serif;background:#0b141a;color:#e9edef;text-align:center;padding:56px 16px;"><h1>Link not found</h1><p style="color:#8696a0;">This file may have been deleted by the sender.</p></body></html>'
      );
    return;
  }

  if (Date.parse(row.expires_at) <= Date.now()) {
    res
      .status(410)
      .type('html')
      .send(
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link expired</title></head>' +
          '<body style="font-family:system-ui,sans-serif;background:#0b141a;color:#e9edef;text-align:center;padding:56px 16px;"><h1>Link expired</h1><p style="color:#8696a0;">Link expired — ask the sender to resend.</p></body></html>'
      );
    return;
  }

  // Stream encrypted ciphertext when ?download=1 is requested.
  if (req.query.download === '1') {
    if (!isB2Configured() || !row.b2_file_id) {
      res.status(503).json({ error: 'File storage is currently unavailable.' });
      return;
    }
    try {
      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      const b2Res = await downloadFileFromB2ById(row.b2_file_id, rangeHeader);
      if (!b2Res.ok && b2Res.status !== 206) {
        res.status(b2Res.status === 404 ? 410 : 502).json({
          error: b2Res.status === 404 ? 'Link expired — ask the sender to resend.' : 'Unable to fetch file.',
        });
        return;
      }
      const downloadName = safeDownloadFileName(row.file_name_hint);
      res.status(b2Res.status);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
      const contentLen = b2Res.headers.get('content-length');
      if (contentLen) res.setHeader('Content-Length', contentLen);
      const contentRange = b2Res.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      res.setHeader('Accept-Ranges', 'bytes');

      if (!b2Res.body) {
        res.end();
        return;
      }
      const reader = b2Res.body.getReader();
      req.on('close', () => {
        void reader.cancel().catch(() => undefined);
      });
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) res.write(Buffer.from(value));
      }
      res.end();
    } catch {
      if (!res.headersSent) {
        res.status(502).json({ error: 'Stream interrupted.' });
      } else {
        res.end();
      }
    }
    return;
  }

  const eName = escapeHtml(row.file_name_hint || 'Encrypted file');
  const eSize = escapeHtml(formatBytes(row.size_bytes));
  const senderLabel = row.sender_name || (row.sender_username ? `@${row.sender_username}` : 'A P2P Chats user');
  const eSender = escapeHtml(senderLabel);
  const eExpiry = escapeHtml(new Date(row.expires_at).toLocaleDateString('en-US', { dateStyle: 'medium' }));
  const eDl = escapeHtml(`/d/${encodeURIComponent(row.token)}?download=1`);
  const eOpen = escapeHtml(`/chats/${encodeURIComponent(row.conversation_id)}`);

  res
    .status(200)
    .type('html')
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<title>${eName} · P2P Chats</title>` +
        `<style>body{font-family:system-ui,-apple-system,sans-serif;background:#0b141a;color:#e9edef;margin:0;padding:32px 16px;display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box}` +
        `.card{width:100%;max-width:420px;background:#111b21;border:1px solid rgba(255,255,255,.08);border-radius:20px;padding:28px 24px;text-align:center}` +
        `.badge{display:inline-block;padding:4px 10px;border-radius:999px;background:rgba(0,168,132,.16);color:#25d366;font-size:12px;font-weight:600;margin-bottom:12px}` +
        `h1{font-size:18px;margin:0 0 6px;word-break:break-word}.meta{color:#8696a0;font-size:13px;margin:0 0 20px}` +
        `.btn{display:block;width:100%;padding:12px 16px;border-radius:12px;text-decoration:none;font-weight:600;font-size:14px;box-sizing:border-box;margin-top:10px}` +
        `.primary{background:#00a884;color:#fff}.secondary{background:#202c33;color:#e9edef;border:1px solid rgba(255,255,255,.08)}` +
        `.note{color:#8696a0;font-size:12px;margin-top:16px;line-height:1.45}</style></head>` +
        `<body><div class="card">` +
        `<span class="badge">End-to-end encrypted</span>` +
        `<h1>${eName}</h1>` +
        `<p class="meta">${eSize} · Sent by ${eSender} · Expires ${eExpiry}</p>` +
        `<a class="btn primary" href="${eOpen}">Open in P2P Chats</a>` +
        `<a class="btn secondary" href="${eDl}">Download encrypted file (.p2p)</a>` +
        `<p class="note">This file is encrypted before upload. The server cannot decrypt it — open the message in P2P Chats (or use a link that includes a fragment key) to view it.</p>` +
        `</div></body></html>`
    );
}

export function createLargeFilesRouter() {
  const router = express.Router();

  router.get('/attachments/large/config', requireAuth, (req: AuthedRequest, res) => {
    const cfg = getLargeFileConfig();
    const usedBytes = getUserLargeFileUsageBytes(req.userId!);
    res.json({
      b2Configured: isB2Configured(),
      thresholdMb: cfg.thresholdMb,
      maxMb: cfg.maxMb,
      linkDays: cfg.linkDays,
      partSizeBytes: cfg.partSizeBytes,
      userQuotaBytes: cfg.userQuotaBytes,
      usedBytes,
    });
  });

  router.post(
    '/attachments/large/start',
    requireAuth,
    verifyCookieCsrf,
    rateLimit('large_upload_start', 20, 60_000),
    async (req: AuthedRequest, res) => {
      if (!isB2Configured()) {
        res.status(503).json({ error: 'Large file storage (Backblaze B2) is not configured on the server.' });
        return;
      }

      const body = (req.body || {}) as {
        conversationId?: string;
        expectedEncryptedSize?: number;
        partSize?: number;
        mimeCategory?: string;
        originalExt?: string;
        fileNameHint?: string;
        mimeType?: string;
        ciphertext?: string;
        iv?: string;
        senderPublicKey?: string | JsonWebKey;
        encryptedMeta?: string;
        encryptedMetaIv?: string;
        replyToId?: string | null;
        clientMessageId?: string | null;
        isViewOnce?: boolean;
      };

      const conversationId = String(body.conversationId || '').trim();
      const member = db
        .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
        .get(conversationId, req.userId!);
      if (!member) {
        res.status(403).json({ error: 'Not a participant in this conversation.' });
        return;
      }

      // Check message request gate (no media allowed on unaccepted requests)
      const conv = db
        .prepare('SELECT request_state, requested_by FROM conversations WHERE id = ?')
        .get(conversationId) as { request_state?: string; requested_by?: string | null } | undefined;
      if (conv && (conv.request_state === 'declined' || conv.request_state === 'blocked')) {
        res.status(403).json({ error: 'Cannot send files in this conversation.' });
        return;
      }
      if (conv && conv.request_state === 'request' && conv.requested_by === req.userId!) {
        res.status(403).json({ error: 'Media and large files are disabled until your message request is accepted.' });
        return;
      }

      const cfg = getLargeFileConfig();
      const expectedSize = Number(body.expectedEncryptedSize || 0);
      if (!Number.isFinite(expectedSize) || expectedSize <= 0) {
        res.status(400).json({ error: 'Invalid file size.' });
        return;
      }
      if (expectedSize > cfg.maxBytes) {
        res.status(413).json({
          error: `File exceeds the ${cfg.maxMb} MB large-file limit.`,
        });
        return;
      }
      const usedBytes = getUserLargeFileUsageBytes(req.userId!);
      if (usedBytes + expectedSize > cfg.userQuotaBytes) {
        res.status(413).json({
          error: `Large-file storage quota (${cfg.userQuotaGb} GB) exceeded. Delete old files to free space.`,
        });
        return;
      }

      const requestedPartSize = Number(body.partSize) || cfg.partSizeBytes;
      const partSize = Math.max(MIN_B2_PART_BYTES, Math.min(50 * 1024 * 1024, Math.floor(requestedPartSize)));
      const totalParts = Math.max(1, Math.ceil(expectedSize / partSize));
      if (totalParts > 1000) {
        res.status(400).json({ error: 'File requires too many upload parts.' });
        return;
      }

      const mimeCategory = body.mimeCategory === 'image' ? 'image' : 'document';
      const originalExt = String(body.originalExt || 'bin').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'bin';
      const fileNameHint = String(body.fileNameHint || 'file.bin').slice(0, 140);
      const mimeType = String(body.mimeType || 'application/octet-stream').slice(0, 100);
      const ciphertext = String(body.ciphertext || '');
      const iv = String(body.iv || '');
      const senderPublicKey =
        typeof body.senderPublicKey === 'string'
          ? body.senderPublicKey
          : JSON.stringify(body.senderPublicKey || {});
      const encryptedMeta = String(body.encryptedMeta || '');
      const encryptedMetaIv = String(body.encryptedMetaIv || '');
      if (!ciphertext || !iv || !encryptedMeta || !encryptedMetaIv) {
        res.status(400).json({ error: 'Missing encrypted message metadata.' });
        return;
      }

      const uploadId = crypto.randomUUID();
      const b2ObjectName = `large-chat/${conversationId}/${uploadId}.p2p`;

      try {
        const started = await startB2LargeFile({
          fileName: b2ObjectName,
          contentType: 'application/octet-stream',
        });

        // Pre-mint initial batch of part URLs (up to 16 immediately; client refreshes via /parts as needed).
        const initialCount = Math.min(totalParts, 16);
        const parts: Array<{ partNumber: number; uploadUrl: string; authorizationToken: string; expiresAt: string }> = [];
        for (let p = 1; p <= initialCount; p += 1) {
          const minted = await getB2UploadPartUrl(started.fileId);
          parts.push({ partNumber: p, ...minted });
        }

        const now = new Date();
        const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
        db.prepare(
          `INSERT INTO large_uploads (
            id, uploader_id, conversation_id, b2_file_id, b2_file_name, b2_bucket_id,
            part_size, total_parts, expected_size, mime_category, original_ext,
            file_name_hint, mime_type, ciphertext, iv, sender_public_key,
            encrypted_meta, encrypted_meta_iv, reply_to_id, client_message_id,
            is_view_once, parts_json, status, created_at, updated_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'uploading', ?, ?, ?)`
        ).run(
          uploadId,
          req.userId!,
          conversationId,
          started.fileId,
          started.fileName,
          started.bucketId,
          partSize,
          totalParts,
          expectedSize,
          mimeCategory,
          originalExt,
          fileNameHint,
          mimeType,
          ciphertext,
          iv,
          senderPublicKey,
          encryptedMeta,
          encryptedMetaIv,
          body.replyToId || null,
          body.clientMessageId || null,
          body.isViewOnce ? 1 : 0,
          now.toISOString(),
          now.toISOString(),
          expiresAt
        );

        res.json({
          uploadId,
          partSize,
          totalParts,
          b2FileId: started.fileId,
          parts,
          expiresAt,
        });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Unable to start large file upload.',
        });
      }
    }
  );

  router.post(
    '/attachments/large/:uploadId/parts',
    requireAuth,
    verifyCookieCsrf,
    rateLimit('large_upload_parts', 120, 60_000),
    async (req: AuthedRequest, res) => {
      const uploadId = String(req.params.uploadId || '').trim();
      const row = db
        .prepare('SELECT id, uploader_id, b2_file_id, total_parts, status FROM large_uploads WHERE id = ?')
        .get(uploadId) as
        | { id: string; uploader_id: string; b2_file_id: string; total_parts: number; status: string }
        | undefined;
      if (!row || row.uploader_id !== req.userId!) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }
      if (row.status !== 'uploading') {
        res.status(409).json({ error: `Upload session is ${row.status}.` });
        return;
      }

      const rawNumbers = Array.isArray((req.body as { partNumbers?: unknown })?.partNumbers)
        ? (req.body as { partNumbers: unknown[] }).partNumbers
        : [1];
      const partNumbers = Array.from(
        new Set(
          rawNumbers
            .map((n) => Math.floor(Number(n)))
            .filter((n) => Number.isFinite(n) && n >= 1 && n <= row.total_parts)
        )
      ).slice(0, 16);

      if (partNumbers.length === 0) {
        res.status(400).json({ error: 'No valid part numbers requested.' });
        return;
      }

      try {
        const parts = await Promise.all(
          partNumbers.map(async (partNumber) => ({
            partNumber,
            ...(await getB2UploadPartUrl(row.b2_file_id)),
          }))
        );
        res.json({ uploadId, parts });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Unable to mint part upload URLs.',
        });
      }
    }
  );

  router.get('/attachments/large/:uploadId/status', requireAuth, (req: AuthedRequest, res) => {
    const uploadId = String(req.params.uploadId || '').trim();
    const row = db
      .prepare('SELECT * FROM large_uploads WHERE id = ?')
      .get(uploadId) as Record<string, unknown> | undefined;
    if (!row || row.uploader_id !== req.userId!) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }
    let parts: Array<{ partNumber: number; sha1: string; sizeBytes: number }> = [];
    try {
      parts = JSON.parse(String(row.parts_json || '[]'));
    } catch {
      parts = [];
    }
    res.json({
      uploadId,
      status: row.status,
      partSize: row.part_size,
      totalParts: row.total_parts,
      expectedSize: row.expected_size,
      uploadedParts: parts,
    });
  });

  router.post(
    '/attachments/large/:uploadId/part-ack',
    requireAuth,
    verifyCookieCsrf,
    rateLimit('large_upload_ack', 300, 60_000),
    (req: AuthedRequest, res) => {
      const uploadId = String(req.params.uploadId || '').trim();
      const row = db
        .prepare('SELECT id, uploader_id, total_parts, parts_json, status FROM large_uploads WHERE id = ?')
        .get(uploadId) as
        | { id: string; uploader_id: string; total_parts: number; parts_json: string; status: string }
        | undefined;
      if (!row || row.uploader_id !== req.userId!) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }
      if (row.status !== 'uploading') {
        res.status(409).json({ error: `Upload session is ${row.status}.` });
        return;
      }
      const partNumber = Math.floor(Number((req.body as { partNumber?: unknown })?.partNumber));
      const sha1 = String((req.body as { sha1?: unknown })?.sha1 || '').trim().toLowerCase();
      const sizeBytes = Math.max(0, Math.floor(Number((req.body as { sizeBytes?: unknown })?.sizeBytes || 0)));
      if (!Number.isFinite(partNumber) || partNumber < 1 || partNumber > row.total_parts || !/^[a-f0-9]{40}$/.test(sha1)) {
        res.status(400).json({ error: 'Invalid part acknowledgement.' });
        return;
      }
      let parts: Array<{ partNumber: number; sha1: string; sizeBytes: number }> = [];
      try {
        parts = JSON.parse(row.parts_json || '[]');
      } catch {
        parts = [];
      }
      const filtered = parts.filter((p) => p.partNumber !== partNumber);
      filtered.push({ partNumber, sha1, sizeBytes });
      filtered.sort((a, b) => a.partNumber - b.partNumber);
      db.prepare('UPDATE large_uploads SET parts_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(filtered),
        new Date().toISOString(),
        uploadId
      );
      res.json({ ok: true, recordedParts: filtered.length });
    }
  );

  router.post(
    '/attachments/large/:uploadId/complete',
    requireAuth,
    verifyCookieCsrf,
    rateLimit('large_upload_complete', 30, 60_000),
    async (req: AuthedRequest, res) => {
      const uploadId = String(req.params.uploadId || '').trim();
      const row = db
        .prepare('SELECT * FROM large_uploads WHERE id = ?')
        .get(uploadId) as Record<string, any> | undefined;
      if (!row || row.uploader_id !== req.userId!) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }
      if (row.status !== 'uploading') {
        res.status(409).json({ error: `Upload session is already ${row.status}.` });
        return;
      }

      const bodyParts = Array.isArray((req.body as { partSha1Array?: unknown })?.partSha1Array)
        ? ((req.body as { partSha1Array: unknown[] }).partSha1Array.map((s) => String(s || '').trim().toLowerCase()))
        : null;
      let storedParts: Array<{ partNumber: number; sha1: string; sizeBytes: number }> = [];
      try {
        storedParts = JSON.parse(String(row.parts_json || '[]'));
      } catch {
        storedParts = [];
      }
      const partSha1Array =
        bodyParts && bodyParts.length === Number(row.total_parts)
          ? bodyParts
          : storedParts
              .sort((a, b) => a.partNumber - b.partNumber)
              .map((p) => p.sha1);

      if (
        partSha1Array.length !== Number(row.total_parts) ||
        partSha1Array.some((s) => !/^[a-f0-9]{40}$/.test(s))
      ) {
        res.status(400).json({ error: 'All upload part checksums are required before finishing.' });
        return;
      }

      const sha256Ciphertext = String((req.body as { sha256?: unknown })?.sha256 || '').trim().toLowerCase().slice(0, 64);

      try {
        const finished = await finishB2LargeFile({
          fileId: String(row.b2_file_id),
          partSha1Array,
        });

        const cfg = getLargeFileConfig();
        const now = new Date();
        const nowIso = now.toISOString();
        const linkExpiresAt = new Date(now.getTime() + cfg.linkDays * 24 * 60 * 60 * 1000).toISOString();
        const msgId = crypto.randomUUID();
        const attId = crypto.randomUUID();
        const token = crypto.randomBytes(24).toString('base64url');
        const finalSize = finished.sizeBytes > 0 ? finished.sizeBytes : Number(row.expected_size);

        db.exec('BEGIN');
        try {
          db.prepare(
            `INSERT INTO messages (
              id, conversation_id, sender_id, ciphertext, iv, sender_public_key,
              message_type, reply_to_id, client_message_id, is_view_once, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'file', ?, ?, ?, ?)`
          ).run(
            msgId,
            row.conversation_id,
            req.userId!,
            row.ciphertext,
            row.iv,
            row.sender_public_key,
            row.reply_to_id || null,
            row.client_message_id || null,
            row.is_view_once ? 1 : 0,
            nowIso
          );

          db.prepare(
            `INSERT INTO attachments (
              id, message_id, conversation_id, uploader_id, storage_path,
              encrypted_meta, encrypted_meta_iv, mime_category, file_size_bytes,
              sha256_ciphertext, b2_file_id, b2_file_name, b2_bucket_id,
              b2_expires_at, retention_days, storage_provider,
              is_large_link, download_token, link_expires_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'b2', 1, ?, ?, ?)`
          ).run(
            attId,
            msgId,
            row.conversation_id,
            req.userId!,
            '',
            row.encrypted_meta,
            row.encrypted_meta_iv,
            row.mime_category,
            finalSize,
            sha256Ciphertext || '',
            finished.fileId,
            finished.fileName || row.b2_file_name,
            finished.bucketId || row.b2_bucket_id,
            linkExpiresAt,
            cfg.linkDays,
            token,
            linkExpiresAt,
            nowIso
          );

          db.prepare(
            `INSERT INTO large_file_links (
              token, attachment_id, conversation_id, uploader_id,
              b2_file_id, b2_file_name, file_name_hint, size_bytes,
              mime_type, expires_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            token,
            attId,
            row.conversation_id,
            req.userId!,
            finished.fileId,
            finished.fileName || row.b2_file_name,
            row.file_name_hint || 'file.bin',
            finalSize,
            row.mime_type || 'application/octet-stream',
            linkExpiresAt,
            nowIso
          );

          db.prepare("UPDATE large_uploads SET status = 'completed', updated_at = ? WHERE id = ?").run(
            nowIso,
            uploadId
          );
          db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(
            nowIso,
            row.conversation_id
          );
          db.exec('COMMIT');
        } catch (dbErr) {
          db.exec('ROLLBACK');
          throw dbErr;
        }

        let parsedPub: JsonWebKey = {};
        try {
          parsedPub = JSON.parse(String(row.sender_public_key || '{}'));
        } catch {
          parsedPub = {};
        }

        res.json({
          linkPath: `/d/${token}`,
          expiresAt: linkExpiresAt,
          message: {
            id: msgId,
            clientId: row.client_message_id || undefined,
            conversationId: row.conversation_id,
            senderId: req.userId!,
            ciphertext: row.ciphertext,
            iv: row.iv,
            senderPublicKey: parsedPub,
            encryptionVersion: 'ecdh-p256-aesgcm-v1',
            messageType: 'file',
            replyToId: row.reply_to_id || null,
            editedAt: null,
            deletedForEveryone: false,
            deliveredAt: null,
            readAt: null,
            isViewOnce: Boolean(row.is_view_once),
            createdAt: nowIso,
            attachment: {
              id: attId,
              encryptedMeta: row.encrypted_meta,
              encryptedMetaIv: row.encrypted_meta_iv,
              mimeCategory: row.mime_category,
              fileSizeBytes: finalSize,
              sha256Ciphertext: sha256Ciphertext || '',
              isLargeLink: true,
              downloadToken: token,
              linkExpiresAt,
              downloadUrl: `/d/${token}?download=1`,
            },
          },
        });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Unable to finalize large file upload.',
        });
      }
    }
  );

  router.delete(
    '/attachments/large/:uploadId',
    requireAuth,
    verifyCookieCsrf,
    async (req: AuthedRequest, res) => {
      const uploadId = String(req.params.uploadId || '').trim();
      const row = db
        .prepare('SELECT id, uploader_id, b2_file_id, status FROM large_uploads WHERE id = ?')
        .get(uploadId) as
        | { id: string; uploader_id: string; b2_file_id: string; status: string }
        | undefined;
      if (!row || row.uploader_id !== req.userId!) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }
      if (row.status === 'uploading' && row.b2_file_id && isB2Configured()) {
        await cancelB2LargeFile(row.b2_file_id).catch(() => undefined);
      }
      db.prepare("UPDATE large_uploads SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        uploadId
      );
      res.json({ ok: true });
    }
  );

  return router;
}
