<script lang="ts">
	import { getEditorsPick, saveEditorsPick } from "#lib/rpc/admin.remote.ts";
	import { eventCategories } from "#lib/eventCategories.ts";
	import { EDITORS_PICK_DEFAULT_BADGE, editorsPickProblem, type EditorsPick } from "#lib/editorsPick.ts";
	import { eventsStore } from "#lib/eventsStore.svelte.ts";
	import { localeStore } from "../../locales/localeStore.svelte";

	const { eventId, pick }: { eventId: number; pick: EditorsPick | null } = $props();

	let enabled = $derived(Boolean(pick));
	let startsAt = $derived(toDateTimeLocal(pick?.startsAt));
	let endsAt = $derived(toDateTimeLocal(pick?.endsAt));
	let radius = $derived(pick?.radius ?? true);
	let categorySlugs = $derived([...(pick?.categorySlugs ?? [])]);
	let keywords = $derived(pick?.keywords.join(`, `) ?? ``);
	let badgeDe = $derived(pick?.badgeDe ?? ``);
	let badgeEn = $derived(pick?.badgeEn ?? ``);
	let saveState = $state<`idle` | `saved` | `failed`>(`idle`);

	const nextPick: EditorsPick | null = $derived(
		enabled
			? {
					startsAt: toIso(startsAt),
					endsAt: toIso(endsAt),
					radius,
					categorySlugs,
					keywords: keywords
						.split(`,`)
						.map((keyword) => keyword.trim())
						.filter(Boolean),
					badgeDe: badgeDe.trim() || null,
					badgeEn: badgeEn.trim() || null,
				}
			: null,
	);
	const problem = $derived(nextPick && editorsPickProblem(nextPick));
	const selectedCategoryLabels = $derived(
		eventCategories
			.filter((category) => categorySlugs.includes(category.slug))
			.map((category) => category.label)
			.join(`, `),
	);
	const formattedKeywords = $derived(nextPick?.keywords.map((keyword) => `„${keyword}“`).join(`, `) ?? ``);
	const formattedStart = $derived(nextPick?.startsAt ? formatDateTime(nextPick.startsAt) : ``);
	const formattedEnd = $derived(nextPick?.endsAt ? formatDateTime(nextPick.endsAt) : ``);

	async function save() {
		saveState = `idle`;
		try {
			await saveEditorsPick({ eventId, editorsPick: nextPick }).updates(getEditorsPick({ eventId }));
			saveState = `saved`;
			if (eventsStore.hasEvents) eventsStore.refresh().catch(console.error);
		} catch (error) {
			console.error(error);
			saveState = `failed`;
		}
	}

	function toDateTimeLocal(iso: string | null | undefined) {
		if (!iso) return ``;
		const date = new Date(iso);
		return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
	}

	function toIso(dateTimeLocal: string) {
		return dateTimeLocal ? new Date(dateTimeLocal).toISOString() : null;
	}

	function formatDateTime(iso: string) {
		return new Date(iso).toLocaleString(localeStore.locale === `en` ? `en-GB` : `de-DE`, {
			dateStyle: `medium`,
			timeStyle: `short`,
		});
	}
</script>

