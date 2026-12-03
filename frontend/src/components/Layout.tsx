import { useState } from 'react';
import {
  LayoutDashboard, Edit3, Calendar, Users, Clock, BarChart, Settings as SettingsIcon,
  Menu, X, Shield, Send, Activity, Globe, BookOpen, LogOut,
} from 'lucide-react';
import { t, LOCALE_NAMES, Locale } from '../i18n';

type View = 'overview' | 'composer' | 'studio' | 'calendar' | 'accounts' | 'deliveries' | 'queue' | 'browser' | 'analytics' | 'api' | 'settings';

type Props = {
  children: React.ReactNode;
  view: View;
  setView: (v: View) => void;
  locale: Locale;
  setLocale: (l: Locale) => void;
  setDir: (d: 'ltr' | 'rtl') => void;
  apiKeySet: boolean;
  authMethod: 'session' | 'api-key' | null;
  onLogout?: () => void;
};

const ICONS: Record<View, any> = {
  overview: LayoutDashboard,
  composer: Send,
  studio: Edit3,
  calendar: Calendar,
  accounts: Users,
  deliveries: Activity,
  queue: Clock,
  browser: Globe,
  analytics: BarChart,
  api: BookOpen,
  settings: SettingsIcon,
};

const LABELS: Record<View, string> = {
  overview: 'overview',
  composer: 'composer',
  studio: 'contentStudio',
  calendar: 'calendar',
  accounts: 'accounts',
  deliveries: 'deliveryMonitor',
  queue: 'queue',
  browser: 'browserBridge',
  analytics: 'analytics',
  api: 'apiDocs',
  settings: 'settings',
};

export default function Layout({
  children,
  view,
  setView,
  locale,
  setLocale,
  setDir,
  apiKeySet,
  authMethod,
  onLogout,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);

  const handleLocale = (l: Locale) => {
    setLocale(l);
    setDir(l === 'ar' ? 'rtl' : 'ltr');
  };

  return (
    <div className="flex h-screen flex-col lg:flex-row overflow-hidden">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-20 w-64 bg-white border-r border-gray-200 transform transition-transform duration-200 lg:relative lg:translate-x-0 ${
          menuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
        dir={locale === 'ar' ? 'rtl' : 'ltr'}
      >
        <div className="flex h-16 items-center justify-between px-4 border-b border-gray-200">
          <span className="font-semibold text-gray-900">SAP</span>
          <button
            onClick={() => setMenuOpen(false)}
            className="lg:hidden p-1 rounded-md text-gray-400 hover:bg-gray-100"
            aria-label="Close menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <nav className="px-2 space-y-1">
          {Object.entries(LABELS).map(([key, labelKey]) => {
            const Icon = ICONS[key as View];
            return (
              <button
                key={key}
                onClick={() => {
                  setView(key as View);
                  setMenuOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition ${
                  view === key
                    ? 'bg-blue-600 text-white'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                <Icon className="h-5 w-5" />
                {t(locale, labelKey)}
              </button>
            );
          })}
        </nav>
        <div className="mt-auto p-4 border-t border-gray-200">
          <div className="text-xs text-gray-500 mb-3">{t(locale, 'language')}</div>
          <div className="space-y-1">
            {(['en', 'ar', 'fr', 'de'] as Locale[]).map((l) => (
              <button
                key={l}
                onClick={() => handleLocale(l)}
                className={`w-full flex items-center justify-between px-2 py-1.5 text-sm rounded ${
                  locale === l ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                <span>{LOCALE_NAMES[l]}</span>
                {locale === l && <span className="text-xs bg-blue-100 text-blue-700 px-1.5 rounded">✓</span>}
              </button>
            ))}
          </div>
          <button
            onClick={() => {
              setView('settings');
              setMenuOpen(false);
            }}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-gray-600 hover:bg-gray-100"
          >
            <SettingsIcon className="h-5 w-5" />
            {t(locale, 'settings')}
          </button>
        </div>
      </aside>

      {/* Sidebar backdrop (mobile) */}
      {!menuOpen ? null : (
        <div className="lg:hidden fixed inset-0 z-10 bg-black/40" onClick={() => setMenuOpen(false)} />
      )}

      {/* Mobile menu button */}
      <div className="lg:hidden flex items-center justify-between border-b border-gray-200 bg-white px-4 py-3">
        <button
          onClick={() => setMenuOpen(true)}
          className="p-2 rounded-md text-gray-600 hover:bg-gray-100"
          aria-label="Open menu"
        >
          <Menu className="h-5 w-5" />
        </button>
        <span className="font-semibold text-gray-900">SAP</span>
      </div>

      {/* Main content area shell */}
      <div className="flex-1 overflow-y-auto bg-gray-50">
        {/* Top bar */}
        <header className="sticky top-0 z-10 bg-white/80 backdrop-blur border-b border-gray-200 px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <span className="font-bold text-gray-900">{t(locale, 'appName')}</span>
            <span className="text-xs text-gray-500">· v1.0.0</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                setView('settings');
                setMenuOpen(false);
              }}
              className="p-2 rounded-md text-gray-600 hover:bg-gray-100 lg:hidden"
              aria-label="Settings"
            >
              <SettingsIcon className="h-5 w-5" />
            </button>
            <div className="hidden lg:flex items-center gap-2 px-3 py-1.5 bg-white border border-gray-200 rounded-md">
              <Shield className="h-3 w-3 text-green-600" />
              <span className="text-xs text-gray-600">
                {authMethod === 'session'
                  ? 'Owner session'
                  : apiKeySet
                    ? 'API key'
                    : 'Signed out'}
              </span>
              {onLogout && (
                <button
                  onClick={onLogout}
                  className="ml-2 inline-flex items-center gap-1 text-xs text-gray-600 hover:text-red-700"
                  title="Sign out"
                >
                  <LogOut className="h-3 w-3" /> Sign out
                </button>
              )}
            </div>
          </div>
        </header>
        <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {children}
        </main>
      </div>
    </div>
  );
}
