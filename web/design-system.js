export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function confidenceBand(value) {
  const score = Number(value);
  if (!Number.isFinite(score)) return "unknown";
  if (score >= 0.95) return "excellent";
  if (score >= 0.8) return "high";
  if (score >= 0.6) return "medium";
  return "low";
}

export function ConfidenceBadge(value, label = "") {
  const score = Number(value);
  const percent = Number.isFinite(score) ? `${Math.round(score * 100)}%` : "—";
  return `<span class="ds-confidence ds-confidence-${confidenceBand(score)}"><strong>${percent}</strong>${label ? `<span>${escapeHtml(label)}</span>` : ""}</span>`;
}

export function EvidenceBadge(message, tone = "positive") {
  const icon = tone === "negative" ? "!" : tone === "neutral" ? "i" : "✓";
  return `<span class="ds-evidence ds-evidence-${escapeHtml(tone)}"><b aria-hidden="true">${icon}</b>${escapeHtml(message)}</span>`;
}

export function PathDisplay(path, label = "") {
  const value = String(path ?? "");
  if (!value) return "";
  const tailLength = 38;
  const compact = value.length > 72
    ? `${value.slice(0, 24).replace(/[\\/]+$/, "")}…${value.slice(-tailLength).replace(/^[\\/]+/, "/")}`
    : value;
  return `<span class="ds-path"${label ? ` aria-label="${escapeHtml(label)}: ${escapeHtml(value)}"` : ""} title="${escapeHtml(value)}">${escapeHtml(compact)}</span>`;
}

export function ErrorNotice(message, { label = "Error details", severity = "error" } = {}) {
  const value = String(message ?? "").trim();
  if (!value) return "";
  return `<details class="ds-error-notice ds-error-${escapeHtml(severity)}">
    <summary><span aria-hidden="true">${severity === "warning" ? "!" : "×"}</span><span>${escapeHtml(label)}</span><span class="ds-error-toggle" aria-hidden="true">›</span></summary>
    <p>${escapeHtml(value)}</p>
  </details>`;
}

export function MediaPoster({ src = "", title = "Media", kind = "Media", loading = "lazy", className = "" } = {}) {
  const safeTitle = escapeHtml(title);
  return src
    ? `<img class="ds-poster ${escapeHtml(className)}" src="${escapeHtml(src)}" alt="${safeTitle} poster" loading="${escapeHtml(loading)}" referrerpolicy="no-referrer">`
    : `<div class="ds-poster ds-poster-placeholder ${escapeHtml(className)}" role="img" aria-label="${safeTitle} artwork unavailable"><span>${escapeHtml(kind.slice(0, 3).toUpperCase())}</span></div>`;
}

export function ArtworkPanel({ poster = "", backdrop = "", title = "Media", kind = "Media", children = "" } = {}) {
  return `<div class="ds-artwork-panel${backdrop ? " has-backdrop" : ""}"${backdrop ? ` style="--ds-backdrop:url('${escapeHtml(backdrop)}')"` : ""}>
    ${MediaPoster({ src: poster, title, kind })}
    <div class="ds-artwork-copy">${children}</div>
  </div>`;
}

export function BackdropBanner({ backdrop = "", eyebrow = "", title = "", subtitle = "", children = "" } = {}) {
  return `<section class="ds-backdrop-banner${backdrop ? " has-backdrop" : ""}"${backdrop ? ` style="--ds-backdrop:url('${escapeHtml(backdrop)}')"` : ""}>
    <div class="ds-backdrop-content">${eyebrow ? `<p class="eyebrow">${escapeHtml(eyebrow)}</p>` : ""}<h2>${escapeHtml(title)}</h2>${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ""}${children}</div>
  </section>`;
}

export function SeriesHeader({ poster = "", backdrop = "", title = "", season = "", disc = "", overview = "", confidence = null, evidence = [] } = {}) {
  return BackdropBanner({
    backdrop,
    eyebrow: "AUTODISC IDENTIFICATION",
    title,
    subtitle: [season, disc].filter(Boolean).join(" · "),
    children: `<div class="ds-series-header">${MediaPoster({ src: poster, title, kind: "TV" })}<div>${overview ? `<p class="ds-series-overview">${escapeHtml(overview)}</p>` : ""}<div class="ds-badge-row">${confidence === null ? "" : ConfidenceBadge(confidence)}${evidence.map((item) => EvidenceBadge(item)).join("")}</div></div></div>`
  });
}

