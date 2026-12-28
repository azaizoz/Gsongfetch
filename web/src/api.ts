export type Track = {
  id: string;
  title: string;
  artist: string;
  albumId: string;
  disc: number;
  track: number;
  duration: number;
  streamUrl: string;
  coverUrl: string | null;
};

export type Album = {
  id: string;
  title: string;
  artist: string;
  albumArtist: string;
  year: string;
  genre: string;
  trackCount: number;
  addedAt: string;
  coverUrl: string | null;
  tracks: Track[];
};

export type LibraryResponse = {
  albums: Album[];
  featuredAlbumId: string | null;
};

export type StatusResponse = {
  ok: boolean;
  authenticated: boolean;
  queueBusy: boolean;
  version: string;
  csrfToken: string;
};

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let csrfToken = "";

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  if (init.method && init.method !== "GET" && csrfToken) {
    headers.set("X-CSRF-Token", csrfToken);
  }
  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "same-origin",
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof data.csrfToken === "string") csrfToken = data.csrfToken;
  if (!response.ok) {
    throw new ApiError(
      response.status,
      typeof data.error === "string" ? data.error : `Request failed (${response.status})`,
    );
  }
  return data as T;
}

export const api = {
  status: () => request<StatusResponse>("/api/status"),
  login: (password: string) =>
    request<{ ok: boolean; authenticated: boolean; csrfToken: string }>("/api/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  logout: () =>
    request<{ ok: boolean; authenticated: boolean; csrfToken: string }>("/api/logout", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  library: () => request<LibraryResponse>("/api/library"),
};

export const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
};
