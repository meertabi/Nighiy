import React, { useState } from 'react';
import { Check, Copy, Download, FileArchive, Link2, Loader2, Share2 } from 'lucide-react';
import { buildLargeFileShareUrl } from '../lib/largeUpload.ts';
import { useToast } from '../context/ToastContext.tsx';

export interface LargeFileCardProps {
  fileName: string;
  sizeBytes: number;
  downloadToken: string;
  linkExpiresAt?: string;
  downloadPercent?: number | null;
  downloaded?: boolean;
  onDownload?: () => void;
  onOpen?: () => void;
  onSave?: () => void;
  /** Optional E2EE share key (only included in URL fragment #k= when user picks "Share link with anyone"). */
  shareKey?: string;
  isMine?: boolean;
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function LargeFileCard({
  fileName,
  sizeBytes,
  downloadToken,
  linkExpiresAt,
  downloadPercent = null,
  downloaded = false,
  onDownload,
  onOpen,
  onSave,
  shareKey,
  isMine,
}: LargeFileCardProps) {
  const { showToast } = useToast();
  const [copied, setCopied] = useState(false);

  const expired = Boolean(linkExpiresAt && Date.parse(linkExpiresAt) <= Date.now());
  const isDownloading = typeof downloadPercent === 'number' && downloadPercent >= 0 && downloadPercent < 100;

  const copyLink = async (withKey: boolean) => {
    const url = buildLargeFileShareUrl(downloadToken, withKey ? shareKey : undefined);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      showToast(withKey ? 'Shareable link copied' : 'Recipient-only link copied', 'success');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast('Could not copy link', 'error');
    }
  };

  return (
    <div
      className={`w-[260px] max-w-full rounded-2xl border p-3 space-y-2.5 ${
        isMine
          ? 'bg-emerald-50/70 dark:bg-[#005c4b]/50 border-emerald-200/70 dark:border-emerald-700/40'
          : 'bg-slate-50/90 dark:bg-[#182229] border-black/[0.06] dark:border-white/[0.08]'
      }`}
    >
      <div className="flex items-start gap-2.5">
        <div className="w-10 h-10 rounded-xl bg-[#00A884]/15 text-[#00A884] flex items-center justify-center shrink-0">
          <FileArchive className="w-5 h-5" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100 truncate" dir="auto">
            {fileName}
          </p>
          <p className="text-[11.5px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-0.5">
            <span>{formatSize(sizeBytes)}</span>
            <span>·</span>
            <span className="inline-flex items-center gap-0.5 text-[#00A884] font-medium">
              <Link2 className="w-3 h-3" />
              Sent as link
            </span>
          </p>
        </div>
      </div>

      {isDownloading && (
        <div className="space-y-1">
          <div className="h-1.5 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
            <div
              className="h-full bg-[#00A884] transition-all duration-150"
              style={{ width: `${Math.min(100, Math.max(2, downloadPercent || 0))}%` }}
            />
          </div>
          <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            Downloading {downloadPercent}%
          </p>
        </div>
      )}

      {expired ? (
        <p className="text-[11.5px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 rounded-lg px-2.5 py-1.5">
          Link expired — ask the sender to resend.
        </p>
      ) : (
        <div className="flex items-center gap-1.5">
          {downloaded ? (
            <button
              type="button"
              onClick={onOpen || onSave}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#00A884] text-white text-xs font-semibold py-2 px-3 active:scale-[0.98]"
            >
              Open
            </button>
          ) : (
            <button
              type="button"
              disabled={isDownloading}
              onClick={onDownload}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#00A884] disabled:opacity-60 text-white text-xs font-semibold py-2 px-3 active:scale-[0.98]"
            >
              {isDownloading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {isDownloading ? `${downloadPercent}%` : 'Download'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void copyLink(false)}
            aria-label="Copy link"
            title="Copy link (recipient-only)"
            className="p-2 rounded-xl border border-black/[0.08] dark:border-white/[0.1] text-slate-600 dark:text-slate-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-[#00A884]" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
          {shareKey && (
            <button
              type="button"
              onClick={() => void copyLink(true)}
              aria-label="Share link with anyone"
              title="Share link with anyone (key in #fragment)"
              className="p-2 rounded-xl border border-black/[0.08] dark:border-white/[0.1] text-slate-600 dark:text-slate-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
            >
              <Share2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