export function StatusCard({ label, value, detail = "", status = "neutral", icon = "" } = {}) {
  return `<article class="ds-status-card ds-status-${escapeHtml(status)}">${icon ? `<span class="ds-status-icon" aria-hidden="true">${escapeHtml(icon)}</span>` : ""}<span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong>${detail ? `<small>${escapeHtml(detail)}</small>` : ""}</article>`;
}

export function MetricsCard({ label, value, detail = "", status = "neutral" } = {}) {
  return StatusCard({ label, value, detail, status });
}

export function ProgressCard({ title, status = "idle", progress = 0, detail = "", actions = "", steps = [] } = {}) {
  const bounded = Math.max(0, Math.min(100, Number(progress) || 0));
  return `<article class="ds-progress-card"><div class="ds-card-heading"><div><p class="eyebrow">ACTIVE JOB</p><h3>${escapeHtml(title)}</h3></div><span class="badge ${escapeHtml(status)}">${escapeHtml(status)}</span></div>${detail ? `<p class="muted">${escapeHtml(detail)}</p>` : ""}<div class="ds-progress" role="progressbar" aria-label="${escapeHtml(title)} progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${bounded}"><i style="width:${bounded}%"></i></div><div class="ds-progress-meta"><span>${bounded}%</span>${actions}</div>${steps.length ? `<div class="ds-steps">${steps.map((step) => `<span class="${step === status ? "active" : ""}">${escapeHtml(step)}</span>`).join("")}</div>` : ""}</article>`;
}

export function JobCard(job, { allowDelete = false } = {}) {
  const title = job.title || job.discLabel || "Unknown title";
  const isActive = ["inspecting", "ripping", "converting", "publishing"].includes(job.status);
  const artwork = job.artwork || {};
  const type = job.mediaType === "audio_cd" || job.mediaType === "music_album" ? "Music" :
    job.mediaType === "tv_series" ? "TV" : "Movie";
  return `<article class="ds-job-card">
    ${MediaPoster({ src: artwork.poster || artwork.cover || "", title, kind: type })}
    <div class="ds-job-copy"><div class="ds-card-heading"><div><span class="eyebrow">${escapeHtml(type)}</span><h3 class="ds-title" title="${escapeHtml(title)}">${escapeHtml(title)}</h3></div><span class="badge ${escapeHtml(job.status)}">${escapeHtml(job.status)}</span></div>
      <p class="muted">${job.outputPath ? PathDisplay(job.outputPath, "Output path") : escapeHtml(job.discLabel || "No additional description")}</p>
      ${isActive ? `<div class="ds-progress"><i style="width:${Math.max(0, Math.min(100, Number(job.progress) || 0))}%"></i></div>` : ""}
      <div class="ds-job-meta"><span>${escapeHtml(new Date(job.startedAt).toLocaleString())}</span><span>${escapeHtml(job.encoder || "AutoDisc")}</span></div>
      ${allowDelete && !isActive ? `<div class="ds-actions"><button class="button danger remove-job" data-job-id="${escapeHtml(job.id)}">Remove</button><button class="button secondary forget-disc" data-job-id="${escapeHtml(job.id)}">Forget Disc</button></div>` : ""}
    </div>
  </article>`;
}

export function ProviderCard(provider) {
  const enabled = provider.enabled ? "enabled" : "disabled";
  return `<article class="ds-provider-card"><div class="ds-provider-brand"><span>${escapeHtml((provider.name || "P").slice(0, 2).toUpperCase())}</span><div><p class="eyebrow">${escapeHtml(provider.mediaType || "Metadata")}</p><h3>${escapeHtml(provider.name)}</h3></div></div>
    <div class="ds-badge-row"><span class="ds-provider-status ds-provider-${enabled}">${enabled}</span><span class="ds-provider-status ds-provider-${escapeHtml(provider.health || provider.configured ? "healthy" : "not-configured")}">${escapeHtml(provider.healthLabel || (provider.configured ? "Configured" : "Setup needed"))}</span></div>
    <p class="muted">${escapeHtml((provider.reasons || []).join("; ") || provider.healthMessage || provider.lastFailure || "Provider telemetry is ready.")}</p>
    <div class="ds-provider-metrics"><span><b>${escapeHtml(provider.requests ?? provider.usageCount ?? 0)}</b>Requests</span><span><b>${escapeHtml(provider.matches ?? 0)}</b>Matches</span><span><b>${escapeHtml(provider.failures ?? 0)}</b>Failures</span><span><b>${escapeHtml(provider.averageLookupTimeMs === null ? "—" : `${provider.averageLookupTimeMs ?? "—"} ms`)}</b>Response</span></div>
  </article>`;
}

