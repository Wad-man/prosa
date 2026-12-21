// Generates latest.json for the Tauri updater from signed release bundles.
// Run after `npx tauri build` with TAURI_SIGNING_PRIVATE_KEY set. The
// installers themselves are the update packages: NSIS setup.exe on Windows,
// the .app.tar.gz tarball on macOS (Tauri 2 updates from the tarball, the
// dmg stays a manual-install asset), and the AppImage on Linux.
//
// Windows x64 is the mandatory baseline (unless --no-windows, see below).
// The other dirs are opt-in: without the flag the platform is simply
// skipped, so the script keeps working for a pure-Windows release (this
// guarded the pipeline before the first cross-platform tags) and leaves
// 'windows-x86_64' untouched for a tag built before Windows ARM64 joined
// the release. A flag that points to a missing dir is an error — that means
// the pipeline lost its artifacts.
// The --macos flag outlived this repository's macOS releases: it serves
// the prosa-mac fork, which syncs this script (#121). The fork's release
// pipeline needs a tag like v0.3.5-mac.1 plus --repo and --no-windows
// (#205): the fork keeps the shared version files at the core version and
// carries its suffix in the tag and in `tauri build --config`.
//
// Usage: node scripts/make-updater-json.mjs <tag> [options]
//   tag                    release tag; must match the app version (v0.1.4 <-> 0.1.4),
//                          or carry the prosa-mac suffix (v0.3.5-mac.1 <-> 0.3.5)
//   --nsis <dir>           Windows x64 NSIS dir (default src-tauri/target/release/bundle/nsis)
//   --nsis-arm64 <dir>     Windows ARM64 NSIS dir (the same relative path under
//                          src-tauri/target/aarch64-pc-windows-msvc)
//   --macos <dir>          macOS updater dir with *.app.tar.gz + .sig
//                          (…/release/bundle/macos); ONE universal tarball
//                          covers darwin-aarch64 + darwin-x86_64
//   --appimage-x64 <dir>   Linux x64 AppImage dir (.../release/bundle/appimage on the x64 runner)
//   --appimage-arm64 <dir> Linux arm64 AppImage dir (same relative path on the arm64 runner)
//   --repo <owner/name>    repository hosting the release assets and the updater
//                          endpoint (default Wad-man/prosa; prosa-mac passes its own)
//   --no-windows           drop the mandatory Windows x64 dir — for a release
//                          that carries no Windows at all (needs --repo pointing
//                          to another repository; not together with --nsis or
//                          --nsis-arm64)
//   --out <file>           output file (default src-tauri/target/release/bundle/latest.json)

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Releases live in the main code repo; the app checks for updates here
// (see plugins.updater.endpoints in src-tauri/tauri.conf.json). This is
// the --repo default.
const RELEASES_REPO = 'Wad-man/prosa';

const root = fileURLToPath(new URL('..', import.meta.url));
const die = (msg) => {
  console.error(`make-updater-json: ${msg}`);
  process.exit(1);
};

const args = process.argv.slice(2);
const tag = args.shift();
if (!tag) {
  console.error('usage: node scripts/make-updater-json.mjs <tag> [--nsis <dir>] [--nsis-arm64 <dir>] [--macos <dir>] [--appimage-x64 <dir>] [--appimage-arm64 <dir>] [--repo <owner/name>] [--no-windows] [--out <file>]');
  process.exit(1);
}

const OPTIONS = ['nsis', 'nsis-arm64', 'macos', 'appimage-x64', 'appimage-arm64', 'repo', 'out'];
const FLAGS = ['no-windows'];
// every remaining arg must be a "--name value" pair or a known flag — a
// bare positional is almost certainly the old pre-flag call and must fail
// loudly, not write to the default paths by accident
const seen = new Set();
for (let i = 0; i < args.length; i++) {
  const name = args[i];
  const key = name?.startsWith('--') ? name.slice(2) : undefined;
  if (!key || ![...OPTIONS, ...FLAGS].includes(key)) die(`unexpected argument "${name ?? ''}" (expected --${OPTIONS.join('|--')} <value> pairs or --${FLAGS.join(' --')})`);
  // an option given twice would be settled by the order of the args
  if (seen.has(key)) die(`${name} is given more than once`);
  seen.add(key);
  if (FLAGS.includes(key)) continue;
  const value = args[++i];
  if (!value || value.startsWith('--')) die(`${name} requires a value`);
}

// a dir/file option — the value is resolved against the cwd
const opt = (name, fallback = undefined) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return fallback;
  return resolve(args[i + 1]);
};
// a plain-value option
const rawOpt = (name, fallback = undefined) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const flag = (name) => args.includes(`--${name}`);

const nsisDir = opt('nsis', join(root, 'src-tauri/target/release/bundle/nsis'));
const nsisArm64Dir = opt('nsis-arm64');
const macosDir = opt('macos');
const appimageX64Dir = opt('appimage-x64');
const appimageArm64Dir = opt('appimage-arm64');
const outFile = opt('out', join(root, 'src-tauri/target/release/bundle/latest.json'));

