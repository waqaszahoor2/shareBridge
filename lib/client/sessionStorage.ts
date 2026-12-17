'use client';

export function readSessionSnapshot(key: string): string | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage.getItem(key);
  } catch (error) {
    return null;
  }
}

export function writeSessionSnapshot(key: string, value: string): boolean {
  try {
    if (typeof window === 'undefined') return false;
    window.sessionStorage.setItem(key, value);
    return true;
  } catch (error) {
    return false;
  }
}

export function clearSessionSnapshot(key: string): void {
  try {
    if (typeof window !== 'undefined') window.sessionStorage.removeItem(key);
  } catch (error) {
  }
}
