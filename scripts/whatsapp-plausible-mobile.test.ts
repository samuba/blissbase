import { describe, expect, it } from "vitest";
import {
	canonicalPhoneDigits,
	isWhatsappPlausibleMobile,
	mobilePhonesForWhatsappExport,
	phonesMatch,
} from "./whatsapp-plausible-mobile.ts";

describe(`whatsapp-plausible-mobile`, () => {
	it(`canonicalizes Indonesian local 08 to 628`, () => {
		expect(canonicalPhoneDigits(`08170075007`)).toBe(`628170075007`);
		expect(canonicalPhoneDigits(`+62 812-3456-7890`)).toBe(`6281234567890`);
	});

	it(`matches the same number across formatting`, () => {
		expect(phonesMatch(`+628217741992`, `08217741992`)).toBe(true);
		expect(phonesMatch(`6281234567890`, `+62 812 3456 7890`)).toBe(true);
		expect(phonesMatch(`628111`, `628222`)).toBe(false);
	});

	it(`accepts ID and common international mobiles`, () => {
		expect(isWhatsappPlausibleMobile(`+6282230814898`)).toBe(true);
		expect(isWhatsappPlausibleMobile(`08170075007`)).toBe(true);
		expect(isWhatsappPlausibleMobile(`+4917047395030`)).toBe(true);
		expect(isWhatsappPlausibleMobile(`+61402335067`)).toBe(true);
		expect(isWhatsappPlausibleMobile(`+40743128022`)).toBe(true);
		expect(isWhatsappPlausibleMobile(`+905449343561`)).toBe(true);
	});

	it(`rejects landlines and garbage`, () => {
		expect(isWhatsappPlausibleMobile(`+62361775555`)).toBe(false);
		expect(isWhatsappPlausibleMobile(`+522226610238`)).toBe(false);
		expect(isWhatsappPlausibleMobile(`+50672175169579`)).toBe(false);
		expect(isWhatsappPlausibleMobile(`123`)).toBe(false);
	});

	it(`folds mobiles and skips WA duplicates / landlines`, () => {
		const result = mobilePhonesForWhatsappExport({
			whatsapp: [`https://wa.me/628217741992`.replace(/^.*\//, `628217741992`)],
			phone: [`+628217741992`, `+6285339387248`, `+522226610238`, `+50672175169579`],
		});
		expect(result.droppedDuplicate).toEqual([`+628217741992`]);
		expect(result.kept).toEqual([`+6285339387248`]);
		expect(result.droppedLandline.sort()).toEqual([`+50672175169579`, `+522226610238`].sort());
	});
});
