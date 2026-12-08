/**
 * Read-only export of host/organizer contacts from listed events in the last 365 days.
 * Writes CSV + companion markdown. Does not mutate schema or data.
 *
 * Usage:
 *   bun run scripts/export-all-host-contacts.ts
 *   bun run scripts/export-all-host-contacts.ts --out-dir ./tmp
 *   bun run scripts/export-all-host-contacts.ts --bali --out-dir ./tmp
 *   bun run export-all-host-contacts
 *
 * With --bali, writes channel-split CSVs (email / telegram / whatsapp) instead of one combined CSV.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, gte, or, sql } from "drizzle-orm";
import { storedContactUriToFormFields } from "../src/lib/eventForm.common.ts";
import type { ProfileSocialType } from "../src/lib/socialLinks.ts";
import { db, s } from "../src/lib/server/db.script.ts";
import {
	BALI_BOUNDS,
	BALI_BBOX_PADDING_KM,
	BALI_EXCLUSION_RADIUS_KM,
	BALI_PLACES,
	isBaliEvent,
} from "./bali-event-filter.ts";
import {
	BALI_CHANNEL_SPLITS,
	CHANNEL_CSV_CONTEXT_COLUMNS,
	explodeChannelRows,
	type BaliChannelSplit,
	type ChannelCsvRow,
} from "./export-host-contacts-channel.ts";

export {
	BALI_BOUNDS,
	BALI_BBOX_PADDING_KM,
	BALI_EXCLUSION_RADIUS_KM,
	BALI_PLACES,
	isBaliEvent,
} from "./bali-event-filter.ts";
export {
	explodeChannelRows,
	nameWithoutTelegramEcho,
} from "./export-host-contacts-channel.ts";

/** Drop rows whose only contact URLs match these (case-insensitive substring). */
export const CONTACT_URL_DENYLIST = [
	`todo.today`,
	`tickettailor`,
	`eventbrite`,
	`meetup`,
	`megatix`,
	`wimhofmethod.com`,
	`yoga-vidya.de`,
	`luma.com`,
	`blissbase.app`,
	`buytickets.at`,
	`eventfrog`,
	`kuschelraum`,
	`https://momence.com/s`,
	`paypal.me`,
	`pretix`,
	`rausgegangen.de`,
	`josef-behr`,
] as const;

/** LibreOffice/Excel cell limit is 32767; stay under with room for quoting. */
const MAX_CELL_CHARS = 30_000;
const DAYS = 365;
const IDENTITY_CHANNELS = [`email`, `phone`, `whatsapp`, `telegram`, `instagram`, `facebook`] as const;
const ALL_CHANNELS = [...IDENTITY_CHANNELS, `website`, `youtube`] as const;
type Channel = (typeof ALL_CHANNELS)[number];

const COLUMNS = [
	`name`,
	`email`,
	`phone`,
	`whatsapp`,
	`telegram`,
	`instagram`,
	`facebook`,
	`website`,
	`youtube`,
	`host_link`,
	`blissbase_profile_url`,
	`example_event_name`,
	`example_event_url`,
	`event_count`,
] as const;

type OutRow = Record<(typeof COLUMNS)[number], string>;

type Draft = {
	name: string;
	email: string[];
	phone: string[];
	whatsapp: string[];
	telegram: string[];
	instagram: string[];
	facebook: string[];
	website: string[];
	youtube: string[];
	host_link: string;
	example_event_name: string;
	example_event_url: string;
	blissbase_profile_url: string;
	event_count: number;
	dedupe_key: string;
	updated_at: Date;
};

type ProfileRow = {
	id: string;
	displayName: string | null;
	slug: string | null;
	socialLinks: { type: string; value: string }[] | null;
};

