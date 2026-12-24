/**
 * P2P Books — the reader (Apple Books-style, liquid glass controls).
 *
 * Layout (like Books on iOS 27): close top-left, bookmark top-right, page pill bottom-centre,
 * "…" menu bottom-right (Contents, Search, Themes & Settings, Bookmarks & Highlights), a "Back to
 * page" button bottom-left after a jump. Tap the middle to show/hide the controls, tap the edges
 * or swipe to turn pages. Select text to highlight (6 colours) or add a note.
 *
 * While a book is open the app is fully offline (see lib/books/readingMode.ts).
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  BookOpen,
  Bookmark,
  Check,
  ChevronLeft,
  Copy,
  List,
  Loader2,
  MoreHorizontal,
  Search,
  StickyNote,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import {
  type BookBookmark,
  type BookHighlight,
  type HighlightColor,
  type LocalBook,
  type ReaderPrefs,
  addReadingSeconds,
  getFile,
  loadPrefs,
  savePrefs,
  updateBook,
} from '../../lib/books/bookStore.ts';
import {
  defineBookWord,
  fetchSavedVocabulary,
  saveVocabWord,
  type DictionaryEntry,
  type SavedVocabWord,
} from '../../lib/books/dictionary.ts';
import { openBookObject } from '../../lib/books/bookFormats.ts';
import { openWithRenderer } from '../../lib/books/continuousScroller.ts';
import { bookOtherLanguages, detectBookLanguage, detectDocLanguage, fontPlanFor } from '../../lib/books/bookLang.ts';
import { applyFontPlan, preloadFontPlan } from '../../lib/books/bookFonts.ts';
import { enterReadingMode, exitReadingMode } from '../../lib/books/readingMode.ts';
import {
  applyReadingSystemBarColor,
  enterImmersiveReading,
  exitImmersiveReading,
  retryImmersiveOnGesture,
  syncImmersiveOnResume,
} from '../../lib/books/immersiveReading.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
import {
  type Seg,
  attachTouchSelect,
  compareSeg,
  injectSelectionCss,
  pictureAt,
  pictureUrl,
  segRange,
  wantsOwnTextSelection,
  wordAt,
} from '../../lib/books/touchSelect.ts';
import ImageZoom, { type ZoomPicture } from './ImageZoom.tsx';
import {
  FONTS,
  HIGHLIGHT_HEX,
  HIGHLIGHT_ORDER,
  MARGINS,
  THEMES,
  THEME_ORDER,
  bookCss,
  isAppDark,
  resolveTheme,
} from './readerThemes.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Props {
  uid: string;
  book: LocalBook;
  coverUrl: string | null;
  originRect: DOMRect | null;
  onClose: () => void;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

interface Loc {
  fraction: number;
  cfi: string | null;
  chapter: string;
  current: number;
  total: number;
  page: number;
  pages: number;
  minutesLeftInChapter: number | null;
  sectionIndex: number;
  /** page inside the current chapter (reflowable, paginated mode only) */
  chapterPage: number;
  chapterPages: number;
}

interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[] | null;
}

interface SelState {
  mode: 'new' | 'edit';
  x: number;
  y: number;
  bottom: number;
  text: string;
  cfi: string;
  id?: string;
}

const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const flatToc = (items: TocItem[] | undefined, depth = 0, out: { item: TocItem; depth: number }[] = []) => {
  for (const it of items || []) {
    out.push({ item: it, depth });
    if (it.subitems?.length) flatToc(it.subitems, depth + 1, out);
  }
  return out;
};

