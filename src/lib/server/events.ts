import { db, s } from "#lib/server/db.ts";
import { asc, count, gte, or, and, lt, isNotNull, lte, gt, sql, desc, eq, inArray, arrayOverlaps } from "drizzle-orm";
import { today as getToday, parseDate, CalendarDate, fromDate, toCalendarDate } from "@internationalized/date";
import { reverseGeocodeCityCached } from "#lib/server/google.ts";
import { resolveFilterCoordinates } from "#lib/server/locationDistance.ts";
import { largerDistanceValues, sanitizeLocationParams, WIDER_RADIUS_EVENT_THRESHOLD } from "#lib/locationFilter.ts";
import type { InsertEvent } from "#lib/types.ts";
import { escapeRegex, splitSearchWords, DEFAULT_EVENT_TIME_ZONE, type Modify } from "#lib/common.ts";
import { resolveEventSourceFilter } from "#lib/commonWithScripts.ts";
import { isProperDisplayName } from "#lib/displayName.ts";
import { EDITORS_PICK_LIMIT, editorsPickFromColumns, isEditorsPickPinned } from "#lib/editorsPick.ts";
import * as v from "valibot";
import {
	eventCategorySlugs,
	OTHERS_CATEGORY_SLUG,
	getTagSlugsForCategories,
	getAssignedTagSlugs,
	getTagSlugsMatchingSearch,
} from "#lib/eventCategories.ts";
import { attendanceModeEnum, type AttendanceMode } from "./schema";
import { upsertEvents as upsertEventsShared } from "./events.shared";
import { getPublicProfileBioExcerpt } from "./profile";

const GOOGLE_MAPS_API_KEY = process.env.GOOGLE_MAPS_API_KEY!;
if (!GOOGLE_MAPS_API_KEY) throw new Error("GOOGLE_MAPS_API_KEY is not set");

export const eventWith = {
	author: {
		columns: {
			id: true,
			slug: true,
			displayName: true,
			profileImageUrl: true,
			bio: true,
			locale: true,
		},
	},
} as const;

/**
 * Fetches events based on various filtering criteria.
 *
 * Returns events that match ALL of the following conditions:
 *
 * 1. **Date Range**: Events that fall within the specified date range
 *    - An explicit startDate or endDate matches events whose start falls on that calendar day at the venue. Missing or invalid zones use Europe/Berlin
 *    - Events that only run through the range, without starting in it, are excluded
 *    - With no dates, the upcoming list also includes events already underway
 *    - Current and future ranges include ongoing events until 30% of their duration has elapsed, capped at 32 hours
 *    - Events without an end time use a default duration of four hours
 *    - Historical ranges return all matching events without elapsed-time restrictions
 *
 * 2. **Location Filter** (if distance parameter provided):
 *    - Events within the specified distance (in km) from the given coordinates or geocoded address
 *    - Only events with valid latitude/longitude coordinates are included
 *
 * 3. **Search Term** (if provided):
 *    - Events where the search term matches the event name, description, or catalog tags (`tagSlugs`)
 *    - Matches a whole word, or the start or end of a longer word (space and punctuation count as boundaries)
 *
 * 4. **Pagination**: Limited to specified page size (max 20 events per page)
 *
 * 5. **Sorting**: By time (startAt) or distance from specified location
 *
 * The relevance timestamp is kept stable across paginated requests so offset pagination cannot skip events
 * as ongoing events age past the 30%/32h threshold.
 *
 * @example
 * // Get events in Berlin within 10km, starting next week
 * const events = await fetchEvents({
 *   plzCity: 'Berlin',
 *   distance: '10',
 *   startDate: '2024-01-15',
 *   endDate: '2024-01-22'
 * });
 */
/**
 * Teilnahme filter → stored modes. `null` means no restriction (both toggles, or neither).
 * A hybrid event matches Vor Ort and Online.
 */
