import { refreshPrices } from './refresh';

interface Secrets {
	SOMA_HUB_URL: string;
	SOMA_HUB_TOKEN: string;
	TIINGO_API_KEY: string;
	HEALTHCHECK_URL: string;
}

/** A lost ping must never fail or repeat finished work; the missing-run alert covers it. */
async function ping(base: string, path = '') {
	if (!base.startsWith('https:')) return console.warn('no health check configured');
	await fetch(base + path, { method: 'POST', signal: AbortSignal.timeout(10_000) }).catch(() =>
		console.warn('healthcheck ping failed')
	);
}

export default {
	async scheduled(_event: unknown, env: Secrets) {
		try {
			const results = await refreshPrices({
				hubUrl: env.SOMA_HUB_URL,
				hubToken: env.SOMA_HUB_TOKEN,
				tiingoKey: env.TIINGO_API_KEY
			});
			console.log(JSON.stringify(results));
			const failed = results.filter((r) => r.problem);
			if (failed.length)
				throw new Error(
					`No prices for ${failed.map((r) => `${r.provider}:${r.symbol}`).join(', ')}`
				);
		} catch (error) {
			await ping(env.HEALTHCHECK_URL, '/fail');
			throw error;
		}
		await ping(env.HEALTHCHECK_URL);
	}
};
