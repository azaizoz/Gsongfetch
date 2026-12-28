import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Album } from "./api";
import { useLibrary } from "./hooks/useLibrary";
import { usePlayer } from "./hooks/usePlayer";
import { AlbumPage } from "./components/AlbumPage";
import { Icon } from "./components/Icon";
import { Library } from "./components/Library";
import { Login } from "./components/Login";
import { Player } from "./components/Player";
import { Logo } from "./components/ui";
import { iconButton } from "./styles";

type View = "Library" | "Album";

export default function App() {
  const [auth, setAuth] = useState<"checking" | "in" | "out">("checking");
  const [queueBusy, setQueueBusy] = useState(false);
  const [view, setView] = useState<View>("Library");
  const [albumId, setAlbumId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [toast, setToast] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  const notify = useCallback((message: string) => setToast(message), []);
  const player = usePlayer(notify);
  const library = useLibrary(auth === "in");

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    let cancelled = false;
    api
      .status()
      .then((status) => {
        if (cancelled) return;
        setQueueBusy(status.queueBusy);
        setAuth(status.authenticated ? "in" : "out");
      })
      .catch(() => {
        if (!cancelled) setAuth("out");
      });
    return () => {
      cancelled = true;
    };
  }, []);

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

  if (auth === "checking") {
    return (
      <main className="grid min-h-dvh place-items-center p-4">
        <div className="flex flex-col items-center gap-4">
          <Logo />
          <p className="text-sm text-muted">Connecting to your home PC…</p>
        </div>
      </main>
    );
  }
  if (auth === "out") {
    return <Login onLoggedIn={() => setAuth("in")} />;
  }

  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-[220px] flex-col border-r border-line bg-[#141614] px-4 pb-[106px] pt-7 md:flex xl:w-[232px]">
        <div className="px-2">
          <Logo />
        </div>
        <div className="mb-2 mt-10 px-3 text-sm font-bold text-muted">Workspace</div>
        <nav aria-label="Main navigation" className="space-y-1">
          <button
            onClick={() => {
              setSearch("");
              setView("Library");
            }}
            aria-current={view === "Library" || view === "Album" ? "page" : undefined}
            className="flex min-h-12 w-full items-center gap-3 rounded-xl bg-lime/10 px-3 text-left text-sm font-semibold text-lime"
          >
            <Icon name="library" size={20} />
            <span className="flex-1">Library</span>
          </button>
        </nav>
        <div className="mt-auto space-y-1">
          <div className="flex min-h-14 w-full items-center gap-2.5 rounded-xl border border-line bg-panel p-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white/5 text-muted">
              <Icon name="server" size={17} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold">Home PC</span>
              <span className="block text-sm text-muted">
                {queueBusy ? "Connected · download running" : "Connected"}
              </span>
            </span>
            <span className="size-2 shrink-0 rounded-full bg-lime" />
          </div>
          <button
            className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-sm font-semibold text-muted hover:bg-white/5 hover:text-ink"
            onClick={signOut}
          >
            <Icon name="logout" size={18} /> Sign out
          </button>
        </div>
      </aside>
      <div className="md:ml-[220px] xl:ml-[232px]">
        <header className="border-b border-line bg-[#131513]">
          <div className="mx-auto flex max-w-[1500px] flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-7 md:flex-nowrap md:py-4 lg:px-9">
            <div className="min-w-0 md:hidden">
              <Logo />
            </div>
            <button
              aria-label="Sign out"
              title="Sign out"
              onClick={signOut}
              className={`${iconButton} md:hidden`}
            >
              <Icon name="logout" size={18} />
            </button>
            <div className="order-3 flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-line bg-base px-3 text-muted focus-within:border-lime/60 md:order-none md:max-w-[360px]">
              <Icon name="search" size={18} />
              <input
                ref={searchRef}
                aria-label="Search library"
                value={search}
                onFocus={() => {
                  if (view !== "Library") setView("Library");
                }}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search albums, artists, tracks..."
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
            player.queue ? "pb-28 md:pb-32" : "pb-10"
          }`}
        >
          {view === "Album" && album ? (
            <AlbumPage album={album} back={() => setView("Library")} player={player} />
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
            />
          )}
        </main>
      </div>
      <Player player={player} />
      <div
        role="status"
        className={
          toast
            ? "fixed bottom-[86px] right-3 z-40 flex max-w-[calc(100%-24px)] items-center gap-2 rounded-xl border border-line bg-[#242823] px-4 py-3 text-sm shadow-xl md:bottom-[98px] md:right-5"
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
