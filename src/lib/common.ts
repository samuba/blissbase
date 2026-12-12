import type { MetaTagsProps } from "svelte-meta-tags";
import { hasValidCoordinates } from "#lib/locationFilter.ts";
import { WEBSITE_SCRAPE_SOURCE_URLS } from "#lib/commonWithScripts.ts";

export type Modify<T, R> = Omit<T, keyof R> & R;

export function debounce<T>(func: (...args: T[]) => void, wait: number) {
	let timeout: NodeJS.Timeout;
	return function executedFunction(...args: T[]) {
		const later = () => {
			clearTimeout(timeout);
			func(...args);
		};
		clearTimeout(timeout);
		timeout = setTimeout(later, wait);
	};
}

export function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export function shouldSkipRecipient(email: string) {
	return email.toLowerCase().endsWith(`@example.com`);
}

export function deduplicateItems<T>(items: readonly T[] | null | undefined) {
	if (!Array.isArray(items) || !items.length) return [];
	return Array.from(new Set(items));
}

export function addHours(date: Date, hours: number) {
	return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

export function getLongLocale(locale: string) {
	return locale === "de" ? "de-DE" : "en-US";
}

export function formatDatesStr(
	start: Date | undefined,
	end: Date | undefined | null,
	locale: string,
	excludeCurrentYear = false,
	timeZone?: string | null,
): string {
	if (!start) return "Date TBD";

	const { dateString, dateRangeString, multiDayRangeEnd, shouldAddWeekday } = getEventDateFormat({
		start,
		end,
		locale,
		excludeCurrentYear,
		timeZone,
	});
	let str = dateRangeString ?? dateString;
	if (!dateRangeString && multiDayRangeEnd) str += ` – ${multiDayRangeEnd}`;

	if (!shouldAddWeekday) return str;
	const weekday = formatWeekday(start, locale, timeZone);
	return `${weekday} ${str}`;
}

export function formatTimesStr(
	start: Date | undefined,
	end: Date | undefined | null,
	locale: string,
	timeZone?: string | null,
): string {
	if (!start) return "TBD";

	const longLocale = getLongLocale(locale);
	const startParts = zonedDateTimeParts(start, timeZone);
	const endParts = end ? zonedDateTimeParts(end, timeZone) : undefined;
	const { endsOnSameDayOrBeforeNoonNextDay, multiDayRangeEnd } = getEventDateFormat({ start, end, locale, timeZone });

	if (multiDayRangeEnd) return "";
	if (isAllDayClock({ startParts, endParts })) return "";

	const timeOpts: Intl.DateTimeFormatOptions = { timeStyle: "short" };
	if (timeZone) timeOpts.timeZone = timeZone;
	const startTime = start.toLocaleTimeString(longLocale, timeOpts);

	if (end && endsOnSameDayOrBeforeNoonNextDay) {
		const endTime = end.toLocaleTimeString(longLocale, timeOpts);
		return `${startTime} – ${endTime}`;
	}

	return startTime;
}

/**
 * Calculates date range display details for date and time-only formatters.
 * @example getEventDateFormat({ start: new Date('2025-06-10'), end: new Date('2025-06-12'), locale: 'de', excludeCurrentYear: false })
 */
function getEventDateFormat(args: {
	start: Date;
	end: Date | undefined | null;
	locale: string;
	excludeCurrentYear?: boolean;
	timeZone?: string | null;
}) {
	const { start, end, locale, excludeCurrentYear = false, timeZone } = args;
	const nowParts = zonedDateTimeParts(new Date(), timeZone);
	const startParts = zonedDateTimeParts(start, timeZone);
	const todayKey = calendarDayKey(nowParts);
	const startKey = calendarDayKey(startParts);
	const diffDays = startKey - todayKey;
	const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });

	const isRelativeDate = diffDays === 1 || diffDays === 0 || diffDays === -1;
	let dateString: string;
	if (isRelativeDate) {
		const relativeDate = rtf.format(diffDays, "day");
		// Capitalize first letter for German "Gestern", "Heute", "Morgen"
		dateString = relativeDate.charAt(0).toUpperCase() + relativeDate.slice(1);
	} else {
		dateString = getDateFormatter({
			locale,
			excludeYear: shouldExcludeYear({ year: startParts.year, todayYear: nowParts.year, excludeCurrentYear }),
			timeZone,
		}).format(start);
	}

	let endsOnSameDayOrBeforeNoonNextDay = false;
	let multiDayRangeEnd: string | undefined;
	let dateRangeString: string | undefined;

	if (end) {
		const endParts = zonedDateTimeParts(end, timeZone);
		const endKey = calendarDayKey(endParts);
		endsOnSameDayOrBeforeNoonNextDay = endKey === startKey || (endKey === startKey + 1 && endParts.hour < 12);

		if (!endsOnSameDayOrBeforeNoonNextDay) {
			const dateFormatter = getDateFormatter({
				locale,
				excludeYear: shouldExcludeYear({ year: endParts.year, todayYear: nowParts.year, excludeCurrentYear }),
				timeZone,
			});
			multiDayRangeEnd = dateFormatter.format(end);
			if (!isRelativeDate) {
				const dateRangeFormatter = getDateFormatter({
					locale,
					excludeYear:
						shouldExcludeYear({ year: startParts.year, todayYear: nowParts.year, excludeCurrentYear }) &&
						shouldExcludeYear({ year: endParts.year, todayYear: nowParts.year, excludeCurrentYear }),
					timeZone,
				});
				dateRangeString = formatDateRange(dateRangeFormatter, start, end);
			}
		}
	}

	const shouldAddWeekday = diffDays !== 0 && diffDays !== 1 && diffDays !== -1;

	return { dateString, dateRangeString, diffDays, endsOnSameDayOrBeforeNoonNextDay, multiDayRangeEnd, shouldAddWeekday };
}

