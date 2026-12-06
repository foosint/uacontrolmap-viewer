# UA Control Map viewer

A static web viewer for the daily history of the front line in Ukraine. It is built from the daily KMZ snapshots published in [owlmaps/UAControlMapBackups](https://github.com/owlmaps/UAControlMapBackups). A Python pipeline turns the snapshots into compact JSON. A Vite + TypeScript + MapLibre app then shows them with a time slider: unit positions with NATO symbols, controlled areas, fortifications and geolocated events. Fortification lines (anti-tank ditches, dragon's teeth, barbed wire) come from [playframap/playframap.github.io](https://github.com/playframap/playframap.github.io) by Playfra (@Playfra0).

## Architecture

```
owlmaps/UAControlMapBackups (KMZ per day)
        |  pipeline/uacm  (uv run uacm update)
        v
`data` branch (orphan, one force-pushed commit)   <- state/ (incremental working state) + data/ (public JSON)
        |  GitHub Actions (2x daily + on push)
        v
GitHub Pages: web/dist (Vite build) + data/ copied to dist/data
```

- `pipeline/uacm/` extracts each KMZ once into `state/days/*.json.gz` (skipped when the blob sha is unchanged), then aggregates everything into `data/`.
- The `data` branch keeps `data/` and `state/` at its root. It is overwritten with a single orphan commit on every change, so history never grows. `main` ignores these folders.
- `web/` loads its data from `./data/` relative to the page.

## Data layout

Day numbers in public files are days since 1970-01-01 (in JS: `Date.UTC(y, m, d) / 864e5`).

```
state/                       persisted on the `data` branch, not deployed
  processed.json             {source path: blob sha}
  days/YYYY-MM-DD.json.gz    units + area refs of one map day
  geos.json.gz               union of all geolocations ever seen
data/                        deployed under /data/
  manifest.json              available days, counts, "generated" timestamp
  units/registry.json        one entry per unit: key, side, name periods (each with a SIDC)
  units/positions.json       position segments (flat array, stride 5: unit, lon, lat, from, to)
  geos/index.json            rows per month
  geos/YYYY-MM.json          geolocations of that month
  areas/index.json           deduplicated styles, per-day feature sets, day -> set
  areas/g/<hash>.json        area geometries (GeoJSON), shared between days
  forts/ditches.json         fortification lines (one MultiLineString each): anti-tank ditches,
  forts/teeth.json             dragon's teeth, barbed wire; static (not per day), by Playfra
  forts/wire.json
```

`state/forts.json` records the source commit of each fortification file. `uv run uacm forts` asks the GitHub API for the latest commit touching each file and re-downloads only changed ones (`--force` re-downloads all). The source commit date is written to `manifest.json` (`forts.updated`) and shown in the viewer as "updated ...". Fortification lines that used to be in the KMZ snapshots are ignored.

A file fetched on day X holds the map of day X-1. `latest.kmz` (branch `latest`) is the in-progress next day.

## Local development

Requirements: [uv](https://docs.astral.sh/uv/) and Node.js 24.

```sh
uv sync
uv run uacm update --limit 30      # only the 30 most recent pending snapshots
uv run --group dev pytest          # tests

cd web
npm install
npm run dev
```

`uacm update` options: `--full` (reprocess everything), `--limit N`, `--workers N`, `--no-cache` (do not keep downloaded KMZs in `.cache/`), `--root PATH`. `uv run uacm aggregate` rebuilds `data/` from `state/` only; `uv run uacm forts` updates the fortification lines. Set `GITHUB_TOKEN` to avoid API rate limits (see below). `npm run dev` (and `npm run preview`) serve the repo-root `data/` folder at `/data/` automatically via a small Vite plugin; in production the workflow copies it into `web/dist/data`.

### GitHub token (`GITHUB_TOKEN`)

The pipeline lists the snapshots of [owlmaps/UAControlMapBackups](https://github.com/owlmaps/UAControlMapBackups) through the GitHub REST API (`git/trees`) and downloads the KMZ files from `raw.githubusercontent.com`. Without a token the API allows only **60 requests per hour per IP**; with a token it is 5,000. A normal `update` needs only a few API calls, but repeated runs, `--full` rebuilds or a shared IP (office, VPN, CI) can hit the anonymous limit — the run then fails with HTTP 403/429.

The token only needs **read access to public repositories**; it is never written anywhere by the pipeline. The variable `GH_TOKEN` is accepted as well.

**Option A — reuse the GitHub CLI login** (if you use [`gh`](https://cli.github.com/)):

```sh
# bash / Git Bash / macOS / Linux
export GITHUB_TOKEN="$(gh auth token)"
```

```powershell
# PowerShell
$env:GITHUB_TOKEN = gh auth token
```

**Option B — create a dedicated token:**

1. GitHub → *Settings* → *Developer settings* → *Personal access tokens* → *Fine-grained tokens* → *Generate new token*.
2. Name it (e.g. `uacm-pipeline`), set an expiry, *Resource owner*: your account, *Repository access*: **Public repositories (read-only)**. No further permissions are needed.
3. Copy the token (`github_pat_…`) and set it for your shell session:

```sh
export GITHUB_TOKEN="github_pat_…"          # bash / Git Bash / macOS / Linux
```

```powershell
$env:GITHUB_TOKEN = "github_pat_…"           # PowerShell (current session)
[Environment]::SetEnvironmentVariable("GITHUB_TOKEN", "github_pat_…", "User")   # persist for your user
```

Do not commit the token (no `.env` file is read by the pipeline; keep it in your shell/OS environment or a password manager).

**In GitHub Actions nothing needs to be set up:** the workflow passes the automatic `secrets.GITHUB_TOKEN` of the run to the pipeline (API rate limit) and uses the same token to force-push the `data` branch — this works because the workflow declares `permissions: contents: write`. The workflow's `permissions:` block overrides the repository's default token setting; only if an organisation/enterprise policy forbids workflows from requesting write access does the push fail (HTTP 403) — then allow it under *Settings → Actions → General → Workflow permissions* (or the organisation's equivalent).

## Unit lineage overrides

Units are identified by name and linked automatically when they share a military unit number (в/ч) and never appear on the same day, so a Regiment renamed to a Brigade stays one unit. For renames the data cannot link, edit `pipeline/overrides/unit_lineage.yaml`:

```yaml
aliases:
  - side: ru
    key: ru-example-brigade     # optional stable id
    names:
      - 123rd Example Regiment
      - 123rd Example Brigade
ignore_numbers:
  - "00000"                     # numbers never used for linking
```

Name pairs the pipeline refused to merge because they coexist on the same day are written to `state/unit_conflicts.json`.

## New years

Snapshot discovery matches any `YYYY/yymmdd_HHMM.kmz` path in the source repository, so a new year folder (`2027/`, ...) is picked up automatically. If several captures exist for one map day, the latest wins. Folders in a KMZ that the parser does not recognize are reported as "unclassified folders" in the pipeline output.

## Deployment

`.github/workflows/update.yml` runs twice a day (07:17 and 19:17 UTC), on push to `main`, and manually (`full` input reprocesses everything). It restores `data/` and `state/` from the `data` branch, runs the pipeline, checks the fortification source for updates, force-pushes a fresh orphan commit if anything changed, builds the viewer and deploys to GitHub Pages. Scheduled runs without new data skip the deploy.

One-time setup: in the repository go to Settings -> Pages -> Source and choose **GitHub Actions**. The first run creates the `data` branch by itself and processes the full archive, which takes a while.
