# A1 Xpress Tracking

A1 Xpress review build of the courier platform: public live tracking with
map, dispatch admin, customers, itemized invoices whose charges open from a
customer tracking link, driver GPS intake, and quote requests.

Verified public branding/details used in this build: **A1 Xpress**,
1 Broad Street Suite #17, Freehold, NJ 07728; +1 (209) 645-4384;
dispatch@a1xpressnj.com; same-day courier and trucking across NJ, NY, PA, CT, DE,
and MD; flat-rate pricing; reliable on-call deliveries 24/7; 50+ years of
trusted service; and 60+ available vehicles. Production hosting is prepared for Vercel at **a1xpressnj.com**, with
Neon Postgres for persistence. The manager name/role and agreed
price/hosting arrangement still should not be invented or claimed.

The database starts empty. Tracking returns “not found” until dispatch
creates a real shipment in admin. Branding defaults are A1 Xpress and can
still be overridden with environment variables if A1 Xpress supplies final
logo/color assets or copy changes.

**Privacy model:** anyone with a tracking number sees only status, cities,
map, ETA, and proof of delivery. Party names/addresses stay in admin.
Charges are published only to the billed customer: dispatch sends them a **Customer tracking link** (unguessable) and it opens their shipment page
(map/status/timeline) with the itemized charges card already visible.
There is no customer login or extra step. A tracking number alone never
shows charges, totals, invoice details, payment method, or customer
details, and the public tracking API response contains no billing data.
Dispatch (admin) and the billed customer see the same itemized invoice.
Customer tracking links expire after
30 days by default (`CUSTOMER_LINK_DAYS`); rotating a link in admin
invalidates the old one immediately.

## Quick start

```bash
npm install
cp .env.example .env   # set ADMIN_PASSWORD and GPS_API_KEY
npm start              # http://localhost:3000
npm test
```

For local development only, leaving `DATABASE_URL` unset uses
`data/db.json`. In production or on Vercel the app fails closed if
`DATABASE_URL` is missing; it never falls back to the ephemeral filesystem.

- Public site: `/` — tracking lookup, services, quote request form
- Dispatch admin: `/admin.html` — password from `ADMIN_PASSWORD`; this URL is
  intentionally not linked from the public site, so dispatch staff bookmark it
  directly
- First run: log in to admin, add a customer, create a shipment (tracking
  number auto-generates as `A1X-####-####` when left blank), post status /
  location updates, then bill it from Invoices & billing.
- Dispatch can also enter a specific tracking number when creating a shipment.

## Environment variables

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Neon pooled Postgres connection string; required on Vercel/production (`POSTGRES_URL` is also accepted) |
| `PORT` | Local port to listen on (Vercel sets its own runtime port) |
| `BASE_URL` | `https://a1xpressnj.com` in production — used in customer tracking links |
| `BRAND_NAME`, `BRAND_TAGLINE` | A1 Xpress name/tagline shown site-wide |
| `BRAND_PHONE`, `BRAND_EMAIL` | A1 Xpress dispatch phone/email shown in header and footer |
| `BRAND_ADDRESS`, `BRAND_WEBSITE` | A1 Xpress public address and official website shown in the footer |
| `BRAND_PRIMARY`, `BRAND_ACCENT` | A1 Xpress navy/red hex colors (`#082744` / `#d71920` by default) |
| `ADMIN_PASSWORD` | Dispatch admin password (required; admin disabled without it) |
| `CUSTOMER_LINK_DAYS` | Days a customer tracking link stays valid (default 30) |
| `GPS_API_KEY` | Key driver/GPS systems send as `x-api-key` |

Never commit real secrets. `.env` is git-ignored; hosts take env vars in
their dashboard.

## Day-to-day operations

1. **Book a shipment:** Admin → Shipments → fill origin/destination cities
   (add origin/destination latitude/longitude for labeled map pins),
   customer, driver, ETA. The tracking number generates automatically.
