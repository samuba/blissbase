import { fromDate, startOfWeek, toCalendarDate } from "@internationalized/date";
import { validEventTimeZone, DEFAULT_EVENT_TIME_ZONE } from "./common";

export type EventListingSection = `today` | `tomorrow` | `dayAfterTomorrow` | `restOfWeek` | `nextWeek` | `later`;

export type EventListingDividerSection = Exclude<EventListingSection, `today`>;

export type EventListingItem<T> = { kind: `event`; event: T } | { kind: `divider`; section: EventListingDividerSection };

const sectionRank: Record<EventListingSection, number> = {
	today: 0,
	tomorrow: 1,
	dayAfterTomorrow: 2,
	restOfWeek: 3,
	nextWeek: 4,
	later: 5,
};

export function getEventListingSection(args: { startAt: Date; now: Date; timezone?: string | null }): EventListingSection {
	const timeZone = validEventTimeZone(args.timezone) ?? DEFAULT_EVENT_TIME_ZONE;
	const today = toCalendarDate(fromDate(args.now, timeZone));
	const eventDay = toCalendarDate(fromDate(args.startAt, timeZone));
	const diffDays = eventDay.compare(today);

	if (diffDays <= 0) return `today`;
	if (diffDays === 1) return `tomorrow`;
	if (diffDays === 2) return `dayAfterTomorrow`;
	const nextMonday = startOfWeek(today, `de-DE`, `mon`).add({ weeks: 1 });
	if (eventDay.compare(nextMonday.add({ weeks: 1 })) >= 0) return `later`;
	if (eventDay.compare(nextMonday) >= 0) return `nextWeek`;
	return `restOfWeek`;
}

export function buildEventListingItems<T extends { startAt: Date; timezone?: string | null }>(args: {
	events: T[];
	now: Date;
	showDividers: boolean;
}): EventListingItem<T>[] {
	const { events, now, showDividers } = args;
	if (!showDividers) {
		return events.map((event) => ({ kind: `event`, event }));
	}

	const items: EventListingItem<T>[] = [];
	let previousSection: EventListingSection | null = null;

	for (const event of events) {
		const section = getEventListingSection({ startAt: event.startAt, timezone: event.timezone, now });
		// Venue zones are not ordered by section, so a later instant can still be "today".
		if (previousSection != null && section !== `today` && sectionRank[section] > sectionRank[previousSection]) {
			items.push({ kind: `divider`, section });
		}
		items.push({ kind: `event`, event });
		previousSection = section;
	}

	return items;
}
