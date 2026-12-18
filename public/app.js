const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

let activeJobId = null;
let eventSource = null;
let serverOnline = false;
let proxyConfigured = false;
let routeMode = "proxy";
let reportMode = "fast";
let placesCache = [];
let allJobs = [];
let allLogs = [];
let logLevelFilter = "all";
let queueState = { running: 0, waiting: 0, maxParallel: 5 };
let activeSort = { colIndex: null, direction: "ascending" };
let suppressSlashUntil = 0;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const STATUS_LABELS = {
  completed: "Completed",
  partial: "Partial",
  failed: "Failed",
  running: "Running",
  pending: "Pending",
  cancelled: "Cancelled",
};

const EXT_ICON = `<svg class="icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>`;

function esc(s) {
  const d = document.createElement("div");
  d.textContent = s ?? "";
  return d.innerHTML;
}

function showToast(message, kind = "info") {
  const region = $("#toastRegion");
  if (!region) return;
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.innerHTML = `<span class="toast-dot" aria-hidden="true"></span><span>${esc(message)}</span>`;
  region.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

function formatTime(iso) {
  if (!iso) return "-";
  return new Date(iso).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function statusBadge(status) {
  const label = STATUS_LABELS[status] || status || "Idle";
  return `<span class="badge ${esc(status)}"><span class="badge-dot" aria-hidden="true"></span>${esc(label)}</span>`;
}

/* ==========================================================================
   Theme Switcher (Light default + Dark mode via [data-theme])
   ========================================================================== */

function applyTheme(theme, skipSave = false) {
  const root = document.documentElement;
  root.classList.add("theme-switching");
  root.setAttribute("data-theme", theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", theme === "dark" ? "#0B1214" : "#F7F9F9");
  }
  $("#themeIconSun")?.classList.toggle("hidden", theme !== "dark");
  $("#themeIconMoon")?.classList.toggle("hidden", theme === "dark");
  if (!skipSave) {
    try {
      localStorage.setItem("maply-theme", theme);
    } catch {
      /* ignore storage blocks */
    }
  }
  requestAnimationFrame(() => {
    requestAnimationFrame(() => root.classList.remove("theme-switching"));
  });
}

const savedTheme = (() => {
  try {
    return (localStorage.getItem("maply-theme") || localStorage.getItem("maps-os-theme")) === "dark"
      ? "dark"
      : "light";
  } catch {
    return "light";
  }
})();
applyTheme(savedTheme, true);

$("#themeToggleBtn")?.addEventListener("click", () => {
  const curr = document.documentElement.getAttribute("data-theme");
  applyTheme(curr === "dark" ? "light" : "dark");
});

/* ==========================================================================
   Drawer, Shortcuts & Form Sync
   ========================================================================== */

function setRailOpen(open) {
  const rail = $("#configRail");
  const backdrop = $("#railBackdrop");
  const btn = $("#mobileRailBtn");
  rail?.classList.toggle("open", open);
  backdrop?.classList.toggle("hidden", !open);
  btn?.setAttribute("aria-expanded", String(open));
}

$("#mobileRailBtn")?.addEventListener("click", () => {
  const open = !$("#configRail")?.classList.contains("open");
  setRailOpen(Boolean(open));
});

$("#railBackdrop")?.addEventListener("click", () => setRailOpen(false));

$("#focusQueryBtn")?.addEventListener("click", () => {
  if (window.innerWidth <= 1024) setRailOpen(true);
  $("#query")?.focus();
});

$("#historyBtn")?.addEventListener("click", () => {
  if (window.innerWidth <= 1024) setRailOpen(true);
  $("#historySection")?.scrollIntoView({ behavior: "smooth", block: "start" });
  setTimeout(() => $("#historySearch")?.focus(), 180);
});

document.addEventListener(
  "keydown",
  (e) => {
    if (e.key === "Escape") {
      setRailOpen(false);
      if (document.activeElement?.tagName === "INPUT") {
        document.activeElement.blur();
      }
      return;
    }

    if (
      e.key === "/" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName || "")
    ) {
      e.preventDefault();
      e.stopPropagation();
      suppressSlashUntil = performance.now() + 120;
      if (window.innerWidth <= 1024) setRailOpen(true);
      requestAnimationFrame(() => $("#query")?.focus());
    }
  },
  true
);

$("#query")?.addEventListener("beforeinput", (e) => {
  if (e.data === "/" && performance.now() < suppressSlashUntil) {
    e.preventDefault();
  }
});

$("#query")?.addEventListener("input", (e) => {
  if (e.target.value === "/" && performance.now() < suppressSlashUntil) {
    e.target.value = "";
  }
});

function updateSliderFill(el) {
  if (!el) return;
  const min = Number(el.min || 0);
  const max = Number(el.max || 100);
  const val = Number(el.value || min);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  el.style.setProperty("--range-pct", `${pct.toFixed(1)}%`);
}

function updateStatusPillUI() {
  const pill = $("#serverStatus");
  const txt = $("#serverStatusText");
  if (!pill || !txt) return;
  if (!serverOnline) {
    pill.classList.remove("online", "local-route");
    pill.classList.add("offline");
    pill.title = "Backend server unreachable";
    txt.textContent = "Server offline";
    return;
  }
  pill.classList.add("online");
  pill.classList.remove("offline");
  pill.classList.toggle("local-route", routeMode === "local");
  if (routeMode === "local") {
    txt.textContent = "Online | Local IP";
    pill.title = proxyConfigured
      ? "Direct local IP active (NodeMaven proxy is also configured in .env)"
      : "Direct local IP active";
  } else {
    txt.textContent = "Online | Proxy active";
    pill.title = "Routing through NodeMaven rotating sticky proxy";
  }
}

function syncRouteUI() {
  const isLocal = routeMode === "local";
  $$("#routeToggle .route-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === routeMode);
    btn.disabled = btn.dataset.mode === "proxy" && !proxyConfigured;
  });
  const proxyBtn = $("#proxyRouteBtn");
  if (proxyBtn) {
    proxyBtn.title = proxyConfigured
      ? "Route through NodeMaven rotating proxy"
      : "Set NODEMAVEN_API_KEY in .env to enable Proxy mode";
  }
  $("#maxRotationsSection")?.classList.toggle("route-inactive", isLocal);
  const rotHint = $("#maxRotationsHint");
  if (rotHint) {
    rotHint.textContent = isLocal
      ? "Proxy rotation is off in Local mode — switch route to Proxy to enable IP rotation."
      : "Rotates to a fresh NodeMaven sticky IP on soft-caps or CAPTCHA triggers.";
  }
  syncUnlimitedUI();
  updateStatusPillUI();
}

