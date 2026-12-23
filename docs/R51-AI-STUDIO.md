# R51 — Instant Chat Open & Offline Media

## Status
Applied in this workspace. No new npm dependencies, no database migrations, no wire-format changes.

## Summary of Changes
- **Device-encrypted plaintext cache (`src/lib/plaintextStore.ts`)**: Stores decrypted message text, attachment metadata, and optional search index metadata sealed under a non-extractable device AES-GCM key in IndexedDB (`p2p_plaintext_v1`), capped at `4000` rows per user and wiped on logout / key reset via `clearCryptoSessionCaches()`.
- **Instant chat hydration (`src/components/ChatWorkspace.tsx`)**: Calls `hydratePersistedPlaintext(...)` before offline first paint and at the start of `decryptMessagesInBackground`, purges deleted messages via `purgePlaintextMessage(...)`, and checks the primary key pair first when decrypting attachment metadata.
- **Offline media prefetch (`src/lib/offlinePrefetch.ts`)**: Prefetches built-in sticker packs and Wi-Fi-only chat videos when enabled in Settings → Storage. Marks a chat prefetched only after at least one successful download.
- **Idle route warming (`src/lib/routePrefetch.ts`)**: Preloads likely next screens during idle time (skipped on Data Saver or lite mode).
- **Lighter startup (`src/App.tsx`)**: Mounts `OfflineWarmup` after paint and defers Firebase health checks to `12000ms` inside `requestIdleCallback`.
- **Storage preferences (`src/types/index.ts`, `src/lib/offlineStore.ts`, `src/pages/AccountSettingsPage.tsx`)**: Added `prefetchStickers` and `prefetchVideos` toggles.
