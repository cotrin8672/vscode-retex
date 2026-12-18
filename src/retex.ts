// retex releases and the installed copies. No VS Code imports, so plain Node can test it.
import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

const RELEASES_URL = "https://gitlab.com/api/v4/projects/severin-lemaignan%2Fretex/releases?per_page=20";
const DAY_MS = 24 * 60 * 60 * 1000;

export interface Release {
	version: string;
	releasedAt: Date;
	url: string;
}

export function assetSuffix(platform: string = process.platform, arch: string = process.arch): string {
	if (platform === "win32" && arch === "x64") return "-x86_64-windows.zip";
	if (platform === "linux" && arch === "x64") return "-x86_64-linux.tar.gz";
	if (platform === "darwin" && arch === "arm64") return "-aarch64-macos.tar.gz";
	if (platform === "darwin" && arch === "x64") return "-x86_64-macos.tar.gz";
	throw new Error(`retex は ${platform}/${arch} 向けのビルドを配布していません`);
}

export function exeName(platform: string = process.platform): string {
	return platform === "win32" ? "retex.exe" : "retex";
}

export function compareVersions(a: string, b: string): number {
	const pa = a.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
	const pb = b.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (d !== 0) return d;
	}
	return 0;
}

/** GitLab's release list -> releases that ship an archive for this platform, newest first. */
export function parseReleases(json: unknown, suffix: string): Release[] {
	if (!Array.isArray(json)) throw new Error("GitLab から想定外の応答がありました");
	const releases: Release[] = [];
	for (const r of json) {
		const links: unknown[] = r?.assets?.links ?? [];
		const link = links.find((l: any) => typeof l?.url === "string" && l.url.endsWith(suffix)) as { url: string } | undefined;
		if (link && r.tag_name && r.released_at) {
			releases.push({ version: String(r.tag_name).replace(/^v/, ""), releasedAt: new Date(r.released_at), url: link.url });
		}
	}
	return releases.sort((x, y) => compareVersions(y.version, x.version));
}

/** The newest release that has been out for at least minAgeDays. */
export function pickRelease(releases: Release[], minAgeDays: number, now: Date = new Date()): Release | undefined {
	return releases.find((r) => now.getTime() - r.releasedAt.getTime() >= minAgeDays * DAY_MS);
}

export async function fetchReleases(): Promise<Release[]> {
	const res = await fetch(RELEASES_URL, { headers: { "User-Agent": "vscode-retex" } });
	if (!res.ok) throw new Error(`GitLab からリリース一覧を取得できませんでした (HTTP ${res.status})`);
	return parseReleases(await res.json(), assetSuffix());
}

export async function download(url: string, file: string): Promise<void> {
	const res = await fetch(url, { headers: { "User-Agent": "vscode-retex" } });
	if (!res.ok || !res.body) throw new Error(`ダウンロードに失敗しました (HTTP ${res.status}): ${url}`);
	await pipeline(Readable.fromWeb(res.body as any), createWriteStream(file));
}

export async function versionOf(exe: string): Promise<string | undefined> {
	try {
		const { stdout } = await run(exe, ["--version"], { timeout: 60_000 });
		return /retex (\S+)/.exec(stdout)?.[1];
	} catch {
		return undefined;
	}
}

const LOCK_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Retry fn while Windows reports the file as locked. Antivirus scanners hold a freshly downloaded
 * executable open for a while after it first runs, and renaming its folder fails meanwhile.
 */
export async function retryWhileLocked<T>(fn: () => Promise<T>, timeoutMs = 30_000, delayMs = 250): Promise<T> {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			return await fn();
		} catch (e: any) {
			if (!LOCK_CODES.has(e?.code) || Date.now() >= end) throw e;
			await new Promise((r) => setTimeout(r, delayMs));
		}
	}
}

const rename = (from: string, to: string) => retryWhileLocked(() => fs.rename(from, to));

async function exists(p: string): Promise<boolean> {
	return fs.access(p).then(() => true, () => false);
}