function syncReportModeUI() {
  $$("#reportModeToggle .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === reportMode);
  });
  const hint = $("#reportModeHint");
  if (!hint) return;
  hint.textContent =
    reportMode === "detail"
      ? "Detail opens each place page for website, phone & email (~4-6 sec per place)."
      : "Fast extracts list feed fields (name, rating, address); skips website and email visits.";
}

function syncUnlimitedUI() {
  const unlimited = $("#unlimitedMode")?.checked;
  $("#maxResultsSection")?.classList.toggle("hidden", Boolean(unlimited));
  const hint = $("#unlimitedHint");
  if (hint) {
    if (!unlimited) {
      hint.textContent = "Stops scraping after the configured max businesses limit is reached.";
    } else if (routeMode === "local") {
      hint.textContent = "Scrolls until the Maps feed ends using your direct local IP (no proxy rotation).";
    } else {
      hint.textContent = "Scrolls until the Maps feed ends; rotates proxy when Google caps results.";
    }
  }
}

/* ==========================================================================
   Server Health & Queue Status
   ========================================================================== */

function updateParallelUI(q = queueState) {
  queueState = q;
  const el = $("#parallelStatus");
  if (!el) return;

  const { running = 0, waiting = 0, maxParallel = 5 } = q;
  if (running === 0 && waiting === 0) {
    el.classList.add("hidden");
    el.classList.remove("waiting");
    return;
  }

  el.classList.remove("hidden");
  el.classList.toggle("waiting", waiting > 0);
  el.textContent =
    waiting > 0
      ? `${running} of ${maxParallel} running (${waiting} waiting)`
      : `${running} of ${maxParallel} running`;
}

async function refreshQueueStatus() {
  try {
    const res = await fetch("/api/queue");
    if (res.ok) updateParallelUI(await res.json());
  } catch {
    /* ignore */
  }
}

