# AI Ladder Lab: setup guide

AI Ladder Lab is your own content tool that you sell. Customers pay through Stripe, get a licence key on screen straight away, and use the app on your website. You pay the AI costs, and a daily cap on each key protects your margin.

**What it costs you to run (roughly):**
- Server: about US$6 a month (DigitalOcean, Vultr or Hetzner, 1 GB plan)
- Domain: about A$15–25 a year
- AI: each generation costs a few cents. With the default cap of 20 a day, even your heaviest user stays well under the price.
- Stripe: their normal card fee for each sale


## The easy way: the /setup page

You don't need to edit `.env` by hand. In the server console type:

```
bash ailadderlab/setup-code.sh
```

It prints a code like `ABCD-1234` (valid for 3 hours). Go to **https://ailadderlab.com/setup**, enter the code, and fill in your business details, price, AI key and Stripe key. Press **Save and check everything**. It tests your AI key, then creates your Stripe product, price, webhook and customer cancel page for you.

Start with your Stripe **test** key and buy with card 4242 4242 4242 4242. When that works, get a new setup code, go back to /setup and paste your **live** key.

To give someone a free key: `bash ailadderlab/newkey.sh their@email.com`

To install updates: `cd ailadderlab` then `bash update.sh`

---

## Step 1: Get your accounts and keys (about 30 min, all done in a web browser)

1. **AI key.** Make an account at console.anthropic.com (or platform.openai.com) → API Keys → Create key. Add A$20 of credit to start. Note: a ChatGPT subscription does not include API access, so this is separate.
2. **Stripe.** In your Stripe dashboard:
   - Products → Add product → name it, set the price (monthly *or* one-off, the app handles either) → save. Copy the **price ID** (it starts `price_`).
   - Developers → API keys → copy the **Secret key** (`sk_live_...`, or `sk_test_...` for testing).
   - Settings → Billing → Customer portal → turn it on, so subscribers can cancel themselves.
3. **Domain.** Done: ailadderlab.com. In Namecheap, also set up free email forwarding so support@ailadderlab.com goes to your Gmail.

## Step 2: Rent a server (about 10 min)

1. On DigitalOcean (or another host): Create → Droplet → choose the **Docker** image from the Marketplace → the smallest plan → Sydney region.
2. Copy the server's **IP address**.
3. With your domain provider, add a DNS record: type **A**, name `ladderlab` (or `@`), value = the IP address. Add a second A record with name `www` and the same IP.

## Step 3: Put the app on the server (about 15 min)

Open the server's web console (DigitalOcean: Droplet → Console) and paste these one at a time:

```bash
git clone https://github.com/YOUR-NAME/ladder-lab.git
cd ladder-lab
cp .env.example .env
nano .env
```

Fill in `.env` (arrow keys to move; Ctrl+O, Enter to save; Ctrl+X to exit). Leave `STRIPE_WEBHOOK_SECRET` for now. Then start it:

```bash
docker compose up -d --build
```

Go to `https://ailadderlab.com`. The sales page should load with a padlock in the address bar (HTTPS is set up automatically, and the first load can take a minute).

## Step 4: Connect the Stripe webhook (5 min)

This tells your app when someone cancels.

1. Stripe → Developers → Webhooks → Add endpoint
2. URL: `https://ailadderlab.com/stripe/webhook`
3. Events: `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`
4. Copy the **Signing secret** (`whsec_...`) into `.env` as `STRIPE_WEBHOOK_SECRET`, then run:

```bash
docker compose up -d
```

## Step 5: Test before you go live

Use Stripe **test mode** keys first. Buy with card `4242 4242 4242 4242`, any future date and any CVC. You should land on a page showing your key. Open the app, enter the key and make some posts. When that all works, swap to your live keys in `.env` and run `docker compose up -d`.

---

## Everyday jobs

Run these in the server console, inside the `ladder-lab` folder:

| Job | Command |
|---|---|
| Give someone a free key (e.g. a Toolbelt bonus) | `docker compose exec app node admin.js create their@email.com "Toolbelt bonus"` |
| See all keys | `docker compose exec app node admin.js list` |
| Turn a key off / on | `docker compose exec app node admin.js disable LL-XXXX-XXXX-XXXX` (or `enable`) |
| Find a customer's lost key | run `list` and search for their email |
| Update the app after changes | `git pull && docker compose up -d --build` |
| See errors | `docker compose logs app --tail 50` |

**Back up the `data` folder.** It holds every customer's key. Turning on DigitalOcean's weekly backups (about US$1.20 a month) takes care of this.

## Settings in .env

- `PRICE_LABEL`: the price shown on the sales page, e.g. `$19 AUD a month`
- `DAILY_LIMIT`: generations per key per day (default 20)
- `APP_NAME`: rename the product without touching any code
- `AI_PROVIDER` / `AI_MODEL`: switch between Anthropic and OpenAI, or change the model
- `MOCK_AI=1`: test everything without an AI key (it returns sample text)

## Your sales and policy pages
The sales page, Terms, Privacy and Refund pages are already written. They fill in your business name, ABN, contact email, price and refund period automatically from `.env` (`BUSINESS_NAME`, `ABN`, `CONTACT_EMAIL`, `PRICE_LABEL`, `REFUND_DAYS`), so you never edit the pages themselves.

They're written for an Australian sole trader or small business and include the Australian Consumer Law wording the ACCC expects. They're a solid starting point, not legal advice. If you can, have them looked over once before launch.

Also add your Terms and Privacy links in Stripe: Settings → Public details.
