import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { buildZip } from './zip.mjs';
import { HOLDER_FILE, HOLDER_PATH, boardPhotos } from '../src/pcb.mjs';
import {
  PCB_PREFIX,
  hardwareArtifactsPresent,
  pcbArtifactsPresent,
  servePcbBundles,
  fetchGallery,
  parseHardwareVersion,
  compareVersions,
  pickLatestRelease,
  isAscii,
  rewriteDownloadLinks,
  ASSETS,
  SERVED_DOWNLOADS,
  injectFavicon,
  FAVICON_LINKS,
} from './fetch-release.mjs';

test('parseHardwareVersion accepts only hardware tags', () => {
  assert.deepEqual(parseHardwareVersion('physiclaw-hardware-v0.2'), [0, 2]);
  assert.deepEqual(parseHardwareVersion('physiclaw-hardware-v1.10.3'), [1, 10, 3]);
  assert.equal(parseHardwareVersion('physiclaw-software-v1.0'), null);
  assert.equal(parseHardwareVersion('v0.2'), null);
  assert.equal(parseHardwareVersion('physiclaw-hardware-vbeta'), null);
  assert.equal(parseHardwareVersion(undefined), null);
});

test('compareVersions orders numerically, zero-pads', () => {
  assert.ok(compareVersions([0, 2], [0, 1]) > 0);
  assert.ok(compareVersions([0, 10], [0, 9]) > 0); // not lexical
  assert.ok(compareVersions([1, 0], [0, 9]) > 0);
  assert.equal(compareVersions([0, 2], [0, 2, 0]), 0);
  assert.ok(compareVersions([0, 1], [0, 2]) < 0);
});

test('pickLatestRelease picks highest hardware version, skips drafts/prereleases/non-hardware', () => {
  const releases = [
    { tag_name: 'physiclaw-hardware-v0.1' },
    { tag_name: 'physiclaw-hardware-v0.2' },
    { tag_name: 'physiclaw-hardware-v0.10' }, // newest
    { tag_name: 'physiclaw-hardware-v0.3', draft: true },
    { tag_name: 'physiclaw-hardware-v0.4', prerelease: true },
    { tag_name: 'physiclaw-software-v9.0' },
  ];
  assert.equal(pickLatestRelease(releases).tag_name, 'physiclaw-hardware-v0.10');
});

test('pickLatestRelease can opt into prereleases', () => {
  const releases = [
    { tag_name: 'physiclaw-hardware-v0.2' },
    { tag_name: 'physiclaw-hardware-v0.3', prerelease: true },
  ];
  assert.equal(pickLatestRelease(releases, { allowPrerelease: true }).tag_name, 'physiclaw-hardware-v0.3');
});

test('pickLatestRelease returns null when nothing matches', () => {
  assert.equal(pickLatestRelease([{ tag_name: 'random-v1' }]), null);
  assert.equal(pickLatestRelease([]), null);
});

test('isAscii distinguishes English filename from 中文', () => {
  assert.equal(isAscii('physiclaw_manual.html'), true);
  assert.equal(isAscii('physiclaw装配手册.html'), false);
});

const CUSTOM_PARTS_URL = '/downloads/physiclaw_custom_parts.zip';

test('SERVED_DOWNLOADS is exactly the download rows of ASSETS', () => {
  const rows = ASSETS.filter((a) => a.download);
  assert.deepEqual([...SERVED_DOWNLOADS.keys()], rows.map((a) => a.file));
  assert.equal(SERVED_DOWNLOADS.get('physiclaw_custom_parts.zip'), CUSTOM_PARTS_URL);
});

test('rewriteDownloadLinks retargets any pinned tag to the served path', () => {
  const html =
    '<a href="https://github.com/physiclaw/PhysiClaw/releases/download/physiclaw-hardware-v0.1/physiclaw_custom_parts.zip">parts</a>';
  const out = rewriteDownloadLinks(html);
  assert.ok(out.includes(`href="${CUSTOM_PARTS_URL}"`));
  assert.ok(!out.includes('releases/download'));
});

test('rewriteDownloadLinks works for a future tag and leaves other links alone', () => {
  const html =
    '<a href="https://github.com/physiclaw/PhysiClaw/releases/download/physiclaw-hardware-v2.5/physiclaw_custom_parts.zip">p</a>' +
    '<a href="https://item.taobao.com/item.htm?id=123">buy</a>';
  const out = rewriteDownloadLinks(html);
  assert.ok(out.includes(`href="${CUSTOM_PARTS_URL}"`));
  assert.ok(out.includes('https://item.taobao.com/item.htm?id=123'));
});

