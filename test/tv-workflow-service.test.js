import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MetadataResolver } from "../dist/application/metadata-resolver.js";
import {
  assessTvDisc,
  TvWorkflowService,
  isPotentialTvDisc,
  tvPrefilterRejectionReasons,
  tvWorkflowPolicy
} from "../dist/application/tv-workflow-service.js";
import { TvReviewService } from "../dist/application/tv-review-service.js";
import { fingerprintDisc } from "../dist/domain/disc-fingerprint.js";
import { defaultSettings } from "../dist/infrastructure/database/default-settings.js";
import { migrateDatabase } from "../dist/infrastructure/database/migrations.js";
import { createSqliteRepositories } from "../dist/infrastructure/database/repositories.js";
import { DvdWorkflow } from "../dist/providers/workflows/dvd.js";

function metadataProvider(identify) {
  return {
    describe: () => ({
      id: "metadata.test.tv",
      apiVersion: "1.0.0",
      kind: "metadata",
      capabilities: ["metadata.tv"]
    }),
    initialize: async () => {},
    healthCheck: async () => ({ status: "available" }),
    dispose: async () => {},
    identify
  };
}

function createTvService({ candidates = [], feedback = [], savedPlans = [], completedDiscHistory } = {}) {
  const resolver = new MetadataResolver([metadataProvider(async (input) =>
    candidates.filter((candidate) => candidate.entityType === input.entityType)
  )]);
  return new TvWorkflowService(
    resolver,
    {
      findForItemSignature: (signature) => feedback.filter((record) => record.itemSignature === signature)
    },
    {
      save: (plan) => {
        const saved = {
          ...plan,
          id: `plan-${savedPlans.length + 1}`,
          createdAt: "2026-10-19T12:00:00.000Z",
          state: plan.automaticProcessingSafe ? "ready" : "awaiting-review"
        };
        savedPlans.push(saved);
        return saved;
      }
    },
    undefined,
    undefined,
    undefined,
    completedDiscHistory ? { completedDiscHistory } : {}
  );
}

function tvSource(label = "Example Show Season 1 Disc 1") {
  return {
    sourceId: "drive-1",
    providerId: "source.video-dvd.makemkv",
    mediaKind: "dvd",
    label,
    manifest: {
      mediaKind: "dvd",
      items: [
        { id: "1", kind: "title", title: "Episode 1", durationSeconds: 1200 },
        { id: "2", kind: "title", title: "Episode 2", durationSeconds: 1210 }
      ]
    }
  };
}

function detectedRecovery(fingerprint, discType, mediaType) {
  return {
    fingerprint,
    detectedDiscType: discType,
    finalDiscType: discType,
    detectedMediaType: mediaType,
    finalMediaType: mediaType,
    discTypeOverridden: false,
    mediaTypeOverridden: false,
    metadataProvider: "manual",
    providerId: null,
    seriesName: null,
    seasonNumber: null,
    mappings: [],
    notes: null,
    updatedAt: new Date().toISOString()
  };
}

function metadataCandidates() {
  return [
    {
      id: "series-1",
      providerId: "metadata.test.tv",
      entityType: "series",
      title: "Example Show",
      confidence: 0.96,
      metadata: { title: "Example Show", year: 2020 }
    },
    {
      id: "season-1",
      providerId: "metadata.test.tv",
      entityType: "season",
      title: "Season 1",
      confidence: 0.96,
      metadata: { seriesId: "series-1", seasonNumber: 1, title: "Season 1" }
    },
    ...[1, 2].map((episodeNumber) => ({
      id: `episode-${episodeNumber}`,
      providerId: "metadata.test.tv",
      entityType: "episode",
      title: `Episode ${episodeNumber}`,
      confidence: 0.96,
      metadata: {
        itemId: String(episodeNumber),
        seriesId: "series-1",
        seasonNumber: 1,
        episodeNumber,
        title: `Episode ${episodeNumber}`,
        runtimeSeconds: episodeNumber === 1 ? 1200 : 1210
      }
    }))
  ];
}

test("TV workflow creates analysis, match report, and confidence-gated processing plan", async () => {
  const savedPlans = [];
  const service = createTvService({ candidates: metadataCandidates(), savedPlans });
  const source = tvSource();
  assert.equal(assessTvDisc(source).classification, "tv");
  const result = await service.prepare(source, "fingerprint-1");

  assert.ok(result);
  assert.equal(result.analysis.detectedSeries.series.id, "series-1");
  assert.equal(result.matches.items.length, 2);
  assert.ok(result.matches.items.every((item) => item.decision === "suggested"));
  assert.equal(result.plan.series.title, "Example Show");
  assert.equal(result.analysis.detectedSeason.season.number, 1);
  assert.equal(result.plan.discPosition.discNumber, 1);
  assert.equal(result.plan.confidenceBand, "high");
  assert.equal(result.plan.automaticProcessingSafe, true);
  assert.equal(result.plan.executionEnabled, false);
  assert.equal(result.plan.state, "ready");
  assert.equal(result.metadataLookups.length, 4);
  assert.ok(result.metadataLookups.some((lookup) => lookup.entityType === "episode-disc"));
  assert.ok(result.metadataLookups.every((lookup) => lookup.durationMs >= 0));
  assert.equal(savedPlans.length, 1);
});

test("TV workflow applies provider disc order and records the automatic assignment method", async () => {
  const candidates = [
    ...metadataCandidates(),
    ...[1, 2].map((episodeNumber) => ({
      id: `dvd-episode-${episodeNumber}`,
      providerId: "metadata.test.tv",
      entityType: "episode-disc",
      title: `Episode ${episodeNumber}`,
      confidence: 1,
      metadata: {
        seriesId: "series-1",
        seasonNumber: 1,
        episodeNumber,
        discNumber: 1,
        discOrder: episodeNumber,
        title: `Episode ${episodeNumber}`
      }
    }))
  ];
  const result = await createTvService({ candidates }).prepare(tvSource(), "fingerprint-provider-disc");

  assert.ok(result);
  const providerLookup = result.metadataLookups.find((lookup) => lookup.entityType === "episode-disc");
  assert.equal(providerLookup.candidates.length, 2);
  assert.deepEqual(result.matches.items.map((item) => item.suggestedEpisodes[0]?.episodeNumber), [1, 2]);
  assert.deepEqual(result.matches.items.map((item) => ({
    decision: item.decision,
    assignmentMethod: item.assignmentMethod,
    confidence: item.confidence,
    alternativeCount: item.alternatives.length
  })), [1, 2].map(() => ({
    decision: "suggested",
    assignmentMethod: "provider-disc-mapping",
    confidence: 1,
    alternativeCount: 0
  })));
  assert.ok(result.plan.assignments.every((item) => item.assignmentMethod === "provider-disc-mapping"));
  assert.equal(result.plan.confidence, 1);
});