export function TimelineCard(items) {
  return `<div class="ds-timeline">${items.map((item, index) => `<article class="ds-timeline-step ${escapeHtml(item.status || "neutral")}"><span class="ds-timeline-index">${index + 1}</span><div><h4>${escapeHtml(item.title)}</h4><p>${escapeHtml(item.detail || "")}</p>${item.when ? `<small>${escapeHtml(item.when)}</small>` : ""}</div>${item.confidence !== undefined ? ConfidenceBadge(item.confidence) : ""}</article>`).join("")}</div>`;
}

export function ReviewCard({ title, subtitle = "", poster = "", confidence = null, evidence = [], status = "Needs review", action = "" } = {}) {
  return `<article class="ds-review-card">${MediaPoster({ src: poster, title, kind: "TV" })}<div><span class="badge">${escapeHtml(status)}</span><h3 class="ds-title" title="${escapeHtml(title)}">${escapeHtml(title)}</h3><p class="muted">${escapeHtml(subtitle)}</p><div class="ds-badge-row">${confidence === null ? "" : ConfidenceBadge(confidence)}${evidence.map((item) => EvidenceBadge(item)).join("")}</div>${action ? `<div class="ds-actions ds-card-actions">${action}</div>` : ""}</div></article>`;
}

export function MediaCard(options) {
  return ReviewCard(options);
}

export function ThumbnailStrip(items) {
  return `<div class="ds-thumbnail-strip">${items.map((item) =>
    `<button type="button" class="ds-thumbnail" aria-label="${escapeHtml(item.label || "Open preview")}" data-preview-url="${escapeHtml(item.previewUrl || item.url || "")}"><img src="${escapeHtml(item.thumbnail || item.url)}" alt="" loading="lazy">${item.label ? `<span>${escapeHtml(item.label)}</span>` : ""}</button>`).join("")}</div>`;
}

export function PreviewPlayer({ src = "", title = "Media preview" } = {}) {
  return `<div class="ds-preview-player">${src ? `<video controls playsinline preload="metadata" src="${escapeHtml(src)}" aria-label="${escapeHtml(title)}"></video>` : EmptyStateView("No preview is available for this item.")}</div>`;
}

export function DragDropZone({ label = "Drop items here", active = false, children = "" } = {}) {
  return `<div class="ds-drop-zone${active ? " active" : ""}"><span>${escapeHtml(label)}</span>${children}</div>`;
}

export function QuickActionButton(label, options = {}) {
  const attributes = Object.entries(options).filter(([key]) => key !== "variant")
    .map(([key, value]) => `${escapeHtml(key)}="${escapeHtml(value)}"`).join(" ");
  return `<button class="button ${escapeHtml(options.variant || "secondary")}"${attributes ? ` ${attributes}` : ""}>${escapeHtml(label)}</button>`;
}

export function SectionContainer({ eyebrow = "", title = "", action = "", className = "", children = "" } = {}) {
  return `<section class="ds-section ${escapeHtml(className)}"><div class="ds-section-heading"><div>${eyebrow ? `<p class="eyebrow">${escapeHtml(eyebrow)}</p>` : ""}<h2>${escapeHtml(title)}</h2></div>${action}</div>${children}</section>`;
}

export function EmptyStateView(message, action = "") {
  return `<div class="ds-empty"><span aria-hidden="true">◇</span><p>${escapeHtml(message)}</p>${action}</div>`;
}

export function LoadingStateView(message = "Loading AutoDisc intelligence…") {
  return `<div class="ds-loading" role="status"><span class="pulse"></span><p>${escapeHtml(message)}</p></div>`;
}
