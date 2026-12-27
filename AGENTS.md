# AGENTS.md

Investment Prices: one cron-only Cloudflare Worker that writes daily closing
prices into Soma. README.md has the behavior.

## Layout

```
src/prices.ts    pure: provider request rules and payload parsing
src/fetch.ts     provider HTTP (Tiingo, Fidelity, Alpha Vantage); never logs a URL or key
src/dates.ts     calendar-day helpers
src/refresh.ts   reads price_sources, fetches, writes changed closes to security_prices
src/index.ts     cron handler and Healthchecks.io ping
scripts/provision.py   mints the CI deploy token
```

`prices.ts` and `fetch.ts` are the same provider code Networth uses.

## Data (Soma owns all of it)

- `price_sources` (read): `account_id`, `security_id`, `provider`, `symbol`,
  `start_date`. Owner data, never a literal here. `netbenefits` rows are
  skipped: plan fund NAVs come from finance reviews.
- `security_prices` (read, write): id `<provider>:<symbol>:<date>`, `close`
  (raw USD), `split_factor` (only on a split day). Only changed rows are written.
- Soma's `finance_investment_values` view turns both into daily account values.

## Resources owned

- Worker `investment-prices`, cron `30 2 * * *`, no public address.
- 1Password vault `Investment Prices`: `Investment Prices ENV` (all Worker
  secrets), `Investment Prices CI Cloudflare Token` (Individual Workers Editor
  on this Worker only), `Investment Prices CI op Service Account Token`.
- Healthchecks.io project `Investment Prices`
  (`83b4e1fb-1abe-4c52-a1f3-493b62f1f2dc`) for the daily run: same cron in UTC,
  2 hours grace, alerts by email. While `HEALTHCHECK_URL` is `CHANGEME` the
  Worker skips the ping, and a failed run shows only in its logs.

## Approved boundary

- Soma is reached only through its hub API with this project's own token,
  profile `investment-prices-v1`: `tables:read:price_sources`,
  `tables:read:security_prices`, `tables:write:security_prices`.
- **Tiingo issues one token per account**, so `TIINGO_API_KEY` is an
  account-level key shared with Networth until Networth is retired. Rotating it
  on tiingo.com breaks both at once: update both, then deploy both. The free
  plan's 50 requests an hour is also shared. Its data is for personal use only.

## Conventions

- TDD: specs sit beside the code. `just test` and `just check` before a push.
- Deploying = pushing to `main`; watch with `gh run watch <id> --exit-status`.
  Secrets reach the Worker only on deploy.

## Gotchas

- `global_fetch_strictly_public` is required: the Soma hub is a Worker on the
  same account, and without it every hub call fails with Cloudflare error 1042.
- The hub answers at most 200 rows to a plain pull and refuses a whole push past
  its write budget with only "Row rejected.": pull in batches, push 50 at a time.
- A series with no usable answer fails the whole run's health check after every
  other series is stored.
- Tiingo's mutual fund prices arrive later in the evening than stock closes;
  the 10-day overlap picks up any that miss a run.
- On a market holiday Tiingo can serve a copy of the previous close for a day and
  then withdraw it. The job never deletes, so the copy stays: soft-delete such
  rows in Soma when they matter (they make mutual funds look out of date that day).
