# PhysiClaw Docs Site

[docs.physiclaw.ai](https://docs.physiclaw.ai) is built with [Astro](https://astro.build)
and [Starlight](https://starlight.astro.build).

Edit pages and navigation in [PhysiClaw/docs](https://github.com/physiclaw/PhysiClaw/tree/main/docs).
This repository owns the layout, components and build scripts. Its `docs/`
directory is a mirror of the upstream content and is replaced on each sync.
The [main website](https://physiclaw.ai) lives in [PhysiClaw-site](https://github.com/physiclaw/PhysiClaw-site).

## Local development

Install Node.js 22.12 or later, pnpm and `unzip`. Clone the two repositories
side by side to preview changes as you write.

```sh
git clone https://github.com/physiclaw/PhysiClaw.git
git clone https://github.com/physiclaw/docs-site.git
cd docs-site
pnpm install
pnpm dev
```

Open [localhost:4321](http://localhost:4321). Page edits reload automatically.
Restart the dev server after changing the sidebar in `docs.json`.

### Source directories

| Command | Default source, in order of preference |
| --- | --- |
| `pnpm dev` | `../PhysiClaw/docs/` → `docs/` → `physiclaw-docs/` |
| `pnpm build`, `pnpm sync:docs` | `docs/` → `physiclaw-docs/` |

Set `DOCS_SRC` to override the default. To preview a production build with your
local PhysiClaw edits, run these commands from `docs-site/`.

```sh
DOCS_SRC=../PhysiClaw/docs pnpm build
pnpm preview
```

`pnpm build` fetches release assets, syncs the selected docs and writes the
static site to `dist/`. Run `pnpm test` to check the build scripts.

## Writing docs

Follow the [authoring guide](https://github.com/physiclaw/PhysiClaw/blob/main/docs/README.md).
Every page needs an English source and a Simplified Chinese translation.

- Pair files by name, such as `hardware/pcb.mdx` and `hardware/pcb.zh.mdx`.
- Keep frontmatter to `title` and `description`. Use `.mdx` for pages with components.
- Add the page path once in `docs.json`, without a language prefix or extension.
  The PCB chapter uses `hardware/pcb`.

Write component tags directly in MDX. [`sync-docs.mjs`](scripts/sync-docs.mjs) adds
imports for Starlight components and `PcbFiles` when it generates the English and
Chinese pages under `src/content/docs/`. [`docs-config.mjs`](scripts/docs-config.mjs)
rejects duplicate sidebar entries and paths without an English source.

## Release assets

[`fetch-release.mjs`](scripts/fetch-release.mjs) selects the highest published hardware
and PCB versions independently from [PhysiClaw releases](https://github.com/physiclaw/PhysiClaw/releases).
It skips drafts and prereleases. In the paths below, `<lang>` is `en` or `zh`.

### Hardware

Hardware releases use the tag `physiclaw-hardware-vX.Y`. Older releases may
omit the extrusion drawings.

| Resource | Site path |
| --- | --- |
| Assembly manual | `/<lang>/hardware/manual/` |
| Sourcing guide | `/<lang>/hardware/sourcing-guide/` |
| Extrusion drawing | `/<lang>/hardware/extrusion-drawing/` |
| Manual PDFs | `/downloads/physiclaw_manual.pdf` · `/downloads/physiclaw装配手册.pdf` |
| Drawing PDF | `/downloads/physiclaw_extrusion_drawing_<lang>.pdf` |
| Custom parts | `/downloads/physiclaw_custom_parts.zip` |
| Assembled model | `/downloads/physiclaw_assembly_3d.zip` |

### PCB

Each [PCB release](https://github.com/physiclaw/PhysiClaw/tree/main/pcb#pcb-releases)
(`physiclaw-pcb-vX.Y`) includes `PCW-MC-01.zip` and `PCW-MC-R5.zip`.
KiCad projects and board ZIPs use the latest PCB tag. The shared bracket
comes from the latest PCB release containing `mc_pcb_holder_x2.step`.

Use `<PcbFiles board="PCW-MC-01" kind="design" />` in MDX to link to the routing
and schematic in the reader’s language. Set `board="PCW-MC-R5"` for the other board.

| `kind` | Links for PCW-MC-01 |
| --- | --- |
| `design` | `/<lang>/hardware/pcb/pcw-mc-01/routing/` and `/<lang>/hardware/pcb/pcw-mc-01/schematic/` |
| `project` | KiCad project on GitHub at the selected tag |
| `photos` | `/<lang>/hardware/pcb/pcw-mc-01/gallery/` |
| `holder` | `/hardware/pcb/holder/mc_pcb_holder_x2.step` for both boards |
| `bundle` | `/hardware/pcb/pcw-mc-01/PCW-MC-01.zip` |
| `kit` | `/hardware/pcb/pcw-mc-01/PCW-MC-01-JLC.zip` |
| `uploads` | Individual Gerber ZIP, BOM and CPL files |

The full bundle contains `design/` and `jlc/`. The `-JLC.zip` download contains
only the Gerber archive, BOM, CPL and panel image from `jlc/`, with no enclosing folder.

To preview local bundles, run `make pcb-bundle` in PhysiClaw after building both
boards. Then run `PHYSICLAW_PCB_DIR=../PhysiClaw/release-bundle/pcb pnpm dev` in
`docs-site/`. With local ZIPs, KiCad links point to `main`. Place the STEP
beside the ZIPs to preview it locally, or omit it to use the PCB v1.0 download.

### Galleries

To update photos, replace the ZIP on the corresponding GitHub release and rebuild the site.

| Gallery | Release tag | Asset |
| --- | --- | --- |
| Hardware | `physiclaw-hardware-gallery` | `physiclaw_hardware_gallery.zip` |
| Both control boards | `physiclaw-pcb-gallery` | `physiclaw_pcb_gallery.zip` |

For the hardware gallery at `/<lang>/hardware-gallery/`, run
`pnpm optimize:gallery /path/to/photos`. This creates a ZIP with matching
WebP thumbnails and full-size images in `thumb/` and `full/`.

For [PCB photos](https://github.com/physiclaw/PhysiClaw/tree/main/pcb#board-photos),
put JPGs directly in `pcw-mc-01/` or `pcw-mc-r5/` at the ZIP root. Each board’s
gallery shows `top.jpg` first, then `bottom.jpg`, then the remaining photos in
alphabetical order. Astro creates WebP thumbnails and preserves the original JPGs.
A board without photos shows a placeholder.

### Cache and overrides

By default, `pnpm dev` skips GitHub requests when the hardware files, PCB files
and both galleries pass local checks. Run `pnpm fetch:release` to refresh them.
The script caches downloads in `.release-cache/` and checks file sizes and SHA-256
digests when GitHub provides them.

| Variable | Effect |
| --- | --- |
| `PHYSICLAW_RELEASE_TAG` | Pin the hardware release, e.g. `physiclaw-hardware-v0.25` |
| `PHYSICLAW_PCB_DIR` | Local directory with both board ZIPs and an optional STEP file |
| `GITHUB_TOKEN` or `GH_TOKEN` | Authenticate GitHub API requests |
| `FETCH_RELEASE_FORCE=1` | Download fresh copies |
| `SKIP_FETCH_RELEASE=1` | Skip release requests while still processing local board ZIPs |

## Deployment

The [sync workflow](https://github.com/physiclaw/PhysiClaw/blob/main/.github/workflows/deploy-docs.yml)
copies changes from `PhysiClaw/docs/` to this repository when they land on `main`.
Cloudflare Pages runs `pnpm build` and publishes `dist/`.

For a PCB release or gallery update, run `make docs-deploy` in PhysiClaw to rebuild
and verify the live site. This requires the Cloudflare Pages deploy hook in
`.docs-deploy-hook`. Use `make check-site-assets` to verify the deployed files
without triggering a build. See [deployment setup](deploy/README.md).

## License

MIT
