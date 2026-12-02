import { expect, test } from "./helpers/fixtures";
import { clearTestEvents, createEvents, createMeditationEvent } from "./helpers/seed";
import { setEventLocationFilterCookie, setGermanLocale, waitForClientHydration } from "./helpers/offering-test-utils";

const berlin = { lat: 52.52, lng: 13.405 };
const midrange = { lat: 53.24, lng: 13.405 };

test.describe(`events wider radius fallback`, () => {
	test.beforeEach(async ({ page }) => {
		await setGermanLocale(page);
		await clearTestEvents(page);
	});

	test.afterEach(async ({ page }) => {
		await clearTestEvents(page);
	});

	test(`shows labeled events from the next larger radius when the selected radius is empty`, async ({ page }) => {
		const events = Array.from({ length: 11 }, (_, index) =>
			createMeditationEvent({
				name: `Wider Radius Event ${index + 1}`,
				latitude: midrange.lat,
				longitude: midrange.lng,
				address: [`Neuruppin`],
				sourceUrl: `https://example.com/wider-radius-event-${index + 1}`,
			}),
		);
		await createEvents(page, events);

		await setEventLocationFilterCookie(page, {
			plzCity: `Berlin`,
			distance: `50`,
			lat: berlin.lat,
			lng: berlin.lng,
		});
		await page.goto(`/`);
		await waitForClientHydration(page);

		await expect(page.getByTestId(`events-no-results`)).toContainText(`Keine Events in diesem Radius gefunden`);
		await expect(page.getByTestId(`events-no-results-radius-select`)).toHaveValue(`50`);
		await expect(page.getByTestId(`events-wider-radius-label`)).toContainText(`Nachfolgend Events im Radius von 100 km`);
		await expect(page.getByTestId(`events-wider-radius-few`)).toHaveCount(0);
		await expect(page.getByTestId(`events-wider-radius-results`).getByTestId(`event-card`)).toHaveCount(8);
		await expect(page.getByTestId(`event-card-title`).first()).toContainText(`Wider Radius Event`);
	});

	test(`shows few-results messaging when only a small wider-radius set exists`, async ({ page }) => {
		await createEvents(page, [
			createMeditationEvent({
				name: `Sparse Wider Event`,
				latitude: midrange.lat,
				longitude: midrange.lng,
				address: [`Neuruppin`],
				sourceUrl: `https://example.com/sparse-wider-event`,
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

		await expect(page.getByTestId(`events-no-results`)).toContainText(`Keine Events in diesem Radius gefunden`);
		await expect(page.getByTestId(`events-wider-radius-label`)).toContainText(`Nachfolgend Events im Radius von 100 km`);
		await expect(page.getByTestId(`events-wider-radius-few`)).toContainText(`Nur wenige Treffer in einem größeren Radius.`);
		await expect(page.getByTestId(`event-card-title`)).toContainText(`Sparse Wider Event`);
	});
});
