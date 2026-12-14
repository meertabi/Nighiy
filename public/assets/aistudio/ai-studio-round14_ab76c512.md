# Round 14: P2P Books — fonts per language, continuous scrolling, home-screen app, offline sync

This applies on top of the current `main` (commit `5d42406`, "fix(ui): optimize ResizeObserver usage and suppress loop errors").

Rules for applying:
- Apply EVERYTHING exactly as written. First create the new files with exactly the content shown, then make the exact edits in order.
- Do not rewrite, reorder or "simplify" anything.
- Do NOT commit `.data/`.
- No database or server changes in this round. `src/db/schema.ts`, `server.ts` and `server/*` are untouched.

**17 new npm packages** are added to `package.json` `dependencies`. They are the `@fontsource/*` font packages (version `5.3.1`, SIL Open Font License, self-hosted woff2 font files):
- `noto-nastaliq-urdu`, `noto-naskh-arabic`
- `noto-serif-devanagari`, `noto-serif-bengali`, `noto-serif-gurmukhi`, `noto-serif-gujarati`
- `noto-serif-tamil`, `noto-serif-telugu`, `noto-serif-kannada`, `noto-serif-malayalam`
- `noto-serif-sinhala`, `noto-serif-thai`
- `frank-ruhl-libre`, `pt-serif`, `literata`, `eb-garamond`, `crimson-pro`

Run `npm install` (or `bun install`) after applying so the lock file is updated. The build imports the woff2 files with `?url`, which makes them hashed `/assets/*.woff2` files.

## What this adds

### 1. Automatic reading font for the book's language (no new setting)
- When a book opens, its language is detected from:
  - its metadata, and
  - a sample of its text (the Unicode script, plus common words for Latin-script languages).

  Each chapter is checked again when it loads, so mixed books (e.g. Urdu with English chapters) get the right font in each chapter. Wrong metadata (e.g. `en` on an Urdu book) is corrected: the page also gets the right `lang` and `dir="rtl"`.
- Fonts per language:
  - **Urdu**, Punjabi (Shahmukhi), Kashmiri, Saraiki … → **Noto Nastaliq Urdu** (real Nastaliq, taller line height).
  - Arabic, Persian, Pashto, Sindhi → Noto Naskh Arabic.
  - **Hindi**, Marathi, Nepali, Sanskrit → Noto Serif Devanagari.
  - Bengali, Gurmukhi, Gujarati, Tamil, Telugu, Kannada, Malayalam, Sinhala and Thai → their Noto Serif fonts.
  - Hebrew → Frank Ruhl Libre.
  - Russian and Cyrillic → PT Serif.
  - Greek and **German** → Literata.
  - **French** → EB Garamond.
  - Spanish, Italian and Portuguese → Crimson Pro.
  - Chinese, Japanese and Korean → the device's book fonts.
  - **English** → unchanged.
- **The font list in Themes & Settings is NOT changed.**
  - Script fonts (Nastaliq, Devanagari …) are always used for their own script. Latin words inside, digits and punctuation use the chosen Settings font.
  - For German, French, Spanish etc., the language font is used while the Settings font is "Original". A font picked in Settings always wins.
- **Loading:**
  - Each user downloads only the fonts of the books they actually have. Every font file is downloaded once and kept on the device (Cache Storage `p2p-books-fonts`), so the fonts also work offline and inside reading mode.
  - Fonts are fed to the book pages as `FontFace` objects built from the bytes. Book pages never fetch anything themselves.
  - Fonts are NOT added to the service-worker precache (`globIgnores`), so the app does not get heavier for users who do not read those languages.
- The language is also detected when a book is imported, and the fonts of the books on the device are saved in the background while online. A book you have never opened still shows its proper font offline.

### 2. Scrolling View = the whole book in one continuous scroll (like Apple Books)
- The book no longer stops at the end of every chapter. All chapters are stacked in one scroll: chapter 1 → the last page.
- **Performance:**
  - Only the chapters near the screen are loaded (at most 7 at a time).
  - Every chapter has a placeholder with an estimated height, replaced by its real height as it loads.
  - The reading position stays perfectly steady while chapters above load or resize, with no jumps.
- These all work exactly as before: highlights, notes, bookmarks, search, contents, links, the progress bar, "N min left in chapter", synced positions, themes, text size and margins.
  - PageDown / Space / ArrowDown / ArrowUp scroll by a screen or a step.
  - Tapping the page shows or hides the controls.
- Switching Scrolling View on/off in Themes & Settings keeps your place.
- PDFs and comics (fixed layout) are unchanged.
- Implemented as a new renderer (`src/lib/books/continuousScroller.ts`) with the same interface as foliate-js's paginator. It is used only for reflowable books when Scrolling View is on.

### 3. P2P Books as its own home-screen app (opens without the chats; works when the website is down)
- **New route `/books`:**
  - It opens the library directly.
  - It is checked before the sign-in / loading checks in `App.tsx`, so it opens instantly, even with no internet or when the server answers 404. The app shell comes from the service-worker cache; the books, positions and highlights come from IndexedDB on the device.
  - It uses the signed-in user, or (offline) the last account that used Books on this device, unless the user explicitly signed out. If no account is known, it shows "Sign in once on this device".
- **On `/books` the page uses its own manifest:**
  - `public/books.webmanifest`: name "P2P Books", orange book icon, `start_url /books`, `scope /books`.
  - The apple-touch-icon and title are swapped too.

  So "Install" / "Add to Home Screen" creates a **P2P Books** icon. The icons are generated at build time from `src/lib/books/booksIconsData.ts` (`/books-192.png`, `/books-512.png`, `/books-apple-touch-icon.png`) and are precached.
- **Main app manifest:** a new `shortcuts` entry, "P2P Books" → `/books`. If p2p is installed, long-pressing its icon shows "P2P Books".
- **New "Add to Home Screen" button** (square-plus icon, top right of the library):
  - Inside the chats it opens `/books?add=1`, because the home-screen icon must point at `/books`.
  - On `/books` it opens a glass sheet with:
    - the native **Add to Home Screen** button when the browser offers it, and
    - step-by-step instructions for iPhone Safari, Android Chrome, the Android app (copy the link → open in Chrome) and desktop Chrome / Edge / Safari.
  - The button is hidden inside the installed P2P Books app.

### 4. Changes made offline are saved automatically later
- Positions, highlights, notes, bookmarks, "finished" status and reader settings are always saved on the device first.
- If the server cannot be reached (no internet, reading mode, or the website down / showing 404), they stay marked as "not yet saved" and are sent automatically:
  - when the browser comes back online,
  - when the app comes back to the screen,
  - when a book is closed,
  - and on a slowly growing timer (20 s → 10 min) while something is still waiting.

  This runs for every signed-in user, also on the chat screens (`BooksAutoSync` in `App.tsx`). Nothing runs when nothing is waiting.
- `syncLibrary()` now returns `true` / `false`. `pushDirty()` and `syncLibrary()` emit `p2p:books-sync-failed` / `p2p:books-sync-done`.

## New files (create each with exactly this content)


### New file: `public/books.webmanifest`

```json
{
  "id": "/books",
  "name": "P2P Books",
  "short_name": "Books",
  "description": "Your books, on your device. Works offline.",
  "start_url": "/books",
  "scope": "/books",
  "display": "standalone",
  "orientation": "any",
  "theme_color": "#FF8A00",
  "background_color": "#000000",
  "categories": ["books", "education"],
  "icons": [
    { "src": "/books-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/books-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "/books-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ]
}
```


### New file: `src/lib/books/booksIconsData.ts`

```ts
/**
 * P2P Books home-screen icons (PNG, base64). vite.config.ts writes them to /books-192.png,
 * /books-512.png and /books-apple-touch-icon.png at build time (and serves them in dev).
 * Generated art: orange gradient with a white open book.
 */
export const BOOKS_ICONS: Record<string, string> = {
  'books-192.png':
    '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' +
    'DUQIA0QuGf8HnxzxZgAqfJYAAAAASUVORK5CYII=',
  'books-512.png':
    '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',
  'books-apple-touch-icon.png':
    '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' +
    'yWxeAQEAAAAASUVORK5CYII=',
};
```


### New file: `src/lib/books/bookFontFiles.ts`

