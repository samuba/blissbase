// @ts-check
import { adapter as svelte, svelteKitDefaultHeuristic } from "@wuchale/svelte"
import { adapter as js } from 'wuchale/adapter-vanilla'
import { defineConfig } from "wuchale"
import { generateText } from 'ai';
import 'varlock/auto-load';

export default defineConfig({
    // first locale is the source locale
    locales: ['de', 'en'],
    adapters: {
        main: svelte({
            loader: 'sveltekit',
            heuristic: (txt, file) => {
                if (txt.path.some((scope) => scope.type === `attribute` && scope.name === `placeholder`)) {
                    return `message`
                }
                return svelteKitDefaultHeuristic(txt, file)
            },
        }),
        js: js({
            loader: 'vite',
            files: [
                'src/**/+{page,layout}.{js,ts}',
                'src/**/+{page,layout}.server.{js,ts}',
                'src/lib/components/tabsNav.ts',
                'src/lib/eventCategories.ts'
            ],
        })
    },
    ai: {
        name: "muse-ember",
        group: {},
        batchSize: 50,
        parallel: 3,
        translate: async (messages, instruction) => {
            console.time('translation took');
            const { text } = await generateText({
                model: `meta/muse-ember-1.1`,
                reasoning: `low`,
                system: `${instruction}\n\nGlossary: the noun "Angebot" is "offering" and "Angebote" is "offerings". Never translate those nouns as "deal", "deals", "offer", "offers", "listing", or "listings".`,
                prompt: messages,
            })
            console.timeEnd('translation took');
            return text
        }
      },
})
