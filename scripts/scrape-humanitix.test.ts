import { describe, expect, it } from "vitest";
import { humanitixSearchUrl, parseHumanitixSearchResponse } from "./scrape-humanitix.ts";

describe(`humanitixSearchUrl`, () => {
	it(`builds a tRPC query URL with JSON input`, () => {
		const url = humanitixSearchUrl({ query: `meditation`, page: 0, categories: [`healthAndWellness`] });
		expect(url.startsWith(`https://humanitix.com/trpc/search?input=`)).toBe(true);
		const input = JSON.parse(decodeURIComponent(url.split(`input=`)[1]));
		expect(input).toEqual({ query: `meditation`, page: 0, categories: [`healthAndWellness`] });
	});
});

describe(`parseHumanitixSearchResponse`, () => {
	it(`unwraps result.data`, () => {
		const events = [{ _id: `1`, name: `Yoga`, slug: `yoga` }];
		expect(parseHumanitixSearchResponse({ result: { data: events } })).toEqual(events);
		expect(parseHumanitixSearchResponse({ result: { data: [] } })).toEqual([]);
	});

	it(`throws on error or unexpected shapes instead of returning no events`, () => {
		expect(() => parseHumanitixSearchResponse({ error: { message: `Method Not Allowed` } })).toThrow(
			/Unexpected Humanitix search response/,
		);
		expect(() => parseHumanitixSearchResponse([])).toThrow(/Unexpected Humanitix search response/);
		expect(() => parseHumanitixSearchResponse(null)).toThrow(/Unexpected Humanitix search response/);
	});
});
