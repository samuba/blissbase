/**
 * Scrapes sei.jetzt/events: paginated listings, then detail pages.
 * Recurring series expand to `/event/{slug}/{YYYY-MM-DD}` occurrence URLs.
 * Start/end come from JSON-LD Event startDate/endDate, then the old Alpine x-data parser.
 *
 * Usage:
 *   bun run scripts/scrape-seijetzt.ts
 *   bun run scripts/scrape-seijetzt.ts <html_file> ...
 */
import { ScrapedEvent, type AttendanceMode } from "../src/lib/types.ts";
import { readFile } from "node:fs/promises";
import * as cheerio from 'cheerio';
import {
    REQUEST_DELAY_MS,
    WebsiteScraperInterface,
    customFetch,
    dateToIsoStr,
    sleep,
    superTrim
} from "./common.ts";
import { geocodeAddressCached } from '../src/lib/server/google.script.ts';

export class WebsiteScraper implements WebsiteScraperInterface {
    private readonly baseUrl = "https://sei.jetzt";
    private readonly startPath = "/events";
    private readonly requestDelayMs: number;

    constructor() {
        this.requestDelayMs = REQUEST_DELAY_MS;
    }

    private _parseAddressLines(addressStr: string | undefined, { allowMarkup = false }: { allowMarkup?: boolean } = {}): string[] {
        if (!addressStr) return [];
        // Classed divs and status placeholders are usually the surrounding page, not an address.
        // The venue block itself is allowed to contain them when the caller points at that block.
        const markupWouldHideTheAddress = addressStr.includes(`<div class=`) || addressStr.includes(`role="status"`);
        if (!allowMarkup && markupWouldHideTheAddress) return [];
        if (addressStr.includes(`role="status"`) && !/\d{5}/.test(addressStr)) return [];

        const textContent = addressStr.replace(/<br\s*\/?>/gi, `,`).replace(/<[^>]*>/g, ``);
        const lines = textContent.split(`,`).map(part => part.trim()).filter(part =>
            part.length > 0 &&
            !part.toLowerCase().includes(`karte anzeigen`) &&
            !part.toLowerCase().includes(`google map`) &&
            !/^und$/i.test(part)
        );
        const hasPostal = lines.some(line => /\d{5}/.test(line));
        if (!hasPostal) return lines;
        return lines.filter(line => !/^online$/i.test(line));
    }

    private async extractEventUrls(html: string): Promise<string[]> {
        const $ = cheerio.load(html);
        const permalinks: string[] = [];
        const eventLinks = $('a[wire\\:key^="event-"]');

        eventLinks.each((_index, element) => {
            const $link = $(element);
            const permalink = $link.attr('href');
            if (permalink) {
                permalinks.push(permalink);
            }
        });

        return permalinks;
    }

    // ---- WebsiteScraper Interface Methods for Extracting Fields from Detail Page HTML ----

    extractName(html: string): string | undefined {
        const $ = cheerio.load(html);
        const nameSelectors = ['h1', 'h2.event-title', '.event-title', '.title', 'title'];
        for (const selector of nameSelectors) {
            const nameElement = $(selector).first();
            if (nameElement.length > 0) {
                const name = nameElement.text().trim();
                if (name && name.length > 0 && !name.toLowerCase().includes('sei.jetzt') && !name.toLowerCase().includes('veranstaltung')) {
                    return name;
                }
            }
        }
        // Fallback: Try to get from <title> tag more generically
        const titleTag = $('title').first().text().trim();
        if (titleTag && !titleTag.toLowerCase().includes('sei.jetzt') && !titleTag.toLowerCase().includes('veranstaltung')) {
            // Often titles have site name, try to remove it
            return titleTag.split('|')[0].trim();
        }
        return undefined;
    }

    extractStartAt(html: string) {
        return jsonLdDateToIso(readJsonLdEvent(html)?.startDate) ?? this.extractXDataDate(html, 0);
    }

