<script lang="ts">
	import EventCard from "#lib/components/EventCard.svelte";
	import { eventsStore } from "#lib/eventsStore.svelte.ts";
	import { eventCategories } from "#lib/eventCategories.ts";
	import { ALLOWED_DISTANCE_VALUES } from "#lib/locationFilter.ts";
	import type { AttendanceMode } from "#lib/server/schema.ts";

	let { foundSomeResultsBefore }: { foundSomeResultsBefore: boolean } = $props();

	const selectedCategories = $derived(
		(eventsStore.pagination.categorySlugs ?? []).map((slug) => ({
			slug,
			label: eventCategories.find((category) => category.slug === slug)?.label ?? slug,
		})),
	);

	const dateLabel = $derived.by(() => {
		const { start, end } = eventsStore.dateFilter;
		if (!start && !end) return ``;
		const format = (value: string) => new Date(value).toLocaleDateString(`de-DE`, { dateStyle: `medium` });
		if (start && end) return `${format(start)} – ${format(end)}`;
		if (start) return format(start);
		return format(end!);
	});

	const attendanceLabel = $derived(attendanceModeLabel(eventsStore.pagination.attendanceMode));
	const locationLabel = $derived(eventsStore.locationFilter.plzCity?.trim() || (eventsStore.hasLocationFilter ? `Standort` : ``));
	const selectedDistance = $derived(eventsStore.pagination.distance ?? ``);

	const hasChips = $derived(
		Boolean(eventsStore.hasSearchFilter || selectedCategories.length || eventsStore.hasDateFilter || eventsStore.hasAttendanceModeFilter),
	);

	const widerRadiusFallback = $derived(eventsStore.widerRadiusFallback);
	const showWiderRadiusResults = $derived(!foundSomeResultsBefore && Boolean(widerRadiusFallback?.events?.length));

	function removeCategory(slug: string) {
		eventsStore.handleCategoryChange((eventsStore.pagination.categorySlugs ?? []).filter((selected) => selected !== slug));
	}

	function onRadiusChange(event: Event) {
		const value = (event.currentTarget as HTMLSelectElement).value;
		eventsStore.handleDistanceChange(value || null);
	}

	function attendanceModeLabel(mode: AttendanceMode | null | undefined) {
		if (mode === `offline`) return `Vor Ort`;
		if (mode === `online`) return `Online`;
		if (mode === `offline+online`) return `Vor Ort + Online`;
		return ``;
	}
</script>

<div class="flex flex-col items-center justify-center gap-3 py-12" role="status" data-testid="events-no-results">
	<p class="text-base-content/60 text-center">
		{#if foundSomeResultsBefore}
			Keine weiteren Events gefunden
		{:else if eventsStore.hasLocationFilter}
			Keine Events in diesem Radius gefunden
		{:else}
			Keine Events gefunden
		{/if}
	</p>

	{#if hasChips}
		<div class="flex max-w-lg flex-wrap items-center justify-center gap-2">
			{#if eventsStore.hasSearchFilter}
				<button
					type="button"
					class="btn active min-w-fit shrink-0 gap-2 tracking-tight whitespace-nowrap sm:tracking-normal"
					data-testid="events-no-results-chip-search"
					aria-label="Entfernen"
					onclick={() => eventsStore.handleSearchTermChange(``)}
				>
					{eventsStore.searchFilter}
					<i class="icon-[ph--x] size-5"></i>
				</button>
			{/if}

			{#each selectedCategories as category (category.slug)}
				<button
					type="button"
					class="btn active min-w-fit shrink-0 gap-2 tracking-tight whitespace-nowrap sm:tracking-normal"
					data-testid={`events-no-results-chip-category-${category.slug}`}
					aria-label="Entfernen"
					onclick={() => removeCategory(category.slug)}
				>
					{category.label}
					<i class="icon-[ph--x] size-5"></i>
				</button>
			{/each}

			{#if eventsStore.hasDateFilter && dateLabel}
				<button
					type="button"
					class="btn active min-w-fit shrink-0 gap-2 tracking-tight whitespace-nowrap sm:tracking-normal"
					data-testid="events-no-results-chip-date"
					aria-label="Entfernen"
					onclick={() => eventsStore.clearDateFilter()}
				>
					{dateLabel}
					<i class="icon-[ph--x] size-5"></i>
				</button>
			{/if}

			{#if eventsStore.hasAttendanceModeFilter && attendanceLabel}
				<button
					type="button"
					class="btn active min-w-fit shrink-0 gap-2 tracking-tight whitespace-nowrap sm:tracking-normal"
					data-testid="events-no-results-chip-attendance"
					aria-label="Entfernen"
					onclick={() => eventsStore.handleAttendanceModeChange(null)}
				>
					{attendanceLabel}
					<i class="icon-[ph--x] size-5"></i>
				</button>
			{/if}
		</div>
	{/if}

	{#if eventsStore.hasLocationFilter}
		<div class="flex flex-col items-center gap-2" data-testid="events-no-results-radius">
			<p class="text-base-content/60 text-center text-sm">Möchtest du den Radius erweitern?</p>
			<div class="flex flex-wrap items-center justify-center gap-2">
				{#if locationLabel}
					<span class="text-base-content/60 text-sm" data-testid="events-no-results-location">
						{locationLabel}
					</span>
				{/if}
				<select class="select w-fit" data-testid="events-no-results-radius-select" value={selectedDistance} onchange={onRadiusChange}>
					<option value="">Überall</option>
					{#each ALLOWED_DISTANCE_VALUES as value (value)}
						<option {value}>{value} km Radius</option>
					{/each}
				</select>
			</div>
		</div>
	{/if}
</div>

{#if showWiderRadiusResults && widerRadiusFallback}
	<section class="flex w-full flex-col gap-3 pb-4" data-testid="events-wider-radius-results">
		<div class="flex flex-col items-center gap-1 pt-2">
			<h2 class="text-base-content text-center text-base font-medium" data-testid="events-wider-radius-label">
				Nachfolgend Events im Radius von {widerRadiusFallback.distance} km
			</h2>
			{#if widerRadiusFallback.totalEvents <= 10}
				<p class="text-base-content/60 text-center text-sm" data-testid="events-wider-radius-few">
					Nur wenige Treffer in einem größeren Radius.
				</p>
			{/if}
		</div>

		<div class="grid gap-4 min-[920px]:grid-cols-2">
			{#each widerRadiusFallback.events as event (event.id)}
				<div class="h-full min-w-0">
					<EventCard {event} />
				</div>
			{/each}
		</div>
	</section>
{/if}
