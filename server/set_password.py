#!/usr/bin/env python3
"""Choose the songfetch web password, in the terminal only.

  cd ~/songfetch && venv/bin/python server/set_password.py

Prompts twice with echo off, then writes ~/.config/songfetch/env
(chmod 600) with SONGFETCH_PASSWORD_HASH and SONGFETCH_SESSION_SECRET.
The password and its hash are never printed and never enter git.
Existing lines in the env file (including the session secret) are kept.
"""
import getpass
import os
import secrets
import sys
import tempfile

ENV_PATH = os.path.expanduser("~/.config/songfetch/env")


def read_env(path):
    lines = []
    values = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                line = line.rstrip("\n")
                lines.append(line)
                if "=" in line and not line.lstrip().startswith("#"):
                    key, _, value = line.partition("=")
                    values[key.strip()] = value.strip()
    return lines, values


def write_env(path, lines, updates):
    seen = set()
    out = []
    for line in lines:
        key = line.partition("=")[0].strip() if "=" in line else ""
        if key in updates:
            out.append("%s=%s" % (key, updates[key]))
            seen.add(key)
        else:
            out.append(line)
    for key, value in updates.items():
        if key not in seen:
            out.append("%s=%s" % (key, value))
    directory = os.path.dirname(path)
    os.makedirs(directory, mode=0o700, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".env-")
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write("\n".join(out) + "\n")
        os.replace(tmp, path)
        os.chmod(path, 0o600)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def main():
    try:
        from werkzeug.security import generate_password_hash
    except ImportError:
        sys.exit("werkzeug missing: run venv/bin/pip install -r server/requirements.txt first")
    password = getpass.getpass("New songfetch password: ")
    if not password:
        sys.exit("empty password, nothing written")
    again = getpass.getpass("Repeat it: ")
    if password != again:
        sys.exit("passwords do not match, nothing written")
    lines, values = read_env(ENV_PATH)
    # Quoted: the hash contains '$', which a shell sourcing the env file
    # would otherwise expand. systemd EnvironmentFile strips the quotes too.
    updates = {"SONGFETCH_PASSWORD_HASH": "'%s'" % generate_password_hash(password)}
    if not values.get("SONGFETCH_SESSION_SECRET"):
        updates["SONGFETCH_SESSION_SECRET"] = secrets.token_hex(32)
    write_env(ENV_PATH, lines, updates)
    print("Password saved to %s (chmod 600)." % ENV_PATH)
    print("Next: systemctl --user restart songfetch-web")


if __name__ == "__main__":
    main()
