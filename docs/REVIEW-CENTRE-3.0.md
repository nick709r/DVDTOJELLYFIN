# Review Centre 3.0

## AutoDisc TV Disc Review UX Redesign

**Status:** Product and implementation specification  
**Audience:** Product, frontend, backend, QA  
**Primary objective:** Make confident episode matching the first interaction, not the last.

## Implementation status

The following V3 behavior is now implemented:

- `GET /api/v1/tv/matching/:id/workspace` composes the task, identification,
  confidence, evidence, artwork, tracks, episodes, conflicts, and capabilities.
- Configurable high/medium Review Centre entry thresholds are stored through the
  existing settings repository without changing engine policy.
- `#/review/tv/<task-id>` opens the artwork-led matching workspace directly.
- High-confidence reviews show prefilled assignments; medium confidence opens the
  suggestion/alternative flow; low confidence opens search.
- One-click, drag/drop, bulk suggestions, inline preview, save-progress, and final
  publish paths are wired to the existing validated completion endpoint.
- Lazy track thumbnails use the protected staging-directory checks and FFmpeg
  preview infrastructure.
- A preserved movie review can be corrected with **This is a TV Disc**. The single
  staged title becomes a TV matching task and opens in manual series identification.
  The UI explicitly advises reinserting the disc when additional episode titles
  still need to be extracted.
- The legacy Review Centre remains available from every V3 workspace.

---

## 1. Executive summary

AutoDisc already produces most of the information needed for a strong TV review
experience:

- ranked series, season, and disc-position candidates;
- confidence bands and review requirements;
- explainable evidence and score components;
- episode candidates, assignment methods, alternatives, and confidence;
- saved fingerprint identification and completed-disc history;
- series artwork references and episode metadata;
- staged-track video previews.

The current interface hides that intelligence behind a diagnostic presentation and
an explicit "Identify Disc" step. Review Centre 3.0 will reverse the interaction:
AutoDisc presents its best understanding immediately and opens directly into
episode assignment whenever the identification is safe to use as a working
recommendation.

```mermaid
flowchart LR
  A[Disc detected] --> B[AutoDisc analysis]
  B --> C{Confidence band}
  C -->|High| D[Open assignment workspace]
  C -->|Medium| E[Suggestion review banner]
  C -->|Low| F[Manual search]
  D --> G[Review prefilled track assignments]
  E --> H{Accept, choose, or search}
  H -->|Accept| G
  H -->|Choose/search| I[Identification chooser]
  I --> G
  F --> I
  G --> J{Conflicts or missing matches?}
  J -->|No| K[Confirm and publish]
  J -->|Yes| L[Resolve safely]
  L --> K
```

This is a UX redesign, not a relaxation of review safety. Existing confidence
calculations, conflict checks, explicit publication rules, staged-media retention,
and destructive-action confirmations remain authoritative.

---

## 2. Current-state findings

### 2.1 What already works

The backend is further ahead than the current presentation:

- `TvProcessingPlan` contains selected series, season, disc position, per-track
  confidence, evidence, alternatives, confidence bands, and review requirements.
- `TvDiscAnalysisReport` contains ranked series, season, disc-position, and item
  candidates.
- `TvEpisodeMatchReport` explains assignment methods such as provider disc
  mapping, sequential assignment, exact fingerprint history, and runtime matching.
- `TvMatchingTask` retains staged files and candidate assignments.
- `DiscRecovery` retains the accepted or recovered series, season, disc,
  artwork, imported metadata, and mapping information.
- `GET /api/v1/tv/matching/:id/preview/:trackId` safely generates or serves a
  cached 45-second MP4 with HTTP range support.
- `POST /api/v1/review/items/:id/complete` can validate and save identification
  and assignments in one completion operation.

Relevant contracts are in:

- [src/domain/media-review.ts](../src/domain/media-review.ts)
- [src/domain/television.ts](../src/domain/television.ts)
- [src/domain/tv-identification.ts](../src/domain/tv-identification.ts)
- [src/domain/tv-matching.ts](../src/domain/tv-matching.ts)
- [src/domain/disc-recovery.ts](../src/domain/disc-recovery.ts)

### 2.2 What the present UX obscures

The Review Centre currently combines TV matching, processing failures, preserved
jobs, storage cleanup, analysis reports, and deletion controls in a single long
page. The episode-matching panel is collapsed by default, and the primary action is
still an explicit identification/search action.

Current behavior:

- TV plans and matching tasks are independently rendered.
- Matching is hidden behind **Open Matching**.
- The episode area uses one dropdown per episode association.
- Preview opens in a modal instead of remaining beside the assignment workflow.
- Artwork is limited to a poster; no backdrop, season artwork, or episode imagery
  participates in the workspace.
- Evidence is detailed but usually presented as diagnostic text or raw structured
  data.
- Drag and drop exists primarily in the manual recovery editor rather than in
  day-to-day matching.

The current implementation is in:

- [web/index.html](../web/index.html)
- [web/app.js](../web/app.js)
- [web/style.css](../web/style.css)

The implementation should not copy the present renderer wholesale. The visual
primitives, data loading, completion endpoint, conflict renderer, safe preview
endpoint, and evidence engine should be extracted and reused.

---

## 3. Product design principles

1. **Show the answer first.** A ranked suggestion is more useful than an empty
   search box.
2. **Make matching the main object.** Series identification becomes context for
   episode assignment, not a separate task.
3. **Keep confidence explainable.** Every important confidence score must answer
   "why?" in one click.
4. **Prefill, never surprise.** AutoDisc may preselect suggestions, but meaningful
   confirmation and all conflict/publish checks remain explicit.
5. **Always preserve an escape hatch.** Search, alternative selection, raw
   episode numbers, media reclassification, and manual recovery remain available.
6. **Keep the artwork useful.** Poster, backdrop, track frames, and episode images
   should help recognition and matching rather than serve as decoration.
7. **Reduce cognitive load.** Hide diagnostics by default; promote only evidence
   that changes the user's decision.
