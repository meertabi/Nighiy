# Round 21: floating top bars all over the app + reply by swipe keeps the message box above the keyboard

Apply this on top of Round 20 (commit `4dc3964`). Only TWO files change: `src/index.css` (one block appended at the very end) and `src/components/ChatWorkspace.tsx` (3 small edits).

**Rules for applying:**
- Apply EVERYTHING exactly as written: make the exact edits below, in order.
- Do not rewrite, reorder, "simplify" or refactor anything. Do not touch any other file.
- In `src/index.css` ONLY append the new block at the very end of the file. Do NOT edit or delete the existing `.ios-glass-bar`, `html.lg-on .ios-glass-bar`, `html.perf-lite .ios-glass-bar` or any other existing rule; the new block overrides them on purpose.
- Do NOT change any header markup, buttons, icons, handlers, text or the bottom tab dock.
- Do NOT commit `.data/`. No new npm packages. No database or `schema.ts` changes.

## 1. Floating top bars everywhere in the app

Round 20 removed the rectangle behind the top and bottom rows inside an open chat. Now the same is done for **every top bar in the app**. All of them use the shared `ios-glass-bar` class:
- the Chats tab header (the ••• button, Calculator, P2P Books and green + buttons),
- the Calls tab header (••• / Clear),
- the Translate and You tabs,
- Search users, Profile, Edit profile, Privacy, Account / Storage & Keys,
- the Contact info sheet and the desktop Translate studio header.

**What changes (`src/index.css`, new block at the end):**
- `.ios-glass-bar` gets `background: transparent`, no `backdrop-filter`, no `box-shadow` and a transparent border, all `!important`. This also beats the existing `html.lg-on …` and `html.perf-lite …` variants.
- The round buttons inside keep their own glass background (`ios-glass-btn`), and the green + button stays green, so they float.
- **Content scrolling under a bar:** on pages like Account / Settings the page content scrolls UNDER the sticky bar. Without anything there, the scrolled text would run through the title. So a soft fade is added (`.ios-glass-bar::before`):
  - It is a gradient in the page's own background colour (`--p2p-bar-fade`: `#F2F2F7` light / `#000` dark, and `#FFF` light for the white sidebar tabs through the new `p2p-bar-fade-white` class).
  - It sits behind the bar's buttons (`z-index: -1` inside the bar, `isolation: isolate`) and fades to transparent with no edge.
  - It has the same colour as the page, so at rest it is invisible: no rectangle and no line. When content scrolls under it, the content softly fades out under the title, like iOS 26's scroll edge effect.

**`ChatWorkspace.tsx`:** the sidebar `<aside>` adds the class `p2p-bar-fade-white` when its background is white (Chats, Calls and Translate tabs), so the fade colour matches. The You tab keeps the default `#F2F2F7`.

**Not changed:**
- The open-chat header and composer (Round 20) and the bottom tab dock, which is already a floating pill.
- The P2P Books app, the admin dashboard, and the public website navbar (landing / about / calculator pages).

## 2. Reply by swipe (or double-click) → the message box stays above the keyboard

**Problem:** when you swipe a message to reply, the keyboard opens, but the message box stays behind the keyboard.

