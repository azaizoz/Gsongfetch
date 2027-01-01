import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { Icon } from "./Icon";
import type { Glyph } from "./Icon";
import { iconButton } from "../styles";

export function Logo() {
  return (
    <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-[11px] bg-lime text-[#171e10] sm:size-9">
        <Icon name="wave" size={22} />
      </span>
      <span className="whitespace-nowrap font-display text-[20px] font-extrabold tracking-[-.065em] sm:text-[22px]">
        songfetch<span className="text-lime">.</span>
      </span>
    </div>
  );
}

export function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={label}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.currentTarget === e.target) close();
      }}
      className={`${wide ? "max-w-[948px]" : "max-w-[480px]"} m-auto max-h-[90dvh] w-[calc(100%-32px)] overflow-auto rounded-2xl border border-line bg-panel p-5 text-ink sm:p-6`}
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id={label} className="font-display text-xl font-extrabold">
          {title}
        </h2>
        <button className={iconButton} onClick={close} aria-label="Close">
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function Empty({
  icon,
  title,
  detail,
  action,
}: {
  icon: Glyph;
  title: string;
  detail: string;
  action?: ReactNode;
}) {
  return (
    <div className="grid min-h-55 place-items-center rounded-2xl border border-dashed border-line px-5 py-8 text-center">
      <div>
        <span className="mx-auto mb-4 grid size-12 place-items-center rounded-xl bg-panel text-lime">
          <Icon name={icon} />
        </span>
        <h3 className="font-display text-lg font-bold">{title}</h3>
        <p className="mt-1 text-sm text-muted">{detail}</p>
        {action && <div className="mt-5">{action}</div>}
      </div>
    </div>
  );
}

export function TitleBlock({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="mb-6">
      <h1 className="font-display text-[34px] font-extrabold leading-tight tracking-[-.055em] sm:text-[42px]">
        {title}
      </h1>
      <p className="mt-1.5 text-sm text-muted sm:text-[15px]">{sub}</p>
    </div>
  );
}

export function Badge({ children }: { children: ReactNode }) {
  const good = ["Done", "Saved", "Connected", "Downloading"].includes(
    String(children),
  );
  const warn = String(children) === "Done with errors";
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-bold ${good ? "bg-lime/10 text-lime" : warn ? "bg-amber-400/10 text-amber-300" : "bg-white/8 text-ink"}`}
    >
      <span className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}