async function checkHealth() {
  try {
    const res = await fetch("/api/health");
    if (res.ok) {
      const data = await res.json();
      serverOnline = true;
      proxyConfigured = Boolean(data.proxy?.configured);
      if (data.queue) updateParallelUI(data.queue);
      if (routeMode === "proxy" && !proxyConfigured) routeMode = "local";
      syncRouteUI();
      return;
    }
    throw new Error("Offline");
  } catch {
    serverOnline = false;
    updateStatusPillUI();
  }
}

/* ==========================================================================
   Collapsible Activity Console Dock
   ========================================================================== */

function setConsoleCollapsed(collapsed) {
  const dock = $("#activityDock");
  const btn = $("#consoleToggleBtn");
  dock?.classList.toggle("collapsed", collapsed);
  btn?.setAttribute("aria-expanded", String(!collapsed));
}

$("#dockHeaderToggle")?.addEventListener("click", (e) => {
  if (e.target.closest(".dock-right")) return;
  const collapsed = $("#activityDock")?.classList.contains("collapsed");
  setConsoleCollapsed(!collapsed);
});

$("#consoleToggleBtn")?.addEventListener("click", () => {
  const collapsed = $("#activityDock")?.classList.contains("collapsed");
  setConsoleCollapsed(!collapsed);
});

$$(".log-filter").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    logLevelFilter = btn.dataset.level;
    $$(".log-filter").forEach((b) => b.classList.toggle("active", b === btn));
    renderLogs();
  });
});

$("#copyLogsBtn")?.addEventListener("click", async (e) => {
  e.stopPropagation();
  const visible = filteredLogs();
  if (!visible.length) {
    showToast("No log lines to copy", "info");
    return;
  }
  const text = visible
    .map(
      (l) =>
        `${new Date(l.created_at).toLocaleTimeString()} [${String(l.level || "info").toUpperCase()}] ${l.message}${l.detail ? ` - ${l.detail}` : ""}`
    )
    .join("\n");
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Copied ${visible.length} log line(s)`, "success");
  } catch {
    showToast("Clipboard unavailable", "error");
  }
});

function filteredLogs() {
  if (logLevelFilter === "all") return allLogs;
  return allLogs.filter((l) => (l.level || "info").toLowerCase() === logLevelFilter);
}

function buildLogElement(log) {
  const line = document.createElement("div");
  line.className = `log-line ${esc(log.level)}`;
  const t = new Date(log.created_at).toLocaleTimeString();
  line.innerHTML = `<span class="time">${esc(t)}</span><span class="lvl">[${esc((log.level || "info").toUpperCase())}]</span><span>${esc(log.message)}</span>${
    log.detail ? `<span class="detail">${esc(log.detail)}</span>` : ""
  }`;
  return line;
}

function renderLogs() {
  const panel = $("#logPanel");
  const items = filteredLogs();
  $("#dockLogCount").textContent = allLogs.length;
  $("#topbarLogsCount").textContent = allLogs.length;

  if (!items.length) {
    panel.innerHTML = `<div class="log-placeholder">${
      allLogs.length
        ? `No ${esc(logLevelFilter)} log entries in this run.`
        : "Waiting for Google Maps scrape run…"
    }</div>`;
    return;
  }

  panel.innerHTML = "";
  for (const log of items) {
    panel.appendChild(buildLogElement(log));
  }
  panel.scrollTop = panel.scrollHeight;
}

function appendLog(log) {
  allLogs.push(log);
  const panel = $("#logPanel");
  const placeholder = panel.querySelector(".log-placeholder");
  if (placeholder) placeholder.remove();

  $("#dockLogCount").textContent = allLogs.length;
  $("#topbarLogsCount").textContent = allLogs.length;

  if (logLevelFilter !== "all" && (log.level || "info").toLowerCase() !== logLevelFilter) {
    return;
  }
  panel.appendChild(buildLogElement(log));
  panel.scrollTop = panel.scrollHeight;
}

/* ==========================================================================
   Results Filtering, Rendering & Accessible Sorting
   ========================================================================== */

function hasValue(val) {
  return Boolean(val && String(val).trim() && val !== "-" && val !== "—");
}

function passesFilters(p) {
  const text = ($("#tableFilter")?.value ?? "").trim().toLowerCase();
  if (text) {
    const hay = [p.name, p.category, p.phone, p.website, p.email, p.address, p.rating]
      .join(" ")
      .toLowerCase();
    if (!hay.includes(text)) return false;
  }

  const minRating = parseFloat($("#filterRating")?.value ?? "");
  if (!Number.isNaN(minRating) && minRating > 0) {
    const r = parseFloat(p.rating);
    if (Number.isNaN(r) || r < minRating) return false;
  }

  const phoneFilter = $("#filterPhone")?.value ?? "";
  if (phoneFilter === "yes" && !hasValue(p.phone)) return false;
  if (phoneFilter === "no" && hasValue(p.phone)) return false;

  const websiteFilter = $("#filterWebsite")?.value ?? "";
  if (websiteFilter === "yes" && !hasValue(p.website)) return false;
  if (websiteFilter === "no" && hasValue(p.website)) return false;

  const emailFilter = $("#filterEmail")?.value ?? "";
  if (emailFilter === "yes" && !hasValue(p.email)) return false;
  if (emailFilter === "no" && hasValue(p.email)) return false;

  return true;
}

function contactCell(value, type) {
  if (!hasValue(value)) return `<span class="missing-cell">-</span>`;
  if (type === "website") {
    const href = value.startsWith("http") ? value : `https://${value}`;
    let label = value;
    try {
      label = new URL(href).hostname.replace(/^www\./, "");
    } catch {
      /* keep raw */
    }
    return `<a href="${esc(href)}" target="_blank" rel="noopener" class="maps-link"><span>${esc(label)}</span>${EXT_ICON}</a>`;
  }
  if (type === "email") {
    return `<a href="mailto:${esc(value)}" class="maps-link">${esc(value)}</a>`;
  }
  return `<span class="mono tabular">${esc(value)}</span>`;
}

