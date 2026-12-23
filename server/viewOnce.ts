import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { deleteFileVersionFromB2, isB2Configured } from './b2.ts';
import { UPLOADS_DIR, db } from './db.ts';
import { type AuthedRequest, rateLimit, requireAuth, verifyCookieCsrf } from './auth.ts';

async function purgeAttachmentMedia(messageId: string): Promise<void> {
  const atts = db
    .prepare(
      'SELECT id, storage_path, b2_file_id, b2_file_name FROM attachments WHERE message_id = ?'
    )
    .all(messageId) as Array<{
      id: string;
      storage_path: string;
      b2_file_id: string | null;
      b2_file_name: string | null;
    }>;

  for (const att of atts) {
    if (att.b2_file_id && att.b2_file_name && isB2Configured()) {
      await deleteFileVersionFromB2(att.b2_file_id, att.b2_file_name).catch(() => undefined);
    }
    if (att.storage_path) {
      const resolved = path.resolve(UPLOADS_DIR, att.storage_path);
      if (resolved.startsWith(path.resolve(UPLOADS_DIR) + path.sep)) {
        try {
          if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
        } catch {
          // ignore local unlink failure
        }
      }
    }
    db.prepare(
      `UPDATE attachments
       SET storage_provider = 'purged', b2_file_id = NULL, b2_file_name = NULL, b2_download_url = NULL, storage_path = ''
       WHERE id = ?`
    ).run(att.id);
    db.prepare('DELETE FROM large_file_links WHERE attachment_id = ?').run(att.id);
  }
}

export function createViewOnceRouter() {
  const router = express.Router();

  // Atomically marks a view-once message opened. Second attempt is rejected server-side with 410.
  router.post(
    '/messages/:messageId/view-once/open',
    requireAuth,
    verifyCookieCsrf,
    rateLimit('view_once_open', 60, 60_000),
    (req: AuthedRequest, res) => {
      const msgId = String(req.params.messageId || '').trim();
      const userId = req.userId!;

      const msg = db
        .prepare(
          `SELECT m.id, m.conversation_id, m.sender_id, m.is_view_once, m.view_once_opened_at
           FROM messages m
           JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
           WHERE m.id = ?`
        )
        .get(userId, msgId) as
        | {
            id: string;
            conversation_id: string;
            sender_id: string;
            is_view_once: number;
            view_once_opened_at: string | null;
          }
        | undefined;

      if (!msg) {
        res.status(404).json({ error: 'Message not found.' });
        return;
      }
      if (!msg.is_view_once) {
        res.status(400).json({ error: 'Not a view-once message.' });
        return;
      }
      if (msg.sender_id === userId) {
        res.status(403).json({ error: 'Senders cannot reopen their own view-once media.' });
        return;
      }

      const now = new Date().toISOString();
      const result = db
        .prepare(
          `UPDATE messages
           SET view_once_opened_at = ?, view_once_opened_by = ?
           WHERE id = ? AND is_view_once = 1 AND view_once_opened_at IS NULL`
        )
        .run(now, userId, msgId);

      if (result.changes !== 1) {
        res.status(410).json({ error: 'This view-once message has already been opened.' });
        return;
      }

      res.json({ ok: true, openedAt: now });
    }
  );

  // Immediately purges the file from B2/disk after the recipient closes the view-once viewer.
  router.post(
    '/messages/:messageId/view-once/close',
    requireAuth,
    verifyCookieCsrf,
    async (req: AuthedRequest, res) => {
      const msgId = String(req.params.messageId || '').trim();
      const userId = req.userId!;
      const msg = db
        .prepare(
          `SELECT m.id, m.is_view_once, m.view_once_opened_at
           FROM messages m
           JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
           WHERE m.id = ?`
        )
        .get(userId, msgId) as
        | { id: string; is_view_once: number; view_once_opened_at: string | null }
        | undefined;

      if (!msg || !msg.is_view_once) {
        res.status(404).json({ error: 'Message not found.' });
        return;
      }
      await purgeAttachmentMedia(msgId);
      res.json({ ok: true, purged: true });
    }
  );

  return router;
}