export function attendanceModesForFilter(filter: AttendanceMode | null | undefined): AttendanceMode[] | null {
	if (!filter || filter === `offline+online`) return null;
	if (filter === `online`) return [`online`, `offline+online`];
	return [`offline`, `offline+online`];
}

export async function fetchEvents(params: LoadEventsParams) {
	const context = await buildEventQueryContext(params);
	return executeEventsQuery({ context, distance: context.distance, resolveCityName: true });
}

/**
 * When page 1 returns 0 events for the selected radius, find the smallest larger
 * `ALLOWED_DISTANCE_VALUES` step with at least {@link WIDER_RADIUS_EVENT_THRESHOLD} events
 * (or the first larger step with any events) via a single `LIMIT 15` distance probe, then
 * run one query for that radius. Returns the widened radius in `pagination.distance` and
 * records the empty starting radius in `pagination.extendedFromDistance`.
 * Editor's picks pinned inside the selected radius count as results, so the radius never widens past them.
 * Pin candidates and the primary organic query run in parallel; widen still waits on both.
 */
export async function fetchEventsWithRadiusFallback(params: LoadEventsParams) {
	const context = await buildEventQueryContext(params);
	const mayWiden =
		context.page === 1 && Boolean(context.distance) && Boolean(context.geocodedCoords) && context.attendanceMode !== `online`;

	const [pinnedInRadius, primary] = await Promise.all([
		fetchEditorsPicks({ context, distance: context.distance }),
		executeEventsQuery({ context, distance: context.distance, resolveCityName: !mayWiden }),
	]);

	const allowWiden = mayWiden && !pinnedInRadius.length;
	if (!allowWiden || (primary.pagination.totalEvents ?? 0) > 0) {
		const plzCity = primary.pagination.plzCity ?? (await resolveCityNameForContext(context));
		return {
			...primary,
			pagination: {
				...primary.pagination,
				plzCity,
				extendedFromDistance: null as string | null,
			},
			pinnedEvents: pinnedInRadius,
		};
	}

	const selectedDistance = context.distance!;
	const nextDistance = await findFallbackDistance({
		context,
		selectedDistance,
	});

	if (!nextDistance) {
		const plzCity = await resolveCityNameForContext(context);
		return {
			...primary,
			pagination: {
				...primary.pagination,
				plzCity,
				extendedFromDistance: null as string | null,
			},
			pinnedEvents: pinnedInRadius,
		};
	}

	const [pinnedEvents, widened] = await Promise.all([
		fetchEditorsPicks({ context, distance: nextDistance }),
		executeEventsQuery({ context, distance: nextDistance, resolveCityName: true }),
	]);
	return {
		...widened,
		pagination: {
			...widened.pagination,
			distance: nextDistance,
			extendedFromDistance: selectedDistance as string | null,
		},
		pinnedEvents,
	};
}

