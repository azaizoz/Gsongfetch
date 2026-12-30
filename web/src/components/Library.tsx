import { useState } from "react";
import type { Album, PlaylistEntryInput } from "../api";
import type { Offline } from "../hooks/useOffline";
import type { Player } from "../hooks/usePlayer";
import { entriesFromAlbum } from "../playlistLogic";
import { AlbumArt } from "./Art";
import { AlbumCard } from "./AlbumCard";
import { Icon } from "./Icon";
import { Empty, TitleBlock } from "./ui";
import { outline, solid, iconButton } from "../styles";

export function Library({
  albums,
  featured,
  search,
  clearSearch,
  loading,
  error,
  reload,
  open,
  player,
  offline,
  addToPlaylist,
}: {
  albums: Album[];
  featured: Album | null;
  search: string;
  clearSearch: () => void;
  loading: boolean;
  error: string | null;
  reload: () => void;
  open: (album: Album) => void;
  player: Player;
  offline: Offline;
  addToPlaylist: (entries: PlaylistEntryInput[], label: string) => void;
}) {
  const [list, setList] = useState(false);
  const [sort, setSort] = useState("Recently added");
  const query = search.trim().toLowerCase();
  const filtered = albums
    .filter((album) =>
      `${album.title} ${album.artist} ${album.year} ${album.genre} ${album.tracks
        .map((t) => t.title)
        .join(" ")}`
        .toLowerCase()
        .includes(query),
    )
    .sort((a, b) =>
      sort === "Album name"
        ? a.title.localeCompare(b.title)
        : sort === "Artist"
          ? a.artist.localeCompare(b.artist)
          : b.addedAt.localeCompare(a.addedAt),
    );
  const featuredPlaying =
    featured !== null &&
    player.playing &&
    player.queue?.album.id === featured.id &&
    player.queue.index === 0;

  return (
    <>
      <TitleBlock title="Library" sub="Your personal collection, ready to play." />
      {error ? (
        <Empty
          icon="alert"
          title="Library could not be loaded"
          detail={error}
          action={
            <button className={outline} onClick={reload}>
              Try again
            </button>
          }
        />
      ) : loading && albums.length === 0 ? (
        <Empty icon="music" title="Loading your library…" detail="Reading albums from your home PC." />
      ) : albums.length === 0 ? (
        <Empty
          icon="music"
          title="No albums yet"
          detail="Albums downloaded by songfetch will appear here."
        />
      ) : (
        <>
          {!query && featured && (
            <section
              aria-label="Featured album"
              className="relative isolate mb-6 min-h-[237px] overflow-hidden rounded-2xl border border-[#49434f] sm:min-h-[263px] lg:min-h-[274px]"
            >
              <div className="absolute inset-0 -z-20">
                <AlbumArt album={featured} hero />
              </div>
              {/* Strong scrim + dark panel behind the text: covers can be
                  bright exactly where the artist/year line sits on desktop,
                  so the line never relies on the artwork being dark. */}
              <div className="absolute inset-0 -z-10 bg-gradient-to-r from-black/90 via-black/70 to-black/35" />
              <div className="absolute inset-0 -z-10 bg-gradient-to-t from-black/70 via-transparent to-black/20" />
              <div className="relative flex min-h-[237px] flex-col items-start justify-center px-4 py-5 sm:min-h-[263px] sm:px-6 lg:min-h-[274px] lg:px-7">
               <div className="max-w-full rounded-2xl bg-black/65 px-5 py-5 shadow-2xl backdrop-blur-md sm:px-6">
                <span className="mb-3 inline-flex items-center gap-2 rounded-md border border-white/25 bg-black/60 px-2.5 py-1.5 text-xs font-bold uppercase tracking-[.14em] text-white">
                  <span className="size-1.5 rounded-full bg-lime" /> Featured album
                </span>
                <h2 className="font-display text-[46px] font-extrabold leading-none tracking-[-.065em] text-white [text-shadow:0_2px_18px_rgb(0_0_0/70%)] sm:text-[58px]">
                  {featured.title}
                </h2>
                <p className="mt-2 text-sm font-semibold text-white [text-shadow:0_1px_10px_rgb(0_0_0/80%)] sm:text-[16px]">
                  {featured.artist}
                  {featured.year && (
                    <>
                      <span className="px-1">·</span>
                      {featured.year}
                    </>
                  )}
                  {featured.genre && (
                    <>
                      <span className="px-1">·</span>
                      {featured.genre}
                    </>
                  )}
                </p>
                <div className="mt-5 flex flex-wrap gap-2">
                  <button onClick={() => player.playAlbum(featured)} className={solid}>
                    <Icon name={featuredPlaying ? "pause" : "play"} size={17} />{" "}
                    {featuredPlaying ? "Pause album" : "Play album"}
                  </button>
                  <button
                    onClick={() => open(featured)}
                    className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/30 bg-black/60 px-3.5 text-sm font-bold text-white hover:bg-black/75"
                  >
                    View album <Icon name="right" size={15} />
                  </button>
                </div>
               </div>
              </div>
            </section>
          )}
          <section aria-label="Albums">
            <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <h2 className="font-display text-[23px] font-extrabold tracking-[-.045em]">
                  {query ? "Search results" : "All albums"}
                </h2>
                <span className="rounded-md border border-line px-2 py-0.5 text-xs font-bold text-muted">
                  {filtered.length}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <label className="relative flex min-h-11 items-center gap-2 rounded-xl border border-line bg-panel px-2.5 text-muted sm:px-3">
                  <Icon name="sort" size={16} />
                  <select
                    aria-label="Sort albums"
                    value={sort}
                    onChange={(e) => setSort(e.target.value)}
                    className="min-h-10 appearance-none bg-transparent pr-5 text-sm text-ink [&>option]:bg-panel"
                  >
                    <option>Recently added</option>
                    <option>Album name</option>
                    <option>Artist</option>
                  </select>
                  <span className="pointer-events-none absolute right-2.5">
                    <Icon name="down" size={14} />
                  </span>
                </label>
                <div className="hidden items-center rounded-xl border border-line bg-panel sm:flex">
                  <button
                    aria-label="Grid view"
                    aria-pressed={!list}
                    onClick={() => setList(false)}
                    className={`${iconButton} ${!list ? "bg-white/8 !text-lime" : ""}`}
                  >
                    <Icon name="grid" size={17} />
                  </button>
                  <button
                    aria-label="List view"
                    aria-pressed={list}
                    onClick={() => setList(true)}
                    className={`${iconButton} ${list ? "bg-white/8 !text-lime" : ""}`}
                  >
                    <Icon name="list" size={17} />
                  </button>
                </div>
              </div>
            </div>
            {filtered.length ? (
              <div
                className={
                  list
                    ? "grid gap-2 lg:grid-cols-2"
                    : "grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 lg:grid-cols-4 lg:gap-x-5 lg:gap-y-5"
                }
              >
                {filtered.map((album) => (
                  <AlbumCard
                    key={album.id}
                    album={album}
                    list={list}
                    open={() => open(album)}
                    play={() => player.playAlbum(album)}
                    savedState={offline.stateFor(album)}
                    savedCount={offline.savedCountFor(album)}
                    saving={offline.progress[album.id] ?? null}
                    save={() => void offline.saveAlbum(album)}
                    addToPlaylist={() =>
                      addToPlaylist(entriesFromAlbum(album), `“${album.title}”`)
                    }
                  />
                ))}
              </div>
            ) : (
              <Empty
                icon="search"
                title="No albums found"
                detail="Try another album, artist, or track name."
                action={
                  <button className={outline} onClick={clearSearch}>
                    Clear search
                  </button>
                }
              />
            )}
          </section>
        </>
      )}
    </>
  );
}
