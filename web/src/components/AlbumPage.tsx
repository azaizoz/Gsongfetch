import type { Album } from "../api";
import type { Player } from "../hooks/usePlayer";
import { AlbumArt } from "./Art";
import { TrackRow } from "./AlbumCard";
import { Icon } from "./Icon";
import { solid } from "../styles";

export function AlbumPage({
  album,
  back,
  player,
}: {
  album: Album;
  back: () => void;
  player: Player;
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
          </div>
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
                />
              ) : null,
            )}
          </div>
        </div>
      ))}
    </>
  );
}
