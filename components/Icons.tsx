import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

function BaseIcon({ children, ...props }: IconProps) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

export function IconArrowUp(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M8 13V3" />
      <path d="M3.5 7.5 8 3l4.5 4.5" />
    </BaseIcon>
  );
}

export function IconArrowDown(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M8 3v10" />
      <path d="M3.5 8.5 8 13l4.5-4.5" />
    </BaseIcon>
  );
}

export function IconArrowRight(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3 8h10" />
      <path d="M8.5 3.5 13 8l-4.5 4.5" />
    </BaseIcon>
  );
}

export function IconArrowLeft(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M13 8H3" />
      <path d="M7.5 3.5 3 8l4.5 4.5" />
    </BaseIcon>
  );
}

export function IconFile(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 2h5.5L13 5.5V14H4V2z" />
      <path d="M9.5 2v3.5H13" />
    </BaseIcon>
  );
}

export function IconFolder(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12V4.5z" />
    </BaseIcon>
  );
}

export function IconFileText(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 2h5.5L13 5.5V14H4V2z" />
      <path d="M9.5 2v3.5H13" />
      <path d="M6 8h4" />
      <path d="M6 10.5h4" />
    </BaseIcon>
  );
}

export function IconArchive(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.5" y="2.5" width="11" height="3" rx="0.75" />
      <path d="M3.5 5.5V13a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V5.5" />
      <path d="M6.5 8.5h3" />
    </BaseIcon>
  );
}

export function IconCopy(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
      <path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
    </BaseIcon>
  );
}

export function IconCheck(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
    </BaseIcon>
  );
}

export function IconClose(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 4l8 8" />
      <path d="M12 4l-8 8" />
    </BaseIcon>
  );
}

export function IconQrCode(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.5" y="2.5" width="4" height="4" rx="0.5" />
      <rect x="9.5" y="2.5" width="4" height="4" rx="0.5" />
      <rect x="2.5" y="9.5" width="4" height="4" rx="0.5" />
      <path d="M9.5 9.5h2v2h-2z" />
      <path d="M13.5 9.5v4h-4" />
    </BaseIcon>
  );
}

export function IconWifi(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M2.5 6.5a8 8 0 0 1 11 0" />
      <path d="M5 9a4.5 4.5 0 0 1 6 0" />
      <circle cx="8" cy="12" r="0.75" fill="currentColor" />
    </BaseIcon>
  );
}

export function IconLock(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </BaseIcon>
  );
}

export function IconClock(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3l2 1.2" />
    </BaseIcon>
  );
}

export function IconSettings(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9" />
    </BaseIcon>
  );
}

export function IconHelp(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M6.4 6.2a1.7 1.7 0 0 1 3.2.8c0 1.2-1.6 1.5-1.6 2.5" />
      <circle cx="8" cy="11.7" r="0.5" fill="currentColor" />
    </BaseIcon>
  );
}

export function IconSun(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="8" cy="8" r="2.75" />
      <path d="M8 2v1.2M8 12.8V14M2 8h1.2M12.8 8H14M3.8 3.8l.9.9M11.3 11.3l.9.9M12.2 3.8l-.9.9M4.7 11.3l-.9.9" />
    </BaseIcon>
  );
}

export function IconMoon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M12.8 9.8A5 5 0 0 1 6.2 3.2a5.2 5.2 0 1 0 6.6 6.6z" />
    </BaseIcon>
  );
}

export function IconMonitor(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2" y="2.5" width="12" height="8.5" rx="1" />
      <path d="M5.5 13.5h5M8 11v2.5" />
    </BaseIcon>
  );
}

export function IconAlert(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M8 2.5 14 13H2L8 2.5z" />
      <path d="M8 6.5v3" />
      <circle cx="8" cy="11.2" r="0.5" fill="currentColor" />
    </BaseIcon>
  );
}

export function IconRefresh(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
      <path d="M13.5 2.5v3h-3" />
    </BaseIcon>
  );
}

export function IconLink(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M6.5 9.5 9.5 6.5" />
      <path d="M9 11l-1.5 1.5a2.5 2.5 0 0 1-3.5-3.5L5.5 7.5" />
      <path d="M7 5l1.5-1.5a2.5 2.5 0 0 1 3.5 3.5L10.5 8.5" />
    </BaseIcon>
  );
}

export function IconDevices(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2" y="3.5" width="8.5" height="6.5" rx="1" />
      <path d="M4.5 12h4" />
      <rect x="10" y="6.5" width="4" height="7" rx="0.8" />
    </BaseIcon>
  );
}

export function IconUpload(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M8 10.5V3" />
      <path d="M4.5 6.5 8 3l3.5 3.5" />
      <path d="M2.5 11.5v1.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.5" />
    </BaseIcon>
  );
}

export function IconDownload(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M8 3v7.5" />
      <path d="M4.5 7 8 10.5 11.5 7" />
      <path d="M2.5 11.5v1.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.5" />
    </BaseIcon>
  );
}

export function IconHome(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M2.5 7.5 8 3l5.5 4.5" />
      <path d="M4 6.5V13h8V6.5" />
    </BaseIcon>
  );
}
