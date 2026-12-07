import {
	addressLinesFromAnalysis,
	calendarLocation,
	deduplicateItems,
	formatAddress,
	formatEventSchedule,
	formatDatesStr,
	formatTimesStr,
	generateSlug,
	getPageMetaTags,
	getWebsiteDomainLabel,
	GOOGLE_INDEXABLE_EVENT_SOURCES,
	googleMapsSearchUrl,
	isGoogleIndexableEventSource,
	isWebsiteScrapeDomainUrl,
	matchesWholeWord,
	shouldNoindexEventForGoogle,
	toAddressLines,
} from "../lib/common";
import { WEBSITE_SCRAPE_SOURCES, WEBSITE_SCRAPE_SOURCE_URLS } from "../lib/commonWithScripts";
import { FORM_CREATED_EVENT_SOURCE } from "../lib/server/events.shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Fixed "now": Wed 4 Jun 2025, 12:00 local — used by relative-date logic. */
const REFERENCE_NOW = new Date(2025, 5, 4, 12, 0, 0);

describe(`matchesWholeWord`, () => {
	it(`matches standalone words and punctuation boundaries`, () => {
		expect(matchesWholeWord(`Yoga Workshop`, `yoga`)).toBe(true);
		expect(matchesWholeWord(`Tantra, Yoga, Meditation`, `yoga`)).toBe(true);
		expect(matchesWholeWord(`Come to yoga.`, `yoga`)).toBe(true);
		expect(matchesWholeWord(`(Yoga)`, `yoga`)).toBe(true);
		expect(matchesWholeWord(`Hatha-Yoga`, `yoga`)).toBe(true);
		expect(matchesWholeWord(`MUSIC Concert`, `music`)).toBe(true);
	});

	it(`does not match the term buried in the middle of a word`, () => {
		expect(matchesWholeWord(`Yogakurs`, `yoga`)).toBe(true);
		expect(matchesWholeWord(`Hathayoga`, `yoga`)).toBe(true);
		expect(matchesWholeWord(`martial-arts`, `art`)).toBe(true);
		expect(matchesWholeWord(`party`, `art`)).toBe(false);
		expect(matchesWholeWord(`ecstatic`, `stat`)).toBe(false);
	});
});

describe(`getWebsiteDomainLabel`, () => {
	it(`strips subdomain and compound public suffixes`, () => {
		expect(getWebsiteDomainLabel(`https://megatix.co.id`)).toBe(`megatix`);
		expect(getWebsiteDomainLabel(`https://www.shop.megatix.co.id/path`)).toBe(`megatix`);
		expect(getWebsiteDomainLabel(`https://blog.yogabarn.de`)).toBe(`yogabarn`);
		expect(getWebsiteDomainLabel(`https://www.example.com`)).toBe(`example`);
	});
});

describe(`toAddressLines`, () => {
	it(`splits comma-separated Google autocomplete labels`, () => {
		expect(toAddressLines(`Yoga Studio, Musterstraße 1, 10115 Berlin, Deutschland`)).toEqual([
			`Yoga Studio`,
			`Musterstraße 1`,
			`10115 Berlin`,
			`Deutschland`,
		]);
	});

	it(`returns an empty array for blank input`, () => {
		expect(toAddressLines(undefined)).toEqual([]);
		expect(toAddressLines(`  `)).toEqual([]);
	});
});

describe(`googleMapsSearchUrl`, () => {
	it(`uses the address query so Maps can show the venue`, () => {
		expect(
			googleMapsSearchUrl({
				latitude: 52.52,
				longitude: 13.405,
				query: `Yoga Studio, Berlin, Germany`,
			}),
		).toBe(`https://www.google.com/maps/search/?api=1&query=Yoga%20Studio%2C%20Berlin%2C%20Germany`);
	});

	it(`falls back to coordinates when the address query is missing`, () => {
		expect(
			googleMapsSearchUrl({
				latitude: 52.52,
				longitude: 13.405,
			}),
		).toBe(`https://www.google.com/maps/search/?api=1&query=52.52,13.405`);
	});

	it(`uses the address query when coordinates are missing`, () => {
		expect(
			googleMapsSearchUrl({
				query: `Berlin, Germany`,
			}),
		).toBe(`https://www.google.com/maps/search/?api=1&query=Berlin%2C%20Germany`);
	});
});

