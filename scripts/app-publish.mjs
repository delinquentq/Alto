#!/usr/bin/env node
// Publishes a build of an app built with apps/static-app.vite.ts (every app whose vite.config.ts calls staticApp()) to
// the App Store: it builds the app, has Mint sign it (apps/mint/cli/sign-client.ts: the key Mint holds for the app, which
// its DID document lists) and uploads it with Mint's upload proof (scripts/app-store.mjs). Only Mint signs: when it can't
// be reached the publish fails, and no key file on this machine is used. It is live once the upload answers: the
// dashboard Worker lists it in its feed, the manifest's alto.update that every installed copy checks
// (https://alto-os.com/apps/<app>/feed.json for an app moved to alto-os.com, else
// https://appos.assistant-ui.workers.dev/apps/<app>/updates.json), and serves it at /apps/<app>/<app>.wbn. Nothing to commit.
// Before it is signed, the build's page is loaded in a stand-in for the shell's frame (scripts/check-app-load.mjs): one
// that throws, shows an SDK sheet, renders nothing or never asks for its backend releases nothing.
// The DID document in workers/dashboard/public/apps/<app>/did.json makes the app did:web:appos.assistant-ui.workers.dev:apps:<app>
// (and, moved, did:web:alto-os.com:apps:<app>: workers/dashboard/app-moves.ts) and lists that feed, so /a/<DID>/… links
// find the app on devices that don't have it. Riff keeps the did:key in its manifest.json.
//
//   pnpm app publish <app>          the next build, version 0.0.<build>, one above the newest the cloud holds
//                                   (scripts/app.mjs runs this)
//   pnpm app publish <app> --first  the app's first release, build 1: refused without it when the cloud has none
//   pnpm app publish <app> --if-changed
//                                   only when the build differs from the App Store's newest: it builds the app as that
//                                   build (its version and build number) and asks the cloud whether it holds a build
//                                   with the packed .wbn's hash, so a commit that changes nothing in the app releases nothing.
//                                   An app the cloud has no build of isn't released (its first release is --first).
//   pnpm app publish <app> --check  only says whether it differs (exit 0 either way), releasing nothing
//
// An app with a command-line tool names it in its manifest (`alto.cli`: ["<command>"]): its apps/<app>/cli/vite.config.ts builds it to cli/dist/<command>.mjs, one file that runs on Node, which
// goes into the build at /<command>.mjs; the dashboard serves the newest build's at <feed>/<command>.mjs, where
// alto.cliLine's one line fetches it.
//
//   pnpm app publish <app> --did <did>
//                                   as another DID whose document lists the app's keys (its new DID while it moves)
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { changedSinceNewest, namedTooEarly, newestBuild, releasedBuild, upload } from "./app-store.mjs";
import { checkAppLoad } from "./check-app-load.mjs";
import { MintRefused, signWithMint } from "../apps/mint/cli/sign-client.ts";
import { SignedOut } from "../packages/cli/src/auth.ts";

const repo = resolve(import.meta.dirname, "..");
/** The apps it publishes: each folder in apps/ whose Vite config is staticApp's. */
const APPS = readdirSync(join(repo, "apps")).filter((dir) => {
  try {
    return readFileSync(join(repo, "apps", dir, "vite.config.ts"), "utf8").includes("staticApp(");
  } catch {
    return false;
  }
});

const [name, ...args] = process.argv.slice(2);
if (!APPS.includes(name ?? "")) {
  console.error(`app-publish: name the app (${APPS.join(", ")}).`);
  process.exit(1);
}
const ENV = `ALTO_${name.toUpperCase()}`;

const app = join(repo, "apps", name);
const manifest = JSON.parse(readFileSync(join(app, "manifest.json"), "utf8"));
const title = manifest.name;
const clis = manifest.alto?.cli ?? [];
if (!Array.isArray(clis) || clis.some((c) => typeof c !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(c))) {
  console.error(`app publish ${name}: alto.cli lists commands by name (["${name}"]).`);
  process.exit(1);
}
const flag = (flagName) => {
  const i = args.indexOf(flagName);
  return i >= 0 ? args[i + 1] : undefined;
};
// --did: built and published as another DID whose document lists the same keys: the app's new DID while it moves
// (AUI-1063, scripts/app-moves.mjs).
const asDid = flag("--did");
const did = asDid ?? manifest.alto?.did;
if (args.includes("--local-key") || args.includes("--key")) {
  console.error(`app publish ${name}: only Mint signs first-party apps now; a key file isn't used. Give Mint the app's key (node apps/mint/cli/mint.ts key add ${did} --key <file.pem>) and publish without it.`);
  process.exit(1);
}

