import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { Job } from "../api";

/** Job queue from the home PC; polls every 3s while a job is active. */
export function useJobs(enabled: boolean) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [activeJobs, setActiveJobs] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeRef = useRef(0);
  const inFlight = useRef(false);

  const reload = useCallback(async () => {
    if (inFlight.current) return; // never pile up polls on a hanging server
    inFlight.current = true;
    setLoading(true);
    try {
      const result = await api.jobs();
      setJobs(result.jobs);
      setActiveJobs(result.activeJobs);
      activeRef.current = result.activeJobs;
      setError(null);
    } catch {
      setError("Your home PC could not be reached.");
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void reload();
    const timer = window.setInterval(() => {
      if (activeRef.current > 0) void reload();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [enabled, reload]);

  return { jobs, activeJobs, loading, error, reload };
}
