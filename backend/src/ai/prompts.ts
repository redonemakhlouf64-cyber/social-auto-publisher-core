/**
 * Prompt templates for the AI content engine.
 * Each template produces platform-differentiated copy — the same idea is
 * expressed differently for X, Facebook Pages, and Pinterest.
 */

export type Locale = 'en' | 'ar' | 'fr' | 'de';

const LOCALE_LABEL: Record<Locale, string> = {
  en: 'English',
  ar: 'Arabic',
  fr: 'French',
  de: 'German',
};

function localeName(locale?: string | null): Locale {
  const l = (locale ?? 'en') as Locale;
  return LOCALE_LABEL[l] ? l : 'en';
}

/** System instruction emphasising brand voice and platform differentiation. */
export function systemPrompt(locale: Locale, brandVoice?: string | null): string {
  const voice = brandVoice ? `\nBrand voice: ${brandVoice}` : '';
  return `You are an expert social media copywriter. Write in ${LOCALE_LABEL[locale]}.${voice}
Rules:
- Never copy-paste the same text across platforms. Adapt tone, length, hashtags, and style to each network.
- X: short, punchy, 1-2 hashtags max, no fluff.
- Facebook Pages: warm, community-oriented, can be longer, 1-3 hashtags.
- Pinterest: inspirational, descriptive, discovery-focused, 3-5 hashtags, include a clear "title" for the pin.
- Include relevant hashtags but do not overdo it.
- Do not include emojis unless appropriate to the brand voice.
- Output ONLY the requested content, no meta-commentary.`;
}

/** Generate post ideas from a topic. */
export function postIdeas(topic: string, locale: Locale, brandVoice?: string | null): string {
  return `${systemPrompt(locale, brandVoice)}
Topic: ${topic}
Generate 5 distinct social media post ideas. For each idea, give:
1. A short title
2. A one-sentence angle
3. Which platform it fits best (X / Facebook Pages / Pinterest) and why.
Return as a numbered list in ${LOCALE_LABEL[locale]}.`;
}

/** Write a caption for a specific platform. */
export function writeCaption(input: {
  topic: string;
  platform: 'x' | 'facebook' | 'pinterest';
  locale: Locale;
  brandVoice?: string | null;
  imageDescription?: string | null;
}): string {
  const { topic, platform, locale, brandVoice, imageDescription } = input;
  const imgHint = imageDescription ? `\nThe post accompanies this image: ${imageDescription}` : '';
  return `${systemPrompt(locale, brandVoice)}
Write ONE ${platform} post about: ${topic}${imgHint}
Platform-specific guidance:
- ${platform === 'x' ? 'Max 280 characters. Punchy. 1-2 hashtags.' : platform === 'facebook' ? 'Community tone. 1-3 paragraphs OK. 1-3 hashtags.' : 'Inspirational title + description. 3-5 hashtags. Pinterest-friendly.'}
Output only the post text.`;
}

/** Rewrite existing content for a platform. */
export function rewriteContent(input: {
  original: string;
  platform: 'x' | 'facebook' | 'pinterest';
  locale: Locale;
  brandVoice?: string | null;
}): string {
  const { original, platform, locale, brandVoice } = input;
  return `${systemPrompt(locale, brandVoice)}
Rewrite the following content for ${platform}, keeping the meaning but changing the tone and length to suit the platform:
"${original}"
Output only the rewritten post text.`;
}

/** Adapt one article into three platform posts. */
export function adaptArticle(input: {
  article: string;
  locale: Locale;
  brandVoice?: string | null;
}): string {
  const { article, locale, brandVoice } = input;
  return `${systemPrompt(locale, brandVoice)}
Adapt the following article into THREE different social media posts — one for X, one for Facebook Pages, one for Pinterest. Each must be unique (not copies).
Article:
"${article}"

For each platform output:
### X
<post text>

### Facebook Pages
<post text>

### Pinterest
Title: <pin title>
Description: <pin description>

Output only the three posts, in ${LOCALE_LABEL[locale]}.`;
}

/** Generate hashtags. */
export function generateHashtags(input: {
  topic: string;
  platform: 'x' | 'facebook' | 'pinterest';
  locale: Locale;
  count?: number;
}): string {
  const { topic, platform, locale, count = 5 } = input;
  return `${systemPrompt(locale)}
Generate ${count} relevant hashtags for a ${platform} post about: ${topic}
- X: 1-2 hashtags
- Facebook: 1-3 hashtags
- Pinterest: 3-5 hashtags
Output only the hashtags, space-separated, in ${LOCALE_LABEL[locale]}.`;
}

/** Generate an image prompt. */
export function generateImagePrompt(input: {
  topic: string;
  platform: 'x' | 'facebook' | 'pinterest';
  locale: Locale;
  style?: string | null;
}): string {
  const { topic, platform, locale, style } = input;
  const styleHint = style ? `Style: ${style}.` : '';
  const spec = platform === 'pinterest' ? 'Vertical, high-quality, discovery-style image suitable for a Pinterest pin.'
    : platform === 'x' ? 'Square or slightly wide image suitable for an X post.'
    : 'Square image suitable for a Facebook post.';
  return `${systemPrompt(locale)}
Generate a detailed image generation prompt for a ${platform} post about: ${topic}
${styleHint} ${spec}
Output only the image prompt, in ${LOCALE_LABEL[locale]}.`;
}

/** Suggest publication times. */
export function suggestPublishTimes(input: {
  platform: 'x' | 'facebook' | 'pinterest';
  timezone: string;
  locale: Locale;
}): string {
  const { platform, timezone, locale } = input;
  return `${systemPrompt(locale)}
Suggest 3 optimal publication times tomorrow for a ${platform} post, in timezone ${timezone}.
Explain briefly why each time works for ${platform}'s audience.
Output only the times and reasons, in ${LOCALE_LABEL[locale]}.`;
}

/** Create a content calendar (7 days). */
export function createContentCalendar(input: {
  topic: string;
  platforms: ('x' | 'facebook' | 'pinterest')[];
  locale: Locale;
  brandVoice?: string | null;
}): string {
  const { topic, platforms, locale, brandVoice } = input;
  return `${systemPrompt(locale, brandVoice)}
Create a 7-day social media content calendar about: ${topic}
Platforms: ${platforms.join(', ')}.
For each day, give: date, platform, post idea, and suggested time. One post per day per platform max.
Output only the calendar, in ${LOCALE_LABEL[locale]}.`;
}
