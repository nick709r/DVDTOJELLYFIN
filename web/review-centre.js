import { ConfidenceBadge, EvidenceBadge, LoadingStateView } from "./design-system.js";

function confidencePercent(value) {
  return Number.isFinite(value) ? `${Math.round(value * 100)}%` : "Unknown";
}

function duration(value) {
  if (!Number.isFinite(value) || value < 0) return "Unknown";
  const seconds = Math.round(value);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function methodLabel(method) {
  return {
    "provider-disc-mapping": "Provider DVD order",
    "sequential-disc-assignment": "Disc sequence",
    "exact-fingerprint-history": "Exact disc history",
    "runtime-matching": "Runtime match",
    "user-correction": "Your previous correction"
  }[method] || "AutoDisc suggestion";
}

function escape(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeMediaUrl(value) {
  if (typeof value !== "string" || !value) return "";
  try {
    const url = new URL(value, location.origin);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function episodeKey(episode) {
  return `${episode.seasonNumber}:${episode.episodeNumber}`;
}

export function createReviewCentre3({ api, notify, showPage, formatDuration }) {
  const root = document.querySelector("#review-centre-v3");
  const legacy = document.querySelector("#review-centre-legacy");
  const state = {
    workspace: null,
    taskId: null,
    selectedTrackId: null,
    activePreviewId: null,
    assignments: new Map(),
    originalAssignments: new Map(),
    mode: "assignment",
    candidates: [],
    searchQuery: "",
    searchBusy: false,
    searchRequest: 0,
    searchError: "",
    dirty: false,
    saving: false,
    episodeQuery: ""
  };

  const identificationReady = () => Boolean(state.workspace?.identification?.accepted);

  function updateDirtyState() {
    state.dirty = [...state.assignments].some(([trackId, episodes]) => {
      const original = state.originalAssignments.get(trackId) || [];
      return JSON.stringify(episodes.map(episodeKey)) !== JSON.stringify(original.map(episodeKey));
    });
  }

  function selectedEpisodesForTrack(track) {
    if (state.assignments.has(track.trackId)) return state.assignments.get(track.trackId);
    if (track.confirmed) return track.selectedEpisodes || [];
    return track.candidates?.[0]?.episodes || [];
  }

  function setAssignment(trackId, episodes, source = "user") {
    state.assignments.set(trackId, episodes.map((episode) => ({ ...episode, _source: source })));
    updateDirtyState();
    render();
  }

  function moveEpisode(trackId, episode) {
    const key = episodeKey(episode);
    for (const [otherTrackId, episodes] of state.assignments) {
      if (otherTrackId !== trackId && episodes.some((item) => episodeKey(item) === key)) {
        state.assignments.set(otherTrackId, episodes.filter((item) => episodeKey(item) !== key));
      }
    }
    setAssignment(trackId, [episode]);
  }

  function initializeDrafts(workspace) {
    state.assignments.clear();
    state.originalAssignments.clear();
    for (const track of workspace.tracks) {
      const episodes = track.confirmed
        ? track.selectedEpisodes
        : track.candidates?.[0]?.episodes || [];
      const normalized = episodes.map((episode) => ({ ...episode, _source: track.confirmed ? "confirmed" : "suggested" }));
      state.assignments.set(track.trackId, normalized);
      state.originalAssignments.set(track.trackId, normalized.map((episode) => ({ ...episode })));
    }
    state.selectedTrackId = workspace.tracks.find((track) =>
      !selectedEpisodesForTrack(track).length)?.trackId ?? workspace.tracks[0]?.trackId ?? null;
    state.dirty = false;
  }

  async function load(taskId) {
    state.taskId = taskId;
    state.workspace = null;
    state.saving = true;
    root.classList.remove("hidden");
    legacy.classList.add("hidden");
    root.innerHTML = LoadingStateView("Opening AutoDisc’s recommendations…");
    try {
      const workspace = await api(`/api/v1/tv/matching/${encodeURIComponent(taskId)}/workspace`);
      if (state.taskId !== taskId) return;
      state.workspace = workspace;
      state.saving = false;
      state.mode = workspace.identification.confidenceBand === "low" &&
        !workspace.identification.accepted ? "search" : "assignment";
      state.candidates = workspace.candidates || [];
      initializeDrafts(workspace);
      if (state.mode === "search" && !state.candidates.length) {
        state.searchQuery = workspace.task.sourceLabel || workspace.identification.seriesName || "";
        void search(state.searchQuery);
      } else {
        render();
      }
    } catch (error) {
      state.saving = false;
      root.innerHTML = `<div class="review3-error"><h2>Could not open this review</h2><p>${escape(error.message)}</p><button class="button secondary" data-review3-action="close">Back to Review Centre</button></div>`;
    }
  }

  function open(taskId) {
    showPage("tv-reviews");
    const hash = `#/review/tv/${encodeURIComponent(taskId)}`;
    if (location.hash !== hash) {
      location.hash = hash;
    } else {
      void load(taskId);
    }
  }

  function close() {
    if (state.dirty && !confirm("Discard unsaved episode assignment changes?")) return;
    history.pushState(null, "", "#tv-reviews");
    root.classList.add("hidden");
    legacy.classList.remove("hidden");
    state.taskId = null;
    state.workspace = null;
  }

  async function search(query) {
    const normalized = String(query || "").trim();
    if (!normalized) return;
    state.searchQuery = normalized;
    state.searchBusy = true;
    state.searchError = "";
    const request = ++state.searchRequest;
    render();
    try {
      const result = await api("/api/v1/review/search", {
        method: "POST",
        body: JSON.stringify({ mediaType: "tv", query: normalized })
      });
      if (request !== state.searchRequest || state.searchQuery !== normalized) return;
      state.candidates = result.candidates || [];
    } catch (error) {
      if (request !== state.searchRequest) return;
      state.searchError = error.message;
    } finally {
      if (request === state.searchRequest) {
        state.searchBusy = false;
        render();
      }
    }
  }

  function identificationPayload(candidate = null) {
    const identification = state.workspace.identification;
    return {
      seriesName: candidate?.title || identification.seriesName,
      provider: candidate?.provider || identification.provider,
      providerId: candidate?.providerId || candidate?.id || identification.providerId,
      seasonNumber: identification.seasonNumber ?? 1,
      discNumber: identification.discNumber ?? null,
      discName: identification.discName ?? null,
      ...(candidate?.year ?? identification.year ? { year: candidate?.year ?? identification.year } : {}),
      ...(candidate?.posterUrl ?? candidate?.poster ? { posterUrl: candidate?.posterUrl ?? candidate?.poster } : {}),
      ...(candidate?.overview ?? identification.overview ? { overview: candidate?.overview ?? identification.overview } : {})
    };
  }

  async function acceptIdentification(candidate = null) {
    state.saving = true;
    render();
    try {
      await api(`/api/v1/review/items/tv-matching-task:${encodeURIComponent(state.taskId)}/complete`, {
        method: "POST",
        body: JSON.stringify({ identification: identificationPayload(candidate), publish: "never" })
      });
      notify(candidate ? `Using ${candidate.title}.` : "Series identification accepted.");
      await load(state.taskId);
    } catch (error) {
      notify(error.message, true);
      state.saving = false;
      render();
    }
  }

  function canonicalAssignments() {
    return state.workspace.tracks.map((track) => {
      const episodes = state.assignments.get(track.trackId) || [];
      return {
        trackId: track.trackId,
        episodeNumbers: episodes.map((episode) => episode.episodeNumber),
        episodeTitles: episodes.map((episode) => episode.title || "")
      };
    });
  }

  function duplicateAssignments() {
    const counts = new Map();
    for (const assignment of canonicalAssignments()) {
      for (const number of assignment.episodeNumbers) counts.set(number, (counts.get(number) || 0) + 1);
    }
    return [...counts].filter(([, count]) => count > 1).map(([number]) => number);
  }

  async function save(publish) {
    if (!identificationReady()) {
      notify("Accept or choose the series identification before saving.", true);
      return;
    }
    const duplicates = duplicateAssignments();
    if (duplicates.length) {
      notify(`Episode ${duplicates.join(", ")} is assigned more than once. Correct the duplicate before saving.`, true);
      return;
    }
    if (publish && !confirm("Confirm these track-to-episode assignments and start publication?")) return;
    state.saving = true;
    render();
    try {
      const result = await api(`/api/v1/review/items/tv-matching-task:${encodeURIComponent(state.taskId)}/complete`, {
        method: "POST",
        body: JSON.stringify({ assignments: canonicalAssignments(), publish: publish ? "required" : "never" })
      });
      notify(result.continuation === "started"
        ? "Assignments saved. Processing has started."
        : result.continuation === "queued"
          ? "Assignments saved. Publication is queued behind the active disc."
          : result.continuation === "blocked"
            ? "Assignments saved. Resolve the displayed conflict before publication."
            : "Review progress saved. Unmatched tracks remain safely staged.");
      await load(state.taskId);
    } catch (error) {
      notify(error.message, true);
      state.saving = false;
      render();
    }
  }

  function applyBulkSuggestions() {
    const preview = state.workspace.tracks.map((track) => {
      const episodes = track.candidates?.[0]?.episodes || [];
      return `${track.title} → ${episodes.map((episode) =>
        `S${String(episode.seasonNumber).padStart(2, "0")}E${String(episode.episodeNumber).padStart(2, "0")}`).join(" + ") || "Unmatched"}`;
    }).join("\n");
    if (!confirm(`Apply these AutoDisc suggestions?\n\n${preview}`)) return;
    for (const track of state.workspace.tracks) {
      state.assignments.set(track.trackId, (track.candidates?.[0]?.episodes || []).map((episode) => ({
        ...episode, _source: "suggested"
      })));
    }
    updateDirtyState();
    render();
  }

  function renderHero() {
    const workspace = state.workspace;
    const item = workspace.identification;
    const confidence = confidencePercent(item.confidence);
    const band = item.confidenceBand || "low";
    const artwork = item.artwork || {};
    const posterUrl = safeMediaUrl(artwork.poster);
    const backdropUrl = safeMediaUrl(artwork.backdrop);
    const alternativeButton = '<button class="button secondary" data-review3-action="choose-series">Choose different series</button>';
    const accepted = identificationReady();
    const action = band === "low" || !item.seriesName
      ? '<button class="button primary" data-review3-action="manual-search">Search series</button>'
      : accepted
        ? '<span class="review3-accepted"><span aria-hidden="true">✓</span> Identification accepted</span>'
        : `<button class="button primary" data-review3-action="accept-identification">Looks correct</button>`;
    return `<section class="review3-hero ${backdropUrl ? "has-backdrop" : ""}" data-review3-backdrop="${escape(backdropUrl)}">
      <div class="review3-hero-wash"></div>
      <div class="review3-hero-content">
        ${posterUrl
          ? `<img class="review3-poster" src="${escape(posterUrl)}" alt="${escape(item.seriesName || "TV series")} poster" referrerpolicy="no-referrer">`
          : '<div class="review3-poster review3-poster-fallback">TV</div>'}
        <div class="review3-series">
          <p class="review3-eyebrow">${band === "high" ? "AUTODISC IS CONFIDENT" : band === "medium" ? "AUTODISC SUGGESTS" : "MANUAL IDENTIFICATION NEEDED"}</p>
          <h1 title="${escape(item.seriesName || workspace.task.sourceLabel || "Unidentified TV disc")}">${escape(item.seriesName || workspace.task.sourceLabel || "Unidentified TV disc")}</h1>
          <p class="review3-season">${item.year ? `${escape(item.year)} · ` : ""}${item.seasonNumber === null ? "Season unknown" : `Season ${item.seasonNumber}`}${item.discNumber === null ? "" : ` · Disc ${item.discNumber}`}</p>
          ${item.overview ? `<p class="review3-overview">${escape(item.overview)}</p>` : ""}
          <div class="review3-evidence-chips">
            ${(workspace.evidence.summary || []).map((message) =>
              EvidenceBadge(message.replace(/\.$/, ""))).join("")}
          </div>
          <div class="review3-hero-actions">${action}${alternativeButton}
            <button class="text-button light" data-review3-action="show-evidence">Why AutoDisc chose this</button>
          </div>
        </div>
        <div class="review3-confidence confidence-${band}">
          ${ConfidenceBadge(item.confidence, `${band} confidence`)}
          <small>Evidence ranking, not a probability</small>
        </div>
      </div>
    </section>`;
  }

  function renderEvidence() {
    if (state.mode !== "evidence") return "";
    return `<section class="review3-evidence-panel">
      <div class="review3-section-heading"><div><p class="review3-eyebrow">EXPLAINABLE MATCHING</p><h2>Why AutoDisc chose this</h2></div>
        <button class="text-button" data-review3-action="hide-evidence">Close</button></div>
      <div class="review3-evidence-list">${(state.workspace.evidence.details || []).map((item) =>
        `<article><span>${escape(item.category)}</span><p><b>✓</b> ${escape(item.message)}</p></article>`).join("") ||
        "<p>No detailed identification evidence was captured for this disc.</p>"}</div>
    </section>`;
  }

  function renderCandidateChooser() {
    if (!["search", "alternatives"].includes(state.mode)) return "";
    const showAlternatives = state.workspace.thresholds.showLowConfidenceAlternatives ||
      state.workspace.identification.confidenceBand !== "low";
    return `<section class="review3-candidate-chooser">
      <div class="review3-section-heading"><div>
        <p class="review3-eyebrow">IDENTIFICATION</p>
        <h2>${state.mode === "alternatives" ? "Choose the right series" : "Find the series"}</h2>
        <p>AutoDisc’s current matches are suggestions. Search or choose an alternative without losing your staged tracks.</p>
      </div>${state.workspace.identification.seriesName
        ? '<button class="button secondary" data-review3-action="return-assignment">Back to matching</button>' : ""}</div>
      <form class="review3-search" data-review3-form="search">
        <input name="query" type="search" autocomplete="off" maxlength="200" placeholder="Series title, tvdb:12345, tmdb:12345, or IMDb ID"
          value="${escape(state.searchQuery)}" aria-label="Search for a TV series">
        <button class="button primary" type="submit"${state.searchBusy ? " disabled" : ""}>${state.searchBusy ? "Searching…" : "Search"}</button>
      </form>
      ${state.searchError ? `<p class="review3-inline-error">${escape(state.searchError)}</p>` : ""}
      <div class="review3-candidate-grid">${state.candidates.length && showAlternatives
        ? state.candidates.map((candidate) => `<button class="review3-candidate" type="button" data-review3-action="choose-candidate" data-candidate-id="${escape(candidate.id)}">
          ${safeMediaUrl(candidate.posterUrl || candidate.poster)
            ? `<img src="${escape(safeMediaUrl(candidate.posterUrl || candidate.poster))}" alt="" referrerpolicy="no-referrer" loading="lazy">`
            : '<span class="review3-candidate-placeholder">TV</span>'}
          <span><b>${escape(candidate.title)}</b><small>${candidate.year || "Year unknown"} · ${escape(candidate.providerName || candidate.provider || "Metadata")}</small>
            <em>${escape(candidate.overview || "Choose this series as the working identification.")}</em></span>
          ${ConfidenceBadge(candidate.confidence)}
        </button>`).join("")
        : state.searchBusy
          ? '<div class="review3-empty">Searching configured metadata providers…</div>'
          : '<div class="review3-empty">Search for a series to see candidates.</div>'}</div>
    </section>`;
  }

  function renderTrack(track) {
    const episodes = selectedEpisodesForTrack(track);
    const candidate = track.candidates?.[0];
    const selected = state.selectedTrackId === track.trackId;
    const activePreview = state.activePreviewId === track.trackId;
    const thumbnailUrl = safeMediaUrl(track.thumbnailUrl);
    const previewUrl = safeMediaUrl(track.previewUrl);
    return `<article class="review3-track ${selected ? "selected" : ""}" data-track-id="${escape(track.trackId)}"
      draggable="true" tabindex="0" aria-label="Track ${escape(track.trackId)}">
      <div class="review3-track-main">
        ${thumbnailUrl
          ? `<img class="review3-track-frame" src="${escape(thumbnailUrl)}" alt="Frame from ${escape(track.title)}" loading="lazy"
          onerror="this.classList.add('failed')">`
          : '<div class="review3-track-frame"></div>'}
        <div class="review3-track-info">
          <div><span>TRACK ${escape(track.trackId)}</span><b title="${escape(track.title)}">${escape(track.title)}</b></div>
          <p>${duration(track.durationSeconds)} · ${escape(track.resolution || "Resolution unavailable")}</p>
          <button class="text-button" data-review3-action="preview" data-track-id="${escape(track.trackId)}">${activePreview ? "Close preview" : "Preview track"}</button>
        </div>
        <span class="review3-track-confidence ${episodes.length ? "matched" : ""}">
          ${episodes.length ? ConfidenceBadge(candidate?.confidence) : "Unmatched"}
        </span>
      </div>
      ${activePreview ? `<div class="review3-inline-preview">
        ${previewUrl ? `<video controls autoplay playsinline preload="metadata" src="${escape(previewUrl)}"></video>` : ""}
        <p>45-second preview · Original: ${duration(track.durationSeconds)} · The original staged file is unchanged.</p>
      </div>` : ""}
      <div class="review3-assignment-target ${episodes.length ? "matched" : ""}" data-drop-track="${escape(track.trackId)}">
        ${episodes.length
          ? episodes.map((episode) => `<span><b>E${String(episode.episodeNumber).padStart(2, "0")}</b> ${escape(episode.title || `Episode ${episode.episodeNumber}`)}</span>`).join("")
          : "<span>Drop an episode here or select this track and click Assign</span>"}
        <small>${episodes.length ? methodLabel(candidate?.assignmentMethod) : "Awaiting assignment"}</small>
      </div>
      ${episodes.length ? `<div class="review3-track-actions">
        <button class="text-button" data-review3-action="clear-track" data-track-id="${escape(track.trackId)}">Clear</button>
        <button class="text-button" data-review3-action="choose-episode" data-track-id="${escape(track.trackId)}">Choose episode</button>
      </div>` : ""}
    </article>`;
  }

  function renderEpisode(episode) {
    const assigned = episode.assignedTrackIds?.length
      ? episode.assignedTrackIds[0]
      : [...state.assignments].find(([, episodes]) => episodes.some((item) =>
        episodeKey(item) === episodeKey(episode)))?.[0];
    return `<article class="review3-episode ${assigned ? "assigned" : ""}" draggable="true"
        data-episode-number="${episode.episodeNumber}" data-season-number="${episode.seasonNumber}">
      <div class="review3-episode-number"><span>S${String(episode.seasonNumber).padStart(2, "0")}</span><b>E${String(episode.episodeNumber).padStart(2, "0")}</b></div>
      <div class="review3-episode-copy"><h3 title="${escape(episode.title || `Episode ${episode.episodeNumber}`)}">${escape(episode.title || `Episode ${episode.episodeNumber}`)}</h3>
        <p>${episode.runtimeSeconds ? duration(episode.runtimeSeconds) : "Episode metadata"}</p>
        ${assigned ? `<span class="review3-assigned-label">✓ Assigned to Track ${escape(assigned)}</span>` : ""}
      </div>
      <button class="button secondary review3-assign-button" type="button" data-review3-action="assign-episode"
        data-episode-number="${episode.episodeNumber}" data-season-number="${episode.seasonNumber}">
        ${assigned === state.selectedTrackId ? "Selected" : assigned ? "Move" : "Assign"}
      </button>
    </article>`;
  }

  function renderBoard() {
    const workspace = state.workspace;
    if (state.mode !== "assignment" || !workspace.identification.seriesName) return "";
    const allEpisodes = workspace.episodes || [];
    const query = state.episodeQuery.toLocaleLowerCase();
    const episodes = allEpisodes.filter((episode) => !query ||
      `${episode.episodeNumber} ${episode.title}`.toLocaleLowerCase().includes(query));
    const matched = workspace.tracks.filter((track) => selectedEpisodesForTrack(track).length).length;
    const selectedTrack = workspace.tracks.find((track) => track.trackId === state.selectedTrackId);
    const duplicates = duplicateAssignments();
    return `<section class="review3-board">
      <div class="review3-section-heading review3-board-heading">
        <div><p class="review3-eyebrow">PRIMARY WORKFLOW</p><h2>Assign episodes</h2>
          <p>AutoDisc suggestions are prefilled. Correct anything that looks wrong, then save once.</p></div>
        <div class="review3-board-actions">
          <button class="button secondary" data-review3-action="bulk-assign"${workspace.capabilities.canBulkAssign ? "" : " disabled"}>Auto-assign suggestions</button>
          <button class="button secondary" data-review3-action="clear-all">Clear unmatched</button>
        </div>
      </div>
      ${workspace.episodeGuideError ? `<p class="review3-guide-warning">Episode guide unavailable: ${escape(workspace.episodeGuideError)}. Existing suggestions and episode numbers remain available.</p>` : ""}
      ${duplicates.length ? `<p class="review3-inline-error">Episode ${duplicates.join(", ")} is assigned more than once.</p>` : ""}
      <div class="review3-assignment-layout">
        <div class="review3-track-pane">
          <div class="review3-pane-heading"><div><b>Disc tracks</b><span>Select a track to assign</span></div><span>${workspace.tracks.length} tracks</span></div>
          <div class="review3-track-list">${workspace.tracks.map(renderTrack).join("")}</div>
        </div>
        <div class="review3-episode-pane">
          <div class="review3-pane-heading"><div><b>Season ${workspace.identification.seasonNumber} episodes</b>
            <span>${selectedTrack ? `Assigning to Track ${escape(selectedTrack.trackId)}` : "Select a disc track"}</span></div><span>${matched} / ${workspace.tracks.length}</span></div>
          <label class="review3-episode-search"><span class="visually-hidden">Search episodes</span>
            <input type="search" placeholder="Search episode title or number" value="${escape(state.episodeQuery)}"></label>
          <div class="review3-episode-list">${episodes.length
            ? episodes.map(renderEpisode).join("")
            : '<div class="review3-empty">No matching episode metadata. You can still use the manual episode controls in Advanced Review.</div>'}</div>
        </div>
      </div>
    </section>`;
  }

  function renderConflicts() {
    if (!state.workspace.conflicts?.length) return "";
    return `<section class="review3-conflicts">
      <h2>Episode conflicts need a decision</h2>
      <p>${state.workspace.conflicts.length} existing episode collision${state.workspace.conflicts.length === 1 ? "" : "s"} must be resolved before publication.</p>
      <button class="button secondary" data-review3-action="legacy-conflicts">Open conflict review</button>
    </section>`;
  }

  function renderFooter() {
    if (state.mode !== "assignment" || !state.workspace.identification.seriesName) return "";
    const matched = state.workspace.tracks.filter((track) => selectedEpisodesForTrack(track).length).length;
    const conflicts = state.workspace.conflicts?.length || 0;
    const canPublish = matched === state.workspace.tracks.length && !conflicts && identificationReady();
    return `<footer class="review3-footer">
      <div><strong>${matched} of ${state.workspace.tracks.length} tracks matched</strong>
        <span>${conflicts ? `${conflicts} conflict${conflicts === 1 ? "" : "s"} remaining` : state.dirty ? "Unsaved changes" : "All review checks retained"}</span></div>
      <div><button class="button secondary" data-review3-action="legacy">Advanced review</button>
        <button class="button secondary" data-review3-action="save"${state.saving ? " disabled" : ""}>${state.saving ? "Saving…" : "Save progress"}</button>
        <button class="button primary" data-review3-action="publish"${canPublish && !state.saving ? "" : " disabled"}>Review &amp; publish</button></div>
    </footer>`;
  }

  function render() {
    if (!state.workspace) return;
    const isSuggestion = state.workspace.identification.confidenceBand === "medium" &&
      !state.workspace.identification.accepted && state.mode === "assignment";
    if (isSuggestion) {
      state.mode = "alternatives";
    }
    // lgtm[js/xss-through-dom] - all provider/workspace interpolations use escape() or safeMediaUrl() above.
    root.innerHTML = `<div class="review3-shell">
      <header class="review3-workspace-header">
        <button class="text-button" data-review3-action="close">← Review Centre</button>
        <span>TV Disc Workspace</span>
        <button class="text-button" data-review3-action="legacy">Open legacy review</button>
      </header>
      ${renderHero()}
      ${state.mode === "alternatives" ? `<div class="review3-suggestion-banner">
        <div><b>Use AutoDisc’s best candidate?</b><span>Season ${state.workspace.identification.seasonNumber} and disc context will stay in place.</span></div>
        <button class="button primary" data-review3-action="accept-identification">Accept suggestion</button>
        <button class="button secondary" data-review3-action="manual-search">Search manually</button>
      </div>` : ""}
      ${renderEvidence()}
      ${renderCandidateChooser()}
      ${renderConflicts()}
      ${renderBoard()}
      ${renderFooter()}
    </div>`;
    const hero = root.querySelector(".review3-hero");
    const backdrop = hero?.dataset.review3Backdrop;
    if (hero && backdrop) {
      hero.style.setProperty("--review3-backdrop", `url("${backdrop.replaceAll('"', "%22").replaceAll("\\", "%5C")}")`);
    }
  }

  async function chooseCandidate(candidateId) {
    const candidate = state.candidates.find((item) => item.id === candidateId);
    if (!candidate) return;
    await acceptIdentification(candidate);
  }

  root.addEventListener("submit", (event) => {
    const form = event.target.closest('[data-review3-form="search"]');
    if (!form) return;
    event.preventDefault();
    void search(new FormData(form).get("query"));
  });

  root.addEventListener("input", (event) => {
    if (!event.target.closest(".review3-episode-search")) return;
    state.episodeQuery = event.target.value;
    render();
    const input = root.querySelector(".review3-episode-search input");
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });

  root.addEventListener("dragstart", (event) => {
    const episode = event.target.closest("[data-episode-number]");
    const track = event.target.closest("[data-track-id]");
    if (episode) {
      event.dataTransfer.setData("text/review3-episode", JSON.stringify({
        episodeNumber: Number(episode.dataset.episodeNumber),
        seasonNumber: Number(episode.dataset.seasonNumber)
      }));
    } else if (track) {
      event.dataTransfer.setData("text/review3-track", track.dataset.trackId);
    }
  });

  root.addEventListener("dragover", (event) => {
    if (event.target.closest("[data-drop-track]")) event.preventDefault();
  });

  root.addEventListener("drop", (event) => {
    const target = event.target.closest("[data-drop-track]");
    if (!target) return;
    event.preventDefault();
    const raw = event.dataTransfer.getData("text/review3-episode");
    if (!raw) return;
    const payload = JSON.parse(raw);
    const episode = state.workspace.episodes.find((item) =>
      item.episodeNumber === payload.episodeNumber && item.seasonNumber === payload.seasonNumber);
    if (!episode) return;
    moveEpisode(target.dataset.dropTrack, episode);
  });

  root.addEventListener("click", (event) => {
    const track = event.target.closest("[data-track-id].review3-track");
    if (track && !event.target.closest("button,video,input")) state.selectedTrackId = track.dataset.trackId;
    const button = event.target.closest("[data-review3-action]");
    if (!button) {
      if (track) render();
      return;
    }
    const action = button.dataset.review3Action;
    if (action === "close") close();
    if (action === "legacy" || action === "legacy-conflicts") {
      root.classList.add("hidden");
      legacy.classList.remove("hidden");
      history.pushState(null, "", "#tv-reviews");
      const task = legacy.querySelector(`[data-job-id="${CSS.escape(state.taskId)}"]`);
      task?.scrollIntoView({ behavior: "smooth", block: "start" });
      if (action === "legacy-conflicts" && task) task.querySelector(".tv-task-open")?.click();
    }
    if (action === "accept-identification") void acceptIdentification();
    if (action === "choose-series" || action === "manual-search") {
      state.mode = action === "manual-search" ? "search" : "alternatives";
      state.searchQuery = state.workspace.identification.seriesName || state.workspace.task.sourceLabel || "";
      if (!state.candidates.length) void search(state.searchQuery);
      else render();
    }
    if (action === "return-assignment") {
      state.mode = "assignment";
      render();
    }
    if (action === "choose-candidate") void chooseCandidate(button.dataset.candidateId);
    if (action === "show-evidence") {
      state.mode = "evidence";
      render();
    }
    if (action === "hide-evidence") {
      state.mode = "assignment";
      render();
    }
    if (action === "preview") {
      state.activePreviewId = state.activePreviewId === button.dataset.trackId ? null : button.dataset.trackId;
      render();
    }
    if (action === "clear-track") setAssignment(button.dataset.trackId, []);
    if (action === "choose-episode") {
      state.selectedTrackId = button.dataset.trackId;
      state.mode = "assignment";
      render();
      root.querySelector(".review3-episode-search input")?.focus();
    }
    if (action === "assign-episode") {
      const episode = state.workspace.episodes.find((item) =>
        item.episodeNumber === Number(button.dataset.episodeNumber) &&
        item.seasonNumber === Number(button.dataset.seasonNumber));
      if (!state.selectedTrackId) {
        notify("Select a disc track first.", true);
        return;
      }
      if (episode) moveEpisode(state.selectedTrackId, episode);
    }
    if (action === "bulk-assign") applyBulkSuggestions();
    if (action === "clear-all") {
      for (const track of state.workspace.tracks) {
        if (!track.confirmed) state.assignments.set(track.trackId, []);
      }
      updateDirtyState();
      render();
    }
    if (action === "save") void save(false);
    if (action === "publish") void save(true);
  });

  window.addEventListener("beforeunload", (event) => {
    if (!state.dirty) return;
    event.preventDefault();
  });

  function handleRoute() {
    const match = location.hash.match(/^#\/review\/tv\/(.+)$/);
    if (match) {
      const taskId = decodeURIComponent(match[1]);
      showPage("tv-reviews");
      if (state.taskId !== taskId || !state.workspace) void load(taskId);
    } else if (state.taskId) {
      root.classList.add("hidden");
      legacy.classList.remove("hidden");
    }
  }

  window.addEventListener("hashchange", handleRoute);
  document.addEventListener("keydown", (event) => {
    if (!state.workspace || !root.contains(document.activeElement) && document.activeElement !== document.body) return;
    if (event.target.matches("input, textarea, select, video")) return;
    const tracks = state.workspace.tracks;
    const index = tracks.findIndex((track) => track.trackId === state.selectedTrackId);
    if (event.key === "j" || event.key === "J") state.selectedTrackId = tracks[Math.min(tracks.length - 1, index + 1)]?.trackId;
    if (event.key === "k" || event.key === "K") state.selectedTrackId = tracks[Math.max(0, index - 1)]?.trackId;
    if (event.key === "/") {
      event.preventDefault();
      root.querySelector(".review3-episode-search input")?.focus();
    }
    if (event.key === "j" || event.key === "J" || event.key === "k" || event.key === "K") render();
  });

  return { open, handleRoute, close };
}
