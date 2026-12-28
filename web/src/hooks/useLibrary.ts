import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { Album } from "../api";

export function useLibrary(enabled: boolean) {
  const [albums, setAlbums] = useState<Album[]>([]);
  const [featuredAlbumId, setFeaturedAlbumId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);

  const reload = useCallback(() => {
    if (inFlight.current) return inFlight.current;
    const run = (async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.library();
      setAlbums(data.albums);
      setFeaturedAlbumId(data.featuredAlbumId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the library.");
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

  return { albums, featuredAlbumId, loading, error, reload };
}
