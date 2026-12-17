import Link from 'next/link';
import LandingTransferCard from '@/components/LandingTransferCard';
import { IconCheck, IconLock, IconQrCode } from '@/components/Icons';

export default function HomePage() {
  return (
    <main className="landingRoot">
      <section className="heroSection shell">
        <div className="heroLeft">
          <h1>Share files &amp; text directly between devices.</h1>
          <p className="heroSubtitle">
            End-to-end encrypted transfers with zero-knowledge join codes, direct WebRTC streaming, and an encrypted relay fallback when networks block a direct connection.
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
              <span>ECDH P-256 + AES-256-GCM</span>
            </li>
            <li>
              <IconCheck />
              <span>SHA-256 Discovery Hashing</span>
            </li>
            <li>
              <IconQrCode />
              <span>Parallel WebRTC &amp; OPFS Resume</span>
            </li>
          </ul>
        </div>

        <div className="heroRight">
          <LandingTransferCard />
        </div>
      </section>

      <section className="shell capabilitiesSection" id="features">
        <div className="sectionHeaderRow">
          <h2>Built for high throughput and unreliable networks.</h2>
        </div>
        <div className="capabilityGrid">
          <article className="capabilityCard">
            <h3>Zero-Knowledge Signaling</h3>
            <p>
              32-byte session secrets stay on your devices. Only a client-derived SHA-256 discovery hash reaches signaling over SSE.
            </p>
          </article>
          <article className="capabilityCard">
            <h3>Worker &amp; Multi-Stream Engine</h3>
            <p>
              Files over 10 MB stripe across parallel RTCPeerConnections with RTT-adaptive 16–128 KB chunks and gzip compression.
            </p>
          </article>
          <article className="capabilityCard">
            <h3>OPFS Byte-Offset Resume</h3>
            <p>
              Checkpoints persist in IndexedDB and OPFS so dropped mobile connections resume from the exact interrupted byte.
            </p>
          </article>
        </div>
      </section>

      <section className="shell securityBand" id="security">
        <div className="securitySummary">
          <h2>Direct peer transport, encrypted relay fallback.</h2>
          <p>
            Files stream directly between devices when possible. When networks block a direct path, encrypted pieces relay through the server and are deleted as they are acknowledged; the server never sees file contents.
          </p>
        </div>
        <div className="securityItems">
          <div className="securityItem">
            <div>
              <strong>One receiver per session</strong>
              <p>Provisional claims and sender approval prevent unauthorized interception.</p>
            </div>
          </div>
          <div className="securityItem">
            <div>
              <strong>Strict relay control</strong>
              <p>Disable relay fallback in Settings to enforce direct LAN and P2P paths only.</p>
            </div>
          </div>
          <div className="securityItem">
            <div>
              <strong>Folder ZIP streaming</strong>
              <p>Pipe directories through fflate.Zip directly into WebRTC with zero RAM spikes.</p>
            </div>
          </div>
          <div className="securityItem">
            <div>
              <strong>Cross-network relay fallback</strong>
              <p>Different networks or a mid-transfer network change reconnect and resume from the last acknowledged piece.</p>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
