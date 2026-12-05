import * as v from "valibot";
import { matchesWholeWord, splitSearchWords } from "./common";
import { eventCategories, eventCategorySlugs } from "./eventCategories";

export const EDITORS_PICK_LIMIT = 3;

export const EDITORS_PICK_DEFAULT_BADGE = { de: `Redaktionstipp`, en: `Editor’s pick` };

const categoriesBySlug = new Map(eventCategories.map((category) => [category.slug, category]));

const editorsPickFieldsSchema = v.object({
	startsAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
	endsAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
	radius: v.boolean(),
	categorySlugs: v.array(v.picklist([...eventCategorySlugs])),
	keywords: v.array(v.pipe(v.string(), v.trim(), v.nonEmpty())),
	badgeDe: v.nullable(v.pipe(v.string(), v.trim())),
	badgeEn: v.nullable(v.pipe(v.string(), v.trim())),
});

export const editorsPickSchema = v.pipe(
	editorsPickFieldsSchema,
	v.check((pick) => !editorsPickProblem(pick)),
);

/** Why a pick can never be pinned, or `null` when it is valid. */
export function editorsPickProblem(pick: EditorsPick) {
	if (!pick.radius && !pick.categorySlugs.length && !pick.keywords.length) return `no-rules`;
	if (pick.startsAt && pick.endsAt && new Date(pick.endsAt) < new Date(pick.startsAt)) return `ends-before-start`;
	return null;
}

export function editorsPickFromColumns(row: EditorsPickColumns): EditorsPick | null {
	if (!row.editorsPick) return null;
	return {
		startsAt: row.editorsPickStartsAt ? new Date(row.editorsPickStartsAt).toISOString() : null,
		endsAt: row.editorsPickEndsAt ? new Date(row.editorsPickEndsAt).toISOString() : null,
		radius: row.editorsPickRadius,
		categorySlugs: row.editorsPickCategorySlugs,
		keywords: row.editorsPickKeywords,
		badgeDe: row.editorsPickBadgeDe,
		badgeEn: row.editorsPickBadgeEn,
	};
}

export function editorsPickToColumns(pick: EditorsPick | null) {
	return {
		editorsPick: Boolean(pick),
		editorsPickStartsAt: pick?.startsAt ? new Date(pick.startsAt) : null,
		editorsPickEndsAt: pick?.endsAt ? new Date(pick.endsAt) : null,
		editorsPickRadius: pick?.radius ?? false,
		editorsPickCategorySlugs: pick?.categorySlugs ?? [],
		editorsPickKeywords: pick?.keywords ?? [],
		editorsPickBadgeDe: pick?.badgeDe ?? null,
		editorsPickBadgeEn: pick?.badgeEn ?? null,
	};
}

/** Whether the event has an active editor's pick right now (ignoring radius and search targeting). */
export function isEditorsPickActive(
	event: Pick<EditorsPickColumns, `editorsPick` | `editorsPickStartsAt` | `editorsPickEndsAt`>,
	now: Date,
) {
	if (!event.editorsPick) return false;
	if (event.editorsPickStartsAt && new Date(event.editorsPickStartsAt) > now) return false;
	if (event.editorsPickEndsAt && new Date(event.editorsPickEndsAt) < now) return false;
	return true;
}

/**
 * Decides whether an in-radius pick gets pinned for the current search.
 * Mode A (`radius`) pins when the event matches the search organically, which is always true without a search or category.
 * Mode B pins when a selected category or a search word hits the pick's targeting, even without an organic match.
 * A keyword hits when it starts or ends a search word (`tantra` in `tantramassage`) or the search word starts or ends it (`tan` in `tantra`).
 */
export function isEditorsPickPinned({
	pick,
	now,
	organicMatch,
	searchTerm,
	categorySlugs,
}: {
	pick: EditorsPick;
	now: Date;
	organicMatch: boolean;
	searchTerm?: string | null;
	categorySlugs: string[];
}) {
	if (pick.startsAt && new Date(pick.startsAt) > now) return false;
	if (pick.endsAt && new Date(pick.endsAt) < now) return false;
	if (pick.radius && organicMatch) return true;
	if (categorySlugs.some((slug) => pick.categorySlugs.includes(slug))) return true;

	const targets = [...pick.keywords, ...categoryTerms(pick.categorySlugs)];
	if (!targets.length) return false;

	const queryTerms = [...splitSearchWords(searchTerm), ...categoryTerms(categorySlugs)];
	if (!queryTerms.length) return false;

	return targets.some((target) => queryTerms.some((term) => matchesWholeWord(target, term) || matchesWholeWord(term, target)));
}

function categoryTerms(slugs: string[]) {
	const terms: string[] = [];
	for (const slug of slugs) {
		const category = categoriesBySlug.get(slug);
		if (!category) continue;
		terms.push(category.label, slug);
		if (slug.includes(`-`)) terms.push(slug.replaceAll(`-`, ` `));
	}
	return terms;
}

export function editorsPickBadge({ badgeDe, badgeEn, locale }: { badgeDe?: string | null; badgeEn?: string | null; locale: `de` | `en` }) {
	const custom = locale === `en` ? badgeEn : badgeDe;
	return custom?.trim() || EDITORS_PICK_DEFAULT_BADGE[locale];
}

export type EditorsPick = v.InferOutput<typeof editorsPickFieldsSchema>;

export type EditorsPickColumns = {
	editorsPick: boolean;
	editorsPickStartsAt: Date | string | null;
	editorsPickEndsAt: Date | string | null;
	editorsPickRadius: boolean;
	editorsPickCategorySlugs: string[];
	editorsPickKeywords: string[];
	editorsPickBadgeDe: string | null;
	editorsPickBadgeEn: string | null;
};
