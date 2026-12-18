import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { LanguageClient, type LanguageClientOptions, type ServerOptions } from "vscode-languageclient/node";
import {
	compareVersions,
	download,
	fetchReleases,
	latestExtensionRelease,
	pickRelease,
	type Release,
	Store,
	versionOf,
} from "./retex";

const EXTENSION_REPO = "cotrin8672/vscode-retex";
const DAY_MS = 24 * 60 * 60 * 1000;

let client: LanguageClient | undefined;
let store: Store;
let output: vscode.OutputChannel;
let status: vscode.StatusBarItem;
let context: vscode.ExtensionContext;
let busy = false;

function config() {
	return vscode.workspace.getConfiguration("retex");
}

/** A user-chosen retex is used as is; the extension then neither installs nor updates it. */
function customPath(): string | undefined {
	return config().get<string>("path")?.trim() || undefined;
}

function retexPath(): string {
	return customPath() ?? store.current;
}

function log(message: string) {
	output.appendLine(`[${new Date().toLocaleTimeString()}] ${message}`);
}

export async function activate(ctx: vscode.ExtensionContext) {
	context = ctx;
	output = vscode.window.createOutputChannel("retex");
	store = new Store(path.join(ctx.globalStorageUri.fsPath, "retex"));
	status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
	status.command = "retex.menu";
	ctx.subscriptions.push(
		output,
		status,
		vscode.commands.registerCommand("retex.menu", showMenu),
		vscode.commands.registerCommand("retex.checkForUpdates", () => checkForUpdates(true)),
		vscode.commands.registerCommand("retex.rollback", rollback),
		vscode.commands.registerCommand("retex.restartServer", restartServer),
		vscode.commands.registerCommand("retex.showOutput", () => output.show()),
	);

	if (!customPath()) {
		// LaTeX Workshop runs in this extension host, so its "retex" recipe and the terminals find the managed copy.
		const bin = path.dirname(store.current);
		process.env.PATH = bin + path.delimiter + (process.env.PATH ?? "");
		ctx.environmentVariableCollection.prepend("PATH", bin + path.delimiter);
		await store.cleanStaging();
		if (!(await store.hasCurrent()) && !(await installFirst())) {
			void updateStatus();
			// A fixed version of this extension must still reach users whose retex install failed.
			void checkExtensionUpdate(false).catch((e) => log(`拡張機能の更新を確認できませんでした: ${e instanceof Error ? e.message : e}`));
			return;
		}
	}

	await startServer();
	void updateStatus();
	void checkForUpdates(false);
}

export async function deactivate() {
	await client?.stop();
}

async function installFirst(): Promise<boolean> {
	try {
		await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Notification, title: "retex をインストールしています" },
			async (progress) => {
				const releases = await fetchReleases();
				const release = pickRelease(releases, config().get<number>("minReleaseAgeDays", 3)) ?? releases[0];
				if (!release) throw new Error("この環境向けの retex のリリースが見つかりません");
				const ready = await store.stage(release, (m) => progress.report({ message: m }));
				await store.commit(ready);
				log(`retex ${release.version} をインストールしました`);
			},
		);
		await context.globalState.update("lastCheck", Date.now());
		return true;
	} catch (e) {
		fail("retex をインストールできませんでした（ウィンドウを再読み込みするとやり直します）", e);
		return false;
	}
}

async function startServer() {
	const serverOptions: ServerOptions = { command: retexPath(), args: ["lsp"] };
	const clientOptions: LanguageClientOptions = {
		documentSelector: ["latex", "tex", "bibtex"].map((language) => ({ scheme: "file", language })),
		outputChannel: output,
	};
	client = new LanguageClient("retex", "retex", serverOptions, clientOptions);
	try {
		await client.start();
	} catch (e) {
		fail("retex の言語サーバーを起動できませんでした", e);
	}
}

async function stopServer() {
	const c = client;
	client = undefined;
	await c?.stop().catch(() => {});
}

async function restartServer() {
	await stopServer();
	await startServer();
}

async function updateStatus() {
	const version = await versionOf(retexPath());
	status.text = version ? `$(file-pdf) retex ${version}` : "$(warning) retex";
	status.tooltip = version ? `retex ${version}\nクリックでメニューを開く` : "retex が見つかりません";
	status.show();
}

async function showMenu() {
	const items: (vscode.QuickPickItem & { run: () => unknown })[] = [
		{ label: "$(sync) 更新を確認", run: () => checkForUpdates(true) },
		{ label: "$(history) 前のバージョンに戻す", run: rollback },
		{ label: "$(debug-restart) 言語サーバーを再起動", run: restartServer },
		{ label: "$(output) ログを表示", run: () => output.show() },
	];
	const picked = await vscode.window.showQuickPick(items, { placeHolder: status.tooltip?.toString().split("\n")[0] });
	await picked?.run();
}

