/**
 * Round 36: group chats (up to 50 members) - no new database tables.
 *
 * - A group is a normal row in `conversations` with participant_pair_key = `group:<uuid>`.
 * - Members are normal rows in `conversation_members` (joined_at = when they joined).
 * - Group metadata (name, admins, key generations) is ONE row in `platform_settings`,
 *   key `group_meta:<conversationId>` (already synced to Cloud SQL).
 *
 * E2EE: every group has its own ECDH P-256 key pair per "generation". The private key is created on the
 * creator's / admin's device and stored here ONLY wrapped (AES-GCM with the pairwise ECDH key between the
 * wrapping member and each member). The server never sees it. Messages are encrypted with
 * (groupPriv, groupPub) using the same functions as 1-to-1 chats; `senderPublicKey` = that generation's
 * public key. Every membership change (add / remove / leave) creates a new generation, so removed members
 * can't read new messages and new members can't read old ones (they also only receive messages sent after
 * they joined).
 */
import crypto from 'node:crypto';
import type { Router, Response } from 'express';
import { db } from './db.ts';
import { requireAuth, rateLimit, isBlockedBetween, type AuthedRequest } from './auth.ts';
import { sendToUser } from './ws.ts';
import {
  persistConversationToCloud,
  persistPlatformSettingKeyToCloudBg,
  removeConversationMemberFromCloud,
} from './cloudSync.ts';

export const GROUP_MAX_MEMBERS = 50;
export const GROUP_KEY_PREFIX = 'group:';
const META_PREFIX = 'group_meta:';
const MAX_NAME = 60;
const MAX_GENERATIONS = 200;

export interface WrappedKey {
  c: string; // AES-GCM ciphertext (base64) of the group private JWK
  i: string; // IV (base64)
}

export interface GroupKeyGeneration {
  gen: number;
  pub: JsonWebKey;
  by: string; // user id that wrapped the key
  byPub: JsonWebKey; // that user's identity public key (to unwrap: ECDH(myPriv, byPub))
  createdAt: string;
  wrapped: Record<string, WrappedKey>; // userId -> wrapped private key
}

export interface GroupInvite {
  token: string;
  createdAt: string;
  by: string;
}

export interface GroupJoinRequest {
  userId: string;
  at: string;
}

export interface GroupMeta {
  v: 1;
  name: string;
  avatarUrl: string | null;
  createdBy: string;
  createdAt: string;
  admins: string[];
  keys: GroupKeyGeneration[];
  /** Round 41: the owner (Telegram "creator"). Missing on older groups -> createdBy. */
  owner?: string;
  /** Round 41: shareable invite link (null / missing = no link). */
  invite?: GroupInvite | null;
  /** Round 41: when true, people who open the link wait for an admin to tap Approve. */
  approveJoins?: boolean;
  /** Round 41: people who opened the invite link and wait for an admin device to wrap the next key. */
  pending?: GroupJoinRequest[];
  /** Round 43: admin-written greeting; an admin device posts "@new_member <welcome>" (E2EE) on every join. */
  welcome?: string;
}

const INVITE_PREFIX = 'group_invite:';
const PENDING_MAX = 100;
const PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The owner: stored owner if still a member, else the creator if still a member, else the first admin. */
export function groupOwnerId(meta: GroupMeta, memberIds?: string[]): string {
  const owner = meta.owner || meta.createdBy;
  if (!memberIds || memberIds.includes(owner)) return owner;
  return meta.admins.find((id) => memberIds.includes(id)) || memberIds[0] || owner;
}

function prunePending(meta: GroupMeta, memberIds: string[]): void {
  const now = Date.now();
  const seen = new Set<string>();
  meta.pending = (meta.pending || []).filter((p) => {
    if (!p || typeof p.userId !== 'string' || seen.has(p.userId) || memberIds.includes(p.userId)) return false;
    const t = Date.parse(p.at);
    if (!Number.isFinite(t) || now - t > PENDING_TTL_MS) return false;
    seen.add(p.userId);
    return true;
  }).slice(-PENDING_MAX);
}

export function isGroupPairKey(pairKey: string | null | undefined): boolean {
  return typeof pairKey === 'string' && pairKey.startsWith(GROUP_KEY_PREFIX);
}

export function isGroupConversation(conversationId: string): boolean {
  const row = db.prepare('SELECT participant_pair_key FROM conversations WHERE id = ?').get(conversationId) as
    | { participant_pair_key: string }
    | undefined;
  return isGroupPairKey(row?.participant_pair_key);
}

