import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, formatTime } from "../api";
import type {
  Playlist,
  PlaylistEntryInput,
  RepeatMode,
  Song,
} from "../api";
import type { Offline } from "../hooks/useOffline";
import type { Player } from "../hooks/usePlayer";
import type { Playlists as PlaylistsState } from "../hooks/usePlaylists";
import { formatBytes, playlistCollectionId, progressPercent, savedEntryCount } from "../offlineLogic";
import {
  entryFromSong,
  isSnapshotSynced,
  playlistDownloadSelection,
  playlistQueue,
} from "../playlistLogic";
import { searchSongs } from "../songsLogic";
import { Art, seedFromId } from "./Art";
import { ImportPlaylist } from "./ImportPlaylist";
import { Icon } from "./Icon";
import { Empty, Modal, TitleBlock } from "./ui";
import { field, iconButton, outline, solid } from "../styles";

function formatDuration(seconds: number): string {
  if (seconds < 3600) return formatTime(seconds);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return `${hours}h ${minutes}m`;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** Add songs to a playlist (from All music, an album, or the library),
 * or create a new playlist for them. */
export function AddToPlaylist({
  state,
  entries,
  label,
  close,
  notify,
}: {
  state: PlaylistsState;
  entries: PlaylistEntryInput[];
  label: string;
  close: () => void;
  notify: (message: string) => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  async function add(playlist: Playlist) {
    if (busy) return;
    setBusy(playlist.id);
    try {
      await state.addEntries(playlist.id, entries);
      notify(
        entries.length === 1
          ? `Added to “${playlist.name}”.`
          : `${entries.length} songs added to “${playlist.name}”.`,
      );
      close();
    } catch (err) {
      notify(errorMessage(err, "Could not add to the playlist."));
      setBusy(null);
    }
  }

  async function createAndAdd() {
    if (busy || !name.trim()) return;
    setBusy("new");
    try {
      const playlist = await state.create(name.trim());
      await state.addEntries(playlist.id, entries);
      notify(`Created “${playlist.name}” and added ${label}.`);
      close();
    } catch (err) {
      notify(errorMessage(err, "Could not create the playlist."));
      setBusy(null);
    }
  }

  return (
    <Modal title="Add to playlist" close={close}>
      <p className="mb-3 text-sm text-muted">
        {entries.length === 1 ? label : `${entries.length} songs from ${label}`}
      </p>
      {state.error ? (
        <div className="rounded-xl border border-line bg-panel p-3 text-sm">
          <p className="text-muted">Playlists could not be loaded: {state.error}</p>
          <button
            className={`${outline} mt-3`}
            onClick={() => void state.reload().catch(() => undefined)}
          >
            Try again
          </button>
        </div>
      ) : state.playlists.length === 0 ? (
        <p className="text-sm text-muted">
          No playlists yet. Create your first one below.
        </p>
      ) : (
        <div className="max-h-[45dvh] space-y-1 overflow-auto">
          {state.playlists.map((playlist) => (
            <button
              key={playlist.id}
              disabled={Boolean(busy)}
              onClick={() => void add(playlist)}
              className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-line bg-panel px-3 text-left hover:bg-white/5"
            >
              <span className="text-lime">
                <Icon name="playlist" size={18} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-bold">{playlist.name}</span>
                <span className="block text-sm text-muted">
                  {playlist.songCount} {playlist.songCount === 1 ? "song" : "songs"}
                </span>
              </span>
              {busy === playlist.id && <span className="text-sm text-muted">Adding…</span>}
            </button>
          ))}
        </div>
      )}
      <div className="mt-4 flex gap-2">
        <input
          aria-label="New playlist name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void createAndAdd();
          }}
          placeholder="New playlist name"
          maxLength={80}
          className={field}
        />
        <button
          className={`${solid} shrink-0`}
          disabled={!name.trim() || Boolean(busy)}
          onClick={() => void createAndAdd()}
        >
          <Icon name="plus" size={17} /> Create
        </button>
      </div>
    </Modal>
  );
}