test('rewriteDownloadLinks retargets the rolling latest-release link too', () => {
  const html =
    '<a href="https://github.com/physiclaw/PhysiClaw/releases/latest/download/physiclaw_custom_parts.zip">parts</a>' +
    '<a href="https://github.com/physiclaw/PhysiClaw/releases/latest">all releases</a>';
  const out = rewriteDownloadLinks(html);
  assert.ok(out.includes(`href="${CUSTOM_PARTS_URL}"`));
  assert.ok(!out.includes('latest/download'));
  assert.ok(out.includes('https://github.com/physiclaw/PhysiClaw/releases/latest"'));
});

test('rewriteDownloadLinks retargets the extrusion tech drawing PDFs per locale', () => {
  const base = 'https://github.com/physiclaw/PhysiClaw/releases/latest/download/';
  const html =
    `<a href="${base}physiclaw_extrusion_drawing_en.pdf">drawing</a>` +
    `<a href="${base}physiclaw_extrusion_drawing_zh.pdf">加工图</a>`;
  const out = rewriteDownloadLinks(html);
  assert.ok(out.includes('href="/downloads/physiclaw_extrusion_drawing_en.pdf"'));
  assert.ok(out.includes('href="/downloads/physiclaw_extrusion_drawing_zh.pdf"'));
  assert.ok(!out.includes('github.com'));
});

test('rewriteDownloadLinks leaves release assets we do not serve alone', () => {
  const html =
    '<a href="https://github.com/physiclaw/PhysiClaw/releases/latest/download/physiclaw-sourcing-guide.zip">zip</a>';
  assert.equal(rewriteDownloadLinks(html), html);
});

test('injectFavicon adds icon links right after <head>', () => {
  const html = '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8">\n</head>';
  const out = injectFavicon(html);
  assert.ok(out.includes('<head>\n' + FAVICON_LINKS));
});

test('injectFavicon handles <head> with attributes', () => {
  const out = injectFavicon('<head data-x="1"><title>t</title></head>');
  assert.ok(out.startsWith('<head data-x="1">\n' + FAVICON_LINKS));
});

test('injectFavicon leaves a page that already declares an icon alone', () => {
  const html = '<head><link rel="icon" href="/custom.png"></head>';
  assert.equal(injectFavicon(html), html);
  const shortcut = '<head><link rel="shortcut icon" href="/f.ico"></head>';
  assert.equal(injectFavicon(shortcut), shortcut);
});

test('PCB and hardware versions are selected independently', () => {
  const assets = [{ name: HOLDER_FILE }];
  const releases = [
    { tag_name: 'physiclaw-pcb-v1.2', assets },
    { tag_name: 'physiclaw-hardware-v2.0', assets },
    { tag_name: 'physiclaw-pcb-v1.10' },
    { tag_name: 'physiclaw-pcb-v1.11', draft: true, assets },
    { tag_name: 'physiclaw-pcb-v2.0', prerelease: true, assets },
    { tag_name: 'physiclaw-pcb-v1.0', assets },
  ];
  assert.equal(pickLatestRelease(releases), releases[1]);
  assert.equal(pickLatestRelease(releases, { prefix: PCB_PREFIX }), releases[2]);
  const options = { prefix: PCB_PREFIX, assetName: HOLDER_FILE };
  assert.equal(pickLatestRelease(releases, options), releases[0]);
  assert.equal(pickLatestRelease([releases[2]], options), null);
});

