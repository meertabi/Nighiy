# P2P Chats: Liquid Glass for the Landing page (home page `/`)

**For Google AI Studio.** Apply EVERYTHING in this one file. It builds on the Liquid Glass update that is already in the repo (commit `30b9564`). It was tested on top of that commit: `npm run lint` (tsc) passes and `npm run build` passes.

## Golden rule: visual change only
- Do NOT change any text, links, routes, the `PeerMeshCanvas`, the Chat / Voice / Keys preview tab logic, the theme toggle, or any logic.
- Do NOT add npm packages and do NOT add new features.
- Everything new is styled only under `html.lg-on`. **With Liquid Glass OFF (Settings → Liquid Glass Effects → Off, or weak devices in Auto) the landing page looks exactly like it does today.** The liquid buttons fall back to the normal solid green buttons.

## What changes (when Liquid Glass is ON)
- The same animated colour background as the Sign In page sits behind the whole landing page, without the floating chat bubbles.
- "Create Free Account" / "Open Your Chats" and "Get Started Free" / "Go to Chats" become liquid jelly buttons (the existing `LiquidButton`).
- "Sign In" / "Find Users", the theme toggle and "Learn More" become round glass pills with a small spring scale on hover/press.
- The `p2p-session.e2ee` preview deck becomes a glass card with lens refraction on Chromium. Its Chat / Voice / Keys tabs become a glass segmented control, and the incoming bubble and key box become glass.
- The 4 guarantee items (ECDH, 1-to-1, File Vault, Server Rules) become glass tiles.
- The 5 bento cards (01–05) become glass cards with a small lift on hover (desktop only).
- The "Ready to start a private conversation?" strip becomes a big glass panel.

---

## Part 1: Exact edits in existing files

For each edit: find the FIND text and replace it with the REPLACE text. Each FIND appears exactly once unless the edit says "ALL N occurrences". Nothing else in these files changes.

### `src/components/GlassAuthBackdrop.tsx`
Add an optional `decorations` prop so the Landing page can reuse the same animated background without the floating chat bubbles. Login/Register keep calling it with no props (unchanged).

**Edit 1: FIND:**
```tsx
export function GlassAuthBackdrop() {
```
**REPLACE WITH:**
```tsx
export function GlassAuthBackdrop({ decorations = true }: { decorations?: boolean }) {
```

**Edit 2: FIND:**
```tsx
        <div className="lg-deco lg-deco-1">Hey! Call me when free 📞</div>
        <div className="lg-deco lg-deco-alt lg-deco-2">File received · 2.4 GB ✓✓</div>
        <div className="lg-deco lg-deco-alt lg-deco-3">Encrypted on device 🔒</div>
        <div className="lg-deco lg-deco-4">Miko: Welcome back! ✨</div>
```
**REPLACE WITH:**
```tsx
        {decorations && (
          <>
            <div className="lg-deco lg-deco-1">Hey! Call me when free 📞</div>
            <div className="lg-deco lg-deco-alt lg-deco-2">File received · 2.4 GB ✓✓</div>
            <div className="lg-deco lg-deco-alt lg-deco-3">Encrypted on device 🔒</div>
            <div className="lg-deco lg-deco-4">Miko: Welcome back! ✨</div>
          </>
        )}
```

### `src/pages/LandingPage.tsx`
Landing page: glass background, liquid CTA buttons, glass preview deck/tabs/bubbles, glass feature tiles and bento cards, glass bottom strip. Text, links, the PeerMeshCanvas, the preview tabs logic and the theme toggle all stay the same.

**Edit 1: FIND:**
```tsx
import { useAuth } from '../context/AuthContext.tsx';
```
**REPLACE WITH:**
```tsx
import { useAuth } from '../context/AuthContext.tsx';
import { LiquidButton } from '../components/LiquidButton.tsx';
import { GlassAuthBackdrop } from '../components/GlassAuthBackdrop.tsx';
```

