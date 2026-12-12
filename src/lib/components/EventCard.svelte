<script lang="ts">
	import { browser } from "$app/env";
	import type { UiEvent } from "#lib/server/events.ts";
	import { addHours, formatAddress, formatEventSchedule } from "#lib/common.ts";
	import { resolve } from "$app/paths";
	import RandomPlaceholderImg from "./RandomPlaceholderImg.svelte";
	import FavoriteButton from "./FavoriteButton.svelte";
	import { now } from "#lib/now.svelte.ts";
	import { localeStore } from "../../locales/localeStore.svelte";
	import { showEventDetailsDialog } from "../../routes/EventDetailsDialog.svelte";
	import { labelsForTagSlugs } from "#lib/eventCategories.ts";
	import { editorsPickBadge, isEditorsPickActive } from "#lib/editorsPick.ts";

	const {
		event,
		pinned = false,
		class: className,
		onAddFavorite,
		onRemoveFavorite,
	}: {
		event: UiEvent;
		pinned?: boolean;
		class?: string;
		onAddFavorite?: (eventId: number) => void | undefined;
		onRemoveFavorite?: (eventId: number) => void | undefined;
	} = $props();

	const schedule = $derived(formatEventSchedule({
		startAt: event.startAt,
		endAt: event.endAt,
		timezone: event.timezone,
		locale: localeStore.locale,
		excludeCurrentYear: true,
	}));

	let imageLoadError = $state(false);
	const imageUrl = $derived(event.imageUrls?.[0]);
	const showEditorsPick = $derived(pinned || isEditorsPickActive(event, now.value));
	const hasHeader = $derived(showEditorsPick || Boolean(event.spotlight));

	const isPast = $derived((event.endAt ?? addHours(event.startAt, 4)) < now.value);
	const isOngoing = $derived(event.startAt < now.value && (event.endAt ?? addHours(event.startAt, 4) > now.value));

	function handleClick(e: MouseEvent) {
		e.preventDefault();
		showEventDetailsDialog(event);
	}

	const tags = $derived(labelsForTagSlugs(event.tagSlugs));

	function trackTagsOverflow(tags: string[]) {
		return (node: HTMLDivElement) => {
			const fits = () => node.scrollHeight <= node.clientHeight + 1;
			const update = () => {
				const tagEls = [...node.children].slice(0, -1) as HTMLElement[];
				const ellipsisEl = node.lastElementChild as HTMLElement | null;
				if (!ellipsisEl || !tags.length) return;

				for (const el of tagEls) el.hidden = false;
				ellipsisEl.hidden = true;
				if (fits()) return;

				ellipsisEl.hidden = false;
				for (let i = tagEls.length - 1; i >= 0 && !fits(); i--) {
					tagEls[i].hidden = true;
				}
			};

			const resizeObserver = new ResizeObserver(update);
			resizeObserver.observe(node);
			requestAnimationFrame(update);

			return () => resizeObserver.disconnect();
		};
	}

	/**
	 * Below sm: tall portraits and near-square (≤10% from 1:1) object-contain within
	 * max-h-72 (full image, letterbox, no grow); other landscapes keep cover.
	 * sm+: portrait ≤15% vertical crop (may grow card ≤20% past text/equal-height base);
	 * landscape ≤60% horizontal crop; else cover fills.
	 */
	function fitImageCrop(node: HTMLImageElement) {
		const column = node.closest(`[data-event-image-column]`) as HTMLElement | null;
		if (!column) return;

		const body = column.parentElement?.querySelector(`[data-event-card-body]`) as HTMLElement | null;
		const desktop = window.matchMedia(`(min-width: 640px)`);
		const squareSlack = 0.1;
		let sized = false;
		let baseH = 0;

		const contentHeight = (el: HTMLElement) => {
			const cs = getComputedStyle(el);
			const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
			const gap = parseFloat(cs.rowGap || cs.gap) || 0;
			let kids = 0;
			for (const kid of el.children) kids += (kid as HTMLElement).offsetHeight;
			return pad + kids + gap * Math.max(0, el.children.length - 1);
		};

		const nearSquare = (width: number, height: number) => {
			const ratio = width / height;
			return ratio >= 1 - squareSlack && ratio <= 1 + squareSlack;
		};

		const apply = (width = ``, height = ``) => {
			const maxWidth = width ? `none` : ``;
			if (node.style.width === width && node.style.height === height && node.style.maxWidth === maxWidth) return;
			node.style.width = width;
			node.style.height = height;
			node.style.maxWidth = maxWidth;
			sized = Boolean(width);
		};

		const setMinHeight = (value: string) => {
			if (column.style.minHeight === value) return;
			column.style.minHeight = value;
		};

		const setObjectFit = (contain: boolean) => {
			if (node.classList.contains(`object-contain`) === contain && node.classList.contains(`object-cover`) === !contain) return;
			node.classList.toggle(`object-contain`, contain);
			node.classList.toggle(`object-cover`, !contain);
		};

		const update = () => {
			const { naturalWidth, naturalHeight } = node;
			if (!naturalWidth || !naturalHeight) return;

			if (!desktop.matches) {
				// Tall or near-square → contain (full image); other landscapes → cover
				setObjectFit(naturalHeight > naturalWidth || nearSquare(naturalWidth, naturalHeight));
				if (sized) apply();
				setMinHeight(``);
				baseH = 0;
				return;
			}

			setObjectFit(false);

			const w = column.clientWidth;
			const h = column.clientHeight;
			if (!w || !h) return;

			if (naturalHeight > naturalWidth) {
				const contentH = body ? contentHeight(body) : 0;
				if (!column.style.minHeight) baseH = Math.max(contentH, h);
				else baseH = Math.max(baseH, contentH);

				const fullH = w * (naturalHeight / naturalWidth);
				const neededH = fullH * 0.85;
				const maxH = baseH * 1.2;
				const targetH = Math.min(Math.max(baseH, neededH), maxH);
				setMinHeight(targetH > baseH + 0.5 ? `${targetH}px` : ``);

				const effectiveH = Math.max(h, targetH);
				if (effectiveH >= fullH * 0.85) {
					if (sized) apply();
					return;
				}
				const sizedH = effectiveH / 0.85;
				apply(`${sizedH * (naturalWidth / naturalHeight)}px`, `${sizedH}px`);
				return;
			}

			setMinHeight(``);
			baseH = 0;

			if (naturalWidth > naturalHeight) {
				const fullW = h * (naturalWidth / naturalHeight);
				if (w >= fullW * 0.4) {
					if (sized) apply();
					return;
				}
				const sizedW = w / 0.4;
				apply(`${sizedW}px`, `${sizedW * (naturalHeight / naturalWidth)}px`);
				return;
			}

			if (sized) apply();
		};

		const resizeObserver = new ResizeObserver(update);
		resizeObserver.observe(column);
		if (body) resizeObserver.observe(body);
		node.addEventListener(`load`, update);
		if (node.complete) update();

		return () => {
			resizeObserver.disconnect();
			node.removeEventListener(`load`, update);
			apply();
			setMinHeight(``);
			setObjectFit(false);
		};
	}
