/**
 * Scrapes balievents.co via their public PostgREST API at api.balievents.co
 * (`active_validated_events` + venues). Venue pins used to be `lat`/`lng`.
 * Newer venues leave those null and store `google_place_id` plus a Maps
 * link. Coordinates come from a pin in that link, from the Maps embed for
 * a cid, or from the place page behind `google_place_id`. Recurring events expand
 * up to 90 days. Names are filtered with the whitelist/blacklist.
 *
 * Usage:
 *   bun run scripts/scrape-balievents.ts
 */
import { ScrapedEvent } from "../src/lib/types.ts";
import { WebsiteScraperInterface, cleanProseHtml, dateToIsoStr, sleep } from "./common.ts";
import { matchesBlackListWords, matchesWhiteListWords } from "../src/whitelistWords.ts";

const SUPABASE_URL = `https://api.balievents.co`;
const SUPABASE_KEY = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJiYWxpZXZlbnRzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk4ODU1MDYsImV4cCI6MjEwNTI0NTUwNn0.JO3F9sXjYp3ojst91YbX4kcJSCkjsvSUkvjGE1BuxT4`;
const SITE_BASE = `https://www.balievents.co`;
const TIMEZONE = `Asia/Makassar`;
const PAGE_SIZE = 100;
const OCCURRENCE_DAYS_AHEAD = 90;

const DAY_NAME_TO_JS: Record<string, number> = {
	Sun: 0,
	Mon: 1,
	Tue: 2,
	Wed: 3,
	Thu: 4,
	Fri: 5,
	Sat: 6,
};

const EVENT_COLUMNS = [
	`id`,
	`title`,
	`slug`,
	`image`,
	`event_image`,
	`date`,
	`time`,
	`end_time`,
	`venue`,
	`location`,
	`price`,
	`promoted_price`,
	`description`,
	`ticket_url`,
	`tag`,
	`category`,
	`frequency`,
	`organizer_instagram`,
	`artist_name`,
	`artist_instagram`,
	`is_festival`,
	`event_timestamp`,
	`start_dates`,
] as const;

const VENUE_COLUMNS = [`id`, `name`, `location`, `lat`, `lng`, `address`, `google_place_id`, `slug`] as const;

export class WebsiteScraper implements WebsiteScraperInterface {
	#venueCoordinates = new Map<string, { lat: number; lng: number } | null>();
	#placeGeocodeDisabled = false;

	async scrapeWebsite(): Promise<ScrapedEvent[]> {
		const allEvents: ScrapedEvent[] = [];

		console.error(`Fetching BaliEvents via PostgREST...`);
		await this.assertExpectedSchema();

		const rangeStart = startOfLocalDay(new Date(), TIMEZONE);
		const rangeEnd = addDays(rangeStart, OCCURRENCE_DAYS_AHEAD);

		const [rows, venues] = await Promise.all([this.fetchAllEvents({ rangeStart, rangeEnd }), this.fetchAllVenues()]);
		const venueByKey = indexVenues(venues);
		const candidateIds = rows
			.filter((row) => {
				const name = this.extractNameFromRow(row);
				if (!name) return false;
				if (matchesBlackListWords(name) || !matchesWhiteListWords(name)) return false;
				return true;
			})
			.map((row) => row.id);
		console.error(`Fetched ${rows.length} future events and ${venues.length} venues (${candidateIds.length} whitelist matches).`);
		const whatsappByEventId = await this.fetchWhatsappByEventIds(candidateIds);
		console.error(`Mapping events...`);

		for (const row of rows) {
			try {
				const events = await this.rowToEvents({
					row,
					venueByKey,
					whatsappByEventId,
					rangeStart,
					rangeEnd,
				});
				allEvents.push(...events);
			} catch (error) {
				console.error(`Failed to process event ${row.id} (${row.title}):`, error);
			}
		}

		console.error(`--- Scraping finished. Total events collected: ${allEvents.length} ---`);
		return allEvents;
	}

	async scrapeHtmlFiles(filePath: string[]): Promise<ScrapedEvent[]> {
		throw new Error(`Method not implemented.` + filePath);
	}

	async extractEventData(html: string, url: string): Promise<ScrapedEvent | undefined> {
		throw new Error(`Method not implemented.` + html + url);
	}

