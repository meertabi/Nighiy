/**
 * Round 36: group chat end-to-end keys.
 *
 * Each group has a P-256 key pair per "generation" (a new one on every membership change). Messages are
 * encrypted with the existing pairwise functions using (groupPrivate, groupPublic), so text, files, image
 * previews and the media viewer all work unchanged. The group private key reaches each member wrapped with
 * the pairwise ECDH key between the member who created that generation and the member (the server only
 * stores ciphertext).
 */
import { decryptTextFromPeer, encryptTextForPeer, onCryptoSessionCleared } from './crypto';
import type { ConversationSummary, GroupInfo, GroupMember } from '../types';

interface GenKeys {
  gen: number;
  priv: JsonWebKey;
  pub: JsonWebKey;
}

interface GroupKeyState {
  gens: Map<number, GenKeys>;
  currentGen: number;
  /** wrapped-key fingerprint already processed (so we don't unwrap again on every list refresh) */
  seen: Set<string>;
}

const store = new Map<string, GroupKeyState>();
const pending = new Map<string, Promise<void>>();
const groupConvIds = new Set<string>();
const infoByConv = new Map<string, GroupInfo>();

export function isGroupConversationId(convId: string | null | undefined): boolean {
  return Boolean(convId && groupConvIds.has(convId));
}

export function getGroupInfo(convId: string | null | undefined): GroupInfo | null {
  return (convId && infoByConv.get(convId)) || null;
}

export function getGroupMember(convId: string, userId: string): GroupMember | null {
  return infoByConv.get(convId)?.members.find((m) => m.id === userId) || null;
}

/** Keys to SEND with in a group (current generation), or null when not ready / not a group. */
export function getGroupSendKeys(convId: string): { priv: JsonWebKey; pub: JsonWebKey } | null {
  const st = store.get(convId);
  if (!st) return null;
  const k = st.gens.get(st.currentGen);
  return k ? { priv: k.priv, pub: k.pub } : null;
}

export const GROUP_KEYS_EVENT = 'p2p-group-keys-ready';
let keysVersion = 0;
const privListCache = new Map<string, JsonWebKey[]>();
const EMPTY: JsonWebKey[] = [];

/** Increases whenever any group key generation was unwrapped (use as a memo dependency). */
export function getGroupKeysVersion(): number {
  return keysVersion;
}

/** Every generation's private key (newest first) - used as decrypt candidates. Stable array identity. */
export function getGroupPrivateKeys(convId: string): JsonWebKey[] {
  const st = store.get(convId);
  if (!st || st.gens.size === 0) return EMPTY;
  let list = privListCache.get(convId);
  if (!list) {
    list = [...st.gens.values()].sort((a, b) => b.gen - a.gen).map((k) => k.priv);
    privListCache.set(convId, list);
  }
  return list;
}

/** Pair (priv, pub) for the generation that encrypted a message (matched by its senderPublicKey). */
export function getGroupKeysForSenderKey(
  convId: string,
  senderPublicKey: JsonWebKey | null | undefined
): { priv: JsonWebKey; pub: JsonWebKey } | null {
  const st = store.get(convId);
  if (!st || !senderPublicKey) return null;
  for (const k of st.gens.values()) {
    if (k.pub.x === senderPublicKey.x && k.pub.y === senderPublicKey.y) return { priv: k.priv, pub: k.pub };
  }
  return null;
}

/** Resolves when the keys of this group (if any unwrap is running) are ready. */
export async function waitGroupKeys(convId: string): Promise<void> {
  const p = pending.get(convId);
  if (p) await p.catch(() => {});
}

/**
 * Called whenever the conversation list (or a single group) is loaded: remembers which conversations are
 * groups and unwraps any new key generations for this device.
 */
export function syncGroupKeysFromConversations(
  conversations: ConversationSummary[],
  myPrivateKeyJwk: JsonWebKey | null | undefined,
  historicalPrivateKeys: JsonWebKey[] = []
): void {
  for (const c of conversations) {
    if (!c.isGroup || !c.group) continue;
    ingestGroupInfo(c.id, c.group, myPrivateKeyJwk, historicalPrivateKeys);
  }
}

