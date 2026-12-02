/**
 * Settings: AI provider, API key, timezone, language, publishing preferences.
 */

import { useState } from 'react';
import { Card, CardTitle, CardContent, Input, Textarea, Button } from './ui';
import { api, setApiKey, getApiKey, verifyApiKey } from '../api';
import { t } from '../i18n';
import { Locale } from '../i18n';

const DEFAULT_PROVIDER_KEY = 'sap_default_provider';
const BRAND_VOICE_KEY = 'sap_brand_voice';

export default function Settings({ locale, onApiKeyChange }: { locale: Locale; onApiKeyChange?: (set: boolean) => void }) {
  const [apiKey, setApiKeyState] = useState(getApiKey() ?? '');
  const [defaultProvider, setDefaultProviderState] = useState(
    (typeof localStorage !== 'undefined' && localStorage.getItem(DEFAULT_PROVIDER_KEY)) || 'openai',
  );
  const [timezone, setTimezone] = useState('UTC');
  const [brandVoice, setBrandVoiceState] = useState(
    (typeof localStorage !== 'undefined' && localStorage.getItem(BRAND_VOICE_KEY)) || '',
  );
  const [providers, setProviders] = useState<any>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [messageType, setMessageType] = useState<'success' | 'error'>('success');

  const setDefaultProvider = (value: string) => {
    setDefaultProviderState(value);
    if (typeof localStorage !== 'undefined') localStorage.setItem(DEFAULT_PROVIDER_KEY, value);
  };

  const setBrandVoice = (value: string) => {
    setBrandVoiceState(value);
    if (typeof localStorage !== 'undefined') localStorage.setItem(BRAND_VOICE_KEY, value);
  };

  const saveApiKey = async () => {
    const cleaned = apiKey.trim();
    if (!cleaned) {
      setMessage('Enter the Worker SAP_API_KEY.');
      setMessageType('error');
      return;
    }
    try {
      // Verify before persisting, and use an auth-only endpoint. Calling the
      // AI providers endpoint here would falsely fail when no AI key is set.
      await verifyApiKey(cleaned);
      setApiKey(cleaned);
      setApiKeyState(cleaned);
      onApiKeyChange?.(true);
      setMessage('API key saved and verified.');
      setMessageType('success');
      try {
        setProviders(await api.ai.providers());
      } catch {
        setProviders(null);
      }
    } catch (err: any) {
      setMessage(err.message);
      setMessageType('error');
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardTitle>{t(locale, 'settings')}</CardTitle>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Input
              label={t(locale, 'apiKey')}
              value={apiKey}
              onChange={(e) => setApiKeyState(e.target.value)}
              placeholder="sap_live_..."
            />
            <div className="flex items-end">
              <Button onClick={saveApiKey} disabled={!apiKey}>
                {t(locale, 'save')}
              </Button>
            </div>
          </div>

          {message && (
            <div className={`p-3 rounded-lg ${messageType === 'success' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
              {message}
            </div>
          )}

          <Input
            label={t(locale, 'timezone')}
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            placeholder="UTC"
          />
          <Textarea
            id="brand-voice"
            label={t(locale, 'brandVoice')}
            value={brandVoice}
            onChange={(e) => setBrandVoice(e.target.value)}
            rows={3}
            placeholder="e.g. friendly, concise"
          />

          <div className="space-y-1">
            <label htmlFor="default-provider" className="text-sm font-medium text-gray-700">
              Default AI provider
            </label>
            <select
              id="default-provider"
              value={defaultProvider}
              onChange={(e) => setDefaultProvider(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
            >
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic</option>
              <option value="gemini">Google Gemini</option>
            </select>
          </div>

          <div className="pt-2">
            <span className="text-sm font-medium text-gray-700">AI providers</span>
            {providers ? (
              <div className="mt-2 space-y-1 text-sm">
                {providers.providers.map((p: any) => (
                  <div key={p.id} className="flex items-center justify-between p-2 bg-gray-50 rounded">
                    <span>{p.name}</span>
                    <span className={`text-xs ${p.configured ? 'text-green-600' : 'text-gray-400'}`}>
                      {p.configured ? 'Configured' : 'Not configured'}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500 mt-2">Fetch providers after saving the API key.</p>
            )}
          </div>

          <p className="text-xs text-gray-500 mt-2">
            AI generation fails loudly if no provider is configured. Set at least one of: OpenAI, Anthropic, Gemini.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