test('board galleries put available sides first, then sort other photos alphabetically', () => {
  const paths = [
    'pcw-mc-01/Zebra.jpg', 'pcw-mc-01/bottom.jpg', 'pcw-mc-r5/front.jpg',
    'pcw-mc-01/angle.JPG', 'pcw-mc-r5/bottom.jpg', 'pcw-mc-01/top.jpg',
  ].map((name) => '/src/assets/pcb-gallery/' + name);
  const names = (board) => boardPhotos(paths, board).map((photo) => photo.name);
  assert.deepEqual(names('pcw-mc-01'), ['top', 'bottom', 'angle', 'Zebra']);
  assert.deepEqual(names('pcw-mc-r5'), ['bottom', 'front']);
  assert.deepEqual(boardPhotos([], 'pcw-mc-r5'), []);
});

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'docs-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('hardware checks both locales, linked assets, downloads and optional drawings', async (t) => {
  const root = await workspace(t);
  async function put(path, data = 'content') {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  await put('.release-version', 'physiclaw-hardware-v0.2');
  for (const name of [
    'physiclaw_manual.pdf', 'physiclaw装配手册.pdf', 'physiclaw_custom_parts.zip', 'physiclaw_assembly_3d.zip',
  ]) {
    await put('downloads/' + name);
  }
  for (const lang of ['en', 'zh']) {
    await put(`${lang}/hardware/manual/index.html`, '<img src="assets/part.svg">');
    await put(`${lang}/hardware/manual/assets/part.svg`);
    await put(`${lang}/hardware/sourcing-guide/index.html`);
  }
  assert.equal(hardwareArtifactsPresent(root), true);
  assert.equal(hardwareArtifactsPresent(root, { tag_name: 'physiclaw-hardware-v0.3' }), false);
  for (const path of [
    'zh/hardware/manual/assets/part.svg', 'zh/hardware/sourcing-guide/index.html',
    'downloads/physiclaw装配手册.pdf', 'downloads/physiclaw_assembly_3d.zip',
  ]) {
    await put(path, '');
    assert.equal(hardwareArtifactsPresent(root), false, path);
    await put(path);
  }
  await put('zh/hardware/sourcing-guide/index.html', '<a href="/downloads/physiclaw_extrusion_drawing_zh.pdf">');
  assert.equal(hardwareArtifactsPresent(root), false);
  await put('downloads/physiclaw_extrusion_drawing_zh.pdf');
  assert.equal(hardwareArtifactsPresent(root), false);
  await put('zh/hardware/extrusion-drawing/index.html');
  assert.equal(hardwareArtifactsPresent(root), true);
});

const pixel = () => sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } });

function mockGalleryReleases(t, uploads) {
  const downloads = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.startsWith('https://releases.test/')) {
      const kind = url.split('/').pop();
      downloads.push(kind);
      return new Response(uploads[kind].zip);
    }
    const [, kind] = url.match(/\/releases\/tags\/physiclaw-(hardware|pcb)-gallery$/);
    const { status = 200, version = '1', size, digest } = uploads[kind];
    if (status !== 200) return new Response(null, { status });
    return Response.json({ assets: [{
      name: `physiclaw_${kind}_gallery.zip`,
      updated_at: version, size, digest,
      browser_download_url: 'https://releases.test/' + kind,
    }] });
  });
  return downloads;
}

async function galleryFixture(t) {
  const root = await workspace(t);
  const jpeg = await pixel().jpeg().toBuffer();
  const webp = await pixel().webp().toBuffer();
  const files = (names, data = jpeg) => buildZip(names.map((name) => ({ name, data })));
  const hardware = files(['thumb/gallery_01.webp', 'full/gallery_01.webp'], webp);
  const uploads = { hardware: { zip: hardware }, pcb: {} };
  const downloads = mockGalleryReleases(t, uploads);
  const read = (name) => readFile(join(root, 'src/assets', name));
  const refresh = (kind) => fetchGallery(kind, { root });
  return { root, jpeg, webp, files, uploads, downloads, read, refresh };
}