function isAllDayClock(args: { startParts: ZonedDateTimeParts; endParts?: ZonedDateTimeParts }) {
	const { startParts, endParts } = args;
	if (!isMidnightParts(startParts)) return false;
	if (!endParts) return true;
	if (isMidnightParts(endParts)) return true;
	// Venue-local all-day sentinels (e.g. SEE Events Bali 00:00–23:59)
	return (
		calendarDayKey(startParts) === calendarDayKey(endParts) && endParts.hour === 23 && endParts.minute === 59
	);
}

function isMidnightParts(parts: ZonedDateTimeParts) {
	return parts.hour === 0 && parts.minute === 0;
}

function calendarDayKey(parts: Pick<ZonedDateTimeParts, `year` | `month` | `day`>) {
	return Date.UTC(parts.year, parts.month - 1, parts.day) / (1000 * 60 * 60 * 24);
}

function zonedDateTimeParts(date: Date, timeZone?: string | null): ZonedDateTimeParts {
	if (!timeZone) {
		return {
			year: date.getFullYear(),
			month: date.getMonth() + 1,
			day: date.getDate(),
			hour: date.getHours(),
			minute: date.getMinutes(),
		};
	}

	const parts = new Intl.DateTimeFormat(`en-CA`, {
		timeZone,
		year: `numeric`,
		month: `2-digit`,
		day: `2-digit`,
		hour: `2-digit`,
		minute: `2-digit`,
		hourCycle: `h23`,
	}).formatToParts(date);

	const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
	return {
		year: value(`year`),
		month: value(`month`),
		day: value(`day`),
		hour: value(`hour`),
		minute: value(`minute`),
	};
}

function formatWeekday(date: Date, locale: string, timeZone?: string | null) {
	const opts: Intl.DateTimeFormatOptions = { weekday: "short" };
	if (timeZone) opts.timeZone = timeZone;
	const weekday = date.toLocaleDateString(getLongLocale(locale), opts);
	if (!["de", "en"].includes(locale) || weekday.endsWith(".")) return weekday;
	return `${weekday}.`;
}

