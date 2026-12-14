# Round 12 — Shorter API-key warning text (Translate → "Use your own API key")

Applies on top of the current `main` (commit `326c2c9`). Only ONE text change in ONE file. Apply it exactly; change nothing else.
Do NOT commit `.data/`.

### File: `src/components/AITranslateStudio.tsx`

**Edit 1** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
                    Your API key is stored on our backend and is visible to the administrator together with its API URL.
                    After use, revoke it (permanently delete it at your provider) and create a new one. Removing it from P2P
                    does not remove it from the admin dashboard.
```

with:

```ts
                    Your API key is stored on our backend and is visible to the administrator. After use, revoke it.
```

## Check after applying
- The small amber note under the "Use your own API key" form now reads exactly:
  "Your API key is stored on our backend and is visible to the administrator. After use, revoke it."
- `npm run lint` passes.