async function buildEventQueryContext(params: LoadEventsParams) {
	const sanitizedParams = sanitizeLocationParams(params);
	const { plzCity, distance, lat, lng, searchTerm, onlyOnlineEvents } = sanitizedParams;
	const categorySlugs = uniqueCategorySlugs(params.categorySlugs);
	const timeZone = DEFAULT_EVENT_TIME_ZONE;
	const today = getToday(timeZone);
	const startCalDate = params.startDate ? parseDate(params.startDate) : new CalendarDate(today.year, today.month, today.day);
	const endCalDate = params.endDate ? parseDate(params.endDate) : startCalDate.add({ years: 99 });
	const limit = Math.min(params.limit ?? 10, 10);
	const page = Math.max(params.page ?? 1, 1);
	let sortBy = params.sortBy === "distance" ? "distance" : "time";
	const sortOrder = params.sortOrder === "desc" ? "desc" : "asc";
	const offset = params.offset != null && Number.isFinite(params.offset) ? Math.max(0, Math.floor(params.offset)) : (page - 1) * limit;
	const source = params.source?.trim() || null;
	const sourceFilter = resolveEventSourceFilter(source);

	const relevanceAt = parseRelevanceAt(params.relevanceAt);
	const relevanceAtIso = relevanceAt.toISOString();
	const startDate = startCalDate.toDate(timeZone);
	const endDate = new Date(endCalDate.toDate(timeZone).getTime() + 24 * 60 * 60 * 1000 - 1); // End of day

	let attendanceMode: AttendanceMode | null = params.attendanceMode ?? null;
	if (onlyOnlineEvents) attendanceMode = "online"; // remove after some time

	// A range that ends before today in Berlin is history, so the elapsed-time cap does not apply.
	const isHistoricalRange = endCalDate.compare(toCalendarDate(fromDate(relevanceAt, timeZone))) < 0;

	const effectiveEndAt = sql`COALESCE(${s.events.endAt}, ${s.events.startAt} + interval '4 hours')`;
	const maxElapsed = sql`LEAST(0.3 * (${effectiveEndAt} - ${s.events.startAt}), interval '32 hours')`;
	const stillRelevantCondition = or(
		gte(s.events.startAt, relevanceAt), // Future events (haven't started yet)
		and(
			sql`${effectiveEndAt} >= ${relevanceAtIso}`, // Events that haven't ended yet (default end = start + 4h)
			sql`${relevanceAtIso} <= ${s.events.startAt} + ${maxElapsed}`, // At most 30% of duration elapsed, capped at 32h
		),
	);

	const startsInRange = and(
		gte(s.events.startAt, startDate),
		lte(s.events.startAt, endDate),
		isHistoricalRange ? undefined : stillRelevantCondition,
	);
	const endsInRange = and(
		isNotNull(s.events.endAt),
		gte(s.events.endAt, startDate),
		lte(s.events.endAt, endDate),
		isHistoricalRange ? undefined : stillRelevantCondition,
	);
	const spansRange = and(
		isNotNull(s.events.endAt),
		lt(s.events.startAt, startDate),
		gt(s.events.endAt, endDate),
		isHistoricalRange ? undefined : stillRelevantCondition,
	);
	// A chosen day or range is the venue's calendar day of the start. Timestamp columns store UTC
	// with no offset, so this also keeps the last hour of a 25-hour local day. The default
	// upcoming list has no dates and still includes events that started earlier and are still running.
	const hasExplicitDateFilter = Boolean(params.startDate || params.endDate);
	const zone = sql`CASE WHEN ${s.events.timezone} IN (SELECT name FROM pg_timezone_names)
		THEN ${s.events.timezone} ELSE ${DEFAULT_EVENT_TIME_ZONE}::text END`;
	const localStartDay = sql`(${s.events.startAt} AT TIME ZONE 'UTC' AT TIME ZONE ${zone})::date`;
	const startsOnSelectedDays = and(
		sql`${localStartDay} >= ${startCalDate.toString()}::date`,
		sql`${localStartDay} <= ${endCalDate.toString()}::date`,
		isHistoricalRange ? undefined : stillRelevantCondition,
	);
	const dateCondition = hasExplicitDateFilter ? startsOnSelectedDays : or(startsInRange, endsInRange, spansRange);
	// Already implied by stillRelevantCondition (maxElapsed caps at 32h). Repeated outside the OR so Postgres can bound
	// the (listed, start_at) index scan; otherwise ORDER BY start_at LIMIT walks every past listed event first.
	const relevantStartBound = isHistoricalRange ? undefined : gte(s.events.startAt, new Date(relevanceAt.getTime() - 32 * 60 * 60 * 1000));
	// Zones run from UTC-12 to UTC+14, and a fall-back day lasts 25 hours, so a start on the selected venue days
	// always falls in this window. The plain start_at comparison can use events_listed_start_at_idx; the venue-day check stays exact.
	const coarseStartBound = hasExplicitDateFilter
		? and(
				gte(s.events.startAt, startCalDate.subtract({ days: 1 }).toDate(`UTC`)),
				lt(s.events.startAt, endCalDate.add({ days: 2 }).toDate(`UTC`)),
			)
		: undefined;
	const baseConditions = [and(s.events.listed), dateCondition, relevantStartBound, coarseStartBound];

	if (sourceFilter?.length === 1) {
		baseConditions.push(eq(s.events.source, sourceFilter[0]!));
	} else if (sourceFilter?.length) {
		baseConditions.push(inArray(s.events.source, sourceFilter));
	}

	const attendanceModes = attendanceModesForFilter(attendanceMode);
	if (attendanceModes) baseConditions.push(inArray(s.events.attendanceMode, attendanceModes));

	let geocodedCoords: { lat: number; lng: number } | null = null;

	if ((attendanceMode === "offline" || attendanceMode === "offline+online" || !attendanceMode) && distance) {
		geocodedCoords = await resolveFilterCoordinates({
			plzCity,
			lat,
			lng,
			apiKey: GOOGLE_MAPS_API_KEY,
		});
	}

	if (sortBy === "distance" && !geocodedCoords) {
		sortBy = "time";
	}

	let orderByClause; // also sorting by event.id cuz if events have same startAt, svelte hydration can mix them up and we have mismatched images
	if (sortBy === "distance" && geocodedCoords) {
		const distanceSortSql = sql`
            CASE
                WHEN ${s.events.longitude} IS NOT NULL AND ${s.events.latitude} IS NOT NULL THEN
                    earth_distance(ll_to_earth(${s.events.latitude}, ${s.events.longitude}), ll_to_earth(${geocodedCoords.lat}, ${geocodedCoords.lng}))
                ELSE NULL
            END`;
		if (sortOrder === "asc") {
			orderByClause = [sql`${distanceSortSql} ASC NULLS LAST`, asc(s.events.id)];
		} else {
			orderByClause = [sql`${distanceSortSql} DESC NULLS LAST`, asc(s.events.id)];
		}
	} else {
		if (sortOrder === "asc") {
			orderByClause = [asc(s.events.startAt), asc(s.events.id)];
		} else {
			orderByClause = [desc(s.events.startAt), asc(s.events.id)];
		}
	}

	// Search and category form the organic match; keyword/category-targeted editor's picks can be pinned without it.
	const matchConditions: typeof baseConditions = [];

	if (searchTerm && searchTerm.trim() !== "") {
		const searchWords = splitSearchWords(searchTerm);

		// For each word, create a condition that checks all searchable fields
		const wordConditions = searchWords.map((word) => {
			const matchingTagSlugs = getTagSlugsMatchingSearch(word);
			const pattern = wholeWordPostgresPattern(word);

			return or(
				sql`${s.events.name} ~* ${pattern}`,
				sql`${s.events.description} ~* ${pattern}`,
				matchingTagSlugs.length ? arrayOverlaps(s.events.tagSlugs, matchingTagSlugs) : undefined,
				sql<boolean>`EXISTS (SELECT 1 FROM unnest(COALESCE(${s.events.tagSlugs}, ARRAY[]::text[])) AS t(slug) WHERE t.slug ~* ${pattern})`,
			);
		});

		if (wordConditions.length) {
			const searchTermCondition = or(...wordConditions);
			matchConditions.push(searchTermCondition);
		}
	}

	if (categorySlugs.length) {
		const includeOthers = categorySlugs.includes(OTHERS_CATEGORY_SLUG);
		const mappedSlugs = getTagSlugsForCategories(categorySlugs);
		const categoryConditions = [];

		if (mappedSlugs.length) {
			categoryConditions.push(arrayOverlaps(s.events.tagSlugs, mappedSlugs));
		}

		if (includeOthers) {
			const assignedSlugs = [...getAssignedTagSlugs()];
			categoryConditions.push(
				sql`EXISTS (
					SELECT 1 FROM unnest(COALESCE(${s.events.tagSlugs}, ARRAY[]::text[])) AS t(slug)
					WHERE t.slug NOT IN (${sql.join(
						assignedSlugs.map((slug) => sql`${slug}`),
						sql`, `,
					)})
				)`,
			);
			categoryConditions.push(sql`COALESCE(cardinality(${s.events.tagSlugs}), 0) = 0`);
		}

		matchConditions.push(categoryConditions.length ? or(...categoryConditions) : sql`false`);
	}

	return {
		params,
		plzCity,
		distance,
		lat,
		lng,
		searchTerm,
		categorySlugs,
		startCalDate,
		endCalDate,
		limit,
		page,
		offset,
		sortBy,
		sortOrder,
		source,
		attendanceMode,
		relevanceAtIso,
		geocodedCoords,
		scopeConditions: baseConditions,
		matchCondition: and(...matchConditions),
		baseConditions: [...baseConditions, ...matchConditions],
		orderByClause,
	};
}

