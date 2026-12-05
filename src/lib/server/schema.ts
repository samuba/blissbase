import { sql, type SQL, relations } from "drizzle-orm";
import {
	pgTable,
	text,
	integer,
	real,
	timestamp,
	boolean,
	jsonb,
	uuid,
	uniqueIndex,
	index,
	bigint,
	primaryKey,
	pgEnum,
} from "drizzle-orm/pg-core";
import type { PublicProfileSocialLinks } from "#lib/rpc/profile.common.ts";
import { eventStructureSlugs } from "#lib/eventCategories.ts";
import { OFFERING_FORMATS } from "#lib/rpc/offerings.common.ts";
import type { EventSourceOrigin } from "./eventSourceOrigins";

export const eventAttendanceModeEnum = pgEnum("attendance_mode", ["online", "offline", "offline+online"]);
export type AttendanceMode = (typeof eventAttendanceModeEnum.enumValues)[number];
export const attendanceModeEnum = eventAttendanceModeEnum.enumValues;
export const offeringFormatEnum = pgEnum("offering_format", OFFERING_FORMATS);
export type OfferingFormat = (typeof offeringFormatEnum.enumValues)[number];
export const eventStructureEnum = pgEnum("event_structure", eventStructureSlugs as [string, ...string[]]);
export type EventStructure = (typeof eventStructureEnum.enumValues)[number];

export const events = pgTable(
	"events",
	{
		id: integer().primaryKey().generatedAlwaysAsIdentity(),
		name: text().notNull(),
		startAt: timestamp().notNull(),
		endAt: timestamp(),
		timezone: text(),
		address: text().notNull().array(),
		addressNote: text(),
		price: text(),
		priceIsHtml: boolean().notNull().default(false),
		description: text(),
		descriptionOriginal: text(),
		imageUrls: text().notNull().array(),
		host: text(),
		hostLink: text(),
		sourceUrl: text(),
		contact: text().array().default([]).notNull(),
		latitude: real(),
		longitude: real(),
		tagSlugs: text().array().notNull().default([]),
		source: text().notNull(),
		createdAt: timestamp().notNull().defaultNow(),
		updatedAt: timestamp().notNull().defaultNow(),
		messageSenderId: text(), // messenger id of the user that sent this event via messenger, eg telegram.
		slug: text().notNull().unique(),
		soldOut: boolean().notNull().default(false),
		listed: boolean().notNull().default(true),
		/** Why `listed` is false — stable short code; null when listed. */
		unlistReason: text(),
		/** All places this event was seen (scrape sites, Telegram/WhatsApp groups). Merged on dedupe. */
		sourceOrigins: jsonb().$type<EventSourceOrigin[]>().notNull().default([]),
		hostSecret: text(),
		attendanceMode: eventAttendanceModeEnum().notNull().default("offline"),
		structure: eventStructureEnum(),
		language: text(),
		authorId: uuid().references(() => profiles.id, { onDelete: "cascade" }),
		spotlight: text(),
		editorsPick: boolean().notNull().default(false),
		editorsPickStartsAt: timestamp(),
		editorsPickEndsAt: timestamp(),
		editorsPickRadius: boolean().notNull().default(false),
		editorsPickCategorySlugs: text().array().notNull().default([]),
		editorsPickKeywords: text().array().notNull().default([]),
		editorsPickBadgeDe: text(),
		editorsPickBadgeEn: text(),
	},
	(t) => [
		// fetchEvents always equality-filters listed, then ranges on start_at or end_at.
		// Btree uses columns after a range poorly, so the equality column stays first.
		index("events_listed_start_at_idx").on(t.listed, t.startAt),
		index("events_listed_end_at_idx")
			.on(t.listed, t.endAt)
			.where(sql`${t.endAt} is not null`),
		index("events_source_idx").on(t.source),
		index("events_author_id_idx").on(t.authorId),
		index("events_editors_pick_start_at_idx")
			.on(t.startAt)
			.where(sql`${t.editorsPick} = true`),
	],
);

export type SelectEvent = typeof events.$inferSelect;

export const eventsRelations = relations(events, ({ one }) => ({
	author: one(profiles, {
		fields: [events.authorId],
		references: [profiles.id],
	}),
}));

