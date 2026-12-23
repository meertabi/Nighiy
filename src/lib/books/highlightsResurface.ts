import type { BookHighlight, LocalBook } from './bookStore.ts';

const SEEN_KEY = 'p2p_resurfaced_highlights_v1';
const DAY_MS = 24 * 60 * 60 * 1000;
const COOLDOWN_MS = 30 * DAY_MS;

export interface ResurfacedHighlight {
  book: LocalBook;
  highlight: BookHighlight;
}

interface ResurfaceState {
  day: string;
  picked: Array<{ bookHash: string; highlightId: string }>;
  history: Record<string, number>; // `${bookHash}:${highlightId}` -> timestamp shown
}

function readState(): ResurfaceState {
  try {
    const raw = window.localStorage.getItem(SEEN_KEY);
    if (raw) return JSON.parse(raw) as ResurfaceState;
  } catch {
    // ignore
  }
  return { day: '', picked: [], history: {} };
}

function writeState(state: ResurfaceState): void {
  try {
    window.localStorage.setItem(SEEN_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export function getDailyResurfacedHighlights(books: LocalBook[]): ResurfacedHighlight[] {
  const all: ResurfacedHighlight[] = [];
  for (const book of books) {
    if (book.deletedAt) continue;
    for (const h of book.highlights || []) {
      if (h.d || !h.text?.trim()) continue;
      all.push({ book, highlight: h });
    }
  }
  if (all.length < 3) return [];

  const today = new Date().toISOString().slice(0, 10);
  const now = Date.now();
  const state = readState();

  // Prune entries older than 30 days
  const prunedHistory: Record<string, number> = {};
  for (const [k, ts] of Object.entries(state.history || {})) {
    if (now - ts < COOLDOWN_MS) prunedHistory[k] = ts;
  }

  if (state.day === today && state.picked.length > 0) {
    const resolved: ResurfacedHighlight[] = [];
    for (const p of state.picked) {
      const hit = all.find((x) => x.book.hash === p.bookHash && x.highlight.id === p.highlightId);
      if (hit) resolved.push(hit);
    }
    if (resolved.length >= 3) return resolved.slice(0, 3);
  }

  // Filter out highlights already shown within the last 30 days.
  let eligible = all.filter((x) => !prunedHistory[`${x.book.hash}:${x.highlight.id}`]);
  if (eligible.length < 3) {
    // Not enough unseen highlights — fall back cleanly to oldest-shown.
    eligible = [...all].sort(
      (a, b) =>
        (prunedHistory[`${a.book.hash}:${a.highlight.id}`] || 0) -
        (prunedHistory[`${b.book.hash}:${b.highlight.id}`] || 0)
    );
  }

  // Group by book and pick a random past book deterministically for today.
  const byBook = new Map<string, ResurfacedHighlight[]>();
  for (const item of eligible) {
    const list = byBook.get(item.book.hash) || [];
    list.push(item);
    byBook.set(item.book.hash, list);
  }
  let seed = 0;
  for (let i = 0; i < today.length; i += 1) seed = (seed * 33 + today.charCodeAt(i)) >>> 0;
  const bookKeys = Array.from(byBook.keys());
  const chosenBookKey = bookKeys[seed % bookKeys.length];
  const fromChosen = [...(byBook.get(chosenBookKey) || [])];
  const pool = fromChosen.length >= 3 ? fromChosen : [...eligible];

  const picked: ResurfacedHighlight[] = [];
  for (let i = 0; i < 3 && pool.length > 0; i += 1) {
    seed = Math.imul(seed ^ (i + 17), 16777619) >>> 0;
    const idx = seed % pool.length;
    const item = pool.splice(idx, 1)[0];
    picked.push(item);
    prunedHistory[`${item.book.hash}:${item.highlight.id}`] = now;
  }

  writeState({
    day: today,
    picked: picked.map((p) => ({ bookHash: p.book.hash, highlightId: p.highlight.id })),
    history: prunedHistory,
  });

  return picked;
}
