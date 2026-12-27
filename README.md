# Investment Prices

Fetches the daily closing price of every security listed in
[Soma](https://github.com/alexjmiller5/soma) and writes it back to Soma, where
charts and SQL views turn units held into account values.

One Cloudflare Worker with a cron trigger. No website, no database of its own.

## What it does

Every day at 02:30 UTC it:

1. reads `price_sources` (which security uses which price series),
2. asks Tiingo, or Fidelity's public fund page, for each series,
3. writes new and corrected closes to `security_prices`,
4. tells Healthchecks.io whether the run worked.

A new series is fetched once from its `start_date`; after that each run
refetches the last 10 days, so corrections land and missed days fill in. A
provider failure never deletes or zeroes a stored price.

Prices are raw closes, never adjusted for splits or dividends. Splits are
stored as a factor on the day they happen.

## Add a security

Add a row to `price_sources` in Soma: the account, the security exactly as the
ledger names it, the provider and its symbol, and a start date about two weeks
before the first purchase. The next run fetches it. Nothing in this repo
changes.

## Setup

- `price_sources` and `security_prices` tables in Soma (columns in AGENTS.md)
- A Soma token limited to those two tables
- A free [Tiingo](https://www.tiingo.com) API token (50 requests an hour)
- A Healthchecks.io check on the same schedule

All four values are listed in `.env.tpl`. `just` lists the commands.