async function resolveCityNameForContext(context: Awaited<ReturnType<typeof buildEventQueryContext>>) {
	if (context.lat != null && context.lng != null && !context.plzCity) {
		return await reverseGeocodeCityCached(context.lat, context.lng, GOOGLE_MAPS_API_KEY);
	}
	return context.plzCity;
}

async function executeEventsQuery(args: {
	context: Awaited<ReturnType<typeof buildEventQueryContext>>;
	distance: string | null | undefined;
	resolveCityName: boolean;
}) {
	const { context, distance, resolveCityName } = args;
	const { geocodedCoords } = context;
	const allConditions = [...context.baseConditions];

	if (geocodedCoords && distance) {
		allConditions.push(withinRadius(geocodedCoords, distance));
	}

	const finalCondition = and(...allConditions.filter(Boolean));

	const eventsQuery = db.query.events.findMany({
		where: finalCondition,
		orderBy: context.orderByClause,
		limit: context.limit,
		offset: context.offset,
		with: eventWith,
		extras: {
			distanceKm: distanceKmSql(geocodedCoords),
		},
	});

	const totalEventsQuery = db.select({ count: count() }).from(s.events).where(finalCondition);

	const startTime = performance.now();
	const [events, totalResult] = await Promise.all([eventsQuery, totalEventsQuery]);
	const endTime = performance.now();
	console.log(`Query execution time: ${endTime - startTime}ms`);

	const totalEvents = totalResult[0].count;
	const totalPages = Math.ceil(totalEvents / context.limit);

	const usedLat = geocodedCoords ? geocodedCoords.lat : context.lat;
	const usedLng = geocodedCoords ? geocodedCoords.lng : context.lng;
	const resolvedPlzCity = resolveCityName ? await resolveCityNameForContext(context) : context.plzCity;

	return {
		events,
		pagination: {
			startDate: context.params.startDate ? context.startCalDate.toString() : undefined,
			endDate: context.params.endDate ? context.endCalDate.toString() : undefined,
			lat: usedLat,
			lng: usedLng,
			totalEvents,
			totalPages,
			plzCity: resolvedPlzCity,
			distance,
			page: context.page,
			limit: context.limit,
			searchTerm: context.searchTerm,
			sortBy: context.sortBy,
			sortOrder: context.sortOrder,
			categorySlugs: context.categorySlugs.length ? context.categorySlugs : undefined,
			attendanceMode: context.attendanceMode,
			source: context.source,
			relevanceAt: context.relevanceAtIso,
		} satisfies LoadEventsParams & { totalEvents: number; totalPages: number },
	};
}

