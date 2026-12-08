import { hasValidCoordinates, isWithinDistanceKm } from "../src/lib/locationFilter.ts";
import { LOCATIONS } from "./locations.ts";

/** Same nearest-place radius as Megatix / Eventbrite scrapers. */
export const BALI_RADIUS_KM = 30;

/**
 * Bali-island scrape places from `scripts/locations.ts` (Indonesia, excluding Lombok / Gili).
 * An event is "in Bali" when within {@link BALI_RADIUS_KM} of any of these.
 */
export const BALI_PLACES = LOCATIONS.filter(
	(location) =>
		location.country === `Indonesia` && ![`Lombok`, `Kuta Lombok`, `Gili Islands`].includes(location.name),
);

/** True when coordinates fall near a Bali-island scrape place (not Lombok / Gili). */
export function isBaliEvent(args: { latitude?: number | null; longitude?: number | null }) {
	if (!hasValidCoordinates({ lat: args.latitude, lng: args.longitude })) return false;
	return BALI_PLACES.some((place) =>
		isWithinDistanceKm({
			fromLat: place.lat,
			fromLng: place.lon,
			toLat: args.latitude!,
			toLng: args.longitude!,
			distanceKm: BALI_RADIUS_KM,
		}),
	);
}
