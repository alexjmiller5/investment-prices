# Canonical secrets manifest - 1Password secret references only, SAFE to commit.
# Every var is a field of the ONE "Investment Prices ENV" item in the project vault.

# Soma hub and this app's own scoped token (profile investment-prices-v1)
SOMA_HUB_URL=op://Investment Prices/Investment Prices ENV/SOMA_HUB_URL
SOMA_HUB_TOKEN=op://Investment Prices/Investment Prices ENV/SOMA_HUB_TOKEN

# Tiingo issues one token per account (see AGENTS.md)
TIINGO_API_KEY=op://Investment Prices/Investment Prices ENV/TIINGO_API_KEY

# Ping URL of the daily-run check on Healthchecks.io
HEALTHCHECK_URL=op://Investment Prices/Investment Prices ENV/HEALTHCHECK_URL
