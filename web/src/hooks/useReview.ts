import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import type { ReviewItem } from "../api";

/** Doubtful downloads waiting for a keep/delete decision. */
export function useReview(enabled: boolean) {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.review();
      setItems(result.items);
      setError(null);
    } catch {
      setError("Your home PC could not be reached.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  return { items, count: items.length, loading, error, reload };
}
