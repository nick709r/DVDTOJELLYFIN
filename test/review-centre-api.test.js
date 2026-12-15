import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("Review Centre workspace exposes intelligence without changing engine policy", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autodisc-review-centre-"));
  process.env.DATABASE_PATH = path.join(root, "state.sqlite");
  process.env.MOVIES_DIR = root;
  process.env.WORK_DIR = root;
  const { app } = await import("../dist/server.js");
  const { db, repositories } = await import("../dist/db.js");
  try {
    const setup = await app.inject({
      method: "POST",
      url: "/api/v1/setup",
      payload: { username: "admin", password: "ReviewPassword123!", confirmPassword: "ReviewPassword123!" }
    });
    assert.equal(setup.statusCode, 201);
    const login = await app.inject({
      method: "POST",
      url: "/api/v1/login",
      payload: { username: "admin", password: "ReviewPassword123!" }
    });
    const cookie = login.headers["set-cookie"].split(";")[0];

    const invalidThresholds = await app.inject({
      method: "PUT",
      url: "/api/v1/settings",
      headers: { cookie },
      payload: {
        tvReviewHighConfidenceThreshold: 0.6,
        tvReviewMediumConfidenceThreshold: 0.7
      }
    });
    assert.equal(invalidThresholds.statusCode, 400);

    const savedThresholds = await app.inject({
      method: "PUT",
      url: "/api/v1/settings",
      headers: { cookie },
      payload: {
        tvReviewHighConfidenceThreshold: 0.95,
        tvReviewMediumConfidenceThreshold: 0.75
      }
    });
    assert.equal(savedThresholds.statusCode, 200);

    const jobId = "review-centre-job";
    const fingerprint = "review-centre-fingerprint";
    const stagingPath = path.join(root, "staged");
    await mkdir(stagingPath, { recursive: true });
    repositories.jobs.add(jobId, "FAMILY_GUY_S3_D2", fingerprint, "dvd");
    repositories.jobs.finish(jobId, "review", "TV review workspace");
    repositories.discRecovery.recordDetection(fingerprint, "dvd", "tv_series");
    repositories.discRecovery.update(fingerprint, {
      metadataProvider: "tmdb",
      providerId: "1434",
      seriesName: "Family Guy",
      seasonNumber: 3,
      discNumber: 2,
      importedMetadata: { title: "Family Guy", year: 1999, overview: "The Griffin family." },
      artworkReferences: [
        { kind: "poster", url: "https://image.tmdb.org/t/p/original/poster.jpg" },
        { kind: "backdrop", url: "https://image.tmdb.org/t/p/original/backdrop.jpg" }
      ]
    });
    repositories.tvMatchingTasks.create({
      jobId,
      fingerprint,
      status: "awaiting-mapping",
      stagingPath,
      source: {
        sourceId: "dvd",
        providerId: "source.video-dvd.makemkv",
        mediaKind: "dvd",
        label: "FAMILY_GUY_S3_D2",
        manifest: { mediaKind: "dvd", attributes: {}, items: [] }
      },
      diagnostics: {
        selected: {
          title: "Family Guy",
          year: 1999,
          seriesId: "1434",
          providerId: "tmdb",
          seasonNumber: 3,
          discNumber: 2
        },
        seriesCandidates: [{
          title: "Family Guy",
          year: 1999,
          providerId: "tmdb",
          seriesId: "1434",
          confidence: 0.96
        }],
        steps: [{
          name: "Disc label",
          status: "matched",
          detail: "Disc label matches Family Guy Season 3 Disc 2."
        }]
      },
      files: {},
      assignments: [{
        trackId: "1",
        title: "Title 1",
        durationSeconds: 1324,
        resolution: "720x480",
        episodeCandidates: [{
          episodes: [{
            seriesId: "1434",
            seasonNumber: 3,
            episodeNumber: 1,
            title: "The Thin White Line"
          }],
          confidence: 0.95,
          assignmentMethod: "provider-disc-mapping",
          evidence: ["Complete provider DVD mapping"]
        }]
      }]
    });

    const workspaceResponse = await app.inject({
      method: "GET",
      url: `/api/v1/tv/matching/${jobId}/workspace`,
      headers: { cookie }
    });
    assert.equal(workspaceResponse.statusCode, 200);
    const workspace = workspaceResponse.json();
    assert.equal(workspace.identification.confidenceBand, "high");
    assert.equal(workspace.identification.confidence, 0.96);
    assert.equal(workspace.identification.accepted, false);
    assert.equal(workspace.identification.artwork.poster.endsWith("poster.jpg"), true);
    assert.equal(workspace.identification.artwork.backdrop.endsWith("backdrop.jpg"), true);
    assert.equal(workspace.episodes[0].title, "The Thin White Line");
    assert.equal(workspace.tracks[0].candidates[0].assignmentMethod, "provider-disc-mapping");
    assert.equal(workspace.capabilities.canPublish, false);
    assert.equal(workspace.thresholds.high, 0.95);

    const policy = await app.inject({
      method: "GET",
      url: "/api/v1/tv/metadata",
      headers: { cookie }
    });
    assert.equal(policy.statusCode, 200);
    assert.equal(policy.json().matchingPolicy.confidenceThresholds.high, 0.9);
    assert.equal(policy.json().matchingPolicy.reviewEntryThresholds.high, 0.95);

    const movieJobId = "movie-classification-job";
    const reviewJobId = "b1ae7e40-0e20-4bb6-a5d5-d3de06cbf8b3";
    repositories.jobs.add(movieJobId, "Family Guy Disc", "movie-fingerprint", "dvd");
    repositories.jobs.finish(movieJobId, "review", "Movie identification needs confirmation");
    const reviewStorage = path.join(root, "reviews", reviewJobId);
    await mkdir(path.join(reviewStorage, "media"), { recursive: true });
    await writeFile(path.join(reviewStorage, "media", "input.mkv"), Buffer.alloc(2048, 4));
    repositories.reviewJobs.create({
      id: reviewJobId,
      originalJobId: movieJobId,
      discType: "dvd",
      discLabel: "FAMILY_GUY_S3_D2",
      failureReason: "Movie candidate needs confirmation",
      failureStage: "metadata",
      storagePath: reviewStorage,
      mediaSize: 2048,
      resumeStage: "metadata",
      metadata: {
        title: "Family Guy",
        movieIdentificationRequiresConfirmation: true,
        sourceLabel: "Family Guy Season 3 Disc 2",
        discAnalysis: {
          sourceManifest: { mediaKind: "dvd", items: [{ id: "1", kind: "title", durationSeconds: 1320 }] },
          runtimeAnalysis: { durationSeconds: 1320 }
        },
        movieIdentificationEvidence: {
          tvRecoverySuggested: true,
          tvLabelEvidence: {
            seasonOrSeriesMatches: [{ text: "Season 3", source: "disc label" }],
            discMatches: [{ text: "Disc 2", source: "disc label" }],
            detected: true
          }
        }
      }
    });
    repositories.reviewJobs.update(reviewJobId, { status: "pending" });
    const reclassified = await app.inject({
      method: "POST",
      url: `/api/v1/review-jobs/${reviewJobId}/reclassify-tv`,
      headers: { cookie }
    });
    assert.equal(reclassified.statusCode, 200, reclassified.body);
    assert.equal(reclassified.json().task.jobId, movieJobId);
    assert.equal(reclassified.json().task.status, "awaiting-identification");
    assert.equal(reclassified.json().task.files["1"], path.join("media", "input.mkv"));
    assert.equal(reclassified.json().task.diagnostics.preservedReview.metadata.discAnalysis.runtimeAnalysis.durationSeconds, 1320);
    assert.equal(reclassified.json().task.diagnostics.preservedReview.metadata.movieIdentificationEvidence.tvRecoverySuggested, true);
    assert.equal(reclassified.json().task.diagnostics.preservedReview.preservedDirectories.media, path.join(reviewStorage, "media"));
    assert.equal(repositories.reviewJobs.get(reviewJobId).status, "dismissed");
    assert.equal(repositories.discRecovery.get("movie-fingerprint").finalMediaType, "tv_series");
  } finally {
    await app.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