	extractName(html: string): string | undefined {
		throw new Error(`Method not implemented.` + html);
	}
	extractStartAt(html: string): string | undefined {
		throw new Error(`Method not implemented.` + html);
	}
	extractEndAt(html: string): string | undefined {
		throw new Error(`Method not implemented.` + html);
	}
	extractAddress(html: string): string[] | undefined {
		throw new Error(`Method not implemented.` + html);
	}
	extractPrice(html: string): string | undefined {
		throw new Error(`Method not implemented.` + html);
	}
	extractDescription(html: string): string | undefined {
		throw new Error(`Method not implemented.` + html);
	}
	extractImageUrls(html: string): string[] | undefined {
		throw new Error(`Method not implemented.` + html);
	}
	extractHost(html: string): string | undefined {
		throw new Error(`Method not implemented.` + html);
	}
	extractHostLink(html: string): string | undefined {
		throw new Error(`Method not implemented.` + html);
	}
	extractTags(html: string): string[] | undefined {
		throw new Error(`Method not implemented.` + html);
	}

	private async assertExpectedSchema() {
		const checks = [
			{
				label: `active_validated_events`,
				path: `active_validated_events`,
				select: EVENT_COLUMNS.join(`,`),
			},
			{
				label: `venues`,
				path: `venues`,
				select: VENUE_COLUMNS.join(`,`),
			},
		];

		for (const check of checks) {
			const params = new URLSearchParams({
				select: check.select,
				limit: `0`,
			});
			const res = await fetch(`${SUPABASE_URL}/rest/v1/${check.path}?${params}`, {
				headers: supabaseHeaders(),
			});
			if (res.ok) continue;
			throw new Error(
				`BaliEvents schema check failed for ${check.label}: expected columns missing or unreadable. ${res.status} ${await res.text()}`,
			);
		}

		console.error(`Schema check passed for events and venues.`);
	}

	private async fetchAllEvents(args: { rangeStart: Date; rangeEnd: Date }): Promise<BaliEventsRow[]> {
		const { rangeStart, rangeEnd } = args;
		const rows: BaliEventsRow[] = [];
		let offset = 0;
		const today = formatDateOnly(rangeStart);
		const futureStartDates = datesBetween({ start: rangeStart, end: rangeEnd });
		// Only future rows: timestamp >= today, recurring templates, or start_dates overlapping the window.
		const paramsBase = {
			select: EVENT_COLUMNS.join(`,`),
			or: `(event_timestamp.gte.${today},frequency.in.(weekly,daily),start_dates.ov.{${futureStartDates.join(`,`)}})`,
			order: `event_timestamp.asc`,
			limit: String(PAGE_SIZE),
		};

		while (true) {
			const params = new URLSearchParams({
				...paramsBase,
				offset: String(offset),
			});

			const res = await fetch(`${SUPABASE_URL}/rest/v1/active_validated_events?${params}`, { headers: supabaseHeaders() });
			if (!res.ok) throw new Error(`Events query failed: ${res.status} ${await res.text()}`);

			const page = (await res.json()) as BaliEventsRow[];
			rows.push(...page);
			console.error(`  events offset ${offset} — ${rows.length} rows so far`);

			if (page.length < PAGE_SIZE) break;
			offset += PAGE_SIZE;
			await sleep(100);
		}

		return rows;
	}

	private async fetchAllVenues(): Promise<BaliVenue[]> {
		const rows: BaliVenue[] = [];
		let offset = 0;

		while (true) {
			const params = new URLSearchParams({
				select: VENUE_COLUMNS.join(`,`),
				order: `name.asc`,
				limit: String(PAGE_SIZE),
				offset: String(offset),
			});

			const res = await fetch(`${SUPABASE_URL}/rest/v1/venues?${params}`, {
				headers: supabaseHeaders(),
			});
			if (!res.ok) throw new Error(`Venues query failed: ${res.status} ${await res.text()}`);

			const page = (await res.json()) as BaliVenue[];
			rows.push(...page);
			if (page.length < PAGE_SIZE) break;
			offset += PAGE_SIZE;
			await sleep(100);
		}

		return rows;
	}

