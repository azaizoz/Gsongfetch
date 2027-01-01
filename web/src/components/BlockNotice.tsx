import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import type { Job } from "../api";
import { blockDetail, blockKey, blockTitle, currentBlock } from "../blockLogic";
import { outline, solid } from "../styles";
import { Icon } from "./Icon";
import { Modal } from "./ui";

const SEEN = "songfetch-block-notified";
const DISMISSED = "songfetch-block-dismissed";

/** A system notification, through the service worker where there is one
 * (Android refuses `new Notification`). */
async function showSystemNotification(title: string, body: string) {
  const options = { body, tag: "songfetch-block", icon: "/icons/icon-192.png" };
  try {
    const worker = await navigator.serviceWorker?.getRegistration();
    if (worker) await worker.showNotification(title, options);
    else new Notification(title, options);
  } catch {
    // The banner still tells the user.
  }
}

/** Banner on every screen while YouTube blocks downloads. */
export function BlockNotice({
  jobs,
  reload,
  notify,
}: {
  jobs: Job[];
  reload: () => void;
  notify: (message: string) => void;
}) {
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED));
  const [permission, setPermission] = useState(() =>
    "Notification" in window ? Notification.permission : "denied",
  );
  const [guide, setGuide] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const found = currentBlock(jobs);
  const key = found ? blockKey(found) : null;

  // Keeps "resume after …" honest, and picks up a retry made elsewhere
  // or the home PC getting through after its own wait.
  useEffect(() => {
    if (!key) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      reload();
    }, 30000);
    return () => window.clearInterval(timer);
  }, [key, reload]);

  useEffect(() => {
    if (!found || permission !== "granted") return;
    if (localStorage.getItem(SEEN) === key) return;
    localStorage.setItem(SEEN, key as string);
    void showSystemNotification(blockTitle(found), blockDetail(found, Date.now()));
  }, [key, permission]);

  if (!found || key === dismissed) return null;
  const { job, block } = found;

  async function resume() {
    setBusy(true);
    try {
      await api.retryJob(job.id);
      notify("Download queued again.");
      reload();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : "Retry failed. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      role="alert"
      className="mb-5 rounded-2xl border border-amber-400/40 bg-amber-400/10 p-4"
    >
      <div className="flex items-start gap-3">
        <span className="shrink-0 text-amber-300">
          <Icon name="alert" size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-bold">{blockTitle(found)}</h2>
          <p className="mt-1 text-sm">{blockDetail(found, now)}</p>
        </div>
        <button
          aria-label="Dismiss"
          className="grid size-11 shrink-0 place-items-center rounded-md"
          onClick={() => {
            localStorage.setItem(DISMISSED, key as string);
            setDismissed(key);
          }}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {!block.waiting && (
          <button className={solid} disabled={busy} onClick={() => void resume()}>
            <Icon name="play" size={17} />
            {busy ? "Queueing…" : "Resume download"}
          </button>
        )}
        <button className={outline} onClick={() => setGuide(true)}>
          {block.hasCookies ? "Renew cookies" : "How to add cookies"}
        </button>
        {permission === "default" && (
          <button
            className={outline}
            onClick={() => void Notification.requestPermission().then(setPermission)}
          >
            Notify me next time
          </button>
        )}
      </div>
      {guide && <CookieGuide path={block.cookiesPath} close={() => setGuide(false)} />}
    </section>
  );
}

function CookieGuide({ path, close }: { path: string; close: () => void }) {
  return (
    <Modal title="Add your YouTube cookies" close={close}>
      <p className="text-sm text-muted">
        Cookies let yt-dlp download as a signed-in account, which passes the bot check and
        raises the hourly limit. YouTube can ban an account used this way, so use a spare
        one, not your main account.
      </p>
      <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm">
        <li>
          On a computer, install the “Get cookies.txt LOCALLY” extension (Chrome) or
          “cookies.txt” (Firefox), and allow it in private windows.
        </li>
        <li>Open a private window and sign in to YouTube with the spare account.</li>
        <li>
          In the same tab, go to <code className="break-all">youtube.com/robots.txt</code>.
          Keep it the only private tab.
        </li>
        <li>Export the youtube.com cookies in Netscape format, then close the private window.</li>
        <li>
          Save the file on your home PC as <code className="break-all">{path}</code>
        </li>
        <li>Press “Resume download”. No restart is needed.</li>
      </ol>
      <p className="mt-4 text-sm text-muted">
        The file signs in as that account: keep it private and never share it.
      </p>
    </Modal>
  );
}