```ts
/**
 * P2P Books — reading fonts per language (picked automatically, never shown in Settings).
 * GENERATED from @fontsource packages (SIL Open Font License 1.1). Only the script subsets are
 * referenced, so a font file is downloaded the first time a book in that language is opened and is
 * then kept on the device (Cache Storage "p2p-books-fonts") for fully offline reading.
 */
import f0 from '@fontsource/noto-nastaliq-urdu/files/noto-nastaliq-urdu-arabic-400-normal.woff2?url';
import f1 from '@fontsource/noto-nastaliq-urdu/files/noto-nastaliq-urdu-arabic-700-normal.woff2?url';
import f2 from '@fontsource/noto-naskh-arabic/files/noto-naskh-arabic-arabic-400-normal.woff2?url';
import f3 from '@fontsource/noto-naskh-arabic/files/noto-naskh-arabic-arabic-700-normal.woff2?url';
import f4 from '@fontsource/noto-serif-devanagari/files/noto-serif-devanagari-devanagari-400-normal.woff2?url';
import f5 from '@fontsource/noto-serif-devanagari/files/noto-serif-devanagari-devanagari-700-normal.woff2?url';
import f6 from '@fontsource/noto-serif-bengali/files/noto-serif-bengali-bengali-400-normal.woff2?url';
import f7 from '@fontsource/noto-serif-bengali/files/noto-serif-bengali-bengali-700-normal.woff2?url';
import f8 from '@fontsource/noto-serif-gurmukhi/files/noto-serif-gurmukhi-gurmukhi-400-normal.woff2?url';
import f9 from '@fontsource/noto-serif-gurmukhi/files/noto-serif-gurmukhi-gurmukhi-700-normal.woff2?url';
import f10 from '@fontsource/noto-serif-gujarati/files/noto-serif-gujarati-gujarati-400-normal.woff2?url';
import f11 from '@fontsource/noto-serif-gujarati/files/noto-serif-gujarati-gujarati-700-normal.woff2?url';
import f12 from '@fontsource/noto-serif-tamil/files/noto-serif-tamil-tamil-400-normal.woff2?url';
import f13 from '@fontsource/noto-serif-tamil/files/noto-serif-tamil-tamil-700-normal.woff2?url';
import f14 from '@fontsource/noto-serif-telugu/files/noto-serif-telugu-telugu-400-normal.woff2?url';
import f15 from '@fontsource/noto-serif-telugu/files/noto-serif-telugu-telugu-700-normal.woff2?url';
import f16 from '@fontsource/noto-serif-kannada/files/noto-serif-kannada-kannada-400-normal.woff2?url';
import f17 from '@fontsource/noto-serif-kannada/files/noto-serif-kannada-kannada-700-normal.woff2?url';
import f18 from '@fontsource/noto-serif-malayalam/files/noto-serif-malayalam-malayalam-400-normal.woff2?url';
import f19 from '@fontsource/noto-serif-malayalam/files/noto-serif-malayalam-malayalam-700-normal.woff2?url';
import f20 from '@fontsource/noto-serif-sinhala/files/noto-serif-sinhala-sinhala-400-normal.woff2?url';
import f21 from '@fontsource/noto-serif-sinhala/files/noto-serif-sinhala-sinhala-700-normal.woff2?url';
import f22 from '@fontsource/noto-serif-thai/files/noto-serif-thai-thai-400-normal.woff2?url';
import f23 from '@fontsource/noto-serif-thai/files/noto-serif-thai-thai-700-normal.woff2?url';
import f24 from '@fontsource/frank-ruhl-libre/files/frank-ruhl-libre-hebrew-400-normal.woff2?url';
import f25 from '@fontsource/frank-ruhl-libre/files/frank-ruhl-libre-hebrew-700-normal.woff2?url';
import f26 from '@fontsource/pt-serif/files/pt-serif-cyrillic-400-normal.woff2?url';
import f27 from '@fontsource/pt-serif/files/pt-serif-cyrillic-ext-400-normal.woff2?url';
import f28 from '@fontsource/pt-serif/files/pt-serif-latin-400-normal.woff2?url';
import f29 from '@fontsource/pt-serif/files/pt-serif-latin-ext-400-normal.woff2?url';
import f30 from '@fontsource/pt-serif/files/pt-serif-cyrillic-700-normal.woff2?url';
import f31 from '@fontsource/pt-serif/files/pt-serif-cyrillic-ext-700-normal.woff2?url';
import f32 from '@fontsource/pt-serif/files/pt-serif-latin-700-normal.woff2?url';
import f33 from '@fontsource/pt-serif/files/pt-serif-latin-ext-700-normal.woff2?url';
import f34 from '@fontsource/literata/files/literata-latin-400-normal.woff2?url';
import f35 from '@fontsource/literata/files/literata-latin-ext-400-normal.woff2?url';
import f36 from '@fontsource/literata/files/literata-vietnamese-400-normal.woff2?url';
import f37 from '@fontsource/literata/files/literata-greek-400-normal.woff2?url';
import f38 from '@fontsource/literata/files/literata-greek-ext-400-normal.woff2?url';
import f39 from '@fontsource/literata/files/literata-cyrillic-400-normal.woff2?url';
import f40 from '@fontsource/literata/files/literata-cyrillic-ext-400-normal.woff2?url';
import f41 from '@fontsource/literata/files/literata-latin-700-normal.woff2?url';
import f42 from '@fontsource/literata/files/literata-latin-ext-700-normal.woff2?url';
import f43 from '@fontsource/literata/files/literata-vietnamese-700-normal.woff2?url';
import f44 from '@fontsource/literata/files/literata-greek-700-normal.woff2?url';
import f45 from '@fontsource/literata/files/literata-greek-ext-700-normal.woff2?url';
import f46 from '@fontsource/literata/files/literata-cyrillic-700-normal.woff2?url';
import f47 from '@fontsource/literata/files/literata-cyrillic-ext-700-normal.woff2?url';
import f48 from '@fontsource/eb-garamond/files/eb-garamond-latin-400-normal.woff2?url';
import f49 from '@fontsource/eb-garamond/files/eb-garamond-latin-ext-400-normal.woff2?url';
import f50 from '@fontsource/eb-garamond/files/eb-garamond-latin-700-normal.woff2?url';
import f51 from '@fontsource/eb-garamond/files/eb-garamond-latin-ext-700-normal.woff2?url';
import f52 from '@fontsource/crimson-pro/files/crimson-pro-latin-400-normal.woff2?url';
import f53 from '@fontsource/crimson-pro/files/crimson-pro-latin-ext-400-normal.woff2?url';
import f54 from '@fontsource/crimson-pro/files/crimson-pro-latin-700-normal.woff2?url';
import f55 from '@fontsource/crimson-pro/files/crimson-pro-latin-ext-700-normal.woff2?url';

export type BookFontId =
  | 'nastaliq'
  | 'naskh'
  | 'deva'
  | 'beng'
  | 'guru'
  | 'gujr'
  | 'taml'
  | 'telu'
  | 'knda'
  | 'mlym'
  | 'sinh'
  | 'thai'
  | 'hebr'
  | 'ptserif'
  | 'literata'
  | 'garamond'
  | 'crimson';

export interface BookFontFile {
  url: string;
  subset: string;
  weight: number;
  range: string;
}
export interface BookFontDef {
  family: string;
  files: BookFontFile[];
}

export const BOOK_FONTS: Record<BookFontId, BookFontDef> = {
  nastaliq: {
    family: 'P2P Nastaliq',
    files: [
      { url: f0, subset: 'arabic', weight: 400, range: 'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC,U+102E0-102FB,U+10E60-10E7E,U+10EC2-10EC4,U+10EFC-10EFF,U+1EE00-1EE03,U+1EE05-1EE1F,U+1EE21-1EE22,U+1EE24,U+1EE27,U+1EE29-1EE32,U+1EE34-1EE37,U+1EE39,U+1EE3B,U+1EE42,U+1EE47,U+1EE49,U+1EE4B,U+1EE4D-1EE4F,U+1EE51-1EE52,U+1EE54,U+1EE57,U+1EE59,U+1EE5B,U+1EE5D,U+1EE5F,U+1EE61-1EE62,U+1EE64,U+1EE67-1EE6A,U+1EE6C-1EE72,U+1EE74-1EE77,U+1EE79-1EE7C,U+1EE7E,U+1EE80-1EE89,U+1EE8B-1EE9B,U+1EEA1-1EEA3,U+1EEA5-1EEA9,U+1EEAB-1EEBB,U+1EEF0-1EEF1' },
      { url: f1, subset: 'arabic', weight: 700, range: 'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC,U+102E0-102FB,U+10E60-10E7E,U+10EC2-10EC4,U+10EFC-10EFF,U+1EE00-1EE03,U+1EE05-1EE1F,U+1EE21-1EE22,U+1EE24,U+1EE27,U+1EE29-1EE32,U+1EE34-1EE37,U+1EE39,U+1EE3B,U+1EE42,U+1EE47,U+1EE49,U+1EE4B,U+1EE4D-1EE4F,U+1EE51-1EE52,U+1EE54,U+1EE57,U+1EE59,U+1EE5B,U+1EE5D,U+1EE5F,U+1EE61-1EE62,U+1EE64,U+1EE67-1EE6A,U+1EE6C-1EE72,U+1EE74-1EE77,U+1EE79-1EE7C,U+1EE7E,U+1EE80-1EE89,U+1EE8B-1EE9B,U+1EEA1-1EEA3,U+1EEA5-1EEA9,U+1EEAB-1EEBB,U+1EEF0-1EEF1' },
    ],
  },
  naskh: {
    family: 'P2P Naskh',
    files: [
      { url: f2, subset: 'arabic', weight: 400, range: 'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC,U+102E0-102FB,U+10E60-10E7E,U+10EC2-10EC4,U+10EFC-10EFF,U+1EE00-1EE03,U+1EE05-1EE1F,U+1EE21-1EE22,U+1EE24,U+1EE27,U+1EE29-1EE32,U+1EE34-1EE37,U+1EE39,U+1EE3B,U+1EE42,U+1EE47,U+1EE49,U+1EE4B,U+1EE4D-1EE4F,U+1EE51-1EE52,U+1EE54,U+1EE57,U+1EE59,U+1EE5B,U+1EE5D,U+1EE5F,U+1EE61-1EE62,U+1EE64,U+1EE67-1EE6A,U+1EE6C-1EE72,U+1EE74-1EE77,U+1EE79-1EE7C,U+1EE7E,U+1EE80-1EE89,U+1EE8B-1EE9B,U+1EEA1-1EEA3,U+1EEA5-1EEA9,U+1EEAB-1EEBB,U+1EEF0-1EEF1' },
      { url: f3, subset: 'arabic', weight: 700, range: 'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC,U+102E0-102FB,U+10E60-10E7E,U+10EC2-10EC4,U+10EFC-10EFF,U+1EE00-1EE03,U+1EE05-1EE1F,U+1EE21-1EE22,U+1EE24,U+1EE27,U+1EE29-1EE32,U+1EE34-1EE37,U+1EE39,U+1EE3B,U+1EE42,U+1EE47,U+1EE49,U+1EE4B,U+1EE4D-1EE4F,U+1EE51-1EE52,U+1EE54,U+1EE57,U+1EE59,U+1EE5B,U+1EE5D,U+1EE5F,U+1EE61-1EE62,U+1EE64,U+1EE67-1EE6A,U+1EE6C-1EE72,U+1EE74-1EE77,U+1EE79-1EE7C,U+1EE7E,U+1EE80-1EE89,U+1EE8B-1EE9B,U+1EEA1-1EEA3,U+1EEA5-1EEA9,U+1EEAB-1EEBB,U+1EEF0-1EEF1' },
    ],
  },
  deva: {
    family: 'P2P Devanagari',
    files: [
      { url: f4, subset: 'devanagari', weight: 400, range: 'U+0900-097F,U+1CD0-1CF9,U+200C-200D,U+20A8,U+20B9,U+20F0,U+25CC,U+A830-A839,U+A8E0-A8FF,U+11B00-11B09' },
      { url: f5, subset: 'devanagari', weight: 700, range: 'U+0900-097F,U+1CD0-1CF9,U+200C-200D,U+20A8,U+20B9,U+20F0,U+25CC,U+A830-A839,U+A8E0-A8FF,U+11B00-11B09' },
    ],
  },
  beng: {
    family: 'P2P Bengali',
    files: [
      { url: f6, subset: 'bengali', weight: 400, range: 'U+0951-0952,U+0964-0965,U+0980-09FE,U+1CD0,U+1CD2,U+1CD5-1CD6,U+1CD8,U+1CE1,U+1CEA,U+1CED,U+1CF2,U+1CF5-1CF7,U+200C-200D,U+20B9,U+25CC,U+A8F1' },
      { url: f7, subset: 'bengali', weight: 700, range: 'U+0951-0952,U+0964-0965,U+0980-09FE,U+1CD0,U+1CD2,U+1CD5-1CD6,U+1CD8,U+1CE1,U+1CEA,U+1CED,U+1CF2,U+1CF5-1CF7,U+200C-200D,U+20B9,U+25CC,U+A8F1' },
    ],
  },
  guru: {
    family: 'P2P Gurmukhi',
    files: [
      { url: f8, subset: 'gurmukhi', weight: 400, range: 'U+0951-0952,U+0964-0965,U+0A01-0A76,U+200C-200D,U+20B9,U+25CC,U+262C,U+A830-A839' },
      { url: f9, subset: 'gurmukhi', weight: 700, range: 'U+0951-0952,U+0964-0965,U+0A01-0A76,U+200C-200D,U+20B9,U+25CC,U+262C,U+A830-A839' },
    ],
  },
  gujr: {
    family: 'P2P Gujarati',
    files: [
      { url: f10, subset: 'gujarati', weight: 400, range: 'U+0951-0952,U+0964-0965,U+0A80-0AFF,U+200C-200D,U+20B9,U+25CC,U+A830-A839' },
      { url: f11, subset: 'gujarati', weight: 700, range: 'U+0951-0952,U+0964-0965,U+0A80-0AFF,U+200C-200D,U+20B9,U+25CC,U+A830-A839' },
    ],
  },
  taml: {
    family: 'P2P Tamil',
    files: [
      { url: f12, subset: 'tamil', weight: 400, range: 'U+0964-0965,U+0B82-0BFA,U+200C-200D,U+20B9,U+25CC' },
      { url: f13, subset: 'tamil', weight: 700, range: 'U+0964-0965,U+0B82-0BFA,U+200C-200D,U+20B9,U+25CC' },
    ],
  },
  telu: {
    family: 'P2P Telugu',
    files: [
      { url: f14, subset: 'telugu', weight: 400, range: 'U+0951-0952,U+0964-0965,U+0C00-0C7F,U+1CDA,U+1CF2,U+200C-200D,U+25CC' },
      { url: f15, subset: 'telugu', weight: 700, range: 'U+0951-0952,U+0964-0965,U+0C00-0C7F,U+1CDA,U+1CF2,U+200C-200D,U+25CC' },
    ],
  },
  knda: {
    family: 'P2P Kannada',
    files: [
      { url: f16, subset: 'kannada', weight: 400, range: 'U+0951-0952,U+0964-0965,U+0C80-0CF3,U+1CD0,U+1CD2-1CD3,U+1CDA,U+1CF2,U+1CF4,U+200C-200D,U+20B9,U+25CC,U+A830-A835' },
      { url: f17, subset: 'kannada', weight: 700, range: 'U+0951-0952,U+0964-0965,U+0C80-0CF3,U+1CD0,U+1CD2-1CD3,U+1CDA,U+1CF2,U+1CF4,U+200C-200D,U+20B9,U+25CC,U+A830-A835' },
    ],
  },
  mlym: {
    family: 'P2P Malayalam',
    files: [
      { url: f18, subset: 'malayalam', weight: 400, range: 'U+0307,U+0323,U+0951-0952,U+0964-0965,U+0D00-0D7F,U+1CDA,U+1CF2,U+200C-200D,U+20B9,U+25CC,U+A830-A832' },
      { url: f19, subset: 'malayalam', weight: 700, range: 'U+0307,U+0323,U+0951-0952,U+0964-0965,U+0D00-0D7F,U+1CDA,U+1CF2,U+200C-200D,U+20B9,U+25CC,U+A830-A832' },
    ],
  },
  sinh: {
    family: 'P2P Sinhala',
    files: [
      { url: f20, subset: 'sinhala', weight: 400, range: 'U+0964-0965,U+0D81-0DF4,U+1CF2,U+200C-200D,U+25CC,U+111E1-111F4' },
      { url: f21, subset: 'sinhala', weight: 700, range: 'U+0964-0965,U+0D81-0DF4,U+1CF2,U+200C-200D,U+25CC,U+111E1-111F4' },
    ],
  },
  thai: {
    family: 'P2P Thai',
    files: [
      { url: f22, subset: 'thai', weight: 400, range: 'U+02D7,U+0303,U+0331,U+0E01-0E5B,U+200C-200D,U+25CC' },
      { url: f23, subset: 'thai', weight: 700, range: 'U+02D7,U+0303,U+0331,U+0E01-0E5B,U+200C-200D,U+25CC' },
    ],
  },
  hebr: {
    family: 'P2P Hebrew',
    files: [
      { url: f24, subset: 'hebrew', weight: 400, range: 'U+0307-0308,U+0590-05FF,U+200C-2010,U+20AA,U+25CC,U+FB1D-FB4F' },
      { url: f25, subset: 'hebrew', weight: 700, range: 'U+0307-0308,U+0590-05FF,U+200C-2010,U+20AA,U+25CC,U+FB1D-FB4F' },
    ],
  },
  ptserif: {
    family: 'P2P PT Serif',
    files: [
      { url: f26, subset: 'cyrillic', weight: 400, range: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116' },
      { url: f27, subset: 'cyrillic-ext', weight: 400, range: 'U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F' },
      { url: f28, subset: 'latin', weight: 400, range: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' },
      { url: f29, subset: 'latin-ext', weight: 400, range: 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF' },
      { url: f30, subset: 'cyrillic', weight: 700, range: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116' },
      { url: f31, subset: 'cyrillic-ext', weight: 700, range: 'U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F' },
      { url: f32, subset: 'latin', weight: 700, range: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' },
      { url: f33, subset: 'latin-ext', weight: 700, range: 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF' },
    ],
  },
  literata: {
    family: 'P2P Literata',
    files: [
      { url: f34, subset: 'latin', weight: 400, range: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' },
      { url: f35, subset: 'latin-ext', weight: 400, range: 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF' },
      { url: f36, subset: 'vietnamese', weight: 400, range: 'U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB' },
      { url: f37, subset: 'greek', weight: 400, range: 'U+0370-0377,U+037A-037F,U+0384-038A,U+038C,U+038E-03A1,U+03A3-03FF' },
      { url: f38, subset: 'greek-ext', weight: 400, range: 'U+1F00-1FFF' },
      { url: f39, subset: 'cyrillic', weight: 400, range: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116' },
      { url: f40, subset: 'cyrillic-ext', weight: 400, range: 'U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F' },
      { url: f41, subset: 'latin', weight: 700, range: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' },
      { url: f42, subset: 'latin-ext', weight: 700, range: 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF' },
      { url: f43, subset: 'vietnamese', weight: 700, range: 'U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB' },
      { url: f44, subset: 'greek', weight: 700, range: 'U+0370-0377,U+037A-037F,U+0384-038A,U+038C,U+038E-03A1,U+03A3-03FF' },
      { url: f45, subset: 'greek-ext', weight: 700, range: 'U+1F00-1FFF' },
      { url: f46, subset: 'cyrillic', weight: 700, range: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116' },
      { url: f47, subset: 'cyrillic-ext', weight: 700, range: 'U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F' },
    ],
  },
  garamond: {
    family: 'P2P Garamond',
    files: [
      { url: f48, subset: 'latin', weight: 400, range: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' },
      { url: f49, subset: 'latin-ext', weight: 400, range: 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF' },
      { url: f50, subset: 'latin', weight: 700, range: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' },
      { url: f51, subset: 'latin-ext', weight: 700, range: 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF' },
    ],
  },
  crimson: {
    family: 'P2P Crimson',
    files: [
      { url: f52, subset: 'latin', weight: 400, range: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' },
      { url: f53, subset: 'latin-ext', weight: 400, range: 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF' },
      { url: f54, subset: 'latin', weight: 700, range: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' },
      { url: f55, subset: 'latin-ext', weight: 700, range: 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF' },
    ],
  },
};
```


### New file: `src/lib/books/bookLang.ts`

