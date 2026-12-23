/**
 * /books — P2P Books as its own page / home-screen app.
 * Opens straight into the library (no chats), works with no internet and when the website is
 * down: the page itself comes from the service worker cache, books and positions from IndexedDB.
 */
import React, { Suspense, lazy, useEffect, useMemo } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import {
  applyBooksAppIdentity,
  booksUserId,
  getOrCreateGuestBooksUserId,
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
  const signedInUid = booksUserId(user?.id);
  const guestUid = useMemo(() => (signedInUid ? null : getOrCreateGuestBooksUserId()), [signedInUid]);
  const uid = signedInUid || guestUid!;

  useEffect(() => applyBooksAppIdentity(), []);

  const close = () => onNavigate(user ? '/chats' : '/', { resetStack: true });

  return (
    <Suspense fallback={<div className="min-h-[100dvh] bg-[#F2F2F7] dark:bg-black" />}>
      {/* An iPhone home-screen icon may have been saved on /books?add=1: never reopen the sheet there. */}
      <P2PBooks
        userId={uid}
        onClose={close}
        standalone
        startWithAddToHome={addToHome && !isBooksAppLaunch()}
        initialStoreBookId={openStoreBookId}
        onRequestSignIn={() => onNavigate('/login?next=/books')}
      />
    </Suspense>
  );
}
