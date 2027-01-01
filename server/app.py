"""songfetch web app: Flask API + built frontend, one port, Tailscale only.

Phase 1: login, library, album page, player.
Phase 2: add album, preview, job queue, Downloads (server/jobs.py).
Phase 3: review doubtful downloads, keep/delete (server/review.py).
Phase 4: PWA shell (manifest, service worker, self-hosted fonts) and
offline saved music in the browser (IndexedDB); no new API endpoints.
PLAN-V2 Phase 2: single-song Deezer search/preview/job on the same
queue (server/jobs.py); the client sends only a Deezer track ID.
PLAN-V2 Phase 3: playlists (song keys, never file copies) and player
settings, stored in data/web/playlists.json (server/playlists.py).
PLAN-V2 Phase 4: import a YouTube playlist -- preview (in memory,
writes nothing) then confirm (server/ytimport.py).
PLAN-V2 Phase 5: all songs of an artist -- search, discography
preview (writes nothing), confirm queues chunked batches that can be
paused/resumed/cancelled between batches (server/artist.py).
PLAN-V2 Phase 6: Discover -- public YouTube playlists for library
artists, no account, cached, stale-labelled on failure; a suggestion
only opens the Phase 4 import preview (server/discover.py).
The server binds 127.0.0.1;
Tailscale Serve provides the HTTPS front door. Never expose it publicly.

Configuration (environment, see web/README.md):
  SONGFETCH_PASSWORD_HASH   werkzeug hash, written by server/set_password.py
  SONGFETCH_SESSION_SECRET  cookie signing secret, same file
  SONGFETCH_DATA            data folder (default: <repo>/data)
  SONGFETCH_MUSIC           music folder (default: $SONGFETCH_DATA/music)
  SONGFETCH_PORT            default 8770
"""
import hashlib
import hmac
import os
import secrets
import time
from datetime import timedelta

from flask import Flask, jsonify, request, send_file, send_from_directory, session
from flask.sessions import SecureCookieSessionInterface
from werkzeug.security import check_password_hash

from .jobs import (JobError, JobManager, validate_album_input,
                   validate_song_id_input, validate_song_search_input)
from .genre import GenreFinder
from .library import MIMETYPES, scan_library, scan_songs
from .playlists import PlaylistError, PlaylistManager
from .review import ReviewError, ReviewManager
from .artist import ArtistManager, validate_artist_search_input
from .discover import DiscoverManager
from .ytimport import ImportError_, ImportManager

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERSION = "0.1.0"
LOGIN_LIMIT = 5          # attempts per minute per IP
LOGIN_WINDOW = 60.0
SONG_LIMIT = 20          # single-song Deezer calls per minute per IP
SONG_WINDOW = 60.0
IMPORT_LIMIT = 20        # playlist import calls per minute per IP
IMPORT_WINDOW = 60.0
ARTIST_LIMIT = 20        # artist Deezer calls per minute per IP
ARTIST_WINDOW = 60.0
DISCOVER_LIMIT = 30      # cached Discover loads per minute per IP
DISCOVER_REFRESH_LIMIT = 5   # forced Discover refetches per minute
DISCOVER_WINDOW = 60.0

# Phase 4: fonts are self-hosted, so no Google origins remain. blob: is
# for saved-music playback/artwork; worker-src/manifest-src pin the PWA
# service worker and manifest to this origin.
CSP = ("default-src 'self'; img-src 'self' data: blob: https://cdn-images.dzcdn.net https://e-cdns-images.dzcdn.net; "
       "media-src 'self' blob:; "
       "style-src 'self' 'unsafe-inline'; "
       "font-src 'self'; script-src 'self'; "
       "worker-src 'self'; manifest-src 'self'; "
       "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; "
       "form-action 'self'")


