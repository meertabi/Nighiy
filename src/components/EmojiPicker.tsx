import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Cat,
  Clock,
  Flag,
  Heart,
  Lightbulb,
  Pizza,
  Plane,
  Search,
  Smile,
  Sparkles,
  Sticker,
  Trophy,
  X,
} from 'lucide-react';
import { fetchExclusiveCatalog, useExclusiveEmojis } from '../lib/exclusiveEmojis.ts';
import { StickerPanel } from './StickerPanel.tsx';
import type { EmojiCategoryData, EmojiEntry } from '../lib/emojiData.ts';
import type { PackStickerFormat } from '../lib/stickers.ts';

/**
 * Round 42: new emoji panel (Telegram / WhatsApp style).
 * - The full Unicode emoji set (1,900+), one continuous list with sticky section titles and a
 *   category bar that follows the scroll (scroll-spy) - tap a category to jump to it.
 * - "Recently used" first (frequency + recency, per device), then P2P Exclusives, then the
 *   standard categories. Search covers names + keywords of both.
 * - Skin tones: long-press (or right-click) an emoji that supports them; the choice is remembered
 *   for that emoji (WhatsApp / Telegram behaviour).
 * - Emojis the device cannot draw (newer than its emoji font, or flags on Windows) are hidden, so
 *   nobody ever picks an empty box.
 * - The emoji data is a separate lazy chunk: the chat screen does not pay for it until the panel opens.
 * - In the composer a bottom tab switches to Stickers (pack folders, favourites, recent).
 */

const RECENT_KEY = 'p2p_emoji_recent_v2';
const TONE_KEY = 'p2p_emoji_tones_v1';
const SUPPORT_KEY = 'p2p_emoji_support_v1';
const MAX_RECENT = 32;
const TONES = ['', '\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];
const RI_RE = /[\u{1F1E6}-\u{1F1FF}]|\u{E007F}/u;

type RecentItem = { e: string; n: number; t: number };

interface EmojiPickerProps {
  onSelect: (emoji: string) => void;
  onClose: () => void;
  stickers?: {
    userId: string;
    refreshKey?: number;
    onSendNoto: (cp: string) => void;
    onSendCustom: (blob: Blob) => void;
    onCreate: () => void;
    onSendPack?: (packId: string, index: number, fmt: PackStickerFormat, emoji: string, uid?: string) => void;
  };
  /** R42: "sheet" = full-width bottom panel (phones, reactions); "popover" = floating card. */
  /** 'dock' (R49): Telegram-style panel that takes the keyboard's place under the composer on phones */
  variant?: 'popover' | 'sheet' | 'dock';
}

/* ------------------------------------------------------------------ helpers (device storage) */

function readRecent(): RecentItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((r) => r && typeof r.e === 'string' && r.e.length <= 64 && Number.isFinite(r.n) && Number.isFinite(r.t));
  } catch {
    return [];
  }
}

function pushRecent(e: string): void {
  try {
    const now = Date.now();
    const list = readRecent();
    const hit = list.find((r) => r.e === e);
    if (hit) {
      hit.n = Math.min(hit.n + 1, 9999);
      hit.t = now;
    } else {
      list.push({ e, n: 1, t: now });
    }
    // keep the most useful ones (frequency, decayed by age) so the list never grows without bound
    list.sort((a, b) => recentScore(b, now) - recentScore(a, now));
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 60)));
  } catch {
    // storage full / private mode
  }
}

function recentScore(r: RecentItem, now: number): number {
  const days = Math.max(0, (now - r.t) / 86_400_000);
  return r.n / (1 + days / 7);
}