test("a Disc 2 label and completed Disc 1 history override conflicting Disc 1 metadata", async () => {
  const episodes = [1, 2, 3, 4];
  const candidates = [
    {
      id: "series-1",
      providerId: "metadata.test.tv",
      entityType: "series",
      title: "Fresh Off the Boat",
      confidence: 0.96,
      metadata: { seriesId: "series-1", title: "Fresh Off the Boat" }
    },
    {
      id: "season-3",
      providerId: "metadata.test.tv",
      entityType: "season",
      title: "Season 3",
      confidence: 0.96,
      metadata: { seriesId: "series-1", seasonNumber: 3, title: "Season 3" }
    },
    ...["1", "2"].flatMap((itemId) => episodes.map((episodeNumber) => ({
      id: `${itemId}-${episodeNumber}`,
      providerId: "metadata.test.tv",
      entityType: "episode",
      title: `Episode ${episodeNumber}`,
      confidence: 0.95,
      metadata: {
        itemId,
        seriesId: "series-1",
        seasonNumber: 3,
        episodeNumber,
        title: `Episode ${episodeNumber}`,
        runtimeSeconds: 1200
      }
    }))),
    ...[1, 2].map((episodeNumber) => ({
      id: `disc-1-${episodeNumber}`,
      providerId: "metadata.test.tv",
      entityType: "episode-disc",
      title: `Episode ${episodeNumber}`,
      confidence: 1,
      metadata: {
        seriesId: "series-1",
        seasonNumber: 3,
        episodeNumber,
        discNumber: 1,
        discOrder: episodeNumber
      }
    }))
  ];
  const completedDiscHistory = {
    listForSeason: () => [{
      jobId: "completed-disc-1",
      fingerprint: "previous-disc-1",
      metadataProvider: "metadata.test.tv",
      providerId: "series-1",
      seriesName: "Fresh Off the Boat",
      seasonNumber: 3,
      discNumber: 1,
      mappings: [
        { trackId: "1", episodes: [{ seriesId: "series-1", seasonNumber: 3, episodeNumber: 1 }] },
        { trackId: "2", episodes: [{ seriesId: "series-1", seasonNumber: 3, episodeNumber: 2 }] }
      ],
      episodes: [1, 2].map((episodeNumber) => ({
        seriesId: "series-1",
        seasonNumber: 3,
        episodeNumber
      })),
      completedAt: "2026-10-24T12:00:00.000Z"
    }]
  };
  const saved = {
    seriesName: "Fresh Off the Boat",
    seriesId: "series-1",
    provider: "metadata.test.tv",
    seasonNumber: 3,
    discNumber: 1,
    discName: null,
    origin: "fingerprint"
  };
  const result = await createTvService({ candidates, completedDiscHistory }).prepare(
    tvSource("fresh-off-the-boat-s3-d2"),
    "new-disc-2",
    undefined,
    saved
  );

  assert.ok(result);
  assert.equal(result.plan.discPosition.discNumber, 2);
  assert.equal(result.identification.discLabelSuggestion.seasonNumber, 3);
  assert.equal(result.identification.discLabelSuggestion.discNumber, 2);
  assert.deepEqual(result.identification.discPositionCandidates, result.analysis.discPositionCandidates);
  assert.ok(result.analysis.discPositionCandidates[0].evidence.some((evidence) =>
    evidence.includes("Optical disc volume label")
  ));
  assert.deepEqual(result.matches.items.map((item) => item.suggestedEpisodes[0]?.episodeNumber), [3, 4]);
  assert.ok(result.matches.items.every((item) =>
    item.assignmentMethod === "sequential-disc-assignment"
  ));
});

test("an already completed fingerprint keeps its original disc and episode assignments", async () => {
  const episodes = [1, 2, 3, 4];
  const candidates = [
    {
      id: "series-1",
      providerId: "metadata.test.tv",
      entityType: "series",
      title: "Fresh Off the Boat",
      confidence: 0.96,
      metadata: { seriesId: "series-1", title: "Fresh Off the Boat" }
    },
    ...["1", "2"].flatMap((itemId) => episodes.map((episodeNumber) => ({
      id: `${itemId}-${episodeNumber}`,
      providerId: "metadata.test.tv",
      entityType: "episode",
      title: `Episode ${episodeNumber}`,
      confidence: 0.95,
      metadata: {
        itemId,
        seriesId: "series-1",
        seasonNumber: 3,
        episodeNumber,
        title: `Episode ${episodeNumber}`,
        runtimeSeconds: 1200
      }
    })))
  ];
  const completedDiscHistory = {
    listForSeason: () => [{
      jobId: "completed-disc-1",
      fingerprint: "same-fingerprint",
      metadataProvider: "metadata.test.tv",
      providerId: "series-1",
      seriesName: "Fresh Off the Boat",
      seasonNumber: 3,
      discNumber: 1,
      mappings: [
        { trackId: "1", episodes: [{ seriesId: "series-1", seasonNumber: 3, episodeNumber: 1 }] },
        { trackId: "2", episodes: [{ seriesId: "series-1", seasonNumber: 3, episodeNumber: 2 }] }
      ],
      episodes: [1, 2].map((episodeNumber) => ({
        seriesId: "series-1",
        seasonNumber: 3,
        episodeNumber
      })),
      completedAt: "2026-10-24T12:00:00.000Z"
    }]
  };
  const result = await createTvService({ candidates, completedDiscHistory }).prepare(
    tvSource("fresh-off-the-boat-s3-d1"),
    "same-fingerprint"
  );

  assert.ok(result);
  assert.equal(result.plan.discPosition.discNumber, 1);
  assert.deepEqual(result.matches.items.map((item) => item.suggestedEpisodes[0]?.episodeNumber), [1, 2]);
  assert.ok(result.matches.items.every((item) =>
    item.assignmentMethod === "exact-fingerprint-history"
  ));
});

test("completed TV disc history reads successful imports from job and recovery records", () => {
  const db = new Database(":memory:");
  migrateDatabase(db, defaultSettings);
  const repositories = createSqliteRepositories(db, defaultSettings);
  try {
    repositories.discRecovery.recordDetection("completed-fingerprint", "dvd", "tv_series", 0.95);
    repositories.discRecovery.update("completed-fingerprint", {
      finalMediaType: "tv_series",
      metadataProvider: "tvdb",
      providerId: "series-1",
      seriesName: "Fresh Off the Boat",
      seasonNumber: 3,
      discNumber: 1,
      mappings: [{
        trackId: "track-1",
        episodes: [{ seriesId: "series-1", seasonNumber: 3, episodeNumber: 1 }]
      }]
    });
    db.prepare(`
      INSERT INTO jobs (id, status, disc_fingerprint, started_at, finished_at)
      VALUES (?, 'completed', ?, ?, ?)
    `).run("completed-job", "completed-fingerprint", "2026-10-24T11:00:00.000Z", "2026-10-24T12:00:00.000Z");

    const history = repositories.completedTvDiscHistory.listForSeason(3);
    assert.equal(history.length, 1);
    assert.equal(history[0].discNumber, 1);
    assert.equal(history[0].fingerprint, "completed-fingerprint");
    assert.deepEqual(history[0].episodes.map((episode) => episode.episodeNumber), [1]);
    assert.equal(history[0].completedAt, "2026-10-24T12:00:00.000Z");
  } finally {
    repositories.close();
  }
});