async function findFile(dir: string, name: string): Promise<string | undefined> {
	for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
		const p = path.join(dir, entry.name);
		if (entry.isFile() && entry.name === name) return p;
		if (entry.isDirectory()) {
			const found = await findFile(p, name);
			if (found) return found;
		}
	}
	return undefined;
}

// Git for Windows' GNU tar may come first on PATH and cannot read zip files; Windows' bsdtar can.
function tarCommand(): string {
	return process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
}

/**
 * <dir>/current holds the retex in use and <dir>/prev the one before, for rolling back.
 * Updating is split in two so the language server keeps running while the download is tested.
 */
export class Store {
	constructor(readonly dir: string) {}

	get current(): string {
		return path.join(this.dir, "current", exeName());
	}

	get previous(): string {
		return path.join(this.dir, "prev", exeName());
	}

	hasCurrent(): Promise<boolean> {
		return exists(this.current);
	}

	hasPrevious(): Promise<boolean> {
		return exists(this.previous);
	}

	/** Download a release and check that it runs. Returns the staged directory for commit(). */
	async stage(release: Release, report: (message: string) => void = () => {}): Promise<string> {
		const staging = path.join(this.dir, `staging-${Date.now()}`);
		await fs.mkdir(staging, { recursive: true });
		try {
			report(`retex ${release.version} をダウンロードしています`);
			const archive = path.join(staging, path.posix.basename(new URL(release.url).pathname));
			await download(release.url, archive);
			const extracted = path.join(staging, "x");
			await fs.mkdir(extracted);
			await run(tarCommand(), ["-xf", archive, "-C", extracted]);
			const exe = await findFile(extracted, exeName());
			if (!exe) throw new Error("ダウンロードしたアーカイブに retex が入っていません");
			if (process.platform !== "win32") await fs.chmod(exe, 0o755);
			if (!(await versionOf(exe))) throw new Error("ダウンロードした retex が起動しません");
			report("初回ビルドの準備をしています (retex prepare)");
			await run(exe, ["prepare"], { timeout: 15 * 60_000 });
			const ready = path.join(staging, "ready");
			await fs.mkdir(ready);
			await rename(exe, path.join(ready, exeName()));
			return ready;
		} catch (e) {
			await fs.rm(staging, { recursive: true, force: true });
			throw e;
		}
	}

	/** Make a staged retex current, keeping the old one as prev. Stop every process using it first. */
	async commit(ready: string): Promise<void> {
		const current = path.dirname(this.current);
		const prev = path.dirname(this.previous);
		await retryWhileLocked(() => fs.rm(prev, { recursive: true, force: true }));
		if (await exists(current)) await rename(current, prev);
		await rename(ready, current);
		await this.cleanStaging();
	}

	/** Swap current and prev, so a second rollback undoes the first. */
	async rollback(): Promise<void> {
		const current = path.dirname(this.current);
		const prev = path.dirname(this.previous);
		const swap = path.join(this.dir, "swap");
		await retryWhileLocked(() => fs.rm(swap, { recursive: true, force: true }));
		await rename(current, swap);
		await rename(prev, current);
		await rename(swap, prev);
	}

	async cleanStaging(): Promise<void> {
		for (const name of await fs.readdir(this.dir).catch(() => [] as string[])) {
			// Best effort: a scanner may still hold a file; the next start cleans it up.
			if (name.startsWith("staging-")) await fs.rm(path.join(this.dir, name), { recursive: true, force: true }).catch(() => {});
		}
	}
}

export interface ExtensionRelease {
	version: string;
	url: string;
}

/** The newest .vsix attached to the extension's GitHub releases, if any. */
export async function latestExtensionRelease(repo: string): Promise<ExtensionRelease | undefined> {
	const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
		headers: { Accept: "application/vnd.github+json", "User-Agent": "vscode-retex" },
	});
	if (res.status === 404) return undefined;
	if (!res.ok) throw new Error(`GitHub からリリースを取得できませんでした (HTTP ${res.status})`);
	const json: any = await res.json();
	const asset = (json.assets ?? []).find((a: any) => typeof a?.name === "string" && a.name.endsWith(".vsix"));
	return asset ? { version: String(json.tag_name).replace(/^v/, ""), url: asset.browser_download_url } : undefined;
}
