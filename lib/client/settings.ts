'use client';

export type ShareBridgeSettings = {
  allowRelayFallback: boolean;
  deviceName: string;
};

export const SETTINGS_STORAGE_KEY = 'sharebridge_settings_v1';
export const SETTINGS_CHANGE_EVENT = 'sharebridge-settings-change';

const DEFAULT_SETTINGS: ShareBridgeSettings = {
  allowRelayFallback: true,
  deviceName: ''
};

export function readSettings(): ShareBridgeSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_SETTINGS };
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<ShareBridgeSettings>;
    return {
      allowRelayFallback: typeof parsed.allowRelayFallback === 'boolean' ? parsed.allowRelayFallback : true,
      deviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName.slice(0, 48) : ''
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(next: ShareBridgeSettings): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(SETTINGS_CHANGE_EVENT, { detail: next }));
    return true;
  } catch {
    return false;
  }
}
