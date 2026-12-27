// Daily closes for every series in Soma's price_sources. A new series is fetched once from
// its start date, then a short overlapping window, so late corrections land and missed days heal.
import { addDays } from './dates';
import { fetchPriceHistory } from './fetch';

export interface Config {
	hubUrl: string;
	hubToken: string;
	tiingoKey: string;
	fetcher?: typeof fetch;
	now?: () => Date;
}
export interface RefreshResult {
	provider: string;
	symbol: string;
	from: string;
	written: number;
	/** Why the provider gave nothing usable. Stored rows are left alone. */
	problem?: string;
}
interface Source {
	security_id: string;
	provider: 'tiingo' | 'fidelity' | 'netbenefits';
	symbol: string | null;
	start_date: string | null;
	deleted_at: string | null;
}
interface Close {
	date: string;
	close: number;
	split_factor: number | null;
}

const OVERLAP_DAYS = 10;
/** Fidelity caps a request near a month. */
const FIDELITY_WINDOW_DAYS = 30;
/** The hub refuses a whole push past its write budget: 60 rows pass, 100 do not. */
const PUSH_ROWS = 50;

function somaHub(config: Config) {
	const base = new URL(config.hubUrl);
	if (base.protocol !== 'https:' || base.username || base.password || !config.hubToken)
		throw new Error('An https Soma hub URL and token are required.');
	// Pulls and upserts are safe to repeat, so a hub hiccup gets two more tries.
	return async <T>(path: string, body: unknown): Promise<T> => {
		for (let attempt = 1; ; attempt++) {
			const response = await (config.fetcher ?? fetch)(new URL(path, base), {
				method: 'POST',
				redirect: 'manual',
				headers: {
					authorization: `Bearer ${config.hubToken}`,
					'content-type': 'application/json',
					'user-agent': 'investment-prices/0.1'
				},
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(20_000)
			});
			if (response.ok) return response.json();
			if (response.status < 500 || attempt === 3)
				throw new Error(`Soma ${path} answered ${response.status}`);
			await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
		}
	};
}

/** Every matching row. A plain pull stops at 200 rows, a batched one at 5,000. */
async function pullAll<T>(
	hub: ReturnType<typeof somaHub>,
	pull: { table: string; columns: string[]; where?: Record<string, string> }
): Promise<T[]> {
	const rows: T[] = [];
	let after: string | null | undefined;
	do {
		const { batch } = await hub<{ batch: { rows: T[]; next_cursor?: string | null }[] }>(
			'/v1/rows/pull',
			{ batch: [{ ...pull, since: '', limit: 5000, ...(after ? { after } : {}) }] }
		);
		rows.push(...batch[0].rows);
		after = batch[0].next_cursor;
	} while (after);
	return rows;
}

// shortcut: two requests per series plus one per 50 new rows, against the Worker's
// 50 per run on the free plan: batch the pulls when price_sources passes about 20 series.
export async function refreshPrices(config: Config): Promise<RefreshResult[]> {
	const now = config.now ?? (() => new Date());
	const today = now().toISOString().slice(0, 10);
	const hub = somaHub(config);
	const sources = await pullAll<Source>(hub, {
		table: 'price_sources',
		columns: ['security_id', 'provider', 'symbol', 'start_date', 'deleted_at']
	});
	// Accounts share a series; it is needed from the earliest start any of them names.
	const series = new Map<string, Source>();
	for (const source of sources) {
		if (source.deleted_at || source.provider === 'netbenefits' || !source.symbol) continue;
		const key = `${source.provider}:${source.symbol}`;
		const start = [series.get(key)?.start_date, source.start_date].filter(Boolean).sort()[0];
		series.set(key, { ...source, start_date: start ?? null });
	}
	if (!series.size) throw new Error('Soma returned no price sources to fetch.');

	const results: RefreshResult[] = [];
	const changed: Record<string, unknown>[] = [];
	for (const [key, { provider, symbol, security_id, start_date }] of series) {
		if (provider === 'netbenefits' || !symbol) continue;
		const rows = await pullAll<Close>(hub, {
			table: 'security_prices',
			columns: ['date', 'close', 'split_factor'],
			where: { provider, symbol }
		});
		const stored = new Map(rows.map((row) => [row.date, row]));
		const last = [...stored.keys()].sort().at(-1);
		const from =
			provider === 'fidelity'
				? addDays(today, -FIDELITY_WINDOW_DAYS)
				: last
					? addDays(last, -OVERLAP_DAYS)
					: (start_date ?? addDays(today, -OVERLAP_DAYS));
		const result = await fetchPriceHistory(
			{
				provider,
				instrumentId: key,
				identifier: symbol,
				currency: 'USD',
				start: from,
				end: today,
				...(provider === 'fidelity' ? { expectedSymbol: security_id } : {})
			},
			{ fetcher: config.fetcher, now, tiingoKey: config.tiingoKey }
		);
		const fresh = result.observations
			.map((o) => ({
				date: o.date,
				close: Number(o.price),
				split_factor: o.splitFactor ? Number(o.splitFactor) : null
			}))
			.filter((o) => {
				const old = stored.get(o.date);
				return !old || old.close !== o.close || old.split_factor !== o.split_factor;
			});
		const updated_at = now().toISOString();
		changed.push(
			...fresh.map((o) => ({ id: `${key}:${o.date}`, provider, symbol, ...o, updated_at }))
		);
		results.push({
			provider,
			symbol,
			from,
			written: fresh.length,
			...(result.status === 'unavailable' ? { problem: result.detail } : {})
		});
	}
	for (let i = 0; i < changed.length; i += PUSH_ROWS) {
		const { rejected } = await hub<{ rejected?: { id: string; message: string }[] }>(
			'/v1/rows/push',
			{
				table: 'security_prices',
				columns: ['id', 'provider', 'symbol', 'date', 'close', 'split_factor', 'updated_at'],
				rows: changed.slice(i, i + PUSH_ROWS)
			}
		);
		if (rejected?.length)
			throw new Error(
				`Soma rejected ${rejected.length} prices: ${rejected[0].id} ${rejected[0].message}`
			);
	}
	return results;
}
