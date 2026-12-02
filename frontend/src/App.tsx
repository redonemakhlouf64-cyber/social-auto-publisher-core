import { useState, useEffect } from 'react';
import { Locale } from './i18n';
import { getApiKey, setUnauthorizedHandler } from './api';
import Layout from './components/Layout';
import Overview from './components/Overview';
import ContentStudio from './components/ContentStudio';
import Calendar from './components/Calendar';
import Accounts from './components/Accounts';
import Queue from './components/Queue';
import Analytics from './components/Analytics';
import Settings from './components/Settings';
import ApiKeyGate from './components/ApiKeyGate';
import Composer from './components/Composer';
import DeliveryMonitor from './components/DeliveryMonitor';
import BrowserBridge from './components/BrowserBridge';
import ApiDocs from './components/ApiDocs';

type View = 'overview' | 'composer' | 'studio' | 'calendar' | 'accounts' | 'deliveries' | 'queue' | 'browser' | 'analytics' | 'api' | 'settings';

export default function App() {
  const [view, setView] = useState<View>('overview');
  const [locale, setLocale] = useState<Locale>('en');
  const [dir, setDir] = useState<'ltr' | 'rtl'>('ltr');
  const [apiKeySet, setApiKeySet] = useState(Boolean(getApiKey()));

  useEffect(() => {
    document.documentElement.dir = dir;
    document.documentElement.lang = locale;
  }, [locale, dir]);

  // If a stored key stops working, drop back to the setup gate instead of
  // leaving every page stuck on an "Unauthorized" error.
  useEffect(() => {
    setUnauthorizedHandler(() => setApiKeySet(false));
    return () => setUnauthorizedHandler(null);
  }, []);

  return (
    <div className="min-h-screen bg-gray-50" dir={dir} lang={locale}>
      <Layout
        view={view}
        setView={setView}
        locale={locale}
        setLocale={setLocale}
        setDir={setDir}
        apiKeySet={apiKeySet}
      >
        {!apiKeySet ? (
          <ApiKeyGate locale={locale} onAuthenticated={() => setApiKeySet(true)} />
        ) : (
          <>
            {view === 'overview' && <Overview locale={locale} />}
            {view === 'composer' && <Composer locale={locale} />}
            {view === 'studio' && <ContentStudio locale={locale} />}
            {view === 'calendar' && <Calendar locale={locale} />}
            {view === 'accounts' && <Accounts locale={locale} />}
            {view === 'deliveries' && <DeliveryMonitor locale={locale} />}
            {view === 'queue' && <Queue locale={locale} />}
            {view === 'browser' && <BrowserBridge locale={locale} />}
            {view === 'api' && <ApiDocs locale={locale} />}
            {view === 'analytics' && <Analytics locale={locale} />}
            {view === 'settings' && <Settings locale={locale} onApiKeyChange={setApiKeySet} />}
          </>
        )}
      </Layout>
    </div>
  );
}
