/**
 * Independent book delivery bot for Miko AI (`/book <book name or ISBN>`).
 *
 * Search workflow:
 *   1. Search the existing P2P Books Store library (`server/bookShop.ts`) by title, series/volume,
 *      author, or ISBN-10 / ISBN-13.
 *   2. If no matching book is found in P2P Books, fall back to the secondary book bot integration
 *      (`server/telegramBookBot.ts`: `BOOK_BOT_API_URL` backend and/or `TELEGRAM_BOT_TOKEN2` Bot API
 *      document index & authenticated file proxy). Never fakes successful retrieval.
 *
 * Completely independent from the sticker bot (`server/stickerPacks.ts`) and from the AI chat model.
 */
import { listPublicBooksForBot, type PublicShopBook } from './bookShop.ts';
import {
  extractIsbn,
  searchSecondaryBookBot,
  type SecondaryBookMatch,
} from './telegramBookBot.ts';

export type BookBotEmotion = 'happy' | 'sad' | 'excited' | 'curious';

const BOOK_CMD_RE = /^\/(book|books)(?:@\w+)?(?:\s|$)/i;
const BOOK_CMD_PREFIX_RE = /^\/(book|books)(?:@\w+)?\s*/i;
const SAFE_BOOK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_QUERY_LEN = 120;
const MAX_RESULTS = 5;

export function isBookCommand(text: string): boolean {
  return BOOK_CMD_RE.test((text || '').trim());
}

function cleanQuery(raw: string): string {
  return raw
    .replace(BOOK_CMD_PREFIX_RE, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_QUERY_LEN);
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\bvol(?:ume)?\.?\s*(\d+)\b/g, 'vol $1')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compact(value: string): string {
  return normalize(value).replace(/ /g, '');
}

