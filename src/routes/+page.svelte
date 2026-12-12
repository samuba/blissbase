<script lang="ts">
	import EventCard from "#lib/components/EventCard.svelte";
	import CreateCta from "#lib/components/CreateCta.svelte";
	import CrossPromoFooter from "#lib/components/CrossPromoFooter.svelte";
	import EventsNoResults from "#lib/components/EventsNoResults.svelte";
	import { routes } from "#lib/routes.ts";
	import { intersect } from "#lib/attachments/intersection.ts";
	import { eventsStore } from "#lib/eventsStore.svelte.ts";
	import HeaderControls from "#lib/components/HeaderControls.svelte";
	import { browser } from "$app/env";
	import InstallButton from "#lib/components/install-button/InstallButton.svelte";
	import { fromDate, toCalendarDate } from "@internationalized/date";
	import { addHours, DEFAULT_EVENT_TIME_ZONE, validEventTimeZone } from "#lib/common.ts";
	import { now } from "#lib/now.svelte.ts";
	import { heroMobile, heroTablet, heroDesktopUrl } from "#lib/assets/hero-images.ts";
	import { buildEventListingItems, type EventListingDividerSection } from "#lib/eventListingSections.ts";
	import { WIDER_RADIUS_EVENT_THRESHOLD } from "#lib/locationFilter.ts";
	import { offeringsNavHint } from "#lib/offeringsNavHint.svelte.ts";
	import { onDestroy, onMount } from "svelte";

	const { data } = $props();

	function isEventVisible(event: { startAt: Date; endAt?: Date | null; timezone?: string | null }) {
		const endTime = event.endAt ?? addHours(event.startAt, 4);
		const duration = endTime.getTime() - event.startAt.getTime();
		const elapsed = now.value.getTime() - event.startAt.getTime();
		if (elapsed <= duration * 0.3) return true;
		const endDate = eventsStore.pagination.endDate;
		if (!endDate) return false;
		const timeZone = validEventTimeZone(event.timezone) ?? DEFAULT_EVENT_TIME_ZONE;
		const today = toCalendarDate(fromDate(now.value, timeZone)).toString();
		return endDate < today;
	}

	const visiblePinnedEvents = $derived(eventsStore.pinnedEvents.filter((event) => isEventVisible(event)));
	const visibleEvents = $derived(
		(eventsStore.events ?? []).filter(
			(event) => isEventVisible(event) && !eventsStore.pinnedEvents.some((pinned) => pinned.id === event.id),
		),
	);
	const showListingDividers = $derived(browser && eventsStore.pagination.sortBy === `time` && eventsStore.pagination.sortOrder === `asc`);
	const listingItems = $derived(
		buildEventListingItems({
			events: visibleEvents,
			now: now.value,
			showDividers: showListingDividers,
		}),
	);

	function listingDividerLabel(section: EventListingDividerSection) {
		if (section === `tomorrow`) return `Morgen`;
		if (section === `dayAfterTomorrow`) return `Übermorgen`;
		if (section === `restOfWeek`) return `Später diese Woche`;
		if (section === `nextWeek`) return `Nächste Woche`;
		return `Später`;
	}

	let contentBeforeMenu = $state<HTMLElement | null>(null);

	// Always initialize from server data during SSR to prevent state pollution
	// On client, only initialize if store is empty (preserves navigation state)
	if (!browser || !eventsStore.hasEvents) {
		console.log("Initializing events store from server data");
		// svelte-ignore state_referenced_locally
		const d = data;
		eventsStore.initialize({
			events: d.events ?? [],
			pinnedEvents: d.pinnedEvents ?? [],
			pagination: {
				...d.pagination,
				startDate: d.pagination?.startDate ?? null,
				endDate: d.pagination?.endDate ?? null,
				extendedFromDistance: d.pagination?.extendedFromDistance ?? null,
			},
		});
	}

	$effect(() => {
		if (eventsStore.isLoading && !eventsStore.isLoadingMore) {
			document.getElementById("events-loading-spinner")?.scrollIntoView(true);
		}
	});

	onMount(() => offeringsNavHint.onHomeScroll(window.scrollY));
	onDestroy(() => offeringsNavHint.leaveHome());

	const noResultsContainerClasses = `flex flex-col justify-center gap-3 py-20`;
	const reachedEndOfList = $derived(eventsStore.loadingState === `not-loading` && !eventsStore.loadMoreFailed && !eventsStore.canLoadMore);
	const offeringsPromoHref = $derived(
		routes.offeringsList({
			location: eventsStore.pagination.plzCity ?? null,
			distance: eventsStore.pagination.distance ?? null,
			lat: eventsStore.pagination.lat ?? null,
			lng: eventsStore.pagination.lng ?? null,
		}),
	);
