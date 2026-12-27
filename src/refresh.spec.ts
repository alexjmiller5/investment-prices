import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from './index';
import { refreshPrices } from './refresh';

const now = () => new Date('2026-01-09T23:00:00.000Z');
const tiingoRow = (date: string, close: number, splitFactor = 1) => ({
	date: `${date}T00:00:00.000Z`,
	close,
	adjClose: close / 2,
	splitFactor
});
const source = (
	id: string,
	provider: string,
	symbol: string | null,
	start_date = '2025-06-01'
) => ({
	id,
	security_id: symbol ?? id,
	provider,
	symbol,
	start_date,
	deleted_at: null as string | null
});

/** In-memory Soma hub plus one Tiingo answer. */
function upstream(tiingo: () => Response) {
	const state = {
		sources: [
			source('b', 'tiingo', 'VUG'),
			source('r', 'tiingo', 'VUG', '2025-03-01'),
			source('p', 'netbenefits', null)
		],
		prices: new Map<string, any>(),
		tiingo,
		requests: [] as URL[],
		pushes: 0,
		page: 5000,
		reject: false,
		hubStatus: 200,
		hiccups: 0
	};
	const fetcher = vi.fn<typeof fetch>(async (input, init) => {
		const url = new URL(String(input));
		if (url.host === 'api.tiingo.com') {
			state.requests.push(url);
			return state.tiingo();
		}
		if (url.host !== 'hub.test') return new Response('ok');
		if (state.hiccups-- > 0) return new Response('', { status: 503 });
		if (state.hubStatus !== 200) return new Response('', { status: state.hubStatus });
		expect(new Headers(init?.headers).get('authorization')).toBe('Bearer hub-token');
		const body = JSON.parse(String(init?.body));
		if (url.pathname === '/v1/rows/push') {
			state.pushes++;
			// The hub refuses a whole request that outgrows its write budget.
			if (state.reject || body.rows.length > 60)
				return Response.json({ rejected: [{ id: body.rows[0].id, message: 'no' }] });
			for (const row of body.rows) state.prices.set(row.id, row);
			return Response.json({ rejected: [] });
		}
		// Only a batched pull with an explicit limit answers more than a page of 200.
		const pull = body.batch[0];
		expect(pull).toMatchObject({ since: '', columns: expect.any(Array) });
		const all: { id: string }[] =
			pull.table === 'price_sources'
				? state.sources
				: [...state.prices.values()].filter(
						(r) => r.provider === pull.where.provider && r.symbol === pull.where.symbol
					);
		const rows = all
			.sort((a, b) => a.id.localeCompare(b.id))
			.filter((r) => !pull.after || r.id > pull.after)
			.slice(0, Math.min(pull.limit, state.page));
		const next_cursor = rows.length === state.page ? rows.at(-1)!.id : null;
		return Response.json({ batch: [{ rows, next_cursor }] });
	});
	const run = () =>
		refreshPrices({
			hubUrl: 'https://hub.test',
			hubToken: 'hub-token',
			tiingoKey: 'key',
			fetcher,
			now
		});
	return { state, fetcher, run };
}
const start = (url: URL) => url.searchParams.get('startDate');