const conf = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const version = conf.version;
// a prosa-mac release is tagged <core tag>-mac.N (v0.3.5-mac.1): the shared
// version files stay at the core version, so only the tag base is checked
// here; the manifest carries the whole tag — the version the fork's
// `tauri build --config` bakes into the app. N has no leading zero: the
// updater parses the version as semver.
const macTag = tag.match(/^(v.+)-mac\.(0|[1-9]\d*)$/);
if ((macTag ? macTag[1] : tag) !== `v${version}`) die(`tag ${tag} does not match tauri.conf.json version ${version}`);
const manifestVersion = macTag ? tag.slice(1) : version;

const cargo = readFileSync(join(root, 'src-tauri/Cargo.toml'), 'utf8').match(/^version\s*=\s*"([^"]+)"/m);
if (!cargo || cargo[1] !== version) die(`Cargo.toml version does not match tauri.conf.json (${version})`);

const repo = rawOpt('repo');
const releasesRepo = repo ?? RELEASES_REPO;
// owner/name as in a GitHub URL: names start with a letter or a digit and
// carry no dot, so neither "../.." nor a ".git" clone suffix passes
if (!/^[A-Za-z0-9][\w-]*\/[A-Za-z0-9][\w-]*$/.test(releasesRepo)) die(`--repo must look like owner/name, got "${releasesRepo}"`);
const noWindows = flag('no-windows');
// GitHub ignores the case of owner and repository names, so "this
// repository" is compared the same way
const elsewhere = releasesRepo.toLowerCase() !== RELEASES_REPO.toLowerCase();
// --nsis contradicts --no-windows: stop instead of ignoring a dir the caller
// asked for
const nsisFlag = args.find((arg) => arg === '--nsis' || arg === '--nsis-arm64');
if (noWindows && nsisFlag) die(`--no-windows contradicts ${nsisFlag}: drop one of them`);
// a release of this repository always carries Windows, and the assets of a
// -mac.N tag never live here: both need --repo pointing to another repository
if (macTag && !elsewhere) die(`tag ${tag} carries the -mac.N suffix, so its assets live in another repository: pass --repo <owner/name> pointing to another repository`);
if (noWindows && !elsewhere) die('--no-windows needs --repo <owner/name> pointing to another repository: a release of this repository always carries Windows');
// the fork builds no Windows installers: without this check its release job
// would stop on the missing NSIS dir and advise a signed Windows build
if (macTag && !noWindows) die(`tag ${tag} carries the -mac.N suffix, so it needs --no-windows: a prosa-mac release carries no Windows`);

// Find exactly one file matching a '*' wildcard pattern in a bundle dir and
// load its minisign signature — no glob dependency needed.
const findOne = (dir, pattern) => {
  const re = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  const matches = readdirSync(dir).filter((f) => re.test(f)).sort();
  if (matches.length !== 1) die(`expected exactly one "${pattern}" in ${dir}, found ${matches.length}`);
  const name = matches[0];
  let signature;
  try {
    signature = readFileSync(join(dir, `${name}.sig`), 'utf8').trim();
  } catch {
    die(`missing signature file ${name}.sig in ${dir}`);
  }
  return {
    name,
    signature,
    url: `https://github.com/${releasesRepo}/releases/download/${tag}/${encodeURIComponent(name)}`,
  };
};

const platforms = {};
if (!noWindows) {
  if (!existsSync(nsisDir)) die(`${nsisDir} not found — run a signed build first`);
  platforms['windows-x86_64'] = findOne(nsisDir, `*_${version}_x64-setup.exe`);
}

if (nsisArm64Dir) {
  if (!existsSync(nsisArm64Dir)) die(`--nsis-arm64 ${nsisArm64Dir} not found`);
  // ARM64 installs read this key; an x64 install keeps updating from
  // 'windows-x86_64' — the updater never switches architectures
  platforms['windows-aarch64'] = findOne(nsisArm64Dir, `*_${version}_arm64-setup.exe`);
}

if (macosDir) {
  if (!existsSync(macosDir)) die(`--macos ${macosDir} not found`);
  // one universal .app.tar.gz serves both macOS arches in the updater
  const mac = findOne(macosDir, '*.app.tar.gz');
  platforms['darwin-aarch64'] = mac;
  platforms['darwin-x86_64'] = mac;
}

if (appimageX64Dir) {
  if (!existsSync(appimageX64Dir)) die(`--appimage-x64 ${appimageX64Dir} not found`);
  platforms['linux-x86_64'] = findOne(appimageX64Dir, '*.AppImage');
}
if (appimageArm64Dir) {
  if (!existsSync(appimageArm64Dir)) die(`--appimage-arm64 ${appimageArm64Dir} not found`);
  platforms['linux-aarch64'] = findOne(appimageArm64Dir, '*.AppImage');
}

if (Object.keys(platforms).length === 0) die('--no-windows without another platform dir: the manifest would be empty');

const manifest = {
  version: manifestVersion,
  notes: `ProsaMD ${tag}`,
  pub_date: new Date().toISOString(),
  platforms: Object.fromEntries(
    Object.entries(platforms).map(([platform, { signature, url }]) => [platform, { signature, url }]),
  ),
};

writeFileSync(outFile, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`wrote ${outFile}`);
console.log(`  version:   ${manifestVersion}`);
for (const [platform, { name, url }] of Object.entries(platforms)) {
  console.log(`  ${platform.padEnd(15)} ${name}`);
  console.log(`  ${' '.repeat(15)} ${url}`);
}
