import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { DiscoverResponse } from "../api";
import {
  discoverState,
  fetchedLabel,
  suggestionMeta,
  visibleGroups,
} from "../discoverLogic";
import { Art, seedFromId } from "./Art";
import { Icon } from "./Icon";
import { Empty, TitleBlock } from "./ui";
import { outline } from "../styles";

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** Discover (PLAN-V2 Phase 6): public YouTube playlists (including
 * YouTube Music auto playlists) for the artists in the library,
 * found without an account — not a personalised YouTube Music home.
 * Picking a suggestion opens the same import preview as Phase 4;
 * nothing downloads by itself. If YouTube fails, saved suggestions
 * are shown labelled as such, or an honest empty state. */
export function Discover({
  onPick,
}: {
  onPick: (url: string) => void;
}) {
  const [data, setData] = useState<DiscoverResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const load = useCallback(async (refresh: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (refresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      setData(await api.discover(refresh));
    } catch (err) {
      // Keep any suggestions already on screen; the empty/error
      // state below only replaces a screen with nothing to show.
      setError(
        errorMessage(
          err,
          "Suggestions could not be loaded. Try again in a moment.",
        ),
      );
    } finally {
      inFlight.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const groups = visibleGroups(data);
  const state = discoverState(data, loading, error);
  const busy = loading || refreshing;

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-[240px] flex-1">
          <TitleBlock
            title="Discover"
            sub="Public YouTube playlists for artists in your library, including YouTube Music auto playlists. Found without an account, so this is not a personalised YouTube Music home. Picking one opens the import preview — nothing downloads by itself."
          />
        </div>
        <button
          className={`${outline} shrink-0`}
          disabled={busy}
          onClick={() => void load(true)}
        >
          <Icon name="repeat" size={17} />
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {state === "stale" && (
        <p className="mb-5 flex items-center gap-2 rounded-xl border border-line bg-panel px-3 py-2.5 text-sm text-muted">
          <Icon name="alert" size={17} />
          YouTube could not be reached, so these are the saved
          suggestions
          {fetchedLabel(data?.fetchedAt ?? null)
            ? ` from ${fetchedLabel(data?.fetchedAt ?? null)}`
            : ""}
          .
        </p>
      )}
      {error && groups.length > 0 && (
        <p className="mb-5 flex items-center gap-2 rounded-xl border border-line bg-panel px-3 py-2.5 text-sm text-amber-300">
          <Icon name="alert" size={17} /> {error}
        </p>
      )}

      {state === "loading" ? (
        <Empty
          icon="compass"
          title="Looking for playlists…"
          detail="Searching public YouTube playlists for your library artists. This can take a little while the first time."
        />
      ) : state === "no-artists" ? (
        <Empty
          icon="compass"
          title="Nothing to base suggestions on yet"
          detail="Add some music first — Discover looks for public playlists by the artists already in your library."
        />
      ) : state === "unavailable" || state === "error" ? (
        <Empty
          icon="compass"
          title="No suggestions right now"
          detail={
            error ??
            "YouTube could not be reached and there are no saved suggestions yet. The rest of your library keeps working — try Refresh in a little while."
          }
          action={
            <button
              className={outline}
              disabled={busy}
              onClick={() => void load(true)}
            >
              <Icon name="repeat" size={17} /> Try again
            </button>
          }
        />
      ) : (
        groups.map((group) => (
          <section key={group.artist} className="mb-7">
            <h2 className="mb-3 font-display text-lg font-extrabold">
              More {group.artist}
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {group.suggestions.map((suggestion) => {
                const meta = suggestionMeta(suggestion);
                return (
                  <button
                    key={suggestion.playlistId}
                    onClick={() => onPick(suggestion.url)}
                    aria-label={`Preview import of ${suggestion.title}`}
                    className="flex min-h-11 items-stretch gap-3 rounded-2xl border border-line bg-panel p-3 text-left transition hover:bg-[#262a24]"
                  >
                    <span className="block size-16 shrink-0 overflow-hidden rounded-xl">
                      <Art n={seedFromId(suggestion.playlistId)} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-bold">
                        {suggestion.title}
                      </span>
                      {meta && (
                        <span className="mt-0.5 block truncate text-sm text-muted">
                          {meta}
                        </span>
                      )}
                      <span className="mt-1.5 inline-flex items-center gap-1.5 text-sm font-semibold text-lime">
                        <Icon name="download" size={15} />
                        Preview import
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))
      )}
    </>
  );
}
