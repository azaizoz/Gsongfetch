import { useEffect, useState } from "react";
import { formatBytes, savedEntryCount } from "../offlineLogic";
import type { SavedCollection, SavedCollectionEntry } from "../offlineLogic";
import type { Offline as OfflineState } from "../hooks/useOffline";
import type { Player } from "../hooks/usePlayer";
import { Art, seedFromId } from "./Art";
import { Icon } from "./Icon";
import { Empty, Modal, TitleBlock } from "./ui";
import { iconButton, outline, solid } from "../styles";

function CollectionCover({
  albumId,
  seed,
  offline,
}: {
  albumId: string | null;
  seed: string;
  offline: OfflineState;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (albumId) {
      void offline.coverUrl(albumId).then((value) => {
        if (!cancelled) setUrl(value);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [albumId, offline]);
  if (url) return <img src={url} alt="" className="block h-full w-full object-cover" />;
  return <Art n={seedFromId(seed)} />;
}

export function Offline({
  offline,
  player,
  online,
  browseLibrary,
}: {
  offline: OfflineState;
  player: Player;
  online: boolean;
  browseLibrary: () => void;
}) {
  const [confirm, setConfirm] = useState<{
    title: string;
    text: string;
    actionLabel: string;
    run: () => void;
  } | null>(null);

  const playlists = offline.collections
    .filter((c) => c.kind === "playlist")
    .sort(
      (a, b) =>
        (a.order ?? Number.MAX_SAFE_INTEGER) -
          (b.order ?? Number.MAX_SAFE_INTEGER) ||
        a.updatedAt.localeCompare(b.updatedAt),
    );
  const allMusic = offline.collections.filter((c) => c.kind === "all-music");
  const albums = offline.collections
    .filter((c) => c.kind === "album")
    .sort((a, b) => a.title.localeCompare(b.title));
  const sections = [...playlists, ...allMusic, ...albums];
  const { usage, quota, persisted } = offline.storage;

  const trackFor = (entry: SavedCollectionEntry) =>
    offline.tracks.find(
      (t) => t.songKey === entry.key || `track:${t.id}` === entry.key,
    );

  async function play(collection: SavedCollection, entryIndex?: number) {
    const { album, queueIndexByEntry } =
      await offline.playableCollection(collection);
    if (album.tracks.length === 0) return;
    const index =
      entryIndex !== undefined ? queueIndexByEntry.get(entryIndex) : 0;
    if (index === undefined) return;
    player.playAlbum(album, index, {
      kind: collection.kind === "playlist" ? "offline-playlist" : "album",
      playlistId: collection.playlistId,
      playlistName:
        collection.kind === "playlist" ? collection.title : undefined,
    });
  }

  function removeCollection(collection: SavedCollection) {
    setConfirm({
      title: "Confirm removal",
      text:
        collection.kind === "playlist"
          ? `Remove the “${collection.title}” download from this device? Songs another saved album, playlist or All-music save still needs will stay. The playlist itself is not deleted.`
          : `Remove “${collection.title}” from this device? Songs another saved playlist or album still needs will stay. It remains in your library.`,
      actionLabel: "Remove",
      run: () => {
        if (
          player.track?.source === "blob" &&
          ((collection.kind === "playlist" &&
            player.queue?.kind === "offline-playlist" &&
            player.queue.playlistId === collection.playlistId) ||
            player.queue?.album.id === collection.id)
        ) {
          player.stop();
        }
        void offline.removeCollection(collection);
      },
    });
  }

  function removeEntry(
    collection: SavedCollection,
    entry: SavedCollectionEntry,
  ) {
    const shared = offline.collections.some(
      (other) =>
        other.id !== collection.id && other.songKeys.includes(entry.key),
    );
    setConfirm({
      title: "Confirm removal",
      text: shared
        ? `Remove “${entry.title}” from saved “${collection.title}”? Another saved album or playlist still needs it, so the audio stays on this device.`
        : `Remove “${entry.title}” from this device? It will stay in your library.`,
      actionLabel: "Remove",
      run: () => {
        if (
          player.track?.source === "blob" &&
          player.track.songKey === entry.key &&
          !shared
        ) {
          player.stop();
        }
        void offline.removeFromCollection(collection, entry);
      },
    });
  }

  function section(collection: SavedCollection) {
    const savedCount = savedEntryCount(collection, offline.identityKeys);
    const unsaved = collection.entries.length - savedCount;
    const firstSaved = collection.entries
      .map((entry) => trackFor(entry))
      .find(Boolean);
    const coverAlbumId =
      collection.albumId ?? firstSaved?.albumId ?? null;
    const shell = collection.albumId
      ? offline.albums.find((a) => a.id === collection.albumId)
      : undefined;
    const bytes = [
      ...new Map(
        collection.entries
          .map((entry) => trackFor(entry))
          .filter(Boolean)
          .map((track) => [track!.id, track!.size]),
      ).values(),
    ].reduce((sum, size) => sum + size, 0);
    const kindLabel =
      collection.kind === "playlist"
        ? "Saved playlist"
        : collection.kind === "all-music"
          ? "Saved from All music"
          : "Saved album";
    return (
      <section
        key={collection.id}
        aria-label={`${kindLabel} ${collection.title}`}
        className="rounded-2xl border border-line bg-panel p-3 sm:p-4"
      >
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <span className="block size-14 shrink-0 overflow-hidden rounded-xl">
            <CollectionCover
              albumId={coverAlbumId}
              seed={collection.id}
              offline={offline}
            />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold uppercase tracking-wide text-lime">
              {kindLabel}
            </p>
            <h2 className="truncate font-display text-lg font-extrabold">
              {collection.title}
            </h2>
            <p className="truncate text-sm text-muted">
              {shell?.artist ? `${shell.artist} · ` : ""}
              {savedCount} of {collection.entries.length} saved
              {unsaved > 0 &&
                ` · ${unsaved} not on this device (skipped offline)`}
              {bytes > 0 && ` · ${formatBytes(bytes)}`}
            </p>
          </div>
          <button
            className={solid}
            disabled={savedCount === 0}
            aria-label={`Play saved ${collection.title}`}
            title={
              savedCount === 0
                ? "No songs from this playlist are saved on this device"
                : `Play ${collection.title}`
            }
            onClick={() => void play(collection, 0)}
          >
            <Icon name="play" size={16} /> Play
          </button>
          <button
            className={outline}
            onClick={() => removeCollection(collection)}
            aria-label={`Remove ${collection.title} from device`}
          >
            <Icon name="trash" size={16} />{" "}
            <span className="hidden sm:inline">Remove</span>
          </button>
        </div>
        {savedCount === 0 && (
          <p className="mb-2 text-sm text-muted">
            No songs from this {collection.kind === "playlist" ? "playlist" : "collection"}{" "}
            are saved on this device, so there is nothing to play offline.
            {online
              ? " Download it again while connected."
              : " Connect to your home PC to download it."}
          </p>
        )}
        <div>
          {collection.entries.map((entry, index) => {
            const saved = trackFor(entry);
            const active =
              player.track?.source === "blob" &&
              saved !== undefined &&
              player.track.id === saved.id &&
              (collection.kind !== "playlist" ||
                player.queue?.playlistId === collection.playlistId);
            return (
              <div
                key={`${entry.key}-${index}`}
                className="flex min-w-0 items-center gap-1 border-b border-line px-1 last:border-0 sm:gap-3 sm:px-3"
              >
                <button
                  onClick={() => void play(collection, index)}
                  disabled={!saved}
                  aria-label={
                    saved
                      ? `${active && player.playing ? "Pause" : "Play"} ${entry.title}`
                      : `${entry.title} is not saved on this device`
                  }
                  title={saved ? `Play ${entry.title}` : "Not saved on this device"}
                  className={`${iconButton} disabled:opacity-40`}
                >
                  <Icon
                    name={active && player.playing ? "pause" : active ? "wave" : "play"}
                    size={17}
                  />
                </button>
                <div className="min-w-0 flex-1 py-2">
                  <div
                    className={`break-words text-sm font-bold ${active ? "text-lime" : ""}`}
                  >
                    {entry.title}
                  </div>
                  <div className="truncate text-sm text-muted">
                    {entry.artist || "Unknown artist"}
                    {saved ? (
                      <span className="text-lime"> · Saved offline</span>
                    ) : (
                      <span className="text-amber-300">
                        {" "}
                        · Not saved — skipped offline
                      </span>
                    )}
                  </div>
                </div>
                {saved && (
                  <button
                    onClick={() => removeEntry(collection, entry)}
                    className={iconButton}
                    aria-label={`Remove ${entry.title} from saved ${collection.title}`}
                    title="Remove from this saved collection"
                  >
                    <Icon name="trash" size={18} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <>
      <TitleBlock
        title="Offline"
        sub="Music saved on this device for listening without a connection."
      />
      <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-panel p-4">
        <span className="grid size-11 place-items-center rounded-xl bg-lime/10 text-lime">
          <Icon name="device" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-display font-extrabold">
            {formatBytes(offline.blobBytes)} used by saved music
          </h2>
          <p className="text-sm text-muted">
            {offline.tracks.length} saved{" "}
            {offline.tracks.length === 1 ? "track" : "tracks"}
            {playlists.length > 0 &&
              ` · ${playlists.length} saved ${playlists.length === 1 ? "playlist" : "playlists"}`}
            {albums.length > 0 &&
              ` · ${albums.length} saved ${albums.length === 1 ? "album" : "albums"}`}
            {usage !== null && quota !== null && quota > 0 &&
              ` · Browser storage ${formatBytes(usage)} of ${formatBytes(quota)}`}
            {persisted !== null &&
              (persisted
                ? " · Persistent storage on"
                : " · Persistent storage off (the browser may clear saved music under storage pressure)")}
          </p>
          {playlists.length > 1 && (
            <p className="mt-1 text-sm text-muted">
              Saved playlists play in your list order: with auto-continue
              on, the next saved playlist follows when one ends. Songs
              that are not saved are skipped.
            </p>
          )}
        </div>
      </div>
      {!offline.loaded ? (
        <Empty icon="device" title="Loading saved music…" detail="Reading this device's storage." />
      ) : sections.length === 0 ? (
        <Empty
          icon="device"
          title="Nothing saved yet"
          detail={
            online
              ? "Download a playlist, track or album to listen offline."
              : "Connect to your home PC and download a playlist, track or album to listen offline."
          }
          action={
            online ? (
              <button className={outline} onClick={browseLibrary}>
                Browse library
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-5">{sections.map(section)}</div>
      )}
      {confirm && (
        <Modal title={confirm.title} close={() => setConfirm(null)}>
          <p className="text-sm text-muted">{confirm.text}</p>
          <div className="mt-5 flex justify-end gap-2">
            <button className={outline} onClick={() => setConfirm(null)}>
              Cancel
            </button>
            <button
              className={solid}
              onClick={() => {
                confirm.run();
                setConfirm(null);
              }}
            >
              {confirm.actionLabel}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
