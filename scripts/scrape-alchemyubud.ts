/**
 * Scrapes Alchemy Yoga & Meditation Center (Ubud) workshops via Momence’s
 * public host-schedule plugin API (readonly-api.momence.com).
 *
 * Regular drop-in `fitness` classes are skipped; only `special-event-new`
 * workshop / special-event sessions are collected.
 *
 * Usage:
 *   bun run scripts/scrape-alchemyubud.ts
 *   bun run scripts/scrape-alchemyubud.ts --limit 10
 *   bun run scripts/scrape-alchemyubud.ts <json_file> ...
 */
import type { ScrapedEvent } from "../src/lib/types.ts";
import {
	WebsiteScraperInterface,
	cleanProseHtml,
	customFetch,
	sleep,
} from "./common.ts";

const SOURCE = `alchemyubud` as const;
const HOST_ID = 23168;
const HOST_SLUG = `alchemy-yoga-&-meditation-center-Gihy9H`;
const HOST_PAGE = `https://momence.com/u/${HOST_SLUG}`;
const API_BASE = `https://readonly-api.momence.com`;
const SESSIONS_URL = `${API_BASE}/host-plugins/host/${HOST_ID}/host-schedule/sessions`;
const HOST_NAME = `Alchemy Yoga & Meditation Center - Ubud`;
const TIMEZONE = `Asia/Makassar` as const;
const PAGE_SIZE = 100;
const SESSION_TYPES = [`special-event-new`] as const;
const RUNNER_FLAGS = new Set([
	`--clean`,
	`--dry-run`,
	`--write-baseline`,
	`--exclude`,
	`--log-dir`,
]);

export class WebsiteScraper implements WebsiteScraperInterface {
	async scrapeWebsite(limit?: number): Promise<ScrapedEvent[]> {
		const resolvedLimit = limit ?? parseCliArgs().limit;
		console.error(
			`Fetching Alchemy Ubud workshops via Momence${resolvedLimit ? ` (limit ${resolvedLimit})` : ``}...`,
		);

		let rows: MomenceSession[];
		try {
			rows = await fetchWorkshopSessions({ limit: resolvedLimit });
		} catch (error) {
			console.error(`Failed to fetch Alchemy Ubud sessions:`, error);
			return [];
		}
		console.error(`Loaded ${rows.length} workshop sessions. Mapping...`);

		const events: ScrapedEvent[] = [];
		for (const row of rows) {
			if (resolvedLimit != null && events.length >= resolvedLimit) break;
			try {
				const event = mapMomenceSession(row);
				if (event) events.push(event);
			} catch (error) {
				console.error(`Failed to process session ${row?.id} (${row?.sessionName}):`, error);
			}
		}

		events.sort((a, b) => a.startAt.localeCompare(b.startAt));
		console.error(`--- Scraping finished. Total events collected: ${events.length} ---`);
		return events;
	}

	async scrapeHtmlFiles(filePaths: string[]): Promise<ScrapedEvent[]> {
		const events: ScrapedEvent[] = [];
		for (const filePath of filePaths) {
			try {
				const raw = await Bun.file(filePath).text();
				for (const row of parseMomencePayload(raw)) {
					try {
						const event = mapMomenceSession(row);
						if (event) events.push(event);
					} catch (error) {
						console.error(`Failed to process item from ${filePath}:`, error);
					}
				}
			} catch (error) {
				console.error(`Error processing file ${filePath}:`, error);
			}
		}
		return events;
	}

	async extractEventData(html: string, _url: string): Promise<ScrapedEvent | undefined> {
		try {
			const rows = parseMomencePayload(html);
			if (!rows?.length) return undefined;
			return mapMomenceSession(rows[0]);
		} catch (error) {
			console.error(`Error extracting event data:`, error);
			return undefined;
		}
	}

