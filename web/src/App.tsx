import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Album, PlaylistEntryInput } from "./api";
import { useJobs } from "./hooks/useJobs";
import { useOffline } from "./hooks/useOffline";
import { useLibrary } from "./hooks/useLibrary";
import { usePlayer } from "./hooks/usePlayer";
import { usePlaylists } from "./hooks/usePlaylists";
import { playlistQueue, playlistsAfter } from "./playlistLogic";
import { useReview } from "./hooks/useReview";
import { Add } from "./components/Add";
import { AllMusic } from "./components/AllMusic";
import { AlbumPage } from "./components/AlbumPage";
import { BlockNotice } from "./components/BlockNotice";
import { Discover } from "./components/Discover";
import { Downloads } from "./components/Downloads";
import { Icon } from "./components/Icon";
import { Library } from "./components/Library";
import { Login } from "./components/Login";
import { Offline } from "./components/Offline";
import { AddToPlaylist, Playlists } from "./components/Playlists";
import { Player } from "./components/Player";
import { Review } from "./components/Review";
import { Empty, Logo } from "./components/ui";
import { iconButton, outline, solid } from "./styles";

type View = "Library" | "All music" | "Playlists" | "Discover" | "Album" | "Downloads" | "Review" | "Offline" | "Add";

const NAV = [
  { label: "Library", icon: "library" },
  { label: "All music", icon: "music" },
  { label: "Playlists", icon: "playlist" },
  { label: "Discover", icon: "compass" },
  { label: "Downloads", icon: "download" },
  { label: "Review", icon: "review" },
  { label: "Offline", icon: "device" },
] as const;

