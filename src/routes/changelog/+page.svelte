<script lang="ts">
	/* @wc-include */
	import { changelogEntries, formatChangelogDate } from "#lib/changelog.ts";
	import { routes } from "#lib/routes.ts";
	import { localeStore } from "../../locales/localeStore.svelte";
</script>

<div class="mx-auto w-full max-w-2xl px-4 py-4 md:py-0 md:pb-6" data-testid="changelog-page">
	<div class="flex flex-col gap-4">
		<div class="card bg-base-100 p-6 shadow">
			<h1 class="text-2xl font-semibold">Was ist neu</h1>
			<p class="text-base-content/75 mt-2">Kurze Einblicke in das, was sich bei Blissbase zuletzt geändert hat.</p>

			<div class="mt-6 space-y-6">
				{#each changelogEntries as entry (entry.date)}
					<section>
						<h2 class="text-sm font-semibold">
							{formatChangelogDate({ date: entry.date, locale: localeStore.longLocale })}
						</h2>
						<ul class="text-base-content/80 mt-3 list-disc space-y-1.5 pl-5">
							{#each entry.items as item (item)}
								<li>{item}</li>
							{/each}
						</ul>
					</section>
				{/each}
			</div>
		</div>

		<div class="flex justify-center pt-2">
			<a href={routes.faq()} class="btn btn-sm">
				<i class="icon-[ph--arrow-left] size-5"></i>
				Zur FAQ
			</a>
		</div>
	</div>
</div>
