import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, formatTime } from "../api";
import type { Album, PlaylistEntryInput, Song, Track } from "../api";
import type { Offline } from "../hooks/useOffline";
import type { Player } from "../hooks/usePlayer";
import { ALL_MUSIC_COLLECTION_ID, formatBytes, progressPercent } from "../offlineLogic";
import { entryFromSong } from "../playlistLogic";
import {
  downloadSelection,
  isSongSaved,
  searchSongs,
  sortSongs,
} from "../songsLogic";
import type { SongSort, SortDirection } from "../songsLogic";
import { Art, seedFromId } from "./Art";
import { Icon } from "./Icon";
import { Empty, Modal, TitleBlock } from "./ui";
import { iconButton, outline, solid } from "../styles";

const SORTS: { value: SongSort; label: string }[] = [
  { value: "title", label: "Title" },
  { value: "artist", label: "Artist" },
  { value: "album", label: "Album" },
  { value: "dateAdded", label: "Date added" },
];

function SongCover({ song }: { song: Song }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [song.coverUrl]);
  if (song.coverUrl && !failed) {
    return (
      <img
        src={song.coverUrl}
        alt=""
        className="block h-full w-full object-cover"
        onError={() => setFailed(true)}
      />
    );
  }
  return <Art n={seedFromId(song.albumId)} />;
}

/** Every song once (PLAN-V2 Phase 1): a song that sits on several
 * albums appears here once, under the first album it was added with,
 * and stays in every album's track list. */
