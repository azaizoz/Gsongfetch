import { useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api } from "../api";
import { Art } from "./Art";
import { Icon } from "./Icon";
import { Logo } from "./ui";
import { field, outline, solid } from "../styles";

export function Login({
  onLoggedIn,
  onOffline,
}: {
  onLoggedIn: () => void;
  onOffline: () => void;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!password) {
      setError("Enter your password to continue.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.login(password);
      setPassword("");
      onLoggedIn();
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) {
        setError("No password is set yet. Run server/set_password.py on your home PC first.");
      } else if (err instanceof ApiError && err.status === 429) {
        setError("Too many attempts. Wait a minute and try again.");
      } else if (err instanceof ApiError && err.status === 401) {
        setError("Wrong password.");
      } else {
        setError("Your home PC could not be reached.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="relative grid min-h-dvh place-items-center p-4">
      <div className="pointer-events-none absolute inset-0 opacity-25">
        <Art n={0} hero />
      </div>
      <form
        className="relative w-full max-w-sm rounded-2xl border border-line bg-base p-7"
        onSubmit={submit}
      >
        <Logo />
        <h1 className="mt-8 font-display text-3xl font-extrabold tracking-tight">Welcome back</h1>
        <p className="mb-5 mt-2 text-sm text-muted">
          Enter your password to open your personal music library.
        </p>
        <label htmlFor="password" className="mb-2 block text-sm font-bold">
          Password
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError("");
          }}
          className={field}
          placeholder="Your password"
        />
        {error && (
          <p role="alert" className="mt-2 text-sm text-ink">
            {error}
          </p>
        )}
        <button className={`${solid} mt-4 w-full`} disabled={busy}>
          <Icon name="lock" size={16} /> {busy ? "Unlocking…" : "Unlock library"}
        </button>
        <button type="button" className={`${outline} mt-2 w-full`} onClick={onOffline}>
          <Icon name="device" size={16} /> Listen to saved music
        </button>
        <p className="mt-2 text-center text-sm text-muted">
          Music saved on this device plays without signing in.
        </p>
      </form>
    </main>
  );
}
