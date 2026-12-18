<div align="center">

<img src="./public/assets/maps-os-mascot.png" width="84" height="84" alt="Google Maps Scraper OS Mascot" />

# Google Maps Scraper OS

**Concurrent Puppeteer Google Maps Lead Extractor with Sticky Proxy Rotation, SQLite WAL Persistence & Live SSE Workbench**

Extract structured local business listings from Google Maps search feeds, switch between rapid feed-level scans and full place-panel enrichment (websites, phones, emails), route scrapes locally or through auto-rotating NodeMaven sticky proxies, and monitor everything over live Server-Sent Events (SSE) with one-click 13-column CSV export.

![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933)
![Express](https://img.shields.io/badge/Express-4.21-000000)
![Puppeteer](https://img.shields.io/badge/Puppeteer-24.2-40B5A4)
![SQLite](https://img.shields.io/badge/SQLite-better--sqlite3-003B57)
![JavaScript](https://img.shields.io/badge/Frontend-Vanilla_JS_%2B_CSS_Tokens-0B6E65)
![License](https://img.shields.io/badge/License-MIT-D97706)

[Capabilities](#capabilities) · [Architecture](#architecture) · [Modes & Proxy Rotation](#extraction-modes-and-proxy-rotation) · [Workbench](#workbench-features) · [Quick Start](#quick-start) · [API & SSE](#rest-and-sse-api) · [Database & CSV](#sqlite-and-csv-schema)

</div>

---

## Capabilities

Scraping Google Maps reliably requires handling lazy-loaded virtual feeds, regional GDPR consent dialogs, mid-scroll result plateaus, `/sorry/` CAPTCHA triggers, and secondary place-detail drawers where websites and emails actually live.

**Google Maps Scraper OS** coordinates headless Chromium workers behind an Express + SQLite WAL backend so long scrapes remain resumable, inspectable, and exportable:

- **Concurrent Worker Queue (`MAX_PARALLEL_JOBS=5`)**: Accepts scraping jobs into `data/maps.sqlite`, tracks queued vs running slots in real time, and runs up to 5 Puppeteer jobs in parallel via `pumpQueue()`.
- **Dual Extraction Profiles (`Fast` vs `Detail`)**:
  - **Fast mode** reads directly from the scrollable `div[role="feed"]` cards (`name`, `category`, `rating`, `reviewCount`, `address`, `status`, `mapsUrl`).
  - **Detail mode** opens each candidate business panel (`extractPlacePanelDetails`) to recover `website` (`authority`), `phone` (`phone:tel:` / `tel:` / text fallback), and `email` (`mailto:` / body regex).
- **Flexible Network Routing (`Local` & `Proxy`)**: Toggle live between your direct local IP and NodeMaven residential proxies. Credentials load automatically from `NODEMAVEN_API_KEY` (`GET /api/v2/base/users/me`) or explicit proxy username/password variables.
- **Automated Proxy Rotation & Egress Verification**: Generates fresh 10-character sticky sessions (`-country-<code>-sid-<hex10>-filter-medium`), verifies the exit IP with `ipinfo.io/json`, detects `captcha` / `noFeed`+`emptyFeed` blocks, and resumes already-deduplicated collections up to `maxRotations` (`1–30`).
- **Real-Time SSE Workbench**: Streams `log`, `status`, `progress`, `place`, `reject`, and `done` frames into a searchable, sortable sticky-column table, docked terminal Activity console, Light/Dark workspace theme, and automatic `maps-<jobId>.csv` downloads.

---

## Architecture

```mermaid
flowchart LR
    UI["Maps OS UI<br/>Query · Route · Filters"] --> API["Express Server (:3942)<br/>POST /api/jobs"]
    API --> QUE["FIFO Queue (pumpQueue)<br/>Up to 5 Parallel Jobs"]
    QUE --> NET{Route}
    NET -->|Local| BR["Puppeteer Chromium<br/>Direct Egress"]
    NET -->|Proxy| NM["NodeMaven Sticky IP<br/>-sid- Rotation + ipinfo"]
    NM --> BR
    BR --> FEED["Maps Search Feed<br/>Consent · Scroll Loop · Block Check"]
    FEED --> MODE{Profile}
    MODE -->|Fast| ROW["Feed Card Fields<br/>Name · Rating · Address"]
    MODE -->|Detail| PANEL["Place Panel Visit<br/>+ Website · Phone · Email"]
    ROW --> STORE["SQLite WAL (maps.sqlite)<br/>+ maps-*.csv Export"]
    PANEL --> STORE
    STORE --> SSE["SSE Stream (/stream)<br/>Sortable Table · Activity Dock"]
```

### Pipeline Stages

1. **Request Validation & URL Synthesis (`server/index.js`, `src/maps-url-builder.js`)**: Enforces `query.length >= 2`, clamps `maxResults` (`1–1000`) and `maxRotations` (`1–30`), checks `isProxyConfigured()` if `proxyMode` is active, and encodes `https://www.google.com/maps/search/<query+in+location>`.
2. **Parallel Job Scheduler (`server/jobRunner.js`, `server/jobControl.js`)**: Stores the job in SQLite (`status: pending`), attaches an abort controller (`createJobControl`) for active Chromium tracking, and broadcasts queue depth updates.
3. **Resilient Scroll & Block Loop (`src/collect-google-maps.js`)**:
   - Dismisses consent banners (`dismissGoogleConsent`) and checks page health (`detectMapsBlock`).
   - Dedupes discovered places using `seenUrls` across session restarts so a proxy rotation never throws away previously saved listings.
   - Stops cleanly when `allResults.length >= maxResults`, `scrollRound >= UNLIMITED_SCROLL_CAP` (`500` in unlimited mode / `50` in finite mode), the feed hits Google's end sentinel, or user invokes `/api/jobs/:id/cancel` (`JobCancelledError`).
4. **Incremental DB Writes & CSV Generation (`server/db.js`, `src/maps-csv-export.js`)**: Every discovered listing is written directly into `places`, metrics (`collected_count`, `scroll_rounds`, `rotation_attempts`, `reject_count`) sync incrementally, and completion serializes `output/exports/maps-<jobId>.csv`.

---

## Extraction Modes and Proxy Rotation

### Fast vs Detail Report Profiles

| Mode | Navigation Scope | Extracted Fields | Throughput Profile |
|---|---|---|---|
| **Fast** | Scrolls search results feed only | `position`, `name`, `category`, `rating`, `review_count`, `address`, `status`, `maps_url`, `scroll_round` | High speed; skips per-place panel clicks |
| **Detail** *(default backend flag)* | Scrolls feed + visits each business drawer | All Fast fields **plus** `phone`, `website`, `email` | Rich contact capture (`~4–6 sec` per listing depending on latency) |

### Block Detection & Session Rotation

When a session encounters `captcha` (`/sorry/` URL, `"unusual traffic"`, `"not a robot"`), an empty feed (`noFeed` + `emptyFeed`), or browser navigation failures while `proxyMode` is enabled:

1. `detectMapsBlock()` emits a structured `reject` event (`reasons`, `collected`, `phase`).
2. `isRotationWorthy()` evaluates whether to swap sessions (`rotationAttempts < maxRotations`).
3. NodeMaven issues a new 10-hex session ID (`buildNodeMavenUsername`), checks egress latency/IP, reopens Google Maps, and continues collecting unseen URLs into the same job.
4. Finished jobs resolve to `completed` (`status === "ok"`), `partial` (results saved before block/limit exhaustion), `cancelled`, or `failed`.

---

## Workbench Features

- **Route-Aware Health & Config Rail**: Switching between **Local** and **Proxy** immediately switches the header pill between **`Online | Local IP`** and **`Online | Proxy active`**, adjusts `Unlimited scroll` hints, and visually dims `Max proxy rotations` when routing locally.
- **Sticky-Column Results Sheet**: Multi-criteria live filtering (`Business/Category/Address/Website/Email` text search, minimum rating `3.0+` to `4.5+`, and `Exists / Missing` dropdowns for Phone, Website, and Email) paired with `Intl.Collator` multi-column sorting (`#`, `Business`, `Rating`, `Contact`, `Website & Email`, `Status`, `Maps`).
- **Keyboard & Viewport Craft**: Press `/` anywhere outside inputs to jump straight to the business query box (`Escape` blurs cleanly or closes the mobile drawer), toggle **Light / Dark** modes via `data-theme`, and expand/collapse the `#0F2429` **Activity** log console (`All / Info / Success / Warn / Error` + clipboard copy).

---

## Quick Start

```bash
git clone https://github.com/abhinavv-13/Google-Maps-Scraper-OS.git
cd Google-Maps-Scraper-OS
npm install
cp .env.example .env
npm start
```

Open the workbench at **http://localhost:3942** *(or configure `PORT` in `.env`)*.

### Environment Configuration (`.env`)

| Variable | Default | Description |
|---|---|---|
| `NODEMAVEN_API_KEY` | — | Fetches proxy credentials automatically from `api.nodemaven.com` (`/api/v2/base/users/me`) |
| `NODEMAVEN_PROXY_USER` / `NODEMAVEN_PROXY_PASSWORD` | — | Optional explicit proxy auth credentials instead of `NODEMAVEN_API_KEY` |
| `NODEMAVEN_PROXY_HOST` / `NODEMAVEN_PROXY_PORT` | `gate.nodemaven.com` / `8080` | Proxy gateway host and port (`http` protocol default) |
| `NODEMAVEN_PROXY_FILTER` | `medium` | NodeMaven IP quality filter applied to proxy usernames |
| `PORT` | `3942` | HTTP dashboard & API port |
| `HOST` | `127.0.0.1` (`0.0.0.0` in `production`) | Server bind address |
| `NODE_ENV` | — | Set `production` to bind `0.0.0.0` and enable Express `trust proxy` |
| `MAX_PARALLEL_JOBS` | `5` | Maximum concurrent Puppeteer jobs executed by `pumpQueue()` |
| `HEADLESS` | `true` | Set `HEADLESS=false` to inspect the Chromium browser window visually |
| `DEFAULT_MAX_RESULTS` | `100` | Default max business cap (`1–1000` accepted by API) |
| `DEFAULT_MAX_ROTATIONS` | `15` | Default proxy rotation retry budget (`1–30` accepted by API) |

---

## REST and SSE API

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Returns `{ ok, time, proxy, maxParallelJobs, queue }` |
| `GET` | `/api/queue` | Returns `{ running, waiting, maxParallel, activeJobIds, queuedJobIds }` |
| `GET` | `/api/proxy/status` | Returns public masked NodeMaven configuration & `configured` flag |
| `POST` | `/api/jobs` | Enqueues a scrape (`query`, `location`, `unlimited`, `maxResults`, `maxRotations`, `proxyMode`, `detailReport`) |
| `POST` | `/api/jobs/:id/cancel` | Aborts running or queued job (`JobCancelledError`), closing active browsers |
| `GET` | `/api/jobs` | Lists up to `100` most recent scrape runs (`listJobs(100)`) |
| `GET` | `/api/jobs/:id` | Returns full job record, stored `logs`, and `places` rows |
| `GET` | `/api/jobs/:id/stream` | Live Server-Sent Events stream (`log`, `status`, `progress`, `place`, `reject`, `done`) |
| `GET` | `/api/jobs/:id/export.csv` | Downloads generated RFC-4180 CSV from `output/exports/maps-<id>.csv` |

---

## SQLite and CSV Schema

Runtime state is persisted in **`data/maps.sqlite`** (`journal_mode = WAL`) across three indexed tables:

- **`jobs`**: `id`, `query`, `location`, `built_url`, `unlimited`, `max_results`, `max_rotations`, `proxy_mode`, `detail_report`, `status`, `collected_count`, `scroll_rounds`, `rotation_attempts`, `reject_count`, `failure_reason`, `proxy_report`, `export_csv`, `created_at`, `started_at`, `finished_at`
- **`places`**: `id`, `job_id`, `position`, `name`, `category`, `rating`, `review_count`, `address`, `phone`, `website`, `email`, `status`, `maps_url`, `scroll_round`, `created_at`
- **`activity_logs`**: `id`, `job_id`, `level`, `message`, `detail`, `created_at`

Exported CSV files (`output/exports/maps-<jobId>.csv`) contain 13 columns:

```text
position,name,category,rating,reviewCount,address,phone,website,email,status,mapsUrl,scrollRound,searchQuery
```

---

## Repository Structure

```text
google-maps-os/
├── public/
│   ├── assets/
│   │   └── maps-os-mascot.png      # Ocean Teal mascot asset
│   ├── tokens.css                  # Light & [data-theme="dark"] design tokens
│   ├── index.html                  # Workbench HTML shell
│   ├── styles.css                  # Sticky-column table, responsive drawer & UI styles
│   └── app.js                      # SSE client, route sync, table filtering & sorting
├── server/
│   ├── config.js                   # Env loader and runtime limits
│   ├── db.js                       # SQLite WAL schema & CRUD helpers
│   ├── index.js                    # Express API routes & SSE streaming
│   ├── jobControl.js               # AbortController & browser lifecycle tracking
│   └── jobRunner.js                # Concurrent FIFO queue & CSV persistence
├── src/
│   ├── browser.js                  # Puppeteer launcher & proxy page helper
│   ├── collect-google-maps.js      # Feed scroll, Fast/Detail extraction & block detection
│   ├── maps-csv-export.js          # RFC-4180 CSV serializer
│   ├── maps-url-builder.js         # Google Maps search query encoder
│   └── nodemaven-proxy.js          # NodeMaven credential resolver & sticky session rotator
├── data/                           # Runtime SQLite database folder (gitignored *.sqlite*)
├── output/                         # Runtime CSV exports folder (gitignored exports)
├── .env.example                    # Environment variable template
├── .gitignore
├── package.json
├── package-lock.json
└── LICENSE                         # MIT License
```

## License

Released under the [MIT License](./LICENSE).
