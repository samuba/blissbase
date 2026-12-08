import { generateText, jsonSchema, NoObjectGeneratedError, NoOutputGeneratedError, Output } from "ai";
import { allTagSlugs, type EventStructure } from "../eventCategories";
import { suggestTagsWithJev } from "./jev/tagQuestions";
import { WEBSITE_SCRAPE_SOURCE_URLS } from "../commonWithScripts";
import { rewriteRelativeAnchorHrefs, stripDisallowedControls, stripHtml, trimAllWhitespaces } from "../common";

const TAG_SLUGS_AI_DESCRIPTION = `Maximum 4 Tags (most relevant first) that describe the event. Only use these exact catalog tags: ${Array.from(allTagSlugs).join(`, `)}.`;

/** Vercel AI Gateway model for extract / transcript / emoji LLM calls. */
const AI_LLM_MODEL = `meta/muse-ember-1.1`;

/**
 * Extracts structured event fields from free text (same pipeline as the Telegram bot).
 */
export async function aiExtractEventData(args: AiExtractEventDataArgs): Promise<MsgAnalysisAnswer> {
	const { message, messageDate, timezone, authorName, imageInputs = [], eventIsDefinitelyConscious } = args;
	const existingSource = getExistingSource(message);
	if (existingSource) {
		return {
			hasEventData: false,
			existingSource,
		};
	}

	console.time(`🤖 AI extracting event data with ${imageInputs.length} images`);
	try {
		const { output, usage } = await generateText({
			model: AI_LLM_MODEL,
			reasoning: `medium`,
			output: Output.object({
				name: `eventExtraction`,
				schema: buildMsgAnalysisSchema(timezone, args.omitFields),
			}),
			instructions:
				msgAnalysisSystemPrompt(messageDate, timezone, eventIsDefinitelyConscious, authorName) + extractionOmitNote(args.omitFields),
			messages: [
				{
					role: `user`,
					content: [
						{
							type: `text`,
							text: message,
						},
						...imageInputs.filter((x) => !!x).map((imageInput) => buildAiImagePart(imageInput!)),
					],
				},
			],
		});
		console.debug("ai usage", usage);

		const result = normalizeMsgAnalysisAnswer(output);
		if (args.omitFields?.includes(`hasEventData`)) result.hasEventData = true;
		if (result.hasEventData) {
			if (!Array.isArray(result.contact)) result.contact = [];
			if (!args.omitFields?.includes(`tags`) && !Array.isArray(result.tags)) result.tags = [];
			if (args.eventIsDefinitelyConscious) result.isConscious = true;
		}

		return result;
	} catch (error) {
		if (!isNoGeneratedEventOutputError(error)) throw error;

		console.warn(`[ai] No structured event output generated; treating message as non-event`);
		return { hasEventData: false };
	} finally {
		console.timeEnd(`🤖 AI extracting event data with ${imageInputs.length} images`);
	}
}

/**
 * Reads visible image text. Does not extract event fields.
 * @example
 * aiTranscribeImage({ imageInputs: [`https://example.com/image.jpg`] })
 */
export async function aiTranscribeImage({ imageInputs }: { imageInputs: AiImageInput[] }) {
	const images = imageInputs?.filter((imageInput) => !!imageInput);
	if (!images?.length) throw new Error(`No image to transcribe`);

	console.time(`🤖 AI transcribing image with ${images.length} images`);
	try {
		const { output, usage } = await generateText({
			model: AI_LLM_MODEL,
			reasoning: `medium`,
			output: Output.object({
				name: `imageTranscript`,
				schema: jsonSchema<{ transcript: string }>({
					type: `object`,
					properties: {
						transcript: {
							type: `string`,
							description: `All visible text on the images, in reading order. Preserve umlauts (ä, ö, ü), ß, accents, and the original spelling and capitalization. Do not transliterate, summarize, or interpret.`,
						},
					},
					required: [`transcript`],
					additionalProperties: false,
				}),
			}),
			instructions: `Transcribe every visible word, number, and text on the attached images. Preserve line breaks, the original language, capitalization, umlauts (ä, ö, ü), ß, and accents. Do not transliterate ä/ö/ü/ß to ae/oe/ue/ss. Do not summarize or translate.`,
			messages: [
				{
					role: `user`,
					content: [{ type: `text`, text: `Transcribe the image.` }, ...images.map((imageInput) => buildAiImagePart(imageInput))],
				},
			],
		});
		console.debug(`ai image transcript usage`, usage);
		return output.transcript.trim();
	} finally {
		console.timeEnd(`🤖 AI transcribing image with ${images.length} images`);
	}
}

