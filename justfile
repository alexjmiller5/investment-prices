set shell := ["bash", "-cu"]

default:
    @just --list

# Run the daily job once against the real services (wrangler reads the secrets from the env)
run:
    op run --env-file=.env.tpl -- env CLOUDFLARE_INCLUDE_PROCESS_ENV=true bash -c 'bunx wrangler dev --test-scheduled --port 8791 & sleep 8; curl -s "http://localhost:8791/__scheduled"; kill %1'

test:
    bun run test
    uv run --with httpx python scripts/test_provision.py

# All static analysis (read-only)
check:
    bun run check && bun run lint
    uvx ruff check scripts && uvx ruff format --check scripts

fmt:
    bun run format
    uvx ruff format scripts

# Stream logs from the deployed Worker
logs:
    bunx wrangler tail

# Push .env.tpl secrets to the Worker (no plaintext touches disk)
sync-secrets:
    ./scripts/sync-secrets.sh

deploy: test
    bunx wrangler deploy
