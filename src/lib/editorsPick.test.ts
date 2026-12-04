import { describe, expect, it } from "vitest";
import { editorsPickBadge, isEditorsPickPinned, type EditorsPick } from "./editorsPick";

const now = new Date(`2026-12-04T12:00:00Z`);
const noTargeting = {
	startsAt: null,
	endsAt: null,
	radius: false,
	categorySlugs: [],
	keywords: [],
	badgeDe: null,
	badgeEn: null,
} satisfies EditorsPick;

function pinned(args: { pick: Partial<EditorsPick>; organicMatch?: boolean; searchTerm?: string; categorySlugs?: string[] }) {
	return isEditorsPickPinned({
		pick: { ...noTargeting, ...args.pick },
		now,
		organicMatch: args.organicMatch ?? false,
		searchTerm: args.searchTerm,
		categorySlugs: args.categorySlugs ?? [],
	});
}

describe(`isEditorsPickPinned`, () => {
	it(`pins a radius pick that matches organically, including the empty search`, () => {
		expect(pinned({ pick: { radius: true }, organicMatch: true })).toBe(true);
	});

	it(`does not pin a radius pick that misses the active search`, () => {
		expect(pinned({ pick: { radius: true }, organicMatch: false, searchTerm: `yoga` })).toBe(false);
	});

	it(`pins on a selected category without an organic match`, () => {
		expect(pinned({ pick: { categorySlugs: [`dance`] }, categorySlugs: [`yoga`, `dance`] })).toBe(true);
		expect(pinned({ pick: { categorySlugs: [`dance`] }, categorySlugs: [`yoga`] })).toBe(false);
	});

	it(`pins when a search word matches a keyword like the organic search does`, () => {
		expect(pinned({ pick: { keywords: [`Ecstatic Dance`] }, searchTerm: `ecstatic` })).toBe(true);
		expect(pinned({ pick: { keywords: [`tantra`] }, searchTerm: `tantra massage` })).toBe(true);
		expect(pinned({ pick: { keywords: [`tantra`] }, searchTerm: `tan` })).toBe(true);
		expect(pinned({ pick: { keywords: [`tantra`] }, searchTerm: `yoga` })).toBe(false);
		expect(pinned({ pick: { keywords: [`tantra`] }, searchTerm: `"tantra massage"` })).toBe(false);
	});

	it(`does not pin a targeting-only pick without a search or category`, () => {
		expect(pinned({ pick: { keywords: [`tantra`], categorySlugs: [`dance`] }, organicMatch: true })).toBe(false);
	});

	it(`pins through either mode when both are set`, () => {
		const pick = { radius: true, keywords: [`tantra`] };
		expect(pinned({ pick, organicMatch: true })).toBe(true);
		expect(pinned({ pick, organicMatch: false, searchTerm: `tantra` })).toBe(true);
		expect(pinned({ pick, organicMatch: false, searchTerm: `yoga` })).toBe(false);
	});

	it(`only pins inside the schedule`, () => {
		const pick = { radius: true };
		expect(pinned({ pick: { ...pick, startsAt: `2026-12-05T00:00:00Z` }, organicMatch: true })).toBe(false);
		expect(pinned({ pick: { ...pick, endsAt: `2026-12-03T00:00:00Z` }, organicMatch: true })).toBe(false);
		expect(pinned({ pick: { ...pick, startsAt: `2026-12-01T00:00:00Z`, endsAt: `2026-12-10T00:00:00Z` }, organicMatch: true })).toBe(true);
	});
});

describe(`editorsPickBadge`, () => {
	it(`falls back to the default per locale`, () => {
		expect(editorsPickBadge({ pick: null, locale: `de` })).toBe(`Redaktionstipp`);
		expect(editorsPickBadge({ pick: { ...noTargeting, badgeEn: `  ` }, locale: `en` })).toBe(`Editor’s pick`);
	});

	it(`uses the custom text for the locale`, () => {
		const pick = { ...noTargeting, badgeDe: `Unser Tipp`, badgeEn: `Our tip` };
		expect(editorsPickBadge({ pick, locale: `de` })).toBe(`Unser Tipp`);
		expect(editorsPickBadge({ pick, locale: `en` })).toBe(`Our tip`);
	});
});
