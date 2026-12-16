import 'dotenv/config';
import express from 'express';
import Stripe from 'stripe';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLicence, getLicence, setActiveBySubscription, usedToday, addUse } from './db.js';
import { generate } from './ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 20);
const APP_NAME = process.env.APP_NAME || 'AI Ladder Lab';
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

const app = express();
app.set('trust proxy', 1);

// ---------- Stripe webhook (must read the raw body, so it comes before express.json) ----------
app.post('/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe) return res.sendStatus(503);
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (e) {
    console.error('Webhook signature failed:', e.message);
    return res.status(400).send('Bad signature');
  }
  try {
    const o = event.data.object;
    switch (event.type) {
      case 'checkout.session.completed':
        if (o.payment_status === 'paid' || o.mode === 'subscription') {
          createLicence({
            email: o.customer_details?.email,
            customer: o.customer,
            subscription: o.subscription,
            session: o.id,
          });
        }
        break;
      case 'customer.subscription.deleted':
        setActiveBySubscription(o.id, false);
        break;
      case 'customer.subscription.updated':
        setActiveBySubscription(o.id, ['active', 'trialing', 'past_due'].includes(o.status));
        break;
    }
    res.json({ received: true });
  } catch (e) {
    console.error('Webhook handling error:', e);
    res.sendStatus(500);
  }
});

app.use(express.json({ limit: '200kb' }));

// ---------- simple per-IP rate limit ----------
const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const now = Date.now(), k = req.ip + req.path;
    const h = (hits.get(k) || []).filter((t) => now - t < windowMs);
    if (h.length >= max) return res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
    h.push(now); hits.set(k, h); next();
  };
}

// ---------- public config for pages ----------
app.get('/api/config', (req, res) => res.json({
  appName: APP_NAME,
  price: process.env.PRICE_LABEL || '',
  dailyLimit: DAILY_LIMIT,
  businessName: process.env.BUSINESS_NAME || '',
  abn: process.env.ABN || '',
  contactEmail: process.env.CONTACT_EMAIL || '',
  refundDays: process.env.REFUND_DAYS || '14',
  updated: process.env.POLICIES_UPDATED || '16 December 2026',
}));

// ---------- buy ----------
app.post('/api/checkout', rateLimit(10, 60_000), async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Payments are not set up yet.' });
  try {
    const price = await stripe.prices.retrieve(process.env.STRIPE_PRICE_ID);
    const session = await stripe.checkout.sessions.create({
      mode: price.recurring ? 'subscription' : 'payment',
      line_items: [{ price: price.id, quantity: 1 }],
      allow_promotion_codes: true,
      custom_text: { submit: { message: `By paying you agree to our Terms (${BASE_URL}/terms) and Refund policy (${BASE_URL}/refunds).` } },
      success_url: `${BASE_URL}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${BASE_URL}/`,
    });
    res.json({ url: session.url });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Could not start checkout.' });
  }
});

// After payment Stripe sends the buyer here; we show their key.
app.get('/api/session-key', rateLimit(20, 60_000), async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Payments are not set up yet.' });
  try {
    const s = await stripe.checkout.sessions.retrieve(String(req.query.session_id || ''));
    const paid = s.payment_status === 'paid' || (s.mode === 'subscription' && s.status === 'complete');
    if (!paid) return res.status(402).json({ error: 'Payment not complete yet.' });
    const lic = createLicence({ email: s.customer_details?.email, customer: s.customer, subscription: s.subscription, session: s.id });
    res.json({ key: lic.key, email: lic.email });
  } catch (e) {
    res.status(404).json({ error: 'We could not find that purchase.' });
  }
});

// Customers manage or cancel their subscription in Stripe's own portal.
app.post('/api/portal', rateLimit(10, 60_000), async (req, res) => {
  const lic = getLicence(req.body?.key);
  if (!stripe || !lic?.stripe_customer) return res.status(404).json({ error: 'No subscription found for this key.' });
  const p = await stripe.billingPortal.sessions.create({ customer: lic.stripe_customer, return_url: `${BASE_URL}/app` });
  res.json({ url: p.url });
});

// ---------- the tool ----------
app.post('/api/check-key', rateLimit(30, 60_000), (req, res) => {
  const lic = getLicence(req.body?.key);
  if (!lic) return res.status(404).json({ error: 'That key was not found.' });
  if (!lic.active) return res.status(403).json({ error: 'This key is no longer active.' });
  res.json({ ok: true, left: Math.max(0, DAILY_LIMIT - usedToday(lic.key)), limit: DAILY_LIMIT });
});

app.post('/api/generate', rateLimit(8, 60_000), async (req, res) => {
  const { key, src, aud, voice, cta } = req.body || {};
  const lic = getLicence(key);
  if (!lic) return res.status(401).json({ error: 'Enter a valid licence key.' });
  if (!lic.active) return res.status(403).json({ error: 'This key is no longer active.' });
  if (usedToday(lic.key) >= DAILY_LIMIT) return res.status(429).json({ error: `You've used today's ${DAILY_LIMIT} generations. More tomorrow.` });
  const text = String(src || '').trim();
  if (text.length < 3) return res.status(400).json({ error: 'Type a topic or paste some text first.' });
  try {
    const out = process.env.MOCK_AI === '1' ? mock() : await generate({
      src: text,
      aud: String(aud || 'a general audience').slice(0, 200),
      voice: String(voice || 'Friendly').slice(0, 60),
      cta: String(cta || '').slice(0, 200),
    });
    addUse(lic.key);
    res.json({ result: out, left: Math.max(0, DAILY_LIMIT - usedToday(lic.key)) });
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: 'The writer had a hiccup. Try again.' });
  }
});

function mock() {
  return {
    hook_post: 'Sample hook post. Set MOCK_AI=0 and add your AI key to get real posts.',
    ladder: ['Sample comment 1', 'Sample comment 2', 'Sample comment 3', 'Sample comment 4', 'Sample comment 5 with the call to action'],
    x_thread: ['Sample tweet 1', 'Sample tweet 2', 'Sample tweet 3'],
    whiteboard: { title: 'Three steps to start', points: ['Pick one skill', 'Film it once', 'Post every day'] },
    news: { kicker: 'NEW', headline: 'The simple way to post every day without burning out', sub: 'Three steps anyone can start today' },
    script: { hook: 'Sample hook', body: 'Sample body', cta: 'Sample close', on_screen: ['Caption one', 'Caption two'] },
    image_prompt: 'Sample photo prompt',
    next_ideas: ['Idea one', 'Idea two', 'Idea three', 'Idea four', 'Idea five'],
  };
}

// ---------- pages ----------
// Fill the product name into page titles on the server, so link previews show it too.
import fs from 'node:fs';
const PUB = path.join(__dirname, 'public');
const PAGES = { '/': 'index.html', '/app': 'app.html', '/success': 'success.html', '/terms': 'terms.html', '/privacy': 'privacy.html', '/refunds': 'refunds.html' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
app.get(Object.keys(PAGES).concat(Object.values(PAGES).map((f) => '/' + f)), (req, res) => {
  const file = PAGES[req.path] || req.path.slice(1);
  const html = fs.readFileSync(path.join(PUB, file), 'utf8').replaceAll('{app}', esc(APP_NAME));
  res.type('html').send(html);
});
app.use(express.static(PUB, { extensions: ['html'] }));
app.get('/health', (req, res) => res.send('ok'));

app.listen(PORT, () => console.log(`${APP_NAME} running on ${BASE_URL} (port ${PORT})`));