	extractName(html: string): string | undefined {
		return getName(firstRow(html));
	}
	extractStartAt(html: string): string | undefined {
		return getStartAt(firstRow(html));
	}
	extractEndAt(html: string): string | undefined {
		return getEndAt(firstRow(html));
	}
	extractAddress(html: string): string[] | undefined {
		return getAddress(firstRow(html));
	}
	extractPrice(html: string): string | undefined {
		return getPrice(firstRow(html));
	}
	extractDescription(html: string): string | undefined {
		return getDescription(firstRow(html));
	}
	extractImageUrls(html: string): string[] | undefined {
		return getImageUrls(firstRow(html));
	}
	extractHost(html: string): string | undefined {
		return getHost(firstRow(html));
	}
	extractHostLink(html: string): string | undefined {
		return getHostLink(firstRow(html));
	}
	extractTags(html: string): string[] | undefined {
		return getTags(firstRow(html));
	}
}

export function mapMomenceSession(session: MomenceSession | undefined): ScrapedEvent | undefined {
	if (!session || session.isCancelled) return undefined;
	if (session.type && !SESSION_TYPES.includes(session.type as (typeof SESSION_TYPES)[number])) {
		return undefined;
	}

	const name = getName(session);
	const startAt = getStartAt(session);
	const sourceUrl = getSourceUrl(session);
	if (!name || !startAt || !sourceUrl) {
		console.error(`Skipping ${sourceUrl ?? session.id} due to missing name, start, or sourceUrl.`);
		return undefined;
	}

	if (!isUpcoming({ startAt, endAt: getEndAt(session) })) {
		console.error(`Skipping past event ${sourceUrl}`);
		return undefined;
	}

	return {
		name,
		startAt,
		endAt: getEndAt(session) ?? null,
		timezone: TIMEZONE,
		address: getAddress(session),
		price: getPrice(session) ?? null,
		priceIsHtml: false,
		description: getDescription(session) ?? null,
		imageUrls: getImageUrls(session),
		host: getHost(session),
		hostLink: getHostLink(session),
		contact: getContact(session),
		latitude: null,
		longitude: null,
		tags: getTags(session),
		sourceUrl,
		source: SOURCE,
	} satisfies ScrapedEvent;
}

export async function fetchWorkshopSessions({
	limit,
}: {
	limit?: number;
} = {}): Promise<MomenceSession[]> {
	const sessions: MomenceSession[] = [];
	let page = 0;

	while (true) {
		const pageLimit = limit ? Math.min(PAGE_SIZE, limit - sessions.length) : PAGE_SIZE;
		if (pageLimit <= 0) break;

		const params = new URLSearchParams({
			page: String(page),
			pageSize: String(pageLimit),
			timeZone: TIMEZONE,
		});
		for (const type of SESSION_TYPES) params.append(`sessionTypes`, type);

		const url = `${SESSIONS_URL}?${params}`;
		const body = (await customFetch(url, { returnType: `json` })) as MomenceSessionsResponse;
		const payload = Array.isArray(body?.payload) ? body.payload : [];
		if (!payload.length) break;

		sessions.push(...payload);
		console.error(`  page ${page} — ${sessions.length} sessions so far`);

		const total = body.pagination?.totalCount;
		if (typeof total === `number` && sessions.length >= total) break;
		if (payload.length < pageLimit) break;
		if (limit && sessions.length >= limit) break;

		page += 1;
		await sleep(100);
	}

	return limit ? sessions.slice(0, limit) : sessions;
}

export function getName(session: MomenceSession | undefined): string | undefined {
	const name = session?.sessionName?.replace(/\s+/g, ` `).trim();
	return name || undefined;
}

export function getStartAt(session: MomenceSession | undefined): string | undefined {
	return normalizeIso(session?.startsAt);
}

export function getEndAt(session: MomenceSession | undefined): string | undefined {
	const startAt = getStartAt(session);
	const endAt = normalizeIso(session?.endsAt);
	if (!endAt) return undefined;
	if (startAt && Date.parse(endAt) <= Date.parse(startAt)) return undefined;
	return endAt;
}

