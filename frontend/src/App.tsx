import { useState, useEffect } from 'react';
import { Locale } from './i18n';
import { adminAuth, clearApiKey, getApiKey, setSessionAuthPreferred, setUnauthorizedHandler } from './api';
import Layout from './components/Layout';
import Overview from './components/Overview';
import ContentStudio from './components/ContentStudio';
import Calendar from './components/Calendar';
import Accounts from './components/Accounts';
import Queue from './components/Queue';
import Analytics from './components/Analytics';
import Settings from './components/Settings';
import ApiKeyGate from './components/ApiKeyGate';
import AdminLogin from './components/AdminLogin';
import AdminSetup from './components/AdminSetup';
import Composer from './components/Composer';
import DeliveryMonitor from './components/DeliveryMonitor';
import BrowserBridge from './components/BrowserBridge';
import ApiDocs from './components/ApiDocs';

type View = 'overview' | 'composer' | 'studio' | 'calendar' | 'accounts' | 'deliveries' | 'queue' | 'browser' | 'analytics' | 'api' | 'settings';
type AuthMode = 'checking' | 'ready' | 'login' | 'setup' | 'apikey';
type AuthMethod = 'session' | 'api-key';

export default function App() {
  const [view, setView] = useState<View>('overview');
  const [locale, setLocale] = useState<Locale>('en');
  const [dir, setDir] = useState<'ltr' | 'rtl'>('ltr');
  const [authMode, setAuthMode] = useState<AuthMode>('checking');
  const [authMethod, setAuthMethod] = useState<AuthMethod>('session');
  const [passwordConfigured, setPasswordConfigured] = useState(false);

  useEffect(() => {
    document.documentElement.dir = dir;
    document.documentElement.lang = locale;
  }, [locale, dir]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const status = await adminAuth.session();
        if (cancelled) return;
        setPasswordConfigured(status.passwordConfigured);
        if (status.authenticated) {
          setSessionAuthPreferred(true);
          setAuthMethod('session');
          setAuthMode('ready');
        } else if (getApiKey()) {
          setAuthMode('apikey');
        } else {
          setAuthMode(status.passwordConfigured ? 'login' : 'setup');
        }
      } catch {
        if (!cancelled) setAuthMode(getApiKey() ? 'apikey' : 'login');
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // If a session expires or a stored key stops working, return to a sign-in
  // screen instead of leaving every page stuck on an "Unauthorized" error.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setSessionAuthPreferred(false);
      setAuthMode((current) => {
        if (current !== 'ready') return current;
        return getApiKey() ? 'apikey' : 'login';
      });
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const authenticated = (method: AuthMethod) => {
    setSessionAuthPreferred(method === 'session');
    setAuthMethod(method);
    setAuthMode('ready');
  };

  const logout = async () => {
    try {
      await adminAuth.logout();
    } catch {
      // Local sign-out still clears the fallback key and UI state.
    }
    setSessionAuthPreferred(false);
    clearApiKey();
    setAuthMethod('session');
    setAuthMode(passwordConfigured ? 'login' : 'setup');
  };

  return (
    <div className="min-h-screen bg-gray-50" dir={dir} lang={locale}>
      <Layout
        view={view}
        setView={setView}
        locale={locale}
        setLocale={setLocale}
        setDir={setDir}
        apiKeySet={authMode === 'ready' && authMethod === 'api-key'}
        authMethod={authMode === 'ready' ? authMethod : null}
        onLogout={authMode === 'ready' ? logout : undefined}
      >
        {authMode === 'checking' ? (
          <div className="p-6 text-sm text-gray-500">Checking authentication…</div>
        ) : authMode === 'login' ? (
          <AdminLogin
            onAuthenticated={() => authenticated('session')}
            onUseApiKey={() => setAuthMode('apikey')}
          />
        ) : authMode === 'setup' ? (
          <AdminSetup
            onAuthenticated={() => {
              setPasswordConfigured(true);
              authenticated('session');
            }}
            onUseApiKey={() => setAuthMode('apikey')}
          />
        ) : authMode === 'apikey' ? (
          <ApiKeyGate
            locale={locale}
            onAuthenticated={() => authenticated('api-key')}
            onUsePassword={() => setAuthMode(passwordConfigured ? 'login' : 'setup')}
          />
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
            {view === 'settings' && (
              <Settings
                locale={locale}
                onApiKeyChange={(set) => {
                  if (set) authenticated('api-key');
                  else if (authMethod === 'api-key') setAuthMode(passwordConfigured ? 'login' : 'setup');
                }}
              />
            )}
          </>
        )}
      </Layout>
    </div>
  );
}