/** Builds the app into its dist/ as `version` and `build`; returns a runner of node with the env it built with. */
function buildAs(version, build) {
  const env = { ...process.env, INIT_CWD: repo, [`${ENV}_VERSION`]: version, [`${ENV}_BUILD`]: String(build), ...(asDid ? { [`${ENV}_DID`]: asDid } : {}) };
  const node = (a) => execFileSync(process.execPath, a, { cwd: repo, env, stdio: ["ignore", "inherit", "inherit"] });
  node([join(repo, "node_modules/vite/bin/vite.js"), "build", "--config", join(app, "vite.config.ts"), "--logLevel", "warn"]);
  // The app's CLI, in the build: the dashboard serves the newest build's beside the DID document.
  if (clis.length) {
    node([join(repo, "node_modules/vite/bin/vite.js"), "build", "--config", join(app, "cli/vite.config.ts"), "--logLevel", "warn"]);
    for (const command of clis) {
      const built = join(app, "cli/dist", `${command}.mjs`);
      if (!existsSync(built)) throw new Error(`${built} isn't there: apps/${name}/cli/vite.config.ts builds alto.cli's ${command}.`);
      copyFileSync(built, join(app, "dist", `${command}.mjs`));
    }
  }
  return node;
}

// The manifest's DID is one the host has yet to commit the app's move to: nothing is released as it (app-store.mjs).
if (!asDid && (await namedTooEarly(repo, [name])).length) {
  console.error(`app publish ${name}: skipped: its manifest names ${did}, and the host hasn't committed its move there yet. A build of it now would keep its data apart from the app's.`);
  process.exit(1);
}

if (args.includes("--if-changed") || args.includes("--check")) {
  if (!(await changedSinceNewest(did, app, title, buildAs)) || args.includes("--check")) process.exit(0);
}

// As another DID: above the newest of both, so a device that moves never steps back.
const build = (asDid ? Math.max((await newestBuild(did))?.build ?? 0, (await releasedBuild(manifest.alto?.did)).build) : (await releasedBuild(did, args.includes("--first"))).build) + 1;
const version = `0.0.${build}`;
const out = mkdtempSync(join(tmpdir(), `app-publish-${name}-`));
try {
  const node = buildAs(version, build);
  const problems = await checkAppLoad(join(app, "dist"));
  if (problems.length) throw new Error(`app publish ${name}: its page failed in the shell's frame (scripts/check-app-load.mjs), so nothing was released: ${problems.join("; ")}.`);
  // The same .wbn --if-changed compares: packed here, signed by Mint.
  node([join(repo, "scripts/alto.mjs"), "pack", app, "--no-build", "--out", join(out, "app.wbn")]);
  let signed;
  try {
    signed = await signWithMint(readFileSync(join(out, "app.wbn")));
  } catch (e) {
    if (e instanceof SignedOut) throw new Error(`app publish ${name}: not signed in to Alto for Mint. Run: node apps/mint/cli/mint.ts login`);
    // The automatic release (--changed runs --if-changed) can't release an app whose key Mint doesn't hold: it fails
    // with what to do (its "skipped:" line is in the release job's summary).
    if (e instanceof MintRefused && e.code === "not-held" && args.includes("--if-changed")) {
      throw new Error(`app publish ${name}: skipped: ${e.message} Have Mint make you one (node apps/mint/cli/mint.ts key create ${did}) and list it in the app's DID document.`);
    }
    throw new Error(`app publish ${name}: Mint didn't sign it: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (signed.did !== did) throw new Error(`app publish ${name}: Mint signed it as ${signed.did}, not ${did}.`);
  const file = join(out, `${name}.wbn`);
  writeFileSync(file, signed.bundle);
  await upload(did, file, { proof: signed.proof });
} finally {
  rmSync(out, { recursive: true, force: true });
}
console.log(`\n${title} ${version} is live in the App Store as ${did}, signed by Mint.${asDid || !did.startsWith("did:web:appos.assistant-ui.workers.dev:") ? "" : `\nInstall: https://alto-os.com/?install=/apps/${name}/${name}.wbn`}`);
// An app made on alto-os.com (pnpm app:new) serves its CLI there; the others, the old host's DIDs, on their host.
const cliHost = did.startsWith("did:web:alto-os.com:") ? "alto-os.com" : "appos.assistant-ui.workers.dev";
for (const command of clis) console.log(`CLI: https://${cliHost}/apps/${name}/${command}.mjs`);
