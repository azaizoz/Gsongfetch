import { createTimeout } from "./timeout";

export type Track = {
  id: string;
  title: string;
  artist: string;
  albumId: string;
  disc: number;
  track: number;
  duration: number;
  streamUrl: string;
  coverUrl: string | null;
  /** Stable song identity across album copies (PLAN-V2 Phase 1). */
  songKey?: string;
  /** "stream" = from the home PC (default); "blob" = saved on this device. */
  source?: "stream" | "blob";
};

export type Album = {
  id: string;
  title: string;
  artist: string;
  albumArtist: string;
  year: string;
  genre: string;
  trackCount: number;
  addedAt: string;
  coverUrl: string | null;
  tracks: Track[];
};

/** One deduped song from /api/songs: representative fields come from
 * the first album it was added with; it still appears in every album's
 * track list. */
export type Song = {
  key: string;
  title: string;
  artist: string;
  album: string;
  albumId: string;
  trackId: string;
  streamUrl: string;
  coverUrl: string | null;
  duration: number;
  dateAdded: string;
  occurrences: number;
  albums: { id: string; title: string }[];
  occurrenceTrackIds: string[];
  size: number;
};

export type SongsResponse = { songs: Song[]; count: number };

/** Player settings, persisted on the home PC so phone and desktop
 * share them (PLAN-V2 Phase 3). */
export type RepeatMode = "off" | "playlist" | "one";
export type PlayerSettings = {
  autoContinue: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
};
export const DEFAULT_SETTINGS: PlayerSettings = {
  autoContinue: true,
  shuffle: false,
  repeat: "off",
};

/** One playlist entry: a song key plus a title/artist snapshot. An
 * entry whose song is not in the library yet (available=false) keeps
 * its place and appears when the song arrives (Phase 4). */
export type PlaylistEntry = {
  key: string;
  title: string;
  artist: string;
  available: boolean;
  song: Song | null;
};

export type Playlist = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  entries: PlaylistEntry[];
  songCount: number;
  availableCount: number;
  duration: number;
  size: number;
};

export type PlaylistsResponse = {
  playlists: Playlist[];
  settings: PlayerSettings;
};

/** What the client sends to add songs: key + snapshot, never files. */
export type PlaylistEntryInput = {
  key: string;
  title?: string;
  artist?: string;
};

export type LibraryResponse = {
  albums: Album[];
  featuredAlbumId: string | null;
};

export type StatusResponse = {
  ok: boolean;
  authenticated: boolean;
  queueBusy: boolean;
  version: string;
  csrfToken: string;
};

export class ApiError extends Error {
  status: number;
  /** True when the request was aborted by our own timeout: the server
   * never answered, which is NOT the same as "session invalid". */
  timedOut: boolean;
  constructor(status: number, message: string, timedOut = false) {
    super(message);
    this.status = status;
    this.timedOut = timedOut;
  }
}

let csrfToken = "";

/** Every API request is bounded: a server that accepts the connection
 * but never answers (Tailscale up, PC asleep) must fail fast instead
 * of hanging the UI. Timeouts per call site below. */
