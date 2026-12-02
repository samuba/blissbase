import { publicProfileFormSchema } from "#lib/rpc/profile.common.ts";
import { describe, expect, it } from "vitest";
import * as v from "valibot";

describe(`publicProfileFormSchema`, () => {
	it(`accepts social links as { type, value } rows`, () => {
		const result = v.safeParse(publicProfileFormSchema, {
			displayName: `Test User`,
			slug: `test-user`,
			bio: ``,
			socialLinks: [
				{ type: `website`, value: `blissbase.app` },
				{ type: `telegram`, value: `@blissbase` },
			],
			profileImageUrl: ``,
			bannerImageUrl: ``,
		});

		expect(result.success).toBe(true);
	});

	it(`accepts an empty social links array`, () => {
		const result = v.safeParse(publicProfileFormSchema, {
			displayName: `Test User`,
			socialLinks: [],
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.output.socialLinks).toEqual([]);
	});

	it(`removes social links with empty values`, () => {
		const result = v.safeParse(publicProfileFormSchema, {
			displayName: `Test User`,
			socialLinks: [
				{ type: `instagram`, value: `` },
				{ type: `website`, value: `  ` },
				{ type: `telegram`, value: `@blissbase` },
			],
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.output.socialLinks).toEqual([{ type: `telegram`, value: `blissbase` }]);
	});

	it(`rejects an invalid website social link`, () => {
		const result = v.safeParse(publicProfileFormSchema, {
			displayName: `Test User`,
			socialLinks: [{ type: `website`, value: `not-a-domain` }],
		});

		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues.some((issue) => issue.message === `Website is not a valid URL`)).toBe(true);
	});

	it(`rejects an invalid telegram social link`, () => {
		const result = v.safeParse(publicProfileFormSchema, {
			displayName: `Test User`,
			socialLinks: [{ type: `telegram`, value: `ab` }],
		});

		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues.some((issue) => issue.message.startsWith(`Telegram username is invalid`))).toBe(true);
	});

	it(`normalizes @handles and pasted profile URLs to the bare username`, () => {
		const result = v.safeParse(publicProfileFormSchema, {
			displayName: `Test User`,
			socialLinks: [
				{ type: `instagram`, value: `@yoga.anna` },
				{ type: `instagram`, value: `https://www.instagram.com/yoga_anna/?igsh=abc123` },
				{ type: `tiktok`, value: `tiktok.com/@yoga.anna` },
				{ type: `facebook`, value: `https://m.facebook.com/yoga.anna/` },
				{ type: `youtube`, value: `https://youtube.com/@yogaanna/videos` },
				{ type: `telegram`, value: `https://t.me/yogaanna` },
				{ type: `instagram`, value: `https://www.instagram.com/yoga.anna/reels/` },
				{ type: `instagram`, value: `https://www.instagram.com/@yoga.anna` },
				{ type: `telegram`, value: `https://t.me/yogaanna/42` },
				{ type: `youtube`, value: `https://www.youtube.com/@watch` },
			],
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.output.socialLinks.map((link) => link.value)).toEqual([
			`yoga.anna`,
			`yoga_anna`,
			`yoga.anna`,
			`yoga.anna`,
			`yogaanna`,
			`yogaanna`,
			`yoga.anna`,
			`yoga.anna`,
			`yogaanna`,
			`watch`,
		]);
	});

	it(`accepts a typed username that is also a site route`, () => {
		const result = v.safeParse(publicProfileFormSchema, {
			displayName: `Test User`,
			socialLinks: [{ type: `youtube`, value: `watch` }],
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.output.socialLinks).toEqual([{ type: `youtube`, value: `watch` }]);
	});

	it(`accepts valid instagram usernames up to 30 chars with _ and .`, () => {
		const result = v.safeParse(publicProfileFormSchema, {
			displayName: `Test User`,
			socialLinks: [
				{ type: `instagram`, value: `a`.repeat(30) },
				{ type: `instagram`, value: `yoga_.anna__` },
			],
		});

		expect(result.success).toBe(true);
	});

	it.each([`a`.repeat(31), `yoga..anna`, `.yoga`, `yoga.`, `https://tiktok.com/@yoga.anna`])(
		`rejects the invalid instagram username %s with a format hint`,
		(value) => {
			const result = v.safeParse(publicProfileFormSchema, {
				displayName: `Test User`,
				socialLinks: [{ type: `instagram`, value }],
			});

			expect(result.success).toBe(false);
			if (result.success) return;
			expect(result.issues.map((issue) => issue.message)).toContain(
				`Instagram username is invalid. Enter only the name after instagram.com/, e.g. yogaanna`,
			);
		},
	);

	it.each([
		[`instagram`, `https://www.instagram.com/p/Cabc123/`, `Instagram username is invalid`],
		[`instagram`, `https://www.instagram.com/reel/Cabc123/`, `Instagram username is invalid`],
		[`instagram`, `https://www.instagram.com/stories/yoga.anna/`, `Instagram username is invalid`],
		[`instagram`, `foo/bar`, `Instagram username is invalid`],
		[`youtube`, `https://www.youtube.com/watch?v=dQw4w9WgXcQ`, `YouTube username is invalid`],
		[`youtube`, `https://www.youtube.com/shorts/abc123`, `YouTube username is invalid`],
		[`youtube`, `https://www.youtube.com/playlist?list=PL123`, `YouTube username is invalid`],
		[`youtube`, `https://www.youtube.com/channel/UCxxxxxxxx`, `YouTube username is invalid`],
		[`youtube`, `https://www.youtube.com/user/SomeName`, `YouTube username is invalid`],
		[`youtube`, `https://www.youtube.com/c/SomeName`, `YouTube username is invalid`],
		[`youtube`, `youtu.be/dQw4w9WgXcQ`, `YouTube username is invalid`],
		[`facebook`, `https://www.facebook.com/share/v/abc123/`, `Facebook username is invalid`],
		[`facebook`, `https://www.facebook.com/people/Anna-Yoga/pfbid02abc/`, `Facebook username is invalid`],
		[`facebook`, `https://www.facebook.com/permalink.php?story_fbid=1&id=2`, `Facebook username is invalid`],
		[`facebook`, `https://www.facebook.com/groups/mygroup/`, `Facebook username is invalid`],
		[`facebook`, `https://www.facebook.com/profile.php?id=123`, `Facebook username is invalid`],
		[`facebook`, `https://www.facebook.com/Profile.php?id=1`, `Facebook username is invalid`],
		[`facebook`, `https://web.facebook.com/yoga.anna`, `Facebook username is invalid`],
		[`facebook`, `fb.com/yoga.anna`, `Facebook username is invalid`],
		[`facebook`, `Profile.php`, `Facebook username is invalid`],
		[`tiktok`, `https://www.tiktok.com/t/ZTxxxx/`, `TikTok username is invalid`],
		[`tiktok`, `https://vm.tiktok.com/ZMxxxxxx/`, `TikTok username is invalid`],
		[`telegram`, `https://t.me/share/url?url=https://example.com`, `Telegram username is invalid`],
		[`telegram`, `https://t.me/joinchat/AAAA`, `Telegram username is invalid`],
		[`telegram`, `https://telegram.me/yogaanna`, `Telegram username is invalid`],
	] as const)(`rejects a non-profile %s link %s`, (type, value, message) => {
		const result = v.safeParse(publicProfileFormSchema, {
			displayName: `Test User`,
			socialLinks: [{ type, value }],
		});

		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues.some((issue) => issue.message.startsWith(message))).toBe(true);
	});
});