**Edit 2: FIND:**
```tsx
    <div className="min-h-screen flex flex-col bg-[#F7F9FC] dark:bg-[#05080D] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/" />

      <main className="flex-1">
```
**REPLACE WITH:**
```tsx
    <div className="relative min-h-screen flex flex-col bg-[#F7F9FC] dark:bg-[#05080D] text-slate-900 dark:text-slate-100">
      <GlassAuthBackdrop decorations={false} />
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/" />

      <main className="relative z-10 flex-1">
```

**Edit 3: FIND:**
```tsx
                  <button
                    type="button"
                    onClick={() => onNavigate(user ? '/chats' : '/register')}
                    className="px-6 py-3 text-sm font-semibold text-white bg-[#00A884] hover:bg-[#008f70] rounded-xl shadow-[0_10px_28px_-8px_rgba(0,168,132,0.6)] transition-all inline-flex items-center gap-2 min-h-[44px] whitespace-nowrap shrink-0"
                  >
                    <span>{user ? 'Open Your Chats' : 'Create Free Account'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
```
**REPLACE WITH:**
```tsx
                  <LiquidButton
                    type="button"
                    onClick={() => onNavigate(user ? '/chats' : '/register')}
                    className="px-6 py-3 text-sm min-h-[48px] whitespace-nowrap shrink-0"
                  >
                    <span>{user ? 'Open Your Chats' : 'Create Free Account'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </LiquidButton>
```

**Edit 4: FIND:**
```tsx
className="px-5 py-3 text-sm font-semibold rounded-xl border border-slate-300/90
```
**REPLACE WITH:**
```tsx
className="lg-pill-btn px-5 py-3 text-sm font-semibold rounded-xl border border-slate-300/90
```

**Edit 5: FIND:**
```tsx
className="p-3 rounded-xl border border-slate-300/90
```
**REPLACE WITH:**
```tsx
className="lg-pill-btn p-3 rounded-xl border border-slate-300/90
```

**Edit 6: FIND:**
```tsx
<div className="w-full rounded-3xl border border-slate-200/90
```
**REPLACE WITH:**
```tsx
<div className="lg-card lg-lens lg-deck w-full rounded-3xl border border-slate-200/90
```

**Edit 7: FIND:**
```tsx
<div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-white/[0.06]
```
**REPLACE WITH:**
```tsx
<div className="lg-tabs flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-white/[0.06]
```

**Edit 8: FIND:**
```tsx
                              ? 'bg-white dark:bg-[#162130] text-slate-900 dark:text-white shadow-2xs'
```
**REPLACE WITH:**
```tsx
                              ? 'lg-tab-on bg-white dark:bg-[#162130] text-slate-900 dark:text-white shadow-2xs'
```

**Edit 9: FIND:**
```tsx
<div className="max-w-[85%] rounded-2xl rounded-tl-md px-4 py-3 bg-slate-100
```
**REPLACE WITH:**
```tsx
<div className="lg-bubble max-w-[85%] rounded-2xl rounded-tl-md px-4 py-3 bg-slate-100
```

**Edit 10: FIND:**
```tsx
<div className="p-3.5 rounded-xl bg-slate-100/90 dark:bg-[#090E16]
```
**REPLACE WITH:**
```tsx
<div className="lg-bubble p-3.5 rounded-xl bg-slate-100/90 dark:bg-[#090E16]
```

**Edit 11 (replace ALL 4 occurrences): FIND:**
```tsx
<div className="space-y-1.5">
```
**REPLACE WITH:**
```tsx
<div className="lg-tile lg-tile-pad space-y-1.5">
```

**Edit 12: FIND:**
```tsx
<section className="bg-slate-100/70 dark:bg-[#090E16] py-16
```
**REPLACE WITH:**
```tsx
<section className="lg-section bg-slate-100/70 dark:bg-[#090E16] py-16
```