```ts
/**
 * P2P Books — automatic language detection → reading font (no setting needed).
 *
 * The language of a book is read from its metadata and from a sample of its text (the Unicode
 * script of the letters, plus common words for languages written in Latin letters). Every chapter
 * is checked again when it opens, so a mixed book (e.g. Urdu with English chapters) still gets the
 * right font in each chapter.
 *
 *   Urdu / Punjabi (Shahmukhi) / Kashmiri ...  → Noto Nastaliq Urdu (real Nastaliq)
 *   Arabic / Persian / Pashto / Sindhi          → Noto Naskh Arabic
 *   Hindi / Marathi / Nepali / Sanskrit         → Noto Serif Devanagari
 *   Bengali, Gurmukhi, Gujarati, Tamil, Telugu, Kannada, Malayalam, Sinhala, Thai → Noto Serif …
 *   Hebrew → Frank Ruhl Libre · Russian & Cyrillic → PT Serif · Greek → Literata
 *   German → Literata · French → EB Garamond · Spanish / Italian / Portuguese → Crimson Pro
 *   Other Latin-script languages → Literata · Chinese / Japanese / Korean → the device's book font
 *   English → the font chosen in Settings (unchanged).
 */
import type { BookFontId } from './bookFontFiles.ts';

export interface FontPlan {
  /** BCP-47 primary language, e.g. "ur", "de" ("" = unknown) */
  lang: string;
  /** downloaded font, or null (English / unknown / CJK system fonts) */
  font: BookFontId | null;
  /** which subsets of the font are needed */
  subsets: string[];
  /** 'script' = always used for that script; 'latin' = used only while the Settings font is "Original" */
  kind: 'script' | 'latin' | 'none';
  /** system font stack (CJK) */
  stack?: string;
  rtl: boolean;
  /** minimum line height for this script */
  minLineHeight?: number;
  /** text size multiplier for this script */
  scale?: number;
}

const NONE: FontPlan = { lang: '', font: null, subsets: [], kind: 'none', rtl: false };

const LATIN = ['latin', 'latin-ext'];

const NASTALIQ_LANGS = ['ur', 'pnb', 'ks', 'skr', 'bal', 'bsk', 'khw', 'trw', 'scl', 'hno', 'bft'];
const NASKH_LANGS = ['ar', 'fa', 'ps', 'sd', 'ckb', 'ug', 'ku', 'prs', 'pes', 'azb', 'bqi', 'glk', 'mzn', 'lrc'];
const DEVA_LANGS = ['hi', 'mr', 'ne', 'sa', 'kok', 'mai', 'bho', 'new', 'doi', 'brx', 'mag', 'awa', 'raj', 'hne'];
const CYRL_LANGS = ['ru', 'uk', 'be', 'bg', 'mk', 'kk', 'ky', 'tg', 'mn', 'tt', 'ba', 'cv', 'sah', 'ce', 'os', 'ab'];
const ROMANCE_LANGS = ['es', 'it', 'pt', 'ca', 'ro', 'gl', 'oc', 'co', 'sc', 'ast', 'an', 'lad'];
const LATIN_LANGS = [
  'en', 'de', 'fr', 'vi', 'tr', 'pl', 'nl', 'sv', 'da', 'no', 'nb', 'nn', 'fi', 'cs', 'sk', 'hu', 'id', 'ms',
  'sw', 'tl', 'fil', 'hr', 'bs', 'sl', 'lt', 'lv', 'et', 'is', 'ga', 'gd', 'cy', 'af', 'sq', 'az', 'uz', 'eo',
  'la', 'eu', 'mt', 'lb', 'fo', 'fy', 'br', 'ha', 'yo', 'ig', 'zu', 'xh', 'so', 'mg', 'haw', 'mi', 'sm', 'to',
  'jv', 'su', 'ceb', 'tk', 'qu', 'gn', 'ay', 'ht', 'rm', 'wa', 'li', 'sr-latn', ...ROMANCE_LANGS,
];

function planForLang(lang: string): FontPlan {
  const l = lang.toLowerCase();
  if (!l || l === 'en' || l === 'und') return { ...NONE, lang: l === 'und' ? '' : l };
  const script = (font: BookFontId, subsets: string[], extra: Partial<FontPlan> = {}): FontPlan => ({
    lang: l,
    font,
    subsets,
    kind: 'script',
    rtl: false,
    ...extra,
  });
  const latin = (font: BookFontId, subsets: string[] = LATIN): FontPlan => ({ lang: l, font, subsets, kind: 'latin', rtl: false });
  if (NASTALIQ_LANGS.includes(l)) return script('nastaliq', ['arabic'], { rtl: true, minLineHeight: 2.25, scale: 1.1 });
  if (NASKH_LANGS.includes(l)) return script('naskh', ['arabic'], { rtl: true, minLineHeight: 1.85, scale: 1.06 });
  if (DEVA_LANGS.includes(l)) return script('deva', ['devanagari'], { minLineHeight: 1.75, scale: 1.04 });
  if (l === 'bn' || l === 'as' || l === 'mni') return script('beng', ['bengali'], { minLineHeight: 1.75, scale: 1.04 });
  if (l === 'pa' || l === 'pa-guru') return script('guru', ['gurmukhi'], { minLineHeight: 1.75, scale: 1.04 });
  if (l === 'gu') return script('gujr', ['gujarati'], { minLineHeight: 1.75, scale: 1.04 });
  if (l === 'ta') return script('taml', ['tamil'], { minLineHeight: 1.75 });
  if (l === 'te') return script('telu', ['telugu'], { minLineHeight: 1.8 });
  if (l === 'kn') return script('knda', ['kannada'], { minLineHeight: 1.8 });
  if (l === 'ml') return script('mlym', ['malayalam'], { minLineHeight: 1.8 });
  if (l === 'si') return script('sinh', ['sinhala'], { minLineHeight: 1.75 });
  if (l === 'th') return script('thai', ['thai'], { minLineHeight: 1.8 });
  if (l === 'he' || l === 'yi' || l === 'iw') return script('hebr', ['hebrew'], { rtl: true, minLineHeight: 1.6, scale: 1.05 });
  if (l === 'zh' || l === 'ja' || l === 'ko') {
    const stack =
      l === 'ja'
        ? '"Hiragino Mincho ProN", "Yu Mincho", "YuMincho", "Noto Serif CJK JP", "Source Han Serif JP", "MS Mincho", serif'
        : l === 'ko'
          ? '"AppleMyungjo", "Nanum Myeongjo", "Noto Serif CJK KR", "Source Han Serif K", "Batang", serif'
          : '"Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", "SimSun", serif';
    return { lang: l, font: null, subsets: [], kind: 'script', stack, rtl: false, minLineHeight: 1.8 };
  }
  if (CYRL_LANGS.includes(l) || l === 'sr') return latin('ptserif', ['cyrillic', 'cyrillic-ext', ...LATIN]);
  if (l === 'el' || l === 'grc') return latin('literata', ['greek', 'greek-ext', ...LATIN]);
  if (l === 'de' || l === 'gsw' || l === 'nds') return latin('literata');
  if (l === 'fr' || l === 'frc' || l === 'wa') return latin('garamond');
  if (ROMANCE_LANGS.includes(l)) return latin('crimson');
  if (l === 'vi') return latin('literata', [...LATIN, 'vietnamese']);
  if (LATIN_LANGS.includes(l)) return latin('literata');
  return { ...NONE, lang: l };
}

// ---------------------------------------------------------------------------
// Text sampling
// ---------------------------------------------------------------------------
type Script =
  | 'arabic' | 'deva' | 'beng' | 'guru' | 'gujr' | 'taml' | 'telu' | 'knda' | 'mlym' | 'sinh'
  | 'thai' | 'hebr' | 'cyrl' | 'greek' | 'han' | 'kana' | 'hangul' | 'latin';

function scriptOf(cp: number): Script | null {
  if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) || (cp >= 0xc0 && cp <= 0x24f) || (cp >= 0x1e00 && cp <= 0x1eff)) {
    return cp === 0xd7 || cp === 0xf7 ? null : 'latin';
  }
  if ((cp >= 0x600 && cp <= 0x6ff) || (cp >= 0x750 && cp <= 0x77f) || (cp >= 0x8a0 && cp <= 0x8ff) || (cp >= 0xfb50 && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfeff)) {
    // skip Arabic punctuation and digits
    if (cp === 0x60c || cp === 0x61b || cp === 0x61f || cp === 0x6d4 || (cp >= 0x660 && cp <= 0x669) || (cp >= 0x6f0 && cp <= 0x6f9)) return null;
    return 'arabic';
  }
  if (cp >= 0x900 && cp <= 0x97f) return 'deva';
  if (cp >= 0x980 && cp <= 0x9ff) return 'beng';
  if (cp >= 0xa00 && cp <= 0xa7f) return 'guru';
  if (cp >= 0xa80 && cp <= 0xaff) return 'gujr';
  if (cp >= 0xb80 && cp <= 0xbff) return 'taml';
  if (cp >= 0xc00 && cp <= 0xc7f) return 'telu';
  if (cp >= 0xc80 && cp <= 0xcff) return 'knda';
  if (cp >= 0xd00 && cp <= 0xd7f) return 'mlym';
  if (cp >= 0xd80 && cp <= 0xdff) return 'sinh';
  if (cp >= 0xe00 && cp <= 0xe7f) return 'thai';
  if (cp >= 0x591 && cp <= 0x5ff) return 'hebr';
  if (cp >= 0x400 && cp <= 0x52f) return 'cyrl';
  if ((cp >= 0x370 && cp <= 0x3ff) || (cp >= 0x1f00 && cp <= 0x1fff)) return 'greek';
  if ((cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff)) return 'kana';
  if ((cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f)) return 'hangul';
  if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0xf900 && cp <= 0xfaff)) return 'han';
  return null;
}

const URDU_MARKS = /[\u0679\u0688\u0691\u06BA\u06BB\u06BE\u06C1\u06C2\u06C3\u06D2\u06D3]/g; // ٹ ڈ ڑ ں ھ ہ ے ۓ
const SINDHI_MARKS = /[\u067B\u0680\u067A\u067D\u067F\u0683\u0684\u0687\u068A\u068C\u068D\u068E\u0699\u06A6\u06B1\u06B3\u06BB]/g;
const PASHTO_MARKS = /[\u067C\u0681\u0685\u0689\u0693\u0696\u069A\u06AB\u06BC\u06CD\u06D0]/g;
const PERSIAN_MARKS = /[\u067E\u0686\u0698\u06AF\u06A9\u06CC]/g; // پ چ ژ گ ک ی
const ARABIC_ONLY = /[\u0629\u064A\u0643\u0649]/g; // ة ي ك ى

const STOP: Record<string, string[]> = {
  en: ['the', 'and', 'of', 'to', 'is', 'that', 'it', 'was', 'he', 'for', 'with', 'as', 'his', 'you', 'had', 'she', 'her', 'not', 'but', 'they', 'this', 'have', 'from', 'were', 'would'],
  de: ['der', 'die', 'und', 'das', 'ist', 'nicht', 'ein', 'eine', 'ich', 'sie', 'zu', 'mit', 'den', 'von', 'sich', 'auf', 'auch', 'dem', 'wie', 'im', 'dass', 'aber', 'noch', 'wir', 'war'],
  fr: ['le', 'la', 'les', 'et', 'est', 'des', 'une', 'que', 'pas', 'je', 'il', 'du', 'dans', 'pour', 'qui', 'au', 'sur', 'avec', 'ce', 'elle', 'vous', 'mais', 'nous', 'était', 'sont'],
  es: ['el', 'los', 'las', 'que', 'y', 'del', 'por', 'con', 'una', 'se', 'no', 'es', 'lo', 'para', 'su', 'al', 'como', 'pero', 'más', 'le', 'ya', 'muy', 'era', 'yo', 'sus'],
  it: ['il', 'che', 'di', 'e', 'per', 'non', 'un', 'una', 'è', 'del', 'della', 'sono', 'con', 'gli', 'ma', 'si', 'le', 'anche', 'mi', 'come', 'nel', 'alla', 'era', 'questo', 'lo'],
  pt: ['o', 'os', 'que', 'e', 'não', 'uma', 'um', 'da', 'do', 'em', 'para', 'com', 'se', 'por', 'as', 'é', 'mais', 'na', 'no', 'ao', 'mas', 'foi', 'ele', 'ela', 'você'],
  nl: ['de', 'het', 'een', 'en', 'van', 'is', 'niet', 'dat', 'ik', 'je', 'op', 'te', 'zijn', 'met', 'die', 'voor', 'maar', 'hij', 'ze', 'wat', 'er', 'aan', 'ook', 'als', 'naar'],
  tr: ['bir', 've', 'bu', 'da', 'de', 'için', 'ile', 'ne', 'çok', 'ama', 'gibi', 'daha', 'olan', 'kadar', 'sonra', 'ben', 'sen', 'onu', 'diye', 'değil'],
  pl: ['i', 'w', 'nie', 'się', 'na', 'że', 'z', 'do', 'jest', 'to', 'jak', 'ale', 'po', 'tak', 'co', 'już', 'go', 'jego', 'było', 'tylko'],
  id: ['yang', 'dan', 'di', 'itu', 'dengan', 'untuk', 'tidak', 'ini', 'dari', 'dalam', 'akan', 'pada', 'juga', 'saya', 'ke', 'karena', 'ada', 'mereka', 'kita', 'bisa'],
  sv: ['och', 'att', 'det', 'som', 'en', 'är', 'på', 'för', 'med', 'inte', 'jag', 'han', 'hon', 'av', 'till', 'den', 'var', 'har', 'om', 'så'],
};
const VIET = /[ơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹđ]/gi;

function latinLanguage(sample: string): { lang: string; score: number } {
  const lower = sample.toLowerCase();
  const viet = (lower.match(VIET) || []).length;
  if (viet > 30 && viet / Math.max(1, lower.length) > 0.01) return { lang: 'vi', score: 1 };
  const words = lower.match(/[a-zà-ÿœæßğışçł]+/g) || [];
  if (words.length < 25) return { lang: '', score: 0 };
  const counts = new Map<string, number>();
  for (const w of words.slice(0, 3000)) counts.set(w, (counts.get(w) || 0) + 1);
  let best = '';
  let bestScore = 0;
  let second = 0;
  for (const [lang, list] of Object.entries(STOP)) {
    let s = 0;
    for (const w of list) s += counts.get(w) || 0;
    const score = s / Math.min(words.length, 3000);
    if (score > bestScore) {
      second = bestScore;
      bestScore = score;
      best = lang;
    } else if (score > second) second = score;
  }
  if (bestScore < 0.08) return { lang: '', score: 0 };
  // confidence = margin over the runner-up
  return { lang: best, score: bestScore - second };
}

export interface TextGuess {
  lang: string;
  /** 0..1 — how sure the guess is */
  confidence: number;
  letters: number;
}

/** Guess the language of a piece of text (a chapter / a few pages). */
export function guessTextLanguage(text: string): TextGuess {
  const sample = text.length > 12000 ? text.slice(0, 12000) : text;
  const counts: Partial<Record<Script, number>> = {};
  let letters = 0;
  for (const ch of sample) {
    const s = scriptOf(ch.codePointAt(0) || 0);
    if (!s) continue;
    counts[s] = (counts[s] || 0) + 1;
    letters += 1;
  }
  if (letters < 30) return { lang: '', confidence: 0, letters };
  let top: Script = 'latin';
  let topN = 0;
  for (const [s, n] of Object.entries(counts) as [Script, number][]) {
    if (n > topN) {
      top = s;
      topN = n;
    }
  }
  const share = topN / letters;
  switch (top) {
    case 'arabic': {
      const ur = (sample.match(URDU_MARKS) || []).length / topN;
      const sd = (sample.match(SINDHI_MARKS) || []).length / topN;
      const ps = (sample.match(PASHTO_MARKS) || []).length / topN;
      const fa = (sample.match(PERSIAN_MARKS) || []).length / topN;
      const ar = (sample.match(ARABIC_ONLY) || []).length / topN;
      let lang = 'ar';
      if (ur > 0.02 && ur > sd && ur > ps) lang = 'ur';
      else if (sd > 0.01 && sd >= ps) lang = 'sd';
      else if (ps > 0.01) lang = 'ps';
      else if (fa > 0.02 && fa > ar) lang = 'fa';
      return { lang, confidence: share, letters };
    }
    case 'deva':
      return { lang: 'hi', confidence: share, letters };
    case 'beng':
      return { lang: 'bn', confidence: share, letters };
    case 'guru':
      return { lang: 'pa', confidence: share, letters };
    case 'gujr':
      return { lang: 'gu', confidence: share, letters };
    case 'taml':
      return { lang: 'ta', confidence: share, letters };
    case 'telu':
      return { lang: 'te', confidence: share, letters };
    case 'knda':
      return { lang: 'kn', confidence: share, letters };
    case 'mlym':
      return { lang: 'ml', confidence: share, letters };
    case 'sinh':
      return { lang: 'si', confidence: share, letters };
    case 'thai':
      return { lang: 'th', confidence: share, letters };
    case 'hebr':
      return { lang: 'he', confidence: share, letters };
    case 'cyrl':
      return { lang: 'ru', confidence: share, letters };
    case 'greek':
      return { lang: 'el', confidence: share, letters };
    case 'kana':
      return { lang: 'ja', confidence: share, letters };
    case 'hangul':
      return { lang: 'ko', confidence: share, letters };
    case 'han': {
      const kana = counts.kana || 0;
      const hangul = counts.hangul || 0;
      if (kana > topN * 0.05) return { lang: 'ja', confidence: share, letters };
      if (hangul > topN * 0.05) return { lang: 'ko', confidence: share, letters };
      return { lang: 'zh', confidence: share, letters };
    }
    default: {
      const g = latinLanguage(sample);
      return { lang: g.lang, confidence: g.lang ? Math.min(1, 0.4 + g.score * 6) * share : 0, letters };
    }
  }
}

const SCRIPT_GROUP = (lang: string): string => {
  if (NASTALIQ_LANGS.includes(lang) || NASKH_LANGS.includes(lang)) return 'arabic';
  if (DEVA_LANGS.includes(lang)) return 'deva';
  if (CYRL_LANGS.includes(lang) || lang === 'sr') return 'cyrl';
  if (['zh', 'ja', 'ko'].includes(lang)) return 'cjk';
  if (LATIN_LANGS.includes(lang)) return 'latin';
  return lang;
};

/** Primary subtag of the book's metadata language ("en-US" → "en"). */
export function metaLanguage(meta: unknown): string {
  const first = Array.isArray(meta) ? meta[0] : meta;
  if (typeof first !== 'string') return '';
  const tag = first.trim().toLowerCase().replace('_', '-');
  if (!tag) return '';
  if (tag === 'pa-arab' || tag.startsWith('pa-pk')) return 'pnb';
  if (tag.startsWith('sr-latn')) return 'sr-latn';
  const primary = tag.split('-')[0];
  // three-letter codes some converters write
  const map: Record<string, string> = { urd: 'ur', ara: 'ar', per: 'fa', fas: 'fa', hin: 'hi', eng: 'en', ger: 'de', deu: 'de', fre: 'fr', fra: 'fr', spa: 'es', ita: 'it', por: 'pt', rus: 'ru', ben: 'bn', pan: 'pa', tur: 'tr', chi: 'zh', zho: 'zh', jpn: 'ja', kor: 'ko', heb: 'he', gre: 'el', ell: 'el', pus: 'ps', snd: 'sd' };
  return map[primary] || primary;
}

/**
 * Combine the metadata language with what the text says. The text decides the script (metadata
 * is often a converter default like "en"); the metadata refines the language inside a script.
 */
export function decideLanguage(metaLang: string, guess: TextGuess | null): string {
  const g = guess && guess.lang && guess.confidence >= 0.3 ? guess.lang : '';
  if (!g) return metaLang;
  if (!metaLang || metaLang === 'und') return g;
  const sameScript = SCRIPT_GROUP(metaLang) === SCRIPT_GROUP(g);
  if (!sameScript) return g;
  if (SCRIPT_GROUP(g) === 'arabic') return g === 'ur' ? 'ur' : metaLang;
  if (SCRIPT_GROUP(g) === 'latin') {
    // metadata "en" is a common default — trust a confident text guess over it
    if (metaLang === 'en' && g !== 'en' && guess!.confidence >= 0.55) return g;
    return metaLang;
  }
  return metaLang;
}

export function fontPlanFor(lang: string): FontPlan {
  return planForLang(lang || '');
}

// ---------------------------------------------------------------------------
// Book-level detection (before the book is shown, so the font can be ready offline)
// ---------------------------------------------------------------------------
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyBook = any;

function docText(doc: Document | null | undefined): string {
  try {
    return (doc?.body?.textContent || '').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

/** Language of a whole book: metadata + text of up to three chapters from different places. */
export async function detectBookLanguage(book: AnyBook): Promise<string> {
  const meta = metaLanguage(book?.metadata?.language);
  const sections: AnyBook[] = Array.isArray(book?.sections) ? book.sections : [];
  const linear = sections.filter((s) => s && s.linear !== 'no' && typeof s.createDocument === 'function');
  if (!linear.length) return meta;
  const picks = Array.from(new Set([Math.floor(linear.length * 0.15), Math.floor(linear.length * 0.5), Math.floor(linear.length * 0.8)]))
    .map((i) => linear[Math.min(linear.length - 1, Math.max(0, i))]);
  let text = '';
  for (const s of picks) {
    try {
      const doc = await Promise.race([
        Promise.resolve(s.createDocument()),
        new Promise<null>((r) => window.setTimeout(() => r(null), 1500)),
      ]);
      text += ` ${docText(doc as Document | null).slice(0, 5000)}`;
    } catch {
      // ignore unreadable chapters
    }
    if (text.length > 9000) break;
  }
  return decideLanguage(meta, text.trim() ? guessTextLanguage(text) : null);
}

/** Language of one chapter document, falling back to the book language for short chapters. */
export function detectDocLanguage(doc: Document, bookLang: string): string {
  const text = docText(doc);
  const guess = guessTextLanguage(text.slice(0, 8000));
  if (guess.letters < 120) return bookLang;
  const declared = metaLanguage(doc.documentElement?.getAttribute('lang') || doc.documentElement?.getAttribute('xml:lang') || '');
  return decideLanguage(declared || bookLang, guess);
}
```


### New file: `src/lib/books/bookFonts.ts`

