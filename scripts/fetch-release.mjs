#!/usr/bin/env node
// Fetch the release files used by the documentation. See README.md for URLs and overrides.
// Hardware and PCB bundles have independent version tags. Each gallery uses a fixed
// tag and a replaceable ZIP. Dev and production share the same output checks.

import { spawnSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { createWriteStream, existsSync, lstatSync, readFileSync } from 'node:fs';
import {
  readdir, readFile, writeFile, mkdir, copyFile, rm, rename,
} from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { basename, dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildZip } from './zip.mjs';
import { BOARDS, HOLDER_FILE, HOLDER_PATH, PCB_PATH, boardFiles } from '../src/pcb.mjs';

export const REPO = process.env.PHYSICLAW_REPO || 'physiclaw/PhysiClaw';
export const TAG_PREFIX = 'physiclaw-hardware-v';
export const PCB_PREFIX = 'physiclaw-pcb-v';

// Release asset filenames, and where each lands. `customPartsUrl` is the
// site-relative path the sourcing guide's download link is rewritten to.
export const ASSET_MANUAL = 'physiclaw-assembly-manual.zip';
export const ASSET_SOURCING = 'physiclaw-sourcing-guide.zip';
export const ASSET_PARTS = 'physiclaw_custom_parts.zip';
export const ASSET_ASSEMBLY_3D = 'physiclaw_camera_frame_assembled.zip';
// The extrusion tech drawing: its HTML rides in the sourcing-guide zip's drawing/
// folder, its PDFs are direct release assets — ASCII names with a locale
// suffix, one per served locale.
export const DRAWING_DIR = 'drawing';
export const DRAWING_STEM = 'physiclaw_extrusion_drawing';
const LOCALES = ['en', 'zh'];

const dirName = (zipName) => zipName.replace(/\.zip$/, '');

// Release assets and how each is handled:
//  - `extract: true` archives are unzipped into the workspace and laid down;
//  - `download` assets are copied verbatim into /downloads/ under that name
//    (the release filename and the served filename may differ);
//  - `repackage` single-file archives are re-zipped so the inner file's stem
//    matches the served zip's stem;
//  - `optional: true` assets are skipped with a warning when the release
//    predates them (the drawing PDFs), instead of failing the build.
export const ASSETS = [
  { file: ASSET_MANUAL, extract: true },
  { file: ASSET_SOURCING, extract: true },
  { file: ASSET_PARTS, download: ASSET_PARTS },
  { file: ASSET_ASSEMBLY_3D, repackage: 'physiclaw_assembly_3d.zip' },
  ...LOCALES.map((l) => {
    const pdf = `${DRAWING_STEM}_${l}.pdf`;
    return { file: pdf, download: pdf, optional: true };
  }),
];

// Release asset name → the /downloads/ path it is served at, for every
// asset the sourcing guide may link.
export const SERVED_DOWNLOADS = new Map(
  ASSETS.filter((a) => a.download).map((a) => [a.file, `/downloads/${a.download}`]),
);

// ── Pure helpers (unit-tested) ──────────────────────────────────────────────

/**
 * Parse a versioned release tag, defaulting to the hardware series.
 * Return null for other release series or malformed versions.
 * @param {string} tag
 * @param {string} [prefix]
 * @returns {number[] | null}
 */
export function parseHardwareVersion(tag, prefix = TAG_PREFIX) {
  if (typeof tag !== 'string' || !tag.startsWith(prefix)) return null;
  const rest = tag.slice(prefix.length);
  if (!/^\d+(\.\d+)*$/.test(rest)) return null;
  return rest.split('.').map(Number);
}

/**
 * Compare two numeric version arrays. Returns >0 if a is newer, <0 if older,
 * 0 if equal. Shorter versions are zero-padded (v0.2 === v0.2.0).
 * @param {number[]} a
 * @param {number[]} b
 */
export function compareVersions(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Pick the highest published version in one release series.
 * @param {Array<{tag_name: string, draft?: boolean, prerelease?: boolean, assets?: any[]}>} releases
 * @param {{ prefix?: string, allowPrerelease?: boolean, assetName?: string }} [opts]
 * @returns {object | null}
 */
export function pickLatestRelease(releases, opts = {}) {
  const { prefix = TAG_PREFIX, allowPrerelease = false, assetName } = opts;
  let best = null;
  let bestVer = null;
  for (const rel of releases || []) {
    if (rel.draft) continue;
    if (rel.prerelease && !allowPrerelease) continue;
    const ver = parseHardwareVersion(rel.tag_name, prefix);
    if (!ver) continue;
    if (assetName && !rel.assets?.some((asset) => asset.name === assetName)) continue;
    if (!bestVer || compareVersions(ver, bestVer) > 0) {
      best = rel;
      bestVer = ver;
    }
  }
  return best;
}

/** ASCII-only string? Used to tell the English file (ascii name) from 中文. */
export function isAscii(s) {
  return /^[\x00-\x7F]*$/.test(s);
}

/**
 * Rewrite the sourcing guide's GitHub release download links to our
 * site-relative /downloads/ paths, for every `download` asset in ASSETS
 * (the custom-parts zip and the extrusion tech drawing PDFs). The guide has
 * linked assets two ways over time — a pinned release tag
 * (`releases/download/<tag>/<asset>`) and, since hardware v0.20, the rolling
 * `releases/latest/download/<asset>` — so both spellings are matched and the
 * page always points at the copies we actually serve.
 * @param {string} html
 * @param {Map<string, string>} [served] asset name → served path
 * @returns {string}
 */
export function rewriteDownloadLinks(html, served = SERVED_DOWNLOADS) {
  const names = [...served.keys()].map((a) => a.replace(/[.]/g, '\\$&')).join('|');
  const pinned = 'download/' + TAG_PREFIX.replace(/[-]/g, '\\$&') + '[^"\'\\s/]+/';
  const re = new RegExp(
    'https://github\\.com/[^"\'\\s]*/releases/(?:' + pinned + '|latest/download/)(' + names + ')',
    'g',
  );
  return html.replace(re, (_m, asset) => served.get(asset));
}

// The same icons the Starlight pages use.
export const FAVICON_LINKS =
  '<link rel="icon" href="/favicon.ico" sizes="32x32">' +
  '<link rel="icon" href="/favicon.svg" type="image/svg+xml">';

/**
 * Inject the site's favicon <link>s right after <head>. The release HTML ships
 * without one, and the implicit /favicon.ico fallback is unreliable (Chrome
 * caches a prior 404 for it). No-op if the page already declares an icon.
 * @param {string} html
 * @returns {string}
 */
export function injectFavicon(html) {
  if (/<link[^>]*rel=["']?(?:shortcut )?icon/i.test(html)) return html;
  return html.replace(/<head(\s[^>]*)?>/i, (m) => m + '\n' + FAVICON_LINKS);
}

// ── IO ──────────────────────────────────────────────────────────────────────

function authHeaders() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const headers = {
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'physiclaw-docs-site-build',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function listReleases() {
  // A PCB version can stay current across many hardware and software releases.
  const releases = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`;
    const res = await fetch(url, { headers: authHeaders() });
    if (!res.ok) {
      throw new Error(`GitHub API ${res.status} ${res.statusText} for ${url}`);
    }
    releases.push(...await res.json());
    if (!res.headers.get('link')?.includes('rel="next"')) return releases;
  }
}

async function getReleaseByTag(tag, { optional = false } = {}) {
  const url = `https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`;
  const res = await fetch(url, { headers: authHeaders() });
  if (optional && res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status} ${res.statusText} for ${url}`);
  }
  return res.json();
}

function pickAsset(release, name) {
  const asset = (release.assets || []).find((a) => a.name === name);
  if (!asset) {
    throw new Error(`release ${release.tag_name} is missing asset "${name}"`);
  }
  return asset;
}

/** The ASSETS rows this release carries: optional ones only when present. */
function presentAssets(release) {
  return ASSETS.filter(({ file, optional }) => {
    if (!optional || (release.assets || []).some((a) => a.name === file)) return true;
    console.warn(`  ⚠ ${release.tag_name} has no "${file}" — skipped`);
    return false;
  });
}

function fileSize(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return info?.isFile() ? info.size : 0;
}

const hasFile = (path) => fileSize(path) > 0;

function readVersion(path) {
  return hasFile(path) ? readFileSync(path, 'utf8').trim() : '';
}

async function matchesAsset(file, asset) {
  const size = fileSize(file);
  if (!size || (asset.size != null && size !== asset.size)) return false;
  return !asset.digest || asset.digest === 'sha256:' + hash('sha256', await readFile(file));
}

async function cachedAsset(asset, dir, force) {
  const file = join(dir, asset.name);
  if (!force && await matchesAsset(file, asset)) return file;

  // A failed or interrupted download must leave the previous cache intact.
  console.log(`  ↓ ${asset.name}`);
  const temp = file + '.part-' + process.pid;
  try {
    await download(asset.browser_download_url, temp);
    if (!(await matchesAsset(temp, asset))) throw new Error(`Size or checksum mismatch for ${asset.name}`);
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
  return file;
}

async function download(url, dest, attempts = 3) {
  await mkdir(dirname(dest), { recursive: true });
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'physiclaw-docs-site-build' },
        redirect: 'follow',
      });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
      return;
    } catch (err) {
      lastErr = err;
      if (i < attempts) console.warn(`  ⚠ download attempt ${i}/${attempts} failed (${err.message}) — retrying`);
    }
  }
  throw new Error(`download failed after ${attempts} attempts for ${url}: ${lastErr.message}`);
}

