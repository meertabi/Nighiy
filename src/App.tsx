/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, lazy, startTransition, useCallback, useEffect, useRef, useState } from 'react';
import { ThemeProvider } from './context/ThemeContext.tsx';
import { ToastProvider, useToast } from './context/ToastContext.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { CallProvider, useCalls } from './context/CallContext.tsx';
import { LayoutInsetsProvider } from './context/LayoutInsetsContext.tsx';
import { CallOverlay } from './components/CallOverlay.tsx';
import { useEdgeSwipeBack } from './hooks/useEdgeSwipeBack.ts';
import {
  dispatchIncomingCallIntent,
  parseCallIntentFromUrl,
  resolveInitialCallIntent,
  stripCallParamsFromUrl,
} from './lib/callIntent.ts';
import {
  getNavigationState,
  goBack as navGoBack,
  initNavigation,
  navigateTo,
  normalizeAppPath,
  popToOrNavigate,
  resetNavigation,
  setRootBackWarningHandler,
  subscribeNavigation,
  type NavigationSnapshot,
} from './lib/navigation.ts';
import { initNativeAndroidBridge } from './lib/nativeAndroid.ts';
import { isNativeBridgeOutdated } from './lib/nativeBridge.ts';

const ChatWorkspace = lazy(() =>
  import('./components/ChatWorkspace.tsx').then((m) => ({ default: m.ChatWorkspace }))
);
const LandingPage = lazy(() =>
  import('./pages/LandingPage.tsx').then((m) => ({ default: m.LandingPage }))
);
const RegisterPage = lazy(() =>
  import('./pages/RegisterPage.tsx').then((m) => ({ default: m.RegisterPage }))
);
const LoginPage = lazy(() =>
  import('./pages/LoginPage.tsx').then((m) => ({ default: m.LoginPage }))
);
const SearchUsersPage = lazy(() =>
  import('./pages/SearchUsersPage.tsx').then((m) => ({ default: m.SearchUsersPage }))
);
const UserProfilePage = lazy(() =>
  import('./pages/UserProfilePage.tsx').then((m) => ({ default: m.UserProfilePage }))
);
const EditProfilePage = lazy(() =>
  import('./pages/EditProfilePage.tsx').then((m) => ({ default: m.EditProfilePage }))
);
const PrivacySettingsPage = lazy(() =>
  import('./pages/PrivacySettingsPage.tsx').then((m) => ({ default: m.PrivacySettingsPage }))
);
const AccountSettingsPage = lazy(() =>
  import('./pages/AccountSettingsPage.tsx').then((m) => ({ default: m.AccountSettingsPage }))
);
const AboutPage = lazy(() =>
  import('./pages/AboutPage.tsx').then((m) => ({ default: m.AboutPage }))
);
const SaleCalculatorPage = lazy(() =>
  import('./pages/SaleCalculatorPage.tsx').then((m) => ({ default: m.SaleCalculatorPage }))
);
const BooksPage = lazy(() =>
  import('./pages/BooksPage.tsx').then((m) => ({ default: m.BooksPage }))
);
const InvitePage = lazy(() =>
  import('./pages/InvitePage.tsx').then((m) => ({ default: m.InvitePage }))
);
const JoinGroupPage = lazy(() =>
  import('./pages/JoinGroupPage.tsx').then((m) => ({ default: m.JoinGroupPage }))
);
const ReportUserPage = lazy(() =>
  import('./pages/ReportUserPage.tsx').then((m) => ({ default: m.ReportUserPage }))
);
const AdminDashboardPage = lazy(() =>
  import('./pages/AdminDashboardPage.tsx').then((m) => ({ default: m.AdminDashboardPage }))
);

export interface AppNavigateOptions {
  replace?: boolean;
  resetStack?: boolean;
  popToExisting?: boolean;
}

function hasLoggedInSessionHint(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return (
      localStorage.getItem('p2p_logged_in_hint') === '1' &&
      localStorage.getItem('p2p_explicit_logout') !== '1'
    );
  } catch {
    return false;
  }
}