test("TV workflow keeps incomplete metadata low-confidence and requires review", async () => {
  const service = createTvService();
  const result = await service.prepare(tvSource(), "fingerprint-2");
  assert.ok(result);
  assert.equal(result.plan.confidenceBand, "low");
  assert.equal(result.plan.automaticProcessingSafe, false);
  assert.equal(result.plan.reviewRequirement, "required");
  assert.ok(result.plan.reviewReasons.includes("Series identity is unknown"));
  assert.ok(result.plan.executionBlocker.includes("manual recovery mappings"));
});

test("TV workflow only queries TV metadata for a structurally plausible series disc", async () => {
  let lookups = 0;
  const resolver = new MetadataResolver([metadataProvider(async () => {
    lookups += 1;
    return [];
  })]);
  const service = new TvWorkflowService(resolver, { findForItemSignature: () => [] }, { save: (plan) => plan });

  assert.equal(isPotentialTvDisc({
    ...tvSource("Movie Disc"),
    manifest: {
      mediaKind: "dvd",
      items: [
        { id: "1", kind: "title", title: "Feature", durationSeconds: 7200 },
        { id: "2", kind: "title", title: "Trailer", durationSeconds: 120 },
        { id: "3", kind: "title", title: "Behind the Scenes", durationSeconds: 600 }
      ]
    }
  }), false);
  assert.equal(await service.prepare({
    ...tvSource("Movie Disc"),
    manifest: {
      mediaKind: "dvd",
      items: [
        { id: "1", kind: "title", title: "Feature", durationSeconds: 7200 },
        { id: "2", kind: "title", title: "Trailer", durationSeconds: 120 },
        { id: "3", kind: "title", title: "Behind the Scenes", durationSeconds: 600 }
      ]
    }
  }, "movie-fingerprint"), undefined);
  assert.equal(lookups, 0);
});

test("generic TV wording alone does not divert a movie disc from the movie workflow", () => {
  const source = {
    ...tvSource("TV Edition"),
    manifest: {
      mediaKind: "dvd",
      items: [{ id: "1", kind: "title", title: "Feature", durationSeconds: 7200 }]
    }
  };
  assert.equal(isPotentialTvDisc(source), false);
  assert.deepEqual(tvPrefilterRejectionReasons(source), [
    'Disc label "TV Edition" contains no season, series, or episode marker',
    "0 titles fall within the configured episode runtime range",
    "Fewer than 3 episode-length titles were found",
    "Not enough episode-length titles to compare runtimes",
    "At least one title exceeds the configured maximum episode runtime"
  ]);
});

test("two consistent episode-length titles remain review-only without TV structure evidence", async () => {
  const source = {
    ...tvSource("DISC_01"),
    manifest: {
      mediaKind: "dvd",
      items: [
        { id: "1", kind: "title", title: "Title 1", durationSeconds: 1320 },
        { id: "2", kind: "title", title: "Title 2", durationSeconds: 1350 }
      ]
    }
  };
  const assessment = assessTvDisc(source);

  assert.equal(assessment.classification, "review");
  assert.equal(assessment.confidence, 0.5);
  assert.equal(assessment.tvConfidence, 0.5);
  assert.equal(assessment.movieConfidence, 0);
  assert.deepEqual(assessment.criteria.map(({ id, passed }) => [id, passed]), [
    ["explicit-series-label", false],
    ["two-episode-length-titles", true],
    ["three-episode-length-titles", false],
    ["consistent-episode-runtimes", true],
    ["no-feature-length-title", true]
  ]);
  assert.equal(isPotentialTvDisc(source), true);
  const inconsistentSource = {
    ...source,
    manifest: {
      ...source.manifest,
      items: [
        source.manifest.items[0],
        { id: "2", kind: "title", title: "Title 2", durationSeconds: 3300 }
      ]
    }
  };
  assert.equal(assessTvDisc(inconsistentSource).classification, "review");
  assert.ok(assessTvDisc(inconsistentSource).reasons.includes(
    "Episode-length title runtime ratio exceeds 1.6"
  ));
  const sourceWithLongTitle = {
    ...source,
    manifest: {
      ...source.manifest,
      items: [...source.manifest.items, {
        id: "3",
        kind: "title",
        title: "Long program",
        durationSeconds: 7200
      }]
    }
  };
  assert.equal(assessTvDisc(sourceWithLongTitle).classification, "movie");
  assert.equal(assessTvDisc(sourceWithLongTitle).movieConfidence, 0.9);
  assert.ok(assessTvDisc(sourceWithLongTitle).reasons.includes(
    "At least one title exceeds the configured maximum episode runtime"
  ));
  let metadataLookups = 0;
  const service = new TvWorkflowService(
    new MetadataResolver([metadataProvider(async () => {
      metadataLookups += 1;
      return [];
    })]),
    { findForItemSignature: () => [] },
    { save: (plan) => plan }
  );
  assert.equal(await service.prepare(source, "ambiguous-disc"), undefined);
  assert.equal(metadataLookups, 0);
});