export function getGroupMeta(conversationId: string): GroupMeta | null {
  const row = db.prepare('SELECT value FROM platform_settings WHERE key = ?').get(`${META_PREFIX}${conversationId}`) as
    | { value: string }
    | undefined;
  if (!row) return null;
  try {
    const meta = JSON.parse(row.value) as GroupMeta;
    if (!meta || !Array.isArray(meta.keys) || !Array.isArray(meta.admins)) return null;
    return meta;
  } catch {
    return null;
  }
}

function saveGroupMeta(conversationId: string, meta: GroupMeta): void {
  const key = `${META_PREFIX}${conversationId}`;
  db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(key, JSON.stringify(meta), new Date().toISOString());
  persistPlatformSettingKeyToCloudBg(key);
}

export function getGroupMemberIds(conversationId: string): string[] {
  return (
    db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?').all(conversationId) as {
      user_id: string;
    }[]
  ).map((r) => r.user_id);
}

/** All other members (for WebSocket fan-out). */
export function otherMemberIds(conversationId: string, userId: string): string[] {
  return getGroupMemberIds(conversationId).filter((id) => id !== userId);
}

export function getMemberJoinedAt(conversationId: string, userId: string): string | null {
  const row = db
    .prepare('SELECT joined_at FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .get(conversationId, userId) as { joined_at: string } | undefined;
  return row?.joined_at || null;
}

// ----------------------------------------------------------------------------- validation helpers

function isB64(s: unknown, max: number): s is string {
  return typeof s === 'string' && s.length > 0 && s.length <= max && /^[A-Za-z0-9+/=_-]+$/.test(s);
}

function cleanEcPublicJwk(v: unknown): JsonWebKey | null {
  if (!v || typeof v !== 'object') return null;
  const j = v as Record<string, unknown>;
  if (j.kty !== 'EC' || j.crv !== 'P-256' || !isB64(j.x, 64) || !isB64(j.y, 64) || 'd' in j) return null;
  return { kty: 'EC', crv: 'P-256', x: j.x as string, y: j.y as string, ext: true };
}

function sameJwk(a: JsonWebKey | null | undefined, b: JsonWebKey | null | undefined): boolean {
  return Boolean(a && b && a.x === b.x && a.y === b.y);
}

function getIdentityPublicKey(userId: string): JsonWebKey | null {
  const row = db.prepare('SELECT public_key_jwk FROM encryption_public_keys WHERE user_id = ?').get(userId) as
    | { public_key_jwk: string }
    | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.public_key_jwk) as JsonWebKey;
  } catch {
    return null;
  }
}

/**
 * Validates a new key generation from the client: {pub, byPub, wrapped:{userId:{c,i}}}.
 * `wrapped` must contain EXACTLY the given member ids.
 */
function parseKeyBundle(
  body: unknown,
  memberIds: string[],
  userId: string
): { ok: true; pub: JsonWebKey; byPub: JsonWebKey; wrapped: Record<string, WrappedKey> } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Missing group key bundle.' };
  const b = body as Record<string, unknown>;
  const pub = cleanEcPublicJwk(b.pub);
  const byPub = cleanEcPublicJwk(b.byPub);
  if (!pub || !byPub) return { ok: false, error: 'Invalid group key.' };
  const myKey = getIdentityPublicKey(userId);
  if (!myKey || !sameJwk(myKey, byPub)) {
    return { ok: false, error: 'Your encryption key changed. Reload the app and try again.' };
  }
  if (!b.wrapped || typeof b.wrapped !== 'object') return { ok: false, error: 'Invalid group key bundle.' };
  const w = b.wrapped as Record<string, unknown>;
  const keys = Object.keys(w);
  const want = new Set(memberIds);
  if (keys.length !== want.size || !keys.every((k) => want.has(k))) {
    return { ok: false, error: 'The group key must be shared with every member.' };
  }
  const wrapped: Record<string, WrappedKey> = {};
  for (const k of keys) {
    const e = w[k] as Record<string, unknown> | null;
    if (!e || !isB64(e.c, 4096) || !isB64(e.i, 64)) return { ok: false, error: 'Invalid wrapped group key.' };
    wrapped[k] = { c: e.c as string, i: e.i as string };
  }
  return { ok: true, pub, byPub, wrapped };
}

const MAX_WELCOME = 500;
/** Round 43: welcome text - keeps line breaks, drops other control chars; '' turns it off. */
function cleanWelcome(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (s.length > MAX_WELCOME) return null;
  return s;
}

function cleanName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (!s || s.length > MAX_NAME) return null;
  return s;
}

// ----------------------------------------------------------------------------- public views

