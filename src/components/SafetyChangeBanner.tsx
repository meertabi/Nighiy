import React, { useMemo, useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  buildSafetyEmojiGrid,
  buildSafetyMatrix,
  fingerprintPublicKeyJwk,
  markPeerVerified,
  type SafetyRecord,
} from '../lib/safetyAlerts.ts';
import { useBackHandler } from '../hooks/useBackHandler.ts';

export function SafetyChangeBanner({
  userId,
  peerId,
  peerName,
  myPublicKeyJwk,
  peerPublicKeyJwk,
  record,
  onVerified,
}: {
  userId: string;
  peerId: string;
  peerName: string;
  myPublicKeyJwk: JsonWebKey | null | undefined;
  peerPublicKeyJwk: JsonWebKey | null | undefined;
  record: SafetyRecord;
  onVerified: (updated: SafetyRecord | null) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);
  useBackHandler('safety-verify-modal', modalOpen, () => setModalOpen(false));

  const myFp = useMemo(() => fingerprintPublicKeyJwk(myPublicKeyJwk), [myPublicKeyJwk]);
  const peerFp = useMemo(() => fingerprintPublicKeyJwk(peerPublicKeyJwk), [peerPublicKeyJwk]);
  const emojis = useMemo(() => buildSafetyEmojiGrid(myFp, peerFp), [myFp, peerFp]);
  const matrix = useMemo(() => buildSafetyMatrix(myFp, peerFp), [myFp, peerFp]);

  if (!record.changed) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        className="w-full px-4 py-2.5 bg-red-500/12 dark:bg-red-950/55 border-b border-red-500/30 flex items-center gap-2.5 text-left"
      >
        <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] font-semibold text-red-800 dark:text-red-200 truncate">
            Security code with {peerName} changed. Tap to verify.
          </p>
          <p className="text-[11px] text-red-700/80 dark:text-red-300/80 truncate">
            This usually means a new device or reinstall, though rarely it can signal interception.
          </p>
        </div>
      </button>

      {modalOpen && (
        <div
          className="fixed inset-0 z-[125] bg-black/55 flex items-center justify-center p-4"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] p-5 space-y-4 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Verify with {peerName}
              </h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Compare this emoji grid or pattern on both devices. It may mean a new device or possible interception.
              </p>
            </div>

            <div className="grid grid-cols-6 gap-2 py-2 px-3 rounded-2xl bg-black/[0.03] dark:bg-white/[0.05]">
              {emojis.map((em, i) => (
                <span key={`${em}-${i}`} className="text-2xl leading-none py-1">
                  {em}
                </span>
              ))}
            </div>

            <div className="flex justify-center">
              <svg
                width="130"
                height="130"
                viewBox="0 0 13 13"
                className="rounded-xl bg-white p-2 border border-black/10"
                aria-label="Verification pattern"
              >
                {matrix.map((row, r) =>
                  row.map((on, c) =>
                    on ? <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#0f172a" /> : null
                  )
                )}
              </svg>
            </div>

            {record.verifiedAt && (
              <p className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center justify-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                Previously verified {new Date(record.verifiedAt).toLocaleDateString()}
              </p>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="flex-1 rounded-xl border border-black/10 dark:border-white/10 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  const updated = markPeerVerified(userId, peerId, peerPublicKeyJwk);
                  onVerified(updated);
                  setModalOpen(false);
                }}
                className="flex-1 rounded-xl bg-[#00A884] text-white py-2.5 text-xs font-semibold"
              >
                Mark as verified
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
