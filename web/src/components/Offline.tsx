import { useEffect, useState } from "react";
import type { Album } from "../api";
import type { SavedAlbumMeta, SavedTrackMeta } from "../offline";
import { formatBytes, sortSavedTracks } from "../offlineLogic";
import type { Offline as OfflineState } from "../hooks/useOffline";
import type { Player } from "../hooks/usePlayer";
import { Art } from "./Art";
import { seedFromId } from "./Art";
import { TrackRow } from "./AlbumCard";
import { Icon } from "./Icon";
import { Empty, Modal, TitleBlock } from "./ui";
import { iconButton, outline, solid } from "../styles";

function SavedCover({ meta, offline }: { meta: SavedAlbumMeta; offline: OfflineState }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void offline.coverUrl(meta.id).then((value) => {
      if (!cancelled) setUrl(value);
    });
    return () => {
      cancelled = true;
    };
  }, [meta.id, offline]);
  if (url) return <img src={url} alt="" className="block h-full w-full object-cover" />;
  return <Art n={seedFromId(meta.id)} />;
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
  const [confirm, setConfirm] = useState<{ text: string; run: () => void } | null>(null);
  const groups = offline.albums
    .map((meta) => ({
      meta,
      tracks: sortSavedTracks(offline.tracks.filter((t) => t.albumId === meta.id)),
    }))
    .filter((group) => group.tracks.length > 0)
    .sort((a, b) => a.meta.title.localeCompare(b.meta.title));
  const { usage, quota, persisted } = offline.storage;

  async function play(meta: SavedAlbumMeta, savedIndex: number) {
    const album: Album = await offline.playableAlbum(meta);
    if (album.tracks.length === 0) return;
    // savedIndex counts saved tracks; playable tracks are the same order.
    player.playAlbum(album, Math.min(savedIndex, album.tracks.length - 1));
  }

  function removeTrack(track: SavedTrackMeta) {
    setConfirm({
      text: `Remove “${track.title}” from this device? It will stay in your library.`,
      run: () => {
        if (player.track?.id === track.id && player.track.source === "blob") player.stop();
        void offline.removeTrack(track);
      },
    });
  }

  function removeAlbum(meta: SavedAlbumMeta) {
    setConfirm({
      text: `Remove “${meta.title}” from this device? It will stay in your library.`,
      run: () => {
        if (player.queue?.album.id === meta.id && player.track?.source === "blob") {
          player.stop();
        }
        void offline.removeAlbum(meta.id, meta.title);
      },
    });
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
            {offline.tracks.length} saved {offline.tracks.length === 1 ? "track" : "tracks"}
            {groups.length > 0 &&
              ` in ${groups.length} ${groups.length === 1 ? "album" : "albums"}`}
            {usage !== null && quota !== null && quota > 0 &&
              ` · Browser storage ${formatBytes(usage)} of ${formatBytes(quota)}`}
            {persisted !== null &&
              (persisted
                ? " · Persistent storage on"
                : " · Persistent storage off (the browser may clear saved music under storage pressure)")}
          </p>
        </div>
      </div>
      {!offline.loaded ? (
        <Empty icon="device" title="Loading saved music…" detail="Reading this device's storage." />
      ) : groups.length === 0 ? (
        <Empty
          icon="device"
          title="Nothing saved yet"
          detail={
            online
              ? "Download a track or album from your library to listen offline."
              : "Connect to your home PC and download a track or album from your library to listen offline."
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
        <div className="space-y-5">
          {groups.map(({ meta, tracks }) => {
            const albumShell: Album = {
              id: meta.id,
              title: meta.title,
              artist: meta.artist,
              albumArtist: meta.albumArtist,
              year: meta.year,
              genre: meta.genre,
              trackCount: tracks.length,
              addedAt: meta.savedAt,
              coverUrl: null,
              tracks: tracks.map((track) => ({
                id: track.id,
                title: track.title,
                artist: track.artist,
                albumId: meta.id,
                disc: track.disc,
                track: track.track,
                duration: track.duration,
                streamUrl: "",
                coverUrl: null,
                source: "blob" as const,
              })),
            };
            return (
              <section
                key={meta.id}
                aria-label={`Saved album ${meta.title}`}
                className="rounded-2xl border border-line bg-panel p-3 sm:p-4"
              >
                <div className="mb-2 flex flex-wrap items-center gap-3">
                  <span className="block size-14 shrink-0 overflow-hidden rounded-xl">
                    <SavedCover meta={meta} offline={offline} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate font-display text-lg font-extrabold">{meta.title}</h2>
                    <p className="truncate text-sm text-muted">
                      {meta.artist}
                      {meta.year && ` · ${meta.year}`} · {tracks.length} saved{" "}
                      {tracks.length === 1 ? "track" : "tracks"} ·{" "}
                      {formatBytes(tracks.reduce((sum, t) => sum + t.size, 0))}
                    </p>
                  </div>
                  <button className={solid} onClick={() => void play(meta, 0)}>
                    <Icon name="play" size={16} /> Play
                  </button>
                  <button
                    className={outline}
                    onClick={() => removeAlbum(meta)}
                    aria-label={`Remove ${meta.title} from device`}
                  >
                    <Icon name="trash" size={16} /> <span className="hidden sm:inline">Remove</span>
                  </button>
                </div>
                <div>
                  {tracks.map((track, index) => (
                    <TrackRow
                      key={track.id}
                      album={albumShell}
                      index={index}
                      play={() => void play(meta, index)}
                      active={
                        player.track?.id === track.id && player.track.source === "blob"
                      }
                      playing={player.playing}
                      saved
                      action={
                        <button
                          onClick={() => removeTrack(track)}
                          className={iconButton}
                          aria-label={`Remove ${track.title} from device`}
                          title="Remove from device"
                        >
                          <Icon name="trash" size={18} />
                        </button>
                      }
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {confirm && (
        <Modal title="Confirm removal" close={() => setConfirm(null)}>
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
              Remove
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