interface MemberView {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  publicKeyJwk: JsonWebKey | null;
  isAdmin: boolean;
  isOwner: boolean;
  joinedAt: string;
}

export function getGroupMembersView(conversationId: string, meta: GroupMeta): MemberView[] {
  const rows = db
    .prepare(
      `SELECT cm.user_id, cm.joined_at, p.username, p.display_name, p.avatar_url, pk.public_key_jwk
       FROM conversation_members cm
       JOIN profiles p ON p.id = cm.user_id
       LEFT JOIN encryption_public_keys pk ON pk.user_id = cm.user_id
       WHERE cm.conversation_id = ?
       ORDER BY cm.joined_at ASC`
    )
    .all(conversationId) as {
    user_id: string;
    joined_at: string;
    username: string;
    display_name: string;
    avatar_url: string | null;
    public_key_jwk: string | null;
  }[];
  const admins = new Set(meta.admins);
  const ownerId = groupOwnerId(meta, rows.map((r) => r.user_id));
  return rows.map((r) => {
    let jwk: JsonWebKey | null = null;
    try {
      jwk = r.public_key_jwk ? (JSON.parse(r.public_key_jwk) as JsonWebKey) : null;
    } catch {
      jwk = null;
    }
    return {
      id: r.user_id,
      username: r.username,
      displayName: r.display_name || r.username,
      avatarUrl: r.avatar_url || null,
      publicKeyJwk: jwk,
      isAdmin: admins.has(r.user_id) || r.user_id === ownerId,
      isOwner: r.user_id === ownerId,
      joinedAt: r.joined_at,
    };
  });
}

/** What one member may see: name, admins, members and ONLY their own wrapped keys. */
export function buildGroupViewForUser(conversationId: string, userId: string, meta?: GroupMeta | null) {
  const m = meta ?? getGroupMeta(conversationId);
  if (!m) return null;
  const members = getGroupMembersView(conversationId, m);
  const ownerId = groupOwnerId(m, members.map((x) => x.id));
  const isAdmin = m.admins.includes(userId) || userId === ownerId;
  let pending: { id: string; username: string; displayName: string; avatarUrl: string | null; at: string }[] | undefined;
  if (isAdmin) {
    pending = [];
    for (const p of m.pending || []) {
      if (members.some((x) => x.id === p.userId)) continue;
      const row = db
        .prepare('SELECT username, display_name, avatar_url FROM profiles WHERE id = ?')
        .get(p.userId) as { username: string; display_name: string; avatar_url: string | null } | undefined;
      if (!row) continue;
      pending.push({ id: p.userId, username: row.username, displayName: row.display_name || row.username, avatarUrl: row.avatar_url || null, at: p.at });
    }
  }
  return {
    name: m.name,
    avatarUrl: m.avatarUrl,
    createdBy: m.createdBy,
    createdAt: m.createdAt,
    ownerId,
    isOwner: userId === ownerId,
    isAdmin,
    // Invite link + join requests: admins only.
    invite: isAdmin ? (m.invite ? { token: m.invite.token, createdAt: m.invite.createdAt } : null) : undefined,
    approveJoins: isAdmin ? Boolean(m.approveJoins) : undefined,
    pending,
    welcome: isAdmin ? m.welcome || '' : undefined,
    memberCount: members.length,
    members,
    keys: m.keys
      .filter((k) => k.wrapped[userId])
      .map((k) => ({ gen: k.gen, pub: k.pub, byPub: k.byPub, by: k.by, wrapped: k.wrapped[userId] })),
    currentGen: m.keys.length ? m.keys[m.keys.length - 1].gen : 0,
  };
}

/** Synthetic `peer` so 1-to-1 code paths that read conv.peer never crash on a group. */
export function buildGroupPeer(conversationId: string, meta: GroupMeta) {
  const current = meta.keys[meta.keys.length - 1];
  return {
    id: `${GROUP_KEY_PREFIX}${conversationId}`,
    username: '',
    displayName: meta.name,
    userCode: '',
    bio: '',
    avatarUrl: meta.avatarUrl,
    accountStatus: 'active',
    isPrivate: false,
    isPremium: false,
    isOnline: false,
    lastSeenAt: null,
    createdAt: meta.createdAt,
    publicKeyJwk: current?.pub ?? null,
    fingerprint: null,
  };
}

function notifyGroupChanged(
  conversationId: string,
  userIds: string[],
  reason: string,
  targetUserId?: string
): void {
  for (const id of new Set(userIds)) {
    sendToUser(id, 'group:update', targetUserId ? { conversationId, reason, userId: targetUserId } : { conversationId, reason });
  }
}