export function AllMusic({
  albums,
  search,
  setSearch,
  player,
  offline,
  notify,
  addToPlaylist,
}: {
  albums: Album[];
  search: string;
  setSearch: (value: string) => void;
  player: Player;
  offline: Offline;
  notify: (message: string) => void;
  addToPlaylist: (entries: PlaylistEntryInput[], label: string) => void;
}) {
  const [songs, setSongs] = useState<Song[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<SongSort>("title");
  const [direction, setDirection] = useState<SortDirection>("asc");
  const [confirmAll, setConfirmAll] = useState(false);
  const inFlight = useRef<Promise<void> | null>(null);

  const reload = useCallback(() => {
    if (inFlight.current) return inFlight.current;
    const run = (async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await api.songs();
        setSongs(data.songs);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Could not load your songs.",
        );
      } finally {
        setLoading(false);
      }
    })();
    inFlight.current = run;
    void run.finally(() => {
      if (inFlight.current === run) inFlight.current = null;
    });
    return run;
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const visible = useMemo(
    () => sortSongs(searchSongs(songs, search), sort, direction),
    [songs, search, sort, direction],
  );
  const selection = useMemo(
    () =>
      downloadSelection(visible, offline.savedTrackIds, offline.savedSongKeys),
    [visible, offline.savedSongKeys, offline.savedTrackIds],
  );
  const allMusicCollection = offline.collectionById.get(ALL_MUSIC_COLLECTION_ID);
  const allClaimed =
    visible.length > 0 &&
    visible.every((song) => allMusicCollection?.songKeys.includes(song.key));
  const saving = offline.progress["all-music"] ?? null;
  const percent = saving ? progressPercent(saving.done, saving.total) : null;

  const queueAlbum = useCallback(
    (list: Song[]): Album => ({
      id: "all-music",
      title: "All music",
      artist: "",
      albumArtist: "",
      year: "",
      genre: "",
      trackCount: list.length,
      addedAt: "",
      coverUrl: list[0]?.coverUrl ?? null,
      tracks: list.map(
        (song, index): Track => ({
          id: song.trackId,
          title: song.title,
          artist: song.artist,
          albumId: song.albumId,
          disc: 1,
          track: index + 1,
          duration: song.duration,
          streamUrl: song.streamUrl,
          coverUrl: song.coverUrl,
          songKey: song.key,
        }),
      ),
    }),
    [],
  );

  function playAll() {
    if (!visible.length) return;
    player.setShuffle(false);
    player.playAlbum(queueAlbum(visible), 0, { kind: "all-music" });
  }

  function shuffleAll() {
    if (!visible.length) return;
    player.setShuffle(true);
    const index = Math.floor(Math.random() * visible.length);
    player.playAlbum(queueAlbum(visible), index, { kind: "all-music" });
  }

  function chooseSort(next: SongSort) {
    if (next === sort) {
      setDirection((value) => (value === "asc" ? "desc" : "asc"));
    } else {
      setSort(next);
      // Newest first reads naturally for date added; A-Z for the rest.
      setDirection(next === "dateAdded" ? "desc" : "asc");
    }
  }

  async function downloadAll() {
    setConfirmAll(false);
    await offline.saveSongs(selection.songs, albums);
  }

  return (
    <>
      <TitleBlock
        title="All music"
        sub="Every song once, even if it sits on more than one album."
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex min-h-11 min-w-52 flex-1 items-center gap-2.5 rounded-xl border border-line bg-base px-3 text-muted focus-within:border-lime/60 sm:max-w-[360px]">
          <Icon name="search" size={18} />
          <input
            aria-label="Search all music"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, artist, album..."
            className="min-w-0 flex-1 self-stretch text-sm text-ink outline-none! placeholder:text-muted"
          />
          {search && (
            <button
              aria-label="Clear search"
              onClick={() => setSearch("")}
              className="grid size-11 shrink-0 place-items-center rounded-md"
            >
              <Icon name="close" size={16} />
            </button>
          )}
        </div>
        <button className={solid} disabled={!visible.length} onClick={playAll}>
          <Icon name="play" size={17} /> Play all
        </button>
        <button
          className={outline}
          disabled={!visible.length}
          onClick={shuffleAll}
          aria-pressed={player.shuffle}
        >
          <Icon name="shuffle" size={17} /> Shuffle
        </button>
        <button
          className={outline}
          disabled={Boolean(saving) || (selection.count === 0 && allClaimed)}
          onClick={() => setConfirmAll(true)}
        >
          <Icon name={selection.count === 0 && allClaimed ? "check" : "download"} size={17} />
          {saving
            ? `Saving ${saving.done}/${saving.total}… ${percent}%`
            : selection.count === 0
              ? allClaimed
                ? "All saved on device"
                : visible.length
                  ? "Save all to device"
                  : "Download all"
              : `Download all (${selection.count})`}
        </button>
      </div>
      {saving && (
        <div className="mb-4 max-w-md">
          <div
            className="h-1.5 overflow-hidden rounded-full bg-white/10"
            role="progressbar"
            aria-valuenow={percent ?? 0}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Saving songs to device"
          >
            <div className="h-full bg-lime transition-all" style={{ width: `${percent}%` }} />
          </div>
          <p className="mt-1.5 text-sm text-muted">
            {saving.currentTitle ? `${saving.currentTitle} · ` : ""}
            {formatBytes(saving.bytes)} so far
          </p>
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Sort songs">
        <span className="flex items-center gap-1.5 text-sm font-bold text-muted">
          <Icon name="sort" size={16} /> Sort
        </span>
        {SORTS.map((item) => {
          const active = sort === item.value;
          return (
            <button
              key={item.value}
              onClick={() => chooseSort(item.value)}
              aria-pressed={active}
              aria-label={
                active
                  ? `Sort by ${item.label}, currently ${direction === "asc" ? "ascending" : "descending"}; press to reverse`
                  : `Sort by ${item.label}`
              }
              className={`inline-flex min-h-11 items-center gap-1 rounded-xl border px-3 text-sm font-semibold ${
                active
                  ? "border-lime/50 bg-lime/10 text-lime"
                  : "border-line bg-panel text-muted hover:text-ink"
              }`}
            >
              {item.label}
              {active && (
                <Icon name={direction === "asc" ? "up" : "down"} size={14} />
              )}
            </button>
          );
        })}
        <span className="rounded-md border border-line px-2 py-0.5 text-xs font-bold text-muted">
          {visible.length} {visible.length === 1 ? "song" : "songs"}
        </span>
      </div>
      {error ? (
        <Empty
          icon="alert"
          title="Songs could not be loaded"
          detail={error}
          action={
            <button className={outline} onClick={() => void reload()}>
              Try again
            </button>
          }
        />
      ) : loading && songs.length === 0 ? (
        <Empty icon="music" title="Loading your songs…" detail="Reading songs from your home PC." />
      ) : songs.length === 0 ? (
        <Empty
          icon="music"
          title="No songs yet"
          detail="Albums downloaded by songfetch will appear here, one row per song."
        />
      ) : visible.length === 0 ? (
        <Empty
          icon="search"
          title="No songs found"
          detail="Try another title, artist, or album name."
          action={
            <button className={outline} onClick={() => setSearch("")}>
              Clear search
            </button>
          }
        />
      ) : (
        <div className="rounded-xl border border-line bg-panel">
          {visible.map((song, index) => {
            const saved = isSongSaved(
              song,
              offline.savedTrackIds,
              offline.savedSongKeys,
            );
            const active =
              player.queue?.album.id === "all-music" &&
              player.track?.id === song.trackId;
            return (
              <div
                key={song.key}
                className="flex min-w-0 items-center gap-1 border-b border-line px-1 last:border-0 sm:gap-3 sm:px-3"
              >
                <button
                  onClick={() => player.playAlbum(queueAlbum(visible), index, { kind: "all-music" })}
                  aria-label={`${active && player.playing ? "Pause" : "Play"} ${song.title}`}
                  className={iconButton}
                >
                  <Icon
                    name={active && player.playing ? "pause" : active ? "wave" : "play"}
                    size={17}
                  />
                </button>
                <span className="block size-11 shrink-0 overflow-hidden rounded-lg">
                  <SongCover song={song} />
                </span>
                <div className="min-w-0 flex-1 py-2">
                  <div className={`break-words text-sm font-bold ${active ? "text-lime" : ""}`}>
                    {song.title}
                  </div>
                  <div className="truncate text-sm text-muted">
                    {song.artist}
                    <span className="px-1.5">·</span>
                    {song.album}
                    {song.occurrences > 1 && (
                      <span> · on {song.occurrences} albums</span>
                    )}
                    {saved && <span className="text-lime"> · Saved offline</span>}
                  </div>
                </div>
                <span className="pr-1 text-sm tabular-nums text-muted sm:pr-0">
                  {formatTime(song.duration)}
                </span>
                <button
                  className={iconButton}
                  title="Add to playlist"
                  aria-label={`Add ${song.title} to a playlist`}
                  onClick={() => addToPlaylist([entryFromSong(song)], `“${song.title}”`)}
                >
                  <Icon name="playlist" size={18} />
                </button>
                <button
                  className={`${iconButton} ${saved ? "!text-lime" : ""}`}
                  disabled={Boolean(saving)}
                  title={
                    saved
                      ? allMusicCollection?.songKeys.includes(song.key)
                        ? "Saved offline"
                        : "Saved offline — press to keep for All music"
                      : "Download to device"
                  }
                  aria-label={
                    saved
                      ? `${song.title} saved offline`
                      : `Download ${song.title} to device`
                  }
                  onClick={() => {
                    if (saved && allMusicCollection?.songKeys.includes(song.key)) {
                      notify("Already saved on this device.");
                      return;
                    }
                    void offline.saveSongs([song], albums);
                  }}
                >
                  <Icon name={saved ? "check" : "download"} size={18} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {confirmAll && (
        <Modal title="Download to this device?" close={() => setConfirmAll(false)}>
          <p className="text-sm text-muted">
            {selection.count > 0
              ? `${selection.count} ${selection.count === 1 ? "song" : "songs"} not yet on this device, about ${formatBytes(selection.bytes)}. Songs already saved are skipped, and each song is stored once.`
              : "Every song is already on this device. This keeps them saved for All music, so removing an album or playlist download will not take them away."}
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button className={outline} onClick={() => setConfirmAll(false)}>
              Cancel
            </button>
            <button className={solid} onClick={() => void downloadAll()}>
              <Icon name="download" size={17} />{" "}
              {selection.count > 0 ? `Download ${selection.count}` : "Save all"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
