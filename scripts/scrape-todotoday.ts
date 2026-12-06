/**
 * Scrapes todo.today via public HTTP APIs (listings + admin-ajax details).
 * Contact links live behind `/go/{code}` pages, which answer 404 and put the
 * real destination in a client-side redirect. Locations are the home-page
 * location cards (`a.todo-home-card`). TODOTODAY_LOCATIONS overrides that discovery.
 *
 * Usage:
 *   bun run scripts/scrape-todotoday.ts
 *   TODOTODAY_LOCATIONS=ubud,canggu bun run scripts/scrape-todotoday.ts
 *   bun run scripts/scrape-todotoday.ts --listings-only
 */
import { ScrapedEvent } from '../src/lib/types.ts';
import { WebsiteScraperInterface, cleanProseHtml, dateToIsoStr, TimeZoneString } from './common.ts';
import { BrowserSession } from './browserSession.ts';
import { geocodeAddressCached } from '../src/lib/server/google.script.ts';
import * as cheerio from 'cheerio';

const BASE_URL = `https://todo.today`;
const LISTING_API = `${BASE_URL}/api/todo-today/v1/events`;
const ADMIN_AJAX = `${BASE_URL}/wp-admin/admin-ajax.php`;

/** Channel → IANA zone for local wall-clock times. Prefer this over the API when both exist
 * (Todo.Today's CMS has wrong zones for some channels, e.g. Lombok as Asia/Jakarta). */
const LOCATION_TIMEZONES: Record<string, TimeZoneString> = {
	ubud: `Asia/Makassar`,
	canggu: `Asia/Makassar`,
	uluwatu: `Asia/Makassar`,
	'kuta-lombok': `Asia/Makassar`, // WITA, not WIB — API incorrectly returns Asia/Jakarta
	'koh-phangan': `Asia/Bangkok`,
	pai: `Asia/Bangkok`,
	bangkok: `Asia/Bangkok`,
	'chiang-mai': `Asia/Bangkok`,
	'koh-tao': `Asia/Bangkok`,
	samui: `Asia/Bangkok`,
	phuket: `Asia/Bangkok`,
	'south-goa': `Asia/Kolkata`,
};

const KNOWN_TIME_ZONES = new Set<string>([
	`Asia/Ho_Chi_Minh`,
	`Asia/Makassar`,
	`Asia/Jakarta`,
	`Asia/Bangkok`,
	`Asia/Kolkata`,
	`Europe/Berlin`,
]);

/**
 * Requests are already spaced out by the session, so this only controls how much
 * parsing and geocoding overlaps the wait for the next slot.
 */
const DETAIL_CONCURRENCY = 3;