describe('daily refresh', () => {
	it('fetches a new series once from its earliest start, then only an overlapping window', async () => {
		const { state, run } = upstream(() =>
			Response.json([tiingoRow('2026-01-07', 480), tiingoRow('2026-01-08', 80, 6)])
		);
		// One request per series even when two accounts hold it; plan funds are never fetched.
		expect(await run()).toEqual([
			{ provider: 'tiingo', symbol: 'VUG', from: '2025-03-01', written: 2 }
		]);
		expect(state.requests.map(start)).toEqual(['2025-03-01']);
		expect([...state.prices.values()]).toEqual([
			{
				id: 'tiingo:VUG:2026-01-07',
				provider: 'tiingo',
				symbol: 'VUG',
				date: '2026-01-07',
				close: 480,
				split_factor: null,
				updated_at: now().toISOString()
			},
			expect.objectContaining({ id: 'tiingo:VUG:2026-01-08', close: 80, split_factor: 6 })
		]);
		expect((await run())[0]).toMatchObject({ from: '2025-12-29', written: 0 });
		expect(state.requests.map(start)).toEqual(['2025-03-01', '2025-12-29']);
		// Unchanged prices are not written again.
		expect(state.pushes).toBe(1);
	});

	it('stores a long backfill and reads all of it back, page by page', async () => {
		const days = Array.from({ length: 250 }, (_, i) =>
			tiingoRow(new Date(Date.UTC(2025, 4, 4 + i)).toISOString().slice(0, 10), 100 + i)
		);
		const { state, run } = upstream(() => Response.json(days));
		state.page = 100;
		expect((await run())[0].written).toBe(250);
		expect(state.prices.size).toBe(250);
		expect((await run())[0]).toMatchObject({ from: '2025-12-29', written: 0 });
	});

	it('keeps stored prices when the provider fails and accepts its corrections', async () => {
		const { state, run } = upstream(() => Response.json([tiingoRow('2026-01-08', 80)]));
		await run();
		state.tiingo = () => Response.json({ detail: 'Error' });
		expect((await run())[0]).toMatchObject({ written: 0, problem: expect.any(String) });
		expect([...state.prices.values()].map((r) => r.close)).toEqual([80]);
		state.tiingo = () => Response.json([tiingoRow('2026-01-08', 80.5)]);
		expect((await run())[0].written).toBe(1);
		expect([...state.prices.values()].map((r) => r.close)).toEqual([80.5]);
	});

	it('rides out a short hub hiccup but not a long one', async () => {
		vi.useFakeTimers();
		const { state, run } = upstream(() => Response.json([tiingoRow('2026-01-08', 80)]));
		state.hiccups = 2;
		const first = run();
		await vi.runAllTimersAsync();
		expect((await first)[0].written).toBe(1);
		state.hiccups = 3;
		const second = expect(run()).rejects.toThrow('503');
		await vi.runAllTimersAsync();
		await second;
		vi.useRealTimers();
	});

	it('ignores deleted sources and refuses an empty list, a hub error and a rejected write', async () => {
		const { state, run } = upstream(() => Response.json([tiingoRow('2026-01-08', 80)]));
		state.reject = true;
		await expect(run()).rejects.toThrow('rejected 1 prices');
		state.hubStatus = 403;
		await expect(run()).rejects.toThrow('403');
		state.hubStatus = 200;
		for (const s of state.sources) s.deleted_at = '2026-01-01T00:00:00.000Z';
		await expect(run()).rejects.toThrow('no price sources');
	});
});

describe('scheduled run', () => {
	afterEach(() => vi.unstubAllGlobals());
	const env = {
		SOMA_HUB_URL: 'https://hub.test',
		SOMA_HUB_TOKEN: 'hub-token',
		TIINGO_API_KEY: 'key',
		HEALTHCHECK_URL: 'https://hc.test/id'
	};
	const pings = (f: ReturnType<typeof upstream>['fetcher']) =>
		f.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith('https://hc.test'));

	it('reports success only after the prices are stored', async () => {
		const { state, fetcher } = upstream(() => Response.json([tiingoRow('2026-01-08', 80)]));
		vi.stubGlobal('fetch', fetcher);
		await worker.scheduled({}, env);
		expect(state.prices.size).toBe(1);
		expect(pings(fetcher)).toEqual(['https://hc.test/id']);
	});

	it('runs without a health check until one is configured', async () => {
		const { state, fetcher } = upstream(() => Response.json([tiingoRow('2026-01-08', 80)]));
		vi.stubGlobal('fetch', fetcher);
		await worker.scheduled({}, { ...env, HEALTHCHECK_URL: 'CHANGEME' });
		expect(state.prices.size).toBe(1);
		expect(fetcher.mock.calls.map(([url]) => String(url))).not.toContain('CHANGEME');
	});

	it('reports failure when a series has no prices', async () => {
		const { fetcher } = upstream(() => Response.json({ detail: 'Error' }));
		vi.stubGlobal('fetch', fetcher);
		await expect(worker.scheduled({}, env)).rejects.toThrow('tiingo:VUG');
		expect(pings(fetcher)).toEqual(['https://hc.test/id/fail']);
	});
});