**Edit 13: FIND:**
```tsx
className="md:col-span-2 p-6 sm:p-8 rounded-2xl bg-white dark:bg-[#0D131C]
```
**REPLACE WITH:**
```tsx
className="lg-tile md:col-span-2 p-6 sm:p-8 rounded-2xl bg-white dark:bg-[#0D131C]
```

**Edit 14 (replace ALL 4 occurrences): FIND:**
```tsx
<div className="p-6 sm:p-8 rounded-2xl bg-white dark:bg-[#0D131C]
```
**REPLACE WITH:**
```tsx
<div className="lg-tile p-6 sm:p-8 rounded-2xl bg-white dark:bg-[#0D131C]
```

**Edit 15: FIND:**
```tsx
<section className="max-w-7xl mx-auto px-4 sm:px-6 py-16 flex flex-col md:flex-row
```
**REPLACE WITH:**
```tsx
<section className="lg-strip max-w-7xl mx-auto px-4 sm:px-6 py-16 flex flex-col md:flex-row
```

**Edit 16: FIND:**
```tsx
            <button
              type="button"
              onClick={() => onNavigate(user ? '/chats' : '/register')}
              className="px-6 py-3 text-sm font-semibold text-white bg-[#00A884] hover:bg-[#008f70] rounded-xl transition-colors min-h-[44px] whitespace-nowrap"
            >
              {user ? 'Go to Chats' : 'Get Started Free'}
            </button>
```
**REPLACE WITH:**
```tsx
            <LiquidButton
              type="button"
              onClick={() => onNavigate(user ? '/chats' : '/register')}
              className="px-6 py-3 text-sm min-h-[48px] whitespace-nowrap"
            >
              {user ? 'Go to Chats' : 'Get Started Free'}
            </LiquidButton>
```

**Edit 17: FIND:**
```tsx
className="px-5 py-3 text-sm font-medium rounded-xl border border-slate-200 dark:border-white/[0.12]
```
**REPLACE WITH:**
```tsx
className="lg-pill-btn px-5 py-3 text-sm font-medium rounded-xl border border-slate-200 dark:border-white/[0.12]
```

---

## Part 2: `src/index.css`: append this block at the VERY END of the file

Keep everything already in `index.css`, including the previous "LIQUID GLASS 2.0" block. Just add this after it.