/** Ask before every update: retex releases almost daily, and a thesis deadline is no time for surprises. */
async function checkForUpdates(manual: boolean) {
	if (busy) return;
	const lastCheck = context.globalState.get<number>("lastCheck", 0);
	const interval = config().get<number>("checkIntervalDays", 1) * DAY_MS;
	if (!manual && (config().get("updates") === "never" || Date.now() - lastCheck < interval)) return;
	busy = true;
	try {
		await context.globalState.update("lastCheck", Date.now());
		await checkExtensionUpdate(manual);
		if (customPath()) {
			if (manual) vscode.window.showInformationMessage("retex.path を指定しているので、retex の更新は行いません。");
			return;
		}
		const installed = await versionOf(store.current);
		const release = pickRelease(await fetchReleases(), config().get<number>("minReleaseAgeDays", 3));
		if (!release || (installed && compareVersions(release.version, installed) <= 0)) {
			if (manual) vscode.window.showInformationMessage(`retex ${installed ?? ""} は最新です。`);
			return;
		}
		if (!manual && context.globalState.get("skippedVersion") === release.version) return;
		const answer = await vscode.window.showInformationMessage(
			`retex ${release.version} が出ています（今は ${installed ?? "不明"}）。更新しますか？`,
			"更新",
			"このバージョンはスキップ",
		);
		if (answer === "更新") await update(release, installed);
		else if (answer === "このバージョンはスキップ") await context.globalState.update("skippedVersion", release.version);
	} catch (e) {
		if (manual) fail("更新を確認できませんでした", e);
		else log(`更新の確認に失敗しました: ${e instanceof Error ? e.message : e}`);
	} finally {
		busy = false;
	}
}

async function update(release: Release, from: string | undefined) {
	await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: `retex ${release.version} に更新しています` },
		async (progress) => {
			const ready = await store.stage(release, (m) => progress.report({ message: m }));
			// Windows cannot replace a running executable, so the server stops only for the swap.
			await stopServer();
			try {
				await store.commit(ready);
			} finally {
				await startServer();
			}
		},
	);
	log(`retex を ${from ?? "?"} から ${release.version} に更新しました`);
	await updateStatus();
	vscode.window.showInformationMessage(
		`retex を ${release.version} に更新しました。不具合があれば「retex: 前のバージョンに戻す」で戻せます。`,
	);
}

async function rollback() {
	if (customPath()) {
		vscode.window.showInformationMessage("retex.path を指定しているので、元に戻す操作はできません。");
		return;
	}
	if (!(await store.hasPrevious())) {
		vscode.window.showInformationMessage("戻せる前のバージョンがありません。");
		return;
	}
	await stopServer();
	try {
		await store.rollback();
	} catch (e) {
		fail("前のバージョンに戻せませんでした", e);
	} finally {
		await startServer();
	}
	const version = await versionOf(store.current);
	log(`retex を ${version} に戻しました`);
	await updateStatus();
	vscode.window.showInformationMessage(`retex を ${version} に戻しました。`);
}

/** Installed from a .vsix, the extension is not updated by VS Code, so it looks at its own GitHub releases. */
async function checkExtensionUpdate(manual: boolean) {
	const mine = String(context.extension.packageJSON.version);
	const latest = await latestExtensionRelease(EXTENSION_REPO).catch((e) => {
		log(`拡張機能の更新を確認できませんでした: ${e instanceof Error ? e.message : e}`);
		return undefined;
	});
	if (!latest || compareVersions(latest.version, mine) <= 0) return;
	if (!manual && context.globalState.get("skippedExtensionVersion") === latest.version) return;
	const answer = await vscode.window.showInformationMessage(
		`retex 拡張機能 ${latest.version} が出ています（今は ${mine}）。更新しますか？`,
		"更新",
		"このバージョンはスキップ",
	);
	if (answer === "このバージョンはスキップ") {
		await context.globalState.update("skippedExtensionVersion", latest.version);
		return;
	}
	if (answer !== "更新") return;
	const file = path.join(os.tmpdir(), `vscode-retex-${latest.version}.vsix`);
	await download(latest.url, file);
	await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(file));
	const reload = await vscode.window.showInformationMessage(
		`retex 拡張機能を ${latest.version} に更新しました。ウィンドウを再読み込みすると反映されます。`,
		"再読み込み",
	);
	if (reload) await vscode.commands.executeCommand("workbench.action.reloadWindow");
}

function fail(message: string, e: unknown) {
	const detail = e instanceof Error ? e.message : String(e);
	log(`${message}: ${detail}`);
	void vscode.window.showErrorMessage(`${message}: ${detail}`, "ログを表示").then((a) => a && output.show());
}
