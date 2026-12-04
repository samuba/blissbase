import * as v from "valibot";
import { matchesWholeWord, splitSearchWords } from "./common";
import { eventCategorySlugs } from "./eventCategories";

export const EDITORS_PICK_LIMIT = 3;

export const EDITORS_PICK_DEFAULT_BADGE = { de: `Redaktionstipp`, en: `Editor’s pick` };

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

	const words = splitSearchWords(searchTerm);
	return pick.keywords.some((keyword) => words.some((word) => matchesWholeWord(keyword, word) || matchesWholeWord(word, keyword)));
}

export function editorsPickBadge({ pick, locale }: { pick: EditorsPick | null | undefined; locale: `de` | `en` }) {
	const custom = locale === `en` ? pick?.badgeEn : pick?.badgeDe;
	return custom?.trim() || EDITORS_PICK_DEFAULT_BADGE[locale];
}

export type EditorsPick = v.InferOutput<typeof editorsPickFieldsSchema>;
