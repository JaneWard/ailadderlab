import 'dotenv/config';
import express from 'express';
import Stripe from 'stripe';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLicence, getLicence, setActiveBySubscription, usedToday, addUse } from './db.js';
import { generate, testAi } from './ai.js';
import { cfg, saveSettings, baseUrl, checkSetupCode } from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const dailyLimit = () => Number(cfg('DAILY_LIMIT') || 20);
const appName = () => cfg('APP_NAME');
const mockAi = () => cfg('MOCK_AI') === '1';
// Managed Payments (Stripe as merchant of record) needs a recent Stripe API version.
const STRIPE_API_VERSION = '2026-04-22.dahlia';
const managed = () => cfg('MANAGED_PAYMENTS') !== '0';
const TAX_CODE = 'txcd_10105002'; // AI as a Service, cloud based, business use (eligible for Managed Payments)

// Stripe client, rebuilt whenever the saved key changes.
let _stripe = null, _stripeKey = '';
function stripe() {
  const k = cfg('STRIPE_SECRET_KEY');
  if (!k) return null;
  if (k !== _stripeKey) { _stripe = new Stripe(k, { apiVersion: STRIPE_API_VERSION }); _stripeKey = k; }
  return _stripe;
}

const app = express();
app.set('trust proxy', 1);

// ---------- Stripe webhook (must read the raw body, so it comes before express.json) ----------
app.post('/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const s = stripe();
  if (!s) return res.sendStatus(503);
  let event;
  try {
    event = s.webhooks.constructEvent(req.body, req.headers['stripe-signature'], cfg('STRIPE_WEBHOOK_SECRET'));
  } catch (e) {
    console.error('Webhook signature failed:', e.message);
    return res.status(400).send('Bad signature');
  }
  try {
    const o = event.data.object;
    switch (event.type) {
      case 'checkout.session.completed':
        if (o.payment_status === 'paid' || o.mode === 'subscription') {
          createLicence({ email: o.customer_details?.email, customer: o.customer || o.customer_account, subscription: o.subscription, session: o.id });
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
  appName: appName(),
  price: cfg('PRICE_LABEL'),
  dailyLimit: dailyLimit(),
  businessName: cfg('BUSINESS_NAME'),
  abn: cfg('ABN'),
  contactEmail: cfg('CONTACT_EMAIL'),
  refundDays: cfg('REFUND_DAYS'),
  updated: cfg('POLICIES_UPDATED'),
}));

// ---------- buy ----------
app.post('/api/checkout', rateLimit(10, 60_000), async (req, res) => {
  const s = stripe();
  if (!s || !cfg('STRIPE_PRICE_ID')) return res.status(503).json({ error: 'Payments are not set up yet.' });
  try {
    const price = await s.prices.retrieve(cfg('STRIPE_PRICE_ID'));
    const B = baseUrl();
    const session = await s.checkout.sessions.create({
      mode: price.recurring ? 'subscription' : 'payment',
      line_items: [{ price: price.id, quantity: 1 }],
      allow_promotion_codes: true,
      ...(managed()
        ? { managed_payments: { enabled: true } }
        : { custom_text: { submit: { message: `By paying you agree to our Terms (${B}/terms) and Refund policy (${B}/refunds).` } } }),
      success_url: `${B}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${B}/`,
    });
    res.json({ url: session.url });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Could not start checkout.' });
  }
});

// After payment Stripe sends the buyer here; we show their key.
app.get('/api/session-key', rateLimit(20, 60_000), async (req, res) => {
  const s = stripe();
  if (!s) return res.status(503).json({ error: 'Payments are not set up yet.' });
  try {
    const cs = await s.checkout.sessions.retrieve(String(req.query.session_id || ''));
    const paid = cs.payment_status === 'paid' || (cs.mode === 'subscription' && cs.status === 'complete');
    if (!paid) return res.status(402).json({ error: 'Payment not complete yet.' });
    const lic = createLicence({ email: cs.customer_details?.email, customer: cs.customer || cs.customer_account, subscription: cs.subscription, session: cs.id });
    res.json({ key: lic.key, email: lic.email });
  } catch (e) {
    res.status(404).json({ error: 'We could not find that purchase.' });
  }
});

// Customers manage or cancel their subscription in Stripe's own portal.
app.post('/api/portal', rateLimit(10, 60_000), async (req, res) => {
  const s = stripe();
  const lic = getLicence(req.body?.key);
  if (!lic) return res.status(404).json({ error: 'That key was not found.' });
  // With Managed Payments, customers manage or cancel through Link, Stripe's checkout account.
  if (managed()) return res.json({ url: 'https://link.com' });
  if (!s || !lic.stripe_customer) return res.status(404).json({ error: 'No subscription found for this key.' });
  try {
    const p = await s.billingPortal.sessions.create({
      customer: lic.stripe_customer,
      return_url: `${baseUrl()}/app`,
      ...(cfg('STRIPE_PORTAL_ID') ? { configuration: cfg('STRIPE_PORTAL_ID') } : {}),
    });
    res.json({ url: p.url });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Could not open the subscription page. Please email us.' });
  }
});

// ---------- the tool ----------
app.post('/api/check-key', rateLimit(30, 60_000), (req, res) => {
  const lic = getLicence(req.body?.key);
  if (!lic) return res.status(404).json({ error: 'That key was not found.' });
  if (!lic.active) return res.status(403).json({ error: 'This key is no longer active.' });
  res.json({ ok: true, left: Math.max(0, dailyLimit() - usedToday(lic.key)), limit: dailyLimit() });
});

app.post('/api/generate', rateLimit(8, 60_000), async (req, res) => {
  const { key, src, aud, voice, cta } = req.body || {};
  const lic = getLicence(key);
  if (!lic) return res.status(401).json({ error: 'Enter a valid licence key.' });
  if (!lic.active) return res.status(403).json({ error: 'This key is no longer active.' });
  if (usedToday(lic.key) >= dailyLimit()) return res.status(429).json({ error: `You've used today's ${dailyLimit()} generations. More tomorrow.` });
  const text = String(src || '').trim();
  if (text.length < 3) return res.status(400).json({ error: 'Type a topic or paste some text first.' });
  try {
    const out = mockAi() ? mock() : await generate({
      src: text,
      aud: String(aud || 'a general audience').slice(0, 200),
      voice: String(voice || 'Friendly').slice(0, 60),
      cta: String(cta || '').slice(0, 200),
    });
    addUse(lic.key);
    res.json({ result: out, left: Math.max(0, dailyLimit() - usedToday(lic.key)) });
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: 'The writer had a hiccup. Try again.' });
  }
});

