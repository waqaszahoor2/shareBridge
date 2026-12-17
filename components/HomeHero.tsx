'use client';

import Link from 'next/link';
import { useLanguage } from '@/lib/client/i18n';
import { IconCheck, IconLock, IconQrCode } from './Icons';

export default function HomeHero() {
  const { t } = useLanguage();
  return (
    <div className="heroLeft">
      <h1>{t('homeTitle')}</h1>
      <p className="heroSubtitle">{t('homeSubtitle')}</p>
      <div className="heroCtaRow">
        <Link className="button buttonPrimary" href="/send">
          {t('startTransfer')}
        </Link>
        <Link className="button buttonGhost" href="/receive">
          <span>{t('receiveFiles')}</span>
        </Link>
      </div>
      <ul className="trustList" aria-label="Security and performance guarantees">
        <li>
          <IconLock />
          <span>{t('privateSecure')}</span>
        </li>
        <li>
          <IconCheck />
          <span>{t('simpleCode')}</span>
        </li>
        <li>
          <IconQrCode />
          <span>{t('worksAcross')}</span>
        </li>
      </ul>
    </div>
  );
}