<fieldset class="fieldset rounded-box border-base-300 border p-4" data-testid="editors-pick-admin">
	<legend class="fieldset-legend">
		<i class="icon-[ph--star-fill] text-primary size-4"></i>
		Editor’s Pick
	</legend>

	<label class="label text-base-content">
		<input type="checkbox" class="toggle toggle-primary" bind:checked={enabled} data-testid="editors-pick-enabled" />
		Oben in der Suche anpinnen
	</label>

	{#if enabled}
		<div class="grid gap-2 sm:grid-cols-2">
			<label class="flex flex-col gap-1">
				<span class="label">Start (optional)</span>
				<input type="datetime-local" class="input w-full" bind:value={startsAt} />
			</label>
			<label class="flex flex-col gap-1">
				<span class="label">Ende (optional)</span>
				<input type="datetime-local" class="input w-full" bind:value={endsAt} />
			</label>
		</div>

		<label class="label text-base-content mt-2">
			<input type="checkbox" class="checkbox checkbox-sm" bind:checked={radius} data-testid="editors-pick-radius" />
			Anpinnen, wenn das Event zu den Suchfiltern passt (auch ohne Suchbegriff)
		</label>

		<span class="label mt-2">Anpinnen bei diesen Kategorien</span>
		<div class="flex flex-wrap gap-1">
			{#each eventCategories as category (category.slug)}
				<label class={[`badge cursor-pointer`, categorySlugs.includes(category.slug) ? `badge-primary` : `badge-ghost`]}>
					<input type="checkbox" class="hidden" value={category.slug} bind:group={categorySlugs} />
					{category.label}
				</label>
			{/each}
		</div>

		<label class="mt-2 flex flex-col gap-1">
			<span class="label">Anpinnen bei diesen Suchbegriffen (kommagetrennt)</span>
			<input
				type="text"
				class="input w-full"
				placeholder="tantra, ecstatic dance"
				bind:value={keywords}
				data-testid="editors-pick-keywords"
			/>
		</label>

		<div class="mt-2 grid gap-2 sm:grid-cols-2">
			<label class="flex flex-col gap-1">
				<span class="label">Badge DE</span>
				<input type="text" class="input w-full" placeholder={EDITORS_PICK_DEFAULT_BADGE.de} bind:value={badgeDe} />
			</label>
			<label class="flex flex-col gap-1">
				<span class="label">Badge EN</span>
				<input type="text" class="input w-full" placeholder={EDITORS_PICK_DEFAULT_BADGE.en} bind:value={badgeEn} />
			</label>
		</div>
	{/if}

	{#if problem === `no-rules`}
		<p class="text-warning text-sm" data-testid="editors-pick-problem">
			Wähle mindestens eine Regel: Suchradius, Kategorie oder Suchbegriff.
		</p>
	{:else if problem === `ends-before-start`}
		<p class="text-warning text-sm" data-testid="editors-pick-problem">Das Ende darf nicht vor dem Start liegen.</p>
	{:else if !enabled}
		<p class="text-base-content/70 mt-2 text-sm" data-testid="editors-pick-summary">Wird nicht oben angepinnt.</p>
	{:else}
		<p class="text-base-content/70 mt-2 text-sm" data-testid="editors-pick-summary">
			{#if radius && selectedCategoryLabels && formattedKeywords}
				Wird im Suchradius (oder ohne Ortsfilter) oben angepinnt, wenn das Event zu den Suchfiltern passt oder nach
				{selectedCategoryLabels} bzw. {formattedKeywords} gesucht wird.
			{:else if radius && selectedCategoryLabels}
				Wird im Suchradius (oder ohne Ortsfilter) oben angepinnt, wenn das Event zu den Suchfiltern passt oder nach
				{selectedCategoryLabels} gesucht wird.
			{:else if radius && formattedKeywords}
				Wird im Suchradius (oder ohne Ortsfilter) oben angepinnt, wenn das Event zu den Suchfiltern passt oder nach
				{formattedKeywords} gesucht wird.
			{:else if radius}
				Wird im Suchradius (oder ohne Ortsfilter) oben angepinnt, wenn das Event zu den Suchfiltern passt.
			{:else if selectedCategoryLabels && formattedKeywords}
				Wird im Suchradius (oder ohne Ortsfilter) oben angepinnt, wenn nach {selectedCategoryLabels} oder {formattedKeywords}
				gesucht wird.
			{:else if selectedCategoryLabels}
				Wird im Suchradius (oder ohne Ortsfilter) oben angepinnt, wenn nach {selectedCategoryLabels} gesucht wird.
			{:else if formattedKeywords}
				Wird im Suchradius (oder ohne Ortsfilter) oben angepinnt, wenn nach {formattedKeywords} gesucht wird.
			{/if}
			{#if formattedStart && formattedEnd}
				Aktiv vom {formattedStart} bis {formattedEnd}.
			{:else if formattedStart}
				Aktiv ab {formattedStart}.
			{:else if formattedEnd}
				Aktiv bis {formattedEnd}.
			{/if}
		</p>
	{/if}

	<div class="mt-3 flex items-center gap-3">
		<button
			type="button"
			class="btn btn-sm"
			onclick={save}
			disabled={saveEditorsPick.pending > 0 || Boolean(problem)}
			data-testid="editors-pick-save"
		>
			{#if saveEditorsPick.pending}
				<span class="loading loading-spinner loading-xs"></span>
			{/if}
			Speichern
		</button>
		{#if saveState === `saved`}
			<span class="text-success text-sm" role="status">Gespeichert</span>
		{:else if saveState === `failed`}
			<span class="text-error text-sm" role="alert">Speichern fehlgeschlagen</span>
		{/if}
	</div>
</fieldset>
