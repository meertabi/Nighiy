import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Ban, Check, Copy, Eye, EyeOff, Film, Gift, Link2, Plus, RefreshCw, Sparkles, Trash2, Upload } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { checkMateModel, optimizeModelFile } from '../lib/mate/optimizeModel.ts';
import { useToast } from '../context/ToastContext.tsx';
import {
  AdminBuddyAnimationsPanel,
  AdminSharedClipsList,
  type AdminBuddyVoice,
  type AdminSharedClip,
  type AdminVoicePack,
} from './AdminBuddyAnimationsPanel.tsx';
import type { BuddyAnimConfig } from '../lib/mate/mateClips.ts';
import { AdminBuddyUserAccess } from './AdminBuddyUserAccess.tsx';

// Live preview of the picked model (lazy: the 3D engine loads only when the admin picks a file).
const LazyMateBuddy3D = lazy(() => import('./MateBuddy3D.tsx'));
const SCALE_MIN = 0.6;
const SCALE_MAX = 1.8;
const SCALE_STEPS = [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8];

interface AdminBuddyModel {
  id: string;
  name: string;
  description: string;
  source: 'upload' | 'url';
  sourceUrl: string | null;
  sizeBytes: number;
  version: string;
  status: 'live' | 'hidden';
  isFree: boolean;
  sortOrder: number;
  scale?: number;
  hiddenClips?: string[];
  animConfig?: BuddyAnimConfig;
  url: string;
  createdAt: string;
  updatedAt: string;
}

interface AdminBuddyCode {
  id: string;
  code: string;
  label: string;
  modelIds: string[];
  maxUses: number;
  uses: number;
  expiresAt: string | null;
  isExpired: boolean;
  status: 'live' | 'revoked';
  createdAt: string;
}

interface AdminBuddyPayload {
  builtin: { id: string; name: string; sizeBytes: number; url?: string; animConfig?: BuddyAnimConfig };
  models: AdminBuddyModel[];
  codes: AdminBuddyCode[];
  sharedClips?: AdminSharedClip[];
  sharedClipsUrl?: string;
  voices?: AdminBuddyVoice[];
  voicePacks?: AdminVoicePack[];
  cloud?: BuddyCloudStatus;
}

interface BuddyCloudStatus {
  enabled: boolean;
  hydrated: boolean;
  hydratedAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  warnings: string[];
  counts: Record<string, number>;
}

