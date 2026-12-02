import { PROFILE_SOCIAL_TYPES, type ProfileSocialType } from "#lib/socialLinks.ts";
import { hasValidCoordinates, isValidLatitude, isValidLongitude } from "#lib/locationFilter.ts";
import * as v from "valibot";

/** Converts empty form strings into `undefined` */
function emptyStringIsUndefined(schema: v.GenericSchema<string, string>) {
	return v.union([
		v.pipe(
			v.literal(``),
			v.transform(() => undefined),
		),
		schema,
	]);
}

export const profileLocationFields = {
	locationLabel: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(200, /* @wc-include */ `Location is too long`)), ``),
	latitude: v.optional(
		v.pipe(
			v.string(),
			v.trim(),
			v.transform((value) => (value === `` ? null : Number(value))),
			v.check((value) => value === null || isValidLatitude(value), /* @wc-include */ `Latitude is invalid`),
		),
		``,
	),
	longitude: v.optional(
		v.pipe(
			v.string(),
			v.trim(),
			v.transform((value) => (value === `` ? null : Number(value))),
			v.check((value) => value === null || isValidLongitude(value), /* @wc-include */ `Longitude is invalid`),
		),
		``,
	),
} satisfies v.ObjectEntries;

export function isValidProfileLocation(data: { locationLabel?: string; latitude?: number | null; longitude?: number | null }) {
	const hasLabel = Boolean(data.locationLabel?.trim());
	const hasCoords = hasValidCoordinates({ lat: data.latitude, lng: data.longitude });
	if (!hasLabel && !hasCoords) return true;
	return hasLabel && hasCoords;
}

export const profileLocationCheckMessage = `Please select a location from the suggestions or use your current location.`;

export const profileLocationFormSchema = v.pipe(
	v.object(profileLocationFields),
	v.check((data) => isValidProfileLocation(data), profileLocationCheckMessage),
);

export const publicProfileFields = {
	displayName: v.pipe(v.string(), v.trim(), v.nonEmpty(`Name is required`), v.maxLength(120, `Name is too long`)),
	slug: v.optional(
		emptyStringIsUndefined(
			v.pipe(
				v.string(),
				v.trim(),
				v.maxLength(80, `Profile URL is too long`),
				v.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, `Profile URL may only contain lowercase letters, numbers, and hyphens`),
			),
		),
	),
	bio: v.optional(v.pipe(v.string(), v.maxLength(100_000, `Bio is too long`)), ``),
	profileImageUrl: v.optional(emptyStringIsUndefined(v.pipe(v.string(), v.trim(), v.url(`Profile image URL is invalid`))), ``),
	bannerImageUrl: v.optional(emptyStringIsUndefined(v.pipe(v.string(), v.trim(), v.url(`Banner image URL is invalid`))), ``),
	socialLinks: v.pipe(
		v.optional(
			v.array(
				v.object({
					type: v.picklist(PROFILE_SOCIAL_TYPES, `Link type is invalid`),
					value: v.pipe(v.string(), v.trim(), v.maxLength(1000, `Link is too long`)),
				}),
			),
			[],
		),
		v.filterItems((link) => Boolean(link.value?.trim())),
		v.mapItems((link) => {
			const host = USERNAME_HOSTS[link.type];
			if (host) link.value = normalizeUsername(link.value, host);
			return link;
		}),
		v.checkItems((link) => {
			if (link.type === `email`) return !!link.value.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);
			return true;
		}, `Email address is invalid`),
		v.checkItems((link) => {
			if (link.type === `phone`) return !!link.value.match(/^\+?[0-9]+$/);
			return true;
		}, `Phone number is invalid`),
		v.checkItems((link) => {
			if (link.type === `whatsapp`) return !!link.value.match(/^\+?[0-9]+$/);
			return true;
		}, `WhatsApp number is invalid`),
		v.checkItems((link) => {
			if (link.type === `telegram`) {
				const value = link.value;
				if (value.length < 3 || value.length > 32) {
					return false;
				}
				// Only Latin letters, numbers and underscores, 5-32 chars
				// Cannot start with number or end with underscore or have consecutive underscores
				if (
					!/^[a-zA-Z_][a-zA-Z0-9_]{4,31}$/.test(value) || // correct length/charset, first char not a number
					/_$/.test(value) || // cannot end with underscore
					/__/.test(value) // cannot contain consecutive underscores
				) {
					return false;
				}
				return true;
			}
			return true;
		}, `Telegram username is invalid. Enter only the name after t.me/, e.g. yogaanna`),
		v.checkItems((link) => {
			if (link.type === `youtube`) {
				const value = link.value.trim();
				// 3-30 chars, alphanum, _ - . ·, not starting or ending with special chars
				if (
					value.length < 3 ||
					value.length > 30 ||
					!/^[A-Za-z0-9._\-·]+$/.test(value) ||
					/^[._\-·]/.test(value) || // starts with special
					/[._\-·]$/.test(value) // ends with special
				) {
					return false;
				}
				return true;
			}
			return true;
		}, `YouTube username is invalid. Enter only the name after youtube.com/@, e.g. yogaanna`),
		v.checkItems((link) => {
			if (link.type === `instagram`) {
				// Letters, numbers, . and _
				// Max 30 chars, no spaces, symbols, @, no consecutive dots, can't start or end with .
				const value = link.value.trim();
				if (
					value.length === 0 ||
					value.length > 30 ||
					!/^[A-Za-z0-9._]+$/.test(value) ||
					/\.\./.test(value) || // consecutive dots
					value[0] === "." || // can't start with .
					value.endsWith(`.`) // can't end with .
				) {
					return false;
				}
				return true;
			}
			return true;
		}, `Instagram username is invalid. Enter only the name after instagram.com/, e.g. yogaanna`),
		v.checkItems((link) => {
			if (link.type === `facebook`) {
				const value = link.value.trim();
				// Facebook usernames: at least 5 chars, alphanum and periods only. `profile.php` has no username.
				if (value.length < 5 || !/^[A-Za-z0-9.]+$/i.test(value) || value.toLowerCase() === `profile.php`) {
					return false;
				}
				return true;
			}
			return true;
		}, `Facebook username is invalid. Enter only the name after facebook.com/, e.g. yogaanna`),
		v.checkItems((link) => {
			if (link.type === `tiktok`) {
				const value = link.value.trim();
				// TikTok usernames: max 24 chars, letters, numbers, _ and .
				if (value.length === 0 || value.length > 24 || !/^[A-Za-z0-9._]+$/.test(value)) {
					return false;
				}
				return true;
			}
			return true;
		}, `TikTok username is invalid. Enter only the name after tiktok.com/@, e.g. yogaanna`),
		v.checkItems((link) => {
			if (link.type === `website`) {
				if (!link.value.startsWith("https://")) {
					link.value = "https://" + link.value;
				}
				try {
					const url = new URL(link.value);
					// Check if the hostname contains at least one dot for a TLD
					return !!url.hostname && url.hostname.includes(`.`);
				} catch {
					return false;
				}
			}
			return true;
		}, `Website is not a valid URL`),
	),
} satisfies v.ObjectEntries;