def _config(overrides=None):
    data_dir = os.path.abspath(os.environ.get("SONGFETCH_DATA")
                               or os.path.join(ROOT, "data"))
    cfg = {
        "PASSWORD_HASH": os.environ.get("SONGFETCH_PASSWORD_HASH") or None,
        "SESSION_SECRET": os.environ.get("SONGFETCH_SESSION_SECRET") or None,
        "DATA_DIR": data_dir,
        "MUSIC_DIR": os.path.abspath(os.environ.get("SONGFETCH_MUSIC")
                                     or os.path.join(data_dir, "music")),
        "WEB_DIST": os.path.join(ROOT, "web", "dist"),
        "PORT": int(os.environ.get("SONGFETCH_PORT") or 8770),
        "LOOKUP_FN": None,
        "DEEZER_FN": None,
        "SONG_LIMIT": SONG_LIMIT,
        "IMPORT_LIMIT": IMPORT_LIMIT,
        "ARTIST_LIMIT": ARTIST_LIMIT,
        "DISCOVER_LIMIT": DISCOVER_LIMIT,
        "DISCOVER_REFRESH_LIMIT": DISCOVER_REFRESH_LIMIT,
        "DISCOVER_SEARCH_FN": None,
        "FREE_BYTES_FN": None,
        "YTDLP_FN": None,
        "YT_IMPORT_MAX": None,
        "JOB_RUNNER": None,
        "START_WORKER": True,
        "POLL_INTERVAL": 2.0,
    }
    if overrides:
        cfg.update(overrides)
    return cfg


def _secure_cookies():
    """False only for a browser on this machine talking plain HTTP to the
    server itself (the desktop app): WebKit drops Secure cookies there.
    Tailscale Serve keeps the tailnet name in Host, so it stays Secure."""
    return (request.is_secure
            or request.host.partition(":")[0] not in ("127.0.0.1", "localhost"))


class _SessionInterface(SecureCookieSessionInterface):
    def get_cookie_secure(self, app):
        return _secure_cookies()