function formatDateRange(dateFormatter: Intl.DateTimeFormat, start: Date, end: Date) {
	return dateFormatter.formatRange(start, end).replace(/[\u2009\u202f]\u2013[\u2009\u202f]/u, " – ");
}

function getDateFormatter(args: { locale: string; excludeYear: boolean; timeZone?: string | null }) {
	const { locale, excludeYear, timeZone } = args;
	const longLocale = getLongLocale(locale);
	const opts: Intl.DateTimeFormatOptions = excludeYear
		? { day: "numeric", month: "short" }
		: { day: "numeric", month: "short", year: "numeric" };
	if (timeZone) opts.timeZone = timeZone;
	return new Intl.DateTimeFormat(longLocale, opts);
}

function shouldExcludeYear(args: { year: number; todayYear: number; excludeCurrentYear: boolean }) {
	const { year, todayYear, excludeCurrentYear } = args;
	return excludeCurrentYear && year === todayYear;
}


export function toAddressLines(address: string | undefined) {
	if (!address?.trim()) return [];
	return address
		.split(/,|\n/)
		.map((x) => x.trim())
		.filter((x) => x);
}

/**
 * Address parts for geocoding. Venue and city are added only when the address does not already contain them.
 *
 * @example
 * addressLinesFromAnalysis({ address: `Am Katzenlauf 4, Weinheim`, venue: `Raum am Schlosspark`, city: `Weinheim` })
 * // [`Raum am Schlosspark`, `Am Katzenlauf 4`, `Weinheim`]
 */
export function addressLinesFromAnalysis(args: { address?: string | null; venue?: string | null; city?: string | null }) {
	const address = args.address ?? ``;
	const parts = address
		.split(`,`)
		.map((part) => part.trim())
		.filter((part) => part);
	const venue = args.venue?.trim();
	if (venue && !containsAddressPart({ address, part: venue })) parts.unshift(venue);
	const city = args.city?.trim();
	if (city && !containsAddressPart({ address, part: city })) parts.push(city);
	return dedupeAddressParts(parts);
}

function containsAddressPart(args: { address: string; part: string }) {
	return args.address.toLowerCase().includes(args.part.toLowerCase());
}

function dedupeAddressParts(parts: string[]) {
	const seen = new Set<string>();
	const unique: string[] = [];
	for (const part of parts) {
		const key = part.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(part);
	}
	return unique;
}

/**
 * Google Maps search URL. Prefers a place name/address so Maps can open the
 * venue details page. Coordinates alone only drop a nameless pin, and mixing
 * them into `query` (e.g. `Name, lat, lng`) also hides place details.
 *
 * @example
 * googleMapsSearchUrl({ latitude: 52.52, longitude: 13.405, query: `Yoga Studio, Berlin` })
 * // `https://www.google.com/maps/search/?api=1&query=Yoga%20Studio%2C%20Berlin`
 */
export function googleMapsSearchUrl(args: { latitude?: number | null; longitude?: number | null; query?: string | null }) {
	const query = args.query?.trim();
	if (query) {
		return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
	}
	if (hasValidCoordinates({ lat: args.latitude, lng: args.longitude })) {
		return `https://www.google.com/maps/search/?api=1&query=${args.latitude},${args.longitude}`;
	}
}

/**
 * Calendar location: address lines plus an optional venue note.
 *
 * @example
 * calendarLocation({ address: [`Berlin`], addressNote: `3. Stock` })
 * // `Berlin, 3. Stock`
 */
export function calendarLocation(args: { address?: string[] | null; addressNote?: string | null }) {
	return [...(args.address ?? []), args.addressNote].filter((part) => part?.trim()).join(`, `) || undefined;
}

