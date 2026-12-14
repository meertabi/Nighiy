# Round 20: floating chat header and composer (remove ONLY the two rectangular bar backgrounds)

Apply this on top of Round 19 (commit `7095e2d`). Only ONE file changes: `src/components/ChatWorkspace.tsx`.

**Rules for applying:**
- Apply EVERYTHING exactly as written: make the exact edits below, in order.
- Each edit only changes `className` strings (and, for the blocked notice, wraps the existing content in one extra `<div>`). Do NOT change any logic, handlers, state, props, refs, `data-*` attributes, text or icons.
- Do not rewrite, reorder, "simplify" or refactor anything. Do not touch any other file, component or CSS.
- Do NOT edit `src/index.css`, and do NOT change the shared `ios-glass-bar`, `ios-glass-pill` or `ios-glass-btn` classes. Other pages (settings, profile, search, chat list) use `ios-glass-bar` and must stay exactly as they are.
- Do NOT commit `.data/`. No new npm packages. No database or `schema.ts` changes.

## What this changes

In an open chat, there is a full-width rectangular bar behind the top row (back button, profile pill, call / search / menu buttons) and another one behind the bottom row (+ button, message box, emoji button, send button). This round removes **only those two outer rectangles** (their fill, blur and border line). Everything inside them stays exactly as it is and now floats directly over the chat wallpaper.