export default function App() {
  // "offline" = saved-music mode without a server session, either because
  // the home PC is unreachable (reachable=false) or because the session
  // expired / the user chose saved music from the login screen.
  // Boot NEVER blocks on the network: the shell and saved music render
  // immediately in offline mode while /api/status is checked in the
  // background. A server that accepts connections but never answers
  // (Tailscale up, PC asleep) therefore cannot hang the first screen.
  const [auth, setAuth] = useState<"in" | "out" | "offline">("offline");
  const [reachable, setReachable] = useState(false);
  const [checking, setChecking] = useState(true);
  const [queueBusy, setQueueBusy] = useState(false);
  const [view, setView] = useState<View>("Offline");
  const [albumId, setAlbumId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [toast, setToast] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const authRef = useRef(auth);
  authRef.current = auth;
  const statusInFlight = useRef<Promise<boolean> | null>(null);
  // True until the first status answer (or soft timeout): an online
  // answer then lands on Library; a late answer must not yank the
  // user away from saved music they already opened.
  const bootPending = useRef(true);
  // User explicitly chose saved music from the login screen: a later
  // "session invalid" answer must not yank them back to login.
  const explicitOffline = useRef(false);

  const notify = useCallback((message: string) => setToast(message), []);
  const playlistsState = usePlaylists(auth === "in", notify);
  const player = usePlayer(
    notify,
    playlistsState.settings,
    playlistsState.updateSettings,
  );
  // A Discover suggestion opens the Phase 4 import preview inside
  // Playlists, prefilled with that playlist link (nonce reopens).
  const [discoverImport, setDiscoverImport] = useState<{
    url: string;
    nonce: number;
  } | null>(null);
  const [addToPlaylistRequest, setAddToPlaylistRequest] = useState<{
    entries: PlaylistEntryInput[];
    label: string;
  } | null>(null);
  const addToPlaylist = useCallback(
    (entries: PlaylistEntryInput[], label: string) => {
      if (!entries.length) {
        notify("These songs have no stable song key yet, so they cannot join a playlist.");
        return;
      }
      setAddToPlaylistRequest({ entries, label });
    },
    [notify],
  );
  const offline = useOffline(notify);
  const library = useLibrary(auth === "in");
  const jobs = useJobs(auth === "in");
  const review = useReview(auth === "in");

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  const checkConnection = useCallback((): Promise<boolean> => {
    // One status request at a time: polls and retries never pile up
    // hanging requests on an unresponsive server.
    if (statusInFlight.current) return statusInFlight.current;
    const run = (async (): Promise<boolean> => {
      // Soft bound: if the server has not answered within 3s, treat it
      // as unreachable for the UI (saved music, no login wall) but keep
      // listening — api.status() itself is hard-bounded at 15s, and a
      // late answer still applies: authenticated goes online, and
      // "session invalid" goes to login. A timeout alone never does.
      const softTimer = window.setTimeout(() => {
        bootPending.current = false;
        setChecking(false);
        setReachable(false);
        if (authRef.current !== "in") setAuth("offline");
      }, 3000);
      try {
        const status = await api.status();
        window.clearTimeout(softTimer);
        setChecking(false);
        setReachable(true);
        setQueueBusy(status.queueBusy);
        if (status.authenticated) {
          explicitOffline.current = false;
          if (authRef.current === "offline" && !bootPending.current) {
            notify("Back online — your home PC is reachable.");
          }
          if (bootPending.current) setView("Library");
          setAuth("in");
        } else if (
          authRef.current === "in" ||
          (authRef.current === "offline" && !explicitOffline.current)
        ) {
          // The server ANSWERED that the session is invalid: login is
          // required for server data (saved music stays one tap away).
          setAuth("out");
        }
        bootPending.current = false;
        return true;
      } catch {
        window.clearTimeout(softTimer);
        bootPending.current = false;
        setChecking(false);
        setReachable(false);
        if (authRef.current !== "in") setAuth("offline");
        return false;
      }
    })();
    statusInFlight.current = run;
    void run.finally(() => {
      if (statusInFlight.current === run) statusInFlight.current = null;
    });
    return run;
  }, [notify]);

  // Auto-continue: when a playlist ends, the next playlist in the
  // list with something playable follows. Online playlists resolve
  // against the library; saved (offline) playlists follow the saved
  // order and skip unsaved songs.
  const { setContinuation } = player;
  const serverPlaylists = playlistsState.playlists;
  const savedCollections = offline.collections;
  const playableCollection = offline.playableCollection;
  useEffect(() => {
    setContinuation(async (queue) => {
      if (queue.kind === "playlist" && queue.playlistId) {
        for (const next of playlistsAfter(serverPlaylists, queue.playlistId)) {
          const { album } = playlistQueue(next);
          if (album.tracks.length) {
            return {
              album,
              index: 0,
              context: {
                kind: "playlist" as const,
                playlistId: next.id,
                playlistName: next.name,
              },
            };
          }
        }
        return null;
      }
      if (queue.kind === "offline-playlist" && queue.playlistId) {
        const saved = savedCollections
          .filter((c) => c.kind === "playlist")
          .sort(
            (a, b) =>
              (a.order ?? Number.MAX_SAFE_INTEGER) -
                (b.order ?? Number.MAX_SAFE_INTEGER) ||
              a.updatedAt.localeCompare(b.updatedAt),
          );
        const at = saved.findIndex((c) => c.playlistId === queue.playlistId);
        if (at < 0) return null;
        for (const next of saved.slice(at + 1)) {
          const { album } = await playableCollection(next);
          if (album.tracks.length) {
            return {
              album,
              index: 0,
              context: {
                kind: "offline-playlist" as const,
                playlistId: next.playlistId,
                playlistName: next.title,
              },
            };
          }
        }
        return null;
      }
      return null;
    });
    return () => setContinuation(null);
  }, [playableCollection, savedCollections, serverPlaylists, setContinuation]);

  useEffect(() => {
    void checkConnection();
  }, [checkConnection]);

  // While unreachable, keep checking so the app comes back online by
  // itself when the home PC returns. /api is never cached by the service
  // worker, so this is an honest reachability check.
  useEffect(() => {
    if (auth !== "offline" || reachable) return;
    const timer = window.setInterval(() => void checkConnection(), 8000);
    const onOnline = () => void checkConnection();
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", onOnline);
    };
  }, [auth, reachable, checkConnection]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const album: Album | null =
    library.albums.find((a) => a.id === albumId) ?? null;
  const featured: Album | null =
    library.albums.find((a) => a.id === library.featuredAlbumId) ??
    library.albums[0] ??
    null;

  function open(next: Album) {
    setAlbumId(next.id);
    setView("Album");
    window.scrollTo(0, 0);
  }

  async function signOut() {
    player.stop();
    try {
      await api.logout();
    } catch {
      // Session may already be gone; return to the login screen either way.
    }
    setSearch("");
    setView("Library");
    setAuth("out");
  }

  if (auth === "out") {
    return (
      <Login
        onLoggedIn={() => {
          setReachable(true);
          setAuth("in");
        }}
        onOffline={() => {
          explicitOffline.current = true;
          setView("Offline");
          setAuth("offline");
        }}
      />
    );
  }

  const online = auth === "in";
  const goOffline = () => {
    setView("Offline");
    window.scrollTo(0, 0);
  };
  const offlineEmpty = (title: string, detail: string) => (
    <Empty
      icon="device"
      title={title}
      detail={detail}
      action={
        <button className={outline} onClick={goOffline}>
          Go to saved music
        </button>
      }
    />
  );

  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-[220px] flex-col border-r border-line bg-[#141614] px-4 pb-[106px] pt-7 md:flex xl:w-[232px]">
        <div className="px-2">
          <Logo />
        </div>
        <div className="mb-2 mt-10 px-3 text-sm font-bold text-muted">Workspace</div>
        <nav aria-label="Main navigation" className="space-y-1">
          {NAV.map((item) => {
            const active =
              view === item.label ||
              (item.label === "Library" && view === "Album");
            return (
              <button
                key={item.label}
                onClick={() => {
                  if (item.label === "Library") setSearch("");
                  if (item.label === "Downloads") void jobs.reload();
                  if (item.label === "Review") void review.reload();
                  if (item.label === "Playlists")
                    void playlistsState.reload().catch(() => undefined);
                  setView(item.label);
                  window.scrollTo(0, 0);
                }}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-semibold ${active ? "bg-lime/10 text-lime" : "text-muted hover:bg-white/5 hover:text-ink"}`}
              >
                <Icon name={item.icon} size={20} />
                <span className="flex-1">{item.label}</span>
                {item.label === "Downloads" && jobs.activeJobs > 0 && (
                  <span className="rounded-md bg-white/9 px-1.5 py-0.5 text-xs text-ink">
                    {jobs.activeJobs}
                  </span>
                )}
                {item.label === "Review" && review.count > 0 && (
                  <span className="rounded-md bg-white/9 px-1.5 py-0.5 text-xs text-ink">
                    {review.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div className="mt-auto space-y-1">
          <div className="flex min-h-14 w-full items-center gap-2.5 rounded-xl border border-line bg-panel p-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white/5 text-muted">
              <Icon name="server" size={17} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold">Home PC</span>
              <span className="block text-sm text-muted">
                {online
                  ? queueBusy
                    ? "Connected · download running"
                    : "Connected"
                  : checking
                    ? "Connecting…"
                    : reachable
                      ? "Signed out · saved music only"
                      : "Unreachable · saved music only"}
              </span>
            </span>
            <span
              className={`size-2 shrink-0 rounded-full ${online ? "bg-lime" : "bg-[#e08a7a]"}`}
            />
          </div>
          {online ? (
            <button
              className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-sm font-semibold text-muted hover:bg-white/5 hover:text-ink"
              onClick={signOut}
            >
              <Icon name="logout" size={18} /> Sign out
            </button>
          ) : reachable ? (
            <button
              className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-sm font-semibold text-muted hover:bg-white/5 hover:text-ink"
              onClick={() => setAuth("out")}
            >
              <Icon name="lock" size={18} /> Sign in
            </button>
          ) : (
            <button
              className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-sm font-semibold text-muted hover:bg-white/5 hover:text-ink"
              onClick={() => void checkConnection()}
            >
              <Icon name="server" size={18} /> Retry connection
            </button>
          )}
        </div>
      </aside>
      <div className="md:ml-[220px] xl:ml-[232px]">
        <header className="border-b border-line bg-[#131513]">
          <div className="mx-auto flex max-w-[1500px] flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-7 md:flex-nowrap md:py-4 lg:px-9">
            <div className="min-w-0 md:hidden">
              <Logo />
            </div>
            <div className="flex items-center gap-1.5 md:order-2">
              {online ? (
                <>
                  <button
                    aria-label="Sign out"
                    title="Sign out"
                    onClick={signOut}
                    className={`${iconButton} md:hidden`}
                  >
                    <Icon name="logout" size={18} />
                  </button>
                  <button
                    onClick={() => {
                      setView("Add");
                      window.scrollTo(0, 0);
                    }}
                    className={solid}
                  >
                    <Icon name="plus" size={18} /> Add
                  </button>
                </>
              ) : reachable ? (
                <button onClick={() => setAuth("out")} className={solid}>
                  <Icon name="lock" size={18} /> Sign in
                </button>
              ) : (
                <button onClick={() => void checkConnection()} className={solid}>
                  <Icon name="server" size={18} /> Retry
                </button>
              )}
            </div>
            <div className="order-3 flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-line bg-base px-3 text-muted focus-within:border-lime/60 md:order-1 md:max-w-[360px]">
              <Icon name="search" size={18} />
              <input
                ref={searchRef}
                aria-label="Search library"
                value={search}
                onFocus={() => {
                  if (view !== "Library" && view !== "All music")
                    setView("Library");
                }}
                onChange={(e) => setSearch(e.target.value)}
                disabled={!online}
                placeholder={online ? "Search albums, artists, tracks..." : "Search needs your home PC"}
                className="min-w-0 flex-1 self-stretch text-sm text-ink outline-none! placeholder:text-muted"
              />
              {search ? (
                <button
                  aria-label="Clear search"
                  onClick={() => setSearch("")}
                  className="grid size-11 shrink-0 place-items-center rounded-md"
                >
                  <Icon name="close" size={16} />
                </button>
              ) : (
                <kbd className="hidden rounded border border-line px-1.5 py-0.5 font-sans text-xs sm:block">
                  ⌘ K
                </kbd>
              )}
            </div>
          </div>
        </header>
        <main
          className={`mx-auto max-w-[1500px] px-4 pt-6 sm:px-7 lg:px-9 lg:pt-7 ${
            player.queue ? "pb-44 md:pb-32" : "pb-24 md:pb-10"
          }`}
        >
          {!online && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel px-3 py-1.5 text-sm">
              <span className="flex items-center gap-2">
                <Icon name="alert" size={17} />
                {checking
                  ? "Connecting to your home PC… Saved tracks are available now."
                  : reachable
                    ? "You're signed out. Saved music still plays; sign in for your library."
                    : "Home PC is unreachable. Saved tracks are still available."}
              </span>
              {reachable ? (
                <button className={outline} onClick={() => setAuth("out")}>
                  Sign in
                </button>
              ) : (
                <button className={outline} onClick={() => void checkConnection()}>
                  Retry
                </button>
              )}
            </div>
          )}
          {online && (
            <BlockNotice jobs={jobs.jobs} reload={jobs.reload} notify={notify} />
          )}
          {view === "Offline" ? (
            <Offline
              offline={offline}
              player={player}
              online={online}
              browseLibrary={() => setView("Library")}
            />
          ) : !online ? (
            offlineEmpty(
              view === "Downloads"
                ? "Downloads need your home PC"
                : view === "Review"
                  ? "Review needs your home PC"
                  : view === "Add"
                    ? "Adding music needs your home PC"
                    : view === "Playlists"
                      ? "Playlists need your home PC"
                      : view === "Discover"
                        ? "Discover needs your home PC"
                        : "Library needs your home PC",
              reachable
                ? "Sign in to reach your home PC, or listen to music saved on this device."
                : "Your home PC is unreachable right now. Music saved on this device still plays.",
            )
          ) : view === "Add" ? (
            <Add
              notify={notify}
              onQueued={() => {
                void jobs.reload();
                setView("Downloads");
                window.scrollTo(0, 0);
              }}
            />
          ) : view === "Downloads" ? (
            <Downloads
              jobs={jobs.jobs}
              activeJobs={jobs.activeJobs}
              loading={jobs.loading}
              error={jobs.error}
              reload={() => void jobs.reload()}
              notify={notify}
            />
          ) : view === "Review" ? (
            <Review
              items={review.items}
              loading={review.loading}
              error={review.error}
              reload={() => void review.reload()}
              notify={notify}
              player={player}
              onDecided={() => {
                void review.reload();
                void library.reload().catch(() => undefined);
              }}
            />
          ) : view === "All music" ? (
            <AllMusic
              albums={library.albums}
              search={search}
              setSearch={setSearch}
              player={player}
              offline={offline}
              notify={notify}
              addToPlaylist={addToPlaylist}
            />
          ) : view === "Discover" ? (
            <Discover
              onPick={(url) => {
                setDiscoverImport({ url, nonce: Date.now() });
                setView("Playlists");
                window.scrollTo(0, 0);
              }}
            />
          ) : view === "Playlists" ? (
            <Playlists
              state={playlistsState}
              player={player}
              offline={offline}
              notify={notify}
              discoverImport={discoverImport}
              onImportBack={() => {
                setDiscoverImport(null);
                setView("Discover");
                window.scrollTo(0, 0);
              }}
              goDownloads={() => {
                void jobs.reload();
                setView("Downloads");
                window.scrollTo(0, 0);
              }}
            />
          ) : view === "Album" && album ? (
            <AlbumPage album={album} back={() => setView("Library")} player={player} offline={offline} addToPlaylist={addToPlaylist} />
          ) : (
            <Library
              albums={library.albums}
              featured={featured}
              search={search}
              clearSearch={() => setSearch("")}
              loading={library.loading}
              error={library.error}
              reload={() => void library.reload().catch(() => undefined)}
              open={open}
              player={player}
              offline={offline}
              addToPlaylist={addToPlaylist}
            />
          )}
        </main>
      </div>
      {addToPlaylistRequest && online && (
        <AddToPlaylist
          state={playlistsState}
          entries={addToPlaylistRequest.entries}
          label={addToPlaylistRequest.label}
          close={() => setAddToPlaylistRequest(null)}
          notify={notify}
        />
      )}
      <Player player={player} />
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 flex h-14 items-center border-t border-line bg-[#141614] px-1 md:hidden"
      >
        {NAV.map((item) => {
          const active =
            view === item.label ||
            (item.label === "Library" && view === "Album");
          return (
            <button
              key={item.label}
              onClick={() => {
                if (item.label === "Library") setSearch("");
                if (item.label === "Downloads") void jobs.reload();
                if (item.label === "Review") void review.reload();
                if (item.label === "Playlists")
                  void playlistsState.reload().catch(() => undefined);
                setView(item.label);
                window.scrollTo(0, 0);
              }}
              aria-current={active ? "page" : undefined}
              className={`relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-sm font-semibold ${active ? "text-lime" : "text-muted"}`}
            >
              <Icon name={item.icon} size={20} />
              <span className="max-w-full truncate text-[11px] leading-tight">
                {item.label}
              </span>
              {item.label === "Downloads" && jobs.activeJobs > 0 && (
                <span className="absolute right-[calc(50%-26px)] top-1.5 rounded-md bg-white/9 px-1.5 py-0.5 text-xs text-ink">
                  {jobs.activeJobs}
                </span>
              )}
              {item.label === "Review" && review.count > 0 && (
                <span className="absolute right-[calc(50%-26px)] top-1.5 rounded-md bg-white/9 px-1.5 py-0.5 text-xs text-ink">
                  {review.count}
                </span>
              )}
            </button>
          );
        })}
      </nav>
      <div
        role="status"
        className={
          toast
            ? "fixed bottom-[140px] right-3 z-40 flex max-w-[calc(100%-24px)] items-center gap-2 rounded-xl border border-line bg-[#242823] px-4 py-3 text-sm shadow-xl md:bottom-[98px] md:right-5"
            : "sr-only"
        }
      >
        {toast && (
          <>
            <span className="shrink-0 text-lime">
              <Icon name="alert" size={16} />
            </span>
            {toast}
          </>
        )}
      </div>
    </>
  );
}