describe(`calendarLocation`, () => {
	it(`appends the address note after the address lines`, () => {
		expect(
			calendarLocation({
				address: [`Berlin`, `Germany`],
				addressNote: `3. Stock`,
			}),
		).toBe(`Berlin, Germany, 3. Stock`);
	});

	it(`omits a missing note and blank parts`, () => {
		expect(calendarLocation({ address: [`Berlin`] })).toBe(`Berlin`);
		expect(calendarLocation({ address: [], addressNote: `  ` })).toBeUndefined();
	});
});

describe(`addressLinesFromAnalysis`, () => {
	it(`does not append a city that is already the last address part`, () => {
		expect(
			addressLinesFromAnalysis({
				address: `Am Katzenlauf 4, Weinheim`,
				venue: `Raum am Schlosspark`,
				city: `Weinheim`,
			}),
		).toEqual([`Raum am Schlosspark`, `Am Katzenlauf 4`, `Weinheim`]);
	});

	it(`drops a repeated venue or city inside the address`, () => {
		expect(
			addressLinesFromAnalysis({
				address: `Life Artists Creators Hub, Life Artists Creators Hub`,
				venue: `Life Artists Creators Hub`,
				city: `Life Artists Creators Hub`,
			}),
		).toEqual([`Life Artists Creators Hub`]);
		expect(
			addressLinesFromAnalysis({
				address: `Reichelsheim (Odenwald), Idyllischer Hof, Idyllischer Hof`,
				venue: `Idyllischer Hof`,
				city: `Reichelsheim (Odenwald)`,
			}),
		).toEqual([`Reichelsheim (Odenwald)`, `Idyllischer Hof`]);
	});
});

describe(`formatAddress`, () => {
	it(`joins split Google address parts with middle dots`, () => {
		expect(formatAddress(toAddressLines(`Yoga Studio, Musterstraße 1, 10115 Berlin, Deutschland`))).toBe(
			`Yoga Studio · Musterstraße 1 · Berlin · DE`,
		);
	});
});

describe(`deduplicateItems`, () => {
	it(`keeps only the first occurrence of each item`, () => {
		expect(
			deduplicateItems([
				`https://example.com/one.jpg`,
				`https://example.com/two.jpg`,
				`https://example.com/one.jpg`,
				`https://example.com/three.jpg`,
				`https://example.com/two.jpg`,
			]),
		).toEqual([`https://example.com/one.jpg`, `https://example.com/two.jpg`, `https://example.com/three.jpg`]);
	});

	it(`normalizes missing arrays to an empty array`, () => {
		expect(deduplicateItems(undefined)).toEqual([]);
		expect(deduplicateItems(null)).toEqual([]);
	});
});

describe(`event-local schedules`, () => {
	const schedule = { startAt: new Date(`2025-06-10T17:30:00Z`), locale: `de`, deviceTimeZone: `Europe/Berlin` };

	it(`shows Bali's next calendar day and flags the difference from Berlin`, () => {
		const result = formatEventSchedule({ ...schedule, timezone: `Asia/Makassar` });
		expect(result).toEqual({ date: `Mi. 11. Juni 2025`, time: `01:30`, differsFromDevice: true });
	});

	it(`compares offsets on the event date, including daylight saving`, () => {
		expect(formatEventSchedule({ ...schedule, timezone: `Africa/Johannesburg` }).differsFromDevice).toBe(false);
		expect(
			formatEventSchedule({ ...schedule, timezone: `Africa/Johannesburg`, startAt: new Date(`2025-12-10T17:30Z`) }).differsFromDevice,
		).toBe(true);
	});

	it(`checks the end when the device changes clocks during the event`, () => {
		const result = formatEventSchedule({
			...schedule,
			timezone: `Africa/Johannesburg`,
			startAt: new Date(`2025-10-25T19:00Z`),
			endAt: new Date(`2025-10-26T06:00Z`),
		});
		expect(result.time).toBe(`21:00 – 08:00`);
		expect(result.differsFromDevice).toBe(true);
	});

	it(`uses the legacy Berlin default when the venue zone is missing or invalid`, () => {
		for (const timezone of [null, `Unknown/Zone`]) {
			expect(formatEventSchedule({ ...schedule, timezone, deviceTimeZone: `UTC` })).toEqual({
				date: `Di. 10. Juni 2025`,
				time: `19:30`,
				differsFromDevice: false,
			});
		}
	});
});

