/**
 * Round 36: group chat sheets - "New group" (pick people + name) and "Group info" (members, admins,
 * add / remove, rename, photo, leave). All key handling lives in lib/groupApi.ts.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  Camera,
  Check,
  Copy,
  Crown,
  Languages,
  Link2,
  Link2Off,
  Loader2,
  RefreshCw,
  Share2,
  LogOut,
  Megaphone,
  Pencil,
  Search,
  ShieldCheck,
  ShieldOff,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type { ConversationSummary, GroupInfo } from '../types/index.ts';
import { sheetFromBottom, scrimFade } from '../lib/motionPresets.ts';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import { Avatar } from './Avatar.tsx';
import { GROUP_MAX_MEMBERS, groupInviteUrl } from '../lib/groupApi.ts';

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function RoleBadge({ owner }: { owner: boolean }) {
  return owner ? (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[10px] font-semibold shrink-0">
      <Crown className="w-3 h-3" /> Owner
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#00A884]/12 text-[#00A884] text-[10px] font-semibold shrink-0">
      <ShieldCheck className="w-3 h-3" /> Admin
    </span>
  );
}

export interface GroupContact {
  id: string;
  displayName: string;
  username: string;
  avatarUrl: string | null;
}

/** People you can add: everyone you have a normal 1-to-1 chat with (not Miko, not blocked). */
export function groupContactsFromConversations(conversations: ConversationSummary[]): GroupContact[] {
  const seen = new Set<string>();
  const out: GroupContact[] = [];
  for (const c of conversations) {
    if (c.isSelfChat || c.isGroup || c.isBlocked) continue;
    const p = c.peer;
    if (!p?.id || p.id === 'companion-miko-001' || p.username === 'miko' || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push({ id: p.id, displayName: p.displayName || p.username, username: p.username, avatarUrl: p.avatarUrl });
  }
  return out.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export function GroupAvatar({
  src,
  name,
  size = 'sm',
}: {
  src?: string | null;
  name: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
}) {
  if (src) return <Avatar src={src} name={name} size={size} />;
  const cls =
    size === 'xl'
      ? 'w-24 h-24'
      : size === 'lg'
        ? 'w-16 h-16'
        : size === 'md'
          ? 'w-11 h-11'
          : size === 'xs'
            ? 'w-7 h-7'
            : 'w-9 h-9';
  const icon = size === 'xl' ? 'w-10 h-10' : size === 'lg' ? 'w-7 h-7' : size === 'md' ? 'w-5 h-5' : 'w-4 h-4';
  return (
    <div
      className={`${cls} rounded-full bg-gradient-to-br from-[#21C063] to-[#00A884] text-white flex items-center justify-center shrink-0`}
      aria-label={name}
    >
      <Users className={icon} />
    </div>
  );
}

function Sheet({
  open,
  label,
  backKey,
  onClose,
  children,
}: {
  open: boolean;
  label: string;
  backKey: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useBackHandler(backKey, open, onClose);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key={backKey}
          {...scrimFade(0.55)}
          transition={{ duration: 0.12 }}
          className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center sm:p-4"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label={label}
          data-no-tab-swipe="true"
        >
          <motion.div
            {...sheetFromBottom}
            className="w-full sm:max-w-md max-h-[90dvh] flex flex-col rounded-t-[28px] sm:rounded-[28px] ios-glass-sheet text-slate-900 dark:text-white pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pb-1 flex justify-center sm:hidden">
              <div className="w-9 h-1 rounded-full bg-slate-300 dark:bg-zinc-600" />
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}

function PeoplePicker({
  contacts,
  selected,
  onToggle,
  maxSelectable,
  disabled,
}: {
  contacts: GroupContact[];
  selected: string[];
  onToggle: (id: string) => void;
  maxSelectable: number;
  disabled?: boolean;
}) {
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return contacts;
    return contacts.filter((c) => c.displayName.toLowerCase().includes(s) || c.username.toLowerCase().includes(s));
  }, [contacts, q]);
  const full = selected.length >= maxSelectable;
  return (
    <>
      <div className="px-4 pb-2">
        <div className="flex items-center gap-2 px-3 h-10 rounded-xl bg-black/[0.05] dark:bg-white/[0.08]">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search people"
            className="flex-1 min-w-0 bg-transparent text-sm focus:outline-none placeholder:text-slate-400"
          />
          {q && (
            <button type="button" onClick={() => setQ('')} className="p-0.5 text-slate-400 hover:text-slate-600">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <p className="mt-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
          {selected.length} selected · up to {GROUP_MAX_MEMBERS} members including you
        </p>
      </div>
      <div className="flex-1 min-h-[160px] overflow-y-auto overscroll-contain px-2 p2p-scroll">
        {list.length === 0 ? (
          <p className="text-center text-sm text-slate-500 dark:text-zinc-400 py-10 px-6">
            {contacts.length === 0
              ? 'Start a 1-to-1 chat with someone first, then you can add them to a group.'
              : 'Nobody found.'}
          </p>
        ) : (
          list.map((c) => {
            const isSel = selected.includes(c.id);
            const blocked = !isSel && full;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onToggle(c.id)}
                disabled={disabled || blocked}
                aria-pressed={isSel}
                className={`w-full flex items-center gap-3 px-2.5 py-2 rounded-2xl text-left transition-colors ${
                  isSel ? 'bg-[#00A884]/10' : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                } disabled:opacity-50 disabled:cursor-default`}
              >
                <Avatar src={c.avatarUrl} name={c.displayName} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold truncate">{c.displayName}</p>
                  <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">@{c.username}</p>
                </div>
                <span
                  className={`w-[22px] h-[22px] rounded-full border-2 flex items-center justify-center shrink-0 transition-all duration-150 ${
                    isSel
                      ? 'bg-[#00A884] border-[#00A884] text-white'
                      : 'border-slate-300 dark:border-zinc-600 text-transparent'
                  }`}
                >
                  <Check className="w-3.5 h-3.5" strokeWidth={3} />
                </span>
              </button>
            );
          })
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------------------------------------- New group

export function CreateGroupSheet({
  open,
  contacts,
  onClose,
  onCreate,
}: {
  open: boolean;
  contacts: GroupContact[];
  onClose: () => void;
  onCreate: (name: string, memberIds: string[]) => Promise<void>;
}) {
  const [step, setStep] = useState<'people' | 'name'>('people');
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setStep('people');
      setSelected([]);
      setName('');
      setBusy(false);
      setError('');
    }
  }, [open]);

  const close = () => {
    if (!busy) onClose();
  };

  const submit = async () => {
    if (busy) return;
    const n = name.trim();
    if (!n) {
      setError('Give the group a name.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onCreate(n, selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create the group.');
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} label="New group" backKey="create-group-sheet" onClose={close}>
      <div className="px-4 pt-1 pb-2 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Users className="w-5 h-5 text-[#00A884] shrink-0" />
          <h3 className="text-base font-display font-semibold truncate">
            {step === 'people' ? 'New group · add people' : 'New group · name'}
          </h3>
        </div>
        <button
          type="button"
          onClick={close}
          aria-label="Close"
          className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {step === 'people' ? (
        <>
          <PeoplePicker
            contacts={contacts}
            selected={selected}
            maxSelectable={GROUP_MAX_MEMBERS - 1}
            onToggle={(id) =>
              setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
            }
          />
          <div className="px-4 pt-3">
            <button
              type="button"
              disabled={selected.length === 0}
              onClick={() => setStep('name')}
              className="w-full h-11 rounded-full bg-[#00A884] text-white text-sm font-semibold disabled:opacity-40 active:scale-[0.99] transition-transform"
            >
              Next
            </button>
          </div>
        </>
      ) : (
        <div className="px-4 pb-1 flex flex-col gap-3">
          <div className="flex items-center gap-3 pt-2">
            <GroupAvatar name={name || 'Group'} size="md" />
            <input
              autoFocus
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit();
              }}
              placeholder="Group name"
              className="flex-1 min-w-0 h-11 px-3 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] text-sm focus:outline-none"
            />
          </div>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            {selected.length + 1} members · messages, photos and files are end-to-end encrypted. You can add a
            group photo from Group info.
          </p>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <div className="flex gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => setStep('people')}
              className="flex-1 h-11 rounded-full ios-glass-btn text-sm font-semibold disabled:opacity-40"
            >
              Back
            </button>
            <button
              type="button"
              disabled={busy || !name.trim()}
              onClick={() => void submit()}
              className="flex-[2] h-11 rounded-full bg-[#00A884] text-white text-sm font-semibold disabled:opacity-40 flex items-center justify-center gap-2"
            >
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}
              Create group
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------------------------------------- Group info

export function GroupInfoSheet({
  open,
  group,
  conversationId,
  currentUserId,
  contacts,
  onClose,
  onAddMembers,
  onRemoveMember,
  onToggleAdmin,
  onRename,
  onPhoto,
  onLeave,
  onMessageMember,
  onInvite,
  onApproveRequests,
  onDeclineRequest,
  onNotice,
  onSaveWelcome,
  translateEntireChat = false,
  onToggleTranslateEntireChat,
}: {
  open: boolean;
  group: GroupInfo | null;
  conversationId: string;
  currentUserId: string;
  contacts: GroupContact[];
  onClose: () => void;
  onAddMembers: (ids: string[]) => Promise<void>;
  onRemoveMember: (id: string) => Promise<void>;
  onToggleAdmin: (id: string, admin: boolean) => Promise<void>;
  onRename: (name: string) => Promise<void>;
  onPhoto: (file: File) => Promise<void>;
  onLeave: () => Promise<void>;
  onMessageMember?: (id: string) => void;
  /** Round 41: invite link (admins). */
  onInvite?: (action: 'reset' | 'revoke' | 'approval', approveJoins?: boolean) => Promise<void>;
  onApproveRequests?: (ids: string[]) => Promise<void>;
  onDeclineRequest?: (id: string) => Promise<void>;
  onNotice?: (text: string) => void;
  /** Round 43: admins save the welcome message ('' = off). */
  onSaveWelcome?: (text: string) => Promise<void>;
  translateEntireChat?: boolean;
  onToggleTranslateEntireChat?: () => void;
}) {
  const [mode, setMode] = useState<'info' | 'add'>('info');
  const [welcomeDraft, setWelcomeDraft] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [addSel, setAddSel] = useState<string[]>([]);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState<'reset' | 'revoke' | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setMode('info');
      setBusyId(null);
      setError('');
      setEditingName(false);
      setAddSel([]);
      setMenuFor(null);
      setConfirmLeave(false);
      setConfirmRevoke(null);
      setWelcomeDraft(null);
    }
  }, [open, conversationId]);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusyId(null);
    }
  };

  const isAdmin = Boolean(group?.isAdmin);
  const isOwner = Boolean(group?.isOwner);
  const pending = isAdmin ? group?.pending || [] : [];
  const inviteUrl = group?.invite?.token ? groupInviteUrl(group.invite.token) : '';
  const memberIds = new Set((group?.members || []).map((m) => m.id));
  const addable = contacts.filter((c) => !memberIds.has(c.id));
  const roomLeft = Math.max(0, GROUP_MAX_MEMBERS - (group?.members.length || 0));
  const close = () => {
    if (mode === 'add') {
      setMode('info');
      return;
    }
    onClose();
  };

  return (
    <Sheet open={open && Boolean(group)} label="Group info" backKey="group-info-sheet" onClose={close}>
      {group && (
        <>
          <div className="px-4 pt-1 pb-2 flex items-center justify-between gap-3">
            <h3 className="text-base font-display font-semibold truncate">
              {mode === 'add' ? 'Add people' : 'Group info'}
            </h3>
            <button
              type="button"
              onClick={close}
              aria-label="Close"
              className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {mode === 'add' ? (
            <>
              <PeoplePicker
                contacts={addable}
                selected={addSel}
                maxSelectable={roomLeft}
                disabled={busyId === 'add'}
                onToggle={(id) => setAddSel((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))}
              />
              {error && <p className="px-4 pt-2 text-xs text-red-500">{error}</p>}
              <div className="px-4 pt-3">
                <button
                  type="button"
                  disabled={addSel.length === 0 || busyId === 'add'}
                  onClick={() =>
                    void run('add', async () => {
                      await onAddMembers(addSel);
                      setAddSel([]);
                      setMode('info');
                    })
                  }
                  className="w-full h-11 rounded-full bg-[#00A884] text-white text-sm font-semibold disabled:opacity-40 flex items-center justify-center gap-2"
                >
                  {busyId === 'add' && <Loader2 className="w-4 h-4 animate-spin" />}
                  Add {addSel.length || ''} to group
                </button>
              </div>
            </>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p2p-scroll">
              <div className="px-4 pt-2 pb-4 flex flex-col items-center text-center gap-2">
                <div className="relative">
                  <GroupAvatar src={group.avatarUrl} name={group.name} size="xl" />
                  {isAdmin && (
                    <>
                      <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        disabled={busyId === 'photo'}
                        aria-label="Change group photo"
                        className="absolute -bottom-1 -right-1 w-9 h-9 rounded-full bg-[#00A884] text-white flex items-center justify-center shadow-lg"
                      >
                        {busyId === 'photo' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
                      </button>
                      <input
                        ref={fileRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          if (f) void run('photo', () => onPhoto(f));
                        }}
                      />
                    </>
                  )}
                </div>
                {editingName ? (
                  <div className="flex items-center gap-2 w-full max-w-xs">
                    <input
                      autoFocus
                      value={nameDraft}
                      maxLength={60}
                      onChange={(e) => setNameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && nameDraft.trim()) {
                          void run('name', async () => {
                            await onRename(nameDraft);
                            setEditingName(false);
                          });
                        }
                      }}
                      className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] text-sm focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={!nameDraft.trim() || busyId === 'name'}
                      onClick={() =>
                        void run('name', async () => {
                          await onRename(nameDraft);
                          setEditingName(false);
                        })
                      }
                      className="w-10 h-10 rounded-full bg-[#00A884] text-white flex items-center justify-center disabled:opacity-40"
                      aria-label="Save name"
                    >
                      {busyId === 'name' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <h4 className="text-lg font-display font-semibold">{group.name}</h4>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          setNameDraft(group.name);
                          setEditingName(true);
                        }}
                        aria-label="Rename group"
                        className="w-7 h-7 rounded-full flex items-center justify-center text-slate-500 hover:bg-black/5 dark:hover:bg-white/10"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Group · {group.members.length} of {GROUP_MAX_MEMBERS} members · end-to-end encrypted
                </p>
              </div>

              {error && <p className="px-4 pb-2 text-xs text-red-500 text-center">{error}</p>}

              <div className="px-2">
                {onToggleTranslateEntireChat && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={translateEntireChat}
                    onClick={onToggleTranslateEntireChat}
                    className="w-full flex items-center justify-between gap-3 px-2.5 py-2.5 mb-1 rounded-2xl text-left hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <span className="w-9 h-9 rounded-full bg-[#00A884]/15 text-[#00A884] flex items-center justify-center shrink-0">
                        <Languages className="w-4 h-4" />
                      </span>
                      <span className="text-sm font-semibold">Translate Entire Chat</span>
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-xs font-semibold shrink-0 ${
                        translateEntireChat
                          ? 'bg-[#21C063] text-white'
                          : 'bg-slate-200 dark:bg-zinc-700 text-slate-600 dark:text-zinc-300'
                      }`}
                    >
                      {translateEntireChat ? 'On' : 'Off'}
                    </span>
                  </button>
                )}
                {isAdmin && roomLeft > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setError('');
                      setMode('add');
                    }}
                    className="w-full flex items-center gap-3 px-2.5 py-2.5 rounded-2xl text-left hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                  >
                    <span className="w-9 h-9 rounded-full bg-[#00A884]/15 text-[#00A884] flex items-center justify-center">
                      <UserPlus className="w-4 h-4" />
                    </span>
                    <span className="text-sm font-semibold text-[#00A884]">Add people</span>
                  </button>
                )}

                {isAdmin && onInvite && (
                  <div className="mx-0.5 my-1.5 p-3 rounded-2xl bg-black/[0.035] dark:bg-white/[0.05]" data-group-invite="true">
                    <div className="flex items-center gap-2.5">
                      <span className="w-9 h-9 rounded-full bg-[#00A884]/15 text-[#00A884] flex items-center justify-center shrink-0">
                        <Link2 className="w-4 h-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold">Invite link</p>
                        <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate" data-invite-url={inviteUrl || undefined}>
                          {inviteUrl ? inviteUrl.replace(/^https?:\/\//, '') : 'Anyone with the link can ask to join'}
                        </p>
                      </div>
                      {busyId === 'invite' && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
                    </div>
                    {inviteUrl ? (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await copyToClipboard(inviteUrl);
                            onNotice?.(ok ? 'Invite link copied.' : 'Could not copy the link.');
                          }}
                          className="px-3 h-8 rounded-full ios-glass-btn text-xs font-semibold inline-flex items-center gap-1"
                        >
                          <Copy className="w-3.5 h-3.5" /> Copy
                        </button>
                        {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.share({ title: group.name, text: `Join “${group.name}” on p2p chats`, url: inviteUrl }).catch(() => {});
                            }}
                            className="px-3 h-8 rounded-full ios-glass-btn text-xs font-semibold inline-flex items-center gap-1"
                          >
                            <Share2 className="w-3.5 h-3.5" /> Share
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyId !== null}
                          onClick={() => setConfirmRevoke('reset')}
                          className="px-3 h-8 rounded-full ios-glass-btn text-xs font-semibold inline-flex items-center gap-1"
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Reset link
                        </button>
                        <button
                          type="button"
                          disabled={busyId !== null}
                          onClick={() => setConfirmRevoke('revoke')}
                          className="px-3 h-8 rounded-full ios-glass-btn text-xs font-semibold text-red-500 inline-flex items-center gap-1"
                        >
                          <Link2Off className="w-3.5 h-3.5" /> Revoke
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={() => void run('invite', () => onInvite('reset'))}
                        className="mt-2.5 w-full h-9 rounded-full bg-[#00A884] text-white text-xs font-semibold disabled:opacity-40"
                      >
                        Create invite link
                      </button>
                    )}
                    {confirmRevoke && (
                      <div className="mt-2.5 rounded-xl bg-red-500/10 p-2.5 flex flex-col gap-2">
                        <p className="text-xs">
                          {confirmRevoke === 'reset'
                            ? 'Reset the link? The current link stops working and a new one is made.'
                            : 'Revoke the link? It stops working for everyone.'}
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmRevoke(null)}
                            className="flex-1 h-8 rounded-full ios-glass-btn text-xs font-semibold"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const action = confirmRevoke;
                              setConfirmRevoke(null);
                              void run('invite', () => onInvite(action));
                            }}
                            className="flex-1 h-8 rounded-full bg-red-500 text-white text-xs font-semibold"
                          >
                            {confirmRevoke === 'reset' ? 'Reset' : 'Revoke'}
                          </button>
                        </div>
                      </div>
                    )}
                    <label className="mt-2.5 flex items-center justify-between gap-3 cursor-pointer select-none">
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold">Approve new members</span>
                        <span className="block text-[11px] text-slate-500 dark:text-zinc-400">
                          {group.approveJoins
                            ? 'An admin approves everyone who opens the link.'
                            : 'People who open the link join automatically.'}
                        </span>
                      </span>
                      <input
                        type="checkbox"
                        className="sr-only peer"
                        checked={Boolean(group.approveJoins)}
                        disabled={busyId !== null}
                        onChange={(e) => {
                          const v = e.target.checked;
                          void run('invite', () => onInvite('approval', v));
                        }}
                      />
                      <span
                        aria-hidden="true"
                        className="relative w-10 h-6 rounded-full bg-black/15 dark:bg-white/20 peer-checked:bg-[#00A884] transition-colors shrink-0 after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-5 after:h-5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-4"
                      />
                    </label>
                  </div>
                )}

                {isAdmin && onSaveWelcome && (
                  // Round 43: "publish box" - only the owner and admins see it (the server sends `welcome`
                  // to admins only). An admin device posts it, with the newcomer's @mention, on every join.
                  <div className="mx-0.5 my-1.5 p-3 rounded-2xl bg-black/[0.035] dark:bg-white/[0.05]" data-group-welcome="true">
                    <div className="flex items-center gap-2.5">
                      <span className="w-9 h-9 rounded-full bg-[#00A884]/15 text-[#00A884] flex items-center justify-center shrink-0">
                        <Megaphone className="w-4 h-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold">Welcome message</p>
                        <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                          {(group.welcome || '').trim() ? 'Sent automatically when someone joins' : 'Off · greet new members automatically'}
                        </p>
                      </div>
                      {busyId === 'welcome' && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
                    </div>
                    {welcomeDraft === null ? (
                      <>
                        {(group.welcome || '').trim() && (
                          <p className="mt-2.5 px-3 py-2 rounded-xl bg-white/70 dark:bg-white/[0.06] text-[13px] whitespace-pre-wrap break-words text-left" data-welcome-preview="true">
                            <span className="text-[#00A884] font-medium">@new_member</span>{' '}
                            {/\{user\}/i.test(group.welcome || '')
                              ? (group.welcome || '').replace(/\{user\}\s*/gi, '')
                              : group.welcome}
                          </p>
                        )}
                        <div className="mt-2.5 flex gap-1.5">
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => setWelcomeDraft(group.welcome || '')}
                            className="flex-1 h-8 rounded-full ios-glass-btn text-xs font-semibold inline-flex items-center justify-center gap-1"
                          >
                            <Pencil className="w-3.5 h-3.5" /> {(group.welcome || '').trim() ? 'Edit' : 'Write message'}
                          </button>
                          {(group.welcome || '').trim() && (
                            <button
                              type="button"
                              disabled={busyId !== null}
                              onClick={() => void run('welcome', () => onSaveWelcome(''))}
                              className="px-3 h-8 rounded-full ios-glass-btn text-xs font-semibold text-red-500"
                            >
                              Turn off
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="mt-2.5 flex flex-col gap-2">
                        <textarea
                          autoFocus
                          value={welcomeDraft}
                          maxLength={500}
                          rows={3}
                          onChange={(e) => setWelcomeDraft(e.target.value)}
                          placeholder="Welcome to the group! Please read the pinned rules."
                          aria-label="Welcome message"
                          className="w-full rounded-xl px-3 py-2 text-sm bg-white dark:bg-white/[0.08] border border-black/10 dark:border-white/10 outline-none focus:border-[#00A884] resize-none"
                        />
                        <p className="text-[11px] text-slate-500 dark:text-zinc-400 text-left">
                          New members are tagged first, e.g. “@sara Welcome…”. Put {'{user}'} where the name should go instead.
                          <span className="float-right tabular-nums">{welcomeDraft.length}/500</span>
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setWelcomeDraft(null)}
                            className="flex-1 h-8 rounded-full ios-glass-btn text-xs font-semibold"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => {
                              const text = welcomeDraft;
                              void run('welcome', async () => {
                                await onSaveWelcome(text.trim());
                                setWelcomeDraft(null);
                              });
                            }}
                            className="flex-1 h-8 rounded-full bg-[#00A884] text-white text-xs font-semibold disabled:opacity-40"
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {pending.length > 0 && (
                  <div className="mx-0.5 my-1.5" data-group-requests="true">
                    <div className="px-2 pb-1 flex items-center justify-between">
                      <p className="text-xs font-semibold text-slate-500 dark:text-zinc-400">
                        Join requests · {pending.length}
                      </p>
                      {pending.length > 1 && onApproveRequests && (
                        <button
                          type="button"
                          disabled={busyId !== null || roomLeft < pending.length}
                          onClick={() => void run('requests', () => onApproveRequests(pending.map((p) => p.id)))}
                          className="text-xs font-semibold text-[#00A884] disabled:opacity-40"
                        >
                          Approve all
                        </button>
                      )}
                    </div>
                    {pending.map((p) => (
                      <div key={p.id} className="flex items-center gap-3 px-2.5 py-2 rounded-2xl">
                        <Avatar src={p.avatarUrl} name={p.displayName} size="sm" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold truncate">{p.displayName}</p>
                          <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">@{p.username}</p>
                        </div>
                        {busyId === `req:${p.id}` || busyId === 'requests' ? (
                          <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
                        ) : (
                          <>
                            {onDeclineRequest && (
                              <button
                                type="button"
                                aria-label={`Decline ${p.displayName}`}
                                disabled={busyId !== null}
                                onClick={() => void run(`req:${p.id}`, () => onDeclineRequest(p.id))}
                                className="w-8 h-8 rounded-full ios-glass-btn text-red-500 flex items-center justify-center"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            )}
                            {onApproveRequests && (
                              <button
                                type="button"
                                aria-label={`Approve ${p.displayName}`}
                                disabled={busyId !== null || roomLeft < 1}
                                onClick={() => void run(`req:${p.id}`, () => onApproveRequests([p.id]))}
                                className="w-8 h-8 rounded-full bg-[#00A884] text-white flex items-center justify-center disabled:opacity-40"
                              >
                                <Check className="w-4 h-4" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {group.members.map((m) => {
                  const isMe = m.id === currentUserId;
                  // Telegram rules: the owner manages everyone; admins manage regular members only;
                  // only the owner appoints / dismisses admins. Nobody can touch the owner.
                  const canRemove = !isMe && !m.isOwner && (isOwner || (isAdmin && !m.isAdmin));
                  const canToggleAdmin = !isMe && !m.isOwner && isOwner;
                  const canManage = canRemove || canToggleAdmin;
                  return (
                    <div key={m.id} className="relative">
                      <button
                        type="button"
                        onClick={() => {
                          if (canManage || (!isMe && onMessageMember)) setMenuFor((v) => (v === m.id ? null : m.id));
                        }}
                        className="w-full flex items-center gap-3 px-2.5 py-2 rounded-2xl text-left hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                      >
                        <Avatar src={m.avatarUrl} name={m.displayName} size="sm" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold truncate">{isMe ? 'You' : m.displayName}</p>
                          <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">@{m.username}</p>
                        </div>
                        {(m.isOwner || m.isAdmin) && <RoleBadge owner={Boolean(m.isOwner)} />}
                        {busyId === m.id && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
                      </button>
                      {menuFor === m.id && (
                        <div className="mx-3 mb-2 p-1.5 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] flex flex-wrap gap-1.5">
                          {!isMe && onMessageMember && (
                            <button
                              type="button"
                              onClick={() => {
                                setMenuFor(null);
                                onMessageMember(m.id);
                              }}
                              className="px-3 h-8 rounded-full ios-glass-btn text-xs font-semibold"
                            >
                              Message
                            </button>
                          )}
                          {canToggleAdmin && (
                            <button
                              type="button"
                              disabled={busyId !== null}
                              onClick={() => {
                                setMenuFor(null);
                                void run(m.id, () => onToggleAdmin(m.id, !m.isAdmin));
                              }}
                              className="px-3 h-8 rounded-full ios-glass-btn text-xs font-semibold inline-flex items-center gap-1"
                            >
                              {m.isAdmin ? <ShieldOff className="w-3.5 h-3.5" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                              {m.isAdmin ? 'Remove admin' : 'Make admin'}
                            </button>
                          )}
                          {canRemove && (
                            <button
                              type="button"
                              disabled={busyId !== null}
                              onClick={() => {
                                setMenuFor(null);
                                void run(m.id, () => onRemoveMember(m.id));
                              }}
                              className="px-3 h-8 rounded-full ios-glass-btn text-xs font-semibold text-red-500 inline-flex items-center gap-1"
                            >
                              <UserMinus className="w-3.5 h-3.5" /> Remove
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="px-4 pt-3 pb-1">
                {confirmLeave ? (
                  <div className="rounded-2xl bg-red-500/10 p-3 flex flex-col gap-2">
                    <p className="text-sm">Leave “{group.name}”? You will stop receiving its messages.</p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmLeave(false)}
                        disabled={busyId === 'leave'}
                        className="flex-1 h-10 rounded-full ios-glass-btn text-sm font-semibold"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void run('leave', onLeave)}
                        disabled={busyId === 'leave'}
                        className="flex-1 h-10 rounded-full bg-red-500 text-white text-sm font-semibold flex items-center justify-center gap-2"
                      >
                        {busyId === 'leave' && <Loader2 className="w-4 h-4 animate-spin" />}
                        Leave
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmLeave(true)}
                    className="w-full h-11 rounded-full ios-glass-btn text-red-500 text-sm font-semibold inline-flex items-center justify-center gap-2"
                  >
                    <LogOut className="w-4 h-4" /> Leave group
                  </button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