async function request<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = 8000,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  if (init.method && init.method !== "GET" && csrfToken) {
    headers.set("X-CSRF-Token", csrfToken);
  }
  const timeout = createTimeout(timeoutMs);
  try {
    const response = await fetch(path, {
      ...init,
      headers,
      credentials: "same-origin",
      signal: timeout.signal,
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (typeof data.csrfToken === "string") csrfToken = data.csrfToken;
    if (!response.ok) {
      throw new ApiError(
        response.status,
        typeof data.error === "string" ? data.error : `Request failed (${response.status})`,
      );
    }
    return data as T;
  } catch (err) {
    if (timeout.timedOut) {
      throw new ApiError(0, "Your home PC could not be reached.", true);
    }
    throw err;
  } finally {
    timeout.clear();
  }
}

export const api = {
  genre: (trackId: string) =>
    request<{ genre: string }>(`/api/genre/${encodeURIComponent(trackId)}`),
  // Hard bound 15s; App applies a 3s soft bound for the UI and keeps
  // listening, so a late "session invalid" answer still reaches login.
  status: () => request<StatusResponse>("/api/status", {}, 15000),
  login: (password: string) =>
    request<{ ok: boolean; authenticated: boolean; csrfToken: string }>(
      "/api/login",
      { method: "POST", body: JSON.stringify({ password }) },
      8000,
    ),
  logout: () =>
    request<{ ok: boolean; authenticated: boolean; csrfToken: string }>(
      "/api/logout",
      { method: "POST", body: JSON.stringify({}) },
      8000,
    ),
  library: () => request<LibraryResponse>("/api/library", {}, 8000),
  songs: () => request<SongsResponse>("/api/songs", {}, 8000),
  // Preview does a live Deezer lookup server-side, so it gets longer —
  // but still bounded.
  preview: (data: AlbumRequest) =>
    request<Preview>(
      "/api/preview",
      { method: "POST", body: JSON.stringify(data) },
      20000,
    ),
  jobs: () => request<JobsResponse>("/api/jobs", {}, 5000),
  // Creating a job also does the Deezer lookup server-side.
  createJob: (data: AlbumRequest) =>
    request<{ job: Job }>(
      "/api/jobs",
      { method: "POST", body: JSON.stringify(data) },
      20000,
    ),
  // Single song (PLAN-V2 Phase 2): search is one bounded Deezer call
  // server-side; preview/create re-fetch the track + album.
  songSearch: (data: SongSearchRequest) =>
    request<SongSearchResponse>(
      "/api/song-search",
      { method: "POST", body: JSON.stringify(data) },
      20000,
    ),
  songPreview: (dzId: number) =>
    request<SongPreview>(
      "/api/song-preview",
      { method: "POST", body: JSON.stringify({ dzId }) },
      25000,
    ),
  createSongJob: (dzId: number) =>
    request<{ job: Job }>(
      "/api/song-jobs",
      { method: "POST", body: JSON.stringify({ dzId }) },
      25000,
    ),
  retryJob: (id: string) =>
    request<{ job: Job }>(
      `/api/jobs/${encodeURIComponent(id)}/retry`,
      { method: "POST", body: JSON.stringify({}) },
      8000,
    ),
  // Artist job control (PLAN-V2 Phase 5): pause/cancel land between
  // batches; resume continues a held request.
  pauseJob: (id: string) =>
    request<{ job: Job }>(
      `/api/jobs/${encodeURIComponent(id)}/pause`,
      { method: "POST", body: JSON.stringify({}) },
      8000,
    ),
  resumeJob: (id: string) =>
    request<{ job: Job }>(
      `/api/jobs/${encodeURIComponent(id)}/resume`,
      { method: "POST", body: JSON.stringify({}) },
      8000,
    ),
  cancelJob: (id: string) =>
    request<{ job: Job }>(
      `/api/jobs/${encodeURIComponent(id)}/cancel`,
      { method: "POST", body: JSON.stringify({}) },
      8000,
    ),
  // All songs of an artist (PLAN-V2 Phase 5): search is one bounded
  // Deezer call; preview reads the whole discography server-side and
  // confirm re-reads it, so both get long but bounded timeouts.
  artistSearch: (query: string) =>
    request<ArtistSearchResponse>(
      "/api/artist-search",
      { method: "POST", body: JSON.stringify({ query }) },
      20000,
    ),
  artistPreview: (dzId: number) =>
    request<ArtistPreview>(
      "/api/artist-preview",
      { method: "POST", body: JSON.stringify({ dzId }) },
      180000,
    ),
  createArtistJob: (dzId: number, releaseIds: number[]) =>
    request<ArtistJobResponse>(
      "/api/artist-jobs",
      { method: "POST", body: JSON.stringify({ dzId, releaseIds }) },
      180000,
    ),
  review: () => request<ReviewResponse>("/api/review", {}, 8000),
  reviewAction: (id: string, action: "keep" | "delete") =>
    request<{ ok: boolean; id: string; action: string }>(
      `/api/review/${encodeURIComponent(id)}`,
      { method: "POST", body: JSON.stringify({ action }) },
      8000,
    ),
  // Playlists + player settings (PLAN-V2 Phase 3).
  playlists: () => request<PlaylistsResponse>("/api/playlists", {}, 8000),
  createPlaylist: (name: string) =>
    request<{ playlist: Playlist }>(
      "/api/playlists",
      { method: "POST", body: JSON.stringify({ name }) },
      8000,
    ),
  renamePlaylist: (id: string, name: string) =>
    request<{ playlist: Playlist }>(
      `/api/playlists/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify({ name }) },
      8000,
    ),
  deletePlaylist: (id: string) =>
    request<{ ok: boolean; id: string }>(
      `/api/playlists/${encodeURIComponent(id)}`,
      { method: "DELETE", body: JSON.stringify({}) },
      8000,
    ),
  addPlaylistEntries: (id: string, entries: PlaylistEntryInput[]) =>
    request<{ playlist: Playlist; added: number }>(
      `/api/playlists/${encodeURIComponent(id)}/entries`,
      { method: "POST", body: JSON.stringify({ entries }) },
      8000,
    ),
  removePlaylistEntry: (id: string, index: number) =>
    request<{ playlist: Playlist }>(
      `/api/playlists/${encodeURIComponent(id)}/entries/${index}`,
      { method: "DELETE", body: JSON.stringify({}) },
      8000,
    ),
  movePlaylistEntry: (id: string, from: number, to: number) =>
    request<{ playlist: Playlist }>(
      `/api/playlists/${encodeURIComponent(id)}/move`,
      { method: "POST", body: JSON.stringify({ from, to }) },
      8000,
    ),
  updatePlayerSettings: (settings: Partial<PlayerSettings>) =>
    request<{ settings: PlayerSettings }>(
      "/api/player-settings",
      { method: "PATCH", body: JSON.stringify(settings) },
      8000,
    ),
  // Import a YouTube playlist (PLAN-V2 Phase 4): preview reads the
  // playlist with yt-dlp and matches every song on Deezer server-side,
  // so it gets a long but bounded timeout. Preview writes nothing;
  // confirm creates the playlist and queues the missing songs.
  importPreview: (url: string) =>
    request<ImportPreview>(
      "/api/import/preview",
      { method: "POST", body: JSON.stringify({ url }) },
      240000,
    ),
  importConfirm: (data: ImportConfirmRequest) =>
    request<ImportConfirmResponse>(
      "/api/import/confirm",
      { method: "POST", body: JSON.stringify(data) },
      120000,
    ),
  // Discover (PLAN-V2 Phase 6): cached loads are fast; a refresh
  // searches YouTube per library artist server-side, so it gets a
  // long but bounded timeout. Failure is an honest empty response,
  // never a broken app.
  discover: (refresh = false) =>
    request<DiscoverResponse>(
      refresh ? "/api/discover?refresh=1" : "/api/discover",
      {},
      90000,
    ),
};

export const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
};

export type PreviewTrack = {
  title: string;
  artist: string;
  disc: number;
  track: number;
  duration: number;
};

export type Preview = {
  found: boolean;
  check: boolean;
  artist: string;
  album: string;
  requestedArtist: string;
  requestedAlbum: string;
  year: string;
  genre: string;
  coverUrl: string | null;
  tracks: PreviewTrack[];
  trackCount: number;
  droppedCount: number;
  alreadyQueued: number;
  alreadyOwned: number;
  estimatedSizeMb: number;
  warnings: string[];
};

export type SongSearchRequest = {
  artist: string;
  title: string;
};

export type SongSearchResult = {
  dzId: number;
  title: string;
  artist: string;
  album: string;
  albumId: number | null;
  duration: number;
  coverUrl: string | null;
  /** Already in the library by song key: shown, never re-downloaded. */
  alreadyOwned: boolean;
  ownedAlbum: string | null;
  alreadyQueued: boolean;
};

export type SongSearchResponse = {
  results: SongSearchResult[];
  count: number;
};

/** Same shape as the album Preview, plus the picked song itself. */
export type SongPreview = Preview & {
  kind: "song";
  dzId: number;
  title: string;
  albumArtist: string;
  duration: number;
};

export type AlbumRequest = {
  artist: string;
  album: string;
  year: string;
  genre: string;
};

export type JobState =
  | "queued"
  | "running"
  | "busy"
  | "paused"
  | "failed"
  | "done"
  /** Artist job held by the user between batches (Phase 5). */
  | "held"
  /** Artist job cancelled by the user; downloaded songs stay. */
  | "cancelled";

export type JobTrack = {
  id: string;
  title: string;
  artist: string;
  disc: number;
  track: number;
  duration: number;
  status: "waiting" | "downloaded" | "done" | "nomatch" | "error" | "review";
};

/** Why YouTube stopped a download. */
export type Block = {
  kind: "bot" | "rate" | "forbidden" | "unknown";
  when: string;
  /** Rate limits only: when resuming is likely to work. */
  retryAt: string | null;
  /** True while the home PC is still retrying by itself. */
  waiting: boolean;
  cookiesPath: string;
  hasCookies: boolean;
};

export type Job = {
  block?: Block | null;
  id: string;
  /** Absent on jobs saved before single songs existed (= album). */
  kind?: "album" | "song" | "import" | "artist";
  /** Song title, only for kind "song". */
  title?: string;
  artist: string;
  album: string;
  year: string;
  genre: string;
  coverUrl: string | null;
  matchedArtist: string | null;
  matchedAlbum: string | null;
  batches: string[];
  state: JobState;
  displayState: JobState | "done_with_errors";
  hasErrors: boolean;
  errorCount: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  retryCount: number;
  note: string | null;
  /** Artist jobs only (Phase 5). */
  artistId?: number;
  releaseCount?: number;
  totalSongs?: number;
  estimatedSizeMb?: number;
  chunkSize?: number;
  nextBatch?: number;
  batchCount?: number;
  completedBatches?: number;
  pauseRequested?: boolean;
  cancelRequested?: boolean;
  progress: {
    total: number;
    ok: number;
    nomatch: number;
    error: number;
    todo: number;
    verifiedOk: number;
    verifiedReview: number;
    verifiedBad: number;
    percent: number;
    currentSong: string | null;
    tracks: JobTrack[];
  };
};

export type JobsResponse = { jobs: Job[]; activeJobs: number };

export type ReviewItem = {
  id: string;
  title: string;
  artist: string;
  albumArtist: string;
  album: string;
  year: string;
  genre: string;
  disc: number;
  track: number;
  duration: number;
  batch: string | null;
  coverUrl: string | null;
  streamUrl: string;
  reason: string;
  reasons: {
    soundErr: number | null;
    verifyState: string | null;
    videoTitle: string | null;
    channel: string | null;
    lengthDiffSec: number | null;
    expectedDuration: number | null;
    summary: string;
  };
};

export type ReviewResponse = { items: ReviewItem[]; count: number };

/** Import a YouTube playlist (PLAN-V2 Phase 4). */
export type ImportStatus = "owned" | "matched" | "doubtful" | "notfound";

export type ImportCandidate = {
  dzId: number;
  title: string;
  artist: string;
  album: string;
  duration: number;
  coverUrl: string | null;
  alreadyQueued: boolean;
};

export type ImportEntry = {
  index: number;
  title: string;
  artist: string;
  duration: number;
  status: ImportStatus;
  reason: string | null;
  match: ImportCandidate | null;
  candidates: ImportCandidate[];
  ownedAlbum: string | null;
};

export type ImportPreview = {
  previewId: string;
  name: string;
  truncated: boolean;
  maxEntries: number;
  entries: ImportEntry[];
  counts: Record<ImportStatus, number>;
  total: number;
};

export type ImportSelection = { index: number; dzId?: number };

export type ImportConfirmRequest = {
  previewId: string;
  name?: string;
  selections: ImportSelection[];
};

export type ImportConfirmResponse = {
  playlist: Playlist;
  job: Job | null;
  counts: {
    selected: number;
    alreadyHave: number;
    alreadyQueued: number;
    downloading: number;
  };
};

/** All songs of an artist (PLAN-V2 Phase 5). */
export type ArtistSearchResult = {
  dzId: number;
  name: string;
  pictureUrl: string | null;
  albumCount: number;
  fanCount: number;
};

export type ArtistSearchResponse = {
  results: ArtistSearchResult[];
  count: number;
};

export type ArtistTrackStatus = "new" | "owned" | "queued";

export type ArtistTrack = {
  dzId: number;
  title: string;
  artist: string;
  duration: number;
  track: number;
  disc: number;
  status: ArtistTrackStatus;
  /** Dedupe key: the same song across editions shares one key. */
  key: string;
};

export type ArtistRelease = {
  dzId: number;
  title: string;
  kind: "album" | "ep" | "single" | "compilation" | "live" | "other";
  defaultSelected: boolean;
  year: string;
  releaseDate: string;
  coverUrl: string | null;
  trackCount: number;
  uniqueCount: number;
  alreadyHave: number;
  alreadyQueued: number;
  newCount: number;
  estimatedSizeMb: number;
  unavailable: boolean;
  tracks: ArtistTrack[];
};

export type ArtistPreview = {
  artist: {
    dzId: number;
    name: string;
    pictureUrl: string | null;
    albumCount: number;
  };
  releases: ArtistRelease[];
  releaseCount: number;
  truncated: boolean;
  freeDiskBytes: number;
  freeDiskMb: number;
  defaultTotals: {
    songs: number;
    alreadyHave: number;
    alreadyQueued: number;
    duplicates: number;
    estimatedBytes: number;
    estimatedSizeMb: number;
  };
  fitsDisk: boolean;
  warnings: string[];
};

/** Discover suggestions (PLAN-V2 Phase 6): public YouTube playlists
 * for library artists. Picking one opens the Phase 4 import preview;
 * nothing downloads by itself. */
export type DiscoverSuggestion = {
  artist: string;
  title: string;
  playlistId: string;
  url: string;
  count: number | null;
  uploader: string | null;
};

export type DiscoverGroup = {
  artist: string;
  suggestions: DiscoverSuggestion[];
};

export type DiscoverResponse = {
  available: boolean;
  stale: boolean;
  reason: "no_artists" | "unavailable" | null;
  fetchedAt: string | null;
  artists: string[];
  groups: DiscoverGroup[];
  total: number;
};

export type ArtistJobResponse = {
  job: Job;
  counts: {
    selectedReleases: number;
    downloading: number;
    alreadyHave: number;
    alreadyQueued: number;
    duplicatesSkipped: number;
  };
};