export function getAddress(session: MomenceSession | undefined): string[] {
	if (!session) return [`Ubud`, `Bali`, `Indonesia`];

	const lines: string[] = [];
	const seen = new Set<string>();
	const push = (raw: string | null | undefined) => {
		const text = raw?.replace(/\s+/g, ` `).trim();
		if (!text) return;
		const key = text.toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		lines.push(text);
	};

	const location = session.location?.replace(/\s+/g, ` `).trim();
	if (location) {
		for (const part of location.split(`,`)) push(part);
	}

	if (!lines?.length) {
		push(`Alchemy Yoga & Meditation Center`);
		push(`Ubud`);
		push(`Bali`);
		push(`Indonesia`);
	} else {
		if (!lines.some((line) => /\bbali\b/i.test(line))) push(`Bali`);
		if (!lines.some((line) => /\bindonesia\b/i.test(line))) push(`Indonesia`);
	}

	return lines;
}

export function getPrice(session: MomenceSession | undefined): string | undefined {
	if (!session) return undefined;
	if (session.freeEvent) return `Free`;

	const amount =
		pickAmount(session.fixedTicketPrice) ??
		pickAmount(session.price) ??
		pickAmount(session.dynamicTicketPriceMin);
	if (amount == null) return undefined;
	if (amount === 0) return `Free`;

	const currency = session.currency?.trim().toLowerCase();
	if (!currency || currency === `idr`) return formatIdr(amount);
	return `${currency.toUpperCase()} ${Math.round(amount).toLocaleString(`en-US`)}`;
}

export function getDescription(session: MomenceSession | undefined): string | undefined {
	// Momence stores the public workshop blurb on `level` for host-schedule rows.
	const raw = session?.level?.trim();
	if (!raw) return undefined;

	if (raw.includes(`<`) && raw.includes(`>`)) {
		return cleanProseHtml(raw) || undefined;
	}

	// Momence soft-wraps mid-sentence; keep blank-line paragraphs only.
	const html = raw
		.replace(/\r\n/g, `\n`)
		.split(/\n{2,}/)
		.map((block) => block.replace(/\n+/g, ` `).replace(/\s+/g, ` `).trim())
		.filter(Boolean)
		.map((block) => `<p>${escapeHtml(block)}</p>`)
		.join(``);
	return cleanProseHtml(html) || undefined;
}

export function getImageUrls(session: MomenceSession | undefined): string[] {
	const url = session?.image?.trim();
	if (!url?.startsWith(`http`)) return [];
	return [url];
}

export function getHost(session: MomenceSession | undefined): string | undefined {
	void session;
	return HOST_NAME;
}

export function getHostLink(session: MomenceSession | undefined): string | undefined {
	void session;
	return HOST_PAGE;
}

export function getContact(session: MomenceSession | undefined): string[] {
	const contacts: string[] = [];
	const push = (raw: string | undefined) => {
		if (!raw) return;
		if (contacts.includes(raw)) return;
		contacts.push(raw);
	};

	push(HOST_PAGE);
	push(getSourceUrl(session));
	return contacts;
}

export function getTags(session: MomenceSession | undefined): string[] {
	if (!session) return [];
	const tags: string[] = [`Workshop`];
	const teacher = session.teacher?.replace(/\s+/g, ` `).trim();
	if (teacher && !/^tbd\b/i.test(teacher)) tags.push(teacher);
	return tags;
}

export function getSourceUrl(session: MomenceSession | undefined): string | undefined {
	const link = session?.link?.trim();
	if (link?.startsWith(`http`)) return link;
	if (session?.id == null) return undefined;
	return `https://momence.com/s/${session.id}`;
}

