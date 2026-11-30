import { describe, it, expect } from 'vitest';
import { t, LOCALE_NAMES, LOCALE_DIR } from './i18n';

describe('i18n', () => {
  it('returns English by default', () => {
    expect(t('en', 'appName')).toBe('Social Auto Publisher');
    expect(t('en', 'overview')).toBe('Overview');
  });

  it('returns Arabic translations', () => {
    expect(t('ar', 'appName')).toBe('الناشر التلقائي للتواصل الاجتماعي');
    expect(t('ar', 'overview')).toBe('نظرة عامة');
  });

  it('falls back to English for missing keys', () => {
    expect(t('ar', 'doesNotExist')).toBe('doesNotExist');
  });

  it('locale names and directions', () => {
    expect(LOCALE_NAMES.ar).toBe('العربية');
    expect(LOCALE_DIR.ar).toBe('rtl');
    expect(LOCALE_DIR.en).toBe('ltr');
  });

  it('supports all four locales', () => {
    for (const loc of ['en', 'ar', 'fr', 'de'] as const) {
      expect(typeof t(loc, 'appName')).toBe('string');
      expect(t(loc, 'appName').length).toBeGreaterThan(0);
    }
  });
});
