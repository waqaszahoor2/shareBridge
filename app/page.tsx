import Link from 'next/link';
import LandingTransferCard from '@/components/LandingTransferCard';
import { IconArrowRight, IconCheck, IconLock, IconQrCode, IconWifi } from '@/components/Icons';

export default function HomePage() {
  return (
    <main className="landingRoot">
      <section className="heroSection shell">
        <div className="heroLeft">
          <h1>Share files &amp; text directly between devices.</h1>
          <p className="heroSubtitle">
            End-to-end encrypted WebRTC transfers with zero-knowledge join codes, parallel chunk streaming, and automatic byte-offset resume.
          </p>
          <div className="heroCtaRow">
            <Link className="button buttonPrimary" href="/send">
              <span>Start Transfer</span>
              <IconArrowRight />
            </Link>
            <Link className="button buttonGhost" href="/offline">
              <IconWifi />
              <span>Offline Hotspot</span>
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
          <span className="sectionLabel">Architecture</span>
          <h2>Built for high throughput and unreliable networks.</h2>
        </div>
        <div className="capabilityGrid">
          <article className="capabilityCard">
            <span className="stepIndex mono">01</span>
            <h3>Zero-Knowledge Signaling</h3>
            <p>
              32-byte session secrets stay on your devices. Only a client-derived SHA-256 discovery hash reaches signaling over SSE.
            </p>
          </article>
          <article className="capabilityCard">
            <span className="stepIndex mono">02</span>
            <h3>Worker &amp; Multi-Stream Engine</h3>
            <p>
              Files over 20 MB stripe across parallel RTCPeerConnections with RTT-adaptive 16–128 KB chunks and gzip compression.
            </p>
          </article>
          <article className="capabilityCard">
            <span className="stepIndex mono">03</span>
            <h3>OPFS Byte-Offset Resume</h3>
            <p>
              Checkpoints persist in IndexedDB and OPFS so dropped mobile connections resume from the exact interrupted byte.
            </p>
          </article>
        </div>
      </section>

      <section className="shell securityBand" id="security">
        <div className="securitySummary">
          <span className="sectionLabel">Privacy &amp; Pairing</span>
          <h2>Direct peer transport with instant Redis purge.</h2>
          <p>
            Payloads never touch storage servers. Ephemeral signaling metadata purges immediately upon completion, and paired browsers reconnect in one click using non-extractable IndexedDB keys.
          </p>
        </div>
        <div className="securityItems">
          <div className="securityItem">
            <span className="stepIndex mono">01</span>
            <div>
              <strong>One receiver per session</strong>
              <p>Provisional claims and sender approval prevent unauthorized interception.</p>
            </div>
          </div>
          <div className="securityItem">
            <span className="stepIndex mono">02</span>
            <div>
              <strong>Strict relay control</strong>
              <p>Disable TURN fallback in Settings to enforce direct LAN and P2P paths only.</p>
            </div>
          </div>
          <div className="securityItem">
            <span className="stepIndex mono">03</span>
            <div>
              <strong>Folder ZIP streaming</strong>
              <p>Pipe directories through fflate.Zip directly into WebRTC with zero RAM spikes.</p>
            </div>
          </div>
          <div className="securityItem">
            <span className="stepIndex mono">04</span>
            <div>
              <strong>Offline QR hotspot mode</strong>
              <p>Exchange compressed stripped SDP offers and answers locally with zero internet.</p>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