2. **Update status/location:** Admin → “Add status / location update” with
   coordinates moves the driver pin and adds a timeline event. Or feed the
   GPS API (below) from a driver app/telematics webhook.
3. **Bill the customer:** Admin → Invoices & billing → itemized invoice
   linked to the shipment. Select the payment method the customer used
   for the original purchase and add optional payment instructions or a
   reference. Then **Copy customer tracking link** on the invoice row and send it
   to the billed customer by email/text.
4. **Customer pays:** they open the customer tracking link, land on their shipment
   page with the itemized charges already visible, and pay using the
   same payment method used for their purchase. The card shows A1
   Xpress support contact details if they have problems paying. After
   dispatch confirms payment through that original method, mark the
   invoice paid in admin. Void it in admin if it should not be collected.
5. **Quote requests** from the homepage land in Admin → Quote requests.

## Billing flow

Dispatch generates and publishes charges only to the billed customer
through the customer tracking link. When creating an invoice, staff select
the original purchase payment method — Card, Credit Card, Cash App, Zelle, Apple Pay,
Bank transfer, or Other — and may add payment instructions or a
reference. The charges card tells the customer: “Pay using the
same payment method used for your purchase: [method].” It also shows
support contact details for problems paying: **+1 (209) 645-4384** and
**dispatch@a1xpressnj.com**.

For Cash App charges, Dispatch must paste A1's Cash App link
(`https://cash.app/$cashtag`, a bare `$cashtag`, or A1's approved
Lightning payment page exactly `https://lightning-cash.vercel.app`,
confirmed by A1 on WhatsApp +1 732-431-9112 on 2026-12-22; every other
domain/lookalike is rejected). The billed customer's charges card then
shows a **Pay with Cash App** button: cash.app links open with the charge
total appended (`cash.app/$cashtag/204.50`) unless the link already
carries an amount; the approved Lightning page has no amount prefill, so
it opens as-is and the card shows the exact amount due to enter. The link and button appear only on the billed
customer's private link — never on tracking-number search — and are
removed once Dispatch confirms the charge paid. Other methods keep the
prepared-message flow to +1 (209) 645-4384. For Credit Card charges,
Dispatch pastes that charge's https payment-page link manually; the
customer card shows a **Pay with Credit Card** button redirecting to it,
and the raw link is never shown as visible text. There is no
payment-screenshot upload. Dispatch
marks an invoice paid manually only after payment is confirmed through
the original purchase payment method, or voids it if it should not be
collected.

Customer-tracking-link tokens are 32 random bytes, expire (`CUSTOMER_LINK_DAYS`,
default 30), and wrong/expired links reveal nothing; failed attempts are
rate-limited. Rotating a link invalidates the old one immediately. To
send customer tracking links automatically later, plug an email provider (e.g.
Resend) or SMS provider (e.g. Twilio) into the invoice-creation route in
`server.js`.

## Live location

- **Admin manual update:** coordinates on a status update move the driver
  pin; origin/destination coordinates on the shipment draw the labeled
  origin/destination pins and route line.
- **Driver GPS API:**
  ```bash
  curl -X POST https://a1xpressnj.com/api/gps/ping \
    -H "x-api-key: $GPS_API_KEY" -H "Content-Type: application/json" \
    -d '{"trackingNumber":"A1X-1234-5678","lat":40.4862,"lng":-74.4518,"label":"En route"}'
  ```
  Public tracking auto-refreshes every 15 seconds.

## Deploy to Vercel + Neon

This package is prepared for Vercel serverless deployment:

- `api/index.js` is the Vercel entrypoint for the Express app.
- `vercel.json` rewrites requests to that function and includes `public/**`
  so the public site and unlinked `/admin.html` are served.
- `lib/store.js` uses Neon-compatible Postgres through `DATABASE_URL`.
  Schema initialization is automatic and idempotent on first database use:
  it creates `schema_migrations`, `app_state`, and `admin_sessions`, then
  seeds only an empty application state. No test shipment, customer, quote,
  or invoice is inserted.