/**
 * Normalizes app image inputs into AI SDK file parts.
 * @example
 * buildAiImagePart({ image: Buffer.from(`abc`), mediaType: `image/webp` })
 */
function buildAiImagePart(imageInput: AiImageInput) {
	if (typeof imageInput === `string`) {
		return {
			type: `file` as const,
			mediaType: `image` as const,
			data: normalizeAiImageValue(imageInput),
		};
	}
	if (imageInput instanceof URL) {
		return {
			type: `file` as const,
			mediaType: `image` as const,
			data: imageInput,
		};
	}

	return {
		type: `file` as const,
		mediaType: imageInput.mediaType ?? `image`,
		data: normalizeAiImageValue(imageInput.image),
	};
}

/**
 * Converts URL-like strings into URL objects and keeps inline data as-is.
 * @example
 * normalizeAiImageValue(`https://example.com/poster.webp`)
 */
function normalizeAiImageValue(image: AiImageValue) {
	if (image instanceof URL) return image;
	if (typeof image !== `string`) return image;
	if (!image.startsWith(`http://`) && !image.startsWith(`https://`)) return image;
	return new URL(image);
}

function isNoGeneratedEventOutputError(error: unknown) {
	if (NoOutputGeneratedError.isInstance(error)) return true;
	if (NoObjectGeneratedError.isInstance(error)) return true;
	return false;
}

export const msgAnalysisSystemPrompt = (messageDate: Date, timezone: string, _eventIsDefinitelyConscious: boolean, authorName?: string) => `
Your purpose is to analyze messenger text messages and images to extract information about events from them. 
Ignore messages that are not event announcements by setting hasEventData to false. (Be strict about this. E.g. this is not an event announcement: "..Wir haben noch einen Platz frei für den nächsten Tantra event..")
Do not explain anything.
If you can not find the information for a certain field return null for that field.
Never make up any information. Only use the information provided in the message or image!
If there was an image attached, consider all text on the image as part of the message. For image-only messages (flyers), extract all visible text and treat it as the message content.

When extracting dates and time, assume ${timezone} time unless you know for sure the location is in another timezone, be sure to take correct daylight saving time into account.
Today is  ${new Date().toLocaleDateString(`en-US`, { year: `numeric`, month: `long`, day: `numeric` })}
But the message was sent on ${messageDate.toLocaleDateString(`en-US`, { year: `numeric`, month: `long`, day: `numeric` })}.
${authorName ? `Author's name of this message: ${authorName}` : ``}

