const glyphs = {
  sliders: "M5 4v6m0 4v6m-2-10h4M12 4v10m0 4v2m-2-6h4M19 4v2m0 4v10m-2-14h4",
  wave: "M2 12h3l3-7 4 14 4-14 3 7h3",
  library: "M4 5v14M9 5v14m5-13 5 12",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  review: "M4 5h16v12H9l-5 4V5Zm4 5h8m-8 3h5",
  device: "M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm4 15h2",
  search: "M21 21l-5-5m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z",
  plus: "M12 5v14M5 12h14",
  play: "m9 5 11 7-11 7Z",
  pause: "M9 5v14m6-14v14",
  next: "m5 5 11 7-11 7ZM19 5v14",
  prev: "m19 5-11 7 11 7ZM5 5v14",
  shuffle:
    "M3 6h3c5 0 7 12 12 12h3m-4-4 4 4-4 4M3 18h3c2 0 3-2 4-4m4-4c1-2 2-4 4-4h3m-4-4 4 4-4 4",
  repeat: "m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3",
  up: "m6 15 6-6 6 6",
  down: "m6 9 6 6 6-6",
  right: "m9 6 6 6-6 6",
  back: "M20 12H4m7-7-7 7 7 7",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  check: "m5 12 4 4L19 6",
  server: "M4 5h16v6H4zm0 8h16v6H4zm3-5h.01M7 16h.01",
  logout: "M10 4H4v16h6m4-13 5 5-5 5m-6-5h11",
  close: "m6 6 12 12M6 18 18 6",
  grid: "M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z",
  list: "M8 5h12M8 12h12M8 19h12M4 5h.01M4 12h.01M4 19h.01",
  volume: "M3 9h4l5-4v14l-5-4H3zm13 0a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12",
  mute: "M3 9h4l5-4v14l-5-4H3zm13 0 5 6m0-6-5 6",
  alert: "M12 8v5m0 4h.01M10 4 2 18a1 1 0 0 0 1 2h18a1 1 0 0 0 1-2L14 4a2 2 0 0 0-4 0Z",
  music: "M9 18V5l11-2v13M9 18c0 3-6 4-6 1s6-4 6-1Zm11-2c0 3-6 4-6 1s6-4 6-1Z",
  trash: "M4 7h16m-10 4v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3",
  lock: "M6 10h12v11H6zm2 0V7a4 4 0 0 1 8 0v3",
  sort: "M4 6h16M7 12h10m-7 6h4",
  playlist: "M9 6h12M9 12h12M9 18h7M4 5v14l5-3.5Z",
  edit: "M4 20h4L19.5 8.5a2.12 2.12 0 0 0-3-3L5 17v3Z",
  compass: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm3.5-12.5-2 5-5 2 2-5Z",
  repeatOne: "m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3M12 9v6",
};

export type Glyph = keyof typeof glyphs;

export function Icon({ name, size = 20 }: { name: Glyph; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={name === "play" ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={name === "more" ? 3 : 1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={glyphs[name]} />
    </svg>
  );
}
