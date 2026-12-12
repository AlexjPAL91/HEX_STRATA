import { createContext, createElement, useContext } from 'react';

// How Hex looks for everyone (Admin › Appearance). Kept in step with server/src/modules/strata/look.js.
export const SECTIONS = [
  ['estate', 'Estate map', 'The database estate, in the map style chosen above'],
  ['tiles', 'Figure tiles', 'Open, needs action, needs a look, finished'],
  ['attention', 'Needs attention', 'Records that need someone, worst first'],
  ['status', 'Where things stand', 'Every list by status'],
  ['places', 'Open work by place', 'Unfinished records by database or site'],
  ['recent', 'Latest added', 'The newest records'],
  ['pages', 'Everything in Hex', 'A card for every page'],
];
export const DEFAULT_LOOK = {
  brand: { name: 'Hex', tagline: 'by Strata', logo: null, scheme: 'hex', accent: null, mode: 'system', density: 'comfortable' },
  estate: { style: 'iso', colourBy: 'status', pipelines: true, canvas: 'dark', labels: 'full' },
  tables: { style: 'cards', columns: 6, links: 'straight' },
  dashboard: { sections: SECTIONS.map(([id]) => ({ id, on: true })), tiles: 'cards', chart: 'bars', columns: 2 },
};
// [id, name, accent, brand, family]: futuristic schemes first, then the classic ones
export const SCHEMES = [['hex', 'Hex', '#3EFD19', '#0B2E24', 'future'],
  ['cyber', 'Cyber', '#00E5FF', '#04161F', 'future'],
  ['ultraviolet', 'Ultraviolet', '#A66BFF', '#140A2E', 'future'],
  ['synthwave', 'Synthwave', '#FF3DCB', '#22082B', 'future'],
  ['terminal', 'Terminal', '#FFB000', '#161004', 'future'],
  ['plasma', 'Plasma', '#FF5A1F', '#230A06', 'future'],
  ['ion', 'Ion', '#3D8BFF', '#050B26', 'future'],
  ['acid', 'Acid', '#D4FF1F', '#12160A', 'future'],
  ['quantum', 'Quantum', '#1FFFC7', '#04201C', 'future'],
  ['stealth', 'Stealth', '#E6E8EC', '#0A0A0C', 'future'],
  ['blueprint', 'Blueprint', '#6FA8FF', '#0B2A5B', 'classic'],
  ['gold', 'Gold', '#E9C46A', '#14213D', 'classic'],
  ['harbour', 'Harbour', '#4FB3BF', '#0F3D4C', 'classic'],
  ['graphite', 'Graphite', '#9AA4B2', '#24272E', 'classic'],
  ['plum', 'Plum', '#C58BD6', '#3B1F45', 'classic'],
  ['copper', 'Copper', '#D88A5B', '#3D2418', 'classic']];

/** Fill in anything missing, so pages can read any setting without checks. */
export function withDefaults(v = {}) {
  const out = {};
  for (const k of Object.keys(DEFAULT_LOOK)) out[k] = { ...DEFAULT_LOOK[k], ...(v?.[k] || {}) };
  return out;
}

const Ctx = createContext({ look: DEFAULT_LOOK, setLook: () => {} });
export const LookProvider = ({ value, children }) => createElement(Ctx.Provider, { value }, children);
export const useLook = () => useContext(Ctx);

// colour helpers for a custom accent
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hexOf = (a) => '#' + a.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('');
const mix = (h, to, t) => hexOf(rgb(h).map((c, i) => c + (to[i] - c) * t));
const lum = (h) => { const [r, g, b] = rgb(h).map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

/** Light or dark, colours and density: the person's own choice where they made one, else the admin's default. */
export function applyTheme(look, prefs = {}) {
  const b = (look || DEFAULT_LOOK).brand, r = document.documentElement;
  const want = prefs.mode || b.mode || 'system';
  r.dataset.mode = want === 'system' ? (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : want;
  const scheme = prefs.scheme || b.scheme || 'hex';
  r.dataset.density = prefs.density || b.density || 'comfortable';
  r.dataset.width = prefs.width || 'full';
  const props = ['--accent', '--accent-text', '--accent-soft', '--link', '--brand', '--on-accent'];
  props.forEach((p) => r.style.removeProperty(p));
  if (scheme === 'custom' && /^#[0-9a-f]{6}$/i.test(b.accent || '')) {
    const a = b.accent, dark = r.dataset.mode === 'dark';
    r.dataset.scheme = 'custom';
    r.style.setProperty('--accent', a);
    r.style.setProperty('--on-accent', lum(a) > 0.45 ? '#15171C' : '#FFFFFF');
    r.style.setProperty('--accent-text', dark ? mix(a, [255, 255, 255], 0.35) : mix(a, [0, 0, 0], 0.35));
    r.style.setProperty('--link', dark ? mix(a, [255, 255, 255], 0.35) : mix(a, [0, 0, 0], 0.35));
    r.style.setProperty('--accent-soft', dark ? mix(a, [18, 20, 26], 0.82) : mix(a, [255, 255, 255], 0.86));
    r.style.setProperty('--brand', mix(a, [10, 14, 30], 0.78));
  } else r.dataset.scheme = scheme === 'custom' ? 'blueprint' : scheme;
  document.title = b.name || 'Hex';
}

/** The logo: the uploaded picture, or the Hex mark. */
export function BrandMark({ look, size = 30 }) {
  const b = (look || DEFAULT_LOOK).brand;
  if (b.logo) return createElement('img', { src: b.logo, alt: '', style: { height: size, width: 'auto', maxWidth: size * 3, objectFit: 'contain', display: 'block' } });
  // the Hex mark: an open isometric square over two chevrons, deep to bright green
  return createElement('svg', { width: size, height: size, viewBox: '0 0 100 104', 'aria-hidden': 'true', style: { display: 'block', flex: 'none' } },
    createElement('path', { d: 'M50 0 94 30 50 60 6 30zM50 12 23.6 30 50 48 76.4 30z', fill: 'var(--mark-1, #0E5A43)', fillRule: 'evenodd' }),
    createElement('path', { d: 'M6 44 50 74 94 44 94 55 50 85 6 55z', fill: 'var(--mark-2, #14B67F)' }),
    createElement('path', { d: 'M6 63 50 93 94 63 94 74 50 104 6 74z', fill: 'var(--mark-3, #3EFD19)' }));
}