| Element | After this round |
|---|---|
| Top bar's outer rectangle (background, blur, bottom border line) | **Removed** (transparent) |
| Bottom composer bar's outer rectangle (background, top border line) | **Removed** (transparent) |
| Back button, profile pill (photo, name, badge, Online), call / search / ... buttons | Unchanged: they keep their own round glass backgrounds |
| + button, message box (with its rounded dark/white background), emoji button, green send button | Unchanged |
| Reply / edit / file / upload banners and the emoji picker above the message box | Unchanged: they already have their own backgrounds |
| Chat wallpaper, message bubbles, encryption notice, chat list and all other pages | Unchanged |
| Sizes, padding, safe-area spacing, positions | Unchanged (the bars keep the same height, so the messages area and the buddy's seat on the message box do not move) |

**The four changes (all in `src/components/ChatWorkspace.tsx`; the exact edits below make them):**
1. **Chat header** (the `<header>` right after the `{/* iOS 26 Liquid Glass Chat Header */}` comment): `ios-glass-bar` and `border-b border-black/[0.06] dark:border-white/[0.08]` are replaced by `bg-transparent`. All other classes stay.
2. **In-chat message search bar** (opens from the search button, right under the header): it was a full-width white/dark strip with a border line. With the header gone it would look like a leftover rectangle, so it becomes a floating rounded glass pill (`mx-2.5 sm:mx-4 mb-2 rounded-full ios-glass-pill`). The search input, arrows, counter and close button are unchanged.
3. **"Messaging is disabled because a block is active" notice** (only shown when a chat is blocked; it sits where the composer is): the full-width bar becomes a transparent area that holds one floating rounded glass card (`rounded-2xl ios-glass-pill`) with the same text and the same Unblock button.
4. **Composer bar** (the `<div data-buddy-composer-bar="true">`): `bg-[#F0F2F5] dark:bg-[#202C33] border-t border-slate-200 dark:border-slate-800` is replaced by `bg-transparent`. The `data-buddy-composer-bar` attribute, `relative`, padding and safe-area padding stay exactly the same. The buddy (P2P Buddy) still finds the composer through this attribute and the `.ios-glass-pill` message box.

Works the same in light and dark mode, with every chat theme, on the website, the installed web app, the Android app and the Windows app. The apps load the website, so **no new APK or .exe is needed**.


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `src/components/ChatWorkspace.tsx`

**Edit 1** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
          )
        ) : (
          <>
            {/* iOS 26 Liquid Glass Chat Header */}
            <header className="ios-glass-bar px-2.5 sm:px-4 pb-2.5 pt-[max(0.6rem,env(safe-area-inset-top))] border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2 shrink-0 z-20">
              <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                <button
                  type="button"
```

with:

```tsx
          )
        ) : (
          <>
            {/* Floating Chat Header: no outer bar background; the back button, profile pill and
                round buttons keep their own glass and float over the chat wallpaper */}
            <header className="bg-transparent px-2.5 sm:px-4 pb-2.5 pt-[max(0.6rem,env(safe-area-inset-top))] flex items-center justify-between gap-2 shrink-0 z-20">
              <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                <button
                  type="button"
```

**Edit 2** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx

            {/* In-chat message search bar with jump & highlight */}
            {msgSearchOpen && (
              <div className="px-4 py-2 bg-white dark:bg-[#111B21] border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  type="text"
```

with:

```tsx

            {/* In-chat message search bar with jump & highlight */}
            {msgSearchOpen && (
              <div className="mx-2.5 sm:mx-4 mb-2 px-4 py-2 rounded-full ios-glass-pill flex items-center gap-2">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  type="text"
```

**Edit 3** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx

            {/* Composer Area */}
            {activeConversation.isBlocked ? (
              <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))] bg-white dark:bg-[#202C33] border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                  <ShieldAlert className="w-4 h-4 text-red-500 shrink-0" />
                  Messaging is disabled because a block is active between these accounts.
                </div>
                <button
                  type="button"
                  onClick={handleUnblockPeer}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#00A884] text-white hover:bg-[#008f70] shrink-0"
                >
                  Unblock
                </button>
              </div>
            ) : (
              <div
                data-buddy-composer-bar="true"
                className="relative bg-[#F0F2F5] dark:bg-[#202C33] border-t border-slate-200 dark:border-slate-800 p-2.5 sm:p-3 pb-[max(0.625rem,env(safe-area-inset-bottom))] shrink-0"
              >
                {/* Emoji Picker Popover */}
                {emojiOpen && (
```

with:

```tsx

            {/* Composer Area */}
            {activeConversation.isBlocked ? (
              <div className="bg-transparent px-2.5 sm:px-3 pt-1 pb-[max(0.625rem,env(safe-area-inset-bottom))] shrink-0">
                <div className="px-4 py-3 rounded-2xl ios-glass-pill flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                    <ShieldAlert className="w-4 h-4 text-red-500 shrink-0" />
                    Messaging is disabled because a block is active between these accounts.
                  </div>
                  <button
                    type="button"
                    onClick={handleUnblockPeer}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#00A884] text-white hover:bg-[#008f70] shrink-0"
                  >
                    Unblock
                  </button>
                </div>
              </div>
            ) : (
              <div
                data-buddy-composer-bar="true"
                className="relative bg-transparent p-2.5 sm:p-3 pb-[max(0.625rem,env(safe-area-inset-bottom))] shrink-0"
              >
                {/* Emoji Picker Popover */}
                {emojiOpen && (
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes and `npm run build` succeeds.
- `git diff --stat` shows only `src/components/ChatWorkspace.tsx` changed (plus nothing else besides `.data/`, which must not be committed).
- After publishing, open any chat (for example Miko):
  1. **Top:** there is no dark/white rectangle and no line behind the back button, the profile pill and the call / search / ... buttons. The dotted chat wallpaper shows behind them. The buttons and the profile pill still have their round glass backgrounds and all still work (back, open contact info, call, search, menu).
  2. **Bottom:** there is no rectangle and no line behind the + button, the message box and the send button. The message box keeps its rounded background, the send button stays green. Typing, Enter to send, emoji picker, attaching a file and sending all work as before.
  3. Reply to a message (swipe or double-click) and edit a message: the reply / edit banner above the message box still has its own background and is easy to read.
  4. Tap the search button: the search field appears as a floating rounded pill under the header and finds messages.
  5. Check light mode and dark mode, and a chat with a custom chat theme: the bars are see-through in all of them.
  6. The P2P Buddy still sits on the message box and walks as before; calls still work.
  7. Other pages (Settings, Profile, Search users, the chat list) look exactly as before.
