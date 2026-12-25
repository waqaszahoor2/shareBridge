'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { applyThemeMode, readThemeMode, saveThemeMode, type ThemeMode } from '@/lib/client/theme';
import { readSettings, saveSettings } from '@/lib/client/settings';
import {
  getOrCreateDeviceIdentity,
  listPairedDevices,
  removePairedDevice,
  type LocalDeviceIdentity,
  type PairedDevice
} from '@/lib/crypto/devicePairing';
import { IconCheck, IconClose, IconDevices, IconLock, IconMonitor, IconMoon, IconSettings, IconSun } from './Icons';

const OPTIONS: { mode: ThemeMode; Icon: typeof IconSun; title: string; description: string }[] = [
  { mode: 'system', Icon: IconMonitor, title: 'System', description: 'Follow your device appearance.' },
  { mode: 'light', Icon: IconSun, title: 'Light', description: 'Crisp slate-white interface.' },
  { mode: 'dark', Icon: IconMoon, title: 'Dark', description: 'Deep slate low-light interface.' }
];

export default function ThemeSettings() {
  const [theme, setTheme] = useState<ThemeMode>('system');
  const [allowRelayFallback, setAllowRelayFallback] = useState(true);
  const [deviceName, setDeviceName] = useState('');
  const [identity, setIdentity] = useState<LocalDeviceIdentity | null>(null);
  const [pairedDevices, setPairedDevices] = useState<PairedDevice[]>([]);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const current = readThemeMode();
    setTheme(current);
    applyThemeMode(current);

    const settings = readSettings();
    setAllowRelayFallback(settings.allowRelayFallback);
    setDeviceName(settings.deviceName);

    void getOrCreateDeviceIdentity(settings.deviceName || undefined)
      .then((id) => {
        setIdentity(id);
        if (!settings.deviceName) setDeviceName(id.deviceName);
      })
      .catch(() => undefined);

    void listPairedDevices().then(setPairedDevices);
  }, []);

  function chooseTheme(mode: ThemeMode) {
    setTheme(mode);
    setNotice(
      saveThemeMode(mode)
        ? `${OPTIONS.find((option) => option.mode === mode)?.title} theme saved.`
        : 'Theme applied, but could not be persisted.'
    );
  }

  function handleRelayToggle(nextValue: boolean) {
    setAllowRelayFallback(nextValue);
    saveSettings({ allowRelayFallback: nextValue, deviceName });
    setNotice(
      nextValue
        ? 'Backup connection on.'
        : 'Backup connection off. Some networks may not connect.'
    );
  }

  async function handleSaveDeviceName() {
    const trimmed = deviceName.trim().slice(0, 48);
    saveSettings({ allowRelayFallback, deviceName: trimmed });
    try {
      const updated = await getOrCreateDeviceIdentity(trimmed || undefined);
      setIdentity(updated);
      setDeviceName(updated.deviceName);
      setNotice('Device name updated.');
    } catch {
      setNotice('Saved locally.');
    }
  }

  async function handleRemovePaired(id: string) {
    await removePairedDevice(id);
    setPairedDevices((curr) => curr.filter((d) => d.deviceId !== id));
    setNotice('Paired device removed.');
  }

  return (
    <main className="shell utilityPage settingsPage">
      <header className="utilityHeader">
        <h1>Settings</h1>
        <p>Connection, saved devices, and appearance.</p>
      </header>

      {notice && <p className="utilityNotice" role="status">{notice}</p>}

      <section className="utilityCard settingsCard">
        <div className="settingsSectionHeading">
          <span className="utilityHeroIcon" aria-hidden="true">
            <IconLock />
          </span>
          <div>
            <h2>Connection</h2>
            <p>Keep this on so transfers work on different networks.</p>
          </div>
        </div>

        <label className="settingsToggleRow" htmlFor="allowRelayToggle">
          <div>
            <strong>Use backup connection when direct connection fails</strong>
            <small>
              {allowRelayFallback
                ? 'On (recommended). Helps when devices are on different networks.'
                : 'Off. Different networks may not connect.'}
            </small>
          </div>
          <input
            id="allowRelayToggle"
            type="checkbox"
            role="switch"
            className="toggleSwitch"
            checked={allowRelayFallback}
            onChange={(e) => handleRelayToggle(e.target.checked)}
          />
        </label>

        {!allowRelayFallback && (
          <div className="relayWarningBanner" role="note">
            <strong>Backup connection is off:</strong> Devices on different networks may not be able to connect.
          </div>
        )}
      </section>

      <section className="utilityCard settingsCard">
        <div className="settingsSectionHeading">
          <span className="utilityHeroIcon" aria-hidden="true">
            <IconDevices />
          </span>
          <div>
            <h2>Saved Devices</h2>
            <p>Saved devices can connect faster next time.</p>
          </div>
        </div>

        <div className="deviceIdentityBox">
          <div className="deviceNameRow">
            <input
              type="text"
              className="textField"
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              placeholder="My device"
              aria-label="Local device name"
            />
            <button type="button" className="button buttonSecondary buttonSmall" onClick={() => void handleSaveDeviceName()}>
              Save Name
            </button>
          </div>
        </div>

        {pairedDevices.length === 0 ? (
          <p className="mutedText">No saved devices yet.</p>
        ) : (
          <ul className="pairedList">
            {pairedDevices.map((dev) => (
              <li key={dev.deviceId} className="pairedRow">
                <div>
                  <strong>{dev.deviceName}</strong>
                  
                </div>
                <button
                  type="button"
                  className="button buttonGhost buttonSmall"
                  onClick={() => void handleRemovePaired(dev.deviceId)}
                >
                  <IconClose />
                  <span>Unpair</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="utilityCard settingsCard">
        <div className="settingsSectionHeading">
          <span className="utilityHeroIcon" aria-hidden="true">
            <IconSettings />
          </span>
          <div>
            <h2>Appearance</h2>
            <p>Choose Light, Dark, or System mode.</p>
          </div>
        </div>
        <div className="themeOptions" role="group" aria-label="Theme mode">
          {OPTIONS.map(({ mode, Icon, title, description }) => (
            <button
              key={mode}
              type="button"
              className={`themeOption ${theme === mode ? 'themeOptionActive' : ''}`}
              aria-pressed={theme === mode}
              onClick={() => chooseTheme(mode)}
            >
              <span className="themeOptionIcon" aria-hidden="true"><Icon /></span>
              <span className="themeOptionText">
                <strong>{title}</strong>
                <small>{description}</small>
              </span>
              <span className="themeOptionCheck" aria-hidden="true">{theme === mode ? <IconCheck /> : null}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="utilityCard privacySettings">
        <h2>Local History</h2>
        <p>Transfer history is stored only in this browser and can be cleared anytime.</p>
        <Link className="button buttonGhost buttonSmall" href="/history">Open history</Link>
      </section>
    </main>
  );
}