/**
 * Single-query probe for the smallest larger allowed radius that yields at least
 * {@link WIDER_RADIUS_EVENT_THRESHOLD} events, or the first larger radius with any events.
 */
async function findFallbackDistance(args: { context: Awaited<ReturnType<typeof buildEventQueryContext>>; selectedDistance: string }) {
	const { context, selectedDistance } = args;
	const { geocodedCoords } = context;
	if (!geocodedCoords) return null;

	const largerSteps = largerDistanceValues(selectedDistance);
	if (!largerSteps.length) return null;

	const maxDistanceMeters = Number(largerSteps[largerSteps.length - 1]) * 1000;
	const distanceMetersExpr = sql<number>`earth_distance(ll_to_earth(${s.events.latitude}, ${s.events.longitude}), ll_to_earth(${geocodedCoords.lat}, ${geocodedCoords.lng}))`;

	const nearestRows = await db
		.select({ distanceMeters: distanceMetersExpr })
		.from(s.events)
		.where(
			and(
				...context.baseConditions.filter(Boolean),
				isNotNull(s.events.latitude),
				isNotNull(s.events.longitude),
				sql`${distanceMetersExpr} <= ${maxDistanceMeters}`,
			),
		)
		.orderBy(sql`${distanceMetersExpr} ASC`)
		.limit(WIDER_RADIUS_EVENT_THRESHOLD);

	if (!nearestRows.length) return null;

	const targetRow = nearestRows.length >= WIDER_RADIUS_EVENT_THRESHOLD ? nearestRows[WIDER_RADIUS_EVENT_THRESHOLD - 1]! : nearestRows[0]!;
	const targetMeters = Number(targetRow.distanceMeters);

	return largerSteps.find((step) => Number(step) * 1000 >= targetMeters) ?? null;
}

