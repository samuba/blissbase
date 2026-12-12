/**
 * Main script to orchestrate scraping from multiple sources (Tribehaus, Heilnetz, SeiJetzt, ...)
 * and store the results in a postgres database using Drizzle ORM.
 *
 * Requires Bun, for network requests and file system operations.
 * Usage: 
 * bun run scripts/scrape-websites.ts [source] [--clean] [--exclude source,...] [--log-dir dir]
 * 
 * Examples:
 * bun run scripts/scrape-websites.ts                    # Scrape all sources
 * bun run scripts/scrape-websites.ts tribehaus              # Scrape only tribehaus
 * bun run scripts/scrape-websites.ts --clean            # Clear all sources and scrape all
 * bun run scripts/scrape-websites.ts tribehaus --clean      # Clear tribehaus and scrape tribehaus
 * bun run scripts/scrape-websites.ts --exclude yogabarn # Scrape all except yogabarn
 * 
 * The '--clean' flag deletes existing events from sources that scraped successfully this run.
 * The '--exclude' flag skips one or more sources (comma-separated, repeatable).
 * Per-source console output is teed to scrape-logs/<source>.log (override with --log-dir).
 * The '--dry-run' flag scrapes and runs health checks (see scrape-health.ts) without touching the events table.
 * The '--write-baseline' flag stores field fill rates of healthy sources in scrape-health-baseline.json.
 * Sites failing health checks are not written to the DB, and the run exits non-zero.
 */

import type { InsertEvent, ScrapedEvent } from '../src/lib/types.ts';
import { db, s, upsertEvents } from '../src/lib/server/db.script.ts';
import { generateSlug } from '../src/lib/common.ts';
import { fillMissingEventAttributes } from './fillScrapedEventAttributes.ts';
import { and, eq, gte, inArray, notInArray, or, sql } from 'drizzle-orm';
import { format } from 'util';
import { AsyncLocalStorage } from 'async_hooks';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync, type WriteStream } from 'fs';
import { join } from 'path';
import { cleanProseHtml, customFetch } from './common.ts';
import { toCalendarDate, fromDate, getLocalTimeZone } from '@internationalized/date';
import { WEBSITE_SCRAPER_CONFIG, WebsiteScrapeSourceName } from '../src/lib/commonWithScripts.ts';
import { resolveWebsiteScrapePlan } from './website-scrape-plan.ts';
import { emptyScrapeExitCode, evaluateScrapeHealth, formatFillRates, formatScrapeHealthLine, type ScrapeHealth, type ScrapeHealthBaseline } from './scrape-health.ts';
import * as assets from '../src/lib/assets.ts';
import { resizeCoverImage } from '../src/lib/imageProcessing.ts';
import { matchesBlackListWords, matchesWhiteListWords, whiteListSources } from '../src/whitelistWords.ts';
import { unlistReasons } from '../src/lib/unlistReasons.ts';
import { ensureSourceOrigins, mergeSourceOrigins } from '../src/lib/server/eventSourceOrigins.ts';
import { planStaleSourceCleanup } from '../src/lib/server/staleSourceCleanup.ts';
import { imageCacheMapKey, loadImageCacheByKeys, lookupImageCacheRows, stableImageCacheOriginalUrl } from './imageCacheLookup.ts';

const scrapeLogContext = new AsyncLocalStorage<WriteStream>();
const errorsLoggedByStream = new WeakMap<WriteStream, number>();
let consolePatchedForScrapeLogs = false;
const BASELINE_PATH = join(import.meta.dir, `scrape-health-baseline.json`);

/** Tees console output to the active per-source log file while keeping stdout/stderr as-is. */
function patchConsoleForScrapeLogs() {
    if (consolePatchedForScrapeLogs) return;
    consolePatchedForScrapeLogs = true;

    for (const method of [`log`, `info`, `warn`, `error`, `debug`] as const) {
        const original = console[method].bind(console);
        console[method] = (...args: unknown[]) => {
            original(...args);
            const stream = scrapeLogContext.getStore();
            if (!stream) return;
            stream.write(`${format(...args)}\n`);
            if (method === `error`) errorsLoggedByStream.set(stream, (errorsLoggedByStream.get(stream) ?? 0) + 1);
        };
    }
}