// ----------------------------------------------------------------------------- routes

function requireGroupMember(req: AuthedRequest, res: Response): { convId: string; meta: GroupMeta } | null {
  const convId = String(req.params.id || '');
  if (!isGroupConversation(convId)) {
    res.status(404).json({ error: 'Group not found.' });
    return null;
  }
  const meta = getGroupMeta(convId);
  if (!meta) {
    res.status(404).json({ error: 'Group not found.' });
    return null;
  }
  if (!getMemberJoinedAt(convId, req.userId!)) {
    res.status(403).json({ error: 'You are not a member of this group.' });
    return null;
  }
  return { convId, meta };
}

function isGroupAdmin(meta: GroupMeta, convId: string, userId: string): boolean {
  return meta.admins.includes(userId) || groupOwnerId(meta, getGroupMemberIds(convId)) === userId;
}

function saveInviteIndex(token: string, convId: string): void {
  const key = `${INVITE_PREFIX}${token}`;
  db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(key, convId, new Date().toISOString());
  persistPlatformSettingKeyToCloudBg(key);
}

function dropInviteIndex(token: string): void {
  // A stale index row elsewhere is harmless: every lookup re-checks meta.invite.token.
  db.prepare('DELETE FROM platform_settings WHERE key = ?').run(`${INVITE_PREFIX}${token}`);
}

/** Group for an invite token, only while that token is the group's CURRENT link. */
function findGroupByInvite(token: string): { convId: string; meta: GroupMeta } | null {
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(token)) return null;
  const row = db.prepare('SELECT value FROM platform_settings WHERE key = ?').get(`${INVITE_PREFIX}${token}`) as
    | { value: string }
    | undefined;
  if (!row || !isGroupConversation(row.value)) return null;
  const meta = getGroupMeta(row.value);
  if (!meta || !meta.invite || meta.invite.token !== token) return null;
  return { convId: row.value, meta };
}

function addKeyGeneration(meta: GroupMeta, userId: string, bundle: { pub: JsonWebKey; byPub: JsonWebKey; wrapped: Record<string, WrappedKey> }): void {
  const gen = (meta.keys.length ? meta.keys[meta.keys.length - 1].gen : 0) + 1;
  meta.keys.push({ gen, pub: bundle.pub, by: userId, byPub: bundle.byPub, createdAt: new Date().toISOString(), wrapped: bundle.wrapped });
  if (meta.keys.length > MAX_GENERATIONS) meta.keys = meta.keys.slice(-MAX_GENERATIONS);
}

/** Former members don't need (and must not keep) access to any generation. */
function pruneWrappedKeys(meta: GroupMeta, memberIds: string[]): void {
  const keep = new Set(memberIds);
  for (const k of meta.keys) {
    for (const uid of Object.keys(k.wrapped)) {
      if (!keep.has(uid)) delete k.wrapped[uid];
    }
  }
  meta.keys = meta.keys.filter((k) => Object.keys(k.wrapped).length > 0 || k === meta.keys[meta.keys.length - 1]);
}

