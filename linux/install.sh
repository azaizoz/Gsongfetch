#!/bin/bash
# Installs songfetch as a desktop app for this user, from this checkout.
# Rerun after pulling changes. ./linux/install.sh --uninstall removes the menu entry.
cd "$(dirname "$0")/.." || exit 1
ROOT="$PWD"
SHARE="${XDG_DATA_HOME:-$HOME/.local/share}"
ENTRY="$SHARE/applications/io.github.gsongfetch.desktop"
ICON="$SHARE/icons/hicolor/scalable/apps/songfetch.svg"

# An icon theme cache that predates the icon hides it from GTK.
refresh_icons() {
  [ -f "$SHARE/icons/hicolor/icon-theme.cache" ] || return 0
  touch "$SHARE/icons/hicolor"
  command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -q -f -t "$SHARE/icons/hicolor"
  return 0
}

if [ "$1" = --uninstall ]; then
  rm -f "$ENTRY" "$ICON"
  refresh_icons
  echo "removed the menu entry; your music and settings are untouched"
  exit 0
fi

/usr/bin/python3 -c 'import gi; gi.require_version("Gtk","4.0"); gi.require_version("WebKit","6.0"); from gi.repository import Gtk, WebKit' 2>/dev/null || {
  echo "missing GTK 4 / WebKitGTK 6.0 for Python:"
  echo "  Fedora: sudo dnf install python3-gobject gtk4 webkitgtk6.0"
  echo "  Debian/Ubuntu: sudo apt install python3-gi gir1.2-gtk-4.0 gir1.2-webkit-6.0"
  exit 1
}
command -v npm >/dev/null || { echo "missing: npm (install it first)"; exit 1; }

./setup.sh || exit 1
venv/bin/pip install -q -r server/requirements.txt || exit 1
(cd web && npm ci --no-audit --no-fund && npm run build) || exit 1

if ! grep -q '^SONGFETCH_PASSWORD_HASH=' "$HOME/.config/songfetch/env" 2>/dev/null; then
  if [ -t 0 ]; then venv/bin/python server/set_password.py || exit 1
  else echo "no password yet: run venv/bin/python server/set_password.py"; fi
fi

mkdir -p "$(dirname "$ENTRY")" "$(dirname "$ICON")"
cp linux/songfetch.svg "$ICON"
refresh_icons
# Quoted so that a checkout path with spaces still launches.
cat > "$ENTRY" <<ENTRY_END
[Desktop Entry]
Type=Application
Name=songfetch
Comment=Your personal music library
Exec=/usr/bin/python3 "$ROOT/linux/desktop.py"
Icon=songfetch
Categories=AudioVideo;Audio;Player;
StartupWMClass=io.github.gsongfetch
Terminal=false
ENTRY_END
echo "installed: open songfetch from your applications menu"