**Cause:**
- `handleReplyToMessage` focuses the message box from code with `focus({ preventScroll: true })`, so the keyboard can open inside the swipe gesture.
- On Android (Chrome and the app's WebView) the keyboard only shrinks the *visual* viewport. The page keeps its full `100dvh` height, so the composer at the bottom ends up under the keyboard.
- When you TAP the message box, the browser itself scrolls the focused box into view. For a focus started from code with `preventScroll` it does not.

**Fix (`ChatWorkspace.tsx`):**
- New `keepComposerAboveKeyboard()`, called at the end of `handleReplyToMessage`. For about 1.8 seconds it listens to `visualViewport` `resize`, and also checks at 150 / 400 / 750 / 1200 ms.
- If the composer bar's bottom is below the visible area (`visualViewport.offsetTop + visualViewport.height`), it calls `scrollIntoView({ block: 'end' })` on the composer bar. That is the same thing the browser does after a tap, so the composer (with the "Replying to message" banner) comes up right above the keyboard.
- It does nothing when the composer is already visible (for example when the window resizes for the keyboard). It stops by itself after 1.8 s or when the message box loses focus.
- The existing focus code (`preventScroll`, cursor at the end) is unchanged, so the keyboard still opens immediately inside the swipe gesture.


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `src/index.css`

**Edit 1** — in `src/index.css` replace this block:

```css
@media (prefers-reduced-motion: reduce) {
  .p2p-msg-flash { animation-duration: 1.2s; }
}
```

with:

```css
@media (prefers-reduced-motion: reduce) {
  .p2p-msg-flash { animation-duration: 1.2s; }
}

/* ==================================================================== */
/* Round 21: floating top bars all over the app.                         */
/* Every top bar (`ios-glass-bar`: chat list / calls / translate / you,   */
/* settings pages, search, profile, contact info) loses its rectangular   */
/* box: no fill, no blur, no border line, no shadow. The buttons inside   */
/* keep their own round glass (`ios-glass-btn`), so they float.           */
/* On pages where the content scrolls UNDER the bar, a soft fade in the   */
/* page's own background colour (no edge, invisible at rest) keeps the    */
/* title readable, like iOS 26's scroll edge effect.                      */
/* ==================================================================== */
:root { --p2p-bar-fade: #F2F2F7; }
.dark { --p2p-bar-fade: #000000; }
/* sidebar tabs with a white background (Chats, Calls, Translate) */
.p2p-bar-fade-white { --p2p-bar-fade: #FFFFFF; }
.dark .p2p-bar-fade-white { --p2p-bar-fade: #000000; }

.ios-glass-bar {
  background: transparent !important;
  -webkit-backdrop-filter: none !important;
  backdrop-filter: none !important;
  box-shadow: none !important;
  border-color: transparent !important;
  isolation: isolate;
}
.ios-glass-bar::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  bottom: -14px;
  z-index: -1;
  pointer-events: none;
  background: linear-gradient(
    to bottom,
    var(--p2p-bar-fade) 0%,
    var(--p2p-bar-fade) 58%,
    transparent 100%
  );
}
```


### File: `src/components/ChatWorkspace.tsx`

**Edit 2** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
  };

  // ======================= Reply / jump-to-quote / forward (Round 11) =======================
  const handleReplyToMessage = useCallback((m: EncryptedMessage) => {
    setEditingMsg(null);
    setReplyTo(m);
```

with:

```tsx
  };

  // ======================= Reply / jump-to-quote / forward (Round 11) =======================
  // A reply started by swipe / double-click focuses the message box from code. Mobile browsers only
  // bring a focused box above the keyboard by themselves after a TAP on it, so once the keyboard is
  // up, scroll the composer into the visible area (same result as tapping the message box).
  const keepComposerAboveKeyboard = useCallback(() => {
    const vv = window.visualViewport;
    const input = composerInputRef.current;
    if (!vv || !input) return;
    const bar = (input.closest('[data-buddy-composer-bar="true"]') as HTMLElement | null) || input;
    let stopped = false;
    const timers: number[] = [];
    const stop = () => {
      stopped = true;
      vv.removeEventListener('resize', reveal);
      timers.forEach((t) => window.clearTimeout(t));
    };
    function reveal() {
      if (stopped) return;
      if (document.activeElement !== input) {
        stop();
        return;
      }
      const r = bar.getBoundingClientRect();
      const visibleBottom = vv!.offsetTop + vv!.height;
      if (r.bottom > visibleBottom + 2) {
        try {
          bar.scrollIntoView({ block: 'end', inline: 'nearest' });
        } catch {
          bar.scrollIntoView(false);
        }
      }
    }
    vv.addEventListener('resize', reveal);
    [150, 400, 750, 1200].forEach((ms) => timers.push(window.setTimeout(reveal, ms)));
    timers.push(window.setTimeout(stop, 1800));
  }, []);

  const handleReplyToMessage = useCallback((m: EncryptedMessage) => {
    setEditingMsg(null);
    setReplyTo(m);
```

**Edit 3** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
      } catch {
        // Ignore inputs that don't support selection ranges
      }
    }
  }, []);

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
```

with:

```tsx
      } catch {
        // Ignore inputs that don't support selection ranges
      }
      keepComposerAboveKeyboard();
    }
  }, [keepComposerAboveKeyboard]);

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
```

**Edit 4** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
        className={`${
          activeConversationId ? 'hidden md:flex' : 'flex'
        } relative w-full md:w-[376px] lg:w-[410px] shrink-0 flex-col border-r border-black/[0.08] dark:border-white/[0.09] ${
          sidebarTab === 'you' ? 'bg-[#F2F2F7] dark:bg-black' : 'bg-white dark:bg-black'
        } overscroll-x-none`}
      >
        {/* Compact Frosted Liquid Glass Navigation Header */}
```

with:

```tsx
        className={`${
          activeConversationId ? 'hidden md:flex' : 'flex'
        } relative w-full md:w-[376px] lg:w-[410px] shrink-0 flex-col border-r border-black/[0.08] dark:border-white/[0.09] ${
          sidebarTab === 'you' ? 'bg-[#F2F2F7] dark:bg-black' : 'bg-white dark:bg-black p2p-bar-fade-white'
        } overscroll-x-none`}
      >
        {/* Compact Frosted Liquid Glass Navigation Header */}
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes and `npm run build` succeeds.
- `git diff --stat` shows only `src/index.css` and `src/components/ChatWorkspace.tsx` changed (besides `.data/`, which must not be committed).
- After publishing (light AND dark mode):
  1. **Chats tab:** no dark/white rectangle and no line behind the ••• / Calculator / Books / + buttons; the buttons still have their round glass and all work.
  2. **Calls tab:** the same for ••• and Clear. **You tab, Search, Settings → Privacy, Account / Storage & Keys, Edit profile, Contact info:** no rectangle behind the top row.
  3. On Account / Storage & Keys, scroll down: the content fades softly under the title (no hard edge, the title stays readable).
  4. **Phone:** open a chat, swipe a message to reply. The keyboard opens AND the message box with the "Replying to message" banner is right above the keyboard. Type and send: the reply is sent.
  5. Tapping the message box normally still works as before. Double-click reply on PC / .exe still works.
  6. The open-chat header and composer (Round 20), the bottom tab dock, P2P Books and the buddy look and work as before.