function ratingCell(rating, reviews) {
  if (!hasValue(rating)) return `<span class="missing-cell">-</span>`;
  const rev = hasValue(reviews)
    ? ` <span class="reviews-count">(${esc(reviews)})</span>`
    : "";
  return `<span class="rating-chip tabular"><span class="rating-star" aria-hidden="true">★</span><span>${esc(rating)}</span>${rev}</span>`;
}

function sortResultRows(rows, colIndex, type, direction) {
  const factor = direction === "ascending" ? 1 : -1;
  const getVal = (row) => {
    const cell = row.cells[colIndex];
    if (!cell) return "";
    return cell.dataset.value ?? cell.textContent.trim();
  };

  return rows.sort((a, b) => {
    const va = getVal(a);
    const vb = getVal(b);
    if (type === "number") {
      const na = parseFloat(va);
      const nb = parseFloat(vb);
      const aEmpty = va === "" || Number.isNaN(na);
      const bEmpty = vb === "" || Number.isNaN(nb);
      if (aEmpty && bEmpty) return 0;
      if (aEmpty) return 1;
      if (bEmpty) return -1;
      return factor * (na - nb);
    }
    return factor * collator.compare(va, vb);
  });
}

function reorderRowsDom(tbody, orderedRows) {
  const canMove = typeof tbody.moveBefore === "function";
  for (const row of orderedRows) {
    if (canMove) tbody.moveBefore(row, null);
    else tbody.appendChild(row);
  }
}

