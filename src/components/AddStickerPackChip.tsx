import React, { useEffect, useState } from 'react';
import { Check, Loader2, Plus } from 'lucide-react';
import { addImportedPack, getStickerOwner, hasImportedPack, PACKS_CHANGED_EVENT } from '../lib/stickers.ts';

/**
 * Round 40: "Add pack" under a received sticker that came from an imported pack (Telegram-like).
 * Adds the pack to this device's sticker panel; hidden when the pack is already there.
 */
export function AddStickerPackChip({ packId }: { packId: string }) {
  const [owned, setOwned] = useState(() => hasImportedPack(packId));
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');

  useEffect(() => {
    const sync = () => setOwned(hasImportedPack(packId));
    window.addEventListener(PACKS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(PACKS_CHANGED_EVENT, sync);
  }, [packId]);

  if (!getStickerOwner() || (owned && state !== 'done')) return null;

  return (
    <div className="mt-1" data-no-dblclick-reply="true">
      <button
        type="button"
        disabled={state === 'busy' || state === 'done'}
        onClick={(e) => {
          e.stopPropagation();
          setState('busy');
          void addImportedPack(packId).then((meta) => setState(meta ? 'done' : 'error'));
        }}
        className="inline-flex items-center gap-1 h-6 px-2.5 rounded-full text-[11px] font-semibold bg-black/[0.06] dark:bg-white/[0.1] text-[#008069] dark:text-emerald-300 hover:bg-black/10 dark:hover:bg-white/15 transition-colors"
      >
        {state === 'busy' ? (
          <Loader2 className="w-3 h-3 animate-spin" />
        ) : state === 'done' ? (
          <Check className="w-3 h-3" />
        ) : (
          <Plus className="w-3 h-3" />
        )}
        {state === 'done' ? 'Pack added' : state === 'error' ? 'Pack unavailable' : 'Add pack'}
      </button>
    </div>
  );
}

export default AddStickerPackChip;