    /**
     * Recurring series pages list upcoming dates as links to
     * `/event/{slug}/{YYYY-MM-DD}` occurrence pages (which have real start/end times).
     */
    extractOccurrenceUrls(html: string): string[] {
        const $ = cheerio.load(html);
        const urls = new Set<string>();

        $(`a[href*="/event/"]`).each((_i, el) => {
            const href = $(el).attr(`href`);
            if (!href) return;
            if (!/\/event\/[^/]+\/\d{4}-\d{2}-\d{2}\/?$/.test(href)) return;
            try {
                urls.add(new URL(href, this.baseUrl).toString().replace(/\/$/, ``));
            } catch { /* ignore */ }
        });

        return Array.from(urls);
    }

    extractEndAt(html: string) {
        return jsonLdDateToIso(readJsonLdEvent(html)?.endDate) ?? this.extractXDataDate(html, 1);
    }

    private extractXDataDate(html: string, index: number) {
        const $ = cheerio.load(html);
        const dateElement = $(`[x-data]`)
            .toArray()
            .filter(el => $(el).attr(`x-data`)?.includes(`new Date`))[index];
        if (!dateElement) return undefined;

        return this._extractDateFromXDataElement($, dateElement);
    }

    private _extractDateFromXDataElement($: cheerio.Root, dateElement: cheerio.Element) {
        const xDataAttr = $(dateElement).attr('x-data');
        if (!xDataAttr) throw new Error('No x-data attribute found in HTML');

        const dateMatch = xDataAttr.match(/new Date\((.*?)\)/);
        if (!dateMatch || !dateMatch[1]) throw new Error('No date match found in x-data attribute');

        const [dateStr, timeStr] = dateMatch[1].replace(/['"]/g, '').split('T');
        const [year, month, day] = dateStr.split('-').map(Number);
        const [hour, minute] = timeStr.split(':').map(Number);
        if (isNaN(hour) || isNaN(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) throw new Error('Invalid time parameters');
        if (isNaN(day) || isNaN(month) || isNaN(year) || day < 1 || day > 31 || month < 1 || month > 12 || year < 1900 || year > 2100) throw new Error('Invalid date parameters');

        return dateToIsoStr(year, month, day, hour, minute, 'Europe/Berlin', false);
    }

    extractAddress(html: string): string[] | undefined {
        const $ = cheerio.load(html, { decodeEntities: true });
        let addressLines: string[] | null = null;
        const addressFinders = [
            () => {
                const labels = $(`div, h3, h4, dt, strong`).filter((_, el) => $(el).text().trim() === `Veranstaltungsort`);
                for (const el of labels.toArray()) {
                    const html = $(el).next().html();
                    if (!html) continue;
                    // "Ort und Online" wraps the street in classed divs. That block is the address.
                    const lines = this._parseAddressLines(html, { allowMarkup: true });
                    if (lines.length) return lines;
                }
                return null;
            },
            () => {
                const germanAddressRegex = /([A-Za-zäöüÄÖÜßs.-]+\s\d+,\s\d{5}\s[A-Za-zäöüÄÖÜßs.-]+)/g;
                const matches = $('body').text().match(germanAddressRegex);
                if (matches && matches.length > 0) return matches[0].split(',').map(part => part.trim());
                return null;
            },
            () => {
                const $dl = $('dl.fi-description-list, dl').first();
                if ($dl.length > 0) {
                    const ortDt = $dl.find('dt:contains("Ort")').first();
                    if (ortDt.length > 0) {
                        const html = ortDt.next('dd').html();
                        if (html) return this._parseAddressLines(html);
                    }
                } return null;
            },
            () => {
                const addressElements = $('[class*="address"], [class*="location"], [class*="venue"], [class*="ort"]');
                if (addressElements.length > 0) {
                    for (let i = 0; i < addressElements.length; i++) {
                        const text = $(addressElements[i]).text().trim();
                        if (text && text.length > 5 && /\d{5}/.test(text)) return text.split(',').map(part => part.trim());
                    }
                } return null;
            }
        ];
        for (const finder of addressFinders) { addressLines = finder(); if (addressLines && addressLines.length > 0) break; }
        return addressLines ?? undefined;
    }

    extractPrice(html: string): string | undefined {
        const $ = cheerio.load(html, { decodeEntities: true });
        const priceElement = $('div.font-bold:contains("Preis")').first().parent();
        priceElement.find('svg').parent().remove();
        priceElement.find('*').removeAttr('class').removeAttr('style');

        const divs = priceElement.find('div')
        if (divs.length === 1) {
            return superTrim(divs.first().html());
        }

        return superTrim(priceElement.html());
    }

    extractDescription(html: string): string | undefined {
        const $ = cheerio.load(html, { decodeEntities: true });
        const h2 = $('h2').filter((_i, el) => $(el).text().toLowerCase().includes('beschreibung')).first();
        if (h2.length > 0) {
            const prose = h2.nextAll('.prose').first();
            return prose.length > 0 ? prose.html()?.trim() : undefined;
        }
        return undefined;
    }

    extractImageUrls(html: string): string[] | undefined {
        const $ = cheerio.load(html, { decodeEntities: true });
        const imageUrlsSet = new Set<string>();

        const addImageUrl = (src: string | undefined) => {
            if (!src?.length) return;
            if (src.startsWith(`data:`) || src.includes(`placeholder`) || src.includes(`-thumb`)) return;
            // Site logo / brand assets — never use as event image
            if (src.includes(`/build/assets/`) || src.includes(`sei.jetzt.text`)) return;
            // Only real uploaded event media lives under /storage/
            if (!src.includes(`/storage/`)) return;
            if (src.length >= 1200) return;
            try {
                imageUrlsSet.add(new URL(src, this.baseUrl).toString());
            } catch { /* ignore */ }
        };

        // Event's own gallery carousel (related-events carousel uses a different embla without rounded-2xl)
        $(`.embla.rounded-2xl img`).each((_i, img) => {
            addImageUrl($(img).attr(`src`) || $(img).attr(`data-src`) || $(img).attr(`data-lazy-src`));
        });

        // Single-image hero (mobile/desktop layouts), skip related-event thumbs
        if (!imageUrlsSet.size) {
            $(`main .aspect-square img`).each((_i, img) => {
                const $img = $(img);
                if ($img.closest(`.embla__slide__img`).length) return;
                addImageUrl($img.attr(`src`) || $img.attr(`data-src`) || $img.attr(`data-lazy-src`));
            });
        }

        // Fallback: og:image only when it is uploaded event media (not the site logo)
        if (!imageUrlsSet.size) {
            const ogImage = $(`meta[property="og:image"]`).attr(`content`);
            if (ogImage) {
                addImageUrl(ogImage.replace(/-thumb(\.[a-zA-Z0-9]+)$/, `-preview$1`));
            }
        }

        return imageUrlsSet.size > 0 ? Array.from(imageUrlsSet) : undefined;
    }

    extractHost(html: string): string | undefined {
        const fromJsonLd = organizerFrom(readJsonLdEvent(html))?.name;
        if (fromJsonLd) return fromJsonLd;
        return this.hostAnchor(html)?.text().trim() || undefined;
    }

    extractHostLink(html: string): string | undefined {
        const fromJsonLd = organizerFrom(readJsonLdEvent(html))?.url;
        if (fromJsonLd) return fromJsonLd;
        return this.hostAnchor(html)?.attr(`href`);
    }

    /** Profile link only. Price blocks link to `/o/{slug}/passes` ("Karten ansehen") ahead of the organizer. */
    private hostAnchor(html: string) {
        const $ = cheerio.load(html, { decodeEntities: true });
        const link = $(`a[href^="https://sei.jetzt/o/"]`).filter((_i, el) => {
            const href = $(el).attr(`href`) ?? ``;
            if (!/^https:\/\/sei\.jetzt\/o\/[^/#?]+\/?$/.test(href)) return false;
            return $(el).text().trim().length > 0;
        }).first();
        if (!link.length) return undefined;
        return link;
    }

    /** Why extractEventData returned undefined. `missing startAt` when the page has a title but no date. */
    missingEventReason(html: string) {
        const missing: string[] = [];
        if (!this.extractName(html)) missing.push(`name`);
        if (!this.extractStartAt(html)) missing.push(`startAt`);
        if (!missing.length) return undefined;
        return `missing ${missing.join(`, `)}`;
    }

    /**
     * JSON-LD `eventAttendanceMode` is the source of truth.
     * Mixed pages also say "Online" next to the street; that word is not kept in the address.
     */
    extractAttendanceMode(html: string): AttendanceMode {
        const fromJsonLd = attendanceModeFromJsonLd(readJsonLdEvent(html));
        if (fromJsonLd) return fromJsonLd;

        const $ = cheerio.load(html);
        const venueText = $(`div, h3, h4, dt, strong`)
            .filter((_, el) => $(el).text().trim() === `Veranstaltungsort`)
            .first()
            .next()
            .text();
        const saysOnline = /\bonline\b/i.test(venueText);
        const lines = (this.extractAddress(html) ?? []).map((line) => line.trim()).filter(Boolean);
        const hasPlace = lines.some((line) => !/^(online|live online|zoom|livestream|webinar|remote)$/i.test(line));
        if (saysOnline && hasPlace) return `offline+online`;
        if (saysOnline || (lines.length > 0 && !hasPlace)) return `online`;
        return `offline`;
    }

    extractTags(html: string): string[] | undefined {
        const $ = cheerio.load(html, { decodeEntities: true });
        const tagsSet = new Set<string>();
        const tagSelectors = [
            'dl.fi-description-list dt:contains("Kategorien") + dd span a',
            'dl.fi-description-list dt:contains("Tags") + dd span a',
            'dl.fi-description-list dt:contains("Schlagworte") + dd span a',
            '.tags a, .categories a, .event-tags a, .event-categories a, a.tag, span.tag, div.tag, .chip, .badge, .pill, .fi-badge',
            'div.flex.flex-grow-1.items-center.gap-2 > div'
        ];

        for (const selector of tagSelectors) {
            $(selector).each((_i, el) => {
                const $el = $(el);
                const tagText = $el.text().trim();
                // For the last selector, ensure it's a direct text node or simple structure
                if (selector.endsWith('> div') && $el.children().length > 0 && !$el.is('.fi-badge')) return;

                if (tagText && tagText.length > 0 && tagText.length < 100) {
                    tagsSet.add(tagText);
                }
            });
            if (tagsSet.size > 0 && selector !== tagSelectors[tagSelectors.length - 1]) break; // Early exit if specific selectors yield results
        }
        return tagsSet.size > 0 ? Array.from(tagsSet) : undefined;
    }

    // ---- Main Scraper Logic ----

    public async extractEventData(html: string, url: string): Promise<ScrapedEvent | undefined> {
        const name = this.extractName(html);
        const startAt = this.extractStartAt(html);
        let endAt = this.extractEndAt(html);
        if (!name || !startAt) return undefined;

        if (endAt && startAt && (endAt <= startAt)) {
            if (endAt < startAt) {
                console.warn(`Event ${name} has endAt (${endAt}) before startAt (${startAt}). Setting endAt to undefined.`);
            }
            endAt = undefined;
        }

        const address = this.extractAddress(html) || [];
        const coordinates = await geocodeAddressCached({
            addressLines: address,
            apiKey: process.env.GOOGLE_MAPS_API_KEY || ``
        });

        const price = this.extractPrice(html) ?? null;

        return {
            name,
            startAt,
            endAt,
            address,
            attendanceMode: this.extractAttendanceMode(html),
            price,
            priceIsHtml: price?.startsWith('<div>') ?? false,
            description: this.extractDescription(html) ?? null,
            imageUrls: this.extractImageUrls(html) || [],
            host: this.extractHost(html) ?? null,
            hostLink: this.extractHostLink(html) ?? null,
            sourceUrl: url,
            latitude: coordinates?.lat ?? null,
            longitude: coordinates?.lng ?? null,
            timezone: coordinates?.timezone ?? null,
            tags: this.extractTags(html) || [],
            source: 'seijetzt',
        };
    }

    async scrapeWebsite(): Promise<ScrapedEvent[]> {
        const allEvents: ScrapedEvent[] = [];
        let currentPage = 1;
        let keepFetching = true;

        console.error("--- Starting Sei.Jetzt Event Scraper (Web Mode) ---");

        while (keepFetching) {
            const pageUrl = `${this.baseUrl}${this.startPath}?page=${currentPage}`;
            console.error(`\n--- Fetching Page ${currentPage}: ${pageUrl} ---`);

            await sleep(this.requestDelayMs);
            const pageHtml = await customFetch(pageUrl, { returnType: 'text' });
            if (!pageHtml) {
                console.error(`Failed to fetch page ${currentPage}. Stopping.`);
                keepFetching = false;
                break;
            }

            try {
                const eventUrls = await this.extractEventUrls(pageHtml);
                if (eventUrls.length === 0) {
                    console.error(`Stopped fetching: No events found on page ${currentPage}.`);
                    keepFetching = false;
                    break;
                }

                console.error(` Processing ${eventUrls.length} events from page ${currentPage}...`);
                for (const eventUrl of eventUrls) {
                    try {
                        await sleep(this.requestDelayMs);
                        const html = await customFetch(eventUrl, { returnType: 'text' });

                        if (!html) {
                            console.error(`Failed to fetch details for: ${eventUrl}. Skipping event.`);
                            continue;
                        }

                        const occurrenceUrls = this.extractOccurrenceUrls(html);
                        const detailUrls = occurrenceUrls.length > 0 ? occurrenceUrls : [eventUrl];
                        if (occurrenceUrls.length > 0) {
                            console.error(`  Recurring series ${eventUrl}: ${occurrenceUrls.length} occurrences`);
                        }

                        for (const detailUrl of detailUrls) {
                            try {
                                let detailHtml = html;
                                if (detailUrl !== eventUrl) {
                                    await sleep(this.requestDelayMs);
                                    detailHtml = await customFetch(detailUrl, { returnType: 'text' });
                                    if (!detailHtml) {
                                        console.error(`Failed to fetch occurrence: ${detailUrl}. Skipping.`);
                                        continue;
                                    }
                                }

                                const event = await this.extractEventData(detailHtml, detailUrl);
                                if (!event) {
                                    this.logRejectedEvent(detailHtml, detailUrl);
                                    continue;
                                }
                                allEvents.push(event);
                            } catch (error) {
                                console.error(`Error processing event item "${detailUrl}":`, error);
                            }
                        }
                    } catch (error) {
                        console.error(`Error processing event item "${eventUrl}":`, error);
                    }
                }
            } catch (error) {
                console.error(`Error processing page ${currentPage}:`, error);
            }

            currentPage++;
        }
        console.error(`\n--- Scraping finished. Total events collected: ${allEvents.length} ---`);
        return allEvents;
    }

    async scrapeHtmlFiles(filePaths: string[]): Promise<ScrapedEvent[]> {
        console.error(`--- Starting Sei.Jetzt Event Scraper (Local File Mode) ---`);
        const allEvents: ScrapedEvent[] = [];

        for (const filePath of filePaths) {
            console.error(`Processing local HTML file: ${filePath}...`);
            try {
                const htmlContent = await readFile(filePath, `utf8`);
                const event = await this.extractEventData(htmlContent, filePath); // Use permalink as file path
                if (event) {
                    if (!event.name || !event.startAt) {
                        console.warn(`Extracted event from ${filePath} is missing name or startAt. Outputting anyway.`);
                    }
                    allEvents.push(event);
                } else {
                    this.logRejectedEvent(htmlContent, filePath);
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                console.error(`Error processing file ${filePath}:`, message);
                if (message.includes("ENOENT")) {
                    console.error(`Hint: Make sure the file path "${filePath}" is correct and the file exists.`);
                }
            }
        }
        console.error(`--- Processed ${filePaths.length} files. Total events extracted: ${allEvents.length} ---`);
        return allEvents;
    }

    private logRejectedEvent(html: string, url: string) {
        console.error(`${this.missingEventReason(html) ?? `missing startAt`}: ${url}`);
        console.warn(`Failed to get complete details for event: ${url}`);
    }
}

function readJsonLdEvent(html: string): JsonLdNode | undefined {
    const $ = cheerio.load(html);
    for (const el of $(`script[type="application/ld+json"]`).toArray()) {
        const text = $(el).text();
        if (!text?.includes(`Event`)) continue;
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch (error) {
            console.error(`Event JSON-LD is not valid JSON:`, error);
            continue;
        }
        const event = jsonLdNodes(parsed).find(node => isEventType(node[`@type`]) && typeof node.startDate === `string`);
        if (event) return event;
    }
    return undefined;
}

function jsonLdNodes(parsed: unknown): JsonLdNode[] {
    if (Array.isArray(parsed)) return parsed.filter(isJsonLdNode);
    if (!isJsonLdNode(parsed)) return [];
    const graph = parsed[`@graph`];
    if (Array.isArray(graph)) return graph.filter(isJsonLdNode);
    return [parsed];
}

function isJsonLdNode(value: unknown): value is JsonLdNode {
    return Boolean(value) && typeof value === `object` && !Array.isArray(value);
}

function isEventType(type: unknown) {
    if (type === `Event`) return true;
    return Array.isArray(type) && type.includes(`Event`);
}

function jsonLdDateToIso(value: unknown) {
    if (typeof value !== `string`) return undefined;
    const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
    if (!match) return undefined;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = match[4] === undefined ? 0 : Number(match[4]);
    const minute = match[5] === undefined ? 0 : Number(match[5]);
    if ([year, month, day, hour, minute].some(part => Number.isNaN(part))) return undefined;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return undefined;

    return dateToIsoStr(year, month, day, hour, minute, `Europe/Berlin`, false);
}

function organizerFrom(event: JsonLdNode | undefined) {
    const organizer = event?.organizer;
    if (typeof organizer === `string`) {
        const name = organizer.trim();
        return name ? { name } : undefined;
    }

    const node = Array.isArray(organizer) ? organizer.find(isJsonLdNode) : organizer;
    if (!isJsonLdNode(node)) return undefined;

    const name = typeof node.name === `string` ? node.name.trim() : ``;
    const url = typeof node.url === `string` ? node.url.trim() : ``;
    if (!name && !url) return undefined;
    return { name: name || undefined, url: url || undefined };
}

if (import.meta.main) {
    const scraper = new WebsiteScraper();
    if (process.argv.length > 2) {
        console.log(await scraper.scrapeHtmlFiles(process.argv.slice(2)))
    } else {
        console.log(await scraper.scrapeWebsite())
    }
}

function attendanceModeFromJsonLd(event: JsonLdNode | undefined): AttendanceMode | undefined {
    if (!event) return undefined;
    const modes = attendanceModeValues(event.eventAttendanceMode);
    const locations = locationNodes(event.location);
    const hasVirtual = locations.some((node) => jsonLdTypeIncludes(node, `VirtualLocation`));
    const hasPlace = locations.some((node) => jsonLdTypeIncludes(node, `Place`));
    if (modes.some((mode) => /MixedEventAttendanceMode/i.test(mode)) || (hasVirtual && hasPlace)) return `offline+online`;
    if (modes.some((mode) => /OnlineEventAttendanceMode/i.test(mode)) || hasVirtual) return `online`;
    if (modes.some((mode) => /OfflineEventAttendanceMode/i.test(mode)) || hasPlace) return `offline`;
    return undefined;
}

function attendanceModeValues(value: unknown): string[] {
    const values = Array.isArray(value) ? value : [value];
    return values.filter((mode): mode is string => typeof mode === `string`);
}

function locationNodes(location: unknown): JsonLdNode[] {
    const values = Array.isArray(location) ? location : [location];
    return values.filter(isJsonLdNode);
}

function jsonLdTypeIncludes(node: JsonLdNode, type: string) {
    const nodeType = node[`@type`];
    if (nodeType === type) return true;
    return Array.isArray(nodeType) && nodeType.includes(type);
}

type JsonLdNode = {
    "@type"?: unknown;
    "@graph"?: unknown;
    startDate?: unknown;
    endDate?: unknown;
    name?: unknown;
    url?: unknown;
    organizer?: unknown;
    eventAttendanceMode?: unknown;
    location?: unknown;
};

