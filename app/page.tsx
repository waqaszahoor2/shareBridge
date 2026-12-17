import Link from 'next/link';
import LandingTransferCard from '@/components/LandingTransferCard';
import { IconCheck, IconLock, IconQrCode } from '@/components/Icons';

export default function HomePage() {
  return (
    <main className="landingRoot">
      <section className="heroSection shell">
        <div className="heroLeft">
          <h1>Share files &amp; text between devices.</h1>
          <p className="heroSubtitle">
            Send files or text with a simple code. Private, secure, and works across networks.
          </p>
          <div className="heroCtaRow">
            <Link className="button buttonPrimary" href="/send">
              Start Transfer
            </Link>
            <Link className="button buttonGhost" href="/receive">
              <span>Receive Files</span>
            </Link>
          </div>
          <ul className="trustList" aria-label="Security and performance guarantees">
            <li>
              <IconLock />
              <span>Private and secure</span>
            </li>
            <li>
              <IconCheck />
              <span>Simple 6-digit code</span>
            </li>
            <li>
              <IconQrCode />
              <span>Works across networks</span>
            </li>
          </ul>
        </div>

        <div className="heroRight">
          <LandingTransferCard />
        </div>
      </section>


    </main>
  );
}