Fill each output field according to the JSON schema property descriptions.
`;

function extractionOmitNote(omitFields?: readonly JevClosedField[]) {
	if (!omitFields?.length) return ``;
	return `\nThese judgments are already decided and are not in the output schema: ${omitFields.join(`, `)}. Extract only the remaining fields.`;
}

/**
 * Removes schema-required nulls from AI output so callers keep the old optional-field API.
 * @example
 * normalizeMsgAnalysisAnswer({ hasEventData: false, name: null, contact: null, tags: null })
 */
function normalizeMsgAnalysisAnswer(answer: Partial<RawMsgAnalysisAnswer>): MsgAnalysisAnswer {
	const result: MsgAnalysisAnswer = {
		hasEventData: answer.hasEventData === true,
	};

	if (answer.name != null) result.name = answer.name;
	if (answer.description != null) {
		result.description = normalizeDescription({
			description: answer.description,
			name: answer.name ?? null,
		});
	}
	if (answer.startDate != null) result.startDate = answer.startDate;
	if (answer.endDate != null) result.endDate = answer.endDate;
	if (answer.url != null) result.url = answer.url;
	if (answer.contact != null) result.contact = answer.contact;
	if (answer.contactAuthorForMore != null) result.contactAuthorForMore = answer.contactAuthorForMore;
	if (answer.price != null) result.price = answer.price;
	if (answer.venue != null) result.venue = answer.venue;
	if (answer.address != null) {
		result.address = ensureAddressIncludesCity({
			address: answer.address,
			city: answer.city ?? null,
		});
	}
	if (answer.attendanceMode != null) result.attendanceMode = answer.attendanceMode;
	if (answer.city != null) result.city = answer.city;
	if (answer.emojis != null) result.emojis = answer.emojis;
	if (answer.tags != null) result.tags = answer.tags;
	if (answer.isConscious != null) result.isConscious = answer.isConscious;

	return result;
}

/**
 * Models often keep the city only in `city` and drop it from the street line.
 * The address contract is the full address, including the city when we know it.
 */
export function ensureAddressIncludesCity(args: { address: string; city: string | null }) {
	const city = args.city?.trim();
	if (!city) return args.address;
	if (args.address.toLocaleLowerCase().includes(city.toLocaleLowerCase())) return args.address;
	return `${args.address}, ${city}`;
}

const EXISTING_SOURCE_URLS = WEBSITE_SCRAPE_SOURCE_URLS.filter((sourceUrl) => !sourceUrl.includes(`megatix.co.id`));
const EXISTING_SOURCE_MATCHERS = EXISTING_SOURCE_URLS.map((sourceUrl) => {
	const source = new URL(sourceUrl);
	return {
		hostname: normalizeSourceHostname(source.hostname),
		pathname: source.pathname,
	};
});
const MESSAGE_URL_REGEX = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_URL_PUNCTUATION_REGEX = /[)\]},.!?;:]+$/;

/**
 * Detects configured scrape-source links before AI extraction so source routing
 * is stable and cheap.
 * @example
 * getExistingSource(`More: https://sei.jetzt/event/demo`)
 */
export function getExistingSource(message: string) {
	for (const urlMatch of message.matchAll(MESSAGE_URL_REGEX)) {
		const source = getExistingSourceFromUrl(urlMatch[0]);
		if (source) return source;
	}
	return undefined;
}

function getExistingSourceFromUrl(urlCandidate: string) {
	const url = parseUrl(urlCandidate);
	if (!url) return undefined;

	const candidateHostname = normalizeSourceHostname(url.hostname);
	for (const source of EXISTING_SOURCE_MATCHERS) {
		if (candidateHostname !== source.hostname) continue;
		if (!url.pathname.startsWith(source.pathname)) continue;
		return source.hostname;
	}

	return undefined;
}

function parseUrl(urlCandidate: string) {
	try {
		return new URL(urlCandidate.replace(TRAILING_URL_PUNCTUATION_REGEX, ``));
	} catch {
		return undefined;
	}
}

function normalizeSourceHostname(hostname: string) {
	return hostname.toLowerCase().replace(/^www\./, ``);
}

/**
 * Applies deterministic description cleanup for rules that models often miss.
 * @example
 * normalizeDescription({ description: `Event\n\nMore: https://example.com`, name: `Event` })
 */
export function normalizeDescription(args: { description: string; name: string | null }) {
	const descriptionWithoutName = removeLeadingEventName({
		description: args.description,
		name: args.name,
	});
	return lineBreaksToBr(linkifyBareUrls(descriptionWithoutName));
}

/**
 * Converts plain-text line breaks to `<br>` but not more than 2 consecutive <br> tags.
 */
export function lineBreaksToBr(text: string): string {
	return stripDisallowedControls(text)
		.replace(/\r\n?/g, `\n`)
		.replaceAll(`\n`, `<br>`)
		.replace(/<br>(\s*<br>){2,}/g, `<br><br>`);
}

const LEADING_NAME_SEPARATOR_REGEX = /^(?:\s*\n+|\s*[:.\-–—]\s*)/;

function removeLeadingEventName(args: { description: string; name: string | null }) {
	if (!args.name) return args.description;
	const leadingNameEndIndex = findLeadingNameEndIndex({
		description: args.description,
		name: args.name,
	});
	if (leadingNameEndIndex === null) return args.description;

	const descriptionAfterName = args.description.slice(leadingNameEndIndex);
	if (!descriptionAfterName.trim()) return ``;
	if (!LEADING_NAME_SEPARATOR_REGEX.test(descriptionAfterName)) return args.description;

	return descriptionAfterName.replace(LEADING_NAME_SEPARATOR_REGEX, ``);
}

