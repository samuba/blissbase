import { describe, expect, it } from "vitest";
import {
	filterPosthogBrowserNoise,
	isBrowserNoiseException,
	isBrowserNoiseExceptionMessage,
} from "./posthog";

describe(`browser noise filters`, () => {
	it(`matches ResizeObserver loop messages`, () => {
		expect(
			isBrowserNoiseExceptionMessage(`ResizeObserver loop completed with undelivered notifications.`),
		).toBe(true);
		expect(isBrowserNoiseExceptionMessage(`ResizeObserver loop limit exceeded`)).toBe(true);
		expect(isBrowserNoiseException(new Error(`ResizeObserver loop completed with undelivered notifications.`))).toBe(
			true,
		);
	});

	it(`still matches existing extension noise`, () => {
		expect(isBrowserNoiseExceptionMessage(`Something __firefox__ broke`)).toBe(true);
		expect(isBrowserNoiseExceptionMessage(`__gCrWeb bridge`)).toBe(true);
		expect(isBrowserNoiseExceptionMessage(`window.ethereum is not a function`)).toBe(true);
	});

	it(`does not match unrelated exceptions`, () => {
		expect(isBrowserNoiseExceptionMessage(`Failed to fetch`)).toBe(false);
		expect(isBrowserNoiseExceptionMessage(undefined)).toBe(false);
	});

	it(`drops ResizeObserver $exception events in before_send`, () => {
		const dropped = filterPosthogBrowserNoise({
			event: `$exception`,
			properties: {
				$exception_values: [`ResizeObserver loop completed with undelivered notifications.`],
			},
		} as never);
		expect(dropped).toBeNull();

		const kept = filterPosthogBrowserNoise({
			event: `$exception`,
			properties: {
				$exception_values: [`Failed to fetch`],
			},
		} as never);
		expect(kept?.event).toBe(`$exception`);
	});
});