export const publicProfileFormSchema = v.object(publicProfileFields);

const AT_PATH_HOSTS = new Set([`youtube.com`, `tiktok.com`]);

// First path segment of a profile URL that is a site route, not a username.
const RESERVED_PROFILE_PATHS = new Set([
	`p`,
	`reel`,
	`reels`,
	`stories`,
	`share`,
	`people`,
	`groups`,
	`pages`,
	`watch`,
	`shorts`,
	`playlist`,
	`channel`,
	`user`,
	`permalink.php`,
	`profile.php`,
	`joinchat`,
	`t`,
]);

/**
 * Turns `@handle` input and pasted profile URLs into the bare username.
 * Post, reel, watch, and share links stay unchanged so the username check rejects them.
 *
 * @example
 * normalizeUsername(`https://www.instagram.com/yoga.anna/?hl=de`, `instagram.com`); // `yoga.anna`
 * normalizeUsername(`https://youtube.com/@yogaanna/videos`, `youtube.com`); // `yogaanna`
 * normalizeUsername(`https://www.instagram.com/reel/Cabc123/`, `instagram.com`); // `https://www.instagram.com/reel/Cabc123/`
 */
function normalizeUsername(value: string, host: string) {
	const urlPrefix = new RegExp(`^(https?://)?(www\\.|m\\.)?${host.replaceAll(`.`, `\\.`)}/`, `i`);
	if (!urlPrefix.test(value)) return value.replace(/^@/, ``);

	const path = value
		.replace(urlPrefix, ``)
		.replace(/[?#].*$/, ``)
		.replace(/\/+$/, ``);
	const segments = path.split(`/`).filter((segment) => segment.length > 0);
	const first = segments[0];
	if (!first) return value;

	// YouTube and TikTok profile URLs are /@handle. /watch and /t/ are not.
	if (AT_PATH_HOSTS.has(host)) {
		if (!first.startsWith(`@`)) return value;
		const handle = first.slice(1);
		if (!handle) return value;
		return handle;
	}

	const handle = first.replace(/^@/, ``);
	if (!handle || RESERVED_PROFILE_PATHS.has(handle.toLowerCase())) return value;
	return handle;
}

const USERNAME_HOSTS: Partial<Record<ProfileSocialType, string>> = {
	instagram: `instagram.com`,
	tiktok: `tiktok.com`,
	facebook: `facebook.com`,
	youtube: `youtube.com`,
	telegram: `t.me`,
};

export const publicProfilePatchSchema = v.pipe(
	v.partial(
		v.object({
			displayName: publicProfileFields.displayName,
			bio: publicProfileFields.bio,
			profileImageUrl: publicProfileFields.profileImageUrl,
			bannerImageUrl: publicProfileFields.bannerImageUrl,
			socialLinks: publicProfileFields.socialLinks,
			...profileLocationFields,
		}),
	),
	v.check((data) => isValidProfileLocation(data), profileLocationCheckMessage),
);

/**
 * Converts stored social links into button-ready href entries.
 *
 * @example
 * getPublicProfileSocialEntries([{ type: `website`, value: `https://blissbase.app` }]);
 */
export function getPublicProfileSocialEntries(socialLinks: PublicProfileSocialLinks | null | undefined) {
	return (socialLinks ?? []).flatMap((link) => {
		const value = link.value?.trim();
		if (!value) return [];
		return [{ type: link.type, url: value }] as const;
	});
}

export type PublicProfileSocialLink = { type: ProfileSocialType; value: string };
export type PublicProfileSocialLinks = PublicProfileSocialLink[];