```ts
/**
 * P2P Books — loads the automatic per-language reading fonts into the book pages.
 *
 * Font files are fetched once and kept in Cache Storage ("p2p-books-fonts"), then handed to each
 * book page as FontFace objects built from the bytes. Nothing is fetched by the book pages
 * themselves, so the fonts keep working with no network at all (reading mode, offline, or when
 * the website is down) once they have been used one time.
 */
import { BOOK_FONTS, type BookFontFile, type BookFontId } from './bookFontFiles.ts';
import { type FontPlan } from './bookLang.ts';

const CACHE = 'p2p-books-fonts';
const bytes = new Map<string, Promise<ArrayBuffer | null>>();

function absolute(url: string): string {
  try {
    return new URL(url, window.location.href).href;
  } catch {
    return url;
  }
}

async function fetchBytes(url: string): Promise<ArrayBuffer | null> {
  const abs = absolute(url);
  let cache: Cache | null = null;
  try {
    cache = 'caches' in window ? await caches.open(CACHE) : null;
    const hit = await cache?.match(abs);
    if (hit) return await hit.arrayBuffer();
  } catch {
    cache = null;
  }
  try {
    const res = await fetch(abs, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const type = res.headers.get('content-type') || '';
    if (type.includes('text/html')) return null; // SPA fallback page, not a font
    if (cache) await cache.put(abs, res.clone()).catch(() => undefined);
    return await res.arrayBuffer();
  } catch {
    return null;
  }
}

function fileBytes(url: string): Promise<ArrayBuffer | null> {
  let p = bytes.get(url);
  if (!p) {
    p = fetchBytes(url).then((b) => {
      if (!b) bytes.delete(url); // allow a retry later (e.g. when back online)
      return b;
    });
    bytes.set(url, p);
  }
  return p;
}

export function filesFor(plan: FontPlan): BookFontFile[] {
  if (!plan.font) return [];
  const def = BOOK_FONTS[plan.font];
  return def.files.filter((f) => !plan.subsets.length || plan.subsets.includes(f.subset));
}

/** Download (or read from the device cache) every file the plan needs. */
export async function preloadFontPlan(plan: FontPlan): Promise<boolean> {
  const files = filesFor(plan);
  if (!files.length) return true;
  const got = await Promise.all(files.map((f) => fileBytes(f.url)));
  return got.every(Boolean);
}

/** Keep the fonts of these books on the device (called in the background while online). */
export async function prefetchFonts(plans: FontPlan[]): Promise<void> {
  const seen = new Set<string>();
  for (const p of plans) {
    for (const f of filesFor(p)) {
      if (seen.has(f.url)) continue;
      seen.add(f.url);
      await fileBytes(f.url);
    }
  }
}

const docFonts = new WeakMap<Document, Set<string>>();

async function addFontFaces(doc: Document, plan: FontPlan): Promise<void> {
  if (!plan.font) return;
  const family = BOOK_FONTS[plan.font as BookFontId].family;
  const win = doc.defaultView as (Window & { FontFace?: typeof FontFace }) | null;
  const FF = win?.FontFace;
  if (!FF || !doc.fonts) return;
  let added = docFonts.get(doc);
  if (!added) {
    added = new Set();
    docFonts.set(doc, added);
  }
  await Promise.all(
    filesFor(plan).map(async (f) => {
      if (added!.has(f.url)) return;
      added!.add(f.url);
      const data = await fileBytes(f.url);
      if (!data) {
        added!.delete(f.url);
        return;
      }
      try {
        const face = new FF(family, data.slice(0), {
          weight: String(f.weight),
          style: 'normal',
          unicodeRange: f.range,
          display: 'swap',
        });
        doc.fonts.add(face);
        await face.load();
      } catch {
        added!.delete(f.url);
      }
    })
  );
}

const STYLE_ID = 'p2p-books-lang';
const TEXT_SEL = 'body, body *:not(pre):not(code):not(kbd):not(samp):not(tt):not(svg):not(svg *):not(math):not(math *)';

/** CSS for a plan. Uses variables set by the reader settings (see readerThemes.ts bookCss). */
export function planCss(plan: FontPlan): string {
  const rules: string[] = [];
  const family = plan.font ? `"${BOOK_FONTS[plan.font].family}"` : '';
  if (plan.kind === 'script') {
    const primary = family || plan.stack || '';
    if (primary) {
      // script font first (its unicode-range limits it to that script), then the Settings font
      // (or a book serif) for any Latin words, digits and punctuation in between.
      rules.push(`${TEXT_SEL} { font-family: ${primary}, var(--p2p-latin-font, ui-serif, Georgia, serif) !important; }`);
    }
  } else if (plan.kind === 'latin' && family) {
    // only while the Settings font is "Original": a chosen Settings font wins
    rules.push(`${TEXT_SEL} { font-family: var(--p2p-latin-font, ${family}, ui-serif, Georgia, serif) !important; }`);
  }
  if (plan.scale && plan.scale !== 1) rules.push(`body { font-size: ${plan.scale}rem !important; }`);
  if (plan.minLineHeight) {
    rules.push(
      `p, li, blockquote, dd, td, div, dt, figcaption { line-height: max(var(--p2p-lh, 1.5), ${plan.minLineHeight}) !important; }`
    );
  }
  return rules.join('\n');
}

/**
 * Apply a plan to one book page: language/direction attributes, FontFace objects and CSS.
 * Safe to call again (replaces the previous plan of that page).
 */
export function applyFontPlan(doc: Document, plan: FontPlan): Promise<void> {
  try {
    const root = doc.documentElement;
    // The book's metadata is often wrong (e.g. "en" on an Urdu book): the detected language wins.
    const declared = (root.getAttribute('lang') || '').toLowerCase().split('-')[0];
    if (plan.lang && declared !== plan.lang.split('-')[0]) root.setAttribute('lang', plan.lang);
    if (plan.rtl && root.getAttribute('dir') !== 'rtl' && !doc.body?.getAttribute('dir')) root.setAttribute('dir', 'rtl');
    let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
    const css = planCss(plan);
    if (!css) {
      style?.remove();
    } else {
      if (!style) {
        style = doc.createElement('style');
        style.id = STYLE_ID;
      }
      style.textContent = css;
      // always last in <head>, after the reader settings styles
      (doc.head || root).append(style);
    }
  } catch {
    // never block a page because of fonts
  }
  return addFontFaces(doc, plan).catch(() => undefined);
}
```


### New file: `src/lib/books/continuousScroller.ts`