export function ingestGroupInfo(
  convId: string,
  info: GroupInfo,
  myPrivateKeyJwk: JsonWebKey | null | undefined,
  historicalPrivateKeys: JsonWebKey[] = []
): Promise<void> {
  groupConvIds.add(convId);
  infoByConv.set(convId, info);
  let st = store.get(convId);
  if (!st) {
    st = { gens: new Map(), currentGen: 0, seen: new Set() };
    store.set(convId, st);
  }
  const state = st;
  if (!myPrivateKeyJwk) return Promise.resolve();
  const todo = (info.keys || []).filter((k) => !state.seen.has(`${k.gen}:${k.wrapped.c}`));
  if (todo.length === 0) {
    if (state.gens.has(info.currentGen)) state.currentGen = info.currentGen;
    return pending.get(convId) || Promise.resolve();
  }
  const privCandidates = [myPrivateKeyJwk, ...historicalPrivateKeys];
  const prev = pending.get(convId) || Promise.resolve();
  const job = prev
    .catch(() => {})
    .then(async () => {
      for (const k of todo) {
        for (const priv of privCandidates) {
          try {
            const jwkStr = await decryptTextFromPeer(k.wrapped.c, k.wrapped.i, priv, k.byPub);
            const groupPriv = JSON.parse(jwkStr) as JsonWebKey;
            if (groupPriv && groupPriv.d && groupPriv.x === k.pub.x && groupPriv.y === k.pub.y) {
              state.gens.set(k.gen, { gen: k.gen, priv: groupPriv, pub: k.pub });
              break;
            }
          } catch {
            // try the next private key (identity key rotated)
          }
        }
        state.seen.add(`${k.gen}:${k.wrapped.c}`);
      }
      if (state.gens.has(info.currentGen)) state.currentGen = info.currentGen;
      else if (state.gens.size) state.currentGen = Math.max(...state.gens.keys());
      keysVersion += 1;
      privListCache.delete(convId);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(GROUP_KEYS_EVENT, { detail: { conversationId: convId } }));
      }
    });
  pending.set(convId, job);
  void job.finally(() => {
    if (pending.get(convId) === job) pending.delete(convId);
  });
  return job;
}

export function forgetGroup(convId: string): void {
  privListCache.delete(convId);
  store.delete(convId);
  pending.delete(convId);
  groupConvIds.delete(convId);
  infoByConv.delete(convId);
}

export function clearGroupKeyStore(): void {
  privListCache.clear();
  store.clear();
  pending.clear();
  groupConvIds.clear();
  infoByConv.clear();
  keysVersion += 1;
}

/**
 * Drops keys of every group that is no longer in the authoritative server list (I was removed or left).
 * Returns the conversation ids that were forgotten so the caller can wipe their local caches too.
 */
export function pruneGroupKeys(keepConversationIds: Iterable<string>): string[] {
  const keep = new Set(keepConversationIds);
  const gone: string[] = [];
  for (const convId of new Set([...groupConvIds, ...store.keys()])) {
    if (!keep.has(convId)) {
      forgetGroup(convId);
      gone.push(convId);
    }
  }
  if (gone.length) keysVersion += 1;
  return gone;
}

// Logout, account switch, forced sign-out and key resets all call clearCryptoSessionCaches().
onCryptoSessionCleared(clearGroupKeyStore);

/**
 * Creates a NEW key generation and wraps it for every given member (their identity public keys).
 * Returns the bundle the server expects: { pub, byPub, wrapped: { userId: {c, i} } }.
 */
export async function createGroupKeyBundle(
  myPrivateKeyJwk: JsonWebKey,
  myPublicKeyJwk: JsonWebKey,
  members: { id: string; publicKeyJwk: JsonWebKey | null | undefined }[]
): Promise<{ pub: JsonWebKey; byPub: JsonWebKey; wrapped: Record<string, { c: string; i: string }> }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pubFull = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const privFull = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const pub: JsonWebKey = { kty: 'EC', crv: 'P-256', x: pubFull.x, y: pubFull.y, ext: true };
  const priv: JsonWebKey = { kty: 'EC', crv: 'P-256', x: privFull.x, y: privFull.y, d: privFull.d, ext: true };
  const privStr = JSON.stringify(priv);
  const wrapped: Record<string, { c: string; i: string }> = {};
  for (const m of members) {
    if (!m.publicKeyJwk) throw new Error('One of the members has not set up encryption yet.');
    const enc = await encryptTextForPeer(privStr, myPrivateKeyJwk, m.publicKeyJwk);
    wrapped[m.id] = { c: enc.ciphertext, i: enc.iv };
  }
  const byPub: JsonWebKey = { kty: 'EC', crv: 'P-256', x: myPublicKeyJwk.x, y: myPublicKeyJwk.y, ext: true };
  return { pub, byPub, wrapped };
}
