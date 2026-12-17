import type { Metadata, Viewport } from 'next';
import { JetBrains_Mono, Plus_Jakarta_Sans } from 'next/font/google';
import AppHeader from '@/components/AppHeader';
import ServiceWorkerRegistration from '@/components/ServiceWorkerRegistration';
import './globals.css';

const uiFont = Plus_Jakarta_Sans({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-ui'
});

const monoFont = JetBrains_Mono({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-mono'
});

export const metadata: Metadata = {
  metadataBase: new URL('https://sharebridge.my.id'),
  title: {
    default: 'Share Bridge — Secure P2P File Transfer',
    template: '%s | Share Bridge'
  },
  description: 'Send large files and text between browsers with end-to-end encryption — direct WebRTC when possible, encrypted relay fallback across networks.',
  applicationName: 'Share Bridge',
  keywords: ['P2P file transfer', 'WebRTC', 'browser file sharing', 'large file transfer', 'encrypted transfer'],
  robots: { index: true, follow: true },
  openGraph: {
    title: 'Share Bridge — Encrypted Browser-to-Browser File Transfer',
    description: 'Move files between devices using WebRTC with ECDH encryption, plus an encrypted relay fallback when networks block a direct connection.',
    url: 'https://sharebridge.my.id',
    siteName: 'Share Bridge',
    locale: 'en_US',
    type: 'website'
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Share Bridge — Encrypted Browser-to-Browser File Transfer',
    description: 'Send large files between devices, direct when possible and through an encrypted relay fallback across networks.'
  }
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0B0F17'
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${uiFont.variable} ${monoFont.variable}`} suppressHydrationWarning>
        <AppHeader />
        <ServiceWorkerRegistration />
        {children}
        <footer className="siteFooter">
          <div className="shell footerInner">
            <span>© {new Date().getFullYear()} Share Bridge</span>
            <span>End-to-end encrypted transfer — direct when possible, encrypted relay fallback across networks.</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
