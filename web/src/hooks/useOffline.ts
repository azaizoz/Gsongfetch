import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Album, Song, Track } from "../api";
import {
  deleteSavedAlbum,
  deleteSavedTrack,
  getAlbumCover,
  getTrackAudio,
  listSaved,
  requestPersistentStorage,
  saveAlbumToDevice,
  saveSongsToDevice,
  saveTrackToDevice,
  storageEstimate,
} from "../offline";
import type { SaveProgress, SavedAlbumMeta, SavedTrackMeta } from "../offline";
import { friendlySaveError, savedState, sortSavedTracks } from "../offlineLogic";

/** Saved-on-this-device state: IndexedDB contents, save progress, storage
 * numbers, and Blob-URL construction for offline playback. Object URLs are
 * cached per track/album and revoked when the saved item is removed. */
export function useOffline(notify: (message: string) => void) {
  const [albums, setAlbums] = useState<SavedAlbumMeta[]>([]);
  const [tracks, setTracks] = useState<SavedTrackMeta[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [progress, setProgress] = useState<Record<string, SaveProgress>>({});
  const [storage, setStorage] = useState<{
    usage: number | null;
    quota: number | null;
    persisted: boolean | null;
  }>({ usage: null, quota: null, persisted: null });
  const objectUrls = useRef(new Map<string, string>());

  const reload = useCallback(async () => {
    try {
      const saved = await listSaved();
      setAlbums(saved.albums);
      setTracks(saved.tracks);
    } catch {
      setAlbums([]);
      setTracks([]);
    } finally {
      setLoaded(true);
    }
    setStorage(await storageEstimate());
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const urls = objectUrls.current;
    return () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const savedTrackIds = useMemo(() => new Set(tracks.map((t) => t.id)), [tracks]);
  const savedSongKeys = useMemo(
    () =>
      new Set(
        tracks.map((t) => t.songKey).filter((k): k is string => Boolean(k)),
      ),
    [tracks],
  );
  /** Tracks of an album already on this device, by track id or by song
   * key (saved via another album copy or All music). */
  const savedCountFor = useCallback(
    (album: Album) =>
      album.tracks.filter(
        (track) =>
          savedTrackIds.has(track.id) ||
          (track.songKey !== undefined && savedSongKeys.has(track.songKey)),
      ).length,
    [savedSongKeys, savedTrackIds],
  );
  const savedCountByAlbum = useMemo(() => {
    const counts = new Map<string, number>();
    for (const track of tracks) {
      counts.set(track.albumId, (counts.get(track.albumId) ?? 0) + 1);
    }
    return counts;
  }, [tracks]);
  const blobBytes = useMemo(
    () =>
      tracks.reduce((sum, t) => sum + t.size, 0) +
      albums.reduce((sum, a) => sum + a.coverSize, 0),
    [albums, tracks],
  );

  const stateFor = useCallback(
    (album: Album) => savedState(savedCountFor(album), album.tracks.length),
    [savedCountFor],
  );

  const setAlbumProgress = useCallback((albumId: string, value: SaveProgress | null) => {
    setProgress((current) => {
      const next = { ...current };
      if (value) next[albumId] = value;
      else delete next[albumId];
      return next;
    });
  }, []);

  const saveAlbum = useCallback(
    async (album: Album) => {
      if (progress[album.id]) return;
      if (stateFor(album) === "all") {
        notify("Already saved on this device.");
        return;
      }
      void requestPersistentStorage();
      setAlbumProgress(album.id, {
        done: 0,
        total: album.tracks.length,
        bytes: 0,
        currentTitle: "",
      });
      try {
        const result = await saveAlbumToDevice(
          album,
          savedTrackIds,
          (value) => setAlbumProgress(album.id, value),
          savedSongKeys,
        );
        notify(
          result.saved > 0
            ? `${album.title} saved to this device.`
            : "Already saved on this device.",
        );
      } catch (err) {
        notify(friendlySaveError(err));
      } finally {
        setAlbumProgress(album.id, null);
        await reload();
      }
    },
    [notify, progress, reload, savedSongKeys, savedTrackIds, setAlbumProgress, stateFor],
  );

  const saveTrack = useCallback(
    async (album: Album, track: Track) => {
      if (progress[album.id]) return;
      if (
        savedTrackIds.has(track.id) ||
        (track.songKey !== undefined && savedSongKeys.has(track.songKey))
      ) {
        notify("Already saved on this device.");
        return;
      }
      void requestPersistentStorage();
      try {
        await saveTrackToDevice(album, track, (value) =>
          setAlbumProgress(album.id, value),
        );
        notify(`${track.title} saved to this device.`);
      } catch (err) {
        notify(friendlySaveError(err));
      } finally {
        setAlbumProgress(album.id, null);
        await reload();
      }
    },
    [notify, progress, reload, savedSongKeys, savedTrackIds, setAlbumProgress],
  );

  /** Save deduped songs from All music (one copy per song). */
  const saveSongs = useCallback(
    async (songs: Song[], albums: Album[]) => {
      if (progress["all-music"]) return;
      void requestPersistentStorage();
      setAlbumProgress("all-music", {
        done: 0,
        total: songs.length,
        bytes: 0,
        currentTitle: "",
      });
      try {
        const result = await saveSongsToDevice(
          songs,
          new Map(albums.map((album) => [album.id, album])),
          savedTrackIds,
          savedSongKeys,
          (value) => setAlbumProgress("all-music", value),
        );
        notify(
          result.saved > 0
            ? `${result.saved} ${result.saved === 1 ? "song" : "songs"} saved to this device.`
            : "Already saved on this device.",
        );
      } catch (err) {
        notify(friendlySaveError(err));
      } finally {
        setAlbumProgress("all-music", null);
        await reload();
      }
    },
    [notify, progress, reload, savedSongKeys, savedTrackIds, setAlbumProgress],
  );

  const revoke = useCallback((key: string) => {
    const url = objectUrls.current.get(key);
    if (url) {
      URL.revokeObjectURL(url);
      objectUrls.current.delete(key);
    }
  }, []);

  const removeAlbum = useCallback(
    async (albumId: string, title: string) => {
      for (const track of tracks.filter((t) => t.albumId === albumId)) {
        revoke(`track:${track.id}`);
      }
      revoke(`cover:${albumId}`);
      await deleteSavedAlbum(albumId);
      await reload();
      notify(`${title} removed from this device. It stays in your library.`);
    },
    [notify, reload, revoke, tracks],
  );

  const removeTrack = useCallback(
    async (track: SavedTrackMeta) => {
      revoke(`track:${track.id}`);
      await deleteSavedTrack(track.id);
      await reload();
      notify(`${track.title} removed from this device.`);
    },
    [notify, reload, revoke],
  );

  const coverUrl = useCallback(
    async (albumId: string): Promise<string | null> => {
      const key = `cover:${albumId}`;
      const cached = objectUrls.current.get(key);
      if (cached) return cached;
      const blob = await getAlbumCover(albumId);
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      objectUrls.current.set(key, url);
      return url;
    },
    [],
  );

  /** Build a playable Album whose tracks stream from IndexedDB blobs. */
  const playableAlbum = useCallback(
    async (meta: SavedAlbumMeta): Promise<Album> => {
      const saved = sortSavedTracks(tracks.filter((t) => t.albumId === meta.id));
      const cover = await coverUrl(meta.id);
      const playable: Track[] = [];
      for (const track of saved) {
        const key = `track:${track.id}`;
        let url = objectUrls.current.get(key);
        if (!url) {
          const blob = await getTrackAudio(track.id);
          if (!blob) continue;
          url = URL.createObjectURL(blob);
          objectUrls.current.set(key, url);
        }
        playable.push({
          id: track.id,
          title: track.title,
          artist: track.artist,
          albumId: meta.id,
          disc: track.disc,
          track: track.track,
          duration: track.duration,
          streamUrl: url,
          coverUrl: cover,
          songKey: track.songKey,
          source: "blob",
        });
      }
      return {
        id: meta.id,
        title: meta.title,
        artist: meta.artist,
        albumArtist: meta.albumArtist,
        year: meta.year,
        genre: meta.genre,
        trackCount: playable.length,
        addedAt: meta.savedAt,
        coverUrl: cover,
        tracks: playable,
      };
    },
    [coverUrl, tracks],
  );

  return {
    albums,
    tracks,
    loaded,
    progress,
    storage,
    blobBytes,
    savedTrackIds,
    savedSongKeys,
    savedCountByAlbum,
    savedCountFor,
    stateFor,
    saveAlbum,
    saveTrack,
    saveSongs,
    removeAlbum,
    removeTrack,
    coverUrl,
    playableAlbum,
    reload,
  };
}

export type Offline = ReturnType<typeof useOffline>;
