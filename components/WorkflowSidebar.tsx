'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { IconArrowDown, IconArrowUp, IconClock, IconLock, IconSettings, IconWifi } from './Icons';

interface WorkflowSidebarProps {
  active: 'send' | 'receive';
}

const NAV_ITEMS = [
  { href: '/send', label: 'Send', Icon: IconArrowUp },
  { href: '/receive', label: 'Receive', Icon: IconArrowDown },
  { href: '/offline', label: 'Hotspot', Icon: IconWifi },
  { href: '/history', label: 'History', Icon: IconClock },
  { href: '/settings', label: 'Settings', Icon: IconSettings }
];

export default function WorkflowSidebar({ active }: WorkflowSidebarProps) {
  const pathname = usePathname();

  return (
    <aside className="workflowSidebar" aria-label="Transfer navigation">
      <span className="workflowSidebarLabel">Workspace</span>
      <nav>
        {NAV_ITEMS.map(({ href, label, Icon }) => {
          const selected = href === `/${active}` || pathname === href;
          return (
            <Link
              key={href}
              href={href}
              className={`workflowNavItem ${selected ? 'workflowNavItemActive' : ''}`}
              aria-current={selected ? 'page' : undefined}
            >
              <Icon />
              <span>{label}</span>
            </Link>
          );
        })}
      </nav>
      <div className="workflowPrivacyNote">
        <IconLock />
        <p><strong>Zero-knowledge E2EE</strong>Files stream directly via WebRTC + AES-256-GCM.</p>
      </div>
    </aside>
  );
}