export const botMessages = pgTable("message_to_bot", {
	id: uuid().primaryKey().defaultRandom(),
	data: jsonb().notNull(),
	origin: text().generatedAlwaysAs((): SQL => sql`COALESCE((data->'chat'->>'title')::text, (data->'chat'->>'username')::text)`),
	text: text().generatedAlwaysAs((): SQL => sql`COALESCE((data->>'text')::text, (data->>'caption')::text)`),
	answer: text(),
	createdAt: timestamp().notNull().defaultNow(),
});

export const geocodeCache = pgTable("geocode_cache", {
	id: integer().primaryKey().generatedAlwaysAsIdentity(),
	address: text().notNull().unique(),
	latitude: real(),
	longitude: real(),
	timezone: text(),
	cachedAt: timestamp().notNull().defaultNow(),
});

export const reverseGeocodeCache = pgTable(
	"reverse_geocode_cache",
	{
		id: integer().primaryKey().generatedAlwaysAsIdentity(),
		latitude: real().notNull(),
		longitude: real().notNull(),
		cityName: text(),
		cachedAt: timestamp().notNull().defaultNow(),
	},
	(t) => [uniqueIndex().on(t.latitude, t.longitude)],
);

export const telegramChatConfig = pgTable("telegram_chat_config", {
	chatId: bigint({ mode: "bigint" }).primaryKey(),
	chatName: text(), // telegram group or channel name
	defaultAddress: text().array(),
	createdAt: timestamp().notNull().defaultNow(),
});

export const telegramScrapingTargets = pgTable("telegram_scraping_targets", {
	roomId: text().primaryKey(),
	name: text(), // telegram group or channel name
	hasOnlyConsciousEvents: boolean().notNull().default(false),
	lastMessageId: bigint({ mode: "bigint" }),
	lastMessageTime: timestamp(),
	defaultAddress: text().array(),
	createdAt: timestamp().notNull().defaultNow(),
	messagesConsumed: integer().notNull().default(0),
	lastError: text(),
	scrapedEvents: integer().notNull().default(0),
	lastEventCreatedAt: timestamp(),
	lastRunFinishedAt: timestamp(),
	topicIds: bigint({ mode: "bigint" }).array().notNull().default([]),
	defaultTimezone: text().notNull().default("germany"),
});

export type TelegramScrapingTarget = typeof telegramScrapingTargets.$inferSelect;

export const whatsappScrapingTargets = pgTable("whatsapp_scraping_targets", {
	chatJid: text().primaryKey(),
	name: text(), // whatsapp chat display name
	hasOnlyConsciousEvents: boolean().notNull().default(false),
	lastMessageId: text(),
	lastMessageTimestamp: timestamp(),
	defaultAddress: text().array(),
	createdAt: timestamp().notNull().defaultNow(),
	messagesConsumed: integer().notNull().default(0),
	lastError: text(),
	scrapedEvents: integer().notNull().default(0),
	lastEventCreatedAt: timestamp(),
	lastRunFinishedAt: timestamp(),
	defaultTimezone: text().notNull().default("germany"),
});

export type WhatsappScrapingTarget = typeof whatsappScrapingTargets.$inferSelect;

/** Mirrored from whatsapp2sqlite `sync_chats` (only chats with a non-empty name). */
export const whatsappChats = pgTable("whatsapp_chats", {
	chatJid: text().primaryKey(),
	name: text().notNull(),
	lastMessageTime: timestamp(),
	hidden: boolean().notNull().default(false),
	createdAt: timestamp().notNull().defaultNow(),
	updatedAt: timestamp(),
});

export type WhatsappChat = typeof whatsappChats.$inferSelect;

// All images are cached in R2. For website-scraped-images we remember the original url so that we dont need to process the image again.
export const imageCacheMap = pgTable(
	"image_cache_map",
	{
		originalUrl: text().notNull(),
		eventSlug: text().notNull(),
		url: text().notNull(),
		createdAt: timestamp().notNull().defaultNow(),
	},
	(t) => [primaryKey({ columns: [t.originalUrl, t.eventSlug] })],
);

export const places = pgTable("places", {
	id: integer().primaryKey().generatedAlwaysAsIdentity(),
	name: text().notNull(),
	slug: text().notNull().unique(),
	// add lat long here ?
	defaultRadius: integer().notNull(),
	createdAt: timestamp().notNull().defaultNow(),
	updatedAt: timestamp().notNull().defaultNow(),
});

