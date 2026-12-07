import { describe, expect, it } from "vitest";
import * as v from "valibot";
import {
	editorsPickBadge,
	editorsPickFromColumns,
	editorsPickProblem,
	editorsPickSchema,
	editorsPickToColumns,
	isEditorsPickActive,
	isEditorsPickPinned,
	type EditorsPick,
} from "./editorsPick";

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

	it(`treats category selection and category text search the same`, () => {
		expect(pinned({ pick: { categorySlugs: [`tantra`] }, searchTerm: `Tantra` })).toBe(true);
		expect(pinned({ pick: { categorySlugs: [`tantra`] }, searchTerm: `Tantramassage` })).toBe(true);
		expect(pinned({ pick: { categorySlugs: [`dance`] }, searchTerm: `Tanz` })).toBe(true);
		expect(pinned({ pick: { categorySlugs: [`dance`] }, searchTerm: `Ecstatic Dance` })).toBe(true);
		expect(pinned({ pick: { categorySlugs: [`energy-work`] }, searchTerm: `Energiearbeit` })).toBe(true);
		expect(pinned({ pick: { categorySlugs: [`energy-work`] }, searchTerm: `Energy Work` })).toBe(true);
		expect(pinned({ pick: { categorySlugs: [`tantra`] }, searchTerm: `Yoga` })).toBe(false);

		expect(pinned({ pick: { keywords: [`Tantra`] }, categorySlugs: [`tantra`] })).toBe(true);
		expect(pinned({ pick: { keywords: [`Tanz`] }, categorySlugs: [`dance`] })).toBe(true);
		expect(pinned({ pick: { keywords: [`ecstatic`] }, categorySlugs: [`dance`] })).toBe(false);
	});

	it(`pins when a search word starts or ends a keyword`, () => {
		expect(pinned({ pick: { keywords: [`Ecstatic Dance`] }, searchTerm: `ecstatic` })).toBe(true);
		expect(pinned({ pick: { keywords: [`tantra`] }, searchTerm: `tantra massage` })).toBe(true);
		expect(pinned({ pick: { keywords: [`tantra`] }, searchTerm: `tan` })).toBe(true);
		expect(pinned({ pick: { keywords: [`tantra`] }, searchTerm: `yoga` })).toBe(false);
	});

	it(`pins when a keyword starts or ends a compound, hyphenated or quoted search`, () => {
		const pick = { keywords: [`tantra`] };
		expect(pinned({ pick, searchTerm: `Tantramassage` })).toBe(true);
		expect(pinned({ pick, searchTerm: `tantra-abend` })).toBe(true);
		expect(pinned({ pick, searchTerm: `"tantra massage"` })).toBe(true);
		expect(pinned({ pick: { keywords: [`atem`] }, searchTerm: `Wochenendatem` })).toBe(true);
		expect(pinned({ pick: { keywords: [`atem`] }, searchTerm: `Feiertagsatemkurs` })).toBe(false);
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

describe(`editorsPickSchema`, () => {
	it(`rejects a pick without any pin rule`, () => {
		expect(editorsPickProblem(noTargeting)).toBe(`no-rules`);
		expect(v.safeParse(editorsPickSchema, noTargeting).success).toBe(false);
		expect(v.safeParse(editorsPickSchema, { ...noTargeting, keywords: [`tantra`] }).success).toBe(true);
	});

	it(`rejects an end before the start`, () => {
		const pick = { ...noTargeting, radius: true, startsAt: `2026-12-10T00:00:00Z`, endsAt: `2026-12-05T00:00:00Z` };
		expect(editorsPickProblem(pick)).toBe(`ends-before-start`);
		expect(v.safeParse(editorsPickSchema, pick).success).toBe(false);
		expect(v.safeParse(editorsPickSchema, { ...pick, endsAt: `2026-12-10T00:00:00Z` }).success).toBe(true);
	});
});

describe(`editorsPickBadge`, () => {
	it(`falls back to the default per locale`, () => {
		expect(editorsPickBadge({ locale: `de` })).toBe(`Redaktionstipp`);
		expect(editorsPickBadge({ badgeEn: `  `, locale: `en` })).toBe(`Editor’s pick`);
	});

	it(`uses the custom text for the locale`, () => {
		expect(editorsPickBadge({ badgeDe: `Unser Tipp`, badgeEn: `Our tip`, locale: `de` })).toBe(`Unser Tipp`);
		expect(editorsPickBadge({ badgeDe: `Unser Tipp`, badgeEn: `Our tip`, locale: `en` })).toBe(`Our tip`);
	});
});

describe(`editorsPick columns mapping`, () => {
	it(`round-trips a pick and clears all columns when disabled`, () => {
		const pick = {
			startsAt: `2026-12-01T10:00:00.000Z`,
			endsAt: `2026-12-10T18:00:00.000Z`,
			radius: true,
			categorySlugs: [`dance`],
			keywords: [`tantra`],
			badgeDe: `Unser Tipp`,
			badgeEn: `Our tip`,
		} satisfies EditorsPick;

		expect(editorsPickFromColumns(editorsPickToColumns(pick))).toEqual(pick);
		expect(editorsPickFromColumns(editorsPickToColumns(null))).toBeNull();
	});
});

describe(`isEditorsPickActive`, () => {
	it(`is true for enabled picks within schedule and false when disabled or outside schedule`, () => {
		expect(isEditorsPickActive({ editorsPick: false, editorsPickStartsAt: null, editorsPickEndsAt: null }, now)).toBe(false);
		expect(isEditorsPickActive({ editorsPick: true, editorsPickStartsAt: null, editorsPickEndsAt: null }, now)).toBe(true);
		expect(
			isEditorsPickActive({ editorsPick: true, editorsPickStartsAt: new Date(`2026-12-06T00:00:00Z`), editorsPickEndsAt: null }, now),
		).toBe(false);
		expect(
			isEditorsPickActive({ editorsPick: true, editorsPickStartsAt: null, editorsPickEndsAt: new Date(`2026-12-03T00:00:00Z`) }, now),
		).toBe(false);
		expect(
			isEditorsPickActive(
				{
					editorsPick: true,
					editorsPickStartsAt: new Date(`2026-12-01T00:00:00Z`),
					editorsPickEndsAt: new Date(`2026-12-10T00:00:00Z`),
				},
				now,
			),
		).toBe(true);
	});
});