test("movie and TV confidence distinguish feature DVDs from episodic discs before lookup", () => {
  const theBreakUpDurations = [6371, 131, 308, 1269, 490, 127, 123, 689, 145, 146, 917, 385];
  const cases = [
    {
      name: "THE_BREAK_UP DVD",
      label: "THE_BREAK_UP",
      items: theBreakUpDurations,
      expected: "movie"
    },
    {
      name: "Wedding Crashers DVD",
      label: "WEDDING_CRASHERS",
      items: [7200, 420, 230, 160, 510, 300],
      expected: "movie"
    },
    {
      name: "TV season DVD",
      label: "Fresh Off the Boat Season 3 Disc 1",
      items: Array(8).fill(1294),
      expected: "tv"
    },
    {
      name: "Miniseries DVD",
      label: "Chernobyl S01",
      items: [3000, 2940, 3060, 2990],
      expected: "tv"
    },
    {
      name: "Concert DVD",
      label: "LIVE_IN_CONCERT",
      items: [5400, 300, 290, 310, 280, 305, 295],
      expected: "movie"
    },
    {
      name: "Movie with many extras",
      label: "FEATURE_DISC",
      items: [6900, 120, 180, 240, 300, 360, 420, 480],
      expected: "movie"
    }
  ];

  for (const entry of cases) {
    const assessment = assessTvDisc({
      sourceId: "drive-1",
      providerId: "source.video-dvd.makemkv",
      mediaKind: "dvd",
      label: entry.label,
      manifest: {
        mediaKind: "dvd",
        items: entry.items.map((durationSeconds, index) => ({
          id: String(index + 1),
          kind: "title",
          title: `Title ${index + 1}`,
          durationSeconds
        }))
      }
    });
    assert.equal(assessment.classification, entry.expected, entry.name);
    assert.ok(assessment.movieConfidence >= 0 && assessment.movieConfidence <= 1);
    assert.ok(assessment.tvConfidence >= 0 && assessment.tvConfidence <= 1);
    assert.ok(assessment.classificationEvidence.length > 0);
  }

  const breakUp = assessTvDisc({
    sourceId: "drive-1",
    providerId: "source.video-dvd.makemkv",
    mediaKind: "dvd",
    label: "THE_BREAK_UP",
    manifest: {
      mediaKind: "dvd",
      items: theBreakUpDurations.map((durationSeconds, index) => ({
        id: String(index + 1),
        kind: "title",
        title: `Title ${index + 1}`,
        durationSeconds
      }))
    }
  });
  assert.equal(breakUp.movieConfidence, 1);
  assert.equal(breakUp.tvConfidence, 0);
  assert.ok(breakUp.classificationEvidence.some((entry) =>
    entry.category === "movie" && entry.message === "Dominant title exceeds 80 minutes"
  ));
});

test("completed TV disc history is positive pre-lookup classification evidence", () => {
  const source = {
    ...tvSource("DISC_01"),
    manifest: {
      mediaKind: "dvd",
      items: [
        { id: "1", kind: "title", title: "Title 1", durationSeconds: 1320 },
        { id: "2", kind: "title", title: "Title 2", durationSeconds: 1350 }
      ]
    }
  };
  const assessment = assessTvDisc(source, { hasCompletedTvHistory: true });

  assert.equal(assessment.classification, "tv");
  assert.equal(assessment.tvConfidence, 0.9);
  assert.ok(assessment.classificationEvidence.some((entry) =>
    entry.category === "tv" && entry.message.includes("Completed TV disc history")
  ));
});

test("completed TV history only matches a normalized series label with season structure", () => {
  const service = createTvService({
    completedDiscHistory: {
      listForSeason: (seasonNumber) => seasonNumber === 3 ? [{
        seriesName: "Fresh Off the Boat",
        discNumber: 1
      }] : [{
        seriesName: "The Countdown to Break-Up",
        discNumber: 1
      }]
    }
  });

  assert.equal(service.hasCompletedTvHistory(tvSource("FRESH_OFF_THE_BOAT_S3_D3")), true);
  assert.equal(service.hasCompletedTvHistory(tvSource("THE_BREAK_UP")), false);
});