export default function BookReader({ uid, book, coverUrl, originRect, onClose, showToast }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<Any>(null);
  const bookObjRef = useRef<Any>(null);
  const overlayerRef = useRef<Any>(null);
  const docIndexRef = useRef(new WeakMap<Document, number>());
  const highlightsRef = useRef<BookHighlight[]>(book.highlights || []);
  const bookmarksRef = useRef<BookBookmark[]>(book.bookmarks || []);
  const locRef = useRef<Loc | null>(null);
  const rangeRef = useRef<Range | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const selRangeRef = useRef<{ doc: Document; range: Range } | null>(null);
  const annotationHitRef = useRef(0);
  const lastWheelRef = useRef(0);
  const readStartRef = useRef<number>(Date.now());
  const readSecondsRef = useRef(0);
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
  prefsRef.current = prefs;
  const [appDark, setAppDark] = useState(isAppDark());
  const theme = useMemo(() => resolveTheme(prefs, appDark), [prefs, appDark]);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const [chrome, setChrome] = useState(true);
  const [loc, setLoc] = useState<Loc | null>(null);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [fixed, setFixed] = useState(false);
  const [panel, setPanel] = useState<null | 'menu' | 'toc' | 'search' | 'settings'>(null);
  const [tocTab, setTocTab] = useState<'contents' | 'bookmarks' | 'highlights' | 'words'>(() => {
    try {
      const saved = localStorage.getItem('p2p_books_toc_tab');
      if (saved === 'contents' || saved === 'bookmarks' || saved === 'highlights' || saved === 'words') return saved;
    } catch {
      // ignore storage errors
    }
    return 'contents';
  });
  useEffect(() => {
    try {
      localStorage.setItem('p2p_books_toc_tab', tocTab);
    } catch {
      // ignore storage errors
    }
  }, [tocTab]);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [dictCopied, setDictCopied] = useState(false);
  const [notesVersion, setNotesVersion] = useState(0);
  const [sel, setSel] = useState<SelState | null>(null);
  const [noteFor, setNoteFor] = useState<{ id: string; text: string } | null>(null);
  const [dictState, setDictState] = useState<{
    open: boolean;
    loading: boolean;
    word: string;
    sourceSentence: string;
    entry: DictionaryEntry | null;
    saved: boolean;
  } | null>(null);
  const [vocabWords, setVocabWords] = useState<SavedVocabWord[]>([]);
  useEffect(() => {
    void fetchSavedVocabulary(book.hash)
      .then(setVocabWords)
      .catch(() => undefined);
  }, [book.hash]);
  const handleDefineWord = useCallback(
    async (selectedText: string) => {
      const cleaned = selectedText.trim();
      if (!cleaned) return;
      const firstWord = cleaned.split(/\s+/)[0] || cleaned;
      setDictState({
        open: true,
        loading: true,
        word: firstWord,
        sourceSentence: cleaned.slice(0, 400),
        entry: null,
        saved: false,
      });
      const entry = await defineBookWord(firstWord, book.lang || 'en', cleaned);
      setDictState((prev) => (prev ? { ...prev, loading: false, entry } : null));
    },
    [book.lang]
  );
  const [scrub, setScrub] = useState<number | null>(null);
  const [backTo, setBackTo] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchProgress, setSearchProgress] = useState(0);
  const [searchCapped, setSearchCapped] = useState(false);
  const [searchHitCount, setSearchHitCount] = useState(0);
  const [results, setResults] = useState<{ label: string; items: { cfi: string; pre: string; match: string; post: string }[] }[]>([]);
  const [coverAnim, setCoverAnim] = useState(Boolean(originRect && coverUrl));
  // R50: full-screen illustration (double-tap / long-press a picture)
  const [zoomPic, setZoomPic] = useState<(ZoomPicture & { revoke: boolean }) | null>(null);
  const zoomOpenRef = useRef(false);
  zoomOpenRef.current = !!zoomPic;
  const picTapRef = useRef<{ el: Element | null; t: number; timer: number }>({ el: null, t: 0, timer: 0 });
  // R50: iPhone / iPad — our own text selection (no iOS Copy · Look Up · Translate menu over the highlight menu)
  const ownSel = useMemo(() => wantsOwnTextSelection(), []);
  const ownSegRef = useRef<{ doc: Document; a: Seg; b: Seg } | null>(null);
  const ownSelCfiRef = useRef<string | null>(null);
  const docTokenSeqRef = useRef(0);
  const sectionTokenRef = useRef(new Map<number, number>());
  // which screen the reader shows (a snap back to the same page keeps our selection; chapter reload invalidates it)
  const pageKey = (l: Loc) => {
    const r = viewRef.current?.renderer as { page?: number; scrolled?: boolean; start?: number } | undefined;
    const tok = sectionTokenRef.current.get(l.sectionIndex) ?? 0;
    return `${l.sectionIndex}#${tok}:${r && !r.scrolled && typeof r.page === 'number' ? `p${r.page}` : `s${Math.round(r?.start ?? 0)}`}:${l.page}`;
  };
  const [ownSelView, setOwnSelView] = useState<{
    rects: { left: number; top: number; width: number; height: number }[];
    start: { x: number; y: number; h: number };
    end: { x: number; y: number; h: number };
  } | null>(null);
  const [menuHidden, setMenuHidden] = useState(false);

  // ---------------------------------------------------------------------------
  // Saving (device only while reading; the server sees it after the book closes)
  // ---------------------------------------------------------------------------
  const persist = useCallback(async () => {
    const l = locRef.current;
    const patchNotes = { highlights: highlightsRef.current, bookmarks: bookmarksRef.current };
    await updateBook(uid, book.hash, (cur) => {
      if (!l) return patchNotes;
      let status = cur.status;
      if (l.fraction >= 0.995) status = 'finished';
      else if (status === 'new') status = 'reading';
      statusRef.current = status;
      return {
        ...patchNotes,
        progress: Math.max(0, Math.min(1, l.fraction)),
        location: l.cfi,
        chapter: l.chapter.slice(0, 160),
        status,
        openedAt: Date.now(),
      };
    }).catch(() => undefined);
  }, [book.hash, uid]);

  const schedulePersist = useCallback(() => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => void persist(), 700);
  }, [persist]);

  // ---------------------------------------------------------------------------
  // Prefs → renderer
  // ---------------------------------------------------------------------------
  const applyPrefs = useCallback(() => {
    const view = viewRef.current;
    const r = view?.renderer;
    if (!r) return;
    const p = prefsRef.current;
    const t = resolveTheme(p, isAppDark());
    if (!view.isFixedLayout) {
      const m = MARGINS[Math.max(0, Math.min(3, p.margin))] || MARGINS[1];
      r.setAttribute('flow', continuousRef.current ? 'scrolled' : 'paginated');
      if (p.animated) r.setAttribute('animated', '');
      else r.removeAttribute('animated');
      r.setAttribute('gap', m.gap);
      r.setAttribute('max-inline-size', `${m.inline}px`);
      r.setAttribute('max-column-count', p.twoPages ? '2' : '1');
      r.setAttribute('margin', '52px');
      r.setStyles?.(bookCss(p, t));
    }
  }, []);

  useEffect(() => {
    applyPrefs();
  }, [prefs, appDark, applyPrefs]);

  useEffect(() => {
    applyReadingSystemBarColor(theme.bg);
  }, [theme.bg]);

  const changePrefs = (patch: Partial<ReaderPrefs>) => {
    setPrefs((cur) => {
      const next = { ...cur, ...patch, updatedAt: Date.now() };
      savePrefs(next);
      return next;
    });
  };

  // Follow the app's light/dark switch and prefs synced from another device.
  useEffect(() => {
    const mo = new MutationObserver(() => setAppDark(isAppDark()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    const onPrefs = () => setPrefs(loadPrefs());
    window.addEventListener('p2p:books-prefs-changed', onPrefs);
    return () => {
      mo.disconnect();
      window.removeEventListener('p2p:books-prefs-changed', onPrefs);
    };
  }, []);

  // ---------------------------------------------------------------------------
  // Highlights
  // ---------------------------------------------------------------------------
  const liveHighlights = () => highlightsRef.current.filter((h) => !h.d);
  const liveBookmarks = () => bookmarksRef.current.filter((b) => !b.d);

  const drawHighlight = useCallback((h: BookHighlight, remove = false) => {
    const view = viewRef.current;
    if (!view) return;
    const ann = { value: h.cfi, color: h.color };
    void Promise.resolve(remove ? view.deleteAnnotation(ann) : view.addAnnotation(ann)).catch(() => undefined);
  }, []);

  const cfiInView = useCallback((cfi: string): boolean => {
    const view = viewRef.current;
    const l = locRef.current;
    if (!view || !l) return false;
    try {
      const r = view.resolveNavigation(cfi);
      if (!r || r.index !== l.sectionIndex) return false;
      const range = rangeRef.current;
      if (!range || view.isFixedLayout) return true;
      const c = view.renderer.getContents().find((x: Any) => x.index === r.index);
      if (!c?.doc || !r.anchor) return false;
      const target = r.anchor(c.doc);
      // the Range comes from the book iframe's realm, so `instanceof Range` would be false here
      const isRange = !!target && typeof target === 'object' && 'startContainer' in target;
      const node = isRange ? (target as Range).startContainer : (target as Node);
      const off = isRange ? (target as Range).startOffset : 0;
      return range.comparePoint(node, off) === 0;
    } catch {
      return false;
    }
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const bookmarkHere = useMemo(() => liveBookmarks().find((b) => cfiInView(b.cfi)) || null, [loc, notesVersion, cfiInView]);

  const toggleBookmark = () => {
    const l = locRef.current;
    if (!l?.cfi) return;
    const now = Date.now();
    if (bookmarkHere) {
      bookmarksRef.current = bookmarksRef.current.map((b) => (b.id === bookmarkHere.id ? { ...b, d: 1, u: now } : b));
    } else {
      const label = `${l.chapter ? `${l.chapter} · ` : ''}${fixed ? `Page ${l.page}` : `${Math.round(l.fraction * 100)}%`}`;
      bookmarksRef.current = [...bookmarksRef.current, { id: rid(), cfi: l.cfi, label: label.slice(0, 150), u: now }];
      try {
        navigator.vibrate?.(8);
      } catch {
        // ignore
      }
    }
    setNotesVersion((v) => v + 1);
    schedulePersist();
  };

  const addHighlight = (color: HighlightColor) => {
    const s = selRangeRef.current;
    const view = viewRef.current;
    if (!s || !view) return;
    const index = docIndexRef.current.get(s.doc);
    if (index == null) return;
    let cfi = '';
    try {
      cfi = view.getCFI(index, s.range);
    } catch {
      return;
    }
    const h: BookHighlight = { id: rid(), cfi, color, text: s.range.toString().trim().slice(0, 240), note: '', u: Date.now() };
    highlightsRef.current = [...highlightsRef.current, h];
    drawHighlight(h);
    try {
      s.doc.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
    selRangeRef.current = null;
    setSel(null);
    setNotesVersion((v) => v + 1);
    schedulePersist();
    return h;
  };

  const editHighlight = (id: string, patch: Partial<BookHighlight>) => {
    let changed: BookHighlight | null = null;
    highlightsRef.current = highlightsRef.current.map((h) => {
      if (h.id !== id) return h;
      changed = { ...h, ...patch, u: Date.now() };
      return changed;
    });
    if (changed) {
      const c = changed as BookHighlight;
      drawHighlight(c, Boolean(c.d));
    }
    setNotesVersion((v) => v + 1);
    schedulePersist();
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Copied', 'success');
    } catch {
      showToast('Copy failed', 'error');
    }
  };

  // ---------------------------------------------------------------------------
  // Navigation helpers
  // ---------------------------------------------------------------------------
  const jumpTo = useCallback(async (target: string | number) => {
    const view = viewRef.current;
    if (!view) return;
    const before = locRef.current;
    if (before) setBackTo(fixedRef.current ? before.page : before.current + 1);
    await view.goTo(target);
  }, []);
  const fixedRef = useRef(false);

  const handleTap = useCallback((x: number) => {
    retryImmersiveOnGesture();
    if (Date.now() - annotationHitRef.current < 400) return;
    if (panelRef.current) {
      setPanel(null);
      return;
    }
    if (selRef.current) {
      setSel(null);
      return;
    }
    const view = viewRef.current;
    if (!view) return;
    const w = window.innerWidth;
    if (prefsRef.current.scroll && !view.isFixedLayout) {
      setChrome((c) => !c);
      return;
    }
    if (x < w * 0.28) {
      setChrome(false);
      void view.goLeft();
    } else if (x > w * 0.72) {
      setChrome(false);
      void view.goRight();
    } else {
      setChrome((c) => !c);
    }
  }, []);
  const panelRef = useRef(panel);
  panelRef.current = panel;

  // ---------------------------------------------------------------------------
  // R50: pictures (Apple Books: double-tap → full screen; Moon+ Reader: long-press)
  // ---------------------------------------------------------------------------
  const frameMap = (doc: Document) => {
    const frame = doc.defaultView?.frameElement as HTMLElement | null;
    const fr = frame?.getBoundingClientRect();
    const scale = fr && frame && frame.offsetWidth ? fr.width / frame.offsetWidth : 1;
    return { left: fr?.left ?? 0, top: fr?.top ?? 0, scale };
  };

  const openPicture = async (doc: Document, el: Element) => {
    if (zoomOpenRef.current) return;
    const got = await pictureUrl(el);
    if (!got) return;
    const m = frameMap(doc);
    const r = el.getBoundingClientRect();
    const from = r.width && r.height ? { left: m.left + r.left * m.scale, top: m.top + r.top * m.scale, width: r.width * m.scale, height: r.height * m.scale } : null;
    selRangeRef.current = null;
    setSel(null);
    setChrome(false);
    setZoomPic({ url: got.url, revoke: got.revoke, from, alt: el.getAttribute('alt') || el.getAttribute('aria-label') || '' });
  };
  const closePicture = () =>
    setZoomPic((z) => {
      if (z?.revoke) window.setTimeout(() => URL.revokeObjectURL(z.url), 400);
      return null;
    });

  // ---------------------------------------------------------------------------
  // R50: own text selection (iOS) — blue selection + handles drawn above the page
  // ---------------------------------------------------------------------------
  const drawOwnSel = useCallback(() => {
    const cur = ownSegRef.current;
    if (!cur) {
      setOwnSelView(null);
      return null;
    }
    const range = segRange(cur.doc, cur.a, cur.b);
    const m = frameMap(cur.doc);
    const rects = Array.from(range.getClientRects())
      .filter((r) => r.width > 0.5 && r.height > 0.5)
      .map((r) => ({ left: m.left + r.left * m.scale, top: m.top + r.top * m.scale, width: r.width * m.scale, height: r.height * m.scale }))
      .filter((r) => r.left + r.width > -40 && r.left < window.innerWidth + 40);
    if (!rects.length) {
      setOwnSelView(null);
      return null;
    }
    const first = rects[0];
    const last = rects[rects.length - 1];
    const rtl = (cur.doc.defaultView?.getComputedStyle(cur.a.node.parentElement || cur.doc.body).direction || 'ltr') === 'rtl';
    setOwnSelView({
      rects,
      start: { x: rtl ? first.left + first.width : first.left, y: first.top, h: first.height },
      end: { x: rtl ? last.left : last.left + last.width, y: last.top, h: last.height },
    });
    return { range, rects };
  }, []);

  const clearOwnSel = useCallback(() => {
    ownSegRef.current = null;
    setOwnSelView(null);
    setMenuHidden(false);
  }, []);

  const showOwnMenu = useCallback(() => {
    const cur = ownSegRef.current;
    const drawn = drawOwnSel();
    if (!cur || !drawn) return;
    const text = drawn.range.toString().trim();
    if (!text) return;
    selRangeRef.current = { doc: cur.doc, range: drawn.range.cloneRange() };
    const top = Math.min(...drawn.rects.map((r) => r.top));
    const bottom = Math.max(...drawn.rects.map((r) => r.top + r.height));
    const lefts = drawn.rects.map((r) => r.left);
    const rights = drawn.rects.map((r) => r.left + r.width);
    const x = (Math.min(...lefts) + Math.max(...rights)) / 2;
    setMenuHidden(false);
    // a little higher than usual: the start handle's knob sits above the first line
    setSel({ mode: 'new', x, y: top - 12, bottom: bottom + 14, text, cfi: '' });
  }, [drawOwnSel]);

  // the selection goes when the menu goes (tap elsewhere, highlight made, panel opened ...)
  const prevSelRef = useRef<SelState | null>(null);
  useEffect(() => {
    if (prevSelRef.current && !sel && ownSegRef.current) clearOwnSel();
    prevSelRef.current = sel;
  }, [sel, clearOwnSel]);

  // dragging a handle: the selection follows the finger word by word
  const handleDrag = useRef<{ which: 'start' | 'end'; dy: number; id: number } | null>(null);
  const onHandleDown = (which: 'start' | 'end') => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const v = ownSelView;
    if (!v) return;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    const p = which === 'start' ? v.start : v.end;
    handleDrag.current = { which, dy: p.y + p.h / 2 - e.clientY, id: e.pointerId };
    setMenuHidden(true);
  };
  const onHandleMove = (e: React.PointerEvent) => {
    const d = handleDrag.current;
    const cur = ownSegRef.current;
    if (!d || !cur || d.id !== e.pointerId) return;
    e.preventDefault();
    const m = frameMap(cur.doc);
    const w = wordAt(cur.doc, (e.clientX - m.left) / m.scale, (e.clientY + d.dy - m.top) / m.scale);
    if (!w) return;
    const fixed = d.which === 'start' ? cur.b : cur.a;
    if (compareSeg(w, fixed) <= 0) {
      ownSegRef.current = { doc: cur.doc, a: w, b: fixed };
      if (d.which === 'end') d.which = 'start';
    } else {
      ownSegRef.current = { doc: cur.doc, a: fixed, b: w };
      if (d.which === 'start') d.which = 'end';
    }
    drawOwnSel();
  };
  const onHandleUp = (e: React.PointerEvent) => {
    if (!handleDrag.current || handleDrag.current.id !== e.pointerId) return;
    handleDrag.current = null;
    showOwnMenu();
  };
  const selRef = useRef(sel);
  selRef.current = sel;

  const close = useCallback(async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    exitImmersiveReading();
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    await persist();
    onClose();
  }, [onClose, persist]);

  // ---------------------------------------------------------------------------
  // Open the book
  // ---------------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    enterImmersiveReading({ userGesture: false });

    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key;
      if (key === '?') {
        setShowShortcuts((v) => !v);
        e.preventDefault();
        return;
      }
      if (key === 'Escape') {
        setShowShortcuts(false);
        return;
      }
      if (key === 'f' || key === 'F') {
        try {
          if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.();
          else void document.exitFullscreen?.();
        } catch {
          // ignore fullscreen rejection
        }
        e.preventDefault();
        return;
      }
      if (key === 't' || key === 'T') {
        setPanel((p) => (p === 'toc' ? null : 'toc'));
        setChrome(true);
        e.preventDefault();
        return;
      }
      if (key === 's' || key === 'S') {
        setPanel((p) => (p === 'search' ? null : 'search'));
        setChrome(true);
        e.preventDefault();
        return;
      }
      const view = viewRef.current;
      if (!view) return;
      if (continuousRef.current && (key === 'ArrowDown' || key === 'ArrowUp')) {
        void (key === 'ArrowDown' ? view.next(90) : view.prev(90));
        e.preventDefault();
        return;
      }
      if (key === 'ArrowLeft') void view.goLeft();
      else if (key === 'ArrowRight') void view.goRight();
      else if (key === 'PageDown' || (key === ' ' && !e.shiftKey)) void view.next();
      else if (key === 'PageUp' || (key === ' ' && e.shiftKey)) void view.prev();
      else return;
      e.preventDefault();
    };

    const onWheel = (e: WheelEvent) => {
      const view = viewRef.current;
      if (!view || prefsRef.current.scroll || view.isFixedLayout) return;
      if (Math.abs(e.deltaY) < 12 && Math.abs(e.deltaX) < 12) return;
      const now = Date.now();
      if (now - lastWheelRef.current < 420) return;
      lastWheelRef.current = now;
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      void (d > 0 ? view.next() : view.prev());
    };

    const selTimers = new WeakMap<Document, number>();
    const docScrollingUntil = new WeakMap<Document, number>();
    const touchSelectCleanups: Array<() => void> = [];
    let lastSelDoc: Document | null = null;
    let draggingInDoc = false;
    const checkSelection = (doc: Document, delayMs = 260) => {
      if (ownSel) return; // R50: iOS/Android WebView uses our own selection (touchSelect.ts)
      const prev = selTimers.get(doc);
      if (prev) window.clearTimeout(prev);
      selTimers.set(
        doc,
        window.setTimeout(() => {
          if (cancelled || !doc.defaultView) return;
          const s = doc.getSelection();
          if (!s || s.isCollapsed || !s.rangeCount) {
            if (selRangeRef.current?.doc === doc) {
              selRangeRef.current = null;
              setSel((cur) => (cur?.mode === 'new' ? null : cur));
            }
            return;
          }
          const scrollWait = (docScrollingUntil.get(doc) ?? 0) - Date.now();
          if (scrollWait > 0) {
            checkSelection(doc, Math.min(500, scrollWait + 20));
            return;
          }
          const range = s.getRangeAt(0);
          const text = range.toString().trim();
          if (!text) return;
          const frame = doc.defaultView?.frameElement as HTMLElement | null;
          const fr = frame?.getBoundingClientRect();
          const scale = fr && frame && frame.offsetWidth ? fr.width / frame.offsetWidth : 1;
          let rr = range.getBoundingClientRect();
          if (!rr.width && !rr.height) {
            const first = Array.from(range.getClientRects()).find((r) => r.width > 0 || r.height > 0);
            if (first) rr = first;
          }
          const left = (fr?.left ?? 0) + rr.left * scale;
          const top = (fr?.top ?? 0) + rr.top * scale;
          selRangeRef.current = { doc, range: range.cloneRange() };
          setSel({ mode: 'new', x: left + (rr.width * scale) / 2, y: top, bottom: top + rr.height * scale, text, cfi: '' });
        }, delayMs)
      );
    };
    const onWindowMouseUp = () => {
      if (!draggingInDoc) return;
      draggingInDoc = false;
      if (ownSel || !lastSelDoc || !lastSelDoc.defaultView) return;
      checkSelection(lastSelDoc, 60);
    };

    (async () => {
      try {
        const file = await getFile(uid, book.hash);
        if (!file) throw new Error('This book is not on this device yet. Add the file again to read it here.');
        await import('foliate-js/view.js');
        const { Overlayer } = await import('foliate-js/overlayer.js');
        overlayerRef.current = Overlayer;
        const obj = await openBookObject(file, book.format || 'epub', book.fileName || 'book');
        if (cancelled) {
          obj?.destroy?.();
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
          // On reopen, reuse the saved language right away so large EPUBs do not decompress 3 chapters before first paint.
          const within = <T,>(p: Promise<T>, ms: number, fallback: T) =>
            Promise.race([p.catch(() => fallback), new Promise<T>((r) => window.setTimeout(() => r(fallback), ms))]);
          let others = book.langs || [];
          if (book.lang) {
            bookLangRef.current = book.lang;
          } else {
            let detected = false;
            bookLangRef.current = await within(
              detectBookLanguage(obj).then((l) => ((detected = true), l)),
              2500,
              ''
            );
            others = detected ? bookOtherLanguages(obj) : book.langs || [];
            const sameOthers = (book.langs || []).join(',') === others.join(',');
            if ((bookLangRef.current && bookLangRef.current !== book.lang) || (detected && !sameOthers)) {
              void updateBook(uid, book.hash, { lang: bookLangRef.current || book.lang, langs: others }, { sync: false }).catch(() => undefined);
            }
          }
          const plans = [bookLangRef.current, ...others].map((l) => fontPlanFor(l)).filter((p) => Boolean(p.font));
          if (plans.length) {
            await within(Promise.all(plans.map((p) => preloadFontPlan(p))).then((r) => r.every(Boolean)), 3000, false);
          }
          if (cancelled) {
            obj?.destroy?.();
            return;
          }
        }

        const wire = (view: Any, suppressInitialRelocate?: { active: boolean }) => {
        view.addEventListener('relocate', (e: CustomEvent) => {
          if (suppressInitialRelocate?.active) return;
          const d = e.detail || {};
          rangeRef.current = d.range || null;
          const total = d.location?.total || 0;
          const next: Loc = {
            fraction: typeof d.fraction === 'number' ? d.fraction : 0,
            cfi: d.cfi || null,
            chapter: d.tocItem?.label?.trim?.() || '',
            current: d.location?.current ?? 0,
            total,
            page: (d.section?.current ?? d.index ?? 0) + 1,
            pages: d.section?.total || obj.sections?.length || 1,
            minutesLeftInChapter: typeof d.time?.section === 'number' ? d.time.section : null,
            sectionIndex: d.section?.current ?? d.index ?? 0,
            chapterPage: 0,
            chapterPages: 0,
          };
          // foliate's paginator keeps one blank page before and after each chapter
          const r = view.renderer as { page?: number; pages?: number; scrolled?: boolean } | undefined;
          if (!view.isFixedLayout && r && !r.scrolled && typeof r.pages === 'number' && r.pages > 2) {
            next.chapterPages = r.pages - 2;
            next.chapterPage = Math.min(next.chapterPages, Math.max(1, r.page ?? 1));
          }
          locRef.current = next;
          setLoc(next);
          schedulePersist();
          // R50: our own selection stays while the page stays (it only snapped back), goes when the page turns
          if (ownSegRef.current && !handleDrag.current) {
            if (ownSelCfiRef.current === pageKey(next)) {
              window.setTimeout(() => {
                if (ownSegRef.current && selRef.current) showOwnMenu();
                else if (ownSegRef.current) drawOwnSel();
              }, 320);
            } else {
              ownSegRef.current = null;
              setOwnSelView(null);
              setSel((cur) => (cur?.mode === 'new' ? null : cur));
            }
          }
        });

        view.addEventListener('load', (e: CustomEvent) => {
          const { doc, index } = e.detail as { doc: Document; index: number };
          docTokenSeqRef.current += 1;
          sectionTokenRef.current.set(index, docTokenSeqRef.current);
          if (ownSegRef.current && docIndexRef.current.get(ownSegRef.current.doc) === index) {
            ownSegRef.current = null;
            ownSelCfiRef.current = null;
            setOwnSelView(null);
            setSel((cur) => (cur?.mode === 'new' ? null : cur));
          }
          if (selRangeRef.current && docIndexRef.current.get(selRangeRef.current.doc) === index) {
            selRangeRef.current = null;
            setSel((cur) => (cur?.mode === 'new' ? null : cur));
          }
          docIndexRef.current.set(doc, index);
          if (!view.isFixedLayout) {
            // per chapter, so a mixed book (e.g. Urdu with English chapters) gets the right font
            void applyFontPlan(doc, fontPlanFor(detectDocLanguage(doc, bookLangRef.current)));
          }
          // R50: no system callout on pictures; on iOS no system selection menu at all (own selection)
          injectSelectionCss(doc, ownSel);
          if (ownSel) {
            touchSelectCleanups.push(
              attachTouchSelect(doc, {
                onSelect: (d, _range, a, b, final) => {
                  if (!ownSegRef.current) ownSelCfiRef.current = locRef.current ? pageKey(locRef.current) : null;
                  ownSegRef.current = { doc: d, a, b };
                  if (final) showOwnMenu();
                  else {
                    setMenuHidden(true);
                    drawOwnSel();
                  }
                },
                onPicture: (d, el) => void openPicture(d, el),
                hasSelection: () => !!ownSegRef.current,
                onClear: () => {
                  clearOwnSel();
                  selRangeRef.current = null;
                  setSel(null);
                },
              })
            );
          }
          let lastPointer = '';
          doc.addEventListener(
            'pointerdown',
            (ev: PointerEvent) => {
              lastPointer = ev.pointerType;
              if (ev.pointerType !== 'touch') {
                lastSelDoc = doc;
                draggingInDoc = true;
              }
            },
            true
          );
          doc.addEventListener('contextmenu', (ev: MouseEvent) => {
            // Moon+ Reader style: long-press a picture (touch) opens it full screen
            if (lastPointer !== 'touch') return;
            const pic = pictureAt(ev.target);
            if (!pic) return;
            ev.preventDefault();
            void openPicture(doc, pic);
          });
          doc.addEventListener('click', (ev: MouseEvent) => {
            retryImmersiveOnGesture();
            if (ev.defaultPrevented) return; // links
            const pic = pictureAt(ev.target);
            const s = doc.getSelection();
            // (a mouse double-click selects the picture itself — that must not stop the picture viewer)
            if (s && !s.isCollapsed && !pic) return;
            const frame = doc.defaultView?.frameElement as HTMLElement | null;
            const fr = frame?.getBoundingClientRect();
            const scale = fr && frame && frame.offsetWidth ? fr.width / frame.offsetWidth : 1;
            const x = (fr?.left ?? 0) + ev.clientX * scale;
            // R50 (Apple Books): double-tap a picture opens it full screen. A single tap on a picture
            // waits a moment for the second tap (edge taps on full-page pictures still turn at once).
            const w = window.innerWidth;
            if (pic && (!view.isFixedLayout || (x >= w * 0.28 && x <= w * 0.72))) {
              const now = Date.now();
              const lt = picTapRef.current;
              if (lt.el === pic && now - lt.t < 380) {
                window.clearTimeout(lt.timer);
                picTapRef.current = { el: null, t: 0, timer: 0 };
                try {
                  doc.getSelection()?.removeAllRanges();
                } catch {
                  // ignore
                }
                void openPicture(doc, pic);
                return;
              }
              window.clearTimeout(lt.timer);
              const timer = window.setTimeout(() => {
                picTapRef.current = { el: null, t: 0, timer: 0 };
                handleTap(x);
              }, 330);
              picTapRef.current = { el: pic, t: now, timer };
              return;
            }
            window.setTimeout(() => handleTap(x), 0);
          });
          const markScrolling = () => docScrollingUntil.set(doc, Date.now() + 450);
          doc.addEventListener('scroll', markScrolling, { capture: true, passive: true });
          doc.addEventListener('touchmove', markScrolling, { capture: true, passive: true });
          doc.addEventListener('keydown', onKey);
          doc.addEventListener('wheel', markScrolling, { capture: true, passive: true });
          doc.addEventListener('wheel', onWheel, { passive: true });
          doc.addEventListener('selectionchange', () => checkSelection(doc));
          doc.addEventListener('pointerup', () => checkSelection(doc, 60));
          doc.addEventListener('mouseup', () => {
            draggingInDoc = false;
            checkSelection(doc, 60);
          });
          doc.addEventListener('contextmenu', (ev) => {
            // Desktop: right-click on selected text shows our menu instead of the browser's.
            const s = doc.getSelection();
            if (s && !s.isCollapsed) {
              ev.preventDefault();
              checkSelection(doc, 0);
            }
          });
        });

        view.addEventListener('link', () => {
          const before = locRef.current;
          if (before) setBackTo(fixedRef.current ? before.page : before.current + 1);
        });

        view.addEventListener('create-overlay', (e: CustomEvent) => {
          const { index } = e.detail as { index: number };
          for (const h of liveHighlights()) {
            try {
              if (view.resolveNavigation(h.cfi)?.index === index) drawHighlight(h);
            } catch {
              // ignore broken CFIs
            }
          }
        });

        view.addEventListener('draw-annotation', (e: CustomEvent) => {
          const { draw, annotation } = e.detail;
          const color = annotation.color as HighlightColor;
          const O = overlayerRef.current;
          if (color === 'underline') draw(O.underline, { color: HIGHLIGHT_HEX.underline, width: 2 });
          else draw(O.highlight, { color: HIGHLIGHT_HEX[color] || HIGHLIGHT_HEX.yellow });
        });

        view.addEventListener('show-annotation', (e: CustomEvent) => {
          const { value, range } = e.detail as { value: string; range: Range };
          const h = liveHighlights().find((x) => x.cfi === value);
          if (!h) return;
          annotationHitRef.current = Date.now();
          let x = window.innerWidth / 2;
          let y = window.innerHeight / 3;
          let bottom = y + 20;
          try {
            const doc = range.startContainer.ownerDocument!;
            const frame = doc.defaultView?.frameElement as HTMLElement | null;
            const fr = frame?.getBoundingClientRect();
            const scale = fr && frame && frame.offsetWidth ? fr.width / frame.offsetWidth : 1;
            const rr = range.getBoundingClientRect();
            x = (fr?.left ?? 0) + (rr.left + rr.width / 2) * scale;
            y = (fr?.top ?? 0) + rr.top * scale;
            bottom = y + rr.height * scale;
          } catch {
            // keep defaults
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
          const gotScroller = view.renderer?.tagName?.toUpperCase() === 'P2P-SCROLLER';
          continuousRef.current = continuous && !view.isFixedLayout && gotScroller;
          fixedRef.current = Boolean(view.isFixedLayout);
          setFixed(Boolean(view.isFixedLayout));
          const suppress = { active: Boolean(lastLocation) };
          wire(view, suppress);
          applyPrefs();
          try {
            await view.init({ lastLocation, showTextStart: !lastLocation });
          } finally {
            suppress.active = false;
          }
          if (continuousRef.current && !view.renderer?.getContents?.()?.length) {
            await view.renderer?.firstSection?.();
          }
        };
        await mount(!isFxl && prefsRef.current.scroll, book.location || undefined);
        if (cancelled) return;
        let remounting = false;
        let desiredContinuous: boolean | null = null;
        remountRef.current = async (continuous: boolean) => {
          if (cancelled || fixedRef.current) return;
          desiredContinuous = continuous;
          if (remounting) return;
          remounting = true;
          try {
            while (!cancelled && desiredContinuous !== null) {
              const target = desiredContinuous;
              desiredContinuous = null;
              const old = viewRef.current;
              if (!old || continuousRef.current === target) continue;
              const at = locRef.current?.cfi || book.location || undefined;
              (old as HTMLElement).style.visibility = 'hidden';
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              if (cancelled) break;
              try {
                old.close?.();
                old.remove?.();
              } catch {
                // ignore
              }
              docIndexRef.current = new WeakMap();
              selRangeRef.current = null;
              setSel(null);
              try {
                await mount(target, at);
              } catch (err) {
                if (cancelled) break;
                try {
                  viewRef.current?.close?.();
                  viewRef.current?.remove?.();
                } catch {
                  // ignore
                }
                if (at) {
                  try {
                    await mount(target, undefined);
                  } catch (err2) {
                    if (cancelled) break;
                    setErrorMsg(err2 instanceof Error ? err2.message : 'Could not switch reading mode.');
                    setPhase('error');
                  }
                } else {
                  setErrorMsg(err instanceof Error ? err.message : 'Could not switch reading mode.');
                  setPhase('error');
                }
              }
            }
          } finally {
            remounting = false;
          }
        };
        setToc((obj.toc as TocItem[]) || []);
        setPhase('ready');
        readStartRef.current = Date.now();
        // Fully offline from here until the book is closed.
        await enterReadingMode();
        window.setTimeout(() => {
          if (!panelRef.current) setChrome(false);
        }, 2200);
      } catch (err) {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : 'This book could not be opened.');
        setPhase('error');
      }
    })();

    window.addEventListener('keydown', onKey);
    window.addEventListener('mouseup', onWindowMouseUp);
    host?.addEventListener('wheel', onWheel, { passive: true });
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        readSecondsRef.current += (Date.now() - readStartRef.current) / 1000;
        void persist();
      } else {
        readStartRef.current = Date.now();
        if (!closingRef.current) syncImmersiveOnResume();
      }
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      cancelled = true;
      for (const cleanup of touchSelectCleanups) {
        try {
          cleanup();
        } catch {
          // ignore closed iframe document
        }
      }
      touchSelectCleanups.length = 0;
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mouseup', onWindowMouseUp);
      host?.removeEventListener('wheel', onWheel);
      document.removeEventListener('visibilitychange', onVis);
      if (document.visibilityState === 'visible') {
        readSecondsRef.current += (Date.now() - readStartRef.current) / 1000;
      }
      addReadingSeconds(Math.min(readSecondsRef.current, 6 * 3600));
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      void persist();
      try {
        viewRef.current?.close?.();
        viewRef.current?.remove?.();
      } catch {
        // ignore
      }
      try {
        bookObjRef.current?.destroy?.();
      } catch {
        // ignore
      }
      viewRef.current = null;
      exitImmersiveReading();
      exitReadingMode();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switching Scrolling View on/off changes the renderer (continuous scroll ⇄ pages), same spot.
  useEffect(() => {
    void remountRef.current?.(prefs.scroll).catch(() => undefined);
  }, [prefs.scroll]);

  // Device / browser Back button
  useBackHandler('books-dict-modal', Boolean(dictState?.open), () => setDictState(null));
  useBackHandler('books-reader', true, () => {
    if (panelRef.current) setPanel(null);
    else void close();
  });

  // ---------------------------------------------------------------------------
  // Search
  // ---------------------------------------------------------------------------
  const MAX_SEARCH_HITS = 250;
  const runSearch = async (q: string) => {
    const view = viewRef.current;
    if (!view || !q.trim()) return;
    const token = ++searchTokenRef.current;
    setSearching(true);
    setSearchProgress(0);
    setSearchCapped(false);
    setSearchHitCount(0);
    setResults([]);
    let lastFlush = 0;
    let totalHits = 0;
    let capped = false;
    try {
      const groups: typeof results = [];
      for await (const r of view.search({ query: q.trim() })) {
        if (token !== searchTokenRef.current) return;
        if (r === 'done') break;
        if (typeof r?.progress === 'number') {
          const now = performance.now();
          if (now - lastFlush > 120 || r.progress >= 1) {
            setSearchProgress(r.progress);
            lastFlush = now;
          }
        }
        if (r?.subitems) {
          const remaining = MAX_SEARCH_HITS - totalHits;
          if (remaining > 0) {
            const slice = r.subitems.slice(0, Math.min(60, remaining));
            totalHits += slice.length;
            groups.push({
              label: r.label || '',
              items: slice.map((s: Any) => ({
                cfi: s.cfi,
                pre: s.excerpt?.pre || '',
                match: s.excerpt?.match || '',
                post: s.excerpt?.post || '',
              })),
            });
            const now = performance.now();
            if (now - lastFlush > 120 || totalHits >= MAX_SEARCH_HITS) {
              setSearchHitCount(totalHits);
              setResults([...groups]);
              lastFlush = now;
            }
          }
          if (totalHits >= MAX_SEARCH_HITS) {
            capped = true;
            setSearchCapped(true);
            setSearchHitCount(totalHits);
            setResults([...groups]);
            break;
          }
        }
      }
      if (token === searchTokenRef.current) {
        setSearchHitCount(totalHits);
        setResults([...groups]);
        setSearchProgress(1);
        if (capped) setSearchCapped(true);
      }
    } catch {
      // ignore
    } finally {
      if (token === searchTokenRef.current) setSearching(false);
    }
  };

  const stopSearch = () => {
    searchTokenRef.current += 1;
    setSearching(false);
  };

  const closePanel = () => {
    if (panel === 'search') {
      searchTokenRef.current += 1;
      try {
        viewRef.current?.clearSearch?.();
      } catch {
        // ignore
      }
    }
    setPanel(null);
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  const pct = Math.round((loc?.fraction ?? book.progress ?? 0) * 100);
  const pageText = loc
    ? fixed
      ? `${loc.page} of ${loc.pages}`
      : loc.chapterPages
        ? `Page ${loc.chapterPage} of ${loc.chapterPages}`
        : `${pct}%`
    : '';
  const subText =
    loc && !fixed && loc.minutesLeftInChapter != null && loc.minutesLeftInChapter < 600
      ? loc.minutesLeftInChapter < 1 || (loc.chapterPages > 0 && loc.chapterPage >= loc.chapterPages)
        ? `Last page in chapter · ${pct}%`
        : `${Math.ceil(loc.minutesLeftInChapter)} min left in chapter · ${pct}%`
      : loc?.chapterPages
        ? `${pct}%`
        : '';
  // fraction can be NaN for a moment while a freshly added book lays out its first page
  const scrubValue = scrub ?? (Number.isFinite(loc?.fraction) ? (loc!.fraction as number) : 0) * 1000;
  const glass = 'pb-glass';
  const flat = useMemo(() => flatToc(toc), [toc]);
  const tocIndexByLabel = useMemo(() => {
    const m = new Map<string, number>();
    for (let i = 0; i < flat.length; i += 1) {
      const lbl = flat[i].item.label?.trim();
      if (lbl && !m.has(lbl)) m.set(lbl, i);
    }
    return m;
  }, [flat]);
  const tocActiveIdx = loc?.chapter ? (tocIndexByLabel.get(loc.chapter) ?? -1) : -1;
  // Virtualized Contents list: only ~30 rows are ever mounted regardless of book length (2,237+ chapters).
  const TOC_ROW_H = 44;
  const TOC_OVERSCAN = 12;
  const [tocFilter, setTocFilter] = useState('');
  const [tocScrollTop, setTocScrollTop] = useState(0);
  const [tocViewportH, setTocViewportH] = useState(420);
  const tocListRef = useRef<HTMLDivElement | null>(null);
  const tocOpen = panel === 'toc' && tocTab === 'contents';
  const tocFiltered = useMemo(() => {
    const q = tocFilter.trim().toLowerCase();
    if (!q) return flat.map((entry, origIdx) => ({ entry, origIdx }));
    const out: { entry: { item: TocItem; depth: number }; origIdx: number }[] = [];
    for (let i = 0; i < flat.length; i += 1) {
      if ((flat[i].item.label || '').toLowerCase().includes(q)) out.push({ entry: flat[i], origIdx: i });
    }
    return out;
  }, [flat, tocFilter]);
  const tocStart = Math.max(0, Math.floor(tocScrollTop / TOC_ROW_H) - TOC_OVERSCAN);
  const tocEnd = Math.min(tocFiltered.length, Math.ceil((tocScrollTop + tocViewportH) / TOC_ROW_H) + TOC_OVERSCAN);
  useEffect(() => {
    if (!tocOpen) setTocFilter('');
  }, [tocOpen]);
  const tocActiveIdxRef = useRef(tocActiveIdx);
  tocActiveIdxRef.current = tocActiveIdx;
  // Scroll current chapter into view on open (before paint, so the list never jumps).
  useLayoutEffect(() => {
    if (!tocOpen) return;
    const list = tocListRef.current;
    if (!list) return;
    const vh = list.clientHeight || 420;
    setTocViewportH(vh);
    const active = tocActiveIdxRef.current;
    const targetTop = active >= 0 ? Math.max(0, active * TOC_ROW_H - vh / 2 + TOC_ROW_H / 2) : 0;
    list.scrollTop = targetTop;
    setTocScrollTop(targetTop);
  }, [tocOpen]);

  return (
    <div
      className={`pb-root ${theme.dark ? 'pb-dark' : ''} ${document.documentElement.classList.contains('lg-on') ? '' : 'pb-solid'}`}
      style={{ background: theme.bg }}
    >
      <div
        ref={hostRef}
        className={`pb-reader ${fixed && theme.dark ? 'pb-invert' : ''}`}
        style={{ background: theme.bg, color: theme.fg }}
        onClick={(e) => {
          if (e.target === hostRef.current || (e.target as HTMLElement).tagName === 'FOLIATE-VIEW') handleTap(e.clientX);
        }}
      />

      {/* running head / page number when the controls are hidden */}
      {phase === 'ready' && (
        <>
          <div
            className={`absolute left-0 right-0 text-center text-[11px] font-semibold tracking-wide pointer-events-none transition-opacity duration-300 truncate px-24 ${chrome ? 'opacity-0' : 'opacity-50'}`}
            style={{ top: 'calc(env(safe-area-inset-top) + 16px)', color: theme.fg }}
          >
            {loc?.chapter || book.title}
          </div>
          <div
            className={`absolute left-0 right-0 text-center text-[11px] font-semibold tabular-nums pointer-events-none transition-opacity duration-300 ${chrome ? 'opacity-0' : 'opacity-50'}`}
            style={{ bottom: 'calc(env(safe-area-inset-bottom) + 16px)', color: theme.fg }}
          >
            {fixed ? loc?.page : loc ? (prefs.scroll || !loc.chapterPages ? `${pct}%` : loc.chapterPage) : ''}
          </div>
        </>
      )}

      {/* ---------- top controls ---------- */}
      <div
        className={`pb-chrome pb-chrome-top absolute left-0 right-0 flex items-start justify-between px-4 ${chrome || phase !== 'ready' ? '' : 'is-hidden'}`}
        style={{ top: 'calc(env(safe-area-inset-top) + 10px)' }}
      >
        <button type="button" onClick={() => void close()} aria-label="Close book" className={`${glass} pb-icon-btn pb-press`}>
          <X className="w-[20px] h-[20px]" strokeWidth={2.2} />
        </button>
        <div className="flex-1 min-w-0 px-3 pt-2.5 text-center">
          <p className="text-[13px] font-semibold truncate" style={{ color: theme.fg }}>
            {book.title}
          </p>
          {loc && !fixed && !prefs.scroll && loc.chapterPages > 0 && (
            <p className="text-[11px] tabular-nums leading-tight" style={{ color: 'var(--pb-fg-2)' }}>
              {loc.chapterPage}/{loc.chapterPages}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={toggleBookmark}
          disabled={phase !== 'ready'}
          aria-label={bookmarkHere ? 'Remove bookmark' : 'Add bookmark'}
          className={`${glass} pb-icon-btn pb-press`}
        >
          <Bookmark
            className="w-[19px] h-[19px]"
            strokeWidth={2.1}
            style={bookmarkHere ? { color: '#FF453A', fill: '#FF453A' } : undefined}
          />
        </button>
      </div>

      {/* ---------- bottom controls ---------- */}
      <div
        className={`pb-chrome pb-chrome-bottom absolute left-0 right-0 px-4 ${chrome && phase === 'ready' ? '' : 'is-hidden'}`}
        style={{ bottom: 'calc(env(safe-area-inset-bottom) + 12px)' }}
      >
        <div className={`${glass} mx-auto mb-3 max-w-[560px] rounded-full px-4 py-1.5`}>
          <input
            type="range"
            min={0}
            max={1000}
            value={scrubValue}
            role="slider"
            aria-label="Reading position"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(scrubValue / 10)}
            aria-valuetext={`${Math.round(scrubValue / 10)}%`}
            className="pb-range"
            style={{ ['--pb-fill' as string]: `${scrubValue / 10}%` }}
            onChange={(e) => setScrub(Number(e.target.value))}
            onPointerUp={() => {
              if (scrub == null) return;
              const before = locRef.current;
              if (before) setBackTo(fixed ? before.page : before.current + 1);
              void viewRef.current?.goToFraction?.(scrub / 1000);
              window.setTimeout(() => setScrub(null), 250);
            }}
            onKeyUp={() => {
              if (scrub != null) void viewRef.current?.goToFraction?.(scrub / 1000);
              setScrub(null);
            }}
          />
        </div>
        <div className="flex items-end justify-between gap-2">
          <div className="w-[120px] flex">
            {backTo != null && viewRef.current?.history?.canGoBack ? (
              <button
                type="button"
                onClick={() => {
                  viewRef.current?.history?.back?.();
                  setBackTo(null);
                }}
                className={`${glass} pb-press pb-pill h-11 pl-3 pr-4 flex items-center gap-1.5 text-[13px] font-semibold`}
              >
                <ArrowLeft className="w-4 h-4" />
                Back to {backTo}
              </button>
            ) : null}
          </div>
          <div className={`${glass} pb-pill px-5 py-2 text-center min-w-[150px]`}>
            <p className="text-[13px] font-semibold tabular-nums leading-tight">
              {scrub != null ? `${Math.round(scrub / 10)}%` : pageText}
            </p>
            <p className="text-[11px] leading-tight" style={{ color: 'var(--pb-fg-2)' }}>
              {scrub != null ? 'Release to go' : subText}
            </p>
          </div>
          <div className="w-[120px] flex justify-end">
            <button
              type="button"
              onClick={() => setPanel(panel === 'menu' ? null : 'menu')}
              aria-label="Reader menu"
              className={`${glass} pb-icon-btn pb-press`}
            >
              <MoreHorizontal className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>

      {/* ---------- loading / error ---------- */}
      <AnimatePresence>
        {coverAnim && originRect && coverUrl && (
          <motion.img
            key="cover-zoom"
            src={coverUrl}
            alt=""
            className="fixed object-cover pointer-events-none"
            style={{ zIndex: 5 }}
            initial={{ left: originRect.left, top: originRect.top, width: originRect.width, height: originRect.height, borderRadius: 6, opacity: 1 }}
            animate={
              phase === 'loading'
                ? { left: '50%', top: '50%', width: 160, height: 240, x: '-50%', y: '-50%', borderRadius: 8, opacity: 1 }
                : { opacity: 0, scale: 1.25 }
            }
            exit={{ opacity: 0 }}
            transition={{ type: 'spring', stiffness: 260, damping: 30 }}
            onAnimationComplete={() => {
              if (phase !== 'loading') setCoverAnim(false);
            }}
          />
        )}
      </AnimatePresence>
      {phase === 'loading' && (
        <div className="absolute inset-0 flex items-end justify-center pb-[22vh] pointer-events-none">
          <Loader2 className="w-6 h-6 pb-spin" style={{ color: theme.fg, opacity: 0.6 }} />
        </div>
      )}
      {phase === 'error' && (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <div className={`${glass} rounded-[28px] p-6 max-w-sm text-center`}>
            <p className="text-[17px] font-semibold mb-1">Can’t open this book</p>
            <p className="text-[14px] mb-5" style={{ color: 'var(--pb-fg-2)' }}>
              {errorMsg}
            </p>
            <button type="button" onClick={() => void close()} className="pb-press pb-pill h-11 px-6 bg-[#0a84ff] text-white font-semibold">
              Back to Library
            </button>
          </div>
        </div>
      )}

      {/* ---------- R50: our own text selection on iPhone / iPad (blue + two handles) ---------- */}
      {ownSelView && (
        <div data-own-selection="true" className="fixed inset-0 pointer-events-none" style={{ zIndex: 35 }}>
          {ownSelView.rects.map((r, i) => (
            <div
              key={i}
              className="absolute"
              style={{ left: r.left, top: r.top, width: r.width, height: r.height, background: 'rgba(0, 122, 255, 0.26)', borderRadius: 2 }}
            />
          ))}
          {(['start', 'end'] as const).map((which) => {
            const p = ownSelView[which];
            return (
              <div
                key={which}
                data-own-sel-handle={which}
                className="absolute pointer-events-auto"
                style={{ left: p.x - 22, top: which === 'start' ? p.y - 22 : p.y + p.h - 22, width: 44, height: 44, touchAction: 'none' }}
                onPointerDown={onHandleDown(which)}
                onPointerMove={onHandleMove}
                onPointerUp={onHandleUp}
                onPointerCancel={onHandleUp}
              >
                {/* iOS look: thin bar the height of the line, round knob above the start / below the end */}
                <div
                  className="absolute"
                  style={{ left: 21, width: 2, top: which === 'start' ? 22 : 22 - p.h, height: p.h, background: '#0A84FF', borderRadius: 1 }}
                />
                <div
                  className="absolute rounded-full"
                  style={{ left: 16, width: 12, height: 12, top: which === 'start' ? 12 : 22, background: '#0A84FF', boxShadow: '0 1px 3px rgba(0,0,0,.25)' }}
                />
              </div>
            );
          })}
        </div>
      )}

      {/* ---------- selection / highlight popover ---------- */}
      <AnimatePresence>
        {sel && !menuHidden && (
          <SelectionMenu
            key={`${sel.mode}-${sel.id || 'new'}`}
            sel={sel}
            current={sel.id ? liveHighlights().find((h) => h.id === sel.id)?.color : undefined}
            onColor={(c) => {
              if (sel.mode === 'new') addHighlight(c);
              else if (sel.id) {
                editHighlight(sel.id, { color: c });
                setSel(null);
              }
            }}
            onNote={() => {
              let id = sel.id;
              if (sel.mode === 'new') id = addHighlight('yellow')?.id;
              if (!id) return;
              const h = highlightsRef.current.find((x) => x.id === id);
              setNoteFor({ id, text: h?.note || '' });
              setSel(null);
            }}
            onCopy={() => {
              void copyText(sel.text);
              setSel(null);
            }}
            onDefine={() => {
              const txt = sel.text;
              setSel(null);
              void handleDefineWord(txt);
            }}
            onDelete={
              sel.mode === 'edit' && sel.id
                ? () => {
                    editHighlight(sel.id!, { d: 1 });
                    setSel(null);
                  }
                : undefined
            }
          />
        )}
      </AnimatePresence>

      {/* ---------- R50: full-screen illustration (Apple Books double-tap / Moon+ long-press) ---------- */}
      {zoomPic && <ImageZoom pic={zoomPic} bg={theme.bg} fg={theme.fg} onClose={closePicture} />}

      {/* ---------- panels ---------- */}
      <AnimatePresence>
        {panel === 'menu' && (
          <motion.div
            key="menu"
            className={`${glass} absolute right-4 rounded-[22px] overflow-hidden w-[250px] py-1`}
            style={{ bottom: 'calc(env(safe-area-inset-bottom) + 70px)', transformOrigin: 'bottom right' }}
            initial={{ opacity: 0, scale: 0.6, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            // Leaves at once when a sheet opens: two blurred glass layers animating together made
            // "Contents" / "Themes & Settings" appear late on phones.
            exit={{ opacity: 0, transition: { duration: 0.08 } }}
            transition={{ type: 'spring', stiffness: 520, damping: 34 }}
          >
            {[
              { k: 'toc', label: 'Contents', icon: <List className="w-[18px] h-[18px]" />, tab: 'contents' as const },
              { k: 'search', label: 'Search Book', icon: <Search className="w-[18px] h-[18px]" /> },
              { k: 'settings', label: 'Themes & Settings', icon: <Type className="w-[18px] h-[18px]" /> },
              { k: 'toc', label: 'Bookmarks & Highlights', icon: <Bookmark className="w-[18px] h-[18px]" />, tab: 'highlights' as const },
            ].map((it) => (
              <button
                key={it.label}
                type="button"
                className="pb-row pb-press justify-between font-medium"
                onClick={() => {
                  if (it.tab) setTocTab(it.tab);
                  setPanel(it.k as 'toc' | 'search' | 'settings');
                }}
              >
                {it.label}
                {it.icon}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {(panel === 'toc' || panel === 'search' || panel === 'settings') && (
          <>
            <motion.div
              key="scrim"
              className="absolute inset-0"
              style={{ background: 'rgba(0,0,0,0.18)' }}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              onClick={closePanel}
            />
            {/* Fast sheet: visible on the very first frame, short slide only (no scale / fade on the
                glass — every animated frame of a blurred sheet is re-blurred by the GPU). */}
            <motion.div
              key={`sheet-${panel}`}
              className={`${glass} pb-glass-strong pb-sheet absolute left-1/2 w-[calc(100%-16px)] max-w-[560px]`}
              style={{ bottom: 'calc(env(safe-area-inset-bottom) + 8px)', x: '-50%' }}
              initial={{ y: 28 }}
              animate={{ y: 0 }}
              exit={{ y: 40, opacity: 0, transition: { duration: 0.14, ease: 'easeIn' } }}
              transition={{ type: 'tween', duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="flex items-center justify-between px-4 pt-4 pb-2">
                <p className="text-[17px] font-bold">
                  {panel === 'toc' ? book.title : panel === 'search' ? 'Search Book' : 'Themes & Settings'}
                </p>
                <button type="button" onClick={closePanel} aria-label="Close" className="pb-press w-8 h-8 rounded-full flex items-center justify-center" style={{ background: 'rgba(127,127,127,.18)' }}>
                  <X className="w-4 h-4" strokeWidth={2.6} />
                </button>
              </div>

              {panel === 'toc' && (
                <>
                  <div className="px-4 pb-2">
                    <div className="pb-seg">
                      {(['contents', 'bookmarks', 'highlights', 'words'] as const).map((t) => (
                        <button key={t} type="button" className={tocTab === t ? 'is-on' : ''} onClick={() => setTocTab(t)}>
                          {t === 'contents' ? 'Contents' : t === 'bookmarks' ? 'Bookmarks' : t === 'highlights' ? 'Highlights' : 'Words'}
                        </button>
                      ))}
                    </div>
                  </div>
                  {tocTab === 'contents' && flat.length > 60 && (
                    <div className="px-4 pb-2 relative">
                      <Search className="w-3.5 h-3.5 absolute left-7 top-2.5" style={{ color: 'var(--pb-fg-2)' }} />
                      <input
                        value={tocFilter}
                        onChange={(e) => {
                          setTocFilter(e.target.value);
                          setTocScrollTop(0);
                          if (tocListRef.current) tocListRef.current.scrollTop = 0;
                        }}
                        placeholder={`Filter ${flat.length.toLocaleString()} chapters…`}
                        className="pb-input"
                        style={{ height: 34, paddingLeft: 32, fontSize: 13 }}
                      />
                    </div>
                  )}
                  <div
                    className="pb-scroll flex-1 pb-3 relative"
                    key={notesVersion}
                    ref={tocListRef}
                    onScroll={
                      tocTab === 'contents'
                        ? (e) => {
                            const el = e.currentTarget;
                            setTocScrollTop(el.scrollTop);
                            if (el.clientHeight && el.clientHeight !== tocViewportH) setTocViewportH(el.clientHeight);
                          }
                        : undefined
                    }
                  >
                    {tocTab === 'contents' &&
                      (tocFiltered.length ? (
                        <div role="tree" aria-label="Table of contents" style={{ height: tocFiltered.length * TOC_ROW_H, position: 'relative' }}>
                          {tocFiltered.slice(tocStart, tocEnd).map(({ entry: { item, depth }, origIdx }, j) => {
                            const vIdx = tocStart + j;
                            const on = origIdx === tocActiveIdx;
                            return (
                              <button
                                key={`${item.href}-${origIdx}`}
                                type="button"
                                data-toc-on={on ? '1' : undefined}
                                className="pb-row pb-press"
                                style={{
                                  position: 'absolute',
                                  top: vIdx * TOC_ROW_H,
                                  left: 0,
                                  right: 0,
                                  height: TOC_ROW_H,
                                  paddingLeft: 16 + depth * 16,
                                  color: on ? 'var(--pb-accent)' : undefined,
                                  fontWeight: on ? 700 : depth ? 400 : 600,
                                }}
                                onClick={() => {
                                  void jumpTo(item.href);
                                  setPanel(null);
                                }}
                              >
                                <span className="flex-1 min-w-0 truncate">{item.label?.trim() || 'Untitled'}</span>
                                {on && <Check className="w-4 h-4 shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="px-4 py-6 text-center text-[14px]" style={{ color: 'var(--pb-fg-2)' }}>
                          {tocFilter.trim() ? `No chapters match “${tocFilter.trim()}”.` : 'This book has no table of contents.'}
                        </p>
                      ))}
                    {tocTab === 'bookmarks' &&
                      (liveBookmarks().length ? (
                        liveBookmarks()
                          .slice()
                          .reverse()
                          .map((b) => (
                            <div key={b.id} className="pb-row">
                              <Bookmark className="w-4 h-4 shrink-0" style={{ color: '#FF453A', fill: '#FF453A' }} />
                              <button
                                type="button"
                                className="flex-1 min-w-0 text-left py-3"
                                onClick={() => {
                                  void jumpTo(b.cfi);
                                  setPanel(null);
                                }}
                              >
                                <span className="block truncate font-medium">{b.label || 'Bookmark'}</span>
                                <span className="block text-[12px]" style={{ color: 'var(--pb-fg-2)' }}>
                                  {new Date(b.u).toLocaleDateString()}
                                </span>
                              </button>
                              <button
                                type="button"
                                aria-label="Delete bookmark"
                                className="pb-press p-2"
                                onClick={() => {
                                  bookmarksRef.current = bookmarksRef.current.map((x) => (x.id === b.id ? { ...x, d: 1, u: Date.now() } : x));
                                  setNotesVersion((v) => v + 1);
                                  schedulePersist();
                                }}
                              >
                                <Trash2 className="w-4 h-4" style={{ color: 'var(--pb-fg-2)' }} />
                              </button>
                            </div>
                          ))
                      ) : (
                        <p className="px-4 py-6 text-center text-[14px]" style={{ color: 'var(--pb-fg-2)' }}>
                          Tap the bookmark button at the top to mark a page.
                        </p>
                      ))}
                    {tocTab === 'highlights' &&
                      (liveHighlights().length ? (
                        liveHighlights()
                          .slice()
                          .reverse()
                          .map((h) => (
                            <div key={h.id} className="pb-row items-stretch">
                              <span className="w-1 rounded-full my-3 shrink-0" style={{ background: HIGHLIGHT_HEX[h.color] }} />
                              <button
                                type="button"
                                className="flex-1 min-w-0 text-left py-3"
                                onClick={() => {
                                  void jumpTo(h.cfi);
                                  setPanel(null);
                                }}
                              >
                                <span className="block text-[14px] leading-snug line-clamp-3">{h.text || 'Highlight'}</span>
                                {h.note && (
                                  <span className="block text-[13px] mt-1 italic line-clamp-2" style={{ color: 'var(--pb-fg-2)' }}>
                                    {h.note}
                                  </span>
                                )}
                              </button>
                              <button type="button" aria-label="Edit note" className="pb-press p-2 self-center" onClick={() => setNoteFor({ id: h.id, text: h.note })}>
                                <StickyNote className="w-4 h-4" style={{ color: 'var(--pb-fg-2)' }} />
                              </button>
                              <button type="button" aria-label="Delete highlight" className="pb-press p-2 self-center" onClick={() => editHighlight(h.id, { d: 1 })}>
                                <Trash2 className="w-4 h-4" style={{ color: 'var(--pb-fg-2)' }} />
                              </button>
                            </div>
                          ))
                      ) : (
                        <p className="px-4 py-6 text-center text-[14px]" style={{ color: 'var(--pb-fg-2)' }}>
                          Select text in the book to highlight it or add a note.
                        </p>
                      ))}
                    {tocTab === 'words' &&
                      (vocabWords.length ? (
                        vocabWords.map((w) => (
                          <div key={w.id} className="pb-row items-start flex-col gap-1 py-3">
                            <div className="w-full flex items-center justify-between gap-2">
                              <span className="font-semibold text-[15px]" dir="auto">
                                {w.word}
                              </span>
                              {w.translation && (
                                <span className="text-[12.5px] font-medium" style={{ color: 'var(--pb-accent)' }} dir="auto">
                                  {w.translation}
                                </span>
                              )}
                            </div>
                            <p className="text-[13px] leading-snug" dir="auto">
                              {w.definition}
                            </p>
                            {w.source_sentence && (
                              <p className="text-[12px] italic line-clamp-2" style={{ color: 'var(--pb-fg-2)' }} dir="auto">
                                “{w.source_sentence}”
                              </p>
                            )}
                          </div>
                        ))
                      ) : (
                        <p className="px-4 py-6 text-center text-[14px]" style={{ color: 'var(--pb-fg-2)' }}>
                          Select a word and tap Define to save vocabulary from this book.
                        </p>
                      ))}
                  </div>
                </>
              )}

              {panel === 'search' && (
                <>
                  <form
                    className="px-4 pb-2 relative"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runSearch(query);
                    }}
                  >
                    <Search className="w-4 h-4 absolute left-7 top-3" style={{ color: 'var(--pb-fg-2)' }} />
                    <input
                      autoFocus
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search this book"
                      className="pb-input"
                      enterKeyHint="search"
                    />
                  </form>
                  <div className="pb-scroll flex-1 pb-3 min-h-[120px]">
                    {searching && (
                      <div className="flex items-center justify-between gap-2 px-4 py-2 text-[13px]" style={{ color: 'var(--pb-fg-2)' }}>
                        <span className="flex items-center gap-2">
                          <Loader2 className="w-4 h-4 pb-spin" />
                          Searching… {searchProgress > 0 ? `${Math.round(searchProgress * 100)}%` : ''}
                          {searchHitCount > 0 ? ` · ${searchHitCount} match${searchHitCount === 1 ? '' : 'es'}` : ''}
                        </span>
                        <button
                          type="button"
                          className="pb-press text-[12px] font-semibold px-2.5 py-1 rounded-full"
                          style={{ background: 'rgba(127,127,127,.16)', color: 'var(--pb-fg)' }}
                          onClick={stopSearch}
                        >
                          Stop
                        </button>
                      </div>
                    )}
                    {!searching && searchHitCount > 0 && !searchCapped && (
                      <p className="px-4 py-1.5 text-[12px]" style={{ color: 'var(--pb-fg-2)' }}>
                        {searchHitCount} match{searchHitCount === 1 ? '' : 'es'} found
                      </p>
                    )}
                    {searchCapped && (
                      <p className="px-4 py-1.5 text-[12px]" style={{ color: 'var(--pb-fg-2)' }}>
                        Showing the first {MAX_SEARCH_HITS} matches — refine your search for more specific results.
                      </p>
                    )}
                    {!searching && query && results.length === 0 && (
                      <p className="px-4 py-6 text-center text-[14px]" style={{ color: 'var(--pb-fg-2)' }}>
                        Press search to find “{query}”.
                      </p>
                    )}
                    {results.map((g, gi) => (
                      <div key={gi}>
                        <p className="px-4 pt-3 pb-1 text-[12px] font-bold uppercase tracking-wide" style={{ color: 'var(--pb-fg-2)' }}>
                          {g.label || 'Results'}
                        </p>
                        {g.items.map((it, ii) => (
                          <button
                            key={ii}
                            type="button"
                            className="pb-row pb-press pb-search-hit py-2.5 text-[14px] leading-snug"
                            onClick={() => {
                              void jumpTo(it.cfi);
                              setPanel(null);
                            }}
                          >
                            <span className="line-clamp-2">
                              …{it.pre}
                              <mark>{it.match}</mark>
                              {it.post}…
                            </span>
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                </>
              )}

              {panel === 'settings' && (
                <div className="pb-scroll flex-1 px-4 pb-4 space-y-4">
                  {!fixed && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label="Smaller text"
                        className="pb-press flex-1 h-12 rounded-2xl flex items-center justify-center font-semibold"
                        style={{ background: 'rgba(127,127,127,.16)' }}
                        onClick={() => changePrefs({ fontSize: Math.max(70, prefs.fontSize - 10) })}
                      >
                        <span className="text-[15px]">A</span>
                      </button>
                      <span className="w-14 text-center text-[13px] font-semibold tabular-nums" style={{ color: 'var(--pb-fg-2)' }}>
                        {prefs.fontSize}%
                      </span>
                      <button
                        type="button"
                        aria-label="Larger text"
                        className="pb-press flex-1 h-12 rounded-2xl flex items-center justify-center font-semibold"
                        style={{ background: 'rgba(127,127,127,.16)' }}
                        onClick={() => changePrefs({ fontSize: Math.min(220, prefs.fontSize + 10) })}
                      >
                        <span className="text-[24px]">A</span>
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
                    {THEME_ORDER.map((id) => {
                      const t = THEMES[id];
                      const c = prefs.autoNight && appDark && t.dark ? t.dark : t;
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`pb-swatch pb-press ${prefs.theme === id ? 'is-on' : ''}`}
                          style={{ background: c.bg, color: c.fg }}
                          onClick={() => changePrefs({ theme: id })}
                        >
                          <span style={{ fontWeight: t.bold ? 800 : 500, fontFamily: 'ui-serif, Georgia, serif' }}>Aa</span>
                          <small>{t.label}</small>
                        </button>
                      );
                    })}
                  </div>

                  {!fixed && (
                    <div>
                      <p className="text-[12px] font-bold uppercase tracking-wide mb-2" style={{ color: 'var(--pb-fg-2)' }}>
                        Font
                      </p>
                      <div className="pb-hscroll flex gap-2 pb-1">
                        {FONTS.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            className={`pb-chip pb-press ${prefs.font === f.id ? 'is-on' : ''}`}
                            style={{ fontFamily: f.css || undefined }}
                            onClick={() => changePrefs({ font: f.id })}
                          >
                            {f.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {!fixed && (
                    <div className="space-y-2">
                      <label className="block">
                        <span className="flex justify-between text-[13px] font-semibold">
                          Line spacing <span style={{ color: 'var(--pb-fg-2)' }}>{prefs.lineHeight.toFixed(1)}</span>
                        </span>
                        <input
                          type="range"
                          min={12}
                          max={22}
                          value={Math.round(prefs.lineHeight * 10)}
                          className="pb-range"
                          style={{ ['--pb-fill' as string]: `${((prefs.lineHeight * 10 - 12) / 10) * 100}%` }}
                          onChange={(e) => changePrefs({ lineHeight: Number(e.target.value) / 10 })}
                        />
                      </label>
                      <label className="block">
                        <span className="flex justify-between text-[13px] font-semibold">
                          Margins <span style={{ color: 'var(--pb-fg-2)' }}>{['Narrow', 'Normal', 'Wide', 'Extra wide'][prefs.margin]}</span>
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={3}
                          value={prefs.margin}
                          className="pb-range"
                          style={{ ['--pb-fill' as string]: `${(prefs.margin / 3) * 100}%` }}
                          onChange={(e) => changePrefs({ margin: Number(e.target.value) })}
                        />
                      </label>
                    </div>
                  )}

                  <div className="rounded-2xl overflow-hidden" style={{ background: 'rgba(127,127,127,.1)' }}>
                    {(
                      [
                        ['scroll', 'Scrolling view', !fixed],
                        ['animated', 'Page turn animation', !fixed && !prefs.scroll],
                        ['twoPages', 'Two pages on wide screens', !fixed && !prefs.scroll],
                        ['justify', 'Justify text', !fixed],
                        ['bold', 'Bold text', !fixed],
                        ['autoNight', 'Match dark mode', true],
                      ] as [keyof ReaderPrefs, string, boolean][]
                    )
                      .filter(([, , show]) => show)
                      .map(([k, label]) => (
                        <button key={k} type="button" className="pb-row pb-press justify-between" onClick={() => changePrefs({ [k]: !prefs[k] } as Partial<ReaderPrefs>)}>
                          <span className="font-medium">{label}</span>
                          <span className={`pb-switch ${prefs[k] ? 'is-on' : ''}`} aria-hidden />
                        </button>
                      ))}
                  </div>
                  <p className="text-[12px] text-center" style={{ color: 'var(--pb-fg-2)' }}>
                    You are offline while reading. Messages and calls arrive when you close the book.
                  </p>
                </div>
              )}
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* ---------- note editor ---------- */}
      <AnimatePresence>
        {noteFor && (
          <motion.div
            key="note"
            className="absolute inset-0 flex items-center justify-center p-4"
            style={{ background: 'rgba(0,0,0,0.25)' }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <motion.div
              className={`${glass} pb-glass-strong rounded-[26px] w-full max-w-md p-4`}
              initial={{ scale: 0.92, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            >
              <div className="flex items-center justify-between mb-2">
                <button type="button" className="pb-press text-[15px]" style={{ color: 'var(--pb-accent)' }} onClick={() => setNoteFor(null)}>
                  <ChevronLeft className="w-4 h-4 inline -mt-0.5" /> Cancel
                </button>
                <p className="font-semibold">Note</p>
                <button
                  type="button"
                  className="pb-press text-[15px] font-semibold"
                  style={{ color: 'var(--pb-accent)' }}
                  onClick={() => {
                    editHighlight(noteFor.id, { note: noteFor.text.slice(0, 600) });
                    setNoteFor(null);
                  }}
                >
                  Done
                </button>
              </div>
              <textarea
                autoFocus
                value={noteFor.text}
                maxLength={600}
                onChange={(e) => setNoteFor({ ...noteFor, text: e.target.value })}
                className="w-full h-40 rounded-2xl p-3 text-[15px] outline-none resize-none"
                style={{ background: 'rgba(127,127,127,.14)', color: 'var(--pb-fg)' }}
                placeholder="Write a note…"
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ---------- R54 dictionary definition modal ---------- */}
      <AnimatePresence>
        {dictState?.open && (
          <motion.div
            key="dict"
            className="absolute inset-0 flex items-center justify-center p-4"
            style={{ background: 'rgba(0,0,0,0.28)' }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setDictState(null)}
          >
            <motion.div
              className={`${glass} pb-glass-strong rounded-[26px] w-full max-w-md p-4 space-y-3`}
              initial={{ scale: 0.92, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold text-[16px] truncate" dir="auto">
                  {dictState.entry?.word || dictState.word}
                </p>
                <button
                  type="button"
                  className="pb-press text-[14px] font-medium"
                  style={{ color: 'var(--pb-accent)' }}
                  onClick={() => setDictState(null)}
                >
                  Close
                </button>
              </div>

              {dictState.loading ? (
                <div className="py-6 flex items-center justify-center gap-2 text-[14px]" style={{ color: 'var(--pb-fg-2)' }}>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Looking up…</span>
                </div>
              ) : dictState.entry ? (
                <div className="space-y-2 text-[14.5px] leading-relaxed">
                  <p dir="auto">{dictState.entry.definition}</p>
                  {dictState.entry.translation && (
                    <p dir="auto" className="font-medium" style={{ color: 'var(--pb-accent)' }}>
                      {dictState.entry.translation}
                    </p>
                  )}
                  {dictState.entry.example && (
                    <p
                      dir="auto"
                      className="text-[13.5px] rounded-2xl px-3 py-2 italic"
                      style={{ background: 'rgba(127,127,127,.12)', color: 'var(--pb-fg-2)' }}
                    >
                      “{dictState.entry.example}”
                    </p>
                  )}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] truncate" style={{ color: 'var(--pb-fg-2)' }}>
                      {dictState.entry.source === 'offline'
                        ? 'Offline dictionary'
                        : dictState.entry.source === 'cache'
                          ? 'Saved on device'
                          : 'Looked up with Miko'}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        aria-label="Copy definition"
                        className="pb-press rounded-full px-3 py-1.5 text-[13px] font-medium flex items-center gap-1"
                        style={{ background: 'rgba(127,127,127,.16)', color: 'var(--pb-fg)' }}
                        onClick={() => {
                          const e = dictState.entry;
                          if (!e) return;
                          const text = [e.word || dictState.word, e.definition, e.translation].filter(Boolean).join(' — ');
                          void copyText(text).then(() => {
                            setDictCopied(true);
                            window.setTimeout(() => setDictCopied(false), 1600);
                          });
                        }}
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {dictCopied ? 'Copied' : 'Copy'}
                      </button>
                      <button
                        type="button"
                        disabled={dictState.saved}
                        className="pb-press rounded-full px-3.5 py-1.5 text-[13px] font-semibold disabled:opacity-60"
                        style={{
                          background: 'var(--pb-accent)',
                          color: '#fff',
                        }}
                        onClick={() => {
                          if (!dictState.entry || dictState.saved) return;
                          const entry = dictState.entry;
                          setDictState((prev) => (prev ? { ...prev, saved: true } : null));
                          void saveVocabWord({
                            bookHash: book.hash,
                            bookTitle: book.title,
                            word: entry.word || dictState.word,
                            language: book.lang || 'en',
                            definition: entry.definition,
                            translation: entry.translation,
                            example: entry.example,
                            sourceSentence: dictState.sourceSentence,
                          })
                            .then((saved) => {
                              if (saved) {
                                setVocabWords((prev) => [saved, ...prev]);
                              }
                            })
                            .catch(() => {
                              setDictState((prev) => (prev ? { ...prev, saved: false } : null));
                            });
                        }}
                      >
                        {dictState.saved ? 'Saved' : 'Save word'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ---------- desktop keyboard shortcuts overlay (?) ---------- */}
      <AnimatePresence>
        {showShortcuts && (
          <motion.div
            key="shortcuts"
            className="absolute inset-0 flex items-center justify-center p-4"
            style={{ background: 'rgba(0,0,0,0.28)', zIndex: 40 }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setShowShortcuts(false)}
          >
            <motion.div
              className={`${glass} pb-glass-strong rounded-[26px] w-full max-w-sm p-5 space-y-3`}
              initial={{ scale: 0.94, y: 12 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.96, y: 8 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <p className="font-bold text-[16px]">Keyboard shortcuts</p>
                <button
                  type="button"
                  aria-label="Close shortcuts"
                  className="pb-press w-8 h-8 rounded-full flex items-center justify-center"
                  style={{ background: 'rgba(127,127,127,.18)' }}
                  onClick={() => setShowShortcuts(false)}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-2 text-[13.5px]">
                {[
                  ['← / → / Space', 'Previous / next page'],
                  ['PageUp / PageDown', 'Turn page'],
                  ['↑ / ↓', 'Scroll line (Scrolling view)'],
                  ['t', 'Table of contents'],
                  ['s', 'Search book'],
                  ['f', 'Toggle fullscreen'],
                  ['?', 'Show or hide this list'],
                ].map(([k, desc]) => (
                  <div key={k} className="flex items-center justify-between gap-3">
                    <span style={{ color: 'var(--pb-fg-2)' }}>{desc}</span>
                    <kbd
                      className="px-2 py-0.5 rounded-lg text-[12px] font-mono"
                      style={{ background: 'rgba(127,127,127,.16)', color: 'var(--pb-fg)' }}
                    >
                      {k}
                    </kbd>
                  </div>
                ))}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function SelectionMenu({
  sel,
  current,
  onColor,
  onNote,
  onCopy,
  onDefine,
  onDelete,
}: {
  sel: SelState;
  current?: HighlightColor;
  onColor: (c: HighlightColor) => void;
  onNote: () => void;
  onCopy: () => void;
  onDefine?: () => void;
  onDelete?: () => void;
}) {
  const maxW = Math.max(240, window.innerWidth - 16);
  const W = Math.min(onDelete ? 412 : 372, maxW);
  const tight = W < (onDelete ? 404 : 364);
  const left = Math.max(8, Math.min(window.innerWidth - W - 8, sel.x - W / 2));
  const above = sel.y > 120;
  const top = above ? sel.y - 64 : Math.min(window.innerHeight - 80, sel.bottom + 14);
  return (
    <motion.div
      className={`pb-glass absolute rounded-full flex items-center ${tight ? 'gap-1 pl-2 pr-1' : 'gap-1.5 pl-3 pr-1.5'} h-[54px] justify-between`}
      style={{ left, top, width: W, zIndex: 20 }}
      initial={{ opacity: 0, scale: 0.85, y: above ? 6 : -6 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={{ type: 'spring', stiffness: 560, damping: 34 }}
      onPointerDown={(e) => e.preventDefault()}
    >
      {HIGHLIGHT_ORDER.map((c) => (
        <button
          key={c}
          type="button"
          aria-label={c === 'underline' ? 'Underline' : `Highlight ${c}`}
          className={`pb-dot pb-press ${current === c ? 'is-on' : ''}`}
          style={
            c === 'underline'
              ? { background: 'transparent', borderBottom: `3px solid ${HIGHLIGHT_HEX.underline}`, borderRadius: 4, width: 22, height: 22 }
              : { background: HIGHLIGHT_HEX[c] }
          }
          onClick={() => onColor(c)}
        >
          {c === 'underline' ? <span className="text-[14px] font-bold" style={{ color: 'var(--pb-fg)' }}>U</span> : null}
        </button>
      ))}
      <span className="w-px h-6 mx-0.5" style={{ background: 'rgba(127,127,127,.35)' }} />
      {onDefine && (
        <button type="button" aria-label="Define" title="Define" className="pb-press pb-icon-btn !w-10 !h-10" onClick={onDefine}>
          <BookOpen className="w-[18px] h-[18px]" />
        </button>
      )}
      <button type="button" aria-label="Add note" className="pb-press pb-icon-btn !w-10 !h-10" onClick={onNote}>
        <StickyNote className="w-[18px] h-[18px]" />
      </button>
      <button type="button" aria-label="Copy" className="pb-press pb-icon-btn !w-10 !h-10" onClick={onCopy}>
        <Copy className="w-[18px] h-[18px]" />
      </button>
      {onDelete && (
        <button type="button" aria-label="Delete highlight" className="pb-press pb-icon-btn !w-10 !h-10" onClick={onDelete}>
          <Trash2 className="w-[18px] h-[18px]" style={{ color: '#FF453A' }} />
        </button>
      )}
    </motion.div>
  );
}
