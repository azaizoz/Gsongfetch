#!/usr/bin/env python3
"""songfetch as a Linux desktop app: a GTK 4 window around the local web app.

Runs on the system Python (it needs PyGObject and WebKitGTK 6.0); the server it
starts runs on the repo's venv/. A server already listening on the port, such as
the systemd service, is used as it is.
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("WebKit", "6.0")
from gi.repository import Gio, GLib, Gtk, WebKit  # noqa: E402

APP_ID = "io.github.gsongfetch"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PYTHON = os.path.join(ROOT, "venv", "bin", "python")
ENV_FILE = os.path.expanduser("~/.config/songfetch/env")
START_TIMEOUT = 20


def read_env(path=ENV_FILE):
    values = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                key, sep, value = line.strip().partition("=")
                if sep and not key.startswith("#"):
                    values[key.strip()] = value.strip().strip("'\"")
    return values


def status(url):
    """The server's /api/status, or None when songfetch does not answer."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(url + "/api/status", timeout=2) as response:
            body = json.load(response)
    except (OSError, ValueError):
        return None
    return body if isinstance(body, dict) and "queueBusy" in body else None


class Server:
    def __init__(self):
        self.env = dict(read_env(), **os.environ)
        self.url = "http://127.0.0.1:%d" % int(self.env.get("SONGFETCH_PORT") or 8770)
        self.process = None

    def start(self):
        """Make sure a server answers; returns an error message or None."""
        if status(self.url):
            return None
        if not os.path.exists(PYTHON) or not os.path.exists(
                os.path.join(ROOT, "web", "dist", "index.html")):
            return "Not installed yet. Run linux/install.sh first."
        if not self.env.get("SONGFETCH_PASSWORD_HASH"):
            return ("No password set. Run in a terminal:\n"
                    "venv/bin/python server/set_password.py")
        state = os.path.join(GLib.get_user_state_dir(), "songfetch")
        os.makedirs(state, exist_ok=True)
        log_path = os.path.join(state, "server.log")
        with open(log_path, "ab") as log:
            # Its own session, so a download can outlive the window.
            self.process = subprocess.Popen(
                [PYTHON, "-m", "server"], cwd=ROOT, env=self.env,
                stdout=log, stderr=log, start_new_session=True)
        deadline = time.monotonic() + START_TIMEOUT
        while time.monotonic() < deadline and self.process.poll() is None:
            if status(self.url):
                return None
            time.sleep(0.1)
        return "The server did not start. See " + log_path

    def stop(self):
        """Stop the server we started, unless it is still downloading."""
        if not self.process or self.process.poll() is not None:
            return
        body = status(self.url)
        if body and body["queueBusy"]:
            return
        self.process.terminate()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()


def make_webview(data_dir, cache_dir):
    """A web view that keeps the sign-in and saved music between runs."""
    session = WebKit.NetworkSession.new(data_dir, cache_dir)
    session.get_cookie_manager().set_persistent_storage(
        os.path.join(data_dir, "cookies.sqlite"),
        WebKit.CookiePersistentStorage.SQLITE)
    # A music player: starting a song never needs a fresh click.
    policies = WebKit.WebsitePolicies(autoplay=WebKit.AutoplayPolicy.ALLOW)
    return WebKit.WebView(network_session=session, website_policies=policies)


class App(Gtk.Application):
    def __init__(self):
        super().__init__(application_id=APP_ID)
        self.server = Server()

    def do_activate(self):
        window = self.get_active_window()
        if window:
            window.present()
            return
        window = Gtk.ApplicationWindow(application=self, title="songfetch")
        window.set_default_size(1200, 800)
        window.set_icon_name("songfetch")
        error = self.server.start()
        if error:
            label = Gtk.Label(label=error, wrap=True, selectable=True,
                              margin_start=32, margin_end=32)
            window.set_child(label)
        else:
            view = make_webview(
                os.path.join(GLib.get_user_data_dir(), "songfetch"),
                os.path.join(GLib.get_user_cache_dir(), "songfetch"))
            view.connect("decide-policy", self.decide_policy)
            # Our own page may raise "downloads paused" notifications.
            view.get_context().initialize_notification_permissions(
                [WebKit.SecurityOrigin.new_for_uri(self.server.url)], [])
            view.load_uri(self.server.url + "/")
            window.set_child(view)
        window.present()

    def decide_policy(self, _view, decision, kind):
        """Links that leave the app open in the normal browser."""
        if kind == WebKit.PolicyDecisionType.RESPONSE:
            return False
        uri = decision.get_navigation_action().get_request().get_uri()
        if uri == self.server.url or uri.startswith(
                (self.server.url + "/", "blob:", "about:")):
            return False
        if uri.startswith(("https://", "http://")):
            Gio.AppInfo.launch_default_for_uri(uri, None)
        decision.ignore()
        return True

    def do_shutdown(self):
        self.server.stop()
        Gtk.Application.do_shutdown(self)


if __name__ == "__main__":
    GLib.set_prgname(APP_ID)
    sys.exit(App().run(sys.argv))
