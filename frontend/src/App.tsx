import { useState, useEffect } from 'react';
import { t, LOCALE_NAMES, LOCALE_DIR, Locale } from './i18n';
import { api } from './api';
import Layout from './components/Layout';
import Overview from './components/Overview';
import ContentStudio from './components/ContentStudio';
import Calendar from './components/Calendar';
import Accounts from './components/Accounts';
import Queue from './components/Queue';
import Analytics from './components/Analytics';
import Settings from './components/Settings';

type View = 'overview' | 'studio' | 'calendar' | 'accounts' | 'queue' | 'analytics' | 'settings';

const VIEWS: Record<View, string> = {
  overview: 'overview',
  studio: 'contentStudio',
  calendar: 'calendar',
  accounts: 'accounts',
  queue: 'queue',
  analytics: 'analytics',
  settings: 'settings',
};

export default function App() {
  const [view, setView] = useState<View>('overview');
  const [locale, setLocale] = useState<Locale>('en');
  const [dir, setDir] = useState<'ltr' | 'rtl'>('ltr');
  const [apiKeySet, setApiKeySet] = useState(Boolean(api.getApiKey()));

  useEffect(() => {
    document.documentElement.dir = dir;
    document.documentElement.lang = locale;
  }, [locale, dir]);

  return (
    <div className="min-h-screen bg-gray-50" dir={dir} lang={locale}>
      <Layout
        view={view}
        setView={setView}
        locale={locale}
        setLocale={setLocale}
        setDir={setDir}
        apiKeySet={apiKeySet}
        setApiKeySet={setApiKeySet}
      />
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {view === 'overview' && <Overview />}
        {view === 'studio' && <ContentStudio />}
        {view === 'calendar' && <Calendar />}
        {view === 'accounts' && <Accounts />}
        {view === 'queue' && <Queue />}
        {view === 'analytics' && <Analytics />}
        {view === 'settings' && <Settings />}
      </main>
    </div>
  );
}