</script>

<svelte:window onscroll={() => offeringsNavHint.onHomeScroll(window.scrollY)} />

<div bind:this={contentBeforeMenu} class="grid w-full overflow-hidden" id="content-before-menu">
	<!-- hero image layer -->
	<div class="col-start-1 row-start-1">
		<picture>
			{#each Object.entries(heroMobile.sources) as [format, srcset] (format)}
				<source media="(max-width: 499px)" {srcset} type={`image/${format}`} />
			{/each}
			<source media="(min-width: 1100px)" srcset={heroDesktopUrl} type="image/{heroDesktopUrl.split('.').pop()}" />
			{#each Object.entries(heroTablet.sources) as [format, srcset] (format)}
				<source {srcset} type={`image/${format}`} />
			{/each}
			<img
				src={heroTablet.img.src}
				width={heroTablet.img.w}
				height={heroTablet.img.h}
				alt="Hero"
				class="h-72 w-full object-cover md:h-auto md:max-h-[550px]"
			/>
		</picture>
	</div>

	<!-- Content layer -->
	<div class="z-10 col-start-1 row-start-1 container mx-auto flex flex-col items-center justify-center gap-4 sm:w-2xl sm:gap-8">
		<div class="flex w-full flex-col items-center justify-center gap-4 px-4">
			<div class="flex items-center justify-center gap-3">
				<img src="/logo-90x90.png" alt="" class="size-12 drop-shadow-xl md:size-16 lg:size-18" data-testid="hero-logo" />

				<h1 class="text-base-100 font-brand text-4xl md:text-5xl">Blissbase</h1>
			</div>

			<div class="block pt-6 pb-5 sm:hidden sm:py-2"><InstallButton class="" /></div>

			<h2
				class="from-base-100 to-base-100 font-brand bg-gradient-to-r bg-clip-text text-center text-lg text-transparent sm:text-xl md:text-2xl"
			>
				<span class="text-yellow-400">✨</span>
				Achtsame Events in deiner Nähe
				<span class="text-yellow-400">✨</span>
			</h2>

			<div class="hidden pt-6 pb-5 sm:block sm:py-2">
				<InstallButton class="" />
			</div>
		</div>
	</div>
</div>

<div class="flex w-full flex-col items-center justify-center pb-4">
	<HeaderControls eventSources={data.eventSources} eventSourceFilter={data.eventSourceFilter} />

	<svelte:boundary>
		<div class="mx-auto mb-2 w-full max-w-5xl px-4 pt-4 sm:mb-4">
			{#if eventsStore.isLoading}
				{@render loading(true)}
			{:else if eventsStore.pagination.plzCity?.trim() && !eventsStore.pagination.lat}
				<div class="grid gap-4 min-[920px]:grid-cols-2">{@render createEventCta()}</div>

				<div class={noResultsContainerClasses}>
					<div class="flex flex-col items-center justify-center gap-3 text-center text-gray-500">
						<i class="icon-[ph--map-pin] block size-10"></i>
						<span>
							Ort <b>"{eventsStore.pagination.plzCity}"</b> nicht gefunden
						</span>
					</div>
				</div>
			{:else if eventsStore.hasEvents}
				<div class="fade-in flex w-full flex-col gap-4">
					{#if eventsStore.pagination.extendedFromDistance}
						<div
							role="status"
							class="border-primary rounded-box bg-primary/20 text-primary-content flex items-start gap-3 border px-4 py-3 sm:items-center"
							data-testid="events-extended-radius-notice"
						>
							<i class="icon-[ph--map-pin] mt-0.5 size-5 shrink-0 sm:mt-0"></i>
							<div class="flex flex-col gap-0.5">
								<p class="text-sm font-medium sm:text-base" data-testid="events-extended-radius-label">
									Keine Events im Radius von {eventsStore.pagination.extendedFromDistance} km gefunden. Der Radius wurde daher auf {eventsStore
										.pagination.distance} km erweitert.
								</p>
								{#if (eventsStore.pagination.totalEvents ?? 0) < WIDER_RADIUS_EVENT_THRESHOLD}
									<p class="text-primary-content/80 text-sm" data-testid="events-extended-radius-few">
										Auch im größeren Radius gibt es aktuell nur wenige Treffer.
									</p>
								{/if}
							</div>
						</div>
					{/if}

					<div class="grid gap-4 min-[920px]:grid-cols-2">
						{@render createEventCta()}
						{#each visiblePinnedEvents as event (event.id)}
							<div class="h-full min-w-0">
								<EventCard {event} pinned />
							</div>
						{/each}
						{#each listingItems as item, index (item.kind === `event` ? item.event.id : `divider-${index}`)}
							{#if item.kind === `divider`}
								<h2
									class="divider text-md text-base-content/40 col-span-full my-3 font-normal!"
									role="separator"
									data-testid="event-list-divider"
									data-section={item.section}
								>
									{listingDividerLabel(item.section)}
								</h2>
							{:else}
								<div class="h-full min-w-0">
									<EventCard event={item.event} />
								</div>
							{/if}
						{/each}
					</div>

					<!-- Re-observe after each page: the observer only fires on changes, so a sentinel that stays in view would never load the next page. -->
					{#key eventsStore.events.length}
						<div
							{@attach intersect({ onIntersecting: eventsStore.loadMoreEvents })}
							class="-translate-y-72"
							data-testid="events-load-more"
						></div>
					{/key}

					{#if eventsStore.isLoadingMore}
						{@render loading(false)}
					{:else if eventsStore.loadMoreFailed}
						<div role="alert" class="flex flex-col items-center gap-3 py-10 text-center" data-testid="events-load-more-error">
							<p class="text-base-content/70">Fehler beim laden weiterer Events.</p>
							<button type="button" class="btn" onclick={() => eventsStore.loadMoreEvents()} data-testid="events-load-more-retry">
								<i class="icon-[ph--arrow-clockwise] size-5"></i>
								Erneut versuchen
							</button>
						</div>
					{:else if reachedEndOfList}
						{@render noResults(true)}
					{/if}
				</div>
			{:else}
				<div class="grid gap-4 min-[920px]:grid-cols-2">
					{@render createEventCta()}
				</div>
				{@render noResults(false)}
			{/if}

			{#if reachedEndOfList}
				<CrossPromoFooter
					icon="icon-[ph--hand-heart]"
					title="Suchst du Einzelsessions?"
					description="Wir haben viele verschiedene Angebote!"
					href={offeringsPromoHref}
					linkLabel="Angebote anzeigen"
					testId="offerings-cross-promo"
				/>
			{/if}
		</div>

		{#snippet failed(error)}
			<div role="alert" class="alert alert-error">
				<svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6 shrink-0 stroke-current" fill="none" viewBox="0 0 24 24">
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z"
					></path>
				</svg>
				<b>Fehler beim Laden der Events:</b>
				{error instanceof Error ? error.message : String(error)}
			</div>
		{/snippet}
	</svelte:boundary>
</div>

{#snippet createEventCta()}
	<CreateCta buttonText="Event hinzufügen" href={routes.newEvent()} data-testid="create-event">
		{#snippet title()}
			<i class="icon-[ph--signpost] mr-1 size-6 shrink-0"></i>
			Dein Event gehört hierher.
		{/snippet}
		{#snippet description()}
			Ob Workshop, Treffen oder Ecstatic Dance – trag es kostenlos ein und erreiche Menschen die danach suchen.
		{/snippet}
	</CreateCta>
{/snippet}

{#snippet loading(reserveVerticalSpace: boolean)}
	<div
		class={["mb-6 flex flex-col items-center justify-center gap-2", reserveVerticalSpace ? "h-dvh" : "h-15"]}
		id="events-loading-spinner"
		role="status"
		data-testid="events-loading"
	>
		<span class="loading loading-spinner loading-xl"></span>
		<p class="">Lade...</p>
	</div>
{/snippet}

{#snippet noResults(foundSomeResultsBefore: boolean)}
	<EventsNoResults {foundSomeResultsBefore} />
{/snippet}
