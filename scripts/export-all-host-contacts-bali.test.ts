import { describe, expect, it } from "vitest";
import {
	BALI_BOUNDS,
	BALI_BBOX_PADDING_KM,
	BALI_PLACES,
	EXCLUDED_NEAR_BALI_PLACES,
	isBaliEvent,
} from "./bali-event-filter.ts";
import { LOCATIONS } from "./locations.ts";

describe(`isBaliEvent`, () => {
	it(`builds an island bbox from Bali scrape places with padding`, () => {
		expect(BALI_BBOX_PADDING_KM).toBe(35);
		expect(BALI_PLACES.map((place) => place.name).sort()).toEqual(
			[`Amed`, `Bali`, `Canggu`, `Lembongan`, `The Nusas`, `Ubud`, `Uluwatu`].sort(),
		);
		expect(EXCLUDED_NEAR_BALI_PLACES.map((place) => place.name).sort()).toEqual(
			[`Gili Islands`, `Kuta Lombok`, `Lombok`].sort(),
		);
		expect(BALI_BOUNDS.south).toBeLessThan(BALI_BOUNDS.north);
		expect(BALI_BOUNDS.west).toBeLessThan(BALI_BOUNDS.east);
	});

	it(`matches Ubud, Uluwatu, and Amed scrape coordinates`, () => {
		for (const name of [`Ubud`, `Uluwatu`, `Amed`] as const) {
			const place = LOCATIONS.find((entry) => entry.name === name)!;
			expect(isBaliEvent({ latitude: place.lat, longitude: place.lon }), name).toBe(true);
		}
	});

	it(`matches every Bali-island scrape place and rejects Lombok / Gili`, () => {
		for (const place of BALI_PLACES) {
			expect(isBaliEvent({ latitude: place.lat, longitude: place.lon }), place.name).toBe(true);
		}
		for (const place of EXCLUDED_NEAR_BALI_PLACES) {
			expect(isBaliEvent({ latitude: place.lat, longitude: place.lon }), place.name).toBe(false);
		}
		expect(isBaliEvent({ latitude: null, longitude: null })).toBe(false);
		expect(isBaliEvent({})).toBe(false);
	});
});
