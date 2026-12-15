import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  ConfidenceBadge,
  ErrorNotice,
  JobCard,
  PathDisplay,
  ProviderCard,
  TimelineCard,
  confidenceBand
} from "../web/design-system.js";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("AutoDisc design system uses one confidence scale everywhere", () => {
  assert.equal(confidenceBand(0.95), "excellent");
  assert.equal(confidenceBand(0.94), "high");
  assert.equal(confidenceBand(0.8), "high");
  assert.equal(confidenceBand(0.79), "medium");
  assert.equal(confidenceBand(0.6), "medium");
  assert.equal(confidenceBand(0.59), "low");
  assert.match(ConfidenceBadge(0.96, "AutoDisc match"), /ds-confidence-excellent/);
  assert.match(ConfidenceBadge(0.59), /ds-confidence-low/);
});

test("shared visual components render artwork, providers, jobs and timelines", () => {
  const job = JobCard({
    id: "job-1",
    title: "Dune",
    mediaType: "movie",
    status: "completed",
    discLabel: "DUNE",
    startedAt: "2026-12-15T10:00:00.000Z",
    artwork: { poster: "https://example.test/poster.jpg" }
  });
  assert.match(job, /ds-job-card/);
  assert.match(job, /loading="lazy"/);
  assert.match(job, /Dune/);

  const provider = ProviderCard({
    name: "TMDB Movies",
    mediaType: "Movies",
    enabled: true,
    configured: true,
    requests: 12,
    matches: 10,
    failures: 1,
    averageLookupTimeMs: 82
  });
  assert.match(provider, /ds-provider-card/);
  assert.match(provider, /Requests/);
  assert.match(provider, /82 ms/);

  const timeline = TimelineCard([{ title: "Disc inserted", detail: "Analysis started", status: "completed" }]);
  assert.match(timeline, /ds-timeline-step completed/);
  assert.match(timeline, /Disc inserted/);
});

test("UI polish checklist covers long titles, paths, and errors", () => {
  const longPath = "/media/autodisc/work/review/The Karate Kid/Season 01/Disc 02/Some Very Long Episode Name.mp4";
  const path = PathDisplay(longPath, "Output path");
  assert.match(path, /class="ds-path"/);
  assert.match(path, /title="\/media\/autodisc\/work/);
  assert.match(path, /…/);

  const error = ErrorNotice("eject failed: udisks2 returned a provider-specific system error", {
    label: "Eject failed"
  });
  assert.match(error, /<details class="ds-error-notice/);
  assert.match(error, /Eject failed/);
  assert.match(error, /provider-specific system error/);

  const job = JobCard({
    id: "job-2",
    title: "The Karate Kid (Special Edition) — A Very Long Disc Title",
    mediaType: "movie",
    status: "failed",
    outputPath: longPath,
    startedAt: "2026-12-15T10:00:00.000Z"
  });
  assert.match(job, /class="ds-title" title=/);
  assert.match(job, /class="ds-path"/);
});

test("all primary screens consume the canonical design system", async () => {
  const [html, app, review, css] = await Promise.all([
    read("../web/index.html"),
    read("../web/app.js"),
    read("../web/review-centre.js"),
    read("../web/design-system.css")
  ]);
  assert.match(html, /href="\/design-system\.css"/);
  assert.match(app, /from "\.\/design-system\.js"/);
  assert.match(review, /from "\.\/design-system\.js"/);
  for (const marker of [
    "renderDashboardHero",
    "upgradeSettingsLayout",
    "ProviderCard",
    "TimelineCard",
    "JobCard"
  ]) assert.ok(app.includes(marker), `${marker} is applied by the app`);
  assert.match(css, /focus-visible/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /@media \(max-width: 760px\)/);
  assert.match(css, /ds-confidence-excellent/);
  assert.match(css, /ds-confidence-high/);
  assert.match(css, /ds-confidence-medium/);
  assert.match(css, /ds-confidence-low/);
  for (const marker of [
    "AutoDisc 4.1 shared quality-control refinements",
    ".ds-path",
    ".ds-error-notice",
    ".ds-title",
    "@media (max-width: 430px)"
  ]) assert.ok(css.includes(marker), `${marker} is covered by the UI polish checklist`);
});

test("required reusable design system component names remain exported", async () => {
  const system = await read("../web/design-system.js");
  for (const component of [
    "MediaCard", "MediaPoster", "BackdropBanner", "SeriesHeader", "ConfidenceBadge",
    "EvidenceBadge", "StatusCard", "ProviderCard", "ProgressCard", "ReviewCard",
    "JobCard", "TimelineCard", "MetricsCard", "ArtworkPanel", "ThumbnailStrip",
    "PreviewPlayer", "DragDropZone", "QuickActionButton", "SectionContainer",
    "EmptyStateView", "LoadingStateView", "PathDisplay", "ErrorNotice"
  ]) {
    assert.match(system, new RegExp(`export function ${component}\\b`), component);
  }
});
