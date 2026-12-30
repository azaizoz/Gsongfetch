import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Album, Playlist, Song, Track } from "../api";
import {
  deleteSavedCollection,
  getAlbumCover,
  getTrackAudio,
  listSaved,
  removeTrackFromCollection,
  requestPersistentStorage,
  saveAlbumToDevice,
  savePlaylistToDevice,
  saveSongsToDevice,
  saveTrackToDevice,
  storageEstimate,
} from "../offline";
import type { SaveProgress, SavedAlbumMeta, SavedTrackMeta } from "../offline";
import {
  albumCollectionId,
  friendlySaveError,
  playlistCollectionId,
  savedIdentityKeys,
  savedState,
  sortSavedTracks,
} from "../offlineLogic";
import type { SavedCollection, SavedCollectionEntry } from "../offlineLogic";

/** Saved-on-this-device state: IndexedDB contents (albums, tracks and
 * saved collections), save progress, storage numbers, and Blob-URL
 * construction for offline playback. Object URLs are cached per track
 * and revoked when the audio is pruned. */
export function useOffline(notify: (message: string) => void) {
  const [albums, setAlbums] = useState<SavedAlbumMeta[]>([]);
  const [tracks, setTracks] = useState<SavedTrackMeta[]>([]);
  const [collections, setCollections] = useState<SavedCollection[]>([]);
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
      setCollections(saved.collections);
      // Revoke blob URLs for audio that was pruned.
      const alive = new Set(saved.tracks.map((t) => `track:${t.id}`));
      for (const [key, url] of objectUrls.current) {
        if (key.startsWith("track:") && !alive.has(key)) {
          URL.revokeObjectURL(url);
          objectUrls.current.delete(key);
        }
      }
    } catch {
      setAlbums([]);
      setTracks([]);
      setCollections([]);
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
  const identityKeys = useMemo(() => savedIdentityKeys(tracks), [tracks]);
  const collectionById = useMemo(
    () => new Map(collections.map((c) => [c.id, c])),
    [collections],
  );
  /** Tracks of an album already on this device, by track id or by song
   * key (saved via another album copy, a playlist or All music). */
  const savedCountFor = useCallback(
    (album: Album) =>
      album.tracks.filter(
        (track) =>
          savedTrackIds.has(track.id) ||
          (track.songKey !== undefined && savedSongKeys.has(track.songKey)),
      ).length,
    [savedSongKeys, savedTrackIds],
  );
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
      const collection = collectionById.get(albumCollectionId(album.id));
      const claimed =
        collection !== undefined &&
        album.tracks.every((track) =>
          collection.songKeys.includes(track.songKey ?? `track:${track.id}`),
        );
      if (stateFor(album) === "all" && claimed) {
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
            : `${album.title} kept on this device for this album.`,
        );
      } catch (err) {
        notify(friendlySaveError(err));
      } finally {
        setAlbumProgress(album.id, null);
        await reload();
      }
    },
    [collectionById, notify, progress, reload, savedSongKeys, savedTrackIds, setAlbumProgress, stateFor],
  );

  const saveTrack = useCallback(
    async (album: Album, track: Track) => {
      if (progress[album.id]) return;
      const key = track.songKey ?? `track:${track.id}`;
      const alreadySaved =
        savedTrackIds.has(track.id) ||
        (track.songKey !== undefined && savedSongKeys.has(track.songKey));
      const claimed = collectionById
        .get(albumCollectionId(album.id))
        ?.songKeys.includes(key);
      if (alreadySaved && claimed) {
        notify("Already saved on this device.");
        return;
      }
      void requestPersistentStorage();
      try {
        await saveTrackToDevice(
          album,
          track,
          (value) => setAlbumProgress(album.id, value),
          alreadySaved,
        );
        notify(
          alreadySaved
            ? `${track.title} kept on this device for this album.`
            : `${track.title} saved to this device.`,
        );
      } catch (err) {
        notify(friendlySaveError(err));
      } finally {
        setAlbumProgress(album.id, null);
        await reload();
      }
    },
    [collectionById, notify, progress, reload, savedSongKeys, savedTrackIds, setAlbumProgress],
  );

  /** Save deduped songs from All music (one copy per song), claiming
   * them for the All-music collection even if the audio is already
   * here via an album or playlist. */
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
            : "Kept on this device for All music.",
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

  /** Download a playlist to this device (each song once). */
  const savePlaylist = useCallback(
    async (playlist: Playlist, order: number) => {
      const progressKey = playlistCollectionId(playlist.id);
      if (progress[progressKey]) return;
      void requestPersistentStorage();
      setAlbumProgress(progressKey, {
        done: 0,
        total: playlist.entries.length,
        bytes: 0,
        currentTitle: "",
      });
      try {
        const result = await savePlaylistToDevice(
          playlist,
          order,
          savedTrackIds,
          savedSongKeys,
          (value) => setAlbumProgress(progressKey, value),
        );
        notify(
          result.saved > 0
            ? `“${playlist.name}” downloaded to this device.`
            : `“${playlist.name}” kept on this device.`,
        );
      } catch (err) {
        notify(friendlySaveError(err));
      } finally {
        setAlbumProgress(progressKey, null);
        await reload();
      }
    },
    [notify, progress, reload, savedSongKeys, savedTrackIds, setAlbumProgress],
  );

  /** Remove a saved collection; audio another collection needs stays. */
  const removeCollection = useCallback(
    async (collection: SavedCollection) => {
      await deleteSavedCollection(collection.id);
      await reload();
      notify(
        collection.kind === "playlist"
          ? `“${collection.title}” download removed from this device. The playlist itself stays.`
          : `${collection.title} removed from this device. It stays in your library.`,
      );
    },
    [notify, reload],
  );

  const removeAlbum = useCallback(
    async (albumId: string, title: string) => {
      await deleteSavedCollection(albumCollectionId(albumId));
      await reload();
      notify(`${title} removed from this device. It stays in your library.`);
    },
    [notify, reload],
  );

  /** Remove one song from one saved collection. */
  const removeFromCollection = useCallback(
    async (collection: SavedCollection, entry: SavedCollectionEntry) => {
      await removeTrackFromCollection(collection.id, entry.key);
      await reload();
      notify(`“${entry.title}” removed from saved “${collection.title}”.`);
    },
    [notify, reload],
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

  const trackByIdentity = useMemo(() => {
    const map = new Map<string, SavedTrackMeta>();
    for (const track of tracks) {
      map.set(`track:${track.id}`, track);
      if (track.songKey && !map.has(track.songKey)) {
        map.set(track.songKey, track);
      }
    }
    return map;
  }, [tracks]);

  /** Build a playable queue from collection entries, skipping entries
   * whose audio is not on this device. Returns the queue plus how
   * many entries were skipped and each entry's queue position. */
  const playableEntries = useCallback(
    async (
      entries: SavedCollectionEntry[],
      shell: { id: string; title: string },
    ): Promise<{
      album: Album;
      skipped: number;
      queueIndexByEntry: Map<number, number>;
    }> => {
      const playable: Track[] = [];
      const queueIndexByEntry = new Map<number, number>();
      for (const [entryIndex, entry] of entries.entries()) {
        const saved = trackByIdentity.get(entry.key);
        if (!saved) continue;
        const urlKey = `track:${saved.id}`;
        let url = objectUrls.current.get(urlKey);
        if (!url) {
          const blob = await getTrackAudio(saved.id);
          if (!blob) continue;
          url = URL.createObjectURL(blob);
          objectUrls.current.set(urlKey, url);
        }
        queueIndexByEntry.set(entryIndex, playable.length);
        playable.push({
          id: saved.id,
          title: saved.title,
          artist: saved.artist,
          albumId: saved.albumId,
          disc: saved.disc,
          track: playable.length + 1,
          duration: saved.duration,
          streamUrl: url,
          coverUrl: await coverUrl(saved.albumId),
          songKey: saved.songKey,
          source: "blob",
        });
      }
      return {
        album: {
          id: shell.id,
          title: shell.title,
          artist: "",
          albumArtist: "",
          year: "",
          genre: "",
          trackCount: playable.length,
          addedAt: "",
          coverUrl: playable[0]?.coverUrl ?? null,
          tracks: playable,
        },
        skipped: entries.length - playable.length,
        queueIndexByEntry,
      };
    },
    [coverUrl, trackByIdentity],
  );

  const playableCollection = useCallback(
    (collection: SavedCollection) =>
      playableEntries(collection.entries, {
        id: collection.id,
        title: collection.title,
      }),
    [playableEntries],
  );

  /** Build a playable Album whose tracks stream from IndexedDB blobs.
   * Uses the album collection when present (so songs saved via a
   * playlist still play in album order), else the legacy grouping. */
  const playableAlbum = useCallback(
    async (meta: SavedAlbumMeta): Promise<Album> => {
      const collection = collectionById.get(albumCollectionId(meta.id));
      const entries: SavedCollectionEntry[] = collection
        ? collection.entries
        : sortSavedTracks(tracks.filter((t) => t.albumId === meta.id)).map(
            (track) => ({
              key: track.songKey ?? `track:${track.id}`,
              title: track.title,
              artist: track.artist,
            }),
          );
      const { album } = await playableEntries(entries, {
        id: meta.id,
        title: meta.title,
      });
      return {
        ...album,
        artist: meta.artist,
        albumArtist: meta.albumArtist,
        year: meta.year,
        genre: meta.genre,
        addedAt: meta.savedAt,
        coverUrl: (await coverUrl(meta.id)) ?? album.coverUrl,
      };
    },
    [collectionById, coverUrl, playableEntries, tracks],
  );

  return {
    albums,
    tracks,
    collections,
    collectionById,
    loaded,
    progress,
    storage,
    blobBytes,
    savedTrackIds,
    savedSongKeys,
    identityKeys,
    savedCountFor,
    stateFor,
    saveAlbum,
    saveTrack,
    saveSongs,
    savePlaylist,
    removeAlbum,
    removeCollection,
    removeFromCollection,
    coverUrl,
    playableAlbum,
    playableCollection,
    playableEntries,
    reload,
  };
}

export type Offline = ReturnType<typeof useOffline>;
