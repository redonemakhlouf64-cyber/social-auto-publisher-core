# AliExpress Importer — Scope Assessment

**Repository:** `redonemakhlouf64-cyber/social-auto-publisher-core`
**Date:** 2026-12-03
**Status:** **NOT IN CURRENT SCOPE / NOT IMPLEMENTED**

---

## 1. What was inspected

- `README.md`, `DEPLOYMENT.md`, `docs/IMPLEMENTATION_STATUS.md`,
  `docs/INTEGRATION_RESEARCH_AND_BROWSER_BRIDGE.md`,
  `docs/REFERENCE_REPOSITORIES_ANALYSIS.md`, `docs/API.md`.
- Backend routes: `backend/src/api/v1/*` (posts, media, accounts, ai,
  analytics, calendar, queue, browser, integrations, publish, health).
- Backend services: `posts`, `media`, `publishing`, `scheduler`, `queue`,
  `accounts`, `browserBridge`, `rateLimit`.
- Database migrations `backend/migrations/0001`–`0003`.
- Frontend components, including `ContentStudio.tsx`, `Composer.tsx`,
  `Calendar.tsx`, and `Settings.tsx`.

Search performed:

```bash
grep -rin "aliexpress\|ali express\|product import" \
  --include="*.ts" --include="*.tsx" --include="*.md" --include="*.sql" .
```

Result: **no matches**. There is no schema, route, service, UI, migration,
specification, or partially implemented importer for AliExpress or any product
catalogue in this repository.

---

## 2. What the product currently is

`social-auto-publisher-core` is a **social publishing** platform for X,
Facebook Pages, and Pinterest. Its domain model is:

- `posts` (content + platform overrides)
- `post_platform_targets` (per-platform delivery state)
- `publish_jobs` / `publish_logs` / `delivery_attempts`
- `media` (R2-backed images)
- `social_accounts` (OAuth tokens)
- AI generation providers
- an optional browser bridge for session checks only

There is no product/catalogue, price, currency, supplier, or affiliate concept
anywhere in the schema or API. Adding AliExpress would be a **new product
domain**, not the completion of an existing feature.

---

## 3. Decision

Because the importer was **not specified and not partially implemented**, it was
**not invented** in this pass. Implementing it would have required:

- a new migration (products, images, prices, currencies, source URLs),
- new backend routes and validation,
- a new UI flow in Content Studio,
- an official AliExpress affiliate/open-platform credential (none is configured
  or documented),
- a legal/terms review for affiliate data use and image handling.

Fabricating this domain — or fabricating imported product data — would violate
the project's own rule against claiming integrations that are not real and
tested.

**Conclusion:** no AliExpress code was added. This is a scope finding, not a
regression.

---

## 4. Safe integration boundary if it is later approved

If the owner decides to add AliExpress, the safe shape consistent with this
architecture is:

1. **Official access only.** Use the AliExpress Open Platform / affiliate API
   with owner-supplied credentials. Do not scrape protected pages, bypass access
   controls, or reuse browser cookies.
2. **Credentials stay server-side.** Store app keys as Worker secrets, never in
   the frontend. Document them as Gate 3 (secret change) items.
3. **New schema, additive.** A migration such as `0004_products.sql` with
   `products`, `product_images`, and `product_imports`, all `CREATE TABLE IF
   NOT EXISTS`, with `source_url` and a unique external id for duplicate
   detection.
4. **Import endpoint.** `POST /api/v1/products/import` accepts a URL or an
   already-fetched product payload, validates the host, calls the official API,
   normalises title/description/images/price/currency/source URL, and records
   the raw response for audit.
5. **Duplicate detection.** Unique constraint on `(source, external_id)` and a
   normalised source URL check; return the existing product instead of
   re-importing.
6. **Review before publishing.** Imported data lands in a `draft` state and is
   shown in Content Studio for editing. It must not be auto-published.
7. **No fabricated data.** If the API call fails or credentials are absent, the
   endpoint returns a clear `503`/`502` with a documented reason; it never
   fills in placeholder products.
8. **Rate limits and terms.** Use the existing D1 rate limiter for the import
   endpoint and respect the platform's quota and attribution requirements.

None of this exists today, and none of it is authorised by this pass.

---

## 5. Blocker summary

| Item | Status |
|------|--------|
| Existing AliExpress spec/code | None found |
| Official API credentials | Not configured |
| Owner approval to add the domain | Not given |
| Migration 0004 / schema | Not created |
| UI import + review flow | Not created |
| Legal/terms review | Not performed |
