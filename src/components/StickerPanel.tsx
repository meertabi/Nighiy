import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Plus, Star, Trash2 } from 'lucide-react';
import { NOTO_ATTRIBUTION, NOTO_STICKER_PACKS, notoCpToChar } from '../lib/stickerCatalog.ts';
import { PackSticker } from './PackSticker.tsx';
import { StickerPreview, StickerRefView, useStickerPress } from './StickerBits.tsx';
import {
  clearRecentStickers,
  deleteMySticker,
  fetchPackMeta,
  getCachedPackMeta,
  listFavStickers,
  listImportedPacks,
  listMyStickers,
  listRecentStickers,
  PACKS_CHANGED_EVENT,
  pushRecentSticker,
  removeImportedPack,
  STICKER_FAVS_CHANGED_EVENT,
  stickerRefKey,
  type ImportedPack,
  type MySticker,
  type PackMetaPublic,
  type PackStickerFormat,
  type StickerRef,
} from '../lib/stickers.ts';

/**
 * Round 42: sticker tab of the composer panel, Telegram style.
 * - Every pack is its OWN folder (icon in the top strip -> only that pack's stickers), never merged
 *   with other packs, whatever its size.
 * - ⭐ Favourites and 🕒 Recent folders (this device), then "Mine" (photo stickers), imported packs
 *   (added with Miko or by tapping a sticker in a chat), and the built-in animated packs.
 * - Tap = send at once. Hold / right-click = big preview with Send + Add to / Remove from Favourites.
 */
type FolderId = string; // 'fav' | 'recent' | 'mine' | 'p:<packId>' | 'n:<notoPackId>'
const LAST_FOLDER_KEY = 'p2p_sticker_folder_v1';

function StickerCell({
  sref,
  onSend,
  onHold,
  label,
}: {
  sref: StickerRef;
  onSend: (r: StickerRef) => void;
  onHold: (r: StickerRef) => void;
  label: string;
}) {
  const press = useStickerPress(
    () => onSend(sref),
    () => onHold(sref)
  );
  return (
    <button
      type="button"
      aria-label={label}
      draggable={false}
      {...press}
      className="aspect-square rounded-xl hover:bg-black/[0.05] dark:hover:bg-white/[0.07] flex items-center justify-center transition-transform active:scale-90 select-none [-webkit-touch-callout:none] [-webkit-user-select:none] [-webkit-user-drag:none]"
    >
      <StickerRefView sref={sref} size={60} />
    </button>
  );
}

function PackIcon({ pack }: { pack: ImportedPack }) {
  const [thumb, setThumb] = useState<{ i: number; fmt: PackStickerFormat; u?: string } | null>(() => {
    if (typeof pack.thumbI !== 'number') return null;
    const cached = getCachedPackMeta(pack.id)?.stickers.find((s) => s.i === pack.thumbI);
    const u = pack.thumbU || cached?.u;
    return {
      i: pack.thumbI,
      fmt: pack.thumbFmt || cached?.fmt || 'webp',
      ...(u ? { u } : {}),
    };
  });
  useEffect(() => {
    if (thumb?.u) return;
    let cancelled = false;
    void fetchPackMeta(pack.id).then((m) => {
      if (cancelled || !m?.stickers[0]) return;
      const pick =
        (typeof pack.thumbI === 'number' ? m.stickers.find((s) => s.i === pack.thumbI) : null) || m.stickers[0];
      setThumb({ i: pick.i, fmt: pick.fmt, ...(pick.u ? { u: pick.u } : {}) });
    });
    return () => {
      cancelled = true;
    };
  }, [pack.id, pack.thumbI, thumb?.u]);
  if (!thumb) {
    return (
      <span className="w-7 h-7 rounded-lg bg-[#00A884]/15 text-[#008069] dark:text-emerald-300 text-[11px] font-bold flex items-center justify-center">
        {(pack.title || '?').slice(0, 2).toUpperCase()}
      </span>
    );
  }
  return <PackSticker packId={pack.id} index={thumb.i} fmt={thumb.fmt} uid={thumb.u} size={28} variant="thumb" />;
}

