import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import nunjucks from "nunjucks";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {packHostedWeb} from "@nimiplatform/app-tools/web/release";
import path from "node:path";
import {spawnSync} from "node:child_process";

const appRoot = path.resolve(
		path.dirname(fileURLToPath(import.meta.url)),
		".."
	),
	archiveEnv = process.env.NIMI_WEB_ARCHIVE?.trim() || "",
	buildEnv = {
		...process.env,
		NODE_ENV: "production",
		NIMI_APP_CARRIER: "web"
	},
	excludedPaths = [
		"404.html",
		"service-worker.js",
		"sw.js",
		"__nimi"
	],
	getRequiredAssets = (version) => [
		`_releases/${version}/assets`,
		`_releases/${version}/app-icon.png`,
		`_releases/${version}/mm/defaultmodules/clock/clock.js`,
		`_releases/${version}/mm/defaultmodules/calendar/calendar.js`,
		`_releases/${version}/mm/defaultmodules/weather/weather.js`,
		`_releases/${version}/mm/defaultmodules/weather/current.njk`,
		`_releases/${version}/mm/defaultmodules/weather/forecast.njk`,
		`_releases/${version}/mm/defaultmodules/compliments/compliments.js`,
		`_releases/${version}/mm/translations/en.json`,
		`_releases/${version}/mm/translations/zh-cn.json`
	],
	outDir = path.join(appRoot, "dist-web"),
	readBundleVersion = (manifestPath) => {
		const {version} = JSON.parse(readFileSync(manifestPath, "utf8"));
		if (typeof version !== "string" || !version.trim()) {
			throw new Error("nimi-web-bundle.json is missing a valid version.");
		}
		return version;
	},
	requireFromRoot = createRequire(path.join(appRoot, "package.json")),
	resolvePackageBin = (pkgName, binName) => {
		const pkgPath = requireFromRoot.resolve(`${pkgName}/package.json`),
			pkgRecord = JSON.parse(readFileSync(pkgPath, "utf8"));
		let rel = null;
		if (typeof pkgRecord.bin === "string") {
			rel = pkgRecord.bin;
		} else if (pkgRecord.bin && typeof pkgRecord.bin[binName] === "string") {
			rel = pkgRecord.bin[binName];
		}
		if (!rel) {
			throw new Error(
				`Unable to resolve "${binName}" CLI entry from ${pkgName}/package.json.`
			);
		}
		return path.resolve(path.dirname(pkgPath), rel);
	},
	runNodeCli = (entryPath, args, env) => {
		const result = spawnSync(process.execPath, [entryPath, ...args], {
			cwd: appRoot,
			env,
			stdio: "inherit"
		});
		if (result.error) {
			throw result.error;
		}
		if (result.status !== 0) {
			process.exit(result.status ?? 1);
		}
	},
	verifyHostedWebOutput = () => {
		const indexHtmlPath = path.join(outDir, "index.html"),
			manifestPath = path.join(outDir, "nimi-web-bundle.json");
		if (!existsSync(indexHtmlPath)) {
			throw new Error(`Hosted Web release build missing index.html in ${outDir}`);
		}
		if (!existsSync(manifestPath)) {
			throw new Error(
				`Hosted Web release build missing nimi-web-bundle.json in ${outDir}`
			);
		}
		for (const rel of getRequiredAssets(readBundleVersion(manifestPath))) {
			if (!existsSync(path.join(outDir, rel))) {
				throw new Error(
					`Hosted Web release build missing required runtime asset "${rel}" in ${outDir}`
				);
			}
		}
	};

runNodeCli(resolvePackageBin("typescript", "tsc"), ["--noEmit"], process.env);

// Defer archive packing until after SPA hygiene checks and runtime asset verification.
delete buildEnv.NIMI_WEB_ARCHIVE;
runNodeCli(resolvePackageBin("vite", "vite"), ["build", "--mode", "web-release"], buildEnv);

// Defense-in-depth cleanup for files incompatible with Hosted Web SPA hosting.
for (const excludedPath of excludedPaths) {
	const fullPath = path.join(outDir, excludedPath);
	if (existsSync(fullPath)) {
		rmSync(fullPath, {
			force: true,
			recursive: true
		});
	}
}

verifyHostedWebOutput();

// Hosted pages load compiled templates without invoking a JavaScript compiler in the browser.
const index = path.join(outDir, "index.html");
const templateRoot = `_releases/${readBundleVersion(path.join(outDir, "nimi-web-bundle.json"))}/mm`;
const environment = new nunjucks.Environment(null, {trimBlocks: true, lstripBlocks: true});
const templates = ["weather/current.njk", "weather/forecast.njk", "weather/hourly.njk", "helloworld/helloworld.njk"];
const compiled = templates.map((file) => {
	const source = readFileSync(path.join(outDir, templateRoot, "defaultmodules", file), "utf8");
	return nunjucks.precompileString(source, {name: path.basename(file), env: environment});
});
writeFileSync(path.join(outDir, templateRoot, "templates.js"), compiled.join("\n"));
const html = readFileSync(index, "utf8");
writeFileSync(index, html.replace("<head>", `<head>\n    <script src="/${templateRoot}/templates.js"></script>`));

if (archiveEnv) {
	const archivePath = path.resolve(appRoot, archiveEnv);
	mkdirSync(path.dirname(archivePath), {recursive: true});
	await packHostedWeb(outDir, archivePath, {root: appRoot});
}