- Mutations run in Postgres transactions with a row lock, so concurrent
  Dispatch/GPS/quote/invoice writes do not overwrite each other.
- Admin session tokens are stored only as SHA-256 hashes in Postgres.

### 1. Create/connect Neon

1. In Vercel, open the project → **Storage** → create/connect a **Neon**
   Postgres database, or create one in Neon and copy its **pooled**
   connection string.
2. Confirm Vercel has `DATABASE_URL` for Production (and Preview if previews
   should use a separate Neon branch/database). `POSTGRES_URL` is accepted
   as a fallback, but `DATABASE_URL` is the documented variable.
3. Optional explicit check after setting the variable locally:
   `npm run db:init`. The app also initializes safely by itself.

Use separate Neon databases/branches for Preview and Production so preview
testing cannot change live shipments or charges.

### 2. Set Vercel environment variables

Set these for Production in **Project Settings → Environment Variables**:

```text
DATABASE_URL=<Neon pooled connection string>
ADMIN_PASSWORD=<long random Dispatch password>
GPS_API_KEY=<long random GPS key>
BASE_URL=https://a1xpressnj.com
CUSTOMER_LINK_DAYS=30
```

Do not put real values in Git, `.env.example`, screenshots, or chat. Brand
variables are optional because A1 Xpress defaults are built in.

### 3. Deploy from GitHub

1. Push this folder to the GitHub repository connected to Vercel.
2. Import/select that repository in Vercel. Framework preset can be
   **Other**; no build command is required. Install command: `npm install`.
3. Deploy. Future pushes to the production branch redeploy the live site
   automatically; pull requests/branches create Preview deployments.
4. Verify `/api/health` returns `ok: true` and `database: "postgres"`, then
   sign in at `/admin.html` and confirm Dispatch starts empty.

### 4. Connect a1xpressnj.com

1. In Vercel project → **Settings → Domains**, add both
   `a1xpressnj.com` and `www.a1xpressnj.com`. Choose the apex domain as the
   primary domain (or redirect `www` to it) so `BASE_URL` matches exactly.
2. Vercel will show the exact DNS records to add. In Namecheap BasicDNS /
   Advanced DNS, add only those website records (typically an apex `A`
   record and a `www` `CNAME`, but use the values Vercel displays at setup
   time rather than copying old values from documentation).
3. Do not delete or replace Zoho Mail records (`MX`, SPF `TXT`, DKIM `TXT`,
   and domain-verification records) when adding website DNS.
4. Wait for Vercel to show the domain as valid and HTTPS as issued, then test
   `https://a1xpressnj.com`, tracking search, a customer tracking link, and
   `/admin.html`.

### Data layer / scaling

Postgres stores the application state as JSONB in one locked `app_state`
row, preserving the existing record shapes and route behavior. This is
appropriate for the current Dispatch scale and avoids data loss across
Vercel cold starts/redeploys. If volume grows substantially, normalize
shipments/invoices/events into relational tables behind the same store
interface. Rate-limit counters remain per serverless instance; move them to
a shared store if abuse protection needs to be global.

## Maintenance checklist

- [ ] `ADMIN_PASSWORD` and `GPS_API_KEY` are strong and unique
- [ ] A1 Xpress confirms final logo/copy and hosting/price arrangement
- [ ] `a1xpressnj.com` + `www` connected in Vercel, HTTPS live, and `BASE_URL=https://a1xpressnj.com`
- [ ] Neon Production database connected, `/api/health` reports `database: "postgres"`, and Neon backups/branching are understood
- [ ] Dispatch trained to record the original purchase payment method and mark invoices paid only after payment is confirmed
- [ ] Driver GPS source connected, or dispatch trained on manual updates
- [ ] Privacy/terms pages added with A1 Xpress legal business details
- [ ] Dependencies updated periodically (`npm outdated`, `npm audit`)