function fmtSize(bytes: number): string {
  if (!bytes) return '—';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const card =
  'rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 p-5 space-y-4';
const input =
  'w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] text-sm text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#00A884]/50';
const btnPrimary =
  'px-3.5 py-2 rounded-lg bg-[#00A884] hover:bg-[#029975] text-white text-xs font-semibold inline-flex items-center gap-1.5 min-h-[38px] disabled:opacity-50';
const btnGhost =
  'px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50';

/**
 * Admin → Buddy Models.
 * Nezuko is built-in (free default for everyone). Add more models (.vrm / .glb ≤ 12 MB or a direct
 * https link, e.g. a Dropbox link) and create public redeem codes that unlock them.
 */
export function AdminBuddyModelsTab() {
  const { showToast } = useToast();
  const [data, setData] = useState<AdminBuddyPayload | null>(null);
  const [loading, setLoading] = useState(true);
  // Model whose own animations panel is open (one at a time — each panel renders a 3D preview).
  const [animModelId, setAnimModelId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // New model form
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [isFree, setIsFree] = useState(false);
  // Display size of this model for every user (1 = default buddy size).
  const [scale, setScale] = useState(1);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  // Desktop-mate engine: the file is optimized + test-loaded in this browser before upload.
  const [fileCheck, setFileCheck] = useState<{ busy: boolean; ok: boolean; message: string } | null>(null);
  const pickModelFile = async (picked: File | null) => {
    setFile(null);
    setFileCheck(null);
    if (!picked) return;
    if (!/\.(vrm|glb)$/i.test(picked.name)) {
      setFileCheck({ busy: false, ok: false, message: 'Choose a .vrm or .glb file.' });
      return;
    }
    setFileCheck({ busy: true, ok: false, message: 'Optimizing and checking the model…' });
    try {
      const opt = picked.size > 5 * 1024 * 1024 ? await optimizeModelFile(picked) : null;
      const finalFile = opt?.file || picked;
      const check = await checkMateModel(finalFile);
      const sizeNote = opt?.changed ? ` Size ${fmtSize(opt.before)} → ${fmtSize(opt.after)}.` : '';
      const tooBig = finalFile.size > 12 * 1024 * 1024;
      setFile(check.ok && !tooBig ? finalFile : null);
      setFileCheck({
        busy: false,
        ok: check.ok && !tooBig,
        message: tooBig ? `Still ${fmtSize(finalFile.size)} after optimizing — max is 12 MB.` : check.message + sizeNote,
      });
    } catch (err) {
      setFileCheck({ busy: false, ok: false, message: err instanceof Error ? err.message : 'Could not read this model.' });
    }
  };
  const fileRef = useRef<HTMLInputElement | null>(null);

  // New code form
  const [codeText, setCodeText] = useState('');
  const [codeLabel, setCodeLabel] = useState('');
  const [codeModels, setCodeModels] = useState<string[]>([]);
  const [maxUses, setMaxUses] = useState(0);
  const [expiresInDays, setExpiresInDays] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await adminApiRequest<AdminBuddyPayload>('/khuljasimsim/buddy-models'));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load buddy models.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const [cloudChecking, setCloudChecking] = useState(false);
  const [cloudCheckMsg, setCloudCheckMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const checkCloud = async () => {
    setCloudChecking(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; message: string; list: AdminBuddyPayload }>(
        '/khuljasimsim/buddy-cloud-check',
        { method: 'POST' }
      );
      setData(res.list);
      setCloudCheckMsg({ ok: res.ok, text: res.message });
    } catch (err) {
      setCloudCheckMsg({ ok: false, text: err instanceof Error ? err.message : 'Cloud SQL check failed.' });
    } finally {
      setCloudChecking(false);
    }
  };

  const addModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return showToast('Model name is required.', 'error');
    if (fileCheck?.busy) return showToast('Please wait — the model is still being checked.', 'error');
    if (!file && !sourceUrl.trim()) return showToast('Choose a .vrm / .glb file or paste a direct https link.', 'error');
    if (file && file.size > 12 * 1024 * 1024) return showToast('Model must be 12 MB or smaller.', 'error');
    setSaving(true);
    try {
      const fd = new FormData();
      fd.append('name', name.trim());
      fd.append('description', description.trim());
      fd.append('isFree', String(isFree));
      fd.append('scale', String(scale));
      fd.append('status', 'live');
      if (file) fd.append('glb', file);
      else fd.append('sourceUrl', sourceUrl.trim());
      const next = await adminApiRequest<AdminBuddyPayload>('/khuljasimsim/buddy-models', { method: 'POST', body: fd });
      // Open the new model's animation settings right away.
      const before = new Set((data?.models || []).map((x) => x.id));
      const added = next.models.find((x) => !before.has(x.id));
      if (added) setAnimModelId(added.id);
      setData(next);
      setName('');
      setDescription('');
      setSourceUrl('');
      setFile(null);
      setFileCheck(null);
      setIsFree(false);
      setScale(1);
      if (fileRef.current) fileRef.current.value = '';
      showToast('Buddy model added.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to add model.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const patchModel = async (id: string, fields: Record<string, string>) => {
    try {
      const fd = new FormData();
      Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
      setData(
        await adminApiRequest<AdminBuddyPayload>(`/khuljasimsim/buddy-models/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: fd,
        })
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update model.', 'error');
    }
  };

  const deleteModel = async (m: AdminBuddyModel) => {
    if (!window.confirm(`Delete "${m.name}"? Users who unlocked it will go back to Nezuko.`)) return;
    try {
      setData(
        await adminApiRequest<AdminBuddyPayload>(`/khuljasimsim/buddy-models/${encodeURIComponent(m.id)}`, {
          method: 'DELETE',
        })
      );
      showToast('Model deleted.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete model.', 'error');
    }
  };

  const createCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (codeModels.length === 0) return showToast('Select at least one model for this code.', 'error');
    setSaving(true);
    try {
      const next = await adminApiRequest<AdminBuddyPayload>('/khuljasimsim/buddy-codes', {
        method: 'POST',
        body: JSON.stringify({
          code: codeText.trim(),
          label: codeLabel.trim(),
          modelIds: codeModels,
          maxUses,
          expiresInDays,
        }),
      });
      setData(next);
      const created = next.codes[0];
      if (created) {
        try {
          await navigator.clipboard.writeText(created.code);
          showToast(`Code ${created.code} created and copied.`, 'success');
        } catch {
          showToast(`Code ${created.code} created.`, 'success');
        }
      }
      setCodeText('');
      setCodeLabel('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create code.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const setCodeStatus = async (c: AdminBuddyCode, status: 'live' | 'revoked') => {
    try {
      setData(
        await adminApiRequest<AdminBuddyPayload>(`/khuljasimsim/buddy-codes/${encodeURIComponent(c.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status }),
        })
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update code.', 'error');
    }
  };

  const deleteCode = async (c: AdminBuddyCode) => {
    if (!window.confirm(`Delete code ${c.code}? Users keep models they already unlocked.`)) return;
    try {
      setData(
        await adminApiRequest<AdminBuddyPayload>(`/khuljasimsim/buddy-codes/${encodeURIComponent(c.id)}`, {
          method: 'DELETE',
        })
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete code.', 'error');
    }
  };

  const modelName = (id: string) => data?.models.find((m) => m.id === id)?.name || id;
  // Every other model (and the built-in Nezuko): their animations can be used in a model's panel.
  const otherModelsFor = (selfId: string) =>
    [
      { id: 'neziko', name: data?.builtin.name || 'Nezuko', url: data?.builtin.url || '/buddy/neziko.glb' },
      ...(data?.models || []).map((m) => ({ id: m.id, name: m.name, url: m.url })),
    ].filter((m) => m.id !== selfId);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-display font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-[#00A884]" /> Buddy Models &amp; Redeem Codes
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Nezuko is the free default for everyone. Extra models unlock with public codes (Settings → Redeem Code).
          </p>
        </div>
        <button type="button" onClick={() => void load()} className={btnGhost} disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {/* Cloud SQL safety status: models live in Cloud SQL and survive every republish */}
      {data?.cloud && (
        <div
          className={`rounded-2xl border p-4 text-xs flex flex-col sm:flex-row sm:items-center gap-3 ${
            !data.cloud.enabled
              ? 'border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-500/10 dark:border-amber-500/30 dark:text-amber-200'
              : data.cloud.hydrated && !data.cloud.lastError
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:bg-emerald-500/10 dark:border-emerald-500/30 dark:text-emerald-200'
                : 'border-red-300 bg-red-50 text-red-900 dark:bg-red-500/10 dark:border-red-500/30 dark:text-red-200'
          }`}
        >
          <div className="flex-1 min-w-0 space-y-0.5">
            <div className="font-semibold">
              {!data.cloud.enabled
                ? 'Cloud SQL not configured — models are stored on this server only.'
                : data.cloud.hydrated
                  ? `Cloud SQL connected · ${data.cloud.counts.models ?? 0} models, ${data.cloud.counts.voices ?? 0} voices, ${
                      data.cloud.counts.sharedClips ?? 0
                    } shared animations restored`
                  : 'Cloud SQL could not be read yet — your models are NOT deleted, retrying automatically.'}
            </div>
            {data.cloud.lastError && <div className="break-words opacity-90">Last error: {data.cloud.lastError}</div>}
            {data.cloud.warnings?.length > 0 && (
              <div className="break-words opacity-75">Schema notes: {data.cloud.warnings.join(' · ')}</div>
            )}
            {cloudCheckMsg && (
              <div className={`break-words font-medium ${cloudCheckMsg.ok ? '' : 'text-red-700 dark:text-red-300'}`}>
                {cloudCheckMsg.text}
              </div>
            )}
          </div>
          {data.cloud.enabled && (
            <button type="button" onClick={() => void checkCloud()} className={btnGhost} disabled={cloudChecking}>
              <RefreshCw className={`w-3.5 h-3.5 ${cloudChecking ? 'animate-spin' : ''}`} />
              {cloudChecking ? 'Checking…' : 'Check & back up to Cloud SQL'}
            </button>
          )}
        </div>
      )}

      {/* Models */}
      <div className={card}>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Models</h3>
        <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-100 dark:border-slate-800 overflow-hidden">
          <div className="px-4 py-3 flex items-center gap-3 text-sm">
            <span className="flex-1 min-w-0">
              <span className="font-semibold text-slate-900 dark:text-white">{data?.builtin.name || 'Nezuko'}</span>
              <span className="ml-2 text-xs text-slate-500">built-in · {fmtSize(data?.builtin.sizeBytes || 251636)}</span>
            </span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#00A884]/15 text-[#00A884]">
              Default · Free for all
            </span>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setAnimModelId((cur) => (cur === 'neziko' ? null : 'neziko'))}
              title="Animations of Nezuko: walking / running / sitting clips, random or circle only"
            >
              <Film className="w-3.5 h-3.5" /> Animations
            </button>
          </div>
          {animModelId === 'neziko' && (
            <div className="px-4 pb-3">
              <AdminBuddyAnimationsPanel<AdminBuddyPayload>
                key="neziko"
                modelId="neziko"
                modelUrl={data?.builtin.url || '/buddy/neziko.glb'}
                animConfig={data?.builtin.animConfig || {}}
                sharedClips={data?.sharedClips || []}
                sharedClipsUrl={data?.sharedClipsUrl || ''}
                otherModels={otherModelsFor('neziko')}
                voices={(data?.voices || []).filter((v) => v.modelId === 'neziko')}
                voicePacks={data?.voicePacks || []}
                onData={setData}
              />
            </div>
          )}
          {(data?.models || []).map((m) => (
            <div key={m.id} className="px-4 py-3 flex flex-wrap items-center gap-3 text-sm">
              <span className="flex-1 min-w-[180px]">
                <span className="font-semibold text-slate-900 dark:text-white">{m.name}</span>
                <span className="ml-2 text-xs text-slate-500">
                  {m.id} · {fmtSize(m.sizeBytes)} · {m.source === 'url' ? 'link' : 'upload'}
                </span>
                {m.description && <span className="block text-xs text-slate-500">{m.description}</span>}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                  m.status === 'live'
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                    : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                }`}
              >
                {m.status === 'live' ? 'Live' : 'Hidden'}
              </span>
              <button
                type="button"
                className={btnGhost}
                onClick={() => void patchModel(m.id, { status: m.status === 'live' ? 'hidden' : 'live' })}
              >
                {m.status === 'live' ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                {m.status === 'live' ? 'Hide' : 'Show'}
              </button>
              <button
                type="button"
                className={btnGhost}
                onClick={() => void patchModel(m.id, { isFree: String(!m.isFree) })}
                title="Free models are unlocked for everyone without a code"
              >
                {m.isFree ? <Check className="w-3.5 h-3.5" /> : <Gift className="w-3.5 h-3.5" />}
                {m.isFree ? 'Free for all' : 'Code only'}
              </button>
              <label className={btnGhost} title="Size of this buddy for every user (100% = default)">
                Size
                <select
                  className="bg-transparent outline-none text-xs font-semibold"
                  value={String(m.scale ?? 1)}
                  onChange={(e) => void patchModel(m.id, { scale: e.target.value })}
                >
                  {SCALE_STEPS.map((v) => (
                    <option key={v} value={String(v)}>
                      {Math.round(v * 100)}%{v === 1 ? ' (default)' : ''}
                    </option>
                  ))}
                  {!SCALE_STEPS.includes(m.scale ?? 1) && (
                    <option value={String(m.scale)}>{Math.round((m.scale ?? 1) * 100)}%</option>
                  )}
                </select>
              </label>
              <button
                type="button"
                className={btnGhost}
                onClick={() => setAnimModelId((cur) => (cur === m.id ? null : m.id))}
                title="Animations inside this model: preview, turn off, or share with every model"
              >
                <Film className="w-3.5 h-3.5" /> Animations
              </button>
              <a href={m.url} target="_blank" rel="noreferrer" className={btnGhost}>
                <Link2 className="w-3.5 h-3.5" /> File
              </a>
              <button type="button" className={`${btnGhost} text-red-600 dark:text-red-400`} onClick={() => void deleteModel(m)}>
                <Trash2 className="w-3.5 h-3.5" />
              </button>
              {animModelId === m.id && (
                <AdminBuddyAnimationsPanel<AdminBuddyPayload>
                  key={m.url}
                  modelId={m.id}
                  modelUrl={m.url}
                  animConfig={m.animConfig || {}}
                  sharedClips={data?.sharedClips || []}
                  sharedClipsUrl={data?.sharedClipsUrl || ''}
                  otherModels={otherModelsFor(m.id)}
                  voices={(data?.voices || []).filter((v) => v.modelId === m.id)}
                  voicePacks={data?.voicePacks || []}
                  onData={setData}
                />
              )}
            </div>
          ))}
          {!loading && (data?.models.length || 0) === 0 && (
            <div className="px-4 py-3 text-xs text-slate-500">No extra models yet. Add one below.</div>
          )}
        </div>
        <AdminSharedClipsList<AdminBuddyPayload>
          clips={data?.sharedClips || []}
          modelName={(id) => data?.models.find((x) => x.id === id)?.name || id}
          onData={setData}
        />

        <form onSubmit={addModel} className="grid gap-3 sm:grid-cols-2 pt-2">
          <input className={input} placeholder="Model name (e.g. Rem)" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
          <input
            className={input}
            placeholder="Short description (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={120}
          />
          <label className={`${input} flex items-center gap-2 cursor-pointer text-slate-500`}>
            <Upload className="w-4 h-4" />
            <span className="truncate">{file ? `${file.name} (${fmtSize(file.size)})` : 'Upload .vrm / .glb'}</span>
            <input
              ref={fileRef}
              type="file"
              accept=".vrm,.glb,model/gltf-binary"
              className="hidden"
              onChange={(e) => void pickModelFile(e.target.files?.[0] || null)}
            />
          </label>
          <input
            className={input}
            placeholder="…or direct https link (Dropbox link OK)"
            value={sourceUrl}
            onChange={(e) => setSourceUrl(e.target.value)}
            disabled={Boolean(file)}
          />
          <div className="sm:col-span-2 rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2">
            <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
              <span className="font-semibold whitespace-nowrap">Model size</span>
              <input
                type="range"
                min={SCALE_MIN}
                max={SCALE_MAX}
                step={0.05}
                value={scale}
                onChange={(e) => setScale(Number(e.target.value))}
                className="flex-1 accent-[#00A884]"
                aria-label="Model size"
              />
              <span className="w-12 text-right tabular-nums font-semibold">{Math.round(scale * 100)}%</span>
              <button type="button" className={btnGhost} onClick={() => setScale(1)} disabled={scale === 1}>
                Default
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              100% = default buddy size (same as Nezuko). Make it bigger or smaller for this model; you can change it later
              in the list above.
            </p>
            {previewUrl && fileCheck?.ok && (
              <div className="relative h-[300px] rounded-lg bg-gradient-to-b from-[#cfe9e1] to-[#f6f6f6] dark:from-[#16302a] dark:to-[#0B141A] overflow-hidden">
                {/* default-size outline for comparison */}
                <div
                  className="absolute bottom-[34px] left-[calc(50%-150px)] border-2 border-dashed border-slate-400/70 rounded-md"
                  style={{ width: 120, height: 156 }}
                  title="Default size"
                />
                <span className="absolute bottom-[196px] left-[calc(50%-150px)] text-[10px] text-slate-500">default</span>
                <div className="absolute bottom-[34px] left-[calc(50%-10px)]" style={{ width: 120 * scale, height: 156 * scale }}>
                  <Suspense fallback={null}>
                    <LazyMateBuddy3D modelUrl={previewUrl} />
                  </Suspense>
                </div>
                <div className="absolute left-0 right-0 bottom-0 h-[34px] bg-white/80 dark:bg-[#202C33] border-t border-slate-300 dark:border-slate-700 text-[10px] text-slate-500 px-3 flex items-center">
                  message box
                </div>
              </div>
            )}
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={isFree} onChange={(e) => setIsFree(e.target.checked)} />
            Free for everyone (no code needed)
          </label>
          <div className="flex justify-end">
            <button type="submit" className={btnPrimary} disabled={saving}>
              <Plus className="w-3.5 h-3.5" /> Add Model
            </button>
          </div>
          {fileCheck && (
            <p
              className={`sm:col-span-2 text-xs ${
                fileCheck.busy ? 'text-slate-500' : fileCheck.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
              }`}
            >
              {fileCheck.message}
            </p>
          )}
          <p className="sm:col-span-2 text-[11px] text-slate-500">
            New models stay hidden from users until they redeem a code for them (unless "Free for everyone" is ticked).
            Just upload any humanoid model — no animation work needed. Best: a <b>.vrm</b> from VRoid Studio / VRoid Hub
            (face expressions + hair physics included). Rigged humanoid <b>.glb</b> files (Mixamo, Blender, VRoid GLB) are
            auto-mapped. One shared animation library (walk, sit on the chat box, wave, dance, sleep, pet reactions…)
            drives every model. Big files are optimized in your browser before upload; models load lazily only for users who
            select them.
          </p>
        </form>
      </div>

      {/* Codes */}
      <div className={card}>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Redeem Codes (share publicly)</h3>
        <form onSubmit={createCode} className="grid gap-3 sm:grid-cols-2">
          <input
            className={`${input} font-mono uppercase`}
            placeholder="Custom code (leave empty = random)"
            value={codeText}
            onChange={(e) => setCodeText(e.target.value.toUpperCase())}
            maxLength={40}
          />
          <input className={input} placeholder="Label (e.g. Eid giveaway)" value={codeLabel} onChange={(e) => setCodeLabel(e.target.value)} maxLength={60} />
          <label className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
            <span>Max uses (0 = unlimited)</span>
            <input type="number" min={0} className={input} value={maxUses} onChange={(e) => setMaxUses(Math.max(0, Number(e.target.value) || 0))} />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
            <span>Expires in days (0 = never)</span>
            <input
              type="number"
              min={0}
              className={input}
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(Math.max(0, Number(e.target.value) || 0))}
            />
          </label>
          <div className="sm:col-span-2 flex flex-wrap gap-2">
            {(data?.models || []).length === 0 && <span className="text-xs text-slate-500">Add a model first.</span>}
            {(data?.models || []).map((m) => {
              const on = codeModels.includes(m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setCodeModels((prev) => (on ? prev.filter((x) => x !== m.id) : [...prev, m.id]))}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${
                    on
                      ? 'bg-[#00A884] border-[#00A884] text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {on && <Check className="w-3 h-3 inline mr-1" />}
                  {m.name}
                </button>
              );
            })}
          </div>
          <div className="sm:col-span-2 flex justify-end">
            <button type="submit" className={btnPrimary} disabled={saving || codeModels.length === 0}>
              <Gift className="w-3.5 h-3.5" /> Create Code
            </button>
          </div>
        </form>

        <div className="overflow-x-auto rounded-xl border border-slate-100 dark:border-slate-800">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-[#0B141A] text-slate-500">
              <tr>
                <th className="text-left px-3 py-2">Code</th>
                <th className="text-left px-3 py-2">Unlocks</th>
                <th className="text-left px-3 py-2">Uses</th>
                <th className="text-left px-3 py-2">Expires</th>
                <th className="text-left px-3 py-2">Status</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-200">
              {(data?.codes || []).map((c) => (
                <tr key={c.id}>
                  <td className="px-3 py-2 font-mono font-semibold whitespace-nowrap">
                    {c.code}
                    {c.label && <span className="block font-sans font-normal text-slate-500">{c.label}</span>}
                  </td>
                  <td className="px-3 py-2">{c.modelIds.map(modelName).join(', ')}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {c.uses} / {c.maxUses > 0 ? c.maxUses : '∞'}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {c.expiresAt ? (c.isExpired ? 'Expired' : new Date(c.expiresAt).toLocaleDateString()) : 'Never'}
                  </td>
                  <td className="px-3 py-2">{c.status === 'live' ? (c.isExpired ? 'Expired' : 'Live') : 'Revoked'}</td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        className={btnGhost}
                        onClick={() => {
                          void navigator.clipboard?.writeText(c.code).then(
                            () => showToast('Code copied.', 'success'),
                            () => undefined
                          );
                        }}
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        className={btnGhost}
                        onClick={() => void setCodeStatus(c, c.status === 'live' ? 'revoked' : 'live')}
                        title={c.status === 'live' ? 'Revoke' : 'Re-activate'}
                      >
                        {c.status === 'live' ? <Ban className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
                      </button>
                      <button type="button" className={`${btnGhost} text-red-600 dark:text-red-400`} onClick={() => void deleteCode(c)}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {!loading && (data?.codes.length || 0) === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-3 text-slate-500">
                    No codes yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Per-user access: revoke any buddy (except Nezuko) from one user */}
      <AdminBuddyUserAccess />
    </div>
  );
}