8. **Design for one-handed review.** Keyboard shortcuts, sequential assignment,
   inline preview, and one-click corrections are first-class.
9. **Respect the appliance footprint.** Use vanilla ES modules and progressive
   enhancement; do not add a frontend framework unless profiling demonstrates a
   need.

---

## 4. Information architecture

### 4.1 Review Centre queue

The Review Centre becomes a triage page, while each TV disc opens a focused
workspace.

```mermaid
flowchart TD
  RC[Review Centre] --> READY[Ready to curate]
  RC --> INPUT[Needs identification]
  RC --> CONFLICT[Conflicts]
  RC --> ISSUES[Operational issues]
  READY --> WS[TV Disc Workspace]
  INPUT --> WS
  CONFLICT --> WS
  RC --> PRESERVED[Preserved media]
  RC --> HISTORY[Recent decisions]
```

**Queue card content**

- poster and series/disc context;
- confidence band and percentage;
- matched/total tracks;
- recommendation: "Ready to check", "Accept suggestion", or "Search needed";
- short evidence: "DVD order + matching history";
- one primary action;
- last updated and staged-media size.

**Separate tabs**

1. **TV Discs** — primary, default tab.
2. **Issues** — operational and metadata failures.
3. **Preserved Media** — jobs that can resume.
4. **History** — recently approved, rejected, and published reviews.

This removes unrelated issue categories from the main TV curation flow without
removing their functionality.

### 4.2 Direct workspace route

Add a hash route so review links survive refresh and support browser back:

```text
#/review/tv/<task-job-id>
```

Optional query parameters:

```text
?focus=identification
?focus=assignments
?track=0
```

The page may remain an in-memory static application; the hash route provides deep
linking without a server routing framework.

---

## 5. Confidence-driven entry behavior

## 5.1 Safe working recommendation

A candidate is eligible to pre-open assignment mode only when:

- its confidence is at or above the configured high-confidence threshold;
- series, season, and disc context are all present, or the missing disc number
  does not block the assignment strategy;
- the candidate is not marked ambiguous;
- there are no hard blockers such as inconsistent provider disc mapping;
- the underlying task is not processing, completed, or conflicted in a way that
  prevents safe editing.

The UI must not derive a new confidence value. It uses the existing analysis
confidence and review metadata.

## 5.2 High confidence

Default threshold: **0.90**, preserving the current TV high-confidence boundary.

Behavior:

1. Open the full TV Disc Workspace.
2. Show the poster, backdrop, description, season, disc, confidence, and evidence.
3. Render the episode-assignment board immediately.
4. Prepopulate eligible episode suggestions.
5. Focus the first uncertain, duplicate, bonus, or low-confidence track; otherwise
   focus Track 1.
6. Present **Looks Correct** and **Choose Different Series** in the hero.

**Looks Correct** should:

- record acceptance of the selected identification;
- keep the assignment editor open;
- display an accepted-state badge;
- move focus to the remaining assignment decision or the publish summary.

It must not silently publish or delete media.

## 5.3 Medium confidence

Default threshold: **0.72**, preserving the existing medium boundary.

Behavior:

1. Open the TV Disc Workspace in a suggestion-first state.
2. Preselect AutoDisc's best candidate.
3. Show one or two alternatives with poster, title, year, confidence, and the most
   important differentiator.
4. Keep the matching board visible beneath the decision, using the selected
   candidate's episode guide.
5. Disable final publication until the user accepts the candidate or changes it.
6. Actions:
   - **Accept Suggestion**
   - **Choose Alternative**
   - **Search Manually**

Accepting a suggestion moves directly into assignment review without another
page transition.

## 5.4 Low confidence

Below the medium threshold, or when required candidates are missing:

1. Open the manual identification panel.
2. Seed the search with the disc label or the best available name hint.
3. Show AutoDisc's low-confidence alternatives as suggestions, not as a selected
   identity.
4. Once a series, season, and disc are chosen, transition in place to assignment
   mode.

## 5.5 Confidence settings

Add configurable TV Review thresholds to Settings:

| Setting | Default | Meaning |
| --- | ---: | --- |
| High-confidence entry threshold | `0.90` | Opens matching directly |
| Medium-confidence entry threshold | `0.72` | Shows selected suggestion with alternatives |
| Show low-confidence alternatives | `true` | Displays candidates even in manual mode |

Validation:

```text
0 <= medium < high <= 1
```

Changing thresholds changes review entry behavior and UI labels only. It does not
change the engine's scoring, matching methods, candidate ordering, or publication
checks.

---

## 6. TV Disc Workspace redesign