export class WebsiteScraper implements WebsiteScraperInterface {
	async scrapeWebsite(): Promise<ScrapedEvent[]> {
		const allEvents: ScrapedEvent[] = [];
		const locationResults: LocationFetchResult[] = [];
		let locationsWithEvents = 0;
		const listingsOnly = isListingsOnlyRun();
		const session = new BrowserSession({
			acceptLanguage: `en-US,en;q=0.9,id;q=0.8`,
			minGapMs: 700,
			maxGapMs: 2000,
		});

		try {
			// Home page visit also seeds cookies and referer for the later API calls.
			const locations = await resolveLocations(session);

			for (const location of locations) {
				console.error(`Scraping events for ${location.href}...`);
				let locationOk = true;
				let listingCount = 0;

				for (const day of [`today`, `tomorrow`] as const) {
					try {
						const listingEvents = await fetchListingEvents({ session, location: location.slug, day });
						listingCount += listingEvents.length;
						if (!listingEvents.length) {
							console.warn(`No ${day} events for ${location.slug}`);
							continue;
						}

						locationsWithEvents += 1;
						if (listingsOnly) {
							console.error(`[${location.slug}/${day}] ${listingEvents.length} listing events`);
							continue;
						}

						console.error(`[${location.slug}/${day}] ${listingEvents.length} listing events — enriching...`);

						const events = await mapWithConcurrency({
							items: listingEvents,
							concurrency: DETAIL_CONCURRENCY,
							mapper: async (listingEvent) => {
								try {
									return await this.extractEventFromListing({
										session,
										listingEvent,
										location: location.slug,
									});
								} catch (error) {
									console.error(`[${location.slug}/${day}] Failed ${listingEvent.slug ?? listingEvent.id}`, error);
									return undefined;
								}
							},
						});

						const extracted = events.filter((event): event is ScrapedEvent => Boolean(event));
						allEvents.push(...extracted);
						console.error(`[${location.slug}/${day}] Extracted ${extracted.length}/${listingEvents.length}`);
					} catch (error) {
						locationOk = false;
						console.error(`Failed to scrape ${day} events for ${location.slug}`, error);
						continue;
					}
				}

				locationResults.push({ href: location.href, ok: locationOk, listingCount });
				console.error(`${locationOk ? `Fetched` : `Failed`} ${location.href} (${listingCount} listings)`);
			}

			logLocationResults(locationResults);

			if (locationsWithEvents === 0) {
				throw new Error(`No events found! Failed to fetch API data for all locations.`);
			}

			if (listingsOnly) {
				console.error(`--- Listings-only run finished. Event enrichment was skipped. ---`);
			} else {
				console.error(`--- Scraping finished. Total events collected: ${allEvents.length} ---`);
			}
			return allEvents;
		} finally {
			await session.close();
		}
	}

	scrapeHtmlFiles(filePath: string[]): Promise<ScrapedEvent[]> {
		throw new Error(`Method not implemented.` + filePath);
	}

	extractEventData(html: string, url: string): Promise<ScrapedEvent> {
		throw new Error(`Method not implemented.` + html + url);
	}

