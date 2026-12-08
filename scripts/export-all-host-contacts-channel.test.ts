import { describe, expect, it } from "vitest";
import { explodeChannelRows, nameWithoutTelegramEcho } from "./export-host-contacts-channel.ts";

describe(`nameWithoutTelegramEcho`, () => {
	it(`strips trailing (@handle) when it matches a telegram handle`, () => {
		expect(
			nameWithoutTelegramEcho({
				name: `✨Bodhana✨ (@Bodhana)`,
				telegramHandles: [`@Bodhana`],
			}),
		).toBe(`✨Bodhana✨`);
		expect(
			nameWithoutTelegramEcho({
				name: `Alexander Giri (@alexander_giri)`,
				telegramHandles: [`@alexander_giri`, `@antra_ecstatic_day`],
			}),
		).toBe(`Alexander Giri`);
	});

	it(`blanks a name that is only the handle`, () => {
		expect(nameWithoutTelegramEcho({ name: `@Bodhana`, telegramHandles: [`@Bodhana`] })).toBe(``);
		expect(nameWithoutTelegramEcho({ name: `Bodhana`, telegramHandles: [`@Bodhana`] })).toBe(``);
	});

	it(`keeps unrelated names`, () => {
		expect(nameWithoutTelegramEcho({ name: `Ambar`, telegramHandles: [`@irinagavriliu`] })).toBe(`Ambar`);
	});
});

describe(`explodeChannelRows`, () => {
	const draft = {
		name: `Alina (@alinagamerova37)`,
		email: [`a@example.com`, `b@example.com`],
		phone: [],
		whatsapp: [`628111`, `628222`],
		telegram: [`@alinagamerova37`, `@alina_gamerova`],
		instagram: [],
		facebook: [],
		website: [],
		youtube: [],
		host_link: ``,
		example_event_name: `Demo`,
		example_event_url: `https://blissbase.app/demo`,
		blissbase_profile_url: ``,
		event_count: 2,
		dedupe_key: `host:alina`,
		updated_at: new Date(`2026-01-01T00:00:00Z`),
	};

	it(`emits one email value per row without other channels`, () => {
		const rows = explodeChannelRows({ drafts: [draft], channel: `email` });
		expect(rows).toHaveLength(2);
		expect(rows.map((row) => row.email).sort()).toEqual([`a@example.com`, `b@example.com`]);
		expect(rows.every((row) => row.telegram === `` && row.whatsapp === ``)).toBe(true);
		expect(rows[0].name).toBe(`Alina (@alinagamerova37)`);
	});

	it(`emits one telegram value per row and cleans name`, () => {
		const rows = explodeChannelRows({ drafts: [draft], channel: `telegram` });
		expect(rows).toHaveLength(2);
		expect(rows.map((row) => row.telegram).sort()).toEqual([`@alina_gamerova`, `@alinagamerova37`]);
		expect(rows.every((row) => row.name === `Alina`)).toBe(true);
		expect(rows.every((row) => row.email === `` && row.whatsapp === ``)).toBe(true);
	});

	it(`emits one whatsapp value per row without email/telegram`, () => {
		const rows = explodeChannelRows({ drafts: [draft], channel: `whatsapp` });
		expect(rows).toHaveLength(2);
		expect(rows.map((row) => row.whatsapp).sort()).toEqual([`628111`, `628222`]);
		expect(rows.every((row) => row.email === `` && row.telegram === ``)).toBe(true);
	});
});