export function formatAddress(address: string[]): string {
	const bundeslaender = [
		"Bayern",
		"Baden-Württemberg",
		"Brandenburg",
		"Hessen",
		"Mecklenburg-Vorpommern",
		"Niedersachsen",
		"Nordrhein-Westfalen",
		"Rheinland-Pfalz",
		"Saarland",
		"Sachsen",
		"Sachsen-Anhalt",
		"Schleswig-Holstein",
		"Thüringen",
	];

	const cityStates = ["Berlin", "Hamburg", "Bremen"];

	const seenCityStates = new Set<string>();

	const formattedAddress = address
		.filter(
			(x) =>
				!bundeslaender.includes(x.trim()) && // no bundeslaender
				!x.trim().match(/\d{5}$/), // no zip codes at end of string
		)
		.filter((x) => {
			const trimmed = x.trim();
			// If it's a city state, check if we've seen it before
			if (cityStates.includes(trimmed)) {
				if (seenCityStates.has(trimmed)) {
					return false; // Skip duplicate city state
				}
				seenCityStates.add(trimmed);
			}
			return true;
		})
		.map((x) => {
			return x
				.replace(/Deutschland/g, "DE")
				.replace(/Österreich/g, "AT")
				.replace(/Schweiz/g, "CH")
				.replace(/\d{5} /, ""); // some addresses have: "{zipCode} {city}"
		});

	return formattedAddress.join(" · ");
}

export function escapeRegex(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`);
}

/** True when `needle` is a whole word, or sits at the start or end of a longer word. */
export function matchesWholeWord(haystack: string, needle: string) {
	const term = needle.trim();
	if (!term) return false;
	const escaped = escapeRegex(term);
	return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}|${escaped}(?![\\p{L}\\p{N}_])`, `iu`).test(haystack);
}

/** Splits a search term by spaces, keeping quoted phrases together. */
export function splitSearchWords(searchTerm: string | null | undefined) {
	return (
		searchTerm
			?.trim()
			.match(/(?:[^\s"]+|"[^"]*")+/g)
			?.map((word) => word.replace(/^"|"$/g, ``))
			.filter(Boolean) ?? []
	);
}

export const slugify = (str: string) =>
	str
		.toString()
		.toLowerCase()
		// custom german handling
		.replace("ä", "ae")
		.replace("ö", "oe")
		.replace("ü", "ue")
		.replace("ß", "ss")
		.normalize("NFD") // split an accented letter in the base letter and the acent
		.replace(/[\u0300-\u036f]/g, "") // remove all previously split accents
		.trim()
		.replace(/[^a-z0-9 ]/g, "") // remove all chars not letters, numbers and spaces
		.replace(/\s+/g, "-"); // replace spaces

export function generateSlug({ name, startAt, endAt }: { name: string; startAt: Date; endAt: Date | undefined }) {
	const [day, time] = startAt.toISOString().split("T");
	const hoursMinutes = time.slice(0, 5).replace(":", "");

	// Only include hoursMinutes if endAt is undefined or endAt is more than 12 hours into the next day
	let includeTime = false;

	if (!endAt) {
		// If endAt is undefined, include time
		includeTime = true;
	} else {
		// Check if endAt is more than 12 hours into the next day
		const startDay = new Date(startAt.getFullYear(), startAt.getMonth(), startAt.getDate());
		const nextDay = new Date(startDay.getTime() + 24 * 60 * 60 * 1000);
		const twelveHoursIntoNextDay = new Date(nextDay.getTime() + 12 * 60 * 60 * 1000);

		if (endAt > twelveHoursIntoNextDay) {
			includeTime = true;
		}
	}

	return includeTime ? `${day}-${hoursMinutes}-${slugify(name)}` : `${day}-${slugify(name)}`;
}

export function stripHtml(html: string | undefined) {
	return html?.replace(/<[^>]*>?/g, "");
}

/**
 * Drops characters Postgres text cannot store, without collapsing normal whitespace.
 * A NUL followed by the letters `a0` is a mangled non-breaking space and becomes a normal space.
 * Tabs and newlines stay.
 *
 * @example
 * stripDisallowedControls(`about\u0000a0being`)
 */
export function stripDisallowedControls(value: string) {
	let sanitized = ``;
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code === 0) {
			const hexDigit = value[index + 1];
			const zero = value[index + 2];
			if ((hexDigit === `a` || hexDigit === `A`) && zero === `0`) {
				sanitized += ` `;
				index += 2;
			}
			continue;
		}
		if (code !== 9 && code !== 10 && code !== 13 && (code < 32 || (code >= 127 && code <= 159))) continue;
		sanitized += value[index];
	}
	return sanitized;
}

