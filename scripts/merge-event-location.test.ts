import { describe, expect, it } from "vitest";
import { mergeEventLocation } from "./merge-event-location";

describe(`mergeEventLocation`, () => {
	const bali = { latitude: -8.65, longitude: 115.22, timezone: `Asia/Makassar` };
	const berlin = { latitude: 52.52, longitude: 13.405, timezone: `Europe/Berlin` };

	it(`keeps the zone of the preferred venue`, () => {
		expect(mergeEventLocation({ preferred: bali, fallback: berlin })).toEqual(bali);
		expect(mergeEventLocation({ preferred: { ...bali, timezone: null }, fallback: berlin }).timezone).toBeNull();
	});

	it(`keeps the zone when falling back to the existing coordinates`, () => {
		expect(mergeEventLocation({ preferred: {}, fallback: bali })).toEqual(bali);
	});

	it(`recovers a known zone for the same coordinates after a database round trip`, () => {
		const preferred = { latitude: Math.fround(bali.latitude), longitude: Math.fround(bali.longitude) };
		expect(mergeEventLocation({ preferred, fallback: bali })).toEqual({ ...preferred, timezone: bali.timezone });
	});
});