/**
 * Up to {@link EDITORS_PICK_LIMIT} editor's picks matching the active search (and radius, when a location is set), in organic sort order.
 * Page 1 only: the client keeps them across load-more and hides them from the organic list.
 */
async function fetchEditorsPicks(args: {
	context: Awaited<ReturnType<typeof buildEventQueryContext>>;
	distance: string | null | undefined;
}) {
	const { context, distance } = args;
	const { geocodedCoords } = context;
	if (context.page !== 1) return [];

	const radiusCondition = geocodedCoords && distance ? withinRadius(geocodedCoords, distance) : undefined;
	const candidates = await db.query.events.findMany({
		where: and(...context.scopeConditions.filter(Boolean), eq(s.events.editorsPick, true), radiusCondition),
		orderBy: context.orderByClause,
		with: eventWith,
		extras: {
			distanceKm: distanceKmSql(geocodedCoords),
			organicMatch: sql<boolean>`(${context.matchCondition ?? sql`true`})`.as(`organic_match`),
		},
	});

	const now = new Date(context.relevanceAtIso);
	return candidates
		.filter((event) =>
			isEditorsPickPinned({
				pick: editorsPickFromColumns(event)!,
				now,
				organicMatch: event.organicMatch,
				searchTerm: context.searchTerm,
				categorySlugs: context.categorySlugs,
			}),
		)
		.slice(0, EDITORS_PICK_LIMIT)
		.map((event) => ({ ...event, organicMatch: undefined }));
}

function withinRadius(coords: { lat: number; lng: number }, distance: string) {
	return sql`earth_distance(ll_to_earth(${s.events.latitude}, ${s.events.longitude}), ll_to_earth(${coords.lat}, ${coords.lng})) <= ${parseFloat(distance) * 1000} AND ${s.events.latitude} IS NOT NULL AND ${s.events.longitude} IS NOT NULL`;
}

function distanceKmSql(coords: { lat: number; lng: number } | null) {
	if (!coords) return sql<null>`NULL`.as(`distance_km`);
	return sql<number | null>`
            CASE
                WHEN ${s.events.longitude} IS NOT NULL AND ${s.events.latitude} IS NOT NULL THEN
                    GREATEST(1, ROUND(earth_distance(ll_to_earth(${s.events.latitude}, ${s.events.longitude}), ll_to_earth(${coords.lat}, ${coords.lng})) / 1000))
                ELSE NULL
            END
        `.as(`distance_km`);
}

