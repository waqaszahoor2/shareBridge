import type { Metadata, Viewport } from 'next';
import { JetBrains_Mono, Playfair_Display, Plus_Jakarta_Sans } from 'next/font/google';
import AppHeader from '@/components/AppHeader';
import ServiceWorkerRegistration from '@/components/ServiceWorkerRegistration';
import ClientErrorBeacon from '@/components/ClientErrorBeacon';
import Link from 'next/link';
import { headers } from 'next/headers';
import './globals.css';

const uiFont = Plus_Jakarta_Sans({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-ui'
});

const displayFont = Playfair_Display({
  subsets: ['latin'],
  style: ['italic'],
  weight: ['600', '700'],
  display: 'swap',
  variable: '--font-display'
});

const monoFont = JetBrains_Mono({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-mono'
});

export const metadata: Metadata = {
  metadataBase: new URL('https://sharebridge.my.id'),
  title: {
    default: 'Share Bridge — Send Files Between Devices',
    template: '%s | Share Bridge'
  },
  description: 'Send files and text between devices. Private, secure, works across networks.',
  applicationName: 'Share Bridge',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/icons/icon.svg', type: 'image/svg+xml' },
      { url: '/icons/icon.svg', type: 'image/svg+xml' }
    ],
    apple: [{ url: '/icons/icon.svg', type: 'image/svg+xml' }]
  },
  appleWebApp: { capable: true, title: 'Share Bridge' },
  keywords: ['file transfer', 'send files', 'share files between devices'],
  robots: { index: true, follow: true },
  openGraph: {
    title: 'Share Bridge — Send Files Between Devices',
    description: 'Send files and text between devices. Private and secure.',
    url: 'https://sharebridge.my.id',
    siteName: 'Share Bridge',
    locale: 'en_US',
    type: 'website',
    images: [{ url: '/og.svg', width: 1200, height: 627, alt: 'Share Bridge' }]
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Share Bridge — Send Files Between Devices',
    description: 'Send files and text between devices. Works across networks.',
    images: ['/og.svg']
  }
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0B0F17'
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Reading x-nonce opts pages into dynamic rendering so Next.js can
  // stamp the per-request CSP nonce (proxy.ts) onto its scripts,
  // removing the need for script-src 'unsafe-inline' in production.
  await headers();
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${uiFont.variable} ${monoFont.variable} ${displayFont.variable}`} suppressHydrationWarning>
        <AppHeader />
        <ServiceWorkerRegistration />
        <ClientErrorBeacon />
        {children}
        <footer className="siteFooter">
          <div className="shell footerInner">
            <span>© {new Date().getFullYear()} Share Bridge</span>
            <span className="footerLinks">
              <Link href="/privacy">Privacy</Link>
              <Link href="/terms">Terms</Link>
            </span>
            <span>Private and secure. Works across networks.</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
