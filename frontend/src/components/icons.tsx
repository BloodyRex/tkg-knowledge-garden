// Minimal inline SVG icon set (no external icon dependency for Phase 1).

interface IconProps {
  className?: string
}

const paths = {
  search: 'M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z',
  plus: 'M12 4.5v15m7.5-7.5h-15',
  x: 'M6 18L18 6M6 6l12 12',
  sun: 'M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z',
  moon:
    'M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z',
  more: 'M6.75 12a.75.75 0 11-1.5 0 .75.75 0 011.5 0zM12.75 12a.75.75 0 11-1.5 0 .75.75 0 011.5 0zM18.75 12a.75.75 0 11-1.5 0 .75.75 0 011.5 0z',
  logo: 'M12 3v18m0-13.5c3.5-2.5 7.5-1 7.5 2.5s-4 5-7.5 2.5m0 3c-3.5-2.5-7.5-1-7.5 2.5s4 5 7.5 2.5',
  chevronRight: 'M9 5l7 7-7 7',
  chevronLeft: 'M15 19l-7-7 7-7',
  check: 'M5 13l4 4L19 7',
  link: 'M10 13a5 5 0 007.07 0l2.12-2.12a5 5 0 00-7.07-7.07L10.7 5.22M14 11a5 5 0 00-7.07 0L4.81 13.12a5 5 0 007.07 7.07L13.3 18.78',
  sparkle:
    'M12 3l1.9 5.6 5.6 1.9-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9L12 3zM19 17l.7 2.1 2.1.7-2.1.7L19 22l-.7-1.5-2.1-.7 2.1-.7L19 17z',
  book: 'M4 19.5A2.5 2.5 0 016.5 17H20M4 19.5A2.5 2.5 0 006.5 22H20V2H6.5A2.5 2.5 0 004 4.5v15z',
  arrowUpRight: 'M7 17L17 7M9 7h8v8',
  crosshair: 'M12 3v3m0 12v3M3 12h3m12 0h3M12 8a4 4 0 100 8 4 4 0 000-8z',
  child: 'M5 5v7a4 4 0 004 4h10M15 12l4 4-4 4',
  parent: 'M5 19v-7a4 4 0 014-4h10M15 4l4 4-4 4',
  insert: 'M4 12h7M13 12h7M12 6v12',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6',
  unlink: 'M9 15l-2 2a4 4 0 01-5.7-5.7l2-2M15 9l2-2a4 4 0 015.7 5.7l-2 2M8 16l8-8',
  dashed: 'M4 12h4M12 12h4M20 12h0.01',
  line: 'M4 12h16',
}

export function Icon({ name, className }: IconProps & { name: keyof typeof paths }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}
