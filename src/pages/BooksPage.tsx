/**
 * /books — P2P Books as its own page / home-screen app.
 * Opens straight into the library (no chats), works with no internet and when the website is
 * down: the page itself comes from the service worker cache, books and positions from IndexedDB.
 */
import React, { Suspense, lazy, useEffect } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import {
  applyBooksAppIdentity,
  booksUserId,
  isBooksAppLaunch,
} from '../lib/books/booksStandalone.ts';

const P2PBooks = lazy(() => import('../components/books/P2PBooks.tsx'));

interface Props {
  onNavigate: (path: string, opts?: { replace?: boolean; resetStack?: boolean }) => void;
  addToHome?: boolean;
  openStoreBookId?: string | null;
}

export function BooksPage({ onNavigate, addToHome = false, openStoreBookId = null }: Props) {
  const { user } = useAuth();
  const uid = booksUserId(user?.id);

  useEffect(() => applyBooksAppIdentity(), []);

  if (!uid) {
    return (
      <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-4 p-8 text-center bg-[#F2F2F7] dark:bg-black text-slate-900 dark:text-white">
        <span
          aria-hidden
          className="w-[76px] h-[76px] rounded-[20px] flex items-center justify-center shadow-lg"
          style={{ background: 'linear-gradient(180deg,#FFB340,#FF6B00)' }}
        >
          <svg viewBox="0 0 512 512" width="48" height="48">
            <path fill="#fff" d="M256 168c-34-26-82-38-142-36v220c60-2 108 10 142 36z" />
            <path fill="#f3f3f3" d="M256 168c34-26 82-38 142-36v220c-60-2-108 10-142 36z" />
          </svg>
        </span>
        <h1 className="text-[26px] font-extrabold tracking-tight">P2P Books</h1>
        <p className="max-w-[340px] text-[15px] text-slate-500 dark:text-slate-400">
          Sign in once on this device to open your library. After that, P2P Books works offline.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('/login?next=/books')}
          className="h-11 px-6 rounded-full bg-[#0a84ff] text-white font-semibold"
        >
          Sign in
        </button>
      </div>
    );
  }

  const close = () => onNavigate(user || uid ? '/chats' : '/', { resetStack: true });

  return (
    <Suspense fallback={<div className="min-h-[100dvh] bg-[#F2F2F7] dark:bg-black" />}>
      {/* An iPhone home-screen icon may have been saved on /books?add=1: never reopen the sheet there. */}
      <P2PBooks
        userId={uid}
        onClose={close}
        standalone
        startWithAddToHome={addToHome && !isBooksAppLaunch()}
        initialStoreBookId={openStoreBookId}
      />
    </Suspense>
  );
}
