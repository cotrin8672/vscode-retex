import * as assert from "node:assert/strict";
import { test } from "node:test";
import { assetSuffix, compareVersions, parseReleases, pickRelease, retryWhileLocked } from "../retex";

const gitlab = [
	{
		tag_name: "2.10.10",
		released_at: "2026-12-16T10:00:00Z",
		assets: {
			links: [
				{ url: "https://example.org/retex-2.10.10-x86_64-windows.zip" },
				{ url: "https://example.org/retex-2.10.10-x86_64-linux.tar.gz" },
			],
		},
	},
	{
		tag_name: "2.10.9",
		released_at: "2026-12-14T10:00:00Z",
		assets: { links: [{ url: "https://example.org/retex-2.10.9-x86_64-windows.zip" }] },
	},
	{
		tag_name: "2.10.8",
		released_at: "2026-12-12T10:00:00Z",
		assets: { links: [{ url: "https://example.org/retex-2.10.8-x86_64-linux.tar.gz" }] },
	},
];

test("compareVersions orders numerically", () => {
	assert.ok(compareVersions("2.10.10", "2.10.9") > 0);
	assert.ok(compareVersions("2.9.0", "2.10.0") < 0);
	assert.equal(compareVersions("2.10.8", "2.10.8"), 0);
});

test("parseReleases keeps the platform's archive, newest first", () => {
	const win = parseReleases(gitlab, "-x86_64-windows.zip");
	assert.deepEqual(win.map((r) => r.version), ["2.10.10", "2.10.9"]);
	assert.equal(win[0].url, "https://example.org/retex-2.10.10-x86_64-windows.zip");
	assert.deepEqual(parseReleases(gitlab, "-x86_64-linux.tar.gz").map((r) => r.version), ["2.10.10", "2.10.8"]);
	assert.throws(() => parseReleases({ message: "404" }, "-x86_64-windows.zip"));
});

test("pickRelease skips releases younger than the minimum age", () => {
	const win = parseReleases(gitlab, "-x86_64-windows.zip");
	const now = new Date("2026-12-17T12:00:00Z");
	assert.equal(pickRelease(win, 3, now)?.version, "2.10.9");
	assert.equal(pickRelease(win, 0, now)?.version, "2.10.10");
	assert.equal(pickRelease(win, 30, now), undefined);
});

test("retryWhileLocked retries Windows lock errors, then gives up; other errors fail at once", async () => {
	const locked = () => Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
	let calls = 0;
	assert.equal(await retryWhileLocked(async () => (++calls < 3 ? Promise.reject(locked()) : "ok"), 1000, 1), "ok");
	assert.equal(calls, 3);

	calls = 0;
	await assert.rejects(retryWhileLocked(async () => { calls++; throw locked(); }, 30, 5), /EPERM/);
	assert.ok(calls > 1);

	calls = 0;
	await assert.rejects(retryWhileLocked(async () => { calls++; throw Object.assign(new Error("nope"), { code: "ENOENT" }); }, 1000, 1), /nope/);
	assert.equal(calls, 1);
});

test("assetSuffix covers the published builds only", () => {
	assert.equal(assetSuffix("win32", "x64"), "-x86_64-windows.zip");
	assert.equal(assetSuffix("linux", "x64"), "-x86_64-linux.tar.gz");
	assert.equal(assetSuffix("darwin", "arm64"), "-aarch64-macos.tar.gz");
	assert.throws(() => assetSuffix("linux", "arm64"));
});
