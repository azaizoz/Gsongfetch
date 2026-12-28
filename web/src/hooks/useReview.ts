import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { ReviewItem } from "../api";

/** Doubtful downloads waiting for a keep/delete decision. */
export function useReview(enabled: boolean) {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const reload = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    try {
      const result = await api.review();
      setItems(result.items);
      setError(null);
    } catch {
      setError("Your home PC could not be reached.");
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  return { items, count: items.length, loading, error, reload };
}
