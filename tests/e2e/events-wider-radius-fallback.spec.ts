import { expect, test } from "./helpers/fixtures";
import { clearTestEvents, createEvents, createMeditationEvent } from "./helpers/seed";
import { setEventLocationFilterCookie, setGermanLocale, waitForClientHydration } from "./helpers/offering-test-utils";

const berlin = { lat: 52.52, lng: 13.405 };
const ring100 = { lat: 53.24, lng: 13.405 }; // ~80 km north of Berlin
const ring150 = { lat: 53.65, lng: 13.405 }; // ~126 km north of Berlin

test.describe(`events wider radius fallback`, () => {
	test.beforeEach(async ({ page }) => {
		await setGermanLocale(page);
		await clearTestEvents(page);
	});

	test.afterEach(async ({ page }) => {
		await clearTestEvents(page);
	});

	test(`extends to the smallest radius reaching at least 15 events, updates the location input radius, and supports endless scroll`, async ({
		page,
	}) => {
		const baseTime = Date.now() + 24 * 60 * 60 * 1000;
		const events100 = Array.from({ length: 5 }, (_, index) =>
			createMeditationEvent({
				name: `Ring100 Event ${index + 1}`,
				latitude: ring100.lat,
				longitude: ring100.lng,
				address: [`Neuruppin`],
				sourceUrl: `https://example.com/ring100-event-${index + 1}`,
				startAt: new Date(baseTime + index * 60 * 60 * 1000).toISOString(),
			}),
		);
		const events150 = Array.from({ length: 11 }, (_, index) =>
			createMeditationEvent({
				name: `Ring150 Event ${index + 1}`,
				latitude: ring150.lat,
				longitude: ring150.lng,
				address: [`Neustrelitz`],
				sourceUrl: `https://example.com/ring150-event-${index + 1}`,
				startAt: new Date(baseTime + (index + 10) * 60 * 60 * 1000).toISOString(),
			}),
		);
		await createEvents(page, [...events100, ...events150]);

		await setEventLocationFilterCookie(page, {
			plzCity: `Berlin`,
			distance: `50`,
			lat: berlin.lat,
			lng: berlin.lng,
		});
		await page.goto(`/`);
		await waitForClientHydration(page);

		await expect(page.getByTestId(`events-extended-radius-label`)).toContainText(
			`Keine Events im Radius von 50 km gefunden. Der Radius wurde daher auf 150 km erweitert.`,
		);
		await expect(page.getByTestId(`events-extended-radius-few`)).toHaveCount(0);
		await expect(page.getByTestId(`plzCityInput-header-summary`)).toContainText(`150 km`);
		await expect(page.getByTestId(`event-card`)).toHaveCount(8);

		// Trigger endless scroll to load the second page of extended-radius results
		await page.getByTestId(`events-load-more`).scrollIntoViewIfNeeded();
		await expect(page.getByTestId(`event-card`)).toHaveCount(16, { timeout: 10000 });

		// Extended-radius notice stays visible and radius controls reflect the widened 150 km radius
		await expect(page.getByTestId(`events-extended-radius-label`)).toContainText(`150 km erweitert`);
		await expect(page.getByTestId(`events-no-results`)).toContainText(`Keine weiteren Events gefunden`);
		await expect(page.getByTestId(`events-no-results-radius-select`)).toHaveValue(`150`);
	});

	test(`falls back to the first larger radius with few-results copy when no step reaches 15`, async ({ page }) => {
		const baseTime = Date.now() + 24 * 60 * 60 * 1000;
		await createEvents(page, [
			createMeditationEvent({
				name: `Sparse Wider Event 1`,
				latitude: ring100.lat,
				longitude: ring100.lng,
				address: [`Neuruppin`],
				sourceUrl: `https://example.com/sparse-wider-event-1`,
				startAt: new Date(baseTime).toISOString(),
			}),
			createMeditationEvent({
				name: `Sparse Wider Event 2`,
				latitude: ring100.lat,
				longitude: ring100.lng,
				address: [`Neuruppin`],
				sourceUrl: `https://example.com/sparse-wider-event-2`,
				startAt: new Date(baseTime + 2 * 60 * 60 * 1000).toISOString(),
			}),
		]);

		await setEventLocationFilterCookie(page, {
			plzCity: `Berlin`,
			distance: `50`,
			lat: berlin.lat,
			lng: berlin.lng,
		});
		await page.goto(`/`);
		await waitForClientHydration(page);

		await expect(page.getByTestId(`events-extended-radius-label`)).toContainText(
			`Keine Events im Radius von 50 km gefunden. Der Radius wurde daher auf 100 km erweitert.`,
		);
		await expect(page.getByTestId(`events-extended-radius-few`)).toContainText(
			`Auch im größeren Radius gibt es aktuell nur wenige Treffer.`,
		);
		await expect(page.getByTestId(`plzCityInput-header-summary`)).toContainText(`100 km`);
		await expect(page.getByTestId(`event-card`)).toHaveCount(2);
		await expect(page.getByTestId(`events-no-results-radius-select`)).toHaveValue(`100`);
	});
});