if (typeof window !== 'undefined') {
  const bootingIntoCall = Boolean(resolveInitialCallIntent()?.callId);
  if (!bootingIntoCall) {
    if (hasLoggedInSessionHint()) {
      void import('./components/ChatWorkspace.tsx');
    } else {
      void import('./pages/LandingPage.tsx');
      // Warm up the small public pages in the background so the first tap on
      // Sign In / Create Account / About / Calculator never shows a blank screen.
      const warmPublicPages = () => {
        void import('./pages/LoginPage.tsx');
        void import('./pages/RegisterPage.tsx');
        void import('./pages/AboutPage.tsx');
        void import('./pages/SaleCalculatorPage.tsx');
      };
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
        .requestIdleCallback;
      window.setTimeout(() => {
        if (ric) ric(warmPublicPages, { timeout: 2500 });
        else warmPublicPages();
      }, 1200);
    }
  }
}

function AppRouter() {
  const { user, initializing, platformStatus } = useAuth();
  const { activeCall, callMinimized } = useCalls();
  const { showToast } = useToast();
  const [navSnap, setNavSnap] = useState<NavigationSnapshot>(() => initNavigation());

  const isFullScreenCallActive = Boolean(activeCall && !callMinimized);
  const [allowWorkspaceMount, setAllowWorkspaceMount] = useState<boolean>(
    () => !Boolean(resolveInitialCallIntent()?.callId)
  );

  useEffect(() => {
    if (!isFullScreenCallActive) {
      setAllowWorkspaceMount(true);
      return;
    }
    if (activeCall?.state === 'active') {
      void import('./components/ChatWorkspace.tsx');
    }
  }, [activeCall?.state, isFullScreenCallActive]);

  useEdgeSwipeBack(!isFullScreenCallActive, () => navGoBack('/chats'));

  useEffect(() => {
    setRootBackWarningHandler(() => {
      showToast('Tap back again to exit', 'info');
    });
    return () => {
      setRootBackWarningHandler(null);
    };
  }, [showToast]);

  useEffect(() => {
    setNavSnap(getNavigationState());
    return subscribeNavigation((snap) => {
      // Transition: if the next page's code is still downloading, React keeps the
      // current page on screen instead of flashing the blank Suspense fallback.
      startTransition(() => {
        setNavSnap(snap);
      });
    });
  }, []);

  // On Sign In / Create Account, quietly preload the chat workspace so the jump
  // into the app after login/registration is instant.
  useEffect(() => {
    const p = navSnap.currentPath.split('?')[0];
    if (p !== '/login' && p !== '/register') return;
    const t = window.setTimeout(() => {
      void import('./components/ChatWorkspace.tsx');
    }, 1500);
    return () => window.clearTimeout(t);
  }, [navSnap.currentPath]);

  const navigate = useCallback((nextPath: string, opts?: AppNavigateOptions) => {
    if (opts?.resetStack) {
      resetNavigation(nextPath);
      return;
    }
    if (opts?.popToExisting) {
      popToOrNavigate(nextPath);
      return;
    }
    navigateTo(nextPath, { replace: opts?.replace });
  }, []);

  const handleBack = useCallback((fallbackPath = '/chats') => {
    navGoBack(fallbackPath);
  }, []);

  const handlePopToRoot = useCallback(
    (root?: string) => {
      const target = root || (user ? '/chats' : '/');
      popToOrNavigate(target);
    },
    [user]
  );

  const route = navSnap.currentPath;
  const [pathname, searchStr] = route.split('?');
  const searchParams = new URLSearchParams(searchStr || '');
  const nextRedirect = searchParams.get('next') || '/chats';

  const isBlockedAdminRoute = pathname === '/admin' || pathname.startsWith('/admin/');
  const isAdminRoute = pathname === '/khuljasimsim' || pathname === '/khuljasimsim/';
  const isRootRoute = pathname === '/' || pathname === '';

  const getRouteGroup = (p: string, hasUser: boolean): string => {
    if (p === '/about') return 'about';
    if (p === '/calculator') return 'calculator';
    if (p === '/books' || p.startsWith('/books/')) return 'books';
    if (p.startsWith('/invite/')) return 'invite';
    if (p.startsWith('/join/')) return 'join';
    if (p === '/khuljasimsim' || p === '/khuljasimsim/') return 'admin';
    if (p === '/admin' || p.startsWith('/admin/')) return 'not-found';
    if (p === '/search') return hasUser ? 'search' : 'login';
    if (p === '/profile') return hasUser ? 'profile' : 'login';
    if (p === '/profile/edit') return hasUser ? 'profile-edit' : 'login';
    if (p.startsWith('/user/')) return hasUser ? `user:${p}` : 'login';
    if (p === '/settings/privacy') return hasUser ? 'settings-privacy' : 'login';
    if (p === '/settings/account') return hasUser ? 'settings-account' : 'login';
    if (p.startsWith('/report/')) return hasUser ? 'report' : 'login';
    if (p === '/login') return hasUser ? 'chats' : 'login';
    if (p === '/register') return hasUser ? 'chats' : 'register';
    if (p === '/' || p === '') return hasUser ? 'chats' : 'landing';
    if (p === '/chats' || p.startsWith('/chats/')) return hasUser ? 'chats' : 'login';
    return hasUser ? 'chats' : 'landing';
  };

  const routeGroup = getRouteGroup(pathname, Boolean(user));
  const prevRouteRef = useRef<{ group: string; idx: number } | null>(null);
  const routeAnimTimerRef = useRef<number | null>(null);
  const [routeAnim, setRouteAnim] = useState<'push' | 'pop' | null>(null);

  useEffect(() => {
    const prev = prevRouteRef.current;
    prevRouteRef.current = { group: routeGroup, idx: navSnap.idx };
    if (!prev || prev.group === routeGroup) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;
    const dir: 'push' | 'pop' = navSnap.idx < prev.idx ? 'pop' : 'push';
    setRouteAnim(dir);
    if (routeAnimTimerRef.current !== null) {
      window.clearTimeout(routeAnimTimerRef.current);
    }
    routeAnimTimerRef.current = window.setTimeout(() => {
      routeAnimTimerRef.current = null;
      setRouteAnim(null);
    }, 380);
  }, [routeGroup, navSnap.idx]);

  useEffect(() => {
    return () => {
      if (routeAnimTimerRef.current !== null) {
        window.clearTimeout(routeAnimTimerRef.current);
      }
    };
  }, []);

  const isAddAccountFlow =
    (pathname === '/login' || pathname === '/register') &&
    /[?&]addAccount=1\b/.test(route);

  useEffect(() => {
    if (
      !initializing &&
      user &&
      !activeCall &&
      !isAddAccountFlow &&
      (isRootRoute || pathname === '/login' || pathname === '/register')
    ) {
      resetNavigation('/chats');
    }
  }, [activeCall, initializing, isAddAccountFlow, user, isRootRoute, pathname]);

  const handleSelectConversation = useCallback((convId: string | null) => {
    if (convId) {
      const current = getNavigationState().currentPath;
      const alreadyInConversation = current.startsWith('/chats/') && current.length > '/chats/'.length;
      navigateTo(`/chats/${convId}`, { replace: alreadyInConversation });
    } else {
      navGoBack('/chats');
    }
  }, []);

  const renderPage = () => {
    if (isBlockedAdminRoute) {
      return (
        <div className="min-h-[100dvh] flex flex-col items-center justify-center bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-800 dark:text-slate-100 p-6 text-center space-y-3">
          <p className="text-4xl font-display font-bold font-mono">404</p>
          <p className="text-sm text-slate-500 dark:text-slate-400">Page not found.</p>
          <button
            type="button"
            onClick={() => navigate('/', { replace: true })}
            className="px-4 py-2 rounded-xl bg-[#00A884] text-white text-xs font-semibold"
          >
            Back to Home
          </button>
        </div>
      );
    }
    if (pathname === '/about') {
      return <AboutPage onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
    }
    if (pathname === '/calculator') {
      return <SaleCalculatorPage onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
    }
    // P2P Books on its own (home-screen icon). Before the sign-in checks on purpose: it must open
    // instantly and offline, even when the server cannot be reached.
    if (pathname === '/books' || pathname.startsWith('/books/')) {
      const pathBookId = pathname.startsWith('/books/')
        ? decodeURIComponent(pathname.slice('/books/'.length).split('/')[0] || '').trim() || null
        : null;
      return (
        <BooksPage
          onNavigate={navigate}
          addToHome={searchParams.get('add') === '1'}
          openStoreBookId={pathBookId || searchParams.get('store')}
        />
      );
    }
    if (pathname.startsWith('/invite/')) {
      const token = pathname.slice('/invite/'.length).split('/')[0];
      return <InvitePage token={token} onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
    }

    // Round 41: group invite links.
    if (pathname.startsWith('/join/')) {
      const token = pathname.slice('/join/'.length).split('/')[0];
      return <JoinGroupPage token={token} onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
    }
    if (isAdminRoute) {
      return <AdminDashboardPage onNavigate={navigate} />;
    }

    if (isRootRoute) {
      if (!allowWorkspaceMount) {
        return <div className="min-h-[100dvh] bg-[#0B141A]" />;
      }
      if (initializing && !user && hasLoggedInSessionHint()) {
        return <div className="min-h-[100dvh] bg-white dark:bg-black" />;
      }
      if (user) {
        return (
          <ChatWorkspace
            activeConversationId={null}
            onSelectConversation={handleSelectConversation}
            onNavigate={navigate}
          />
        );
      }
      return <LandingPage onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
    }

    if (initializing && !user) {
      return (
        <div
          className={`min-h-[100dvh] ${
            !allowWorkspaceMount || isFullScreenCallActive
              ? 'bg-[#0B141A]'
              : 'bg-white dark:bg-black'
          }`}
        />
      );
    }

    if (pathname === '/register') {
      if (user && !isAddAccountFlow) {
        if (!allowWorkspaceMount) {
          return <div className="min-h-[100dvh] bg-[#0B141A]" />;
        }
        return (
          <ChatWorkspace
            activeConversationId={null}
            onSelectConversation={handleSelectConversation}
            onNavigate={navigate}
          />
        );
      }
      return <RegisterPage onNavigate={navigate} redirectAfter={nextRedirect} />;
    }
    if (pathname === '/login') {
      if (user && !isAddAccountFlow) {
        if (!allowWorkspaceMount) {
          return <div className="min-h-[100dvh] bg-[#0B141A]" />;
        }
        return (
          <ChatWorkspace
            activeConversationId={null}
            onSelectConversation={handleSelectConversation}
            onNavigate={navigate}
          />
        );
      }
      return <LoginPage onNavigate={navigate} redirectAfter={nextRedirect} />;
    }

    // Protected routes require authenticated user
    if (!user) {
      return (
        <LoginPage
          onNavigate={navigate}
          redirectAfter={pathname === '/login' ? '/chats' : route}
        />
      );
    }

    if (pathname === '/chats' || pathname.startsWith('/chats/')) {
      if (!allowWorkspaceMount) {
        return <div className="min-h-[100dvh] bg-[#0B141A]" />;
      }
      const convId =
        pathname.startsWith('/chats/') && pathname.slice('/chats/'.length).trim().length > 0
          ? pathname.slice('/chats/'.length).split('/')[0]
          : null;

      return (
        <ChatWorkspace
          activeConversationId={convId}
          onSelectConversation={handleSelectConversation}
          onNavigate={navigate}
        />
      );
    }

    if (pathname === '/search') {
      return (
        <SearchUsersPage
          onNavigate={navigate}
          onBack={() => handleBack('/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (pathname === '/profile') {
      return (
        <UserProfilePage
          usernameParam={null}
          onNavigate={navigate}
          onBack={() => handleBack('/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }
    if (pathname.startsWith('/user/')) {
      const uname = decodeURIComponent(pathname.slice('/user/'.length).split('/')[0]);
      return (
        <UserProfilePage
          usernameParam={uname}
          onNavigate={navigate}
          onBack={() => handleBack('/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (pathname === '/profile/edit') {
      return (
        <EditProfilePage
          onNavigate={navigate}
          onBack={() => handleBack('/profile')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (pathname === '/settings/privacy') {
      return (
        <PrivacySettingsPage
          onNavigate={navigate}
          onBack={() => handleBack('/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (pathname === '/settings/account') {
      return (
        <AccountSettingsPage
          onNavigate={navigate}
          onBack={() => handleBack('/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (pathname.startsWith('/report/')) {
      const reportedId = pathname.slice('/report/'.length).split('/')[0];
      const convId = searchParams.get('conv');
      return (
        <ReportUserPage
          reportedUserId={reportedId}
          conversationId={convId}
          onNavigate={navigate}
          onBack={() => handleBack(convId ? `/chats/${convId}` : '/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (user) {
      if (!allowWorkspaceMount) {
        return <div className="min-h-[100dvh] bg-[#0B141A]" />;
      }
      return (
        <ChatWorkspace
          activeConversationId={null}
          onSelectConversation={handleSelectConversation}
          onNavigate={navigate}
        />
      );
    }

    return <LandingPage onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
  };

  const showBanner =
    !isAdminRoute &&
    (platformStatus?.maintenanceMode || Boolean(platformStatus?.maintenanceBanner?.trim()));

  return (
    <>
      {showBanner && (
        <div
          className={`w-full px-4 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] text-center text-xs font-medium border-b ${
            platformStatus?.maintenanceMode
              ? 'bg-amber-600 text-white border-amber-700'
              : 'bg-emerald-700 text-white border-emerald-800'
          }`}
        >
          {platformStatus?.maintenanceMode
            ? `Maintenance Mode: ${platformStatus.maintenanceBanner || 'Platform actions are temporarily paused by the administrator.'}`
            : platformStatus?.maintenanceBanner}
        </div>
      )}
      <Suspense
        fallback={
          <div
            className={`min-h-[100dvh] ${
              !allowWorkspaceMount || isFullScreenCallActive
                ? 'bg-[#0B141A]'
                : 'bg-white dark:bg-black'
            }`}
          />
        }
      >
        <div
          key={routeGroup}
          className={
            routeAnim === 'push'
              ? 'tg-route-push min-h-[100dvh]'
              : routeAnim === 'pop'
                ? 'tg-route-pop min-h-[100dvh]'
                : 'min-h-[100dvh]'
          }
          onAnimationEnd={(e) => {
            if (e.target === e.currentTarget && routeAnim) {
              if (routeAnimTimerRef.current !== null) {
                window.clearTimeout(routeAnimTimerRef.current);
                routeAnimTimerRef.current = null;
              }
              setRouteAnim(null);
            }
          }}
        >
          {renderPage()}
        </div>
      </Suspense>
    </>
  );
}

/** Saves P2P Books changes made offline / while the site was down, once it can be reached. */
function BooksAutoSync() {
  const { user } = useAuth();
  const uid = user?.id || null;
  useEffect(() => {
    if (!uid) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    const t = window.setTimeout(() => {
      void import('./lib/books/bookAutoSync.ts')
        .then((m) => {
          if (!cancelled) stop = m.startBooksAutoSync(uid);
        })
        .catch(() => undefined);
    }, 3000);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
      stop?.();
    };
  }, [uid]);
  return null;
}

/** Warms the on-device caches (built-in sticker packs) so the sticker panel works with no network. */
function OfflineWarmup() {
  const { user } = useAuth();
  const uid = user?.id || null;
  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      void import('./lib/offlinePrefetch.ts')
        .then(async (m) => {
          if (cancelled) return;
          const { getOfflineCachePrefs } = await import('./lib/offlineStore.ts');
          const prefs = await getOfflineCachePrefs(uid);
          if (cancelled) return;
          const { prefetchLikelyScreens } = await import('./lib/routePrefetch.ts');
          prefetchLikelyScreens();
          if (prefs.prefetchStickers) await m.prefetchStickerPacks();
        })
        .catch(() => undefined);
    }, 2500);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [uid]);
  return null;
}

function CallOverlayMount() {
  const { activeCall } = useCalls();
  if (!activeCall) return null;
  return <CallOverlay />;
}

export default function App() {
  useEffect(() => {
    // Firestore is only used for call signaling, but this health check used to pull its ~700 kB
    // chunk into the first seconds of every launch and compete with the chat list. It now waits
    // until the app has been idle for a while.
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      void import('./lib/firebase.ts')
        .then(({ testFirestoreConnection }) => testFirestoreConnection())
        .catch(() => {
          // Non-fatal; Firestore signaling check can safely skip on transient network/module load errors
        });
    };
    const timer = window.setTimeout(() => {
      const idle = (
        window as Window & {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        }
      ).requestIdleCallback;
      if (idle) idle(run, { timeout: 5000 });
      else run();
    }, 12000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    return initNativeAndroidBridge({
      onForeground: () => {
        window.dispatchEvent(new Event('pageshow'));
      },
      onOpenUrl: (url) => {
        let targetPath: string | null = null;
        try {
          const parsed = new URL(url, window.location.origin);
          if (parsed.origin === window.location.origin) {
            targetPath = `${parsed.pathname}${parsed.search}${parsed.hash}`;
          }
        } catch {
          if (url.startsWith('/')) {
            targetPath = url;
          }
        }
        if (!targetPath) return;

        const callIntent = parseCallIntentFromUrl(targetPath);
        if (callIntent) {
          const cleanPath = normalizeAppPath(stripCallParamsFromUrl(targetPath));
          if (cleanPath && cleanPath !== '/' && getNavigationState().currentPath !== cleanPath) {
            navigateTo(cleanPath, { scrollTop: false });
          }
          dispatchIncomingCallIntent(callIntent);
          return;
        }

        navigateTo(targetPath);
      },
    });
  }, []);

  return (
    <ThemeProvider>
      <LayoutInsetsProvider>
        <ToastProvider>
          <AuthProvider>
            <CallProvider>
              <AppRouter />
              <CallOverlayMount />
              <BooksAutoSync />
              <OfflineWarmup />
              <NativeBridgeNotice />
            </CallProvider>
          </AuthProvider>
        </ToastProvider>
      </LayoutInsetsProvider>
    </ThemeProvider>
  );
}

const BRIDGE_NOTICE_DISMISSED_KEY = 'p2p:bridge-notice-dismissed';

function NativeBridgeNotice() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (sessionStorage.getItem(BRIDGE_NOTICE_DISMISSED_KEY) === '1') return;
    } catch {
      // Ignore storage errors
    }
    if (isNativeBridgeOutdated()) {
      setVisible(true);
    }
    const onOutdated = () => {
      try {
        if (sessionStorage.getItem(BRIDGE_NOTICE_DISMISSED_KEY) === '1') return;
      } catch {
        // Ignore storage errors
      }
      setVisible(true);
    };
    window.addEventListener('p2p:bridge-outdated', onOutdated);
    return () => window.removeEventListener('p2p:bridge-outdated', onOutdated);
  }, []);

  if (!visible) return null;

  const dismiss = () => {
    setVisible(false);
    try {
      sessionStorage.setItem(BRIDGE_NOTICE_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage errors
    }
  };

  return (
    <div
      role="status"
      className="fixed bottom-4 left-1/2 z-[9999] flex -translate-x-1/2 items-center gap-3 rounded-xl border border-amber-500/30 bg-neutral-900/95 px-4 py-2.5 text-sm text-white shadow-lg backdrop-blur-md"
    >
      <span>Update the app to use this feature.</span>
      <button
        type="button"
        onClick={dismiss}
        className="rounded-lg bg-white/10 px-2.5 py-1 text-xs font-medium text-white hover:bg-white/20"
        aria-label="Dismiss update notice"
      >
        Dismiss
      </button>
    </div>
  );
}
