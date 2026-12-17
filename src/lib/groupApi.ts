/**
 * Round 36: group chat API calls. Every membership change creates a fresh group key generation on THIS device,
 * wrapped for exactly the members that will be in the group afterwards (see server/groups.ts).
 */
import { apiRequest } from './api.ts';
import { createGroupKeyBundle, ingestGroupInfo } from './groupKeys.ts';
import type { GroupInfo } from '../types/index.ts';

export const GROUP_MAX_MEMBERS = 50;

export interface MyKeys {
  userId: string;
  privateKeyJwk: JsonWebKey;
  publicKeyJwk: JsonWebKey;
  historicalPrivateKeys?: JsonWebKey[];
}

async function fetchPublicKey(userId: string): Promise<JsonWebKey | null> {
  try {
    const res = await apiRequest<{ publicKeyJwk?: JsonWebKey }>(`/keys/public/${encodeURIComponent(userId)}`);
    return res?.publicKeyJwk || null;
  } catch {
    return null;
  }
}

async function freshKeysFor(ids: string[], me: MyKeys): Promise<{ id: string; publicKeyJwk: JsonWebKey | null }[]> {
  return Promise.all(
    ids.map(async (id) => ({ id, publicKeyJwk: id === me.userId ? me.publicKeyJwk : await fetchPublicKey(id) }))
  );
}

function assertKeys(list: { id: string; publicKeyJwk: JsonWebKey | null }[]): void {
  if (list.some((m) => !m.publicKeyJwk)) {
    throw new Error('One of the people has not set up encryption yet (they need to open the app once).');
  }
}

export async function fetchGroup(conversationId: string, me: MyKeys): Promise<GroupInfo> {
  const res = await apiRequest<{ conversationId: string; group: GroupInfo }>(`/groups/${conversationId}`);
  await ingestGroupInfo(conversationId, res.group, me.privateKeyJwk, me.historicalPrivateKeys || []);
  return res.group;
}

export async function createGroup(me: MyKeys, name: string, memberIds: string[]): Promise<string> {
  const others = [...new Set(memberIds)].filter((id) => id !== me.userId);
  if (others.length === 0) throw new Error('Pick at least one person for the group.');
  if (others.length + 1 > GROUP_MAX_MEMBERS) throw new Error(`A group can have at most ${GROUP_MAX_MEMBERS} members.`);
  const members = await freshKeysFor([me.userId, ...others], me);
  assertKeys(members);
  const keyBundle = await createGroupKeyBundle(me.privateKeyJwk, me.publicKeyJwk, members);
  const res = await apiRequest<{ conversationId: string; group: GroupInfo }>('/groups', {
    method: 'POST',
    body: JSON.stringify({ name: name.trim(), memberIds: others, keyBundle }),
  });
  await ingestGroupInfo(res.conversationId, res.group, me.privateKeyJwk, me.historicalPrivateKeys || []);
  return res.conversationId;
}

/** Round 43: who actually got in, plus the group's welcome text (admins see it; '' = none). */
export interface AddMembersResult {
  added: { id: string; username: string }[];
  welcome: string;
}

export async function addGroupMembers(
  me: MyKeys,
  conversationId: string,
  userIds: string[],
  opts: { fromRequests?: boolean } = {}
): Promise<AddMembersResult> {
  const current = await fetchGroup(conversationId, me);
  const existing = current.members.map((m) => m.id);
  const add = [...new Set(userIds)].filter((id) => !existing.includes(id));
  if (add.length === 0) return { added: [], welcome: '' };
  if (existing.length + add.length > GROUP_MAX_MEMBERS) {
    throw new Error(`A group can have at most ${GROUP_MAX_MEMBERS} members.`);
  }
  const members = await freshKeysFor([...existing, ...add], me);
  assertKeys(members);
  const keyBundle = await createGroupKeyBundle(me.privateKeyJwk, me.publicKeyJwk, members);
  await apiRequest(`/groups/${conversationId}/members`, {
    method: 'POST',
    body: JSON.stringify({ userIds: add, keyBundle, fromRequests: opts.fromRequests === true }),
  });
  // Refresh = unwrap the new key generation, so a welcome sent right after is readable by the newcomers.
  const after = await fetchGroup(conversationId, me).catch(() => null);
  const src = after || current;
  const added = add
    .map((id) => (after?.members || []).find((m) => m.id === id))
    .filter((m): m is GroupInfo['members'][number] => Boolean(m))
    .map((m) => ({ id: m.id, username: m.username }));
  return { added, welcome: after ? (src.welcome || '').trim() : '' };
}

/** Round 43: admins set the welcome message ('' turns it off). */
export async function setGroupWelcome(conversationId: string, welcome: string): Promise<void> {
  await apiRequest(`/groups/${conversationId}`, { method: 'PATCH', body: JSON.stringify({ welcome }) });
}

