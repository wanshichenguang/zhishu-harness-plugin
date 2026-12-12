/** Line icons of the editor header and canvas tools, drawn in the current colour. */
const paths = {
  play: 'M7 4.5v15l12-7.5z',
  history: 'M12 7v5l3 2 M3.5 12a8.5 8.5 0 102.5-6 M3 4v4h4',
  checklist: 'M9 6h11 M9 12h11 M9 18h11 M4 5.5l1 1 2-2 M4 11.5l1 1 2-2 M4 17.5l1 1 2-2',
  environment: 'M8 4H6a2 2 0 00-2 2v4l-2 2 2 2v4a2 2 0 002 2h2 M16 4h2a2 2 0 012 2v4l2 2-2 2v4a2 2 0 01-2 2h-2 M9 9l6 6 M15 9l-6 6',
  versions: 'M12 8v4l2.5 1.5 M4 4v5h5 M4.6 15a8 8 0 101.3-8.4L4 9',
  inspect: 'M4 5h16v11H4z M8 20h8 M12 16v4 M8 9h3 M8 12h6',
  chevron: 'M6 9l6 6 6-6',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
  back: 'M15 18l-6-6 6-6',
  conversation: 'M4 5h16v11H9l-5 4z M8 9h8 M8 12.5h5',
  features: 'M4 7h10 M18 7h2 M4 17h2 M10 17h10 M16 5v4 M8 15v4',
  chat: 'M4 5h16v11H9l-5 4z',
  diff: 'M6 4v9a3 3 0 003 3h9 M15 13l3 3-3 3 M18 9V4',
} as const

/**
 * One header icon.
 * @param props - icon name.
 * @returns a 16px stroke icon.
 */
export function HeaderIcon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>
}
