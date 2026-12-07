import { describe, expect, it } from 'vitest';
import {
	cidFromFeatureId,
	coordinatesFromGeocodePayload,
	coordinatesFromMapsEmbed,
	coordinatesFromMapsUrl,
	featureIdFromMapsHtml,
} from './scrape-balievents';

describe(`BaliEvents coordinates`, () => {
	it(`prefers the place pin in a Maps URL over the viewport center`, () => {
		const url = `https://www.google.com/maps/place/The+Mesa+Bali/@-8.6597826,115.1372837,17z/data=!3d-8.6597879!4d115.1398586`;
		expect(coordinatesFromMapsUrl(url)).toEqual({ lat: -8.6597879, lng: 115.1398586 });
	});

	it(`prefers the directions pin over the viewport center`, () => {
		const url = `https://www.google.com/maps/dir//Arkamara/@-8.6459093,115.1296247,15z/data=!4m8!1d115.2528199!2d-8.5219558`;
		expect(coordinatesFromMapsUrl(url)).toEqual({ lat: -8.5219558, lng: 115.2528199 });
	});

	it(`reads an @lat,lng pair when the URL has no place pin`, () => {
		expect(coordinatesFromMapsUrl(`https://www.google.com/maps/@-8.50685,115.262,15z`)).toEqual({
			lat: -8.50685,
			lng: 115.262,
		});
	});

	it(`reads the place point from a Maps embed page`, () => {
		const html = `initEmbed([[["0x2dd239d91617b311:0xfbb4b6c8086ebff9","IZE Canggu, Pererenan, Bali",[-8.6482621,115.1241445]]]])`;
		expect(coordinatesFromMapsEmbed(html)).toEqual({ lat: -8.6482621, lng: 115.1241445 });
	});

	it(`reads the cid from a place page feature id`, () => {
		const html = `<a href="/maps/preview/place?pb=%211m14%211s0x2dd239d91617b311%3A0xfbb4b6c8086ebff9%213m12">`;
		expect(featureIdFromMapsHtml(html)).toBe(`0x2dd239d91617b311:0xfbb4b6c8086ebff9`);
		expect(cidFromFeatureId(`0x2dd239d91617b311:0xfbb4b6c8086ebff9`)).toBe(`18137322569579020281`);
	});

	it(`reads a place id geocode result and ignores an empty one`, () => {
		expect(
			coordinatesFromGeocodePayload({
				status: `OK`,
				results: [{ geometry: { location: { lat: -8.65, lng: 115.12 } } }],
			}),
		).toEqual({ lat: -8.65, lng: 115.12 });
		expect(coordinatesFromGeocodePayload({ status: `ZERO_RESULTS`, results: [] })).toBeUndefined();
	});
});