function readTones(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(TONE_KEY) || '{}');
    return raw && typeof raw === 'object' ? (raw as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function saveTone(base: string, tone: number): void {
  try {
    const map = readTones();
    if (tone > 0) map[base] = tone;
    else delete map[base];
    localStorage.setItem(TONE_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

/** "🏃‍♂️" + 🏽 -> "🏃🏽‍♂️" (modifier after the first person code point, its VS16 dropped). */
function applyTone(base: string, tone: number): string {
  const mod = TONES[tone] || '';
  if (!mod) return base;
  const cps = Array.from(base);
  const rest = cps.slice(1);
  if (rest[0] === '\uFE0F') rest.shift();
  return cps[0] + mod + rest.join('');
}

/* ------------------------------------------------------------------ what this device can draw */

type Support = { maxVer: number; flags: boolean };
let supportMemo: Support | null = null;

/**
 * Round 43: everywhere except Apple devices the app ships its own Apple-style emoji font
 * (src/appleEmoji.css: macOS 26 glyphs, Emoji 17), so every emoji in the list can be drawn and nothing
 * has to be hidden. Apple devices use their built-in font, which may be older (e.g. an old iPhone),
 * so the canvas test below still runs there.
 */
function usesBundledAppleEmoji(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const touchMac = /Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1;
  return !(/iPhone|iPad|iPod|Macintosh|Mac OS X/.test(ua) || touchMac);
}

function detectSupport(cats: EmojiCategoryData[]): Support {
  if (supportMemo) return supportMemo;
  if (usesBundledAppleEmoji()) {
    supportMemo = { maxVer: 999, flags: true };
    return supportMemo;
  }
  const uaKey = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  try {
    const cached = JSON.parse(localStorage.getItem(SUPPORT_KEY) || 'null');
    if (cached && cached.ua === uaKey && Number.isFinite(cached.maxVer)) {
      supportMemo = { maxVer: cached.maxVer, flags: Boolean(cached.flags) };
      return supportMemo;
    }
  } catch {
    // ignore
  }
  let result: Support = { maxVer: 999, flags: true };
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 32;
    const ctx = canvas.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings);
    if (ctx) {
      ctx.font = '24px "Apple Color Emoji","P2P Apple Emoji","Segoe UI Emoji","Noto Color Emoji","Segoe UI Symbol",sans-serif';
      ctx.textBaseline = 'top';
      const refW = ctx.measureText('😀').width || 24;
      // An emoji the font can draw is ONE coloured glyph; a missing one is a black box / letters,
      // and a missing ZWJ sequence falls apart into two glyphs (about twice as wide).
      const drawable = (e: string): boolean => {
        const w = ctx.measureText(e).width;
        if (w > refW * 1.45) return false;
        ctx.clearRect(0, 0, 64, 32);
        ctx.fillStyle = '#000';
        ctx.fillText(e, 0, 2);
        const px = ctx.getImageData(0, 0, 64, 32).data;
        for (let i = 0; i < px.length; i += 4) {
          if (px[i + 3] < 40) continue;
          const r = px[i];
          const g = px[i + 1];
          const b = px[i + 2];
          if (Math.max(r, g, b) - Math.min(r, g, b) > 36) return true;
        }
        return false;
      };
      if (drawable('😀')) {
        // one sample per emoji version (13.0 ... newest), newest first
        const samples = new Map<number, string>();
        for (const c of cats) {
          for (const it of c.items) {
            if (it[4] && !samples.has(it[4]) && !RI_RE.test(it[0])) samples.set(it[4], it[0]);
          }
        }
        const versions = [...samples.keys()].sort((a, b) => a - b);
        let maxVer = 129;
        for (const v of versions) {
          if (drawable(samples.get(v)!)) maxVer = v;
          else break;
        }
        result = { maxVer, flags: drawable('🇺🇸') };
      }
    }
  } catch {
    // canvas blocked: show everything
  }
  supportMemo = result;
  try {
    localStorage.setItem(SUPPORT_KEY, JSON.stringify({ ua: uaKey, ...result }));
  } catch {
    // ignore
  }
  return result;
}

/* ------------------------------------------------------------------ data loading (lazy chunk) */

let dataPromise: Promise<EmojiCategoryData[]> | null = null;
function loadEmojiData(): Promise<EmojiCategoryData[]> {
  if (!dataPromise) {
    dataPromise = import('../lib/emojiData.ts')
      .then((m) => m.EMOJI_CATEGORIES)
      .catch((err) => {
        dataPromise = null;
        throw err;
      });
  }
  return dataPromise;
}

/**
 * R44: called in the background (idle) after login - loads the emoji list, runs the one-time support
 * check and warms the font chunks of the first screen, so "+" / the emoji button opens instantly.
 */
export async function preloadEmojiPanel(): Promise<void> {
  try {
    const d = await loadEmojiData();
    detectSupport(d);
    const first = d.find((c) => c.id === 'smileys') || d[0];
    const text = [...readRecent().map((r) => r.e), ...(first ? first.items.slice(0, 160).map((it) => it[0]) : [])].join('');
    if (text && typeof document !== 'undefined' && document.fonts?.load) {
      await document.fonts.load('28px "P2P Apple Emoji"', text).catch(() => []);
    }
  } catch {
    // offline / chunk failed: the panel loads it on open as before
  }
}

const CAT_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  recent: Clock,
  exclusives: Sparkles,
  smileys: Smile,
  animals: Cat,
  food: Pizza,
  activities: Trophy,
  travel: Plane,
  objects: Lightbulb,
  symbols: Heart,
  flags: Flag,
};

interface Section {
  id: string;
  title: string;
  items: EmojiEntry[];
}

/* ================================================================================== component */

export function EmojiPicker({ onSelect, onClose, stickers, variant = 'popover' }: EmojiPickerProps) {
  const { emojis: exclusiveEmojis, byShortcode } = useExclusiveEmojis();
  const [tab, setTab] = useState<'emoji' | 'stickers'>('emoji');
  const [query, setQuery] = useState('');
  const [data, setData] = useState<EmojiCategoryData[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  // R44: categories are mounted lazily (the visible one first, the rest when scrolled near or when the
  // phone is idle) instead of ~2,000 buttons in one go - that single big render (plus a relayout of all
  // of them every time an emoji font chunk arrived) was the lag when "+" opened the panel in the APK.
  const [shownSecs, setShownSecs] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [activeCat, setActiveCat] = useState('recent');
  const [recent, setRecent] = useState<RecentItem[]>(() => readRecent());
  const [tones, setTones] = useState<Record<string, number>>(() => readTones());
  const [toneFor, setToneFor] = useState<{ base: string; left: number; top: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pressRef = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);
  const jumpingRef = useRef(false);

  useEffect(() => {
    void fetchExclusiveCatalog();
    let cancelled = false;
    loadEmojiData()
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);


  const support = useMemo(() => (data ? detectSupport(data) : null), [data]);

  const categories: Section[] = useMemo(() => {
    if (!data || !support) return [];
    return data
      .filter((c) => c.id !== 'flags' || support.flags)
      .map((c) => ({
        id: c.id,
        title: c.title,
        items: c.items.filter((it) => (!it[4] || it[4] <= support.maxVer) && (support.flags || !RI_RE.test(it[0]))),
      }));
  }, [data, support]);

  const toneBases = useMemo(() => {
    const s = new Set<string>();
    for (const c of categories) for (const it of c.items) if (it[3]) s.add(it[0]);
    return s;
  }, [categories]);

  const recentList = useMemo(() => {
    const now = Date.now();
    return [...recent].sort((a, b) => recentScore(b, now) - recentScore(a, now)).slice(0, MAX_RECENT).map((r) => r.e);
  }, [recent]);

  const cleanQuery = query.trim().toLowerCase();

  const searchResults = useMemo(() => {
    if (!cleanQuery) return null;
    const words = cleanQuery.split(/\s+/).filter(Boolean);
    const match = (hay: string) => words.every((w) => hay.includes(w));
    const ex = exclusiveEmojis.filter((item) =>
      match(`${item.name} ${item.shortcode} ${item.category} ${item.keywords.join(' ')}`.toLowerCase())
    );
    const std: EmojiEntry[] = [];
    const starts: EmojiEntry[] = [];
    for (const c of categories) {
      for (const it of c.items) {
        if (it[0] === cleanQuery) starts.push(it);
        else if (match(`${it[1]} ${it[2]}`)) {
          if (it[1].startsWith(words[0])) starts.push(it);
          else std.push(it);
        }
      }
    }
    return { ex, std: [...starts, ...std].slice(0, 240) };
  }, [cleanQuery, categories, exclusiveEmojis]);

  const sectionIds = useMemo(() => {
    const ids: string[] = [];
    if (recentList.length) ids.push('recent');
    if (exclusiveEmojis.length) ids.push('exclusives');
    for (const c of categories) ids.push(c.id);
    return ids;
  }, [recentList.length, exclusiveEmojis.length, categories]);

  const showSecs = useCallback((ids: string[]) => {
    setShownSecs((prev) => {
      if (ids.every((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      ids.forEach((id) => next.add(id));
      return next;
    });
  }, []);

  // Mount a category as soon as its placeholder comes near the visible area...
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc || !categories.length || cleanQuery || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        const ids = entries.filter((e) => e.isIntersecting).map((e) => (e.target as HTMLElement).dataset.sec || '');
        if (ids.length) showSecs(ids.filter(Boolean));
      },
      { root: sc, rootMargin: '600px 0px' }
    );
    sc.querySelectorAll<HTMLElement>('section[data-pending="1"]').forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [categories, shownSecs, cleanQuery, showSecs]);

  // ...and the rest one by one whenever the phone is idle, so fast scrolling never meets an empty gap.
  useEffect(() => {
    if (!categories.length) return;
    const next = categories.find((c) => !shownSecs.has(c.id));
    if (!next) return;
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const first = shownSecs.size === 0;
    if (first) {
      showSecs([next.id]);
      return;
    }
    let idle = 0;
    const t = window.setTimeout(() => {
      if (w.requestIdleCallback) idle = w.requestIdleCallback(() => showSecs([next.id]), { timeout: 1500 });
      else showSecs([next.id]);
    }, 120);
    return () => {
      window.clearTimeout(t);
      if (idle && w.cancelIdleCallback) w.cancelIdleCallback(idle);
    };
  }, [categories, shownSecs, showSecs]);

  /* ---------------- choose ---------------- */
  const choose = useCallback(
    (value: string) => {
      pushRecent(value);
      setRecent(readRecent());
      onSelect(value);
    },
    [onSelect]
  );

  const chooseBase = useCallback(
    (base: string) => {
      const tone = toneBases.has(base) ? tones[base] || 0 : 0;
      choose(applyTone(base, tone));
    },
    [choose, toneBases, tones]
  );

  const openTones = useCallback(
    (base: string, btn: HTMLElement) => {
      const root = rootRef.current;
      if (!root) return;
      const r = btn.getBoundingClientRect();
      const rr = root.getBoundingClientRect();
      const w = 6 * 40 + 8;
      const left = Math.max(4, Math.min(r.left - rr.left + r.width / 2 - w / 2, rr.width - w - 4));
      const top = Math.max(4, r.top - rr.top - 50);
      setToneFor({ base, left, top });
    },
    []
  );

  /* ---------------- grid events (one delegated handler for ~2,000 cells) ---------------- */
  const cellFrom = (target: EventTarget | null): HTMLElement | null => {
    const el = target as HTMLElement | null;
    return el && typeof el.closest === 'function' ? (el.closest('[data-emo]') as HTMLElement | null) : null;
  };

  const onGridPointerDown = (e: React.PointerEvent) => {
    const cell = cellFrom(e.target);
    if (!cell) return;
    const base = cell.dataset.emo || '';
    if (!cell.dataset.tone || !toneBases.has(base)) return;
    if (pressRef.current) window.clearTimeout(pressRef.current.timer);
    const state = { timer: 0, x: e.clientX, y: e.clientY, fired: false };
    state.timer = window.setTimeout(() => {
      state.fired = true;
      try {
        navigator.vibrate?.(10);
      } catch {
        // ignore
      }
      openTones(base, cell);
    }, 380);
    pressRef.current = state;
  };

  const cancelPress = () => {
    if (pressRef.current && !pressRef.current.fired) window.clearTimeout(pressRef.current.timer);
  };

  const onGridPointerMove = (e: React.PointerEvent) => {
    const p = pressRef.current;
    if (p && !p.fired && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) {
      window.clearTimeout(p.timer);
      pressRef.current = null;
    }
  };

  const onGridClick = (e: React.MouseEvent) => {
    const cell = cellFrom(e.target);
    if (!cell) return;
    if (pressRef.current?.fired) {
      pressRef.current = null;
      return;
    }
    pressRef.current = null;
    if (cell.dataset.raw) choose(cell.dataset.raw);
    else if (cell.dataset.emo) chooseBase(cell.dataset.emo);
  };

  const onGridContextMenu = (e: React.MouseEvent) => {
    const cell = cellFrom(e.target);
    if (!cell) return;
    e.preventDefault();
    const base = cell.dataset.emo || '';
    if (cell.dataset.tone && toneBases.has(base)) openTones(base, cell);
  };

  /* ---------------- scroll-spy + jump ---------------- */
  const onScroll = () => {
    if (jumpingRef.current) return;
    const sc = scrollRef.current;
    if (!sc || cleanQuery) return;
    const top = sc.scrollTop + 8;
    let current = sectionIds[0] || 'recent';
    for (const id of sectionIds) {
      const el = sc.querySelector<HTMLElement>(`[data-sec="${id}"]`);
      if (el && el.offsetTop <= top) current = id;
    }
    if (current !== activeCat) setActiveCat(current);
    if (toneFor) setToneFor(null);
  };

  const jumpTo = (id: string) => {
    setQuery('');
    setActiveCat(id);
    showSecs([id]);
    window.requestAnimationFrame(() => {
      const sc = scrollRef.current;
      const el = sc?.querySelector<HTMLElement>(`[data-sec="${id}"]`);
      if (!sc || !el) return;
      jumpingRef.current = true;
      sc.scrollTop = el.offsetTop;
      window.setTimeout(() => {
        jumpingRef.current = false;
      }, 80);
    });
  };

  useLayoutEffect(() => {
    if (sectionIds.length && !sectionIds.includes(activeCat)) setActiveCat(sectionIds[0]);
  }, [sectionIds, activeCat]);

  /* ---------------- render pieces ---------------- */
  const renderStd = (it: EmojiEntry, keyPrefix = '') => {
    const base = it[0];
    const shown = it[3] && tones[base] ? applyTone(base, tones[base]) : base;
    return (
      <button
        key={keyPrefix + base}
        type="button"
        data-emo={base}
        data-tone={it[3] ? '1' : undefined}
        title={it[1]}
        aria-label={it[1]}
        className="p2p-emo-cell"
      >
        {shown}
      </button>
    );
  };

  const renderExclusive = (shortcode: string, name: string, imageUrl: string, keyPrefix = '') => (
    <button
      key={keyPrefix + shortcode}
      type="button"
      data-raw={shortcode}
      title={`${name} · ${shortcode}`}
      aria-label={name}
      className="p2p-emo-cell"
    >
      <img src={imageUrl} alt="" loading="lazy" decoding="async" draggable={false} className="w-7 h-7 object-contain pointer-events-none" />
    </button>
  );

  const renderRecent = (value: string) => {
    const ex = byShortcode.get(value);
    if (ex) return renderExclusive(ex.shortcode, ex.name, ex.imageUrl, 'r:');
    return (
      <button key={`r:${value}`} type="button" data-raw={value} className="p2p-emo-cell" aria-label={value}>
        {value}
      </button>
    );
  };

  // R44: the big grid is memoised - scrolling (category highlight), tone popups etc. no longer re-render
  // the ~2,000 cells; only a new category, a tone change or new data does.
  const cellH = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 380px)').matches ? 38 : 42;
  const categorySections = useMemo(
    () =>
      categories.map((c) =>
        shownSecs.has(c.id) ? (
          <section
            key={c.id}
            data-sec={c.id}
            className="p2p-emo-sec"
            style={{ containIntrinsicSize: `auto ${Math.ceil(c.items.length / 8) * cellH + 28}px` }}
          >
            <h4 className="p2p-emo-head">{c.title}</h4>
            <div className="p2p-emo-grid">{c.items.map((it) => renderStd(it))}</div>
          </section>
        ) : (
          <section key={c.id} data-sec={c.id} data-pending="1" style={{ height: Math.ceil(c.items.length / 8) * cellH + 28 }} />
        )
      ),
    // renderStd only depends on `tones`
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [categories, shownSecs, tones, cellH]
  );

  const sheet = variant === 'sheet';
  const sizeClass =
    variant === 'dock'
      ? 'w-full h-full rounded-none border-t border-black/[0.07] dark:border-white/[0.08] pb-[env(safe-area-inset-bottom)]'
      : `border border-black/[0.07] dark:border-white/[0.08] shadow-[0_18px_48px_rgba(0,0,0,0.22)] ${
          sheet
            ? 'w-full h-[min(62vh,460px)] rounded-t-[22px] rounded-b-none sm:rounded-[22px] sm:w-[25rem] sm:h-[26rem] pb-[env(safe-area-inset-bottom)] sm:pb-0'
            : 'w-[min(23rem,calc(100vw-1.5rem))] h-[min(25rem,calc(100dvh-9rem))] rounded-[20px]'
        }`;

  const catBar = (
    <div className="flex items-center gap-0.5 px-1.5 overflow-x-auto no-scrollbar" role="tablist" aria-label="Emoji categories">
      {sectionIds.map((id) => {
        const Icon = CAT_ICONS[id] || Smile;
        const active = !cleanQuery && activeCat === id;
        const title =
          id === 'recent' ? 'Recently used' : id === 'exclusives' ? 'P2P Exclusives' : categories.find((c) => c.id === id)?.title || id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={title}
            title={title}
            onClick={() => jumpTo(id)}
            className={`relative shrink-0 w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
              active
                ? 'text-[#00A884] bg-[#00A884]/12 dark:bg-[#00A884]/18'
                : 'text-slate-400 dark:text-zinc-500 hover:text-slate-600 dark:hover:text-zinc-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
            }`}
          >
            <Icon className="w-[18px] h-[18px]" />
          </button>
        );
      })}
    </div>
  );

  return (
    <div
      ref={rootRef}
      data-emoji-picker="true"
      className={`relative flex flex-col overflow-hidden bg-white dark:bg-[#1c262c] ${sizeClass}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          if (toneFor) setToneFor(null);
          else onClose();
        }
      }}
    >
      {sheet && <div className="sm:hidden mx-auto mt-2 mb-0.5 h-1 w-9 rounded-full bg-black/15 dark:bg-white/20 shrink-0" />}

      {tab === 'emoji' ? (
        <>
          {/* search + close */}
          <div className="px-2.5 pt-2.5 pb-1.5 flex items-center gap-1.5 shrink-0">
            <div className="relative flex-1 flex items-center">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setToneFor(null);
                  if (scrollRef.current) scrollRef.current.scrollTop = 0;
                }}
                placeholder="Search emoji"
                aria-label="Search emoji"
                enterKeyHint="search"
                className="w-full h-9 pl-9 pr-8 rounded-full bg-slate-100 dark:bg-white/[0.07] text-[14px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#00A884]/60"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear emoji search"
                  className="absolute right-2 w-6 h-6 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {!stickers && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close emoji picker"
                className="w-9 h-9 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.07] shrink-0"
              >
                <X className="w-[18px] h-[18px]" />
              </button>
            )}
          </div>

          {!cleanQuery && <div className="shrink-0 pb-1 border-b border-black/[0.05] dark:border-white/[0.06]">{catBar}</div>}

          {/* list */}
          <div
            ref={scrollRef}
            onScroll={onScroll}
            onPointerDown={onGridPointerDown}
            onPointerMove={onGridPointerMove}
            onPointerUp={cancelPress}
            onPointerCancel={cancelPress}
            onPointerLeave={cancelPress}
            onClick={onGridClick}
            onContextMenu={onGridContextMenu}
            className="relative flex-1 min-h-0 overflow-y-auto overscroll-contain p2p-scroll px-1.5 pb-2 select-none [-webkit-touch-callout:none]"
          >
            {loadError ? (
              <p className="text-xs text-slate-400 text-center py-10">Emoji could not load. Check your connection and try again.</p>
            ) : !data ? (
              <div className="grid grid-cols-8 gap-0.5 pt-3 px-1" aria-hidden="true">
                {Array.from({ length: 40 }, (_v, i) => (
                  <span key={i} className="aspect-square rounded-full bg-slate-100 dark:bg-white/[0.05] animate-pulse m-1.5" />
                ))}
              </div>
            ) : searchResults ? (
              <>
                {searchResults.ex.length > 0 && (
                  <section>
                    <h4 className="p2p-emo-head">P2P Exclusives</h4>
                    <div className="p2p-emo-grid">
                      {searchResults.ex.map((item) => renderExclusive(item.shortcode, item.name, item.imageUrl, 's:'))}
                    </div>
                  </section>
                )}
                {searchResults.std.length > 0 && (
                  <section>
                    {searchResults.ex.length > 0 && <h4 className="p2p-emo-head">Emoji</h4>}
                    <div className="p2p-emo-grid">{searchResults.std.map((it) => renderStd(it, 's:'))}</div>
                  </section>
                )}
                {searchResults.ex.length === 0 && searchResults.std.length === 0 && (
                  <p className="text-[13px] text-slate-400 text-center py-10">No emoji found</p>
                )}
              </>
            ) : (
              <>
                {recentList.length > 0 && (
                  <section data-sec="recent">
                    <h4 className="p2p-emo-head">Recently used</h4>
                    <div className="p2p-emo-grid">{recentList.map(renderRecent)}</div>
                  </section>
                )}
                {exclusiveEmojis.length > 0 && (
                  <section data-sec="exclusives">
                    <h4 className="p2p-emo-head">P2P Exclusives</h4>
                    <div className="p2p-emo-grid">
                      {exclusiveEmojis.map((item) => renderExclusive(item.shortcode, item.name, item.imageUrl))}
                    </div>
                  </section>
                )}
                {categorySections}
              </>
            )}
          </div>

          {/* skin tone chooser */}
          {toneFor && (
            <>
              <div className="absolute inset-0 z-10" onPointerDown={() => setToneFor(null)} />
              <div
                className="absolute z-20 flex items-center gap-0.5 p-1 rounded-full bg-white dark:bg-[#2a363d] shadow-[0_8px_28px_rgba(0,0,0,0.25)] border border-black/[0.06] dark:border-white/[0.08]"
                style={{ left: toneFor.left, top: toneFor.top }}
                role="menu"
                aria-label="Skin tone"
              >
                {TONES.map((_t, i) => (
                  <button
                    key={i}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      saveTone(toneFor.base, i);
                      setTones(readTones());
                      const value = applyTone(toneFor.base, i);
                      setToneFor(null);
                      choose(value);
                    }}
                    className={`w-10 h-10 rounded-full text-[26px] leading-none flex items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ${
                      (tones[toneFor.base] || 0) === i ? 'bg-[#00A884]/15' : ''
                    }`}
                  >
                    {applyTone(toneFor.base, i)}
                  </button>
                ))}
              </div>
            </>
          )}
        </>
      ) : stickers ? (
        <div className="flex-1 min-h-0 flex flex-col">
          <StickerPanel
            userId={stickers.userId}
            refreshKey={stickers.refreshKey}
            onSendNoto={stickers.onSendNoto}
            onSendCustom={stickers.onSendCustom}
            onCreate={stickers.onCreate}
            onSendPack={stickers.onSendPack}
          />
        </div>
      ) : null}

      {/* bottom tabs (composer): Emoji | Stickers, Telegram style */}
      {stickers && (
        <div className="shrink-0 flex items-center justify-between gap-2 px-2 py-1.5 border-t border-black/[0.05] dark:border-white/[0.06] bg-slate-50/80 dark:bg-black/10">
          <span className="w-9" />
          <div className="flex items-center p-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.07]" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'emoji'}
              onClick={() => setTab('emoji')}
              className={`h-8 px-3.5 rounded-full text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
                tab === 'emoji' ? 'bg-white dark:bg-[#33424a] text-slate-900 dark:text-white shadow-sm' : 'text-slate-500 dark:text-zinc-400'
              }`}
            >
              <Smile className="w-4 h-4" />
              Emoji
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'stickers'}
              aria-label="Stickers"
              onClick={() => {
                setTab('stickers');
                setToneFor(null);
              }}
              className={`h-8 px-3.5 rounded-full text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
                tab === 'stickers' ? 'bg-white dark:bg-[#33424a] text-slate-900 dark:text-white shadow-sm' : 'text-slate-500 dark:text-zinc-400'
              }`}
            >
              <Sticker className="w-4 h-4" />
              Stickers
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close emoji picker"
            className="w-9 h-9 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
          >
            <X className="w-[18px] h-[18px]" />
          </button>
        </div>
      )}
    </div>
  );
}

export default EmojiPicker;
