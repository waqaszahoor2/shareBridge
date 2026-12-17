# 🌉 Share Bridge — Private File & Text Sharing

> **Live Application**: [https://sharebridge.my.id](https://sharebridge.my.id)

Share Bridge is a responsive, browser-based file and text sharing app built with Next.js 16, TypeScript, and WebRTC. Devices exchange files directly when a peer connection is available. When different networks block a direct connection, an encrypted relay fallback carries the same end-to-end encrypted pieces through the server, deleting each piece as the receiver acknowledges it.

---

## ✨ Key Features

- **🚀 Direct Browser-to-Browser P2P**: File bytes stream directly between devices via WebRTC DataChannels with SCTP backpressure control and windowed acknowledgements.
- **⚡ Low-Latency Signaling**: Authenticated server-sent events deliver WebRTC signaling promptly, with HTTP polling retained as a fallback for restrictive networks.
- **📱 Cross-Device & Cross-Network Reliability**: Direct WebRTC is tried first (including a configured TURN relay when present). If networks block it — mobile data to desktop Wi-Fi, symmetric NAT, no TURN configured — the transfer automatically continues through the encrypted server relay fallback with adaptive small chunks for slow links, per-piece acknowledgement, and resume after network changes.
- **↔️ Clear Send/Receive Navigation**: Switch between the send and receive flows directly from either transfer page.
- **📦 ZIP Recovery**: Download completed in-memory received files together as a ZIP; browsers supporting the File System Access API can stream the archive to a chosen file.
- **📊 Transfer Feedback**: Shows direct LAN, direct P2P, TURN relay, or relay fallback route and adapts chunk sizing to observed RTT; requests a screen wake lock during transfers where supported.
- **📝 1-Click Text & Snippet Sharing**: Type or paste notes, code snippets, and links to share instantly with built-in mobile clipboard copy (`navigator.clipboard` + WebView fallback).
- **🎨 Light, Dark & System Themes**: Choose ☀️ **Light Mode**, 🌙 **Dark Mode**, or 💻 **System Auto Mode**. The interface uses a soft blue palette, clear button outlines, and responsive layouts.
- **❓ First-Time Visitor Onboarding Tutorial**: Guided interactive pop-up tutorial modal with step navigation, dot indicators, and a 1-click **Skip** option.
- **📂 Progressive Disk Streaming**: Streams received files to a chosen folder or browser-managed private storage, avoiding whole-file RAM buffering for large transfers.
- **🔒 Security**:
  - Hashed owner/receiver session tokens (`SHA-256` + constant-time comparison).
  - Rate limiting & Same-Origin subdomain protection.
  - Strict Content-Security-Policy (CSP) headers.
  - **Instant Data Purge**: Automatic wiping of expired session metadata from Upstash Redis immediately upon transfer completion.

---

## 🛠️ Tech Stack

| Component | Technology |
| :--- | :--- |
| **Framework** | Next.js 16 (App Router, Turbopack) |
| **Language** | TypeScript (Strict Mode) |
| **Protocol** | WebRTC DataChannel (SCTP, STUN/TURN) |
| **Signaling Store** | Upstash Redis REST API (Serverless-Safe) |
| **Styling** | Vanilla CSS design tokens, responsive layouts, and theme-aware surfaces |
| **Testing** | Node.js Test Runner & TypeScript Compiler |

---

## 📐 Architecture & Data Flow

```
[ Sender Device ] <==== Direct P2P WebRTC DataChannel (Encrypted) ====> [ Receiver Device ]
       │                                                                        │
       └───── HTTP Poll / Signal ─────► [ Upstash Redis ] ◄───── Signal ────────┘
                                     (Short-Lived Metadata Only)
```

> **Privacy**: On the direct path, file bytes never touch central servers. On the relay fallback, the server stores only AES-256-GCM ciphertext pieces (plus file names/sizes it already holds for the session) and deletes each piece when the receiver acknowledges it. ECDH public keys are exchanged through the server, as with WebRTC signaling, so a malicious server could in principle substitute a key; paired-device identity signatures are verified when present.

---

## ⚡ Getting Started

### Prerequisites
- Node.js `v20.9.0` or higher
- npm `v9.x` or higher

### Installation & Local Setup

```bash
# 1. Clone repository
git clone https://github.com/waqaszahoor2/shareBridge.git
cd shareBridge

# 2. Install dependencies
npm install

# 3. Copy environment configuration
cp .env.example .env.local

# 4. Run development server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

Transfers use the 6-digit code or receiver link and require internet access on both devices. Keep both pages open during the transfer; if a network changes mid-transfer, the relay fallback resumes from the last acknowledged piece.

---

## 🧪 Testing & Validation

Share Bridge includes automated unit tests and type checks:

```bash
# Run unit tests
npm run test

# Run TypeScript type check
npm run typecheck

# Run Next.js production build check
npm run build

# Run repository validation checks
npm run validate
```

---

## 🌐 Production Deployment

For production deployments on Vercel:

1. Connect your repository to Vercel.
2. Add an **Upstash Redis** integration from Vercel Marketplace (or set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`).
3. Optionally configure a TURN service for faster direct cross-network connections. Set `TURN_SECRET` and `TURN_URLS` (Production environment), or static `NEXT_PUBLIC_TURN_URL` + `NEXT_PUBLIC_TURN_USERNAME` + `NEXT_PUBLIC_TURN_CREDENTIAL`. Without TURN, the encrypted relay fallback still completes cross-network transfers.
4. Deploy to production (redeploy after changing env vars). Check `/api/health` — its `turn` field lists which TURN env names the deployment can see (names only, never values), so misnamed or Preview-only variables are easy to spot.

STUN can establish direct connections in many cases but cannot relay traffic. The app reports the actual route used: direct LAN, direct P2P, TURN relay, or relay fallback.

Room creation, signaling, and the relay fallback require an internet connection to the Share Bridge app and its shared session store. File contents are encrypted with an ECDH-derived AES-256-GCM session key on both the direct and relay paths; WebRTC additionally encrypts DataChannel traffic with DTLS.

---

## 📜 License

Distributed under the MIT License. Built with ❤️ for fast, private, and secure file sharing.