export function registerGroupRoutes(router: Router): void {
  // Create a group: { name, memberIds: string[], keyBundle: { pub, byPub, wrapped } }
  router.post('/groups', requireAuth, rateLimit('group_create', 20, 60 * 60 * 1000), async (req: AuthedRequest, res) => {
    try {
      const me = req.userId!;
      const body = (req.body || {}) as Record<string, unknown>;
      const name = cleanName(body.name);
      if (!name) {
        res.status(400).json({ error: `Group name is required (max ${MAX_NAME} characters).` });
        return;
      }
      const raw = Array.isArray(body.memberIds) ? body.memberIds : [];
      const others = [...new Set(raw.filter((x): x is string => typeof x === 'string' && x.length <= 64))].filter(
        (id) => id !== me
      );
      if (others.length < 1) {
        res.status(400).json({ error: 'Pick at least one person for the group.' });
        return;
      }
      if (others.length + 1 > GROUP_MAX_MEMBERS) {
        res.status(400).json({ error: `A group can have at most ${GROUP_MAX_MEMBERS} members.` });
        return;
      }
      for (const id of others) {
        if (id === 'companion-miko-001') {
          res.status(400).json({ error: 'Miko can not be added to groups.' });
          return;
        }
        const p = db.prepare("SELECT id, account_status FROM profiles WHERE id = ?").get(id) as
          | { id: string; account_status: string }
          | undefined;
        if (!p || (p.account_status && p.account_status !== 'active')) {
          res.status(400).json({ error: 'One of the selected people is not available.' });
          return;
        }
        if (isBlockedBetween(me, id)) {
          res.status(403).json({ error: 'You can not add someone you blocked or who blocked you.' });
          return;
        }
        if (!getIdentityPublicKey(id)) {
          res.status(400).json({ error: 'One of the selected people has not set up encryption yet.' });
          return;
        }
      }
      const memberIds = [me, ...others];
      const bundle = parseKeyBundle(body.keyBundle, memberIds, me);
      if (!bundle.ok) {
        res.status(400).json({ error: bundle.error });
        return;
      }

      const convId = crypto.randomUUID();
      const now = new Date().toISOString();
      const meta: GroupMeta = { v: 1, name, avatarUrl: null, createdBy: me, createdAt: now, admins: [me], keys: [], owner: me };
      addKeyGeneration(meta, me, bundle);

      const insertMember = db.prepare(
        'INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, joined_at, last_read_at) VALUES (?, ?, ?, ?, ?)'
      );
      db.exec('BEGIN');
      try {
        db.prepare('INSERT INTO conversations (id, participant_pair_key, created_at, updated_at) VALUES (?, ?, ?, ?)').run(
          convId,
          `${GROUP_KEY_PREFIX}${crypto.randomUUID()}`,
          now,
          now
        );
        for (const id of memberIds) insertMember.run(crypto.randomUUID(), convId, id, now, id === me ? now : null);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      saveGroupMeta(convId, meta);
      await persistConversationToCloud(convId).catch(() => {});
      notifyGroupChanged(convId, memberIds, 'created');
      res.status(201).json({ conversationId: convId, group: buildGroupViewForUser(convId, me, meta) });
    } catch (err) {
      console.error('[groups/create]', err);
      if (!res.headersSent) res.status(500).json({ error: 'Unable to create the group.' });
    }
  });

  router.get('/groups/:id', requireAuth, (req: AuthedRequest, res) => {
    const g = requireGroupMember(req, res);
    if (!g) return;
    res.json({ conversationId: g.convId, group: buildGroupViewForUser(g.convId, req.userId!, g.meta) });
  });

  // Rename (admins only): { name }  |  Round 43: welcome message (admins only): { welcome }
  router.patch('/groups/:id', requireAuth, rateLimit('group_edit', 60, 60 * 60 * 1000), (req: AuthedRequest, res) => {
    const g = requireGroupMember(req, res);
    if (!g) return;
    const body = (req.body || {}) as Record<string, unknown>;
    if (body.name === undefined && body.welcome !== undefined) {
      if (!isGroupAdmin(g.meta, g.convId, req.userId!)) {
        res.status(403).json({ error: 'Only group admins can change the welcome message.' });
        return;
      }
      const welcome = cleanWelcome(body.welcome);
      if (welcome === null) {
        res.status(400).json({ error: `The welcome message can be at most ${MAX_WELCOME} characters.` });
        return;
      }
      if (welcome) g.meta.welcome = welcome;
      else delete g.meta.welcome;
      saveGroupMeta(g.convId, g.meta);
      notifyGroupChanged(g.convId, g.meta.admins, 'welcome');
      res.json({ ok: true, group: buildGroupViewForUser(g.convId, req.userId!, g.meta) });
      return;
    }
    if (!isGroupAdmin(g.meta, g.convId, req.userId!)) {
      res.status(403).json({ error: 'Only group admins can change the group name.' });
      return;
    }
    const name = cleanName((req.body || {}).name);
    if (!name) {
      res.status(400).json({ error: `Group name is required (max ${MAX_NAME} characters).` });
      return;
    }
    g.meta.name = name;
    saveGroupMeta(g.convId, g.meta);
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), g.convId);
    void persistConversationToCloud(g.convId).catch(() => {});
    notifyGroupChanged(g.convId, getGroupMemberIds(g.convId), 'renamed');
    res.json({ ok: true, group: buildGroupViewForUser(g.convId, req.userId!, g.meta) });
  });

  // Add members (admins only): { userIds: string[], keyBundle } - bundle wrapped for ALL members after the add.
  router.post('/groups/:id/members', requireAuth, rateLimit('group_edit', 60, 60 * 60 * 1000), async (req: AuthedRequest, res) => {
    const g = requireGroupMember(req, res);
    if (!g) return;
    const me = req.userId!;
    if (!isGroupAdmin(g.meta, g.convId, me)) {
      res.status(403).json({ error: 'Only group admins can add people.' });
      return;
    }
    const current = getGroupMemberIds(g.convId);
    const raw = Array.isArray((req.body || {}).userIds) ? (req.body.userIds as unknown[]) : [];
    const add = [...new Set(raw.filter((x): x is string => typeof x === 'string' && x.length <= 64))].filter(
      (id) => !current.includes(id)
    );
    if (add.length === 0) {
      res.status(400).json({ error: 'Pick at least one new person.' });
      return;
    }
    if (current.length + add.length > GROUP_MAX_MEMBERS) {
      res.status(400).json({ error: `A group can have at most ${GROUP_MAX_MEMBERS} members.` });
      return;
    }
    for (const id of add) {
      const p = db.prepare('SELECT id FROM profiles WHERE id = ?').get(id);
      if (!p || id === 'companion-miko-001' || isBlockedBetween(me, id) || !getIdentityPublicKey(id)) {
        res.status(400).json({ error: 'One of the selected people can not be added.' });
        return;
      }
    }
    const after = [...current, ...add];
    const bundle = parseKeyBundle((req.body || {}).keyBundle, after, me);
    if (!bundle.ok) {
      res.status(400).json({ error: bundle.error });
      return;
    }
    const now = new Date().toISOString();
    const ins = db.prepare(
      'INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, joined_at, last_read_at) VALUES (?, ?, ?, ?, NULL)'
    );
    for (const id of add) ins.run(crypto.randomUUID(), g.convId, id, now);
    addKeyGeneration(g.meta, me, bundle);
    prunePending(g.meta, after);
    saveGroupMeta(g.convId, g.meta);
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, g.convId);
    await persistConversationToCloud(g.convId).catch(() => {});
    notifyGroupChanged(g.convId, after, (req.body || {}).fromRequests === true ? 'joined' : 'members');
    res.json({ ok: true, group: buildGroupViewForUser(g.convId, me, g.meta) });
  });

  // Remove a member (admin) or leave (self): body { keyBundle } wrapped for the REMAINING members.
  router.post('/groups/:id/members/:userId/remove', requireAuth, rateLimit('group_edit', 60, 60 * 60 * 1000), async (req: AuthedRequest, res) => {
    const g = requireGroupMember(req, res);
    if (!g) return;
    const me = req.userId!;
    const target = String(req.params.userId || '');
    const isLeave = target === me;
    const current = getGroupMemberIds(g.convId);
    const ownerId = groupOwnerId(g.meta, current);
    if (!isLeave) {
      if (!isGroupAdmin(g.meta, g.convId, me)) {
        res.status(403).json({ error: 'Only group admins can remove people.' });
        return;
      }
      // Telegram rules: nobody removes the owner; only the owner removes admins.
      if (target === ownerId) {
        res.status(403).json({ error: 'The group owner can not be removed.' });
        return;
      }
      if (g.meta.admins.includes(target) && me !== ownerId) {
        res.status(403).json({ error: 'Only the group owner can remove an admin.' });
        return;
      }
    }
    if (!current.includes(target)) {
      res.status(404).json({ error: 'That person is not in this group.' });
      return;
    }
    const remaining = current.filter((id) => id !== target);
    if (remaining.length > 0) {
      const bundle = parseKeyBundle((req.body || {}).keyBundle, remaining, me);
      if (!bundle.ok) {
        res.status(400).json({ error: bundle.error });
        return;
      }
      addKeyGeneration(g.meta, me, bundle);
    }
    db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(g.convId, target);
    removeConversationMemberFromCloud(g.convId, target);
    g.meta.admins = g.meta.admins.filter((id) => id !== target && remaining.includes(id));
    if (target === ownerId && remaining.length > 0) {
      // The owner left: ownership passes to the longest-serving admin, else the oldest member.
      const next = g.meta.admins[0] || remaining[0];
      g.meta.owner = next;
      if (!g.meta.admins.includes(next)) g.meta.admins.unshift(next);
    } else if (!g.meta.owner) {
      g.meta.owner = ownerId;
    }
    if (g.meta.admins.length === 0 && remaining.length > 0) {
      g.meta.admins = [remaining[0]]; // oldest remaining member becomes admin
    }
    pruneWrappedKeys(g.meta, remaining);
    prunePending(g.meta, remaining);
    saveGroupMeta(g.convId, g.meta);
    const now = new Date().toISOString();
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, g.convId);
    await persistConversationToCloud(g.convId).catch(() => {});
    notifyGroupChanged(g.convId, [...remaining, target], isLeave ? 'left' : 'removed', target);
    res.json({ ok: true });
  });

  // Make / remove admin (admins only): { userId, admin: boolean }
  router.post('/groups/:id/admins', requireAuth, rateLimit('group_edit', 60, 60 * 60 * 1000), (req: AuthedRequest, res) => {
    const g = requireGroupMember(req, res);
    if (!g) return;
    const me = req.userId!;
    const target = String((req.body || {}).userId || '');
    const makeAdmin = (req.body || {}).admin === true;
    const memberIds = getGroupMemberIds(g.convId);
    const ownerId = groupOwnerId(g.meta, memberIds);
    // Only the owner appoints / dismisses admins; an admin may step down on their own.
    const selfStepDown = target === me && !makeAdmin && g.meta.admins.includes(me);
    if (me !== ownerId && !selfStepDown) {
      res.status(403).json({ error: 'Only the group owner can change admins.' });
      return;
    }
    if (target === ownerId) {
      res.status(400).json({ error: 'The owner is always an admin.' });
      return;
    }
    if (!memberIds.includes(target)) {
      res.status(404).json({ error: 'That person is not in this group.' });
      return;
    }
    if (!g.meta.owner) g.meta.owner = ownerId;
    const set = new Set(g.meta.admins);
    set.add(ownerId);
    if (makeAdmin) set.add(target);
    else set.delete(target);
    if (set.size === 0) {
      res.status(400).json({ error: 'A group needs at least one admin.' });
      return;
    }
    g.meta.admins = [...set];
    saveGroupMeta(g.convId, g.meta);
    notifyGroupChanged(g.convId, getGroupMemberIds(g.convId), 'admins');
    res.json({ ok: true, group: buildGroupViewForUser(g.convId, me, g.meta) });
  });

  // ---------------------------------------------------------------- Round 41: invite link
  // { action: 'reset' | 'revoke' | 'approval', approveJoins?: boolean } - admins (owner included).
  router.post('/groups/:id/invite', requireAuth, rateLimit('group_invite', 30, 60 * 60 * 1000), (req: AuthedRequest, res) => {
    const g = requireGroupMember(req, res);
    if (!g) return;
    const me = req.userId!;
    if (!isGroupAdmin(g.meta, g.convId, me)) {
      res.status(403).json({ error: 'Only group admins can manage the invite link.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const action = String(body.action || '');
    if (action === 'reset') {
      if (g.meta.invite) dropInviteIndex(g.meta.invite.token);
      const token = crypto.randomBytes(12).toString('base64url');
      g.meta.invite = { token, createdAt: new Date().toISOString(), by: me };
      saveInviteIndex(token, g.convId);
    } else if (action === 'revoke') {
      if (g.meta.invite) dropInviteIndex(g.meta.invite.token);
      g.meta.invite = null;
    } else if (action === 'approval') {
      g.meta.approveJoins = body.approveJoins === true;
    } else {
      res.status(400).json({ error: 'Unknown action.' });
      return;
    }
    saveGroupMeta(g.convId, g.meta);
    // Other admins refresh their sheet (members only get a harmless refresh).
    notifyGroupChanged(g.convId, g.meta.admins, 'invite');
    res.json({ ok: true, group: buildGroupViewForUser(g.convId, me, g.meta) });
  });

  // Decline a join request (admins).
  router.post('/groups/:id/requests/:userId/decline', requireAuth, rateLimit('group_edit', 60, 60 * 60 * 1000), (req: AuthedRequest, res) => {
    const g = requireGroupMember(req, res);
    if (!g) return;
    const me = req.userId!;
    if (!isGroupAdmin(g.meta, g.convId, me)) {
      res.status(403).json({ error: 'Only group admins can answer join requests.' });
      return;
    }
    const target = String(req.params.userId || '');
    g.meta.pending = (g.meta.pending || []).filter((p) => p.userId !== target);
    saveGroupMeta(g.convId, g.meta);
    notifyGroupChanged(g.convId, g.meta.admins, 'requests');
    sendToUser(target, 'group:join', { conversationId: g.convId, status: 'declined' });
    res.json({ ok: true, group: buildGroupViewForUser(g.convId, me, g.meta) });
  });

  // Preview a link (signed-in users): name, photo, member count and MY status.
  router.get('/group-invites/:token', requireAuth, rateLimit('group_join_view', 120, 60 * 60 * 1000), (req: AuthedRequest, res) => {
    const found = findGroupByInvite(String(req.params.token || ''));
    if (!found) {
      res.status(404).json({ error: 'This invite link was reset or revoked by the group admins.' });
      return;
    }
    const me = req.userId!;
    const memberIds = getGroupMemberIds(found.convId);
    const isMember = memberIds.includes(me);
    const isPending = !isMember && (found.meta.pending || []).some((p) => p.userId === me);
    res.json({
      group: {
        name: found.meta.name,
        avatarUrl: found.meta.avatarUrl,
        memberCount: memberIds.length,
        full: memberIds.length >= GROUP_MAX_MEMBERS,
        approveJoins: Boolean(found.meta.approveJoins),
      },
      status: isMember ? 'member' : isPending ? 'pending' : 'none',
      conversationId: isMember ? found.convId : undefined,
    });
  });

  // Ask to join. The server can't add anyone by itself (it never has the group key): it records the
  // request and pings the admins; the first online admin device wraps a new key generation that
  // includes this person (automatically, unless the group asks admins to approve each request).
  router.post('/group-invites/:token/join', requireAuth, rateLimit('group_join', 20, 60 * 60 * 1000), (req: AuthedRequest, res) => {
    const found = findGroupByInvite(String(req.params.token || ''));
    if (!found) {
      res.status(404).json({ error: 'This invite link was reset or revoked by the group admins.' });
      return;
    }
    const me = req.userId!;
    const { convId, meta } = found;
    const memberIds = getGroupMemberIds(convId);
    if (memberIds.includes(me)) {
      res.json({ status: 'member', conversationId: convId });
      return;
    }
    if (me === 'companion-miko-001') {
      res.status(400).json({ error: 'Miko can not join groups.' });
      return;
    }
    const p = db.prepare('SELECT account_status FROM profiles WHERE id = ?').get(me) as { account_status: string } | undefined;
    if (!p || (p.account_status && p.account_status !== 'active')) {
      res.status(403).json({ error: 'Your account can not join groups right now.' });
      return;
    }
    if (memberIds.length >= GROUP_MAX_MEMBERS) {
      res.status(400).json({ error: `This group is full (${GROUP_MAX_MEMBERS} members).` });
      return;
    }
    if (!getIdentityPublicKey(me)) {
      res.status(400).json({ error: 'Encryption is still being set up on your account. Open your chats once and try again.' });
      return;
    }
    const ownerId = groupOwnerId(meta, memberIds);
    if (isBlockedBetween(me, ownerId)) {
      res.status(403).json({ error: 'You can not join this group.' });
      return;
    }
    prunePending(meta, memberIds);
    if (!(meta.pending || []).some((x) => x.userId === me)) {
      if ((meta.pending || []).length >= PENDING_MAX) {
        res.status(429).json({ error: 'This group has too many open join requests. Try again later.' });
        return;
      }
      meta.pending = [...(meta.pending || []), { userId: me, at: new Date().toISOString() }];
      saveGroupMeta(convId, meta);
    }
    const admins = [...new Set([...meta.admins, ownerId])].filter((id) => memberIds.includes(id));
    notifyGroupChanged(convId, admins, 'join_request', me);
    res.json({ status: 'pending', approveJoins: Boolean(meta.approveJoins) });
  });

  // Withdraw my own request.
  router.post('/group-invites/:token/cancel', requireAuth, rateLimit('group_join', 20, 60 * 60 * 1000), (req: AuthedRequest, res) => {
    const found = findGroupByInvite(String(req.params.token || ''));
    if (!found) {
      res.json({ ok: true });
      return;
    }
    const me = req.userId!;
    const before = (found.meta.pending || []).length;
    found.meta.pending = (found.meta.pending || []).filter((x) => x.userId !== me);
    if (found.meta.pending.length !== before) {
      saveGroupMeta(found.convId, found.meta);
      notifyGroupChanged(found.convId, found.meta.admins, 'requests');
    }
    res.json({ ok: true });
  });
}

/** Group photo (admins only). Returns an error message or null on success. */
export function canEditGroup(conversationId: string, userId: string): { ok: true } | { ok: false; status: number; error: string } {
  if (!isGroupConversation(conversationId)) return { ok: false, status: 404, error: 'Group not found.' };
  const meta = getGroupMeta(conversationId);
  if (!meta) return { ok: false, status: 404, error: 'Group not found.' };
  if (!getMemberJoinedAt(conversationId, userId)) return { ok: false, status: 403, error: 'You are not a member of this group.' };
  if (!isGroupAdmin(meta, conversationId, userId)) return { ok: false, status: 403, error: 'Only group admins can change the group photo.' };
  return { ok: true };
}

export function setGroupAvatar(conversationId: string, avatarUrl: string | null): void {
  const meta = getGroupMeta(conversationId);
  if (!meta) return;
  meta.avatarUrl = avatarUrl;
  saveGroupMeta(conversationId, meta);
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), conversationId);
  notifyGroupChanged(conversationId, getGroupMemberIds(conversationId), 'photo');
}
