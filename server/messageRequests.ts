import crypto from 'node:crypto';
import express from 'express';
import { db } from './db.ts';
import { type AuthedRequest, isBlockedBetween, rateLimit, requireAuth } from './auth.ts';
import { isGroupPairKey } from './groups.ts';

export type MessageRequestState = 'accepted' | 'request' | 'declined' | 'blocked';

export function checkMessageRequestSendGate(
  conversationId: string,
  senderId: string,
  options: { isAttachment?: boolean; isCall?: boolean } = {}
): { allowed: boolean; status?: number; error?: string; requestState: MessageRequestState } {
  const conv = db
    .prepare('SELECT participant_pair_key, request_state, requested_by FROM conversations WHERE id = ?')
    .get(conversationId) as
    | { participant_pair_key?: string | null; request_state?: string; requested_by?: string | null }
    | undefined;
  if (!conv) {
    return { allowed: false, status: 404, error: 'Conversation not found.', requestState: 'blocked' };
  }
  if (isGroupPairKey(conv.participant_pair_key)) {
    return { allowed: true, requestState: 'accepted' };
  }

  const state = (conv.request_state || 'accepted') as MessageRequestState;
  const members = db
    .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
    .all(conversationId) as Array<{ user_id: string }>;
  const peer = members.find((m) => m.user_id !== senderId);
  if (!peer) {
    return { allowed: true, requestState: 'accepted' }; // self chat
  }

  if (isBlockedBetween(senderId, peer.user_id) || state === 'blocked' || state === 'declined') {
    return {
      allowed: false,
      status: 403,
      error: 'Unable to send messages to this user.',
      requestState: 'blocked',
    };
  }

  // If recipient already replied in this thread, auto-accept.
  if (state === 'request') {
    if (conv.requested_by !== senderId) {
      db.prepare(
        "UPDATE conversations SET request_state = 'accepted', request_updated_at = ? WHERE id = ?"
      ).run(new Date().toISOString(), conversationId);
      return { allowed: true, requestState: 'accepted' };
    }
    if (options.isCall) {
      return {
        allowed: false,
        status: 403,
        error: 'Calls are disabled until your message request is accepted.',
        requestState: 'request',
      };
    }
    if (options.isAttachment) {
      return {
        allowed: false,
        status: 403,
        error: 'Media and files are disabled until your message request is accepted.',
        requestState: 'request',
      };
    }
    const existingCount = db
      .prepare('SELECT COUNT(*) AS cnt FROM messages WHERE conversation_id = ? AND sender_id = ?')
      .get(conversationId, senderId) as { cnt: number };
    if ((existingCount?.cnt || 0) >= 1) {
      return {
        allowed: false,
        status: 403,
        error: 'Message request pending — wait for the recipient to accept before sending more.',
        requestState: 'request',
      };
    }
  }

  return { allowed: true, requestState: state };
}

export function createMessageRequestsRouter() {
  const router = express.Router();

  router.get('/requests', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.userId!;
    const rows = db
      .prepare(
        `SELECT c.id, c.updated_at, c.requested_by, c.request_state, c.request_updated_at,
                p.id AS peer_id, p.username AS peer_username, p.display_name AS peer_display_name,
                p.avatar_url AS peer_avatar_url,
                (SELECT m.id FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at ASC LIMIT 1) AS first_msg_id,
                (SELECT m.ciphertext FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at ASC LIMIT 1) AS first_ciphertext,
                (SELECT m.iv FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at ASC LIMIT 1) AS first_iv,
                (SELECT m.sender_public_key FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at ASC LIMIT 1) AS first_sender_pub,
                (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at ASC LIMIT 1) AS first_created_at
         FROM conversations c
         JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = ?
         JOIN profiles p ON p.id = c.requested_by
         WHERE c.request_state = 'request'
           AND c.requested_by IS NOT NULL
           AND c.requested_by <> ?
           AND NOT EXISTS (
             SELECT 1 FROM blocked_users b
             WHERE (b.blocker_id = ? AND b.blocked_id = c.requested_by)
                OR (b.blocker_id = c.requested_by AND b.blocked_id = ?)
           )
         ORDER BY c.updated_at DESC
         LIMIT 50`
      )
      .all(userId, userId, userId, userId) as Array<Record<string, any>>;

    const requests = rows.map((r) => {
      let senderPublicKey: JsonWebKey = {};
      try {
        senderPublicKey = JSON.parse(String(r.first_sender_pub || '{}'));
      } catch {
        senderPublicKey = {};
      }
      return {
        conversationId: r.id,
        updatedAt: r.updated_at,
        peer: {
          id: r.peer_id,
          username: r.peer_username,
          displayName: r.peer_display_name || r.peer_username,
          avatarUrl: r.peer_avatar_url || null,
        },
        firstMessage: r.first_msg_id
          ? {
              id: r.first_msg_id,
              ciphertext: r.first_ciphertext,
              iv: r.first_iv,
              senderPublicKey,
              createdAt: r.first_created_at,
            }
          : null,
      };
    });

    res.json({ requests, count: requests.length });
  });

  router.post(
    '/conversations/:id/request/accept',
    requireAuth,
    rateLimit('req_accept', 60, 60_000),
    (req: AuthedRequest, res) => {
      const convId = String(req.params.id || '').trim();
      const userId = req.userId!;
      const conv = db
        .prepare(
          `SELECT c.id, c.request_state, c.requested_by
           FROM conversations c
           JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = ?
           WHERE c.id = ?`
        )
        .get(userId, convId) as
        | { id: string; request_state?: string; requested_by?: string | null }
        | undefined;
      if (!conv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      if (conv.requested_by === userId) {
        res.status(403).json({ error: 'Only the recipient can accept a message request.' });
        return;
      }
      const now = new Date().toISOString();
      db.prepare(
        "UPDATE conversations SET request_state = 'accepted', request_updated_at = ?, updated_at = ? WHERE id = ?"
      ).run(now, now, convId);
      res.json({ ok: true, requestState: 'accepted' });
    }
  );

  router.post(
    '/conversations/:id/request/decline',
    requireAuth,
    rateLimit('req_decline', 60, 60_000),
    (req: AuthedRequest, res) => {
      const convId = String(req.params.id || '').trim();
      const userId = req.userId!;
      const conv = db
        .prepare(
          `SELECT c.id, c.requested_by
           FROM conversations c
           JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = ?
           WHERE c.id = ?`
        )
        .get(userId, convId) as { id: string; requested_by?: string | null } | undefined;
      if (!conv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      const now = new Date().toISOString();
      db.exec('BEGIN');
      try {
        db.prepare(
          "UPDATE conversations SET request_state = 'blocked', request_updated_at = ? WHERE id = ?"
        ).run(now, convId);
        if (conv.requested_by && conv.requested_by !== userId) {
          db.prepare(
            `INSERT OR IGNORE INTO blocked_users (id, blocker_id, blocked_id, created_at)
             VALUES (?, ?, ?, ?)`
          ).run(crypto.randomUUID(), userId, conv.requested_by, now);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      res.json({ ok: true, requestState: 'blocked' });
    }
  );

  return router;
}