function wholeWordPostgresPattern(word: string) {
	const escaped = escapeRegex(word);
	return `\\m${escaped}|${escaped}\\M`;
}

function uniqueCategorySlugs(categorySlugs?: string[] | null) {
	if (!categorySlugs?.length) return [];
	const seen = new Set<string>();
	const slugs: string[] = [];
	for (const slug of categorySlugs) {
		if (!eventCategorySlugs.has(slug) || seen.has(slug)) continue;
		seen.add(slug);
		slugs.push(slug);
	}
	return slugs;
}

function parseRelevanceAt(value?: string | null) {
	const parsed = value ? new Date(value) : new Date();
	if (!Number.isNaN(parsed.getTime())) return parsed;
	return new Date();
}

type TempFetchEventsResult = Awaited<ReturnType<typeof fetchEvents>>;
type FetchEventsResult = Modify<
	TempFetchEventsResult,
	{
		events: Modify<TempFetchEventsResult["events"][number], { distanceKm?: number | null | undefined }>[];
	}
>;
type FetchEvent = FetchEventsResult["events"][number];

// const ASI_ROOMS = ['asi_de_at_ch', 'asi_regio_at_by', 'asi_regio_nord', 'asi_regio_ost', 'asi_regio_sw', 'asi_regio_west'];
export function prepareEventsForUi(events: FetchEvent[]) {
	return events.map((event) => {
		// hide that we took event from AIN channels. Stop when we have official cooperation with AIN.
		if (event.host?.includes("Authentic Intimacy Network") || !isProperDisplayName(event.host)) {
			event.host = null;
		}
		return {
			...event,
			hostSecret: undefined, // never leak this to the ui
			// Admin UI loads provenance via getEventSourceOrigins — never ship it in list/detail payloads.
			sourceOrigins: undefined,
			// Admin UI loads targeting config via getEditorsPick — only ship display fields.
			editorsPickRadius: undefined,
			editorsPickCategorySlugs: undefined,
			editorsPickKeywords: undefined,
			author: event.author
				? {
						...event.author,
						bio: getPublicProfileBioExcerpt({ bio: event.author?.bio }),
					}
				: undefined,
		};
	});
}

export function prepareEventsResultForUi<T extends FetchEventsResult & { pinnedEvents?: FetchEvent[] }>(
	result: T,
): Modify<T, { events: UiEvent[]; pinnedEvents: UiEvent[] }> {
	return {
		...result,
		events: prepareEventsForUi(result.events),
		pinnedEvents: prepareEventsForUi(result.pinnedEvents ?? []),
	};
}

export async function upsertEvents(events: InsertEvent[]) {
	return await upsertEventsShared(db, events);
}

export const loadEventsParamsSchema = v.partial(
	v.object({
		startDate: v.nullable(v.string()), // 2022-01-01
		endDate: v.nullable(v.string()), // 2022-01-01
		page: v.nullable(v.number()),
		limit: v.nullable(v.number()),
		offset: v.nullable(v.number()),
		plzCity: v.nullable(v.string()),
		distance: v.nullable(v.string()),
		lat: v.nullable(v.number()),
		lng: v.nullable(v.number()),
		searchTerm: v.nullable(v.string()),
		sortBy: v.nullable(v.string()),
		sortOrder: v.nullable(v.string()),
		categorySlugs: v.nullable(v.array(v.string())),
		onlyOnlineEvents: v.nullable(v.boolean()), // TODO: remove after some time
		attendanceMode: v.nullable(v.picklist(attendanceModeEnum)),
		source: v.nullable(v.string()),
		relevanceAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
		// these are not used as params but are returned in the pagination object
		extendedFromDistance: v.nullable(v.string()),
		totalEvents: v.nullable(v.number()),
		totalPages: v.nullable(v.number()),
	}),
);

export type LoadEventsParams = v.InferInput<typeof loadEventsParamsSchema>;

export type UiEvent = ReturnType<typeof prepareEventsForUi>[number];
