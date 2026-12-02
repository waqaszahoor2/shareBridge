'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { formatBytes, formatTime } from '@/lib/client/files';
import {
  clearTransferHistory,
  readTransferHistory,
  removeTransferHistoryEntry,
  type TransferHistoryEntry
} from '@/lib/client/history';
import { IconArrowDown, IconArrowUp, IconClock } from './Icons';

export default function TransferHistory() {
  const [entries, setEntries] = useState<TransferHistoryEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setEntries(readTransferHistory());
    setLoaded(true);
  }, []);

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
    <main className="shell utilityPage">
      <header className="utilityHeader">
        <span className="sectionLabel">Local Records</span>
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
          <div className="historyToolbar">
            <span className="mono">{entries.length} completed {entries.length === 1 ? 'transfer' : 'transfers'}</span>
            <button type="button" className="button buttonGhost buttonSmall" onClick={handleClear}>Clear history</button>
          </div>
          <section className="historyList" aria-label="Completed transfers">
            {entries.map((entry) => (
              <article className="historyCard" key={entry.id}>
                <div className="historyDirectionIcon" aria-hidden="true">
                  {entry.direction === 'sent' ? <IconArrowUp /> : <IconArrowDown />}
                </div>
                <div className="historyDetails">
                  <div className="historyTitleLine">
                    <h2>{entry.direction === 'sent' ? 'Files sent' : 'Files received'}</h2>
                    <time dateTime={entry.completedAt} className="mono">
                      {new Date(entry.completedAt).toLocaleString()}
                    </time>
                  </div>
                  <p className="historySummary mono">
                    {entry.files.length} {entry.files.length === 1 ? 'file' : 'files'} · {formatBytes(entry.totalBytes)} ·
                    {' '}{formatTime(entry.durationMs / 1000)}
                  </p>
                  <ul className="historyFileList">
                    {entry.files.map((file, index) => (
                      <li key={`${entry.id}-${index}`}>
                        <span>{file.name}</span>
                        <small className="mono">{formatBytes(file.size)}</small>
                      </li>
                    ))}
                  </ul>
                </div>
                <button
                  type="button"
                  className="button buttonGhost buttonSmall"
                  onClick={() => handleRemove(entry.id)}
                  aria-label={`Remove ${entry.direction} transfer from history`}
                >
                  Remove
                </button>
              </article>
            ))}
          </section>
        </>
      )}
    </main>
  );
}