## 6.1 Desktop layout

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ REVIEW CENTRE  <  Family Guy                          Saved · 1s ago    […] │
├────────────────────────────────────────────────────────────────────────────┤
│ [backdrop artwork with dark gradient]                                      │
│ ┌────────┐ Family Guy (1999)                         HIGH CONFIDENCE 92%  │
│ │ POSTER │ Season 3 · Disc 2 · 3 tracks · 66 min                           │
│ │        │ “Peter and his family...”                        [Looks correct]│
│ └────────┘ ✓ Disc label  ✓ Runtime  ✓ History               [Change series] │
│            Why AutoDisc chose this  ▾                                       │
├────────────────────────────────────────────────────────────────────────────┤
│ ASSIGN EPISODES                         [Auto-assign sequence] [Bulk edit]   │
├───────────────────────────────┬────────────────────────────────────────────┤
│ DISC TRACKS                   │ SEASON 3 EPISODES                           │
│ Search tracks [________]      │ Search episode [________] 3 assigned / 3    │
│                               │                                             │
│ ┌──────────────────────────┐  │ ┌────────────────────────────────────────┐  │
│ │ [frame] Track 1 22:04    │  │ │ [thumb] 01  The Thin White Line   95% │  │
│ │ 720×480 · 1.2 GB         │  │ │         22:10  [assigned to Track 1]   │  │
│ │ ▶ Inline preview         │  │ │         Description…                   │  │
│ │ → E01 · 95% · DVD order  │  │ └────────────────────────────────────────┘  │
│ └──────────────────────────┘  │ ┌────────────────────────────────────────┐  │
│ ┌──────────────────────────┐  │ │ [thumb] 02  Brian Does Hollywood  94% │  │
│ │ [frame] Track 2 22:12    │  │ │         22:17                          │  │
│ │ → Drag an episode here   │  │ └────────────────────────────────────────┘  │
│ └──────────────────────────┘  │                                             │
│ [Select track]                │ [Drop zones accept dragged episodes/tracks] │
├───────────────────────────────┴────────────────────────────────────────────┤
│ 3 matched · 0 unmatched · No conflicts   [Save progress] [Review & publish] │
└────────────────────────────────────────────────────────────────────────────┘
```

The page keeps the series hero visually rich while giving most viewport space to
the actual assignment board.

## 6.2 Medium-confidence state

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [backdrop]  SUGGESTED MATCH                                          78%  │
│ [poster] Family Guy (1999) · Season 3 · Disc 2                            │
│          Strong disc-label and runtime match; provider history is limited. │
│          [Accept suggestion] [Choose alternative] [Search manually]       │
├────────────────────────────────────────────────────────────────────────────┤
│ ALTERNATIVES                                                               │
│ [poster] American Dad (2005)  18%    [poster] The Cleveland Show  9%       │
├────────────────────────────────────────────────────────────────────────────┤
│ Assignment board (preview; publishing disabled until identification is set) │
└────────────────────────────────────────────────────────────────────────────┘
```

## 6.3 Low-confidence state

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ FIND THE SERIES                                                            │
│ We could not identify this disc confidently. Your tracks are safely staged.│
│ Disc label: "S03D2"                                                        │
│ [Series title, provider ID, or IMDb ID__________________] [Search]         │
│                                                                            │
│ Possible matches                                               Confidence  │
│ [poster] Family Guy                   1999                         48%      │
│ [poster] American Dad                2005                         27%      │
│                                                                            │
│ [Manual metadata entry]                                                    │
└────────────────────────────────────────────────────────────────────────────┘
```

## 6.4 Inline preview state

Preview expands inside the selected track card. It never blocks the episode list.

```text
┌ TRACK 2 · 22:12 ───────────────────────────────────────────────────────────┐
│ [▶ 00:00 / 00:45 video]                                                    │
│                                                                            │
│ [frame 00:06] [frame 00:20] [frame 00:34]                                 │
│ 720×480 · MP4 preview · Original: title02.mkv · 1.4 GB                    │
│                                                                            │
│ Suggested: E02 · 94%    [Accept] [Choose episode] [Mark as extra]          │
└────────────────────────────────────────────────────────────────────────────┘
```

Only the selected track expands. A miniature preview frame remains on every
track card after first load or thumbnail generation.

## 6.5 Mobile layout

```text
┌────────────────────────────┐
│ < Review   Family Guy  92% │
│ [poster + compact backdrop]│
│ Season 3 · Disc 2          │
│ [Looks correct] [Change]   │
├────────────────────────────┤
│ Assign episodes   3 / 3    │
│ [Tracks] [Episodes]        │
├────────────────────────────┤
│ TRACK 1 · 22:04            │
│ [frame]  E01 Thin White... │
│ [Preview] [Change episode] │
├────────────────────────────┤
│ TRACK 2 · 22:12            │
│ ...                        │
└────────────────────────────┘
```

Mobile uses a selected-track drawer for the episode list instead of requiring
drag and drop. Assignment remains one tap.

---

## 7. Assignment interaction model

## 7.1 Prepopulation

Each track can enter one of these states:

| State | Presentation |
| --- | --- |
| High-confidence suggestion | Episode preselected with confidence and evidence |
| Medium-confidence suggestion | Preselected, visually muted until checked |
| Confirmed | Green assignment, source and confirmation time retained |
| Unknown | Open drop zone; alternatives visible |
| Duplicate/alternate review | Amber relationship badge; no forced assignment |
| Bonus/commentary/special | Non-episode badge and explicit destination |
| Conflict | Red block with existing source comparison |

AutoDisc's `assignmentMethod` should be translated into plain language:

| Backend method | User-facing label |
| --- | --- |
| `provider-disc-mapping` | Provider DVD order |
| `sequential-disc-assignment` | Disc sequence |
| `exact-fingerprint-history` | Exact disc history |
| `runtime-matching` | Runtime match |
| `user-correction` | Your previous correction |

## 7.2 Assignment methods

All methods converge on the same validated completion payload:

1. **Drag an episode onto a track.**
2. **Drag a track onto an episode.**
3. **Click Assign on an episode card.** This uses the selected track.
4. **Click an episode target in a track card.**
5. **Bulk auto-assign by sequence.** Show an exact before/after preview.
6. **Bulk clear/reassign.**
7. **Enter an episode number manually.**
8. **Add up to three episodes to one multipart track.**

Every change updates local progress immediately and dirty state locally. Saving
still sends the entire canonical assignment array through existing validation.

## 7.3 Smart assignment controls

Show a single primary suggestion action:

```text
Auto-assign 3 suggested matches
```

When the user invokes bulk assignment:

```text
Track 1 → S03E01  (95%)
Track 2 → S03E02  (94%)
Track 3 → S03E03  (96%)

[Apply suggestions]
```

This preview is mandatory even for high-confidence suggestions. It prevents a
bulk action from feeling invisible.

## 7.4 Corrections

A correction must take one action and remain easy to undo:

- selecting another episode updates the track immediately;
- the displaced episode becomes available again;
- duplicate episode selection is highlighted before save;
- `Undo last change` reverses the local change;
- `Restore AutoDisc suggestions` restores the original candidate set;
- changes do not mutate provider candidates or engine evidence.

## 7.5 Final review

Before publish, show a compact confirmation summary:

```text
Family Guy · Season 3 · Disc 2
3 tracks → 3 episodes
2 AutoDisc suggestions · 1 your correction
0 conflicts
Output: Jellyfin TV