export async function main(args: { outDir: string; bali: boolean }) {
	const since = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000);
	const fileBase = args.bali ? `event-contacts-marketing-bali` : `event-contacts-marketing`;

	const rawEvents = await db
		.select({
			id: s.events.id,
			name: s.events.name,
			slug: s.events.slug,
			host: s.events.host,
			hostLink: s.events.hostLink,
			contact: s.events.contact,
			authorId: s.events.authorId,
			updatedAt: s.events.updatedAt,
			latitude: s.events.latitude,
			longitude: s.events.longitude,
		})
		.from(s.events)
		.where(
			and(
				eq(s.events.listed, true),
				gte(s.events.startAt, since),
				or(
					sql`cardinality(${s.events.contact}) > 0`,
					sql`${s.events.hostLink} is not null and ${s.events.hostLink} <> ''`,
					sql`${s.events.authorId} is not null`,
				),
			),
		);

	const events = args.bali
		? rawEvents.filter((event) => isBaliEvent({ latitude: event.latitude, longitude: event.longitude }))
		: rawEvents;

	const profiles = await db
		.select({
			id: s.profiles.id,
			displayName: s.profiles.displayName,
			slug: s.profiles.slug,
			socialLinks: s.profiles.socialLinks,
		})
		.from(s.profiles);

	const profileById = new Map<string, ProfileRow>(profiles.map((p) => [p.id, p]));
	let listedCount: number;
	if (args.bali) {
		const listedCoords = await db
			.select({ latitude: s.events.latitude, longitude: s.events.longitude })
			.from(s.events)
			.where(and(eq(s.events.listed, true), gte(s.events.startAt, since)));
		listedCount = listedCoords.filter((event) => isBaliEvent({ latitude: event.latitude, longitude: event.longitude })).length;
	} else {
		const listedLast365 = await db
			.select({ count: sql<number>`count(*)::int` })
			.from(s.events)
			.where(and(eq(s.events.listed, true), gte(s.events.startAt, since)));
		listedCount = listedLast365[0]?.count ?? events.length;
	}

	const byKey = new Map<string, Draft>();

	for (const event of events) {
		const bags = emptyBags();
		const rawContacts = [...(event.contact ?? [])];
		if (event.hostLink?.trim()) rawContacts.push(event.hostLink);

		for (const raw of rawContacts) {
			const classified = classifyContactValue(raw);
			if (!classified) continue;
			bags[classified.channel].push(classified.value);
		}

		const profile = event.authorId ? profileById.get(event.authorId) : undefined;
		if (profile?.socialLinks?.length) {
			for (const link of profile.socialLinks) {
				const channel = link.type as Channel;
				if (!ALL_CHANNELS.includes(channel)) continue;
				const normalized = normalizeProfileValue(channel, link.value);
				if (normalized) bags[channel].push(normalized);
			}
		}

		for (const channel of ALL_CHANNELS) {
			bags[channel] = uniqueList(bags[channel]);
		}
		bags.website = keepContactUrls(bags.website);

		const hostLinkRaw = event.hostLink?.trim() ?? ``;
		const hostLink = hostLinkRaw && !isDeniedContactUrl(hostLinkRaw) ? hostLinkRaw : ``;
		const name = event.host?.trim() || profile?.displayName?.trim() || ``;
		const blissbaseProfileUrl = profile?.slug ? `https://blissbase.app/@/${profile.slug}` : ``;
		const hostNorm = event.host?.trim() ? event.host.trim().toLowerCase() : ``;
		const fingerprint = createHash(`md5`)
			.update(
				[
					bags.email.join(`|`),
					bags.phone.join(`|`),
					bags.whatsapp.join(`|`),
					bags.telegram.join(`|`),
					bags.instagram.join(`|`),
					bags.facebook.join(`|`),
					bags.website.join(`|`),
				].join(`||`),
			)
			.digest(`hex`);
		const dedupeKey = hostNorm
			? `host:${hostNorm}`
			: event.authorId
				? `author:${event.authorId}`
				: `contacts:${fingerprint}`;

		const hadAnyStructured =
			ALL_CHANNELS.some((c) => bags[c].length) || Boolean(event.hostLink?.trim()) || Boolean(blissbaseProfileUrl);
		if (!hadAnyStructured && !name) continue;

		const draft: Draft = {
			name,
			email: bags.email,
			phone: bags.phone,
			whatsapp: bags.whatsapp,
			telegram: bags.telegram,
			instagram: bags.instagram,
			facebook: bags.facebook,
			website: bags.website,
			youtube: bags.youtube,
			host_link: hostLink,
			example_event_name: event.name,
			example_event_url: `https://blissbase.app/${event.slug}`,
			blissbase_profile_url: blissbaseProfileUrl,
			event_count: 1,
			dedupe_key: dedupeKey,
			updated_at: event.updatedAt,
		};

		const existing = byKey.get(dedupeKey);
		if (!existing) {
			byKey.set(dedupeKey, draft);
			continue;
		}
		byKey.set(dedupeKey, mergeDrafts(existing, draft));
	}

	const hostGrouped = [...byKey.values()];
	const identityMerged = mergeBySharedIdentity(hostGrouped);
	const beforeDenylist = stripDuplicateIdentityValues(identityMerged);
	const rowsRemovedByDenylist = beforeDenylist.filter((row) => !hasRealContact(row)).length;
	const outDrafts = beforeDenylist
		.filter((row) => hasRealContact(row))
		.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.example_event_name.localeCompare(b.example_event_name));

	const finalRows: OutRow[] = outDrafts.map((row) => ({
		name: row.name,
		email: uniqueJoin(row.email),
		phone: uniqueJoin(row.phone),
		whatsapp: uniqueJoin(row.whatsapp),
		telegram: uniqueJoin(row.telegram),
		instagram: uniqueJoin(row.instagram),
		facebook: uniqueJoin(row.facebook),
		website: uniqueJoin(row.website),
		youtube: uniqueJoin(row.youtube),
		host_link: row.host_link,
		blissbase_profile_url: row.blissbase_profile_url,
		example_event_name: row.example_event_name,
		example_event_url: row.example_event_url,
		event_count: String(row.event_count),
	}));

	mkdirSync(args.outDir, { recursive: true });
	const mdPath = resolve(args.outDir, `${fileBase}.md`);
	const channelCsvPaths: Partial<Record<BaliChannelSplit, string>> = {};
	const channelRowCounts: Partial<Record<BaliChannelSplit, number>> = {};
	let csvPath: string | undefined;

	let whatsappPhoneFold:
		| {
				phoneOnlyCandidates: number;
				keptMobile: number;
				droppedLandline: number;
				droppedDuplicateOfWa: number;
		  }
		| undefined;

	if (args.bali) {
		for (const channel of BALI_CHANNEL_SPLITS) {
			const exploded = explodeChannelRows({ drafts: outDrafts, channel });
			const path = resolve(args.outDir, `${fileBase}-${channel}.csv`);
			writeChannelCsv({ path, channel, rows: exploded.rows });
			channelCsvPaths[channel] = path;
			channelRowCounts[channel] = exploded.rows.length;
			if (channel === `whatsapp` && exploded.foldStats) whatsappPhoneFold = exploded.foldStats;
		}
	} else {
		csvPath = resolve(args.outDir, `${fileBase}.csv`);
		writeFullCsv({ path: csvPath, rows: finalRows });
	}

	writeFileSync(
		mdPath,
		buildMarkdown({
			finalRows,
			rowsRemovedByDenylist,
			listedCount,
			contactishCount: events.length,
			rowsBeforeDenylist: beforeDenylist.length,
			bali: args.bali,
			fileBase,
			channelRowCounts,
			whatsappPhoneFold,
		}),
		`utf8`,
	);

	console.log(
		JSON.stringify(
			{
				bali: args.bali,
				rows: finalRows.length,
				channelRows: args.bali ? channelRowCounts : undefined,
				channelShape: args.bali
					? {
							columns: [`name`, `<channel>`, ...CHANNEL_CSV_CONTEXT_COLUMNS],
							oneValuePerRow: true,
							noCrossChannelColumns: true,
						}
					: undefined,
				whatsappPhoneFold: args.bali ? whatsappPhoneFold : undefined,
				baliBounds: args.bali ? BALI_BOUNDS : undefined,
				rowsBeforeDenylist: beforeDenylist.length,
				rowsRemovedByDenylist,
				listedLast365Days: listedCount,
				listedContactish: events.length,
				csv: csvPath,
				channelCsvs: args.bali ? channelCsvPaths : undefined,
				md: mdPath,
			},
			null,
			2,
		),
	);
}

