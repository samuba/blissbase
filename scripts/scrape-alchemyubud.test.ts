import { describe, expect, it } from "vitest";
import {
	getAddress,
	getContact,
	getDescription,
	getEndAt,
	getHost,
	getHostLink,
	getImageUrls,
	getName,
	getPrice,
	getSourceUrl,
	getStartAt,
	getTags,
	mapMomenceSession,
	parseCliArgs,
	parseMomencePayload,
} from "./scrape-alchemyubud.ts";

const workshop = {
	id: 147892545,
	hostId: 23168,
	sessionName: `SLOW BURN: The Art of Slowing Down with Marc`,
	level: `What happens when we slow down enough to really feel?\n\nCome as you are.`,
	type: `special-event-new`,
	image: `https://images.momence.com/h/23168/session-banner/example.jpg`,
	startsAt: `2027-12-02T05:30:00.000Z`,
	endsAt: `2027-12-02T07:00:00.000Z`,
	link: `https://momence.com/s/147892545`,
	location: `Durga Dome - Alchemy Yoga & Meditation Center, Ubud, Bali, Indonesia`,
	fixedTicketPrice: 220000,
	price: null,
	dynamicTicketPriceMin: null,
	freeEvent: false,
	teacher: `Marc Laws`,
	isCancelled: false,
	currency: `idr`,
};

const fitnessClass = {
	...workshop,
	id: 1,
	sessionName: `Power Flow`,
	type: `fitness`,
	link: `https://momence.com/s/1`,
};

describe(`parseCliArgs`, () => {
	it(`parses --limit forms and leftover files`, () => {
		expect(parseCliArgs([])).toEqual({ limit: undefined, files: [] });
		expect(parseCliArgs([`--limit`, `10`])).toEqual({ limit: 10, files: [] });
		expect(parseCliArgs([`-n`, `3`, `a.json`])).toEqual({ limit: 3, files: [`a.json`] });
		expect(parseCliArgs([`--limit=5`])).toEqual({ limit: 5, files: [] });
		expect(() => parseCliArgs([`--limit`, `0`])).toThrow(/Invalid --limit/);
	});

	it(`ignores scrape-websites runner flags`, () => {
		expect(parseCliArgs([`alchemyubud`, `--clean`, `--dry-run`])).toEqual({
			limit: undefined,
			files: [],
		});
	});
});

describe(`field getters`, () => {
	it(`maps workshop fields from Momence session JSON`, () => {
		expect(getName(workshop)).toBe(`SLOW BURN: The Art of Slowing Down with Marc`);
		expect(getStartAt(workshop)).toBe(`2027-12-02T05:30:00.000Z`);
		expect(getEndAt(workshop)).toBe(`2027-12-02T07:00:00.000Z`);
		expect(getAddress(workshop)).toEqual([
			`Durga Dome - Alchemy Yoga & Meditation Center`,
			`Ubud`,
			`Bali`,
			`Indonesia`,
		]);
		expect(getPrice(workshop)).toBe(`IDR 220K`);
		expect(getHost(workshop)).toBe(`Alchemy Yoga & Meditation Center - Ubud`);
		expect(getHostLink(workshop)).toBe(
			`https://momence.com/u/alchemy-yoga-&-meditation-center-Gihy9H`,
		);
		expect(getSourceUrl(workshop)).toBe(`https://momence.com/s/147892545`);
		expect(getImageUrls(workshop)).toEqual([
			`https://images.momence.com/h/23168/session-banner/example.jpg`,
		]);
		expect(getTags(workshop)).toEqual([`Workshop`, `Marc Laws`]);
		expect(getContact(workshop)).toEqual([
			`https://momence.com/u/alchemy-yoga-&-meditation-center-Gihy9H`,
			`https://momence.com/s/147892545`,
		]);
		expect(getDescription(workshop)).toContain(`slow down enough`);
		expect(getDescription(workshop)).toContain(`Come as you are`);
	});

	it(`formats free events`, () => {
		expect(getPrice({ ...workshop, freeEvent: true, fixedTicketPrice: null })).toBe(`Free`);
		expect(getPrice({ ...workshop, freeEvent: false, fixedTicketPrice: 0 })).toBe(`Free`);
	});
});

describe(`parseMomencePayload`, () => {
	it(`accepts payload wrappers and bare sessions`, () => {
		expect(parseMomencePayload(JSON.stringify({ payload: [workshop] }))).toHaveLength(1);
		expect(parseMomencePayload(JSON.stringify(workshop))[0]?.id).toBe(147892545);
		expect(parseMomencePayload(`not-json`)).toEqual([]);
	});
});

describe(`mapMomenceSession`, () => {
	it(`returns a ScrapedEvent for upcoming workshops`, () => {
		const mapped = mapMomenceSession(workshop);
		expect(mapped?.source).toBe(`alchemyubud`);
		expect(mapped?.timezone).toBe(`Asia/Makassar`);
		expect(mapped?.priceIsHtml).toBe(false);
		expect(mapped?.name).toBe(workshop.sessionName);
	});

	it(`skips fitness classes, cancelled, and past sessions`, () => {
		expect(mapMomenceSession(fitnessClass)).toBeUndefined();
		expect(mapMomenceSession({ ...workshop, isCancelled: true })).toBeUndefined();
		expect(
			mapMomenceSession({
				...workshop,
				startsAt: `2020-01-01T00:00:00.000Z`,
				endsAt: `2020-01-01T01:00:00.000Z`,
			}),
		).toBeUndefined();
	});
});
