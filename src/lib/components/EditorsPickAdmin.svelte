<script lang="ts">
	import { getEditorsPick, saveEditorsPick } from "#lib/rpc/admin.remote.ts";
	import { eventCategories } from "#lib/eventCategories.ts";
	import { EDITORS_PICK_DEFAULT_BADGE, editorsPickProblem, type EditorsPick } from "#lib/editorsPick.ts";
	import { eventsStore } from "#lib/eventsStore.svelte.ts";

	const { eventId, pick }: { eventId: number; pick: EditorsPick | null } = $props();

	// svelte-ignore state_referenced_locally
	const form = $state({
		enabled: Boolean(pick),
		startsAt: toDateTimeLocal(pick?.startsAt),
		endsAt: toDateTimeLocal(pick?.endsAt),
		radius: pick?.radius ?? true,
		categorySlugs: [...(pick?.categorySlugs ?? [])],
		keywords: pick?.keywords.join(`, `) ?? ``,
		badgeDe: pick?.badgeDe ?? ``,
		badgeEn: pick?.badgeEn ?? ``,
	});
	let saveState = $state<`idle` | `saved` | `failed`>(`idle`);

	const nextPick: EditorsPick | null = $derived(
		form.enabled
			? {
					startsAt: toIso(form.startsAt),
					endsAt: toIso(form.endsAt),
					radius: form.radius,
					categorySlugs: form.categorySlugs,
					keywords: form.keywords
						.split(`,`)
						.map((keyword) => keyword.trim())
						.filter(Boolean),
					badgeDe: form.badgeDe.trim() || null,
					badgeEn: form.badgeEn.trim() || null,
				}
			: null,
	);
	const problem = $derived(nextPick && editorsPickProblem(nextPick));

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
</script>

<fieldset class="fieldset rounded-box border-base-300 border p-4" data-testid="editors-pick-admin">
	<legend class="fieldset-legend">
		<i class="icon-[ph--star-fill] text-primary size-4"></i>
		Editor’s Pick
	</legend>

	<label class="label text-base-content">
		<input type="checkbox" class="toggle toggle-primary" bind:checked={form.enabled} data-testid="editors-pick-enabled" />
		Oben in der Suche anpinnen
	</label>

	{#if form.enabled}
		<div class="grid gap-2 sm:grid-cols-2">
			<label class="flex flex-col gap-1">
				<span class="label">Start (optional)</span>
				<input type="datetime-local" class="input w-full" bind:value={form.startsAt} />
			</label>
			<label class="flex flex-col gap-1">
				<span class="label">Ende (optional)</span>
				<input type="datetime-local" class="input w-full" bind:value={form.endsAt} />
			</label>
		</div>

		<label class="label text-base-content mt-2">
			<input type="checkbox" class="checkbox checkbox-sm" bind:checked={form.radius} data-testid="editors-pick-radius" />
			Anpinnen, wenn das Event im Suchradius liegt
		</label>

		<span class="label mt-2">Anpinnen bei diesen Kategorien</span>
		<div class="flex flex-wrap gap-1">
			{#each eventCategories as category (category.slug)}
				<label class={[`badge cursor-pointer`, form.categorySlugs.includes(category.slug) ? `badge-primary` : `badge-ghost`]}>
					<input type="checkbox" class="hidden" value={category.slug} bind:group={form.categorySlugs} />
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
				bind:value={form.keywords}
				data-testid="editors-pick-keywords"
			/>
		</label>

		<div class="mt-2 grid gap-2 sm:grid-cols-2">
			<label class="flex flex-col gap-1">
				<span class="label">Badge DE</span>
				<input type="text" class="input w-full" placeholder={EDITORS_PICK_DEFAULT_BADGE.de} bind:value={form.badgeDe} />
			</label>
			<label class="flex flex-col gap-1">
				<span class="label">Badge EN</span>
				<input type="text" class="input w-full" placeholder={EDITORS_PICK_DEFAULT_BADGE.en} bind:value={form.badgeEn} />
			</label>
		</div>
	{/if}

	{#if problem === `no-rules`}
		<p class="text-warning text-sm" data-testid="editors-pick-problem">
			Wähle mindestens eine Regel: Suchradius, Kategorie oder Suchbegriff.
		</p>
	{:else if problem === `ends-before-start`}
		<p class="text-warning text-sm" data-testid="editors-pick-problem">Das Ende darf nicht vor dem Start liegen.</p>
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
