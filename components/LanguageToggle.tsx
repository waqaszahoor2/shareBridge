'use client';

import {
  LANGUAGE_OPTIONS,
  isLanguage,
  saveLanguage,
  useLanguage,
  type Language
} from '@/lib/client/i18n';

export default function LanguageToggle() {
  const { language, t } = useLanguage();
  return (
    <label className="languageToggle">
      <span className="srOnly">{t('language')}</span>
      <select
        aria-label={t('language')}
        value={language}
        onChange={(event) => {
          const next = event.target.value;
          if (isLanguage(next)) saveLanguage(next as Language);
        }}
      >
        {LANGUAGE_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