def create_app(overrides=None):
    cfg = _config(overrides)
    app = Flask(__name__)
    app.config.update(
        SECRET_KEY=cfg["SESSION_SECRET"] or secrets.token_hex(32),
        SESSION_COOKIE_NAME="songfetch_session",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_PATH="/",
        PERMANENT_SESSION_LIFETIME=timedelta(days=30),
        MAX_CONTENT_LENGTH=64 * 1024,
    )
    app.session_interface = _SessionInterface()
    app.extensions["songfetch"] = cfg
    jobs = JobManager(cfg["DATA_DIR"], cfg["MUSIC_DIR"],
                      lookup_fn=cfg.get("LOOKUP_FN"),
                      runner=cfg.get("JOB_RUNNER"),
                      poll_interval=cfg.get("POLL_INTERVAL", 2.0),
                      deezer_fn=cfg.get("DEEZER_FN"),
                      free_bytes_fn=cfg.get("FREE_BYTES_FN"))
    app.extensions["songfetch_jobs"] = jobs
    review = ReviewManager(cfg["DATA_DIR"], cfg["MUSIC_DIR"])
    app.extensions["songfetch_review"] = review
    playlists = PlaylistManager(cfg["DATA_DIR"], cfg["MUSIC_DIR"])
    app.extensions["songfetch_playlists"] = playlists
    yt_import_kwargs = {}
    if cfg.get("YT_IMPORT_MAX"):
        yt_import_kwargs["max_entries"] = cfg["YT_IMPORT_MAX"]
    yt_import = ImportManager(jobs, playlists,
                              ytdlp_fn=cfg.get("YTDLP_FN"),
                              **yt_import_kwargs)
    app.extensions["songfetch_yt_import"] = yt_import
    artist = ArtistManager(jobs)
    app.extensions["songfetch_artist"] = artist
    genres = GenreFinder(cfg["DATA_DIR"], jobs.deezer)
    discover = DiscoverManager(cfg["DATA_DIR"], cfg["MUSIC_DIR"],
                               search_fn=cfg.get("DISCOVER_SEARCH_FN"))
    app.extensions["songfetch_discover"] = discover
    if cfg.get("START_WORKER", True):
        jobs.start()
    login_attempts = {}  # ip -> [timestamps]
    song_attempts = {}   # ip -> [timestamps] for Deezer song calls
    import_attempts = {}  # ip -> [timestamps] for playlist imports
    artist_attempts = {}  # ip -> [timestamps] for artist calls
    discover_attempts = {}  # ip -> [timestamps] for Discover loads
    discover_refresh_attempts = {}  # ip -> [timestamps] for refetches

    # -- helpers ---------------------------------------------------------
    def error(message, status):
        return jsonify(error=message), status

    def authenticated():
        return bool(session.get("auth"))

    def require_auth():
        if not authenticated():
            return error("login required", 401)
        return None

    def csrf_token():
        token = session.get("csrf")
        if not token:
            token = secrets.token_urlsafe(32)
            session["csrf"] = token
        return token

    def set_csrf_cookie(response, token):
        response.set_cookie("csrf_token", token, httponly=False, secure=_secure_cookies(),
                            samesite="Lax", path="/",
                            max_age=30 * 24 * 3600)
        return response

    def check_csrf():
        header = request.headers.get("X-CSRF-Token", "")
        cookie = request.cookies.get("csrf_token", "")
        expected = session.get("csrf", "")
        if not header or not cookie or not expected:
            return False
        return (hmac.compare_digest(header, cookie)
                and hmac.compare_digest(header, expected))

    def queue_busy():
        return jobs.queue_busy()

    @app.after_request
    def security_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "same-origin"
        response.headers["Content-Security-Policy"] = CSP
        response.headers["X-Frame-Options"] = "DENY"
        return response

    # -- API -------------------------------------------------------------
    @app.get("/api/status")
    def status():
        token = csrf_token()
        response = jsonify(ok=True, authenticated=authenticated(),
                           queueBusy=queue_busy(), version=VERSION,
                           csrfToken=token)
        return set_csrf_cookie(response, token)

    @app.post("/api/login")
    def login():
        if not cfg["PASSWORD_HASH"]:
            return error("password not set", 503)
        now = time.monotonic()
        ip = request.remote_addr or "unknown"
        attempts = [t for t in login_attempts.get(ip, [])
                    if now - t < LOGIN_WINDOW]
        if len(attempts) >= LOGIN_LIMIT:
            login_attempts[ip] = attempts
            return error("too many attempts, wait a minute", 429)
        attempts.append(now)
        login_attempts[ip] = attempts
        body = request.get_json(silent=True) or {}
        password = body.get("password")
        if not isinstance(password, str) or not password:
            return error("wrong password", 401)
        try:
            ok = check_password_hash(cfg["PASSWORD_HASH"], password)
        except Exception:
            ok = False
        if not ok:
            return error("wrong password", 401)
        login_attempts.pop(ip, None)
        session.clear()
        session["auth"] = True
        session.permanent = True
        token = csrf_token()
        response = jsonify(ok=True, authenticated=True, csrfToken=token)
        return set_csrf_cookie(response, token)

    @app.post("/api/logout")
    def logout():
        denied = require_auth()
        if denied:
            return denied
        if not check_csrf():
            return error("bad csrf token", 403)
        session.clear()
        token = csrf_token()
        response = jsonify(ok=True, authenticated=False, csrfToken=token)
        return set_csrf_cookie(response, token)

    @app.get("/api/library")
    def library():
        denied = require_auth()
        if denied:
            return denied
        albums, featured, _index = scan_library(cfg["MUSIC_DIR"],
                                                cfg["DATA_DIR"])
        return jsonify(albums=albums, featuredAlbumId=featured)

    @app.get("/api/songs")
    def songs():
        denied = require_auth()
        if denied:
            return denied
        found = scan_songs(cfg["MUSIC_DIR"], cfg["DATA_DIR"])
        public = [{k: v for k, v in song.items()
                   if not k.startswith("_")} for song in found]
        return jsonify(songs=public, count=len(public))

    @app.get("/api/stream/<track_id>")
    def stream(track_id):
        denied = require_auth()
        if denied:
            return denied
        _albums, _featured, index = scan_library(cfg["MUSIC_DIR"])
        record = index.get(track_id)
        if not record or record["kind"] != "track" or not os.path.isfile(record["path"]):
            return error("not found", 404)
        response = send_file(record["path"], conditional=True,
                             mimetype=MIMETYPES.get(record["ext"],
                                                    "application/octet-stream"))
        response.headers["Cache-Control"] = "private, max-age=3600"
        return response

    @app.get("/api/genre/<track_id>")
    def genre(track_id):
        denied = require_auth()
        if denied:
            return denied
        albums, _featured, _index = scan_library(cfg["MUSIC_DIR"])
        for album in albums:
            if any(track["id"] == track_id for track in album["tracks"]):
                return jsonify(genre=genres.find(album))
        return error("not found", 404)

    @app.get("/api/cover/<item_id>")
    def cover(item_id):
        denied = require_auth()
        if denied:
            return denied
        _albums, _featured, index = scan_library(cfg["MUSIC_DIR"])
        record = index.get(item_id)
        if not record or not record.get("cover"):
            return error("not found", 404)
        data, mimetype = record["cover"]
        etag = hashlib.sha256(data).hexdigest()
        if request.headers.get("If-None-Match", "").strip('"') == etag:
            return "", 304
        from io import BytesIO

        response = send_file(BytesIO(data), mimetype=mimetype)
        response.headers["ETag"] = '"%s"' % etag
        response.headers["Cache-Control"] = "private, max-age=86400"
        return response


    # -- Phase 2: preview + jobs --------------------------------------
    def require_auth_csrf():
        denied = require_auth()
        if denied:
            return denied
        if not check_csrf():
            return error("bad csrf token", 403)
        return None

    @app.post("/api/preview")
    def preview():
        denied = require_auth_csrf()
        if denied:
            return denied
        try:
            request_data = validate_album_input(request.get_json(silent=True))
            return jsonify(jobs.preview(request_data))
        except JobError as exc:
            return jsonify(error=exc.message, **exc.extra), exc.status
        except Exception:
            return error("album lookup failed, try again", 502)

    @app.post("/api/jobs")
    def create_job():
        denied = require_auth_csrf()
        if denied:
            return denied
        try:
            request_data = validate_album_input(request.get_json(silent=True))
            return jsonify(job=jobs.create_job(request_data)), 201
        except JobError as exc:
            return jsonify(error=exc.message, **exc.extra), exc.status
        except Exception:
            return error("album lookup failed, try again", 502)


    # -- PLAN-V2 Phase 2: single song ----------------------------------
    def song_rate_limited():
        now = time.monotonic()
        ip = request.remote_addr or "unknown"
        attempts = [t for t in song_attempts.get(ip, [])
                    if now - t < SONG_WINDOW]
        if len(attempts) >= cfg.get("SONG_LIMIT", SONG_LIMIT):
            song_attempts[ip] = attempts
            return error("too many song searches, wait a minute", 429)
        attempts.append(now)
        song_attempts[ip] = attempts
        return None

    @app.post("/api/song-search")
    def song_search():
        denied = require_auth_csrf()
        if denied:
            return denied
        try:
            request_data = validate_song_search_input(
                request.get_json(silent=True))
            limited = song_rate_limited()
            if limited:
                return limited
            return jsonify(jobs.search_songs(request_data))
        except JobError as exc:
            return jsonify(error=exc.message, **exc.extra), exc.status
        except Exception:
            return error("song search failed, try again", 502)

    @app.post("/api/song-preview")
    def song_preview():
        denied = require_auth_csrf()
        if denied:
            return denied
        try:
            dz_id = validate_song_id_input(request.get_json(silent=True))
            limited = song_rate_limited()
            if limited:
                return limited
            return jsonify(jobs.preview_song(dz_id))
        except JobError as exc:
            return jsonify(error=exc.message, **exc.extra), exc.status
        except Exception:
            return error("song lookup failed, try again", 502)

    @app.post("/api/song-jobs")
    def create_song_job():
        denied = require_auth_csrf()
        if denied:
            return denied
        try:
            dz_id = validate_song_id_input(request.get_json(silent=True))
            limited = song_rate_limited()
            if limited:
                return limited
            return jsonify(job=jobs.create_song_job(dz_id)), 201
        except JobError as exc:
            return jsonify(error=exc.message, **exc.extra), exc.status
        except Exception:
            return error("song lookup failed, try again", 502)

    @app.get("/api/jobs")
    def list_jobs():
        denied = require_auth()
        if denied:
            return denied
        return jsonify(jobs=jobs.list_jobs(),
                       activeJobs=jobs.active_count())

    @app.post("/api/jobs/<job_id>/retry")
    def retry_job(job_id):
        denied = require_auth_csrf()
        if denied:
            return denied
        try:
            return jsonify(job=jobs.retry(job_id))
        except JobError as exc:
            return jsonify(error=exc.message, **exc.extra), exc.status


    # -- PLAN-V2 Phase 5: artist job control -------------------------
    def job_control(action, job_id):
        denied = require_auth_csrf()
        if denied:
            return denied
        try:
            return jsonify(job=getattr(jobs, action)(job_id))
        except JobError as exc:
            return jsonify(error=exc.message, **exc.extra), exc.status

    @app.post("/api/jobs/<job_id>/pause")
    def pause_job(job_id):
        return job_control("pause", job_id)

    @app.post("/api/jobs/<job_id>/resume")
    def resume_job(job_id):
        return job_control("resume", job_id)

    @app.post("/api/jobs/<job_id>/cancel")
    def cancel_job(job_id):
        return job_control("cancel", job_id)

    # -- Phase 3: review ---------------------------------------------
    @app.get("/api/review")
    def list_review():
        denied = require_auth()
        if denied:
            return denied
        items = review.list_items()
        return jsonify(items=items, count=len(items))

    @app.get("/api/review/<item_id>/stream")
    def review_stream(item_id):
        denied = require_auth()
        if denied:
            return denied
        record = review.get(item_id)
        if not record or not os.path.isfile(record["path"]):
            return error("not found", 404)
        response = send_file(record["path"], conditional=True,
                             mimetype=MIMETYPES.get(record["ext"],
                                                    "application/octet-stream"))
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.post("/api/review/<item_id>")
    def decide_review(item_id):
        denied = require_auth_csrf()
        if denied:
            return denied
        body = request.get_json(silent=True) or {}
        try:
            return jsonify(review.decide(item_id, body.get("action")))
        except ReviewError as exc:
            return error(exc.message, exc.status)

    # -- PLAN-V2 Phase 3: playlists + player settings ------------------
    def playlist_call(fn, status=200):
        try:
            return jsonify(fn()), status
        except PlaylistError as exc:
            return error(exc.message, exc.status)

    @app.get("/api/playlists")
    def list_playlists():
        denied = require_auth()
        if denied:
            return denied
        return playlist_call(playlists.list_playlists)

    @app.post("/api/playlists")
    def create_playlist():
        denied = require_auth_csrf()
        if denied:
            return denied
        return playlist_call(
            lambda: playlists.create(request.get_json(silent=True)), 201)

    @app.patch("/api/playlists/<playlist_id>")
    def rename_playlist(playlist_id):
        denied = require_auth_csrf()
        if denied:
            return denied
        return playlist_call(lambda: playlists.rename(
            playlist_id, request.get_json(silent=True)))

    @app.delete("/api/playlists/<playlist_id>")
    def delete_playlist(playlist_id):
        denied = require_auth_csrf()
        if denied:
            return denied
        return playlist_call(lambda: playlists.delete(playlist_id))

    @app.post("/api/playlists/<playlist_id>/entries")
    def add_playlist_entries(playlist_id):
        denied = require_auth_csrf()
        if denied:
            return denied
        return playlist_call(lambda: playlists.add_entries(
            playlist_id, request.get_json(silent=True)), 201)

    @app.delete("/api/playlists/<playlist_id>/entries/<int:index>")
    def remove_playlist_entry(playlist_id, index):
        denied = require_auth_csrf()
        if denied:
            return denied
        return playlist_call(
            lambda: playlists.remove_entry(playlist_id, index))

    @app.post("/api/playlists/<playlist_id>/move")
    def move_playlist_entry(playlist_id):
        denied = require_auth_csrf()
        if denied:
            return denied
        return playlist_call(lambda: playlists.move_entry(
            playlist_id, request.get_json(silent=True)))

    @app.get("/api/player-settings")
    def player_settings():
        denied = require_auth()
        if denied:
            return denied
        return playlist_call(playlists.get_settings)

    @app.patch("/api/player-settings")
    def update_player_settings():
        denied = require_auth_csrf()
        if denied:
            return denied
        return playlist_call(lambda: playlists.update_settings(
            request.get_json(silent=True)))

    # -- PLAN-V2 Phase 4: import a YouTube playlist ------------------
    def import_rate_limited():
        now = time.monotonic()
        ip = request.remote_addr or "unknown"
        attempts = [t for t in import_attempts.get(ip, [])
                    if now - t < IMPORT_WINDOW]
        if len(attempts) >= cfg.get("IMPORT_LIMIT", IMPORT_LIMIT):
            import_attempts[ip] = attempts
            return error("too many imports, wait a minute", 429)
        attempts.append(now)
        import_attempts[ip] = attempts
        return None

    @app.post("/api/import/preview")
    def import_preview():
        denied = require_auth_csrf()
        if denied:
            return denied
        limited = import_rate_limited()
        if limited:
            return limited
        try:
            return jsonify(yt_import.preview(
                request.get_json(silent=True)))
        except ImportError_ as exc:
            return error(exc.message, exc.status)
        except Exception:
            return error("The playlist could not be read. "
                         "Try again.", 502)

    @app.post("/api/import/confirm")
    def import_confirm():
        denied = require_auth_csrf()
        if denied:
            return denied
        limited = import_rate_limited()
        if limited:
            return limited
        try:
            return jsonify(yt_import.confirm(
                request.get_json(silent=True))), 201
        except ImportError_ as exc:
            return error(exc.message, exc.status)
        except Exception:
            return error("The import could not be finished. "
                         "Try again.", 502)

    # -- PLAN-V2 Phase 5: all songs of an artist ---------------------
    def artist_rate_limited():
        now = time.monotonic()
        ip = request.remote_addr or "unknown"
        attempts = [t for t in artist_attempts.get(ip, [])
                    if now - t < ARTIST_WINDOW]
        if len(attempts) >= cfg.get("ARTIST_LIMIT", ARTIST_LIMIT):
            artist_attempts[ip] = attempts
            return error("too many artist searches, wait a minute", 429)
        attempts.append(now)
        artist_attempts[ip] = attempts
        return None

    def artist_call(fn, status=200):
        denied = require_auth_csrf()
        if denied:
            return denied
        limited = artist_rate_limited()
        if limited:
            return limited
        try:
            return jsonify(fn()), status
        except JobError as exc:
            return jsonify(error=exc.message, **exc.extra), exc.status
        except Exception:
            return error("artist lookup failed, try again", 502)

    @app.post("/api/artist-search")
    def artist_search():
        return artist_call(lambda: artist.search(
            validate_artist_search_input(request.get_json(silent=True))))

    @app.post("/api/artist-preview")
    def artist_preview():
        return artist_call(lambda: artist.preview(
            validate_song_id_input(request.get_json(silent=True))))

    @app.post("/api/artist-jobs")
    def create_artist_job():
        return artist_call(
            lambda: artist.confirm(request.get_json(silent=True)), 201)

    # -- PLAN-V2 Phase 6: Discover -----------------------------------
    def discover_rate_limited(refresh):
        # Cached loads and forced refetches have separate buckets: a
        # refetch runs yt-dlp searches, a cached load does not.
        bucket = discover_refresh_attempts if refresh \
            else discover_attempts
        limit = cfg.get("DISCOVER_REFRESH_LIMIT",
                        DISCOVER_REFRESH_LIMIT) if refresh \
            else cfg.get("DISCOVER_LIMIT", DISCOVER_LIMIT)
        now = time.monotonic()
        ip = request.remote_addr or "unknown"
        attempts = [t for t in bucket.get(ip, [])
                    if now - t < DISCOVER_WINDOW]
        if len(attempts) >= limit:
            bucket[ip] = attempts
            return error("too many Discover requests, wait a minute",
                         429)
        attempts.append(now)
        bucket[ip] = attempts
        return None

    @app.get("/api/discover")
    def discover_suggestions():
        denied = require_auth()
        if denied:
            return denied
        refresh = request.args.get("refresh") in ("1", "true")
        limited = discover_rate_limited(refresh)
        if limited:
            return limited
        try:
            return jsonify(discover.discover(refresh=refresh))
        except Exception:
            # Discover must never break the app: an honest empty
            # section, not an error page.
            return jsonify(available=False, stale=False,
                           reason="unavailable", fetchedAt=None,
                           artists=[], groups=[], total=0)

    @app.route("/api/<path:_rest>", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
    def api_not_found(_rest):
        return error("not found", 404)

    # -- frontend --------------------------------------------------------
    @app.get("/")
    def index_page():
        return _serve_frontend("index.html")

    @app.get("/sw.js")
    def service_worker():
        # The worker script itself must never be cached, or updates strand
        # users on an old shell. Service-Worker-Allowed pins its scope.
        response = _serve_frontend("sw.js", mimetype="text/javascript")
        if response.status_code == 200:
            response.headers["Cache-Control"] = "no-cache"
            response.headers["Service-Worker-Allowed"] = "/"
        return response

    @app.get("/manifest.webmanifest")
    def manifest():
        response = _serve_frontend(
            "manifest.webmanifest", mimetype="application/manifest+json")
        if response.status_code == 200:
            response.headers["Cache-Control"] = "no-cache"
        return response

    @app.get("/<path:path>")
    def spa(path):
        dist = cfg["WEB_DIST"]
        candidate = os.path.normpath(os.path.join(dist, path))
        if (candidate.startswith(os.path.abspath(dist) + os.sep)
                and os.path.isfile(candidate)):
            response = send_from_directory(dist, path)
            if path.startswith("assets/"):
                # Hashed bundle files are immutable per build.
                response.headers["Cache-Control"] = (
                    "public, max-age=31536000, immutable")
            elif path.startswith(("fonts/", "icons/")):
                response.headers["Cache-Control"] = "public, max-age=2592000"
            return response
        return _serve_frontend("index.html")

    def _serve_frontend(name, mimetype=None):
        dist = cfg["WEB_DIST"]
        if not os.path.isfile(os.path.join(dist, name)):
            return error("frontend not built: run the web build (see web/README.md)", 503)
        response = send_from_directory(dist, name, mimetype=mimetype)
        if name == "index.html":
            response.headers["Cache-Control"] = "no-cache"
        return response

    return app


def main():
    cfg = _config()
    app = create_app()
    from waitress import serve

    print("songfetch web on http://127.0.0.1:%d (Tailscale Serve provides HTTPS)"
          % cfg["PORT"], flush=True)
    serve(app, host="127.0.0.1", port=cfg["PORT"], threads=8)


if __name__ == "__main__":
    main()
