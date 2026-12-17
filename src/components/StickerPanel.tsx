import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { LottieSticker } from './LottieSticker.tsx';
import { NOTO_ATTRIBUTION, NOTO_STICKER_PACKS } from '../lib/stickerCatalog.ts';
import { PackSticker } from './PackSticker.tsx';
import {
  deleteMySticker,
  fetchPackMeta,
  listImportedPacks,
  listMyStickers,
  PACKS_CHANGED_EVENT,
  removeImportedPack,
  type ImportedPack,
  type MySticker,
  type PackMetaPublic,
  type PackStickerFormat,
} from '../lib/stickers.ts';

/**
 * Round 39: sticker tab of the composer emoji popover (Telegram style: tap = send at once).
 * "Mine" = stickers you made from photos (this device only); then the built-in animated packs.
 */
export function StickerPanel({
  userId,
  refreshKey = 0,
  onSendNoto,
  onSendCustom,
  onCreate,
  onSendPack,
}: {
  userId: string;
  /** Bump to reload "Mine" after a new sticker was saved. */
  refreshKey?: number;
  onSendNoto: (cp: string) => void;
  onSendCustom: (blob: Blob) => void;
  onCreate: () => void;
  /** Round 40: packs imported by asking Miko ("/addpack <link>"). */
  onSendPack?: (packId: string, index: number, fmt: PackStickerFormat, emoji: string) => void;
}) {
  const [mine, setMine] = useState<MySticker[]>([]);
  const [packId, setPackId] = useState<string>(NOTO_STICKER_PACKS[0].id);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void listMyStickers(userId).then((list) => {
      if (cancelled) return;
      setMine(list);
      // Open on "Mine" when the user has own stickers (and right after creating one)
      if (list.length > 0) setPackId('mine');
    });
    return () => {
      cancelled = true;
    };
  }, [userId, refreshKey]);

  const urls = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of mine) map.set(m.id, URL.createObjectURL(m.blob));
    return map;
  }, [mine]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);

  const [imported, setImported] = useState<ImportedPack[]>(() => listImportedPacks(userId));
  useEffect(() => {
    const sync = () => setImported(listImportedPacks(userId));
    sync();
    window.addEventListener(PACKS_CHANGED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(PACKS_CHANGED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, [userId]);

  const importedId = packId.startsWith('p:') ? packId.slice(2) : '';
  const [meta, setMeta] = useState<PackMetaPublic | null>(null);
  const [metaState, setMetaState] = useState<'idle' | 'loading' | 'error'>('idle');
  useEffect(() => {
    if (!importedId) return;
    let cancelled = false;
    setMeta(null);
    setMetaState('loading');
    void fetchPackMeta(importedId).then((m) => {
      if (cancelled) return;
      setMeta(m);
      setMetaState(m ? 'idle' : 'error');
    });
    return () => {
      cancelled = true;
    };
  }, [importedId]);
  useEffect(() => {
    if (importedId && !imported.some((p) => p.id === importedId)) setPackId(NOTO_STICKER_PACKS[0].id);
  }, [imported, importedId]);

  const pack = NOTO_STICKER_PACKS.find((p) => p.id === packId);
  const tabClass = (active: boolean) =>
    `px-2 py-1 text-[11px] font-medium rounded-md whitespace-nowrap transition-colors ${
      active
        ? 'bg-[#00A884]/15 text-[#008069] dark:text-emerald-300 font-semibold'
        : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/70'
    }`;

  return (
    <div className="flex flex-col" data-sticker-panel="true">
      <div className="px-2.5 pt-2 flex items-center gap-1 overflow-x-auto p2p-scroll">
        <button
          type="button"
          onClick={() => setPackId('mine')}
          className={`px-2 py-1 text-[11px] font-medium rounded-md whitespace-nowrap transition-colors ${
            packId === 'mine'
              ? 'bg-[#00A884]/15 text-[#008069] dark:text-emerald-300 font-semibold'
              : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/70'
          }`}
        >
          Mine{mine.length ? ` (${mine.length})` : ''}
        </button>
        {onSendPack &&
          imported.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPackId(`p:${p.id}`)}
              title={p.title}
              className={`${tabClass(packId === `p:${p.id}`)} max-w-[9rem] truncate`}
            >
              {p.title}
            </button>
          ))}
        {NOTO_STICKER_PACKS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setPackId(p.id)}
            className={`px-2 py-1 text-[11px] font-medium rounded-md whitespace-nowrap transition-colors ${
              packId === p.id
                ? 'bg-[#00A884]/15 text-[#008069] dark:text-emerald-300 font-semibold'
                : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/70'
            }`}
          >
            {p.title}
          </button>
        ))}
      </div>

      <div className="p-2.5 h-56 overflow-y-auto p2p-scroll">
        {packId === 'mine' ? (
          <div className="grid grid-cols-4 gap-1.5">
            <button
              type="button"
              onClick={onCreate}
              aria-label="Create a sticker from a photo"
              className="aspect-square rounded-xl border-2 border-dashed border-[#00A884]/50 text-[#00A884] flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold hover:bg-[#00A884]/10 transition-colors"
            >
              <Plus className="w-5 h-5" />
              Create
            </button>
            {mine.map((m) => (
              <div key={m.id} className="relative aspect-square">
                <button
                  type="button"
                  onClick={() => (editing ? undefined : onSendCustom(m.blob))}
                  aria-label="Send this sticker"
                  className="w-full h-full rounded-xl hover:bg-slate-100 dark:hover:bg-slate-700 p-1 transition-transform active:scale-95"
                >
                  <img
                    src={urls.get(m.id)}
                    alt="My sticker"
                    draggable={false}
                    className="w-full h-full object-contain pointer-events-none"
                  />
                </button>
                {editing && (
                  <button
                    type="button"
                    onClick={() => {
                      void deleteMySticker(m.id).then(() => setMine((list) => list.filter((x) => x.id !== m.id)));
                    }}
                    aria-label="Remove sticker"
                    className="absolute -top-1 -right-1 w-6 h-6 rounded-full bg-red-500 text-white flex items-center justify-center shadow"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
            {mine.length === 0 && (
              <p className="col-span-3 self-center text-[11px] leading-snug text-slate-400 px-1">
                Turn any photo into a sticker. It stays on this device only.
              </p>
            )}
          </div>
        ) : importedId ? (
          meta ? (
            <div className="grid grid-cols-4 gap-1.5">
              {meta.stickers.map((st) => (
                <button
                  key={st.i}
                  type="button"
                  onClick={() => onSendPack?.(meta.id, st.i, st.fmt, st.emoji)}
                  aria-label={`Send ${st.emoji || ''} sticker`}
                  className="aspect-square rounded-xl hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center justify-center transition-transform active:scale-95"
                >
                  <PackSticker packId={meta.id} index={st.i} fmt={st.fmt} emoji={st.emoji} size={56} variant="thumb" />
                </button>
              ))}
            </div>
          ) : (
            <p className="h-full flex items-center justify-center text-center text-[11px] text-slate-400 px-4">
              {metaState === 'error' ? 'This pack is not available right now. Try again later.' : 'Loading stickers…'}
            </p>
          )
        ) : pack ? (
          <div className="grid grid-cols-4 gap-1.5">
            {pack.items.map((cp) => (
              <button
                key={cp}
                type="button"
                onClick={() => onSendNoto(cp)}
                className="aspect-square rounded-xl hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center justify-center transition-transform active:scale-95"
              >
                <LottieSticker cp={cp} size={56} mode="hover" />
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="px-2.5 pb-2 flex items-center justify-between gap-2">
        <span className="text-[9.5px] text-slate-400 truncate">
          {importedId
            ? meta
              ? `${meta.source === 'telegram' ? 'Telegram' : 'getstickerpack'} pack · ${meta.count} stickers`
              : ''
            : NOTO_ATTRIBUTION}
        </span>
        {importedId && (
          <button
            type="button"
            onClick={() => {
              removeImportedPack(importedId, userId);
              setPackId(NOTO_STICKER_PACKS[0].id);
            }}
            className="text-[11px] font-semibold text-red-500 shrink-0"
          >
            Remove pack
          </button>
        )}
        {packId === 'mine' && mine.length > 0 && (
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className="text-[11px] font-semibold text-[#00A884] shrink-0"
          >
            {editing ? 'Done' : 'Edit'}
          </button>
        )}
      </div>
    </div>
  );
}

export default StickerPanel;