function mock() {
  return {
    hook_post: 'Sample hook post. Add your AI key on the setup page to get real posts.',
    ladder: ['Sample comment 1', 'Sample comment 2', 'Sample comment 3', 'Sample comment 4', 'Sample comment 5 with the call to action'],
    x_thread: ['Sample tweet 1', 'Sample tweet 2', 'Sample tweet 3'],
    whiteboard: { title: 'Three steps to start', points: ['Pick one skill', 'Film it once', 'Post every day'] },
    news: { kicker: 'NEW', headline: 'The simple way to post every day without burning out', sub: 'Three steps anyone can start today' },
    script: { hook: 'Sample hook', body: 'Sample body', cta: 'Sample close', on_screen: ['Caption one', 'Caption two'] },
    image_prompt: 'Sample photo prompt',
    next_ideas: ['Idea one', 'Idea two', 'Idea three', 'Idea four', 'Idea five'],
  };
}

// ---------- owner setup page (locked by a code made in the server console) ----------
const mask = (v) => (v ? `saved, ends in …${String(v).slice(-4)}` : '');
function setupStatus() {
  const sk = cfg('STRIPE_SECRET_KEY');
  return {
    BUSINESS_NAME: cfg('BUSINESS_NAME'), ABN: cfg('ABN'), CONTACT_EMAIL: cfg('CONTACT_EMAIL'),
    REFUND_DAYS: cfg('REFUND_DAYS'), DAILY_LIMIT: cfg('DAILY_LIMIT'),
    PRICE_AMOUNT: cfg('PRICE_AMOUNT'), PRICE_INTERVAL: cfg('PRICE_INTERVAL') || 'month',
    AI_PROVIDER: cfg('AI_PROVIDER'),
    MANAGED_PAYMENTS: managed() ? '1' : '0',
    ai_key: mask(cfg('AI_PROVIDER') === 'openai' ? cfg('OPENAI_API_KEY') : cfg('ANTHROPIC_API_KEY')),
    stripe_key: mask(sk),
    stripe_mode: sk ? (sk.includes('_test_') ? 'test' : 'live') : '',
    price_label: cfg('PRICE_LABEL'),
    ready: { ai: !mockAi() && !!(cfg('ANTHROPIC_API_KEY') || cfg('OPENAI_API_KEY')), payments: !!(sk && cfg('STRIPE_PRICE_ID') && cfg('STRIPE_WEBHOOK_SECRET')) },
  };
}