	private async extractEventFromListing(args: {
		session: BrowserSession;
		listingEvent: TtListingEvent;
		location: string;
	}): Promise<ScrapedEvent | undefined> {
		const { session, listingEvent, location } = args;
		if (!listingEvent.name || !listingEvent.link) return undefined;

		const parsed = parseEventUrl(listingEvent.link);
		if (!parsed) return undefined;

		const detailData = await fetchSingleEvent({ session, params: parsed });

		const timeZone = resolveTimeZone({
			location,
			apiTimezone: detailData?.location?.timezone,
		});

		const dateStr = detailData?.start_date || `${parsed.year}-${parsed.month}-${parsed.day}`;
		const startTime = detailData?.start_time ?? listingEvent.start_time ?? undefined;
		const endTime = detailData?.end_time ?? listingEvent.end_time ?? undefined;
		// Multi-day retreats often have no clock time — treat as all-day starting midnight.
		const startAt = buildIsoFromApiDate({
			dateStr,
			timeStr: startTime || `00:00:00`,
			timeZone,
		});
		if (!startAt) return undefined;

		const endAt =
			endTime || detailData?.end_date
				? buildEndIso({
						startDateStr: dateStr,
						endDateStr: detailData?.end_date || undefined,
						startTimeStr: startTime || `00:00:00`,
						endTimeStr: endTime || `23:59:00`,
						timeZone,
					})
				: undefined;

		const venueName = detailData?.venue?.name?.trim() || listingEvent.venue?.trim();
		const venueArea = detailData?.venue?.area?.trim() || listingEvent.area?.trim();
		const googleMap = detailData?.venue?.google_map_link?.trim() || listingEvent.google_map?.trim();

		const address = [venueName, formatLocationName(location)].filter(Boolean) as string[];
		const venueLat = detailData?.venue?.lat ? Number.parseFloat(detailData.venue.lat) : undefined;
		const venueLng = detailData?.venue?.lng ? Number.parseFloat(detailData.venue.lng) : undefined;
		const hasVenueCoordinates = venueLat !== undefined && venueLng !== undefined && !Number.isNaN(venueLat) && !Number.isNaN(venueLng);
		const apiKey = process.env.GOOGLE_MAPS_API_KEY || ``;
		let geocodeResult: { lat: number; lng: number } | null = null;
		if (!hasVenueCoordinates && apiKey && (googleMap || venueName || venueArea)) {
			try {
				geocodeResult = await geocodeAddressCached({
					addressLines: [venueName, venueArea, formatLocationName(location)].filter(Boolean) as string[],
					apiKey,
				});
			} catch (error) {
				console.error(`Geocode failed for ${venueName ?? listingEvent.slug}`, error);
			}
		}

		let coordinates: { lat: number; lng: number } | null | undefined;
		if (hasVenueCoordinates && venueLat !== undefined && venueLng !== undefined) {
			coordinates = { lat: venueLat, lng: venueLng };
		} else if (googleMap || venueName || venueArea) {
			coordinates = geocodeResult;
		}

		const creatorName = detailData?.creator?.name || listingEvent.creator_name;
		const host = creatorName && creatorName.toLowerCase() !== `todo.today` ? creatorName : undefined;
		const hostLink = detailData?.creator?.url?.trim() || undefined;

		const bookLink = await resolveBookLink(detailData?.book_link);
		const contact = collectContactLinks([bookLink]);
		const description = cleanDescription(detailData?.description);
		const imageUrls = detailData?.images?.length ? detailData.images : listingEvent.image ? [listingEvent.image] : [];
		const tags = (detailData?.categories ?? [])
			.map((cat) => cat.name?.replace(/[^\w\s\-&]/g, ``).trim())
			.filter((tag): tag is string => Boolean(tag));

		return {
			name: detailData?.name || listingEvent.name,
			description,
			imageUrls,
			startAt,
			endAt,
			address,
			price: detailData?.price_label || listingEvent.price_label || undefined,
			priceIsHtml: false,
			host,
			hostLink,
			contact,
			latitude: coordinates?.lat,
			longitude: coordinates?.lng,
			// Keep the same zone used to build startAt/endAt — geocode TZ can disagree and skew edits.
			timezone: timeZone,
			tags,
			sourceUrl: listingEvent.link,
			source: `todotoday`,
		};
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
}

if (import.meta.main) {
	try {
		const scraper = new WebsiteScraper();
		console.error(`Starting Todo.Today API scrape${isListingsOnlyRun() ? ` (listings only)` : ``}`);
		const events = await scraper.scrapeWebsite();
		if (!isListingsOnlyRun()) console.error({ events });
		console.error(`Main execution finished, exiting with code 0`);
		process.exit(0);
	} catch (error) {
		console.error(`Unhandled error in main execution:`, error);
		process.exit(1);
	}
}

function isListingsOnlyRun(): boolean {
	return process.argv.includes(`--listings-only`);
}

/** Location cards on the home page. Other anchors (join, digest, nav) are not channels. */
export function getLocationHrefs(html: string): string[] {
	const $ = cheerio.load(html);
	const hrefs: string[] = [];
	const seen = new Set<string>();
	$(`a.todo-home-card`).each((_, element) => {
		const href = $(element).attr(`href`)?.trim();
		if (!href || seen.has(href)) return;
		seen.add(href);
		hrefs.push(href);
	});
	return hrefs;
}

export function locationSlugFromHref(href: string): string | undefined {
	let url: URL;
	try {
		url = new URL(href, `${BASE_URL}/`);
	} catch {
		return undefined;
	}
	const host = url.hostname.replace(/^www\./, ``);
	if (host !== `todo.today`) return undefined;
	const parts = url.pathname.split(`/`).filter(Boolean);
	if (parts.length !== 1) return undefined;
	return decodeURIComponent(parts[0]);
}

async function resolveLocations(session: BrowserSession): Promise<DiscoveredLocation[]> {
	console.error(`Discovering Todo.Today locations from ${BASE_URL}/`);
	const html = await session.visit({ url: `${BASE_URL}/` });
	const discovered = locationsFromHomeHtml(html);
	const hrefs = discovered.map((location) => location.href);
	console.error(`Discovered location hrefs: ${hrefs.join(`, `) || `(none)`}`);

	const fromEnv = process.env.TODOTODAY_LOCATIONS?.split(`,`)
		.map((location) => location.trim())
		.filter(Boolean);
	if (fromEnv?.length) {
		console.error(`Using TODOTODAY_LOCATIONS override: ${fromEnv.join(`, `)}`);
		return fromEnv.map((slug) => ({ href: `${BASE_URL}/${slug}/`, slug }));
	}

	if (!discovered.length) {
		throw new Error(`No locations found on the Todo.Today home page`);
	}
	return discovered;
}

function locationsFromHomeHtml(html: string): DiscoveredLocation[] {
	const locations: DiscoveredLocation[] = [];
	const seen = new Set<string>();
	for (const href of getLocationHrefs(html)) {
		const slug = locationSlugFromHref(href);
		if (!slug || seen.has(slug)) continue;
		seen.add(slug);
		locations.push({ href, slug });
	}
	return locations;
}

function logLocationResults(results: LocationFetchResult[]) {
	console.error(`Location fetch results:`);
	for (const result of results) {
		console.error(`  ${result.ok ? `ok` : `failed`} ${result.href} (${result.listingCount} listings)`);
	}
}

async function fetchListingEvents(args: {
	session: BrowserSession;
	location: string;
	day: `today` | `tomorrow`;
}): Promise<TtListingEvent[]> {
	const params = new URLSearchParams({
		channel: args.location,
		event_date: args.day,
	});
	const payload = await args.session.json<TtListingResponse>({
		url: `${LISTING_API}?${params.toString()}`,
		referer: `${BASE_URL}/${args.location}/`,
	});

	const sections = payload?.sections;
	if (!sections?.length) return [];

	const events: TtListingEvent[] = [];
	const seenIds = new Set<number | string>();
	for (const section of sections) {
		if (!section?.events?.length) continue;
		for (const event of section.events) {
			const key = event.id ?? event.link;
			if (key == null || seenIds.has(key) || !event.link) continue;
			seenIds.add(key);
			events.push(event);
		}
	}
	return events;
}

async function fetchSingleEvent(args: { session: BrowserSession; params: ParsedEventUrl }): Promise<TtSingleEventData | null> {
	const { params } = args;
	try {
		const body = new URLSearchParams({
			action: `tt_get_single_event`,
			location: params.location,
			year: params.year,
			month: params.month,
			day: params.day,
			slug: params.slug,
		});
		const json = await args.session.json<{ success?: boolean; data?: TtSingleEventData }>({
			url: ADMIN_AJAX,
			method: `POST`,
			contentType: `application/x-www-form-urlencoded; charset=UTF-8`,
			referer: `${BASE_URL}/${params.location}/${params.year}/${params.month}/${params.day}/${params.slug}/`,
			headers: { [`X-Requested-With`]: `XMLHttpRequest` },
			body: body.toString(),
		});

		if (!json?.success || !json.data) return null;
		return json.data;
	} catch (error) {
		console.warn(`[detail] tt_get_single_event failed for ${params.slug}`, error);
		return null;
	}
}

function cleanDescription(html?: string): string | null {
	if (!html?.trim()) return null;
	const $ = cheerio.load(html);
	$(`.tt-hidden`).remove();
	return cleanProseHtml($.html()) || null;
}

/** Booking shortlinks (`/go/{code}`) 404 and redirect in the HTML body. */
export function parseTodoGoRedirect(html: string): string | undefined {
	const refresh = html.match(/content=["']\d+\s*;\s*url=([^"']+)["']/i)?.[1];
	const fromScript = html.match(/location\.replace\(\s*["']([^"']+)["']\s*\)/)?.[1];
	const raw = refresh ?? fromScript;
	if (!raw) return undefined;
	const unescaped = raw.replace(/\\\//g, `/`);
	try {
		return decodeURIComponent(unescaped);
	} catch {
		return unescaped;
	}
}

export function collectContactLinks(candidates: Array<string | null | undefined>): string[] {
	const contacts: string[] = [];
	const seen = new Set<string>();
	for (const raw of candidates) {
		const normalized = normalizeContactUrl(raw);
		if (!normalized || isTodoTodayHost(normalized) || seen.has(normalized)) continue;
		seen.add(normalized);
		contacts.push(normalized);
	}
	return contacts;
}

async function resolveBookLink(bookLink?: string | null): Promise<string | undefined> {
	const normalized = normalizeContactUrl(bookLink);
	if (!normalized) return undefined;
	if (!isTodoGoLink(normalized)) return isTodoTodayHost(normalized) ? undefined : normalized;

	try {
		const res = await fetch(normalized, {
			redirect: `manual`,
			signal: AbortSignal.timeout(15_000),
			headers: {
				"User-Agent": `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36`,
				Accept: `text/html`,
				Referer: `${BASE_URL}/`,
			},
		});
		const location = res.headers.get(`location`);
		if (location) {
			const absolute = new URL(location, normalized).toString();
			return isTodoTodayHost(absolute) ? undefined : normalizeContactUrl(absolute);
		}
		const target = parseTodoGoRedirect(await res.text());
		if (!target) return undefined;
		const absolute = new URL(target, normalized).toString();
		return isTodoTodayHost(absolute) ? undefined : normalizeContactUrl(absolute);
	} catch (error) {
		console.warn(`[go] failed for ${normalized}`, error);
		return undefined;
	}
}

function isTodoGoLink(url: string): boolean {
	try {
		const parsed = new URL(url);
		return isTodoTodayHost(url) && parsed.pathname.startsWith(`/go/`);
	} catch {
		return false;
	}
}

function isTodoTodayHost(url: string): boolean {
	try {
		return new URL(url).hostname.replace(/^www\./, ``) === `todo.today`;
	} catch {
		return false;
	}
}

function normalizeContactUrl(url?: string | null): string | undefined {
	if (!url?.trim()) return undefined;
	let normalized = url.trim();
	if (normalized.includes(`api.whatsapp.com`)) {
		const phoneNumber = normalized.match(/phone=(\d+)/)?.[1];
		if (phoneNumber) normalized = `https://wa.me/${phoneNumber}`;
	}
	return normalized;
}

function parseEventUrl(url: string): ParsedEventUrl | null {
	const match = url.match(/todo\.today\/([^/]+)\/(\d{4})\/(\d{2})\/(\d{2})\/([^/?#]+)/);
	if (!match) return null;
	return {
		location: match[1],
		year: match[2],
		month: match[3],
		day: match[4],
		slug: match[5],
	};
}

function resolveTimeZone(args: { location: string; apiTimezone?: string }): TimeZoneString {
	const fromMap = LOCATION_TIMEZONES[args.location];
	if (fromMap) return fromMap;

	if (args.apiTimezone && KNOWN_TIME_ZONES.has(args.apiTimezone)) {
		return args.apiTimezone as TimeZoneString;
	}

	return `Asia/Makassar`;
}

function buildIsoFromApiDate(args: { dateStr?: string; timeStr?: string; timeZone: TimeZoneString }): string | undefined {
	if (!args.dateStr) return undefined;

	const [year, month, day] = args.dateStr.split(`-`).map(Number);
	if (isNaN(year) || isNaN(month) || isNaN(day)) return undefined;

	const parsedTime = parseTimeTo24h(args.timeStr);
	if (!parsedTime) return undefined;

	return dateToIsoStr(year, month, day, parsedTime.hour, parsedTime.minute, args.timeZone, false);
}

/** Builds end ISO; rolls overnight ends (end clock before start, no explicit end_date) to the next day. */
function buildEndIso(args: {
	startDateStr: string;
	endDateStr?: string;
	startTimeStr: string;
	endTimeStr: string;
	timeZone: TimeZoneString;
}): string | undefined {
	let endDateStr = args.endDateStr || args.startDateStr;

	if (!args.endDateStr) {
		const startTime = parseTimeTo24h(args.startTimeStr);
		const endTime = parseTimeTo24h(args.endTimeStr);
		if (startTime && endTime) {
			const startMinutes = startTime.hour * 60 + startTime.minute;
			const endMinutes = endTime.hour * 60 + endTime.minute;
			if (endMinutes <= startMinutes) {
				endDateStr = addDaysToDateStr(args.startDateStr, 1) ?? endDateStr;
			}
		}
	}

	return buildIsoFromApiDate({
		dateStr: endDateStr,
		timeStr: args.endTimeStr,
		timeZone: args.timeZone,
	});
}

function addDaysToDateStr(dateStr: string, days: number): string | undefined {
	const [year, month, day] = dateStr.split(`-`).map(Number);
	if (isNaN(year) || isNaN(month) || isNaN(day)) return undefined;
	const date = new Date(Date.UTC(year, month - 1, day));
	date.setUTCDate(date.getUTCDate() + days);
	const y = date.getUTCFullYear().toString().padStart(4, `0`);
	const m = (date.getUTCMonth() + 1).toString().padStart(2, `0`);
	const d = date.getUTCDate().toString().padStart(2, `0`);
	return `${y}-${m}-${d}`;
}

function parseTimeTo24h(timeStr?: string): { hour: number; minute: number } | undefined {
	if (!timeStr) return undefined;
	const trimmed = timeStr.trim();
	const amPmMatch = trimmed.match(/^(\d{1,2}):(\d{2})\s*([AP]M)$/i);
	if (amPmMatch) {
		const rawHour = Number(amPmMatch[1]);
		const minute = Number(amPmMatch[2]);
		const period = amPmMatch[3].toUpperCase();
		if (isNaN(rawHour) || isNaN(minute)) return undefined;
		let hour = rawHour % 12;
		if (period === `PM`) hour += 12;
		return { hour, minute };
	}

	const twentyFourHourMatch = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
	if (!twentyFourHourMatch) return undefined;
	const hour = Number(twentyFourHourMatch[1]);
	const minute = Number(twentyFourHourMatch[2]);
	if (isNaN(hour) || isNaN(minute)) return undefined;
	return { hour, minute };
}

function formatLocationName(location: string): string {
	return location
		.replace(/-/g, ` `)
		.split(` `)
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(` `);
}

async function mapWithConcurrency<T, R>(args: { items: T[]; concurrency: number; mapper: (item: T) => Promise<R> }): Promise<R[]> {
	const { items, concurrency, mapper } = args;
	const results: R[] = new Array(items.length);
	let nextIndex = 0;

	async function worker() {
		while (nextIndex < items.length) {
			const index = nextIndex;
			nextIndex += 1;
			results[index] = await mapper(items[index]);
		}
	}

	const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
	await Promise.all(workers);
	return results;
}

type DiscoveredLocation = {
	href: string;
	slug: string;
};

type LocationFetchResult = {
	href: string;
	ok: boolean;
	listingCount: number;
};

type ParsedEventUrl = {
	location: string;
	year: string;
	month: string;
	day: string;
	slug: string;
};

type TtListingEvent = {
	id?: number;
	name?: string;
	creator_name?: string;
	slug?: string;
	image?: string;
	link?: string;
	start_time?: string;
	end_time?: string;
	venue?: string;
	area?: string;
	google_map?: string;
	price_label?: string;
};

type TtListingResponse = {
	sections?: Array<{
		events?: TtListingEvent[];
	}>;
};

type TtSingleEventData = {
	name?: string;
	description?: string;
	start_date?: string;
	end_date?: string | null;
	start_time?: string;
	end_time?: string;
	images?: string[];
	price_label?: string;
	book_link?: string;
	venue?: {
		name?: string;
		area?: string;
		lat?: string;
		lng?: string;
		google_map_link?: string;
	};
	location?: {
		id?: number;
		name?: string;
		slug?: string;
		timezone?: string;
	};
	creator?: {
		name?: string;
		url?: string;
	};
	categories?: Array<{ name?: string }>;
};