async function endWriteStream(stream: WriteStream) {
    await new Promise<void>((resolve, reject) => {
        stream.end((error) => error ? reject(error) : resolve());
    });
}

/**
 * Dynamically scrapes a single source using its corresponding scraper.
 * Console output is teed into `{logDir}/{source}.log` for CI step dumps.
 */
function writeSourceStatus({ logDir, source, ok }: { logDir: string; source: string; ok: boolean }) {
    writeFileSync(join(logDir, `${source}.status`), ok ? `ok\n` : `fail\n`);
}

function readBaseline(): ScrapeHealthBaseline {
    if (!existsSync(BASELINE_PATH)) return {};
    return JSON.parse(readFileSync(BASELINE_PATH, `utf8`));
}

function sortKeys<T extends Record<string, unknown>>(obj: T) {
    return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
}

async function scrapeSource({ source, logDir, baseline }: { source: string; logDir: string; baseline: ScrapeHealthBaseline }): Promise<ScrapeHealth> {
    mkdirSync(logDir, { recursive: true });
    const logPath = join(logDir, `${source}.log`);
    const stream = createWriteStream(logPath, { flags: `w` });
    stream.write(`=== ${source} @ ${new Date().toISOString()} ===\n`);

    try {
        const health = await scrapeLogContext.run(stream, async () => {
            console.log(`Scraping ${source}...`);

            try {
                const config = WEBSITE_SCRAPER_CONFIG[source as keyof typeof WEBSITE_SCRAPER_CONFIG];
                if (!config) {
                    throw new Error(`Unknown source: ${source}`);
                }

                const ScraperClass = (await import(config.module)).WebsiteScraper;
                if (!ScraperClass) {
                    throw new Error(`WebsiteScraper class not found in ${config.module}`);
                }
                const scraped = await new ScraperClass().scrapeWebsite();
                console.log(` -> Found ${scraped.length} events in ${source}`);

                const health = evaluateScrapeHealth({ source, events: scraped, baseline: baseline[source] });
                health.errorsLogged = errorsLoggedByStream.get(stream) ?? 0;
                console.log(` -> Field fill rates: ${formatFillRates(health.fillRates)}`);
                if (!baseline[source]) console.log(` -> No coverage baseline for ${source}; run with --dry-run --write-baseline to add one`);
                console.log(` -> ${formatScrapeHealthLine(health)}`);
                return health;
            } catch (error) {
                console.error(`Error scraping ${source}:`, error);
                throw error;
            }
        });
        writeSourceStatus({ logDir, source, ok: health.ok });
        return health;
    } catch (error) {
        writeSourceStatus({ logDir, source, ok: false });
        throw error;
    } finally {
        await endWriteStream(stream);
    }
}