	private async fetchWhatsappByEventIds(eventIds: string[]) {
		const whatsappByEventId = new Map<string, string>();
		if (!eventIds?.length) return whatsappByEventId;

		const concurrency = 8;
		for (let i = 0; i < eventIds.length; i += concurrency) {
			const chunk = eventIds.slice(i, i + concurrency);
			await Promise.all(
				chunk.map(async (eventId) => {
					try {
						const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_event_sensitive_fields`, {
							method: `POST`,
							headers: {
								...supabaseHeaders(),
								"Content-Type": `application/json`,
							},
							body: JSON.stringify({ p_event_id: eventId }),
						});
						if (!res.ok) {
							console.error(`WhatsApp lookup failed for ${eventId}: ${res.status} ${await res.text()}`);
							return;
						}

						const page = (await res.json()) as { contact_whatsapp?: string | null }[];
						const whatsapp = page?.[0]?.contact_whatsapp?.trim();
						if (!whatsapp) return;
						whatsappByEventId.set(eventId, whatsapp);
					} catch (error) {
						console.error(`WhatsApp lookup failed for ${eventId}:`, error);
					}
				}),
			);
			await sleep(50);
		}

		console.error(`Resolved WhatsApp for ${whatsappByEventId.size}/${eventIds.length} whitelist events.`);
		return whatsappByEventId;
	}

	private async rowToEvents(args: {
		row: BaliEventsRow;
		venueByKey: Map<string, BaliVenue>;
		whatsappByEventId: Map<string, string>;
		rangeStart: Date;
		rangeEnd: Date;
	}): Promise<ScrapedEvent[]> {
		const { row, venueByKey, whatsappByEventId, rangeStart, rangeEnd } = args;

		const name = this.extractNameFromRow(row);
		if (!name) return [];
		if (matchesBlackListWords(name) || !matchesWhiteListWords(name)) {
			console.error(`Skipping ${name} (title failed whitelist/blacklist filter)`);
			return [];
		}

		const occurrenceDates = this.getOccurrenceDates({ row, rangeStart, rangeEnd });
		if (!occurrenceDates?.length) return [];

		const description = this.extractDescriptionFromRow(row);
		const address = this.extractAddressFromRow(row);
		const price = this.extractPriceFromRow(row);
		const imageUrls = this.extractImageUrlsFromRow(row);
		const host = this.extractHostFromRow(row);
		const hostLink = this.extractHostLinkFromRow(row);
		const tags = this.extractTagsFromRow(row);
		const contact = this.extractContactFromRow(row, whatsappByEventId.get(row.id));
		const coords = await this.resolveCoordinates({ row, venueByKey });

		const events: ScrapedEvent[] = [];
		for (const occurrenceDate of occurrenceDates) {
			try {
				const startAt = this.buildStartAt(row, occurrenceDate);
				if (!startAt) continue;
				const endAt = this.buildEndAt(row, occurrenceDate);

				events.push({
					name,
					description,
					imageUrls,
					startAt,
					endAt,
					address,
					price,
					priceIsHtml: false,
					host,
					hostLink,
					contact,
					latitude: coords?.lat,
					longitude: coords?.lng,
					timezone: coords?.timezone ?? TIMEZONE,
					tags,
					sourceUrl: this.buildSourceUrl(row),
					source: `balievents`,
				} satisfies ScrapedEvent);
			} catch (error) {
				console.error(`Failed to map occurrence for ${row.id} (${row.title}):`, error);
			}
		}
		return events;
	}

	private extractNameFromRow(row: BaliEventsRow): string | undefined {
		const title = row.title?.replace(/\s+/g, ` `).trim();
		if (!title) return undefined;
		return title;
	}

	private extractDescriptionFromRow(row: BaliEventsRow): string | undefined {
		const raw = row.description?.trim();
		if (!raw) return undefined;

		if (raw.includes(`<`) && raw.includes(`>`)) {
			return cleanProseHtml(raw) || undefined;
		}

		const html = raw
			.split(/\r?\n+/)
			.map((line) => line.trim())
			.filter(Boolean)
			.map((line) => `<p>${escapeHtml(line)}</p>`)
			.join(``);
		return cleanProseHtml(html) || undefined;
	}

	private extractAddressFromRow(row: BaliEventsRow): string[] {
		const lines: string[] = [];
		if (row.venue?.trim()) lines.push(row.venue.trim());
		if (row.location?.trim()) {
			const location = row.location.trim();
			if (!lines.some((line) => line.toLowerCase() === location.toLowerCase())) {
				lines.push(location);
			}
		}
		if (!lines?.length) lines.push(`Bali`);
		return lines;
	}

	private extractPriceFromRow(row: BaliEventsRow): string | undefined {
		const promoted = row.promoted_price?.trim();
		const price = promoted || row.price?.trim();
		if (!price) return undefined;
		if (/^free$/i.test(price)) return `Free`;
		if (/^see tickets$/i.test(price)) return undefined;
		return price;
	}

	private extractImageUrlsFromRow(row: BaliEventsRow): string[] {
		const urls: string[] = [];
		for (const candidate of [row.image, row.event_image]) {
			const url = candidate?.trim();
			if (!url?.startsWith(`http`)) continue;
			if (urls.includes(url)) continue;
			urls.push(url);
		}
		return urls;
	}

	private extractHostFromRow(row: BaliEventsRow): string | undefined {
		const artist = row.artist_name?.trim();
		if (artist) return artist;
		const venue = row.venue?.trim();
		if (venue) return venue;
		return undefined;
	}

	private extractHostLinkFromRow(row: BaliEventsRow): string | undefined {
		return toInstagramUrl(row.artist_instagram) || toInstagramUrl(row.organizer_instagram);
	}

	private extractContactFromRow(row: BaliEventsRow, contactWhatsapp?: string): string[] {
		const contact: string[] = [];

		const artistIg = toInstagramUrl(row.artist_instagram);
		if (artistIg) contact.push(artistIg);

		const organizerIg = toInstagramUrl(row.organizer_instagram);
		if (organizerIg && !contact.includes(organizerIg)) contact.push(organizerIg);

		const whatsapp = toWhatsappUrl(contactWhatsapp);
		if (whatsapp && !contact.includes(whatsapp)) contact.push(whatsapp);

		const ticketUrl = row.ticket_url?.trim();
		if (ticketUrl?.startsWith(`http`) && !contact.includes(ticketUrl)) contact.push(ticketUrl);

		return contact;
	}

	private extractTagsFromRow(row: BaliEventsRow): string[] {
		const tags = new Set<string>();
		if (row.tag?.trim()) tags.add(row.tag.trim());
		if (row.is_festival) tags.add(`festival`);
		return [...tags];
	}

	private buildSourceUrl(row: BaliEventsRow): string {
		const slug = row.slug?.trim();
		if (slug) return `${SITE_BASE}/event/${slug}`;
		return `${SITE_BASE}/event/${row.id}`;
	}

	private buildStartAt(row: BaliEventsRow, occurrenceDate: Date): string | undefined {
		const time = parseTime(row.time) ?? { hour: 0, minute: 0 };
		return dateToIsoStr(
			occurrenceDate.getFullYear(),
			occurrenceDate.getMonth() + 1,
			occurrenceDate.getDate(),
			time.hour,
			time.minute,
			TIMEZONE,
			false,
		);
	}

	private buildEndAt(row: BaliEventsRow, occurrenceDate: Date): string | undefined {
		const startTime = parseTime(row.time) ?? { hour: 0, minute: 0 };
		const endTime = parseTime(row.end_time) ?? {
			hour: startTime.hour + 2,
			minute: startTime.minute,
		};

		let endDate = occurrenceDate;
		let endHour = endTime.hour;
		let endMinute = endTime.minute;

		if (endHour >= 24) {
			endDate = addDays(occurrenceDate, Math.floor(endHour / 24));
			endHour = endHour % 24;
		} else if (endHour < startTime.hour || (endHour === startTime.hour && endMinute <= startTime.minute)) {
			endDate = addDays(occurrenceDate, 1);
		}

		return dateToIsoStr(endDate.getFullYear(), endDate.getMonth() + 1, endDate.getDate(), endHour, endMinute, TIMEZONE, false);
	}

	private getOccurrenceDates(args: { row: BaliEventsRow; rangeStart: Date; rangeEnd: Date }): Date[] {
		const { row, rangeStart, rangeEnd } = args;

		if (row.start_dates?.length) {
			return row.start_dates
				.map((value) => parseDateOnly(value))
				.filter((date): date is Date => {
					if (!date) return false;
					if (date < rangeStart) return false;
					if (date > rangeEnd) return false;
					return true;
				});
		}

		const frequency = row.frequency?.toLowerCase() || `once`;

		if (frequency === `once`) {
			const onceDate = this.resolveOnceDate(row);
			if (!onceDate) return [];
			if (onceDate < rangeStart || onceDate > rangeEnd) return [];
			return [onceDate];
		}

		if (frequency === `daily`) {
			const dates: Date[] = [];
			for (let cursor = new Date(rangeStart); cursor <= rangeEnd; cursor = addDays(cursor, 1)) {
				dates.push(new Date(cursor));
			}
			return dates;
		}

		if (frequency === `weekly`) {
			const weekday = this.resolveWeekday(row);
			if (weekday === undefined) return [];
			const dates: Date[] = [];
			for (let cursor = new Date(rangeStart); cursor <= rangeEnd; cursor = addDays(cursor, 1)) {
				if (cursor.getDay() !== weekday) continue;
				dates.push(new Date(cursor));
			}
			return dates;
		}

		console.error(`Unrecognized frequency for ${row.id}: ${row.frequency}`);
		return [];
	}

	private resolveOnceDate(row: BaliEventsRow): Date | undefined {
		if (row.start_dates?.length) return parseDateOnly(row.start_dates[0]);
		return localDateFromEventTimestamp(row);
	}

	private resolveWeekday(row: BaliEventsRow): number | undefined {
		const fromDateField = row.date?.trim().match(/^([A-Za-z]{3})\b/);
		if (fromDateField) {
			const weekday = DAY_NAME_TO_JS[fromDateField[1]];
			if (weekday !== undefined) return weekday;
		}

		const localDate = localDateFromEventTimestamp(row);
		if (!localDate) return undefined;
		return localDate.getDay();
	}

	private async resolveCoordinates(args: { row: BaliEventsRow; venueByKey: Map<string, BaliVenue> }) {
		const venue = lookupVenue(args.venueByKey, args.row.venue, args.row.location);
		if (!venue) return undefined;
		if (this.#venueCoordinates.has(venue.id)) {
			const cached = this.#venueCoordinates.get(venue.id);
			return cached ? { ...cached, timezone: TIMEZONE } : undefined;
		}

		const coords = await this.lookupVenueCoordinates(venue);
		this.#venueCoordinates.set(venue.id, coords ?? null);
		return coords ? { ...coords, timezone: TIMEZONE } : undefined;
	}

	private async lookupVenueCoordinates(venue: BaliVenue) {
		const direct = coordinatesFromVenueFields(venue);
		if (direct) return direct;

		const cid = cidFromMapsUrl(venue.address);
		if (cid) {
			const fromCid = await coordinatesFromCidEmbed(cid);
			if (fromCid) return fromCid;
		}

		if (venue.google_place_id) {
			const fromPlacePage = await coordinatesFromPlacePage(venue.google_place_id);
			if (fromPlacePage) return fromPlacePage;
		}

		const apiKey = process.env.GOOGLE_MAPS_API_KEY || ``;
		if (apiKey && venue.google_place_id && !this.#placeGeocodeDisabled) {
			return await this.geocodePlaceId({ placeId: venue.google_place_id, apiKey });
		}
		return undefined;
	}

	private async geocodePlaceId(args: { placeId: string; apiKey: string }) {
		try {
			const url = new URL(`https://maps.googleapis.com/maps/api/geocode/json`);
			url.searchParams.set(`place_id`, args.placeId);
			url.searchParams.set(`key`, args.apiKey);
			const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
			if (!res.ok) {
				console.error(`Place geocode failed ${res.status} for ${args.placeId}`);
				return undefined;
			}
			const payload = (await res.json()) as GeocodePayload;
			if (payload.status === `REQUEST_DENIED` || payload.status === `INVALID_REQUEST`) {
				this.#placeGeocodeDisabled = true;
				console.error(`Place geocode disabled: ${payload.status} ${payload.error_message ?? ``}`.trim());
				return undefined;
			}
			return coordinatesFromGeocodePayload(payload);
		} catch (error) {
			console.error(`Place geocode failed for ${args.placeId}`, error);
			return undefined;
		}
	}
}

function supabaseHeaders() {
	return {
		apikey: SUPABASE_KEY,
		Authorization: `Bearer ${SUPABASE_KEY}`,
		Accept: `application/json`,
	};
}

function formatDateOnly(date: Date) {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, `0`);
	const day = String(date.getDate()).padStart(2, `0`);
	return `${year}-${month}-${day}`;
}

function datesBetween(args: { start: Date; end: Date }) {
	const dates: string[] = [];
	for (let cursor = new Date(args.start); cursor <= args.end; cursor = addDays(cursor, 1)) {
		dates.push(formatDateOnly(cursor));
	}
	return dates;
}

function indexVenues(venues: BaliVenue[]) {
	const map = new Map<string, BaliVenue>();
	for (const venue of venues) {
		const name = venue.name?.trim();
		if (!name) continue;
		const location = venue.location?.trim() || ``;
		map.set(venueKey(name, location), venue);
		if (!map.has(venueKey(name, ``))) map.set(venueKey(name, ``), venue);
	}
	return map;
}

export function coordinatesFromMapsUrl(url: string | null | undefined) {
	if (!url) return undefined;
	const pin = url.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
	if (pin) return coordinatePair({ lat: Number(pin[1]), lng: Number(pin[2]) });

	// Directions links store the pin as !1d<lng>!2d<lat>. The @ pair is only the viewport.
	const dataPin = url.match(/!1d(-?\d+(?:\.\d+)?)!2d(-?\d+(?:\.\d+)?)/);
	if (dataPin) {
		const pair = coordinatePair({ lat: Number(dataPin[2]), lng: Number(dataPin[1]) });
		if (pair) return pair;
	}

	const viewport = url.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
	if (!viewport) return undefined;
	return coordinatePair({ lat: Number(viewport[1]), lng: Number(viewport[2]) });
}

export function featureIdFromMapsHtml(html: string) {
	const decoded = html.replace(/%3A/gi, `:`);
	return decoded.match(/(0x[0-9a-f]+:0x[0-9a-f]+)/i)?.[1];
}

export function cidFromFeatureId(featureId: string) {
	const hex = featureId.split(`:`)[1];
	if (!hex?.startsWith(`0x`)) return undefined;
	try {
		return BigInt(hex).toString(10);
	} catch {
		return undefined;
	}
}

export function coordinatesFromMapsEmbed(html: string) {
	const match = html.match(/\["0x[0-9a-f]+:0x[0-9a-f]+","(?:\\.|[^"\\])*",\[(-?\d+\.\d+),(-?\d+\.\d+)\]/i);
	if (!match) return undefined;
	return coordinatePair({ lat: Number(match[1]), lng: Number(match[2]) });
}

export function coordinatesFromGeocodePayload(payload: GeocodePayload) {
	if (payload.status !== `OK`) return undefined;
	const location = payload.results?.[0]?.geometry?.location;
	if (typeof location?.lat !== `number` || typeof location.lng !== `number`) return undefined;
	return coordinatePair({ lat: location.lat, lng: location.lng });
}

function coordinatesFromVenueFields(venue: BaliVenue) {
	if (typeof venue.lat === `number` && typeof venue.lng === `number`) {
		const direct = coordinatePair({ lat: venue.lat, lng: venue.lng });
		if (direct) return direct;
	}
	return coordinatesFromMapsUrl(venue.address);
}

const MAPS_HEADERS = {
	"User-Agent": `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36`,
	"Accept-Language": `en`,
};

function cidFromMapsUrl(url: string | null | undefined) {
	const match = url?.match(/[?&]cid=(\d+)/);
	return match?.[1];
}

async function coordinatesFromCidEmbed(cid: string) {
	try {
		const res = await fetch(`https://www.google.com/maps?cid=${cid}&output=embed&hl=en`, {
			redirect: `follow`,
			signal: AbortSignal.timeout(15_000),
			headers: MAPS_HEADERS,
		});
		if (!res.ok) return undefined;
		return coordinatesFromMapsEmbed(await res.text());
	} catch (error) {
		console.error(`Maps embed failed for cid ${cid}`, error);
		return undefined;
	}
}

async function coordinatesFromPlacePage(placeId: string) {
	try {
		const res = await fetch(`https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(placeId)}`, {
			redirect: `follow`,
			signal: AbortSignal.timeout(15_000),
			headers: MAPS_HEADERS,
		});
		if (!res.ok) return undefined;
		const featureId = featureIdFromMapsHtml(await res.text());
		if (!featureId) return undefined;
		const cid = cidFromFeatureId(featureId);
		if (!cid) return undefined;
		return await coordinatesFromCidEmbed(cid);
	} catch (error) {
		console.error(`Place page failed for ${placeId}`, error);
		return undefined;
	}
}

function coordinatePair(args: { lat: number; lng: number }) {
	const { lat, lng } = args;
	if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
	if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return undefined;
	if (lat === 0 && lng === 0) return undefined;
	return { lat, lng };
}

function lookupVenue(venueByKey: Map<string, BaliVenue>, venueName: string | null | undefined, location: string | null | undefined) {
	const name = venueName?.trim();
	if (!name) return undefined;
	const loc = location?.trim() || ``;
	return venueByKey.get(venueKey(name, loc)) || venueByKey.get(venueKey(name, ``));
}

function venueKey(name: string, location: string) {
	return `${name.toLowerCase()}|${location.toLowerCase()}`;
}

function parseTime(value: string | null | undefined) {
	if (!value) return undefined;
	const match = value.match(/^(\d{1,2}):(\d{2})/);
	if (!match) return undefined;
	const hour = Number(match[1]);
	const minute = Number(match[2]);
	if (hour > 23 || minute > 59) return undefined;
	return { hour, minute };
}

function parseDateOnly(value: string | null | undefined) {
	if (!value) return undefined;
	const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
	if (!match) return undefined;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	return new Date(year, month - 1, day);
}

function localDateFromEventTimestamp(row: BaliEventsRow): Date | undefined {
	const ts = row.event_timestamp?.trim();
	if (!ts) return undefined;

	const match = ts.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
	if (!match) return undefined;

	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	const time = parseTime(row.time);

	// Most rows store event_timestamp in UTC; older weekly rows store local wall time.
	if (time && (hour + 8) % 24 === time.hour && minute === time.minute) {
		const utcMs = Date.UTC(year, month - 1, day, hour, minute);
		const baliMs = utcMs + 8 * 60 * 60 * 1000;
		const bali = new Date(baliMs);
		return new Date(bali.getUTCFullYear(), bali.getUTCMonth(), bali.getUTCDate());
	}

	return new Date(year, month - 1, day);
}

function addDays(date: Date, days: number) {
	const next = new Date(date);
	next.setDate(next.getDate() + days);
	return next;
}

function startOfLocalDay(date: Date, timeZone: string) {
	const parts = new Intl.DateTimeFormat(`en-CA`, {
		timeZone,
		year: `numeric`,
		month: `2-digit`,
		day: `2-digit`,
	}).formatToParts(date);
	const year = Number(parts.find((part) => part.type === `year`)?.value);
	const month = Number(parts.find((part) => part.type === `month`)?.value);
	const day = Number(parts.find((part) => part.type === `day`)?.value);
	return new Date(year, month - 1, day);
}

function toInstagramUrl(value: string | null | undefined) {
	const raw = value?.trim();
	if (!raw) return undefined;
	if (raw.startsWith(`http`)) return raw;
	const username = raw
		.replace(/^@/, ``)
		.replace(/^instagram\.com\//i, ``)
		.replace(/\/$/, ``);
	if (!username) return undefined;
	return `https://instagram.com/${username}`;
}

function toWhatsappUrl(value: string | null | undefined) {
	const raw = value?.trim();
	if (!raw) return undefined;
	if (/^https?:\/\/(www\.)?(wa\.me|api\.whatsapp\.com)\//i.test(raw)) return raw;

	const digits = raw.replace(/\D/g, ``);
	if (!digits) return undefined;
	return `https://wa.me/${digits}`;
}

function escapeHtml(text: string) {
	return text.replaceAll(`&`, `&amp;`).replaceAll(`<`, `&lt;`).replaceAll(`>`, `&gt;`).replaceAll(`"`, `&quot;`);
}

if (import.meta.main) {
	try {
		const scraper = new WebsiteScraper();
		const events = await scraper.scrapeWebsite();
		console.log(JSON.stringify(events, null, 2));
	} catch (error) {
		console.error(`Unhandled error in main execution:`, error);
		process.exit(1);
	}
}

type BaliEventsRow = {
	id: string;
	title: string | null;
	slug: string | null;
	image: string | null;
	event_image: string | null;
	date: string | null;
	time: string | null;
	end_time: string | null;
	venue: string | null;
	location: string | null;
	price: string | null;
	promoted_price: string | null;
	description: string | null;
	ticket_url: string | null;
	tag: string | null;
	category: string | null;
	frequency: string | null;
	organizer_instagram: string | null;
	artist_name: string | null;
	artist_instagram: string | null;
	is_festival: boolean | null;
	event_timestamp: string | null;
	start_dates: string[] | null;
};

type BaliVenue = {
	id: string;
	name: string | null;
	location: string | null;
	lat: number | null;
	lng: number | null;
	address: string | null;
	google_place_id: string | null;
	slug: string | null;
};

type GeocodePayload = {
	status?: string;
	error_message?: string;
	results?: Array<{
		geometry?: { location?: { lat?: number; lng?: number } };
	}>;
};
