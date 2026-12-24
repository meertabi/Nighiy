/**
 * Sanitizes book chapter HTML / XHTML / SVG before it is placed into a same-origin blob iframe.
 *
 * The reader iframe requires `allow-same-origin allow-scripts` for selection, highlights, and
 * fonts, so active content inside book markup must be neutralized before loading:
 *  - <script> elements (HTML and SVG) are emptied and marked inert
 *  - <iframe>, <frame>, <frameset>, <object>, <embed>, <applet>, <base>, <link rel="import">,
 *    and <meta http-equiv> elements are replaced with inert <span> placeholders
 *  - every on* attribute is removed
 *  - javascript:, vbscript:, and data:text/html URLs are rewritten to '#'
 *  - form controls are disabled
 *
 * Elements are neutralized in place rather than deleted so EPUB CFI positions remain stable.
 * Styles, images (including data:image/*), ruby annotations, inline SVG, and MathML are preserved.
 */

const BLOCKED_TAGS = new Set([
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
]);

const URL_ATTR_RE = /(^|:)(href|src|action|formaction|xlink:href|data|poster)$/i;

function isUnsafeUrl(raw: string): boolean {
  // Strip ASCII whitespace and control characters before scheme check (browser URL parsers do too).
  const normalized = raw.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  return (
    normalized.startsWith('javascript:') ||
    normalized.startsWith('vbscript:') ||
    normalized.startsWith('data:text/html')
  );
}

export function sanitizeBookHtml(text: string, type: string): string {
  const mime = (type.split(';')[0]?.trim() || 'text/html') as DOMParserSupportedType;
  let doc = new DOMParser().parseFromString(text, mime);
  if (doc.querySelector('parsererror')) {
    doc = new DOMParser().parseFromString(text, 'text/html');
  }

  const all = Array.from(doc.querySelectorAll('*'));
  for (const el of all) {
    const tag = el.localName?.toLowerCase() || el.tagName.toLowerCase();

    if (tag === 'script') {
      el.setAttribute('type', 'application/x-p2p-blocked');
      el.removeAttribute('src');
      el.textContent = '';
      continue;
    }

    const isBlockedMeta = tag === 'meta' && el.hasAttribute('http-equiv');
    const isBlockedLink =
      tag === 'link' && /\bimport\b/i.test(el.getAttribute('rel') || '');

    if (BLOCKED_TAGS.has(tag) || isBlockedMeta || isBlockedLink) {
      const span = doc.createElementNS(el.namespaceURI || 'http://www.w3.org/1999/xhtml', 'span');
      el.replaceWith(span);
      continue;
    }

    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
      } else if (URL_ATTR_RE.test(name) && isUnsafeUrl(attr.value)) {
        el.setAttribute(attr.name, '#');
      } else if (name === 'srcdoc') {
        el.removeAttribute(attr.name);
      }
    }

    if (tag === 'form' || tag === 'input' || tag === 'button' || tag === 'textarea' || tag === 'select') {
      el.setAttribute('disabled', '');
    }
  }

  if (doc.documentElement && mime === 'text/html' && doc.doctype) {
    return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
  }
  return new XMLSerializer().serializeToString(doc);
}
