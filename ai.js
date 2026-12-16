// Calls your AI provider (Anthropic or OpenAI), using the key saved on the /setup page.
import { cfg } from './config.js';

export function buildPrompt({ src, aud, voice, cta }) {
  return `You are an expert social media copywriter. Turn the SOURCE below into content for this audience: ${aud}.
Voice: ${voice}. Use the spelling and everyday language the audience would use. Max 3 hashtags where natural, max 2 emojis per post, no made-up statistics, no income claims or guarantees.
${cta ? `Call to action to use: ${cta}` : 'Write a soft, natural call to action (e.g. invite a comment).'}

If the SOURCE is only a short topic or idea, create original, genuinely useful content about it (practical tips, a clear angle, no invented facts or statistics).

Return ONLY a JSON object with exactly these keys:
{
 "hook_post": "Facebook post, 60-120 words, first line is a scroll-stopping hook, ends teasing that the details are in the comments",
 "ladder": ["5 follow-up comments the creator posts under their own post, each 25-70 words, each delivers one step or insight from the source, the last one carries the call to action"],
 "x_thread": ["6-8 tweets, each under 270 characters, tweet 1 is the hook, last is the call to action"],
 "whiteboard": {"title": "max 6 words", "points": ["3-5 short points, max 6 words each"]},
 "news": {"kicker": "1-2 words e.g. NEW or JUST IN", "headline": "max 10 words, newsy, true to the source", "sub": "max 14 words"},
 "script": {"hook": "first 3 seconds, spoken", "body": "about 110 words spoken", "cta": "spoken close", "on_screen": ["3-5 short caption overlays"]},
 "image_prompt": "a prompt for an AI image generator for a matching scroll-stopping photo, no text in the image",
 "next_ideas": ["5 fresh post ideas on related angles for this audience, one line each"]
}

SOURCE:
"""${src.slice(0, 24000)}"""`;
}

function parseJson(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('AI did not return JSON');
  return JSON.parse(text.slice(a, b + 1));
}

async function call(prompt, maxTokens, json) {
  const provider = cfg('AI_PROVIDER').toLowerCase();
  if (provider === 'openai') {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg('OPENAI_API_KEY')}` },
      body: JSON.stringify({
        model: cfg('AI_MODEL') || 'gpt-4.1-mini',
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        max_completion_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!r.ok) throw new Error(`OpenAI said ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = await r.json();
    return j.choices[0].message.content;
  }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': cfg('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: cfg('AI_MODEL') || 'claude-sonnet-5-5', max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!r.ok) throw new Error(`Anthropic said ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  return j.content.map((c) => c.text || '').join('');
}

export async function generate(input) {
  return parseJson(await call(buildPrompt(input), 4000, true));
}

// Small, cheap call to check the key works.
export async function testAi() {
  const t = await call('Reply with just the word OK.', 10, false);
  return t.trim().slice(0, 20);
}
