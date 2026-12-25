import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { viewSwap } from '../lib/motionPresets.ts';
import { useLiquidGlassPref } from '../lib/liquidGlass.ts';
import { openMediaViewer, type ViewerMediaItem } from '../lib/mediaViewer.ts';
import {
  fetchDecryptedAttachment,
  newLocalAttachmentId,
  peekDecryptedAttachment,
  pinLocalAttachment,
  rememberDecryptedAttachment,
  unpinLocalAttachment,
} from '../lib/attachmentMedia.ts';
import {
  clearOutgoingView,
  registerOutgoingHandlers,
  setOutgoingView,
} from '../lib/outgoingMedia.ts';
import { getOfflineCachePrefs } from '../lib/offlineStore.ts';
import { prefetchChatVideos } from '../lib/offlinePrefetch.ts';
import { buildMediaInfo, readMediaInfo, type MediaInfo } from '../lib/mediaLayout.ts';
import { MediaViewerHost } from './MediaViewerHost.tsx';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BadgeCheck,
  Bell,
  BellOff,
  BookOpen,
  Bookmark,
  Calculator,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardCopy,
  Copy,
  Crown,
  Download,
  Edit3,
  Droplets,
  LayoutGrid,
  Eye,
  EyeOff,
  FileText,
  Flag,
  Heart,
  ListChecks,
  Loader2,
  Lock,
  MailCheck,
  MessageSquarePlus,
  Moon,
  MoreHorizontal,
  MoreVertical,
  Paperclip,
  Pause,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Pin,
  PinOff,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  Smile,
  Keyboard,
  Sparkles,
  Sun,
  Timer,
  Trash2,
  UserCheck,
  UserX,
  Users,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import type {
  CallLogItem,
  ChatThemeId,
  ConversationSummary,
  EncryptedAttachmentMeta,
  EncryptedMessage,
  ExclusiveEmojiItem,
  MessageReaction,
  MikoCallStatus,
  UserStorageStatus,
  VerificationBadge,
  GroupMember,
} from '../types/index.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useCalls } from '../context/CallContext.tsx';
import { useTheme } from '../context/ThemeContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest } from '../lib/api.ts';
import { autoKeepPendingMedia } from '../lib/mediaKeeper.ts';
import {
  buildMessageDecryptCacheKey,
  computeSafetyNumber,
  decryptTextFromPeer,
  encryptTextForPeer,
  getCachedDecryptedMessage,
  purgeDecryptedMessageCache,
  setCachedDecryptedMessage,
} from '../lib/crypto.ts';
import {
  loadPlaintextBatch,
  purgePlaintextMessage,
  savePlaintext,
} from '../lib/plaintextStore.ts';
import { getCachedTranslation, translateMessage } from '../lib/messageTranslate.ts';
import {
  DEFAULT_TRANSLATION_SETTINGS,
  detectMessageLanguageCached,
  fetchChatTranslate,
  fetchTranslationSettings,
  readCachedChatTranslate,
  readCachedTranslationSettings,
  saveChatTranslate,
  subscribeTranslationSettings,
  type TranslationSettings,
} from '../lib/translationPrefs.ts';
import { getLanguageByCode } from '../../shared/languages.ts';
import { searchLocalMessages } from '../lib/searchIndex.ts';
import {
  ensureWebPushSubscribed,
  getNotificationPermission,
  isNotificationSoundEnabled,
  isNotificationSupported,
  playIncomingMessageTone,
  setNotificationSoundEnabled,
  showIncomingBrowserNotification,
} from '../lib/notifications.ts';
import {
  enqueueOutboxMessage,
  enforceOfflineCacheLimits,
  listOutboxMessages,
  loadCachedConversationCalls,
  loadCachedConversations,
  loadCachedMessages,
  removeCachedConversationData,
  removeCachedMessage,
  removeOutboxMessage,
  saveCachedConversationCalls,
  saveCachedConversations,
  saveCachedMessages,
  requestPersistentLocalStorage,
} from '../lib/offlineStore.ts';
import { getClientPlatform } from '../lib/platform.ts';
import { ResumableEncryptedUploader } from '../lib/upload.ts';
import {
  readCachedConversationsList,
  removeBlockedPeerFromBootCache,
  writeBootConversations,
  writeCachedConversationsList,
} from '../lib/shellCache.ts';
import {
  classifyMediaCategory,
  formatChatTimestamp,
  formatFileSize,
  formatRelativeLastSeen,
  validateUploadFile,
} from '../lib/validation.ts';
import { formatCallDuration } from '../lib/callHelpers.ts';
import { AITranslateStudio } from './AITranslateStudio.tsx';
import { resumeAllDeviceUploads } from '../lib/deviceBookUpload.ts';
import { Avatar } from './Avatar.tsx';
import { BrandLogo } from './BrandLogo.tsx';
import { ChatLockModal } from './ChatLockModal.tsx';
import { ChatMoreSheet } from './ChatMoreSheet.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { ContactPopupMenu, formatDisappearingShort } from './ContactPopupMenu.tsx';
import { IosChatContextMenu } from './IosChatContextMenu.tsx';
import { IosContactInfoSheet } from './IosContactInfoSheet.tsx';
import { IosNewChatSheet } from './IosNewChatSheet.tsx';
import {
  CreateGroupSheet,
  GroupAvatar,
  GroupInfoSheet,
  groupContactsFromConversations,
} from './GroupDialogs.tsx';
import {
  addGroupMembers,
  approveJoinRequests,
  buildWelcomeText,
  setGroupWelcome,
  type AddMembersResult,
  createGroup,
  declineJoinRequest,
  extractMentionIds,
  fetchGroup,
  manageGroupInvite,
  removeGroupMember,
  renameGroup,
  setGroupAdmin,
  uploadGroupPhoto,
} from '../lib/groupApi.ts';
import {
  MentionSuggestions,
  applyMention,
  filterMentionCandidates,
  findMentionQuery,
  type MentionQuery,
} from './MentionSuggestions.tsx';
import { CommandSuggestions } from './CommandSuggestions.tsx';
import { findMikoCommandSuggestions, type MikoCommand } from '../lib/mikoCommands.ts';
import { IosSettingsSheet } from './IosSettingsSheet.tsx';
import { IosYouTab } from './IosYouTab.tsx';
import { LiquidGlassDock, type SidebarTabId } from './LiquidGlassDock.tsx';
import { nextAppMode, useAppMode } from '../lib/appMode.ts';
import { startIdlePreload } from '../lib/idlePreload.ts';
import {
  containsExclusiveShortcode,
  fetchExclusiveCatalog,
  formatTextForPlainNotification,
  setExclusiveCatalogFromWs,
} from '../lib/exclusiveEmojis.ts';
import { EmojiPicker } from './EmojiPicker.tsx';
import { StickerPackSheetHost } from './StickerPackSheet.tsx';
import { StickerMaker } from './StickerMaker.tsx';
import {
  applyMikoPackOps,
  buildNotoStickerText,
  buildPackStickerText,
  customStickerFileName,
  saveMySticker,
  setStickerOwner,
  stickerAwareText,
  type PackStickerFormat,
} from '../lib/stickers.ts';
import { MediaLinksDocsModal } from './MediaLinksDocsModal.tsx';
import { MessageBubble } from './MessageBubble.tsx';
import { ForwardMessageModal, type ForwardProgressState } from './ForwardMessageModal.tsx';
import {
  MAX_FORWARD_TARGETS,
  addForwardMark,
  decryptAttachmentForForward,
  isFrequentlyForwarded,
  nextForwardHops,
  stripForwardMark,
  withForwardInfo,
} from '../lib/forwarding.ts';
import { MikoVoiceCallModal } from './MikoVoiceCallModal.tsx';
import { P2PBuddyChitanda } from './P2PBuddyChitanda.tsx';
import { MENTION_TAP_EVENT, RichEmojiText } from './RichEmojiText.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { SaleCalculator } from './SaleCalculator.tsx';
import { OPEN_BOOKS_EVENT, takePendingImport } from '../lib/books/bookSync.ts';
import { MessageRequestsFolder } from './MessageRequestsPanel.tsx';
import { SafetyChangeBanner } from './SafetyChangeBanner.tsx';
import { ThreadRecapSheet } from './ThreadRecapSheet.tsx';
import { ReplyCoachBar } from './ReplyCoachBar.tsx';
import {
  clearChatDraft,
  getChatDraft,
  setChatDraft,
  useAllChatDrafts,
} from '../lib/drafts.ts';
import {
  getSafetyRecord,
  observePeerIdentityKey,
  type SafetyRecord,
} from '../lib/safetyAlerts.ts';
import {
  getLargeFileThresholdBytes as fetchLargeFileConfig,
  uploadLargeFileDirectToB2,
} from '../lib/largeUpload.ts';

const P2PBooks = React.lazy(() => import('./books/P2PBooks.tsx'));
const MediaEditorModal = React.lazy(() => import('./MediaEditorModal.tsx'));
import { ConversationRow } from './ConversationRow.tsx';
import { type ChatRowSwipeSide } from './SwipeableChatRow.tsx';
import { exportChat, type ExportChatProgress, type ExportFormat } from '../lib/exportChat.ts';
import { haptic } from '../lib/nativeAndroid.ts';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import { CreatorBadge, CreatorName } from './CreatorName.tsx';
import { isCreatorUser } from '../lib/creator.ts';
import {
  setBuddyAnimationFrequency,
  setBuddyEnabled,
  setBuddyHidden,
  useBuddyPrefs,
  type BuddyAnimationFrequency,
} from '../lib/p2pBuddyPrefs.ts';
import { dispatchBuddyEmotion, type BuddyEmotion } from '../types/buddy.ts';
import { fetchBuddyModels } from '../lib/buddyModels.ts';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import { useRegisterBottomInset } from '../context/LayoutInsetsContext.tsx';
import {
  GROUP_KEYS_EVENT,
  getGroupInfo,
  getGroupKeysForSenderKey,
  getGroupPrivateKeys,
  getGroupSendKeys,
  isGroupConversationId,
  syncGroupKeysFromConversations,
  pruneGroupKeys,
  forgetGroup,
  waitGroupKeys,
} from '../lib/groupKeys.ts';
import {
  claimTouchGestureOwner,
  findTouchById,
  getTouchGestureOwner,
  isWithinHorizontalEdgeGuard,
  NO_TAB_SWIPE_SELECTOR,
  releaseTouchGestureOwner,
} from '../lib/gestureGuard.ts';

interface ChatWorkspaceProps {
  activeConversationId: string | null;
  onSelectConversation: (id: string | null) => void;
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onBack?: (fallback?: string) => void;
}

const DEFAULT_TITLE = 'p2p chats — Connect. Chat. Share.';

/** Round 36: stable per-member name colour in group bubbles (WhatsApp style). */
const GROUP_NAME_COLORS = ['#00A884', '#E5484D', '#3E63DD', '#F76B15', '#8E4EC6', '#12A594', '#D6409F', '#AB6400'];
function groupSenderColor(userId: string): string {
  let h = 0;
  for (let i = 0; i < userId.length; i += 1) h = (h * 31 + userId.charCodeAt(i)) >>> 0;
  return GROUP_NAME_COLORS[h % GROUP_NAME_COLORS.length];
}

/** R44: id of the "Groups" filter chip (never a valid custom list name). */
const GROUPS_FILTER_ID = '__groups';
/** R45: how many messages of a long on-device history are drawn when a chat opens offline. */
const OFFLINE_OPEN_WINDOW = 80;

// R49: last seen software-keyboard height, so the docked emoji panel opens at exactly the same height
const KB_HEIGHT_KEY = 'p2p_kb_height_v1';
function readKeyboardHeight(): number {
  try {
    const v = Number(localStorage.getItem(KB_HEIGHT_KEY));
    return Number.isFinite(v) && v > 150 ? v : 0;
  } catch {
    return 0;
  }
}
function isPhoneLayout(): boolean {
  if (typeof window === 'undefined') return false;
  return !!window.matchMedia?.('(pointer: coarse)').matches && window.innerWidth < 900;
}

export function ChatWorkspace({
  activeConversationId,
  onSelectConversation,
  onNavigate,
  onBack,
}: ChatWorkspaceProps) {
  const {
    user,
    identityKeys,
    keyHistory,
    platformStatus,
    refreshSession,
    logoutAccount,
    sendWsEvent,
    sendRealtimeTyping,
    sendRealtimeEncryptedMessage,
    syncRealtimeConversations,
    subscribeWs,
    wsConnected,
    realtimeTransport,
  } = useAuth();
  const historicalPrivateKeys = useMemo(
    () => keyHistory.map((k) => k.privateKeyJwk),
    [keyHistory]
  );
  const { theme, toggleTheme } = useTheme();
  const { showToast } = useToast();
  const {
    activeCall,
    callHistory,
    loadingHistory,
    unseenMissedCount,
    startVoiceCall,
    refreshCallHistory,
    clearAllCallHistory,
    markCallsSeen,
    subscribeConversationCallsChanged,
  } = useCalls();

  const buddyPrefs = useBuddyPrefs();
  const buddyFeatureEnabled = platformStatus?.p2pBuddyEnabled === true;

  const [conversations, setConversations] = useState<ConversationSummary[]>(() =>
    readCachedConversationsList(user?.id)
  );
  const [loadingConvs, setLoadingConvs] = useState<boolean>(
    () => readCachedConversationsList(user?.id).length === 0
  );
  const [hasSyncedConvs, setHasSyncedConvs] = useState<boolean>(false);
  const [isOffline, setIsOffline] = useState<boolean>(
    () => typeof navigator !== 'undefined' && !navigator.onLine
  );
  const [convSearch, setConvSearch] = useState('');
  const [sidebarTab, setSidebarTabState] = useState<SidebarTabId>(() => {
    if (typeof window === 'undefined') return 'chats';
    try {
      const saved = window.sessionStorage.getItem('p2p_sidebar_tab');
      if (saved === 'chats' || saved === 'calls' || saved === 'translate' || saved === 'you') {
        return saved;
      }
    } catch {
      // Ignore storage access errors
    }
    return 'chats';
  });
  const [tabDirection, setTabDirection] = useState<number>(1);
  const [inArchivedView, setInArchivedView] = useState(false);
  const [inProfileEditView, setInProfileEditView] = useState(false);
  const [sidebarScrolled, setSidebarScrolled] = useState(false);
  const [newChatOpen, setNewChatOpen] = useState(false);
  // Round 36: group chats
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);
  const groupTypingWhoRef = useRef<Map<string, string>>(new Map());
  const [settingsSheetOpen, setSettingsSheetOpen] = useState(false);
  const [contextMenuConv, setContextMenuConv] = useState<ConversationSummary | null>(null);
  const [contactInfoConv, setContactInfoConv] = useState<ConversationSummary | null>(null);
  const [moreSheetInitialView, setMoreSheetInitialView] = useState<'menu' | 'lists'>('menu');
  const [selectChatsMode, setSelectChatsMode] = useState(false);
  const [selectedConvIds, setSelectedConvIds] = useState<Set<string>>(() => new Set());
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = () => setIsDesktopViewport(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Telegram-style mobile dual-layer parallax between chat list (<aside>) and active chat (<main>).
  // Classes are only applied during the 260–320ms transition and cleared immediately on end so
  // `transform` is `none` at rest (never interferes with visualViewport fixed keyboard positioning).
  const [mobileChatAnim, setMobileChatAnim] = useState<'push' | 'pop' | 'pop-return' | null>(null);
  const prevMobileConvIdRef = useRef<string | null>(activeConversationId);
  const pendingMobilePopNavRef = useRef<boolean>(false);
  const popNavFiredRef = useRef<boolean>(false);
  const mobileChatAnimTimerRef = useRef<number | null>(null);

  const clearMobileChatAnim = useCallback(() => {
    if (mobileChatAnimTimerRef.current !== null) {
      window.clearTimeout(mobileChatAnimTimerRef.current);
      mobileChatAnimTimerRef.current = null;
    }
    setMobileChatAnim(null);
  }, []);

  const finishMobilePopAnim = useCallback(() => {
    if (popNavFiredRef.current || !pendingMobilePopNavRef.current) return;
    popNavFiredRef.current = true;
    if (mobileChatAnimTimerRef.current !== null) {
      window.clearTimeout(mobileChatAnimTimerRef.current);
      mobileChatAnimTimerRef.current = null;
    }
    // Keep `<main>` parked off-screen at 100% until `activeConversationId` flips to null
    // in the effect below, avoiding a 1-frame snap-back or double `<aside>` animation.
    onSelectConversation(null);
    mobileChatAnimTimerRef.current = window.setTimeout(() => {
      mobileChatAnimTimerRef.current = null;
      pendingMobilePopNavRef.current = false;
      popNavFiredRef.current = false;
      setMobileChatAnim(null);
    }, 320);
  }, [onSelectConversation]);

  const handleMobileBackFromChat = useCallback(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (isDesktopViewport || !activeConversationId || prefersReduced || pendingMobilePopNavRef.current) {
      onSelectConversation(null);
      return;
    }
    // Dismiss mobile keyboard smoothly together with the pop transition.
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    pendingMobilePopNavRef.current = true;
    popNavFiredRef.current = false;
    clearMobileChatAnim();
    setMobileChatAnim('pop');
    mobileChatAnimTimerRef.current = window.setTimeout(() => {
      finishMobilePopAnim();
    }, 290);
  }, [activeConversationId, clearMobileChatAnim, finishMobilePopAnim, isDesktopViewport, onSelectConversation]);

  useEffect(() => {
    const prev = prevMobileConvIdRef.current;
    prevMobileConvIdRef.current = activeConversationId;
    if (isDesktopViewport) {
      pendingMobilePopNavRef.current = false;
      popNavFiredRef.current = false;
      clearMobileChatAnim();
      return;
    }
    if (prev === activeConversationId) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      pendingMobilePopNavRef.current = false;
      popNavFiredRef.current = false;
      clearMobileChatAnim();
      return;
    }
    // If navigating back from our own animated pop exit, just clean up without double-animating <aside>.
    if (!activeConversationId && pendingMobilePopNavRef.current) {
      pendingMobilePopNavRef.current = false;
      popNavFiredRef.current = false;
      clearMobileChatAnim();
      return;
    }
    pendingMobilePopNavRef.current = false;
    popNavFiredRef.current = false;
    if (!prev && activeConversationId) {
      clearMobileChatAnim();
      setMobileChatAnim('push');
      mobileChatAnimTimerRef.current = window.setTimeout(() => {
        mobileChatAnimTimerRef.current = null;
        setMobileChatAnim(null);
      }, 360);
    } else if (prev && !activeConversationId) {
      // Hardware/browser Back popped immediately before we could run a delayed exit on <main>.
      clearMobileChatAnim();
      setMobileChatAnim('pop-return');
      mobileChatAnimTimerRef.current = window.setTimeout(() => {
        mobileChatAnimTimerRef.current = null;
        setMobileChatAnim(null);
      }, 300);
    }
  }, [activeConversationId, clearMobileChatAnim, isDesktopViewport]);

  useEffect(() => {
    return () => {
      if (mobileChatAnimTimerRef.current !== null) {
        window.clearTimeout(mobileChatAnimTimerRef.current);
      }
      pendingMobilePopNavRef.current = false;
      popNavFiredRef.current = false;
    };
  }, []);
  // Translate Studio (Round 33): continue uploading books kept on this device, a few seconds after start.
  useEffect(() => {
    const t = window.setTimeout(() => {
      void resumeAllDeviceUploads().catch(() => {});
    }, 6000);
    return () => window.clearTimeout(t);
  }, []);
  const [chatFilter, setChatFilter] = useState<string>('all');
  const [openSwipeState, setOpenSwipeState] = useState<{
    convId: string;
    side: ChatRowSwipeSide;
  } | null>(null);
  const openSwipeConvId = openSwipeState?.convId ?? null;
  const [contactMenuOpen, setContactMenuOpen] = useState(false);
  const [mediaModalOpen, setMediaModalOpen] = useState(false);
  const [saleCalculatorOpen, setSaleCalculatorOpen] = useState(false);
  const [booksOpen, setBooksOpen] = useState(false);
  const [mikoCallConfirmOpen, setMikoCallConfirmOpen] = useState(false);
  const [mikoCallStatus, setMikoCallStatus] = useState<MikoCallStatus | null>(null);
  const [loadingMikoCallStatus, setLoadingMikoCallStatus] = useState(false);
  const [moreSheetConv, setMoreSheetConv] = useState<ConversationSummary | null>(null);
  const [unlockedConvIds, setUnlockedConvIds] = useState<Set<string>>(() => new Set());
  const [hasChatLockPin, setHasChatLockPin] = useState<boolean | null>(null);
  const [lockModalState, setLockModalState] = useState<{
    open: boolean;
    mode: 'setup' | 'verify';
    purpose: 'open_chat' | 'toggle_lock';
    conv: ConversationSummary | null;
  }>({ open: false, mode: 'verify', purpose: 'open_chat', conv: null });
  const sidebarTabTouchRef = useRef<{
    touchId: number;
    x: number;
    y: number;
    axis: 'none' | 'horizontal' | 'vertical';
    ignored: boolean;
  } | null>(null);
  const activeChatEdgeTouchRef = useRef<{
    touchId: number;
    x: number;
    y: number;
  } | null>(null);
  const flushingOutboxRef = useRef(false);
  const [convCalls, setConvCalls] = useState<CallLogItem[]>([]);

  const [messages, setMessages] = useState<EncryptedMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [msgSearchOpen, setMsgSearchOpen] = useState(false);
  const [msgSearchQuery, setMsgSearchQuery] = useState('');
  const [msgSearchIdx, setMsgSearchIdx] = useState(0);
  const [jumpTargetMsgId, setJumpTargetMsgId] = useState<string | null>(null);
  const [cacheVersion, setCacheVersion] = useState(0);
  const [openingSavedChat, setOpeningSavedChat] = useState(false);
  const [translatedMap, setTranslatedMap] = useState<
    Map<string, { text: string; detected: string; to?: string; showOriginal?: boolean; error?: boolean }>
  >(() => new Map());
  const [translatingIds, setTranslatingIds] = useState<Set<string>>(() => new Set());
  const [translationSettings, setTranslationSettings] = useState<TranslationSettings>(() =>
    readCachedTranslationSettings(user?.id)
  );
  const [chatTranslateEnabled, setChatTranslateEnabled] = useState(false);
  const autoTranslatedIdsRef = useRef<Set<string>>(new Set());
  const [localGlobalHits, setLocalGlobalHits] = useState<
    {
      conversationId: string;
      messageId: string;
      title: string;
      isSelfChat: boolean;
      snippet: string;
      createdAt: string;
    }[]
  >([]);
  const [localChatMatchIds, setLocalChatMatchIds] = useState<string[]>([]);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('text');
  const [exportIncludeMedia, setExportIncludeMedia] = useState(false);
  const [exportingChat, setExportingChat] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportChatProgress | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const [visibleConvCount, setVisibleConvCount] = useState(30);
  const convSentinelRef = useRef<HTMLDivElement | null>(null);

  const [composerText, setComposerText] = useState('');
  const composerTextRef = useRef('');
  composerTextRef.current = composerText;
  // Round 41: @mention picker (groups)
  const [mentionQ, setMentionQ] = useState<MentionQuery | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  // Round 43: "/" command list in the Miko chat (Telegram bot-command style)
  const [cmdItems, setCmdItems] = useState<MikoCommand[]>([]);
  const [cmdIdx, setCmdIdx] = useState(0);
  // Send: one tap = one message (double taps while the first send is starting are ignored).
  const sendLockRef = useRef<string | null>(null);
  const composerConsumedRef = useRef(false);
  const peerKeyCheckedAtRef = useRef(new Map<string, number>());
  const peerKeyFetchRef = useRef(new Map<string, Promise<JsonWebKey | null>>());
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [replyTo, setReplyTo] = useState<EncryptedMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<EncryptedMessage | null>(null);
  const editingMsgRef = useRef<EncryptedMessage | null>(null);
  editingMsgRef.current = editingMsg;
  const [forwardSource, setForwardSource] = useState<EncryptedMessage | null>(null);
  const [forwardProgress, setForwardProgress] = useState<ForwardProgressState | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  // R49: on phones the emoji panel takes the keyboard's place (Telegram style) instead of floating above it
  const [emojiDocked, setEmojiDocked] = useState(false);
  const [emojiDockH, setEmojiDockH] = useState(300);
  const [kbInset, setKbInset] = useState(0);
  const kbHeightRef = useRef<number>(readKeyboardHeight());
  const dockCaretRef = useRef<number | null>(null);
  const isAtBottomRef = useRef(true);
  // Round 39: stickers (built-in animated packs + own stickers made from photos)
  const [stickerMakerOpen, setStickerMakerOpen] = useState(false);
  const [stickerRefreshKey, setStickerRefreshKey] = useState(0);

  const [userStorage, setUserStorage] = useState<UserStorageStatus | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  // Round 37: more files picked together (sent one after another; photos/videos become one album).
  const [pendingExtraFiles, setPendingExtraFiles] = useState<File[]>([]);
  // Telegram-style media preview & editing queue for gallery images before sending.
  const [mediaPreviewQueue, setMediaPreviewQueue] = useState<{
    images: File[];
    nonImages: File[];
  } | null>(null);

  const [peerTyping, setPeerTyping] = useState<Record<string, boolean>>({});
  const peerTypingTimersRef = useRef<Map<string, number>>(new Map());
  const [clearScopeTarget, setClearScopeTarget] = useState<ConversationSummary | null>(null);
  const [clearingScope, setClearingScope] = useState(false);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [sidebarMenuOpen, setSidebarMenuOpen] = useState(false);
  // R54: thread recap, reply coach, view-once attachment toggle, safety alert & chat list drafts
  const [recapOpen, setRecapOpen] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);
  const [pendingViewOnce, setPendingViewOnce] = useState(false);
  const [safetyRecord, setSafetyRecord] = useState<SafetyRecord | null>(null);
  const [largeFileConfig, setLargeFileConfig] = useState<{
    b2Configured: boolean;
    thresholdBytes: number;
    maxBytes: number;
  }>({
    b2Configured: false,
    thresholdBytes: 30 * 1024 * 1024,
    maxBytes: 500 * 1024 * 1024,
  });
  useEffect(() => {
    void fetchLargeFileConfig().then(setLargeFileConfig).catch(() => undefined);
  }, []);
  const allDrafts = useAllChatDrafts();
  const [, setLiquidGlassPref, liquidGlassActive] = useLiquidGlassPref();
  // Round 36: Simple mode hides the Translate section; Advanced = the full app (default).
  const [appMode, setAppMode] = useAppMode();
  // R44: Focus mode = only Chats (Translate, Calls and You are hidden; calls still ring in the background).
  const focusMode = appMode === 'focus';
  // "simpleMode" = Translate is hidden (Simple and Focus both hide it).
  const simpleMode = appMode === 'simple' || focusMode;
  const simpleModeRef = useRef(simpleMode);
  simpleModeRef.current = simpleMode;
  const focusModeRef = useRef(focusMode);
  focusModeRef.current = focusMode;
  // Switching mode while a hidden tab is open (e.g. from another tab/window) -> back to Chats.
  useEffect(() => {
    if ((simpleMode && sidebarTab === 'translate') || (focusMode && sidebarTab !== 'chats')) {
      setSidebarTabState('chats');
      try {
        window.sessionStorage.setItem('p2p_sidebar_tab', 'chats');
      } catch {
        // ignore
      }
    }
  }, [simpleMode, focusMode, sidebarTab]);
  const [safetyModalOpen, setSafetyModalOpen] = useState(false);
  const [safetyNumber, setSafetyNumber] = useState<string>('');
  const [trustedPopupPeer, setTrustedPopupPeer] = useState<{
    username: string;
    displayName: string;
  } | null>(null);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermission()
  );
  const [notifSoundEnabled, setNotifSoundEnabled] = useState<boolean>(() =>
    isNotificationSoundEnabled()
  );
  const [notifBannerDismissed, setNotifBannerDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('p2p_notif_banner_dismissed') === 'true';
    } catch {
      return false;
    }
  });

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    onConfirm: () => void;
  }>({
    open: false,
    title: '',
    description: '',
    confirmLabel: 'Confirm',
    onConfirm: () => {},
  });

  useBackHandler('cw-archived-view', sidebarTab === 'chats' && inArchivedView, () =>
    setInArchivedView(false)
  );
  useBackHandler('cw-select-chats', selectChatsMode, () => {
    setSelectChatsMode(false);
    setSelectedConvIds(new Set());
  });
  useBackHandler('cw-profile-edit', sidebarTab === 'you' && inProfileEditView, () =>
    setInProfileEditView(false)
  );
  useBackHandler('cw-sidebar-menu', sidebarMenuOpen, () => setSidebarMenuOpen(false));
  useBackHandler('cw-chat-menu', chatMenuOpen, () => setChatMenuOpen(false));
  useBackHandler('cw-msg-search', msgSearchOpen, () => {
    setMsgSearchOpen(false);
    setMsgSearchQuery('');
  });
  useBackHandler('cw-emoji-picker', emojiOpen, () => setEmojiOpen(false));
  useBackHandler('cw-new-chat', newChatOpen, () => setNewChatOpen(false));
  useBackHandler('cw-settings-sheet', settingsSheetOpen, () => setSettingsSheetOpen(false));
  useBackHandler('cw-context-menu', Boolean(contextMenuConv), () => setContextMenuConv(null));
  useBackHandler('cw-contact-menu', contactMenuOpen, () => setContactMenuOpen(false));
  useBackHandler('cw-more-sheet', Boolean(moreSheetConv), () => {
    setMoreSheetConv(null);
    setMoreSheetInitialView('menu');
  });
  useBackHandler('cw-contact-info', Boolean(contactInfoConv), () => setContactInfoConv(null));
  // R45: profile card of a group member opened from their photo next to a message.
  const [memberCard, setMemberCard] = useState<GroupMember | null>(null);
  useBackHandler('cw-member-card', Boolean(memberCard), () => setMemberCard(null));
  useBackHandler('cw-media-modal', mediaModalOpen, () => setMediaModalOpen(false));
  useBackHandler('cw-safety-modal', safetyModalOpen, () => setSafetyModalOpen(false));
  useBackHandler('cw-lock-modal', lockModalState.open, () =>
    setLockModalState((s) => ({ ...s, open: false }))
  );
  useBackHandler('cw-clear-scope', Boolean(clearScopeTarget), () => {
    if (!clearingScope) setClearScopeTarget(null);
  });
  useBackHandler('cw-confirm-dialog', confirmState.open, () =>
    setConfirmState((s) => ({ ...s, open: false }))
  );
  useBackHandler('cw-sale-calculator', saleCalculatorOpen, () => setSaleCalculatorOpen(false));
  useBackHandler('cw-export-modal', exportModalOpen, () => {
    if (!exportingChat) setExportModalOpen(false);
  });
  const bottomNavBarRef = useRef<HTMLDivElement | null>(null);
  const composerBarRef = useRef<HTMLDivElement | null>(null);
  useRegisterBottomInset('nav', bottomNavBarRef);
  useRegisterBottomInset('composer', composerBarRef);
  // P2P Books: "Open in P2P Books" (AI Translate Studio) asks the library to open.
  // Reading is fully offline (no socket, no calls), so a book can't be opened during a call.
  const activeCallRef = useRef(false);
  activeCallRef.current = Boolean(activeCall);
  useEffect(() => {
    if (activeCall) setBooksOpen(false);
  }, [activeCall]);
  const openBooks = useCallback(() => {
    if (activeCallRef.current) {
      takePendingImport(); // don't open that book later by surprise
      showToast('Finish the call to open P2P Books.', 'info');
      return;
    }
    setBooksOpen(true);
  }, [showToast]);
  useEffect(() => {
    window.addEventListener(OPEN_BOOKS_EVENT, openBooks);
    return () => window.removeEventListener(OPEN_BOOKS_EVENT, openBooks);
  }, [openBooks]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  // Round 39: floating stage refs (header + composer overlay the scrolling chat)
  const chatRootRef = useRef<HTMLDivElement | null>(null);
  const chatStageRef = useRef<HTMLDivElement | null>(null);
  const chatTopLayerRef = useRef<HTMLDivElement | null>(null);
  const chatBottomLayerRef = useRef<HTMLDivElement | null>(null);
  const composerRevealCleanupRef = useRef<(() => void) | null>(null);
  const composerScrollRafRef = useRef<number | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<number | null>(null);
  const shownTrustedPeersRef = useRef<Set<string>>(new Set());
  const notifiedMessageIdsRef = useRef<Set<string>>(new Set());
  const seenIncomingMsgIdsRef = useRef<Set<string>>(new Set());
  const trustedPopupTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const timers = peerTypingTimersRef.current;
    return () => {
      if (composerRevealCleanupRef.current) {
        composerRevealCleanupRef.current();
        composerRevealCleanupRef.current = null;
      }
      if (composerScrollRafRef.current !== null) {
        window.cancelAnimationFrame(composerScrollRafRef.current);
        composerScrollRafRef.current = null;
      }
      if (typingTimeoutRef.current !== null) {
        window.clearTimeout(typingTimeoutRef.current);
      }
      for (const id of timers.values()) {
        window.clearTimeout(id);
      }
      timers.clear();
    };
  }, []);

  // Refs to keep event subscriptions stable and prevent unnecessary reloads
  const activeConvIdRef = useRef<string | null>(activeConversationId);
  activeConvIdRef.current = activeConversationId;
  const conversationsRef = useRef<ConversationSummary[]>([]);
  conversationsRef.current = conversations;
  const messagesCacheRef = useRef<Map<string, EncryptedMessage[]>>(new Map());
  const convCallsCacheRef = useRef<Map<string, CallLogItem[]>>(new Map());
  const hasMoreOlderCacheRef = useRef<Map<string, boolean>>(new Map());
  const hydratedGlobalSearchRef = useRef<Set<string>>(new Set());
  const shouldScrollToBottomRef = useRef<boolean>(true);
  const scrollBehaviorModeRef = useRef<'instant' | 'smooth'>('instant');
  const lastOpenedConvRef = useRef<string | null>(null);
  const pendingSearchJumpRef = useRef<{ convId: string; messageId: string; query: string } | null>(
    null
  );
  const lastConvsLoadedAtRef = useRef<number>(0);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) || null,
    [conversations, activeConversationId]
  );

  // Round 40: sticker packs are added / removed by asking Miko ("/add stickers <link>"). Her reply carries an
  // invisible pack tag; applying it here (once per message) makes the pack appear in the sticker panel
  // on every device that opens the Miko chat. Only Miko's own messages in the Miko chat count.
  setStickerOwner(user?.id);
  // R44: after login (and again whenever the device comes back online) warm up stickers, emoji and the
  // menus' lazy parts in the background while the phone is idle, so nothing has to load on tap.
  useEffect(() => (user?.id ? startIdlePreload(user.id) : undefined), [user?.id]);
  useEffect(() => {
    if (!user?.id || activeConversation?.peer?.id !== 'companion-miko-001') return;
    const fromMiko = messages.filter((m) => m.senderId === 'companion-miko-001' && !m.deletedForEveryone);
    if (fromMiko.length) void applyMikoPackOps(user.id, fromMiko);
  }, [messages, activeConversation?.peer?.id, user?.id]);

  // R54 Task 3: detect peer identity key changes for active 1-to-1 chat
  useEffect(() => {
    if (!user?.id || !activeConversation || activeConversation.isGroup || activeConversation.isSelfChat) {
      setSafetyRecord(null);
      return;
    }
    const rec = observePeerIdentityKey(
      user.id,
      activeConversation.peer.id,
      activeConversation.peer.publicKeyJwk,
      { isSelfOwnedDevice: activeConversation.peer.id === user.id }
    );
    setSafetyRecord(rec);
  }, [user?.id, activeConversation?.id, activeConversation?.isGroup, activeConversation?.isSelfChat, activeConversation?.peer?.id, activeConversation?.peer?.publicKeyJwk]);

  // R54 Task 4: memoized recent decrypted messages for AI thread recap
  const recapMessages = useMemo(() => {
    if (!recapOpen) return [];
    return messages
      .filter((m) => !m.deletedForEveryone && typeof m.plaintext === 'string' && m.plaintext.trim().length > 0)
      .slice(-200)
      .map((m) => {
        const senderName =
          m.senderId === user?.id
            ? user.displayName || 'You'
            : activeConversation?.isGroup
              ? activeConversation.group?.members.find((gm) => gm.id === m.senderId)?.displayName || 'Member'
              : activeConversation?.peer.displayName || 'Peer';
        const myHandle = user?.username ? `@${user.username.toLowerCase()}` : '';
        const isMention = Boolean(myHandle && (m.plaintext || '').toLowerCase().includes(myHandle));
        return {
          id: m.id,
          senderName,
          text: (m.plaintext || '').slice(0, 1000),
          isMention,
        };
      });
  }, [recapOpen, messages, user?.id, user?.displayName, user?.username, activeConversation?.isGroup, activeConversation?.group?.members, activeConversation?.peer.displayName]);

  // R54 Task 7: restore local unsent draft when switching conversations
  useEffect(() => {
    if (!activeConversationId) return;
    const saved = getChatDraft(activeConversationId);
    if (saved) {
      composerTextRef.current = saved;
      setComposerText(saved);
    }
  }, [activeConversationId]);

  // Round 36: group key generations unwrapped on this device -> re-render bubbles / viewer with them.
  const [groupKeysTick, setGroupKeysTick] = useState(0);
  useEffect(() => {
    const onKeys = () => setGroupKeysTick((t) => t + 1);
    window.addEventListener(GROUP_KEYS_EVENT, onKeys);
    return () => window.removeEventListener(GROUP_KEYS_EVENT, onKeys);
  }, []);
  const activeIsGroup = Boolean(activeConversation?.isGroup);
  const peerIsCreator = isCreatorUser(activeConversation?.peer);
  const mentionItems = useMemo(
    () =>
      activeIsGroup && mentionQ && activeConversation?.group
        ? filterMentionCandidates(activeConversation.group.members, user?.id || '', mentionQ.query)
        : [],
    [activeIsGroup, mentionQ, activeConversation?.group, user?.id]
  );
  useEffect(() => {
    setMentionQ(null);
    setCmdItems([]);
  }, [activeConversationId]);
  useEffect(() => {
    if (!composerText) {
      setMentionQ(null);
      setCmdItems([]);
    }
  }, [composerText]);
  const activeIsMiko = Boolean(
    activeConversation && !activeConversation.isGroup && activeConversation.peer?.id === 'companion-miko-001'
  );
  const updateCommandQuery = (el: HTMLTextAreaElement) => {
    if (!activeIsMiko) return;
    const next = el.selectionStart === el.selectionEnd ? findMikoCommandSuggestions(el.value, el.selectionStart) : [];
    if (cmdItems.length === next.length && cmdItems.every((c, i) => c.command === next[i].command)) return;
    setCmdIdx(0);
    setCmdItems(next);
  };
  const updateMentionQuery = (el: HTMLTextAreaElement) => {
    updateCommandQuery(el);
    if (!activeIsGroup) return;
    const next = el.selectionStart === el.selectionEnd ? findMentionQuery(el.value, el.selectionStart) : null;
    const prev = mentionQ;
    if (!next) {
      if (prev) setMentionQ(null);
      return;
    }
    if (prev && prev.start === next.start && prev.query === next.query && prev.end === next.end) return;
    if (!prev || prev.query !== next.query || prev.start !== next.start) setMentionIdx(0);
    setMentionQ(next);
  };
  const activeGroupKeys = useMemo(() => {
    if (!activeIsGroup || !activeConversationId) return null;
    const send = getGroupSendKeys(activeConversationId);
    const privs = getGroupPrivateKeys(activeConversationId);
    return { priv: send?.priv ?? privs[0] ?? null, pub: send?.pub ?? null, privs };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIsGroup, activeConversationId, groupKeysTick]);
  /** Keys bubbles / media viewer decrypt with: group generation keys in a group, my identity keys otherwise. */
  const viewPrivateKey = activeGroupKeys ? activeGroupKeys.priv : identityKeys?.privateKeyJwk || null;
  const viewHistoricalKeys = activeGroupKeys ? activeGroupKeys.privs : historicalPrivateKeys;

  const isPeerTrustedOneWeek = useCallback(
    (peer?: { isTrustedWeekUser?: boolean; createdAt?: string } | null) => {
      if (!peer) return false;
      if (peer.isTrustedWeekUser) return true;
      if (peer.createdAt) {
        const ts = Date.parse(peer.createdAt);
        if (!Number.isNaN(ts) && Date.now() - ts >= 7 * 24 * 60 * 60 * 1000) {
          return true;
        }
      }
      return false;
    },
    []
  );

  const triggerTrustedWeekPopup = useCallback(
    (peer?: {
      id: string;
      username: string;
      displayName: string;
      isTrustedWeekUser?: boolean;
      createdAt?: string;
    } | null) => {
      if (!peer || !isPeerTrustedOneWeek(peer)) return;
      if (shownTrustedPeersRef.current.has(peer.id)) return;
      shownTrustedPeersRef.current.add(peer.id);
      setTrustedPopupPeer({ username: peer.username, displayName: peer.displayName });
      if (trustedPopupTimerRef.current !== null) {
        window.clearTimeout(trustedPopupTimerRef.current);
      }
      trustedPopupTimerRef.current = window.setTimeout(() => {
        setTrustedPopupPeer(null);
      }, 7000);
    },
    [isPeerTrustedOneWeek]
  );

  useEffect(() => {
    return () => {
      if (trustedPopupTimerRef.current !== null) {
        window.clearTimeout(trustedPopupTimerRef.current);
      }
    };
  }, []);

  const refreshUserStorage = useCallback(async () => {
    try {
      const storage = await apiRequest<UserStorageStatus>('/storage/me');
      setUserStorage(storage);
    } catch {
      // Non-fatal
    }
  }, []);

  const effectiveMaxFileSizeMb = useMemo(() => {
    const base = userStorage
      ? userStorage.maxFileSizeMb
      : user?.effectivePremium && platformStatus?.premiumMaxFileSizeMb
        ? platformStatus.premiumMaxFileSizeMb
        : (platformStatus?.freeMaxFileSizeMb ?? platformStatus?.maxFileSizeMb ?? 10);
    if (largeFileConfig.b2Configured) {
      return Math.max(base, Math.floor(largeFileConfig.maxBytes / (1024 * 1024)));
    }
    return base;
  }, [largeFileConfig.b2Configured, largeFileConfig.maxBytes, platformStatus, user?.effectivePremium, userStorage]);

  const effectiveTierLabel: 'Free' | 'Premium' =
    userStorage?.effectivePremium ?? user?.effectivePremium ? 'Premium' : 'Free';

  const handleEnableBrowserNotifications = useCallback(async () => {
    const result = await ensureWebPushSubscribed({ interactive: true });
    const perm = getNotificationPermission();
    setNotifPermission(perm);

    if (result.ok) {
      showToast('Mobile push notifications enabled for messages and voice calls.', 'success');
    } else if (result.reason === 'ios-add-to-home') {
      showToast(
        'On iPhone/iPad, tap Share -> Add to Home Screen first to receive background push notifications.',
        'info'
      );
    } else if (perm === 'denied') {
      showToast(
        'Browser notifications are blocked. Allow notifications in your browser or phone site settings.',
        'info'
      );
    } else if (perm === 'granted') {
      showToast(
        'Notifications allowed, but background push registration needs HTTPS/Service Worker support.',
        'info'
      );
    }
  }, [showToast]);

  const handleToggleNotificationSound = useCallback(() => {
    setNotifSoundEnabled((prev) => {
      const next = !prev;
      setNotificationSoundEnabled(next);
      if (next) {
        playIncomingMessageTone();
      }
      showToast(next ? 'Notification sound enabled.' : 'Notification sound muted.', 'info');
      return next;
    });
  }, [showToast]);

  const handleDismissNotifBanner = useCallback(() => {
    setNotifBannerDismissed(true);
    try {
      localStorage.setItem('p2p_notif_banner_dismissed', 'true');
    } catch {
      // Ignore storage error
    }
  }, []);

  // Update browser document title with total unread count
  useEffect(() => {
    const totalUnread = conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0);
    document.title = totalUnread > 0 ? `(${totalUnread}) ${DEFAULT_TITLE}` : DEFAULT_TITLE;
    return () => {
      document.title = DEFAULT_TITLE;
    };
  }, [conversations]);

  /**
   * Cold starts used to re-run an RSA unwrap for every visible message. The device-encrypted
   * plaintext cache turns that into one IndexedDB read plus a fast AES pass, so history paints
   * straight away; anything missing still decrypts the normal way.
   */
  const hydratePersistedPlaintext = useCallback(
    async (rawList: EncryptedMessage[]) => {
      const uid = user?.id;
      if (!uid || rawList.length === 0) return;
      const keys: string[] = [];
      for (const m of rawList) {
        if (!m.ciphertext || m.deletedForEveryone) continue;
        const k = buildMessageDecryptCacheKey(m.id, m.editedAt, m.ciphertext, m.iv);
        if (!getCachedDecryptedMessage(k)) keys.push(k);
      }
      if (keys.length === 0) return;
      const found = await loadPlaintextBatch(uid, keys);
      for (const [k, value] of found) setCachedDecryptedMessage(k, value);
    },
    [user?.id]
  );

  // Synchronous cache lookup for instant message rendering (never blocks UI)
  const applyCachedDecryptionSync = useCallback((raw: EncryptedMessage): EncryptedMessage => {
    if (raw.deletedForEveryone) {
      purgeDecryptedMessageCache(raw.id);
      void purgePlaintextMessage(user?.id || '', raw.id);
      return {
        ...raw,
        deletedForEveryone: true,
        plaintext: '',
        ciphertext: '',
        iv: '',
        attachment: null,
        isDecrypting: false,
      };
    }

    if (raw.plaintext !== undefined && !raw.isDecrypting) {
      return withForwardInfo(raw);
    }

    const cacheKey = buildMessageDecryptCacheKey(raw.id, raw.editedAt, raw.ciphertext, raw.iv);
    const cached = getCachedDecryptedMessage(cacheKey);
    if (cached) {
      return withForwardInfo({
        ...raw,
        plaintext: cached.plaintext,
        attachment: raw.attachment
          ? { ...raw.attachment, decryptedMeta: cached.attachmentMeta }
          : null,
        isDecrypting: false,
        decryptionError: false,
      });
    }

    return {
      ...raw,
      isDecrypting: Boolean(identityKeys),
    };
  }, [identityKeys, user?.id]);

  const collectCandidatePubKeys = useCallback(
    (...keys: Array<JsonWebKey | null | undefined>): JsonWebKey[] => {
      const seen = new Set<string>();
      const out: JsonWebKey[] = [];
      for (const k of keys) {
        if (!k || !k.x || !k.y) continue;
        const fp = `${k.x}:${k.y}`;
        if (!seen.has(fp)) {
          seen.add(fp);
          out.push(k);
        }
      }
      return out;
    },
    []
  );

  // Single-message async decryption using cached ECDH->HKDF AES key
  const decryptMessageItem = useCallback(
    async (
      raw: EncryptedMessage,
      peerPubKey?: JsonWebKey | null
    ): Promise<EncryptedMessage> =>
      // Forwarded messages carry an invisible E2E "forwarded" mark; move it into `forwardHops`.
      withForwardInfo(await (async (): Promise<EncryptedMessage> => {
      if (raw.deletedForEveryone) {
        purgeDecryptedMessageCache(raw.id);
        void purgePlaintextMessage(user?.id || '', raw.id);
        return {
          ...raw,
          deletedForEveryone: true,
          plaintext: '',
          ciphertext: '',
          iv: '',
          attachment: null,
          isDecrypting: false,
        };
      }

      if (!identityKeys) {
        if (typeof raw.recoveredPlaintext === 'string') {
          return {
            ...raw,
            plaintext: raw.recoveredPlaintext,
            isDecrypting: false,
            decryptionError: false,
          };
        }
        return { ...raw, isDecrypting: false };
      }

      // Round 36: group messages are encrypted with the group key generation named by senderPublicKey.
      const isGroupMsg = isGroupConversationId(raw.conversationId);
      if (isGroupMsg) await waitGroupKeys(raw.conversationId);
      const groupPair = isGroupMsg ? getGroupKeysForSenderKey(raw.conversationId, raw.senderPublicKey) : null;

      const candidateKeys = isGroupMsg
        ? collectCandidatePubKeys(groupPair?.pub, raw.senderPublicKey)
        : collectCandidatePubKeys(
            raw.senderId === user?.id ? peerPubKey : raw.senderPublicKey,
            raw.senderId === user?.id ? raw.senderPublicKey : peerPubKey,
            peerPubKey,
            raw.senderPublicKey,
            identityKeys.publicKeyJwk,
            ...keyHistory.map((k) => k.publicKeyJwk)
          );

      const privateKeyCandidates: JsonWebKey[] = isGroupMsg
        ? groupPair
          ? [groupPair.priv]
          : getGroupPrivateKeys(raw.conversationId)
        : [identityKeys.privateKeyJwk, ...historicalPrivateKeys];

      const tryDecryptAttachmentMeta = async (): Promise<EncryptedAttachmentMeta | undefined> => {
        if (!raw.attachment) return undefined;
        // The sender's own key is right almost every time; trying it first turns the usual case
        // into a single ECDH operation instead of privateKeys x publicKeys.
        const likelyPriv = isGroupMsg ? groupPair?.priv : identityKeys.privateKeyJwk;
        const likelyPub = raw.senderId === user?.id ? peerPubKey || raw.senderPublicKey : raw.senderPublicKey;
        if (likelyPriv && likelyPub) {
          try {
            const metaStr = await decryptTextFromPeer(
              raw.attachment.encryptedMeta,
              raw.attachment.encryptedMetaIv,
              likelyPriv,
              likelyPub
            );
            return JSON.parse(metaStr) as EncryptedAttachmentMeta;
          } catch {
            // Fall through to the full candidate search.
          }
        }
        for (const priv of privateKeyCandidates) {
          for (const pub of candidateKeys) {
            try {
              const metaStr = await decryptTextFromPeer(
                raw.attachment.encryptedMeta,
                raw.attachment.encryptedMetaIv,
                priv,
                pub
              );
              return JSON.parse(metaStr) as EncryptedAttachmentMeta;
            } catch {
              // Try next candidate key pair
            }
          }
        }
        return undefined;
      };

      const cacheKey = buildMessageDecryptCacheKey(raw.id, raw.editedAt, raw.ciphertext, raw.iv);
      const cached = getCachedDecryptedMessage(cacheKey);
      if (cached) {
        if (raw.attachment && !cached.attachmentMeta) {
          const attachmentMeta = await tryDecryptAttachmentMeta();
          if (attachmentMeta) {
            setCachedDecryptedMessage(cacheKey, {
              plaintext: cached.plaintext,
              attachmentMeta,
            });
          }
          return {
            ...raw,
            plaintext: cached.plaintext,
            attachment: { ...raw.attachment, decryptedMeta: attachmentMeta },
            isDecrypting: false,
            decryptionError: false,
          };
        }
        return {
          ...raw,
          plaintext: cached.plaintext,
          attachment: raw.attachment
            ? { ...raw.attachment, decryptedMeta: cached.attachmentMeta }
            : null,
          isDecrypting: false,
          decryptionError: false,
        };
      }

      if (candidateKeys.length === 0) {
        if (typeof raw.recoveredPlaintext === 'string') {
          return {
            ...raw,
            plaintext: raw.recoveredPlaintext,
            isDecrypting: false,
            decryptionError: false,
          };
        }
        return { ...raw, isDecrypting: false, decryptionError: true };
      }

      let decryptedPlaintext: string | null = null;
      for (const priv of privateKeyCandidates) {
        for (const pub of candidateKeys) {
          try {
            decryptedPlaintext = await decryptTextFromPeer(
              raw.ciphertext,
              raw.iv,
              priv,
              pub
            );
            break;
          } catch {
            // Try next candidate key pair
          }
        }
        if (decryptedPlaintext !== null) break;
      }

      const attachmentMeta = raw.attachment ? await tryDecryptAttachmentMeta() : undefined;
      const attachment = raw.attachment
        ? { ...raw.attachment, decryptedMeta: attachmentMeta }
        : null;

      if (decryptedPlaintext !== null) {
        setCachedDecryptedMessage(cacheKey, {
          plaintext: decryptedPlaintext,
          attachmentMeta,
        });
        void savePlaintext(
          user?.id || '',
          cacheKey,
          raw.id,
          { plaintext: decryptedPlaintext, attachmentMeta },
          { conversationId: raw.conversationId, senderId: raw.senderId, createdAt: raw.createdAt }
        );
        return {
          ...raw,
          plaintext: decryptedPlaintext,
          attachment,
          isDecrypting: false,
          decryptionError: false,
        };
      }

      if (typeof raw.recoveredPlaintext === 'string') {
        setCachedDecryptedMessage(cacheKey, {
          plaintext: raw.recoveredPlaintext,
          attachmentMeta,
        });
        void savePlaintext(
          user?.id || '',
          cacheKey,
          raw.id,
          { plaintext: raw.recoveredPlaintext, attachmentMeta },
          { conversationId: raw.conversationId, senderId: raw.senderId, createdAt: raw.createdAt }
        );
        return {
          ...raw,
          plaintext: raw.recoveredPlaintext,
          attachment,
          isDecrypting: false,
          decryptionError: false,
        };
      }

      if (attachmentMeta) {
        return {
          ...raw,
          attachment,
          isDecrypting: false,
          decryptionError: false,
        };
      }

      return { ...raw, isDecrypting: false, decryptionError: true };
    })()),
    [collectCandidatePubKeys, historicalPrivateKeys, identityKeys, keyHistory, user?.id]
  );

  // Decrypt uncached messages (and any missing attachment metadata) in background micro-batches
  const decryptMessagesInBackground = useCallback(
    async (convId: string, rawList: EncryptedMessage[], peerPubKey?: JsonWebKey | null) => {
      if (!identityKeys) return;
      const pending = rawList.filter(
        (m) =>
          !m.deletedForEveryone &&
          !m.decryptionError &&
          (m.isDecrypting ||
            m.plaintext === undefined ||
            (Boolean(m.attachment) && !m.attachment?.decryptedMeta))
      );
      if (pending.length === 0) return;

      await hydratePersistedPlaintext(pending);

      // Decrypt newest messages first so bottom of chat appears readable immediately
      const ordered = [...pending].reverse();
      const BATCH_SIZE = 10;

      for (let i = 0; i < ordered.length; i += BATCH_SIZE) {
        if (activeConvIdRef.current !== convId) return;
        const batch = ordered.slice(i, i + BATCH_SIZE);
        const resolved = await Promise.all(batch.map((m) => decryptMessageItem(m, peerPubKey)));
        if (activeConvIdRef.current !== convId) return;

        const resolvedMap = new Map(resolved.map((m) => [m.id, m]));
        setMessages((prev) => {
          const next = prev.map((m) => resolvedMap.get(m.id) || m);
          messagesCacheRef.current.set(convId, next);
          return next;
        });
        setCacheVersion((v) => v + 1);

        // Yield to main thread between batches to keep scrolling & typing silky smooth
        if (i + BATCH_SIZE < ordered.length) {
          await new Promise<void>((r) => window.setTimeout(r, 0));
        }
      }
    },
    [decryptMessageItem, identityKeys]
  );

  const hydrateConversationPreviews = useCallback(
    async (list: ConversationSummary[]): Promise<ConversationSummary[]> => {
      // Round 36: learn which chats are groups and unwrap their keys before decrypting previews.
      syncGroupKeysFromConversations(list, identityKeys?.privateKeyJwk, historicalPrivateKeys);
      return Promise.all(
        list.map(async (conv) => {
          if (conv.isGroup) await waitGroupKeys(conv.id);
          if (
            conv.isLocked ||
            !conv.lastMessage ||
            conv.lastMessage.deletedForEveryone ||
            !conv.lastMessage.ciphertext
          ) {
            return conv;
          }
          if (!identityKeys) {
            return typeof conv.lastMessage.recoveredPlaintext === 'string'
              ? {
                  ...conv,
                  lastMessage: {
                    ...conv.lastMessage,
                    previewText: conv.lastMessage.recoveredPlaintext,
                  },
                }
              : conv;
          }
          const cacheKey = buildMessageDecryptCacheKey(
            conv.lastMessage.id,
            null,
            conv.lastMessage.ciphertext,
            conv.lastMessage.iv
          );
          const cached = getCachedDecryptedMessage(cacheKey);
          if (cached) {
            return {
              ...conv,
              lastMessage: { ...conv.lastMessage, previewText: cached.plaintext },
            };
          }

          const targetPub = conv.isSelfChat
            ? identityKeys.publicKeyJwk || conv.peer.publicKeyJwk
            : conv.lastMessage.senderId === user?.id
              ? conv.peer.publicKeyJwk
              : conv.lastMessage.senderPublicKey || conv.peer.publicKeyJwk;

          if (!targetPub) {
            return typeof conv.lastMessage.recoveredPlaintext === 'string'
              ? {
                  ...conv,
                  lastMessage: {
                    ...conv.lastMessage,
                    previewText: conv.lastMessage.recoveredPlaintext,
                  },
                }
              : conv;
          }
          try {
            const groupPair = conv.isGroup
              ? getGroupKeysForSenderKey(conv.id, conv.lastMessage.senderPublicKey)
              : null;
            const preview = await decryptTextFromPeer(
              conv.lastMessage.ciphertext,
              conv.lastMessage.iv,
              groupPair ? groupPair.priv : identityKeys.privateKeyJwk,
              groupPair ? groupPair.pub : targetPub
            );
            setCachedDecryptedMessage(cacheKey, { plaintext: preview });
            return {
              ...conv,
              lastMessage: { ...conv.lastMessage, previewText: preview },
            };
          } catch {
            if (typeof conv.lastMessage.recoveredPlaintext === 'string') {
              setCachedDecryptedMessage(cacheKey, {
                plaintext: conv.lastMessage.recoveredPlaintext,
              });
              return {
                ...conv,
                lastMessage: {
                  ...conv.lastMessage,
                  previewText: conv.lastMessage.recoveredPlaintext,
                },
              };
            }
            return {
              ...conv,
              lastMessage: { ...conv.lastMessage, previewText: 'Encrypted message' },
            };
          }
        })
      );
    },
    [historicalPrivateKeys, identityKeys, user?.id]
  );

  // Instant localStorage + IndexedDB bootstrap before network settles (or when offline)
  useEffect(() => {
    if (!user?.id) return;
    const localList = readCachedConversationsList(user.id);
    if (localList.length > 0) {
      setConversations((prev) => (prev.length === 0 ? localList : prev));
      setLoadingConvs(false);
    }
    let cancelled = false;
    void loadCachedConversations(user.id).then(async (cached) => {
      if (cancelled || cached.length === 0) return;
      const hydrated = await hydrateConversationPreviews(cached);
      if (cancelled) return;
      setConversations((prev) =>
        prev.length === 0 || lastConvsLoadedAtRef.current === 0 ? hydrated : prev
      );
      writeCachedConversationsList(user.id, hydrated);
      setLoadingConvs(false);
    });
    return () => {
      cancelled = true;
    };
  }, [hydrateConversationPreviews, user?.id]);

  const loadConversations = useCallback(async () => {
    try {
      const data = await apiRequest<{ conversations: ConversationSummary[] }>('/conversations');
      // Round 36: the server list is authoritative -> forget keys + local copies of groups I'm no longer in.
      const goneGroups = pruneGroupKeys(data.conversations.map((c) => c.id));
      for (const goneId of goneGroups) {
        messagesCacheRef.current.delete(goneId);
        if (user?.id) void removeCachedConversationData(user.id, goneId);
      }
      const hydrated = await hydrateConversationPreviews(data.conversations);
      lastConvsLoadedAtRef.current = Date.now();
      setConversations(hydrated);
      if (user?.id) {
        writeCachedConversationsList(user.id, hydrated);
        void saveCachedConversations(user.id, hydrated).then(() =>
          enforceOfflineCacheLimits(user.id)
        );
      }
      const unblockedIds = hydrated.filter((c) => !c.isBlocked).map((c) => c.id);
      if (unblockedIds.length > 0) {
        syncRealtimeConversations(unblockedIds);
      }
    } catch (err) {
      if (conversationsRef.current.length === 0 && navigator.onLine !== false) {
        showToast(err instanceof Error ? err.message : 'Failed to load chats.', 'error');
      }
    } finally {
      setLoadingConvs(false);
      setHasSyncedConvs(true);
    }
  }, [hydrateConversationPreviews, showToast, syncRealtimeConversations, user?.id]);

  // Open conversation immediately using memory or IndexedDB cache, then fetch recent page (40)
  const loadMessages = useCallback(
    async (convId: string, options?: { silent?: boolean }) => {
      const convMeta = conversationsRef.current.find((c) => c.id === convId);
      const cachedMsgs = messagesCacheRef.current.get(convId);
      const cachedCalls = convCallsCacheRef.current.get(convId);
      let showedLocal = false;

      if (cachedMsgs && cachedMsgs.length > 0) {
        if (!options?.silent && !pendingSearchJumpRef.current) {
          scrollBehaviorModeRef.current = 'instant';
          shouldScrollToBottomRef.current = true;
        }
        setMessages(cachedMsgs);
        if (cachedCalls) {
          setConvCalls(cachedCalls);
        } else {
          setConvCalls([]);
          if (user?.id) {
            void loadCachedConversationCalls(user.id, convId).then((calls) => {
              if (activeConvIdRef.current === convId && calls.length > 0) {
                convCallsCacheRef.current.set(convId, calls);
                setConvCalls(calls);
              }
            });
          }
        }
        setHasMoreOlder(Boolean(hasMoreOlderCacheRef.current.get(convId)));
        setLoadingMsgs(false);
        showedLocal = true;
      } else if (user?.id) {
        if (!options?.silent) {
          setMessages([]);
          setConvCalls(cachedCalls || []);
          setLoadingMsgs(true);
        }
        const [offlineEnvelopes, queuedOutbox, offlineCalls] = await Promise.all([
          loadCachedMessages(user.id, convId, convMeta?.clearedBeforeAt),
          listOutboxMessages(user.id),
          cachedCalls ? Promise.resolve(cachedCalls) : loadCachedConversationCalls(user.id, convId),
        ]);
        if (activeConvIdRef.current !== convId) return;

        if (offlineCalls.length > 0) {
          convCallsCacheRef.current.set(convId, offlineCalls);
          setConvCalls(offlineCalls);
        }

        const outboxForConv: EncryptedMessage[] = queuedOutbox
          .filter((o) => o.conversationId === convId)
          .map((o) => ({
            id: `temp-${o.clientId}`,
            clientId: o.clientId,
            conversationId: o.conversationId,
            senderId: user.id,
            ciphertext: o.ciphertext,
            iv: o.iv,
            senderPublicKey: o.senderPublicKey,
            encryptionVersion: 'ECDH-P256-AES-256-GCM-v1',
            messageType: 'text',
            replyToId: o.replyToId,
            editedAt: null,
            deletedForEveryone: false,
            deliveredAt: null,
            readAt: null,
            createdAt: o.createdAt,
            attachment: null,
            deliveryState: 'queued',
          }));

        // R45: the apps keep the whole history on the device - open with the newest part (fast), older
        // messages come from the device as the user scrolls up (handleLoadOlderMessages).
        const offlineTail =
          offlineEnvelopes.length > OFFLINE_OPEN_WINDOW
            ? offlineEnvelopes.slice(offlineEnvelopes.length - OFFLINE_OPEN_WINDOW)
            : offlineEnvelopes;
        if (offlineEnvelopes.length > OFFLINE_OPEN_WINDOW) {
          hasMoreOlderCacheRef.current.set(convId, true);
          setHasMoreOlder(true);
        }
        // Device-cached plaintext makes the first paint of a chat instant on a cold start.
        await hydratePersistedPlaintext(offlineTail);
        const combinedOffline = [...offlineTail, ...outboxForConv].map((m) =>
          applyCachedDecryptionSync(m)
        );
        if (combinedOffline.length > 0 || offlineCalls.length > 0) {
          showedLocal = true;
          if (!options?.silent && !pendingSearchJumpRef.current) {
            scrollBehaviorModeRef.current = 'instant';
            shouldScrollToBottomRef.current = true;
          }
          setMessages(combinedOffline);
          setConvCalls(offlineCalls);
          setLoadingMsgs(false);
          messagesCacheRef.current.set(convId, combinedOffline);
          if (combinedOffline.length > 0) {
            const peerPub = convMeta?.isSelfChat
              ? identityKeys?.publicKeyJwk || convMeta.peer.publicKeyJwk
              : convMeta?.peer.publicKeyJwk;
            decryptMessagesInBackground(convId, combinedOffline, peerPub);
          }
        }
      } else if (!options?.silent) {
        setMessages([]);
        setConvCalls([]);
        setLoadingMsgs(true);
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setLoadingMsgs(false);
        return;
      }

      try {
        const [data, callsData] = await Promise.all([
          apiRequest<{ messages: EncryptedMessage[]; hasMoreOlder?: boolean }>(
            `/conversations/${convId}/messages?limit=40`
          ),
          apiRequest<{ calls: CallLogItem[] }>(`/conversations/${convId}/calls`).catch(() => null),
        ]);
        if (activeConvIdRef.current !== convId) return;

        const conv = conversationsRef.current.find((c) => c.id === convId);
        const peerPubKey = conv?.isSelfChat
          ? identityKeys?.publicKeyJwk || conv.peer.publicKeyJwk
          : conv?.peer.publicKeyJwk;

        // Preserve any unsent/queued/failed optimistic local messages not yet on server
        const serverIds = new Set(data.messages.map((m) => m.id));
        const serverClientIds = new Set(
          data.messages.map((m) => m.clientId).filter(Boolean) as string[]
        );
        const currentLocal = messagesCacheRef.current.get(convId) || [];
        const unsentOptimistic = currentLocal.filter(
          (m) =>
            (m.deliveryState === 'sending' ||
              m.deliveryState === 'queued' ||
              m.deliveryState === 'failed') &&
            !serverIds.has(m.id) &&
            (!m.clientId || !serverClientIds.has(m.clientId))
        );

        const initialMessages = [
          ...data.messages.map((m) => applyCachedDecryptionSync(m)),
          ...unsentOptimistic,
        ];

        // R44: a silent re-sync (back from background / reconnect) that brings new messages scrolls down
        // to them when the user was already at the bottom - otherwise they land below the screen and the
        // chat looks unchanged until it is opened again.
        if (options?.silent && !pendingSearchJumpRef.current) {
          const sc = messagesScrollRef.current;
          const nearBottom = !sc || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 160;
          const prevLast = currentLocal[currentLocal.length - 1];
          const nextLast = initialMessages[initialMessages.length - 1];
          if (nearBottom && nextLast && (!prevLast || prevLast.id !== nextLast.id)) {
            scrollBehaviorModeRef.current = 'smooth';
            shouldScrollToBottomRef.current = true;
          }
        }

        if (!options?.silent && !pendingSearchJumpRef.current) {
          scrollBehaviorModeRef.current = 'instant';
          shouldScrollToBottomRef.current = true;
        }
        if (callsData) {
          const nextCalls = callsData.calls || [];
          convCallsCacheRef.current.set(convId, nextCalls);
          setConvCalls(nextCalls);
          if (user?.id) {
            void saveCachedConversationCalls(user.id, convId, nextCalls);
          }
        }
        setMessages(initialMessages);
        setHasMoreOlder(Boolean(data.hasMoreOlder));
        setLoadingMsgs(false);

        messagesCacheRef.current.set(convId, initialMessages);
        hasMoreOlderCacheRef.current.set(convId, Boolean(data.hasMoreOlder));
        setCacheVersion((v) => v + 1);

        if (user?.id) {
          void saveCachedMessages(user.id, convId, data.messages, true).then(() => {
            if (data.hasMoreOlder && data.messages.length > 0) {
              void fillHistoryGapRef.current(convId, data.messages[0].createdAt);
            }
          });
        }

        // Decrypt uncached messages asynchronously in background (UI stays completely responsive!)
        decryptMessagesInBackground(convId, initialMessages, peerPubKey);

        // Mark read only when the user is actively viewing the page
        if (document.visibilityState === 'visible') {
          apiRequest(`/conversations/${convId}/read`, { method: 'POST' }).catch(() => {});
          setConversations((prev) =>
            prev.map((c) =>
              c.id === convId ? { ...c, unreadCount: 0, isMarkedUnread: false } : c
            )
          );
        }
      } catch (err) {
        if (activeConvIdRef.current === convId) {
          setLoadingMsgs(false);
          if (!options?.silent && !showedLocal && navigator.onLine !== false) {
            showToast(err instanceof Error ? err.message : 'Unable to load messages.', 'error');
          }
        }
      }
    },
    [
      applyCachedDecryptionSync,
      decryptMessagesInBackground,
      identityKeys?.publicKeyJwk,
      showToast,
      user?.id,
    ]
  );

  // R44: catch up when the app comes back to the front. Phones freeze a background page; realtime events
  // sent meanwhile can be lost (half-open socket), so the chat list and the open chat are fetched again on
  // return - the same idea as Telegram's getDifference after resume. Cheap: one list + one 40-message page.
  const hiddenAtRef = useRef<number>(0);
  const lastResumeSyncRef = useRef<number>(0);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const catchUp = () => {
      const now = Date.now();
      if (now - lastResumeSyncRef.current < 1500) return;
      lastResumeSyncRef.current = now;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void loadConversations();
      if (activeConvIdRef.current) void loadMessages(activeConvIdRef.current, { silent: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        return;
      }
      if (hiddenAtRef.current && Date.now() - hiddenAtRef.current >= 1000) catchUp();
      hiddenAtRef.current = 0;
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) catchUp();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [loadConversations, loadMessages]);

  // Online / offline network status sync (re-sync conversations & open chat on reconnect)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOffline = () => setIsOffline(true);
    const onOnline = () => {
      setIsOffline(false);
      void loadConversations();
      if (activeConvIdRef.current) {
        void loadMessages(activeConvIdRef.current, { silent: true });
      }
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [loadConversations, loadMessages]);

  // R45: WhatsApp / Telegram keep the whole chat on the phone. The installed apps (APK / EXE / PWA) fill
  // the device copy in the background: when more messages arrived while the app was closed than the
  // first page shows, the missing ones are fetched (quietly, page by page) until they meet the history
  // already on the device. A chat that has no device copy yet gets its recent history (10 pages).
  // Only encrypted envelopes are stored - exactly what the server holds - and nothing is shown or
  // decrypted until the user scrolls there.
  const gapFilledRef = useRef<Set<string>>(new Set());
  const fillHistoryGapRef = useRef<(convId: string, oldestFetchedAt: string) => Promise<void>>(async () => {});
  fillHistoryGapRef.current = async (convId: string, oldestFetchedAt: string) => {
    if (!user?.id || getClientPlatform() === 'website') return;
    if (gapFilledRef.current.has(convId)) return;
    gapFilledRef.current.add(convId);
    try {
      const convMeta = conversationsRef.current.find((c) => c.id === convId);
      const local = await loadCachedMessages(user.id, convId, convMeta?.clearedBeforeAt);
      let newestOlder = '';
      for (const m of local) {
        if (m.createdAt < oldestFetchedAt && m.createdAt > newestOlder) newestOlder = m.createdAt;
      }
      const maxPages = newestOlder ? 25 : 10;
      let before = oldestFetchedAt;
      for (let page = 0; page < maxPages; page += 1) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        // Yield to the UI between pages (the user's own actions always go first).
        await new Promise((r) => window.setTimeout(r, page === 0 ? 1500 : 400));
        const data = await apiRequest<{ messages: EncryptedMessage[]; hasMoreOlder?: boolean }>(
          `/conversations/${convId}/messages?limit=40&before=${encodeURIComponent(before)}`
        );
        if (!data.messages.length) return;
        const from = data.hasMoreOlder ? data.messages[0].createdAt : '';
        await saveCachedMessages(user.id, convId, data.messages, { from, to: before });
        before = data.messages[0].createdAt;
        if (!data.hasMoreOlder || (newestOlder && before <= newestOlder)) return;
      }
    } catch {
      gapFilledRef.current.delete(convId); // try again on the next open
    }
  };

  useEffect(() => {
    // R45: ask the browser / WebView never to clear this app's on-device chats (installed apps only).
    if (getClientPlatform() !== 'website') void requestPersistentLocalStorage().catch(() => false);
  }, []);

  // R47: auto-download new photos / videos / stickers of ALL chats in the background (opened or not), so
  // every member's device holds a copy quickly and the cloud copy is removed 5 minutes later.
  // Runs: shortly after start, after any incoming file message, when the app comes back / goes online,
  // and every 2 minutes while the app is running (also minimised / in the background).
  const mediaAutoKeepTimerRef = useRef<number | null>(null);
  const runMediaAutoKeepRef = useRef<() => void>(() => {});
  runMediaAutoKeepRef.current = () => {
    const uid = user?.id;
    if (!uid || !identityKeys) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void autoKeepPendingMedia({
      userId: uid,
      isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
      decryptMeta: async (raw) => {
        try {
          const conv = conversationsRef.current.find((c) => c.id === raw.conversationId);
          const peerKey = conv?.isSelfChat ? identityKeys.publicKeyJwk || conv.peer.publicKeyJwk : conv?.peer.publicKeyJwk;
          const out = await decryptMessageItem({ ...raw, reactions: raw.reactions || [] }, peerKey || null);
          return out.attachment?.decryptedMeta;
        } catch {
          return undefined;
        }
      },
    }).catch(() => 0);
  };
  const scheduleMediaAutoKeep = useCallback((delayMs: number) => {
    if (mediaAutoKeepTimerRef.current != null) window.clearTimeout(mediaAutoKeepTimerRef.current);
    mediaAutoKeepTimerRef.current = window.setTimeout(() => {
      mediaAutoKeepTimerRef.current = null;
      runMediaAutoKeepRef.current();
    }, delayMs);
  }, []);
  const scheduleMediaAutoKeepRef = useRef(scheduleMediaAutoKeep);
  scheduleMediaAutoKeepRef.current = scheduleMediaAutoKeep;
  useEffect(() => {
    if (!user?.id || !identityKeys) return;
    scheduleMediaAutoKeep(4000);
    const iv = window.setInterval(() => runMediaAutoKeepRef.current(), 2 * 60 * 1000);
    const onBack = () => {
      if (document.visibilityState === 'visible') scheduleMediaAutoKeep(1500);
    };
    const onOnline = () => scheduleMediaAutoKeep(1500);
    document.addEventListener('visibilitychange', onBack);
    window.addEventListener('online', onOnline);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onBack);
      window.removeEventListener('online', onOnline);
      if (mediaAutoKeepTimerRef.current != null) window.clearTimeout(mediaAutoKeepTimerRef.current);
    };
  }, [user?.id, identityKeys, scheduleMediaAutoKeep]);

  const handleLoadOlderMessages = async () => {
    if (!activeConversationId || loadingOlder || !hasMoreOlder || messages.length === 0) return;
    const oldest = messages[0];
    if (!oldest) return;

    const scrollEl = messagesScrollRef.current;
    const prevScrollHeight = scrollEl ? scrollEl.scrollHeight : 0;

    setLoadingOlder(true);
    try {
      let data: { messages: EncryptedMessage[]; hasMoreOlder?: boolean };
      const offlineNow = isOffline || (typeof navigator !== 'undefined' && navigator.onLine === false);
      if (offlineNow && user?.id) {
        // R45: offline - older messages come from this device's copy of the chat.
        const convMeta = conversationsRef.current.find((c) => c.id === activeConversationId);
        const local = await loadCachedMessages(user.id, activeConversationId, convMeta?.clearedBeforeAt);
        const older = local.filter((m) => m.createdAt < oldest.createdAt);
        data = { messages: older.slice(Math.max(0, older.length - 40)), hasMoreOlder: older.length > 40 };
      } else {
        data = await apiRequest<{ messages: EncryptedMessage[]; hasMoreOlder?: boolean }>(
          `/conversations/${activeConversationId}/messages?limit=40&before=${encodeURIComponent(oldest.createdAt)}`
        );
        if (user?.id) {
          // R45: keep every page the user scrolls through on the device (WhatsApp / Telegram style).
          const from = data.hasMoreOlder && data.messages[0] ? data.messages[0].createdAt : '';
          void saveCachedMessages(user.id, activeConversationId, data.messages, { from, to: oldest.createdAt });
        }
      }
      if (activeConvIdRef.current !== activeConversationId) return;

      const conv = conversationsRef.current.find((c) => c.id === activeConversationId);
      const syncedOlder = data.messages.map((m) => applyCachedDecryptionSync(m));

      shouldScrollToBottomRef.current = false;
      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => m.id));
        const uniqueOlder = syncedOlder.filter((m) => !existingIds.has(m.id));
        const next = [...uniqueOlder, ...prev];
        messagesCacheRef.current.set(activeConversationId, next);
        return next;
      });
      setHasMoreOlder(Boolean(data.hasMoreOlder));
      hasMoreOlderCacheRef.current.set(activeConversationId, Boolean(data.hasMoreOlder));

      window.requestAnimationFrame(() => {
        if (scrollEl) {
          scrollEl.scrollTop = scrollEl.scrollHeight - prevScrollHeight;
        }
      });

      const olderPeerKey = conv?.isSelfChat
        ? identityKeys?.publicKeyJwk || conv.peer.publicKeyJwk
        : conv?.peer.publicKeyJwk;
      decryptMessagesInBackground(activeConversationId, syncedOlder, olderPeerKey);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load older messages.', 'error');
    } finally {
      setLoadingOlder(false);
    }
  };

  useEffect(() => {
    loadConversations();
    refreshUserStorage();
  }, [loadConversations, refreshUserStorage]);

  const ensuredConvFetchRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeConversationId) {
      ensuredConvFetchRef.current = null;
      return;
    }
    if (!hasSyncedConvs) return;
    if (conversationsRef.current.some((c) => c.id === activeConversationId)) return;
    if (ensuredConvFetchRef.current === activeConversationId) return;
    ensuredConvFetchRef.current = activeConversationId;
    void loadConversations();
  }, [activeConversationId, hasSyncedConvs, loadConversations]);

  // Whenever identity keys become ready, hydrate any cached messages or missing attachment metadata
  useEffect(() => {
    if (!identityKeys || !activeConversationId) return;
    const cached = messagesCacheRef.current.get(activeConversationId);
    if (!cached || cached.length === 0) return;
    const conv = conversationsRef.current.find((c) => c.id === activeConversationId);
    const peerPub = conv?.isSelfChat
      ? identityKeys.publicKeyJwk || conv.peer.publicKeyJwk
      : conv?.peer.publicKeyJwk;
    void decryptMessagesInBackground(activeConversationId, cached, peerPub);
  }, [activeConversationId, decryptMessagesInBackground, identityKeys]);

  // Round 36: a group key generation arrived after messages were loaded -> retry the ones that failed.
  useEffect(() => {
    if (!activeIsGroup || !identityKeys || !activeConversationId || groupKeysTick === 0) return;
    const cached = messagesCacheRef.current.get(activeConversationId);
    if (!cached || !cached.some((m) => m.decryptionError)) return;
    const retry = cached.map((m) => (m.decryptionError ? { ...m, decryptionError: false, plaintext: undefined } : m));
    void decryptMessagesInBackground(activeConversationId, retry);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupKeysTick]);

  const loadConversationCalls = useCallback(
    async (convId: string) => {
      try {
        const data = await apiRequest<{ calls: CallLogItem[] }>(`/conversations/${convId}/calls`);
        const nextCalls = data.calls || [];
        convCallsCacheRef.current.set(convId, nextCalls);
        if (user?.id) {
          void saveCachedConversationCalls(user.id, convId, nextCalls);
        }
        if (activeConvIdRef.current === convId) {
          setConvCalls(nextCalls);
        }
      } catch {
        // Non-fatal
      }
    },
    [user?.id]
  );

  // Only trigger conversation load when activeConversationId changes (never on peer object reference changes)
  useEffect(() => {
    setTrustedPopupPeer(null);
    setContactMenuOpen(false);
    setMediaModalOpen(false);
    if (activeConversationId) {
      lastOpenedConvRef.current = null;
      scrollBehaviorModeRef.current = 'instant';
      shouldScrollToBottomRef.current = true;
      loadMessages(activeConversationId);
      setReplyTo(null);
      setEditingMsg(null);
      setEmojiOpen(false);
      setPendingFile(null);
      setPendingExtraFiles([]);
      const pendingJump = pendingSearchJumpRef.current;
      if (pendingJump && pendingJump.convId === activeConversationId) {
        setMsgSearchOpen(true);
        setMsgSearchQuery(pendingJump.query);
        setJumpTargetMsgId(pendingJump.messageId);
        pendingSearchJumpRef.current = null;
      } else {
        setMsgSearchOpen(false);
        setMsgSearchQuery('');
        setJumpTargetMsgId(null);
      }
      setChatMenuOpen(false);
    } else {
      lastOpenedConvRef.current = null;
      setMessages([]);
      setConvCalls([]);
      setHasMoreOlder(false);
    }
  }, [activeConversationId, loadMessages]);

  // Periodically remove expired disappearing messages locally & from IndexedDB
  useEffect(() => {
    if (!activeConversationId) return;
    const pruneLocalExpired = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const nowIso = new Date().toISOString();
      let removedAny = false;
      setMessages((prev) => {
        const expired = prev.filter((m) => m.expiresAt && m.expiresAt <= nowIso);
        if (expired.length === 0) return prev;
        removedAny = true;
        const next = prev.filter((m) => !m.expiresAt || m.expiresAt > nowIso);
        messagesCacheRef.current.set(activeConversationId, next);
        if (user?.id) {
          for (const ex of expired) {
            void removeCachedMessage(user.id, ex.id);
          }
        }
        return next;
      });
      if (removedAny) {
        loadConversations();
      }
    };
    const interval = window.setInterval(pruneLocalExpired, 60000);
    return () => window.clearInterval(interval);
  }, [activeConversationId, loadConversations, user?.id]);

  useEffect(() => {
    return subscribeConversationCallsChanged((convId) => {
      if (convId === activeConvIdRef.current) {
        void loadConversationCalls(convId);
      } else {
        convCallsCacheRef.current.delete(convId);
      }
    });
  }, [loadConversationCalls, subscribeConversationCallsChanged]);

  // Handle Service Worker notification click deep-linking into a conversation
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (evt: MessageEvent) => {
      const data = evt.data as { type?: string; conversationId?: string | null } | null;
      if (data?.type === 'p2p:open-conversation' && data.conversationId) {
        onSelectConversation(data.conversationId);
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
    };
  }, [onSelectConversation]);

  // Mark messages read whenever user focuses/returns to an open conversation
  useEffect(() => {
    if (!activeConversationId) return;
    const markVisibleConversationRead = () => {
      if (document.visibilityState !== 'visible') return;
      const conv = conversationsRef.current.find((c) => c.id === activeConversationId);
      if (!conv || conv.isSelfChat) return;
      const cached = messagesCacheRef.current.get(activeConversationId) || [];
      const hasUnread =
        (conv.unreadCount || 0) > 0 ||
        Boolean(conv.isMarkedUnread) ||
        cached.some((m) => m.senderId !== user?.id && !m.readAt && !m.deletedForEveryone);
      if (!hasUnread) return;
      apiRequest(`/conversations/${activeConversationId}/read`, { method: 'POST' }).catch(() => {});
      setConversations((prev) =>
        prev.map((c) =>
          c.id === activeConversationId ? { ...c, unreadCount: 0, isMarkedUnread: false } : c
        )
      );
    };

    window.addEventListener('focus', markVisibleConversationRead);
    document.addEventListener('visibilitychange', markVisibleConversationRead);
    return () => {
      window.removeEventListener('focus', markVisibleConversationRead);
      document.removeEventListener('visibilitychange', markVisibleConversationRead);
    };
  }, [activeConversationId, user?.id]);

  // Show Verified Active User popup in chat if the peer has >= 1 week account age and sent message(s)
  useEffect(() => {
    if (!activeConversation || activeConversation.isSelfChat) return;
    const hasPeerMessage = messages.some(
      (m) => m.senderId === activeConversation.peer.id && !m.deletedForEveryone
    );
    if (hasPeerMessage) {
      triggerTrustedWeekPopup(activeConversation.peer);
    }
  }, [activeConversation, messages, triggerTrustedWeekPopup]);

  // Instant bottom-pinning & smooth new-message scroll handled synchronously in useLayoutEffect below

  // Unified real-time incoming message handler (used by WebSocket, Metered Realtime & Supabase Realtime)
  const handleIncomingMessageEvent = useCallback(
    async (raw: EncryptedMessage) => {
      const alreadyProcessedIncoming = Boolean(raw.id && seenIncomingMsgIdsRef.current.has(raw.id));
      if (raw.id) {
        seenIncomingMsgIdsRef.current.add(raw.id);
        if (seenIncomingMsgIdsRef.current.size > 500) {
          const oldestSeen = seenIncomingMsgIdsRef.current.values().next().value;
          if (oldestSeen) seenIncomingMsgIdsRef.current.delete(oldestSeen);
        }
      }

      const conv = conversationsRef.current.find((c) => c.id === raw.conversationId);
      const targetPubKey = conv?.isSelfChat
        ? identityKeys?.publicKeyJwk || conv.peer.publicKeyJwk
        : conv?.peer.publicKeyJwk;
      const decrypted = await decryptMessageItem(raw, targetPubKey);

      const isActive = raw.conversationId === activeConvIdRef.current;
      const isViewingTab =
        typeof document !== 'undefined' && document.visibilityState === 'visible';
      // Round 41: @mentioned in a group -> notify even if the group is muted.
      const rawMentions = (raw as EncryptedMessage & { mentions?: unknown }).mentions;
      const mentionsMe = Boolean(
        user?.id && Array.isArray(rawMentions) && rawMentions.includes(user.id)
      );

      if (isActive) {
        scrollBehaviorModeRef.current = 'smooth';
        shouldScrollToBottomRef.current = true;
        setMessages((prev) => {
          const existingIdx = prev.findIndex(
            (m) =>
              m.id === decrypted.id ||
              (decrypted.clientId && m.clientId === decrypted.clientId)
          );
          let next: EncryptedMessage[];
          if (existingIdx >= 0) {
            next = prev.map((m, idx) =>
              idx === existingIdx
                ? {
                    ...decrypted,
                    // Round 41: a photo that was uploading keeps its place (albums don't reshuffle).
                    ...(m.id.startsWith('temp-') && m.attachment ? { createdAt: m.createdAt } : {}),
                    deliveryState: 'sent',
                  }
                : m
            );
          } else {
            next = [...prev, { ...decrypted, deliveryState: 'sent' }];
          }
          messagesCacheRef.current.set(raw.conversationId, next);
          return next;
        });
        setCacheVersion((v) => v + 1);

        if (raw.senderId !== user?.id && !conv?.isSelfChat) {
          if (conv?.peer) {
            triggerTrustedWeekPopup(conv.peer);
          }
          if (isViewingTab && !alreadyProcessedIncoming) {
            apiRequest(`/conversations/${raw.conversationId}/read`, { method: 'POST' }).catch(
              () => {}
            );
          }
        }
      } else {
        const cached = messagesCacheRef.current.get(raw.conversationId);
        if (cached) {
          const exists = cached.some(
            (m) =>
              m.id === decrypted.id ||
              (decrypted.clientId && m.clientId === decrypted.clientId)
          );
          if (!exists) {
            messagesCacheRef.current.set(raw.conversationId, [...cached, decrypted]);
            setCacheVersion((v) => v + 1);
          }
        }
      }

      // Immediately update conversation sidebar preview, ordering & unread count (deduplicated across transports)
      let conversationKnown = false;
      setConversations((prev) => {
        const idx = prev.findIndex((c) => c.id === raw.conversationId);
        if (idx < 0) return prev;
        conversationKnown = true;
        const target = prev[idx];
        const previewText = decrypted.deletedForEveryone
          ? '\u00a0'
          : decrypted.attachment?.decryptedMeta?.sticker
            ? 'Sticker'
          : decrypted.attachment
            ? decrypted.attachment.decryptedMeta?.fileName || decrypted.plaintext || 'Encrypted file'
            : stickerAwareText(decrypted.plaintext) || 'Encrypted message';

        const nextUnreadCount = target.isSelfChat
          ? 0
          : isActive && isViewingTab
            ? 0
            : alreadyProcessedIncoming
              ? target.unreadCount
              : raw.senderId !== user?.id
                ? (target.unreadCount || 0) + 1
                : isActive
                  ? 0
                  : target.unreadCount;

        const updatedConv: ConversationSummary = {
          ...target,
          updatedAt: decrypted.createdAt,
          unreadCount: nextUnreadCount,
          isMarkedUnread:
            isActive && isViewingTab ? false : target.isMarkedUnread,
          lastMessage: {
            id: decrypted.id,
            senderId: decrypted.senderId,
            ciphertext: decrypted.ciphertext,
            iv: decrypted.iv,
            senderPublicKey: decrypted.senderPublicKey,
            messageType: decrypted.messageType,
            deletedForEveryone: decrypted.deletedForEveryone,
            deliveredAt: decrypted.deliveredAt,
            readAt: decrypted.readAt,
            createdAt: decrypted.createdAt,
            previewText,
          },
        };

        const rest = prev.filter((c) => c.id !== raw.conversationId);
        const combined = [updatedConv, ...rest];
        combined.sort((a, b) => {
          if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
          return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
        });
        return combined;
      });

      if (user?.id) {
        void saveCachedMessages(user.id, raw.conversationId, [raw], false);
      }

      if (!conversationKnown) {
        loadConversations();
      }

      // Notify user when receiving a message from another user (respect per-chat mute)
      if (
        raw.senderId !== user?.id &&
        !conv?.isSelfChat &&
        (!conv?.isMuted || mentionsMe) &&
        !decrypted.deletedForEveryone &&
        !notifiedMessageIdsRef.current.has(decrypted.id)
      ) {
        notifiedMessageIdsRef.current.add(decrypted.id);
        if (notifiedMessageIdsRef.current.size > 500) {
          const oldest = notifiedMessageIdsRef.current.values().next().value;
          if (oldest) notifiedMessageIdsRef.current.delete(oldest);
        }

        const isFocused = typeof document !== 'undefined' && document.hasFocus();
        const senderName = conv?.peer.displayName || conv?.peer.username || 'New message';
        const rawPreviewBody = decrypted.attachment?.decryptedMeta?.sticker
          ? 'Sticker'
          : decrypted.attachment
          ? decrypted.attachment.decryptedMeta?.fileName ||
            decrypted.plaintext ||
            'Sent an encrypted attachment'
          : stickerAwareText(decrypted.plaintext) || 'New encrypted message';
        const previewBody = formatTextForPlainNotification(
          mentionsMe ? `Mentioned you: ${rawPreviewBody}` : rawPreviewBody
        );

        if (!isActive || !isViewingTab || !isFocused) {
          const canShowOsNotif =
            (!isViewingTab || !isFocused) && getNotificationPermission() === 'granted';

          // When backgrounded/unfocused with OS notifications granted, let the OS notification
          // play the mobile device's default sound instead of a synthetic WebAudio tone.
          if (!canShowOsNotif && notifSoundEnabled) {
            playIncomingMessageTone();
          }

          if (canShowOsNotif) {
            void showIncomingBrowserNotification({
              title: senderName,
              body: previewBody,
              tag: `p2p-conv-${raw.conversationId}`,
              vibrate: [140, 60, 140],
              data: {
                type: 'message',
                conversationId: raw.conversationId,
                messageId: decrypted.id,
                url: `/chats/${raw.conversationId}`,
              },
              onClick: () => onSelectConversation(raw.conversationId),
            });
          } else if (isViewingTab && !isActive) {
            showToast(`${senderName}: ${previewBody.slice(0, 80)}`, 'info');
          }
        }
      }
    },
    [
      decryptMessageItem,
      loadConversations,
      notifSoundEnabled,
      onSelectConversation,
      showToast,
      triggerTrustedWeekPopup,
      user?.id,
    ]
  );

  // Unified real-time delete handler (both WS and Supabase Realtime)
  const handleRemoteDeleteEvent = useCallback(
    (payload: {
      conversationId: string;
      messageId: string;
      scope: 'everyone' | 'self';
    }) => {
      const { conversationId, messageId, scope } = payload;
      purgeDecryptedMessageCache(messageId);
      if (user?.id && scope === 'self') {
        void removeCachedMessage(user.id, messageId);
      }

      // Round 39 (Telegram style): "delete for everyone" removes the message from every device as if it was
      // never sent: out of memory, out of the offline cache, out of replies / previews. No "deleted" notice.
      if (user?.id && scope === 'everyone') void removeCachedMessage(user.id, messageId);

      const cached = messagesCacheRef.current.get(conversationId);
      if (cached && cached.some((m) => m.id === messageId)) {
        messagesCacheRef.current.set(
          conversationId,
          cached.filter((m) => m.id !== messageId)
        );
        setCacheVersion((v) => v + 1);
      }

      if (conversationId === activeConvIdRef.current) {
        shouldScrollToBottomRef.current = false;
        setMessages((prev) => (prev.some((m) => m.id === messageId) ? prev.filter((m) => m.id !== messageId) : prev));
        // A reply / edit that was being written for this message is cancelled with it.
        setReplyTo((r) => (r && r.id === messageId ? null : r));
        if (editingMsgRef.current?.id === messageId) {
          setEditingMsg(null);
          setComposerText('');
        }
      }

      // The chat list now shows the message before it (fetched from the server, which skips revoked ones),
      // and the unread badge drops if the revoked message was unread.
      loadConversations();
    },
    [loadConversations, user?.id]
  );

  // Keep latest handlers in a ref so subscribeWs never unsubscribes/resubscribes on every render
  const wsEventProcessorRef = useRef<(event: string, data: Record<string, unknown>) => void>(
    () => {}
  );

  wsEventProcessorRef.current = async (event, data) => {
    if (event === 'ws:ready') {
      if (Date.now() - lastConvsLoadedAtRef.current > 2500) {
        loadConversations();
      }
      if (activeConvIdRef.current) {
        loadMessages(activeConvIdRef.current, { silent: true });
      }
      return;
    }

    if (event === 'presence:update') {
      const targetId = String(data.userId || '');
      const isOnline = Boolean(data.isOnline);
      const lastSeenAt = (data.lastSeenAt as string | null) ?? null;
      setConversations((prev) =>
        prev.map((c) =>
          c.peer.id === targetId
            ? { ...c, peer: { ...c.peer, isOnline, lastSeenAt } }
            : c
        )
      );
      return;
    }

    if (event === 'typing:update') {
      const convId = String(data.conversationId || '');
      const isTyping = Boolean(data.isTyping);
      if (!convId) return;
      const existingTimer = peerTypingTimersRef.current.get(convId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        peerTypingTimersRef.current.delete(convId);
      }
      if (isTyping && typeof data.userId === 'string') groupTypingWhoRef.current.set(convId, data.userId);
      setPeerTyping((prev) => ({ ...prev, [convId]: isTyping }));
      if (isTyping) {
        const timeoutId = window.setTimeout(() => {
          peerTypingTimersRef.current.delete(convId);
          setPeerTyping((prev) => ({ ...prev, [convId]: false }));
        }, 4500);
        peerTypingTimersRef.current.set(convId, timeoutId);
      }
      return;
    }

    if (event === 'conversation:created') {
      loadConversations();
      return;
    }

    if (event === 'group:update') {
      // Round 36: a group was created / renamed / changed members -> refresh (new key generation too).
      const convId = String(data.conversationId || '');
      const reason = String(data.reason || '');
      const targetUserId = String(data.userId || '');
      if (convId && (reason === 'removed' || reason === 'left') && targetUserId && targetUserId === user?.id) {
        // Round 36: I was removed / left on another device -> drop this group's keys right away.
        forgetGroup(convId);
        messagesCacheRef.current.delete(convId);
        void removeCachedConversationData(user.id, convId);
      }
      void loadConversations().then(() => {
        if (
          convId &&
          (reason === 'removed' || reason === 'left') &&
          !conversationsRef.current.some((c) => c.id === convId) &&
          activeConvIdRef.current === convId
        ) {
          onSelectConversation(null);
          if (reason === 'removed') showToast('You are no longer a member of this group.', 'info');
        }
      });
      return;
    }

    if (event === 'conversation:updated') {
      const convId = String(data.conversationId || '');
      const secs = Number(data.disappearingSeconds ?? 0);
      if (convId) {
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, disappearingSeconds: secs } : c))
        );
      }
      return;
    }

    if (event === 'conversation:cleared') {
      const convId = String(data.conversationId || '');
      const isDeleted = Boolean(data.deleted);
      const scope = String(data.scope || 'self');
      const clearedBy = typeof data.clearedBy === 'string' ? data.clearedBy : null;
      if (convId) {
        messagesCacheRef.current.delete(convId);
        convCallsCacheRef.current.delete(convId);
        if (user?.id) {
          void removeCachedConversationData(user.id, convId);
        }
        if (activeConvIdRef.current === convId) {
          setMessages([]);
          setConvCalls([]);
          if (isDeleted) onSelectConversation(null);
        }
        if (scope === 'everyone' && clearedBy && clearedBy !== user?.id) {
          showToast('Chat messages were cleared for everyone.', 'info');
        }
        loadConversations();
      }
      return;
    }

    if (event === 'message:new') {
      await handleIncomingMessageEvent(data as unknown as EncryptedMessage);
      // R47: a photo / video arrived (any chat) -> fetch it in the background shortly.
      if ((data as { attachment?: unknown }).attachment) scheduleMediaAutoKeepRef.current(1200);
      return;
    }

    if (event === 'message:edit') {
      const messageId = String(data.messageId || '');
      const convId = String(data.conversationId || '');
      const ciphertext = String(data.ciphertext || '');
      const iv = String(data.iv || '');
      const senderPublicKey = data.senderPublicKey as JsonWebKey;
      const editedAt = String(data.editedAt || '');
      const recoveredPlaintext =
        typeof data.recoveredPlaintext === 'string' ? data.recoveredPlaintext : undefined;

      purgeDecryptedMessageCache(messageId);
      let plain: string | undefined;
      if (identityKeys) {
        try {
          const conv = conversationsRef.current.find((c) => c.id === convId);
          const editGroupPair = isGroupConversationId(convId)
            ? getGroupKeysForSenderKey(convId, senderPublicKey)
            : null;
          const targetKey = editGroupPair ? editGroupPair.pub : conv?.peer.publicKeyJwk || senderPublicKey;
          plain = await decryptTextFromPeer(
            ciphertext,
            iv,
            editGroupPair ? editGroupPair.priv : identityKeys.privateKeyJwk,
            targetKey
          );
        } catch {
          plain = recoveredPlaintext;
        }
      } else {
        plain = recoveredPlaintext;
      }

      if (plain !== undefined) {
        setCachedDecryptedMessage(
          buildMessageDecryptCacheKey(messageId, editedAt, ciphertext, iv),
          { plaintext: plain }
        );

        const cached = messagesCacheRef.current.get(convId);
        if (cached) {
          messagesCacheRef.current.set(
            convId,
            cached.map((m) =>
              m.id === messageId ? { ...m, ciphertext, iv, plaintext: plain, editedAt } : m
            )
          );
        }

        if (convId === activeConvIdRef.current) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === messageId ? { ...m, ciphertext, iv, plaintext: plain, editedAt } : m
            )
          );
        }
      }
      loadConversations();
      return;
    }

    if (event === 'message:delete') {
      const messageId = String(data.messageId || '');
      const convId = String(data.conversationId || '');
      const scope = data.scope === 'self' ? 'self' : 'everyone';
      handleRemoteDeleteEvent({ conversationId: convId, messageId, scope });
      return;
    }

    if (event === 'message:delivered') {
      const convId = String(data.conversationId || '');
      const messageId = String(data.messageId || '');
      const deliveredAt = String(data.deliveredAt || '');

      const cached = messagesCacheRef.current.get(convId);
      if (cached) {
        messagesCacheRef.current.set(
          convId,
          cached.map((m) => (m.id === messageId ? { ...m, deliveredAt } : m))
        );
      }

      if (convId === activeConvIdRef.current) {
        shouldScrollToBottomRef.current = false;
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, deliveredAt } : m))
        );
      }

      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId && c.lastMessage && c.lastMessage.id === messageId
            ? { ...c, lastMessage: { ...c.lastMessage, deliveredAt } }
            : c
        )
      );
      return;
    }

    if (event === 'platform:settings_updated' || event === 'account:tier_updated') {
      refreshUserStorage();
      return;
    }

    if (event === 'buddy:models_updated') {
      // The admin changed this user's buddies (e.g. revoked one): refresh the list now.
      void fetchBuddyModels().catch(() => undefined);
      return;
    }

    if (event === 'exclusives:updated') {
      const list = (data as { emojis?: ExclusiveEmojiItem[] })?.emojis;
      if (Array.isArray(list)) {
        setExclusiveCatalogFromWs(list);
      } else {
        void fetchExclusiveCatalog(true);
      }
      return;
    }

    if (event === 'account:badge_updated') {
      const targetUserId = String(data.userId || '');
      const nextBadge = (data.verificationBadge as VerificationBadge) || 'none';
      if (targetUserId) {
        setConversations((prev) =>
          prev.map((c) =>
            c.peer.id === targetUserId
              ? { ...c, peer: { ...c.peer, verificationBadge: nextBadge } }
              : c
          )
        );
      }
      return;
    }

    if (event === 'buddy:emotion') {
      dispatchBuddyEmotion({
        emotion: (data.emotion as BuddyEmotion) || 'love',
        bubble: typeof data.bubble === 'string' ? data.bubble : undefined,
        conversationId: typeof data.conversationId === 'string' ? data.conversationId : undefined,
      });
      return;
    }

    if (event === 'buddy:error') {
      showToast(String(data.error || 'Unable to reach Miko right now.'), 'error');
      return;
    }

    if (event === 'message:reaction') {
      const convId = String(data.conversationId || '');
      const messageId = String(data.messageId || '');
      const reactions = (Array.isArray(data.reactions) ? data.reactions : []) as MessageReaction[];

      const cached = messagesCacheRef.current.get(convId);
      if (cached) {
        messagesCacheRef.current.set(
          convId,
          cached.map((m) => (m.id === messageId ? { ...m, reactions } : m))
        );
      }

      if (convId === activeConvIdRef.current) {
        shouldScrollToBottomRef.current = false;
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, reactions } : m))
        );
      }
      return;
    }

    if (event === 'message:read') {
      const convId = String(data.conversationId || '');
      const readAt = String(data.readAt || '');

      const cached = messagesCacheRef.current.get(convId);
      if (cached) {
        messagesCacheRef.current.set(
          convId,
          cached.map((m) =>
            m.senderId === user?.id && !m.readAt
              ? { ...m, readAt, deliveredAt: m.deliveredAt || readAt }
              : m
          )
        );
      }

      if (convId === activeConvIdRef.current) {
        shouldScrollToBottomRef.current = false;
        setMessages((prev) =>
          prev.map((m) =>
            m.senderId === user?.id && !m.readAt
              ? { ...m, readAt, deliveredAt: m.deliveredAt || readAt }
              : m
          )
        );
      }

      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId && c.lastMessage && c.lastMessage.senderId === user?.id && !c.lastMessage.readAt
            ? {
                ...c,
                lastMessage: {
                  ...c.lastMessage,
                  readAt,
                  deliveredAt: c.lastMessage.deliveredAt || readAt,
                },
              }
            : c
        )
      );
    }
  };

  // Real-time WebSocket subscription (registered once per session)
  useEffect(() => {
    void fetchExclusiveCatalog();
    const unsub = subscribeWs((event, data) => {
      wsEventProcessorRef.current(event, data);
    });
    return unsub;
  }, [subscribeWs]);

  const adjustComposerHeight = useCallback((targetEl?: HTMLTextAreaElement | null) => {
    const el = targetEl ?? composerInputRef.current;
    if (!el) return;
    // 6 lines * 22px line-height + 10px vertical padding (py-[5px]) = 142px
    const maxHeight = 142;
    const minHeight = 32;
    const prevScrollTop = el.scrollTop;
    const prevOverflow = el.style.overflowY;
    const prevHeight = el.style.height;
    el.style.overflowY = 'hidden';
    el.style.height = 'auto';
    const scrollHeight = el.scrollHeight;
    const nextHeight = Math.min(Math.max(minHeight, scrollHeight), maxHeight);
    const nextOverflow = scrollHeight > maxHeight ? 'auto' : 'hidden';
    const nextHeightStr = `${nextHeight}px`;
    if (prevHeight !== nextHeightStr) {
      el.style.height = nextHeightStr;
    } else {
      el.style.height = prevHeight;
    }
    if (prevOverflow !== nextOverflow) {
      el.style.overflowY = nextOverflow;
    } else {
      el.style.overflowY = prevOverflow;
    }
    if (!el.value) {
      el.scrollTop = 0;
    } else if (scrollHeight > maxHeight) {
      el.scrollTop = prevScrollTop;
    }
  }, []);

  // Round 39: measure the floating header / composer layers and expose their heights as CSS variables on
  // the stage. The message list uses them as top / bottom padding, so the first and the last message can
  // always be scrolled fully clear of the glass, while everything in between scrolls underneath it.
  // If the composer grows (multi-line text, reply bar) while the user is at the bottom, stay pinned there.
  useLayoutEffect(() => {
    const stage = chatStageRef.current;
    const top = chatTopLayerRef.current;
    const bottom = chatBottomLayerRef.current;
    if (!stage || !top || !bottom) return;
    let lastTop = -1;
    let lastBottom = -1;
    const apply = () => {
      const t = Math.round(top.getBoundingClientRect().height);
      const b = Math.round(bottom.getBoundingClientRect().height);
      if (t === lastTop && b === lastBottom) return;
      const sc = messagesScrollRef.current;
      const wasAtBottom = isAtBottomRef.current || (sc ? sc.scrollHeight - sc.scrollTop - sc.clientHeight < 96 : false);
      lastTop = t;
      lastBottom = b;
      stage.style.setProperty('--p2p-chat-top', `${t}px`);
      stage.style.setProperty('--p2p-chat-bottom', `${b}px`);
      if (sc && wasAtBottom) sc.scrollTop = sc.scrollHeight;
    };
    apply();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(apply);
    ro.observe(top);
    ro.observe(bottom);
    return () => ro.disconnect();
  }, [activeConversation?.id, activeConversation?.isBlocked]);

  // Track whether the user is currently scrolled to the bottom so multi-frame keyboard / banner
  // animations keep the latest messages pinned above the composer without jumping scrolled-up readers.
  useEffect(() => {
    const sc = messagesScrollRef.current;
    if (!sc) return;
    const onScroll = () => {
      isAtBottomRef.current = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 96;
    };
    onScroll();
    sc.addEventListener('scroll', onScroll, { passive: true });
    return () => sc.removeEventListener('scroll', onScroll);
  }, [activeConversation?.id]);

  // Keep the composer glued directly above the mobile software keyboard (iOS Safari, PWA, Android WebView)
  // using visualViewport, with zero gap/jump and keeping the message list pinned to bottom when at bottom.
  useEffect(() => {
    const root = chatRootRef.current;
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!root || !vv) return;
    let rafId = 0;
    let baseHeight = Math.max(window.innerHeight, Math.round(vv.height));
    let lastKbInset = 0;

    const resetRootStyles = () => {
      root.style.position = '';
      root.style.top = '';
      root.style.left = '';
      root.style.right = '';
      root.style.height = '';
      delete root.dataset.keyboardOpen;
      if (lastKbInset !== 0) {
        lastKbInset = 0;
        setKbInset(0);
      }
    };

    const syncViewport = () => {
      rafId = 0;
      if (vv.scale > 1.01) {
        resetRootStyles();
        return;
      }
      const vh = Math.round(vv.height);
      const offsetTop = Math.round(vv.offsetTop);
      const winH = window.innerHeight;
      if (vh > baseHeight || Math.abs(winH - baseHeight) > 220) {
        baseHeight = Math.max(winH, vh);
      }
      const keyboardLikelyOpen =
        winH - vh > 80 || (baseHeight - vh > 120 && document.activeElement === composerInputRef.current);
      const viewportShifted = Math.abs(offsetTop) > 1 || Math.abs(winH - vh) > 2;
      const nextKbInset = keyboardLikelyOpen ? Math.max(0, winH - vh) : 0;
      if (Math.abs(nextKbInset - lastKbInset) > 2) {
        lastKbInset = nextKbInset;
        setKbInset(nextKbInset);
      }

      const sc = messagesScrollRef.current;
      const wasAtBottom = isAtBottomRef.current || (sc ? sc.scrollHeight - sc.scrollTop - sc.clientHeight < 96 : false);

      if (keyboardLikelyOpen || viewportShifted) {
        root.style.position = 'fixed';
        root.style.left = '0px';
        root.style.right = '0px';
        root.style.top = `${Math.max(0, offsetTop)}px`;
        root.style.height = `${vh}px`;
        if (keyboardLikelyOpen) {
          root.dataset.keyboardOpen = 'true';
        } else {
          delete root.dataset.keyboardOpen;
        }
      } else {
        resetRootStyles();
      }

      if (sc && wasAtBottom) {
        if (composerScrollRafRef.current !== null) {
          window.cancelAnimationFrame(composerScrollRafRef.current);
        }
        composerScrollRafRef.current = window.requestAnimationFrame(() => {
          composerScrollRafRef.current = null;
          if (messagesScrollRef.current) {
            messagesScrollRef.current.scrollTop = messagesScrollRef.current.scrollHeight;
            isAtBottomRef.current = true;
          }
        });
      }
    };

    const scheduleSync = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(syncViewport);
    };

    const onOrientationChange = () => {
      baseHeight = window.innerHeight;
      scheduleSync();
    };

    vv.addEventListener('resize', scheduleSync, { passive: true });
    vv.addEventListener('scroll', scheduleSync, { passive: true });
    window.addEventListener('resize', scheduleSync, { passive: true });
    window.addEventListener('orientationchange', onOrientationChange, { passive: true });

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (composerScrollRafRef.current !== null) {
        window.cancelAnimationFrame(composerScrollRafRef.current);
        composerScrollRafRef.current = null;
      }
      vv.removeEventListener('resize', scheduleSync);
      vv.removeEventListener('scroll', scheduleSync);
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('orientationchange', onOrientationChange);
      resetRootStyles();
    };
  }, []);

  useLayoutEffect(() => {
    adjustComposerHeight();
  }, [
    composerText,
    activeConversationId,
    activeConversation?.id,
    activeConversation?.isBlocked,
    isOffline,
    platformStatus?.messagingEnabled,
    sidebarTab,
    adjustComposerHeight,
  ]);

  useEffect(() => {
    const el = composerInputRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let lastWidth = el.clientWidth;
    let rafId = 0;
    const observer = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect;
      if (!cr) return;
      if (Math.abs(cr.width - lastWidth) >= 1) {
        lastWidth = cr.width;
        if (rafId) window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          adjustComposerHeight(el);
        });
      }
    });
    observer.observe(el);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [
    activeConversation?.id,
    activeConversation?.isBlocked,
    isOffline,
    platformStatus?.messagingEnabled,
    sidebarTab,
    adjustComposerHeight,
  ]);

  // Real-time Supabase Realtime subscription (dynamically loaded only when Supabase is explicitly enabled)
  // Round 43: picking a Miko command. Like Telegram, a command without arguments is sent at once;
  // one that needs a link ("/add stickers <link>") is put into the box so the link can follow.
  const pickCommand = (c: MikoCommand) => {
    const input = composerInputRef.current;
    if (!input) return;
    setCmdItems([]);
    if (c.arg) {
      const text = `${c.command} `;
      handleTypingChange(text);
      window.requestAnimationFrame(() => {
        input.focus();
        input.setSelectionRange(text.length, text.length);
        adjustComposerHeight(input);
      });
      return;
    }
    handleTypingChange(c.command);
    // Two frames: the composer state must be rendered before the form reads it on submit.
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => {
        input.form?.requestSubmit();
      })
    );
  };

  const pickMention = (m: { username: string }) => {
    const q = mentionQ;
    const input = composerInputRef.current;
    if (!q || !input) return;
    const r = applyMention(input.value, q, m.username);
    handleTypingChange(r.text);
    setMentionQ(null);
    window.requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(r.caret, r.caret);
      adjustComposerHeight(input);
    });
  };

  const handleTypingChange = (val: string) => {
    composerTextRef.current = val;
    setComposerText(val);
    if (activeConversationId && !editingMsg) {
      setChatDraft(activeConversationId, val);
    }
    if (
      !activeConversationId ||
      activeConversation?.isSelfChat ||
      platformStatus?.typingIndicatorsEnabled === false
    ) {
      return;
    }
    const targetConvId = activeConversationId;
    if (!val.trim()) {
      sendWsEvent('typing:stop', { conversationId: targetConvId });
      if (realtimeTransport === 'metered') {
        sendRealtimeTyping(targetConvId, false);
      }
      if (typingTimeoutRef.current) {
        window.clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
      return;
    }
    sendWsEvent('typing:start', { conversationId: targetConvId });
    if (realtimeTransport === 'metered') {
      sendRealtimeTyping(targetConvId, true);
    }
    if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = window.setTimeout(() => {
      typingTimeoutRef.current = null;
      sendWsEvent('typing:stop', { conversationId: targetConvId });
      if (realtimeTransport === 'metered') {
        sendRealtimeTyping(targetConvId, false);
      }
    }, 2000);
  };

  const openSavedMessages = useCallback(async () => {
    if (openingSavedChat) return;
    const existingSelf = conversationsRef.current.find((c) => c.isSelfChat);
    if (existingSelf) {
      onSelectConversation(existingSelf.id);
      return;
    }
    setOpeningSavedChat(true);
    try {
      const res = await apiRequest<{ conversationId: string }>('/conversations/self', {
        method: 'POST',
      });
      await loadConversations();
      onSelectConversation(res.conversationId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to open Saved Messages.', 'error');
    } finally {
      setOpeningSavedChat(false);
    }
  }, [loadConversations, onSelectConversation, openingSavedChat, showToast]);

  const ensurePeerPublicKey = async (): Promise<JsonWebKey | null> => {
    if (!activeConversation) return null;
    if (activeConversation.isGroup) {
      await waitGroupKeys(activeConversation.id);
      return getGroupSendKeys(activeConversation.id)?.pub || null;
    }
    if (activeConversation.isSelfChat) {
      return identityKeys?.publicKeyJwk || activeConversation.peer.publicKeyJwk || null;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return activeConversation.peer.publicKeyJwk || null;
    }
    // The peer key is checked on the server at most every 2 minutes (and when the chat opens), so
    // pressing Send does not wait for a network round trip each time. On a slow network a cached
    // key is used after 2.5 s while the check finishes in the background.
    const peerId = activeConversation.peer.id;
    const cachedKey = activeConversation.peer.publicKeyJwk || null;
    const checkedAt = peerKeyCheckedAtRef.current.get(peerId) || 0;
    if (cachedKey && Date.now() - checkedAt < 120_000) return cachedKey;
    let pending = peerKeyFetchRef.current.get(peerId);
    if (!pending) {
      pending = (async () => {
        try {
          const keyData = await apiRequest<{ publicKeyJwk?: JsonWebKey }>(`/keys/public/${peerId}`);
          if (keyData?.publicKeyJwk) {
            const freshKey = keyData.publicKeyJwk;
            peerKeyCheckedAtRef.current.set(peerId, Date.now());
            if (!cachedKey || cachedKey.x !== freshKey.x || cachedKey.y !== freshKey.y) {
              setConversations((prev) =>
                prev.map((c) =>
                  c.peer.id === peerId
                    ? { ...c, peer: { ...c.peer, publicKeyJwk: freshKey } }
                    : c
                )
              );
            }
            return freshKey;
          }
        } catch {
          // Fall back to cached conversation peer key if transient network failure
        }
        return null;
      })().finally(() => peerKeyFetchRef.current.delete(peerId));
      peerKeyFetchRef.current.set(peerId, pending);
    }
    if (cachedKey) {
      const quick = await Promise.race([
        pending,
        new Promise<undefined>((r) => window.setTimeout(() => r(undefined), 2500)),
      ]);
      return quick || cachedKey;
    }
    return (await pending) || null;
  };
  // Check the peer's key as soon as a chat opens, so the first Send is instant too.
  useEffect(() => {
    if (activeConversation && !activeConversation.isSelfChat && identityKeys) void ensurePeerPublicKey();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConversation?.id, Boolean(identityKeys)]);

  /** Keys used to encrypt a NEW message in this conversation (group generation key or my identity key). */
  const sendKeysFor = (convId: string): { priv: JsonWebKey; pub: JsonWebKey } | null => {
    if (isGroupConversationId(convId)) return getGroupSendKeys(convId);
    return identityKeys ? { priv: identityKeys.privateKeyJwk, pub: identityKeys.publicKeyJwk } : null;
  };

  const sendEncryptedTextPayload = async (
    convId: string,
    plaintext: string,
    peerPubKey: JsonWebKey,
    clientId: string,
    replyToId: string | null
  ) => {
    if (!identityKeys || !user) return;
    // Round 36: in a group the group key (current generation) is used; 1-to-1 chats are unchanged.
    const sendKeys = sendKeysFor(convId);
    if (!sendKeys) {
      showToast('Group keys are still loading on this device. Try again in a moment.', 'error');
      return;
    }
    if (isGroupConversationId(convId)) peerPubKey = sendKeys.pub;
    const tempId = `temp-${clientId}`;
    const createdAt = new Date().toISOString();
    const optimisticMsg: EncryptedMessage = {
      id: tempId,
      clientId,
      conversationId: convId,
      senderId: user.id,
      ciphertext: '',
      iv: '',
      senderPublicKey: sendKeys.pub,
      encryptionVersion: 'ECDH-P256-AES-256-GCM-v1',
      messageType: 'text',
      replyToId,
      editedAt: null,
      deletedForEveryone: false,
      deliveredAt: null,
      readAt: null,
      createdAt,
      attachment: null,
      plaintext,
      deliveryState: navigator.onLine === false ? 'queued' : 'sending',
    };

    scrollBehaviorModeRef.current = 'smooth';
    shouldScrollToBottomRef.current = true;
    setMessages((prev) => {
      const exists = prev.some((m) => m.id === tempId || m.clientId === clientId);
      const next = exists
        ? prev.map((m) => (m.id === tempId || m.clientId === clientId ? optimisticMsg : m))
        : [...prev, optimisticMsg];
      messagesCacheRef.current.set(convId, next);
      return next;
    });

    let ciphertext = '';
    let iv = '';
    try {
      const encrypted = await encryptTextForPeer(
        plaintext,
        sendKeys.priv,
        peerPubKey
      );
      ciphertext = encrypted.ciphertext;
      iv = encrypted.iv;
    } catch (err) {
      setMessages((prev) => {
        const next = prev.map((m) =>
          m.id === tempId || m.clientId === clientId
            ? { ...m, deliveryState: 'failed' as const }
            : m
        );
        messagesCacheRef.current.set(convId, next);
        return next;
      });
      showToast(err instanceof Error ? err.message : 'Unable to encrypt message.', 'error');
      return;
    }

    const queueForOfflineRetry = async () => {
      await enqueueOutboxMessage({
        userId: user.id,
        conversationId: convId,
        clientId,
        createdAt,
        ciphertext,
        iv,
        senderPublicKey: sendKeys.pub,
        replyToId,
      }).catch(() => {});
      setMessages((prev) => {
        const next = prev.map((m) =>
          m.id === tempId || m.clientId === clientId
            ? { ...m, ciphertext, iv, deliveryState: 'queued' as const }
            : m
        );
        messagesCacheRef.current.set(convId, next);
        return next;
      });
    };

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      await queueForOfflineRetry();
      showToast('You are offline. Message encrypted and queued to auto-send.', 'info');
      return;
    }

    try {
      const res = await apiRequest<{ message: EncryptedMessage }>(
        `/conversations/${convId}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            ciphertext,
            iv,
            senderPublicKey: sendKeys.pub,
            replyToId,
            clientMessageId: clientId,
            recoveryPlaintext: plaintext,
            ...(isGroupConversationId(convId)
              ? (() => {
                  const ids = extractMentionIds(plaintext, getGroupInfo(convId), user.id);
                  return ids.length ? { mentions: ids } : {};
                })()
              : {}),
          }),
        }
      );

      setCachedDecryptedMessage(
        buildMessageDecryptCacheKey(res.message.id, null, res.message.ciphertext, res.message.iv),
        { plaintext }
      );

      const confirmedMsg: EncryptedMessage = {
        ...res.message,
        clientId,
        plaintext,
        deliveryState: 'sent',
      };

      void removeOutboxMessage(user.id, clientId);
      void saveCachedMessages(user.id, convId, [res.message], false);

      // Also broadcast E2EE envelope over secondary Metered Realtime if active (never sends plaintext)
      if (realtimeTransport === 'metered') {
        sendRealtimeEncryptedMessage(res.message);
      }

      setMessages((prev) => {
        const replaced = prev.map((m) =>
          m.id === tempId || m.id === res.message.id || m.clientId === clientId
            ? confirmedMsg
            : m
        );
        // Deduplicate if WS event raced with HTTP response
        const seen = new Set<string>();
        const deduped = replaced.filter((m) => {
          if (seen.has(m.id)) return false;
          seen.add(m.id);
          return true;
        });
        messagesCacheRef.current.set(convId, deduped);
        return deduped;
      });

      setConversations((prev) => {
        const idx = prev.findIndex((c) => c.id === convId);
        if (idx < 0) return prev;
        const target = prev[idx];
        const updatedConv: ConversationSummary = {
          ...target,
          updatedAt: confirmedMsg.createdAt,
          lastMessage: {
            id: confirmedMsg.id,
            senderId: confirmedMsg.senderId,
            ciphertext: confirmedMsg.ciphertext,
            iv: confirmedMsg.iv,
            senderPublicKey: confirmedMsg.senderPublicKey,
            messageType: confirmedMsg.messageType,
            deletedForEveryone: false,
            deliveredAt: confirmedMsg.deliveredAt,
            readAt: confirmedMsg.readAt,
            createdAt: confirmedMsg.createdAt,
            previewText: plaintext,
          },
        };
        const rest = prev.filter((c) => c.id !== convId);
        return [updatedConv, ...rest];
      });
    } catch (err) {
      if (err instanceof TypeError || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
        await queueForOfflineRetry();
        showToast('Connection interrupted. Encrypted message queued for retry.', 'info');
        return;
      }
      setMessages((prev) => {
        const next = prev.map((m) =>
          m.id === tempId || m.clientId === clientId
            ? { ...m, deliveryState: 'failed' as const }
            : m
        );
        messagesCacheRef.current.set(convId, next);
        return next;
      });
      showToast(err instanceof Error ? err.message : 'Unable to send message.', 'error');
    }
  };

  // Auto-flush encrypted offline outbox queue when connection comes back
  const flushOutboxQueue = useCallback(async () => {
    if (!user?.id || flushingOutboxRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    flushingOutboxRef.current = true;
    try {
      const queued = await listOutboxMessages(user.id);
      if (queued.length === 0) return;
      for (const item of queued) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) break;
        try {
          const res = await apiRequest<{ message: EncryptedMessage }>(
            `/conversations/${item.conversationId}/messages`,
            {
              method: 'POST',
              body: JSON.stringify({
                ciphertext: item.ciphertext,
                iv: item.iv,
                senderPublicKey: item.senderPublicKey,
                replyToId: item.replyToId,
                clientMessageId: item.clientId,
              }),
            }
          );
          await removeOutboxMessage(user.id, item.clientId);
          void saveCachedMessages(user.id, item.conversationId, [res.message], false);
          if (realtimeTransport === 'metered') {
            sendRealtimeEncryptedMessage(res.message);
          }
          const conv = conversationsRef.current.find((c) => c.id === item.conversationId);
          const peerPub = conv?.isSelfChat
            ? identityKeys?.publicKeyJwk || conv.peer.publicKeyJwk
            : conv?.peer.publicKeyJwk;
          const hydrated = await decryptMessageItem(res.message, peerPub);
          const cached = messagesCacheRef.current.get(item.conversationId);
          if (cached) {
            const next = cached.map((m) =>
              m.clientId === item.clientId || m.id === `temp-${item.clientId}`
                ? { ...hydrated, clientId: item.clientId, deliveryState: 'sent' as const }
                : m
            );
            messagesCacheRef.current.set(item.conversationId, next);
            if (activeConvIdRef.current === item.conversationId) {
              setMessages(next);
            }
          }
        } catch (err) {
          if (err instanceof TypeError) break; // still offline
          await removeOutboxMessage(user.id, item.clientId);
        }
      }
      loadConversations();
    } finally {
      flushingOutboxRef.current = false;
    }
  }, [
    decryptMessageItem,
    identityKeys?.publicKeyJwk,
    loadConversations,
    realtimeTransport,
    sendRealtimeEncryptedMessage,
    user?.id,
  ]);

  useEffect(() => {
    void flushOutboxQueue();
    const handleOnline = () => {
      void flushOutboxQueue();
      loadConversations();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [flushOutboxQueue, loadConversations, wsConnected]);

  const handleRetryMessage = async (failedMsg: EncryptedMessage) => {
    if (failedMsg.clientId && uploadJobsRef.current.has(failedMsg.clientId)) {
      retryUploadJob(failedMsg.clientId); // Round 41: a photo / file whose background upload failed
      return;
    }
    if (!activeConversation || !failedMsg.plaintext) return;
    const peerPubKey = await ensurePeerPublicKey();
    if (!peerPubKey) {
      showToast('Recipient key unavailable.', 'error');
      return;
    }
    const clientId = failedMsg.clientId || crypto.randomUUID();
    await sendEncryptedTextPayload(
      failedMsg.conversationId,
      failedMsg.plaintext,
      peerPubKey,
      clientId,
      failedMsg.replyToId
    );
  };

  // ======================= Round 41: optimistic media sending (Telegram style) =======================
  // The bubble appears at once (local preview + clock); the encrypted upload runs in the background and
  // only that bubble re-renders while it progresses (src/lib/outgoingMedia.ts). Server confirms -> the
  // bubble becomes the real message (tick). Failure -> retry button on the bubble. No "chunk" text.
  type UploadJob = {
    clientId: string;
    tempId: string;
    localAttId: string;
    convId: string;
    peerPubKey: JsonWebKey;
    uploader: { start: () => Promise<EncryptedMessage | null>; cancel: () => Promise<void> };
    lane: 'media' | 'sticker';
    cancelled: boolean;
    running: boolean;
  };
  const uploadJobsRef = useRef(new Map<string, UploadJob>());
  const uploadLanesRef = useRef<Record<'media' | 'sticker', Promise<void>>>({
    media: Promise.resolve(),
    sticker: Promise.resolve(),
  });

  /** Update one chat's message list whether it is on screen or only cached. */
  const patchConvMessages = useCallback(
    (convId: string, fn: (list: EncryptedMessage[]) => EncryptedMessage[]) => {
      if (activeConvIdRef.current === convId) {
        setMessages((prev) => {
          const next = fn(prev);
          if (next === prev) return prev;
          messagesCacheRef.current.set(convId, next);
          return next;
        });
      } else {
        const cached = messagesCacheRef.current.get(convId);
        if (cached) {
          const next = fn(cached);
          if (next !== cached) {
            messagesCacheRef.current.set(convId, next);
            setCacheVersion((v) => v + 1);
          }
        }
      }
    },
    []
  );

  const completeUploadJob = useCallback(
    async (job: UploadJob, msg: EncryptedMessage) => {
      const hydrated = await decryptMessageItem(msg, job.peerPubKey);
      const local = peekDecryptedAttachment(job.localAttId);
      if (local && hydrated.attachment?.id) {
        // The sender already has the plaintext: the real message shows it without a download.
        rememberDecryptedAttachment(hydrated.attachment.id, {
          blob: local.blob,
          meta: hydrated.attachment.decryptedMeta || local.meta,
        });
      }
      const real: EncryptedMessage = { ...hydrated, clientId: job.clientId, deliveryState: 'sent' };
      patchConvMessages(job.convId, (list) => {
        if (list.some((m) => m.id === hydrated.id)) {
          // Already arrived over the realtime socket: just drop the placeholder.
          return list.filter((m) => m.id !== job.tempId);
        }
        const idx = list.findIndex((m) => m.id === job.tempId);
        if (idx < 0) return [...list, real];
        // Keeps the place it had while uploading (albums don't reshuffle while the rest still upload).
        return list.map((m, i) => (i === idx ? { ...real, createdAt: m.createdAt } : m));
      });
      uploadJobsRef.current.delete(job.clientId);
      clearOutgoingView(job.clientId);
      // Keep the local copy a little longer so the bubble never flashes while it switches over.
      window.setTimeout(() => unpinLocalAttachment(job.localAttId, job.clientId), 30_000);
      if (realtimeTransport === 'metered') sendRealtimeEncryptedMessage(msg);
      loadConversations();
      refreshUserStorage();
    },
    [decryptMessageItem, loadConversations, patchConvMessages, realtimeTransport, refreshUserStorage, sendRealtimeEncryptedMessage]
  );

  const runUploadJob = useCallback(
    (clientId: string) => {
      const job = uploadJobsRef.current.get(clientId);
      if (!job || job.running) return;
      job.running = true;
      const lanes = uploadLanesRef.current;
      lanes[job.lane] = lanes[job.lane].then(async () => {
        const j = uploadJobsRef.current.get(clientId);
        if (!j || j.cancelled) return;
        try {
          const msg = await j.uploader.start();
          if (!msg || j.cancelled) return;
          await completeUploadJob(j, msg);
        } catch (err) {
          if (j.cancelled) return;
          const text = err instanceof Error ? err.message : 'Upload failed.';
          setOutgoingView(clientId, { state: 'failed', percent: null, error: text });
          patchConvMessages(j.convId, (list) =>
            list.map((m) => (m.id === j.tempId ? { ...m, deliveryState: 'failed' as const } : m))
          );
        } finally {
          j.running = false;
        }
      });
    },
    [completeUploadJob, patchConvMessages]
  );

  const cancelUploadJob = useCallback(
    (clientId: string) => {
      const job = uploadJobsRef.current.get(clientId);
      if (!job) return;
      job.cancelled = true;
      uploadJobsRef.current.delete(clientId);
      void job.uploader.cancel();
      clearOutgoingView(clientId);
      unpinLocalAttachment(job.localAttId, clientId);
      patchConvMessages(job.convId, (list) => list.filter((m) => m.id !== job.tempId));
      refreshUserStorage();
    },
    [patchConvMessages, refreshUserStorage]
  );

  const retryUploadJob = useCallback(
    (clientId: string) => {
      const job = uploadJobsRef.current.get(clientId);
      if (!job || job.running) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        showToast("You're offline. It will be possible to send once you're back online.", 'error');
        return;
      }
      setOutgoingView(clientId, { state: 'preparing', percent: null });
      patchConvMessages(job.convId, (list) =>
        list.map((m) => (m.id === job.tempId ? { ...m, deliveryState: 'sending' as const } : m))
      );
      runUploadJob(clientId);
    },
    [patchConvMessages, runUploadJob, showToast]
  );

  useEffect(() => {
    registerOutgoingHandlers({ cancel: cancelUploadJob, retry: retryUploadJob });
    return () => registerOutgoingHandlers(null);
  }, [cancelUploadJob, retryUploadJob]);

  /** Put a file into the chat right away and upload it in the background. */
  const enqueueMediaSend = (opts: {
    convId: string;
    file: File;
    ext: string;
    category: 'image' | 'document';
    caption: string;
    replyToId: string | null;
    keys: { priv: JsonWebKey; pub: JsonWebKey };
    peerPubKey: JsonWebKey;
    albumId?: string;
    sticker?: boolean;
    stickerPack?: string;
    isViewOnce?: boolean;
  }) => {
    if (!user?.id) return;
    const { file, convId } = opts;
    const clientId = crypto.randomUUID();
    const tempId = `temp-${clientId}`;
    const localAttId = newLocalAttachmentId();
    const visualCat = classifyMediaCategory(file.type, opts.ext);
    const isVisual = visualCat === 'image' || visualCat === 'video';
    const baseMeta: EncryptedAttachmentMeta = {
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      fileSize: file.size,
      ext: opts.ext,
      ...(opts.albumId ? { album: opts.albumId } : {}),
      ...(opts.sticker ? { sticker: true } : {}),
      ...(opts.sticker && opts.stickerPack ? { stickerPack: opts.stickerPack } : {}),
    };
    pinLocalAttachment(localAttId, { blob: file, meta: baseMeta }, clientId);
    const infoPromise: Promise<MediaInfo> = isVisual && !opts.sticker
      ? buildMediaInfo(file).catch(() => ({}))
      : Promise.resolve({});
    const temp: EncryptedMessage = {
      id: tempId,
      clientId,
      conversationId: convId,
      senderId: user.id,
      ciphertext: '',
      iv: '',
      senderPublicKey: opts.keys.pub,
      encryptionVersion: 'ECDH-P256-AES-256-GCM-v1',
      messageType: 'file',
      replyToId: opts.replyToId,
      editedAt: null,
      deletedForEveryone: false,
      deliveredAt: null,
      readAt: null,
      createdAt: new Date().toISOString(),
      attachment: {
        id: localAttId,
        encryptedMeta: '',
        encryptedMetaIv: '',
        mimeCategory: opts.category,
        fileSizeBytes: file.size,
        sha256Ciphertext: '',
        decryptedMeta: baseMeta,
      },
      plaintext: opts.caption,
      deliveryState: 'sending',
    };
    setOutgoingView(clientId, { state: 'preparing', percent: null });
    if (activeConvIdRef.current === convId) {
      scrollBehaviorModeRef.current = 'smooth';
      shouldScrollToBottomRef.current = true;
    }
    patchConvMessages(convId, (list) => [...list, temp]);
    // Size / duration / poster frame arrive a moment later (same values travel inside the E2EE meta).
    void infoPromise.then((info) => {
      if (!info || Object.keys(info).length === 0) return;
      const meta = { ...baseMeta, ...info };
      pinLocalAttachment(localAttId, { blob: file, meta }, clientId);
      patchConvMessages(convId, (list) =>
        list.map((m) =>
          m.id === tempId && m.attachment ? { ...m, attachment: { ...m.attachment, decryptedMeta: meta } } : m
        )
      );
    });
    const useLargeB2 = !opts.sticker && largeFileConfig.b2Configured && file.size >= largeFileConfig.thresholdBytes;
    const uploader: UploadJob['uploader'] = useLargeB2
      ? {
          start: async () => {
            const res = await uploadLargeFileDirectToB2({
              file,
              conversationId: convId,
              caption: opts.caption,
              originalExt: opts.ext,
              mimeCategory: opts.category,
              replyToId: opts.replyToId,
              myPrivateKeyJwk: opts.keys.priv,
              myPublicKeyJwk: opts.keys.pub,
              peerPublicKeyJwk: opts.peerPubKey,
              isViewOnce: opts.isViewOnce,
              onProgress: (info) => {
                if (info.phase === 'initializing') setOutgoingView(clientId, { state: 'preparing', percent: null });
                else if (info.phase === 'uploading') setOutgoingView(clientId, { state: 'uploading', percent: info.percent });
                else if (info.phase === 'completing' || info.phase === 'completed') {
                  setOutgoingView(clientId, { state: 'finishing', percent: 100 });
                }
              },
            });
            return res.message;
          },
          cancel: async () => undefined,
        }
      : new ResumableEncryptedUploader({
          file,
          conversationId: convId,
          caption: opts.caption,
          originalExt: opts.ext,
          mimeCategory: opts.category,
          replyToId: opts.replyToId,
          myPrivateKeyJwk: opts.keys.priv,
          myPublicKeyJwk: opts.keys.pub,
          peerPublicKeyJwk: opts.peerPubKey,
          albumId: opts.albumId,
          sticker: opts.sticker,
          stickerPack: opts.stickerPack,
          mediaInfo: infoPromise,
          clientMessageId: clientId,
          isViewOnce: opts.isViewOnce,
          onProgress: (info) => {
            if (info.state === 'initializing') setOutgoingView(clientId, { state: 'preparing', percent: null });
            else if (info.state === 'uploading') setOutgoingView(clientId, { state: 'uploading', percent: info.percent });
            else if (info.state === 'completing' || info.state === 'completed')
              setOutgoingView(clientId, { state: 'finishing', percent: 100 });
          },
        });
    uploadJobsRef.current.set(clientId, {
      clientId,
      tempId,
      localAttId,
      convId,
      peerPubKey: opts.peerPubKey,
      uploader,
      lane: opts.sticker ? 'sticker' : 'media',
      cancelled: false,
      running: false,
    });
    runUploadJob(clientId);
  };

  // ======================= Reply / jump-to-quote / forward (Round 11) =======================
  // R49: remember the keyboard height (visualViewport shrink while the composer is focused)
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let fullW = window.innerWidth;
    let fullH = Math.max(window.innerHeight, Math.round(vv.height));
    const measure = () => {
      if (window.innerWidth !== fullW) {
        // rotated: start again for the new orientation
        fullW = window.innerWidth;
        fullH = Math.max(window.innerHeight, Math.round(vv.height));
      }
      if (document.activeElement !== composerInputRef.current) {
        fullH = Math.max(fullH, window.innerHeight, Math.round(vv.height));
        return;
      }
      const kb = Math.round(fullH - vv.height);
      if (kb > 150 && kb < fullH * 0.7 && Math.abs(kb - kbHeightRef.current) > 2) {
        kbHeightRef.current = kb;
        try {
          localStorage.setItem(KB_HEIGHT_KEY, String(kb));
        } catch {
          /* private mode */
        }
      }
    };
    vv.addEventListener('resize', measure, { passive: true });
    window.addEventListener('resize', measure, { passive: true });
    return () => {
      vv.removeEventListener('resize', measure);
      window.removeEventListener('resize', measure);
    };
  }, []);

  const toggleEmojiPanel = useCallback(() => {
    const input = composerInputRef.current;
    if (emojiOpen) {
      setEmojiOpen(false);
      if (emojiDocked && input) {
        // back to the keyboard - focus inside the tap so the phone opens it
        try {
          input.focus({ preventScroll: true });
        } catch {
          input.focus();
        }
      }
      return;
    }
    const docked = isPhoneLayout();
    setEmojiDocked(docked);
    if (docked) {
      const vh = window.innerHeight;
      const fallback = Math.round(vh * 0.4);
      setEmojiDockH(Math.min(Math.max(kbHeightRef.current || fallback, 240), Math.round(vh * 0.55)));
      dockCaretRef.current = input && typeof input.selectionStart === 'number' ? input.selectionStart : null;
      // the panel replaces the keyboard
      input?.blur();
    }
    setEmojiOpen(true);
  }, [emojiOpen, emojiDocked]);

  // A reply started by swipe / double-click focuses the message box from code. Mobile browsers only
  // bring a focused box above the keyboard by themselves after a TAP on it, so once the keyboard is
  // up, scroll the composer into the visible area (same result as tapping the message box).
  const keepComposerAboveKeyboard = useCallback(() => {
    if (composerRevealCleanupRef.current) {
      composerRevealCleanupRef.current();
      composerRevealCleanupRef.current = null;
    }
    const vv = window.visualViewport;
    const input = composerInputRef.current;
    if (!vv || !input) return;
    const bar = (input.closest('[data-buddy-composer-bar="true"]') as HTMLElement | null) || input;
    let stopped = false;
    const timers: number[] = [];
    const stop = () => {
      if (stopped) return;
      stopped = true;
      vv.removeEventListener('resize', reveal);
      timers.forEach((t) => window.clearTimeout(t));
      if (composerRevealCleanupRef.current === stop) {
        composerRevealCleanupRef.current = null;
      }
    };
    function reveal() {
      if (stopped) return;
      if (document.activeElement !== input) {
        stop();
        return;
      }
      // If the root container is already fixed to the visualViewport, avoid scrollIntoView jumps.
      if (chatRootRef.current?.style.position === 'fixed') return;
      const r = bar.getBoundingClientRect();
      const visibleBottom = vv!.offsetTop + vv!.height;
      if (r.bottom > visibleBottom + 4) {
        try {
          bar.scrollIntoView({ block: 'end', inline: 'nearest' });
        } catch {
          bar.scrollIntoView(false);
        }
      }
    }
    composerRevealCleanupRef.current = stop;
    vv.addEventListener('resize', reveal);
    [150, 400, 750, 1200].forEach((ms) => timers.push(window.setTimeout(reveal, ms)));
    timers.push(window.setTimeout(stop, 1800));
  }, []);

  const focusComposerAtEnd = useCallback(
    (expectedLength?: number) => {
      const input = composerInputRef.current;
      if (!input) return;
      // Focus synchronously (still inside the user gesture) so mobile keyboards open like WhatsApp/Telegram.
      try {
        input.focus({ preventScroll: true });
      } catch {
        input.focus();
      }
      const setCaret = (len: number) => {
        try {
          input.setSelectionRange(len, len);
        } catch {
          // Ignore inputs that don't support selection ranges
        }
      };
      setCaret(expectedLength ?? input.value.length);
      if (expectedLength !== undefined) {
        window.requestAnimationFrame(() => {
          const el = composerInputRef.current;
          if (!el || document.activeElement !== el) return;
          const len = el.value.length;
          try {
            el.setSelectionRange(len, len);
          } catch {
            // Ignore inputs that don't support selection ranges
          }
          adjustComposerHeight(el);
        });
      }
      keepComposerAboveKeyboard();
    },
    [adjustComposerHeight, keepComposerAboveKeyboard]
  );

  const handleReplyToMessage = useCallback(
    (m: EncryptedMessage) => {
      if (editingMsgRef.current) {
        setEditingMsg(null);
        composerTextRef.current = '';
        setComposerText('');
        setMentionQ(null);
        setCmdItems([]);
      }
      if (emojiOpen && emojiDocked) setEmojiOpen(false);
      setReplyTo(m);
      focusComposerAtEnd();
    },
    [emojiDocked, emojiOpen, focusComposerAtEnd]
  );

  const handleEditMessage = useCallback(
    (m: EncryptedMessage) => {
      const nextText = m.plaintext || '';
      if (emojiOpen && emojiDocked) setEmojiOpen(false);
      setReplyTo(null);
      setEditingMsg(m);
      composerTextRef.current = nextText;
      setComposerText(nextText);
      setMentionQ(null);
      setCmdItems([]);
      focusComposerAtEnd(nextText.length);
    },
    [emojiDocked, emojiOpen, focusComposerAtEnd]
  );

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
      const container = messagesScrollRef.current;
      if (!container) return;
      const el = container.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
      if (!el) {
        showToast('The original message is not loaded yet. Load older messages to see it.', 'info');
        return;
      }
      let reduce = false;
      try {
        reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch {
        reduce = false;
      }
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
      el.classList.remove('p2p-msg-flash');
      void el.offsetWidth; // restart the highlight animation
      el.classList.add('p2p-msg-flash');
      window.setTimeout(() => el.classList.remove('p2p-msg-flash'), 1700);
    },
    [showToast]
  );

  const handleOpenForward = useCallback(
    (m: EncryptedMessage) => {
      if (platformStatus?.messagingEnabled === false) {
        showToast('Private messaging is currently paused by the administrator.', 'error');
        return;
      }
      setForwardProgress(null);
      setForwardSource(m);
    },
    [platformStatus?.messagingEnabled, showToast]
  );

  /** Fresh public key of any chat (not only the open one). Saved Messages uses our own key. */
  const resolveConversationPeerKey = async (conv: ConversationSummary): Promise<JsonWebKey | null> => {
    if (conv.isGroup) {
      await waitGroupKeys(conv.id);
      return getGroupSendKeys(conv.id)?.pub || null;
    }
    if (conv.isSelfChat) {
      return identityKeys?.publicKeyJwk || conv.peer.publicKeyJwk || null;
    }
    try {
      const keyData = await apiRequest<{ publicKeyJwk?: JsonWebKey }>(`/keys/public/${conv.peer.id}`);
      if (keyData?.publicKeyJwk) {
        const freshKey = keyData.publicKeyJwk;
        const cached = conv.peer.publicKeyJwk;
        if (!cached || cached.x !== freshKey.x || cached.y !== freshKey.y) {
          const peerId = conv.peer.id;
          setConversations((prev) =>
            prev.map((c) => (c.peer.id === peerId ? { ...c, peer: { ...c.peer, publicKeyJwk: freshKey } } : c))
          );
          conversationsRef.current = conversationsRef.current.map((c) =>
            c.peer.id === peerId ? { ...c, peer: { ...c.peer, publicKeyJwk: freshKey } } : c
          );
        }
        return freshKey;
      }
    } catch {
      // Fall back to the cached key on a transient network error
    }
    return conv.peer.publicKeyJwk || null;
  };

  /** Shows a just-sent forwarded message everywhere (open chat, cached chat, sidebar) via the normal incoming path. */
  const deliverForwardedMessage = async (msg: EncryptedMessage) => {
    if (realtimeTransport === 'metered') {
      sendRealtimeEncryptedMessage(msg);
    }
    await handleIncomingMessageEvent(msg);
  };

  const postForwardText = async (convId: string, text: string, peerKey: JsonWebKey) => {
    const fwdKeys = sendKeysFor(convId);
    if (!identityKeys || !fwdKeys) throw new Error('Encryption keys are not ready on this device.');
    if (isGroupConversationId(convId)) peerKey = fwdKeys.pub;
    const { ciphertext, iv } = await encryptTextForPeer(text, fwdKeys.priv, peerKey);
    const clientId = crypto.randomUUID();
    const res = await apiRequest<{ message: EncryptedMessage }>(`/conversations/${convId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        ciphertext,
        iv,
        senderPublicKey: fwdKeys.pub,
        replyToId: null,
        clientMessageId: clientId,
        recoveryPlaintext: text,
      }),
    });
    setCachedDecryptedMessage(
      buildMessageDecryptCacheKey(res.message.id, null, res.message.ciphertext, res.message.iv),
      { plaintext: text }
    );
    await deliverForwardedMessage({ ...res.message, clientId });
  };

  // Round 43: group welcome message. The server never sees group text (E2EE), so the admin device that
  // let the newcomer in posts "@newcomer <welcome>" with the NEW key generation - the newcomer can read
  // it and gets a mention ping. A lost approve race throws before this runs, so it is never sent twice.
  const sendGroupWelcome = async (convId: string, r: AddMembersResult | null | undefined) => {
    if (!r || !r.welcome || r.added.length === 0 || !identityKeys) return;
    const text = buildWelcomeText(r.welcome, r.added.map((a) => a.username));
    if (!text) return;
    try {
      await waitGroupKeys(convId);
      const keys = sendKeysFor(convId);
      if (!keys) return;
      const { ciphertext, iv } = await encryptTextForPeer(text, keys.priv, keys.pub);
      const clientId = crypto.randomUUID();
      const res = await apiRequest<{ message: EncryptedMessage }>(`/conversations/${convId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          ciphertext,
          iv,
          senderPublicKey: keys.pub,
          replyToId: null,
          clientMessageId: clientId,
          recoveryPlaintext: text,
          mentions: r.added.map((a) => a.id),
        }),
      });
      setCachedDecryptedMessage(
        buildMessageDecryptCacheKey(res.message.id, null, res.message.ciphertext, res.message.iv),
        { plaintext: text }
      );
      await deliverForwardedMessage({ ...res.message, clientId });
    } catch {
      /* best effort: joining must never fail because of the greeting */
    }
  };

  const handleForwardSubmit = async (targetIds: string[], note: string) => {
    const source = forwardSource;
    if (!source || !identityKeys || !user || forwardProgress) return;

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      showToast("You're offline. Messages can't be forwarded right now.", 'error');
      return;
    }
    if (platformStatus?.maintenanceMode) {
      showToast(platformStatus.maintenanceBanner || 'Platform is temporarily in maintenance mode.', 'error');
      return;
    }
    if (platformStatus?.messagingEnabled === false) {
      showToast('Private messaging is currently paused by the administrator.', 'error');
      return;
    }

    const hops = nextForwardHops(source, user.id);
    const limit = isFrequentlyForwarded(hops) ? 1 : MAX_FORWARD_TARGETS;
    const targets = targetIds
      .map((id) => conversationsRef.current.find((c) => c.id === id))
      .filter((c): c is ConversationSummary => Boolean(c && !c.isBlocked))
      .slice(0, limit);
    if (targets.length === 0) return;

    const sourceConv = conversationsRef.current.find((c) => c.id === source.conversationId);
    const sourceGroupPair = isGroupConversationId(source.conversationId)
      ? getGroupKeysForSenderKey(source.conversationId, source.senderPublicKey)
      : null;
    const sourcePeerKey = sourceGroupPair
      ? sourceGroupPair.pub
      : sourceConv?.isSelfChat
        ? identityKeys.publicKeyJwk
        : source.senderId === user.id
          ? sourceConv?.peer.publicKeyJwk
          : source.senderPublicKey || sourceConv?.peer.publicKeyJwk;

    const total = targets.length;
    let file: File | null = null;
    let fileExt = '';
    let fileCategory: 'image' | 'document' = 'document';

    setForwardProgress({
      current: 1,
      total,
      label: source.attachment ? 'Preparing file…' : 'Encrypting…',
      percent: 0,
    });

    try {
      if (source.attachment) {
        if (platformStatus?.attachmentsEnabled === false) {
          throw new Error('File attachments are currently disabled by the administrator.');
        }
        file = await decryptAttachmentForForward({
          message: source,
          userId: user.id,
          myPrivateKeyJwk: sourceGroupPair ? sourceGroupPair.priv : identityKeys.privateKeyJwk,
          myPublicKeyJwk: sourceGroupPair ? sourceGroupPair.pub : identityKeys.publicKeyJwk,
          historicalPrivateKeys: sourceGroupPair ? [] : historicalPrivateKeys,
          sourcePeerPublicKeyJwk: sourcePeerKey,
          onProgress: (pct) =>
            setForwardProgress((p) => (p ? { ...p, label: 'Preparing file…', percent: pct } : p)),
        });
        const check = validateUploadFile(file, effectiveMaxFileSizeMb, effectiveTierLabel);
        if (!check.valid) throw new Error(check.error || 'This file cannot be forwarded.');
        if (check.category === 'image' && platformStatus?.imageUploadsEnabled === false) {
          throw new Error('Image uploads are currently disabled by the administrator.');
        }
        if (check.category === 'document' && platformStatus?.documentUploadsEnabled === false) {
          throw new Error('Document uploads are currently disabled by the administrator.');
        }
        fileExt = check.ext;
        fileCategory = check.category;
      }
    } catch (err) {
      setForwardProgress(null);
      showToast(err instanceof Error ? err.message : 'Unable to prepare this message for forwarding.', 'error');
      return;
    }

    const cleanText = stripForwardMark(source.plaintext || '');
    const failures: string[] = [];
    let lastErr = '';
    let sent = 0;
    let lastName = '';

    for (let i = 0; i < targets.length; i += 1) {
      const conv = targets[i];
      const name = conv.isSelfChat ? 'Saved Messages' : conv.peer.displayName || conv.peer.username;
      setForwardProgress({ current: i + 1, total, label: `Sending to ${name}…`, percent: file ? 0 : 50 });
      try {
        const peerKey = await resolveConversationPeerKey(conv);
        if (!peerKey) throw new Error(`${name} has not set up an encryption key yet.`);
        const targetKeys = sendKeysFor(conv.id);
        if (!targetKeys) throw new Error('Encryption keys are not ready on this device.');

        if (file) {
          const baseCaption = cleanText.trim() || `Shared file: ${file.name}`;
          const caption = hops > 0 ? addForwardMark(baseCaption, hops) : baseCaption;
          const uploader = new ResumableEncryptedUploader({
            file,
            conversationId: conv.id,
            caption,
            originalExt: fileExt,
            mimeCategory: fileCategory,
            replyToId: null,
            myPrivateKeyJwk: targetKeys.priv,
            myPublicKeyJwk: targetKeys.pub,
            peerPublicKeyJwk: peerKey,
            onProgress: (info) => setForwardProgress((p) => (p ? { ...p, percent: info.percent } : p)),
          });
          const msg = await uploader.start();
          if (!msg) throw new Error('Upload did not finish.');
          setCachedDecryptedMessage(
            buildMessageDecryptCacheKey(msg.id, msg.editedAt ?? null, msg.ciphertext, msg.iv),
            {
              plaintext: caption,
              attachmentMeta: {
                fileName: file.name,
                mimeType: file.type || 'application/octet-stream',
                fileSize: file.size,
                ext: fileExt,
              },
            }
          );
          await deliverForwardedMessage(msg);
        } else {
          const text = hops > 0 ? addForwardMark(cleanText, hops) : cleanText;
          await postForwardText(conv.id, text, peerKey);
        }

        if (note) {
          await postForwardText(conv.id, note, peerKey);
        }
        sent += 1;
        lastName = name;
      } catch (err) {
        failures.push(name);
        lastErr = err instanceof Error ? err.message : 'Unknown error';
      }
    }

    setForwardProgress(null);
    if (file) refreshUserStorage();
    if (sent > 0) {
      setForwardSource(null);
      showToast(sent === 1 ? `Forwarded to ${lastName}.` : `Forwarded to ${sent} chats.`, 'success');
    }
    if (failures.length > 0) {
      showToast(`Couldn't forward to ${failures.join(', ')}: ${lastErr}`, 'error');
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !identityKeys) return;
    const text = composerText.trim();
    const isPlainText = !pendingFile && !editingMsg && Boolean(text);
    const lockKey = pendingFile
      ? `file:${activeConversation.id}:${pendingFile.name}:${pendingFile.size}`
      : `text:${activeConversation.id}:${editingMsg?.id || ''}:${text}`;
    if (sendLockRef.current === lockKey) return; // same message already being sent (double tap)
    sendLockRef.current = lockKey;
    composerConsumedRef.current = false;
    const savedReply = replyTo;
    if (isPlainText) {
      // Clear the box on the first tap so the user sees the send was registered.
      setComposerText('');
      setReplyTo(null);
    }
    haptic('light');
    try {
      await sendMessageNow();
    } finally {
      if (sendLockRef.current === lockKey) sendLockRef.current = null;
      if (isPlainText && !composerConsumedRef.current) {
        // Not sent (offline, maintenance, no key …): give the text back unless the user typed again.
        setComposerText((cur) => (cur ? cur : text));
        setReplyTo((cur) => cur || savedReply);
      }
    }
  };

  // ======================= Round 39: stickers =======================
  // Same checks as a normal send; returns the keys to encrypt with, or null (a toast explains why).
  const prepareStickerSend = async () => {
    if (!activeConversation || !identityKeys) return null;
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      showToast("You're offline. Messages can't be sent right now.", 'error');
      return null;
    }
    if (platformStatus?.maintenanceMode) {
      showToast(platformStatus.maintenanceBanner || 'Platform is temporarily in maintenance mode.', 'error');
      return null;
    }
    if (platformStatus?.messagingEnabled === false) {
      showToast('Private messaging is currently paused by the administrator.', 'error');
      return null;
    }
    if (activeConversation.isBlocked) {
      showToast('Messaging is blocked for this conversation.', 'error');
      return null;
    }
    const peerPubKey = await ensurePeerPublicKey();
    if (!peerPubKey) {
      showToast('Recipient has not initialized an E2EE device key yet. Ask them to sign in first.', 'error');
      return null;
    }
    const keys = sendKeysFor(activeConversation.id);
    if (!keys) {
      showToast('Group keys are still loading on this device. Try again in a moment.', 'error');
      return null;
    }
    return { convId: activeConversation.id, peerPubKey, keys };
  };

  // Built-in sticker: only the sticker id travels (E2EE inside the text). No file, no server storage.
  const handleSendNotoSticker = async (cp: string) => {
    const prep = await prepareStickerSend();
    if (!prep) return;
    const replyId = replyTo?.id || null;
    setReplyTo(null);
    await sendEncryptedTextPayload(prep.convId, buildNotoStickerText(cp), prep.peerPubKey, crypto.randomUUID(), replyId);
  };

  // Own sticker: normal encrypted upload marked as a sticker; the cloud copy is purged after delivery.
  // Round 41: appears instantly (like Telegram); the upload runs hidden in its own background lane, so a
  // big video that is still uploading never holds a sticker back.
  const handleSendCustomSticker = async (blob: Blob, stickerPack?: string) => {
    if (platformStatus?.attachmentsEnabled === false || platformStatus?.imageUploadsEnabled === false) {
      showToast('Image uploads are currently disabled by the administrator.', 'error');
      return;
    }
    const prep = await prepareStickerSend();
    if (!prep) return;
    const file = new File([blob], customStickerFileName(blob), { type: blob.type || 'image/webp' });
    const check = validateUploadFile(file, effectiveMaxFileSizeMb, effectiveTierLabel);
    if (!check.valid) {
      showToast(check.error || 'Invalid sticker.', 'error');
      return;
    }
    const replyId = replyTo?.id || null;
    setReplyTo(null);
    setEmojiOpen(false);
    enqueueMediaSend({
      convId: prep.convId,
      file,
      ext: check.ext,
      category: 'image',
      caption: 'Sticker',
      replyToId: replyId,
      keys: prep.keys,
      peerPubKey: prep.peerPubKey,
      sticker: true,
      stickerPack,
    });
  };

  // R45: a sticker from an imported pack is sent the way Telegram sends stickers - by reference. Only the
  // pack id + sticker number travel (a tiny end-to-end encrypted text, same path as a normal message), so
  // it is delivered in one round trip. The receiver draws it from the shared, cacheable sticker files (the
  // still preview first, then the animation) - nothing is downloaded, re-encoded or uploaded on send.
  // (R40-R44 fetched the sticker, encrypted it and uploaded it before it could be delivered: 2-15 s on a
  // mobile network.) Own stickers (made in the app, not from a pack) still go as an encrypted upload.
  const handleSendPackSticker = async (
    packId: string,
    index: number,
    fmt: PackStickerFormat,
    emoji: string,
    uid?: string
  ) => {
    // R47: tell the server to load this sticker NOW, so it is already in memory when the receiver's app
    // asks for it (fire-and-forget, never delays the send).
    const warmQs = uid ? `?u=${encodeURIComponent(uid)}` : '';
    void apiRequest(`/stickers/pack/${encodeURIComponent(packId)}/${index}/warm${warmQs}`, {
      method: 'POST',
      priority: 'low',
    } as RequestInit).catch(() => {});
    const prep = await prepareStickerSend();
    if (!prep) return;
    const replyId = replyTo?.id || null;
    setReplyTo(null);
    setEmojiOpen(false);
    await sendEncryptedTextPayload(
      prep.convId,
      buildPackStickerText(packId, index, fmt, emoji, uid),
      prep.peerPubKey,
      crypto.randomUUID(),
      replyId
    );
  };

  const handleStickerMade = async (blob: Blob, send: boolean) => {
    const saved = user?.id ? await saveMySticker(user.id, blob) : null;
    if (!saved && !send) {
      showToast('Could not save the sticker on this device.', 'error');
      return;
    }
    setStickerRefreshKey((k) => k + 1);
    setStickerMakerOpen(false);
    if (send) await handleSendCustomSticker(blob);
    else showToast('Sticker saved to My stickers.', 'success');
  };

  const dispatchFilesToOutbox = (
    primary: File,
    extras: File[],
    caption: string,
    primaryCheck: { ext: string; category: 'image' | 'document' },
    activeSendKeys: ReturnType<typeof sendKeysFor>,
    peerPubKey: JsonWebKey
  ) => {
    if (!activeConversation || !activeSendKeys) return;
    // Round 37: several photos/videos picked together share an album id (kept inside the encrypted meta).
    const isVisualFile = (f: File) => {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      const c = classifyMediaCategory(f.type, ext);
      return c === 'image' || c === 'video';
    };
    const visualCount = [primary, ...extras].filter(isVisualFile).length;
    const albumId = visualCount >= 2 ? crypto.randomUUID().replace(/-/g, '').slice(0, 16) : undefined;
    const albumFor = (f: File) => (albumId && isVisualFile(f) ? albumId : undefined);
    const sendConvId = activeConversation.id;
    const replyId = replyTo?.id || null;

    // Round 41 (Telegram style): every file shows up in the chat at once with a clock; the encrypted
    // uploads run one after another in the background. The composer is free immediately.
    enqueueMediaSend({
      convId: sendConvId,
      file: primary,
      ext: primaryCheck.ext,
      category: primaryCheck.category,
      caption,
      replyToId: replyId,
      keys: activeSendKeys,
      peerPubKey,
      albumId: albumFor(primary),
      isViewOnce: pendingViewOnce,
    });
    for (const f of extras) {
      const c = validateUploadFile(f, effectiveMaxFileSizeMb, effectiveTierLabel);
      if (!c.valid) {
        showToast(`${f.name}: ${c.error || 'Invalid file.'}`, 'error');
        continue;
      }
      enqueueMediaSend({
        convId: sendConvId,
        file: f,
        ext: c.ext,
        category: c.category,
        caption: `Shared file: ${f.name}`,
        replyToId: null,
        keys: activeSendKeys,
        peerPubKey,
        albumId: albumFor(f),
        isViewOnce: pendingViewOnce,
      });
    }
    composerConsumedRef.current = true;
    setPendingFile(null);
    setPendingExtraFiles([]);
    setPendingViewOnce(false);
    setComposerText('');
    clearChatDraft(sendConvId);
    setReplyTo(null);
  };

  const handleSendFromMediaEditor = async (editedImages: File[], rawCaption: string) => {
    if (!activeConversation || !identityKeys) {
      throw new Error('No active conversation.');
    }
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      throw new Error("You're offline. Messages can't be sent right now.");
    }
    if (platformStatus?.maintenanceMode) {
      throw new Error(
        platformStatus.maintenanceBanner || 'Platform is temporarily in maintenance mode.'
      );
    }
    if (platformStatus?.messagingEnabled === false) {
      throw new Error('Private messaging is currently paused by the administrator.');
    }
    if (platformStatus?.attachmentsEnabled === false) {
      throw new Error('File attachments are currently disabled by the administrator.');
    }
    if (platformStatus?.imageUploadsEnabled === false) {
      throw new Error('Image uploads are currently disabled by the administrator.');
    }
    if (activeConversation.isBlocked) {
      throw new Error('Messaging is blocked for this conversation.');
    }

    const peerPubKey = await ensurePeerPublicKey();
    if (!peerPubKey) {
      throw new Error(
        'Recipient has not initialized an E2EE device key yet. Ask them to sign in first.'
      );
    }
    const activeSendKeys = sendKeysFor(activeConversation.id);
    if (!activeSendKeys) {
      throw new Error('Group keys are still loading on this device. Try again in a moment.');
    }

    const queuedNonImages = mediaPreviewQueue?.nonImages || [];
    const combined = [...editedImages, ...queuedNonImages];
    if (combined.length === 0) {
      setMediaPreviewQueue(null);
      return;
    }

    const primary = combined[0];
    const check = validateUploadFile(primary, effectiveMaxFileSizeMb, effectiveTierLabel);
    if (!check.valid) {
      throw new Error(check.error || 'Invalid image file.');
    }
    const caption = rawCaption.trim() || `Shared file: ${primary.name}`;
    dispatchFilesToOutbox(primary, combined.slice(1), caption, check, activeSendKeys, peerPubKey);
    setMediaPreviewQueue(null);
  };

  const handleValidateAddedEditorImages = useCallback(
    (picked: File[], existingCount: number): File[] => {
      if (platformStatus?.attachmentsEnabled === false) {
        showToast('File attachments are currently disabled by the administrator.', 'error');
        return [];
      }
      if (platformStatus?.imageUploadsEnabled === false) {
        showToast('Image uploads are currently disabled by the administrator.', 'error');
        return [];
      }
      const nonImgCount = mediaPreviewQueue?.nonImages.length || 0;
      const room = Math.max(0, 10 - existingCount - nonImgCount);
      if (room <= 0) {
        showToast('You can send up to 10 files at once.', 'info');
        return [];
      }
      const accepted: File[] = [];
      let firstError: string | null = null;
      for (const f of picked) {
        const check = validateUploadFile(f, effectiveMaxFileSizeMb, effectiveTierLabel);
        const dotIdx = f.name.lastIndexOf('.');
        const ext = dotIdx >= 0 ? f.name.slice(dotIdx).toLowerCase() : '';
        const cat = classifyMediaCategory(f.type, ext);
        if (!check.valid) {
          firstError = firstError || (picked.length > 1 ? `${f.name}: ${check.error}` : check.error || 'Unsupported file.');
          continue;
        }
        if (cat !== 'image') {
          firstError = firstError || `${f.name}: Only images can be added in the photo editor.`;
          continue;
        }
        accepted.push(f);
      }
      if (accepted.length > room) {
        showToast(`You can send up to 10 files at once. The first ${room} were added.`, 'info');
        accepted.length = room;
      } else if (firstError) {
        showToast(firstError, 'error');
      }
      return accepted;
    },
    [effectiveMaxFileSizeMb, effectiveTierLabel, mediaPreviewQueue, platformStatus, showToast]
  );

  const sendMessageNow = async () => {
    if (!activeConversation || !identityKeys) return;

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      showToast("You're offline. Messages can't be sent right now.", 'error');
      return;
    }

    if (platformStatus?.maintenanceMode) {
      showToast(
        platformStatus.maintenanceBanner || 'Platform is temporarily in maintenance mode.',
        'error'
      );
      return;
    }

    if (platformStatus?.messagingEnabled === false) {
      showToast('Private messaging is currently paused by the administrator.', 'error');
      return;
    }

    if (activeConversation.isBlocked) {
      showToast('Messaging is blocked for this conversation.', 'error');
      return;
    }

    const peerPubKey = await ensurePeerPublicKey();
    if (!peerPubKey) {
      showToast(
        'Recipient has not initialized an E2EE device key yet. Ask them to sign in first.',
        'error'
      );
      return;
    }

    const activeSendKeys = sendKeysFor(activeConversation.id);
    if (!activeSendKeys) {
      showToast('Group keys are still loading on this device. Try again in a moment.', 'error');
      return;
    }

    // Handle chunked resumable encrypted file upload if a file is staged
    if (pendingFile) {
      if (platformStatus?.attachmentsEnabled === false) {
        showToast('File attachments are currently disabled by the administrator.', 'error');
        return;
      }

      const check = validateUploadFile(pendingFile, effectiveMaxFileSizeMb, effectiveTierLabel);
      if (!check.valid) {
        showToast(check.error || 'Invalid file.', 'error');
        return;
      }

      if (check.category === 'image' && platformStatus?.imageUploadsEnabled === false) {
        showToast('Image uploads are currently disabled by the administrator.', 'error');
        return;
      }
      if (check.category === 'document' && platformStatus?.documentUploadsEnabled === false) {
        showToast('Document uploads are currently disabled by the administrator.', 'error');
        return;
      }

      const caption = composerText.trim() || `Shared file: ${pendingFile.name}`;
      const extras = pendingExtraFiles.slice();
      dispatchFilesToOutbox(pendingFile, extras, caption, check, activeSendKeys, peerPubKey);
      return;
    }

    const trimmed = composerText.trim();
    if (!trimmed) return;

    // Handle editing an existing message
    if (editingMsg) {
      const editConvId = activeConversation.id;
      const editMsgId = editingMsg.id;
      try {
        const { ciphertext, iv } = await encryptTextForPeer(
          trimmed,
          activeSendKeys.priv,
          peerPubKey
        );
        const res = await apiRequest<{ editedAt: string }>(`/messages/${editMsgId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            ciphertext,
            iv,
            senderPublicKey: activeSendKeys.pub,
            recoveryPlaintext: trimmed,
          }),
        });
        purgeDecryptedMessageCache(editMsgId);
        setCachedDecryptedMessage(
          buildMessageDecryptCacheKey(editMsgId, res.editedAt, ciphertext, iv),
          { plaintext: trimmed }
        );
        const cachedForConv = messagesCacheRef.current.get(editConvId);
        if (cachedForConv) {
          messagesCacheRef.current.set(
            editConvId,
            cachedForConv.map((m) =>
              m.id === editMsgId
                ? { ...m, ciphertext, iv, plaintext: trimmed, editedAt: res.editedAt }
                : m
            )
          );
        }
        if (activeConvIdRef.current === editConvId) {
          setMessages((prev) => {
            const next = prev.map((m) =>
              m.id === editMsgId
                ? { ...m, ciphertext, iv, plaintext: trimmed, editedAt: res.editedAt }
                : m
            );
            messagesCacheRef.current.set(editConvId, next);
            return next;
          });
          if (editingMsgRef.current?.id === editMsgId) {
            setEditingMsg(null);
            composerTextRef.current = '';
            setComposerText('');
            setMentionQ(null);
            setCmdItems([]);
          }
        }
        loadConversations();
        showToast('Message updated.', 'success');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to edit message.', 'error');
      }
      return;
    }

    // Optimistically send new E2EE text message
    const convId = activeConversation.id;
    const replyId = replyTo?.id || null;
    const clientId = crypto.randomUUID();
    composerConsumedRef.current = true;
    isAtBottomRef.current = true;
    // The bubble is about to show, so the same text may be sent again on purpose from now on.
    sendLockRef.current = null;
    composerTextRef.current = '';
    setComposerText('');
    clearChatDraft(convId);
    setCoachOpen(false);
    setReplyTo(null);
    setMentionQ(null);
    setCmdItems([]);
    setEmojiOpen(false);
    if (!activeConversation.isSelfChat) {
      if (typingTimeoutRef.current) {
        window.clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
      sendWsEvent('typing:stop', { conversationId: convId });
      if (realtimeTransport === 'metered') {
        sendRealtimeTyping(convId, false);
      }
    }

    await sendEncryptedTextPayload(convId, trimmed, peerPubKey, clientId, replyId);
  };

  const handleCopyText = async (text: string, label = 'Copied to clipboard.') => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label, 'success');
    } catch {
      showToast('Clipboard permission denied.', 'error');
    }
  };

  useEffect(() => {
    setTranslatedMap(new Map());
    setTranslatingIds(new Set());
    autoTranslatedIdsRef.current.clear();
    setLocalGlobalHits([]);
    setLocalChatMatchIds([]);
    if (!user?.id) {
      setTranslationSettings({ ...DEFAULT_TRANSLATION_SETTINGS });
      return;
    }
    setTranslationSettings(readCachedTranslationSettings(user.id));
    const unsub = subscribeTranslationSettings(user.id, (next) => {
      setTranslationSettings(next);
    });
    void fetchTranslationSettings(user.id);
    return unsub;
  }, [user?.id]);

  useEffect(() => {
    autoTranslatedIdsRef.current.clear();
    if (!user?.id || !activeConversationId) {
      setChatTranslateEnabled(false);
      return;
    }
    setChatTranslateEnabled(readCachedChatTranslate(user.id, activeConversationId));
    let cancelled = false;
    void fetchChatTranslate(user.id, activeConversationId).then((enabled) => {
      if (!cancelled) setChatTranslateEnabled(enabled);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id, activeConversationId]);

  const handleToggleChatTranslate = useCallback(async () => {
    if (!user?.id || !activeConversationId) return;
    const next = !chatTranslateEnabled;
    setChatTranslateEnabled(next);
    try {
      await saveChatTranslate(user.id, activeConversationId, next);
      showToast(next ? 'Auto-translating this chat.' : 'Chat auto-translation turned off.', 'info');
    } catch {
      setChatTranslateEnabled(!next);
      showToast('Could not update chat translation setting.', 'error');
    }
  }, [user?.id, activeConversationId, chatTranslateEnabled, showToast]);

  const handleToggleOriginal = useCallback((messageId: string) => {
    setTranslatedMap((prev) => {
      const existing = prev.get(messageId);
      if (!existing) return prev;
      const next = new Map(prev);
      next.set(messageId, { ...existing, showOriginal: !existing.showOriginal });
      return next;
    });
  }, []);

  const handleTranslateMessage = useCallback(
    async (msg: EncryptedMessage) => {
      const text = (msg.plaintext || '').trim();
      if (!text || !user?.id) return;
      if (text.length > 4000) {
        showToast('Message is too long to translate (max 4000 characters).', 'error');
        return;
      }
      const targetCode = translationSettings.targetLanguage || 'en';
      const targetName = getLanguageByCode(targetCode)?.name || 'English';

      const cached = await getCachedTranslation(user.id, text, targetName).catch(() => null);
      if (cached) {
        setTranslatedMap((prev) => {
          const next = new Map(prev);
          next.set(msg.id, {
            text: cached.text,
            detected: cached.detected,
            to: targetCode,
            showOriginal: false,
            error: false,
          });
          return next;
        });
        return;
      }

      // Clear any previous error before retrying
      setTranslatedMap((prev) => {
        if (!prev.get(msg.id)?.error) return prev;
        const next = new Map(prev);
        next.delete(msg.id);
        return next;
      });

      setTranslatingIds((prev) => {
        const next = new Set(prev);
        next.add(msg.id);
        return next;
      });
      try {
        const result = await translateMessage(user.id, text, targetName);
        setTranslatedMap((prev) => {
          const next = new Map(prev);
          next.set(msg.id, {
            text: result.text,
            detected: result.detected,
            to: targetCode,
            showOriginal: false,
            error: false,
          });
          return next;
        });
      } catch {
        setTranslatedMap((prev) => {
          const next = new Map(prev);
          next.set(msg.id, { text: '', detected: 'auto', to: targetCode, error: true });
          return next;
        });
      } finally {
        setTranslatingIds((prev) => {
          if (!prev.has(msg.id)) return prev;
          const next = new Set(prev);
          next.delete(msg.id);
          return next;
        });
      }
    },
    [showToast, user?.id, translationSettings.targetLanguage]
  );

  // Auto-translate eligible incoming messages when account or per-chat toggle is ON
  useEffect(() => {
    const autoOn = translationSettings.translateEntireChats || chatTranslateEnabled;
    if (!autoOn || !user?.id || messages.length === 0) return;
    const targetCode = translationSettings.targetLanguage || 'en';
    const dnt = translationSettings.doNotTranslate;
    const eligible = messages
      .filter((m) => {
        if (m.senderId === user.id || m.deletedForEveryone || m.isDecrypting) return false;
        if (m.messageType !== 'text') return false;
        const text = (m.plaintext || '').trim();
        if (!text || text.length > 4000) return false;
        if (autoTranslatedIdsRef.current.has(m.id)) return false;
        if (translatedMap.has(m.id) || translatingIds.has(m.id)) return false;
        const det = detectMessageLanguageCached(m.id, text);
        if (det && (det.code === targetCode || dnt.includes(det.code))) return false;
        return true;
      })
      .slice(-8);
    if (eligible.length === 0) return;
    for (const m of eligible) {
      autoTranslatedIdsRef.current.add(m.id);
      void handleTranslateMessage(m);
    }
  }, [
    messages,
    translationSettings.translateEntireChats,
    translationSettings.targetLanguage,
    translationSettings.doNotTranslate,
    chatTranslateEnabled,
    user?.id,
    translatedMap,
    translatingIds,
    handleTranslateMessage,
  ]);

  // COPY ENTIRE CHAT (ChatGPT-style clean transcript export)
  const handleCopyEntireChat = async () => {
    if (!activeConversation || messages.length === 0) {
      showToast('No messages available to copy in this conversation.', 'info');
      return;
    }

    const lines: string[] = [
      `p2p chats — ${activeConversation.isSelfChat ? 'Saved Messages' : 'Conversation Transcript'}`,
      activeConversation.isSelfChat
        ? `Owner: ${user?.displayName} (@${user?.username})`
        : `Participants: ${user?.displayName} (@${user?.username}) & ${activeConversation.peer.displayName} (@${activeConversation.peer.username})`,
      `Exported: ${new Date().toLocaleString()}`,
      `--------------------------------------------------`,
    ];

    for (const msg of messages) {
      const senderLabel =
        msg.senderId === user?.id
          ? `${user?.displayName} (@${user?.username})`
          : `${activeConversation.peer.displayName} (@${activeConversation.peer.username})`;
      const timeStr = new Date(msg.createdAt).toLocaleString();

      if (
        msg.decryptionError &&
        !msg.deletedForEveryone &&
        !msg.plaintext &&
        !msg.attachment?.decryptedMeta
      ) {
        continue;
      }

      if (msg.deletedForEveryone) {
        continue; // Round 39: revoked messages are not part of the chat any more
      }

      if (msg.attachment) {
        const meta = msg.attachment.decryptedMeta;
        const fname = meta?.fileName || 'encrypted-attachment';
        const ftype = meta?.mimeType || msg.attachment.mimeCategory;
        const fsize = formatFileSize(meta?.fileSize || msg.attachment.fileSizeBytes);
        lines.push(`[${timeStr}] ${senderLabel}: [Attachment: ${fname} (${ftype}, ${fsize})]`);
        if (msg.plaintext && msg.plaintext !== `Shared file: ${fname}`) {
          lines.push(`  Caption: ${msg.plaintext}`);
        }
      } else {
        const editedSuffix = msg.editedAt ? ' (edited)' : '';
        lines.push(`[${timeStr}] ${senderLabel}${editedSuffix}: ${msg.plaintext || '[Encrypted]'}`);
      }
    }

    await handleCopyText(
      lines.join('\n'),
      `Copied entire conversation (${messages.length} messages).`
    );
  };

  const setSidebarTab = useCallback(
    (next: SidebarTabId) => {
      const order: SidebarTabId[] = ['translate', 'calls', 'chats', 'you'];
      if (focusModeRef.current && next !== 'chats') {
        showToast('Focus mode shows only Chats. Change App Mode from the ⋮ menu.', 'info');
        return;
      }
      if (next === 'translate' && simpleModeRef.current) {
        showToast('Translate is hidden in Simple mode. Switch to Advanced mode from the ⋮ menu.', 'info');
        return;
      }
      setTabDirection(order.indexOf(next) >= order.indexOf(sidebarTab) ? 1 : -1);
      setOpenSwipeState(null);
      setSidebarScrolled(false);
      if (next !== 'chats') {
        setInArchivedView(false);
      }
      if (next !== 'you' || sidebarTab === 'you') {
        setInProfileEditView(false);
      }
      setSidebarTabState(next);
      try {
        window.sessionStorage.setItem('p2p_sidebar_tab', next);
      } catch {
        // Ignore storage errors
      }
      if (next === 'calls') {
        markCallsSeen();
        void refreshCallHistory();
      }
    },
    [markCallsSeen, refreshCallHistory, sidebarTab]
  );

  const inviteUrl =
    user?.inviteToken && platformStatus?.inviteLinksEnabled !== false && typeof window !== 'undefined'
      ? `${window.location.origin}/invite/${user.inviteToken}`
      : '';

  const handleShareInvite = useCallback(async () => {
    if (!inviteUrl) return;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Join me on p2p chats',
          text: `Chat privately with @${user?.username || 'me'} on p2p chats`,
          url: inviteUrl,
        });
        return;
      } catch {
        // Fallback to copy
      }
    }
    try {
      await navigator.clipboard.writeText(inviteUrl);
      showToast('Personal invite link copied.', 'success');
    } catch {
      showToast('Unable to copy invite link.', 'error');
    }
  }, [inviteUrl, showToast, user?.username]);

  // Round 36: group chats
  const groupContacts = useMemo(() => groupContactsFromConversations(conversations), [conversations]);
  const requireMyKeys = () => {
    if (!identityKeys || !user?.id) throw new Error('Encryption keys are not ready on this device.');
    return {
      userId: user.id,
      privateKeyJwk: identityKeys.privateKeyJwk,
      publicKeyJwk: identityKeys.publicKeyJwk,
      historicalPrivateKeys,
    };
  };
  const handleCreateGroup = async (name: string, memberIds: string[]) => {
    const convId = await createGroup(requireMyKeys(), name, memberIds);
    await loadConversations();
    setCreateGroupOpen(false);
    onSelectConversation(convId);
    showToast(`Group “${name}” created.`, 'success');
  };
  // When a group opens, make sure its newest key generation is on this device.
  useEffect(() => {
    if (!activeIsGroup || !activeConversationId || !identityKeys || !user?.id) return;
    void fetchGroup(activeConversationId, {
      userId: user.id,
      privateKeyJwk: identityKeys.privateKeyJwk,
      publicKeyJwk: identityKeys.publicKeyJwk,
      historicalPrivateKeys,
    }).catch(() => {});
  }, [activeIsGroup, activeConversationId, identityKeys, user?.id, historicalPrivateKeys]);

  // Round 41: tapping an @mention opens that member's profile (Telegram behaviour).
  useEffect(() => {
    const onTap = (e: Event) => {
      const name = (e as CustomEvent<{ username?: string }>).detail?.username;
      if (name) onNavigate(`/user/${encodeURIComponent(name)}`);
    };
    window.addEventListener(MENTION_TAP_EVENT, onTap);
    return () => window.removeEventListener(MENTION_TAP_EVENT, onTap);
  }, [onNavigate]);

  // Round 41: invite-link join requests. The server can't let anyone in (it never holds the group key),
  // so an admin device that is online wraps the next key generation for them - automatically, unless
  // the group asks admins to approve each request. The owner's device goes first; other admins wait a
  // little and re-check, so two devices rarely race (a lost race is harmless: the server rejects it).
  const approvingGroupsRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (!identityKeys || !user?.id) return;
    const timers: number[] = [];
    for (const c of conversations) {
      const g = c.group;
      if (!c.isGroup || !g?.isAdmin || g.approveJoins || !g.pending?.length) continue;
      const last = approvingGroupsRef.current.get(c.id) || 0;
      if (Date.now() - last < 20_000) continue;
      approvingGroupsRef.current.set(c.id, Date.now());
      const convId = c.id;
      const delay = g.isOwner ? 250 : 1500 + Math.floor(Math.random() * 2500);
      timers.push(
        window.setTimeout(() => {
          void (async () => {
            const me = {
              userId: user.id,
              privateKeyJwk: identityKeys.privateKeyJwk,
              publicKeyJwk: identityKeys.publicKeyJwk,
              historicalPrivateKeys,
            };
            try {
              const fresh = await fetchGroup(convId, me);
              if (!fresh.isAdmin || fresh.approveJoins) return;
              const room = Math.max(0, 50 - fresh.members.length);
              const ids = (fresh.pending || []).map((p) => p.id).slice(0, room);
              if (ids.length === 0) return;
              const welcomed: AddMembersResult = { added: [], welcome: '' };
              try {
                const r = await approveJoinRequests(me, convId, ids);
                welcomed.added = r.added;
                welcomed.welcome = r.welcome;
              } catch {
                // One person who can't be added (blocked, no key) must not hold up the others.
                for (const id of ids) {
                  const r = await approveJoinRequests(me, convId, [id]).catch(() => null);
                  if (r) {
                    welcomed.added.push(...r.added);
                    welcomed.welcome = r.welcome || welcomed.welcome;
                  }
                }
              }
              await loadConversations();
              await sendGroupWelcome(convId, welcomed);
            } catch {
              /* another admin got there first, or offline: the next refresh tries again */
            }
          })();
        }, delay)
      );
    }
    return () => {
      for (const t of timers) window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversations, identityKeys, user?.id]);

  const handleStartChatWithUser = useCallback(
    async (targetUserId: string) => {
      try {
        const res = await apiRequest<{ conversationId: string }>('/conversations', {
          method: 'POST',
          body: JSON.stringify({ targetUserId }),
        });
        await loadConversations();
        onSelectConversation(res.conversationId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to start chat.', 'error');
      }
    },
    [loadConversations, onSelectConversation, showToast]
  );

  const handleTogglePinForConv = async (convId: string) => {
    try {
      const res = await apiRequest<{ isPinned: boolean }>(
        `/conversations/${convId}/pin`,
        { method: 'POST' }
      );
      showToast(res.isPinned ? 'Chat pinned to top.' : 'Chat unpinned.', 'success');
      loadConversations();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update pin.', 'error');
    }
  };

  const handleTogglePin = async () => {
    if (!activeConversation) return;
    await handleTogglePinForConv(activeConversation.id);
  };

  const handleReadAllChats = async () => {
    try {
      await apiRequest('/conversations/read-all', { method: 'POST' });
      setConversations((prev) =>
        prev.map((c) => ({ ...c, unreadCount: 0, isMarkedUnread: false }))
      );
      showToast('All chats marked as read.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to mark all as read.', 'error');
    }
  };

  const handleReactMessage = async (targetMsg: EncryptedMessage, emoji: string) => {
    if (!user?.id || !activeConversation) return;
    const convId = activeConversation.id;
    const existingMine = (targetMsg.reactions || []).find((r) => r.userId === user.id);
    const isRemoving = existingMine?.emoji === emoji;

    const applyReactions = (reactions: MessageReaction[]) => {
      shouldScrollToBottomRef.current = false;
      const update = (list: EncryptedMessage[]) =>
        list.map((m) => (m.id === targetMsg.id ? { ...m, reactions } : m));
      const cached = messagesCacheRef.current.get(convId);
      if (cached) {
        messagesCacheRef.current.set(convId, update(cached));
      }
      if (activeConvIdRef.current === convId) {
        setMessages((prev) => update(prev));
      }
    };

    // Optimistic local update
    const nextOptimistic = (targetMsg.reactions || []).filter((r) => r.userId !== user.id);
    if (!isRemoving) {
      haptic('light');
      nextOptimistic.push({
        userId: user.id,
        emoji,
        createdAt: new Date().toISOString(),
      });
    }
    applyReactions(nextOptimistic);

    try {
      const res = isRemoving
        ? await apiRequest<{ ok: boolean; reactions: MessageReaction[] }>(
            `/messages/${targetMsg.id}/reaction`,
            { method: 'DELETE' }
          )
        : await apiRequest<{ ok: boolean; reactions: MessageReaction[] }>(
            `/messages/${targetMsg.id}/reaction`,
            {
              method: 'PUT',
              body: JSON.stringify({ emoji }),
            }
          );
      if (Array.isArray(res.reactions)) {
        applyReactions(res.reactions);
      }
    } catch (err) {
      applyReactions(targetMsg.reactions || []);
      showToast(err instanceof Error ? err.message : 'Could not update reaction.', 'error');
    }
  };

  const handleBlockPeer = () => {
    if (!activeConversation) return;
    setConfirmState({
      open: true,
      title: `Block @${activeConversation.peer.username}?`,
      description:
        'Blocked users cannot send you messages, initiate new conversations, or view your profile updates.',
      confirmLabel: 'Block User',
      destructive: true,
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        try {
          await apiRequest('/blocks', {
            method: 'POST',
            body: JSON.stringify({ targetUserId: activeConversation.peer.id }),
          });
          if (user?.id) {
            removeBlockedPeerFromBootCache(user.id, activeConversation.peer.id);
          }
          showToast(`Blocked @${activeConversation.peer.username}.`, 'success');
          loadConversations();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Failed to block user.', 'error');
        }
      },
    });
  };

  const handleUnblockPeer = async () => {
    if (!activeConversation) return;
    try {
      await apiRequest(`/blocks/${activeConversation.peer.id}`, { method: 'DELETE' });
      showToast(`Unblocked @${activeConversation.peer.username}.`, 'success');
      loadConversations();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to unblock user.', 'error');
    }
  };

  const handleOpenSafetyModal = async () => {
    if (!activeConversation || !identityKeys) return;
    const peerKey = await ensurePeerPublicKey();
    if (peerKey) {
      const num = await computeSafetyNumber(identityKeys.publicKeyJwk, peerKey);
      setSafetyNumber(num);
    } else {
      setSafetyNumber('Unavailable (peer has no active key)');
    }
    setSafetyModalOpen(true);
    setChatMenuOpen(false);
  };

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    if (picked.length === 0) return;
    if (platformStatus?.attachmentsEnabled === false) {
      showToast('File attachments are currently disabled by the administrator.', 'error');
      return;
    }
    const MAX_FILES = 10;
    const accepted: File[] = [];
    let firstError: string | null = null;
    for (const f of picked) {
      const check = validateUploadFile(f, effectiveMaxFileSizeMb, effectiveTierLabel);
      let err: string | null = null;
      if (!check.valid) err = check.error || 'Unsupported file.';
      else if (check.category === 'image' && platformStatus?.imageUploadsEnabled === false) {
        err = 'Image uploads are currently disabled by the administrator.';
      } else if (check.category === 'document' && platformStatus?.documentUploadsEnabled === false) {
        err = 'Document uploads are currently disabled by the administrator.';
      }
      if (err) {
        firstError = firstError || (picked.length > 1 ? `${f.name}: ${err}` : err);
        continue;
      }
      accepted.push(f);
    }
    if (accepted.length > MAX_FILES) {
      showToast(`You can send up to ${MAX_FILES} files at once. The first ${MAX_FILES} were kept.`, 'info');
      accepted.length = MAX_FILES;
    } else if (firstError) {
      showToast(firstError, 'error');
    }
    if (accepted.length === 0) return;

    // Open Telegram-style Media Preview & Editing screen when selecting images from gallery.
    const images: File[] = [];
    const nonImages: File[] = [];
    for (const f of accepted) {
      const dotIdx = f.name.lastIndexOf('.');
      const ext = dotIdx >= 0 ? f.name.slice(dotIdx).toLowerCase() : '';
      if (classifyMediaCategory(f.type, ext) === 'image') {
        images.push(f);
      } else {
        nonImages.push(f);
      }
    }
    if (images.length > 0) {
      setMediaPreviewQueue({ images, nonImages });
      return;
    }

    setPendingFile(accepted[0]);
    setPendingExtraFiles(accepted.slice(1));
  };

  // Lazily hydrate recent messages across conversations when searching globally
  useEffect(() => {
    const q = convSearch.trim();
    if (q.length < 2 || !identityKeys) return;
    let cancelled = false;

    const hydrateUncached = async () => {
      const missing = conversationsRef.current.filter(
        (c) => !messagesCacheRef.current.has(c.id) && !hydratedGlobalSearchRef.current.has(c.id)
      );
      for (const conv of missing.slice(0, 10)) {
        if (cancelled) return;
        hydratedGlobalSearchRef.current.add(conv.id);
        try {
          const data = await apiRequest<{ messages: EncryptedMessage[] }>(
            `/conversations/${conv.id}/messages?limit=40`
          );
          if (cancelled) return;
          const peerPub = conv.isSelfChat
            ? identityKeys.publicKeyJwk || conv.peer.publicKeyJwk
            : conv.peer.publicKeyJwk;
          const resolved = await Promise.all(
            data.messages.map((m) => decryptMessageItem(m, peerPub))
          );
          messagesCacheRef.current.set(conv.id, resolved);
          setCacheVersion((v) => v + 1);
        } catch {
          // Non-fatal
        }
      }
    };

    const timer = window.setTimeout(hydrateUncached, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [convSearch, decryptMessageItem, identityKeys]);

  // Conversation preference, archive, lock, mute, favorite, lists, clear & delete helpers
  const updateConversationPreferences = useCallback(
    async (
      convId: string,
      patch: {
        isArchived?: boolean;
        isMuted?: boolean;
        isLocked?: boolean;
        pin?: string;
        isFavorite?: boolean;
        isMarkedUnread?: boolean;
        lists?: string[];
        chatTheme?: ChatThemeId;
        disappearingSeconds?: number;
      }
    ) => {
      try {
        const res = await apiRequest<{
          preferences: {
            conversationId: string;
            isArchived: boolean;
            isMuted: boolean;
            isLocked: boolean;
            isFavorite: boolean;
            isMarkedUnread?: boolean;
            lists: string[];
            chatTheme: ChatThemeId;
            disappearingSeconds: number;
          };
        }>(`/conversations/${convId}/preferences`, {
          method: 'PATCH',
          body: JSON.stringify(patch),
        });
        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  isArchived: res.preferences.isArchived,
                  isMuted: res.preferences.isMuted,
                  isLocked: res.preferences.isLocked,
                  isFavorite: res.preferences.isFavorite,
                  isMarkedUnread: Boolean(res.preferences.isMarkedUnread),
                  lists: res.preferences.lists,
                  chatTheme: res.preferences.chatTheme,
                  disappearingSeconds: res.preferences.disappearingSeconds,
                }
              : c
          );
          if (user?.id) {
            writeBootConversations(user.id, next);
            void saveCachedConversations(user.id, next);
          }
          return next;
        });
        return res.preferences;
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Unable to save chat preferences.',
          'error'
        );
        return null;
      }
    },
    [showToast, user?.id]
  );

  const handleToggleUnreadForConv = useCallback(
    async (conv: ConversationSummary) => {
      const currentlyUnread = (conv.unreadCount || 0) > 0 || Boolean(conv.isMarkedUnread);
      if (currentlyUnread) {
        try {
          await apiRequest(`/conversations/${conv.id}/read`, { method: 'POST' });
          setConversations((prev) =>
            prev.map((c) =>
              c.id === conv.id ? { ...c, unreadCount: 0, isMarkedUnread: false } : c
            )
          );
          showToast('Marked as read.', 'success');
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Unable to mark as read.', 'error');
        }
      } else {
        const prefs = await updateConversationPreferences(conv.id, { isMarkedUnread: true });
        if (prefs) showToast('Marked as unread.', 'success');
      }
    },
    [showToast, updateConversationPreferences]
  );

  const handleOpenConversationGuarded = useCallback(
    (conv: ConversationSummary) => {
      setOpenSwipeState(null);
      if (conv.isLocked && !unlockedConvIds.has(conv.id)) {
        setLockModalState({
          open: true,
          mode: 'verify',
          purpose: 'open_chat',
          conv,
        });
        return;
      }
      onSelectConversation(conv.id);
    },
    [onSelectConversation, unlockedConvIds]
  );

  const handleRequestToggleLock = useCallback(
    async (conv: ConversationSummary) => {
      let pinConfigured = hasChatLockPin;
      if (pinConfigured === null) {
        try {
          const st = await apiRequest<{ hasPin: boolean }>('/chat-lock/status');
          pinConfigured = st.hasPin;
          setHasChatLockPin(st.hasPin);
        } catch {
          // Do not guess "no PIN" (that opened "Create PIN" and then failed as a wrong PIN).
          showToast('Could not check your Chat Lock PIN. Check your connection and try again.', 'error');
          return;
        }
      }
      setLockModalState({
        open: true,
        mode: pinConfigured ? 'verify' : 'setup',
        purpose: 'toggle_lock',
        conv,
      });
    },
    [hasChatLockPin]
  );

  const handleLockModalSuccess = async (pin: string) => {
    const { purpose, conv, mode } = lockModalState;
    setLockModalState((s) => ({ ...s, open: false }));
    if (mode === 'setup') setHasChatLockPin(true);
    if (!conv) return;

    if (purpose === 'open_chat') {
      setUnlockedConvIds((prev) => {
        const next = new Set(prev);
        next.add(conv.id);
        return next;
      });
      onSelectConversation(conv.id);
      return;
    }

    const nextLocked = !conv.isLocked;
    const prefs = await updateConversationPreferences(conv.id, { isLocked: nextLocked, pin });
    if (prefs) {
      if (!nextLocked) {
        setUnlockedConvIds((prev) => {
          const next = new Set(prev);
          next.add(conv.id);
          return next;
        });
      } else {
        setUnlockedConvIds((prev) => {
          const next = new Set(prev);
          next.delete(conv.id);
          return next;
        });
      }
      showToast(nextLocked ? 'Chat locked with PIN.' : 'Chat unlocked.', 'success');
      loadConversations();
    }
  };

  const handleClearChatConfirmed = (conv: ConversationSummary) => {
    setClearScopeTarget(conv);
  };

  const executeClearChat = async (conv: ConversationSummary, scope: 'self' | 'everyone') => {
    if (clearingScope) return;
    setClearingScope(true);
    try {
      await apiRequest(`/conversations/${conv.id}/clear`, {
        method: 'POST',
        body: JSON.stringify({ scope }),
      });
      messagesCacheRef.current.delete(conv.id);
      convCallsCacheRef.current.delete(conv.id);
      if (user?.id) await removeCachedConversationData(user.id, conv.id);
      if (activeConvIdRef.current === conv.id) {
        setMessages([]);
        setConvCalls([]);
      }
      setClearScopeTarget(null);
      loadConversations();
      showToast(
        scope === 'everyone' ? 'Chat cleared for everyone.' : 'Chat cleared for you.',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to clear chat.', 'error');
    } finally {
      setClearingScope(false);
    }
  };

  const handleDeleteChatConfirmed = (conv: ConversationSummary) => {
    const peerLabel = conv.isSelfChat ? 'Saved Messages' : conv.peer.displayName;
    setConfirmState({
      open: true,
      title: `Delete chat with ${peerLabel}?`,
      description:
        'This removes the conversation and its messages from your chat list and local cache. New incoming messages will reopen it.',
      confirmLabel: 'Delete Chat',
      destructive: true,
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        try {
          await apiRequest(`/conversations/${conv.id}`, { method: 'DELETE' });
          messagesCacheRef.current.delete(conv.id);
          convCallsCacheRef.current.delete(conv.id);
          if (user?.id) await removeCachedConversationData(user.id, conv.id);
          setConversations((prev) => prev.filter((c) => c.id !== conv.id));
          if (activeConvIdRef.current === conv.id) onSelectConversation(null);
          showToast('Chat deleted.', 'success');
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Unable to delete chat.', 'error');
        }
      },
    });
  };

  const availableCustomLists = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      if (Array.isArray(c.lists)) {
        for (const l of c.lists) set.add(l);
      }
    }
    return Array.from(set).sort();
  }, [conversations]);

  const archivedCount = useMemo(
    () => conversations.filter((c) => Boolean(c.isArchived)).length,
    [conversations]
  );
  // R45 (Telegram style): the Archived row shows a number only when archived chats have unread
  // messages - the number of such chats - never the total of archived chats.
  const archivedUnreadChats = useMemo(
    () =>
      conversations.filter(
        (c) => Boolean(c.isArchived) && ((c.unreadCount || 0) > 0 || Boolean(c.isMarkedUnread))
      ).length,
    [conversations]
  );

  const unreadChatsCount = useMemo(
    () =>
      conversations.filter(
        (c) => !c.isArchived && ((c.unreadCount || 0) > 0 || Boolean(c.isMarkedUnread))
      ).length,
    [conversations]
  );

  const archivedConversations = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    return conversations.filter((c) => {
      if (!c.isArchived) return false;
      if (!q) return true;
      return (
        c.peer.displayName.toLowerCase().includes(q) ||
        c.peer.username.toLowerCase().includes(q) ||
        c.peer.userCode.toLowerCase().includes(q) ||
        (!c.isLocked &&
          !c.lastMessage?.deletedForEveryone &&
          (c.lastMessage?.previewText || '').toLowerCase().includes(q))
      );
    });
  }, [conversations, convSearch]);

  const filteredConversations = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    return conversations.filter((c) => {
      if (q) {
        const selfHit =
          c.isSelfChat &&
          ('saved messages'.includes(q) || 'message yourself'.includes(q) || 'you'.includes(q));
        const textMatch =
          selfHit ||
          c.peer.displayName.toLowerCase().includes(q) ||
          c.peer.username.toLowerCase().includes(q) ||
          c.peer.userCode.toLowerCase().includes(q) ||
          (!c.isLocked &&
            !c.lastMessage?.deletedForEveryone &&
            (c.lastMessage?.previewText || '').toLowerCase().includes(q));
        if (!textMatch) return false;
      }

      if (chatFilter === 'archived') return Boolean(c.isArchived);
      if (c.isArchived && !q) return false;
      if (chatFilter === 'unread') {
        return (c.unreadCount || 0) > 0 || Boolean(c.isMarkedUnread);
      }
      if (chatFilter === 'favorites') return Boolean(c.isFavorite);
      // R44: "Groups" chip (WhatsApp). The id can't clash with a custom list name.
      if (chatFilter === GROUPS_FILTER_ID) return Boolean(c.isGroup);
      if (chatFilter !== 'all') {
        return Array.isArray(c.lists) && c.lists.includes(chatFilter);
      }
      return true;
    });
  }, [chatFilter, conversations, convSearch]);

  // Global message matches across all cached conversations
  const globalMessageMatches = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    if (q.length < 2) return [];
    const hits: {
      conversationId: string;
      messageId: string;
      title: string;
      isSelfChat: boolean;
      snippet: string;
      createdAt: string;
    }[] = [];

    for (const conv of conversations) {
      const list = messagesCacheRef.current.get(conv.id);
      if (!list) continue;
      for (const m of list) {
        if (
          m.deletedForEveryone ||
          (m.decryptionError && !m.plaintext && !m.attachment?.decryptedMeta)
        ) {
          continue;
        }
        const text = m.plaintext || '';
        const fileName = m.attachment?.decryptedMeta?.fileName || '';
        if (text.toLowerCase().includes(q) || fileName.toLowerCase().includes(q)) {
          hits.push({
            conversationId: conv.id,
            messageId: m.id,
            title: conv.isSelfChat ? 'Saved Messages' : conv.peer.displayName,
            isSelfChat: Boolean(conv.isSelfChat),
            snippet: text || fileName,
            createdAt: m.createdAt,
          });
        }
      }
    }

    hits.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    if (localGlobalHits.length > 0) {
      const seen = new Set(hits.map((h) => `${h.conversationId}:${h.messageId}`));
      for (const lh of localGlobalHits) {
        const k = `${lh.conversationId}:${lh.messageId}`;
        if (!seen.has(k)) {
          seen.add(k);
          hits.push(lh);
        }
      }
      hits.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }
    return hits.slice(0, 25);
  }, [cacheVersion, convSearch, conversations, localGlobalHits]);

  // Instant offline prefix search across persisted plaintext index (cross-chat)
  useEffect(() => {
    const q = convSearch.trim();
    const uid = user?.id;
    if (!uid || q.length < 2) {
      setLocalGlobalHits([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      const found = await searchLocalMessages(uid, q, { limit: 25 });
      if (cancelled) return;
      if (found.length === 0) {
        setLocalGlobalHits([]);
        return;
      }
      const cacheKeys = found.map((f) => f.cacheKey).filter(Boolean);
      const texts = cacheKeys.length > 0 ? await loadPlaintextBatch(uid, cacheKeys) : new Map();
      if (cancelled) return;
      const convMap = new Map(conversations.map((c) => [c.id, c]));
      const next: typeof localGlobalHits = [];
      for (const hit of found) {
        const conv = convMap.get(hit.conversationId);
        if (!conv || conv.isBlocked) continue;
        const snippet = texts.get(hit.cacheKey)?.plaintext || '';
        if (!snippet) continue;
        next.push({
          conversationId: hit.conversationId,
          messageId: hit.messageId,
          title: conv.isSelfChat ? 'Saved Messages' : conv.peer.displayName,
          isSelfChat: Boolean(conv.isSelfChat),
          snippet,
          createdAt: new Date(hit.ts).toISOString(),
        });
      }
      setLocalGlobalHits(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [convSearch, conversations, user?.id]);

  // Exclude deleted/expired and unrecoverable legacy-key messages
  const displayedMessages = useMemo(() => {
    const nowIso = new Date().toISOString();
    return messages.filter(
      (m) =>
        // Round 39: messages deleted for everyone are never shown (no "This message was deleted" row)
        !m.deletedForEveryone &&
        (!m.expiresAt || m.expiresAt > nowIso) &&
        !(m.decryptionError && !m.deletedForEveryone && !m.plaintext && !m.attachment?.decryptedMeta)
    );
  }, [messages]);

  // Round 37: the viewer reacts with the LATEST messages / handler (it stays open while the chat updates).
  const viewerReactRef = useRef<{
    messages: EncryptedMessage[];
    react: ((m: EncryptedMessage, emoji: string) => void) | null;
    albumLeaderOf: (id: string) => string;
  }>({ messages: [], react: null, albumLeaderOf: (id) => id });

  // Full-screen photo / video viewer: every photo + video of the loaded chat, oldest first.
  const handleOpenMedia = useCallback(
    (messageId: string) => {
      const conv = activeConversation;
      if (!conv || !user?.id) return;
      const myId = user.id;
      const media = displayedMessages
        .filter((m) => m.attachment && !m.deletedForEveryone && !m.attachment.decryptedMeta?.sticker)
        .map((m) => {
          const att = m.attachment!;
          const meta = att.decryptedMeta;
          const cat = classifyMediaCategory(meta?.mimeType, meta?.ext, att.mimeCategory);
          return { m, att, meta, cat };
        })
        .filter((x) => x.cat === 'image' || x.cat === 'video')
        .sort((a, b) => new Date(a.m.createdAt).getTime() - new Date(b.m.createdAt).getTime());
      const items: ViewerMediaItem[] = media.map(({ m, att, meta, cat }) => {
        const text = (m.plaintext || '').trim();
        const caption = text && !text.startsWith('Shared file: ') ? text : undefined;
        const peerPub = conv.isGroup
          ? m.senderPublicKey || conv.peer.publicKeyJwk
          : conv.isSelfChat
            ? identityKeys?.publicKeyJwk || conv.peer.publicKeyJwk
            : m.senderId === myId
              ? conv.peer.publicKeyJwk
              : m.senderPublicKey || conv.peer.publicKeyJwk;
        const fallbackName = text.startsWith('Shared file: ') ? text.slice('Shared file: '.length).trim() : '';
        return {
          key: att.id,
          kind: cat === 'video' ? 'video' : 'image',
          fileName: meta?.fileName || fallbackName || `p2p-${att.id}${cat === 'video' ? '.mp4' : '.jpg'}`,
          mimeType: meta?.mimeType,
          sizeBytes: meta?.fileSize || att.fileSizeBytes,
          caption,
          senderLabel:
            conv.isSelfChat || m.senderId === myId
              ? 'You'
              : conv.isGroup
                ? getGroupInfo(conv.id)?.members.find((gm) => gm.id === m.senderId)?.displayName || 'Member'
                : conv.peer.displayName,
          createdAt: m.createdAt,
          messageId: m.id,
          ...(() => {
            const info = readMediaInfo(meta);
            return { poster: info.thumb, width: info.w, height: info.h };
          })(),
          load: (onProgress) =>
            fetchDecryptedAttachment(
              m,
              {
                currentUserId: myId,
                myPrivateKeyJwk: viewPrivateKey || undefined,
                myPublicKeyJwk: identityKeys?.publicKeyJwk,
                historicalPrivateKeys: viewHistoricalKeys,
                peerPublicKeyJwk: peerPub,
              },
              onProgress
            ).then((r) => r.blob),
        };
      });
      const start = items.findIndex((it) => it.messageId === messageId);
      if (start < 0) return;
      const myIdForReact = myId;
      openMediaViewer(items, start, {
        onShowInChat: (id) => handleJumpToMessage(id),
        // Album photos share the album bubble's reactions (Telegram): react on the album's first message.
        onReact: (id, emoji) => {
          const h = viewerReactRef.current;
          const targetId = h.albumLeaderOf(id);
          const target = h.messages.find((mm) => mm.id === targetId);
          if (target && h.react) h.react(target, emoji);
        },
        getMyReaction: (id) => {
          const h = viewerReactRef.current;
          const target = h.messages.find((mm) => mm.id === h.albumLeaderOf(id));
          return target?.reactions?.find((r) => r.userId === myIdForReact)?.emoji || null;
        },
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeConversation, displayedMessages, viewHistoricalKeys, viewPrivateKey, identityKeys, user?.id]
  );

  // Chats must stay usable with no network: warm the videos of the chat that is open (opt-in,
  // Wi-Fi only, size-capped). The latest values are mirrored in a ref so a conversation-list refresh
  // never restarts the timer, and the module keeps the work to once per chat per session.
  const videoPrefetchRef = useRef({
    conversation: activeConversation,
    messages: displayedMessages,
    identityKeys,
    viewPrivateKey,
    viewHistoricalKeys,
  });
  useEffect(() => {
    videoPrefetchRef.current = {
      conversation: activeConversation,
      messages: displayedMessages,
      identityKeys,
      viewPrivateKey,
      viewHistoricalKeys,
    };
  });
  useEffect(() => {
    const myId = user?.id;
    if (!myId || !activeConversationId) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const prefs = await getOfflineCachePrefs(myId);
          if (cancelled || !prefs.offlineAccessEnabled || !prefs.prefetchVideos) return;
          // The chat may still be loading (or on mobile data): retry a few times before giving up.
          for (let attempt = 0; attempt < 4 && !cancelled; attempt += 1) {
            const latest = videoPrefetchRef.current;
            if (!latest.conversation) return;
            const queued = prefetchChatVideos({
              userId: myId,
              conversationId: latest.conversation.id,
              messages: latest.messages,
              keyContext: (m) => {
                const keys = latest.identityKeys;
                if (!keys || !latest.viewPrivateKey) return null;
                const conv = latest.conversation!;
                const peerPub = conv.isGroup
                  ? m.senderPublicKey || conv.peer.publicKeyJwk
                  : conv.isSelfChat
                    ? keys.publicKeyJwk || conv.peer.publicKeyJwk
                    : m.senderId === myId
                      ? conv.peer.publicKeyJwk
                      : m.senderPublicKey || conv.peer.publicKeyJwk;
                return {
                  currentUserId: myId,
                  myPrivateKeyJwk: latest.viewPrivateKey,
                  myPublicKeyJwk: keys.publicKeyJwk,
                  historicalPrivateKeys: latest.viewHistoricalKeys,
                  peerPublicKeyJwk: peerPub,
                };
              },
            });
            if (queued) return;
            await new Promise((resolve) => window.setTimeout(resolve, 5000));
          }
        } catch {
          // Prefetch is optional: never surface an error for it.
        }
      })();
    }, 4000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeConversationId, user?.id]);

  const timelineItems = useMemo(() => {
    type TimelineItem =
      | { kind: 'message'; id: string; sortTs: number; message: EncryptedMessage }
      | { kind: 'call'; id: string; sortTs: number; call: CallLogItem };

    const items: TimelineItem[] = displayedMessages.map((message) => ({
      kind: 'message',
      id: `msg-${message.id}`,
      sortTs: Date.parse(message.createdAt) || 0,
      message,
    }));

    if (!msgSearchOpen || !msgSearchQuery.trim()) {
      for (const call of convCalls) {
        items.push({
          kind: 'call',
          id: `call-${call.id}`,
          sortTs: Date.parse(call.startedAt) || 0,
          call,
        });
      }
    }

    items.sort((a, b) => a.sortTs - b.sortTs);
    return items;
  }, [convCalls, displayedMessages, msgSearchOpen, msgSearchQuery]);

  // Round 37: photos / videos sent together (same encrypted album id, same sender, back to back) are drawn
  // as ONE album bubble by the first message; the others are hidden from the list but stay real messages.
  const albumGroups = useMemo(() => {
    const leaders = new Map<string, EncryptedMessage[]>();
    const followers = new Set<string>();
    const albumKey = (m: EncryptedMessage): string | null => {
      const att = m.attachment;
      const meta = att?.decryptedMeta;
      if (!att || !meta?.album || m.deletedForEveryone) return null;
      const cat = classifyMediaCategory(meta.mimeType, meta.ext, att.mimeCategory);
      if (cat !== 'image' && cat !== 'video') return null;
      return `${m.senderId}|${meta.album}`;
    };
    let run: EncryptedMessage[] = [];
    let runKey: string | null = null;
    const flush = () => {
      if (run.length > 1) {
        leaders.set(run[0].id, run.slice(0, 10));
        for (const m of run.slice(1, 10)) followers.add(m.id);
        // >10 in one album never happens from the picker; any extra items simply show on their own
      }
      run = [];
      runKey = null;
    };
    for (const item of timelineItems) {
      if (item.kind !== 'message') {
        flush();
        continue;
      }
      const key = albumKey(item.message);
      if (key && key === runKey) {
        run.push(item.message);
      } else {
        flush();
        if (key) {
          run = [item.message];
          runKey = key;
        }
      }
    }
    flush();
    return { leaders, followers };
  }, [timelineItems]);

  // R45 (Telegram style, groups only): messages from the same person back to back form a run. The
  // sender's name is drawn on the FIRST message of the run and their photo next to the LAST one, so when
  // they send another message right below, the photo moves down to it. A call, another person's message
  // or a new day ends the run.
  const groupRuns = useMemo(() => {
    const runs = new Map<string, { first: boolean; last: boolean }>();
    if (!activeIsGroup) return runs;
    type Vis = { id: string; senderId: string; day: string } | null;
    const seq: Vis[] = [];
    for (const entry of timelineItems) {
      if (entry.kind === 'call') {
        seq.push(null);
        continue;
      }
      const m = entry.message;
      if (albumGroups.followers.has(m.id)) continue;
      const d = new Date(m.createdAt);
      seq.push({ id: m.id, senderId: m.senderId, day: `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` });
    }
    for (let k = 0; k < seq.length; k += 1) {
      const cur = seq[k];
      if (!cur) continue;
      const prev = k > 0 ? seq[k - 1] : null;
      const next = k + 1 < seq.length ? seq[k + 1] : null;
      const same = (o: Vis) => Boolean(o && o.senderId === cur.senderId && o.day === cur.day);
      runs.set(cur.id, { first: !same(prev), last: !same(next) });
    }
    return runs;
  }, [activeIsGroup, albumGroups, timelineItems]);

  const handleOpenMemberProfile = useCallback(
    (memberId: string) => {
      if (!memberId || memberId === user?.id) return;
      // A 1:1 chat with this person already exists: open its full contact info (like Telegram's profile).
      const direct = conversations.find(
        (c) => !c.isGroup && !c.isSelfChat && c.peer?.id === memberId
      );
      if (direct) {
        setContactInfoConv(direct);
        return;
      }
      const member = activeConversation?.group?.members.find((gm) => gm.id === memberId);
      if (member) setMemberCard(member);
    },
    [activeConversation, conversations, user?.id]
  );

  viewerReactRef.current = {
    messages,
    react: activeConversation?.isBlocked ? null : (m, emoji) => void handleReactMessage(m, emoji),
    albumLeaderOf: (id) => {
      if (!albumGroups.followers.has(id)) return id;
      for (const [leaderId, list] of albumGroups.leaders) {
        if (list.some((mm) => mm.id === id)) return leaderId;
      }
      return id;
    },
  };

  const resolveReactorName = useCallback(
    (userId: string) => {
      const conv = activeConversation;
      if (!conv) return 'Member';
      if (conv.group) return conv.group.members.find((gm) => gm.id === userId)?.displayName || 'Former member';
      return conv.peer.id === userId ? conv.peer.displayName : 'Member';
    },
    [activeConversation]
  );

  const filteredCallHistory = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    if (!q) return callHistory;
    return callHistory.filter(
      (c) =>
        (c.peer?.displayName || '').toLowerCase().includes(q) ||
        (c.peer?.username || '').toLowerCase().includes(q) ||
        c.status.toLowerCase().includes(q)
    );
  }, [callHistory, convSearch]);

  // In-chat matching message IDs (instant local index + in-memory displayed messages)
  useEffect(() => {
    const q = msgSearchQuery.trim();
    const uid = user?.id;
    const convId = activeConversationId;
    if (!msgSearchOpen || !q || !uid || !convId) {
      setLocalChatMatchIds([]);
      return;
    }
    let cancelled = false;
    void searchLocalMessages(uid, q, { conversationId: convId, limit: 60 }).then((hits) => {
      if (cancelled) return;
      setLocalChatMatchIds(hits.map((h) => h.messageId));
    });
    return () => {
      cancelled = true;
    };
  }, [activeConversationId, msgSearchOpen, msgSearchQuery, user?.id]);

  const matchedMessageIds = useMemo(() => {
    const q = msgSearchQuery.trim().toLowerCase();
    if (!msgSearchOpen || !q) return [];
    const localSet = new Set(localChatMatchIds);
    return displayedMessages
      .filter(
        (m) =>
          !m.deletedForEveryone &&
          (localSet.has(m.id) ||
            (m.plaintext || '').toLowerCase().includes(q) ||
            (m.attachment?.decryptedMeta?.fileName || '').toLowerCase().includes(q))
      )
      .map((m) => m.id);
  }, [displayedMessages, localChatMatchIds, msgSearchOpen, msgSearchQuery]);

  // Keep search index aligned and jump to focused search result
  useEffect(() => {
    if (!msgSearchOpen || matchedMessageIds.length === 0) return;
    if (jumpTargetMsgId) {
      const targetIdx = matchedMessageIds.indexOf(jumpTargetMsgId);
      if (targetIdx >= 0) {
        setMsgSearchIdx(targetIdx);
        return;
      }
    }
    setMsgSearchIdx(matchedMessageIds.length - 1);
  }, [jumpTargetMsgId, matchedMessageIds, msgSearchOpen]);

  const focusedSearchMsgId = useMemo(() => {
    if (!msgSearchOpen || matchedMessageIds.length === 0) return null;
    const safeIdx = Math.max(0, Math.min(msgSearchIdx, matchedMessageIds.length - 1));
    return matchedMessageIds[safeIdx] || null;
  }, [matchedMessageIds, msgSearchIdx, msgSearchOpen]);

  useLayoutEffect(() => {
    if (jumpTargetMsgId || !activeConversationId) return;
    const el = messagesScrollRef.current;
    if (!el) return;
    const isNewOpen = lastOpenedConvRef.current !== activeConversationId;
    if (!isNewOpen && !shouldScrollToBottomRef.current) return;

    if (isNewOpen || scrollBehaviorModeRef.current === 'instant') {
      el.scrollTop = el.scrollHeight;
      if (timelineItems.length > 0 || !loadingMsgs) {
        lastOpenedConvRef.current = activeConversationId;
        shouldScrollToBottomRef.current = false;
      }
      return;
    }

    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    shouldScrollToBottomRef.current = false;
  }, [timelineItems.length, activeConversationId, loadingMsgs, jumpTargetMsgId]);

  useEffect(() => {
    if (!focusedSearchMsgId) return;
    const container = messagesScrollRef.current;
    if (!container) return;
    const targetEl = container.querySelector(
      `[data-message-id="${CSS.escape(focusedSearchMsgId)}"]`
    );
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [focusedSearchMsgId, displayedMessages.length]);

  const msgMap = useMemo(() => {
    const map = new Map<string, EncryptedMessage>();
    for (const m of messages) if (!m.deletedForEveryone) map.set(m.id, m);
    return map;
  }, [messages]);

  const toggleSelectConv = (convId: string) => {
    setSelectedConvIds((prev) => {
      const next = new Set(prev);
      if (next.has(convId)) next.delete(convId);
      else next.add(convId);
      return next;
    });
  };

  const handleStartExportChat = async () => {
    if (!activeConversation || !user?.id || exportingChat) return;
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExportingChat(true);
    setExportProgress({ done: 0, total: Math.max(1, messages.length), phase: 'messages' });
    try {
      const memberMap = new Map(
        (activeConversation.group?.members || []).map((gm) => [gm.id, gm.displayName || gm.username])
      );
      const result = await exportChat({
        conversation: activeConversation,
        messages,
        currentUserId: user.id,
        format: exportFormat,
        includeMedia: exportIncludeMedia,
        myPrivateKeyJwk: identityKeys?.privateKeyJwk || null,
        myPublicKeyJwk: identityKeys?.publicKeyJwk || null,
        historicalPrivateKeys: keyHistory.map((k) => k.privateKeyJwk),
        getPeerPublicKey: (msg) =>
          activeIsGroup
            ? msg.senderPublicKey || activeConversation.peer.publicKeyJwk
            : activeConversation.isSelfChat
              ? identityKeys?.publicKeyJwk || activeConversation.peer.publicKeyJwk
              : msg.senderId === user.id
                ? activeConversation.peer.publicKeyJwk
                : msg.senderPublicKey || activeConversation.peer.publicKeyJwk,
        resolveSenderName: (senderId) => {
          if (senderId === user.id) return user.displayName || user.username || 'You';
          if (activeIsGroup) return memberMap.get(senderId) || 'Member';
          return activeConversation.peer.displayName || activeConversation.peer.username || 'Peer';
        },
        resolveText: async (msg) => {
          const peerPub = activeIsGroup
            ? msg.senderPublicKey || activeConversation.peer.publicKeyJwk
            : activeConversation.isSelfChat
              ? identityKeys?.publicKeyJwk || activeConversation.peer.publicKeyJwk
              : msg.senderId === user.id
                ? activeConversation.peer.publicKeyJwk
                : msg.senderPublicKey || activeConversation.peer.publicKeyJwk;
          const dec = await decryptMessageItem(msg, peerPub || null);
          return dec.plaintext || '';
        },
        onProgress: (p) => setExportProgress(p),
        signal: controller.signal,
      });
      setExportModalOpen(false);
      showToast(
        result.mediaCount > 0
          ? `Exported ${result.messageCount} messages and ${result.mediaCount} files.`
          : `Exported ${result.messageCount} messages.`,
        'success'
      );
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        showToast(err instanceof Error ? err.message : 'Failed to export chat.', 'error');
      }
    } finally {
      exportAbortRef.current = null;
      setExportingChat(false);
      setExportProgress(null);
    }
  };

  // Windowed conversation rendering keeps 500+ chat accounts snappy while always showing the active chat.
  useEffect(() => {
    setVisibleConvCount(30);
  }, [chatFilter, convSearch]);

  useEffect(() => {
    const el = convSentinelRef.current;
    if (!el || visibleConvCount >= filteredConversations.length) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleConvCount((prev) => Math.min(filteredConversations.length, prev + 30));
        }
      },
      { rootMargin: '200px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [filteredConversations.length, visibleConvCount]);

  const visibleFilteredConversations = useMemo(() => {
    if (filteredConversations.length <= visibleConvCount) return filteredConversations;
    const slice = filteredConversations.slice(0, visibleConvCount);
    if (activeConversationId && !slice.some((c) => c.id === activeConversationId)) {
      const active = filteredConversations.find((c) => c.id === activeConversationId);
      if (active) slice.push(active);
    }
    return slice;
  }, [activeConversationId, filteredConversations, visibleConvCount]);

  const rowHandlersRef = useRef({
    onOpen: (conv: ConversationSummary) => handleOpenConversationGuarded(conv),
    onToggleSelect: (convId: string) => toggleSelectConv(convId),
    onToggleUnread: (conv: ConversationSummary) => void handleToggleUnreadForConv(conv),
    onTogglePin: (convId: string) => void handleTogglePinForConv(convId),
    onUpdatePrefs: updateConversationPreferences,
    showToast,
  });
  rowHandlersRef.current = {
    onOpen: (conv: ConversationSummary) => handleOpenConversationGuarded(conv),
    onToggleSelect: (convId: string) => toggleSelectConv(convId),
    onToggleUnread: (conv: ConversationSummary) => void handleToggleUnreadForConv(conv),
    onTogglePin: (convId: string) => void handleTogglePinForConv(convId),
    onUpdatePrefs: updateConversationPreferences,
    showToast,
  };

  const handleRowOpen = useCallback((convId: string) => {
    const conv = conversationsRef.current.find((c) => c.id === convId);
    if (conv) rowHandlersRef.current.onOpen(conv);
  }, []);
  const handleRowToggleSelect = useCallback((convId: string) => {
    rowHandlersRef.current.onToggleSelect(convId);
  }, []);
  const handleRowSwipeSideChange = useCallback((convId: string, side: ChatRowSwipeSide) => {
    setOpenSwipeState(side === 'none' ? null : { convId, side });
  }, []);
  const handleRowOpenMore = useCallback((convId: string) => {
    const conv = conversationsRef.current.find((c) => c.id === convId);
    if (!conv) return;
    setMoreSheetInitialView('menu');
    setMoreSheetConv(conv);
  }, []);
  const handleRowToggleArchive = useCallback((convId: string) => {
    const conv = conversationsRef.current.find((c) => c.id === convId);
    if (!conv) return;
    const nextArchived = !conv.isArchived;
    void rowHandlersRef.current
      .onUpdatePrefs(conv.id, { isArchived: nextArchived })
      .then((prefs) => {
        if (prefs) {
          rowHandlersRef.current.showToast(
            nextArchived ? 'Chat archived.' : 'Chat unarchived.',
            'success'
          );
        }
      });
  }, []);
  const handleRowToggleUnread = useCallback((convId: string) => {
    const conv = conversationsRef.current.find((c) => c.id === convId);
    if (conv) rowHandlersRef.current.onToggleUnread(conv);
  }, []);
  const handleRowTogglePin = useCallback((convId: string) => {
    rowHandlersRef.current.onTogglePin(convId);
  }, []);
  const handleRowLongPress = useCallback((convId: string) => {
    const conv = conversationsRef.current.find((c) => c.id === convId);
    if (conv) setContextMenuConv(conv);
  }, []);

  const renderConversationRow = (conv: ConversationSummary) => {
    const isSelf = Boolean(conv.isSelfChat);
    const isLockedHidden = Boolean(conv.isLocked && !unlockedConvIds.has(conv.id));
    const isUnread = (conv.unreadCount || 0) > 0 || Boolean(conv.isMarkedUnread);
    const showLastTicks =
      !isSelf &&
      !isLockedHidden &&
      Boolean(conv.lastMessage) &&
      conv.lastMessage?.senderId === user?.id &&
      !conv.lastMessage?.deletedForEveryone;
    const lastTickState = !showLastTicks
      ? 'none'
      : conv.lastMessage?.readAt
        ? 'read'
        : conv.lastMessage?.deliveredAt
          ? 'delivered'
          : 'sent';
    const lastSenderPrefix =
      conv.isGroup && conv.lastMessage
        ? conv.lastMessage.senderId === user?.id
          ? 'You'
          : conv.group?.members.find((gm) => gm.id === conv.lastMessage?.senderId)?.displayName ||
            'Member'
        : '';

    return (
      <ConversationRow
        key={conv.id}
        id={conv.id}
        displayName={conv.peer.displayName}
        username={conv.peer.username}
        avatarUrl={conv.isGroup ? conv.group?.avatarUrl || conv.peer.avatarUrl || null : conv.peer.avatarUrl || null}
        verificationBadge={conv.peer.verificationBadge || 'none'}
        isCreator={isCreatorUser(conv.peer)}
        isSelf={isSelf}
        isGroup={Boolean(conv.isGroup)}
        isOnline={Boolean(conv.peer.isOnline)}
        isSelected={conv.id === activeConversationId}
        isChecked={selectedConvIds.has(conv.id)}
        selectChatsMode={selectChatsMode}
        isTyping={Boolean(peerTyping[conv.id])}
        isLockedHidden={isLockedHidden}
        isUnread={isUnread}
        unreadCount={conv.unreadCount || 0}
        isMarkedUnread={Boolean(conv.isMarkedUnread)}
        isMuted={Boolean(conv.isMuted)}
        isFavorite={Boolean(conv.isFavorite)}
        isPinned={Boolean(conv.isPinned)}
        isArchived={Boolean(conv.isArchived)}
        openSide={openSwipeState?.convId === conv.id ? openSwipeState.side : 'none'}
        showLastTicks={showLastTicks}
        lastTickState={lastTickState}
        lastTimestamp={conv.lastMessage ? formatChatTimestamp(conv.lastMessage.createdAt) : ''}
        lastPreviewText={
          conv.lastMessage
            ? stickerAwareText(stripForwardMark(conv.lastMessage.previewText)) || 'Encrypted message'
            : ''
        }
        lastSenderPrefix={lastSenderPrefix}
        hasLastMessage={Boolean(conv.lastMessage)}
        lastDeleted={Boolean(conv.lastMessage?.deletedForEveryone)}
        draftText={allDrafts[conv.id]}
        safetyChanged={Boolean(
          user?.id &&
            !conv.isGroup &&
            !conv.isSelfChat &&
            getSafetyRecord(user.id, conv.peer.id)?.changed
        )}
        onOpen={handleRowOpen}
        onToggleSelect={handleRowToggleSelect}
        onSwipeSideChange={handleRowSwipeSideChange}
        onOpenMore={handleRowOpenMore}
        onToggleArchive={handleRowToggleArchive}
        onToggleUnread={handleRowToggleUnread}
        onTogglePin={handleRowTogglePin}
        onLongPress={handleRowLongPress}
      />
    );
  };

  return (
    <div
      ref={chatRootRef}
      className={`${
        !isDesktopViewport && mobileChatAnim ? 'relative ' : ''
      }h-[100dvh] w-full flex bg-white dark:bg-black overflow-hidden overscroll-x-none`}
    >
      {/* ==================================================================== */}
      {/* LEFT SIDEBAR (iOS 26 Liquid Glass Shell)                             */}
      {/* ==================================================================== */}
      <aside
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget && mobileChatAnim === 'pop-return') {
            clearMobileChatAnim();
          }
        }}
        className={`${
          !isDesktopViewport && (mobileChatAnim === 'push' || mobileChatAnim === 'pop')
            ? `flex absolute inset-0 z-10 pointer-events-none ${
                mobileChatAnim === 'push' ? 'tg-nav-push-out' : 'tg-nav-pop-in'
              }`
            : !isDesktopViewport && mobileChatAnim === 'pop-return'
              ? 'flex relative tg-nav-pop-in'
              : activeConversationId
                ? 'hidden md:flex relative'
                : 'flex relative'
        } w-full md:w-[376px] lg:w-[410px] shrink-0 flex-col border-r border-black/[0.08] dark:border-white/[0.09] ${
          sidebarTab === 'you' ? 'bg-[#F2F2F7] dark:bg-black' : 'bg-white dark:bg-black p2p-bar-fade-white'
        } overscroll-x-none`}
      >
        {/* Compact Frosted Liquid Glass Navigation Header */}
        {!(sidebarTab === 'you' && inProfileEditView) && (
        <header className="ios-glass-bar sticky top-0 z-30 px-3.5 pb-2 pt-[max(0.65rem,env(safe-area-inset-top))] border-b border-transparent flex items-center justify-between gap-2 shrink-0">
          {/* Left slot */}
          <div className="flex items-center gap-1.5 relative min-w-[84px]">
            {selectChatsMode ? (
              <button
                type="button"
                onClick={() => {
                  setSelectChatsMode(false);
                  setSelectedConvIds(new Set());
                }}
                className="px-3.5 py-1.5 rounded-full ios-glass-btn text-xs font-semibold text-slate-900 dark:text-white active:scale-95 transition-transform min-h-[36px]"
              >
                Done
              </button>
            ) : sidebarTab === 'chats' && inArchivedView ? (
              <button
                type="button"
                onClick={() => {
                  setOpenSwipeState(null);
                  setInArchivedView(false);
                }}
                aria-label="Back to Chats"
                className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setSidebarMenuOpen((v) => !v)}
                  aria-label="Account and options menu"
                  className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
                >
                  <MoreHorizontal className="w-5 h-5" />
                </button>

                <AnimatePresence>
                  {sidebarMenuOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-30"
                        onClick={() => setSidebarMenuOpen(false)}
                      />
                      <motion.div
                        initial={{ opacity: 0, scale: 0.9, y: -6 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.92, y: -6 }}
                        transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                        style={{ transformOrigin: 'top left' }}
                        className="absolute left-0 top-11 z-40 w-60 rounded-2xl ios-glass-sheet py-1.5 text-sm text-slate-800 dark:text-zinc-100 overflow-hidden"
                      >
                        {sidebarTab === 'chats' && !inArchivedView && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setSidebarMenuOpen(false);
                                setSelectChatsMode(true);
                                setSelectedConvIds(new Set());
                              }}
                              className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left font-medium"
                            >
                              <ListChecks className="w-4 h-4 text-[#21C063]" />
                              Select chats
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSidebarMenuOpen(false);
                                void handleReadAllChats();
                              }}
                              className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left font-medium"
                            >
                              <MailCheck className="w-4 h-4 text-[#21C063]" />
                              Read all
                            </button>
                            <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                          </>
                        )}

                        {/* Round 40: "New group" lives in the + sheet and Settings in the "You" tab, so they are not repeated here. */}
                        {!simpleMode && (
                        <button
                          type="button"
                          onClick={() => {
                            setSidebarMenuOpen(false);
                            setSidebarTab('translate');
                          }}
                          className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left text-[#1DA855] dark:text-[#25D366] font-medium"
                        >
                          <BookOpen className="w-4 h-4" />
                          AI Translate (EPUB)
                        </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            toggleTheme();
                            setSidebarMenuOpen(false);
                          }}
                          className="w-full px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                        >
                          <span className="flex items-center gap-3">
                            {theme === 'dark' ? (
                              <Sun className="w-4 h-4 text-amber-400" />
                            ) : (
                              <Moon className="w-4 h-4 text-indigo-500" />
                            )}
                            <span>{theme === 'dark' ? 'Light Mode' : 'Dark Mode'}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            // Quick switch (Settings still has Auto / On / Off).
                            setLiquidGlassPref(liquidGlassActive ? 'off' : 'on');
                            setSidebarMenuOpen(false);
                          }}
                          className="w-full px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                        >
                          <span className="flex items-center gap-3">
                            <Droplets className="w-4 h-4 text-sky-500" />
                            <span>Liquid Glass Effects</span>
                          </span>
                          <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                            {liquidGlassActive ? 'ON' : 'OFF'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            // R44: Advanced -> Simple -> Focus -> Advanced
                            const next = nextAppMode(appMode);
                            setAppMode(next);
                            setSidebarMenuOpen(false);
                            showToast(
                              next === 'simple'
                                ? 'Simple mode on: Translate is hidden.'
                                : next === 'focus'
                                  ? 'Focus mode on: only Chats. Calls still ring as usual.'
                                  : 'Advanced mode on: all features are back.',
                              'success'
                            );
                          }}
                          className="w-full px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                        >
                          <span className="flex items-center gap-3">
                            <LayoutGrid className="w-4 h-4 text-violet-500" />
                            <span>App Mode</span>
                          </span>
                          <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                            {appMode === 'focus' ? 'FOCUS' : appMode === 'simple' ? 'SIMPLE' : 'ADVANCED'}
                          </span>
                        </button>
                        <PWAInstallButton
                          enabled={platformStatus?.pwaInstallEnabled !== false}
                          variant="menu"
                          onDone={() => setSidebarMenuOpen(false)}
                        />
                        {buddyFeatureEnabled && (
                          <>
                            <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                            <button
                              type="button"
                              onClick={() => {
                                setBuddyEnabled(!buddyPrefs.enabled);
                                setSidebarMenuOpen(false);
                              }}
                              className="w-full px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                            >
                              <span className="flex items-center gap-3">
                                <Sparkles className="w-4 h-4 text-[#21C063]" />
                                <span>P2P Buddy</span>
                              </span>
                              <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                                {buddyPrefs.enabled ? 'ON' : 'OFF'}
                              </span>
                            </button>
                            {buddyPrefs.enabled && (
                              <button
                                type="button"
                                onClick={() => {
                                  setBuddyHidden(!buddyPrefs.hidden);
                                  setSidebarMenuOpen(false);
                                }}
                                className="w-full px-4 py-2 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left text-xs text-slate-600 dark:text-zinc-300"
                              >
                                {buddyPrefs.hidden ? (
                                  <Eye className="w-4 h-4 text-[#21C063]" />
                                ) : (
                                  <EyeOff className="w-4 h-4 text-slate-400" />
                                )}
                                {buddyPrefs.hidden ? 'Show Buddy' : 'Hide Buddy'}
                              </button>
                            )}
                          </>
                        )}
                      </motion.div>
                    </>
                  )}
                </AnimatePresence>
              </>
            )}
          </div>

          {/* Center Collapsible Title */}
          <div className="flex-1 flex items-center justify-center min-w-0">
            <span
              className={`text-[17px] font-display font-semibold text-slate-900 dark:text-white tracking-tight truncate transition-all duration-200 ${
                inArchivedView || selectChatsMode || sidebarScrolled
                  ? 'opacity-100 translate-y-0'
                  : 'opacity-0 translate-y-1 pointer-events-none'
              }`}
            >
              {selectChatsMode
                ? `${selectedConvIds.size} selected`
                : inArchivedView
                  ? 'Archived'
                  : sidebarTab === 'calls'
                    ? 'Calls'
                    : sidebarTab === 'translate'
                      ? 'Translate'
                      : sidebarTab === 'you'
                        ? 'You'
                        : 'Chats'}
            </span>
          </div>

          {/* Right slot */}
          <div className="flex items-center justify-end gap-2 min-w-[84px]">
            {sidebarTab === 'chats' && !inArchivedView && !selectChatsMode && (
              <>
                <button
                  type="button"
                  onClick={() => setSaleCalculatorOpen(true)}
                  title="Sale Percentage Calculator"
                  aria-label="Open Sale Percentage Calculator"
                  className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
                >
                  <Calculator className="w-[18px] h-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={openBooks}
                  title="P2P Books"
                  aria-label="Open P2P Books"
                  className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
                >
                  <BookOpen className="w-[18px] h-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={() => setNewChatOpen(true)}
                  title="New chat"
                  aria-label="New chat"
                  className="w-9 h-9 rounded-full bg-[#21C063] hover:bg-[#1bb059] text-white flex items-center justify-center shadow-sm active:scale-92 transition-transform"
                >
                  <Plus className="w-5 h-5 stroke-[2.4]" />
                </button>
              </>
            )}
            {sidebarTab === 'calls' && callHistory.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  setConfirmState({
                    open: true,
                    title: 'Clear all call logs?',
                    description:
                      'This will clear all voice call history entries from your Calls list and chat timelines.',
                    confirmLabel: 'Clear All Call Logs',
                    destructive: true,
                    onConfirm: async () => {
                      setConfirmState((s) => ({ ...s, open: false }));
                      try {
                        await clearAllCallHistory();
                        showToast('All call logs cleared.', 'success');
                      } catch (err) {
                        showToast(
                          err instanceof Error ? err.message : 'Unable to clear call logs.',
                          'error'
                        );
                      }
                    },
                  })
                }
                className="px-3 py-1.5 rounded-full ios-glass-btn text-xs font-semibold text-[#FF3B30] dark:text-[#FF453A]"
              >
                Clear
              </button>
            )}
            {sidebarTab === 'you' && (
              <button
                type="button"
                onClick={() => setSettingsSheetOpen(true)}
                aria-label="Open settings"
                className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
              >
                <Settings className="w-[18px] h-[18px]" />
              </button>
            )}
          </div>
        </header>
        )}

        {/* Compact Enable Notifications Prompt */}
        {isNotificationSupported() && notifPermission === 'default' && !notifBannerDismissed && sidebarTab === 'chats' && !inArchivedView && (
          <div className="mx-3.5 mt-1 mb-1 px-3 py-2 rounded-2xl bg-[#21C063]/10 dark:bg-[#21C063]/15 border border-[#21C063]/20 flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="w-4 h-4 text-[#21C063] shrink-0" />
              <p className="text-xs text-slate-700 dark:text-zinc-200 leading-snug truncate">
                Turn on alerts for instant messages
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => void handleEnableBrowserNotifications()}
                className="px-2.5 py-1 rounded-full bg-[#21C063] hover:bg-[#1bb059] text-white text-[11px] font-semibold"
              >
                Enable
              </button>
              <button
                type="button"
                onClick={handleDismissNotifBanner}
                aria-label="Dismiss notification prompt"
                className="p-1 rounded-md text-slate-500 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-white"
              >
                <BellOff className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Horizontal Swipeable & Animated Tab Content Stage */}
        <div
          style={{ touchAction: 'pan-y', overscrollBehaviorX: 'none' }}
          className="relative flex-1 flex flex-col min-h-0 overflow-hidden overscroll-x-none"
          onTouchStart={(e) => {
            if (e.touches.length !== 1 || openSwipeConvId || selectChatsMode || inArchivedView || inProfileEditView) {
              sidebarTabTouchRef.current = null;
              return;
            }
            const t = e.touches[0];
            if (isWithinHorizontalEdgeGuard(t.clientX)) {
              sidebarTabTouchRef.current = null;
              return;
            }
            if (getTouchGestureOwner(t.identifier) !== 'none') {
              sidebarTabTouchRef.current = null;
              return;
            }
            const target = e.target as HTMLElement | null;
            const ignored = Boolean(target?.closest(NO_TAB_SWIPE_SELECTOR));
            if (ignored) {
              sidebarTabTouchRef.current = null;
              return;
            }
            claimTouchGestureOwner(t.identifier, 'tab-pager');
            sidebarTabTouchRef.current = {
              touchId: t.identifier,
              x: t.clientX,
              y: t.clientY,
              axis: 'none',
              ignored: false,
            };
          }}
          onTouchMove={(e) => {
            const start = sidebarTabTouchRef.current;
            if (!start || start.ignored) return;
            if (openSwipeConvId || getTouchGestureOwner(start.touchId) !== 'tab-pager') {
              start.ignored = true;
              return;
            }
            const t = findTouchById(e.touches, start.touchId);
            if (!t) return;
            const dx = t.clientX - start.x;
            const dy = t.clientY - start.y;

            if (start.axis === 'none') {
              if (Math.abs(dy) >= 10 && Math.abs(dy) >= Math.abs(dx)) {
                start.axis = 'vertical';
              } else if (Math.abs(dx) >= 12 && Math.abs(dx) > Math.abs(dy) * 1.35) {
                start.axis = 'horizontal';
              }
            }
          }}
          onTouchEnd={(e) => {
            const start = sidebarTabTouchRef.current;
            sidebarTabTouchRef.current = null;
            if (!start) return;
            const ownerAtEnd = getTouchGestureOwner(start.touchId);
            releaseTouchGestureOwner(start.touchId, 'tab-pager');

            if (start.ignored || ownerAtEnd !== 'tab-pager' || openSwipeConvId) return;
            if (start.axis === 'vertical') return;

            const t = findTouchById(e.changedTouches, start.touchId);
            if (!t) return;
            const dx = t.clientX - start.x;
            const dy = t.clientY - start.y;
            if (Math.abs(dx) >= 68 && Math.abs(dx) > Math.abs(dy) * 1.45) {
              const order: SidebarTabId[] = focusMode
                ? ['chats']
                : simpleMode
                ? ['calls', 'chats', 'you']
                : ['translate', 'calls', 'chats', 'you'];
              const idx = order.indexOf(sidebarTab);
              if (dx < 0 && idx < order.length - 1) {
                setSidebarTab(order[idx + 1]);
              } else if (dx > 0 && idx > 0) {
                setSidebarTab(order[idx - 1]);
              }
            }
          }}
          onTouchCancel={() => {
            const start = sidebarTabTouchRef.current;
            sidebarTabTouchRef.current = null;
            if (start) {
              releaseTouchGestureOwner(start.touchId, 'tab-pager');
            }
          }}
        >
          <AnimatePresence mode="wait" initial={false} custom={tabDirection}>
            {sidebarTab === 'you' ? (
              <motion.div
                key="tab-you"
                custom={tabDirection}
                {...viewSwap(tabDirection)}
                className="flex-1 flex flex-col min-h-0"
              >
                <IosYouTab
                  user={user}
                  platformStatus={platformStatus}
                  inviteUrl={inviteUrl}
                  buddyFeatureEnabled={buddyFeatureEnabled}
                  buddyPrefs={buddyPrefs}
                  inProfileEditView={inProfileEditView}
                  onSetInProfileEditView={setInProfileEditView}
                  onRefreshSession={refreshSession}
                  onToast={showToast}
                  onShareProfile={() => void handleShareInvite()}
                  onOpenSavedMessages={openSavedMessages}
                  onOpenFavoritesFilter={() => {
                    setChatFilter('favorites');
                    setSidebarTab('chats');
                  }}
                  onOpenPrivacy={() => onNavigate('/settings/privacy')}
                  onOpenAccount={() => onNavigate('/settings/account')}
                  onOpenSaleCalculator={() => setSaleCalculatorOpen(true)}
                  onOpenAllSettings={() => setSettingsSheetOpen(true)}
                  onToggleBuddyEnabled={() => setBuddyEnabled(!buddyPrefs.enabled)}
                  onLogout={async () => {
                    await logoutAccount();
                    onNavigate('/login', { replace: true, resetStack: true });
                  }}
                />
              </motion.div>
            ) : sidebarTab === 'translate' ? (
              <motion.div
                key="tab-translate"
                custom={tabDirection}
                {...viewSwap(tabDirection)}
                className="flex-1 flex flex-col min-h-0 pb-20 md:pb-0"
              >
                {isDesktopViewport ? (
                  <div className="flex-1 flex flex-col justify-center p-6 text-center space-y-4">
                    <div className="w-12 h-12 rounded-2xl bg-[#21C063]/15 text-[#21C063] flex items-center justify-center mx-auto">
                      <BookOpen className="w-6 h-6" />
                    </div>
                    <div className="space-y-1.5">
                      <h3 className="text-sm font-display font-bold text-slate-900 dark:text-white">
                        Immersion Translate Open
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                        Use the EPUB Translation Studio on the right to upload books, select Bilingual or Only Translation, and export RTL/LTR EPUBs.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSidebarTab('chats')}
                      className="mx-auto px-4 py-2 rounded-full ios-glass-btn text-xs font-semibold text-slate-800 dark:text-white"
                    >
                      Back to Chats
                    </button>
                  </div>
                ) : (
                  <AITranslateStudio onScrollChange={setSidebarScrolled} />
                )}
              </motion.div>
            ) : sidebarTab === 'calls' ? (
              <motion.div
                key="tab-calls"
                custom={tabDirection}
                {...viewSwap(tabDirection)}
                onScroll={(e) => setSidebarScrolled(e.currentTarget.scrollTop > 22)}
                className="flex-1 overflow-y-auto p2p-scroll pb-24 md:pb-4"
              >
                <div className="px-4 pt-1 pb-3 space-y-3">
                  <h1
                    data-buddy-perch="calls-title"
                    className="text-[32px] leading-tight font-display font-bold tracking-tight text-slate-900 dark:text-white"
                  >
                    Calls
                  </h1>
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 dark:text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={convSearch}
                      onChange={(e) => setConvSearch(e.target.value)}
                      placeholder="Search call history..."
                      data-buddy-perch="calls-search"
                      className="w-full pl-10 pr-8 py-2 text-sm rounded-full bg-black/[0.06] dark:bg-zinc-900 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                    />
                    {convSearch && (
                      <button
                        type="button"
                        onClick={() => setConvSearch('')}
                        aria-label="Clear search"
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {loadingHistory && callHistory.length === 0 ? (
                  <div className="p-4 space-y-3">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="flex items-center gap-3 animate-pulse">
                        <div className="w-11 h-11 rounded-full bg-slate-200 dark:bg-zinc-800" />
                        <div className="flex-1 space-y-2">
                          <div className="h-3.5 w-1/2 bg-slate-200 dark:bg-zinc-800 rounded" />
                          <div className="h-3 w-2/3 bg-slate-100 dark:bg-zinc-900 rounded" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : filteredCallHistory.length === 0 ? (
                  <div className="p-8 text-center space-y-3">
                    <div className="w-12 h-12 rounded-2xl bg-[#21C063]/15 text-[#21C063] flex items-center justify-center mx-auto">
                      <Phone className="w-6 h-6" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white">
                        {convSearch ? 'No matching voice calls' : 'No voice calls yet'}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-zinc-400">
                        Open any 1-to-1 chat and tap the phone icon to start a private voice call.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                    {filteredCallHistory.map((c) => {
                      const isMissedLike =
                        c.status === 'missed' ||
                        c.status === 'rejected' ||
                        c.status === 'busy' ||
                        c.status === 'failed';
                      const peer = c.peer;
                      return (
                        <div
                          key={c.id}
                          className="w-full px-4 py-3 flex items-center gap-3 hover:bg-black/[0.025] dark:hover:bg-white/[0.04] transition-colors"
                        >
                          <button
                            type="button"
                            onClick={() => onSelectConversation(c.conversationId)}
                            className="flex items-center gap-3 min-w-0 flex-1 text-left"
                          >
                            <Avatar
                              src={peer?.avatarUrl}
                              name={peer?.displayName || peer?.username || 'User'}
                              size="md"
                              isOnline={Boolean(peer?.isOnline)}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`font-semibold text-[15px] truncate ${
                                    isMissedLike && c.direction === 'incoming'
                                      ? 'text-[#FF3B30] dark:text-[#FF453A]'
                                      : 'text-slate-900 dark:text-white'
                                  }`}
                                >
                                  {peer?.displayName || 'Unknown user'}
                                </span>
                                <VerifiedBadge badge={peer?.verificationBadge} size="xs" />
                              </div>
                              <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                                {isMissedLike ? (
                                  <PhoneMissed className="w-3.5 h-3.5 text-[#FF3B30] shrink-0" />
                                ) : c.direction === 'outgoing' ? (
                                  <PhoneOutgoing className="w-3.5 h-3.5 text-[#21C063] shrink-0" />
                                ) : (
                                  <PhoneIncoming className="w-3.5 h-3.5 text-[#21C063] shrink-0" />
                                )}
                                <span className="truncate">
                                  {c.status === 'missed'
                                    ? c.direction === 'incoming'
                                      ? 'Missed'
                                      : 'No answer'
                                    : c.status === 'rejected'
                                      ? 'Declined'
                                      : c.status === 'busy'
                                        ? 'Busy'
                                        : c.status === 'failed'
                                          ? 'Failed'
                                          : c.durationSeconds > 0
                                            ? formatCallDuration(c.durationSeconds)
                                            : c.direction === 'outgoing'
                                              ? 'Outgoing'
                                              : 'Incoming'}
                                </span>
                                <span>·</span>
                                <span className="font-mono text-[11px] shrink-0">
                                  {formatChatTimestamp(c.startedAt)}
                                </span>
                              </div>
                            </div>
                          </button>

                          {peer && peer.id !== 'companion-miko-001' && (
                            <button
                              type="button"
                              disabled={
                                Boolean(activeCall) || platformStatus?.voiceCallsEnabled === false
                              }
                              onClick={() => void startVoiceCall(c.conversationId, peer)}
                              title={`Voice call @${peer.username}`}
                              aria-label={`Voice call ${peer.displayName}`}
                              className="w-9 h-9 rounded-full ios-glass-btn text-[#21C063] disabled:opacity-40 flex items-center justify-center shrink-0"
                            >
                              <Phone className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </motion.div>
            ) : (
              <motion.div
                key="tab-chats"
                custom={tabDirection}
                {...viewSwap(tabDirection)}
                className="relative flex-1 flex flex-col min-h-0 overflow-hidden"
              >
                <AnimatePresence mode="wait" initial={false}>
                  {inArchivedView ? (
                    <motion.div
                      key="chats-archived-view"
                      {...viewSwap(1)}
                      className="flex-1 overflow-y-auto p2p-scroll pb-24 md:pb-4 divide-y divide-black/[0.06] dark:divide-white/[0.08]"
                    >
                      <div className="px-4 py-3 text-center text-xs text-slate-500 dark:text-zinc-400">
                        These chats stay archived when new messages arrive. Swipe right-to-left to unarchive.
                      </div>
                      {archivedConversations.length === 0 ? (
                        <div className="p-8 text-center text-xs text-slate-500 dark:text-zinc-400">
                          No archived chats.
                        </div>
                      ) : (
                        archivedConversations.map(renderConversationRow)
                      )}
                    </motion.div>
                  ) : (
                    <motion.div
                      key="chats-main-view"
                      {...viewSwap(-1)}
                      onScroll={(e) => setSidebarScrolled(e.currentTarget.scrollTop > 22)}
                      className="flex-1 overflow-y-auto p2p-scroll pb-24 md:pb-4"
                    >
                      {/* Collapsible Large Title + Floating Pill Search + Liquid Filter Chips */}
                      <div className="px-4 pt-1 pb-2.5 space-y-2.5">
                        <h1 className="text-[32px] leading-tight font-display font-bold tracking-tight text-slate-900 dark:text-white">
                          Chats
                        </h1>

                        <div className="relative">
                          <Search className="w-4 h-4 text-slate-400 dark:text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="text"
                            value={convSearch}
                            onChange={(e) => setConvSearch(e.target.value)}
                            placeholder="Search chats or messages..."
                            className="w-full pl-10 pr-8 py-2 text-sm rounded-full bg-black/[0.06] dark:bg-zinc-900 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                          />
                          {convSearch && (
                            <button
                              type="button"
                              onClick={() => setConvSearch('')}
                              aria-label="Clear search"
                              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        <div
                          data-no-tab-swipe="true"
                          className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5"
                        >
                          {[
                            { id: 'all', label: 'All' },
                            {
                              id: 'unread',
                              label: unreadChatsCount > 0 ? `Unread ${unreadChatsCount}` : 'Unread',
                            },
                            { id: 'favorites', label: 'Favorites' },
                            { id: GROUPS_FILTER_ID, label: 'Groups' },
                            ...availableCustomLists.map((l) => ({ id: l, label: l })),
                          ].map((chip) => {
                            const active = chatFilter === chip.id;
                            return (
                              <button
                                key={chip.id}
                                type="button"
                                onClick={() => setChatFilter(chip.id)}
                                className={`px-3.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-colors min-h-[30px] border ${
                                  active
                                    ? 'bg-[#21C063]/16 border-[#21C063]/30 text-[#188F49] dark:text-[#25D366]'
                                    : 'bg-black/[0.05] dark:bg-zinc-900 border-transparent text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                                }`}
                              >
                                {chip.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {loadingConvs ? (
                        <div className="px-4 py-2 divide-y divide-black/[0.04] dark:divide-white/[0.05]">
                          {[1, 2, 3, 4, 5, 6].map((i) => (
                            <div key={i} className="flex items-center gap-3 min-h-[70px] animate-pulse">
                              <div className="w-12 h-12 rounded-full bg-slate-200 dark:bg-zinc-800 shrink-0" />
                              <div className="flex-1 space-y-2">
                                <div className="h-3.5 w-2/5 bg-slate-200 dark:bg-zinc-800 rounded" />
                                <div className="h-3 w-3/4 bg-slate-100 dark:bg-zinc-900 rounded" />
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : filteredConversations.length === 0 && globalMessageMatches.length === 0 ? (
                        <div className="p-8 text-center space-y-4">
                          <div className="w-12 h-12 rounded-2xl bg-[#21C063]/15 text-[#21C063] flex items-center justify-center mx-auto">
                            <MessageSquarePlus className="w-6 h-6" />
                          </div>
                          <div className="space-y-1">
                            <p className="text-sm font-semibold text-slate-900 dark:text-white">
                              {convSearch
                                ? 'No matching chats or messages'
                                : chatFilter === GROUPS_FILTER_ID
                                  ? 'No groups yet'
                                  : 'No conversations yet'}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-zinc-400">
                              {convSearch
                                ? 'Try a different keyword or clear the search filter.'
                                : chatFilter === GROUPS_FILTER_ID
                                  ? 'Groups you create or join will show up here.'
                                  : 'Tap the green + button above to find someone and start an encrypted chat.'}
                            </p>
                          </div>
                          {!convSearch && chatFilter === GROUPS_FILTER_ID && (
                            <div className="flex items-center justify-center">
                              <button
                                type="button"
                                onClick={() => setCreateGroupOpen(true)}
                                className="px-4 py-2 text-xs font-semibold text-white bg-[#21C063] hover:bg-[#1bb059] rounded-full transition-colors"
                              >
                                New Group
                              </button>
                            </div>
                          )}
                          {!convSearch && chatFilter !== GROUPS_FILTER_ID && (
                            <div className="flex flex-wrap items-center justify-center gap-2">
                              <button
                                type="button"
                                onClick={openSavedMessages}
                                className="px-4 py-2 text-xs font-semibold text-[#1DA855] dark:text-[#25D366] bg-[#21C063]/12 hover:bg-[#21C063]/20 rounded-full transition-colors inline-flex items-center gap-1.5"
                              >
                                <Bookmark className="w-3.5 h-3.5" />
                                Saved Messages
                              </button>
                              <button
                                type="button"
                                onClick={() => setNewChatOpen(true)}
                                className="px-4 py-2 text-xs font-semibold text-white bg-[#21C063] hover:bg-[#1bb059] rounded-full transition-colors"
                              >
                                New Chat
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                          {/* Archived push row (Ref Video 00:06) */}
                          {chatFilter === 'all' && !convSearch.trim() && archivedCount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setOpenSwipeState(null);
                                setInArchivedView(true);
                              }}
                              className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.04]"
                            >
                              <span className="flex items-center gap-3.5 text-[15px] font-semibold text-slate-800 dark:text-zinc-100">
                                <span className="w-9 h-9 rounded-full bg-black/[0.05] dark:bg-zinc-900 flex items-center justify-center text-slate-600 dark:text-zinc-300">
                                  <Archive className="w-4 h-4" />
                                </span>
                                Archived
                              </span>
                              <span className="flex items-center gap-1.5">
                                {archivedUnreadChats > 0 && (
                                  <span
                                    data-archived-unread="true"
                                    aria-label={`${archivedUnreadChats} unread archived ${archivedUnreadChats === 1 ? 'chat' : 'chats'}`}
                                    className="min-w-[20px] h-5 px-1.5 rounded-full bg-slate-400/90 dark:bg-zinc-500 text-white text-[11.5px] font-semibold leading-5 text-center tabular-nums"
                                  >
                                    {archivedUnreadChats > 99 ? '99+' : archivedUnreadChats}
                                  </span>
                                )}
                                <ChevronRight className="w-4 h-4 text-slate-400" />
                              </span>
                            </button>
                          )}

                          <MessageRequestsFolder
                            onAccepted={(id) => {
                              void loadConversations();
                              onSelectConversation(id);
                            }}
                          />
                          {visibleFilteredConversations.map(renderConversationRow)}
                          {visibleConvCount < filteredConversations.length && (
                            <div ref={convSentinelRef} className="h-6" aria-hidden="true" />
                          )}

                          {/* Quick Saved Messages shortcut */}
                          {!conversations.some((c) => c.isSelfChat) && !convSearch.trim() && chatFilter !== GROUPS_FILTER_ID && (
                            <button
                              type="button"
                              onClick={openSavedMessages}
                              disabled={openingSavedChat}
                              className="w-full px-4 py-3 flex items-center gap-3 text-left transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.04] min-h-[68px]"
                            >
                              <div className="w-12 h-12 rounded-full bg-[#21C063]/15 text-[#21C063] flex items-center justify-center shrink-0">
                                <Bookmark className="w-5 h-5" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-semibold text-[15px] text-slate-900 dark:text-white">
                                    Saved Messages
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded-full bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] text-[10px] font-semibold">
                                    You
                                  </span>
                                </div>
                                <p className="text-xs text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                                  Tap to message yourself, save notes & encrypted files
                                </p>
                              </div>
                            </button>
                          )}

                          {/* Global message matches across all chats */}
                          {convSearch.trim().length >= 2 && globalMessageMatches.length > 0 && (
                            <div className="bg-black/[0.02] dark:bg-zinc-950/70">
                              <div className="px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                                Messages ({globalMessageMatches.length})
                              </div>
                              {globalMessageMatches.map((hit) => (
                                <button
                                  key={`${hit.conversationId}-${hit.messageId}`}
                                  type="button"
                                  onClick={() => {
                                    const cleanQuery = convSearch.trim();
                                    if (hit.conversationId === activeConversationId) {
                                      setMsgSearchOpen(true);
                                      setMsgSearchQuery(cleanQuery);
                                      setJumpTargetMsgId(hit.messageId);
                                    } else {
                                      pendingSearchJumpRef.current = {
                                        convId: hit.conversationId,
                                        messageId: hit.messageId,
                                        query: cleanQuery,
                                      };
                                      onSelectConversation(hit.conversationId);
                                    }
                                  }}
                                  className="w-full px-4 py-2.5 flex items-start justify-between gap-2 text-left hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      {hit.isSelfChat && (
                                        <Bookmark className="w-3 h-3 text-[#21C063] shrink-0" />
                                      )}
                                      <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                        {hit.title}
                                      </span>
                                    </div>
                                    <p className="text-xs text-slate-600 dark:text-zinc-300 truncate mt-0.5">
                                      <RichEmojiText
                                        text={hit.snippet}
                                        highlightQuery={convSearch}
                                        size="sm"
                                        plainLinks
                                      />
                                    </p>
                                  </div>
                                  <span className="text-[10px] font-mono text-slate-400 shrink-0 pt-0.5">
                                    {formatChatTimestamp(hit.createdAt)}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Floating Liquid Glass Bottom Dock (or Select-Chats Bulk Bar) */}
        {selectChatsMode ? (
          <div className="fixed bottom-0 inset-x-0 md:static z-20 px-3 pb-[max(0.55rem,env(safe-area-inset-bottom))] pt-1.5 flex justify-center pointer-events-none">
            <div className="pointer-events-auto ios-glass-pill w-full max-w-[392px] h-[54px] px-4 rounded-full flex items-center justify-between gap-2 text-xs font-semibold">
              <button
                type="button"
                disabled={selectedConvIds.size === 0}
                onClick={async () => {
                  const ids = Array.from(selectedConvIds);
                  await Promise.all(
                    ids.map((id) =>
                      apiRequest(`/conversations/${id}/read`, { method: 'POST' }).catch(() => {})
                    )
                  );
                  setConversations((prev) =>
                    prev.map((c) =>
                      selectedConvIds.has(c.id)
                        ? { ...c, unreadCount: 0, isMarkedUnread: false }
                        : c
                    )
                  );
                  setSelectChatsMode(false);
                  setSelectedConvIds(new Set());
                  showToast('Selected chats marked as read.', 'success');
                }}
                className="text-[#1DA855] dark:text-[#25D366] disabled:opacity-40 py-1.5 px-2"
              >
                Read
              </button>
              <button
                type="button"
                disabled={selectedConvIds.size === 0}
                onClick={async () => {
                  const ids = Array.from(selectedConvIds);
                  await Promise.all(
                    ids.map((id) =>
                      updateConversationPreferences(id, { isArchived: true })
                    )
                  );
                  setSelectChatsMode(false);
                  setSelectedConvIds(new Set());
                  showToast('Selected chats archived.', 'success');
                }}
                className="text-slate-700 dark:text-zinc-200 disabled:opacity-40 py-1.5 px-2"
              >
                Archive
              </button>
              <button
                type="button"
                disabled={selectedConvIds.size === 0}
                onClick={async () => {
                  const ids = Array.from(selectedConvIds);
                  await Promise.all(ids.map((id) => handleTogglePinForConv(id)));
                  setSelectChatsMode(false);
                  setSelectedConvIds(new Set());
                }}
                className="text-amber-500 disabled:opacity-40 py-1.5 px-2"
              >
                Pin
              </button>
              <button
                type="button"
                disabled={selectedConvIds.size === 0}
                onClick={() => {
                  const ids = Array.from(selectedConvIds);
                  setConfirmState({
                    open: true,
                    title: `Delete ${ids.length} selected chat${ids.length > 1 ? 's' : ''}?`,
                    description:
                      'This removes the selected conversations from your chat list and local cache.',
                    confirmLabel: 'Delete Selected',
                    destructive: true,
                    onConfirm: async () => {
                      setConfirmState((s) => ({ ...s, open: false }));
                      for (const id of ids) {
                        await apiRequest(`/conversations/${id}`, { method: 'DELETE' }).catch(
                          () => {}
                        );
                        if (user?.id) await removeCachedConversationData(user.id, id);
                      }
                      setConversations((prev) => prev.filter((c) => !selectedConvIds.has(c.id)));
                      if (activeConvIdRef.current && selectedConvIds.has(activeConvIdRef.current)) {
                        onSelectConversation(null);
                      }
                      setSelectChatsMode(false);
                      setSelectedConvIds(new Set());
                      showToast('Selected chats deleted.', 'success');
                    },
                  });
                }}
                className="text-[#FF3B30] dark:text-[#FF453A] disabled:opacity-40 py-1.5 px-2"
              >
                Delete
              </button>
            </div>
          </div>
        ) : (
          <div ref={bottomNavBarRef} className="fixed bottom-0 inset-x-0 md:static z-20 pointer-events-none">
            <LiquidGlassDock
              hideTranslate={simpleMode}
              onlyChats={focusMode}
              activeTab={sidebarTab}
              onSelectTab={setSidebarTab}
              unreadChatsCount={unreadChatsCount}
              missedCallsCount={unseenMissedCount}
              userDisplayName={user?.displayName || user?.username || 'You'}
              userAvatarUrl={user?.avatarUrl}
            />
          </div>
        )}
      </aside>

      {/* ==================================================================== */}
      {/* RIGHT CHAT PANEL (Active 1-to-1 E2EE Conversation)                   */}
      {/* ==================================================================== */}
      <main
        key="chat-workspace-main"
        data-local-edge-swipe={activeConversationId ? 'true' : undefined}
        onTouchStart={(e) => {
          if (isDesktopViewport || !activeConversationId || e.touches.length !== 1) return;
          const t = e.touches[0];
          if (t.clientX <= 28) {
            activeChatEdgeTouchRef.current = {
              touchId: t.identifier,
              x: t.clientX,
              y: t.clientY,
            };
          } else {
            activeChatEdgeTouchRef.current = null;
          }
        }}
        onTouchEnd={(e) => {
          const start = activeChatEdgeTouchRef.current;
          activeChatEdgeTouchRef.current = null;
          if (!start) return;
          const t = findTouchById(e.changedTouches, start.touchId);
          if (!t) return;
          const dx = t.clientX - start.x;
          const dy = t.clientY - start.y;
          if (dx >= 68 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            handleMobileBackFromChat();
          }
        }}
        onAnimationEnd={(e) => {
          if (e.target !== e.currentTarget) return;
          if (mobileChatAnim === 'push') {
            clearMobileChatAnim();
          } else if (mobileChatAnim === 'pop') {
            finishMobilePopAnim();
          }
        }}
        className={`${
          !isDesktopViewport && (mobileChatAnim === 'push' || mobileChatAnim === 'pop')
            ? `flex absolute inset-0 z-20 ${
                mobileChatAnim === 'push' ? 'tg-nav-push-in' : 'tg-nav-pop-out pointer-events-none'
              }`
            : activeConversationId || (isDesktopViewport && sidebarTab === 'translate')
              ? 'flex'
              : 'hidden md:flex'
        } flex-1 flex-col min-w-0 min-h-0 ${
          isDesktopViewport && sidebarTab === 'translate'
            ? 'bg-[#F2F2F7] dark:bg-black'
            : activeConversation?.chatTheme && activeConversation.chatTheme !== 'default'
              ? `chat-theme-${activeConversation.chatTheme}`
              : theme === 'dark'
                ? 'chat-wallpaper-dark'
                : 'chat-wallpaper-light'
        }`}
      >
        {isDesktopViewport && sidebarTab === 'translate' ? (
          <AITranslateStudio />
        ) : !activeConversation ? (
          activeConversationId && (loadingConvs || !hasSyncedConvs) ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-2xl bg-white/90 dark:bg-[#111B21]/90 border border-slate-200 dark:border-slate-800 shadow-sm text-sm text-slate-600 dark:text-slate-300">
                <Loader2 className="w-4 h-4 animate-spin text-[#00A884]" />
                Opening conversation...
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <div className="max-w-md space-y-5 bg-white/90 dark:bg-[#111B21]/90 backdrop-blur-md p-8 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
              <div className="flex justify-center">
                <BrandLogo size="lg" showWordmark={false} />
              </div>
              <div className="space-y-2">
                <h2 className="text-xl font-display font-bold text-slate-900 dark:text-white">
                  p2p chats Web
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Select a conversation from the sidebar, open Saved Messages for personal notes, or
                  search for a user to begin a private end-to-end encrypted chat.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={openSavedMessages}
                  disabled={openingSavedChat}
                  className="px-4 py-2.5 text-sm font-semibold text-white bg-[#00A884] hover:bg-[#008f70] rounded-xl transition-colors inline-flex items-center gap-2 disabled:opacity-50"
                >
                  <Bookmark className="w-4 h-4" />
                  Saved Messages
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/search')}
                  className="px-4 py-2.5 text-sm font-medium rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Find Users
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/profile')}
                  className="px-4 py-2.5 text-sm font-medium rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Share Invite Link
                </button>
              </div>
              <p className="text-xs text-slate-400 flex items-center justify-center gap-1.5 pt-2">
                <Lock className="w-3.5 h-3.5 text-[#00A884]" />
                Secured with ECDH P-256 + AES-256-GCM end-to-end encryption
              </p>
            </div>
          </div>
          )
        ) : (
          <>
            {/* Round 39: floating chat stage. The messages fill the WHOLE panel and scroll underneath the
                header and the composer (Telegram style): every empty gap around the floating pills shows the
                chat, and the pills themselves are frosted glass. The two layers are measured with a
                ResizeObserver -> CSS variables, so the list always has exactly enough top / bottom room. */}
            <div
              key={activeConversation.id}
              ref={chatStageRef}
              className="p2p-chat-stage-enter relative flex-1 min-h-0"
              data-chat-stage="true"
            >
            <div ref={chatTopLayerRef} className="p2p-float-layer absolute inset-x-0 top-0 z-20">
            {/* Floating Chat Header: no outer bar background; the back button, profile pill and
                round buttons keep their own glass and float over the chat wallpaper */}
            <header className="p2p-float-pass bg-transparent px-2.5 sm:px-4 pb-2.5 pt-[max(0.6rem,env(safe-area-inset-top))] flex items-center justify-between gap-2">
              <div className="p2p-float-pass flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                <button
                  type="button"
                  onClick={() =>
                    onBack && !activeConversationId ? onBack('/chats') : handleMobileBackFromChat()
                  }
                  aria-label="Back to chats"
                  className="md:hidden w-9 h-9 rounded-full ios-glass-btn text-slate-800 dark:text-white flex items-center justify-center shrink-0 active:scale-95 transition-transform"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={() => setContactMenuOpen(true)}
                  aria-label={activeIsGroup ? 'Open group menu' : 'Open contact options menu'}
                  className="flex items-center gap-2.5 min-w-0 max-w-full overflow-hidden text-left focus:outline-none px-2.5 py-1.5 rounded-full ios-glass-btn active:scale-[0.99] transition-transform"
                >
                  {activeConversation.isSelfChat ? (
                    <div className="w-8 h-8 rounded-full bg-[#21C063] text-white flex items-center justify-center shrink-0">
                      <Bookmark className="w-4 h-4" />
                    </div>
                  ) : activeIsGroup ? (
                    <GroupAvatar
                      src={activeConversation.group?.avatarUrl || activeConversation.peer.avatarUrl}
                      name={activeConversation.peer.displayName}
                      size="sm"
                    />
                  ) : (
                    <Avatar
                      src={activeConversation.peer.avatarUrl}
                      name={activeConversation.peer.displayName}
                      size="sm"
                      isOnline={activeConversation.peer.isOnline}
                      creator={peerIsCreator}
                    />
                  )}
                  <div className="min-w-0 flex-1 pr-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {peerIsCreator && !activeConversation.isSelfChat ? (
                        <CreatorName className="font-display text-sm truncate">
                          {activeConversation.peer.displayName}
                        </CreatorName>
                      ) : (
                        <h2 className="font-display font-semibold text-sm text-slate-900 dark:text-white truncate">
                          {activeConversation.isSelfChat
                            ? 'Saved Messages'
                            : activeConversation.peer.displayName}
                        </h2>
                      )}
                      {activeConversation.isSelfChat ? (
                        <span className="px-1.5 py-0.5 rounded-full bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] text-[10px] font-semibold shrink-0">
                          You
                        </span>
                      ) : activeIsGroup ? null : (
                        <>
                          {peerIsCreator && <CreatorBadge />}
                          <VerifiedBadge badge={activeConversation.peer.verificationBadge} size="xs" />
                          <span className="hidden sm:inline text-xs text-slate-500 dark:text-zinc-400 truncate">
                            @{activeConversation.peer.username}
                          </span>
                        </>
                      )}
                      {activeConversation.isMuted && (
                        <BellOff className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-label="Muted" />
                      )}
                    </div>
                    {/* Round 43: a group header shows only the group name (no member list under it);
                        the line below appears only while someone in the group is typing. */}
                    {(!activeIsGroup ||
                      peerTyping[activeConversation.id] ||
                      (activeConversation.disappearingSeconds || 0) > 0) && (
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate flex items-center gap-1.5">
                      {activeConversation.isSelfChat ? (
                        <span className="truncate">Personal notes & encrypted files</span>
                      ) : activeIsGroup ? (
                        peerTyping[activeConversation.id] ? (
                          <span className="text-[#1DA855] dark:text-[#25D366] font-medium truncate">
                            {(() => {
                              const who = groupTypingWhoRef.current.get(activeConversation.id);
                              const nm = who
                                ? activeConversation.group?.members.find((gm) => gm.id === who)?.displayName
                                : null;
                              return nm ? `${nm} is typing...` : 'typing...';
                            })()}
                          </span>
                        ) : null
                      ) : peerTyping[activeConversation.id] ? (
                        <span className="text-[#1DA855] dark:text-[#25D366] font-medium">
                          typing...
                        </span>
                      ) : activeConversation.peer.isOnline ? (
                        <span className="text-[#1DA855] dark:text-[#25D366] font-medium">
                          Online
                        </span>
                      ) : (
                        <span className="truncate">
                          {formatRelativeLastSeen(activeConversation.peer.lastSeenAt)}
                        </span>
                      )}
                      {(activeConversation.disappearingSeconds || 0) > 0 && (
                        <span
                          title={`Disappearing messages: ${formatDisappearingShort(
                            activeConversation.disappearingSeconds
                          )}`}
                          className="inline-flex items-center gap-0.5 text-[10px] font-mono text-[#21C063] shrink-0"
                        >
                          · <Timer className="w-3 h-3" />
                          {formatDisappearingShort(activeConversation.disappearingSeconds)}
                        </span>
                      )}
                    </p>
                    )}
                  </div>
                </button>
              </div>

              <div className="p2p-float-pass flex items-center gap-1.5 shrink-0 relative">
                {!activeConversation.isSelfChat && !activeIsGroup &&
                  (activeConversation.peer.id === 'companion-miko-001' ||
                  activeConversation.peer.username === 'miko' ? (
                    platformStatus?.mikoVoiceEnabled !== false && (
                      <button
                        type="button"
                        disabled={loadingMikoCallStatus || Boolean(activeCall)}
                        onClick={async () => {
                          if (loadingMikoCallStatus) return;
                          setLoadingMikoCallStatus(true);
                          try {
                            const status = await apiRequest<MikoCallStatus>('/miko-call/status');
                            if (!status.enabled) {
                              showToast('Miko calls are turned off.', 'info');
                              return;
                            }
                            if (!status.configured) {
                              showToast("Couldn't connect to Miko. Please try again.", 'error');
                              return;
                            }
                            if (status.dailyMinutes > 0 && status.remainingSeconds <= 0) {
                              showToast(
                                'Daily Miko call limit reached. Try again tomorrow.',
                                'info'
                              );
                              return;
                            }
                            setMikoCallStatus(status);
                            setMikoCallConfirmOpen(true);
                          } catch {
                            showToast("Couldn't connect to Miko. Please try again.", 'error');
                          } finally {
                            setLoadingMikoCallStatus(false);
                          }
                        }}
                        title="Call Miko"
                        aria-label="Call Miko"
                        className="w-9 h-9 rounded-full ios-glass-btn text-[#1DA855] dark:text-[#25D366] disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center active:scale-95 transition-transform"
                      >
                        {loadingMikoCallStatus ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Phone className="w-4 h-4" />
                        )}
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      disabled={
                        activeConversation.isBlocked ||
                        platformStatus?.voiceCallsEnabled === false ||
                        Boolean(activeCall)
                      }
                      onClick={() =>
                        void startVoiceCall(activeConversation.id, activeConversation.peer)
                      }
                      title={
                        platformStatus?.voiceCallsEnabled === false
                          ? 'Voice calls disabled by admin'
                          : activeConversation.isBlocked
                            ? 'Unblock user to place a voice call'
                            : 'Start 1-to-1 voice call'
                      }
                      aria-label="Start voice call"
                      className="w-9 h-9 rounded-full ios-glass-btn text-[#1DA855] dark:text-[#25D366] disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center active:scale-95 transition-transform"
                    >
                      <Phone className="w-4 h-4" />
                    </button>
                  ))}
                <button
                  type="button"
                  onClick={handleCopyEntireChat}
                  title="Copy Entire Chat"
                  className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full ios-glass-btn text-slate-700 dark:text-zinc-200 whitespace-nowrap"
                >
                  <ClipboardCopy className="w-3.5 h-3.5 text-[#21C063]" />
                  Copy Chat
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMsgSearchOpen((v) => {
                      if (v) {
                        setMsgSearchQuery('');
                        setJumpTargetMsgId(null);
                      }
                      return !v;
                    });
                  }}
                  title="Search messages"
                  aria-label="Search in conversation"
                  className={`w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center active:scale-95 transition-transform ${
                    msgSearchOpen
                      ? 'text-[#21C063] ring-1 ring-[#21C063]/40'
                      : 'text-slate-700 dark:text-zinc-200'
                  }`}
                >
                  <Search className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleTogglePin}
                  title={activeConversation.isPinned ? 'Unpin chat' : 'Pin chat'}
                  aria-label={activeConversation.isPinned ? 'Unpin chat' : 'Pin chat'}
                  className="hidden sm:flex w-9 h-9 rounded-full ios-glass-btn text-slate-700 dark:text-zinc-200 items-center justify-center"
                >
                  {activeConversation.isPinned ? (
                    <PinOff className="w-4 h-4 text-[#21C063]" />
                  ) : (
                    <Pin className="w-4 h-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setChatMenuOpen((v) => !v)}
                  aria-label="Conversation menu"
                  className="w-9 h-9 rounded-full ios-glass-btn text-slate-700 dark:text-zinc-200 flex items-center justify-center active:scale-95 transition-transform"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>

                {chatMenuOpen && (
                  <div className="absolute right-0 top-11 z-30 w-56 rounded-2xl ios-glass-sheet py-1.5 text-sm text-slate-700 dark:text-zinc-200">
                    <button
                      type="button"
                      onClick={() => {
                        setChatMenuOpen(false);
                        handleCopyEntireChat();
                      }}
                      className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left sm:hidden"
                    >
                      <ClipboardCopy className="w-4 h-4" />
                      Copy Entire Chat
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setChatMenuOpen(false);
                        setExportModalOpen(true);
                      }}
                      className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                    >
                      <Download className="w-4 h-4 text-[#21C063]" />
                      Export chat
                    </button>
                    {!activeConversation.isSelfChat && (
                      <button
                        type="button"
                        onClick={() => {
                          setChatMenuOpen(false);
                          setRecapOpen(true);
                        }}
                        className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                      >
                        <Sparkles className="w-4 h-4 text-[#00A884]" />
                        Recap
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setChatMenuOpen(false);
                        void handleTogglePin();
                      }}
                      className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left sm:hidden"
                    >
                      {activeConversation.isPinned ? (
                        <PinOff className="w-4 h-4 text-[#21C063]" />
                      ) : (
                        <Pin className="w-4 h-4" />
                      )}
                      {activeConversation.isPinned ? 'Unpin chat' : 'Pin chat'}
                    </button>
                    {activeIsGroup && (
                      <button
                        type="button"
                        onClick={() => {
                          setChatMenuOpen(false);
                          setGroupInfoOpen(true);
                        }}
                        className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                      >
                        <Users className="w-4 h-4" />
                        Group Info
                      </button>
                    )}
                    {!activeConversation.isSelfChat && !activeIsGroup && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setChatMenuOpen(false);
                            setContactInfoConv(activeConversation);
                          }}
                          className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                        >
                          <UserCheck className="w-4 h-4" />
                          Contact Info
                        </button>
                        <button
                          type="button"
                          onClick={handleOpenSafetyModal}
                          className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                        >
                          <Lock className="w-4 h-4 text-[#21C063]" />
                          Verify E2EE Safety Number
                        </button>
                        {platformStatus?.userReportsEnabled !== false && (
                          <button
                            type="button"
                            onClick={() => {
                              setChatMenuOpen(false);
                              onNavigate(
                                `/report/${activeConversation.peer.id}?conv=${activeConversation.id}`
                              );
                            }}
                            className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                          >
                            <Flag className="w-4 h-4 text-amber-600" />
                            Report User
                          </button>
                        )}
                        {platformStatus?.userBlockingEnabled !== false && (
                          <>
                            <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                            {activeConversation.isBlocked ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setChatMenuOpen(false);
                                  handleUnblockPeer();
                                }}
                                className="w-full px-4 py-2.5 flex items-center gap-3 text-emerald-600 dark:text-emerald-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                              >
                                <UserCheck className="w-4 h-4" />
                                Unblock User
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setChatMenuOpen(false);
                                  handleBlockPeer();
                                }}
                                className="w-full px-4 py-2.5 flex items-center gap-3 text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-500/10 text-left"
                              >
                                <UserX className="w-4 h-4" />
                                Block User
                              </button>
                            )}
                          </>
                        )}
                      </>
                    )}
                    <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                    <button
                      type="button"
                      onClick={() => {
                        setChatMenuOpen(false);
                        handleClearChatConfirmed(activeConversation);
                      }}
                      className="w-full px-4 py-2.5 flex items-center gap-3 text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-500/10 text-left"
                    >
                      <XCircle className="w-4 h-4" />
                      Clear chat
                    </button>
                  </div>
                )}
              </div>
            </header>

            {/* In-chat message search bar with jump & highlight */}
            {msgSearchOpen && (
              <div className="mx-2.5 sm:mx-4 mb-2 px-4 py-2 rounded-full ios-glass-pill flex items-center gap-2">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  type="text"
                  value={msgSearchQuery}
                  onChange={(e) => {
                    setJumpTargetMsgId(null);
                    setMsgSearchQuery(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && matchedMessageIds.length > 0) {
                      e.preventDefault();
                      setJumpTargetMsgId(null);
                      setMsgSearchIdx((idx) =>
                        e.shiftKey
                          ? (idx + 1) % matchedMessageIds.length
                          : (idx - 1 + matchedMessageIds.length) % matchedMessageIds.length
                      );
                    } else if (e.key === 'Escape') {
                      setMsgSearchOpen(false);
                      setMsgSearchQuery('');
                      setJumpTargetMsgId(null);
                    }
                  }}
                  placeholder="Search messages in this chat..."
                  autoFocus
                  className="flex-1 text-sm bg-transparent text-slate-900 dark:text-white focus:outline-none"
                />
                {msgSearchQuery.trim() && (
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400 shrink-0">
                    {matchedMessageIds.length > 0
                      ? `${Math.min(msgSearchIdx, matchedMessageIds.length - 1) + 1} / ${matchedMessageIds.length}`
                      : '0 matches'}
                  </span>
                )}
                {matchedMessageIds.length > 1 && (
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setJumpTargetMsgId(null);
                        setMsgSearchIdx(
                          (idx) => (idx - 1 + matchedMessageIds.length) % matchedMessageIds.length
                        );
                      }}
                      title="Previous match"
                      aria-label="Previous match"
                      className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    >
                      <ChevronUp className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setJumpTargetMsgId(null);
                        setMsgSearchIdx((idx) => (idx + 1) % matchedMessageIds.length);
                      }}
                      title="Next match"
                      aria-label="Next match"
                      className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    >
                      <ChevronDown className="w-4 h-4" />
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMsgSearchOpen(false);
                    setMsgSearchQuery('');
                    setJumpTargetMsgId(null);
                  }}
                  aria-label="Close message search"
                  className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* 1-Week Verified Active User Popup */}
            {trustedPopupPeer && (
              <div className="p2p-float-pass px-4 pb-1.5 flex justify-center">
                <div
                  role="status"
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/90 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-100 shadow-sm max-w-md"
                >
                  <BadgeCheck className="w-4 h-4 text-[#00A884] shrink-0" />
                  <span className="leading-snug">
                    <strong className="font-semibold">Verified Active User:</strong> @
                    {trustedPopupPeer.username} has been active on p2p for 1+ week.
                  </span>
                  <button
                    type="button"
                    onClick={() => setTrustedPopupPeer(null)}
                    aria-label="Dismiss verified user notice"
                    className="p-0.5 rounded text-emerald-700/70 dark:text-emerald-300/70 hover:text-emerald-900 dark:hover:text-white shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {safetyRecord?.changed &&
              user?.id &&
              activeConversation &&
              !activeIsGroup &&
              !activeConversation.isSelfChat && (
                <div className="pointer-events-auto mt-1 rounded-2xl overflow-hidden shadow-sm">
                  <SafetyChangeBanner
                    userId={user.id}
                    peerId={activeConversation.peer.id}
                    peerName={activeConversation.peer.displayName}
                    myPublicKeyJwk={identityKeys?.publicKeyJwk}
                    peerPublicKeyJwk={activeConversation.peer.publicKeyJwk}
                    record={safetyRecord}
                    onVerified={(updated) => setSafetyRecord(updated)}
                  />
                </div>
              )}

            </div>

            {/* Messages Scroll Area (fills the stage; scrolls under the floating header + composer) */}
            <div
              ref={messagesScrollRef}
              data-chat-scroll="true"
              className="absolute inset-0 z-0 overflow-y-auto overflow-x-hidden px-3 sm:px-6 p2p-scroll p2p-chat-scroll"
            >
              {hasMoreOlder && !msgSearchQuery && (
                <div className="flex justify-center pb-3">
                  <button
                    type="button"
                    onClick={handleLoadOlderMessages}
                    disabled={loadingOlder}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-full bg-white/90 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#2a3942] shadow-2xs disabled:opacity-60"
                  >
                    {loadingOlder ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00A884]" />
                    ) : (
                      <ChevronUp className="w-3.5 h-3.5 text-[#00A884]" />
                    )}
                    {loadingOlder ? 'Loading older messages...' : 'Load older messages'}
                  </button>
                </div>
              )}

              {loadingMsgs && messages.length === 0 ? (
                <div className="space-y-3 py-4">
                  {[1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className={`flex ${i % 2 === 0 ? 'justify-end' : 'justify-start'}`}
                    >
                      <div className="h-12 w-48 sm:w-64 rounded-2xl bg-white/70 dark:bg-[#202C33]/70 animate-pulse" />
                    </div>
                  ))}
                </div>
              ) : timelineItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-center p-6">
                  <div className="px-5 py-4 rounded-2xl bg-white/90 dark:bg-[#182229]/90 border border-slate-200 dark:border-slate-800 max-w-sm space-y-1.5">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      {activeConversation.isSelfChat ? 'Your Saved Messages' : 'Say hello'}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {activeConversation.isSelfChat
                        ? 'Send notes, links, images, or documents to yourself — encrypted and accessible on all your devices.'
                        : `Send your first end-to-end encrypted message or file to ${activeConversation.peer.displayName}.`}
                    </p>
                  </div>
                </div>
              ) : (
                timelineItems.map((entry) => {
                  if (entry.kind === 'call') {
                    const call = entry.call;
                    const isOutgoing = call.callerId === user?.id;
                    const isMissedLike =
                      call.status === 'missed' ||
                      call.status === 'rejected' ||
                      call.status === 'busy' ||
                      call.status === 'failed';
                    const label =
                      call.status === 'ringing'
                        ? isOutgoing
                          ? 'Calling...'
                          : 'Incoming voice call'
                        : call.status === 'missed'
                          ? isOutgoing
                            ? 'Voice call · No answer'
                            : 'Missed voice call'
                          : call.status === 'rejected'
                            ? 'Voice call declined'
                            : call.status === 'busy'
                              ? 'Line busy'
                              : call.status === 'failed'
                                ? 'Voice call failed'
                                : `${isOutgoing ? 'Outgoing' : 'Incoming'} voice call${
                                    call.durationSeconds > 0
                                      ? ` · ${formatCallDuration(call.durationSeconds)}`
                                      : ''
                                  }`;
                    return (
                      <div key={entry.id} className="my-2 flex justify-center">
                        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/90 dark:bg-[#182229]/95 border border-slate-200 dark:border-slate-700/70 text-[11px] text-slate-700 dark:text-slate-200 shadow-2xs">
                          {isMissedLike ? (
                            <PhoneMissed className="w-3.5 h-3.5 text-red-500 shrink-0" />
                          ) : isOutgoing ? (
                            <PhoneOutgoing className="w-3.5 h-3.5 text-[#00A884] shrink-0" />
                          ) : (
                            <PhoneIncoming className="w-3.5 h-3.5 text-[#00A884] shrink-0" />
                          )}
                          <span className="font-medium">{label}</span>
                          <span className="font-mono text-[10px] text-slate-400">
                            {formatChatTimestamp(call.startedAt)}
                          </span>
                        </div>
                      </div>
                    );
                  }

                  const msg = entry.message;
                  if (albumGroups.followers.has(msg.id)) return null;
                  return (
                    <MessageBubble
                      key={msg.clientId && msg.senderId === user?.id ? `c:${msg.clientId}` : msg.id}
                      message={msg}
                      albumMessages={albumGroups.leaders.get(msg.id)}
                      resolveUserName={resolveReactorName}
                      isMine={msg.senderId === user?.id}
                      isSelfChat={Boolean(activeConversation.isSelfChat)}
                      senderName={
                        activeIsGroup && msg.senderId !== user?.id && groupRuns.get(msg.id)?.first !== false
                          ? activeConversation.group?.members.find((gm) => gm.id === msg.senderId)?.displayName ||
                            'Former member'
                          : undefined
                      }
                      senderColor={activeIsGroup ? groupSenderColor(msg.senderId) : undefined}
                      senderIsCreator={
                        activeIsGroup &&
                        msg.senderId !== user?.id &&
                        isCreatorUser(
                          activeConversation.group?.members.find((gm) => gm.id === msg.senderId)
                        )
                      }
                      groupAvatar={
                        activeIsGroup && msg.senderId !== user?.id
                          ? (() => {
                              const gm = activeConversation.group?.members.find((x) => x.id === msg.senderId);
                              return {
                                src: gm?.avatarUrl || null,
                                name: gm?.displayName || 'Former member',
                                show: groupRuns.get(msg.id)?.last !== false,
                              };
                            })()
                          : null
                      }
                      onGroupAvatarClick={() => handleOpenMemberProfile(msg.senderId)}
                      currentUserId={user?.id}
                      repliedMessage={msg.replyToId ? msgMap.get(msg.replyToId) || null : null}
                      myPrivateKeyJwk={viewPrivateKey || undefined}
                      myPublicKeyJwk={identityKeys?.publicKeyJwk}
                      historicalPrivateKeys={viewHistoricalKeys}
                      peerPublicKeyJwk={
                        activeIsGroup
                          ? msg.senderPublicKey || activeConversation.peer.publicKeyJwk
                          : activeConversation.isSelfChat
                            ? identityKeys?.publicKeyJwk || activeConversation.peer.publicKeyJwk
                            : msg.senderId === user?.id
                              ? activeConversation.peer.publicKeyJwk
                              : msg.senderPublicKey || activeConversation.peer.publicKeyJwk
                      }
                      highlightQuery={msgSearchOpen ? msgSearchQuery : ''}
                      isSearchFocused={msg.id === focusedSearchMsgId}
                      disableEdit={platformStatus?.messageEditingEnabled === false}
                      disableDelete={platformStatus?.messageDeletionEnabled === false}
                      disableDeleteForEveryone={platformStatus?.deleteForEveryoneEnabled === false}
                      onDownloadError={(errMsg) => showToast(errMsg, 'error')}
                      onCopy={(text) => handleCopyText(text, 'Message copied.')}
                      onReply={handleReplyToMessage}
                      disableReply={Boolean(activeConversation.isBlocked)}
                      onForward={handleOpenForward}
                      onJumpToMessage={handleJumpToMessage}
                      onOpenMedia={handleOpenMedia}
                      onEdit={handleEditMessage}
                      onRetry={handleRetryMessage}
                      onReact={handleReactMessage}
                      translated={translatedMap.get(msg.id) || null}
                      translating={translatingIds.has(msg.id)}
                      onTranslate={handleTranslateMessage}
                      onToggleOriginal={handleToggleOriginal}
                      showTranslateButton={translationSettings.showTranslateButton}
                      translateTargetCode={translationSettings.targetLanguage}
                      doNotTranslateCodes={translationSettings.doNotTranslate}
                      onDeleteForMe={(m) => {
                        setConfirmState({
                          open: true,
                          title: 'Delete message for yourself?',
                          description:
                            'This message will be hidden from your view. The other participant will still keep their copy.',
                          confirmLabel: 'Delete for me',
                          destructive: true,
                          onConfirm: async () => {
                            setConfirmState((s) => ({ ...s, open: false }));
                            if (m.id.startsWith('temp-')) {
                              // Never reached the server (failed / queued): remove it on this device only.
                              if (m.clientId && uploadJobsRef.current.has(m.clientId)) {
                                cancelUploadJob(m.clientId);
                              } else {
                                if (user?.id && m.clientId) void removeOutboxMessage(user.id, m.clientId);
                                setMessages((prev) => {
                                  const next = prev.filter((item) => item.id !== m.id);
                                  messagesCacheRef.current.set(activeConversation.id, next);
                                  return next;
                                });
                              }
                              return;
                            }
                            try {
                              await apiRequest(`/messages/${m.id}?scope=self`, { method: 'DELETE' });
                              purgeDecryptedMessageCache(m.id);
                              if (user?.id) void removeCachedMessage(user.id, m.id);
                              shouldScrollToBottomRef.current = false;
                              setMessages((prev) => {
                                const next = prev.filter((item) => item.id !== m.id);
                                messagesCacheRef.current.set(activeConversation.id, next);
                                return next;
                              });
                              loadConversations();
                              showToast('Message removed for you.', 'success');
                            } catch (err) {
                              showToast(
                                err instanceof Error ? err.message : 'Unable to delete message.',
                                'error'
                              );
                            }
                          },
                        });
                      }}
                      onDeleteForEveryone={(m) => {
                        setConfirmState({
                          open: true,
                          title: 'Delete message for everyone?',
                          description:
                            'The message and any attachment will be removed from every device in this chat, as if it was never sent.',
                          confirmLabel: 'Delete for everyone',
                          destructive: true,
                          onConfirm: async () => {
                            setConfirmState((s) => ({ ...s, open: false }));
                            try {
                              await apiRequest(`/messages/${m.id}?scope=everyone`, {
                                method: 'DELETE',
                              });
                              handleRemoteDeleteEvent({
                                conversationId: activeConversation.id,
                                messageId: m.id,
                                scope: 'everyone',
                              });
                              showToast('Message deleted for everyone.', 'success');
                            } catch (err) {
                              showToast(
                                err instanceof Error ? err.message : 'Unable to delete message.',
                                'error'
                              );
                            }
                          },
                        });
                      }}
                    />
                  );
                })
              )}
              {!activeConversation.isSelfChat && peerTyping[activeConversation.id] && (
                <div className="flex justify-start mb-1.5">
                  <div className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-2xl rounded-tl-sm bg-white dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/80 shadow-xs text-xs text-slate-500 dark:text-slate-300">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#00A884] animate-bounce [animation-delay:-0.2s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-[#00A884] animate-bounce [animation-delay:-0.1s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-[#00A884] animate-bounce" />
                    <span className="ml-1 font-medium text-[#00A884]">typing</span>
                  </div>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Composer Area (floating layer at the bottom of the stage) */}
            <div ref={chatBottomLayerRef} className="p2p-float-layer absolute inset-x-0 bottom-0 z-20">
            {activeConversation.isBlocked ? (
              <div className="p2p-blocked-bar p2p-float-pass bg-transparent px-2.5 sm:px-3 pt-1 pb-[max(0.625rem,env(safe-area-inset-bottom))]">
                <div className="px-4 py-3 rounded-2xl ios-glass-pill flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                    <ShieldAlert className="w-4 h-4 text-red-500 shrink-0" />
                    Messaging is disabled because a block is active between these accounts.
                  </div>
                  <button
                    type="button"
                    onClick={handleUnblockPeer}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#00A884] text-white hover:bg-[#008f70] shrink-0"
                  >
                    Unblock
                  </button>
                </div>
              </div>
            ) : (
              <>
              <div
                ref={composerBarRef}
                data-buddy-composer-bar="true"
                className={`p2p-float-pass relative bg-transparent p-2.5 sm:p-3 ${
                  emojiOpen && emojiDocked ? 'pb-2' : 'pb-[max(0.625rem,env(safe-area-inset-bottom))]'
                }`}
              >
                {activeIsMiko && cmdItems.length > 0 && !emojiOpen && (
                  <CommandSuggestions
                    items={cmdItems}
                    activeIndex={Math.min(cmdIdx, cmdItems.length - 1)}
                    onHover={setCmdIdx}
                    onPick={pickCommand}
                  />
                )}
                {mentionItems.length > 0 && !emojiOpen && (
                  <MentionSuggestions
                    items={mentionItems}
                    activeIndex={Math.min(mentionIdx, mentionItems.length - 1)}
                    onHover={setMentionIdx}
                    onPick={pickMention}
                  />
                )}
                {/* Emoji Picker Popover */}
                {emojiOpen && !emojiDocked && (
                  <div className="absolute bottom-full mb-2 left-3 z-30">
                    <EmojiPicker
                      onSelect={(em) => {
                        const input = composerInputRef.current;
                        const curVal = input?.value ?? composerTextRef.current;
                        if (input && typeof input.selectionStart === 'number' && typeof input.selectionEnd === 'number') {
                          const start = input.selectionStart;
                          const end = input.selectionEnd;
                          const nextVal = curVal.slice(0, start) + em + curVal.slice(end);
                          handleTypingChange(nextVal);
                          window.requestAnimationFrame(() => {
                            try {
                              input.focus({ preventScroll: true });
                            } catch {
                              input.focus();
                            }
                            try {
                              const caret = start + em.length;
                              input.setSelectionRange(caret, caret);
                            } catch {
                              // Ignore inputs that don't support selection ranges
                            }
                          });
                        } else {
                          handleTypingChange(curVal + em);
                        }
                      }}
                      onClose={() => setEmojiOpen(false)}
                      stickers={
                        user?.id
                          ? {
                              userId: user.id,
                              refreshKey: stickerRefreshKey,
                              onSendNoto: (cp) => void handleSendNotoSticker(cp),
                              onSendCustom: (blob) => void handleSendCustomSticker(blob),
                              onCreate: () => setStickerMakerOpen(true),
                              onSendPack: (packId, index, fmt, emoji, uid) =>
                                void handleSendPackSticker(packId, index, fmt, emoji, uid),
                            }
                          : undefined
                      }
                    />
                  </div>
                )}
                <StickerMaker
                  open={stickerMakerOpen}
                  onClose={() => setStickerMakerOpen(false)}
                  onDone={handleStickerMade}
                />
                {/* Round 42: tap a sticker in the chat -> its pack (Add / Remove / Favourites) */}
                {user?.id && (
                  <StickerPackSheetHost
                    userId={user.id}
                    onSendNoto={(cp) => void handleSendNotoSticker(cp)}
                    onSendPack={(packId, index, fmt, emoji, uid) =>
                      void handleSendPackSticker(packId, index, fmt, emoji, uid)
                    }
                  />
                )}

                {/* Inline preview when composing with P2P Exclusives */}
                {containsExclusiveShortcode(composerText) && (
                  <div className="mb-2 px-3 py-1.5 rounded-xl bg-white/95 dark:bg-[#111B21]/95 border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 flex items-center gap-2 overflow-hidden">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[#00A884] shrink-0">
                      Preview
                    </span>
                    <div className="min-w-0 truncate leading-relaxed">
                      <RichEmojiText text={composerText} size="msg" />
                    </div>
                  </div>
                )}

                {/* Reply / Edit / Pending File / Resumable Chunked Upload Banners */}
                <AnimatePresence initial={false}>
                  {(replyTo || editingMsg || pendingFile) && (
                    <motion.div
                      key="composer-banners"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                      className="overflow-hidden"
                    >
                      <div className="mb-2 space-y-1.5">
                        {replyTo && (
                          <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-xs">
                            <div className="min-w-0">
                              <span className="font-semibold text-[#00A884]">Replying to message</span>
                              <p className="text-slate-600 dark:text-slate-300 truncate">
                                {replyTo.deletedForEveryone
                                  ? 'This message was deleted'
                                  : replyTo.attachment?.decryptedMeta?.sticker
                                    ? 'Sticker'
                                  : replyTo.attachment
                                    ? replyTo.attachment.decryptedMeta?.fileName || 'Attachment'
                                    : <RichEmojiText text={stickerAwareText(replyTo.plaintext) || 'Message'} size="sm" plainLinks />}
                              </p>
                            </div>
                            <button
                              type="button"
                              aria-label="Cancel reply"
                              onPointerDown={(e) => e.preventDefault()}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => setReplyTo(null)}
                              className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 shrink-0"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        )}

                        {editingMsg && (
                          <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-white dark:bg-[#111B21] border border-emerald-300 dark:border-emerald-700 text-xs">
                            <div className="flex items-center gap-2 min-w-0">
                              <Edit3 className="w-3.5 h-3.5 text-[#00A884] shrink-0" />
                              <div className="min-w-0">
                                <span className="font-semibold text-[#00A884]">Editing message</span>
                                {editingMsg.plaintext && (
                                  <p className="text-slate-500 dark:text-slate-400 truncate">
                                    {stickerAwareText(editingMsg.plaintext)}
                                  </p>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label="Cancel edit"
                              onPointerDown={(e) => e.preventDefault()}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                setEditingMsg(null);
                                setComposerText('');
                                setMentionQ(null);
                                setCmdItems([]);
                              }}
                              className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 shrink-0"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        )}

                        {pendingFile && (
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-xs">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <FileText className="w-4 h-4 text-[#00A884] shrink-0" />
                                <div className="min-w-0">
                                  <p className="font-semibold text-slate-900 dark:text-white truncate">
                                    {pendingFile.name}
                                    {pendingExtraFiles.length > 0 && (
                                      <span className="ml-1 font-medium text-[#008069] dark:text-emerald-300">
                                        +{pendingExtraFiles.length} more
                                      </span>
                                    )}
                                  </p>
                                  <p className="text-slate-500 font-mono">
                                    {formatFileSize(
                                      pendingFile.size + pendingExtraFiles.reduce((sum, f) => sum + f.size, 0)
                                    )}{' '}
                                    · Ready for chunked E2EE upload ({effectiveTierLabel})
                                  </p>
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setPendingViewOnce((v) => !v)}
                                  aria-label="Toggle view once"
                                  aria-pressed={pendingViewOnce}
                                  title="View once"
                                  className={`w-7 h-7 rounded-full border text-[11px] font-bold flex items-center justify-center transition-colors ${
                                    pendingViewOnce
                                      ? 'bg-[#00A884] border-[#00A884] text-white'
                                      : 'border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                                  }`}
                                >
                                  1
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPendingFile(null);
                                    setPendingExtraFiles([]);
                                    setPendingViewOnce(false);
                                  }}
                                  aria-label="Remove attachment"
                                  className="p-1 text-slate-400 hover:text-slate-600"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                            {pendingViewOnce && (
                              <p className="px-2 text-[11px] text-amber-700 dark:text-amber-300">
                                View once enabled. Screenshots aren&apos;t blocked by browsers.
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {platformStatus?.messagingEnabled === false ? (
                  <div className="py-2 px-3 rounded-full ios-glass-pill text-xs text-amber-800 dark:text-amber-300 text-center">
                    Messaging is temporarily paused by the administrator.
                  </div>
                ) : isOffline ? (
                  <div className="py-2.5 px-4 rounded-full ios-glass-pill text-xs font-medium text-amber-700 dark:text-amber-300 text-center flex items-center justify-center gap-2">
                    <span>You&apos;re offline. Messages can&apos;t be sent right now.</span>
                  </div>
                ) : (
                  <>
                    {coachOpen && composerText.trim().length > 0 && (
                      <ReplyCoachBar
                        draft={composerText}
                        onApply={(next) => {
                          composerTextRef.current = next;
                          setComposerText(next);
                          if (activeConversationId) setChatDraft(activeConversationId, next);
                        }}
                        onClose={() => setCoachOpen(false)}
                      />
                    )}
                    <form onSubmit={handleSendMessage} className="flex items-end gap-2">
                    {platformStatus?.attachmentsEnabled !== false && (
                      <>
                        <input
                          ref={fileInputRef}
                          type="file"
                          multiple
                          onChange={handleFileSelected}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          aria-label="Attach encrypted file"
                          title={`Send any encrypted file (max ${
                            effectiveMaxFileSizeMb >= 1024
                              ? `${(effectiveMaxFileSizeMb / 1024).toFixed(2)} GB`
                              : `${effectiveMaxFileSizeMb} MB`
                          } · ${effectiveTierLabel})`}
                          className="w-10 h-10 rounded-full ios-glass-btn text-slate-700 dark:text-zinc-200 flex items-center justify-center shrink-0 active:scale-95 transition-transform"
                        >
                          <Plus className="w-5 h-5" />
                        </button>
                      </>
                    )}

                    <div className="flex-1 min-w-0 flex items-end gap-1 rounded-[22px] ios-glass-pill pl-4 pr-1.5 py-1 min-h-[42px]">
                      <textarea
                        ref={composerInputRef}
                        data-buddy-composer="true"
                        rows={1}
                        value={composerText}
                        onChange={(e) => {
                          handleTypingChange(e.target.value);
                          updateMentionQuery(e.target);
                        }}
                        onSelect={(e) => updateMentionQuery(e.currentTarget)}
                        onBlur={() => {
                          setMentionQ(null);
                          setCmdItems([]);
                        }}
                        onFocus={(e) => {
                          // R49: tapping the box while the docked emoji panel is open swaps back to the keyboard
                          if (emojiOpen && emojiDocked) setEmojiOpen(false);
                          updateCommandQuery(e.currentTarget);
                          keepComposerAboveKeyboard();
                        }}
                        onKeyDown={(e) => {
                          if (activeIsMiko && cmdItems.length > 0 && !e.nativeEvent.isComposing) {
                            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                              e.preventDefault();
                              const n = cmdItems.length;
                              setCmdIdx((i) => (e.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n));
                              return;
                            }
                            if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                              const c = cmdItems[Math.min(cmdIdx, cmdItems.length - 1)];
                              // "/add stickers" typed in full + Enter: nothing to complete, normal Enter.
                              const typed = e.currentTarget.value.trim().toLowerCase().replace(/\s+/g, ' ');
                              if (!(e.key === 'Enter' && c.arg && typed === c.command)) {
                                e.preventDefault();
                                pickCommand(c);
                                return;
                              }
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              setCmdItems([]);
                              return;
                            }
                          }
                          if (mentionItems.length > 0 && !e.nativeEvent.isComposing) {
                            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                              e.preventDefault();
                              const n = mentionItems.length;
                              setMentionIdx((i) => (e.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n));
                              return;
                            }
                            if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                              e.preventDefault();
                              pickMention(mentionItems[Math.min(mentionIdx, mentionItems.length - 1)]);
                              return;
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              setMentionQ(null);
                              return;
                            }
                          }
                          if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                            if (emojiOpen) {
                              e.preventDefault();
                              setEmojiOpen(false);
                              return;
                            }
                            if (editingMsg) {
                              e.preventDefault();
                              setEditingMsg(null);
                              setComposerText('');
                              setMentionQ(null);
                              setCmdItems([]);
                              return;
                            }
                            if (replyTo) {
                              e.preventDefault();
                              setReplyTo(null);
                              return;
                            }
                          }
                          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                            const isCoarsePointer =
                              typeof window !== 'undefined' &&
                              window.matchMedia?.('(pointer: coarse)').matches;
                            if (!isCoarsePointer) {
                              e.preventDefault();
                              e.currentTarget.form?.requestSubmit();
                            }
                          }
                        }}
                        placeholder={
                          pendingFile
                            ? 'Add an optional encrypted caption...'
                            : activeConversation.isSelfChat
                              ? 'Write a note or saved message...'
                              : 'Message'
                        }
                        className="flex-1 min-w-0 w-full bg-transparent text-[16px] md:text-sm leading-[22px] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none resize-none py-[5px] min-h-[32px] max-h-[142px] box-border break-words whitespace-pre-wrap p2p-scroll"
                      />
                      {activeIsMiko && !composerText && (
                        // Round 43: Telegram's "/" button in bot chats - opens Miko's command list.
                        <button
                          type="button"
                          onPointerDown={(e) => e.preventDefault()}
                          onClick={() => {
                            const input = composerInputRef.current;
                            handleTypingChange('/');
                            setEmojiOpen(false);
                            if (input) {
                              // Focus synchronously inside the tap gesture so mobile keyboards open reliably
                              try {
                                input.focus({ preventScroll: true });
                              } catch {
                                input.focus();
                              }
                              window.requestAnimationFrame(() => {
                                if (!composerInputRef.current) return;
                                try {
                                  composerInputRef.current.setSelectionRange(1, 1);
                                } catch {
                                  // ignore
                                }
                                updateCommandQuery(composerInputRef.current);
                              });
                            }
                          }}
                          aria-label="Miko commands"
                          title="Commands"
                          className="w-8 h-8 mb-[1px] rounded-full text-slate-500 dark:text-zinc-300 hover:bg-black/[0.06] dark:hover:bg-white/[0.1] flex items-center justify-center shrink-0 text-[17px] font-semibold leading-none"
                        >
                          <span aria-hidden="true" className="-mt-px">/</span>
                        </button>
                      )}
                      {!activeIsMiko && composerText.trim().length > 0 && (
                        <button
                          type="button"
                          onPointerDown={(e) => e.preventDefault()}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => setCoachOpen((v) => !v)}
                          aria-label="Reply coach"
                          title="Polish reply"
                          className={`w-8 h-8 mb-[1px] rounded-full flex items-center justify-center shrink-0 transition-colors ${
                            coachOpen
                              ? 'bg-[#00A884]/15 text-[#00A884]'
                              : 'text-slate-500 dark:text-zinc-300 hover:bg-black/[0.06] dark:hover:bg-white/[0.1]'
                          }`}
                        >
                          <Sparkles className="w-[16px] h-[16px]" />
                        </button>
                      )}
                      <button
                        type="button"
                        onPointerDown={(e) => e.preventDefault()}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={toggleEmojiPanel}
                        aria-label="Toggle emoji picker"
                        className="w-8 h-8 mb-[1px] rounded-full text-slate-500 dark:text-zinc-300 hover:bg-black/[0.06] dark:hover:bg-white/[0.1] flex items-center justify-center shrink-0"
                      >
                        {emojiOpen && emojiDocked ? (
                          <Keyboard className="w-[18px] h-[18px]" />
                        ) : (
                          <Smile className="w-[18px] h-[18px]" />
                        )}
                      </button>
                    </div>

                    <button
                      type="submit"
                      disabled={!composerText.trim() && !pendingFile}
                      onPointerDown={(e) => e.preventDefault()}
                      onMouseDown={(e) => e.preventDefault()}
                      aria-label={editingMsg ? 'Save edited message' : 'Send message'}
                      className="w-10 h-10 rounded-full bg-[#21C063] hover:bg-[#1bb059] disabled:opacity-45 disabled:cursor-not-allowed text-white flex items-center justify-center shrink-0 shadow-sm active:scale-92 transition-all"
                    >
                      {editingMsg ? (
                        <Check className="w-5 h-5" />
                      ) : (
                        <Send className="w-[18px] h-[18px]" />
                      )}
                    </button>
                    </form>
                  </>
                )}
              </div>
              {emojiOpen && emojiDocked && (
                <div
                  data-emoji-dock="true"
                  className="relative z-30 overflow-hidden"
                  style={{ height: Math.max(0, emojiDockH - kbInset) }}
                >
                  <EmojiPicker
                    variant="dock"
                    onSelect={(em) => {
                      // the keyboard stays closed: insert where the caret was (read ref so rapid taps never clobber)
                      const curVal = composerTextRef.current;
                      const len = curVal.length;
                      const pos = Math.min(Math.max(dockCaretRef.current ?? len, 0), len);
                      dockCaretRef.current = pos + em.length;
                      handleTypingChange(curVal.slice(0, pos) + em + curVal.slice(pos));
                    }}
                    onClose={() => setEmojiOpen(false)}
                    stickers={
                      user?.id
                        ? {
                            userId: user.id,
                            refreshKey: stickerRefreshKey,
                            onSendNoto: (cp) => void handleSendNotoSticker(cp),
                            onSendCustom: (blob) => void handleSendCustomSticker(blob),
                            onCreate: () => setStickerMakerOpen(true),
                            onSendPack: (packId, index, fmt, emoji, uid) =>
                              void handleSendPackSticker(packId, index, fmt, emoji, uid),
                          }
                        : undefined
                    }
                  />
                </div>
              )}
              </>
            )}
            </div>
            </div>
          </>
        )}
      </main>

      {/* Safety Number Verification Modal */}
      {safetyModalOpen && activeConversation && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1E2A30] border border-slate-200 dark:border-slate-700 shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Lock className="w-5 h-5 text-[#00A884]" />
                <h3 className="font-display font-bold text-base text-slate-900 dark:text-white">
                  End-to-End Encryption Safety Number
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSafetyModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Compare this cryptographic safety number with @{activeConversation.peer.username} to
              verify your ECDH P-256 + AES-256-GCM conversation keys match without interception.
            </p>
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-center">
              <code className="font-mono text-base font-semibold tracking-wider text-slate-900 dark:text-emerald-300">
                {safetyNumber}
              </code>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => handleCopyText(safetyNumber, 'Safety number copied.')}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy
              </button>
              <button
                type="button"
                onClick={() => setSafetyModalOpen(false)}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#00A884] text-white"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      <ForwardMessageModal
        open={Boolean(forwardSource)}
        message={forwardSource}
        nextHops={forwardSource && user ? nextForwardHops(forwardSource, user.id) : 0}
        conversations={conversations}
        progress={forwardProgress}
        onClose={() => {
          if (!forwardProgress) setForwardSource(null);
        }}
        onSubmit={(ids, note) => void handleForwardSubmit(ids, note)}
      />

      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        description={confirmState.description}
        confirmLabel={confirmState.confirmLabel}
        destructive={confirmState.destructive}
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
      />

      {/* Ref Image 2: Contact Information Popup Menu */}
      {activeConversation && (
        <ContactPopupMenu
          open={contactMenuOpen}
          conversation={activeConversation}
          onClose={() => setContactMenuOpen(false)}
          onSearch={() => setMsgSearchOpen(true)}
          onContactInfo={() => {
            if (activeConversation.isGroup) {
              setGroupInfoOpen(true);
            } else if (activeConversation.isSelfChat) {
              onSelectConversation(null);
              setSidebarTab('you');
              setInProfileEditView(true);
            } else {
              setContactInfoConv(activeConversation);
            }
          }}
          onMediaLinksDocs={() => setMediaModalOpen(true)}
          onChangeTheme={async (nextTheme) => {
            const prefs = await updateConversationPreferences(activeConversation.id, {
              chatTheme: nextTheme,
            });
            if (prefs) showToast('Chat theme updated.', 'success');
          }}
          onChangeDisappearing={async (seconds) => {
            const prefs = await updateConversationPreferences(activeConversation.id, {
              disappearingSeconds: seconds,
            });
            if (prefs) {
              showToast(
                seconds > 0
                  ? `Disappearing messages set to ${formatDisappearingShort(seconds)}.`
                  : 'Disappearing messages turned off.',
                'success'
              );
            }
          }}
          onToggleMute={async () => {
            const nextMuted = !activeConversation.isMuted;
            const prefs = await updateConversationPreferences(activeConversation.id, {
              isMuted: nextMuted,
            });
            if (prefs) {
              showToast(
                nextMuted ? 'Notifications muted for this chat.' : 'Notifications unmuted.',
                'success'
              );
            }
          }}
        />
      )}

      {/* More Options Bottom Sheet (from row swipe / context menu) */}
      <ChatMoreSheet
        open={Boolean(moreSheetConv)}
        initialView={moreSheetInitialView}
        conversation={moreSheetConv}
        availableLists={availableCustomLists}
        onClose={() => {
          setMoreSheetConv(null);
          setMoreSheetInitialView('menu');
        }}
        onToggleMute={async () => {
          if (!moreSheetConv) return;
          const nextMuted = !moreSheetConv.isMuted;
          const prefs = await updateConversationPreferences(moreSheetConv.id, {
            isMuted: nextMuted,
          });
          if (prefs) {
            showToast(nextMuted ? 'Chat muted.' : 'Chat unmuted.', 'success');
          }
        }}
        onContactInfo={() => {
          if (!moreSheetConv) return;
          if (moreSheetConv.isGroup) {
            onSelectConversation(moreSheetConv.id);
            setGroupInfoOpen(true);
          } else if (moreSheetConv.isSelfChat) {
            setSidebarTab('you');
            setInProfileEditView(true);
          } else {
            setContactInfoConv(moreSheetConv);
          }
        }}
        onToggleLock={() => {
          if (!moreSheetConv) return;
          void handleRequestToggleLock(moreSheetConv);
        }}
        onToggleFavorite={async () => {
          if (!moreSheetConv) return;
          const nextFav = !moreSheetConv.isFavorite;
          const prefs = await updateConversationPreferences(moreSheetConv.id, {
            isFavorite: nextFav,
          });
          if (prefs) {
            showToast(
              nextFav ? 'Added to Favorites.' : 'Removed from Favorites.',
              'success'
            );
          }
        }}
        onUpdateLists={async (lists) => {
          if (!moreSheetConv) return;
          const prefs = await updateConversationPreferences(moreSheetConv.id, { lists });
          if (prefs) {
            setMoreSheetConv((cur) => (cur ? { ...cur, lists: prefs.lists } : null));
            showToast('Chat lists updated.', 'success');
          }
        }}
        onClearChat={() => {
          if (!moreSheetConv) return;
          handleClearChatConfirmed(moreSheetConv);
        }}
        onToggleBlock={() => {
          if (!moreSheetConv) return;
          if (moreSheetConv.isBlocked) {
            void apiRequest(`/blocks/${moreSheetConv.peer.id}`, { method: 'DELETE' })
              .then(() => {
                showToast(`Unblocked @${moreSheetConv.peer.username}.`, 'success');
                loadConversations();
              })
              .catch((err) =>
                showToast(
                  err instanceof Error ? err.message : 'Failed to unblock user.',
                  'error'
                )
              );
          } else {
            setConfirmState({
              open: true,
              title: `Block @${moreSheetConv.peer.username}?`,
              description:
                'Blocked users cannot send you messages, initiate new conversations, or view your profile updates.',
              confirmLabel: 'Block User',
              destructive: true,
              onConfirm: async () => {
                setConfirmState((s) => ({ ...s, open: false }));
                try {
                  await apiRequest('/blocks', {
                    method: 'POST',
                    body: JSON.stringify({ targetUserId: moreSheetConv.peer.id }),
                  });
                  if (user?.id) removeBlockedPeerFromBootCache(user.id, moreSheetConv.peer.id);
                  showToast(`Blocked @${moreSheetConv.peer.username}.`, 'success');
                  loadConversations();
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : 'Failed to block user.',
                    'error'
                  );
                }
              },
            });
          }
        }}
        onDeleteChat={() => {
          if (!moreSheetConv) return;
          handleDeleteChatConfirmed(moreSheetConv);
        }}
      />

      {/* Functional Media, Links & Documents Modal */}
      {activeConversation && (
        <MediaLinksDocsModal
          open={mediaModalOpen}
          peerName={
            activeConversation.isSelfChat
              ? 'Saved Messages'
              : activeConversation.peer.displayName
          }
          conversationId={activeConversation.id}
          messages={displayedMessages}
          currentUserId={user?.id || ''}
          myPrivateKeyJwk={viewPrivateKey}
          myPublicKeyJwk={identityKeys?.publicKeyJwk || null}
          historicalPrivateKeys={viewHistoricalKeys}
          peerPublicKeyJwk={
            activeIsGroup
              ? activeGroupKeys?.pub || activeConversation.peer.publicKeyJwk
              : activeConversation.isSelfChat
                ? identityKeys?.publicKeyJwk || activeConversation.peer.publicKeyJwk
                : activeConversation.peer.publicKeyJwk
          }
          onClose={() => setMediaModalOpen(false)}
          onOpenMedia={handleOpenMedia}
        />
      )}
      <MediaViewerHost />

      {/* Chat Lock PIN Modal */}
      <ChatLockModal
        open={lockModalState.open}
        mode={lockModalState.mode}
        title={
          lockModalState.mode === 'setup'
            ? 'Create Chat Lock PIN'
            : lockModalState.purpose === 'open_chat'
              ? 'Unlock Protected Chat'
              : lockModalState.conv?.isLocked
                ? 'Confirm PIN to Unlock Chat'
                : 'Confirm PIN to Lock Chat'
        }
        onSuccess={(pin) => void handleLockModalSuccess(pin)}
        onPinExists={() => {
          setHasChatLockPin(true);
          setLockModalState((s) => ({ ...s, mode: 'verify' }));
        }}
        onCancel={() => setLockModalState((s) => ({ ...s, open: false }))}
      />

      {/* Clear Chat Scope Modal (Clear for everyone vs Clear for me) */}
      {clearScopeTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55"
          role="dialog"
          aria-modal="true"
          onClick={() => !clearingScope && setClearScopeTarget(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#1E2A30] border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="font-display font-bold text-base text-slate-900 dark:text-white">
                Clear chat with{' '}
                {clearScopeTarget.isSelfChat ? 'Saved Messages' : clearScopeTarget.peer.displayName}?
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {clearScopeTarget.isSelfChat
                  ? 'All notes and attachments inside Saved Messages will be cleared from your history.'
                  : 'Choose whether to clear all messages for everyone in this chat or only from your own device view.'}
              </p>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              {!clearScopeTarget.isSelfChat && (
                <button
                  type="button"
                  disabled={clearingScope}
                  onClick={() => void executeClearChat(clearScopeTarget, 'everyone')}
                  className="w-full py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
                >
                  {clearingScope ? 'Clearing...' : 'Clear for everyone'}
                </button>
              )}
              <button
                type="button"
                disabled={clearingScope}
                onClick={() => void executeClearChat(clearScopeTarget, 'self')}
                className="w-full py-2.5 px-4 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-800 dark:text-slate-100 text-xs font-semibold transition-colors"
              >
                {clearScopeTarget.isSelfChat ? 'Clear Saved Messages' : 'Clear for me'}
              </button>
              <button
                type="button"
                disabled={clearingScope}
                onClick={() => setClearScopeTarget(null)}
                className="w-full py-2 px-4 rounded-xl text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-xs font-medium transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <IosNewChatSheet
        open={newChatOpen}
        conversations={conversations}
        userSearchEnabled={platformStatus?.userSearchEnabled !== false}
        inviteUrl={inviteUrl}
        onClose={() => setNewChatOpen(false)}
        onSelectConversation={(id) => onSelectConversation(id)}
        onStartChatWithUser={handleStartChatWithUser}
        onOpenSavedMessages={openSavedMessages}
        onShareInvite={() => void handleShareInvite()}
        onOpenFindUsersPage={() => onNavigate('/search')}
        onNewGroup={() => setCreateGroupOpen(true)}
      />

      <CreateGroupSheet
        open={createGroupOpen}
        contacts={groupContacts}
        onClose={() => setCreateGroupOpen(false)}
        onCreate={handleCreateGroup}
      />
      {activeConversation?.isGroup && user && (
        <GroupInfoSheet
          open={groupInfoOpen}
          group={activeConversation.group || null}
          conversationId={activeConversation.id}
          currentUserId={user.id}
          contacts={groupContacts}
          translateEntireChat={chatTranslateEnabled}
          onToggleTranslateEntireChat={() => void handleToggleChatTranslate()}
          onClose={() => setGroupInfoOpen(false)}
          onAddMembers={async (ids) => {
            const convId = activeConversation.id;
            const r = await addGroupMembers(requireMyKeys(), convId, ids);
            await loadConversations();
            showToast('Added to the group.', 'success');
            void sendGroupWelcome(convId, r);
          }}
          onRemoveMember={async (id) => {
            await removeGroupMember(requireMyKeys(), activeConversation.id, id);
            await loadConversations();
          }}
          onToggleAdmin={async (id, admin) => {
            await setGroupAdmin(activeConversation.id, id, admin);
            await loadConversations();
          }}
          onRename={async (name) => {
            await renameGroup(activeConversation.id, name);
            await loadConversations();
          }}
          onPhoto={async (file) => {
            await uploadGroupPhoto(activeConversation.id, file);
            await loadConversations();
          }}
          onLeave={async () => {
            const convId = activeConversation.id;
            await removeGroupMember(requireMyKeys(), convId, user.id);
            setGroupInfoOpen(false);
            onSelectConversation(null);
            await loadConversations();
            showToast('You left the group.', 'info');
          }}
          onMessageMember={(id) => {
            setGroupInfoOpen(false);
            void handleStartChatWithUser(id);
          }}
          onInvite={async (action, approveJoins) => {
            await manageGroupInvite(activeConversation.id, action, approveJoins);
            await loadConversations();
            if (action === 'reset') showToast(activeConversation.group?.invite ? 'New invite link created. The old one no longer works.' : 'Invite link created.', 'success');
            if (action === 'revoke') showToast('Invite link revoked.', 'info');
          }}
          onApproveRequests={async (ids) => {
            const convId = activeConversation.id;
            const r = await approveJoinRequests(requireMyKeys(), convId, ids);
            await loadConversations();
            showToast(ids.length > 1 ? 'Requests approved.' : 'Request approved.', 'success');
            void sendGroupWelcome(convId, r);
          }}
          onDeclineRequest={async (id) => {
            await declineJoinRequest(activeConversation.id, id);
            await loadConversations();
          }}
          onNotice={(text) => showToast(text, 'info')}
          onSaveWelcome={async (text) => {
            await setGroupWelcome(activeConversation.id, text);
            await loadConversations();
            showToast(text.trim() ? 'Welcome message saved.' : 'Welcome message turned off.', 'success');
          }}
        />
      )}

      <IosSettingsSheet
        open={settingsSheetOpen}
        user={user}
        theme={theme}
        notifSoundEnabled={notifSoundEnabled}
        notifSupported={isNotificationSupported()}
        notifPermission={notifPermission}
        pwaInstallEnabled={platformStatus?.pwaInstallEnabled !== false}
        buddyFeatureEnabled={buddyFeatureEnabled}
        buddyPrefs={buddyPrefs}
        onClose={() => setSettingsSheetOpen(false)}
        onNavigate={(path) => onNavigate(path)}
        onOpenProfileEdit={() => {
          setSidebarTab('you');
          setInProfileEditView(true);
        }}
        onOpenSavedMessages={openSavedMessages}
        onOpenSaleCalculator={() => setSaleCalculatorOpen(true)}
        onToggleTheme={toggleTheme}
        onToggleNotifSound={handleToggleNotificationSound}
        onEnableBrowserNotifs={() => void handleEnableBrowserNotifications()}
        onSetBuddyEnabled={(val) => setBuddyEnabled(val)}
        onSetBuddyHidden={(val) => setBuddyHidden(val)}
        onCycleBuddyActivity={() => {
          const order: BuddyAnimationFrequency[] = ['low', 'normal', 'lively'];
          const idx = order.indexOf(buddyPrefs.animationFrequency);
          setBuddyAnimationFrequency(order[(idx + 1) % order.length]);
        }}
        onLogout={async () => {
          await logoutAccount();
          onNavigate('/login', { replace: true, resetStack: true });
        }}
      />

      {memberCard && (
        <div
          className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center bg-black/40"
          role="dialog"
          aria-modal="true"
          aria-label={`${memberCard.displayName} profile`}
          data-member-card="true"
          onClick={() => setMemberCard(null)}
        >
          <div
            className="w-full sm:w-[340px] rounded-t-[22px] sm:rounded-[22px] bg-white dark:bg-[#1C1C1E] px-6 pt-6 pb-[max(20px,env(safe-area-inset-bottom))] flex flex-col items-center text-center shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <Avatar src={memberCard.avatarUrl} name={memberCard.displayName} size="xl" />
            <p className="mt-3 text-[18px] font-semibold text-slate-900 dark:text-white truncate max-w-full">
              {memberCard.displayName}
            </p>
            <p className="text-[13px] text-slate-500 dark:text-zinc-400 truncate max-w-full">@{memberCard.username}</p>
            {(memberCard.isOwner || memberCard.isAdmin) && (
              <span className="mt-1.5 px-2 py-0.5 rounded-full bg-[#00A884]/10 text-[#00A884] text-[11px] font-semibold">
                {memberCard.isOwner ? 'Group owner' : 'Group admin'}
              </span>
            )}
            <div className="mt-5 w-full flex gap-2">
              <button
                type="button"
                className="flex-1 h-11 rounded-full bg-[#00A884] text-white text-[14px] font-semibold active:scale-[0.98]"
                onClick={() => {
                  const id = memberCard.id;
                  setMemberCard(null);
                  void handleStartChatWithUser(id);
                }}
              >
                Message
              </button>
              <button
                type="button"
                className="flex-1 h-11 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-slate-800 dark:text-zinc-100 text-[14px] font-semibold active:scale-[0.98]"
                onClick={() => setMemberCard(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <IosContactInfoSheet
        open={Boolean(contactInfoConv)}
        conversation={
          contactInfoConv
            ? conversations.find((c) => c.id === contactInfoConv.id) || contactInfoConv
            : null
        }
        voiceCallsEnabled={platformStatus?.voiceCallsEnabled !== false}
        userBlockingEnabled={platformStatus?.userBlockingEnabled !== false}
        userReportsEnabled={platformStatus?.userReportsEnabled !== false}
        onClose={() => setContactInfoConv(null)}
        onAudioCall={() => {
          const target = contactInfoConv;
          if (!target) return;
          void startVoiceCall(target.id, target.peer);
        }}
        onSearchInChat={() => {
          const target = contactInfoConv;
          if (!target) return;
          if (activeConversationId !== target.id) {
            onSelectConversation(target.id);
          }
          setMsgSearchOpen(true);
        }}
        onOpenMediaLinksDocs={() => {
          const target = contactInfoConv;
          if (!target) return;
          if (activeConversationId !== target.id) {
            onSelectConversation(target.id);
          }
          setMediaModalOpen(true);
        }}
        translateEntireChat={chatTranslateEnabled}
        onToggleTranslateEntireChat={() => void handleToggleChatTranslate()}
        onToggleMute={() => {
          const target = contactInfoConv
            ? conversations.find((c) => c.id === contactInfoConv.id) || contactInfoConv
            : null;
          if (!target) return;
          const nextMuted = !target.isMuted;
          void updateConversationPreferences(target.id, { isMuted: nextMuted }).then((prefs) => {
            if (prefs) {
              showToast(nextMuted ? 'Chat muted.' : 'Chat unmuted.', 'success');
            }
          });
        }}
        onToggleFavorite={() => {
          const target = contactInfoConv
            ? conversations.find((c) => c.id === contactInfoConv.id) || contactInfoConv
            : null;
          if (!target) return;
          const nextFav = !target.isFavorite;
          void updateConversationPreferences(target.id, { isFavorite: nextFav }).then((prefs) => {
            if (prefs) {
              showToast(
                nextFav ? 'Added to Favorites.' : 'Removed from Favorites.',
                'success'
              );
            }
          });
        }}
        onToggleLock={() => {
          const target = contactInfoConv
            ? conversations.find((c) => c.id === contactInfoConv.id) || contactInfoConv
            : null;
          if (!target) return;
          void handleRequestToggleLock(target);
        }}
        onOpenChatMenuOption={() => {
          const target = contactInfoConv;
          if (!target) return;
          if (activeConversationId !== target.id) {
            onSelectConversation(target.id);
          }
          setContactMenuOpen(true);
        }}
        onVerifySafetyNumber={() => {
          const target = contactInfoConv;
          if (!target) return;
          if (activeConversationId !== target.id) {
            onSelectConversation(target.id);
          }
          void handleOpenSafetyModal();
        }}
        onToggleBlock={() => {
          const target = contactInfoConv
            ? conversations.find((c) => c.id === contactInfoConv.id) || contactInfoConv
            : null;
          if (!target) return;
          if (target.isBlocked) {
            void apiRequest(`/blocks/${target.peer.id}`, { method: 'DELETE' })
              .then(() => {
                showToast(`Unblocked @${target.peer.username}.`, 'success');
                loadConversations();
              })
              .catch((err) =>
                showToast(
                  err instanceof Error ? err.message : 'Failed to unblock user.',
                  'error'
                )
              );
          } else {
            setConfirmState({
              open: true,
              title: `Block @${target.peer.username}?`,
              description:
                'Blocked users cannot send you messages, initiate new conversations, or view your profile updates.',
              confirmLabel: 'Block User',
              destructive: true,
              onConfirm: async () => {
                setConfirmState((s) => ({ ...s, open: false }));
                try {
                  await apiRequest('/blocks', {
                    method: 'POST',
                    body: JSON.stringify({ targetUserId: target.peer.id }),
                  });
                  removeBlockedPeerFromBootCache(user?.id, target.peer.id);
                  showToast(`Blocked @${target.peer.username}.`, 'info');
                  loadConversations();
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : 'Failed to block user.',
                    'error'
                  );
                }
              },
            });
          }
        }}
        onReportUser={() => {
          const target = contactInfoConv;
          if (!target) return;
          onNavigate(`/report/${target.peer.id}?conv=${target.id}`);
        }}
        onClearChat={() => {
          const target = contactInfoConv;
          if (!target) return;
          handleClearChatConfirmed(target);
        }}
        onDeleteChat={() => {
          const target = contactInfoConv;
          if (!target) return;
          handleDeleteChatConfirmed(target);
        }}
        onToast={showToast}
      />

      <IosChatContextMenu
        conversation={contextMenuConv}
        onClose={() => setContextMenuConv(null)}
        onToggleUnread={() => {
          if (contextMenuConv) void handleToggleUnreadForConv(contextMenuConv);
        }}
        onTogglePin={() => {
          if (contextMenuConv) void handleTogglePinForConv(contextMenuConv.id);
        }}
        onToggleArchive={async () => {
          if (!contextMenuConv) return;
          const nextArchived = !contextMenuConv.isArchived;
          const prefs = await updateConversationPreferences(contextMenuConv.id, {
            isArchived: nextArchived,
          });
          if (prefs) {
            showToast(nextArchived ? 'Chat archived.' : 'Chat unarchived.', 'success');
          }
        }}
        onToggleMute={async () => {
          if (!contextMenuConv) return;
          const nextMuted = !contextMenuConv.isMuted;
          const prefs = await updateConversationPreferences(contextMenuConv.id, {
            isMuted: nextMuted,
          });
          if (prefs) {
            showToast(nextMuted ? 'Chat muted.' : 'Chat unmuted.', 'success');
          }
        }}
        onToggleLock={() => {
          if (contextMenuConv) void handleRequestToggleLock(contextMenuConv);
        }}
        onToggleFavorite={async () => {
          if (!contextMenuConv) return;
          const nextFav = !contextMenuConv.isFavorite;
          const prefs = await updateConversationPreferences(contextMenuConv.id, {
            isFavorite: nextFav,
          });
          if (prefs) {
            showToast(nextFav ? 'Added to Favorites.' : 'Removed from Favorites.', 'success');
          }
        }}
        onOpenAddToList={() => {
          if (!contextMenuConv) return;
          setMoreSheetInitialView('lists');
          setMoreSheetConv(contextMenuConv);
        }}
        onClearChat={() => {
          if (contextMenuConv) handleClearChatConfirmed(contextMenuConv);
        }}
        onDeleteChat={() => {
          if (contextMenuConv) handleDeleteChatConfirmed(contextMenuConv);
        }}
      />

      {booksOpen && user?.id && (
        <React.Suspense fallback={null}>
          <P2PBooks userId={user.id} onClose={() => setBooksOpen(false)} />
        </React.Suspense>
      )}

      {saleCalculatorOpen && (
        <SaleCalculator onClose={() => setSaleCalculatorOpen(false)} />
      )}

      <MikoVoiceCallModal
        confirmOpen={mikoCallConfirmOpen}
        callStatus={mikoCallStatus}
        onCloseConfirm={() => setMikoCallConfirmOpen(false)}
        onToast={showToast}
      />

      {mediaPreviewQueue && (
        <React.Suspense fallback={null}>
          <MediaEditorModal
            files={mediaPreviewQueue.images}
            initialCaption={composerText}
            maxFiles={Math.max(1, 10 - mediaPreviewQueue.nonImages.length)}
            onAddFiles={handleValidateAddedEditorImages}
            onSend={handleSendFromMediaEditor}
            onClose={() => setMediaPreviewQueue(null)}
            onNotify={(msg, type) => showToast(msg, type || 'info')}
          />
        </React.Suspense>
      )}

      {!activeCall && buddyFeatureEnabled && buddyPrefs.enabled && !buddyPrefs.hidden && (
        <P2PBuddyChitanda
          adminEnabled={buddyFeatureEnabled}
          suspended={Boolean(
            newChatOpen ||
              settingsSheetOpen ||
              contactInfoConv ||
              moreSheetConv ||
              contextMenuConv ||
              mediaModalOpen ||
              safetyModalOpen ||
              clearScopeTarget ||
              lockModalState.open ||
              booksOpen ||
              mediaPreviewQueue
          )}
        />
      )}

      {!activeCall && buddyFeatureEnabled && buddyPrefs.enabled && buddyPrefs.hidden && !activeConversationId && (
        <button
          type="button"
          onClick={() => setBuddyHidden(false)}
          title="Show P2P Buddy"
          aria-label="Show P2P Buddy"
          className="fixed bottom-[max(4.85rem,calc(env(safe-area-inset-bottom)+4.3rem))] md:bottom-4 left-3 z-[41] flex items-center gap-1.5 px-2.5 py-1.5 rounded-full ios-glass-pill text-xs font-medium text-slate-700 dark:text-zinc-200 transition-shadow"
        >
          <img
            src="/buddy/avatar.jpg"
            alt="P2P Buddy"
            className="w-5 h-5 rounded-full object-cover"
          />
          <span>Show Buddy</span>
        </button>
      )}
      {exportModalOpen && activeConversation && (
        <div
          className="fixed inset-0 z-[120] bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => {
            if (!exportingChat) setExportModalOpen(false);
          }}
        >
          <div
            className="w-full max-w-sm rounded-3xl ios-glass-sheet bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] p-5 space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Export chat
              </h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Save a local copy of this conversation on your device. Nothing is uploaded.
              </p>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-600 dark:text-zinc-300">Format</p>
              <div className="grid grid-cols-2 gap-2">
                {(['text', 'json'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    disabled={exportingChat}
                    onClick={() => setExportFormat(fmt)}
                    className={`px-3 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                      exportFormat === fmt
                        ? 'bg-[#21C063]/15 border-[#21C063]/40 text-[#188F49] dark:text-[#25D366]'
                        : 'bg-black/[0.03] dark:bg-white/[0.04] border-transparent text-slate-600 dark:text-zinc-300'
                    }`}
                  >
                    {fmt === 'text' ? 'Text (.txt)' : 'JSON (.json)'}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-zinc-200 cursor-pointer select-none">
              <input
                type="checkbox"
                disabled={exportingChat}
                checked={exportIncludeMedia}
                onChange={(e) => setExportIncludeMedia(e.target.checked)}
                className="w-4 h-4 accent-[#21C063] rounded"
              />
              <span>Include media files (ZIP)</span>
            </label>

            {exportingChat && exportProgress && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400 font-mono">
                  <span>
                    {exportProgress.phase === 'media'
                      ? 'Packing media...'
                      : exportProgress.phase === 'saving'
                        ? 'Saving file...'
                        : 'Preparing messages...'}
                  </span>
                  <span>
                    {exportProgress.done} / {exportProgress.total}
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-black/[0.08] dark:bg-white/[0.1] overflow-hidden">
                  <div
                    className="h-full bg-[#21C063] transition-all duration-150"
                    style={{
                      width: `${Math.min(100, Math.round((exportProgress.done / Math.max(1, exportProgress.total)) * 100))}%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  if (exportingChat) {
                    exportAbortRef.current?.abort();
                  } else {
                    setExportModalOpen(false);
                  }
                }}
                className="px-4 py-2 rounded-full text-xs font-semibold text-slate-600 dark:text-zinc-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={exportingChat}
                onClick={() => void handleStartExportChat()}
                className="px-4 py-2 rounded-full text-xs font-semibold bg-[#21C063] hover:bg-[#1bb059] text-white disabled:opacity-60 inline-flex items-center gap-1.5"
              >
                {exportingChat && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {exportingChat ? 'Exporting...' : 'Export'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ThreadRecapSheet
        open={recapOpen}
        messages={recapMessages}
        onJumpToMessage={(id) => handleJumpToMessage(id)}
        onClose={() => setRecapOpen(false)}
      />
    </div>
  );
}
