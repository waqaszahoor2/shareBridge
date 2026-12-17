'use client';

import { useEffect } from 'react';
import { reportClientError } from '@/lib/client/errorBeacon';

/** Reports that a client error happened (kind + page only, no details). */
export default function ClientErrorBeacon() {
  useEffect(() => {
    const onError = () => reportClientError('window-error');
    const onRejection = () => reportClientError('unhandled-rejection');
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);
  return null;
}
