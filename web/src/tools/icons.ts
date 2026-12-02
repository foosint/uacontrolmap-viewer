/** Built-in marker icon set: 24x24 SVG path data, drawn to a canvas for map.addImage. */
export interface IconDef {
  id: string;
  name: string;
  /** Filled with the marker colour (with a white outline). */
  paths: string[];
  /** Filled white on top (details). */
  white?: string[];
  /** Where the image touches the map point. */
  anchor: 'bottom' | 'center';
}

const CIRCLE = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

export const MARKER_ICONS: readonly IconDef[] = [
  { id: 'pin', name: 'Pin', anchor: 'bottom', paths: ['M12 1C8 1 5 4 5 8.5c0 5.5 7 15.5 7 15.5s7-10 7-15.5C19 4 16 1 12 1z'], white: [CIRCLE(12, 8.5, 2.8)] },
  { id: 'star', name: 'Star', anchor: 'center', paths: ['M12 2l3 6.9 7.5.7-5.6 5 1.7 7.4L12 18l-6.6 4 1.7-7.4-5.6-5 7.5-.7z'] },
  { id: 'flag', name: 'Flag', anchor: 'bottom', paths: ['M5 24V2h2.2v1h12.3l-3.2 5.2 3.2 5.2H7.2V24z'] },
  { id: 'cross', name: 'Cross', anchor: 'center', paths: ['M4 6.5L6.5 4 12 9.5 17.5 4 20 6.5 14.5 12 20 17.5 17.5 20 12 14.5 6.5 20 4 17.5 9.5 12z'] },
  { id: 'circle', name: 'Circle', anchor: 'center', paths: [CIRCLE(12, 12, 9)] },
  { id: 'warning', name: 'Warning', anchor: 'center', paths: ['M12 2L1 21h22z'], white: ['M11 9h2v6h-2z', 'M11 16.5h2v2.2h-2z'] },
  { id: 'dot', name: 'Unit dot', anchor: 'center', paths: [CIRCLE(12, 12, 9)], white: [CIRCLE(12, 12, 5.6)] },
];

export const iconById = (id: string): IconDef => MARKER_ICONS.find((i) => i.id === id) ?? MARKER_ICONS[0];

export const MARKER_IMAGE_PX = 64;

/** Render an icon in a colour to ImageData (64x64, used with pixelRatio 2). */
export function markerImageData(icon: string, color: string): ImageData {
  const def = iconById(icon);
  const s = MARKER_IMAGE_PX;
  const cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const g = cv.getContext('2d')!;
  g.setTransform(2.4, 0, 0, 2.4, 3.2, 3.2);
  g.lineJoin = 'round';
  g.lineWidth = 2;
  g.strokeStyle = '#ffffff';
  const paths = def.paths.map((d) => new Path2D(d));
  for (const p of paths) g.stroke(p);
  g.fillStyle = color;
  for (const p of paths) g.fill(p, 'evenodd');
  g.fillStyle = '#ffffff';
  for (const d of def.white ?? []) g.fill(new Path2D(d), 'evenodd');
  if (icon === 'dot') { g.fillStyle = color; g.fill(new Path2D(CIRCLE(12, 12, 2.6))); }
  return g.getImageData(0, 0, s, s);
}

/** Small inline SVG (static markup) for palette buttons. */
export function iconSvg(def: IconDef): string {
  const white = (def.white ?? []).map((d) => `<path d="${d}" fill="#fff" fill-rule="evenodd"/>`).join('');
  const dot = def.id === 'dot' ? `<path d="${CIRCLE(12, 12, 2.6)}"/>` : '';
  return `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">${def.paths.map((d) => `<path d="${d}" fill-rule="evenodd"/>`).join('')}${white}${dot}</svg>`;
}