export function StickerPanel({
  userId,
  refreshKey = 0,
  onSendNoto,
  onSendCustom,
  onCreate,
  onSendPack,
}: {
  userId: string;
  refreshKey?: number;
  onSendNoto: (cp: string) => void;
  onSendCustom: (blob: Blob) => void;
  onCreate: () => void;
  /** Round 40: packs imported by asking Miko ("/add stickers <link>") or (R42) by tapping a sticker. */
  onSendPack?: (packId: string, index: number, fmt: PackStickerFormat, emoji: string, uid?: string) => void;
}) {
  const [mine, setMine] = useState<MySticker[]>([]);
  const [folder, setFolder] = useState<FolderId>(() => {
    try {
      return localStorage.getItem(LAST_FOLDER_KEY) || 'recent';
    } catch {
      return 'recent';
    }
  });
  const [editing, setEditing] = useState(false);
  const [preview, setPreview] = useState<StickerRef | null>(null);
  const [favs, setFavs] = useState<StickerRef[]>(() => listFavStickers(userId));
  const [recent, setRecent] = useState<StickerRef[]>(() => listRecentStickers(userId));
  const [imported, setImported] = useState<ImportedPack[]>(() => listImportedPacks(userId));
  const stripRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    void listMyStickers(userId).then((list) => {
      if (!cancelled) setMine(list);
    });
    return () => {
      cancelled = true;
    };
  }, [userId, refreshKey]);
  // Right after creating a sticker, open "Mine".
  const firstRefresh = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey !== firstRefresh.current) setFolder('mine');
  }, [refreshKey]);

  useEffect(() => {
    const syncPacks = () => setImported(listImportedPacks(userId));
    const syncRefs = () => {
      setFavs(listFavStickers(userId));
      setRecent(listRecentStickers(userId));
    };
    syncPacks();
    syncRefs();
    window.addEventListener(PACKS_CHANGED_EVENT, syncPacks);
    window.addEventListener(STICKER_FAVS_CHANGED_EVENT, syncRefs);
    window.addEventListener('storage', syncPacks);
    window.addEventListener('storage', syncRefs);
    return () => {
      window.removeEventListener(PACKS_CHANGED_EVENT, syncPacks);
      window.removeEventListener(STICKER_FAVS_CHANGED_EVENT, syncRefs);
      window.removeEventListener('storage', syncPacks);
      window.removeEventListener('storage', syncRefs);
    };
  }, [userId]);

  const urls = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of mine) map.set(m.id, URL.createObjectURL(m.blob));
    return map;
  }, [mine]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);

  // Folders that exist right now (in strip order).
  const folders = useMemo(() => {
    const list: FolderId[] = [];
    if (favs.length) list.push('fav');
    if (recent.length) list.push('recent');
    list.push('mine');
    if (onSendPack) for (const p of imported) list.push(`p:${p.id}`);
    for (const p of NOTO_STICKER_PACKS) list.push(`n:${p.id}`);
    return list;
  }, [favs.length, recent.length, imported, onSendPack]);

  // First open (or the saved folder vanished): like Telegram, land on something you can send -
  // Recent / Favourites, else the first pack. An empty "Mine" is only shown when chosen.
  const active = folders.includes(folder)
    ? folder
    : folders.find((f) => f !== 'mine' || mine.length > 0) || folders[0];
  useEffect(() => {
    try {
      localStorage.setItem(LAST_FOLDER_KEY, active);
    } catch {
      // ignore
    }
    setEditing(false);
    // keep the active icon visible in the strip
    const el = stripRef.current?.querySelector<HTMLElement>(`[data-folder="${CSS.escape(active)}"]`);
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  const importedId = active.startsWith('p:') ? active.slice(2) : '';
  const notoPack = active.startsWith('n:') ? NOTO_STICKER_PACKS.find((p) => p.id === active.slice(2)) : undefined;
  // R44: the pack's details come from the device copy in the very first frame (no "Loading…" flash,
  // no server round trip); only a pack that was never opened on this device has to be fetched.
  const [fetched, setFetched] = useState<{ id: string; meta: PackMetaPublic | null } | null>(null);
  const cachedMeta = useMemo(() => (importedId ? getCachedPackMeta(importedId) : null), [importedId]);
  const meta: PackMetaPublic | null =
    (fetched && fetched.id === importedId ? fetched.meta : null) || cachedMeta;
  const metaState: 'idle' | 'loading' | 'ready' | 'error' = !importedId
    ? 'idle'
    : meta
      ? 'ready'
      : fetched && fetched.id === importedId
        ? 'error'
        : 'loading';
  useEffect(() => {
    if (!importedId) return;
    let cancelled = false;
    void fetchPackMeta(importedId).then((m) => {
      if (!cancelled) setFetched({ id: importedId, meta: m });
    });
    return () => {
      cancelled = true;
    };
  }, [importedId]);

  const send = (r: StickerRef) => {
    pushRecentSticker(r, userId);
    if (r.k === 'noto') onSendNoto(r.cp);
    else onSendPack?.(r.packId, r.i, r.fmt, r.emoji, r.u);
  };
  const canSendRef = (r: StickerRef) => r.k === 'noto' || Boolean(onSendPack);

  const importedPack = importedId ? imported.find((p) => p.id === importedId) : undefined;
  const title =
    active === 'fav'
      ? 'Favourites'
      : active === 'recent'
        ? 'Recently used'
        : active === 'mine'
          ? 'My stickers'
          : importedPack
            ? importedPack.title
            : notoPack
              ? notoPack.title
              : '';
  const subtitle =
    active === 'fav'
      ? `${favs.length}`
      : active === 'recent'
        ? `${recent.length}`
        : active === 'mine'
          ? `${mine.length}`
          : importedId
            ? meta
              ? `${meta.count}`
              : ''
            : notoPack
              ? `${notoPack.items.length}`
              : '';

  const iconBtn = (id: FolderId, label: string, content: React.ReactNode) => (
    <button
      key={id}
      type="button"
      data-folder={id}
      onClick={() => setFolder(id)}
      title={label}
      aria-label={label}
      aria-pressed={active === id}
      className={`shrink-0 w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${
        active === id ? 'bg-[#00A884]/15 ring-1 ring-[#00A884]/40' : 'hover:bg-black/[0.05] dark:hover:bg-white/[0.07]'
      }`}
    >
      {content}
    </button>
  );

  const refGrid = (list: StickerRef[]) => (
    <div className="grid grid-cols-5 gap-1">
      {list.filter(canSendRef).map((r) => (
        <StickerCell key={stickerRefKey(r)} sref={r} onSend={send} onHold={setPreview} label="Send sticker" />
      ))}
    </div>
  );

  return (
    <div className="flex flex-col flex-1 min-h-0" data-sticker-panel="true">
      {/* folder strip */}
      <div
        ref={stripRef}
        className="shrink-0 px-2 pt-2 pb-1.5 flex items-center gap-1 overflow-x-auto no-scrollbar border-b border-black/[0.05] dark:border-white/[0.06]"
      >
        {folders.map((id) => {
          if (id === 'fav') return iconBtn(id, 'Favourites', <Star className="w-5 h-5 text-amber-400 fill-amber-400" />);
          if (id === 'recent') return iconBtn(id, 'Recently used', <Clock className="w-5 h-5 text-slate-500 dark:text-slate-300" />);
          if (id === 'mine') return iconBtn(id, 'My stickers', <Plus className="w-5 h-5 text-[#00A884]" />);
          if (id.startsWith('p:')) {
            const p = imported.find((x) => `p:${x.id}` === id);
            return p ? iconBtn(id, p.title, <PackIcon pack={p} />) : null;
          }
          const np = NOTO_STICKER_PACKS.find((x) => `n:${x.id}` === id);
          return np ? iconBtn(id, np.title, <span className="text-[24px] leading-none">{notoCpToChar(np.items[0])}</span>) : null;
        })}
      </div>

      {/* folder header */}
      <div className="shrink-0 px-3 pt-2 pb-1 flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-[12px] font-semibold text-slate-500 dark:text-slate-400">
          {title}
          {subtitle ? <span className="font-normal"> · {subtitle}</span> : null}
        </p>
        {active === 'mine' && mine.length > 0 && (
          <button type="button" onClick={() => setEditing((v) => !v)} className="text-[12px] font-semibold text-[#00A884] shrink-0">
            {editing ? 'Done' : 'Edit'}
          </button>
        )}
        {active === 'recent' && recent.length > 0 && (
          <button type="button" onClick={() => clearRecentStickers(userId)} className="text-[12px] font-semibold text-slate-400 hover:text-slate-600 shrink-0">
            Clear
          </button>
        )}
        {importedId && (
          <button
            type="button"
            onClick={() => {
              removeImportedPack(importedId, userId);
              setFolder('recent');
            }}
            className="text-[12px] font-semibold text-red-500 shrink-0"
          >
            Remove pack
          </button>
        )}
      </div>

      {/* folder content */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p2p-scroll px-2 pb-2">
        {active === 'fav' ? (
          refGrid(favs)
        ) : active === 'recent' ? (
          refGrid(recent)
        ) : active === 'mine' ? (
          <div className="grid grid-cols-5 gap-1">
            <button
              type="button"
              onClick={onCreate}
              aria-label="Create sticker from photo"
              className="aspect-square rounded-xl border-2 border-dashed border-[#00A884]/50 hover:border-[#00A884] hover:bg-[#00A884]/5 flex flex-col items-center justify-center gap-0.5 text-[#008069] dark:text-emerald-300"
            >
              <Plus className="w-5 h-5" />
              <span className="text-[10px] font-semibold">New</span>
            </button>
            {mine.map((m) => (
              <div key={m.id} className="relative aspect-square">
                <button
                  type="button"
                  onClick={() => (editing ? undefined : onSendCustom(m.blob))}
                  aria-label="Send this sticker"
                  className="w-full h-full rounded-xl hover:bg-black/[0.05] dark:hover:bg-white/[0.07] p-1 transition-transform active:scale-90"
                >
                  <img src={urls.get(m.id)} alt="My sticker" draggable={false} className="w-full h-full object-contain pointer-events-none" />
                </button>
                {editing && (
                  <button
                    type="button"
                    onClick={() => void deleteMySticker(m.id).then(() => setMine((prev) => prev.filter((x) => x.id !== m.id)))}
                    aria-label="Delete sticker"
                    className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-red-500 text-white flex items-center justify-center shadow"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
            {mine.length === 0 && (
              <p className="col-span-4 self-center text-[11px] leading-snug text-slate-400 px-1">
                Turn any photo into a sticker. It stays on this device only.
              </p>
            )}
          </div>
        ) : importedId ? (
          meta ? (
            refGrid(
              meta.stickers.map(
                (st) =>
                  ({
                    k: 'pack',
                    packId: meta.id,
                    i: st.i,
                    fmt: st.fmt,
                    emoji: st.emoji,
                    ...(st.u ? { u: st.u } : {}),
                  }) as StickerRef
              )
            )
          ) : (
            <p className="h-full flex items-center justify-center text-center text-[12px] text-slate-400 px-4">
              {metaState === 'error' ? 'This pack is not available right now. Try again later.' : 'Loading stickers…'}
            </p>
          )
        ) : notoPack ? (
          <>
            {refGrid(notoPack.items.map((cp) => ({ k: 'noto', cp }) as StickerRef))}
            <p className="pt-2 text-[9.5px] text-slate-400 text-center">{NOTO_ATTRIBUTION}</p>
          </>
        ) : null}
        {(active === 'fav' || active === 'recent') && (active === 'fav' ? favs : recent).length === 0 && (
          <p className="py-8 text-center text-[12px] text-slate-400">Nothing here yet</p>
        )}
        {active !== 'mine' && (
          <p className="pt-3 text-[10.5px] text-slate-400 text-center">Hold a sticker to add it to Favourites.</p>
        )}
      </div>

      {preview && (
        <StickerPreview sref={preview} onClose={() => setPreview(null)} onSend={canSendRef(preview) ? send : undefined} />
      )}
    </div>
  );
}

export default StickerPanel;
