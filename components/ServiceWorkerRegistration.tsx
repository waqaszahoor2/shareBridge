'use client';

import { useEffect } from 'react';

export default function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    navigator.serviceWorker.register('/sw.js').catch((error) => {
      console.warn('Could not register the service worker cleanup.', error);
    });
  }, []);

  return null;
}