function guard(req, res) {
  const err = checkSetupCode(req.body?.code);
  if (err) { res.status(401).json({ error: err }); return false; }
  return true;
}

app.post('/api/setup/status', rateLimit(10, 60_000), (req, res) => {
  if (!guard(req, res)) return;
  res.json(setupStatus());
});

const priceLabel = (amount, interval) => {
  const n = Number(amount);
  const money = `$${Number.isInteger(n) ? n : n.toFixed(2)} AUD`;
  return interval === 'once' ? `${money} one-off` : `${money} a ${interval}`;
};

app.post('/api/setup/save', rateLimit(6, 60_000), async (req, res) => {
  if (!guard(req, res)) return;
  const f = req.body?.fields || {};
  const log = [];
  const clean = (v, n = 200) => String(v ?? '').trim().slice(0, n);

  // 1. Plain details
  const patch = {};
  for (const k of ['BUSINESS_NAME', 'ABN', 'CONTACT_EMAIL']) if (k in f) patch[k] = clean(f[k]) || null;
  if (f.REFUND_DAYS) patch.REFUND_DAYS = String(Math.max(0, Math.min(90, parseInt(f.REFUND_DAYS, 10) || 14)));
  if (f.DAILY_LIMIT) patch.DAILY_LIMIT = String(Math.max(1, Math.min(500, parseInt(f.DAILY_LIMIT, 10) || 20)));
  if (f.AI_PROVIDER === 'openai' || f.AI_PROVIDER === 'anthropic') patch.AI_PROVIDER = f.AI_PROVIDER;
  if ('MANAGED_PAYMENTS' in f) patch.MANAGED_PAYMENTS = f.MANAGED_PAYMENTS ? '1' : '0';
  const aiKey = clean(f.ai_key, 300);
  if (aiKey) patch[(patch.AI_PROVIDER || cfg('AI_PROVIDER')) === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'] = aiKey;
  const newStripeKey = clean(f.stripe_key, 300);
  const stripeKeyChanged = newStripeKey && newStripeKey !== cfg('STRIPE_SECRET_KEY');
  if (stripeKeyChanged) {
    // a new key means a new Stripe account or mode: rebuild product, price and webhook for it
    Object.assign(patch, { STRIPE_SECRET_KEY: newStripeKey, STRIPE_PRODUCT_ID: null, STRIPE_PRICE_ID: null, STRIPE_WEBHOOK_ID: null, STRIPE_WEBHOOK_SECRET: null, STRIPE_PORTAL_ID: null });
  }
  saveSettings(patch);
  log.push({ ok: true, msg: 'Business details saved.' });

  // 2. Test the AI key
  if (cfg('ANTHROPIC_API_KEY') || cfg('OPENAI_API_KEY')) {
    try {
      await testAi();
      saveSettings({ MOCK_AI: '0' });
      log.push({ ok: true, msg: `AI key works (${cfg('AI_PROVIDER') === 'openai' ? 'OpenAI' : 'Anthropic'}). Real posts are switched on.` });
    } catch (e) {
      saveSettings({ MOCK_AI: '1' });
      log.push({ ok: false, msg: `AI key did not work, so the app stays on sample text. ${e.message}` });
    }
  } else {
    log.push({ ok: false, msg: 'No AI key yet. The app is still on sample text.' });
  }

  // 3. Stripe: check key, then product, price, webhook and customer portal
  const s = stripe();
  if (s) {
    try {
      await s.balance.retrieve();
      const mode = cfg('STRIPE_SECRET_KEY').includes('_test_') ? 'TEST' : 'LIVE';
      log.push({ ok: true, msg: `Stripe key works (${mode} mode).` });

      const B = baseUrl();
      if (!cfg('STRIPE_PRODUCT_ID')) {
        const p = await s.products.create({ name: appName(), url: B, tax_code: TAX_CODE });
        saveSettings({ STRIPE_PRODUCT_ID: p.id });
        log.push({ ok: true, msg: 'Created your product in Stripe.' });
      } else {
        try { await s.products.update(cfg('STRIPE_PRODUCT_ID'), { tax_code: TAX_CODE }); } catch {}
      }
      log.push({ ok: true, msg: managed()
        ? 'Stripe handles worldwide tax for you (Managed Payments). Make sure it is switched on in Stripe: Settings → Managed Payments.'
        : 'Managed Payments is off: you handle tax yourself.' });

      const amount = f.PRICE_AMOUNT !== undefined && f.PRICE_AMOUNT !== '' ? Number(f.PRICE_AMOUNT) : Number(cfg('PRICE_AMOUNT'));
      const interval = ['month', 'year', 'once'].includes(f.PRICE_INTERVAL) ? f.PRICE_INTERVAL : (cfg('PRICE_INTERVAL') || 'month');
      if (amount >= 1 && amount <= 10000) {
        let changed = !cfg('STRIPE_PRICE_ID') || String(amount) !== cfg('PRICE_AMOUNT') || interval !== cfg('PRICE_INTERVAL');
        if (!changed) {
          // older prices were made without "tax included": replace them so the customer pays exactly the listed price
          try { const old = await s.prices.retrieve(cfg('STRIPE_PRICE_ID')); if (old.tax_behavior !== 'inclusive') changed = true; } catch { changed = true; }
        }
        if (changed) {
          const price = await s.prices.create({
            product: cfg('STRIPE_PRODUCT_ID'),
            currency: 'aud',
            unit_amount: Math.round(amount * 100),
            tax_behavior: 'inclusive',
            ...(interval === 'once' ? {} : { recurring: { interval } }),
          });
          if (cfg('STRIPE_PRICE_ID')) { try { await s.prices.update(cfg('STRIPE_PRICE_ID'), { active: false }); } catch {} }
          saveSettings({ STRIPE_PRICE_ID: price.id, PRICE_AMOUNT: String(amount), PRICE_INTERVAL: interval, PRICE_LABEL: priceLabel(amount, interval) });
          log.push({ ok: true, msg: `Price set: ${priceLabel(amount, interval)}.` });
        }
      } else {
        log.push({ ok: false, msg: 'Enter a price between $1 and $10,000.' });
      }

      if (!cfg('STRIPE_WEBHOOK_SECRET')) {
        if (!B.startsWith('https://')) {
          log.push({ ok: false, msg: 'Webhook skipped: the site must be on https first.' });
        } else {
          const wh = await s.webhookEndpoints.create({
            url: `${B}/stripe/webhook`,
            api_version: STRIPE_API_VERSION,
            enabled_events: ['checkout.session.completed', 'customer.subscription.updated', 'customer.subscription.deleted'],
            description: `${appName()} licence keys`,
          });
          saveSettings({ STRIPE_WEBHOOK_ID: wh.id, STRIPE_WEBHOOK_SECRET: wh.secret });
          log.push({ ok: true, msg: 'Connected Stripe to your site (webhook), so cancellations switch keys off automatically.' });
        }
      }

      if (!cfg('STRIPE_PORTAL_ID')) {
        const pc = await s.billingPortal.configurations.create({
          business_profile: { headline: `Manage your ${appName()} subscription`, privacy_policy_url: `${B}/privacy`, terms_of_service_url: `${B}/terms` },
          features: {
            subscription_cancel: { enabled: true, mode: 'at_period_end' },
            payment_method_update: { enabled: true },
            invoice_history: { enabled: true },
          },
        });
        saveSettings({ STRIPE_PORTAL_ID: pc.id });
        log.push({ ok: true, msg: 'Set up the page where customers can cancel or update their card.' });
      }
    } catch (e) {
      log.push({ ok: false, msg: `Stripe problem: ${e.message}` });
    }
  } else {
    log.push({ ok: false, msg: 'No Stripe key yet, so the Buy button stays off.' });
  }

  res.json({ log, status: setupStatus() });
});

// ---------- pages ----------
// Fill the product name into page titles on the server, so link previews show it too.
const PUB = path.join(__dirname, 'public');
const PAGES = { '/': 'index.html', '/app': 'app.html', '/success': 'success.html', '/terms': 'terms.html', '/privacy': 'privacy.html', '/refunds': 'refunds.html', '/setup': 'setup.html' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
app.get(Object.keys(PAGES).concat(Object.values(PAGES).map((f) => '/' + f)), (req, res) => {
  const file = PAGES[req.path] || req.path.slice(1);
  const html = fs.readFileSync(path.join(PUB, file), 'utf8').replaceAll('{app}', esc(appName()));
  res.type('html').send(html);
});
// Videos and other media you add live in the data folder, so updates never delete them.
app.use('/media', express.static(path.join(process.env.DATA_DIR || './data', 'media'), { maxAge: '7d' }));
app.use(express.static(PUB, { extensions: ['html'] }));
app.get('/health', (req, res) => res.send('ok'));

app.listen(PORT, () => console.log(`${appName()} running on ${baseUrl()} (port ${PORT})`));
