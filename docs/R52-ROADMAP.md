# R52 — Roadmap Status

## Completed Web Items
1. **Single-message translation** — Authenticated `POST /api/translate` route (`server/routes.ts`, helper `translateShortChatMessage` in `server/translate.ts`) keeping provider credentials server-side. Client helper `src/lib/messageTranslate.ts` caches per-user translations in IndexedDB (`p2p_translations_v1`, wiped on logout/key reset) with a **Show original** toggle in `src/components/MessageBubble.tsx`.
2. **Instant local search (encrypted at rest)** — `src/lib/searchIndex.ts` keeps prefix search tokens strictly in memory and hydrates lazily from the device-encrypted `p2p_plaintext_v1` cache (`loadAllPlaintextEntries` in `src/lib/plaintextStore.ts`). Any legacy unencrypted `p2p_search_v1` database is deleted automatically, and logout wipes both memory and encrypted cache.
3. **Multi-account switching** — `src/lib/accountStore.ts` + `AuthContext.switchAccount(userId)` + **Accounts** section in `src/pages/AccountSettingsPage.tsx` with **Switch** and **Add account** (`/login?addAccount=1`). Switching clears only the active shell cache and in-memory crypto caches so each account's local caches remain isolated.
4. **Export a chat** — `src/lib/exportChat.ts` exports Text (`.txt`) or JSON (`.json`) with optional media ZIP (via existing `jszip`), progress indicator (`n / total`), and File System Access API fallback to download link. Nothing is uploaded.
5. **Large chat list performance** — Extracted memoized `src/components/ConversationRow.tsx` with primitive props and stable callbacks, plus windowed rendering (30 rows initially, +30 on `IntersectionObserver` sentinel while keeping the active chat mounted).
6. **Native feel** — Added `haptic('light' | 'medium')` bridge helper in `src/lib/nativeAndroid.ts` (Vibration API fallback), wired on long-press, send, and reaction add; added 180 ms slide+fade chat open transition (`p2p-chat-stage-enter` in `src/index.css`, respects `prefers-reduced-motion`); upgraded chat list skeleton to 6 shimmer rows.

## Pending Outside This Web Workspace
7. **Android APK startup warmth & background call keeping** — Requires native Android sources (`P2PApp.onCreate` WebView pre-warm, `setOffscreenPreRaster(true)`, `versionCode` 22 / `versionName` 2.2.4 signed with `p2p-release.jks`).

## Security Notes
- `.gitignore` excludes `.data/*.db`, `.data/*.db-shm`, `.data/*.db-wal`, and `.data/uploads/` while keeping `.data/exclusives/` shipped assets.
- In a GitHub clone where those files were already tracked, run `git rm --cached` on them, rotate server secrets (`internal_session_secret`, VAPID keys, `offline_authority_private_jwk`, `companion_e2ee_private_jwk`, admin password, `translate_access_codes`), and optionally purge history with `git-filter-repo`.
