import type { InsertEvent } from "../src/lib/types";

export function mergeEventLocation({ preferred, fallback }: { preferred: EventLocation; fallback: EventLocation }) {
	if (preferred.latitude != null && preferred.longitude != null) {
		// Coordinates read back from Postgres use the precision of the real columns.
		const sameLocation =
			fallback.latitude != null &&
			fallback.longitude != null &&
			Math.fround(preferred.latitude) === Math.fround(fallback.latitude) &&
			Math.fround(preferred.longitude) === Math.fround(fallback.longitude);
		return {
			latitude: preferred.latitude,
			longitude: preferred.longitude,
			timezone: preferred.timezone ?? (sameLocation ? fallback.timezone : null) ?? null,
		};
	}

	return {
		latitude: fallback.latitude ?? preferred.latitude ?? null,
		longitude: fallback.longitude ?? preferred.longitude ?? null,
		timezone: fallback.latitude != null && fallback.longitude != null ? (fallback.timezone ?? null) : null,
	};
}

type EventLocation = Pick<InsertEvent, `latitude` | `longitude` | `timezone`>;
