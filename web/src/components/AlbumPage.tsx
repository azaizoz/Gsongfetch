import type { Album, PlaylistEntryInput } from "../api";
import type { Offline } from "../hooks/useOffline";
import type { Player } from "../hooks/usePlayer";
import { albumCollectionId, formatBytes, progressPercent } from "../offlineLogic";
import { entriesFromAlbum, entryFromTrack } from "../playlistLogic";
import { AlbumArt } from "./Art";
import { TrackRow } from "./AlbumCard";
import { Icon } from "./Icon";
import { outline, solid, iconButton } from "../styles";

export function AlbumPage({
  album,
  back,
  player,
  offline,
  addToPlaylist,
}: {
  album: Album;
  back: () => void;
  player: Player;
  offline: Offline;
  addToPlaylist: (entries: PlaylistEntryInput[], label: string) => void;
}) {
  const discs = [...new Set(album.tracks.map((t) => t.disc))];
  const meta = [
    album.artist,
    album.year || "Year unknown",
    album.genre,
    `${album.trackCount} tracks`,
  ]
    .filter(Boolean)
    .join(" · ");
  const saved = offline.stateFor(album);
  const savedCount = offline.savedCountFor(album);
  const saving = offline.progress[album.id] ?? null;
  const albumCollection = offline.collectionById.get(albumCollectionId(album.id));
  const claimed =
    albumCollection !== undefined &&
    album.tracks.every((track) =>
      albumCollection.songKeys.includes(track.songKey ?? `track:${track.id}`),
    );
  const percent = saving ? progressPercent(saving.done, saving.total) : null;

  async function removeSaved() {
    if (player.queue?.album.id === album.id && player.track?.source === "blob") {
      player.stop();
    }
    await offline.removeAlbum(album.id, album.title);
  }

  return (
    <>
      <button
        onClick={back}
        className="mb-4 inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-bold text-muted hover:text-ink"
      >
        <Icon name="back" size={17} /> Back to library
      </button>
      <div className="mb-6 flex flex-wrap items-end gap-5 rounded-2xl border border-line bg-panel p-4 sm:p-6">
        <div className="size-32 overflow-hidden rounded-xl sm:size-48">
          <AlbumArt album={album} />
        </div>
        <div className="min-w-0 flex-1 basis-52">
          <p className="text-sm font-bold text-lime">Album</p>
          <h1 className="font-display text-4xl font-extrabold tracking-[-.055em] sm:text-5xl">
            {album.title}
          </h1>
          <p className="mt-2 text-sm text-muted">{meta}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button className={solid} onClick={() => player.playAlbum(album)}>
              <Icon
                name={
                  player.playing && player.queue?.album.id === album.id && player.queue.index === 0
                    ? "pause"
                    : "play"
                }
                size={17}
              />{" "}
              Play album
            </button>
            <button
              className={outline}
              disabled={Boolean(saving) || (saved === "all" && claimed)}
              onClick={() => void offline.saveAlbum(album)}
            >
              <Icon name={saved === "all" && claimed ? "check" : "download"} size={17} />
              {saving
                ? `Saving ${saving.done}/${saving.total}… ${percent}%`
                : saved === "all"
                  ? claimed
                    ? "Saved offline"
                    : "Save album to device"
                  : saved === "partial"
                    ? `Download to device (${savedCount}/${album.tracks.length} saved)`
                    : "Download to device"}
            </button>
            <button
              className={outline}
              onClick={() =>
                addToPlaylist(entriesFromAlbum(album), `“${album.title}”`)
              }
            >
              <Icon name="playlist" size={17} /> Add album to playlist
            </button>
            {albumCollection && !saving && (
              <button className={outline} onClick={() => void removeSaved()}>
                <Icon name="trash" size={17} /> Remove from device
              </button>
            )}
          </div>
          {saving && (
            <div className="mt-3 max-w-md">
              <div
                className="h-1.5 overflow-hidden rounded-full bg-white/10"
                role="progressbar"
                aria-valuenow={percent ?? 0}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`Saving ${album.title} to device`}
              >
                <div className="h-full bg-lime transition-all" style={{ width: `${percent}%` }} />
              </div>
              <p className="mt-1.5 text-sm text-muted">
                {saving.currentTitle ? `${saving.currentTitle} · ` : ""}
                {formatBytes(saving.bytes)} so far
              </p>
            </div>
          )}
        </div>
      </div>
      <h2 className="mb-3 font-display text-xl font-extrabold">Track list</h2>
      {discs.map((disc) => (
        <div key={disc} className="mb-4">
          {discs.length > 1 && (
            <h3 className="mb-2 text-sm font-bold text-muted">Disc {disc}</h3>
          )}
          <div className="rounded-xl border border-line bg-panel">
            {album.tracks.map((track, index) =>
              track.disc === disc ? (
                <TrackRow
                  key={track.id}
                  album={album}
                  index={index}
                  play={() => player.playAlbum(album, index)}
                  active={player.queue?.album.id === album.id && player.queue.index === index}
                  playing={player.playing}
                  saved={offline.savedTrackIds.has(track.id) || (track.songKey !== undefined && offline.savedSongKeys.has(track.songKey))}
                  action={
                    <>
                    <button
                      className={iconButton}
                      title="Add to playlist"
                      aria-label={`Add ${track.title} to a playlist`}
                      onClick={() => {
                        const entry = entryFromTrack(track);
                        if (entry) addToPlaylist([entry], `“${track.title}”`);
                      }}
                    >
                      <Icon name="playlist" size={18} />
                    </button>
                    <button
                      className={`${iconButton} ${offline.savedTrackIds.has(track.id) || (track.songKey !== undefined && offline.savedSongKeys.has(track.songKey)) ? "!text-lime" : ""}`}
                      disabled={Boolean(saving)}
                      title={
                        offline.savedTrackIds.has(track.id) ||
                        (track.songKey !== undefined && offline.savedSongKeys.has(track.songKey))
                          ? "Saved offline"
                          : "Download to device"
                      }
                      aria-label={
                        offline.savedTrackIds.has(track.id) ||
                        (track.songKey !== undefined && offline.savedSongKeys.has(track.songKey))
                          ? `${track.title} saved offline`
                          : `Download ${track.title} to device`
                      }
                      onClick={() => void offline.saveTrack(album, track)}
                    >
                      <Icon
                        name={offline.savedTrackIds.has(track.id) || (track.songKey !== undefined && offline.savedSongKeys.has(track.songKey)) ? "check" : "download"}
                        size={18}
                      />
                    </button>
                    </>
                  }
                />
              ) : null,
            )}
          </div>
        </div>
      ))}
    </>
  );
}
