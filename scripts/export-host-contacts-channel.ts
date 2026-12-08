export const BALI_CHANNEL_SPLITS = [`email`, `telegram`, `whatsapp`] as const;
export type BaliChannelSplit = (typeof BALI_CHANNEL_SPLITS)[number];

/** Lean channel CSV: one contact value per row, no cross-channel columns. */
export const CHANNEL_CSV_CONTEXT_COLUMNS = [`example_event_name`, `example_event_url`, `event_count`] as const;

export type ChannelCsvRow = {
	name: string;
	email: string;
	telegram: string;
	whatsapp: string;
	example_event_name: string;
	example_event_url: string;
	event_count: string;
};

type ChannelDraft = {
	name: string;
	email: string[];
	whatsapp: string[];
	telegram: string[];
	example_event_name: string;
	example_event_url: string;
	event_count: number;
};

/** One contact-channel value per row for Bali channel CSVs. */
export function explodeChannelRows(args: { drafts: ChannelDraft[]; channel: BaliChannelSplit }) {
	const rows: ChannelCsvRow[] = [];
	for (const draft of args.drafts) {
		const values = uniqueList(draft[args.channel]);
		if (!values.length) continue;
		const name =
			args.channel === `telegram`
				? nameWithoutTelegramEcho({ name: draft.name, telegramHandles: values })
				: draft.name;
		for (const value of values) {
			rows.push({
				name,
				email: args.channel === `email` ? value : ``,
				telegram: args.channel === `telegram` ? value : ``,
				whatsapp: args.channel === `whatsapp` ? value : ``,
				example_event_name: draft.example_event_name,
				example_event_url: draft.example_event_url,
				event_count: String(draft.event_count),
			});
		}
	}
	rows.sort(
		(a, b) =>
			a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
			a[args.channel].toLowerCase().localeCompare(b[args.channel].toLowerCase()) ||
			a.example_event_name.localeCompare(b.example_event_name),
	);
	return rows;
}

/**
 * Strip trailing ` (@handle)` / `@handle` echoes from host name for Telegram CSVs.
 *
 * @example
 * nameWithoutTelegramEcho({ name: `Bodhana (@Bodhana)`, telegramHandles: [`@Bodhana`] })
 */
export function nameWithoutTelegramEcho(args: { name: string; telegramHandles: string[] }) {
	let name = args.name.trim();
	if (!name) return ``;

	const handleKeys = new Set(args.telegramHandles.flatMap((handle) => telegramHandleKeys(handle)));

	name = name.replace(/\s*\(@([^)]+)\)\s*$/u, (full, rawHandle: string) => {
		const keys = telegramHandleKeys(rawHandle);
		if (keys.some((key) => handleKeys.has(key))) return ``;
		if (/^@?[A-Za-z0-9_]{2,}$/.test(rawHandle.trim())) return ``;
		return full;
	});

	name = name.trim();
	const nameKeys = telegramHandleKeys(name);
	if (nameKeys.length && nameKeys.every((key) => handleKeys.has(key)) && /^@?[A-Za-z0-9_]+$/.test(name)) {
		return ``;
	}
	return name;
}

function telegramHandleKeys(value: string) {
	const trimmed = value.trim();
	if (!trimmed) return [];
	const withoutAt = trimmed.replace(/^@/, ``);
	const keys = [trimmed.toLowerCase(), withoutAt.toLowerCase(), `@${withoutAt}`.toLowerCase()];
	const userId = withoutAt.match(/^user\?id=([^/?#]+)$/i)?.[1];
	if (userId) {
		keys.push(userId.toLowerCase(), `@${userId}`.toLowerCase());
	}
	return [...new Set(keys)];
}

function uniqueList(values: Iterable<string>) {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		const trimmed = value.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(trimmed);
	}
	return out;
}
