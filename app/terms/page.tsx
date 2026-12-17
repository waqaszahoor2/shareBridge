import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Terms',
  description: 'Simple terms for using Share Bridge to send files between devices.'
};

export default function TermsPage() {
  return (
    <main className="shell legalPage">
      <h1>Terms</h1>
      <p>By using Share Bridge you agree to these simple terms.</p>

      <h2>What the service does</h2>
      <p>
        Share Bridge lets you send files and text between devices using a
        6-digit code or a receiver link. Files up to 2 GB per transfer are
        supported. Very large files may need the receiving device to have
        enough storage and a browser that can save them.
      </p>

      <h2>Your responsibility</h2>
      <ul>
        <li>Only send files you have the right to share.</li>
        <li>Do not use the service for anything unlawful or harmful.</li>
        <li>
          Only share your code or link with the intended receiver, and approve
          a receiver only when you expect them. Check the safety number
          matches on both devices.
        </li>
        <li>
          Be careful with files that can run on your device (for example
          programs and installers). Only download them from people you trust.
        </li>
      </ul>

      <h2>Limits and availability</h2>
      <p>
        The service is provided as-is, without guarantees. Daily limits may
        pause new transfers when the service is very busy, and a session
        expires if it is not used in time. Keep your own copy of important
        files; Share Bridge is a transfer tool, not storage or backup.
      </p>

      <h2>Privacy</h2>
      <p>
        How data is handled is described on the{' '}
        <Link href="/privacy">Privacy</Link> page.
      </p>
    </main>
  );
}