export type Place = typeof places.$inferSelect;

export const profiles = pgTable("profiles", {
	id: uuid().primaryKey(), // references auth.users.id from Supabase Auth
	slug: text().unique(),
	displayName: text(),
	bio: text(),
	locale: text().notNull().default("en"),
	profileImageUrl: text(),
	bannerImageUrl: text(),
	socialLinks: jsonb().$type<PublicProfileSocialLinks>().notNull().default([]),
	locationLabel: text(),
	latitude: real(),
	longitude: real(),
	createdAt: timestamp().notNull().defaultNow(),
	updatedAt: timestamp().notNull().defaultNow(),
});

export type Profile = typeof profiles.$inferSelect;

export const profilesRelations = relations(profiles, ({ many }) => ({
	favorites: many(favorites),
	events: many(events),
	offerings: many(offerings),
}));

export const offerings = pgTable(
	"offerings",
	{
		id: integer().primaryKey().generatedAlwaysAsIdentity(),
		profileId: uuid()
			.notNull()
			.references(() => profiles.id, { onDelete: "cascade" }),
		slug: text().notNull().unique(),
		title: text().notNull(),
		descriptionHtml: text(),
		format: offeringFormatEnum().notNull().default("offline"),
		imageUrls: text().array().notNull().default([]),
		listed: boolean().notNull().default(true),
		createdAt: timestamp().notNull().defaultNow(),
		updatedAt: timestamp().notNull().defaultNow(),
	},
	(t) => [index().on(t.profileId)],
);

export type Offering = typeof offerings.$inferSelect;

export const offeringsRelations = relations(offerings, ({ one }) => ({
	profile: one(profiles, {
		fields: [offerings.profileId],
		references: [profiles.id],
	}),
}));

export const favorites = pgTable(
	"favorites",
	{
		userId: uuid()
			.notNull()
			.references(() => profiles.id, { onDelete: "cascade" }),
		eventId: integer()
			.notNull()
			.references(() => events.id, { onDelete: "cascade" }),
		createdAt: timestamp().notNull().defaultNow(),
	},
	(t) => [primaryKey({ columns: [t.userId, t.eventId] }), index("favorites_event_id_idx").on(t.eventId)],
);

export const eventDeletedOutboxStatusEnum = pgEnum("event_deleted_outbox_status", ["pending", "done", "failed"]);

// Filled by the `event_deleted_outbox` trigger below with the full deleted events row (snake_case keys).
export const eventDeletedOutbox = pgTable(
	"event_deleted_outbox",
	{
		id: integer().primaryKey().generatedAlwaysAsIdentity(),
		event: jsonb().$type<DeletedEventRow>().notNull(),
		status: eventDeletedOutboxStatusEnum().notNull().default("pending"),
		attempts: integer().notNull().default(0),
		lastError: text(),
		createdAt: timestamp().notNull().defaultNow(),
		processedAt: timestamp(),
	},
	(t) => [index().on(t.status, t.createdAt)],
);

export type Favorite = typeof favorites.$inferSelect;

export const favoritesRelations = relations(favorites, ({ one }) => ({
	profile: one(profiles, {
		fields: [favorites.userId],
		references: [profiles.id],
	}),
	event: one(events, {
		fields: [favorites.eventId],
		references: [events.id],
	}),
}));

/*** Cronjobs ***/
// SELECT cron.schedule(
//     'purge-megssage-to-bot',
//     '*/5 * * * *',  -- every 5 minutes
//     $$
//         DELETE FROM message_to_bot
//         WHERE created_at < NOW() - INTERVAL '30 days';
//     $$
// );

/*** Triggers - need to be run manually ***/
// CREATE OR REPLACE FUNCTION enqueue_deleted_events() RETURNS trigger LANGUAGE plpgsql AS $$
// BEGIN
//     INSERT INTO event_deleted_outbox (event)
//     SELECT to_jsonb(deleted_events) FROM deleted_events;
//     RETURN NULL;
// END;
// $$;
//
// CREATE TRIGGER event_deleted_outbox
//     AFTER DELETE ON events
//     REFERENCING OLD TABLE AS deleted_events
//     FOR EACH STATEMENT EXECUTE FUNCTION enqueue_deleted_events();

export type DeletedEventRow = { id: number; slug: string; image_urls: string[] | null } & Record<string, unknown>;