```css
/* ========================================================================== */
/* LIQUID GLASS 2.1: Landing page (only active with html.lg-on)               */
/* ========================================================================== */
html.lg-on .lg-pill-btn { border-radius: 9999px; transition: background-color 0.2s, transform 0.35s cubic-bezier(0.3, 1.6, 0.5, 1); }
html.lg-on .lg-pill-btn:hover { transform: scale(1.04); }
html.lg-on .lg-pill-btn:active { transform: scale(0.96); }

/* Preview deck: keep its own corner radius */
html.lg-on .lg-deck { border-radius: 1.75rem; }

/* Chat / Voice / Keys tabs */
html.lg-on .lg-tabs {
  border-radius: 9999px;
  background: rgba(15, 60, 45, 0.07);
  border-color: transparent;
  box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.08);
}
html.lg-on.dark .lg-tabs {
  background: rgba(0, 0, 0, 0.25);
  box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.35), inset 0 -1px 0 rgba(255, 255, 255, 0.06);
}
html.lg-on .lg-tabs > button { border-radius: 9999px; }
html.lg-on .lg-tabs > .lg-tab-on {
  background: rgba(255, 255, 255, 0.75);
  box-shadow: inset 0 1px 0 #fff, 0 4px 12px -6px rgba(0, 0, 0, 0.3);
}
html.lg-on.dark .lg-tabs > .lg-tab-on {
  background: rgba(255, 255, 255, 0.14);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.3), 0 4px 12px -6px rgba(0, 0, 0, 0.6);
}

/* Incoming bubble + key box inside the deck */
html.lg-on .lg-bubble {
  background: rgba(255, 255, 255, 0.55);
  border-color: rgba(255, 255, 255, 0.7);
  box-shadow: inset 0 1px 0 #fff;
}
html.lg-on.dark .lg-bubble {
  background: rgba(255, 255, 255, 0.07);
  border-color: rgba(255, 255, 255, 0.1);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

/* Feature tiles and bento cards */
html.lg-on .lg-tile {
  border: 1px solid transparent;
  border-radius: 1.5rem;
  background:
    linear-gradient(rgba(255, 255, 255, 0.5), rgba(255, 255, 255, 0.5)) padding-box,
    linear-gradient(140deg, #fff, rgba(255, 255, 255, 0.3) 35%, rgba(255, 255, 255, 0.12) 60%, rgba(255, 255, 255, 0.75)) border-box;
  -webkit-backdrop-filter: blur(16px) saturate(170%);
  backdrop-filter: blur(16px) saturate(170%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 14px 36px -18px rgba(10, 60, 40, 0.3);
  transition: transform 0.35s cubic-bezier(0.3, 1.4, 0.5, 1), box-shadow 0.3s;
}
html.lg-on.dark .lg-tile {
  background:
    linear-gradient(rgba(20, 28, 32, 0.45), rgba(20, 28, 32, 0.45)) padding-box,
    linear-gradient(140deg, rgba(255, 255, 255, 0.38), rgba(255, 255, 255, 0.06) 35%, rgba(255, 255, 255, 0.02) 60%, rgba(255, 255, 255, 0.22)) border-box;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 18px 40px -18px rgba(0, 0, 0, 0.7);
}
@media (hover: hover) {
  html.lg-on .lg-tile:hover { transform: translateY(-3px); }
}
html.lg-on .lg-tile-pad { padding: 1.25rem; }

/* Bento section: let the glass background show through */
html.lg-on .lg-section { background: rgba(255, 255, 255, 0.12); }
html.lg-on.dark .lg-section { background: rgba(0, 0, 0, 0.18); }

/* Bottom "Ready to start" strip as a glass panel */
html.lg-on .lg-strip {
  width: calc(100% - 2rem);
  max-width: 77rem;
  margin-bottom: 3rem;
  margin-top: 3rem;
  padding: 2.5rem clamp(1.25rem, 4vw, 2.75rem);
  border: 1px solid transparent;
  border-radius: 2rem;
  background:
    linear-gradient(rgba(255, 255, 255, 0.5), rgba(255, 255, 255, 0.5)) padding-box,
    linear-gradient(140deg, #fff, rgba(255, 255, 255, 0.3) 35%, rgba(255, 255, 255, 0.12) 60%, rgba(255, 255, 255, 0.75)) border-box;
  -webkit-backdrop-filter: blur(20px) saturate(180%);
  backdrop-filter: blur(20px) saturate(180%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 24px 60px -24px rgba(10, 60, 40, 0.35);
}
html.lg-on.dark .lg-strip {
  background:
    linear-gradient(rgba(20, 28, 32, 0.45), rgba(20, 28, 32, 0.45)) padding-box,
    linear-gradient(140deg, rgba(255, 255, 255, 0.38), rgba(255, 255, 255, 0.06) 35%, rgba(255, 255, 255, 0.02) 60%, rgba(255, 255, 255, 0.22)) border-box;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 24px 60px -20px rgba(0, 0, 0, 0.7);
}
```

---

## Part 3: Check after applying
1. `npm run lint` and `npm run build` must pass.
2. Open `/` on desktop with Liquid Glass ON (Settings → Liquid Glass Effects → On): animated background, glass deck, glass tiles and cards, liquid green buttons. Scroll down: the background stays behind and the "Ready to start" strip is a glass panel.
3. All buttons go to the same places as before: Create Free Account → `/register` (or `/chats` when logged in), Sign In → `/login` (or `/search`), Learn More → `/about`. The theme toggle still switches light/dark. The Chat / Voice / Keys tabs still switch the preview.
4. Set Liquid Glass to Off: the landing page must look exactly like before.
5. Check both light and dark mode, and a phone width (390 px).