function SettingsCard({ state }: { state: PlaylistsState }) {
  const { settings, updateSettings } = state;
  const toggle = (
    label: string,
    detail: string,
    value: boolean,
    change: (next: boolean) => void,
  ) => (
    <button
      aria-pressed={value}
      onClick={() => change(!value)}
      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-line bg-panel px-3 py-2 text-left"
    >
      <span className="min-w-0">
        <span className="block text-sm font-bold">{label}</span>
        <span className="block text-sm text-muted">{detail}</span>
      </span>
      <span
        className={`shrink-0 rounded-md px-2 py-1 text-xs font-bold ${value ? "bg-lime/10 text-lime" : "bg-white/8 text-muted"}`}
      >
        {value ? "On" : "Off"}
      </span>
    </button>
  );
  const repeats: { value: RepeatMode; label: string }[] = [
    { value: "off", label: "Off" },
    { value: "playlist", label: "Playlist" },
    { value: "one", label: "One song" },
  ];
  return (
    <section aria-label="Player settings" className="mb-5 rounded-2xl border border-line bg-panel p-3 sm:p-4">
      <h2 className="mb-1 font-display text-lg font-extrabold">Player settings</h2>
      <p className="mb-3 text-sm text-muted">
        Saved on your home PC, shared between phone and desktop.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {toggle(
          "Auto-continue playlists",
          "When a playlist ends, continue with the next one in your list.",
          settings.autoContinue,
          (next) => updateSettings({ autoContinue: next }),
        )}
        {toggle(
          "Shuffle",
          "Random order, without repeating until every song has played.",
          settings.shuffle,
          (next) => updateSettings({ shuffle: next }),
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="text-sm font-bold">Repeat</span>
        <div className="flex rounded-xl border border-line bg-base p-1" role="group" aria-label="Repeat mode">
          {repeats.map((item) => (
            <button
              key={item.value}
              aria-pressed={settings.repeat === item.value}
              onClick={() => updateSettings({ repeat: item.value })}
              className={`min-h-11 rounded-lg px-3 text-sm font-semibold ${settings.repeat === item.value ? "bg-lime/10 text-lime" : "text-muted hover:text-ink"}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Playlists({
  state,
  player,
  offline,
  notify,
  goDownloads,
  discoverImport,
  onImportBack,
}: {
  state: PlaylistsState;
  player: Player;
  offline: Offline;
  notify: (message: string) => void;
  goDownloads: () => void;
  /** A Discover suggestion to open in the import preview (Phase 6). */
  discoverImport?: { url: string; nonce: number } | null;
  /** Back from a Discover-opened import returns to Discover. */
  onImportBack?: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameName, setRenameName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDownload, setConfirmDownload] = useState(false);
  const [confirmRemoveDownload, setConfirmRemoveDownload] = useState(false);
  const [picker, setPicker] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importRequest, setImportRequest] = useState<{
    url: string;
    nonce: number;
  } | null>(null);
  // A Discover pick lands here: open the Phase 4 import preview with
  // that playlist link prefilled (nonce makes repeat picks reopen).
  const discoverNonce = discoverImport?.nonce;
  useEffect(() => {
    if (discoverImport && discoverNonce !== undefined) {
      setImportRequest(discoverImport);
      setImporting(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discoverNonce]);
  const [busy, setBusy] = useState(false);

  const playlist =
    state.playlists.find((p) => p.id === selectedId) ?? null;
  const playlistIndex = playlist
    ? state.playlists.findIndex((p) => p.id === playlist.id)
    : -1;

  const play = useCallback(
    (target: Playlist, entryIndex?: number) => {
      const { album, skipped, queueIndexByEntry } = playlistQueue(target);
      if (!album.tracks.length) {
        notify(
          target.songCount === 0
            ? `“${target.name}” is empty. Add songs first.`
            : `Nothing in “${target.name}” is downloaded yet.`,
        );
        return;
      }
      const index =
        entryIndex !== undefined
          ? queueIndexByEntry.get(entryIndex)
          : 0;
      if (index === undefined) {
        notify("That song is not downloaded yet, so it cannot play.");
        return;
      }
      player.playAlbum(album, index, {
        kind: "playlist",
        playlistId: target.id,
        playlistName: target.name,
      });
      if (skipped > 0) {
        notify(
          `${skipped} ${skipped === 1 ? "song is" : "songs are"} not downloaded yet and will be skipped.`,
        );
      }
    },
    [notify, player],
  );

  async function run(action: () => Promise<void>, fallback: string) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      notify(errorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  if (importing) {
    return (
      <ImportPlaylist
        key={importRequest?.nonce ?? "manual"}
        initialUrl={importRequest?.url ?? ""}
        autoPreview={importRequest !== null}
        close={() => {
          setImporting(false);
          setImportRequest(null);
        }}
        onBack={
          importRequest
            ? () => {
                setImporting(false);
                setImportRequest(null);
                onImportBack?.();
              }
            : undefined
        }
        notify={notify}
        goDownloads={goDownloads}
        onImported={(result) => {
          // Reload so the new playlist (with unfinished songs keeping
          // their place) is in the list; "View playlist" opens it.
          void state
            .reload()
            .then(() => setSelectedId(result.playlist.id))
            .catch(() => undefined);
        }}
      />
    );
  }

  if (!playlist) {
    return (
      <>
        <TitleBlock
          title="Playlists"
          sub="Your lists, in order. When one ends, the next one continues."
        />
        <SettingsCard state={state} />
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <button
            className={solid}
            onClick={() => {
              setNewName("");
              setCreating(true);
            }}
          >
            <Icon name="plus" size={17} /> New playlist
          </button>
          <button
            className={outline}
            onClick={() => {
              setImportRequest(null);
              setImporting(true);
            }}
          >
            <Icon name="download" size={17} /> Import from YouTube
          </button>
          <span className="rounded-md border border-line px-2 py-0.5 text-xs font-bold text-muted">
            {state.playlists.length}{" "}
            {state.playlists.length === 1 ? "playlist" : "playlists"}
          </span>
        </div>
        {state.error ? (
          <Empty
            icon="alert"
            title="Playlists could not be loaded"
            detail={state.error}
            action={
              <button
                className={outline}
                onClick={() => void state.reload().catch(() => undefined)}
              >
                Try again
              </button>
            }
          />
        ) : state.loading && !state.loaded ? (
          <Empty icon="playlist" title="Loading playlists…" detail="Reading playlists from your home PC." />
        ) : state.playlists.length === 0 ? (
          <Empty
            icon="playlist"
            title="No playlists yet"
            detail="Create a playlist, then add songs from All music or any album."
            action={
              <button className={solid} onClick={() => setCreating(true)}>
                <Icon name="plus" size={17} /> New playlist
              </button>
            }
          />
        ) : (
          <div className="rounded-xl border border-line bg-panel">
            {state.playlists.map((item, index) => {
              const collection = offline.collectionById.get(
                playlistCollectionId(item.id),
              );
              const savedCount = collection
                ? savedEntryCount(collection, offline.identityKeys)
                : 0;
              const active =
                player.queue?.playlistId === item.id &&
                player.queue.kind === "playlist";
              return (
                <div
                  key={item.id}
                  className="flex min-w-0 items-center gap-1 border-b border-line px-1 last:border-0 sm:gap-3 sm:px-3"
                >
                  <button
                    onClick={() => play(item)}
                    disabled={item.availableCount === 0}
                    aria-label={
                      item.availableCount === 0
                        ? `${item.name} has nothing downloaded to play`
                        : `${active && player.playing ? "Pause" : "Play"} ${item.name}`
                    }
                    title={
                      item.availableCount === 0
                        ? "Nothing downloaded to play yet"
                        : `Play ${item.name}`
                    }
                    className={`${iconButton} disabled:opacity-40`}
                  >
                    <Icon
                      name={active && player.playing ? "pause" : active ? "wave" : "play"}
                      size={17}
                    />
                  </button>
                  <span className="hidden w-7 shrink-0 text-right text-sm tabular-nums text-muted sm:block">
                    {index + 1}
                  </span>
                  <button
                    onClick={() => {
                      setSelectedId(item.id);
                      window.scrollTo(0, 0);
                    }}
                    className="min-w-0 flex-1 rounded-lg py-2.5 text-left"
                    aria-label={`Open playlist ${item.name}`}
                  >
                    <span className={`block truncate text-sm font-bold ${active ? "text-lime" : ""}`}>
                      {item.name}
                    </span>
                    <span className="block truncate text-sm text-muted">
                      {item.songCount} {item.songCount === 1 ? "song" : "songs"}
                      {item.availableCount < item.songCount &&
                        ` · ${item.songCount - item.availableCount} not downloaded yet`}
                      {item.duration > 0 && ` · ${formatDuration(item.duration)}`}
                      {collection &&
                        ` · Saved offline (${savedCount}/${collection.entries.length})`}
                    </span>
                  </button>
                  <span className="pr-1 text-muted sm:pr-0">
                    <Icon name="right" size={17} />
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {creating && (
          <Modal title="New playlist" close={() => setCreating(false)}>
            <label className="block text-sm font-bold" htmlFor="playlist-name">
              Name
            </label>
            <input
              id="playlist-name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && newName.trim()) {
                  void run(async () => {
                    const created = await state.create(newName.trim());
                    setCreating(false);
                    setSelectedId(created.id);
                  }, "Could not create the playlist.");
                }
              }}
              placeholder="e.g. Road trip"
              maxLength={80}
              autoFocus
              className={`${field} mt-2`}
            />
            <div className="mt-5 flex justify-end gap-2">
              <button className={outline} onClick={() => setCreating(false)}>
                Cancel
              </button>
              <button
                className={solid}
                disabled={!newName.trim() || busy}
                onClick={() =>
                  void run(async () => {
                    const created = await state.create(newName.trim());
                    setCreating(false);
                    setSelectedId(created.id);
                  }, "Could not create the playlist.")
                }
              >
                Create playlist
              </button>
            </div>
          </Modal>
        )}
      </>
    );
  }

  const collection = offline.collectionById.get(playlistCollectionId(playlist.id));
  const selection = playlistDownloadSelection(
    playlist,
    offline.savedTrackIds,
    offline.savedSongKeys,
  );
  const synced = collection
    ? isSnapshotSynced(
        collection.entries.map((entry) => entry.key),
        playlist,
      )
    : false;
  const saving = offline.progress[playlistCollectionId(playlist.id)] ?? null;
  const savingPercent = saving
    ? progressPercent(saving.done, saving.total)
    : null;
  const downloadDone = Boolean(collection) && synced && selection.count === 0;
  const savedCount = collection
    ? savedEntryCount(collection, offline.identityKeys)
    : 0;

  return (
    <>
      <button
        onClick={() => setSelectedId(null)}
        className="mb-4 inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-bold text-muted hover:text-ink"
      >
        <Icon name="back" size={17} /> Back to playlists
      </button>
      <div className="mb-6 rounded-2xl border border-line bg-panel p-4 sm:p-6">
        <p className="text-sm font-bold text-lime">
          Playlist {playlistIndex + 1} of {state.playlists.length}
        </p>
        <h1 className="break-words font-display text-4xl font-extrabold tracking-[-.055em] sm:text-5xl">
          {playlist.name}
        </h1>
        <p className="mt-2 text-sm text-muted">
          {playlist.songCount} {playlist.songCount === 1 ? "song" : "songs"}
          {playlist.availableCount < playlist.songCount &&
            ` · ${playlist.songCount - playlist.availableCount} not downloaded yet (skipped when playing)`}
          {playlist.duration > 0 && ` · ${formatDuration(playlist.duration)}`}
          {collection &&
            ` · Saved offline (${savedCount}/${collection.entries.length})`}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            className={solid}
            disabled={playlist.availableCount === 0}
            title={
              playlist.availableCount === 0
                ? "Nothing downloaded to play yet"
                : `Play ${playlist.name}`
            }
            onClick={() => play(playlist)}
          >
            <Icon name="play" size={17} /> Play playlist
          </button>
          <button className={outline} onClick={() => setPicker(true)}>
            <Icon name="plus" size={17} /> Add songs
          </button>
          <button
            className={outline}
            disabled={Boolean(saving) || downloadDone || playlist.songCount === 0}
            title={
              playlist.songCount === 0
                ? "Add songs before downloading"
                : downloadDone
                  ? "This playlist is saved on this device"
                  : "Download this playlist to this device"
            }
            onClick={() => setConfirmDownload(true)}
          >
            <Icon name={downloadDone ? "check" : "download"} size={17} />
            {saving
              ? `Saving ${saving.done}/${saving.total}… ${savingPercent}%`
              : downloadDone
                ? "Saved offline"
                : collection
                  ? "Update download"
                  : "Download playlist"}
          </button>
          {collection && !saving && (
            <button
              className={outline}
              onClick={() => setConfirmRemoveDownload(true)}
            >
              <Icon name="trash" size={17} /> Remove download
            </button>
          )}
          <button
            className={outline}
            onClick={() => {
              setRenameName(playlist.name);
              setRenaming(true);
            }}
          >
            <Icon name="edit" size={17} /> Rename
          </button>
          <button className={outline} onClick={() => setConfirmDelete(true)}>
            <Icon name="trash" size={17} /> Delete
          </button>
        </div>
        {saving && (
          <div className="mt-3 max-w-md">
            <div
              className="h-1.5 overflow-hidden rounded-full bg-white/10"
              role="progressbar"
              aria-valuenow={savingPercent ?? 0}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Downloading ${playlist.name} to device`}
            >
              <div className="h-full bg-lime transition-all" style={{ width: `${savingPercent}%` }} />
            </div>
            <p className="mt-1.5 text-sm text-muted">
              {saving.currentTitle ? `${saving.currentTitle} · ` : ""}
              {formatBytes(saving.bytes)} so far
            </p>
          </div>
        )}
        {playlist.availableCount === 0 && playlist.songCount > 0 && (
          <p className="mt-3 text-sm text-muted">
            None of these songs is in your library yet. They keep their
            place here and will play once downloaded.
          </p>
        )}
      </div>

      {playlist.entries.length === 0 ? (
        <Empty
          icon="playlist"
          title="This playlist is empty"
          detail="Add songs from your library, or use “Add to playlist” on any album or song."
          action={
            <button className={solid} onClick={() => setPicker(true)}>
              <Icon name="plus" size={17} /> Add songs
            </button>
          }
        />
      ) : (
        <div className="rounded-xl border border-line bg-panel">
          {playlist.entries.map((entry, index) => {
            const active =
              player.queue?.kind === "playlist" &&
              player.queue.playlistId === playlist.id &&
              player.track?.songKey === entry.key;
            const savedOffline = offline.identityKeys.has(entry.key);
            return (
              <div
                key={`${entry.key}-${index}`}
                className="flex min-w-0 items-center gap-1 border-b border-line px-1 last:border-0 sm:gap-2 sm:px-3"
              >
                <button
                  onClick={() => play(playlist, index)}
                  disabled={!entry.available}
                  aria-label={
                    entry.available
                      ? `${active && player.playing ? "Pause" : "Play"} ${entry.title}`
                      : `${entry.title} is not downloaded yet`
                  }
                  title={entry.available ? `Play ${entry.title}` : "Not downloaded yet"}
                  className={`${iconButton} disabled:opacity-40`}
                >
                  <Icon
                    name={active && player.playing ? "pause" : active ? "wave" : "play"}
                    size={17}
                  />
                </button>
                <span className="hidden w-7 shrink-0 text-right text-sm tabular-nums text-muted sm:block">
                  {index + 1}
                </span>
                <span className="block size-11 shrink-0 overflow-hidden rounded-lg">
                  {entry.song?.coverUrl ? (
                    <img src={entry.song.coverUrl} alt="" className="block h-full w-full object-cover" />
                  ) : (
                    <Art n={seedFromId(entry.key)} />
                  )}
                </span>
                <div className="min-w-0 flex-1 py-2">
                  <div className={`break-words text-sm font-bold ${active ? "text-lime" : ""}`}>
                    {entry.title}
                  </div>
                  <div className="truncate text-sm text-muted">
                    {entry.artist || "Unknown artist"}
                    {entry.song && (
                      <>
                        <span className="px-1.5">·</span>
                        {entry.song.album}
                      </>
                    )}
                    {!entry.available && (
                      <span className="text-amber-300"> · Not downloaded yet</span>
                    )}
                    {savedOffline && <span className="text-lime"> · Saved offline</span>}
                  </div>
                </div>
                <span className="hidden pr-1 text-sm tabular-nums text-muted sm:block">
                  {entry.song ? formatTime(entry.song.duration) : ""}
                </span>
                <button
                  className={iconButton}
                  disabled={busy || index === 0}
                  aria-label={`Move ${entry.title} up`}
                  title="Move up"
                  onClick={() =>
                    void run(
                      async () => {
                        await state.moveEntry(playlist.id, index, index - 1);
                      },
                      "Could not move the song.",
                    )
                  }
                >
                  <Icon name="up" size={17} />
                </button>
                <button
                  className={iconButton}
                  disabled={busy || index === playlist.entries.length - 1}
                  aria-label={`Move ${entry.title} down`}
                  title="Move down"
                  onClick={() =>
                    void run(
                      async () => {
                        await state.moveEntry(playlist.id, index, index + 1);
                      },
                      "Could not move the song.",
                    )
                  }
                >
                  <Icon name="down" size={17} />
                </button>
                <button
                  className={iconButton}
                  disabled={busy}
                  aria-label={`Remove ${entry.title} from playlist`}
                  title="Remove from playlist"
                  onClick={() =>
                    void run(async () => {
                      await state.removeEntry(playlist.id, index);
                      notify(`Removed “${entry.title}” from “${playlist.name}”.`);
                    }, "Could not remove the song.")
                  }
                >
                  <Icon name="close" size={17} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {picker && (
        <SongPicker
          playlist={playlist}
          close={() => setPicker(false)}
          add={async (song) => {
            await state.addEntries(playlist.id, [entryFromSong(song)]);
            notify(`Added “${song.title}” to “${playlist.name}”.`);
          }}
          notify={notify}
        />
      )}
      {renaming && (
        <Modal title="Rename playlist" close={() => setRenaming(false)}>
          <label className="block text-sm font-bold" htmlFor="rename-playlist">
            Name
          </label>
          <input
            id="rename-playlist"
            value={renameName}
            onChange={(e) => setRenameName(e.target.value)}
            maxLength={80}
            autoFocus
            className={`${field} mt-2`}
          />
          <div className="mt-5 flex justify-end gap-2">
            <button className={outline} onClick={() => setRenaming(false)}>
              Cancel
            </button>
            <button
              className={solid}
              disabled={!renameName.trim() || busy}
              onClick={() =>
                void run(async () => {
                  await state.rename(playlist.id, renameName.trim());
                  setRenaming(false);
                }, "Could not rename the playlist.")
              }
            >
              Rename
            </button>
          </div>
        </Modal>
      )}
      {confirmDelete && (
        <Modal title="Delete playlist?" close={() => setConfirmDelete(false)}>
          <p className="text-sm text-muted">
            Delete “{playlist.name}”? No music is deleted — the songs stay
            in your library, and anything saved on this device stays until
            you remove the download.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button className={outline} onClick={() => setConfirmDelete(false)}>
              Cancel
            </button>
            <button
              className={solid}
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await state.remove(playlist.id);
                  setConfirmDelete(false);
                  setSelectedId(null);
                  notify(`Deleted “${playlist.name}”. No music was deleted.`);
                }, "Could not delete the playlist.")
              }
            >
              Delete playlist
            </button>
          </div>
        </Modal>
      )}
      {confirmDownload && (
        <Modal title="Download playlist to this device?" close={() => setConfirmDownload(false)}>
          <p className="text-sm text-muted">
            {selection.count > 0
              ? `${selection.count} ${selection.count === 1 ? "song" : "songs"} not yet on this device, about ${formatBytes(selection.bytes)}.`
              : "Every available song is already on this device; this keeps them for this playlist."}
            {selection.alreadySaved > 0 &&
              ` ${selection.alreadySaved} already saved ${selection.alreadySaved === 1 ? "song is" : "songs are"} not downloaded again.`}
            {selection.unavailable > 0 &&
              ` ${selection.unavailable} ${selection.unavailable === 1 ? "song is" : "songs are"} not in your library yet and cannot download.`}{" "}
            Each song is stored once, even if several playlists use it.
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button className={outline} onClick={() => setConfirmDownload(false)}>
              Cancel
            </button>
            <button
              className={solid}
              onClick={() => {
                setConfirmDownload(false);
                void offline.savePlaylist(playlist, playlistIndex);
              }}
            >
              <Icon name="download" size={17} />
              {selection.count > 0 ? `Download ${selection.count}` : "Save playlist"}
            </button>
          </div>
        </Modal>
      )}
      {confirmRemoveDownload && collection && (
        <Modal title="Remove download?" close={() => setConfirmRemoveDownload(false)}>
          <p className="text-sm text-muted">
            Remove the “{playlist.name}” download from this device? Songs
            that another saved album, playlist or All-music save still
            needs will stay on the device. The playlist itself is not
            deleted.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button className={outline} onClick={() => setConfirmRemoveDownload(false)}>
              Cancel
            </button>
            <button
              className={solid}
              onClick={() => {
                setConfirmRemoveDownload(false);
                if (
                  player.queue?.kind === "offline-playlist" &&
                  player.queue.playlistId === playlist.id
                ) {
                  player.stop();
                }
                void offline.removeCollection(collection);
              }}
            >
              Remove download
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

function SongPicker({
  playlist,
  close,
  add,
  notify,
}: {
  playlist: Playlist;
  close: () => void;
  add: (song: Song) => Promise<void>;
  notify: (message: string) => void;
}) {
  const [songs, setSongs] = useState<Song[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const inFlight = useRef(false);

  const reload = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    setError(null);
    try {
      const data = await api.songs();
      setSongs(data.songs);
    } catch (err) {
      setError(errorMessage(err, "Could not load your songs."));
    } finally {
      setLoading(false);
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const visible = useMemo(() => searchSongs(songs, search), [songs, search]);
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of playlist.entries) {
      map.set(entry.key, (map.get(entry.key) ?? 0) + 1);
    }
    return map;
  }, [playlist.entries]);

  return (
    <Modal title={`Add songs to “${playlist.name}”`} close={close}>
      <div className="mb-3 flex min-h-11 items-center gap-2.5 rounded-xl border border-line bg-base px-3 text-muted focus-within:border-lime/60">
        <Icon name="search" size={18} />
        <input
          aria-label="Search songs to add"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search title, artist, album..."
          autoFocus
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
      {error ? (
        <div className="text-sm">
          <p className="text-muted">{error}</p>
          <button className={`${outline} mt-3`} onClick={() => void reload()}>
            Try again
          </button>
        </div>
      ) : loading ? (
        <p className="text-sm text-muted">Loading your songs…</p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-muted">
          {songs.length === 0
            ? "No songs in your library yet."
            : "No songs match that search."}
        </p>
      ) : (
        <div className="max-h-[50dvh] space-y-1 overflow-auto">
          {visible.map((song) => {
            const count = counts.get(song.key) ?? 0;
            return (
              <div
                key={song.key}
                className="flex min-w-0 items-center gap-2 rounded-xl border border-line bg-panel px-2 py-1.5"
              >
                <span className="block size-10 shrink-0 overflow-hidden rounded-lg">
                  {song.coverUrl ? (
                    <img src={song.coverUrl} alt="" className="block h-full w-full object-cover" />
                  ) : (
                    <Art n={seedFromId(song.albumId)} />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold">{song.title}</div>
                  <div className="truncate text-sm text-muted">
                    {song.artist} · {song.album}
                    {count > 0 && (
                      <span className="text-lime">
                        {" "}
                        · in playlist{count > 1 ? ` ×${count}` : ""}
                      </span>
                    )}
                  </div>
                </div>
                <span className="hidden text-sm tabular-nums text-muted sm:block">
                  {formatTime(song.duration)}
                </span>
                <button
                  className={outline}
                  disabled={adding === song.key}
                  aria-label={`Add ${song.title} to ${playlist.name}`}
                  onClick={() => {
                    setAdding(song.key);
                    void add(song)
                      .catch((err) =>
                        notify(errorMessage(err, "Could not add the song.")),
                      )
                      .finally(() => setAdding(null));
                  }}
                >
                  <Icon name="plus" size={16} /> Add
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="mt-4 flex justify-end">
        <button className={solid} onClick={close}>
          Done
        </button>
      </div>
    </Modal>
  );
}