export function parseCliArgs(argv = process.argv.slice(2)): { limit?: number; files: string[] } {
	let limit: number | undefined;
	const files: string[] = [];

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (RUNNER_FLAGS.has(arg)) continue;
		if (arg === SOURCE) continue;

		if (arg === `--limit` || arg === `-n`) {
			const raw = argv[++i];
			const value = Number(raw);
			if (!raw || !Number.isFinite(value) || value < 1) {
				throw new Error(`Invalid --limit: ${raw}`);
			}
			limit = Math.floor(value);
			continue;
		}

		if (arg.startsWith(`--limit=`)) {
			const value = Number(arg.slice(`--limit=`.length));
			if (!Number.isFinite(value) || value < 1) {
				throw new Error(`Invalid --limit: ${arg}`);
			}
			limit = Math.floor(value);
			continue;
		}

		if (arg.startsWith(`-`)) continue;
		files.push(arg);
	}

	return { limit, files };
}

export function parseMomencePayload(raw: string): MomenceSession[] {
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (Array.isArray(parsed)) return parsed as MomenceSession[];
		if (!parsed || typeof parsed !== `object`) return [];

		const obj = parsed as MomenceSessionsResponse & { item?: MomenceSession; session?: MomenceSession };
		if (Array.isArray(obj.payload)) return obj.payload;
		if (obj.item && typeof obj.item === `object`) return [obj.item];
		if (obj.session && typeof obj.session === `object`) return [obj.session];
		if (`sessionName` in obj || `id` in obj) return [parsed as MomenceSession];
	} catch {
		return [];
	}
	return [];
}

function firstRow(raw: string): MomenceSession | undefined {
	return parseMomencePayload(raw)[0];
}

function isUpcoming({ startAt, endAt }: { startAt: string; endAt?: string }): boolean {
	const now = Date.now() - 6 * 60 * 60 * 1000;
	const endMs = endAt ? Date.parse(endAt) : Number.NaN;
	if (Number.isFinite(endMs) && endMs >= now) return true;
	return Date.parse(startAt) >= now;
}

function normalizeIso(raw: string | null | undefined): string | undefined {
	const value = raw?.trim();
	if (!value) return undefined;
	const ms = Date.parse(value);
	if (!Number.isFinite(ms)) return undefined;
	return value;
}

function pickAmount(raw: number | string | null | undefined): number | undefined {
	if (raw == null || raw === ``) return undefined;
	const amount = typeof raw === `number` ? raw : Number(raw);
	if (!Number.isFinite(amount)) return undefined;
	return amount;
}

function formatIdr(amount: number): string {
	if (amount >= 1000 && amount % 1000 === 0) {
		return `IDR ${amount / 1000}K`;
	}
	return `IDR ${Math.round(amount).toLocaleString(`en-US`)}`;
}

function escapeHtml(text: string) {
	return text
		.replaceAll(`&`, `&amp;`)
		.replaceAll(`<`, `&lt;`)
		.replaceAll(`>`, `&gt;`)
		.replaceAll(`"`, `&quot;`);
}

if (import.meta.main) {
	try {
		const { limit, files } = parseCliArgs();
		const scraper = new WebsiteScraper();
		const events = files?.length
			? await scraper.scrapeHtmlFiles(files)
			: await scraper.scrapeWebsite(limit);
		console.log(JSON.stringify(events, null, 2));
	} catch (error) {
		console.error(`Unhandled error in main execution:`, error);
		process.exit(1);
	}
}

type MomenceSession = {
	id?: number | null;
	hostId?: number | null;
	sessionName?: string | null;
	level?: string | null;
	type?: string | null;
	image?: string | null;
	startsAt?: string | null;
	endsAt?: string | null;
	link?: string | null;
	location?: string | null;
	locationId?: number | null;
	inPerson?: boolean | null;
	price?: number | string | null;
	fixedTicketPrice?: number | string | null;
	dynamicTicketPriceMin?: number | string | null;
	freeEvent?: boolean | null;
	ticketPriceType?: string | null;
	teacher?: string | null;
	isCancelled?: boolean | null;
	currency?: string | null;
	durationMinutes?: number | null;
};

type MomenceSessionsResponse = {
	payload?: MomenceSession[];
	pagination?: {
		page?: number;
		pageSize?: number;
		totalCount?: number;
	};
};
