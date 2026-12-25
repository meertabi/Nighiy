import React from 'react';
import { BellOff, Bookmark, Check, CheckCheck, Heart, Lock, Pin, ShieldAlert } from 'lucide-react';
import type { VerificationBadge } from '../types/index.ts';
import { Avatar } from './Avatar.tsx';
import { GroupAvatar } from './GroupDialogs.tsx';
import { RichEmojiText } from './RichEmojiText.tsx';
import { SwipeableChatRow } from './SwipeableChatRow.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import { CreatorBadge, CreatorName } from './CreatorName.tsx';

export interface ConversationRowProps {
  id: string;
  displayName: string;
  username: string;
  avatarUrl: string | null;
  verificationBadge: VerificationBadge;
  /** Creator account: gold animated name, avatar ring and "creator" chip. */
  isCreator?: boolean;
  isSelf: boolean;
  isGroup: boolean;
  isOnline: boolean;
  isSelected: boolean;
  isChecked: boolean;
  selectChatsMode: boolean;
  isTyping: boolean;
  isLockedHidden: boolean;
  isUnread: boolean;
  unreadCount: number;
  isMarkedUnread: boolean;
  isMuted: boolean;
  isFavorite: boolean;
  isPinned: boolean;
  isArchived: boolean;
  openSide: 'none' | 'left' | 'right';
  showLastTicks: boolean;
  lastTickState: 'none' | 'sent' | 'delivered' | 'read';
  lastTimestamp: string;
  lastPreviewText: string;
  lastSenderPrefix: string;
  hasLastMessage: boolean;
  lastDeleted: boolean;
  /** R54 Task 7: unsent draft text displayed in red above the last message preview. */
  draftText?: string;
  /** R54 Task 3: peer identity key changed since last verification. */
  safetyChanged?: boolean;
  onOpen: (convId: string) => void;
  onToggleSelect: (convId: string) => void;
  onSwipeSideChange: (convId: string, side: 'none' | 'left' | 'right') => void;
  onOpenMore: (convId: string) => void;
  onToggleArchive: (convId: string) => void;
  onToggleUnread: (convId: string) => void;
  onTogglePin: (convId: string) => void;
  onLongPress: (convId: string) => void;
}