describe("formatTimesStr", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(REFERENCE_NOW);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("returns Date TBD when start is undefined", () => {
		expect(formatTimesStr(undefined, undefined, "de")).toBe("TBD");
		expect(formatTimesStr(undefined, undefined, "en")).toBe("TBD");
	});

	it("formats a single start time", () => {
		const start = new Date(2025, 5, 4, 18, 0);
		expect(formatTimesStr(start, null, "de")).toBe("18:00");
		expect(formatTimesStr(start, null, "en")).toBe("6:00 PM");

		const noon = new Date(2025, 5, 4, 12, 0);
		expect(formatTimesStr(noon, null, "de")).toBe("12:00");
		expect(formatTimesStr(noon, null, "en")).toBe("12:00 PM");
	});

	it("formats a time range on the same day or next day before noon", () => {
		const start = new Date(2025, 5, 4, 18, 0);
		const sameDayEnd = new Date(2025, 5, 4, 22, 0);
		expect(formatTimesStr(start, sameDayEnd, "de")).toBe("18:00 – 22:00");
		expect(formatTimesStr(start, sameDayEnd, "en")).toBe("6:00 PM – 10:00 PM");

		const nextMorningEnd = new Date(2025, 5, 5, 10, 0);
		expect(formatTimesStr(start, nextMorningEnd, "de")).toBe("18:00 – 10:00");
		expect(formatTimesStr(start, nextMorningEnd, "en")).toBe("6:00 PM – 10:00 AM");
	});

	it("returns empty string for multi-day spans", () => {
		const start = new Date(2025, 5, 4, 18, 0);
		expect(formatTimesStr(start, new Date(2025, 5, 5, 12, 0), "de")).toBe("");
		expect(formatTimesStr(start, new Date(2025, 5, 5, 12, 0), "en")).toBe("");

		const futureStart = new Date(2025, 5, 10, 18, 0);
		expect(formatTimesStr(futureStart, new Date(2025, 5, 12, 18, 0), "de")).toBe("");
		expect(formatTimesStr(futureStart, new Date(2025, 5, 12, 18, 0), "en")).toBe("");
	});

	it("omits midnight placeholder times", () => {
		const midnight = new Date(2025, 5, 4, 0, 0);
		expect(formatTimesStr(midnight, null, "de")).toBe("");
		expect(formatTimesStr(midnight, midnight, "de")).toBe("");

		expect(formatTimesStr(midnight, null, "en")).toBe("");
		expect(formatTimesStr(midnight, midnight, "en")).toBe("");
	});
});

