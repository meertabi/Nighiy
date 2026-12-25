/**
 * Creator identity.
 *
 * The server resolves the flag (`profiles.is_creator`, with the same username allowlist as a
 * fallback) and sends `isCreator` on every profile payload. The allowlist is repeated here so the
 * badge still shows for conversation data that was cached before the flag existed.
 */
const CREATOR_USERNAMES = new Set(['moscow_bunny']);

export function isCreatorUser(
  user?: { username?: string | null; isCreator?: boolean | null } | null
): boolean {
  if (!user) return false;
  if (user.isCreator === true) return true;
  const username = String(user.username || '')
    .trim()
    .toLowerCase()
    .replace(/^@/, '');
  return CREATOR_USERNAMES.has(username);
}

/**
 * Illustrated frame artwork drawn over the ring (PNG/WebP, square, transparent centre, the
 * decoration bleeding past the edges). Point this at a file in `public/` to switch it on; `null`
 * keeps the CSS gold ring only.
 */
export const CREATOR_FRAME_SRC: string | null = '/frames/creator.webp';
