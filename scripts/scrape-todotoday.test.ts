import { describe, expect, it } from 'vitest';
import { collectContactLinks, getLocationHrefs, locationSlugFromHref, parseTodoGoRedirect } from './scrape-todotoday';

const homeHtml = `
<div class="todo-home-locations">
	<a class="todo-home-card" href="https://todo.today/bangkok/">Bangkok</a>
	<a class="todo-home-card" href="https://todo.today/ubud/" aria-label="Check in to Ubud">Ubud</a>
	<a class="todo-home-card" href="/canggu/">Canggu</a>
	<a class="todo-home-card" href="https://todo.today/ubud/">Ubud again</a>
</div>
<a href="https://todo.today/join/">Join</a>
<a href="https://todo.today/locations/">Locations</a>
<a class="tt-bottom-nav__item" href="https://todo.today/koh-phangan/">Home</a>
`;

describe(`Todo.Today location discovery`, () => {
	it(`keeps only home-page location card hrefs, in page order`, () => {
		expect(getLocationHrefs(homeHtml)).toEqual([`https://todo.today/bangkok/`, `https://todo.today/ubud/`, `/canggu/`]);
	});

	it(`reads a location slug from absolute and relative card hrefs`, () => {
		expect(locationSlugFromHref(`https://todo.today/koh-phangan/`)).toBe(`koh-phangan`);
		expect(locationSlugFromHref(`/kuta-lombok/`)).toBe(`kuta-lombok`);
		expect(locationSlugFromHref(`https://todo.today/locations/`)).toBe(`locations`);
		expect(locationSlugFromHref(`https://example.com/ubud/`)).toBeUndefined();
		expect(locationSlugFromHref(`https://todo.today/guides/some-guide/`)).toBeUndefined();
	});
});

describe(`Todo.Today contact links`, () => {
	it(`reads the booking destination from a /go/ page that answers 404`, () => {
		const html = `<!DOCTYPE html><html><head><title>Redirecting...</title></head><body><script>window.location.replace("https:\\/\\/wa.me\\/6285738272701?text=Hello");</script><noscript><meta http-equiv="refresh" content="0;url=https://wa.me/6285738272701?text=Hello%2C%20via%20todo.today"></noscript></body></html>`;
		expect(parseTodoGoRedirect(html)).toBe(`https://wa.me/6285738272701?text=Hello, via todo.today`);
	});

	it(`reads a script-only redirect when there is no meta refresh`, () => {
		const html = `<script>window.location.replace("https:\\/\\/megatix.co.id\\/events\\/water");</script>`;
		expect(parseTodoGoRedirect(html)).toBe(`https://megatix.co.id/events/water`);
	});

	it(`keeps an external contact when the URL text mentions todo.today`, () => {
		expect(
			collectContactLinks([
				`https://wa.me/6285738272701?text=Link%3A%20https%3A%2F%2Ftodo.today%2Fvt3s4`,
				`https://todo.today/go/vt3s4`,
				`https://api.whatsapp.com/send?phone=628111`,
				`https://megatix.co.id/events/abc`,
			]),
		).toEqual([
			`https://wa.me/6285738272701?text=Link%3A%20https%3A%2F%2Ftodo.today%2Fvt3s4`,
			`https://wa.me/628111`,
			`https://megatix.co.id/events/abc`,
		]);
	});
});