describe("formatDatesStr", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(REFERENCE_NOW);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("returns Date TBD when start is undefined", () => {
		expect(formatDatesStr(undefined, undefined, "de")).toBe("Date TBD");
		expect(formatDatesStr(undefined, undefined, "en")).toBe("Date TBD");
	});

	it("formats relative single days without a range", () => {
		const today = new Date(2025, 5, 4, 18, 0);
		const todayEnd = new Date(2025, 5, 4, 22, 0);
		const tomorrow = new Date(2025, 5, 5, 18, 0);
		const yesterday = new Date(2025, 5, 3, 18, 0);

		expect(formatDatesStr(today, todayEnd, "de")).toBe("Heute");
		expect(formatDatesStr(today, null, "de")).toBe("Heute");
		expect(formatDatesStr(tomorrow, null, "de")).toBe("Morgen");
		expect(formatDatesStr(yesterday, null, "de")).toBe("Gestern");

		expect(formatDatesStr(today, todayEnd, "en")).toBe("Today");
		expect(formatDatesStr(today, null, "en")).toBe("Today");
		expect(formatDatesStr(tomorrow, null, "en")).toBe("Tomorrow");
		expect(formatDatesStr(yesterday, null, "en")).toBe("Yesterday");
	});

	it("keeps a single date when the end is the next calendar day before noon", () => {
		const start = new Date(2025, 5, 4, 18, 0);
		const end = new Date(2025, 5, 5, 10, 0);
		expect(formatDatesStr(start, end, "de")).toBe("Heute");
		expect(formatDatesStr(start, end, "en")).toBe("Today");
	});

	it("prefixes weekday for dates that are not today, tomorrow, or yesterday", () => {
		const start = new Date(2025, 5, 10, 18, 0);
		const end = new Date(2025, 5, 10, 22, 0);

		expect(formatDatesStr(start, end, "de")).toBe("Di. 10. Juni 2025");
		expect(formatDatesStr(start, null, "de")).toBe("Di. 10. Juni 2025");

		expect(formatDatesStr(start, end, "en")).toBe("Tue. Jun 10, 2025");
		expect(formatDatesStr(start, null, "en")).toBe("Tue. Jun 10, 2025");
	});

	it("formats multi-day spans as a date range", () => {
		const start = new Date(2025, 5, 4, 18, 0);
		const end = new Date(2025, 5, 5, 12, 0);
		expect(formatDatesStr(start, end, "de")).toBe("Heute – 5. Juni 2025");
		expect(formatDatesStr(start, end, "en")).toBe("Today – Jun 5, 2025");

		const longStart = new Date(2025, 5, 4, 18, 0);
		const longEnd = new Date(2025, 5, 6, 18, 0);
		expect(formatDatesStr(longStart, longEnd, "de")).toBe("Heute – 6. Juni 2025");
		expect(formatDatesStr(longStart, longEnd, "en")).toBe("Today – Jun 6, 2025");

		const futureStart = new Date(2025, 5, 10, 18, 0);
		const futureEnd = new Date(2025, 5, 12, 18, 0);
		expect(formatDatesStr(futureStart, futureEnd, "de")).toBe("Di. 10.–12. Juni 2025");
		expect(formatDatesStr(futureStart, futureEnd, "en")).toBe("Tue. Jun 10 – 12, 2025");
	});

	it("omits repeated year in date ranges within the same year", () => {
		const start = new Date(2025, 5, 10, 18, 0);
		const end = new Date(2025, 6, 12, 18, 0);

		expect(formatDatesStr(start, end, "de")).toBe("Di. 10. Juni – 12. Juli 2025");
		expect(formatDatesStr(start, end, "en")).toBe("Tue. Jun 10 – Jul 12, 2025");
	});

	it("keeps both years in date ranges across different years", () => {
		const start = new Date(2025, 11, 31, 18, 0);
		const end = new Date(2026, 0, 2, 18, 0);

		expect(formatDatesStr(start, end, "de")).toBe("Mi. 31. Dez. 2025 – 2. Jan. 2026");
		expect(formatDatesStr(start, end, "en")).toBe("Wed. Dec 31, 2025 – Jan 2, 2026");
	});

	it("excludes the year for current-year single dates when requested", () => {
		const start = new Date(2025, 5, 10, 18, 0);

		expect(formatDatesStr(start, null, "de", true)).toBe("Di. 10. Juni");
		expect(formatDatesStr(start, null, "en", true)).toBe("Tue. Jun 10");
	});

	it("excludes the year for current-year date ranges when requested", () => {
		const sameMonthStart = new Date(2025, 5, 10, 18, 0);
		const sameMonthEnd = new Date(2025, 5, 12, 18, 0);
		expect(formatDatesStr(sameMonthStart, sameMonthEnd, "de", true)).toBe("Di. 10.–12. Juni");
		expect(formatDatesStr(sameMonthStart, sameMonthEnd, "en", true)).toBe("Tue. Jun 10 – 12");

		const sameYearEnd = new Date(2025, 6, 12, 18, 0);
		expect(formatDatesStr(sameMonthStart, sameYearEnd, "de", true)).toBe("Di. 10. Juni – 12. Juli");
		expect(formatDatesStr(sameMonthStart, sameYearEnd, "en", true)).toBe("Tue. Jun 10 – Jul 12");
	});

	it("keeps the year for non-current-year dates when exclusion is requested", () => {
		const start = new Date(2026, 5, 10, 18, 0);
		const end = new Date(2026, 5, 12, 18, 0);

		expect(formatDatesStr(start, null, "de", true)).toBe("Mi. 10. Juni 2026");
		expect(formatDatesStr(start, null, "en", true)).toBe("Wed. Jun 10, 2026");
		expect(formatDatesStr(start, end, "de", true)).toBe("Mi. 10.–12. Juni 2026");
		expect(formatDatesStr(start, end, "en", true)).toBe("Wed. Jun 10 – 12, 2026");
	});

	it("excludes the year from relative range ends in the current year when requested", () => {
		const start = new Date(2025, 5, 4, 18, 0);
		const end = new Date(2025, 5, 6, 18, 0);

		expect(formatDatesStr(start, end, "de", true)).toBe("Heute – 6. Juni");
		expect(formatDatesStr(start, end, "en", true)).toBe("Today – Jun 6");
	});
});