function sortResultsByButton(button, forcedDirection = null) {
  const table = $("#resultsTable");
  const tbody = $("#resultsBody");
  if (!table || !tbody) return;
  const dataRows = [...tbody.rows].filter((r) => !r.querySelector(".empty-cell"));
  if (!dataRows.length) return;

  const th = button.closest("th");
  const direction =
    forcedDirection ||
    (th.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending");

  for (const header of table.tHead.rows[0].cells) {
    header.removeAttribute("aria-sort");
  }
  th.setAttribute("aria-sort", direction);
  activeSort = { colIndex: th.cellIndex, direction };

  const sorted = sortResultRows(dataRows, th.cellIndex, th.dataset.type || "text", direction);
  reorderRowsDom(tbody, sorted);

  const status = $("#resultsSortStatus");
  if (status) {
    status.textContent = `Sorted by ${button.textContent.trim()}, ${direction}, ${sorted.length} rows`;
  }
}

const resultsTableEl = $("#resultsTable");
if (resultsTableEl) {
  resultsTableEl.addEventListener("command", (event) => {
    if (event.command === "--sort" && event.source) {
      sortResultsByButton(event.source);
    }
  });
  if (!("commandForElement" in HTMLButtonElement.prototype)) {
    for (const button of resultsTableEl.tHead.querySelectorAll('button[command="--sort"]')) {
      button.addEventListener("click", () => sortResultsByButton(button));
    }
  }
}

function renderResultsTable(places) {
  const tbody = $("#resultsBody");
  const table = $("#resultsTable");
  tbody.innerHTML = "";

  const rows = places.filter(passesFilters);
  const countEl = $("#filterCount");
  if (countEl) {
    countEl.textContent =
      rows.length === places.length
        ? `${places.length} places`
        : `${rows.length} / ${places.length} places`;
  }

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">${
      places.length ? "No businesses match the current filters." : "Waiting for Maps results…"
    }</td></tr>`;
    return;
  }

  for (const p of rows) {
    const tr = document.createElement("tr");
    const ratingVal = hasValue(p.rating) ? String(parseFloat(p.rating) || "") : "";
    tr.innerHTML = `
      <td class="mono tabular" data-value="${esc(p.position)}">${esc(p.position)}</td>
      <td class="col-sticky" data-value="${esc(p.name)}">
        <div class="name-main">${esc(p.name)}</div>
        ${p.category ? `<div class="sub-cell">${esc(p.category)}</div>` : ""}
      </td>
      <td data-value="${esc(ratingVal)}">${ratingCell(p.rating, p.review_count)}</td>
      <td>${contactCell(p.phone, "phone")}</td>
      <td>${contactCell(p.website, "website")}</td>
      <td>${contactCell(p.email, "email")}</td>
      <td class="addr-cell">${esc(p.address || "-")}</td>
      <td><a href="${esc(p.maps_url)}" target="_blank" rel="noopener" class="maps-link"><span>Open</span>${EXT_ICON}</a></td>
    `;
    tbody.appendChild(tr);
  }

  if (activeSort.colIndex != null && table?.tHead?.rows[0]?.cells[activeSort.colIndex]) {
    const btn = table.tHead.rows[0].cells[activeSort.colIndex].querySelector("button");
    if (btn) sortResultsByButton(btn, activeSort.direction);
  }
}

/* ==========================================================================
   Job Rendering & Live SSE
   ========================================================================== */

function updateStats(job) {
  $("#statCollected").textContent = job.collected_count ?? 0;
  $("#statScrolls").textContent = job.scroll_rounds ?? 0;
  $("#statRotations").textContent = job.rotation_attempts ?? 0;
  $("#statRejects").textContent = job.reject_count ?? 0;
}

function renderJob(job) {
  $("#workspaceSkeleton").classList.add("hidden");
  $("#welcomeView").classList.add("hidden");
  $("#jobView").classList.remove("hidden");

  $("#jobTitle").textContent = job.location ? `${job.query} (${job.location})` : job.query;
  $("#jobStatusBadge").innerHTML = statusBadge(job.status);

  const route = job.proxy_mode ? "Proxy" : "Local";
  const mode = job.unlimited ? "Unlimited" : `Max ${job.max_results}`;
  const report = job.detail_report ? "Detail" : "Fast";
  $("#jobMeta").textContent = `${report} | ${mode} | ${route} | ${formatTime(job.created_at)}`;

  const reportBanner = $("#reportModeBanner");
  if (reportBanner) {
    if (job.detail_report) {
      reportBanner.classList.add("hidden");
    } else {
      reportBanner.classList.remove("hidden");
      reportBanner.innerHTML =
        "<strong>Fast report active:</strong> website and email columns are skipped; phone appears only if listed in feed.";
    }
  }

  updateStats(job);
  placesCache = job.places ?? [];
  renderResultsTable(placesCache);

  allLogs = Array.isArray(job.logs) ? [...job.logs] : [];
  renderLogs();

  const running = job.status === "running" || job.status === "pending";
  $("#stopBtn").classList.toggle("hidden", !running);

  const exportBtn = $("#exportBtn");
  if (job.export_csv && !running) {
    exportBtn.href = `/api/jobs/${job.id}/export.csv`;
    exportBtn.download = job.export_csv;
    exportBtn.classList.remove("hidden");
  } else {
    exportBtn.classList.add("hidden");
  }

  const failureBanner = $("#failureBanner");
  const rejectBanner = $("#rejectBanner");
  failureBanner.classList.add("hidden");
  rejectBanner.classList.add("hidden");

  if (job.status === "pending") {
    rejectBanner.textContent = `Queued: waiting for an open slot (${queueState.running} of ${queueState.maxParallel} running)`;
    rejectBanner.classList.remove("hidden");
  } else if (job.failure_reason && job.status === "failed") {
    failureBanner.textContent = job.failure_reason;
    failureBanner.classList.remove("hidden");
  } else if (job.reject_count > 0) {
    rejectBanner.textContent = `${job.reject_count} reject(s) detected; proxy rotation continued scraping.`;
    rejectBanner.classList.remove("hidden");
  }
}

async function selectJob(id, showSkeleton = true) {
  activeJobId = id;
  activeSort = { colIndex: null, direction: "ascending" };
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }

  if (showSkeleton) {
    $("#welcomeView").classList.add("hidden");
    $("#jobView").classList.add("hidden");
    $("#workspaceSkeleton").classList.remove("hidden");
  }

  try {
    const res = await fetch(`/api/jobs/${id}`);
    if (!res.ok) throw new Error("Failed to load scrape run");
    const job = await res.json();
    renderJob(job);
    renderHistoryList();

    if (job.status === "running" || job.status === "pending") {
      setConsoleCollapsed(false);
      connectStream(id);
    }
  } catch (err) {
    $("#workspaceSkeleton").classList.add("hidden");
    $("#welcomeView").classList.remove("hidden");
    showToast(err.message || "Could not load scrape details", "error");
  }
}

function connectStream(id) {
  if (eventSource) eventSource.close();
  eventSource = new EventSource(`/api/jobs/${id}/stream`);

  eventSource.onmessage = (ev) => {
    const data = JSON.parse(ev.data);

    if (data.type === "log" && data.log) appendLog(data.log);

    if (data.type === "place" && data.place) {
      placesCache.push({
        id: data.place.id,
        position: data.place.position,
        name: data.place.name,
        category: data.place.category,
        rating: data.place.rating,
        review_count: data.place.review_count ?? "",
        phone: data.place.phone,
        website: data.place.website,
        email: data.place.email,
        address: data.place.address,
        maps_url: data.place.maps_url,
      });
      renderResultsTable(placesCache);
      $("#statCollected").textContent = placesCache.length;
    }

    if (data.type === "progress") {
      $("#statCollected").textContent = data.collected_count ?? placesCache.length;
      $("#statScrolls").textContent = data.scroll_rounds ?? 0;
    }

    if (data.type === "reject") {
      const rejectBanner = $("#rejectBanner");
      rejectBanner.textContent = `Reject (${(data.reasons || []).join(", ")}) - rotating proxy (${data.collected ?? 0} saved)`;
      rejectBanner.classList.remove("hidden");
      $("#statRejects").textContent = Number($("#statRejects").textContent) + 1;
    }

    if (data.type === "done") {
      eventSource.close();
      eventSource = null;
      refreshQueueStatus();
      selectJob(id, false);
      loadHistory();
      if (data.status === "completed") {
        showToast(`Scrape finished: ${data.collected_count ?? placesCache.length} places`, "success");
      } else if (data.status === "failed") {
        showToast("Scrape failed; inspect Activity logs", "error");
      }
    }
  };
}

/* ==========================================================================
   History Sidebar List & Client Filter
   ========================================================================== */

function renderHistoryList() {
  const list = $("#historyList");
  const filter = ($("#historySearch")?.value || "").trim().toLowerCase();
  $("#historyCountBadge").textContent = allJobs.length;

  const filtered = filter
    ? allJobs.filter((j) =>
        `${j.query} ${j.location || ""} ${j.status}`.toLowerCase().includes(filter)
      )
    : allJobs;

  if (!filtered.length) {
    list.innerHTML = `<div class="history-empty">${
      allJobs.length ? `No runs matching "${esc(filter)}".` : "No saved scrapes yet."
    }</div>`;
    return;
  }

  list.innerHTML = filtered
    .map(
      (j) => `<button type="button" class="history-item ${
        j.id === activeJobId ? "active" : ""
      }" data-id="${esc(j.id)}">
        <div class="history-item-top">
          <span class="history-query">${esc(j.query)}</span>
          ${statusBadge(j.status)}
        </div>
        <div class="history-meta mono tabular">
          <span>${j.collected_count ?? 0} places${j.location ? `, ${esc(j.location)}` : ""}</span>
          <span>${esc(formatTime(j.created_at))}</span>
        </div>
      </button>`
    )
    .join("");

  $$(".history-item").forEach((el) => {
    el.addEventListener("click", () => {
      if (window.innerWidth <= 1024) setRailOpen(false);
      selectJob(el.dataset.id);
    });
  });
}

$("#historySearch")?.addEventListener("input", renderHistoryList);

async function loadHistory() {
  try {
    const res = await fetch("/api/jobs");
    if (!res.ok) return;
    allJobs = await res.json();
    renderHistoryList();
  } catch {
    showToast("Could not load scrape history", "error");
  }
}

/* ==========================================================================
   Form Controls & Submission
   ========================================================================== */

$$("#reportModeToggle .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    reportMode = btn.dataset.mode;
    syncReportModeUI();
  });
});

$$("#routeToggle .route-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.mode === "proxy" && !proxyConfigured) {
      showToast("Set NODEMAVEN_API_KEY in .env to enable Proxy mode", "error");
      return;
    }
    routeMode = btn.dataset.mode;
    syncRouteUI();
  });
});

$("#unlimitedMode")?.addEventListener("change", syncUnlimitedUI);
syncUnlimitedUI();
syncRouteUI();
syncReportModeUI();

const maxResultsSlider = $("#maxResults");
const maxResultsLabel = $("#maxResultsLabel");
updateSliderFill(maxResultsSlider);
maxResultsSlider?.addEventListener("input", () => {
  maxResultsLabel.textContent = maxResultsSlider.value;
  updateSliderFill(maxResultsSlider);
  $$(".preset-btns button").forEach((b) => b.classList.remove("active"));
});

$$(".preset-btns button").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (!maxResultsSlider) return;
    maxResultsSlider.value = btn.dataset.max;
    maxResultsLabel.textContent = btn.dataset.max;
    updateSliderFill(maxResultsSlider);
    $$(".preset-btns button").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
  });
});

const maxRotationsSlider = $("#maxRotations");
const maxRotationsLabel = $("#maxRotationsLabel");
updateSliderFill(maxRotationsSlider);
maxRotationsSlider?.addEventListener("input", () => {
  maxRotationsLabel.textContent = maxRotationsSlider.value;
  updateSliderFill(maxRotationsSlider);
});

$("#tableFilter")?.addEventListener("input", () => renderResultsTable(placesCache));
["filterRating", "filterPhone", "filterWebsite", "filterEmail"].forEach((id) => {
  $(`#${id}`)?.addEventListener("change", () => renderResultsTable(placesCache));
});