```ts
/**
 * P2P Books — continuous ("infinite") scrolling renderer, like Apple Books' Scrolling View.
 *
 * foliate-js's own paginator shows ONE chapter at a time in scrolled mode (scrolling stops at the
 * end of every chapter). This renderer stacks the chapters one after another in a single
 * scrolling column, so the whole book scrolls from the first page to the last:
 *
 *   - every chapter gets a placeholder with an estimated height, so the scrollbar covers the whole
 *     book from the start; real heights replace the estimates as chapters load,
 *   - only the chapters near the screen are loaded (a few iframes at a time) — big books stay fast,
 *   - the reading position is kept steady while chapters above load or resize (no jumps),
 *   - it implements the same renderer interface as foliate's paginator (open, goTo, prev, next,
 *     getContents, setStyles, load / relocate / create-overlayer events), so highlights, notes,
 *     search, bookmarks, links, progress and synced positions all work unchanged.
 *
 * It is used for reflowable books when "Scrolling View" is on (see openWithRenderer()).
 * Parts of the layout logic are adapted from foliate-js paginator.js (MIT, John Factotum).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

const TAG = 'p2p-scroller';
const CHAPTER_GAP = 36; // px between two chapters
const MAX_LOADED = 7;

const setImportant = (el: HTMLElement, styles: Record<string, string>) => {
  for (const [k, v] of Object.entries(styles)) el.style.setProperty(k, v, 'important');
};

// collapsed ranges have no client rects: widen them a little (same as foliate)
const uncollapse = (range: any): any => {
  if (!range?.collapsed) return range;
  const { endOffset, endContainer } = range;
  if (endContainer.nodeType === 1) {
    const node = endContainer.childNodes[endOffset];
    if (node?.nodeType === 1) return node;
    return endContainer;
  }
  if (endOffset + 1 < endContainer.length) range.setEnd(endContainer, endOffset + 1);
  else if (endOffset > 1) range.setStart(endContainer, endOffset - 1);
  else return endContainer.parentNode;
  return range;
};

const makeRange = (doc: Document, node: Node, start: number, end = start) => {
  const range = doc.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return range;
};

const bisectNode = (doc: Document, node: any, cb: (a: Range, b: Range) => number, start = 0, end = node.nodeValue.length): number => {
  if (end - start === 1) {
    const result = cb(makeRange(doc, node, start), makeRange(doc, node, end));
    return result < 0 ? start : end;
  }
  const mid = Math.floor(start + (end - start) / 2);
  const result = cb(makeRange(doc, node, start, mid), makeRange(doc, node, mid, end));
  return result < 0 ? bisectNode(doc, node, cb, start, mid) : result > 0 ? bisectNode(doc, node, cb, mid, end) : mid;
};

const rectOf = (target: Range | Element) => {
  let top = Infinity;
  let bottom = -Infinity;
  for (const r of Array.from(target.getClientRects())) {
    top = Math.min(top, r.top);
    bottom = Math.max(bottom, r.bottom);
  }
  return { top, bottom };
};

/** First and last visible text positions between y=start and y=end (document coordinates). */
function visibleRange(doc: Document, start: number, end: number): Range {
  const NF = (doc.defaultView as any)?.NodeFilter || NodeFilter;
  const acceptNode = (node: any) => {
    const name = node.localName?.toLowerCase();
    if (name === 'script' || name === 'style') return NF.FILTER_REJECT;
    if (node.nodeType === 1) {
      const { top, bottom } = node.getBoundingClientRect();
      if (bottom < start || top > end) return NF.FILTER_REJECT;
      if (top >= start && bottom <= end) return NF.FILTER_ACCEPT;
    } else {
      if (!node.nodeValue?.trim()) return NF.FILTER_SKIP;
      const range = doc.createRange();
      range.selectNodeContents(node);
      const { top, bottom } = range.getBoundingClientRect();
      if (bottom >= start && top <= end) return NF.FILTER_ACCEPT;
    }
    return NF.FILTER_SKIP;
  };
  const walker = doc.createTreeWalker(doc.body, NF.SHOW_ELEMENT | NF.SHOW_TEXT | NF.SHOW_CDATA_SECTION, { acceptNode });
  const nodes: Node[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push(n);
    if (nodes.length > 4000) break;
  }
  const from: any = nodes[0] ?? doc.body;
  const to: any = nodes[nodes.length - 1] ?? from;
  const startOffset =
    from.nodeType === 1
      ? 0
      : bisectNode(doc, from, (a, b) => {
          const p = rectOf(a);
          const q = rectOf(b);
          if (p.bottom < start && q.top > start) return 0;
          return q.top > start ? -1 : 1;
        });
  const endOffset =
    to.nodeType === 1
      ? 0
      : bisectNode(doc, to, (a, b) => {
          const p = rectOf(a);
          const q = rectOf(b);
          if (p.bottom < end && q.top > end) return 0;
          return q.top > end ? -1 : 1;
        });
  const range = doc.createRange();
  range.setStart(from, startOffset);
  range.setEnd(to, endOffset);
  return range;
}

interface Slot {
  index: number;
  el: HTMLDivElement;
  frame: HTMLIFrameElement | null;
  doc: Document | null;
  overlayer: any;
  /** content height of the chapter in px (0 = not measured yet) */
  measured: number;
  /** current slot height in px (estimate or measured + gap) */
  height: number;
  state: 'empty' | 'loading' | 'ready';
  loading: Promise<void> | null;
  ro: ResizeObserver | null;
  token: number;
}

export class ContinuousScroller extends HTMLElement {
  static observedAttributes = ['margin', 'gap', 'max-inline-size'];

  #root: ShadowRoot;
  #container: HTMLDivElement;
  #content: HTMLDivElement;
  #slots: Slot[] = [];
  #byIndex = new Map<number, Slot>();
  #styles: any = null;
  #styleMap = new WeakMap<Document, [HTMLStyleElement, HTMLStyleElement]>();
  #pxPerByte = 0.42;
  #learned = 0;
  #raf = 0;
  #relocateTimer = 0;
  #navigating = 0;
  #destroyed = false;
  #lastWidth = 0;
  #resizeObs: ResizeObserver;
  #pending: Promise<void> = Promise.resolve();
  sections: any[] = [];
  bookDir = 'ltr';

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.innerHTML = `<style>
      :host { display: block; position: relative; width: 100%; height: 100%; overflow: hidden; }
      #container {
        position: absolute; inset: 0; overflow-x: hidden; overflow-y: auto;
        overscroll-behavior: contain; -webkit-overflow-scrolling: touch; overflow-anchor: none;
        scrollbar-width: thin;
      }
      #content { position: relative; width: 100%; box-sizing: border-box; }
      .slot { position: relative; width: 100%; overflow: hidden; contain: layout paint; }
      .slot > iframe { display: block; width: 100%; border: 0; }
      .slot.is-empty::after {
        content: ''; position: absolute; left: 50%; top: 48px; width: 22px; height: 22px; margin-left: -11px;
        border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; opacity: .25;
        animation: p2p-spin .9s linear infinite;
      }
      @keyframes p2p-spin { to { transform: rotate(360deg); } }
    </style><div id="container" part="container"><div id="content"></div></div>`;
    this.#container = this.#root.getElementById('container') as HTMLDivElement;
    this.#content = this.#root.getElementById('content') as HTMLDivElement;
    this.#container.addEventListener('scroll', this.#onScroll, { passive: true });
    this.#resizeObs = new ResizeObserver(() => {
      const w = Math.round(this.#container.clientWidth);
      if (w && w !== this.#lastWidth) {
        this.#lastWidth = w;
        this.#relayoutAll();
      }
    });
    this.#resizeObs.observe(this.#container);
  }

  // ---------------------------------------------------------------------------
  // Paginator-compatible properties
  // ---------------------------------------------------------------------------
  get scrolled(): boolean {
    return true;
  }
  get page(): number {
    return 0;
  }
  get pages(): number {
    return 0;
  }
  get size(): number {
    return this.#container.clientHeight;
  }
  get start(): number {
    return this.#container.scrollTop;
  }
  get end(): number {
    return this.#container.scrollTop + this.#container.clientHeight;
  }
  get atStart(): boolean {
    return this.#container.scrollTop <= 1;
  }
  get atEnd(): boolean {
    const c = this.#container;
    return c.scrollTop + c.clientHeight >= c.scrollHeight - 2;
  }

  attributeChangedCallback(): void {
    if (!this.#slots.length) return;
    this.#relayoutAll();
  }

  // ---------------------------------------------------------------------------
  // Layout numbers (same meaning as the paginator attributes)
  // ---------------------------------------------------------------------------
  #layout() {
    const width = this.#container.clientWidth || this.clientWidth || window.innerWidth;
    const margin = parseFloat(this.getAttribute('margin') || '48') || 48;
    const g = (parseFloat(this.getAttribute('gap') || '6%') || 6) / 100;
    const gap = (-g / (g - 1)) * width;
    const columnWidth = parseFloat(this.getAttribute('max-inline-size') || '720') || 720;
    return { width, margin, gap, columnWidth, height: this.#container.clientHeight || window.innerHeight };
  }

  open(book: any): void {
    this.bookDir = book.dir;
    this.sections = book.sections || [];
    book.transformTarget?.addEventListener('data', ({ detail }: any) => {
      if (detail.type !== 'text/css') return;
      const w = innerWidth;
      const h = innerHeight;
      detail.data = Promise.resolve(detail.data).then((data: string) =>
        data
          .replace(/(?<=[{\s;])-epub-/gi, '')
          .replace(/(\d*\.?\d+)vw/gi, (_: string, d: string) => (parseFloat(d) * w) / 100 + 'px')
          .replace(/(\d*\.?\d+)vh/gi, (_: string, d: string) => (parseFloat(d) * h) / 100 + 'px')
      );
    });
    const linear = this.sections
      .map((s: any, index: number) => ({ s, index }))
      .filter(({ s }: any) => s && s.linear !== 'no');
    const list = linear.length ? linear : this.sections.map((s: any, index: number) => ({ s, index }));
    const { margin } = this.#layout();
    this.#content.style.paddingTop = `${margin}px`;
    this.#content.style.paddingBottom = `${margin * 2}px`;
    for (const { index } of list) {
      const el = document.createElement('div');
      el.className = 'slot is-empty';
      const slot: Slot = {
        index,
        el,
        frame: null,
        doc: null,
        overlayer: null,
        measured: 0,
        height: 0,
        state: 'empty',
        loading: null,
        ro: null,
        token: 0,
      };
      slot.height = this.#estimate(slot);
      el.style.height = `${slot.height}px`;
      this.#content.append(el);
      this.#slots.push(slot);
      this.#byIndex.set(index, slot);
    }
    this.#lastWidth = Math.round(this.#container.clientWidth);
  }

  #estimate(slot: Slot): number {
    const size = Number(this.sections[slot.index]?.size) || 6000;
    return Math.max(160, Math.round(size * this.#pxPerByte));
  }

  // ---------------------------------------------------------------------------
  // Position keeping
  // ---------------------------------------------------------------------------
  #slotAt(y: number): Slot | null {
    // binary search over the slot tops
    const slots = this.#slots;
    if (!slots.length) return null;
    let lo = 0;
    let hi = slots.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (slots[mid].el.offsetTop <= y) lo = mid;
      else hi = mid - 1;
    }
    return slots[lo];
  }

  #readingLine(): number {
    const { margin } = this.#layout();
    return this.#container.scrollTop + Math.min(margin, this.#container.clientHeight * 0.12);
  }

  /** Run a layout change while keeping the text at the top of the screen where it is. */
  #preserve(fn: () => void): void {
    const c = this.#container;
    const anchor = this.#slotAt(this.#readingLine());
    if (!anchor) {
      fn();
      return;
    }
    const before = anchor.el.offsetTop;
    const beforeH = anchor.height;
    const offset = c.scrollTop - before;
    fn();
    const after = anchor.el.offsetTop;
    let nextTop = after + offset;
    if (anchor.height !== beforeH && beforeH > 0 && offset > 0) nextTop = after + offset * (anchor.height / beforeH);
    if (Math.abs(nextTop - c.scrollTop) >= 1) c.scrollTop = nextTop;
  }

  #setSlotHeight(slot: Slot, h: number): void {
    const height = Math.max(40, Math.round(h));
    if (height === slot.height) return;
    slot.height = height;
    slot.el.style.height = `${height}px`;
  }

  // ---------------------------------------------------------------------------
  // Loading / unloading chapters
  // ---------------------------------------------------------------------------
  #onScroll = (): void => {
    if (!this.#raf) {
      this.#raf = requestAnimationFrame(() => {
        this.#raf = 0;
        this.#ensureWindow();
      });
    }
    if (this.#navigating) return;
    window.clearTimeout(this.#relocateTimer);
    this.#relocateTimer = window.setTimeout(() => this.#emitRelocate('scroll'), 160);
  };

  #ensureWindow(): void {
    if (this.#destroyed || !this.#slots.length) return;
    const c = this.#container;
    const vh = c.clientHeight || window.innerHeight;
    const top = c.scrollTop;
    const wantFrom = top - vh * 1.2;
    const wantTo = top + vh * 2.4;
    const first = this.#slotAt(Math.max(0, wantFrom));
    const startIdx = first ? this.#slots.indexOf(first) : 0;
    for (let i = startIdx; i < this.#slots.length; i += 1) {
      const s = this.#slots[i];
      const sTop = s.el.offsetTop;
      if (sTop > wantTo) break;
      if (s.state === 'empty') void this.#load(s);
    }
    // unload far away chapters (keep their measured height so nothing moves)
    const loaded = this.#slots.filter((s) => s.state !== 'empty');
    if (loaded.length > MAX_LOADED) {
      const far = loaded
        .map((s) => {
          const sTop = s.el.offsetTop;
          const dist = sTop > top ? sTop - (top + vh) : top - (sTop + s.height);
          return { s, dist };
        })
        .filter((x) => x.dist > vh * 3 && x.s.state === 'ready')
        .sort((a, b) => b.dist - a.dist);
      for (const { s } of far.slice(0, loaded.length - MAX_LOADED)) this.#unload(s);
    }
  }

  #unload(slot: Slot): void {
    slot.token += 1;
    slot.ro?.disconnect();
    slot.ro = null;
    slot.overlayer?.element?.remove?.();
    slot.overlayer = null;
    slot.frame?.remove();
    slot.frame = null;
    slot.doc = null;
    slot.state = 'empty';
    slot.loading = null;
    slot.el.classList.add('is-empty');
    try {
      this.sections[slot.index]?.unload?.();
    } catch {
      // ignore
    }
  }

  #applyLayout(slot: Slot): void {
    const doc = slot.doc;
    if (!doc?.documentElement || !doc.body) return;
    const { gap, columnWidth, height, margin } = this.#layout();
    setImportant(doc.documentElement, {
      'box-sizing': 'border-box',
      padding: `0 ${gap}px`,
      'column-width': 'auto',
      height: 'auto',
      width: 'auto',
      overflow: 'hidden',
      'overflow-wrap': 'break-word',
    });
    setImportant(doc.body, {
      'max-width': `${columnWidth}px`,
      margin: 'auto',
      height: 'auto',
      'min-height': '0',
    });
    for (const el of Array.from(doc.body.querySelectorAll('img, svg, video')) as HTMLElement[]) {
      const cs = doc.defaultView?.getComputedStyle(el);
      setImportant(el, {
        'max-height': `${Math.max(200, height - margin * 2)}px`,
        'max-width': cs && cs.maxWidth !== 'none' && cs.maxWidth !== '0px' ? cs.maxWidth : '100%',
        'object-fit': 'contain',
        'box-sizing': 'border-box',
      });
    }
  }

  #measure(slot: Slot): void {
    const doc = slot.doc;
    if (!doc?.documentElement || !slot.frame) return;
    const h = Math.ceil(doc.documentElement.getBoundingClientRect().height);
    if (!h) return;
    const first = !slot.measured;
    slot.measured = h;
    this.#preserve(() => {
      slot.frame!.style.height = `${h}px`;
      if (slot.overlayer) slot.overlayer.element.style.height = `${h}px`;
      this.#setSlotHeight(slot, h + CHAPTER_GAP);
      if (first) this.#learn(slot, h);
    });
    slot.overlayer?.redraw?.();
  }

  /** Learn px-per-byte from real chapters and refresh the estimates of chapters not seen yet. */
  #learn(slot: Slot, h: number): void {
    const size = Number(this.sections[slot.index]?.size) || 0;
    if (size < 1500) return;
    const ratio = h / size;
    this.#learned += 1;
    const w = 1 / Math.min(this.#learned, 6);
    this.#pxPerByte = this.#learned === 1 ? ratio : this.#pxPerByte * (1 - w) + ratio * w;
    for (const s of this.#slots) if (!s.measured) this.#setSlotHeight(s, this.#estimate(s));
  }

  #load(slot: Slot): Promise<void> {
    if (slot.state === 'ready') return Promise.resolve();
    if (slot.loading) return slot.loading;
    slot.state = 'loading';
    const token = ++slot.token;
    slot.loading = (async () => {
      let src: string;
      try {
        src = await this.sections[slot.index].load();
      } catch (e) {
        console.warn(e);
        slot.state = 'empty';
        slot.loading = null;
        return;
      }
      if (token !== slot.token || this.#destroyed) return;
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-same-origin allow-scripts');
      frame.setAttribute('scrolling', 'no');
      frame.setAttribute('part', 'filter');
      frame.style.height = `${Math.max(120, slot.measured || slot.height - CHAPTER_GAP)}px`;
      frame.style.visibility = 'hidden';
      slot.el.prepend(frame);
      slot.frame = frame;
      await new Promise<void>((resolve) => {
        frame.addEventListener('load', () => resolve(), { once: true });
        frame.src = src;
      });
      if (token !== slot.token || this.#destroyed) return;
      const doc = frame.contentDocument;
      if (!doc) {
        slot.state = 'empty';
        slot.loading = null;
        return;
      }
      slot.doc = doc;
      if (doc.head) {
        const before = doc.createElement('style');
        doc.head.prepend(before);
        const after = doc.createElement('style');
        doc.head.append(after);
        this.#styleMap.set(doc, [before, after]);
      }
      this.#writeStyles(doc);
      // foliate's View sets lang/dir + link handling; the reader adds tap/selection + fonts
      this.dispatchEvent(new CustomEvent('load', { detail: { doc, index: slot.index } }));
      try {
        if (doc.body) doc.body.style.background = 'none';
      } catch {
        // ignore
      }
      this.#applyLayout(slot);
      this.dispatchEvent(
        new CustomEvent('create-overlayer', {
          detail: {
            doc,
            index: slot.index,
            attach: (overlayer: any) => {
              slot.overlayer = overlayer;
              slot.el.append(overlayer.element);
            },
          },
        })
      );
      slot.state = 'ready';
      slot.el.classList.remove('is-empty');
      frame.style.visibility = '';
      this.#measure(slot);
      const ro = new ResizeObserver(() => {
        if (token === slot.token) this.#measure(slot);
      });
      ro.observe(doc.body || doc.documentElement);
      slot.ro = ro;
      doc.fonts?.ready?.then(() => {
        if (token === slot.token) this.#measure(slot);
      });
      for (const img of Array.from(doc.images || [])) {
        if (!img.complete) img.addEventListener('load', () => token === slot.token && this.#measure(slot), { once: true });
      }
    })();
    return slot.loading;
  }

  #relayoutAll(): void {
    this.#preserve(() => {
      for (const s of this.#slots) {
        if (s.state !== 'ready') {
          if (!s.measured) this.#setSlotHeight(s, this.#estimate(s));
          continue;
        }
        this.#applyLayout(s);
      }
    });
    for (const s of this.#slots) if (s.state === 'ready') this.#measure(s);
    const { margin } = this.#layout();
    this.#content.style.paddingTop = `${margin}px`;
    this.#content.style.paddingBottom = `${margin * 2}px`;
  }

  // ---------------------------------------------------------------------------
  // Styles (reader settings)
  // ---------------------------------------------------------------------------
  #writeStyles(doc: Document): void {
    const pair = this.#styleMap.get(doc);
    if (!pair) return;
    const styles = this.#styles;
    if (Array.isArray(styles)) {
      pair[0].textContent = styles[0] ?? '';
      pair[1].textContent = styles[1] ?? '';
    } else pair[1].textContent = styles ?? '';
  }

  setStyles(styles: any): void {
    this.#styles = styles;
    for (const s of this.#slots) if (s.doc) this.#writeStyles(s.doc);
    requestAnimationFrame(() => {
      for (const s of this.#slots) if (s.state === 'ready') this.#measure(s);
    });
  }

  // ---------------------------------------------------------------------------
  // Relocation events
  // ---------------------------------------------------------------------------
  #emitRelocate(reason: string): void {
    if (this.#destroyed) return;
    const slot = this.#slotAt(this.#readingLine());
    if (!slot) return;
    if (slot.state !== 'ready' || !slot.doc) {
      void this.#load(slot).then(() => this.#emitRelocate(reason));
      return;
    }
    const c = this.#container;
    const slotTop = slot.el.offsetTop;
    const start = Math.max(0, this.#readingLine() - slotTop);
    const end = Math.max(start + 1, c.scrollTop + c.clientHeight - slotTop);
    let range: Range | null = null;
    try {
      range = visibleRange(slot.doc, start, end);
    } catch {
      range = null;
    }
    const fraction = slot.measured ? Math.min(1, Math.max(0, start / slot.measured)) : 0;
    this.dispatchEvent(new CustomEvent('relocate', { detail: { reason, range, index: slot.index, fraction } }));
  }

  // ---------------------------------------------------------------------------
  // Navigation
  // ---------------------------------------------------------------------------
  #slotFor(index: number): Slot | null {
    const exact = this.#byIndex.get(index);
    if (exact) return exact;
    // a non-linear section (e.g. a note page): go to the closest chapter after it
    return this.#slots.find((s) => s.index > index) || this.#slots[this.#slots.length - 1] || null;
  }

  async #goTo({ index, anchor, select }: { index: number; anchor?: any; select?: boolean }): Promise<void> {
    const slot = this.#slotFor(index);
    if (!slot) return;
    this.#navigating += 1;
    try {
      await this.#load(slot);
      if (!slot.doc) return;
      await Promise.race([slot.doc.fonts?.ready, new Promise((r) => setTimeout(r, 350))]);
      this.#measure(slot);
      const target = typeof anchor === 'function' ? anchor(slot.doc) : anchor;
      this.#scrollToTarget(slot, target);
      this.#ensureWindow();
      // chapters above may load and resize now; #preserve keeps this spot steady
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      this.#scrollToTarget(slot, target);
    } finally {
      this.#navigating -= 1;
    }
    this.#emitRelocate(select ? 'selection' : 'navigation');
  }

  #scrollToTarget(slot: Slot, target: any): void {
    const c = this.#container;
    const { margin } = this.#layout();
    const slotTop = slot.el.offsetTop;
    let y = slotTop;
    if (target && typeof target === 'object' && (target.getClientRects || target.startContainer)) {
      try {
        const rects = Array.from(uncollapse(target)?.getClientRects?.() || []) as DOMRect[];
        const rect = rects.find((r) => r.width > 0 && r.height > 0) || rects[0];
        if (rect) y = slotTop + rect.top - Math.min(margin, c.clientHeight * 0.12);
      } catch {
        // keep chapter start
      }
    } else if (typeof target === 'number' && slot.measured) {
      y = target >= 1 ? slotTop + slot.measured - c.clientHeight + margin : slotTop + target * slot.measured;
    }
    c.scrollTop = Math.max(0, y);
  }

  async goTo(target: any): Promise<void> {
    const resolved = await target;
    if (!resolved || typeof resolved.index !== 'number') return;
    if (resolved.index < 0 || resolved.index > this.sections.length - 1) return;
    this.#pending = this.#pending.then(() => this.#goTo(resolved)).catch(() => undefined);
    return this.#pending;
  }

  async scrollToAnchor(anchor: any, select?: boolean): Promise<void> {
    const doc = anchor?.startContainer?.ownerDocument || anchor?.ownerDocument;
    const slot = this.#slots.find((s) => s.doc && s.doc === doc);
    if (!slot) return;
    this.#scrollToTarget(slot, anchor);
    this.#emitRelocate(select ? 'selection' : 'anchor');
  }

  #scrollBy(dy: number): Promise<void> {
    return new Promise((resolve) => {
      this.#container.scrollBy({ top: dy, behavior: 'smooth' });
      window.setTimeout(resolve, 320);
    });
  }

  async prev(distance?: number): Promise<void> {
    await this.#scrollBy(-(distance ?? this.#container.clientHeight * 0.88));
  }

  async next(distance?: number): Promise<void> {
    await this.#scrollBy(distance ?? this.#container.clientHeight * 0.88);
  }

  #currentIndexPos(): number {
    const slot = this.#slotAt(this.#readingLine());
    return slot ? this.#slots.indexOf(slot) : 0;
  }

  prevSection(): Promise<void> {
    const i = this.#currentIndexPos();
    const s = this.#slots[Math.max(0, i - 1)];
    return s ? this.goTo({ index: s.index }) : Promise.resolve();
  }

  nextSection(): Promise<void> {
    const i = this.#currentIndexPos();
    const s = this.#slots[Math.min(this.#slots.length - 1, i + 1)];
    return s ? this.goTo({ index: s.index }) : Promise.resolve();
  }

  firstSection(): Promise<void> {
    return this.#slots[0] ? this.goTo({ index: this.#slots[0].index }) : Promise.resolve();
  }

  lastSection(): Promise<void> {
    const s = this.#slots[this.#slots.length - 1];
    return s ? this.goTo({ index: s.index }) : Promise.resolve();
  }

  getContents(): { index: number; overlayer: any; doc: Document }[] {
    return this.#slots
      .filter((s) => s.state === 'ready' && s.doc)
      .map((s) => ({ index: s.index, overlayer: s.overlayer, doc: s.doc as Document }));
  }

  focusView(): void {
    const slot = this.#slotAt(this.#readingLine());
    slot?.doc?.defaultView?.focus();
  }

  destroy(): void {
    this.#destroyed = true;
    window.clearTimeout(this.#relocateTimer);
    if (this.#raf) cancelAnimationFrame(this.#raf);
    this.#resizeObs.disconnect();
    this.#container.removeEventListener('scroll', this.#onScroll);
    for (const s of this.#slots) if (s.state !== 'empty') this.#unload(s);
  }
}

export function defineContinuousScroller(): void {
  if (!customElements.get(TAG)) customElements.define(TAG, ContinuousScroller);
}

/**
 * Open a book in a <foliate-view>, using the continuous scroller instead of foliate's paginator
 * for reflowable books when `continuous` is true. (foliate-view creates its renderer with
 * document.createElement('foliate-paginator'); that one call is redirected while the book opens.)
 */
export async function openWithRenderer(view: any, book: any, continuous: boolean): Promise<void> {
  if (!continuous) {
    await view.open(book);
    return;
  }
  defineContinuousScroller();
  const doc = document as Document & { createElement: Document['createElement'] };
  const original = Document.prototype.createElement;
  const patched = function (this: Document, tagName: string, options?: ElementCreationOptions) {
    if (typeof tagName === 'string' && tagName.toLowerCase() === 'foliate-paginator') {
      return original.call(this, TAG, options);
    }
    return original.call(this, tagName, options);
  };
  Object.defineProperty(doc, 'createElement', { value: patched, configurable: true, writable: true });
  try {
    await view.open(book);
  } finally {
    delete (doc as unknown as Record<string, unknown>).createElement;
  }
}
```


### New file: `src/lib/books/bookAutoSync.ts`