test('hardware and PCB galleries cache each upload independently', async (t) => {
  const { root, jpeg, webp, files, uploads, downloads, read, refresh } = await galleryFixture(t);
  const photos = [
    'pcw-mc-01/top.jpg', 'pcw-mc-01/bottom.jpg', 'pcw-mc-01/extra.jpg', 'pcw-mc-01/USB.JPG',
    'pcw-mc-r5/bottom.jpg', 'pcw-mc-r5/extra.jpg',
  ];
  const ignored = ['pcw-mc-01/.hidden.jpg', 'pcw-mc-01/nested/test.jpg', 'pcw-mc-01/other.png'];
  uploads.pcb = { zip: files([...photos, ...ignored]) };
  await refresh('hardware');
  await refresh('pcb');
  for (const name of photos) assert.deepEqual(await read(`pcb-gallery/${name}`), jpeg);
  for (const name of ignored) await assert.rejects(read(`pcb-gallery/${name}`), { code: 'ENOENT' });
  await refresh('pcb');
  assert.deepEqual(downloads, ['hardware', 'pcb']);

  // A marker or one half of a photo pair alone is not a usable cache.
  await rm(join(root, 'src/assets/gallery/full/gallery_01.webp'));
  await refresh('hardware');
  assert.deepEqual(await read('gallery/full/gallery_01.webp'), webp);
  await rm(join(root, 'src/assets/pcb-gallery/pcw-mc-01'), { recursive: true });
  await rm(join(root, 'src/assets/pcb-gallery/pcw-mc-r5'), { recursive: true });
  await refresh('pcb');
  assert.deepEqual(await read('pcb-gallery/pcw-mc-01/top.jpg'), jpeg);
  assert.deepEqual(downloads, ['hardware', 'pcb']);

  uploads.pcb = { version: '2', zip: files(['pcw-mc-01/bottom.jpg']) };
  await refresh('pcb');
  await assert.rejects(read('pcb-gallery/pcw-mc-01/top.jpg'), { code: 'ENOENT' });
  await assert.rejects(read('pcb-gallery/pcw-mc-01/extra.jpg'), { code: 'ENOENT' });
  assert.deepEqual(await read('pcb-gallery/pcw-mc-01/bottom.jpg'), jpeg);
  await refresh('hardware');
  assert.deepEqual(downloads, ['hardware', 'pcb', 'pcb']);
});

test('only a missing gallery release clears its cached photos', async (t) => {
  const { jpeg, webp, files, uploads, read, refresh } = await galleryFixture(t);
  const refreshPcb = () => refresh('pcb');
  uploads.pcb = { zip: files(['pcw-mc-01/bottom.jpg']) };
  await refresh('hardware');
  await refreshPcb();

  uploads.pcb = { version: '2', zip: files(['outer/pcw-mc-01/top.jpg']) };
  await assert.rejects(refreshPcb, /no matching images/);
  uploads.pcb.zip = files(['pcw-mc-01/top.jpg'], webp);
  await assert.rejects(refreshPcb, /expected a JPEG/);
  uploads.pcb.status = 503;
  await assert.rejects(refreshPcb, /GitHub API 503/);
  assert.deepEqual(await read('pcb-gallery/pcw-mc-01/bottom.jpg'), jpeg);

  uploads.pcb.status = 404;
  await refreshPcb();
  await assert.rejects(read('pcb-gallery/pcw-mc-01/bottom.jpg'), { code: 'ENOENT' });
  assert.deepEqual(await read('gallery/full/gallery_01.webp'), webp);
});

test('bad downloads never replace a verified gallery archive', async (t) => {
  const root = await workspace(t);
  const jpeg = await pixel().jpeg().toBuffer();
  const zip = buildZip([{ name: 'pcw-mc-01/top.jpg', data: jpeg }]);
  const name = 'physiclaw_pcb_gallery.zip';
  const file = join(root, '.release-cache/gallery', name);
  const pcb = { zip, size: zip.length, digest: 'sha256:' + hash('sha256', zip) };
  mockGalleryReleases(t, { pcb });
  await fetchGallery('pcb', { root });
  for (const invalid of [Buffer.from('truncated'), Buffer.alloc(zip.length)]) {
    pcb.zip = invalid;
    await assert.rejects(fetchGallery('pcb', { root, force: true }), /size or checksum mismatch/i);
    assert.deepEqual(await readFile(file), zip);
  }
  await writeFile(file, 'corrupt');
  await rm(join(root, 'src/assets/pcb-gallery/pcw-mc-01/top.jpg'));
  pcb.zip = zip;
  await fetchGallery('pcb', { root });
  assert.deepEqual(await readFile(file), zip);
});

async function pcbFixture(t) {
  const dir = await workspace(t);
  const out = join(dir, 'public');
  const boards = ['PCW-MC-01', 'PCW-MC-R5'];
  const kit = (board) => ['Gerbers.zip', 'BOM.csv', 'CPL-mm.csv', 'panel.jpg'].map((suffix) => ({
    name: `PHYSICLAW-${board}-${suffix}`, data: Buffer.from(board + suffix),
  }));
  async function writeBoard(board, overrides = {}) {
    const files = {
      ...Object.fromEntries(kit(board).map(({ name, data }) => [`jlc/${name}`, data])),
      'design/schematic.html': '<a href="pcb-routing.en.html#J1">J1</a>',
      'design/schematic.pdf': 'schematic',
      'design/pcb-routing.en.html': board + ' EN',
      'design/pcb-routing.zh.html': board + ' ZH',
      ...overrides,
    };
    const entries = Object.entries(files).map(([name, data]) => ({ name, data: Buffer.from(data) }));
    await writeFile(join(dir, board + '.zip'), buildZip(entries));
  }
  for (const board of boards) await writeBoard(board);
  await writeFile(join(dir, HOLDER_FILE), 'shared rail');
  const serve = (tag) => servePcbBundles(dir, { publicDir: out, cache: join(dir, 'cache'), tag });
  const read = (name) => readFile(join(out, name), 'utf8');
  return { boards, dir, out, serve, read, kit, writeBoard };
}

