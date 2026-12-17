/**
 * Round 39: built-in animated sticker packs (Telegram style).
 *
 * Artwork: Google Noto Animated Emoji (https://googlefonts.github.io/noto-emoji-animation/),
 * licensed CC BY 4.0. The Lottie files are used unmodified and the attribution is shown in the
 * sticker panel. This file has NO browser / DOM dependencies so the server can import it too
 * (the server only proxies these exact ids, nothing else).
 *
 * A sticker message never uploads a file: only the sticker id travels, end-to-end encrypted inside
 * the normal message text, so the server stores nothing extra and there is no storage cost.
 */

export interface StickerPack {
  id: string;
  title: string;
  /** Noto codepoint ids, e.g. "1f602" or "2764_fe0f". */
  items: string[];
}

export const NOTO_STICKER_PACKS: StickerPack[] = [
  {
    id: 'smileys',
    title: 'Smileys',
    items: (
      '1f600 1f602 1f923 1f62d 1f60d 1f970 1f618 1f929 1f973 1fae0 1f643 1f609 1f60e 1f914 1f92b 1f92d ' +
      '1f971 1f917 1f631 1f644 1f621 1f92c 1f622 1f97a 1f633 1f92f 1f634 1f924 1f60b 1f61c 1f92a 1f979'
    ).split(' '),
  },
  {
    id: 'love',
    title: 'Love & hands',
    items: (
      '2764_fe0f 1f9e1 1f49b 1f49a 1f499 1f49c 1f494 2764_fe0f_200d_1f525 1f496 1f48b 1f44d 1f44e 1f44f ' +
      '1f64c 1f64f 1f44b 1f4aa 270c_fe0f 1f91e 1faf6'
    ).split(' '),
  },
  {
    id: 'fun',
    title: 'Party & fun',
    items: (
      '1f525 1f389 1f38a 1f381 1f382 2728 1f4af 1f680 1f308 2b50 1f4a5 1f4a9 1f47b 1f921 1f916 1f480 ' +
      '1f648 1f43c 1f98a 1f984'
    ).split(' '),
  },
];

const ALL_IDS = new Set<string>(NOTO_STICKER_PACKS.flatMap((p) => p.items));

/** True only for the ids shipped in the packs above (strict allow-list; used by the server proxy too). */
export function isKnownNotoSticker(cp: string | null | undefined): cp is string {
  return typeof cp === 'string' && ALL_IDS.has(cp);
}

/** "2764_fe0f" -> "❤️" (the plain emoji, used as fallback text for old app versions). */
export function notoCpToChar(cp: string): string {
  try {
    return String.fromCodePoint(...cp.split('_').map((h) => parseInt(h, 16)));
  } catch {
    return '';
  }
}

export const NOTO_ATTRIBUTION = 'Animated stickers: Google Noto Emoji · CC BY 4.0';

export function notoLottieCdnUrl(cp: string): string {
  return `https://fonts.gstatic.com/s/e/notoemoji/latest/${cp}/lottie.json`;
}
