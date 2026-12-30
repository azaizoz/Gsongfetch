import { useCallback, useEffect, useRef, useState } from "react";
import { api, DEFAULT_SETTINGS } from "../api";
import type {
  Playlist,
  PlaylistEntryInput,
  PlayerSettings,
} from "../api";

const SETTINGS_CACHE = "songfetch-player-settings";
const SETTINGS_DIRTY = "songfetch-player-settings-dirty";

function cachedSettings(): PlayerSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_CACHE);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PlayerSettings>;
      return {
        autoContinue:
          typeof parsed.autoContinue === "boolean"
            ? parsed.autoContinue
            : DEFAULT_SETTINGS.autoContinue,
        shuffle:
          typeof parsed.shuffle === "boolean"
            ? parsed.shuffle
            : DEFAULT_SETTINGS.shuffle,
        repeat:
          parsed.repeat === "playlist" || parsed.repeat === "one"
            ? parsed.repeat
            : "off",
      };
    }
  } catch {
    // Cache is best effort; defaults apply.
  }
  return { ...DEFAULT_SETTINGS };
}

function cacheSettings(settings: PlayerSettings, dirty: boolean) {
  try {
    localStorage.setItem(SETTINGS_CACHE, JSON.stringify(settings));
    if (dirty) localStorage.setItem(SETTINGS_DIRTY, "1");
    else localStorage.removeItem(SETTINGS_DIRTY);
  } catch {
    // Best effort only.
  }
}

/** Playlists + player settings. Settings live on the home PC (shared
 * phone/desktop); a local cache keeps shuffle/repeat/auto-continue
 * working offline, and changes made offline sync when the PC returns. */
export function usePlaylists(enabled: boolean, notify: (m: string) => void) {
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [settings, setSettings] = useState<PlayerSettings>(cachedSettings);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const inFlight = useRef<Promise<void> | null>(null);

  const reload = useCallback(() => {
    if (inFlight.current) return inFlight.current;
    const run = (async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await api.playlists();
        setPlaylists(data.playlists);
        setLoaded(true);
        let dirty = false;
        try {
          dirty = localStorage.getItem(SETTINGS_DIRTY) === "1";
        } catch {
          dirty = false;
        }
        if (dirty) {
          // Settings changed while offline win and sync back now.
          const local = settingsRef.current;
          try {
            const saved = await api.updatePlayerSettings(local);
            setSettings(saved.settings);
            cacheSettings(saved.settings, false);
          } catch {
            cacheSettings(local, true);
          }
        } else {
          setSettings(data.settings);
          cacheSettings(data.settings, false);
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Could not load playlists.",
        );
        throw err;
      } finally {
        setLoading(false);
      }
    })();
    inFlight.current = run;
    void run.catch(() => undefined).finally(() => {
      if (inFlight.current === run) inFlight.current = null;
    });
    return run;
  }, []);

  useEffect(() => {
    if (enabled) void reload().catch(() => undefined);
  }, [enabled, reload]);

  const updateSettings = useCallback(
    (change: Partial<PlayerSettings>) => {
      const next = { ...settingsRef.current, ...change };
      setSettings(next);
      settingsRef.current = next;
      cacheSettings(next, true);
      if (!enabledRef.current) return;
      void api
        .updatePlayerSettings(change)
        .then((saved) => {
          // Only adopt the server copy if nothing newer was chosen.
          if (settingsRef.current === next) {
            setSettings(saved.settings);
            cacheSettings(saved.settings, false);
          }
        })
        .catch(() => {
          notify(
            "Player setting kept on this device; it will sync when your home PC is reachable.",
          );
        });
    },
    [notify],
  );

  const replace = useCallback((playlist: Playlist) => {
    setPlaylists((current) =>
      current.map((p) => (p.id === playlist.id ? playlist : p)),
    );
  }, []);

  const create = useCallback(
    async (name: string): Promise<Playlist> => {
      const { playlist } = await api.createPlaylist(name);
      setPlaylists((current) => [...current, playlist]);
      return playlist;
    },
    [],
  );

  const rename = useCallback(
    async (id: string, name: string): Promise<Playlist> => {
      const { playlist } = await api.renamePlaylist(id, name);
      replace(playlist);
      return playlist;
    },
    [replace],
  );

  const remove = useCallback(async (id: string) => {
    await api.deletePlaylist(id);
    setPlaylists((current) => current.filter((p) => p.id !== id));
  }, []);

  const addEntries = useCallback(
    async (id: string, entries: PlaylistEntryInput[]): Promise<Playlist> => {
      const { playlist } = await api.addPlaylistEntries(id, entries);
      replace(playlist);
      return playlist;
    },
    [replace],
  );

  const removeEntry = useCallback(
    async (id: string, index: number): Promise<Playlist> => {
      const { playlist } = await api.removePlaylistEntry(id, index);
      replace(playlist);
      return playlist;
    },
    [replace],
  );

  const moveEntry = useCallback(
    async (id: string, from: number, to: number): Promise<Playlist> => {
      const { playlist } = await api.movePlaylistEntry(id, from, to);
      replace(playlist);
      return playlist;
    },
    [replace],
  );

  return {
    playlists,
    settings,
    loading,
    error,
    loaded,
    reload,
    updateSettings,
    create,
    rename,
    remove,
    addEntries,
    removeEntry,
    moveEntry,
  };
}

export type Playlists = ReturnType<typeof usePlaylists>;