function ConversationRowInner({
  id,
  displayName,
  username,
  avatarUrl,
  verificationBadge,
  isCreator = false,
  isSelf,
  isGroup,
  isOnline,
  isSelected,
  isChecked,
  selectChatsMode,
  isTyping,
  isLockedHidden,
  isUnread,
  unreadCount,
  isMarkedUnread,
  isMuted,
  isFavorite,
  isPinned,
  isArchived,
  openSide,
  showLastTicks,
  lastTickState,
  lastTimestamp,
  lastPreviewText,
  lastSenderPrefix,
  hasLastMessage,
  lastDeleted,
  draftText,
  safetyChanged,
  onOpen,
  onToggleSelect,
  onSwipeSideChange,
  onOpenMore,
  onToggleArchive,
  onToggleUnread,
  onTogglePin,
  onLongPress,
}: ConversationRowProps) {
  return (
    <SwipeableChatRow
      openSide={openSide}
      isArchived={isArchived}
      isPinned={isPinned}
      isUnread={isUnread}
      disabled={selectChatsMode}
      onSwipeSideChange={(side) => onSwipeSideChange(id, side)}
      onOpenMore={() => onOpenMore(id)}
      onToggleArchive={() => onToggleArchive(id)}
      onToggleUnread={() => onToggleUnread(id)}
      onTogglePin={() => onTogglePin(id)}
      onLongPress={() => {
        if (!selectChatsMode) onLongPress(id);
      }}
    >
      <button
        type="button"
        onClick={() => (selectChatsMode ? onToggleSelect(id) : onOpen(id))}
        className={`w-full px-4 py-3 flex items-center gap-3 text-left transition-colors min-h-[70px] ${
          isSelected && !selectChatsMode
            ? 'bg-black/[0.045] dark:bg-white/[0.08]'
            : isChecked
              ? 'bg-[#21C063]/10'
              : 'hover:bg-black/[0.025] dark:hover:bg-white/[0.04]'
        }`}
      >
        {selectChatsMode && (
          <span
            className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 transition-colors ${
              isChecked
                ? 'bg-[#21C063] border-[#21C063] text-white'
                : 'border-slate-300 dark:border-zinc-600'
            }`}
          >
            {isChecked && <Check className="w-3.5 h-3.5 stroke-[2.7]" />}
          </span>
        )}

        <div className="relative shrink-0">
          {isSelf ? (
            <div className="w-12 h-12 rounded-full bg-[#21C063] text-white flex items-center justify-center shrink-0 shadow-xs">
              <Bookmark className="w-5 h-5" />
            </div>
          ) : isGroup ? (
            <GroupAvatar src={avatarUrl} name={displayName} size="md" />
          ) : (
            <Avatar
              src={avatarUrl}
              name={displayName}
              size="md"
              isOnline={isOnline}
              creator={isCreator}
            />
          )}
          {safetyChanged && !isSelf && (
            <span
              className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-red-600 text-white flex items-center justify-center ring-2 ring-white dark:ring-black"
              title="Security code changed"
              aria-label="Security code changed"
            >
              <ShieldAlert className="w-2.5 h-2.5" />
            </span>
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              {isCreator && !isSelf ? (
                <CreatorName compact className="text-[15px] truncate">
                  {displayName}
                </CreatorName>
              ) : (
                <span className="font-semibold text-[15px] text-slate-900 dark:text-white truncate">
                  {isSelf ? 'Saved Messages' : displayName}
                </span>
              )}
              {isSelf ? (
                <span className="px-1.5 py-0.5 rounded-full bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] text-[10px] font-semibold shrink-0">
                  You
                </span>
              ) : (
                <>
                  {isCreator && <CreatorBadge />}
                  <VerifiedBadge badge={verificationBadge} size="xs" />
                </>
              )}
            </div>
            <span
              className={`text-[11px] font-mono shrink-0 ${
                isUnread
                  ? 'text-[#1DA855] dark:text-[#25D366] font-semibold'
                  : 'text-slate-400 dark:text-zinc-500'
              }`}
            >
              {lastTimestamp}
            </span>
          </div>

          {draftText && draftText.trim() && !isLockedHidden && (
            <p className="text-[12.5px] leading-tight truncate mt-0.5" dir="auto">
              <span className="font-semibold text-red-600 dark:text-red-400">Draft: </span>
              <span className="text-slate-600 dark:text-zinc-300">{draftText.replace(/\s+/g, ' ').trim()}</span>
            </p>
          )}
          <div className="flex items-center justify-between gap-2 mt-0.5">
            <p className="text-[13px] text-slate-500 dark:text-zinc-400 truncate flex items-center gap-1">
              {isLockedHidden ? (
                <span className="inline-flex items-center gap-1 text-slate-500 dark:text-zinc-400">
                  <Lock className="w-3 h-3 text-[#21C063] shrink-0" />
                  Locked chat
                </span>
              ) : isTyping && !isSelf ? (
                <span className="text-[#1DA855] dark:text-[#25D366] font-medium">typing...</span>
              ) : lastDeleted ? (
                <span>&nbsp;</span>
              ) : hasLastMessage ? (
                <>
                  {showLastTicks && (
                    <span className="inline-flex shrink-0">
                      {lastTickState === 'read' ? (
                        <CheckCheck className="w-3.5 h-3.5 text-sky-500 dark:text-sky-400" />
                      ) : lastTickState === 'delivered' ? (
                        <CheckCheck className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500" />
                      ) : (
                        <Check className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500" />
                      )}
                    </span>
                  )}
                  <span className="truncate">
                    {isGroup && lastSenderPrefix && (
                      <span className="font-medium text-slate-600 dark:text-zinc-300">
                        {lastSenderPrefix}:{' '}
                      </span>
                    )}
                    <RichEmojiText text={lastPreviewText} size="sm" plainLinks />
                  </span>
                </>
              ) : isSelf ? (
                'Message yourself · Notes & files'
              ) : (
                `@${username}`
              )}
            </p>

            <div className="flex items-center gap-1.5 shrink-0">
              {isMuted && (
                <BellOff className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500" aria-label="Muted" />
              )}
              {isFavorite && (
                <Heart className="w-3 h-3 text-rose-500 fill-rose-500" aria-label="Favorite" />
              )}
              {isPinned && (
                <Pin className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500" aria-label="Pinned" />
              )}
              {unreadCount > 0 ? (
                <span className="px-1.5 min-w-[20px] h-5 rounded-full bg-[#21C063] text-white text-[11px] font-mono font-bold flex items-center justify-center">
                  {unreadCount}
                </span>
              ) : isMarkedUnread ? (
                <span className="w-3 h-3 rounded-full bg-[#21C063] shrink-0" aria-label="Marked unread" />
              ) : null}
            </div>
          </div>
        </div>
      </button>
    </SwipeableChatRow>
  );
}

export const ConversationRow = React.memo(ConversationRowInner);