[Back to matching] [Confirm & publish]
```

Existing continuation results (`not-ready`, `queued`, `started`, `blocked`) remain
unchanged and drive localized status messages.

---

## 8. Evidence and trust UX

## 8.1 Hero evidence summary

Show no more than four positive evidence chips:

- disc label matches;
- runtime pattern matches;
- exact/history match found;
- metadata confidence high;
- provider DVD order available.

Use a neutral indicator for missing evidence and an amber indicator for a caveat.
Do not show a green check for an evidence source that was not evaluated.

## 8.2 Why this result

The expanded explanation maps existing evidence into three groups:

```text
IDENTITY
  + Disc label similarity
  + Provider metadata

DISC POSITION
  + Season/disc parsed from structure
  + Completed-disc history

EPISODES
  + Provider DVD order complete
  + Runtime within expected range
  - One track title is ambiguous
```

The detailed panel may expose score components, but only after **Technical
evidence** is expanded. Confidence percentages are labels, not guaranteed
probabilities.

## 8.3 Candidate comparison

When alternatives are shown, each candidate includes:

- artwork;
- title and year;
- overall confidence;
- source provider;
- one "why stronger/weaker" sentence;
- series-only action, with season/disc retained when still valid.

No backend confidence reranking is performed in the browser.

---

## 9. Component hierarchy

Review Centre 3.0 should be implemented as small ES modules that call or render
through existing vanilla browser APIs.

```text
ReviewCentreApp
└── ReviewCentrePage
    ├── ReviewQueueTabs
    │   ├── ReviewQueue
    │   ├── TvDiscQueueCard
    │   ├── IssueQueue
    │   ├── PreservedMediaQueue
    │   └── ReviewHistory
    └── TvDiscWorkspace
        ├── WorkspaceHeader
        ├── SeriesHero
        │   ├── Backdrop
        │   ├── Poster
        │   ├── SeriesSummary
        │   ├── ConfidenceBadge
        │   ├── EvidenceChips
        │   ├── IdentificationActions
        │   └── IdentificationChooser
        │       ├── CandidateGrid
        │       └── ManualSearch
        ├── ConflictBanner
        ├── EpisodeAssignmentBoard
        │   ├── TrackPane
        │   │   ├── TrackSearch
        │   │   ├── TrackCard
        │   │   │   ├── TrackFrame
        │   │   │   ├── TrackFacts
        │   │   │   ├── AssignmentTarget
        │   │   │   ├── AssignmentEvidence
        │   │   │   └── InlinePreview
        │   │   └── TrackRelationshipCard
        │   └── EpisodePane
        │       ├── EpisodeSearch
        │       ├── EpisodeFilters
        │       ├── EpisodeCard
        │       └── EpisodeEmptyState
        ├── BulkAssignmentPreview
        ├── ReviewFooter
        └── AdvancedRecoveryDrawer
            ├── MediaClassification
            ├── RawEpisodeMapping
            ├── IdentificationDiagnostics
            └── DestructiveActions
```

Suggested file boundaries:

```text
web/review/
  review-router.js
  review-store.js
  review-api.js
  review-centre.js
  tv-disc-workspace.js
  series-hero.js
  identification-chooser.js
  assignment-board.js
  track-card.js
  episode-card.js
  inline-preview.js
  evidence-panel.js
  conflict-panel.js
  review-centre.css
```

The modules should use explicit events or callbacks. A global state object can be
retained during migration, but DOM mutation should be owned by the module that
renders the affected region.

---

## 10. Frontend state model

```ts
type ConfidenceBand = "high" | "medium" | "low";
type WorkspaceMode = "suggestion" | "search" | "assignment" | "final-review";

interface TvReviewWorkspaceState {
  taskId: string;
  revision: string;
  mode: WorkspaceMode;
  confidenceBand: ConfidenceBand;
  selectedCandidateId: string | null;
  identificationAccepted: boolean;
  selectedTrackId: string | null;
  activePreviewTrackId: string | null;
  assignments: TrackAssignmentDraft[];
  originalAssignments: TrackAssignmentDraft[];
  dirty: boolean;
  saving: boolean;
  publishing: boolean;
  errors: {
    workspace?: string;
    identification?: string;
    assignments?: string;
    preview?: string;
  };
}