async function main() {
    console.log('--- Starting Website Event Scraper ---');
    patchConsoleForScrapeLogs();

    const { sources: sourcesToScrape, shouldClean, logDir, targetSource, excludedSources, dryRun, writeBaseline } = resolveWebsiteScrapePlan(process.argv.slice(2));

    if (excludedSources.length > 0) {
        console.log(`Excluding sources: ${excludedSources.join(`, `)}`);
    }

    if (targetSource) {
        console.log(`Targeting single source for scraping: ${targetSource}`);
    } else {
        console.log('No specific source specified, scraping all sources.');
    }

    if (shouldClean) {
        console.log('Clean flag detected - will delete existing events from target sources before insertion.');
    }

    console.log(`Per-source logs: ${logDir}/<source>.log`);

    if (!sourcesToScrape.length) {
        console.error(`No sources left to scrape after applying --exclude.`);
        process.exit(1);
    }

    const baseline = readBaseline();

    // --- Run Scrapers in Parallel ---
    const scrapePromises = sourcesToScrape.map(source => scrapeSource({ source, logDir, baseline }));

    // Wait for all scrapers to complete (using allSettled to not fail on first error)
    const results = await Promise.allSettled(scrapePromises);
    
    // Separate successful results from failures
    const failedSources: { source: string; error: unknown }[] = [];
    const successfulSources: string[] = [];
    const healthySites: ScrapeHealth[] = [];
    const allEvents: ScrapedEvent[] = [];
    const summaryLines: string[] = [];
    
    results.forEach((result, index) => {
        const source = sourcesToScrape[index];
        if (result.status === 'rejected') {
            failedSources.push({ source, error: result.reason });
            summaryLines.push(`FAIL ${source}: crashed: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
            console.error(`Source "${source}" failed:`, result.reason);
            return;
        }

        summaryLines.push(formatScrapeHealthLine(result.value));
        if (!result.value.ok) {
            failedSources.push({ source, error: new Error(result.value.problems.join(`; `)) });
            return;
        }

        successfulSources.push(source);
        healthySites.push(result.value);
        allEvents.push(...result.value.validEvents);
    });

    console.log(`--- Scrape health summary ---\n${summaryLines.join(`\n`)}`);
    if (process.env.GITHUB_ACTIONS) {
        for (const { source, error } of failedSources) {
            console.log(`::error title=Scrape ${source} failed::${error instanceof Error ? error.message : String(error)}`);
        }
    }

    console.log(`--- Total events scraped this run: ${allEvents.length} ---`);
    
    if (failedSources.length > 0) {
        console.warn(`--- ${failedSources.length} source(s) failed: ${failedSources.map(f => f.source).join(', ')} ---`);
    }

    if (writeBaseline) {
        for (const health of healthySites) baseline[health.source] = health.fillRates;
        writeFileSync(BASELINE_PATH, `${JSON.stringify(sortKeys(baseline), null, 4)}\n`);
        console.log(`Wrote coverage baseline for ${healthySites.map(h => h.source).join(`, `) || `no sources`} to ${BASELINE_PATH}`);
    }

    if (dryRun) {
        console.log(`--dry-run: skipping database writes.`);
        process.exit(failedSources.length ? 1 : 0);
    }

    if (allEvents.length === 0) {
        console.log('No events to process. Exiting.');
        process.exit(emptyScrapeExitCode({ failedCount: failedSources.length }));
    }

    // --- Connect to Database and Insert Data ---
    console.log('Connecting to PostgreSQL database...');

    // Simple migration check
    console.log('Ensuring database table exists...');
    try {
        // This is a simple check; ideally, use drizzle-kit push/generate
        await db.select({ id: s.events.id }).from(s.events).limit(1);
        console.log("Table 'events' seems to exist.");
    } catch (e) {
        console.error("Failed to check table existence or table doesn't exist.", e);
        console.error("Please ensure the database schema is created. You might need to run 'npx drizzle-kit push:postgres'.");
        process.exit(1); // Stop if we can't confirm table existence
    }

    // --- Clear existing website provenance if requested ---
    if (shouldClean) {
        if (!successfulSources.length) {
            console.log(`Skipping --clean because no sources scraped successfully.`);
        } else {
            console.log(`Clearing website provenance for sources: ${successfulSources.join(`, `)}`);
            try {
                const result = await cleanupWebsiteScrapeSources({
                    staleSources: successfulSources,
                });
                console.log(` -> --clean deleted ${result.deletedCount}, stripped origins on ${result.updatedCount}`);
            } catch (error) {
                console.error('Error clearing existing events:', error);
                throw error;
            }
        }
    }

    console.log(`Inserting/Updating ${allEvents.length} events into the database...`);

    // Prepare data for insertion, mapping ScrapedEvent to the schema format
    let eventsToInsert = allEvents.map(x => {
        const { cleanedName, soldOut } = cleanEventNameAndDetectSoldOut(x.name);
        const { tags, ...scraped } = x;
        void tags;
        return {
            ...scraped,
            name: cleanedName,
            soldOut,
            slug: generateSlug({ name: cleanedName, startAt: new Date(x.startAt), endAt: x.endAt ? new Date(x.endAt) : undefined }),
            startAt: new Date(x.startAt),
            endAt: x.endAt ? new Date(x.endAt) : undefined,
            imageUrls: x.imageUrls?.filter(x => x),
            description: cleanProseHtml(x.description),
            ...listingFromNameAndSource({ name: cleanedName, source: x.source }),
            attendanceMode: x.attendanceMode ?? detectAttendanceModeFromAddress({ address: x.address }),
        } satisfies InsertEvent;
    });

    console.log("eventsToInsert count", eventsToInsert.length);

    // remove events that span more than 2 months. These are usually spammy events with people posting their courses, no real "events"
    eventsToInsert = eventsToInsert.filter(e => {
        if (!e.endAt) return true;
        const startAt = toCalendarDate(fromDate(e.startAt, getLocalTimeZone()));
        const endAt = toCalendarDate(fromDate(e.endAt, getLocalTimeZone()));
        const diffDays = endAt.compare(startAt);
        return diffDays <= 60;
    });
    eventsToInsert = deduplicateEvents(eventsToInsert);

    // Drop stale website provenance per successful scrape. Keep-slugs are per source so an
    // event that left site A but remains on site B still loses origin A in the same run.
    if (successfulSources.length > 0) {
        let deletedCount = 0;
        let updatedCount = 0;
        const deletedSlugs: string[] = [];
        for (const source of successfulSources) {
            const keepSlugsForSource = eventsToInsert
                .filter((event) => eventBelongsToWebsiteSource({ event, source }))
                .map((event) => event.slug);
            const result = await cleanupWebsiteScrapeSources({
                staleSources: [source],
                keepSlugs: keepSlugsForSource,
                onlyFuture: true,
            });
            deletedCount += result.deletedCount;
            updatedCount += result.updatedCount;
            deletedSlugs.push(...result.deletedSlugs);
        }
        console.log(`Stale website cleanup: deleted ${deletedCount}, stripped origins on ${updatedCount}`, deletedSlugs);
    } else {
        console.log(`Skipping stale-event delete because no sources scraped successfully.`);
    }

    // image processing
    await cacheImages(eventsToInsert);

    // await Bun.write('events.json', JSON.stringify(eventsToInsert, null, 2));

    // await preWarmImageUrls(eventsToInsert);

    let successCount = 0;
    const batchSize = 15;
    for (let i = 0; i < eventsToInsert.length; i += batchSize) {
        const batch = eventsToInsert.slice(i, i + batchSize);

        console.log("batch", batch)

        try {
            const upserted = await upsertEvents(batch);
            successCount += batch.length;
            try {
                await fillMissingEventAttributes({
                    events: upserted,
                    updateEventAttributes: async ({ ids, tagSlugs, language, structure, listed, unlistReason }) => {
                        await db.update(s.events).set({
                            tagSlugs,
                            ...(language != null ? { language } : {}),
                            ...(structure != null ? { structure } : {}),
                            ...(listed === false ? { listed: false, unlistReason: unlistReason ?? null } : {}),
                        }).where(inArray(s.events.id, ids));
                    },
                });
            } catch (error) {
                console.error(`Error judging batch starting at index ${i}:`, error);
            }

            console.log(` -> Progress: ${successCount}/${eventsToInsert.length} events processed`);
        } catch (error) {
            console.error(`Error inserting batch starting at index ${i}:`, error);
            throw error;
        }
    }

    console.log(` -> Successfully inserted/updated ${successCount} out of ${eventsToInsert.length} events.`);
    console.log('--- Website Event Scraper Finished ---');
    
    // Throw error at the end if any sources failed
    if (failedSources.length > 0) {
        const errorMessages = failedSources.map(f => `  - ${f.source}: ${f.error instanceof Error ? f.error.message : String(f.error)}`).join('\n');
        throw new Error(`Scraping completed but ${failedSources.length} source(s) failed:\n${errorMessages}`);
    }
    
    process.exit(0);
    ///
    ///
    /// End of main function
    ///
    ///



    async function cacheImages(events: typeof eventsToInsert) {
        const IMAGE_CACHE_CONCURRENCY = 5;
        console.log('Starting image caching...');
        const startTime = Date.now();
        const assetCreds = assets.loadCreds();
        const totalImageCount = events.reduce((sum, event) => sum + (event.imageUrls?.length ?? 0), 0);
        let processedImageCount = 0;
        console.log(` -> Total images to process: ${totalImageCount} (concurrency ${IMAGE_CACHE_CONCURRENCY})`);

        type CacheJob = {
            event: (typeof events)[number];
            originalUrl: string;
            index: number;
        };

        const jobs: CacheJob[] = [];
        for (const event of events) {
            for (const [index, originalUrl] of (event.imageUrls ?? []).entries()) {
                if (!originalUrl) continue;
                jobs.push({ event, originalUrl, index });
            }
        }

        const cacheByKey = await loadImageCacheByKeys({
            keys: jobs.map((job) => ({
                originalUrl: stableImageCacheOriginalUrl(job.originalUrl),
                eventSlug: job.event.slug,
            })),
            lookup: (keys) => lookupImageCacheRows({ db, keys }),
        });
        console.log("image cache key lookups", jobs.length, "hits", cacheByKey.size);

        // slot results back into each event while preserving original order
        const resultsByEvent = new Map<(typeof events)[number], (string | undefined)[]>();
        for (const event of events) {
            resultsByEvent.set(event, Array.from({ length: event.imageUrls?.length ?? 0 }));
        }

        const newlyCachedImages: { originalUrl: string; eventSlug: string; url: string }[] = [];

        async function processJob(job: CacheJob) {
            const eventResults = resultsByEvent.get(job.event);
            if (!eventResults) return;

            const cacheOriginalUrl = stableImageCacheOriginalUrl(job.originalUrl);
            const cacheKey = imageCacheMapKey({ eventSlug: job.event.slug, originalUrl: cacheOriginalUrl });
            const cachedUrl = cacheByKey.get(cacheKey);
            if (cachedUrl) {
                eventResults[job.index] = cachedUrl;
                processedImageCount++;
                if (processedImageCount % 50 === 0) {
                    const elapsedTime = Date.now() - startTime;
                    console.log(` -> Progress: ${processedImageCount}/${totalImageCount} images processed (${(elapsedTime / 1000).toFixed(1)}s elapsed)`);
                }
                return;
            }

            console.log(` -> Image ${job.originalUrl} not found in image cache map`);
            try {
                const bytes = await customFetch(job.originalUrl, { returnType: 'bytes' });
                const { buffer, phash } = await resizeCoverImage(bytes);
                const imageUrl = await assets.uploadEventImage(buffer, job.event.slug, phash, assetCreds);
                eventResults[job.index] = imageUrl;
                const newCacheEntry = { originalUrl: cacheOriginalUrl, eventSlug: job.event.slug, url: imageUrl };
                newlyCachedImages.push(newCacheEntry);
                cacheByKey.set(cacheKey, imageUrl);
                await customFetch(imageUrl, { returnType: 'bytes' });
            } catch (error) {
                console.error(`Error fetching/processing image. Skipping ${job.originalUrl}:`, error);
            }

            processedImageCount++;
            if (processedImageCount % 50 === 0) {
                const elapsedTime = Date.now() - startTime;
                console.log(` -> Progress: ${processedImageCount}/${totalImageCount} images processed (${(elapsedTime / 1000).toFixed(1)}s elapsed)`);
            }
        }

        for (let i = 0; i < jobs.length; i += IMAGE_CACHE_CONCURRENCY) {
            const batch = jobs.slice(i, i + IMAGE_CACHE_CONCURRENCY);
            await Promise.all(batch.map((job) => processJob(job)));
        }

        for (const event of events) {
            event.imageUrls = (resultsByEvent.get(event) ?? []).filter((url): url is string => Boolean(url));
        }

        if (newlyCachedImages.length > 0) {
            await db.insert(s.imageCacheMap)
                .values(newlyCachedImages)
                .onConflictDoNothing();
        }

        const totalTime = Date.now() - startTime;
        console.log(` -> Image caching completed: ${processedImageCount} images processed in ${(totalTime / 1000).toFixed(1)}s`);
    }

    /**
     * Removes "sold out" suffixes from event names and detects if event is sold out
     * Handles German and English terms: ausgebucht, ausverkauft, voll, sold out, etc.
     * Case insensitive and handles various separators (whitespace, -, |, etc.)
     * @returns Object with cleaned name and soldOut boolean
     */
    function cleanEventNameAndDetectSoldOut(name: string): { cleanedName: string; soldOut: boolean } {
        if (!name) return { cleanedName: name, soldOut: false };

        // List of sold-out indicators in German and English
        const soldOutTerms = [
            'ausgebucht',
            'ausverkauft',
            'voll',
            'sold out',
            'vollbesetzt',
            'komplett ausgebucht',
            'restlos ausverkauft'
        ];

        // Create regex pattern that matches any of the terms with various separators
        // Pattern explanation:
        // [\s\-\u2010-\u2015\|\(\)\[\]]+  = one or more whitespace, various dashes, pipe, parentheses, or brackets
        // (?:term1|term2|...)  = non-capturing group with sold-out terms
        // [\s\-\u2010-\u2015\|\(\)\[\]]*$  = optional separators at the end
        // \u2010-\u2015 covers: hyphen, non-breaking hyphen, figure dash, en dash, em dash, horizontal bar
        const pattern = new RegExp(
            `[\\s\\-\\u2010-\\u2015\\|\\(\\)\\[\\]]+(?:${soldOutTerms.join('|')})[\\s\\-\\u2010-\\u2015\\|\\(\\)\\[\\]]*$`,
            'gi'
        );

        const cleanedName = name.replace(pattern, '').trim();
        const soldOut = cleanedName !== name; // If the name changed, sold-out text was found

        return { cleanedName, soldOut };
    }

    async function preWarmImageUrls(events: typeof eventsToInsert) {
        // Pre-warm image URLs by making HEAD requests to ensure they're cached
        console.log('Pre-warming image URLs...');
        const uniqueImageUrls = [...new Set(events.flatMap(e => e.imageUrls ?? []))];
        console.log(` -> Found ${uniqueImageUrls.length} unique image URLs to warm`);
        const batchSize = 15;
        for (let i = 0; i < uniqueImageUrls.length; i += batchSize) {
            const batch = uniqueImageUrls.slice(i, i + batchSize);
            await Promise.all(batch.map(url =>
                fetch(url)
                    .then(res => res.ok ? res.text() : Promise.reject(res.headers.get('x-cld-error')))
            ));
            console.log(` -> Warmed batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(uniqueImageUrls.length / batchSize)}`);
        }
        console.log(' -> Finished warming image URLs');
    }

    function deduplicateEvents(events: typeof eventsToInsert) {
        // log all events where slug is not unique in the array and deduplicate
        const slugCounts = new Map<string, number>();
        events.forEach(event => {
            const count = slugCounts.get(event.slug) || 0;
            slugCounts.set(event.slug, count + 1);
        });
        const duplicateSlugs = Array.from(slugCounts.entries())
            .filter(([, count]) => count > 1)
            .map(([slug, count]) => ({ slug, count }));

        if (duplicateSlugs.length > 0) {
            console.warn(`Found ${duplicateSlugs.length} duplicate slugs:`);
            duplicateSlugs.forEach(({ slug, count }) => {
                console.warn(` -> "${slug}" appears ${count} times`);
                const duplicateEvents = events.filter(e => e.slug === slug);
                duplicateEvents.forEach((event, index) => {
                    console.warn(`    ${index + 1}. ${event.sourceUrl}`);
                });
            });

            // Keep last occurrence for scalar fields, but merge provenance from every duplicate.
            const uniqueEvents = new Map<string, typeof eventsToInsert[number]>();
            events.forEach((event) => {
                const existing = uniqueEvents.get(event.slug);
                if (!existing) {
                    uniqueEvents.set(event.slug, event);
                    return;
                }
                uniqueEvents.set(event.slug, {
                    ...event,
                    sourceOrigins: mergeSourceOrigins(
                        ensureSourceOrigins(existing),
                        ensureSourceOrigins(event),
                    ),
                });
            });
            const deduplicatedEvents = Array.from(uniqueEvents.values());
            console.warn(`Deduplicated events. Reduced from ${events.length} to ${deduplicatedEvents.length} events`);
            return deduplicatedEvents;
        } else {
            console.log('All event slugs are unique');
            return events;
        }
    }

    function listingFromNameAndSource({ name, source }: { name: string; source: WebsiteScrapeSourceName }) {
        if (matchesBlackListWords(name)) {
            return { listed: false, unlistReason: unlistReasons.blacklist };
        }
        if (whiteListSources.includes(source)) {
            return { listed: true, unlistReason: null }; // these sources only have conscious events
        }
        if (matchesWhiteListWords(name)) {
            return { listed: true, unlistReason: null };
        }
        return { listed: false, unlistReason: unlistReasons.whitelist };
    }

    /**
     * Detects event attendance mode from address text when the scraper did not set one.
     * Returns `online` when the address is only a virtual meeting hint, otherwise `offline`.
     * A street plus "Online" is not detected here: sei.jetzt sets `offline+online` from JSON-LD
     * and then drops the word Online from the address so geocoding keeps the street.
     * Example: detectAttendanceModeFromAddress({ address: ['Zoom Link: https://zoom.us/j/123'] }) // 'online'
     */
    function detectAttendanceModeFromAddress({ address }: { address: string[] | null | undefined }): InsertEvent['attendanceMode'] {
        if (!address?.length) return `offline`;

        const addressText = address.join(` `).toLowerCase().trim();
        if (!addressText) return `offline`;

        const onlineIndicators = [
            `online`,
            `remote`,
            `livestream`,
            `webinar`,
            `zoom`,
            `google meet`,
            `meet.google`,
            `microsoft teams`,
            `teams.microsoft`,
            `jitsi`,
            `discord`,
            `telegram`,
            `via link`,
            'video call'
        ];

        const hasOnlineIndicator = onlineIndicators.some(indicator => addressText.includes(indicator));
        if (hasOnlineIndicator) return `online`;

        const hasUrl = /https?:\/\/\S+/i.test(addressText);
        if (hasUrl) return `online`;

        return `offline`;
    }
}

function eventBelongsToWebsiteSource(args: {
	event: { source: string; sourceOrigins?: InsertEvent[`sourceOrigins`] };
	source: string;
}) {
	if (args.event.source === args.source) return true;
	return ensureSourceOrigins(args.event).some(
		(origin) => origin.type === `scrape` && origin.label === args.source,
	);
}

/**
 * Removes stale website scrape provenance. Deletes the row when no non-messenger
 * origins remain; otherwise strips the stale scrape origin(s) and retargets source.
 */
async function cleanupWebsiteScrapeSources(args: {
	staleSources: string[];
	keepSlugs?: string[];
	onlyFuture?: boolean;
}) {
	if (!args.staleSources.length) {
		return { deletedCount: 0, updatedCount: 0, deletedSlugs: [] as string[] };
	}

	const originMatchers = args.staleSources.map(
		(label) => sql`${s.events.sourceOrigins} @> ${JSON.stringify([{ type: `scrape`, label }])}::jsonb`,
	);
	const tiedToStaleSource = or(inArray(s.events.source, args.staleSources), ...originMatchers)!;

	const filters = [tiedToStaleSource];
	if (args.onlyFuture) filters.push(gte(s.events.startAt, new Date()));
	if (args.keepSlugs) {
		if (args.keepSlugs.length) filters.push(notInArray(s.events.slug, args.keepSlugs));
	}

	const candidates = await db.query.events.findMany({
		where: and(...filters),
		columns: {
			id: true,
			slug: true,
			source: true,
			sourceUrl: true,
			sourceOrigins: true,
		},
	});

	const deletedSlugs: string[] = [];
	let updatedCount = 0;

	for (const event of candidates) {
		const plan = planStaleSourceCleanup({
			event,
			staleSources: args.staleSources,
		});
		if (plan.action === `noop`) continue;
		if (plan.action === `delete`) {
			await db.delete(s.events).where(eq(s.events.id, event.id));
			deletedSlugs.push(event.slug);
			continue;
		}
		await db
			.update(s.events)
			.set({
				source: plan.source,
				sourceUrl: plan.sourceUrl,
				sourceOrigins: plan.sourceOrigins,
			})
			.where(eq(s.events.id, event.id));
		updatedCount += 1;
	}

	return {
		deletedCount: deletedSlugs.length,
		updatedCount,
		deletedSlugs,
	};
}

await main();


