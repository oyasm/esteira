/**
 * "Did you mean": the closest known word to a mistyped one, by Damerau-Levenshtein distance (a swap of two
 * letters counts once). Pure. Layer: cli
 */

/** The optimal string alignment distance between two words. */
export function distance(a: string, b: string): number {
	const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
		Array.from({ length: b.length + 1 }, (_, j) =>
			i === 0 ? j : j === 0 ? i : 0,
		),
	);
	for (let i = 1; i <= a.length; i++)
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			const row = d[i] as number[];
			const up = d[i - 1] as number[];
			row[j] = Math.min(
				(up[j] as number) + 1,
				(row[j - 1] as number) + 1,
				(up[j - 1] as number) + cost,
			);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
				row[j] = Math.min(
					row[j] as number,
					((d[i - 2] as number[])[j - 2] as number) + 1,
				);
		}
	return (d[a.length] as number[])[b.length] as number;
}

/** The closest candidate, when it is close enough to be a typo (or the word is a prefix of it). */
export function suggest(
	word: string,
	candidates: Iterable<string>,
): string | undefined {
	const lower = word.toLowerCase();
	let best: string | undefined;
	let bestScore = Number.POSITIVE_INFINITY;
	for (const candidate of candidates) {
		const c = candidate.toLowerCase();
		const score =
			c.startsWith(lower) && lower.length >= 2 ? 0.5 : distance(lower, c);
		if (score < bestScore) {
			best = candidate;
			bestScore = score;
		}
	}
	const limit = Math.max(1, Math.floor(word.length / 3));
	return bestScore <= limit ? best : undefined;
}