```ts
/**
 * P2P Books — saves changes made offline automatically, as soon as the website can be reached.
 *
 * Positions, highlights, notes, bookmarks and reader settings are always saved on the device first
 * (marked "not yet on the server"). If the server cannot be reached — no internet, reading mode,
 * or the website being down / showing 404 — they simply stay marked and this module sends them
 * later:
 *   - when the browser comes back online,
 *   - when the app comes back to the screen,
 *   - when a book is closed (reading mode ends),
 *   - and on a slowly growing timer (20 s → 10 min) while something is still waiting.
 * Nothing runs when nothing is waiting. Started once per signed-in user (App.tsx).
 */
import { SYNC_DONE, SYNC_FAILED, hasUnsyncedChanges, syncLibrary } from './bookSync.ts';
import { isReadingPaused, onReadingModeChange } from './readingMode.ts';

const MIN_DELAY = 20_000;
const MAX_DELAY = 10 * 60_000;

let activeUid: string | null = null;
let stopCurrent: (() => void) | null = null;

export function startBooksAutoSync(uid: string): () => void {
  if (activeUid === uid && stopCurrent) return stopCurrent;
  stopCurrent?.();
  activeUid = uid;

  let timer = 0;
  let delay = MIN_DELAY;
  let running = false;
  let stopped = false;

  const schedule = (ms = delay) => {
    if (stopped) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void attempt('timer'), ms);
  };

  const attempt = async (_reason: string) => {
    if (stopped || running) return;
    if (isReadingPaused()) return; // retried when the book closes
    running = true;
    try {
      if (!(await hasUnsyncedChanges(uid))) {
        window.clearTimeout(timer);
        delay = MIN_DELAY;
        return;
      }
      if (!navigator.onLine) {
        schedule();
        return;
      }
      const ok = await syncLibrary(uid);
      if (ok && !(await hasUnsyncedChanges(uid))) {
        window.clearTimeout(timer);
        delay = MIN_DELAY;
      } else {
        schedule();
        delay = Math.min(MAX_DELAY, Math.round(delay * 1.8));
      }
    } catch {
      schedule();
      delay = Math.min(MAX_DELAY, Math.round(delay * 1.8));
    } finally {
      running = false;
    }
  };

  const soon = (ms: number) => () => {
    if (stopped) return;
    delay = MIN_DELAY;
    schedule(ms);
  };
  const onOnline = soon(1500);
  const onVisible = () => {
    if (document.visibilityState === 'visible') soon(1200)();
  };
  const onFailed = () => {
    // a sync somewhere failed: make sure a retry is planned
    if (!stopped) schedule();
  };
  const onDone = () => {
    window.clearTimeout(timer);
    delay = MIN_DELAY;
  };
  const offReading = onReadingModeChange((paused) => {
    if (!paused) soon(2500)();
  });

  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener(SYNC_FAILED, onFailed);
  window.addEventListener(SYNC_DONE, onDone);
  // first check shortly after start (e.g. changes saved while the site was down last time)
  schedule(4000);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(timer);
    window.removeEventListener('online', onOnline);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener(SYNC_FAILED, onFailed);
    window.removeEventListener(SYNC_DONE, onDone);
    offReading();
    if (activeUid === uid) {
      activeUid = null;
      stopCurrent = null;
    }
  };
  stopCurrent = stop;
  return stop;
}
```


### New file: `src/lib/books/booksStandalone.ts`

```ts
/**
 * P2P Books as its own home-screen app (/books).
 *
 * - The library opens at /books without going through the chats, and keeps working when the
 *   website cannot be reached (the app shell comes from the service worker cache, the books and
 *   their positions from this device).
 * - While /books is open, the page points to its own manifest (/books.webmanifest: "P2P Books",
 *   orange icon, start_url /books), so "Install" / "Add to Home screen" creates a P2P Books icon.
 */
import { readShellCache } from '../shellCache.ts';

const UID_KEY = 'p2p_books_uid';

/** Remember which account's library is on this device (used by /books when signed out offline). */
export function rememberBooksUser(uid: string): void {
  try {
    localStorage.setItem(UID_KEY, uid);
  } catch {
    // ignore
  }
}

/** Library owner for /books: the signed-in user, else the last account that used Books here. */
export function booksUserId(authUid?: string | null): string | null {
  if (authUid) return authUid;
  try {
    if (localStorage.getItem('p2p_explicit_logout') === '1') return null;
  } catch {
    // ignore
  }
  const cached = readShellCache()?.user?.id;
  if (cached) return cached;
  try {
    return localStorage.getItem(UID_KEY);
  } catch {
    return null;
  }
}

export function isBooksPath(path = window.location.pathname): boolean {
  return path === '/books' || path.startsWith('/books/');
}

// ---------------------------------------------------------------------------
// Own manifest / icon while /books is open
// ---------------------------------------------------------------------------
interface Saved {
  manifest: string | null;
  appleIcon: string | null;
  appleTitle: string | null;
  theme: string | null;
  title: string;
}
let saved: Saved | null = null;

const q = <T extends Element>(sel: string) => document.head.querySelector<T>(sel);

export function applyBooksAppIdentity(): () => void {
  if (saved) return restoreIdentity;
  const manifest = q<HTMLLinkElement>('link[rel="manifest"]');
  const apple = q<HTMLLinkElement>('link[rel="apple-touch-icon"]');
  const appleTitle = q<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
  const theme = q<HTMLMetaElement>('meta[name="theme-color"]');
  saved = {
    manifest: manifest?.getAttribute('href') ?? null,
    appleIcon: apple?.getAttribute('href') ?? null,
    appleTitle: appleTitle?.getAttribute('content') ?? null,
    theme: theme?.getAttribute('content') ?? null,
    title: document.title,
  };
  let link = manifest;
  if (!link) {
    link = document.createElement('link');
    link.rel = 'manifest';
    document.head.append(link);
  }
  link.setAttribute('href', '/books.webmanifest');
  apple?.setAttribute('href', '/books-apple-touch-icon.png');
  appleTitle?.setAttribute('content', 'P2P Books');
  document.title = 'P2P Books';
  return restoreIdentity;
}

function restoreIdentity(): void {
  if (!saved) return;
  const s = saved;
  saved = null;
  const manifest = q<HTMLLinkElement>('link[rel="manifest"]');
  if (manifest) {
    if (s.manifest) manifest.setAttribute('href', s.manifest);
    else manifest.remove();
  }
  if (s.appleIcon) q<HTMLLinkElement>('link[rel="apple-touch-icon"]')?.setAttribute('href', s.appleIcon);
  if (s.appleTitle) q<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', s.appleTitle);
  if (s.theme) q<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', s.theme);
  document.title = s.title;
}

// ---------------------------------------------------------------------------
// Install prompt (Chrome / Edge / Android). Captured as early as possible.
// ---------------------------------------------------------------------------
interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
let deferred: InstallEvent | null = null;
export const BOOKS_INSTALL_READY = 'p2p:books-install-ready';
let listening = false;

export function listenForBooksInstall(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('beforeinstallprompt', (e) => {
    if (!isBooksPath()) return;
    e.preventDefault();
    deferred = e as InstallEvent;
    window.dispatchEvent(new Event(BOOKS_INSTALL_READY));
  });
  window.addEventListener('appinstalled', () => {
    if (isBooksPath()) deferred = null;
  });
}

export function canInstallBooks(): boolean {
  return Boolean(deferred);
}

export async function installBooks(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const ev = deferred;
  if (!ev) return 'unavailable';
  try {
    await ev.prompt();
    const r = await ev.userChoice;
    if (r.outcome === 'accepted') deferred = null;
    return r.outcome;
  } catch {
    return 'unavailable';
  }
}

export function isRunningAsInstalledApp(): boolean {
  try {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: minimal-ui)').matches ||
      (navigator as { standalone?: boolean }).standalone === true
    );
  } catch {
    return false;
  }
}

export type DeviceKind = 'ios' | 'android' | 'android-app' | 'desktop';

export function deviceKind(): DeviceKind {
  const ua = navigator.userAgent || '';
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) return 'ios';
  if (/Android/i.test(ua)) {
    return /; wv\)/.test(ua) || window.P2PNative ? 'android-app' : 'android';
  }
  return 'desktop';
}
```


### New file: `src/components/books/AddToHomeSheet.tsx`

```tsx
/**
 * P2P Books — "Add to Home Screen" sheet. Puts a P2P Books icon on the phone / computer that
 * opens the library directly (/books), without the chats, and works even when the website is
 * down (books, places, highlights and settings are on the device; changes sync later).
 */
import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Check, Copy, Download, MoreVertical, Share, SquarePlus, X } from 'lucide-react';
import {
  BOOKS_INSTALL_READY,
  canInstallBooks,
  deviceKind,
  installBooks,
} from '../../lib/books/booksStandalone.ts';

interface Props {
  onClose: () => void;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 items-start">
      <span
        className="shrink-0 w-6 h-6 rounded-full text-[12px] font-bold flex items-center justify-center text-white"
        style={{ background: 'var(--pb-accent)' }}
      >
        {n}
      </span>
      <span className="text-[14px] leading-snug pt-0.5">{children}</span>
    </li>
  );
}

export default function AddToHomeSheet({ onClose, showToast }: Props) {
  const [canInstall, setCanInstall] = useState(canInstallBooks());
  const [copied, setCopied] = useState(false);
  const kind = deviceKind();
  const link = `${window.location.origin}/books`;

  useEffect(() => {
    const on = () => setCanInstall(canInstallBooks());
    window.addEventListener(BOOKS_INSTALL_READY, on);
    return () => window.removeEventListener(BOOKS_INSTALL_READY, on);
  }, []);

  const install = async () => {
    const r = await installBooks();
    if (r === 'accepted') {
      showToast('P2P Books was added to your home screen', 'success');
      onClose();
    } else if (r === 'unavailable') setCanInstall(false);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast(link, 'info');
    }
  };

  const icon = (
    <span
      aria-hidden
      className="w-[54px] h-[54px] rounded-[14px] shrink-0 flex items-center justify-center shadow-md"
      style={{ background: 'linear-gradient(180deg,#FFB340,#FF6B00)' }}
    >
      <svg viewBox="0 0 512 512" width="34" height="34">
        <path fill="#fff" d="M256 168c-34-26-82-38-142-36v220c60-2 108 10 142 36z" />
        <path fill="#f3f3f3" d="M256 168c34-26 82-38 142-36v220c-60-2-108 10-142 36z" />
      </svg>
    </span>
  );

  return (
    <>
      <motion.div
        className="absolute inset-0 z-40"
        style={{ background: 'rgba(0,0,0,.32)' }}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
      />
      <motion.div
        role="dialog"
        aria-label="Add P2P Books to Home Screen"
        className="pb-glass pb-glass-strong pb-sheet absolute left-1/2 z-50 w-[calc(100%-16px)] max-w-[480px] max-h-[86dvh] overflow-y-auto"
        style={{ bottom: 'calc(env(safe-area-inset-bottom) + 8px)', x: '-50%' }}
        initial={{ y: 60, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 60, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 420, damping: 36 }}
      >
        <div className="flex items-center gap-3 p-4 pb-2">
          {icon}
          <div className="min-w-0 flex-1">
            <p className="font-bold text-[17px]">Add P2P Books to Home Screen</p>
            <p className="text-[13px]" style={{ color: 'var(--pb-fg-2)' }}>
              Opens your library directly. Works offline — even when the website is down.
            </p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="pb-icon-btn pb-press shrink-0">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-4 pb-4 space-y-4">
          {canInstall && (
            <button
              type="button"
              onClick={() => void install()}
              className="pb-pill pb-press w-full h-12 text-white font-semibold flex items-center justify-center gap-2"
              style={{ background: 'var(--pb-accent)' }}
            >
              <Download className="w-5 h-5" /> Add to Home Screen
            </button>
          )}

          {kind === 'ios' && (
            <ol className="space-y-3">
              <Step n={1}>
                Open this page in <b>Safari</b> and tap <Share className="inline w-4 h-4 -mt-1" /> <b>Share</b>.
              </Step>
              <Step n={2}>
                Scroll and tap <SquarePlus className="inline w-4 h-4 -mt-1" /> <b>Add to Home Screen</b>.
              </Step>
              <Step n={3}>
                Keep the name <b>P2P Books</b> and tap <b>Add</b>.
              </Step>
            </ol>
          )}

          {kind === 'android' && !canInstall && (
            <ol className="space-y-3">
              <Step n={1}>
                In Chrome, tap the <MoreVertical className="inline w-4 h-4 -mt-1" /> menu (top right).
              </Step>
              <Step n={2}>
                Tap <b>Add to Home screen</b> (or <b>Install app</b>), then <b>Add</b>.
              </Step>
              <Step n={3}>
                Already installed p2p? You can also long-press the <b>p2p</b> icon and drag <b>P2P Books</b> to
                your home screen.
              </Step>
            </ol>
          )}

          {kind === 'android-app' && (
            <ol className="space-y-3">
              <Step n={1}>Copy the P2P Books link below.</Step>
              <Step n={2}>
                Open it in <b>Chrome</b>, tap the <MoreVertical className="inline w-4 h-4 -mt-1" /> menu and choose{' '}
                <b>Add to Home screen</b>.
              </Step>
              <Step n={3}>Your books and highlights are shared with the app on this phone after you sign in once.</Step>
            </ol>
          )}

          {kind === 'desktop' && !canInstall && (
            <ol className="space-y-3">
              <Step n={1}>
                <b>Chrome / Edge:</b> click the install icon in the address bar, or open the{' '}
                <MoreVertical className="inline w-4 h-4 -mt-1" /> menu → <b>Cast, save and share</b> →{' '}
                <b>Install page as app</b> (Edge: <b>Apps</b> → <b>Install this site as an app</b>).
              </Step>
              <Step n={2}>
                <b>Safari (Mac):</b> <b>File</b> → <b>Add to Dock</b>.
              </Step>
            </ol>
          )}

          <div className="pb-glass rounded-2xl flex items-center gap-2 pl-3 pr-1.5 h-11">
            <span className="flex-1 truncate text-[13px] font-medium">{link}</span>
            <button type="button" onClick={() => void copy()} className="pb-pill pb-press h-8 px-3 text-[13px] font-semibold flex items-center gap-1.5">
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>

          <p className="text-[12px] leading-relaxed" style={{ color: 'var(--pb-fg-2)' }}>
            Open P2P Books once while online on this device so it is saved for offline use. Books you read, your
            place, highlights and settings stay on this device; anything changed while offline is saved to your
            account automatically when the website is back.
          </p>
        </div>
      </motion.div>
    </>
  );
}
```


### New file: `src/pages/BooksPage.tsx`

```tsx
/**
 * /books — P2P Books as its own page / home-screen app.
 * Opens straight into the library (no chats), works with no internet and when the website is
 * down: the page itself comes from the service worker cache, books and positions from IndexedDB.
 */
import React, { Suspense, lazy, useEffect } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import {
  applyBooksAppIdentity,
  booksUserId,
} from '../lib/books/booksStandalone.ts';

const P2PBooks = lazy(() => import('../components/books/P2PBooks.tsx'));

interface Props {
  onNavigate: (path: string, opts?: { replace?: boolean; resetStack?: boolean }) => void;
  addToHome?: boolean;
}

export function BooksPage({ onNavigate, addToHome = false }: Props) {
  const { user } = useAuth();
  const uid = booksUserId(user?.id);

  useEffect(() => applyBooksAppIdentity(), []);

  if (!uid) {
    return (
      <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-4 p-8 text-center bg-[#F2F2F7] dark:bg-black text-slate-900 dark:text-white">
        <span
          aria-hidden
          className="w-[76px] h-[76px] rounded-[20px] flex items-center justify-center shadow-lg"
          style={{ background: 'linear-gradient(180deg,#FFB340,#FF6B00)' }}
        >
          <svg viewBox="0 0 512 512" width="48" height="48">
            <path fill="#fff" d="M256 168c-34-26-82-38-142-36v220c60-2 108 10 142 36z" />
            <path fill="#f3f3f3" d="M256 168c34-26 82-38 142-36v220c-60-2-108 10-142 36z" />
          </svg>
        </span>
        <h1 className="text-[26px] font-extrabold tracking-tight">P2P Books</h1>
        <p className="max-w-[340px] text-[15px] text-slate-500 dark:text-slate-400">
          Sign in once on this device to open your library. After that, P2P Books works offline.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('/login?next=/books')}
          className="h-11 px-6 rounded-full bg-[#0a84ff] text-white font-semibold"
        >
          Sign in
        </button>
      </div>
    );
  }

  const close = () => onNavigate(user || uid ? '/chats' : '/', { resetStack: true });

  return (
    <Suspense fallback={<div className="min-h-[100dvh] bg-[#F2F2F7] dark:bg-black" />}>
      <P2PBooks userId={uid} onClose={close} standalone startWithAddToHome={addToHome} />
    </Suspense>
  );
}
```


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `package.json`

**Edit 1** — in `package.json` replace this block:

```json
    "lint": "tsc --noEmit"
  },
  "dependencies": {
    "@google/genai": "^3.6.1",
    "@pixiv/three-vrm": "3.6.1",
    "@pixiv/three-vrm-animation": "3.6.1",
```

with:

```json
    "lint": "tsc --noEmit"
  },
  "dependencies": {
    "@fontsource/crimson-pro": "5.3.1",
    "@fontsource/eb-garamond": "5.3.1",
    "@fontsource/frank-ruhl-libre": "5.3.1",
    "@fontsource/literata": "5.3.1",
    "@fontsource/noto-naskh-arabic": "5.3.1",
    "@fontsource/noto-nastaliq-urdu": "5.3.1",
    "@fontsource/noto-serif-bengali": "5.3.1",
    "@fontsource/noto-serif-devanagari": "5.3.1",
    "@fontsource/noto-serif-gujarati": "5.3.1",
    "@fontsource/noto-serif-gurmukhi": "5.3.1",
    "@fontsource/noto-serif-kannada": "5.3.1",
    "@fontsource/noto-serif-malayalam": "5.3.1",
    "@fontsource/noto-serif-sinhala": "5.3.1",
    "@fontsource/noto-serif-tamil": "5.3.1",
    "@fontsource/noto-serif-telugu": "5.3.1",
    "@fontsource/noto-serif-thai": "5.3.1",
    "@fontsource/pt-serif": "5.3.1",
    "@google/genai": "^3.6.1",
    "@pixiv/three-vrm": "3.6.1",
    "@pixiv/three-vrm-animation": "3.6.1",
```


### File: `vite.config.ts`

**Edit 2** — in `vite.config.ts` replace this block:

```ts
import zlib from 'zlib';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
```

with:

```ts
import zlib from 'zlib';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { BOOKS_ICONS } from './src/lib/books/booksIconsData.ts';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // P2P Books home-screen icons (stored as text in src/lib/books/booksIconsData.ts).
      // Emitted before the PWA plugin builds its precache list, so they work offline too.
      {
        name: 'p2p-books-icons',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            const name = (req.url || '').split('?')[0].replace(/^\//, '');
            const data = BOOKS_ICONS[name];
            if (!data) return next();
            res.setHeader('Content-Type', 'image/png');
            res.end(Buffer.from(data, 'base64'));
          });
        },
        generateBundle() {
          for (const [fileName, data] of Object.entries(BOOKS_ICONS)) {
            this.emitFile({ type: 'asset', fileName, source: Buffer.from(data, 'base64') });
          }
        },
      },
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
```

**Edit 3** — in `vite.config.ts` replace this block:

```ts
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'push-sw.js',
        ],
        manifest: {
          id: '/',
```

with:

```ts
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'push-sw.js',
          'books.webmanifest',
        ],
        manifest: {
          id: '/',
```

**Edit 4** — in `vite.config.ts` replace this block:

```ts
          theme_color: '#00A884',
          background_color: '#000000',
          categories: ['communication', 'social'],
          icons: [
            {
              src: '/pwa-192x192.png',
```

with:

```ts
          theme_color: '#00A884',
          background_color: '#000000',
          categories: ['communication', 'social'],
          // Long-press the app icon → "P2P Books" opens the library directly (works offline).
          shortcuts: [
            {
              name: 'P2P Books',
              short_name: 'Books',
              description: 'Open your library',
              url: '/books',
              icons: [{ src: '/books-192.png', sizes: '192x192', type: 'image/png' }],
            },
          ],
          icons: [
            {
              src: '/pwa-192x192.png',
```

**Edit 5** — in `vite.config.ts` replace this block:

```ts
        workbox: {
          importScripts: ['/push-sw.js'],
          globPatterns: ['**/*.{js,css,html,ico,png,jpg,svg,webp,woff2}'],
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
```

with:

```ts
        workbox: {
          importScripts: ['/push-sw.js'],
          globPatterns: ['**/*.{js,css,html,ico,png,jpg,svg,webp,woff2}'],
          // P2P Books language fonts (Nastaliq, Devanagari, ...) are NOT precached: each reader
          // downloads only the fonts of the books they open, and keeps them for offline use.
          globIgnores: [
            '**/assets/{noto-*,frank-ruhl-libre-*,pt-serif-*,literata-*,eb-garamond-*,crimson-pro-*}.woff2',
          ],
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
```

**Edit 6** — in `vite.config.ts` replace this block:

```ts
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/api/exclusives/asset/'),
              handler: 'CacheFirst',
```

with:

```ts
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              // P2P Books: language fonts, cached on first use (see src/lib/books/bookFonts.ts).
              urlPattern: ({ url }) =>
                url.pathname.startsWith('/assets/') &&
                /^\/assets\/(noto-|frank-ruhl-libre-|pt-serif-|literata-|eb-garamond-|crimson-pro-).*\.woff2$/.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'p2p-books-fonts',
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/api/exclusives/asset/'),
              handler: 'CacheFirst',
```


### File: `src/main.tsx`

**Edit 7** — in `src/main.tsx` replace this block:

```tsx
import './index.css';
import { initLiquidGlass } from './lib/liquidGlass.ts';
import { initPerf } from './lib/perf.ts';

initPerf();
initLiquidGlass();

if (typeof window !== 'undefined') {
  window.addEventListener(
```

with:

```tsx
import './index.css';
import { initLiquidGlass } from './lib/liquidGlass.ts';
import { initPerf } from './lib/perf.ts';
import { applyBooksAppIdentity, isBooksPath, listenForBooksInstall } from './lib/books/booksStandalone.ts';

initPerf();
initLiquidGlass();
// P2P Books home-screen app: own manifest/icon on /books, install prompt captured early.
listenForBooksInstall();
if (typeof window !== 'undefined' && isBooksPath()) applyBooksAppIdentity();

if (typeof window !== 'undefined') {
  window.addEventListener(
```


### File: `src/App.tsx`

**Edit 8** — in `src/App.tsx` replace this block:

```tsx
const SaleCalculatorPage = lazy(() =>
  import('./pages/SaleCalculatorPage.tsx').then((m) => ({ default: m.SaleCalculatorPage }))
);
const InvitePage = lazy(() =>
  import('./pages/InvitePage.tsx').then((m) => ({ default: m.InvitePage }))
);
```

with:

```tsx
const SaleCalculatorPage = lazy(() =>
  import('./pages/SaleCalculatorPage.tsx').then((m) => ({ default: m.SaleCalculatorPage }))
);
const BooksPage = lazy(() =>
  import('./pages/BooksPage.tsx').then((m) => ({ default: m.BooksPage }))
);
const InvitePage = lazy(() =>
  import('./pages/InvitePage.tsx').then((m) => ({ default: m.InvitePage }))
);
```

**Edit 9** — in `src/App.tsx` replace this block:

```tsx
    if (pathname === '/calculator') {
      return <SaleCalculatorPage onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
    }
    if (pathname.startsWith('/invite/')) {
      const token = pathname.slice('/invite/'.length).split('/')[0];
      return <InvitePage token={token} onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
```

with:

```tsx
    if (pathname === '/calculator') {
      return <SaleCalculatorPage onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
    }
    // P2P Books on its own (home-screen icon). Before the sign-in checks on purpose: it must open
    // instantly and offline, even when the server cannot be reached.
    if (pathname === '/books' || pathname.startsWith('/books/')) {
      return <BooksPage onNavigate={navigate} addToHome={searchParams.get('add') === '1'} />;
    }
    if (pathname.startsWith('/invite/')) {
      const token = pathname.slice('/invite/'.length).split('/')[0];
      return <InvitePage token={token} onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
```

**Edit 10** — in `src/App.tsx` replace this block:

```tsx
  );
}

function CallOverlayMount() {
  const { activeCall } = useCalls();
  if (!activeCall) return null;
```

with:

```tsx
  );
}

/** Saves P2P Books changes made offline / while the site was down, once it can be reached. */
function BooksAutoSync() {
  const { user } = useAuth();
  const uid = user?.id || null;
  useEffect(() => {
    if (!uid) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    const t = window.setTimeout(() => {
      void import('./lib/books/bookAutoSync.ts')
        .then((m) => {
          if (!cancelled) stop = m.startBooksAutoSync(uid);
        })
        .catch(() => undefined);
    }, 3000);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
      stop?.();
    };
  }, [uid]);
  return null;
}

function CallOverlayMount() {
  const { activeCall } = useCalls();
  if (!activeCall) return null;
```

**Edit 11** — in `src/App.tsx` replace this block:

```tsx
          <CallProvider>
            <AppRouter />
            <CallOverlayMount />
          </CallProvider>
        </AuthProvider>
      </ToastProvider>
```

with:

```tsx
          <CallProvider>
            <AppRouter />
            <CallOverlayMount />
            <BooksAutoSync />
          </CallProvider>
        </AuthProvider>
      </ToastProvider>
```


### File: `src/components/books/readerThemes.ts`

**Edit 12** — in `src/components/books/readerThemes.ts` replace this block:

```ts
  const px = (16 * prefs.fontSize) / 100;
  return `
@namespace epub "http://www.idpf.org/2007/ops";
html { color-scheme: ${theme.dark ? 'dark' : 'light'}; font-size: ${px.toFixed(2)}px !important; -webkit-text-size-adjust: none; text-size-adjust: none; }
html, body { background: transparent !important; color: ${theme.fg} !important; }
body { font-size: 1rem !important; ${font ? `font-family: ${font} !important;` : ''} }
${font ? 'body *:not(pre):not(code):not(kbd):not(samp):not(tt) { font-family: inherit !important; }' : ''}
```

with:

```ts
  const px = (16 * prefs.fontSize) / 100;
  return `
@namespace epub "http://www.idpf.org/2007/ops";
html { color-scheme: ${theme.dark ? 'dark' : 'light'}; font-size: ${px.toFixed(2)}px !important; -webkit-text-size-adjust: none; text-size-adjust: none; --p2p-lh: ${prefs.lineHeight};${font ? ` --p2p-latin-font: ${font};` : ''} }
html, body { background: transparent !important; color: ${theme.fg} !important; }
body { font-size: 1rem !important; ${font ? `font-family: ${font} !important;` : ''} }
${font ? 'body *:not(pre):not(code):not(kbd):not(samp):not(tt) { font-family: inherit !important; }' : ''}
```


### File: `src/lib/books/bookStore.ts`

**Edit 13** — in `src/lib/books/bookStore.ts` replace this block:

```ts
  deletedAt: number | null;
  dirty: boolean; // has local changes the server has not seen yet
  source?: 'translate' | 'import';
}

const DB_NAME = 'p2p-books';
```

with:

```ts
  deletedAt: number | null;
  dirty: boolean; // has local changes the server has not seen yet
  source?: 'translate' | 'import';
  /** detected language of the book (device only; picks the automatic reading font) */
  lang?: string;
}

const DB_NAME = 'p2p-books';
```


### File: `src/lib/books/bookFormats.ts`

**Edit 14** — in `src/lib/books/bookFormats.ts` replace this block:

```ts
 *  - readBookInfo(): title, author and a small cover thumbnail for the library.
 */
import type { BookFormat } from './bookStore.ts';

export const SUPPORTED_EXT = ['epub', 'mobi', 'azw3', 'azw', 'prc', 'fb2', 'fbz', 'cbz', 'pdf', 'txt'];
export const MAX_BOOK_BYTES = 300 * 1024 * 1024;
```

with:

```ts
 *  - readBookInfo(): title, author and a small cover thumbnail for the library.
 */
import type { BookFormat } from './bookStore.ts';
import { detectBookLanguage } from './bookLang.ts';

export const SUPPORTED_EXT = ['epub', 'mobi', 'azw3', 'azw', 'prc', 'fb2', 'fbz', 'cbz', 'pdf', 'txt'];
export const MAX_BOOK_BYTES = 300 * 1024 * 1024;
```

**Edit 15** — in `src/lib/books/bookFormats.ts` replace this block:

```ts
  file: Blob,
  format: BookFormat,
  fileName: string
): Promise<{ title: string; author: string; cover: Blob | null }> {
  const fallback = stripExt(fileName);
  try {
    const book = await openBookObject(file, format, fileName);
```

with:

```ts
  file: Blob,
  format: BookFormat,
  fileName: string
): Promise<{ title: string; author: string; cover: Blob | null; lang?: string }> {
  const fallback = stripExt(fileName);
  try {
    const book = await openBookObject(file, format, fileName);
```

**Edit 16** — in `src/lib/books/bookFormats.ts` replace this block:

```ts
    } catch {
      cover = null;
    }
    try {
      book?.destroy?.();
    } catch {
      // ignore
    }
    return { title: title.slice(0, 200), author: author.slice(0, 160), cover };
  } catch {
    return { title: fallback, author: '', cover: null };
  }
```

with:

```ts
    } catch {
      cover = null;
    }
    // language → automatic reading font (so the font can be saved for offline use right away)
    let lang = '';
    if (book?.rendition?.layout !== 'pre-paginated') {
      try {
        lang = await Promise.race([
          detectBookLanguage(book),
          new Promise<string>((r) => setTimeout(() => r(''), 3000)),
        ]);
      } catch {
        lang = '';
      }
    }
    try {
      book?.destroy?.();
    } catch {
      // ignore
    }
    return { title: title.slice(0, 200), author: author.slice(0, 160), cover, lang };
  } catch {
    return { title: fallback, author: '', cover: null };
  }
```


### File: `src/lib/books/bookSync.ts`

**Edit 17** — in `src/lib/books/bookSync.ts` replace this block:

```ts

export const LIBRARY_CHANGED = 'p2p:books-library-changed';
const notifyChanged = () => window.dispatchEvent(new Event(LIBRARY_CHANGED));

function mergeById<T extends { id: string; u: number; d?: 1 }>(a: T[], b: T[]): T[] {
  const map = new Map<string, T>();
```

with:

```ts

export const LIBRARY_CHANGED = 'p2p:books-library-changed';
const notifyChanged = () => window.dispatchEvent(new Event(LIBRARY_CHANGED));
/** A sync could not reach the server (offline / site down). bookAutoSync.ts retries later. */
export const SYNC_FAILED = 'p2p:books-sync-failed';
/** Everything this device changed is saved on the server. */
export const SYNC_DONE = 'p2p:books-sync-done';
const notifyFailed = () => window.dispatchEvent(new Event(SYNC_FAILED));

function mergeById<T extends { id: string; u: number; d?: 1 }>(a: T[], b: T[]): T[] {
  const map = new Map<string, T>();
```

**Edit 18** — in `src/lib/books/bookSync.ts` replace this block:

```ts
  };
}

let syncing: Promise<void> | null = null;

/** Pull from the server, merge, then push whatever this device changed. Never runs while reading. */
export function syncLibrary(uid: string): Promise<void> {
  if (isReadingPaused() || !navigator.onLine) return Promise.resolve();
  if (syncing) return syncing;
  syncing = (async () => {
    try {
```

with:

```ts
  };
}

let syncing: Promise<boolean> | null = null;

/**
 * Pull from the server, merge, then push whatever this device changed. Never runs while reading.
 * Resolves true when the server was reached and everything was saved, false otherwise (changes
 * stay on the device, marked as not yet saved, and are sent on a later try).
 */
export function syncLibrary(uid: string): Promise<boolean> {
  if (isReadingPaused()) return Promise.resolve(false);
  if (!navigator.onLine) {
    notifyFailed();
    return Promise.resolve(false);
  }
  if (syncing) return syncing;
  syncing = (async () => {
    try {
```

**Edit 19** — in `src/lib/books/bookSync.ts` replace this block:

```ts
      }
      notifyChanged();
      await pushDirty(uid, Array.from(byHash.values()));
    } catch {
      // offline / server busy — try again next time
    } finally {
      syncing = null;
    }
```

with:

```ts
      }
      notifyChanged();
      await pushDirty(uid, Array.from(byHash.values()));
      return true;
    } catch {
      // offline / site down / server busy — bookAutoSync.ts tries again later
      notifyFailed();
      return false;
    } finally {
      syncing = null;
    }
```

**Edit 20** — in `src/lib/books/bookSync.ts` replace this block:

```ts
  return syncing;
}

export async function pushDirty(uid: string, records?: LocalBook[]): Promise<void> {
  if (isReadingPaused() || !navigator.onLine) return;
  const all = records ?? (await listAllBookRecords(uid));
  const dirty = all.filter((b) => b.dirty);
  const prefs = loadPrefs();
  const sendPrefs = prefsDirty();
  if (!dirty.length && !sendPrefs) return;
  for (let i = 0; i < Math.max(1, dirty.length); i += 100) {
    const batch = dirty.slice(i, i + 100);
    const { updatedAt, ...settings } = prefs;
```

with:

```ts
  return syncing;
}

/** Unsaved changes on this device (positions, highlights, notes, bookmarks, settings)? */
export async function hasUnsyncedChanges(uid: string): Promise<boolean> {
  if (prefsDirty()) return true;
  try {
    return (await listAllBookRecords(uid)).some((b) => b.dirty);
  } catch {
    return false;
  }
}

export async function pushDirty(uid: string, records?: LocalBook[]): Promise<void> {
  if (isReadingPaused()) return;
  const all = records ?? (await listAllBookRecords(uid));
  const dirty = all.filter((b) => b.dirty);
  const sendPrefs = prefsDirty();
  if (!dirty.length && !sendPrefs) {
    window.dispatchEvent(new Event(SYNC_DONE));
    return;
  }
  if (!navigator.onLine) {
    notifyFailed();
    return;
  }
  try {
    await pushBatches(uid, dirty, sendPrefs);
  } catch (err) {
    notifyFailed();
    throw err;
  }
  window.dispatchEvent(new Event(SYNC_DONE));
}

async function pushBatches(uid: string, dirty: LocalBook[], sendPrefs: boolean): Promise<void> {
  const prefs = loadPrefs();
  for (let i = 0; i < Math.max(1, dirty.length); i += 100) {
    const batch = dirty.slice(i, i + 100);
    const { updatedAt, ...settings } = prefs;
```