async function extractFresh(zip, dest) {
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  const r = spawnSync('unzip', ['-o', '-q', zip, '-d', dest], { stdio: 'inherit' });
  if (r.error && r.error.code === 'ENOENT') {
    throw new Error('`unzip` not found on PATH — install it (e.g. apt-get install unzip).');
  }
  if (r.status !== 0) throw new Error(`unzip failed (${r.status}) for ${zip}`);
}

/** Recursively collect every file path under dir. */
async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/**
 * Re-zip a single-file archive so the inner file's stem matches the output zip's
 * stem (keeping the inner file's extension): e.g. camera_40_frame_assembled.step
 * inside physiclaw_camera_frame_assembled.zip becomes physiclaw_assembly_3d.step
 * inside physiclaw_assembly_3d.zip. Throws if the source isn't a single file.
 */
async function repackageZip(srcZip, destZip, workDir) {
  const stem = basename(destZip, '.zip');
  const tmp = join(workDir, stem);
  await extractFresh(srcZip, tmp);

  const inner = await walk(tmp);
  if (inner.length !== 1) {
    throw new Error(`repackage: expected one file in ${basename(srcZip)}, found ${inner.length}`);
  }
  const data = await readFile(inner[0]);
  await mkdir(dirname(destZip), { recursive: true });
  await writeFile(destZip, buildZip([{ name: stem + extname(inner[0]), data }]));
}

