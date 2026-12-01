/**
 * Content Studio: AI-powered content generation with per-platform previews.
 */

import { useState } from 'react';
import { Card, CardTitle, CardContent, Input, Button } from './ui';
import { api } from '../api';
import { t } from '../i18n';
import { Platform } from '../types';

type Locale = 'en' | 'ar' | 'fr' | 'de';

const PLATFORM_LABELS: Record<Platform, string> = {
  x: 'X / Twitter',
  facebook: 'Facebook Page',
  pinterest: 'Pinterest',
};

export default function ContentStudio({ locale }: { locale: Locale }) {
  const [topic, setTopic] = useState('');
  const [brandVoice, setBrandVoice] = useState('');
  const [result, setResult] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [providerId, setProviderId] = useState<string>(
    (typeof localStorage !== 'undefined' && localStorage.getItem('sap_default_provider')) || '',
  );

  const platforms: Platform[] = ['x', 'facebook', 'pinterest'];

  const generate = async (type: 'ideas' | 'caption' | 'hashtags' | 'image-prompt' | 'publish-times') => {
    if (!topic) { setError('Please enter a topic.'); return; }
    setLoading(true);
    setError(null);
    try {
      const res = await api.ai.generate({
        type,
        topic,
        platform: type === 'caption' || type === 'hashtags' || type === 'image-prompt' || type === 'publish-times' ? 'x' : 'x',
        locale,
        brandVoice: brandVoice || undefined,
        providerId: providerId || undefined,
      });
      setResult(res.result.text);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const generateAll = async () => {
    if (!topic) { setError('Please enter a topic.'); return; }
    setLoading(true);
    setError(null);
    try {
      const res = await api.ai.adapt({
        article: topic,
        locale,
        brandVoice: brandVoice || undefined,
        providerId: providerId || undefined,
      });
      setResult(res.result.text);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardTitle>{t(locale, 'contentStudio')}</CardTitle>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Input
              label={t(locale, 'topic') ?? 'Topic'}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="e.g. New product launch"
            />
            <Input
              label={t(locale, 'brandVoice') ?? 'Brand voice'}
              value={brandVoice}
              onChange={(e) => setBrandVoice(e.target.value)}
              placeholder="e.g. friendly, professional"
            />
            <div className="flex items-end">
              <Button onClick={() => generateAll()}>
                {t(locale, 'aiGenerate')}
              </Button>
            </div>
            <Input
              label="Provider"
              value={providerId}
              onChange={(e) => setProviderId(e.target.value)}
              placeholder="openai | anthropic | gemini"
            />
          </div>

          {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}
          {loading && <div className="p-3 text-gray-500">{t(locale, 'loading')}</div>}

          <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
            <CardTitle className="text-sm font-semibold text-gray-600 mb-3">Generated content</CardTitle>
            <div className="prose prose-sm max-w-none whitespace-pre-wrap text-gray-800">{result || '—'}</div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {['ideas', 'caption', 'hashtags', 'image-prompt', 'publish-times'].map((type) => (
              <Button
                key={type}
                variant="secondary"
                onClick={() => generate(type as any)}
                disabled={loading || !topic}
              >
                {type}
              </Button>
            ))}
          </div>

          <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
            {platforms.map((p) => (
              <Card key={p} className="p-4">
                <div className="text-xs font-semibold text-gray-500 uppercase mb-2">{PLATFORM_LABELS[p]}</div>
                <div className="bg-gray-100 rounded p-3 text-sm text-gray-700 min-h-[120px]">
                  {result ? `Preview for ${PLATFORM_LABELS[p]} (platform-adapted copy will appear here)` : '—'}
                </div>
              </Card>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