**Edit 21** — in `src/lib/books/bookSync.ts` replace this block:

```ts
        fileName: file.name,
        sizeBytes: file.size,
        hasFile: true,
        deletedAt: null,
        dirty: existing.deletedAt ? true : existing.dirty,
        updatedAt: existing.deletedAt ? now : existing.updatedAt,
```

with:

```ts
        fileName: file.name,
        sizeBytes: file.size,
        hasFile: true,
        lang: info?.lang || existing.lang,
        deletedAt: null,
        dirty: existing.deletedAt ? true : existing.dirty,
        updatedAt: existing.deletedAt ? now : existing.updatedAt,
```

**Edit 22** — in `src/lib/books/bookSync.ts` replace this block:

```ts
        deletedAt: null,
        dirty: true,
        source,
      };
  await putBook(rec);
  notifyChanged();
```

with:

```ts
        deletedAt: null,
        dirty: true,
        source,
        lang: info?.lang || '',
      };
  await putBook(rec);
  notifyChanged();
```


### File: `src/components/books/BookReader.tsx`

**Edit 23** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
  updateBook,
} from '../../lib/books/bookStore.ts';
import { openBookObject } from '../../lib/books/bookFormats.ts';
import { enterReadingMode, exitReadingMode } from '../../lib/books/readingMode.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
import {
```

with:

```tsx
  updateBook,
} from '../../lib/books/bookStore.ts';
import { openBookObject } from '../../lib/books/bookFormats.ts';
import { openWithRenderer } from '../../lib/books/continuousScroller.ts';
import { detectBookLanguage, detectDocLanguage, fontPlanFor } from '../../lib/books/bookLang.ts';
import { applyFontPlan, preloadFontPlan } from '../../lib/books/bookFonts.ts';
import { enterReadingMode, exitReadingMode } from '../../lib/books/readingMode.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
import {
```

**Edit 24** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
  const closingRef = useRef(false);
  const searchTokenRef = useRef(0);
  const statusRef = useRef(book.status);

  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadPrefs());
  const prefsRef = useRef(prefs);
```

with:

```tsx
  const closingRef = useRef(false);
  const searchTokenRef = useRef(0);
  const statusRef = useRef(book.status);
  /** language of the book (auto-detected) → reading font, see lib/books/bookLang.ts */
  const bookLangRef = useRef('');
  /** true while the continuous (whole-book) scrolling renderer is used */
  const continuousRef = useRef(false);
  const remountRef = useRef<((continuous: boolean) => Promise<void>) | null>(null);

  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadPrefs());
  const prefsRef = useRef(prefs);
```

**Edit 25** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const view = viewRef.current;
      if (!view) return;
      if (e.key === 'ArrowLeft') void view.goLeft();
      else if (e.key === 'ArrowRight') void view.goRight();
      else if (e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) void view.next();
```

with:

```tsx
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const view = viewRef.current;
      if (!view) return;
      if (continuousRef.current && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        void (e.key === 'ArrowDown' ? view.next(90) : view.prev(90));
        e.preventDefault();
        return;
      }
      if (e.key === 'ArrowLeft') void view.goLeft();
      else if (e.key === 'ArrowRight') void view.goRight();
      else if (e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) void view.next();
```

**Edit 26** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
          return;
        }
        bookObjRef.current = obj;
        const view = document.createElement('foliate-view') as Any;
        host!.append(view);
        viewRef.current = view;
        // Fixed-layout books (PDF, comics, fixed EPUB): one page per screen on phones / portrait,
        // a two-page spread only on wide landscape screens when "Two pages" is on.
        if (obj?.rendition?.layout === 'pre-paginated') {
          const wide = window.innerWidth >= 900 && window.innerWidth > window.innerHeight;
          if (!(prefsRef.current.twoPages && wide)) obj.rendition = { ...(obj.rendition || {}), spread: 'none' };
        }
        await view.open(obj);
        fixedRef.current = Boolean(view.isFixedLayout);
        setFixed(Boolean(view.isFixedLayout));

        view.addEventListener('relocate', (e: CustomEvent) => {
          const d = e.detail || {};
          rangeRef.current = d.range || null;
```

with:

```tsx
          return;
        }
        bookObjRef.current = obj;
        // Fixed-layout books (PDF, comics, fixed EPUB): one page per screen on phones / portrait,
        // a two-page spread only on wide landscape screens when "Two pages" is on.
        if (obj?.rendition?.layout === 'pre-paginated') {
          const wide = window.innerWidth >= 900 && window.innerWidth > window.innerHeight;
          if (!(prefsRef.current.twoPages && wide)) obj.rendition = { ...(obj.rendition || {}), spread: 'none' };
        }
        const isFxl = obj?.rendition?.layout === 'pre-paginated';
        if (!isFxl) {
          // Automatic reading font for the book's language (Urdu → Nastaliq, Hindi → Devanagari, ...).
          // The font files come from the device cache when offline.
          const within = <T,>(p: Promise<T>, ms: number, fallback: T) =>
            Promise.race([p.catch(() => fallback), new Promise<T>((r) => window.setTimeout(() => r(fallback), ms))]);
          bookLangRef.current = await within(detectBookLanguage(obj), 2500, book.lang || '');
          if (bookLangRef.current && bookLangRef.current !== book.lang) {
            void updateBook(uid, book.hash, { lang: bookLangRef.current }, { sync: false }).catch(() => undefined);
          }
          await within(preloadFontPlan(fontPlanFor(bookLangRef.current)), 3000, false);
          if (cancelled) {
            obj?.destroy?.();
            return;
          }
        }

        const wire = (view: Any) => {
        view.addEventListener('relocate', (e: CustomEvent) => {
          const d = e.detail || {};
          rangeRef.current = d.range || null;
```

**Edit 27** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
        view.addEventListener('load', (e: CustomEvent) => {
          const { doc, index } = e.detail as { doc: Document; index: number };
          docIndexRef.current.set(doc, index);
          doc.addEventListener('click', (ev: MouseEvent) => {
            if (ev.defaultPrevented) return; // links
            const s = doc.getSelection();
```

with:

```tsx
        view.addEventListener('load', (e: CustomEvent) => {
          const { doc, index } = e.detail as { doc: Document; index: number };
          docIndexRef.current.set(doc, index);
          if (!view.isFixedLayout) {
            // per chapter, so a mixed book (e.g. Urdu with English chapters) gets the right font
            void applyFontPlan(doc, fontPlanFor(detectDocLanguage(doc, bookLangRef.current)));
          }
          doc.addEventListener('click', (ev: MouseEvent) => {
            if (ev.defaultPrevented) return; // links
            const s = doc.getSelection();
```

**Edit 28** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
          }
          setSel({ mode: 'edit', x, y, bottom, text: h.text, cfi: h.cfi, id: h.id });
        });

        applyPrefs();
        await view.init({ lastLocation: book.location || undefined, showTextStart: !book.location });
        if (cancelled) return;
        setToc((obj.toc as TocItem[]) || []);
        setPhase('ready');
        readStartRef.current = Date.now();
```

with:

```tsx
          }
          setSel({ mode: 'edit', x, y, bottom, text: h.text, cfi: h.cfi, id: h.id });
        });
        };

        // Scrolling View on a reflowable book = the whole book in one continuous scroll.
        const mount = async (continuous: boolean, lastLocation?: string) => {
          const view = document.createElement('foliate-view') as Any;
          host!.append(view);
          viewRef.current = view;
          await openWithRenderer(view, obj, continuous);
          continuousRef.current = continuous && !view.isFixedLayout;
          fixedRef.current = Boolean(view.isFixedLayout);
          setFixed(Boolean(view.isFixedLayout));
          wire(view);
          applyPrefs();
          await view.init({ lastLocation, showTextStart: !lastLocation });
        };
        await mount(!isFxl && prefsRef.current.scroll, book.location || undefined);
        if (cancelled) return;
        remountRef.current = async (continuous: boolean) => {
          const old = viewRef.current;
          if (!old || cancelled || fixedRef.current || continuousRef.current === continuous) return;
          const at = locRef.current?.cfi || book.location || undefined;
          // let the old renderer finish the layout it started for the new settings, then swap
          (old as HTMLElement).style.visibility = 'hidden';
          await new Promise((r) => window.setTimeout(r, 60));
          const oldDoc = old.renderer?.getContents?.()?.[0]?.doc as Document | undefined;
          await Promise.race([oldDoc?.fonts?.ready, new Promise((r) => window.setTimeout(r, 500))]).catch(() => undefined);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          if (cancelled || viewRef.current !== old) return;
          try {
            old.close?.();
            old.remove?.();
          } catch {
            // ignore
          }
          docIndexRef.current = new WeakMap();
          selRangeRef.current = null;
          setSel(null);
          await mount(continuous, at);
        };
        setToc((obj.toc as TocItem[]) || []);
        setPhase('ready');
        readStartRef.current = Date.now();
```

**Edit 29** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Device / browser Back button
  useBackHandler('books-reader', true, () => {
    if (panelRef.current) setPanel(null);
```

with:

```tsx
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switching Scrolling View on/off changes the renderer (continuous scroll ⇄ pages), same spot.
  useEffect(() => {
    void remountRef.current?.(prefs.scroll).catch(() => undefined);
  }, [prefs.scroll]);

  // Device / browser Back button
  useBackHandler('books-reader', true, () => {
    if (panelRef.current) setPanel(null);
```


### File: `src/components/books/P2PBooks.tsx`

**Edit 30** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
```

with:

```tsx
  Plus,
  RotateCcw,
  Search,
  SquarePlus,
  Trash2,
  X,
} from 'lucide-react';
```

**Edit 31** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  takePendingImport,
} from '../../lib/books/bookSync.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
import BookReader from './BookReader.tsx';
import './books.css';

interface Props {
  userId: string;
  onClose: () => void;
}

type Tab = 'home' | 'library';
```

with:

```tsx
  takePendingImport,
} from '../../lib/books/bookSync.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
import { navigateTo } from '../../lib/navigation.ts';
import { isRunningAsInstalledApp, rememberBooksUser } from '../../lib/books/booksStandalone.ts';
import { fontPlanFor } from '../../lib/books/bookLang.ts';
import { prefetchFonts } from '../../lib/books/bookFonts.ts';
import BookReader from './BookReader.tsx';
import AddToHomeSheet from './AddToHomeSheet.tsx';
import './books.css';

interface Props {
  userId: string;
  onClose: () => void;
  /** opened as its own page (/books, e.g. from the home-screen icon) instead of over the chats */
  standalone?: boolean;
  /** open the "Add to Home Screen" sheet right away */
  startWithAddToHome?: boolean;
}

type Tab = 'home' | 'library';
```

**Edit 32** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  );
}

export default function P2PBooks({ userId, onClose }: Props) {
  const [books, setBooks] = useState<LocalBook[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<Tab>('home');
```

with:

```tsx
  );
}

export default function P2PBooks({ userId, onClose, standalone = false, startWithAddToHome = false }: Props) {
  const [books, setBooks] = useState<LocalBook[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<Tab>('home');
```

**Edit 33** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  const [toast, setToast] = useState<ToastT>(null);
  const [dragOver, setDragOver] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const attachForRef = useRef<LocalBook | null>(null);
  const toastTimer = useRef<number | null>(null);
```

with:

```tsx
  const [toast, setToast] = useState<ToastT>(null);
  const [dragOver, setDragOver] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [addHome, setAddHome] = useState(startWithAddToHome);
  // Inside the installed P2P Books app there is nothing to add.
  const showAddHome = !(standalone && isRunningAsInstalledApp());
  const fileRef = useRef<HTMLInputElement | null>(null);
  const attachForRef = useRef<LocalBook | null>(null);
  const toastTimer = useRef<number | null>(null);
```

**Edit 34** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx

  // First load + sync + "Open in P2P Books" requests
  useEffect(() => {
    void reload();
    setSyncing(true);
    void syncLibrary(userId).finally(() => {
```

with:

```tsx

  // First load + sync + "Open in P2P Books" requests
  useEffect(() => {
    rememberBooksUser(userId);
    void reload();
    setSyncing(true);
    void syncLibrary(userId).finally(() => {
```

**Edit 35** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
    setInfoFor(null);
    setMenuOpen(false);
  });

  const closeReader = useCallback(() => {
    setReading(null);
```

with:

```tsx
    setInfoFor(null);
    setMenuOpen(false);
  });
  useBackHandler('books-add-home', addHome, () => setAddHome(false));

  const openAddHome = () => {
    // The home-screen icon must point at /books, so open the library as its own page first.
    if (!standalone) navigateTo('/books?add=1');
    else setAddHome(true);
  };

  const closeReader = useCallback(() => {
    setReading(null);
```

**Edit 36** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  }, [books]);
  const hasCloudOnly = books.some((b) => !b.hasFile);

  const libraryList = useMemo(() => {
    const term = q.trim().toLowerCase();
    let list = books.filter((b) => {
```

with:

```tsx
  }, [books]);
  const hasCloudOnly = books.some((b) => !b.hasFile);

  // Keep the reading fonts of the books on this device saved for offline use (each font once).
  const langKey = Array.from(new Set(books.filter((b) => b.hasFile && b.lang).map((b) => b.lang as string))).sort().join(',');
  useEffect(() => {
    if (!langKey || !navigator.onLine) return;
    const t = window.setTimeout(() => void prefetchFonts(langKey.split(',').map((l) => fontPlanFor(l))).catch(() => undefined), 2500);
    return () => window.clearTimeout(t);
  }, [langKey]);

  const libraryList = useMemo(() => {
    const term = q.trim().toLowerCase();
    let list = books.filter((b) => {
```

**Edit 37** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
          <X className="w-5 h-5" strokeWidth={2.2} />
        </button>
        <div className="flex items-center gap-2">
          {(syncing || importing) && (
            <span className="pb-glass pb-pill h-9 px-3 flex items-center gap-1.5 text-[12px] font-semibold max-w-[46vw]">
              <Loader2 className="w-3.5 h-3.5 pb-spin shrink-0" />
```

with:

```tsx
          <X className="w-5 h-5" strokeWidth={2.2} />
        </button>
        <div className="flex items-center gap-2">
          {showAddHome && !syncing && !importing && (
            <button
              type="button"
              onClick={openAddHome}
              aria-label="Add P2P Books to Home Screen"
              title="Add to Home Screen"
              className="pb-glass pb-icon-btn pb-press"
            >
              <SquarePlus className="w-[18px] h-[18px]" />
            </button>
          )}
          {(syncing || importing) && (
            <span className="pb-glass pb-pill h-9 px-3 flex items-center gap-1.5 text-[12px] font-semibold max-w-[46vw]">
              <Loader2 className="w-3.5 h-3.5 pb-spin shrink-0" />
```

**Edit 38** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
        )}
      </AnimatePresence>

      {/* ---------- book action sheet ---------- */}
      <AnimatePresence>
        {(actionFor || infoFor) && (
```

with:

```tsx
        )}
      </AnimatePresence>

      {/* ---------- add to home screen ---------- */}
      <AnimatePresence>{addHome && <AddToHomeSheet onClose={() => setAddHome(false)} showToast={showToast} />}</AnimatePresence>

      {/* ---------- book action sheet ---------- */}
      <AnimatePresence>
        {(actionFor || infoFor) && (
```


---

## Checks after applying
- `npm install` (or `bun install`), then `npm run lint` (tsc --noEmit) passes, and `npm run build` succeeds.
- `package.json` `dependencies` contain the 17 `@fontsource/*` packages at `5.3.1`.
- After the build:
  - `dist/` contains `books.webmanifest`, `books-192.png`, `books-512.png`, `books-apple-touch-icon.png`, and `assets/noto-nastaliq-urdu-arabic-400-normal-*.woff2`.
  - `dist/sw.js` does NOT list the `noto-*` woff2 files.
  - `dist/manifest.webmanifest` has `"shortcuts"` with url `/books`.
- After publishing:
  1. Open P2P Books and add an Urdu EPUB. It reads right-to-left in Nastaliq. A Hindi book shows Devanagari, and German / French books show Literata / Garamond. Settings → Fonts still lists the same fonts as before.
  2. Settings → **Scrolling view** ON. Scroll down: chapter 2, 3 … follow without stopping. Scroll up into the previous chapter without any jump. Close and reopen: it resumes at the same spot.
  3. In the library, tap the square-plus button, then **Add to Home Screen**. Open the new P2P Books icon: it opens straight into the library.
  4. Turn on airplane mode (or wait until the website is down) and open the P2P Books icon: the library opens and books read with their fonts. Add a highlight, then turn the internet back on. Within about 20 seconds the highlight is saved (it appears on another device).