</script>

<a
	href={resolve("/[slug]", { slug: event.slug })}
	class="block w-full cursor-pointer sm:h-full"
	data-sveltekit-preload-data="false"
	onclick={handleClick}
>
	<article
		class={[
			`card bg-base-100 fade-out-0 flex w-full flex-col rounded-lg transition-all hover:-translate-y-1 sm:h-full`,
			showEditorsPick
				? [`ring-primary ring-2`, `shadow-[0_0_40px_color-mix(in_oklab,var(--color-primary)_70%,transparent)]`]
				: event.spotlight
					? [`ring-primary/60 ring-1`, `shadow-[0_0_30px_color-mix(in_oklab,var(--color-primary)_40%,transparent)]`]
					: `shadow-sm hover:shadow-md`,
			className,
		]}
		data-event-id={event.id}
		data-testid="event-card"
	>
		{#if showEditorsPick}
			<div
				class="from-primary text-primary-content to-primary flex w-full items-center justify-center gap-1.5 rounded-t-lg bg-linear-to-r via-yellow-200 px-3 py-1.5 text-[0.65rem] font-bold tracking-wider uppercase"
				data-testid="editors-pick-badge"
			>
				<i class="icon-[ph--star-fill] size-3.5"></i>
				{editorsPickBadge({ badgeDe: event.editorsPickBadgeDe, badgeEn: event.editorsPickBadgeEn, locale: localeStore.locale })}
			</div>
		{:else if event.spotlight}
			<div
				class="bg-primary/60 text-primary-content w-full rounded-t-lg px-3 py-1.5 text-center text-[0.65rem] font-semibold tracking-wider uppercase"
			>
				Empfohlener Event
			</div>
		{/if}
		<div class="flex min-w-0 flex-1 flex-col sm:flex-row">
			<div
				class={[
					`from-base-200/50 to-base-300 relative min-w-32 bg-gradient-to-br bg-cover bg-center sm:w-42 sm:shrink-0 sm:overflow-hidden sm:rounded-tr-none sm:rounded-bl-lg`,
					hasHeader ? `rounded-t-none sm:rounded-tl-none` : `rounded-t-lg sm:rounded-tl-lg`,
				]}
				data-event-image-column
			>
				<FavoriteButton eventId={event.id} class="absolute right-2 bottom-2 z-5" {onAddFavorite} {onRemoveFavorite} />

				{#if imageUrl}
					<div
						class={[
							`h-full w-full bg-cover bg-center sm:absolute sm:inset-0`,
							hasHeader ? `rounded-t-none sm:rounded-tl-none` : `rounded-t-lg sm:rounded-tl-lg`,
						]}
						style="background-image: url({imageUrl})"
					>
						<figure
							class={[
								`flex h-full w-full items-center justify-center overflow-hidden backdrop-blur-md backdrop-brightness-85 sm:rounded-tr-none sm:rounded-bl-lg`,
								hasHeader ? `rounded-t-none sm:rounded-tl-none` : `rounded-t-lg sm:rounded-tl-lg`,
							]}
						>
							<img
								src={imageUrl}
								alt="illustration for event: {event.name}"
								class="block h-full max-h-72 w-full object-cover sm:max-h-none"
								{@attach fitImageCrop}
								onerror={() => (imageLoadError = true)}
							/>
						</figure>
					</div>
				{:else}
					<RandomPlaceholderImg
						seed={event.name}
						class={[
							`h-full max-h-38 sm:absolute sm:inset-0 sm:max-h-none sm:scale-170 sm:rounded-tr-none sm:rounded-bl-lg`,
							hasHeader ? `rounded-t-none sm:rounded-tl-none` : `rounded-t-lg sm:rounded-tl-lg`,
						]}
					/>
				{/if}
			</div>

			<div class="card-body flex min-w-0 flex-1 flex-col gap-2 pt-4.5 md:pt-6" data-event-card-body>
				<h3 class="card-title min-w-0 items-start leading-snug tracking-tight" data-testid="event-card-title">
					<span class="line-clamp-3 min-w-0 wrap-break-word" title={event.name}>{event.name}</span>

					{#if event.soldOut}
						<span class="badge badge-sm badge-ghost shrink-0">Ausgebucht</span>
					{/if}
				</h3>

				<div class="flex flex-wrap items-center gap-1">
					<div class="flex flex-wrap items-center gap-1">
						<i class="icon-[ph--calendar-dots] size-4 min-w-4"></i>
						<span>
							{schedule.date}
							{#if browser && schedule.differsFromDevice}
								<small data-testid="venue-time-hint" class="text-base-content/65 text-xs font-normal">Ortszeit des Events</small>
							{/if}
						</span>
						{#if schedule.time}
							<i class="icon-[ph--clock] ml-2 inline-block size-4 min-w-4"></i>
							<span>
								{schedule.time}
							</span>
						{/if}
					</div>

					{#if isPast}
						<div class="badge badge-secondary badge-sm ml-2">Vorbei</div>
					{:else if isOngoing}
						<div class="badge badge-ghost badge-sm ml-2">
							<div class="bg-success h-2 w-2 rounded-full"></div>
							Läuft
						</div>
					{/if}
				</div>

				{#if event.attendanceMode === "online"}
					<div class="flex items-center gap-1.5 text-sm">
						<i class="icon-[ph--globe] size-4 min-w-4"></i>
						<span class="leading-tight">Online</span>
					</div>
				{:else if event.address?.length}
					<div class="flex items-center gap-1.5 text-sm">
						<div class="flex items-center gap-1">
							{#if event.attendanceMode === "offline+online"}
								<i class="icon-[ph--globe] size-4 min-w-4"></i>
							{/if}
							<i class="icon-[ph--map-pin] size-4 min-w-4"></i>
						</div>

						<div class="min-w-0 leading-tight">
							{#if event.distanceKm}
								<span class="font-medium">
									{event.distanceKm} km entfernt
								</span>
							{/if}
							<div title={event.address?.join(", ")} class="truncate">
								{formatAddress(event.address)}
							</div>
						</div>
					</div>
				{/if}

				{#if tags.length}
					<div class="mt-1 flex max-h-11 flex-wrap gap-1 overflow-hidden text-xs" title={tags.join(`, `)} {@attach trackTagsOverflow(tags)}>
						{#each tags as tag (tag)}
							<span class="badge badge-sm badge-ghost">{tag}</span>
						{/each}
						<span class="badge badge-sm badge-ghost" hidden aria-hidden="true">...</span>
					</div>
				{/if}
			</div>
		</div>
	</article>
</a>
