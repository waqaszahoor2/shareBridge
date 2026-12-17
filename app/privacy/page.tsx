import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Privacy',
  description: 'What Share Bridge stores, what it cannot see, and how long data is kept.'
};

export default function PrivacyPage() {
  return (
    <main className="shell legalPage">
      <h1>Privacy</h1>
      <p>
        Share Bridge moves files and text between your devices. This page says
        plainly what is stored and what is not.
      </p>

      <h2>Your file contents</h2>
      <p>
        File and text contents are encrypted on the sending device before they
        leave it, and only the receiving device can decrypt them. The server
        passes along encrypted pieces it cannot read, and deletes each piece
        once the receiver confirms it arrived.
      </p>

      <h2>What the server can see</h2>
      <p>
        To connect the two devices, the server temporarily stores file names,
        file sizes, and file types, plus connection details such as the time
        of the transfer and the network addresses used for rate limiting.
        It cannot see file contents, text you share, or your safety number.
      </p>

      <h2>How long data is kept</h2>
      <p>
        A join code works for 10 minutes. After approval, a session can wait
        up to 6 hours so a device that goes offline can come back and resume.
        When a transfer finishes, is cancelled, or expires, its server data
        is deleted or expires automatically. Nothing is kept as a permanent
        copy of your files.
      </p>

      <h2>On your device</h2>
      <p>
        Transfer history (file names, sizes, and times) is stored only in
        your own browser. You can clear it any time on the{' '}
        <Link href="/history">History</Link> page. Theme and language choices
        are also stored only in your browser.
      </p>

      <h2>Error counting</h2>
      <p>
        If the page hits an error, it may send a simple count (error type and
        page name only) so problems can be noticed. No file names, codes, or
        message text are ever sent with it.
      </p>

      <h2>No accounts, no ads</h2>
      <p>
        There are no user accounts and no advertising or cross-site tracking.
        Only share a code or link with the person you want to receive your
        files, and check the safety number matches on both devices.
      </p>
    </main>
  );
}