/**
 * Ensures an href is absolute. Bare host-like values get `https://`.
 * Leaves mailto:, tel:, tg://, http(s)://, and site-relative `/` `#` `?` alone.
 *
 * @example
 * ensureAbsoluteHref(`example.com/path`) // `https://example.com/path`
 */
export function ensureAbsoluteHref(href: string) {
	const trimmed = href.trim();
	if (!trimmed) return trimmed;
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
	if (trimmed.startsWith(`//`)) return `https:${trimmed}`;
	if (trimmed.startsWith(`/`) || trimmed.startsWith(`#`) || trimmed.startsWith(`?`)) return trimmed;
	return `https://${trimmed}`;
}

const BLISSBASE_UTM_SOURCE = `blissbase`;
const BLISSBASE_UTM_MEDIUM = `referral`;

/**
 * Appends Blissbase referral UTMs to http(s) website URLs.
 * Merges with existing query params; skips mailto/tel/tg and messaging hosts.
 *
 * @example
 * withBlissbaseUtm(`https://example.com/page?ref=1`)
 * // `https://example.com/page?ref=1&utm_source=blissbase&utm_medium=referral`
 */
export function withBlissbaseUtm(url: string) {
	const trimmed = url.trim();
	if (!trimmed) return trimmed;

	const absolute = ensureAbsoluteHref(trimmed);
	if (!/^https?:\/\//i.test(absolute)) return trimmed;

	try {
		const parsed = new URL(absolute);
		const host = parsed.hostname.toLowerCase();
		if (isMessagingOutboundHost(host)) return absolute;

		parsed.searchParams.set(`utm_source`, BLISSBASE_UTM_SOURCE);
		parsed.searchParams.set(`utm_medium`, BLISSBASE_UTM_MEDIUM);
		return parsed.toString();
	} catch {
		return trimmed;
	}
}

function isMessagingOutboundHost(host: string) {
	return (
		host === `wa.me` ||
		host === `api.whatsapp.com` ||
		host === `t.me` ||
		host === `telegram.me` ||
		host === `telegram.org` ||
		host.endsWith(`.t.me`)
	);
}

/**
 * Rewrites `<a href>` values that lack an absolute scheme to `https://...`.
 *
 * @example
 * rewriteRelativeAnchorHrefs(`See <a href="example.com">x</a>`)
 */
export function rewriteRelativeAnchorHrefs(html: string) {
	return html.replace(/\bhref\s*=\s*(["'])(.*?)\1/gi, (full, quote: string, href: string) => {
		const normalized = ensureAbsoluteHref(href);
		if (normalized === href) return full;
		return `href=${quote}${normalized}${quote}`;
	});
}

export const trimAllWhitespaces = (text: string | undefined) => {
	return text
		?.replace(/\s+/g, " ")
		.replace(/^\s+|\s+$/g, "")
		.replace(/\n/g, " ")
		.replace(/&nbsp;/g, " ")
		.trim();
};

export const noindexPageMetaTags = {
	robots: `noindex`,
} satisfies MetaTagsProps;

export const GOOGLE_INDEXABLE_EVENT_SOURCES = [`website-form`, `telegram`, `whatsapp`] as const;

export function isGoogleIndexableEventSource(source: string) {
	return (GOOGLE_INDEXABLE_EVENT_SOURCES as readonly string[]).includes(source);
}

export function isWebsiteScrapeDomainUrl(sourceUrl: string | null | undefined) {
	const host = hostnameForScrapeDomainMatch(sourceUrl);
	if (!host) return false;
	return WEBSITE_SCRAPE_SOURCE_HOSTS.some((scrapeHost) => host === scrapeHost || host.endsWith(`.${scrapeHost}`));
}

export function shouldNoindexEventForGoogle(args: { source?: string | null; sourceUrl?: string | null }) {
	if (isWebsiteScrapeDomainUrl(args.sourceUrl)) return true;
	if (!args.source?.trim()) return false;
	return !isGoogleIndexableEventSource(args.source);
}

export function getPageMetaTags({
	name,
	description,
	imageUrl,
	url,
	sourceUrl,
	source,
	imageWidth,
	imageHeight,
	imageType,
}: {
	name: string;
	description?: string | null;
	imageUrl?: string | null;
	url: URL;
	sourceUrl?: string | null;
	source?: string | null;
	imageWidth?: number;
	imageHeight?: number;
	imageType?: string;
}) {
	let descriptionTeaser = trimAllWhitespaces(stripHtml(description ?? "")) ?? "";
	descriptionTeaser = descriptionTeaser.length > 140 ? descriptionTeaser.slice(0, 140) + "…" : descriptionTeaser;
	const noindexForScrape = shouldNoindexEventForGoogle({ source, sourceUrl });
	const useExternalCanonical = noindexForScrape && (sourceUrl?.trim()?.length ?? 0) > 0;
	return {
		title: `${name} | Blissbase`,
		description: descriptionTeaser,
		canonical: useExternalCanonical ? sourceUrl! : url.href,
		robots: noindexForScrape ? `noindex, follow` : undefined,
		openGraph: {
			title: name,
			description: descriptionTeaser,
			url: url.href,
			images: imageUrl
				? [
						{
							url: imageUrl,
							alt: name,
							secureUrl: imageUrl,
							...(imageWidth != null ? { width: imageWidth } : {}),
							...(imageHeight != null ? { height: imageHeight } : {}),
							...(imageType != null ? { type: imageType } : {}),
						},
					]
				: [],
		},
	} satisfies MetaTagsProps;
}

function hostnameForScrapeDomainMatch(value: string | null | undefined) {
	if (!value?.trim()) return null;
	try {
		const trimmed = value.trim();
		const href = trimmed.includes(`://`) ? trimmed : `https://${trimmed}`;
		return new URL(href).hostname.toLowerCase().replace(/^www\./, ``) || null;
	} catch {
		return null;
	}
}

const WEBSITE_SCRAPE_SOURCE_HOSTS = WEBSITE_SCRAPE_SOURCE_URLS.map((scrapeUrl) => hostnameForScrapeDomainMatch(scrapeUrl)).filter(
	(host): host is string => !!host,
);

export function parseTelegramContacts(contacts: string[] | undefined) {
	if (!contacts?.length) return [];
	return Array.from(
		new Set(
			contacts
				.map((contact) => {
					if (!contact?.trim()) return undefined;

					if (contact.startsWith("https://t.me/")) {
						//https://t.me/MagdalenaHSC",
						return `tg://resolve?domain=${contact.slice(14)}`;
					}
					if (contact.startsWith("https://t.me/")) {
						//t.me/MagdalenaHSC",
						return `tg://resolve?domain=${contact.slice(6)}`;
					}
					if (contact.startsWith("@")) {
						return `tg://resolve?domain=${contact.slice(1)}`;
					}
					if (contact.startsWith("+")) {
						return `tel:${contact}`;
					}
					if (contact.startsWith("http")) {
						return contact;
					}
					if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) {
						return `mailto:${contact}`;
					}
					return contact;
				})
				.filter((x) => !!x)! as string[],
		),
	);
}

// Generates a string of the specified length consisting of only
// uppercase (A-Z) and lowercase (a-z) English letters.
// Does NOT include numbers, special characters, or non-ASCII letters.
export function randomString(length: number) {
	return Array.from({ length }, () => String.fromCharCode(Math.floor(Math.random() * 26) + (Math.random() < 0.5 ? 65 : 97))).join("");
}

// we have it here cuz for some reason having it in app.css via @apply will result in flickering of the dialog content when closing
// added backface-visibility-hidden and will-change-transform to prevent mobile flickering during animations
export const dialogContentAnimationClasses =
	"backface-visibility-hidden will-change-transform data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95";
export const dialogContentExitAnimationClasses =
	"backface-visibility-hidden will-change-transform data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95";
export const dialogOverlayAnimationClasses =
	"backface-visibility-hidden will-change-[opacity] data-[state=open]:animate-in data-[state=open]:fade-in data-[state=closed]:animate-out data-[state=closed]:fade-out data-[state=closed]:duration-150 data-[state=closed]:ease-in data-[state=open]:duration-300 data-[state=open]:ease-out";
export const dialogOverlayExitAnimationClasses =
	"backface-visibility-hidden will-change-[opacity] data-[state=closed]:animate-out data-[state=closed]:fade-out data-[state=closed]:duration-150 data-[state=closed]:ease-in";

export function getContactMethod(contact: string | undefined) {
	if (!contact?.trim()) return undefined;
	if (contact.startsWith("tg://") || contact.startsWith("t.me/") || contact.startsWith("https://t.me/")) {
		return "Telegram";
	}
	if (
		contact.startsWith("https://wa.me/") ||
		contact.startsWith("wa.me/") ||
		contact.startsWith("https://api.whatsapp.com") ||
		contact.startsWith("api.whatsapp.com")
	) {
		return "WhatsApp";
	}
	if (contact.startsWith("tel:")) {
		return "Telefon";
	}
	if (contact.startsWith("mailto:")) {
		return "Email";
	}
	if (contact.match(/^[\w.-]+@[\w.-]+\.\w+$/)) {
		return "Email";
	}
	if (contact.startsWith("http")) {
		return "Website";
	}
	return "Website";
}

/**
 * Core domain label for display, excluding subdomain and TLD.
 * Handles compound public suffixes like `.co.id` / `.co.uk` via a short heuristic:
 * if the penultimate label is a common second-level (`co`, `com`, …) and the last
 * label is a 2-letter country code, use the label before that.
 *
 * @example
 * getWebsiteDomainLabel(`https://megatix.co.id`) // `megatix`
 * getWebsiteDomainLabel(`https://www.shop.example.com/path`) // `example`
 */
export function getWebsiteDomainLabel(url: string) {
	try {
		const hostname = new URL(url).hostname.toLowerCase().replace(/^www\./, ``);
		const parts = hostname.split(`.`).filter(Boolean);
		if (!parts.length) return undefined;

		const compoundSecondLevels = new Set([`co`, `com`, `net`, `org`, `ac`, `edu`, `gov`, `or`, `ne`, `go`]);
		const last = parts.at(-1);
		const penultimate = parts.at(-2);
		if (parts.length >= 3 && last?.length === 2 && penultimate && compoundSecondLevels.has(penultimate)) {
			return parts.at(-3);
		}

		if (parts.length >= 2) return penultimate;
		return parts[0];
	} catch {
		return undefined;
	}
}

export function isTouchDevice() {
	return matchMedia("(hover: none)").matches;
}

export type SupportedLocale = "en" | "de";

type ZonedDateTimeParts = {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
};

export function resolveSupportedLocale(locale: string | null | undefined): SupportedLocale {
	if (locale === `de`) return locale;
	return `en`;
}