function findLeadingNameEndIndex(args: { description: string; name: string }) {
	const normalizedName = normalizeComparableText(args.name);
	if (!normalizedName) return null;

	let normalizedSoFar = ``;
	let originalIndex = 0;
	for (const char of args.description) {
		normalizedSoFar += normalizeComparableText(char);
		originalIndex += char.length;
		if (normalizedSoFar === normalizedName) return originalIndex;
		if (!normalizedName.startsWith(normalizedSoFar)) return null;
	}

	return null;
}

function normalizeComparableText(text: string) {
	return text.normalize(`NFKC`).toLocaleLowerCase();
}

const PRESERVED_HTML_ENTITY_REGEX = /&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/y;

/**
 * Wraps bare URLs in anchors while leaving existing anchor tags untouched.
 * @example
 * linkifyBareUrls(`More: https://example.com`)
 */
function linkifyBareUrls(text: string) {
	const linkified = text.replace(/https?:\/\/[^\s<]+/g, (match, offset) => {
		if (isInsideAnchorTag({ text, offset })) return match;

		const trailingPunctuation = match.match(TRAILING_URL_PUNCTUATION_REGEX)?.[0] ?? ``;
		const url = trailingPunctuation ? match.slice(0, -trailingPunctuation.length) : match;
		return `<a href="${escapeHtmlAttribute(url)}">${escapeHtmlText(url)}</a>${trailingPunctuation}`;
	});
	return rewriteRelativeAnchorHrefs(linkified);
}

function escapeHtmlAttribute(text: string) {
	return escapeHtmlText(text).replaceAll(`"`, `&quot;`).replaceAll(`'`, `&#39;`);
}

/** Escapes HTML special characters while preserving already-encoded entities. */
function escapeHtmlText(text: string) {
	let result = ``;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (char === `&`) {
			PRESERVED_HTML_ENTITY_REGEX.lastIndex = i;
			const entityMatch = PRESERVED_HTML_ENTITY_REGEX.exec(text);
			if (entityMatch) {
				result += entityMatch[0];
				i += entityMatch[0].length - 1;
				continue;
			}
			result += `&amp;`;
			continue;
		}
		if (char === `<`) {
			result += `&lt;`;
			continue;
		}
		if (char === `>`) {
			result += `&gt;`;
			continue;
		}
		result += char;
	}
	return result;
}

function isInsideAnchorTag(args: { text: string; offset: number }) {
	const anchorStart = args.text.lastIndexOf(`<a`, args.offset);
	if (anchorStart === -1) return false;

	const anchorEnd = args.text.lastIndexOf(`</a>`, args.offset);
	return anchorStart > anchorEnd;
}

const EXTRACTION_FIELDS = [
	`hasEventData`,
	`name`,
	`description`,
	`startDate`,
	`endDate`,
	`url`,
	`contact`,
	`contactAuthorForMore`,
	`price`,
	`venue`,
	`address`,
	`attendanceMode`,
	`city`,
	`emojis`,
	`tags`,
	`isConscious`,
] as const;

export function keptExtractionFields(omitFields: readonly string[] = []) {
	const omit = new Set(omitFields);
	return EXTRACTION_FIELDS.filter((field) => !omit.has(field));
}