/**
 * Split a list of file paths into the English (ascii basename) and 中文 file for
 * a given extension. Throws if either is missing — a malformed release should
 * fail the build loudly, not deploy a half-built manual.
 */
function splitByLocale(files, ext, label) {
  const matches = files.filter((f) => extname(f).toLowerCase() === ext);
  const en = matches.find((f) => isAscii(basename(f)));
  const zh = matches.find((f) => !isAscii(basename(f)));
  if (!en || !zh) {
    throw new Error(
      `expected an English and a 中文 ${label} (${ext}); found: ${matches.map(basename).join(', ') || 'none'}`,
    );
  }
  return { en, zh };
}

async function copyInto(src, dest) {
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(src, dest);
}

/** Transform shared pages such as the schematic once for all destinations. */
async function writeHtmlInto(src, targets, transform = (h) => h) {
  if (!hasFile(src)) throw new Error(`Missing or empty HTML file: ${src}`);
  const html = injectFavicon(transform(await readFile(src, 'utf8')));
  for (const dest of Array.isArray(targets) ? targets : [targets]) {
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, html);
  }
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public');
const CACHE = join(ROOT, '.release-cache');
const MARKER = join(PUBLIC, '.release-version');

// Served under the same locale-prefixed /<locale>/hardware/<slug>/ route pattern as
// the rest of the site. `sourcing-guide` (not `sourcing`) so it never collides with
// the existing Starlight `hardware/sourcing` map page's generated route.
const MANUAL_SLUG = 'manual';
const SOURCING_SLUG = 'sourcing-guide';
const DRAWING_SLUG = 'extrusion-drawing';
const pageDir = (locale, slug, root = PUBLIC) => join(root, locale, 'hardware', slug);
const MANUAL_PDF = { en: 'physiclaw_manual.pdf', zh: 'physiclaw装配手册.pdf' };