$("#searchForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const query = $("#query").value.trim();
  const location = $("#location").value.trim();
  const unlimited = $("#unlimitedMode").checked;
  const maxResults = Number($("#maxResults").value);
  const maxRotations = Number($("#maxRotations").value);

  const btn = $("#submitBtn");
  if (btn) btn.disabled = true;
  try {
    const res = await fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query,
        location,
        unlimited,
        maxResults,
        maxRotations,
        proxyMode: routeMode === "proxy",
        detailReport: reportMode === "detail",
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.reason || data.error || "Could not start Maps scrape", "error");
      return;
    }
    if (data.queue) updateParallelUI(data.queue);
    if (window.innerWidth <= 1024) setRailOpen(false);
    await selectJob(data.id, false);
    loadHistory();
    refreshQueueStatus();
  } catch (err) {
    showToast(`Server error: ${err.message}`, "error");
  } finally {
    if (btn) btn.disabled = false;
  }
});

$("#stopBtn")?.addEventListener("click", async () => {
  if (!activeJobId) return;
  const btn = $("#stopBtn");
  btn.disabled = true;
  try {
    await fetch(`/api/jobs/${activeJobId}/cancel`, { method: "POST" });
    showToast("Stop signal sent", "info");
  } catch {
    showToast("Could not reach server", "error");
  } finally {
    btn.disabled = false;
  }
});

checkHealth();
loadHistory();
refreshQueueStatus();
setInterval(checkHealth, 30000);
setInterval(refreshQueueStatus, 3000);
