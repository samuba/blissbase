import { fetchEventsWithRadiusFallback, prepareEventsResultForUi, type LoadEventsParams } from "#lib/server/events.ts";
import type { PageServerLoad } from "./$types";
import { loadFiltersFromCookie, LOCATION_INTERACTED_COOKIE_NAME, saveFiltersToCookie } from "#lib/cookie-utils.ts";
import { coarseLatLngForAnalytics } from "#lib/locationFilter.ts";
import { posthogCapture } from "#lib/server/common.ts";
import { getEventSourceFilter, getEventSources } from "#lib/rpc/admin.remote.ts";

export const load = (async ({ cookies, locals }) => {
	// Load saved filters from cookie
	const savedFilters = loadFiltersFromCookie(cookies);
	const userAlreadySetLocation = Boolean(cookies.get(LOCATION_INTERACTED_COOKIE_NAME));

	// Merge saved filters with default parameters
	const defaultParams = {
		page: 1,
		limit: 8,
	};

	let params: LoadEventsParams = savedFilters ? { ...defaultParams, ...savedFilters } : defaultParams;
	// Source filter is admin-only; ignore cookie value for non-admins
	params = {
		...params,
		source: locals.isAdminSession ? params.source?.trim() || null : null,
	};
	const hasSavedLocation = Boolean(savedFilters?.plzCity?.trim() || (savedFilters?.lat != null && savedFilters?.lng != null));

	let autoDetectedCity: string | null = null;
	if (!hasSavedLocation && !userAlreadySetLocation && locals.requestInfo?.city) {
		let decodedCity = locals.requestInfo.city.trim() + ", " + locals.requestInfo.country;
		try {
			decodedCity = decodeURIComponent(decodedCity).trim();
		} catch {
			// keep original city string if header is not URI-encoded
		}
		if (decodedCity) {
			autoDetectedCity = decodedCity;
			params = { ...params, plzCity: decodedCity, distance: "50" };
		}
	}

	const { events, pinnedEvents, pagination: rawPagination } = prepareEventsResultForUi(await fetchEventsWithRadiusFallback(params));
	// First-time visitors didn't pick the initial 50 km radius themselves, so widen silently without showing the notice.
	const pagination = autoDetectedCity ? { ...rawPagination, extendedFromDistance: null } : rawPagination;

	saveFiltersToCookie(cookies, {
		...(savedFilters ?? {}),
		plzCity: pagination.plzCity,
		distance: pagination.distance,
		lat: pagination.lat,
		lng: pagination.lng,
		source: locals.isAdminSession ? (pagination.source ?? null) : (savedFilters?.source ?? null),
	});

	const [eventSources, eventSourceFilter] = locals.isAdminSession
		? await Promise.all([getEventSources(), getEventSourceFilter()])
		: [null, null];
	const coarseCoords = coarseLatLngForAnalytics({ lat: pagination.lat, lng: pagination.lng });
	posthogCapture("events_fetched", {
		events: events.length,
		totalEvents: pagination.totalEvents,
		totalPages: pagination.totalPages,
		...coarseCoords,
		plzCity: pagination.plzCity,
		distance: pagination.distance,
		extendedFromDistance: pagination.extendedFromDistance,
		searchTerm: pagination.searchTerm,
		sortBy: pagination.sortBy,
		sortOrder: pagination.sortOrder,
		categorySlugs: pagination.categorySlugs,
		attendanceMode: pagination.attendanceMode,
	});

	return {
		events,
		pinnedEvents,
		pagination,
		savedFilters,
		autoDetectedCity,
		eventSources,
		eventSourceFilter,
	};
}) satisfies PageServerLoad;