describe("generateSlug", () => {
	const startAt = new Date("2025-07-04T18:00:00+0200");
	const endAt = new Date("2025-07-04T20:00:00+0200");

	it("handles special characters", () => {
		expect(
			generateSlug({
				name: "Tantra für Paare & Singles, Einsteiger & Fortgeschrittene, Frauen & Männer TEST!",
				startAt,
				endAt,
			}),
		).toBe("2025-07-04-tantra-fuer-paare-singles-einsteiger-fortgeschrittene-frauen-maenner-test");

		expect(
			generateSlug({
				name: `5Rhythms®-Wave “move & groove”`,
				startAt,
				endAt,
			}),
		).toBe("2025-07-04-5rhythmswave-move-groove");
	});
});

describe(`Google event indexing`, () => {
	const pageUrl = new URL(`https://www.blissbase.app/yoga-morning`);

	it(`allows website-form, telegram, and whatsapp only`, () => {
		expect([...GOOGLE_INDEXABLE_EVENT_SOURCES]).toEqual([`website-form`, `telegram`, `whatsapp`]);
		expect(GOOGLE_INDEXABLE_EVENT_SOURCES).toContain(FORM_CREATED_EVENT_SOURCE);
		for (const source of GOOGLE_INDEXABLE_EVENT_SOURCES) {
			expect(isGoogleIndexableEventSource(source)).toBe(true);
			expect(shouldNoindexEventForGoogle({ source })).toBe(false);
		}
	});

	it(`blocks every website scrape source and unknown sources`, () => {
		for (const source of WEBSITE_SCRAPE_SOURCES) {
			expect(isGoogleIndexableEventSource(source)).toBe(false);
			expect(shouldNoindexEventForGoogle({ source })).toBe(true);
		}
		expect(shouldNoindexEventForGoogle({ source: `theubudian` })).toBe(true);
		expect(shouldNoindexEventForGoogle({ source: `test` })).toBe(true);
	});

	it(`does not noindex offerings/profiles that omit source`, () => {
		expect(shouldNoindexEventForGoogle({})).toBe(false);
		expect(shouldNoindexEventForGoogle({ source: null, sourceUrl: null })).toBe(false);
		expect(shouldNoindexEventForGoogle({ source: `` })).toBe(false);
	});

	it(`noindexes scraped events and canonicalizes to the origin URL`, () => {
		const tags = getPageMetaTags({
			name: `Scraped Yoga`,
			description: `A class`,
			url: pageUrl,
			sourceUrl: `https://tribehaus.app/yoga`,
			source: `tribehaus`,
		});
		expect(tags.robots).toBe(`noindex, follow`);
		expect(tags.canonical).toBe(`https://tribehaus.app/yoga`);
	});

	it(`keeps messenger and form events indexable with a non-scrape sourceUrl`, () => {
		for (const source of GOOGLE_INDEXABLE_EVENT_SOURCES) {
			const tags = getPageMetaTags({
				name: `Messenger Event`,
				description: `A gathering`,
				url: pageUrl,
				sourceUrl: `https://example.com/tickets`,
				source,
			});
			expect(tags.robots).toBeUndefined();
			expect(tags.canonical).toBe(pageUrl.href);
		}
	});

	it(`noindexes messenger/form events whose sourceUrl is on a scrape domain`, () => {
		expect(isWebsiteScrapeDomainUrl(`https://www.meetup.com/de-DE/events/123`)).toBe(true);
		expect(isWebsiteScrapeDomainUrl(`https://example.com/tickets`)).toBe(false);

		for (const scrapeBase of WEBSITE_SCRAPE_SOURCE_URLS) {
			const sourceUrl = `${scrapeBase.replace(/\/$/, ``)}/some-event`;
			expect(isWebsiteScrapeDomainUrl(sourceUrl)).toBe(true);
			for (const source of GOOGLE_INDEXABLE_EVENT_SOURCES) {
				const tags = getPageMetaTags({
					name: `Linked scrape`,
					description: `From messenger`,
					url: pageUrl,
					sourceUrl,
					source,
				});
				expect(tags.robots).toBe(`noindex, follow`);
				expect(tags.canonical).toBe(sourceUrl);
			}
		}
	});

	it(`noindexes scraped events without a sourceUrl using the Blissbase canonical`, () => {
		const tags = getPageMetaTags({
			name: `Orphan Scrape`,
			description: `Missing origin link`,
			url: pageUrl,
			source: `heilnetz`,
		});
		expect(tags.robots).toBe(`noindex, follow`);
		expect(tags.canonical).toBe(pageUrl.href);
	});
});