/** Round 43: "{user}" in the text becomes the @mention(s); otherwise the mentions go first ("@sara Welcome!"). */
export function buildWelcomeText(welcome: string, usernames: string[]): string {
  const w = welcome.trim();
  if (!w || usernames.length === 0) return '';
  const tags = usernames.map((u) => `@${u}`).join(' ');
  return /\{user\}/i.test(w) ? w.replace(/\{user\}/gi, tags) : `${tags} ${w}`;
}

/** Remove someone (admin) or leave the group (targetId = me). */
export async function removeGroupMember(me: MyKeys, conversationId: string, targetId: string): Promise<void> {
  const current = await fetchGroup(conversationId, me);
  const remaining = current.members.map((m) => m.id).filter((id) => id !== targetId);
  let keyBundle: unknown = undefined;
  if (remaining.length > 0) {
    const members = await freshKeysFor(remaining, me);
    // Someone without a key can't receive the new generation; they'd lose access, so stop here.
    assertKeys(members);
    keyBundle = await createGroupKeyBundle(me.privateKeyJwk, me.publicKeyJwk, members);
  }
  await apiRequest(`/groups/${conversationId}/members/${encodeURIComponent(targetId)}/remove`, {
    method: 'POST',
    body: JSON.stringify({ keyBundle }),
  });
  if (targetId !== me.userId) await fetchGroup(conversationId, me).catch(() => {});
}

export async function renameGroup(conversationId: string, name: string): Promise<void> {
  await apiRequest(`/groups/${conversationId}`, { method: 'PATCH', body: JSON.stringify({ name: name.trim() }) });
}

export async function setGroupAdmin(conversationId: string, userId: string, admin: boolean): Promise<void> {
  await apiRequest(`/groups/${conversationId}/admins`, { method: 'POST', body: JSON.stringify({ userId, admin }) });
}

export async function uploadGroupPhoto(conversationId: string, file: File): Promise<string> {
  const fd = new FormData();
  fd.append('avatar', file);
  const res = await apiRequest<{ avatarUrl: string }>(`/groups/${conversationId}/avatar`, { method: 'POST', body: fd });
  return res.avatarUrl;
}

// ----------------------------------------------------------------------------- Round 41: invite links

export function groupInviteUrl(token: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://p2p.publicvm.com';
  return `${origin}/join/${token}`;
}

export async function manageGroupInvite(
  conversationId: string,
  action: 'reset' | 'revoke' | 'approval',
  approveJoins?: boolean
): Promise<GroupInfo> {
  const res = await apiRequest<{ group: GroupInfo }>(`/groups/${conversationId}/invite`, {
    method: 'POST',
    body: JSON.stringify({ action, approveJoins }),
  });
  return res.group;
}

export async function declineJoinRequest(conversationId: string, userId: string): Promise<void> {
  await apiRequest(`/groups/${conversationId}/requests/${encodeURIComponent(userId)}/decline`, { method: 'POST' });
}

/** Let waiting people in: one new key generation wrapped for everyone (same as Add people). */
export async function approveJoinRequests(me: MyKeys, conversationId: string, userIds: string[]): Promise<AddMembersResult> {
  if (userIds.length === 0) return { added: [], welcome: '' };
  return addGroupMembers(me, conversationId, userIds, { fromRequests: true });
}

export interface InvitePreview {
  group: { name: string; avatarUrl: string | null; memberCount: number; full: boolean; approveJoins: boolean };
  status: 'member' | 'pending' | 'none';
  conversationId?: string;
}

export function fetchInvitePreview(token: string): Promise<InvitePreview> {
  return apiRequest<InvitePreview>(`/group-invites/${encodeURIComponent(token)}`);
}

export function requestToJoin(token: string): Promise<{ status: 'member' | 'pending'; conversationId?: string }> {
  return apiRequest(`/group-invites/${encodeURIComponent(token)}/join`, { method: 'POST' });
}

export async function cancelJoinRequest(token: string): Promise<void> {
  await apiRequest(`/group-invites/${encodeURIComponent(token)}/cancel`, { method: 'POST' });
}

// ----------------------------------------------------------------------------- Round 41: @mentions

const MENTION_RE = /(^|[^\w@])@([A-Za-z0-9_.]{2,32})/g;

/** User ids of group members @mentioned in `text` (never the sender). */
export function extractMentionIds(text: string, group: GroupInfo | null | undefined, selfId: string): string[] {
  if (!group || !text.includes('@')) return [];
  const byName = new Map(group.members.map((m) => [m.username.toLowerCase(), m.id]));
  const out = new Set<string>();
  for (const m of text.matchAll(MENTION_RE)) {
    const id = byName.get(m[2].replace(/\.+$/, '').toLowerCase());
    if (id && id !== selfId) out.add(id);
  }
  return [...out];
}

