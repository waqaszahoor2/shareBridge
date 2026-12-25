'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { formatBytes, formatTime } from '@/lib/client/files';
import {
  clearTransferHistory,
  readTransferHistory,
  removeTransferHistoryEntry,
  type TransferHistoryEntry
} from '@/lib/client/history';
import { IconArrowDown, IconArrowUp, IconClock } from './Icons';

function dayLabel(date: Date): string {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(date, today)) return 'TODAY';
  if (sameDay(date, yesterday)) return 'YESTERDAY';
  return date
    .toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric'
    })
    .toUpperCase();
}

export default function TransferHistory() {
  const [entries, setEntries] = useState<TransferHistoryEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setEntries(readTransferHistory());
    setLoaded(true);
  }, []);

  const groups = useMemo(() => {
    const grouped: { label: string; items: TransferHistoryEntry[] }[] = [];
    for (const entry of entries) {
      const label = dayLabel(new Date(entry.completedAt));
      const group = grouped.find((item) => item.label === label);
      if (group) group.items.push(entry);
      else grouped.push({ label, items: [entry] });
    }
    return grouped;
  }, [entries]);

  function handleRemove(id: string) {
    if (!removeTransferHistoryEntry(id)) {
      setNotice('Could not update history in this browser.');
      return;
    }
    setEntries((current) => current.filter((entry) => entry.id !== id));
    setNotice('Transfer removed from this device history.');
  }

  function handleClear() {
    if (!clearTransferHistory()) {
      setNotice('Could not clear history in this browser.');
      return;
    }
    setEntries([]);
    setNotice('Transfer history cleared from this device.');
  }

  return (
    <main className="shell utilityPage historyPage">
      <header className="utilityHeader">
        <h1>Transfer History</h1>
        <p>Completed transfers saved locally in this browser. History is never synced across devices.</p>
      </header>

      {notice && <p className="utilityNotice" role="status">{notice}</p>}

      {!loaded ? (
        <section className="utilityCard" aria-live="polite">Loading history…</section>
      ) : entries.length === 0 ? (
        <section className="utilityCard historyEmpty">
          <div className="utilityHeroIcon" aria-hidden="true">
            <IconClock width={22} height={22} />
          </div>
          <h2>No transfers yet</h2>
          <p>Completed sends and receives will appear here on this device.</p>
          <div className="heroCtaRow" style={{ justifyContent: 'center' }}>
            <Link className="button buttonPrimary buttonSmall" href="/send">Send files</Link>
            <Link className="button buttonGhost buttonSmall" href="/receive">Receive files</Link>
          </div>
        </section>
      ) : (
        <>
          {groups.map((group) => (
            <section key={group.label} aria-label={`Transfers ${group.label.toLowerCase()}`}>
              <h2 className="historyDayLabel">{group.label}</h2>
              {group.items.map((entry) => {
                const when = new Date(entry.completedAt);
                const firstName = entry.files[0]?.name ?? 'Files';
                const name =
                  entry.files.length > 1 ? `${firstName} +${entry.files.length - 1} more` : firstName;
                return (
                  <article className="historyRow" key={entry.id}>
                    <div
                      className={`historyRowIcon ${entry.direction === 'received' ? 'received' : ''}`}
                      aria-hidden="true"
                    >
                      {entry.direction === 'sent' ? <IconArrowUp /> : <IconArrowDown />}
                    </div>
                    <div className="historyRowMeta">
                      <div
                        className="historyRowName"
                        title={entry.files.map((file) => file.name).join(', ')}
                      >
                        {name}
                      </div>
                      <div className="historyRowDetail">
                        {entry.direction === 'sent' ? 'Sent' : 'Received'} ·{' '}
                        <time dateTime={entry.completedAt}>
                          {when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                        </time>{' '}
                        · {formatTime(entry.durationMs / 1000)}
                      </div>
                    </div>
                    <div className="historyRowSize">{formatBytes(entry.totalBytes)}</div>
                    <button
                      type="button"
                      className="historyRowRemove"
                      onClick={() => handleRemove(entry.id)}
                      aria-label={`Remove ${entry.direction} transfer from history`}
                    >
                      ×
                    </button>
                  </article>
                );
              })}
            </section>
          ))}
          <button type="button" className="historyClear" onClick={handleClear}>
            Clear history
          </button>
        </>
      )}
    </main>
  );
}