/** Builds extraction schema with timezone and tag-list wording in property descriptions. */
function buildMsgAnalysisSchema(timezone: string, omitFields: readonly JevClosedField[] = []) {
	const schema = {
		type: `object`,
		properties: {
			hasEventData: {
				type: `boolean`,
				description: `Whether or not the message contains information about an event.`,
			},
			name: {
				type: [`string`, `null`],
				description: `The name of the event. Must be an exact copy from the message. Do not include html tags. If it is written in fancy unicode characters like ℬ for b or 𝐂 for C, convert it to normal characters. If the name begins with "Einladung zum" or something similar, remove that part as it is obvious that every event is an invitation. If the name contains a location like ".. in Berlin", remove that part. If there is no name in the text, create a short descriptive name with not much personality. Prefer descriptive names over names that are too short.`,
			},
			description: {
				type: [`string`, `null`],
				description: `An exact copy from the message, including html tags; do not convert <br> tags to line breaks. Preserve line breaks using \\n. Preserve emojis and other special characters. Do not include the extracted name of the event at the start. From extracted images only include information that is not already in the message. Do not include text from (company) logos. Do not include addresses or simple start/end dates/times`,
			},
			startDate: {
				type: [`string`, `null`],
				description: `The date and time of the event start. Assume ${timezone} time zone if no other country is mentioned. Return as ISO 8601 with timezone. If you can only find a date and not a time, assume start of the day. If multiple start dates are mentioned, take the one that is in the future and closest to today.`,
			},
			endDate: {
				type: [`string`, `null`],
				description: `The date and time of the event end. Assume ${timezone} time zone if no other country is mentioned. Return as ISO 8601 with timezone. Set null if not specified in the message.`,
			},
			url: {
				type: [`string`, `null`],
				description: `If the text contains a URL that likely represents the event and has more information about it, put it here. Never use Google Maps URLs. Never use URLs that start with "https://t.me".`,
			},
			contact: {
				type: [`array`, `null`],
				items: { type: `string` },
				description: `Contact or registration information. Each item must be a valid href value. Examples: https://exa.com, https://wa.me/+1234567890, mailto:ex@mpl.de, tel:+12345, tg://resolve?domain=username. List the main registration/contact method first.`,
			},
			contactAuthorForMore: {
				type: [`boolean`, `null`],
				description: `Whether the message states to contact the author of the message via messenger or phone to register, attend, or get more information about the event. Only true if there is no other means of contact specified in the message. For example, if a contact email is specified, this must be false.`,
			},
			price: {
				type: [`string`, `null`],
				description: `The price or cost of the event for the guest. As terse as possible, use currency symbols if currency is mentioned. If has multiple prices, use range. If confusing, return null. Do not include html tags.`,
			},
			venue: {
				type: [`string`, `null`],
				description: `Name of the location or venue where the event is taking place. Do not include html tags.`,
			},
			address: {
				type: [`string`, `null`],
				description: `Address of the event. Including venue name, street, city etc. Extract in a way that it can be used as input for google maps and is still human readable. Do not include html tags.`,
			},
			attendanceMode: {
				type: [`string`, `null`],
				enum: [`online`, `offline`, `offline+online`, null],
				description: `The method of attendance for the event. Use "online", "offline", or "offline+online" when both offline and online attendance are possible.`,
			},
			city: {
				type: [`string`, `null`],
				description: `Name of the city or town where the event is happening.`,
			},
			emojis: {
				type: [`string`, `null`],
				description: `Up to 3 emojis that describe the event.`,
			},
			tags: {
				type: [`array`, `null`],
				items: { type: `string` },
				description: TAG_SLUGS_AI_DESCRIPTION,
			},
			isConscious: {
				type: [`boolean`, `null`],
				description: `Whether the event is interesting to conscious people. Yes: Ecstatic dance, sexual, somatic, spiritual, community, self development, ritual, etc. No: club dance, pure sport, pure business, etc.`,
			},
		},
		required: keptExtractionFields(omitFields),
		additionalProperties: false,
	};
	const omit = new Set<string>(omitFields);
	for (const field of omit) delete schema.properties[field as keyof typeof schema.properties];
	return jsonSchema<RawMsgAnalysisAnswer>(schema as Parameters<typeof jsonSchema<RawMsgAnalysisAnswer>>[0]);
}

/**
 * Suggests catalog tag slugs from an event title and description.
 * @example
 * aiSuggestTagSlugs({ name: `Ecstatic Dance Berlin`, description: `<p>Barefoot dance</p>` })
 */
export async function aiSuggestTagSlugs({ name, description }: { name: string; description?: string | null }): Promise<string[]> {
	const descriptionText = trimAllWhitespaces(stripHtml(description ?? ``)) ?? ``;
	const text = descriptionText ? `Title: ${name}\n\nDescription: ${descriptionText}` : `Title: ${name}`;
	const tags = await suggestTagsWithJev(text);
	console.log(`[ai] Tag slugs generated for "${name}":`, tags);
	return tags;
}