function writeFullCsv(args: { path: string; rows: OutRow[] }) {
	const lines = [COLUMNS.join(`,`)];
	for (const row of args.rows) {
		lines.push(COLUMNS.map((col) => csvEscape(row[col])).join(`,`));
	}
	writeFileSync(args.path, `${lines.join(`\n`)}\n`, `utf8`);
}

function writeChannelCsv(args: {
	path: string;
	channel: BaliChannelSplit;
	rows: ChannelCsvRow[];
}) {
	const columns = [`name`, args.channel, ...CHANNEL_CSV_CONTEXT_COLUMNS] as const;
	const lines = [columns.join(`,`)];
	for (const row of args.rows) {
		lines.push(columns.map((col) => csvEscape(row[col])).join(`,`));
	}
	writeFileSync(args.path, `${lines.join(`\n`)}\n`, `utf8`);
}

function emptyBags(): Record<Channel, string[]> {
	return {
		email: [],
		phone: [],
		whatsapp: [],
		telegram: [],
		instagram: [],
		facebook: [],
		website: [],
		youtube: [],
	};
}

function classifyContactValue(raw: string): { channel: Channel; value: string } | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;

	const lower = trimmed.toLowerCase();
	if (lower.includes(`instagram.com`)) {
		const handle = trimmed.match(/instagram\.com\/@?([^/?#]+)/i)?.[1];
		if (handle) return { channel: `instagram`, value: handle.replace(/^@/, ``).toLowerCase() };
	}
	if (lower.includes(`facebook.com`) || lower.includes(`fb.com/`)) {
		const handle = trimmed.match(/(?:facebook|fb)\.com\/?([^/?#]+)/i)?.[1];
		if (handle) return { channel: `facebook`, value: handle.toLowerCase() };
	}
	if (lower.includes(`wa.me/`) || lower.includes(`api.whatsapp.com`) || lower.includes(`whatsapp.com/send`)) {
		const phone =
			trimmed.match(/wa\.me\/([^/?#]+)/i)?.[1] ??
			trimmed.match(/[?&]phone=([0-9+]+)/i)?.[1] ??
			trimmed;
		return { channel: `whatsapp`, value: phone.replace(/[^\d+]/g, ``) || phone };
	}
	if (lower.includes(`t.me/`) || lower.includes(`telegram.me/`)) {
		const handle = trimmed.match(/(?:t|telegram)\.me\/([^/?#]+)/i)?.[1];
		if (handle) return { channel: `telegram`, value: handle.startsWith(`@`) ? handle : `@${handle}` };
	}

	const { contactMethod, contact } = storedContactUriToFormFields({ storedContactUri: trimmed });
	if (contactMethod === `none` || !contact) {
		if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return { channel: `email`, value: trimmed.toLowerCase() };
		if (/^\+?\d[\d\s\-()]+\d$/.test(trimmed)) return { channel: `phone`, value: trimmed.replace(/[^\d+]/g, ``) };
		if (/^www\./i.test(trimmed) || /^[A-Za-z0-9.-]+\.[A-Za-z]{2,}(\/|$)/.test(trimmed)) {
			return { channel: `website`, value: /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}` };
		}
		return null;
	}
	if (contactMethod === `email`) return { channel: `email`, value: contact.toLowerCase() };
	if (contactMethod === `phone`) return { channel: `phone`, value: contact.replace(/[^\d+]/g, ``) || contact };
	if (contactMethod === `whatsapp`) return { channel: `whatsapp`, value: contact.replace(/[^\d+]/g, ``) || contact };
	if (contactMethod === `telegram`) return { channel: `telegram`, value: contact.startsWith(`@`) ? contact : `@${contact}` };
	if (contactMethod === `website`) return { channel: `website`, value: contact };
	return null;
}

function normalizeProfileValue(type: Channel | ProfileSocialType, value: string) {
	const v = value.trim();
	if (!v) return null;
	if (type === `email`) return v.toLowerCase();
	if (type === `phone` || type === `whatsapp`) return v.replace(/[^\d+]/g, ``) || v;
	if (type === `telegram`) return v.startsWith(`@`) ? v : `@${v}`;
	if (type === `instagram` || type === `facebook` || type === `youtube`) return v.replace(/^@/, ``);
	if (type === `website`) return /^https?:\/\//i.test(v) ? v : `https://${v}`;
	return v;
}

function isDeniedContactUrl(value: string) {
	const lower = value.toLowerCase();
	return CONTACT_URL_DENYLIST.some((needle) => lower.includes(needle.toLowerCase()));
}

function keepContactUrls(values: Iterable<string>) {
	return uniqueList([...values].filter((value) => !isDeniedContactUrl(value)));
}

function hasRealContact(row: Draft) {
	if (IDENTITY_CHANNELS.some((channel) => row[channel].length)) return true;
	if (row.youtube.length) return true;
	if (row.website.length) return true;
	if (row.host_link.trim()) return true;
	return false;
}

function uniqueList(values: Iterable<string>) {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		const trimmed = value.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(trimmed);
	}
	return out;
}

function uniqueJoin(values: Iterable<string>) {
	const list = uniqueList(values);
	if (!list.length) return ``;
	const parts: string[] = [];
	let used = 0;
	for (let i = 0; i < list.length; i++) {
		const value = list[i];
		const sep = parts.length ? ` | ` : ``;
		const remaining = list.length - i;
		if (used + sep.length + value.length > MAX_CELL_CHARS) {
			const note = `… (+${remaining} more)`;
			if (parts.length && used + ` | `.length + note.length <= MAX_CELL_CHARS) parts.push(note);
			else if (!parts.length) parts.push(`${value.slice(0, MAX_CELL_CHARS - 1)}…`);
			break;
		}
		const next = list[i + 1];
		if (next) {
			const provisional = used + sep.length + value.length;
			const noteForRest = ` | … (+${remaining - 1} more)`;
			if (provisional + noteForRest.length > MAX_CELL_CHARS && remaining - 1 > 0) {
				if (used + sep.length + value.length + noteForRest.length <= MAX_CELL_CHARS) {
					parts.push(value);
					parts.push(`… (+${remaining - 1} more)`);
				} else if (parts.length) {
					parts.push(`… (+${remaining} more)`);
				} else {
					parts.push(`${value.slice(0, MAX_CELL_CHARS - 1)}…`);
				}
				break;
			}
		}
		parts.push(value);
		used += sep.length + value.length;
	}
	let joined = parts.join(` | `);
	if (joined.length > MAX_CELL_CHARS) joined = `${joined.slice(0, MAX_CELL_CHARS - 1)}…`;
	return joined;
}

function csvEscape(value: string) {
	if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, `""`)}"`;
	return value;
}

function mergeDrafts(a: Draft, b: Draft): Draft {
	const newer = a.updated_at >= b.updated_at ? a : b;
	const hostLink = [a.host_link, b.host_link].find((value) => value && !isDeniedContactUrl(value)) ?? ``;
	return {
		name: newer.name || a.name || b.name,
		email: uniqueList([...a.email, ...b.email]),
		phone: uniqueList([...a.phone, ...b.phone]),
		whatsapp: uniqueList([...a.whatsapp, ...b.whatsapp]),
		telegram: uniqueList([...a.telegram, ...b.telegram]),
		instagram: uniqueList([...a.instagram, ...b.instagram]),
		facebook: uniqueList([...a.facebook, ...b.facebook]),
		website: keepContactUrls([...a.website, ...b.website]),
		youtube: uniqueList([...a.youtube, ...b.youtube]),
		host_link: hostLink,
		example_event_name: newer.example_event_name,
		example_event_url: newer.example_event_url,
		blissbase_profile_url: newer.blissbase_profile_url || a.blissbase_profile_url || b.blissbase_profile_url,
		event_count: a.event_count + b.event_count,
		dedupe_key: a.dedupe_key,
		updated_at: newer.updated_at,
	};
}

function mergeBySharedIdentity(drafts: Draft[]) {
	const parent = drafts.map((_, i) => i);
	function find(i: number): number {
		if (parent[i] !== i) parent[i] = find(parent[i]);
		return parent[i];
	}
	function unite(a: number, b: number) {
		const ra = find(a);
		const rb = find(b);
		if (ra === rb) return;
		if (drafts[ra].event_count >= drafts[rb].event_count) parent[rb] = ra;
		else parent[ra] = rb;
	}

	const identityIndex = new Map<string, number>();
	for (let i = 0; i < drafts.length; i++) {
		for (const channel of IDENTITY_CHANNELS) {
			for (const value of drafts[i][channel]) {
				const key = `${channel}:${value.toLowerCase()}`;
				const existing = identityIndex.get(key);
				if (existing == null) identityIndex.set(key, i);
				else unite(existing, i);
			}
		}
	}

	const groups = new Map<number, Draft[]>();
	for (let i = 0; i < drafts.length; i++) {
		const root = find(i);
		const list = groups.get(root) ?? [];
		list.push(drafts[i]);
		groups.set(root, list);
	}

	const merged: Draft[] = [];
	for (const group of groups.values()) {
		merged.push(group.reduce((acc, row) => mergeDrafts(acc, row)));
	}
	return merged;
}

function stripDuplicateIdentityValues(rowsIn: Draft[]) {
	const claimed = new Map<string, number>();
	const ranked = [...rowsIn].sort((a, b) => b.event_count - a.event_count || a.name.localeCompare(b.name));
	for (let i = 0; i < ranked.length; i++) {
		for (const channel of IDENTITY_CHANNELS) {
			ranked[i][channel] = ranked[i][channel].filter((value) => {
				const key = `${channel}:${value.toLowerCase()}`;
				const owner = claimed.get(key);
				if (owner == null) {
					claimed.set(key, i);
					return true;
				}
				return owner === i;
			});
		}
	}
	return ranked;
}

function countChannel(rows: OutRow[], channel: (typeof COLUMNS)[number]) {
	return rows.filter((r) => r[channel]).length;
}

function buildMarkdown(args: {
	finalRows: OutRow[];
	rowsRemovedByDenylist: number;
	listedCount: number;
	contactishCount: number;
	rowsBeforeDenylist: number;
	bali: boolean;
	fileBase: string;
	channelRowCounts: Partial<Record<BaliChannelSplit, number>>;
	whatsappPhoneFold?: {
		phoneOnlyCandidates: number;
		keptMobile: number;
		droppedLandline: number;
		droppedDuplicateOfWa: number;
	};
}) {
	const { finalRows, rowsRemovedByDenylist, listedCount, contactishCount, bali, fileBase, channelRowCounts, whatsappPhoneFold } =
		args;
	const title = bali ? `Bali event contacts for marketing` : `Event contacts for marketing`;
	const regenerate = bali
		? `bun run scripts/export-all-host-contacts.ts --bali --out-dir <dir>`
		: `bun run export-all-host-contacts`;
	const phoneOnlyVsWa =
		whatsappPhoneFold != null
			? whatsappPhoneFold.keptMobile + whatsappPhoneFold.droppedLandline
			: 0;
	const whatsappPhoneSection =
		bali && whatsappPhoneFold
			? `
## WhatsApp phone fold (Bali only)

Plain \`phone\`-classified values are also emitted into the WhatsApp CSV when they look like **mobiles** (see \`scripts/whatsapp-plausible-mobile.ts\`):

- Keep Indonesian \`08…\` / \`+628…\` and common international **mobile** ranges (DE/AU/UK/FR/NL/CH/RO/TR/AE/HK/CN/MA/CR/MX-with-1/AM/RU \`79…\`, …).
- Drop landline / implausible lengths (e.g. Bali area \`+62361…\`, non-mobile MX \`52…\` without \`1\`, overlong garbage).
- Dedupe against every structured \`wa.me\` value in the export (digit / suffix match) so a number already present via WhatsApp is not emitted twice.

Of **${whatsappPhoneFold.phoneOnlyCandidates}** unique \`phone\` values on exported hosts: **${whatsappPhoneFold.droppedDuplicateOfWa}** already covered by \`wa.me\`, leaving **${phoneOnlyVsWa}** phone-only numbers → **${whatsappPhoneFold.keptMobile}** kept as mobile, **${whatsappPhoneFold.droppedLandline}** dropped as landline/implausible. WhatsApp CSV rows = structured WA + kept mobiles.
`
			: ``;
	const baliFilterSection = bali
		? `
## Bali filter

An event counts as Bali when it has valid \`latitude\`/\`longitude\` inside an **axis-aligned bounding box** built from Bali-island scrape places in \`scripts/locations.ts\` (${BALI_PLACES.map((p) => p.name).join(`, `)}) plus **${BALI_BBOX_PADDING_KM} km** padding on each side.

Bounds (WGS84): south ${BALI_BOUNDS.south.toFixed(5)}, north ${BALI_BOUNDS.north.toFixed(5)}, west ${BALI_BOUNDS.west.toFixed(5)}, east ${BALI_BOUNDS.east.toFixed(5)}.

Points within **${BALI_EXCLUSION_RADIUS_KM} km** of Lombok, Kuta Lombok, or Gili Islands are excluded. Events without coordinates are excluded.
${whatsappPhoneSection}
`
		: ``;
	const universeLabel = bali
		? `listed Bali events with \`start_at >= now() - ${DAYS} days\``
		: `listed events with \`start_at >= now() - ${DAYS} days\``;
	const snapshotScope = bali ? ` that took place in Bali` : ``;
	const eventCountLabel = bali ? `Bali ` : ``;
	const caveatsFilterExtra = bali ? `, plus the Bali island bbox above` : ``;
	const filesSection = bali
		? `- Email CSV: \`${fileBase}-email.csv\` (${channelRowCounts.email ?? 0} rows; columns \`name,email,example_event_name,example_event_url,event_count\`)
- Telegram CSV: \`${fileBase}-telegram.csv\` (${channelRowCounts.telegram ?? 0} rows; columns \`name,telegram,example_event_name,example_event_url,event_count\`)
- WhatsApp CSV: \`${fileBase}-whatsapp.csv\` (${channelRowCounts.whatsapp ?? 0} rows; columns \`name,whatsapp,example_event_name,example_event_url,event_count\`)
- This note: \`${fileBase}.md\`

One contact-channel value per row (no \` | \` multi-values). No cross-channel columns. Telegram \`name\` strips trailing \` (@handle)\` echoes. A host can appear in more than one channel CSV.`
		: `- CSV: \`${fileBase}.csv\`
- This note: \`${fileBase}.md\``;

	return `# ${title}

Snapshot of **listed** Blissbase production events with \`start_at\` in the **last ${DAYS} days**${snapshotScope}. Read-only SELECT only.

Generated by \`scripts/export-all-host-contacts.ts\` (\`${regenerate}\`).
${baliFilterSection}
## Files

${filesSection}

## Row count

- **${finalRows.length}** host rows after dedupe + contact-URL denylist${bali ? ` (before channel split)` : ``}
- **${rowsRemovedByDenylist}** rows removed because every contact was only a denylisted ticket/platform URL
- Source universe: **${listedCount}** ${universeLabel}
- Of those, **${contactishCount}** had structured contact / host_link / author

### Coverage${bali ? ` across Bali host rows` : ` in this CSV`}

| Channel | Rows with value |
| --- | ---: |
| email | ${countChannel(finalRows, `email`)} |
| whatsapp | ${countChannel(finalRows, `whatsapp`)} |
| telegram | ${countChannel(finalRows, `telegram`)} |
| phone | ${countChannel(finalRows, `phone`)} |
| website | ${countChannel(finalRows, `website`)} |
| instagram | ${countChannel(finalRows, `instagram`)} |
| facebook | ${countChannel(finalRows, `facebook`)} |
| blissbase profile | ${countChannel(finalRows, `blissbase_profile_url`)} |

## Dedupe rules

1. Collapse listed events by host name when present (\`host:{lower(trim(host))}\`), else by author, else by contact fingerprint.
2. Merge rows that share any identity contact (same email, phone, WhatsApp, Telegram, Instagram, or Facebook) so each of those values appears on **one row only**.
3. Within each cell, values are unique (case-insensitive); multiple values use \` | \`.
4. Drop the row if the only remaining contacts are denylisted URLs (see below). Email / phone / WhatsApp / Telegram / Instagram / Facebook / YouTube, or a non-denylist website / host_link, keep the row. Denylist URLs are also stripped from \`website\` / \`host_link\` on kept rows.
5. Multi-value cells are capped under LibreOffice/Excel’s ~32 767 character limit (\`${MAX_CELL_CHARS}\` soft cap). Overflow is truncated with \`… (+N more)\`.

## Contact URL denylist

A URL matches if it contains any of these substrings (case-insensitive):

${CONTACT_URL_DENYLIST.map((needle) => `- \`${needle}\``).join(`\n`)}

## Columns

| Column | Meaning |
| --- | --- |
| name | Host/organizer name (\`events.host\`, falling back to profile display name) |
| email | Emails from \`events.contact[]\` + profile social links |
| phone | Phone numbers |
| whatsapp | WhatsApp numbers / wa.me |
| telegram | Telegram handles |
| instagram | Instagram handles |
| facebook | Facebook handles |
| website | Other websites from contacts (denylist URLs removed) |
| youtube | YouTube handles (mostly from profiles) |
| host_link | Raw \`events.host_link\` when present and not denylisted |
| blissbase_profile_url | Public Blissbase profile URL when the event author has a profile slug |
| example_event_name | Sample event title |
| example_event_url | Sample Blissbase event URL |
| event_count | Listed ${eventCountLabel}events (last ${DAYS} days) merged into this row |

## Caveats

- Filter is \`listed = true\` and \`start_at\` within the last ${DAYS} days (includes upcoming events)${caveatsFilterExtra}.
- Host-name grouping can merge different people who share a host string.
- Scraped contacts are noisy (ticket links, scraper profile URLs, messenger posters).
- Website values were **not** used as merge keys (too many shared ticket platforms).
- \`blissbase_profile_url\` / \`example_event_url\` alone do not keep a row (\`blissbase.app\` is denylisted as a contact URL).
- Description free-text contacts are not parsed.
- No schema or data mutations; no drizzle migrate/push.

Generated: ${new Date().toLocaleString(`de-DE`, { timeZone: `Europe/Berlin` })} (Europe/Berlin)
`;
}

function parseArgs(argv: string[]) {
	const outFlag = argv.indexOf(`--out-dir`);
	const outDir =
		outFlag >= 0 && argv[outFlag + 1] ? resolve(argv[outFlag + 1]) : resolve(process.cwd());
	const bali = argv.includes(`--bali`);
	return { outDir, bali };
}

if (import.meta.main) {
	try {
		await main(parseArgs(process.argv.slice(2)));
		process.exit(0);
	} catch (error) {
		console.error(`Failed to export host contacts:`, error);
		process.exit(1);
	}
}
