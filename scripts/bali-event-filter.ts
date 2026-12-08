import { getDistanceInKm, hasValidCoordinates } from "../src/lib/locationFilter.ts";
import { LOCATIONS, type ScrapeLocation } from "./locations.ts";

/** Padding beyond the outermost Bali-island scrape places (~coastal slack). */
export const BALI_BBOX_PADDING_KM = 35;

/** Exclusion radius around Lombok / Gili scrape places. */
export const BALI_EXCLUSION_RADIUS_KM = 30;

const EXCLUDED_INDONESIA_PLACE_NAMES = [`Lombok`, `Kuta Lombok`, `Gili Islands`] as const;

/**
 * Bali-island scrape places from `scripts/locations.ts` (Indonesia, excluding Lombok / Gili).
 * Used to build the island bounding box.
 */
export const BALI_PLACES = LOCATIONS.filter(
	(location) =>
		location.country === `Indonesia` &&
		!(EXCLUDED_INDONESIA_PLACE_NAMES as readonly string[]).includes(location.name),
);

export const EXCLUDED_NEAR_BALI_PLACES = LOCATIONS.filter((location) =>
	(EXCLUDED_INDONESIA_PLACE_NAMES as readonly string[]).includes(location.name),
);

/** Axis-aligned island box covering all {@link BALI_PLACES} plus {@link BALI_BBOX_PADDING_KM}. */
export const BALI_BOUNDS = boundsFromPlaces({ places: BALI_PLACES, paddingKm: BALI_BBOX_PADDING_KM });

/** True when coordinates fall inside the Bali-island bbox and outside Lombok / Gili exclusions. */
export function isBaliEvent(args: { latitude?: number | null; longitude?: number | null }) {
	if (!hasValidCoordinates({ lat: args.latitude, lng: args.longitude })) return false;
	const latitude = args.latitude!;
	const longitude = args.longitude!;
	if (!pointInBounds({ latitude, longitude, bounds: BALI_BOUNDS })) return false;
	if (nearAnyPlace({ latitude, longitude, places: EXCLUDED_NEAR_BALI_PLACES, distanceKm: BALI_EXCLUSION_RADIUS_KM })) {
		return false;
	}
	return true;
}

function boundsFromPlaces(args: { places: readonly ScrapeLocation[]; paddingKm: number }) {
	const { places, paddingKm } = args;
	const first = places[0];
	if (!first) {
		return { south: 0, north: 0, west: 0, east: 0 };
	}
	let south = first.lat;
	let north = first.lat;
	let west = first.lon;
	let east = first.lon;
	for (const place of places.slice(1)) {
		south = Math.min(south, place.lat);
		north = Math.max(north, place.lat);
		west = Math.min(west, place.lon);
		east = Math.max(east, place.lon);
	}
	const midLat = (south + north) / 2;
	const latPad = paddingKm / 111;
	const lonPad = paddingKm / (111 * Math.cos((midLat * Math.PI) / 180));
	return {
		south: south - latPad,
		north: north + latPad,
		west: west - lonPad,
		east: east + lonPad,
	};
}

function pointInBounds(args: {
	latitude: number;
	longitude: number;
	bounds: { south: number; north: number; west: number; east: number };
}) {
	const { latitude, longitude, bounds } = args;
	return latitude >= bounds.south && latitude <= bounds.north && longitude >= bounds.west && longitude <= bounds.east;
}

function nearAnyPlace(args: {
	latitude: number;
	longitude: number;
	places: readonly ScrapeLocation[];
	distanceKm: number;
}) {
	return args.places.some(
		(place) =>
			getDistanceInKm({
				fromLat: place.lat,
				fromLng: place.lon,
				toLat: args.latitude,
				toLng: args.longitude,
			}) <= args.distanceKm,
	);
}
