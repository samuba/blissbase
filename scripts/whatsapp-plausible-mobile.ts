/**
 * Heuristic: plain phone values that are plausible WhatsApp mobiles (not landlines).
 * Used only when folding phone-classified contacts into the Bali WhatsApp CSV.
 */

/** Strip to digits; convert Indonesian local `08…` → `628…`. */
export function canonicalPhoneDigits(value: string) {
	let digits = value.replace(/\D/g, ``);
	if (digits.startsWith(`00`)) digits = digits.slice(2);
	if (digits.startsWith(`08`)) digits = `62${digits.slice(1)}`;
	return digits;
}

/** True when two phone strings are the same number under digit / suffix matching. */
export function phonesMatch(a: string, b: string) {
	const left = canonicalPhoneDigits(a);
	const right = canonicalPhoneDigits(b);
	if (!left || !right) return false;
	if (left === right) return true;
	const shorter = left.length <= right.length ? left : right;
	const longer = left.length <= right.length ? right : left;
	return shorter.length >= 8 && longer.endsWith(shorter);
}

/**
 * Prefer mobile / WhatsApp-plausible numbers; exclude landline-looking ranges.
 *
 * @example
 * isWhatsappPlausibleMobile(`+6281234567890`) // true (ID mobile)
 * isWhatsappPlausibleMobile(`+62361377555`) // false (Bali landline area)
 */
export function isWhatsappPlausibleMobile(value: string) {
	const digits = canonicalPhoneDigits(value);
	if (digits.length < 10 || digits.length > 15) return false;

	// Indonesia: mobiles are 62 8… (local 08…). Landlines use other area codes (e.g. 361 Bali).
	if (digits.startsWith(`62`)) return digits.startsWith(`628`) && digits.length >= 11 && digits.length <= 14;

	// ID mobile missing country code (8xxxxxxxxx).
	if (/^8\d{8,12}$/.test(digits)) return true;

	// Germany mobiles: 15x / 16x / 17x.
	if (digits.startsWith(`49`)) return /^49(15|16|17)\d{7,10}$/.test(digits);

	// Australia mobiles: 61 4….
	if (digits.startsWith(`61`)) return /^614\d{8}$/.test(digits);

	// UK mobiles: 44 7….
	if (digits.startsWith(`44`)) return /^447\d{9,10}$/.test(digits);

	// France mobiles: 33 6/7….
	if (digits.startsWith(`33`)) return /^33[67]\d{8}$/.test(digits);

	// Netherlands mobiles: 31 6….
	if (digits.startsWith(`31`)) return /^316\d{8}$/.test(digits);

	// Switzerland mobiles: 41 7….
	if (digits.startsWith(`41`)) return /^417\d{8,9}$/.test(digits);

	// Romania mobiles: 40 7….
	if (digits.startsWith(`40`)) return /^407\d{8}$/.test(digits);

	// Turkey mobiles: 90 5….
	if (digits.startsWith(`90`)) return /^905\d{9}$/.test(digits);

	// UAE mobiles: 971 5….
	if (digits.startsWith(`971`)) return /^9715\d{8}$/.test(digits);

	// Hong Kong mobiles: 852 + 5/6/7/8/9….
	if (digits.startsWith(`852`)) return /^852[5-9]\d{7}$/.test(digits);

	// China mobiles: 86 13–19….
	if (digits.startsWith(`86`)) return /^86(13|14|15|16|17|18|19)\d{9}$/.test(digits);

	// Morocco mobiles: 212 6/7….
	if (digits.startsWith(`212`)) return /^212[67]\d{8}$/.test(digits);

	// Costa Rica mobiles: 506 6/7/8… (8 subscriber digits).
	if (digits.startsWith(`506`)) return /^506[678]\d{7}$/.test(digits);

	// Mexico mobiles often 52 1 + 10 digits; reject other 52… as likely landline / noisy.
	if (digits.startsWith(`52`)) return /^521\d{10}$/.test(digits);

	// Armenia mobiles: 374 9x / 374 4x.
	if (digits.startsWith(`374`)) return /^374[49]\d{7}$/.test(digits);

	// Russia/Kazakh mobiles: 7 9….
	if (/^7\d{10}$/.test(digits)) return digits.startsWith(`79`);

	return false;
}

/** Phone values to fold into WhatsApp export: mobile-plausible and not already a WA number. */
export function mobilePhonesForWhatsappExport(args: { whatsapp: string[]; phone: string[] }) {
	const kept: string[] = [];
	const droppedLandline: string[] = [];
	const droppedDuplicate: string[] = [];

	for (const phone of args.phone) {
		const trimmed = phone.trim();
		if (!trimmed) continue;
		if (args.whatsapp.some((wa) => phonesMatch(wa, trimmed))) {
			droppedDuplicate.push(trimmed);
			continue;
		}
		if (kept.some((existing) => phonesMatch(existing, trimmed))) continue;
		if (!isWhatsappPlausibleMobile(trimmed)) {
			droppedLandline.push(trimmed);
			continue;
		}
		kept.push(trimmed);
	}

	return { kept, droppedLandline, droppedDuplicate };
}