/**
 * Picks one fitting emoji per offering title (same order as input).
 * Pass `reservedEmojis` for emojis already used elsewhere (e.g. extracted from titles).
 */
export async function aiPickEmojisForTitles({
	titles,
	reservedEmojis = [],
}: {
	titles: string[];
	reservedEmojis?: string[];
}): Promise<string[]> {
	if (!titles.length) return [];

	const reservedNote = reservedEmojis.length
		? `\nThese emojis are already taken and must not be used (including their male/female variants): ${reservedEmojis.join(` `)}`
		: ``;

	const { output } = await generateText({
		model: AI_LLM_MODEL,
		reasoning: `low`,
		output: Output.object({
			name: `titleEmojis`,
			schema: jsonSchema<{ emojis: string[] }>({
				type: `object`,
				properties: {
					emojis: {
						type: `array`,
						items: { type: `string` },
						description: `Exactly one unique emoji (or at most two) per title, same order as the input titles. No duplicates. Do not use both male and female versions of the same concept.`,
					},
				},
				required: [`emojis`],
				additionalProperties: false,
			}),
		}),
		instructions: `You pick a fitting emoji for each offering/service based only on the offering title text. Ignore personal names, author names, and provider names even if they appear in the title. Base the emoji on what the offering/service is about.

Rules:
- Return exactly one emoji string per title in the same order.
- Prefer a single emoji; at most two.
- Every emoji must be unique across the full list — never reuse the same emoji for different titles.
- Never use both a male and a female version of the same concept (for example not both 👨 and 👩, or 👨‍⚕️ and 👩‍⚕️). Prefer gender-neutral emojis (🧑 / 🧑‍⚕️ / 🧘) when possible. If one title already uses a gendered emoji, other titles must use a different unrelated emoji — not the opposite gender of the same concept.
- No text or explanation.${reservedNote}
- make sure the emoji look appealing for conscious people`,
		messages: [
			{
				role: `user`,
				content: titles.map((title, i) => `${i + 1}. ${title}`).join(`\n`),
			},
		],
	});

	return titles.map((_, i) => {
		const emoji = output.emojis[i]?.trim();
		if (!emoji) return `✨`;
		return emoji;
	});
}

export type MsgAnalysisAnswer = {
	hasEventData: boolean;
	contact?: string[];
	tags?: string[];
} & Partial<{
	existingSource: string;
	name: string;
	description: string;
	startDate: string;
	endDate: string;
	url: string;
	contactAuthorForMore: boolean;
	price: string;
	venue: string;
	address: string;
	attendanceMode: "online" | "offline" | "offline+online";
	structure: EventStructure;
	language: EventLanguage;
	city: string;
	emojis: string;
	isConscious: boolean;
}>;

export type AiImageInput =
	| string
	| URL
	| {
			image: AiImageValue;
			mediaType?: string;
	  };

type AiImageValue = ArrayBuffer | Buffer | Uint8Array | string | URL;

export const JEV_CLOSED_EXTRACTION_FIELDS = [`hasEventData`, `isConscious`, `tags`, `attendanceMode`, `contactAuthorForMore`] as const;

export type JevClosedField = (typeof JEV_CLOSED_EXTRACTION_FIELDS)[number];

export type AiExtractEventDataArgs = {
	message: string;
	messageDate: Date;
	timezone: string;
	authorName?: string;
	imageInputs?: (AiImageInput | undefined)[];
	eventIsDefinitelyConscious: boolean;
	omitFields?: readonly JevClosedField[];
};

type RawMsgAnalysisAnswer = {
	hasEventData: boolean;
	name: string | null;
	description: string | null;
	startDate: string | null;
	endDate: string | null;
	url: string | null;
	contact: string[] | null;
	contactAuthorForMore: boolean | null;
	price: string | null;
	venue: string | null;
	address: string | null;
	attendanceMode: "online" | "offline" | "offline+online" | null;
	city: string | null;
	emojis: string | null;
	tags: string[] | null;
	isConscious: boolean | null;
};

export const eventLanguages = [
	`english`,
	`spanish`,
	`portuguese`,
	`french`,
	`german`,
	`dutch`,
	`russian`,
	`ukrainian`,
	`other`,
	`multiple`,
] as const;

export type EventLanguage = (typeof eventLanguages)[number];
