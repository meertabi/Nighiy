import React, { Suspense, lazy, useEffect, useState } from 'react';
import { useMediaViewerState } from '../lib/mediaViewer.ts';

// The viewer (and its gesture engine) is only downloaded the first time a photo / video is opened.
const MediaViewer = lazy(() => import('./MediaViewer.tsx'));

export function MediaViewerHost() {
  const { open } = useMediaViewerState();
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <MediaViewer />
    </Suspense>
  );
}
