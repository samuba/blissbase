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
} from "./scrape-alchemybali.ts";

const ubudWorkshop = {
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

const uluwatuWorkshop = {
	id: 148000001,
	hostId: 35289,
	sessionName: `Echoes of Stillness: Meditation & Sound Healing Experience with Innie`,
	level: `A deep dive into stillness and sound.\n\nAll welcome.`,
	type: `special-event-new`,
	image: `https://images.momence.com/h/35289/session-banner/ulu.jpg`,
	startsAt: `2027-12-05T10:00:00.000Z`,
	endsAt: `2027-12-05T12:00:00.000Z`,
	link: `https://momence.com/s/148000001`,
	location: `Alya Shala, Uluwatu, Bali`,
	fixedTicketPrice: 280000,
	price: null,
	dynamicTicketPriceMin: null,
	freeEvent: false,
	teacher: `Innie`,
	isCancelled: false,
	currency: `idr`,
};

const fitnessClass = {
	...ubudWorkshop,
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
		expect(parseCliArgs([`alchemybali`, `--clean`, `--dry-run`])).toEqual({
			limit: undefined,
			files: [],
		});
	});
});

describe(`field getters`, () => {
	it(`maps Ubud workshop fields`, () => {
		expect(getName(ubudWorkshop)).toBe(`SLOW BURN: The Art of Slowing Down with Marc`);
		expect(getStartAt(ubudWorkshop)).toBe(`2027-12-02T05:30:00.000Z`);
		expect(getEndAt(ubudWorkshop)).toBe(`2027-12-02T07:00:00.000Z`);
		expect(getAddress(ubudWorkshop)).toEqual([
			`Durga Dome - Alchemy Yoga & Meditation Center`,
			`Ubud`,
			`Bali`,
			`Indonesia`,
		]);
		expect(getPrice(ubudWorkshop)).toBe(`IDR 220K`);
		expect(getHost(ubudWorkshop)).toBe(`Alchemy Yoga & Meditation Center - Ubud`);
		expect(getHostLink(ubudWorkshop)).toBe(
			`https://momence.com/u/alchemy-yoga-&-meditation-center-Gihy9H`,
		);
		expect(getSourceUrl(ubudWorkshop)).toBe(`https://momence.com/s/147892545`);
		expect(getImageUrls(ubudWorkshop)).toEqual([
			`https://images.momence.com/h/23168/session-banner/example.jpg`,
		]);
		expect(getTags(ubudWorkshop)).toEqual([`Workshop`, `Ubud`, `Marc Laws`]);
		expect(getContact(ubudWorkshop)).toEqual([
			`https://momence.com/u/alchemy-yoga-&-meditation-center-Gihy9H`,
			`https://momence.com/s/147892545`,
		]);
		expect(getDescription(ubudWorkshop)).toContain(`slow down enough`);
	});

	it(`maps Uluwatu workshop fields and host page`, () => {
		expect(getHost(uluwatuWorkshop)).toBe(`Alchemy Yoga & Meditation Center - Uluwatu`);
		expect(getHostLink(uluwatuWorkshop)).toBe(
			`https://momence.com/u/alchemy-yoga-&-meditation-center---uluwatu-qTBH2n`,
		);
		expect(getAddress(uluwatuWorkshop)).toEqual([`Alya Shala`, `Uluwatu`, `Bali`, `Indonesia`]);
		expect(getPrice(uluwatuWorkshop)).toBe(`IDR 280K`);
		expect(getTags(uluwatuWorkshop)).toEqual([`Workshop`, `Uluwatu`, `Innie`]);
	});

	it(`formats free events`, () => {
		expect(getPrice({ ...ubudWorkshop, freeEvent: true, fixedTicketPrice: null })).toBe(`Free`);
		expect(getPrice({ ...ubudWorkshop, freeEvent: false, fixedTicketPrice: 0 })).toBe(`Free`);
	});
});

describe(`parseMomencePayload`, () => {
	it(`accepts payload wrappers and bare sessions`, () => {
		expect(parseMomencePayload(JSON.stringify({ payload: [ubudWorkshop] }))).toHaveLength(1);
		expect(parseMomencePayload(JSON.stringify(ubudWorkshop))[0]?.id).toBe(147892545);
		expect(parseMomencePayload(`not-json`)).toEqual([]);
	});
});

describe(`mapMomenceSession`, () => {
	it(`returns ScrapedEvents for both venues`, () => {
		const ubud = mapMomenceSession(ubudWorkshop);
		expect(ubud?.source).toBe(`alchemybali`);
		expect(ubud?.timezone).toBe(`Asia/Makassar`);
		expect(ubud?.host).toContain(`Ubud`);

		const uluwatu = mapMomenceSession(uluwatuWorkshop);
		expect(uluwatu?.source).toBe(`alchemybali`);
		expect(uluwatu?.host).toContain(`Uluwatu`);
		expect(uluwatu?.address).toContain(`Uluwatu`);
	});

	it(`skips fitness classes, cancelled, and past sessions`, () => {
		expect(mapMomenceSession(fitnessClass)).toBeUndefined();
		expect(mapMomenceSession({ ...ubudWorkshop, isCancelled: true })).toBeUndefined();
		expect(
			mapMomenceSession({
				...ubudWorkshop,
				startsAt: `2020-01-01T00:00:00.000Z`,
				endsAt: `2020-01-01T01:00:00.000Z`,
			}),
		).toBeUndefined();
	});
});