interface TrackAssignmentDraft {
  trackId: string;
  episodeIds: string[];
  source: "suggested" | "user" | "confirmed";
  confidence?: number;
  dirty: boolean;
}
```

### State invariants

- A publication action is invalid while `dirty` is true.
- `selectedCandidateId` and `identificationAccepted` must come from a consistent
  candidate set.
- Assignments reference only the active series/season episode guide.
- Existing conflict snapshots and task revision are sent back unchanged.
- A preview failure cannot change assignment or publication state.
- A stale workspace response cannot overwrite a newer request.
- Browser refresh rebuilds from persisted state; unsaved drafts are local only and
  must show a `beforeunload` warning while dirty.

---

## 11. Required API work

## 11.1 Phase 1: one composed workspace response

Enrich the existing task endpoint:

```http
GET /api/v1/tv/matching/:id?view=workspace
```

or add:

```http
GET /api/v1/review/tv/:taskId
```

Recommended response shape:

```json
{
  "task": {
    "id": "job-123",
    "revision": "2026-11-01T...",
    "status": "awaiting-mapping",
    "staging": { "protected": true }
  },
  "identification": {
    "selectedCandidateId": "tmdb:1434",
    "seriesName": "Family Guy",
    "provider": "tmdb",
    "providerId": "1434",
    "year": 1999,
    "seasonNumber": 3,
    "discNumber": 2,
    "confidence": 0.92,
    "confidenceBand": "high",
    "reviewRequirement": "required",
    "accepted": false,
    "artwork": {
      "poster": "https://...",
      "backdrop": "https://...",
      "seasonPoster": "https://..."
    },
    "overview": "The Griffin family..."
  },
  "candidates": [],
  "evidence": {
    "summary": [],
    "details": [],
    "scoreComponents": {}
  },
  "tracks": [],
  "episodes": [],
  "conflicts": [],
  "completedDiscHistory": [],
  "capabilities": {
    "canPreview": true,
    "canBulkAssign": true,
    "canPublish": false,
    "requiresIdentificationConfirmation": false
  }
}
```

The service should compose existing records:

- `TvMatchingTask`
- `DiscRecovery`
- `TvProcessingPlan` or saved diagnostics
- provider episode guide
- conflict history and active conflict calculation

This removes the current client fan-out and repeated lookup logic.

## 11.2 Identification actions

Reuse the current completion endpoint:

```http
POST /api/v1/review/items/tv-matching-task:<id>/complete
```

with:

```json
{
  "identification": {
    "seriesName": "Family Guy",
    "provider": "tmdb",
    "providerId": "1434",
    "seasonNumber": 3,
    "discNumber": 2,
    "posterUrl": "https://...",
    "overview": "..."
  },
  "publish": "never"
}
```

Add one convenience endpoint for accepting AutoDisc's exact selected candidate:

```http
POST /api/v1/tv/matching/:id/identification/accept
```

Body:

```json
{ "revision": "2026-11-01T...", "candidateId": "tmdb:1434" }
```

The endpoint must:

- re-read and validate the candidate;
- reject stale revisions;
- persist no new score;
- reuse `saveIdentification`;
- return the refreshed workspace.

## 11.3 Assignment actions

Continue using the validated all-track assignment payload:

```http
POST /api/v1/review/items/tv-matching-task:<id>/complete
```

```json
{
  "assignments": [
    {
      "trackId": "0",
      "episodeNumbers": [1],
      "episodeTitles": ["The Thin White Line"]
    }
  ],
  "publish": "never"
}
```

For final publication, change `publish` to:

- `when-ready` for ordinary save-and-continue;
- `required` only after the confirmation screen.

No new per-track persistence endpoint is needed. Local instant corrections reduce
network round trips and preserve existing atomic validation.

## 11.4 Episode guide response

The workspace response should include full episode-card metadata:

```ts
interface ReviewEpisode {
  id: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  runtimeSeconds?: number;
  overview?: string;
  airDate?: string;
  thumbnailUrl?: string;
  assignedTrackId?: string;
  alternativeTrackIds?: string[];
}
```

The provider lookup should return `thumbnailUrl` when its source supports it.
If unavailable, show a title-first card rather than generating a placeholder
request.

## 11.5 Preview and thumbnail endpoints

Reuse:

```http
GET /api/v1/tv/matching/:id/preview/:trackId
```

Add:

```http
GET /api/v1/tv/matching/:id/thumbnail/:trackId
```

Requirements:

- same track-ID, task, path, symlink, and protected-directory checks as preview;
- lazy FFmpeg extraction from a deterministic seek time;
- cache as JPEG in the existing `.previews` directory;
- `Cache-Control: private, no-store`;
- explicit fallback status when a frame cannot be decoded.

The frontend must continue to preserve the staged source on all preview failures.

## 11.6 Settings

Extend the existing settings endpoint and patch validation with:

```ts
tvReviewHighConfidenceThreshold: number;
tvReviewMediumConfidenceThreshold: number;
tvReviewShowLowConfidenceAlternatives: boolean;
```

The current TV policy endpoint should return both engine constants and effective
UI thresholds:

```json
{
  "engineConfidenceBands": {
    "high": 0.9,
    "medium": 0.72
  },
  "reviewEntryThresholds": {
    "high": 0.9,
    "medium": 0.72
  }
}
```

They should not be represented as the same value if the user later configures a
more cautious UI.

## 11.7 Conflict revision token

Continue returning `task.updatedAt` and the exact displayed conflict snapshot.
The workspace API should name this value `revision` but preserve the current
optimistic-concurrency checks for conflict actions.

---

## 12. Database changes

## 12.1 Required structural migrations for phase 1

**None.**

The project stores settings as key/value JSON and stores plans, tasks, diagnostics,
artwork references, imported metadata, and assignments in serialized JSON. The
initial redesign needs no table rewrite.

Required application-model additions can be additive:

- new optional `AppSettings` fields;
- richer candidate artwork and episode thumbnail fields;
- optional UI-oriented summary fields computed when serving the workspace.

Do not persist CSS state, UI mode, expanded evidence, or selected tabs.

## 12.2 Recommended data additions without a schema migration

Add optional fields to serialized workspace/task sources:

```ts
interface ReviewArtwork {
  poster?: string;
  backdrop?: string;
  fanart?: string;
  seasonPoster?: string;
  episodeThumbnail?: string;
}