test('PCB bundles serve localized viewers and only the four JLC files in each kit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 1) });
  const { boards, dir, out, serve, read, kit } = await pcbFixture(t);
  await serve('physiclaw-pcb-v1.10');
  assert.equal((await read('hardware/pcb/.release-version')).trim(), 'physiclaw-pcb-v1.10');
  assert.equal(await read('hardware/pcb/holder/mc_pcb_holder_x2.step'), 'shared rail');
  await assert.rejects(access(join(out, 'pcb')), { code: 'ENOENT' });
  for (const board of boards) {
    const slug = board.toLowerCase();
    const base = join(out, 'hardware/pcb', slug);
    await assert.rejects(readFile(join(base, 'top.jpg')), { code: 'ENOENT' });
    const files = kit(board);
    assert.deepEqual(await readFile(join(base, board + '-JLC.zip')), buildZip(files));
    for (const { name, data } of files) assert.deepEqual(await readFile(join(base, name)), data);
    const original = await readFile(join(dir, board + '.zip'));
    assert.deepEqual(await readFile(join(base, board + '.zip')), original);
    for (const locale of ['en', 'zh']) {
      const page = `${locale}/hardware/pcb/${slug}`;
      assert.equal(await read(`${page}/routing/index.html`), board + ' ' + locale.toUpperCase());
      assert.match(await read(`${page}/schematic/index.html`), /href="\.\.\/routing\/#J1"/);
    }
  }
});

test('PCB cache requires both boards, both languages and the selected version', async (t) => {
  const { dir, out, serve, read } = await pcbFixture(t);
  assert.equal(pcbArtifactsPresent(out), false);
  await serve('physiclaw-pcb-v1.10');
  assert.equal(pcbArtifactsPresent(out), true);
  assert.equal(pcbArtifactsPresent(out, { tag_name: 'physiclaw-pcb-v1.9' }), false);
  for (const path of [
    HOLDER_PATH,
    'zh/hardware/pcb/pcw-mc-r5/routing/index.html',
    'hardware/pcb/pcw-mc-01/PCW-MC-01.zip',
    'hardware/pcb/pcw-mc-r5/PHYSICLAW-PCW-MC-R5-BOM.csv',
  ]) {
    const file = join(out, path);
    await writeFile(file, '');
    assert.equal(pcbArtifactsPresent(out), false, path);
    await writeFile(file, 'restored');
  }

  // Switching to local ZIPs must clear the previous release's STEP.
  await rm(join(dir, HOLDER_FILE));
  await serve();
  assert.equal((await read('hardware/pcb/.release-version')).trim(), 'main');
  assert.equal(pcbArtifactsPresent(out), true);
  await assert.rejects(read(HOLDER_PATH), { code: 'ENOENT' });
  await rm(join(out, 'hardware/pcb/pcw-mc-01/PCW-MC-01-JLC.zip'));
  assert.equal(pcbArtifactsPresent(out), false);
});

test('PCB extraction rejects empty files and bundles for the wrong board', async (t) => {
  const { dir, serve, writeBoard } = await pcbFixture(t);
  await writeBoard('PCW-MC-01', { 'design/schematic.html': '' });
  await assert.rejects(serve, /Missing or empty HTML/);
  for (const suffix of ['BOM.csv', 'panel.jpg']) {
    const name = `PHYSICLAW-PCW-MC-01-${suffix}`;
    await writeBoard('PCW-MC-01', { [`jlc/${name}`]: '' });
    await assert.rejects(serve, { message: `Empty JLC file: ${name}` });
  }
  await writeFile(join(dir, 'PCW-MC-01.zip'), await readFile(join(dir, 'PCW-MC-R5.zip')));
  await assert.rejects(serve, /PHYSICLAW-PCW-MC-01-Gerbers.zip/);
});
