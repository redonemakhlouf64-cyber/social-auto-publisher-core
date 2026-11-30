/**
 * Settings: AI provider, API key, timezone, language, publishing preferences.
 */

import { useState } from 'react';
import { Card, CardTitle, CardContent, Input, Textarea, Button } from './ui';
import { api, setApiKey, getApiKey } from '../api';
import { t } from '../i18n';
import { Locale } from '../i18n';

export default function Settings({ locale }: { locale: Locale }) {
  const [apiKey, setApiKeyState] = useState(getApiKey() ?? '');
  const [defaultProvider, setDefaultProvider] = useState('openai');
  const [timezone, setTimezone] = useState('UTC');
  const [brandVoice, setBrandVoice] = useState('');
  [defaultProvider, timezone, brandVoice];
  const [providers, setProviders] = useState<any>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [messageType, setMessageType] = useState<'success' | 'error'>('success');

  const saveApiKey = async () => {
    if (!apiKey) return;
    setApiKey(apiKey);
    try {
      const p = await api.ai.providers();
      setProviders(p);
      setMessage('API key saved.');
      setMessageType('success');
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
          <Input
            label={t(locale, 'brandVoice')}
            value={brandVoice}
            onChange={(e) => setBrandVoice(e.target.value)}
            placeholder="e.g. friendly, concise"
          />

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