function sanitizeLabel(text: string): string {
  return text.replace(/[\[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function displayTitle(b: PublicShopBook): string {
  const title = b.title.trim();
  const sub = b.subtitle?.trim();
  if (sub && !title.toLowerCase().includes(sub.toLowerCase())) {
    return `${title}: ${sub}`;
  }
  return title;
}

function readingLink(b: PublicShopBook, label = 'Read in P2P Books'): string {
  if (!SAFE_BOOK_ID_RE.test(b.id)) return '[Open P2P Books](/books)';
  return `[${sanitizeLabel(label)}](/books?store=${encodeURIComponent(b.id)})`;
}

function formatBookDetails(b: PublicShopBook): string {
  const metaParts: string[] = [];
  if (b.author?.trim()) metaParts.push(`by ${b.author.trim()}`);
  if (b.series?.trim()) {
    metaParts.push(
      b.seriesNo !== null && Number.isFinite(b.seriesNo)
        ? `${b.series.trim()} #${b.seriesNo}`
        : b.series.trim()
    );
  }
  const fileParts: string[] = [];
  if (b.format) fileParts.push(b.format.toUpperCase());
  const size = formatSize(b.sizeBytes);
  if (size) fileParts.push(size);
  if (b.language?.trim()) fileParts.push(b.language.trim().toUpperCase());

  const lines = [`Found ${sanitizeLabel(displayTitle(b))}`];
  if (metaParts.length > 0) lines.push(metaParts.join(' · '));
  if (fileParts.length > 0) lines.push(`Format: ${fileParts.join(' · ')}`);
  lines.push(`Open & read: ${readingLink(b, `Read ${displayTitle(b)}`)}`);
  return lines.join('\n');
}

function formatBookListItem(b: PublicShopBook): string {
  const label = displayTitle(b);
  const meta: string[] = [];
  if (b.author?.trim()) meta.push(b.author.trim());
  if (b.format) meta.push(b.format.toUpperCase());
  const size = formatSize(b.sizeBytes);
  if (size) meta.push(size);
  const suffix = meta.length > 0 ? ` — ${meta.join(' · ')}` : '';
  return `• ${readingLink(b, label)}${suffix}`;
}

function formatSecondaryMatchDetails(m: SecondaryBookMatch): string {
  const lines = [`Found ${sanitizeLabel(m.title)}`];
  const meta: string[] = [];
  if (m.author) meta.push(`by ${m.author}`);
  if (m.isbn) meta.push(`ISBN ${m.isbn}`);
  if (meta.length > 0) lines.push(meta.join(' · '));

  const fileParts: string[] = [];
  if (m.format) fileParts.push(m.format.toUpperCase());
  const size = formatSize(m.sizeBytes);
  if (size) fileParts.push(size);
  if (fileParts.length > 0) lines.push(`Format: ${fileParts.join(' · ')}`);

  const actionLabel = m.deliveryKind === 'file_proxy' ? `Download ${m.title}` : `Open ${m.title}`;
  lines.push(`${m.deliveryKind === 'file_proxy' ? 'Direct file' : 'Link'}: [${sanitizeLabel(actionLabel)}](${m.deliveryUrl})`);
  return lines.join('\n');
}

function formatSecondaryMatchListItem(m: SecondaryBookMatch): string {
  const meta: string[] = [];
  if (m.author) meta.push(m.author);
  if (m.format) meta.push(m.format.toUpperCase());
  const size = formatSize(m.sizeBytes);
  if (size) meta.push(size);
  const suffix = meta.length > 0 ? ` — ${meta.join(' · ')}` : '';
  return `• [${sanitizeLabel(m.title)}](${m.deliveryUrl})${suffix}`;
}

interface ScoredBook {
  book: PublicShopBook;
  score: number;
  exact: boolean;
}

function scoreBook(
  book: PublicShopBook,
  qNorm: string,
  qCompact: string,
  qTokens: string[],
  isbnQuery: string | null
): ScoredBook {
  if (isbnQuery) {
    const rawBlob = `${book.title} ${book.subtitle} ${book.description} ${book.publisher} ${book.fileName}`;
    const digitsBlob = rawBlob.replace(/[\s-]/g, '').toUpperCase();
    if (digitsBlob.includes(isbnQuery)) {
      return { book, score: 1000, exact: true };
    }
  }

  const titleNorm = normalize(book.title);
  const fullTitleNorm = normalize(displayTitle(book));
  const seriesNorm = book.series
    ? normalize(
        book.seriesNo !== null && Number.isFinite(book.seriesNo)
          ? `${book.series} vol ${book.seriesNo}`
          : book.series
      )
    : '';
  const seriesShortNorm = book.series
    ? normalize(
        book.seriesNo !== null && Number.isFinite(book.seriesNo)
          ? `${book.series} ${book.seriesNo}`
          : book.series
      )
    : '';
  const authorNorm = normalize(book.author || '');
  const haystack = normalize(
    [
      book.title,
      book.subtitle,
      book.author,
      book.series,
      book.seriesNo !== null && Number.isFinite(book.seriesNo) ? `vol ${book.seriesNo} ${book.seriesNo}` : '',
    ].join(' ')
  );
  const haystackTokens = new Set(haystack.split(' ').filter(Boolean));
  const titleCompact = compact(book.title);
  const fullTitleCompact = compact(displayTitle(book));

  if (
    qNorm === titleNorm ||
    qNorm === fullTitleNorm ||
    (seriesNorm && qNorm === seriesNorm) ||
    (seriesShortNorm && qNorm === seriesShortNorm) ||
    (qCompact.length >= 3 && (qCompact === titleCompact || qCompact === fullTitleCompact))
  ) {
    return { book, score: 1000, exact: true };
  }

  let score = 0;
  if (titleNorm.startsWith(qNorm) || fullTitleNorm.startsWith(qNorm)) {
    score = 800;
  } else if (titleNorm.includes(qNorm) || fullTitleNorm.includes(qNorm)) {
    score = 650;
  } else if (qCompact.length >= 3 && (titleCompact.includes(qCompact) || fullTitleCompact.includes(qCompact))) {
    score = 600;
  } else if (seriesNorm && (seriesNorm.includes(qNorm) || normalize(book.series).includes(qNorm))) {
    score = 520;
  } else if (authorNorm && authorNorm.includes(qNorm)) {
    score = 450;
  }

  const tokenHits = qTokens.filter((t) => haystackTokens.has(t) || haystack.includes(t)).length;
  if (qTokens.length > 0) {
    if (tokenHits === qTokens.length) {
      score = Math.max(score, 580);
    } else if (score === 0 && qTokens.length >= 2 && tokenHits / qTokens.length >= 0.6) {
      score = Math.round((tokenHits / qTokens.length) * 320);
    }
  }

  if (score === 0) return { book, score: 0, exact: false };
  const lenPenalty = Math.min(80, Math.abs(titleNorm.length - qNorm.length));
  return { book, score: score - lenPenalty, exact: false };
}

function compareByReadingOrder(a: PublicShopBook, b: PublicShopBook): number {
  const sa = normalize(a.series || '');
  const sb = normalize(b.series || '');
  if (sa && sa === sb) {
    const na = a.seriesNo ?? Number.MAX_SAFE_INTEGER;
    const nb = b.seriesNo ?? Number.MAX_SAFE_INTEGER;
    if (na !== nb) return na - nb;
  }
  return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
}

/** Handles `/book <book name or ISBN>` independently and never throws or fakes results. */
export async function handleBookCommand(
  text: string
): Promise<{ reply: string; emotion: BookBotEmotion }> {
  const query = cleanQuery(text || '');

  // Load P2P Books catalog first (primary source).
  let catalog: PublicShopBook[] = [];
  let storeAvailable = true;
  try {
    catalog = await listPublicBooksForBot();
  } catch (err) {
    storeAvailable = false;
    console.warn('[bookBot] failed to read P2P Books catalog:', err instanceof Error ? err.message : err);
  }

  if (!query) {
    if (catalog.length === 0) {
      return {
        reply:
          'Send me a book title or ISBN and I will look it up for you:\n' +
          '• /book <book name or ISBN>\n\n' +
          (storeAvailable
            ? 'No books are published in the P2P Books library yet.'
            : 'The P2P Books library cannot be reached right now.'),
        emotion: 'curious',
      };
    }
    const sample = catalog
      .slice()
      .sort((a, b) => Number(b.featured) - Number(a.featured) || b.addedAt - a.addedAt)
      .slice(0, MAX_RESULTS);
    return {
      reply:
        'Send me a book title or ISBN to get it:\n' +
        '• /book <book name or ISBN>\n\n' +
        'Available in P2P Books:\n' +
        sample.map(formatBookListItem).join('\n') +
        '\n\nBrowse everything in [Open P2P Books](/books).',
      emotion: 'happy',
    };
  }

  const qNorm = normalize(query);
  const qCompact = compact(query);
  const qTokens = qNorm.split(' ').filter(Boolean);
  const isbnQuery = extractIsbn(query);

  if (!qNorm && !isbnQuery) {
    return {
      reply: 'Please type a book name or ISBN after /book, for example: /book Re:Zero Volume 1',
      emotion: 'curious',
    };
  }

  // Step 1: Search the existing P2P Books Store library first.
  const ranked = catalog
    .map((book) => scoreBook(book, qNorm, qCompact, qTokens, isbnQuery))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || compareByReadingOrder(a.book, b.book));

  if (ranked.length > 0) {
    const top = ranked[0];
    if (top.exact || ranked.length === 1) {
      const others = ranked.slice(1, MAX_RESULTS).map((r) => r.book);
      if (others.length === 0) {
        return {
          reply: `${formatBookDetails(top.book)}\n\nTap the link to open it in P2P Books and download it for offline reading.`,
          emotion: 'excited',
        };
      }
      return {
        reply: `${formatBookDetails(top.book)}\n\nMore matching books:\n${others.map(formatBookListItem).join('\n')}`,
        emotion: 'excited',
      };
    }

    const strongMatches = ranked
      .filter((r) => r.score >= 450)
      .slice(0, MAX_RESULTS)
      .map((r) => r.book)
      .sort(compareByReadingOrder);

    if (strongMatches.length > 0) {
      const moreCount = ranked.length - strongMatches.length;
      return {
        reply:
          `I found ${ranked.length} matching books in P2P Books for “${query}”:\n\n` +
          strongMatches.map(formatBookListItem).join('\n') +
          (moreCount > 0 ? `\n\n…and ${moreCount} more in [Open P2P Books](/books).` : '') +
          '\n\nTip: include the full title, volume number, or ISBN for a single exact book.',
        emotion: 'happy',
      };
    }

    const close = ranked.slice(0, MAX_RESULTS).map((r) => r.book);
    return {
      reply:
        `I couldn't find an exact match for “${query}”, but here are the closest books in P2P Books:\n\n` +
        close.map(formatBookListItem).join('\n'),
      emotion: 'curious',
    };
  }

  // Step 2: Not found in P2P Books -> search secondary book bot integration (BOOK_BOT_API_URL / TELEGRAM_BOT_TOKEN2).
  const secondary = await searchSecondaryBookBot(query, isbnQuery);

  if (secondary.status === 'found' && secondary.matches.length > 0) {
    const first = secondary.matches[0];
    if (first.exact || secondary.matches.length === 1) {
      const others = secondary.matches.slice(1, MAX_RESULTS);
      return {
        reply:
          `${formatSecondaryMatchDetails(first)}` +
          (others.length > 0
            ? `\n\nMore results:\n${others.map(formatSecondaryMatchListItem).join('\n')}`
            : ''),
        emotion: 'excited',
      };
    }
    return {
      reply:
        `I didn't find “${query}” in P2P Books, but found these via the secondary book library:\n\n` +
        secondary.matches.map(formatSecondaryMatchListItem).join('\n'),
      emotion: 'happy',
    };
  }

  if (secondary.status === 'webhook_conflict') {
    const botLabel = secondary.botUsername ? `@${secondary.botUsername}` : 'your secondary Telegram bot';
    return {
      reply:
        `“${query}” is not in the P2P Books library yet.\n\n` +
        `I connected to ${botLabel}, but Telegram blocks bot-to-bot messaging and that bot currently uses an external webhook, so I can't pull its updates directly.\n` +
        'To enable live fallback search, set BOOK_BOT_API_URL to that bot’s search backend endpoint (or upload the book to P2P Books).',
      emotion: 'curious',
    };
  }

  if (secondary.status === 'auth_error') {
    return {
      reply:
        `“${query}” was not found in P2P Books, and Telegram rejected TELEGRAM_BOT_TOKEN2.\n` +
        'Please double-check the secondary bot token in server secrets.',
      emotion: 'sad',
    };
  }

  if (secondary.status === 'error') {
    return {
      reply:
        `“${query}” was not found in P2P Books, and the secondary book service could not be reached right now.\n` +
        'Please try again shortly or browse [Open P2P Books](/books).',
      emotion: 'sad',
    };
  }

  if (secondary.status === 'not_configured') {
    return {
      reply:
        `Sorry, I couldn't find “${query}” in the P2P Books library.\n` +
        'No secondary book source (TELEGRAM_BOT_TOKEN2 / BOOK_BOT_API_URL) is configured yet. ' +
        'You can browse available books in [Open P2P Books](/books).',
      emotion: 'sad',
    };
  }

  return {
    reply:
      `Sorry, I couldn't find “${query}” in P2P Books or in the secondary book library.\n` +
      'Check the title or ISBN spelling and try again, or browse [Open P2P Books](/books).',
    emotion: 'sad',
  };
}