interface CandidateReviewSummary {
  evidenceSummary: string[];
  rejectionReason?: string;
  displaySource: string;
}
```

These values should be optional and normalized on read so older records continue
to render.

## 12.3 Optional later audit migration

If product requirements expand to a complete user-decision audit, add a
`tv_review_action_audit` table:

```sql
CREATE TABLE tv_review_action_audit (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  task_revision TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  candidate_id TEXT,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
```

This is deliberately deferred. Existing `tv_episode_feedback`, TV plan review
history, recovery updates, publication provenance, and conflict journals already
cover the safety-critical decisions. Adding a generic audit table in phase 1 would
increase complexity without improving the core flow.

---

## 13. Workflow diagrams

## 13.1 Identification and assignment

```mermaid
stateDiagram-v2
  [*] --> Analyzed
  Analyzed --> HighConfidence: score >= configured high
  Analyzed --> MediumConfidence: score >= configured medium
  Analyzed --> LowConfidence: below medium or hard blocker

  HighConfidence --> Assignment: open workspace with selection
  MediumConfidence --> CandidateDecision
  LowConfidence --> ManualSearch

  CandidateDecision --> Assignment: accept suggestion
  CandidateDecision --> CandidateChooser: choose alternative
  CandidateDecision --> ManualSearch: search
  CandidateChooser --> Assignment: save candidate
  ManualSearch --> Assignment: save candidate

  Assignment --> FinalReview: all tracks resolved
  Assignment --> Assignment: correction / preview / save progress
  Assignment --> ConflictResolution: conflict detected
  ConflictResolution --> Assignment: resolved
  FinalReview --> Publishing: confirm and publish
  FinalReview --> Assignment: return to corrections
  Publishing --> [*]
```

## 13.2 Assignment data flow

```mermaid
sequenceDiagram
  participant U as Reviewer
  participant W as Workspace
  participant A as Review API
  participant V as Validator
  participant R as Recovery/Task DB
  participant P as Publisher

  U->>W: Drag Episode 2 to Track 2
  W->>W: Update local draft and progress
  U->>W: Save progress
  W->>A: Completion with canonical assignments
  A->>V: Validate tracks, episodes, duplicates, identification
  V-->>A: Valid
  A->>R: Save assignments atomically
  R-->>A: Updated task and revision
  A-->>W: item + continuation:not-ready
  U->>W: Confirm & publish
  W->>A: Same assignments, publish:required
  A->>V: Revalidate task, conflicts, classification
  V-->>A: Publishable
  A->>P: Continue task
  A-->>W: continuation:started
```

## 13.3 Preview lifecycle

```mermaid
flowchart LR
  A[Expand track] --> B{Thumbnail cached?}
  B -->|Yes| C[Render track frame]
  B -->|No| D[GET thumbnail]
  D --> E{FFmpeg successful?}
  E -->|Yes| C
  E -->|No| F[Show safe fallback]
  C --> G[Click Preview]
  G --> H[GET cached/ranged MP4]
  H --> I[Inline video + seek strip]
  I --> J[Continue assigning episodes]
```

---

## 14. Migration strategy

## 14.1 Compatibility gates

- Keep every existing endpoint available.
- Keep existing TV plan and matching records readable.
- Keep movie, music, generic issue, cleanup, conflict, and deletion flows intact.
- Keep the legacy identification and recovery controls accessible.
- Do not remove `#page-tv-analysis`; move it under Advanced/Diagnostics if needed.
- Treat missing artwork, candidates, revision, descriptions, and thumbnails as
  optional.
- Maintain current conflict and replacement semantics.

## 14.2 Feature rollout

1. **Route and workspace shell**
   - Add hash route and focused workspace.
   - Keep old Review Centre renderers intact behind a feature flag.

2. **Read-only redesigned presentation**
   - Compose the workspace from existing endpoints.
   - Render hero, evidence, track cards, and episode cards.
   - Existing dialogs remain the write path.

3. **Assignment writes**
   - Wire local draft state to the shared completion endpoint.
   - Preserve the existing safety validation and publication modes.

4. **Identification shortcut**
   - Add high/medium/low entry behavior.
   - Keep manual search and recovery controls.

5. **Inline preview and thumbnails**
   - Move the preview player into the track card.
   - Add lazy thumbnail endpoint.

6. **Operational release**
   - Make the new workspace default.
   - Keep an `Open legacy review` link for one release.
   - Remove the old TV review renderer only after acceptance metrics and issue
     parity are established.

## 14.3 Feature flag

Use a local UI capability flag during rollout:

```ts
reviewCentreV3Enabled: boolean;
```

It may start in the generic settings table. The server must not use this flag to
skip validation or alter processing.

## 14.4 Legacy record normalization

Workspace adapters should normalize:

- absent confidence to `null`, never `0`;
- string scores to finite numeric scores where the existing adapter already
  supports them;
- bare string candidates to titled candidates;
- absent artwork to fallback layout;
- missing episode titles to episode-number labels;
- missing preview metadata to "unavailable";
- missing backdrop to poster blur or a neutral gradient, never a broken image.

---

## 15. Reusable existing components and behaviors

| Existing capability | Reuse in Review Centre 3.0 |
| --- | --- |
| `api()` request helper | All workspace calls |
| `notify()` | Global non-blocking failure/success messages |
| request-generation counters | Prevent stale task/search responses |
| `escapeHtml()` | Safe fallback HTML rendering |
| shared completion endpoint | Identification, assignment, and publish |
| TV metadata search | Medium/low candidate chooser |
| `tvEpisodeOptions()` | Normalize into episode cards |
| `renderTvEpisodeConflict()` | Extract logic into conflict panel |
| preview range endpoint | Inline player source |
| client frame capture | Optional thumbnail strip fallback |
| `.card`, badges, buttons, dialogs | Visual foundations, restyled |
| recovery editor | Advanced Recovery Drawer |
| forget/delete confirmations | Preserve without redesigning safety language |
| theme variables | Dark/light theme integration |
| TV validation evidence | "Why AutoDisc chose this" panel |
| episode feedback repository | Learn from confirmed/corrected decisions |

Components that should be extracted rather than reused in place:

- series hero from `renderTvMatchingTask()`;
- confidence/evidence layout from analysis cards;
- preview code from the global modal handlers;
- episode option construction from dropdown-specific rendering;
- drag/drop from recovery-only mapping.

---

## 16. Visual design system

## 16.1 Direction

**Plex/Jellyfin curation feel, not an internal console:**

- media-led hero with a real backdrop;
- compact technical facts beside the artwork;
- restrained cyan/blue primary accent;
- green only for confirmed evidence;
- amber for recommendation/correction;
- red only for real conflicts and destructive states;
- soft panel borders and elevation, with no "every section in a card" density;
- editorial typography for series titles;
- monospace only for fingerprints and technical evidence.

## 16.2 Suggested visual tokens

```css
--review-hero-overlay: linear-gradient(...);
--confidence-high: #52d38b;
--confidence-medium: #f0ba56;
--confidence-low: #ef7e7e;
--confidence-unknown: #8c98a8;
--match-confirmed: #4fd1a1;
--match-suggested: #65a9ff;
--relationship-warning: #f0ba56;
--artwork-radius: 12px;
--workspace-max-width: 1600px;
```

Use existing theme variables rather than introducing an independent color system.

## 16.3 Motion

Allowed:

- 120–180 ms hover/focus feedback;
- 180 ms inline preview expansion;
- subtle drag-target elevation;
- progress count updates.

Avoid:

- confidence animations;
- automatic carousel motion;
- parallax;
- transitions that alter the meaning or timing of review state.

Respect `prefers-reduced-motion`.

## 16.4 Accessibility

- visible keyboard focus throughout;
- `aria-live` for save, load, preview, and publication messages;
- descriptive poster/episode alt text;
- drag/drop parity through keyboard and buttons;
- episode cards operable as buttons;
- no confidence meaning communicated by color alone;
- dialog focus trapped only for destructive dialogs and final publish confirmation;
- inline preview controls accessible with standard keyboard commands.

---

## 17. Keyboard interaction

Recommended shortcuts while not typing:

| Key | Action |
| --- | --- |
| `J` / `K` | Next / previous track |
| `P` | Toggle inline preview for selected track |
| `A` | Assign selected episode |
| `C` | Clear selected track |
| `S` | Save progress |
| `Enter` | Accept focused high-confidence suggestion |
| `Esc` | Close preview or candidate chooser |
| `Ctrl+Z` | Undo local assignment change |
| `/` | Focus episode search |

Shortcuts must not override inputs, video controls, browser shortcuts, or dialogs.

---

## 18. Example mockups

## 18.1 High-confidence workspace

```text
╔══════════════════════════════════════════════════════════════════════════╗
║ FAMILY GUY                                                               ║
║ 1999 · TV Series                     HIGH CONFIDENCE                     ║
║ Season 3 · Disc 2 · 3 tracks                                  92%      ║
║                                                                          ║
║ ✓ “FAMILY_GUY_S3_D2” label  ✓ 3 episode-length tracks                   ║
║ ✓ Exact disc fingerprint seen before  ✓ Complete provider DVD order      ║
║                                                                          ║
║ [LOOKS CORRECT]                                  [CHOOSE DIFFERENT SHOW]║
╚══════════════════════════════════════════════════════════════════════════╝

╔ DISC TRACKS ═══════════════════════╦ SEASON 3 ══════════════════════════╗
║ [frame] TRACK 1  22:04             ║ [image] E01  The Thin White Line  ║
║ E01 · 95% · Provider DVD order     ║ 22:10                    ASSIGNED ║
║ [Preview] [Change] [Clear]         ║                                    ║
║                                    ║ [image] E02  Brian Does Hollywood ║
║ [frame] TRACK 2  22:12             ║ 22:17                    ASSIGNED ║
║ E02 · 94% · Provider DVD order     ║                                    ║
║ [Preview] [Change] [Clear]         ║ [image] E03  Mr. Griffin Goes... ║
║                                    ║ 22:01                    ASSIGNED ║
║ [frame] TRACK 3  21:58             ║                                    ║
║ E03 · 96% · Provider DVD order     ║                                    ║
╚════════════════════════════════════╩════════════════════════════════════╝
             3 matched · 0 unmatched                 [Review & publish]
```

## 18.2 Medium-confidence chooser

```text
╔══════════════════════════════════════════════════════════════════════════╗
║ AUTODISC SUGGESTS                                           78% · MEDIUM ║
║ [POSTER]  FAMILY GUY (1999)                                               ║
║           Strong: disc label + 3 episode-length tracks                    ║
║           Caveat: no exact fingerprint history                           ║
║                                                                          ║
║ [ACCEPT SUGGESTION]   [CHOOSE ALTERNATIVE]   [SEARCH MANUALLY]           ║
╠══════════════════════════════════════════════════════════════════════════╣
║ Alternatives:                                                            ║
║ [poster] American Dad (2005) 18%  [poster] Cleveland Show (2009) 9%     ║
╚══════════════════════════════════════════════════════════════════════════╝
```

## 18.3 Inline preview and assignment

```text
┌ TRACK 2 ──────────────────────────────────────────────────────────────────┐
│ [▶ PLAYER --------------------------------------------------------------] │
│ [00:07] [00:18] [00:31] [00:40]                                          │
│ Runtime 22:12 · Preview 00:45 · 720×480 · 1.4 GB                         │
│                                                                           │
│ Current: S03E02 · Brian Does Hollywood                         94%       │
│ [Looks right] [Choose different episode] [Mark as bonus]                 │
└───────────────────────────────────────────────────────────────────────────┘
```

---

## 19. Step-by-step implementation plan

## Phase 0 — establish baseline and metrics

1. Instrument the existing flow:
   - time from review open to first assignment;
   - identification dialog opens per review;
   - number of saves;
   - candidate replacements;
   - publication blockers;
   - preview use and failures.
2. Capture baseline screenshots at common viewport sizes.
3. Define representative fixtures for:
   - high confidence with complete assignments;
   - medium confidence with alternatives;
   - low confidence;
   - multipart episode;
   - duplicate/alternate;
   - bonus/commentary;
   - conflict;
   - missing artwork/provider outage;
   - stale revision.

**Exit criteria:** the baseline flow and each safety branch are reproducible in
tests.

## Phase 1 — frontend module boundaries

1. Extract `api`, escape, notices, request counters, and review state helpers from
   the current global script into review-specific ES modules.
2. Add hash routing for workspace deep links.
3. Add queue tabs while preserving old endpoints and behavior.
4. Add a read-only workspace shell behind `reviewCentreV3Enabled`.

**Exit criteria:** old and new review screens coexist; no write behavior changes.

## Phase 2 — workspace API

1. Build a workspace composer from current task, recovery, plan, guide, and conflict
   data.
2. Add normalized candidate, evidence, artwork, episode, track, and capability
   fields.
3. Add candidate revision semantics.
4. Add optional episode thumbnail and backdrop fields.
5. Preserve legacy endpoint response shapes.

**Exit criteria:** the browser makes one request to load a complete TV workspace.

## Phase 3 — hero and confidence routing

1. Build the series hero and artwork fallback.
2. Add confidence badge and evidence chip renderer.
3. Add high/medium/low route selection.
4. Add the one-click **Looks Correct** acceptance endpoint.
5. Keep **Choose Different Series**, manual search, and raw recovery visible.

**Exit criteria:** high confidence never lands in an empty search state; low
confidence remains safe and manual.

## Phase 4 — assignment board

1. Add track and episode card components.
2. Add local draft state and instant progress updates.
3. Prepopulate supported engine assignments.
4. Add drag/drop, click-to-assign, manual numbers, multipart tracks, and undo.
5. Add bulk sequence preview and apply.
6. Connect save progress and final publish to existing completion validation.

**Exit criteria:** a normal three-track disc can be reviewed and published with
one identification acknowledgement plus one final confirmation when every
suggestion is accepted.

## Phase 5 — inline preview and artwork

1. Extract the existing preview player into `InlinePreview`.
2. Keep range-loading and safe server checks.
3. Add lazy track thumbnail endpoint and fallback.
4. Render provider episode thumbnails where available.
5. Add backdrop and season-poster preference with neutral fallbacks.

**Exit criteria:** preview playback and assignment occur in the same viewport;
preview failure never blocks or corrupts assignments.

## Phase 6 — migration and cleanup

1. Enable Review Centre 3.0 by default.
2. Keep a clearly labeled legacy escape hatch for one release.
3. Compare acceptance, correction, and issue metrics with the baseline.
4. Remove duplicated TV renderers only after parity is proven.
5. Move technical diagnostics permanently under Advanced.

**Exit criteria:** all TV matching, conflict, recovery, deletion, and publish
behaviors pass through the new UI without route-specific regressions.

---

## 20. Validation and acceptance criteria

## 20.1 Functional

- [ ] High-confidence TV reviews open in assignment mode.
- [ ] Medium-confidence reviews show the best candidate selected and alternatives.
- [ ] Low-confidence reviews open manual search.
- [ ] Manual search remains available in all confidence bands.
- [ ] Existing series, season, and disc values can be changed independently.
- [ ] Track suggestions use only existing assignment candidates.
- [ ] Drag/drop, one-click assignment, bulk assignment, and manual entry produce
      the same validated payload.
- [ ] Up to three episodes per track remain supported.
- [ ] Bonus, commentary, duplicate, alternate, and special-feature states cannot
      silently become ordinary episodes.
- [ ] The inline player uses the existing safe preview endpoint.
- [ ] Publish still requires canonical validation, conflict checks, and an explicit
      final action.
- [ ] Stale task/conflict revisions are rejected.
- [ ] All current delete, forget, recovery, and conflict actions remain reachable.

## 20.2 UX

- [ ] A supported high-confidence three-track disc requires no search.
- [ ] The user can accept a correct series in one click.
- [ ] All prefilled matches are visible without opening diagnostic sections.
- [ ] A correction requires no more than two interactions after selecting the
      track.
- [ ] The user can preview a track while the episode list remains visible.
- [ ] The primary button label changes to reflect save vs. publish.
- [ ] Missing artwork and metadata never produce broken layouts.
- [ ] Keyboard and mobile users have equivalent assignment paths.

## 20.3 Target click budget

For the most common case:

```text
Current: identify/search/select/confirm/open matching/review/save
Target:  looks correct → review assignments → confirm & publish
```

Three to four interactions is the target. A conflict, ambiguity, or provider
failure appropriately adds interactions.

## 20.4 Testing matrix

- light and dark themes;
- 1366×768, 1920×1080, tablet, and mobile;
- no poster/backdrop/episode art;
- provider timeout and search failure;
- all assignment confidence bands;
- duplicate episode suggestion across tracks;
- multipart track;
- all/unmatched/partial/confirmed task states;
- active job queues publication;
- stale task revision;
- changed conflict snapshot;
- preview generation failure;
- range seek;
- unsaved draft navigation;
- old records with sparse or legacy candidate data.

---

## 21. Performance and reliability

- Load the queue and workspace independently.
- Cache provider episode guides for the current series/season using the existing
  metadata cache where possible.
- Lazy-load track thumbnails and previews.
- Avoid capturing frames from every video on initial render.
- Pause hidden or off-screen video elements.
- Keep the workspace request bounded; do not return raw provider audit payloads.
- Use existing request IDs/abort controllers for stale search and review requests.
- Do not optimistic-confirm publication.
- Retain localized retry actions rather than forcing a full page reload.

---

## 22. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| High-confidence identification is visually interpreted as certainty | Label scores as ranked confidence and show caveats/evidence; keep explicit acceptance |
| Auto-filled assignments discourage scrutiny | Show source and confidence on every suggestion; final summary names suggestions vs. corrections |
| Artwork requests increase latency/privacy exposure | Lazy-load and use allowed provider hosts; degrade cleanly |
| Preview generation consumes disk/CPU | Cache one 45-second low-resolution preview per track; generate thumbnails lazily |
| Drag/drop is unreliable on touch devices | Click/tap assignment is equally complete; never make drag/drop exclusive |
| A larger workspace duplicates business logic | Compose the response server-side and reuse existing validators |
| Users lose unsaved work | Dirty-state warning, explicit save status, no navigation away without notice |
| Legacy records lack new fields | Optional normalization and fallback renderers |
| Review UI changes outpace conflict safety | Roll out read-only shell before write actions; retain old escape hatch |

---

## 23. Definition of done

Review Centre 3.0 is complete when a non-technical user can:

1. insert a normal TV disc;
2. open one TV review;
3. immediately recognize AutoDisc's selected series from artwork and concise
   evidence;
4. start with accurate episode suggestions already present;
5. preview a track inline while choosing an episode;
6. correct a mapping in one or two interactions;
7. confirm all assignments once;
8. understand why a warning or conflict blocks publication;
9. reach manual search/recovery at any point; and
10. never encounter a flow that bypasses the existing publication and conflict
    validation.

The finished screen should feel like a media-curation workspace. Diagnostics remain
available, but they no longer define the primary user experience.
