import { describe, expect, it } from "vitest";
import { BALI_PLACES, BALI_RADIUS_KM, isBaliEvent } from "./bali-event-filter.ts";
import { LOCATIONS } from "./locations.ts";

describe(`isBaliEvent`, () => {
	it(`uses Bali-island places and excludes Lombok / Gili`, () => {
		expect(BALI_RADIUS_KM).toBe(30);
		expect(BALI_PLACES.map((place) => place.name).sort()).toEqual(
			[`Amed`, `Bali`, `Canggu`, `Lembongan`, `The Nusas`, `Ubud`, `Uluwatu`].sort(),
		);
		expect(BALI_PLACES.some((place) => place.name === `Lombok`)).toBe(false);
		expect(BALI_PLACES.some((place) => place.name === `Gili Islands`)).toBe(false);
	});

	it(`matches coordinates near Ubud and Uluwatu`, () => {
		const ubud = LOCATIONS.find((place) => place.name === `Ubud`)!;
		const uluwatu = LOCATIONS.find((place) => place.name === `Uluwatu`)!;
		expect(isBaliEvent({ latitude: ubud.lat, longitude: ubud.lon })).toBe(true);
		expect(isBaliEvent({ latitude: uluwatu.lat, longitude: uluwatu.lon })).toBe(true);
	});

	it(`rejects Lombok / Gili and missing coordinates`, () => {
		const lombok = LOCATIONS.find((place) => place.name === `Lombok`)!;
		const gili = LOCATIONS.find((place) => place.name === `Gili Islands`)!;
		expect(isBaliEvent({ latitude: lombok.lat, longitude: lombok.lon })).toBe(false);
		expect(isBaliEvent({ latitude: gili.lat, longitude: gili.lon })).toBe(false);
		expect(isBaliEvent({ latitude: null, longitude: null })).toBe(false);
		expect(isBaliEvent({})).toBe(false);
	});
});