// Output dirs this script owns and regenerates. Wiped before each lay-down so
// stale files from an older release never linger.
const HARDWARE_DIRS = [
  ...LOCALES.flatMap((l) => [pageDir(l, MANUAL_SLUG), pageDir(l, SOURCING_SLUG), pageDir(l, DRAWING_SLUG)]),
  join(PUBLIC, 'downloads'),
];

// ── Hardware ───────────────────────────────────────────────────────────────

function hardwareFilesPresent(publicDir, release) {
  const downloads = join(publicDir, 'downloads');
  for (const { download, repackage, optional } of ASSETS) {
    const name = download || repackage;
    if (name && !optional && !hasFile(join(downloads, name))) return false;
  }

  return LOCALES.every((lang) => {
    const manual = pageDir(lang, MANUAL_SLUG, publicDir);
    const html = join(manual, 'index.html');
    const guide = join(pageDir(lang, SOURCING_SLUG, publicDir), 'index.html');
    if (![html, guide, join(downloads, MANUAL_PDF[lang])].every(hasFile)) return false;
    const refs = readFileSync(html, 'utf8').matchAll(/\b(?:src|href)\s*=\s*["']assets\/([^/"'?#]+)/gi);
    const assets = Array.from(refs, ([, name]) => join(manual, 'assets', name));
    if (!assets.length || !assets.every(hasFile)) return false;

    // Older sourcing guides predate the extrusion drawings.
    const name = `${DRAWING_STEM}_${lang}.pdf`;
    const drawing = join(pageDir(lang, DRAWING_SLUG, publicDir), 'index.html');
    const pdf = join(downloads, name);
    const expected = existsSync(drawing) || existsSync(pdf)
      || release?.assets?.some((asset) => asset.name === name)
      || readFileSync(guide, 'utf8').includes(name);
    return !expected || (hasFile(drawing) && hasFile(pdf));
  });
}

export function hardwareArtifactsPresent(publicDir = PUBLIC, release) {
  const tag = readVersion(join(publicDir, '.release-version'));
  return !!tag && (!release || tag === release.tag_name) && hardwareFilesPresent(publicDir, release);
}

async function layDownManual(extractDir) {
  const files = await walk(extractDir);
  const { inside: assets } = partitionByDir(files, 'assets');
  if (assets.length === 0) throw new Error('manual: no assets/ found in archive');
  const html = splitByLocale(files, '.html', 'manual page');
  const pdf = splitByLocale(files, '.pdf', 'manual PDF');

  for (const locale of LOCALES) {
    const out = pageDir(locale, MANUAL_SLUG);
    await writeHtmlInto(html[locale], join(out, 'index.html'));
    for (const a of assets) {
      await copyInto(a, join(out, 'assets', basename(a)));
    }
    await copyInto(pdf[locale], join(PUBLIC, 'downloads', MANUAL_PDF[locale]));
  }
}

/** Files under a `<dir>/` folder anywhere in the archive, and the rest. */
function partitionByDir(files, dir) {
  const re = new RegExp(`(^|[\\\\/])${dir}[\\\\/]`);
  const inside = [];
  const outside = [];
  for (const f of files) (re.test(f) ? inside : outside).push(f);
  return { inside, outside };
}

async function layDownSourcing(extractDir) {
  const files = await walk(extractDir);
  // The guide's own pages sit outside drawing/; the drawing's pages inside it.
  const { inside: drawing, outside: guide } = partitionByDir(files, DRAWING_DIR);
  const html = splitByLocale(guide, '.html', 'sourcing page');
  for (const locale of LOCALES) {
    await writeHtmlInto(
      html[locale],
      join(pageDir(locale, SOURCING_SLUG), 'index.html'),
      rewriteDownloadLinks,
    );
  }
  await layDownDrawing(drawing);
}

/**
 * The extrusion tech drawing pages from the sourcing zip's drawing/ folder, at
 * /<locale>/hardware/extrusion-drawing/. (The PDFs are direct release
 * assets and reach /downloads/ through ASSETS.) Releases that predate the
 * drawing have no drawing/ folder; then nothing is laid down.
 */
async function layDownDrawing(files) {
  if (files.length === 0) {
    console.warn('  ⚠ sourcing: no drawing/ in the archive — extrusion tech drawing not served');
    return;
  }
  for (const locale of LOCALES) {
    const name = `${DRAWING_STEM}_${locale}.html`;
    const html = files.find((f) => basename(f) === name);
    if (!html) throw new Error(`sourcing: drawing/ is missing ${name}`);
    await writeHtmlInto(html, join(pageDir(locale, DRAWING_SLUG), 'index.html'));
  }
}

async function fetchHardware(release, force) {
  const tag = release.tag_name;
  if (!force && hardwareArtifactsPresent(PUBLIC, release)) {
    console.log(`✓ fetch-release: ${tag} already served — skipping (FETCH_RELEASE_FORCE=1 to refresh).`);
    return;
  }

  console.log(`• fetch-release: ${REPO} → ${tag}`);

  // Download (cached per tag) + extract into a fresh per-tag workspace.
  const cacheDir = join(CACHE, tag);
  const workDir = join(cacheDir, 'extract');

  // Download in parallel, then extract each archive into its own directory.
  const assets = presentAssets(release);
  await Promise.all(assets.map(({ file }) => cachedAsset(pickAsset(release, file), cacheDir, force)));
  for (const { file, extract } of assets) {
    if (extract) await extractFresh(join(cacheDir, file), join(workDir, dirName(file)));
  }

  // Replace only the output directories owned by the hardware release.
  for (const dir of HARDWARE_DIRS) await rm(dir, { recursive: true, force: true });
  await layDownManual(join(workDir, dirName(ASSET_MANUAL)));
  await layDownSourcing(join(workDir, dirName(ASSET_SOURCING)));
  for (const { file, download, repackage } of assets) {
    if (download) await copyInto(join(cacheDir, file), join(PUBLIC, 'downloads', download));
    if (repackage) await repackageZip(join(cacheDir, file), join(PUBLIC, 'downloads', repackage), workDir);
  }

  if (!hardwareFilesPresent(PUBLIC, release)) throw new Error(`Incomplete hardware files for ${tag}`);
  await writeFile(MARKER, tag + '\n');
  console.log(`✓ fetch-release: served ${tag} → /{en,zh}/hardware/{manual,sourcing-guide,extrusion-drawing}/ + /downloads/`);
}

// ── Galleries ──────────────────────────────────────────────────────────────

// Fixed tags are updated in place, independently of the versioned hardware and PCB releases.
const GALLERIES = {
  hardware: { dir: 'gallery', folders: ['full', 'thumb'], match: /^.+\.webp$/, format: 'webp' },
  pcb: {
    dir: 'pcb-gallery',
    folders: BOARDS.map((board) => board.toLowerCase()),
    match: /^[^.].*\.jpg$/i,
    format: 'jpeg',
  },
};

async function galleryFiles(kind, folder) {
  if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return [];
  const { folders, match } = GALLERIES[kind];
  const files = (await walk(folder))
    .map((file) => relative(folder, file))
    .filter((file) => folders.includes(dirname(file)) && match.test(basename(file)));
  if (!files.every((file) => hasFile(join(folder, file)))) return [];
  if (kind === 'hardware') {
    const paths = new Set(files);
    // Every hardware thumbnail needs the full image with the same filename.
    for (const file of files) {
      const name = basename(file);
      if (!folders.every((dir) => paths.has(join(dir, name)))) return [];
    }
  }
  return files;
}

// Cache each gallery by the upload time of its ZIP. A failed refresh preserves the previous photos.
export async function fetchGallery(kind, { force = false, root = ROOT } = {}) {
  const { dir, format } = GALLERIES[kind];
  const tag = `physiclaw-${kind}-gallery`;
  const name = `physiclaw_${kind}_gallery.zip`;
  const dest = join(root, 'src', 'assets', dir);
  const marker = join(dest, '.gallery-version');
  const release = await getReleaseByTag(tag, { optional: true });
  if (!release) {
    if (hasFile(marker)) await rm(dest, { recursive: true, force: true });
    return;
  }

  const asset = pickAsset(release, name);
  const version = String(asset.updated_at || asset.id);
  const current = readVersion(marker);
  if (!force && current === version && (await galleryFiles(kind, dest)).length) return;

  const cache = join(root, '.release-cache', 'gallery');
  const zip = await cachedAsset(asset, cache, force || current !== version);
  const work = join(cache, dir);
  await extractFresh(zip, work);
  const files = await galleryFiles(kind, work);
  if (!files.length) throw new Error(`no matching images in ${name}`);
  const { default: sharp } = await import('sharp');
  for (const file of files) {
    const metadata = await sharp(join(work, file)).metadata();
    if (metadata.format !== format) throw new Error(`expected a ${format.toUpperCase()} for ${file}`);
  }
  await rm(dest, { recursive: true, force: true });
  for (const file of files) await copyInto(join(work, file), join(dest, file));
  await writeFile(marker, version + '\n');
  console.log(`✓ fetch-release: served ${files.length} image(s) → src/assets/${dir}/`);
}

// ── PCB bundles ────────────────────────────────────────────────────────────

// Downloads are shared. Each language has its own routing and schematic pages.
function boardPaths(publicDir, board) {
  const { base, bundle, kit, jlc } = boardFiles(board);
  const downloads = join(publicDir, base);
  const viewers = LOCALES.map((lang) => ({
    lang,
    routing: join(publicDir, lang, base, 'routing/index.html'),
    schematic: join(publicDir, lang, base, 'schematic/index.html'),
  }));
  return {
    downloads,
    bundle: join(downloads, bundle),
    kit: join(downloads, kit),
    jlcFiles: Object.values(jlc),
    viewers,
  };
}

export function pcbArtifactsPresent(publicDir = PUBLIC, release) {
  const cached = readVersion(join(publicDir, PCB_PATH, '.release-version'));
  if (!cached || (release && cached !== release.tag_name)) return false;
  if (cached !== 'main' && !hasFile(join(publicDir, HOLDER_PATH))) return false;
  return BOARDS.every((board) => {
    const { downloads, bundle, kit, jlcFiles, viewers } = boardPaths(publicDir, board);
    return [bundle, kit].every(hasFile)
      && jlcFiles.every((name) => hasFile(join(downloads, name)))
      && viewers.every(({ routing, schematic }) => hasFile(routing) && hasFile(schematic));
  });
}

export async function servePcbBundles(dir, { publicDir = PUBLIC, cache = CACHE, tag = 'main' } = {}) {
  for (const board of BOARDS) {
    const { downloads, bundle, kit, jlcFiles, viewers } = boardPaths(publicDir, board);
    const zip = join(dir, basename(bundle));
    const work = join(cache, 'pcb', board.toLowerCase());
    await extractFresh(zip, work);

    // Flatten only the four production files into the JLC ZIP.
    const entries = [];
    for (const name of jlcFiles) {
      const data = await readFile(join(work, 'jlc', name));
      if (!data.length) throw new Error(`Empty JLC file: ${name}`);
      entries.push({ name, data });
    }

    await rm(downloads, { recursive: true, force: true });
    await copyInto(zip, bundle);
    for (const { name, data } of entries) await writeFile(join(downloads, name), data);
    await writeFile(kit, buildZip(entries));

    const design = join(work, 'design');
    for (const { lang, routing } of viewers) {
      await writeHtmlInto(join(design, `pcb-routing.${lang}.html`), routing);
    }
    // A relative link opens the routing viewer in the reader's language.
    await writeHtmlInto(
      join(design, 'schematic.html'),
      viewers.map((page) => page.schematic),
      (html) => html.replaceAll('pcb-routing.en.html#', '../routing/#'),
    );
  }

  // Local previews may contain only the two board ZIPs.
  const source = join(dir, HOLDER_FILE);
  const target = join(publicDir, HOLDER_PATH);
  if (tag === 'main' && !hasFile(source)) await rm(target, { force: true });
  else await copyInto(source, target);

  await writeFile(join(publicDir, PCB_PATH, '.release-version'), tag + '\n');
}

async function fetchPcbs(releases, force) {
  const release = pickLatestRelease(releases, { prefix: PCB_PREFIX });
  if (!release) {
    throw new Error(`no release matching "${PCB_PREFIX}*" found in ${REPO}`);
  }
  const holderRelease = pickLatestRelease(releases, { prefix: PCB_PREFIX, assetName: HOLDER_FILE });
  if (!holderRelease) throw new Error(`No published PCB release contains ${HOLDER_FILE}`);

  const assets = BOARDS.map((board) => {
    const file = boardPaths(PUBLIC, board).bundle;
    return { file, asset: pickAsset(release, basename(file)) };
  });
  assets.push({ file: join(PUBLIC, HOLDER_PATH), asset: pickAsset(holderRelease, HOLDER_FILE) });
  if (!force && pcbArtifactsPresent(PUBLIC, release)) {
    const valid = await Promise.all(assets.map(({ file, asset }) => matchesAsset(file, asset)));
    if (valid.every(Boolean)) return;
  }
  console.log(`• fetch-release: PCBs → ${release.tag_name}`);
  const dir = join(CACHE, release.tag_name);
  await Promise.all(assets.map(({ asset }) => cachedAsset(asset, dir, force)));
  await servePcbBundles(dir, { tag: release.tag_name });
}

// ── Dev and build entry points ─────────────────────────────────────────────

// Dev skips the network when both releases and both galleries are ready.
export async function staticAssetsPresent(root = ROOT) {
  const publicDir = join(root, 'public');
  if (!hardwareArtifactsPresent(publicDir) || !pcbArtifactsPresent(publicDir)) return false;
  for (const [kind, { dir }] of Object.entries(GALLERIES)) {
    const folder = join(root, 'src/assets', dir);
    if (!readVersion(join(folder, '.gallery-version'))) return false;
    if (!(await galleryFiles(kind, folder)).length) return false;
  }
  return true;
}

export async function fetchReleases({ ifMissing = false } = {}) {
  const pcbDir = process.env.PHYSICLAW_PCB_DIR;
  // Local ZIPs also work when network fetches are disabled.
  if (pcbDir) await servePcbBundles(pcbDir);
  if (process.env.SKIP_FETCH_RELEASE) {
    console.log('• fetch-release: SKIP_FETCH_RELEASE set — skipping.');
    return;
  }

  const pinned = process.env.PHYSICLAW_RELEASE_TAG;
  const force = !!process.env.FETCH_RELEASE_FORCE;
  if (ifMissing && !force && !pinned && !pcbDir && await staticAssetsPresent()) return;

  // Each gallery can fall back to cached photos or an empty page.
  await Promise.all(Object.keys(GALLERIES).map(async (kind) => {
    try {
      await fetchGallery(kind, { force });
    } catch (err) {
      console.warn(`⚠ fetch-release: ${kind} gallery skipped — ${err.message}`);
    }
  }));

  // Skip the release list only when both sources are explicit.
  let releases;
  let hardware;
  try {
    releases = pinned && pcbDir ? [] : await listReleases();
    if (pinned) {
      hardware = releases.find((release) => release.tag_name === pinned) ?? await getReleaseByTag(pinned);
    } else {
      hardware = pickLatestRelease(releases);
    }
    if (!hardware) {
      throw new Error(`no release matching "${TAG_PREFIX}*" found in ${REPO}`);
    }
  } catch (err) {
    const cachedTag = readVersion(MARKER);
    if (force || (pinned && pinned !== cachedTag)) throw err;
    if (!hardwareArtifactsPresent() || !pcbArtifactsPresent()) throw err;
    console.warn(`⚠ fetch-release: ${err.message}`);
    console.warn(`  using already-served release ${cachedTag} from public/.`);
    return;
  }

  if (!pcbDir) await fetchPcbs(releases, force);
  await fetchHardware(hardware, force);
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  fetchReleases().catch((err) => {
    console.error(`✗ fetch-release: ${err.message}`);
    process.exit(1);
  });
}