test("DVD with no usable titles logs why no job was created", async () => {
  const workflow = new DvdWorkflow();
  const messages = [];
  const originalWarn = console.warn;
  console.warn = (message) => messages.push(JSON.parse(message));
  try {
    const result = await workflow.process({
      source: {
        provider: {},
        candidate: {
          providerId: "source.video-dvd.makemkv",
          sourceId: "drive-1",
          mediaKind: "dvd",
          label: "Burned TV disc",
          manifest: { mediaKind: "dvd", items: [] }
        }
      },
      sources: {},
      jobs: { getSettings: () => ({ tvDetectionEnabled: true }) },
      metadata: {},
      signal: new AbortController().signal,
      devicePath: "/dev/sr0"
    });
    assert.equal(result, false);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(messages.length, 1);
  assert.equal(messages[0].message, "Disc inspection produced no usable video titles; no job was created and detection will retry");
  assert.equal(messages[0].sourceId, "drive-1");
  assert.equal(messages[0].titleItemCount, 0);
});

test("TV prefilter retains its explainable classification for episode-length discs", () => {
  const assessment = assessTvDisc({
    sourceId: "drive-1",
    providerId: "source.video-dvd.makemkv",
    mediaKind: "dvd",
    label: "Example Show Season 1 Disc 1",
    manifest: tvSource().manifest
  });
  assert.equal(assessment.classification, "tv");
  assert.deepEqual(assessment.criteria.map(({ passed }) => passed), [true, true, false, true, true]);
});

test("season, series, and numbered disc labels override feature-film heuristics", () => {
  const cases = [
    ["Wahlburgers Season 1 Disc 1", "Season 1", "Disc 1"],
    ["Family Guy Season 3 Disc 2", "Season 3", "Disc 2"],
    ["Top Gear Series 14 Disc 1", "Series 14", "Disc 1"],
    ["Friends Season 5 Disc 3", "Season 5", "Disc 3"],
    ["Friends S05 D03", "S05", "D03"],
    ["Example Show Sxx Dxx", "Sxx", "Dxx"]
  ];

  for (const [label, seasonMarker, discMarker] of cases) {
    const assessment = assessTvDisc(discOf(label, [["Feature-length title", 95]]));
    assert.equal(assessment.classification, "tv", label);
    assert.ok(assessment.tvConfidence > assessment.movieConfidence, label);
    assert.ok(assessment.classificationEvidence.some((entry) =>
      entry.category === "tv" && entry.message === `Disc label contains ${seasonMarker}`), label);
    assert.ok(assessment.classificationEvidence.some((entry) =>
      entry.category === "tv" && entry.message === `Disc label contains ${discMarker}`), label);
    assert.ok(assessment.classificationEvidence.some((entry) =>
      entry.category === "tv" && entry.message === "TV label pattern detected"), label);
  }
});

test("filesystem volume names provide the same strong TV evidence as disc labels", () => {
  const source = discOf("DVD_VIDEO", [["Feature-length title", 95]]);
  source.manifest = {
    ...source.manifest,
    attributes: { filesystemVolumeName: "Wahlburgers Season 1 Disc 1" }
  };
  const assessment = assessTvDisc(source);

  assert.equal(assessment.classification, "tv");
  assert.ok(assessment.tvConfidence > assessment.movieConfidence);
  assert.ok(assessment.classificationEvidence.some((entry) =>
    entry.message === "Filesystem volume name contains Season 1"));
});

test("Wahlburgers routes to TV review without attempting movie identification", async () => {
  const source = {
    provider: {},
    candidate: {
      providerId: "source.video-dvd.makemkv",
      sourceId: "drive-1",
      mediaKind: "dvd",
      label: "Wahlburgers Season 1 Disc 1",
      manifest: {
        mediaKind: "dvd",
        items: [{ id: "1", kind: "title", title: "Title 1", durationSeconds: 5700 }]
      }
    }
  };
  const fingerprint = fingerprintDisc(source.candidate);
  const context = { id: "wahlburgers-job", throwIfCancelled() {} };
  const calls = [];
  let movieLookups = 0;
  const workflow = new DvdWorkflow({
    hasCompletedTvHistory: () => false,
    prepare: async () => {
      throw new Error("Existing TV review should be selected before analysis");
    }
  });
  const jobs = {
    getSettings: () => ({ tvDetectionEnabled: true, workDir: "C:\\tmp", moviesDir: "C:\\movies" }),
    lastDiscFingerprint: () => null,
    begin: () => context,
    recordDiscDetection: () => detectedRecovery(fingerprint, "dvd", "tv_series"),
    listDiscRecoveries: () => [],
    listTvMatchingTasks: () => [{
      jobId: "existing-tv-task",
      fingerprint,
      stagingPath: "C:\\tv-staging\\existing-tv-task"
    }],
    getTvMatchingTask: () => undefined,
    record: (...args) => calls.push(["record", ...args]),
    update: (...args) => calls.push(["update", ...args]),
    holdForReview: (...args) => calls.push(["review", ...args]),
    warn: (...args) => calls.push(["warn", ...args])
  };

  const result = await workflow.process({
    source,
    sources: {
      acquire: async () => {
        throw new Error("An existing TV review must not trigger movie acquisition");
      }
    },
    jobs,
    metadata: {
      resolve: async () => {
        movieLookups += 1;
        throw new Error("Movie identification must not run for TV labels");
      }
    },
    signal: new AbortController().signal,
    devicePath: "/dev/sr0"
  });

  assert.equal(result, true);
  assert.equal(movieLookups, 0);
  const classificationEvent = calls.find(([name, , stage]) =>
    name === "record" && stage === "tv-classification");
  const classification = JSON.parse(classificationEvent[4]);
  assert.equal(classification.decision, "tv");
  assert.equal(classification.finalMediaType, "tv_series");
  assert.ok(classification.tvConfidence > classification.movieConfidence);
  assert.ok(classification.classificationEvidence.some((entry) =>
    entry.message === "Disc label contains Season 1"));
  assert.ok(calls.some(([name, , message]) =>
    name === "review" && /already has staged TV content/.test(String(message))));
});

test("failed movie lookup offers TV recovery with the TV evidence attached", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autodisc-tv-recovery-"));
  const sourcePath = path.join(root, "source.mkv");
  await writeFile(sourcePath, Buffer.alloc(2048, 4));
  const source = {
    provider: {},
    candidate: {
      providerId: "source.video-dvd.makemkv",
      sourceId: "drive-1",
      mediaKind: "dvd",
      label: "Wahlburgers Season 1 Disc 1",
      manifest: {
        mediaKind: "dvd",
        items: [{ id: "1", kind: "title", title: "Title 1", durationSeconds: 5700 }]
      }
    }
  };
  const fingerprint = fingerprintDisc(source.candidate);
  const calls = [];
  const jobs = {
    getSettings: () => ({
      tvDetectionEnabled: true,
      workDir: path.join(root, "work"),
      moviesDir: path.join(root, "movies"),
      format: "mkv",
      movieIdentificationMinimumConfidence: 0.8
    }),
    lastDiscFingerprint: () => null,
    begin: () => ({ id: "movie-override-job", throwIfCancelled() {} }),
    recordDiscDetection: () => ({
      ...detectedRecovery(fingerprint, "dvd", "movie"),
      mediaTypeOverridden: true,
      finalMediaType: "movie"
    }),
    listDiscRecoveries: () => [],
    listTvMatchingTasks: () => [],
    record: (...args) => calls.push(["record", ...args]),
    update: (...args) => calls.push(["update", ...args]),
    step: (...args) => calls.push(["step", ...args]),
    holdForMovieIdentificationReview: (...args) => calls.push(["movie-review", ...args]),
    wasJobCancelled: () => false
  };
  let movieLookups = 0;
  const workflow = new DvdWorkflow(undefined, undefined, undefined, async () => {});

  try {
    const result = await workflow.process({
      source,
      sources: {
        acquire: async () => ({
          source: {},
          artifacts: [{ id: "video-1", kind: "video", path: sourcePath }]
        })
      },
      jobs,
      metadata: {
        resolve: async () => {
          movieLookups += 1;
          return { selected: undefined, candidates: [], providerFailures: [] };
        }
      },
      signal: new AbortController().signal,
      devicePath: "/dev/sr0"
    });

    assert.equal(result, true);
    assert.ok(movieLookups > 0);
    const review = calls.find(([name]) => name === "movie-review");
    assert.ok(review);
    const evidence = review[3];
    assert.equal(evidence.tvRecoverySuggested, true);
    assert.equal(evidence.tvLabelEvidence.seasonOrSeriesMatches[0].text, "Season 1");
    assert.equal(evidence.tvLabelEvidence.discMatches[0].text, "Disc 1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("manual TV recovery maps and publishes each selected disc track", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autodisc-tv-publish-"));
  const workDir = path.join(root, "work");
  const tvRootDir = path.join(root, "TV");
  const jobContext = { id: "job-manual-tv", throwIfCancelled() {} };
  const publishedSteps = [];
  const selectedTracks = [];
  const mappings = [
    { trackId: "1", episodes: [{ seriesId: "manual:Example Show", seasonNumber: 1, episodeNumber: 1, title: "Pilot" }] },
    { trackId: "2", episodes: [{ seriesId: "manual:Example Show", seasonNumber: 1, episodeNumber: 2, title: "Second" }] }
  ];
  const recovery = {
    fingerprint: "manual-tv-fingerprint",
    detectedDiscType: "dvd",
    finalDiscType: "dvd",
    detectedMediaType: "movie",
    finalMediaType: "tv_series",
    discTypeOverridden: false,
    mediaTypeOverridden: true,
    metadataProvider: "manual",
    providerId: null,
    seriesName: "Example Show",
    seasonNumber: 1,
    mappings,
    notes: null,
    updatedAt: new Date().toISOString()
  };
  const jobCalls = [];
  const publications = [];
  const jobs = {
    getSettings: () => ({
      workDir, tvRootDir, moviesDir: path.join(root, "Movies"),
      tvDetectionEnabled: false, autoEject: false, format: "mkv",
      libraryMetadata: defaultSettings.libraryMetadata
    }),
    lastDiscFingerprint: () => null,
    listDiscRecoveries: () => [],
    listTvMatchingTasks: () => [],
    getTvMatchingTask: () => undefined,
    listTvEpisodePublications: () => [],
    listCompletedTvDiscHistory: () => [],
    getJob: () => undefined,
    recordTvEpisodePublications: (items) => publications.push(...items),
    recordDiscDetection: () => recovery,
    begin: () => jobContext,
    record: (...args) => jobCalls.push(["record", ...args]),
    update: (...args) => jobCalls.push(["update", ...args]),
    step: (...args) => jobCalls.push(["step", ...args]),
    complete: (...args) => jobCalls.push(["complete", ...args]),
    fail: (...args) => jobCalls.push(["fail", ...args]),
    holdForReview: (...args) => jobCalls.push(["review", ...args]),
    wasJobCancelled: () => false,
    warn: (...args) => jobCalls.push(["warn", ...args])
  };
  const converter = async (_input, target, title, _settings, onPublishing, onProgress) => {
    await writeFile(target, Buffer.alloc(2048));
    onPublishing({ name: "Test encoder", codec: "libx264", hardware: false });
    onProgress(1);
    publishedSteps.push(title);
    return { encoder: { name: "Test encoder", codec: "libx264", hardware: false }, outputBytes: 2048 };
  };
  const workflow = new DvdWorkflow(undefined, undefined, converter, async () => {});
  const source = {
    provider: {},
    candidate: {
      providerId: "source.video-dvd.makemkv",
      sourceId: "drive-1",
      mediaKind: "dvd",
      label: "Example Show Season 1 Disc 1",
      manifest: tvSource().manifest
    }
  };
  try {
    const result = await workflow.process({
      source,
      sources: {
        acquire: async (_candidate, _directory, options) => {
          selectedTracks.push(options.selection.manifestItemId);
          return { artifacts: [{ id: `track-${options.selection.manifestItemId}`, kind: "video", path: "source.mkv" }] };
        }
      },
      jobs,
      metadata: { resolve: async () => { throw new Error("TV recovery must not depend on online metadata"); } },
      signal: new AbortController().signal,
      devicePath: "/dev/sr0"
    });
    assert.equal(result, true);
    assert.deepEqual(jobCalls.filter(([kind]) => kind === "fail"), []);
    assert.deepEqual(selectedTracks, ["1", "2"]);
    assert.equal(publishedSteps.length, 2);
    assert.equal(publications.length, 2);
    assert.ok(publications.every((item) => item.confirmedAt === null));
    assert.ok(jobCalls.some(([kind]) => kind === "complete"));
    assert.equal(jobCalls.some(([kind]) => kind === "fail" || kind === "review"), false);
    await access(path.join(tvRootDir, "Example Show", "Season 01", "Example Show - S01E01 - Pilot.mkv"));
    await access(path.join(tvRootDir, "Example Show", "Season 01", "Example Show - S01E02 - Second.mkv"));
    await access(path.join(tvRootDir, "Example Show", "tvshow.nfo"));
    await access(path.join(tvRootDir, "Example Show", "Season 01", "season.nfo"));
    await access(path.join(tvRootDir, "Example Show", "Season 01", "Example Show - S01E01 - Pilot.nfo"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unlabeled two-episode DVD remains a TV review candidate", () => {
  const assessment = assessTvDisc({
    sourceId: "drive-1",
    providerId: "source.video-dvd.makemkv",
    mediaKind: "dvd",
    label: "DISC_01",
    manifest: {
      mediaKind: "dvd",
      items: [
        { id: "1", kind: "title", title: "Title 1", durationSeconds: 1320 },
        { id: "2", kind: "title", title: "Title 2", durationSeconds: 1350 }
      ]
    }
  });
  assert.equal(assessment.classification, "review");
  assert.equal(assessment.confidence, 0.5);
  assert.deepEqual(assessment.criteria.map(({ passed }) => passed), [false, true, false, true, true]);
});

test("THE_BREAK_UP feature disc classifies as Movie and does not invoke TV analysis", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autodisc-dvd-movie-route-"));
  const blockedWorkDir = path.join(root, "work-is-a-file");
  await writeFile(blockedWorkDir, "block directory creation");
  const calls = [];
  let tvAnalysisCalls = 0;
  const workflow = new DvdWorkflow({
    hasCompletedTvHistory: () => false,
    prepare: async () => {
      tvAnalysisCalls += 1;
      throw new Error("Movie classification must not invoke TV analysis");
    }
  });
  const jobs = {
    getSettings: () => ({ tvDetectionEnabled: true, workDir: blockedWorkDir, moviesDir: root }),
    lastDiscFingerprint: () => null,
    listDiscRecoveries: () => [],
    recordDiscDetection: (fingerprint, discType, mediaType) => detectedRecovery(fingerprint, discType, mediaType),
    begin: () => ({ id: "job-confirmed-movie" }),
    record: (...args) => calls.push(["record", ...args]),
    fail: (...args) => calls.push(["fail", ...args]),
    wasJobCancelled: () => false
  };
  try {
    const result = await workflow.process({
      source: {
        provider: {},
        candidate: {
          providerId: "source.video-dvd.makemkv",
          sourceId: "drive-1",
          mediaKind: "dvd",
          label: "THE_BREAK_UP",
          manifest: {
            mediaKind: "dvd",
            items: [6371, 131, 308, 1269, 490, 127, 123, 689, 145, 146, 917, 385]
              .map((durationSeconds, index) => ({
                id: String(index + 1),
                kind: "title",
                title: `Title ${index + 1}`,
                durationSeconds
              }))
          }
        }
      },
      sources: {},
      jobs,
      metadata: {},
      signal: new AbortController().signal,
      devicePath: "/dev/sr0"
    });
    assert.equal(result, true);
    assert.equal(tvAnalysisCalls, 0);
    const classificationEvent = calls.find(([name, , stage]) =>
      name === "record" && stage === "tv-classification"
    );
    assert.ok(classificationEvent);
    const classification = JSON.parse(classificationEvent[4]);
    assert.equal(classification.decision, "movie");
    assert.equal(classification.movieConfidence, 1);
    assert.equal(classification.tvConfidence, 0);
    assert.ok(classification.reviewReasons.some((reason) => /extras/.test(reason)));
    assert.ok(classification.classificationEvidence.some((entry) =>
      entry.category === "movie" && entry.message === "Dominant title exceeds 80 minutes"
    ));
    assert.ok(calls.some(([name]) => name === "fail"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("TV review corrections persist and are consumed by a later matching run", async () => {
  const db = new Database(":memory:");
  migrateDatabase(db, defaultSettings);
  const repositories = createSqliteRepositories(db, defaultSettings);
  try {
    const service = new TvWorkflowService(
      new MetadataResolver([metadataProvider(async (input) =>
        metadataCandidates().filter((candidate) => candidate.entityType === input.entityType)
      )]),
      repositories.tvEpisodeFeedback,
      repositories.tvProcessingPlans
    );
    const first = await service.prepare(tvSource(), "fingerprint-correct");
    assert.ok(first);
    const firstItem = first.matches.items.find((item) => item.itemId === "1");
    assert.ok(firstItem);
    const episode = firstItem.suggestedEpisodes[0] ?? firstItem.alternatives[0]?.episodes[0];
    assert.ok(episode);
    const review = new TvReviewService(repositories.tvEpisodeFeedback, repositories.tvProcessingPlans);
    const rejection = review.applyCorrection({
      type: "reject-match",
      planId: first.plan.id,
      itemId: "1",
      episodes: [episode],
      reason: "Disc evidence contradicts this provider result"
    });
    assert.equal(rejection.outcome, "rejected");
    assert.equal(rejection.fingerprint, "fingerprint-correct");

    const next = await service.prepare(tvSource(), "fingerprint-correct");
    assert.ok(next);
    const nextItem = next.matches.items.find((item) => item.itemId === "1");
    assert.equal(nextItem.decision, "unknown");
    assert.match(nextItem.evidence.join(" "), /Previously rejected episode match/);

    const rejectedPlan = review.applyApproval({
      type: "reject-plan",
      planId: first.plan.id,
      reviewer: "admin",
      reason: "Manual review found conflicting disc evidence"
    });
    assert.equal(rejectedPlan.state, "rejected");
    assert.equal(rejectedPlan.reviewedBy, "admin");
    assert.equal(rejectedPlan.reviewReason, "Manual review found conflicting disc evidence");
    assert.equal(repositories.tvProcessingPlans.get(first.plan.id).reviewedBy, "admin");
  } finally {
    repositories.close();
  }
});

test("reviewer can approve a low-confidence plan without enabling automatic execution", async () => {
  const db = new Database(":memory:");
  migrateDatabase(db, defaultSettings);
  const repositories = createSqliteRepositories(db, defaultSettings);
  try {
    const service = new TvWorkflowService(
      new MetadataResolver([metadataProvider(async () => [])]),
      repositories.tvEpisodeFeedback,
      repositories.tvProcessingPlans
    );
    const result = await service.prepare(tvSource(), "fingerprint-manual-approval");
    assert.ok(result);
    assert.equal(result.plan.automaticProcessingSafe, false);
    const review = new TvReviewService(repositories.tvEpisodeFeedback, repositories.tvProcessingPlans);
    const approved = review.applyApproval({
      type: "approve-plan",
      planId: result.plan.id,
      reviewer: "admin"
    });
    assert.equal(approved.state, "approved");
    assert.equal(approved.automaticProcessingSafe, false);
    assert.equal(approved.executionEnabled, false);
  } finally {
    repositories.close();
  }
});

test("reviewer can mark a track unknown and persist the decision without affecting matching", async () => {
  const db = new Database(":memory:");
  migrateDatabase(db, defaultSettings);
  const repositories = createSqliteRepositories(db, defaultSettings);
  try {
    const service = new TvWorkflowService(
      new MetadataResolver([metadataProvider(async (input) =>
        metadataCandidates().filter((candidate) => candidate.entityType === input.entityType)
      )]),
      repositories.tvEpisodeFeedback,
      repositories.tvProcessingPlans
    );
    const result = await service.prepare(tvSource(), "fingerprint-unknown");
    assert.ok(result);
    const review = new TvReviewService(repositories.tvEpisodeFeedback, repositories.tvProcessingPlans);
    const updated = review.markUnknown(result.plan.id, "1", "admin", "Disc label is ambiguous");
    assert.equal(updated.state, "awaiting-review");
    assert.equal(updated.executionEnabled, false);
    assert.equal(updated.assignments.find((assignment) => assignment.itemId === "1").decision, "unknown");
    assert.deepEqual(
      repositories.tvProcessingPlans.list(10, "awaiting-review").map((plan) => plan.id),
      [result.plan.id]
    );
    assert.equal(updated.reviewHistory.at(-1).decision, "mark-unknown");
    assert.equal(repositories.tvEpisodeFeedback.listForFingerprint("fingerprint-unknown").length, 0);
  } finally {
    repositories.close();
  }
});

function discOf(label, titles) {
  return {
    sourceId: "drive-1", providerId: "makemkv", mediaKind: "dvd", label,
    manifest: {
      mediaKind: "dvd",
      items: titles.map(([title, minutes], index) => ({
        id: String(index), kind: "title", title, durationSeconds: minutes * 60
      }))
    }
  };
}

test("a feature film with several extras is a movie and extras never count as episodes", () => {
  const assessment = assessTvDisc(discOf("SHREK_2", [
    ["Title 1", 93], ["Title 2", 25], ["Title 3", 24], ["Title 4", 22], ["Title 5", 20], ["Title 6", 4]
  ]));

  assert.equal(assessment.classification, "movie");
  assert.equal(assessment.confidence, 0.95);
  assert.equal(assessment.featureOverride, true);
  assert.equal(assessment.tvConfidence, 0);
  assert.ok(assessment.classificationEvidence.some((entry) => entry.message === "Feature film override"));
  assert.ok(assessment.reviewReasons.includes("Feature-length title detected (93 minutes)"));
  assert.ok(assessment.reviewReasons.some((reason) => /short titles classified as extras/.test(reason)));
});

test("a feature film is not a TV episode: runtime thresholds are mutually exclusive", () => {
  assert.ok(tvWorkflowPolicy.episodeMaximumSeconds < tvWorkflowPolicy.featureMinimumSeconds);
  const assessment = assessTvDisc(discOf("MOVIE", [["Title 1", 95], ["Title 2", 30]]));
  const feature = assessment.criteria.find((criterion) => criterion.id === "no-feature-length-title");
  assert.equal(feature.passed, false);
  assert.equal(assessment.classification, "movie");
});

test("movie priority beats weak TV indicators when no explicit TV evidence exists", () => {
  // 85-minute feature with a 60-minute companion: not 2x dominant, so only movie priority applies.
  const assessment = assessTvDisc(discOf("SOME_MOVIE", [["Title 1", 85], ["Title 2", 60], ["Title 3", 3]]));
  assert.equal(assessment.featureOverride, false);
  assert.equal(assessment.classification, "movie");
});

test("explicit TV evidence still wins over a long title", () => {
  const assessment = assessTvDisc(discOf("Example Show Season 1", [["Title 1", 90], ["Title 2", 45], ["Title 3", 45]]));
  assert.equal(assessment.classification, "tv");
  assert.equal(assessment.featureOverride, false);
});

test("TV season discs keep their classification", () => {
  const assessment = assessTvDisc(discOf("UNLABELLED", [["T1", 44], ["T2", 43], ["T3", 45], ["T4", 44]]));
  assert.equal(assessment.classification, "tv");
  assert.deepEqual(assessment.reviewReasons, []);
});

function fotbCandidates(seasons) {
  return [
    {
      id: "series-1", providerId: "metadata.test.tv", entityType: "series", title: "Fresh Off The Boat",
      confidence: 0.96, metadata: { seriesId: "series-1", title: "Fresh Off The Boat" }
    },
    ...seasons.map((seasonNumber) => ({
      id: `season-${seasonNumber}`, providerId: "metadata.test.tv", entityType: "season", title: `Season ${seasonNumber}`,
      confidence: 0.96, metadata: { seriesId: "series-1", seasonNumber, title: `Season ${seasonNumber}` }
    })),
    ...seasons.flatMap((seasonNumber) => ["1", "2"].flatMap((itemId) => [1, 2, 3, 4].map((episodeNumber) => ({
      id: `${seasonNumber}-${itemId}-${episodeNumber}`, providerId: "metadata.test.tv", entityType: "episode",
      title: `Episode ${episodeNumber}`, confidence: 0.95,
      metadata: { itemId, seriesId: "series-1", seasonNumber, episodeNumber, title: `Episode ${episodeNumber}`, runtimeSeconds: 1200 }
    }))))
  ];
}

function fotbHistory(records) {
  const requested = [];
  return {
    requested,
    listForSeason: (seasonNumber) => {
      requested.push(seasonNumber);
      return records.filter((record) => record.seasonNumber === seasonNumber).map((record) => ({
        jobId: `job-${record.seasonNumber}-${record.discNumber}`,
        fingerprint: `old-${record.seasonNumber}-${record.discNumber}`,
        metadataProvider: "metadata.test.tv",
        providerId: "series-1",
        seriesName: "Fresh Off The Boat",
        seasonNumber: record.seasonNumber,
        discNumber: record.discNumber,
        mappings: [],
        episodes: record.episodes.map((episodeNumber) => ({
          seriesId: "series-1", seasonNumber: record.seasonNumber, episodeNumber
        })),
        completedAt: "2026-10-24T12:00:00.000Z"
      }));
    }
  };
}

const storedMatch = (seasonNumber, discNumber, origin = "fingerprint") => ({
  seriesName: "Fresh Off The Boat", seriesId: "series-1", provider: "metadata.test.tv",
  seasonNumber, discNumber, discName: null, origin
});

test("an explicit Season 1 Disc 1 label wins over Season 6 history and a carried-over Season 6 match", async () => {
  const history = fotbHistory([
    { seasonNumber: 6, discNumber: 1, episodes: [1, 2] },
    { seasonNumber: 6, discNumber: 2, episodes: [3, 4] }
  ]);
  const result = await createTvService({ candidates: fotbCandidates([1, 6]), completedDiscHistory: history }).prepare(
    tvSource("Fresh Off The Boat Season 1 Disc 1"), "new-s1d1", undefined, storedMatch(6, 2)
  );

  assert.ok(result);
  assert.equal(result.analysis.detectedSeason.season.number, 1);
  assert.equal(result.plan.discPosition.discNumber, 1);
  assert.deepEqual(result.matches.items.map((item) => item.suggestedEpisodes[0]?.seasonNumber), [1, 1]);
  assert.deepEqual(result.matches.items.map((item) => item.suggestedEpisodes[0]?.episodeNumber), [1, 2]);
  assert.ok(history.requested.every((season) => season === 1), "history for other seasons must not be read");
  assert.equal(result.identification.identificationSource.season, "Disc label");
  assert.equal(result.identification.identificationSource.disc, "Disc label");
  assert.match(result.identification.identificationSource.note, /Stored Season 6 Disc 2 ignored/);
});

test("Fresh Off The Boat Season 1 Disc 1 has no Season 6 carry-over after Season 6 Disc 2 was processed", async () => {
  const history = fotbHistory([{ seasonNumber: 6, discNumber: 2, episodes: [3, 4] }]);
  const result = await createTvService({ candidates: fotbCandidates([1, 6]), completedDiscHistory: history }).prepare(
    tvSource("Fresh Off The Boat Season 1 Disc 1"), "new-s1d1"
  );

  assert.ok(result);
  assert.equal(result.analysis.detectedSeason.season.number, 1);
  assert.equal(result.plan.discPosition.discNumber, 1);
  assert.equal(result.analysis.seasonCandidates[0].season.number, 1);
  assert.ok(result.matches.items.every((item) => item.suggestedEpisodes.every((episode) => episode.seasonNumber === 1)));
});

test("a Season 3 Disc 1 label ignores history from many other seasons", async () => {
  const history = fotbHistory([
    { seasonNumber: 1, discNumber: 1, episodes: [1, 2] },
    { seasonNumber: 2, discNumber: 1, episodes: [1, 2] },
    { seasonNumber: 6, discNumber: 1, episodes: [1, 2] },
    { seasonNumber: 6, discNumber: 2, episodes: [3, 4] }
  ]);
  const result = await createTvService({ candidates: fotbCandidates([1, 2, 3, 6]), completedDiscHistory: history }).prepare(
    tvSource("Fresh Off The Boat Season 3 Disc 1"), "new-s3d1", undefined, storedMatch(6, 2, "user")
  );

  assert.ok(result);
  assert.equal(result.analysis.detectedSeason.season.number, 3);
  assert.equal(result.plan.discPosition.discNumber, 1);
  assert.ok(history.requested.every((season) => season === 3));
  assert.equal(result.identification.identificationSource.season, "Disc label");
  assert.equal(result.identification.episodeAssignment.anchoredToDiscStart, true);
});

test("history suggests the next disc only inside the confirmed season", async () => {
  const history = fotbHistory([{ seasonNumber: 1, discNumber: 1, episodes: [1, 2] }]);
  const result = await createTvService({ candidates: fotbCandidates([1, 2]), completedDiscHistory: history }).prepare(
    tvSource("UNKNOWN_DISC"), "unknown-disc", undefined, storedMatch(1, 1)
  );

  assert.ok(result);
  assert.equal(result.analysis.detectedSeason.season.number, 1);
  assert.equal(result.analysis.discPositionCandidates[0].discNumber, 2);
  assert.equal(result.identification.identificationSource.season, "Stored match history");
  assert.equal(result.identification.identificationSource.disc, "Sequencing history");
  assert.ok(history.requested.every((season) => season === 1));
});

test("a completed season never advances to the next season from history", async () => {
  const history = fotbHistory([
    { seasonNumber: 1, discNumber: 1, episodes: [1, 2] },
    { seasonNumber: 1, discNumber: 2, episodes: [3, 4] }
  ]);
  const result = await createTvService({ candidates: fotbCandidates([1, 2]), completedDiscHistory: history }).prepare(
    tvSource("UNKNOWN_DISC"), "unknown-disc", undefined, storedMatch(1, 2)
  );

  assert.ok(result);
  assert.equal(result.analysis.seasonCandidates[0].season.number, 1);
  assert.ok(result.analysis.discPositionCandidates.every((candidate) => candidate.discNumber !== 3));
  assert.notEqual(result.identification.identificationSource.disc, "Sequencing history");
  assert.ok(history.requested.every((season) => season === 1), "no other season is consulted");
});
