// Dex, Hex's AI agent: a silver hexagonal button in the top bar with the Dex mark at its centre.
// What Dex does is still to be built; for now the button opens a short panel saying so.
import { useEffect, useId, useState } from 'react';

/** The Dex mark: a D in three bands, deep green to neon (redrawn from the supplied artwork). */
export function DexMark({ size = 24 }) {
  const g = useId().replace(/:/g, '');
  return (
    <svg width={size} height={size * (722 / 682)} viewBox="0 0 682 722" aria-hidden="true" style={{ display: 'block' }}>
      <defs>
        <linearGradient id={`${g}t`} x1="0" x2="1"><stop offset="0" stopColor="#0C3B2E" /><stop offset="1" stopColor="#0F493A" /></linearGradient>
        <linearGradient id={`${g}b`} x1="0" x2="1"><stop offset="0" stopColor="#3CFB15" /><stop offset="1" stopColor="#60FD00" /></linearGradient>
      </defs>
      <path d="M0 0H412L682 152V228H468L340 154H160V228H0Z" fill={`url(#${g}t)`} />
      <path d="M0 265H160V457H0Z" fill="#00BF70" />
      <path d="M520 265H682V457H520Z" fill="#11B37C" />
      <path d="M0 493H160V567H340L468 493H682V567L412 722H0Z" fill={`url(#${g}b)`} />
    </svg>
  );
}

/** A silver hexagon with a slow shimmer passing over it, and the Dex mark inside. */
export function DexButton() {
  const [open, setOpen] = useState(false);
  const g = useId().replace(/:/g, '');
  useEffect(() => { if (!open) return; const close = (e) => { if (!e.target.closest('.dex')) setOpen(false); }; document.addEventListener('click', close); return () => document.removeEventListener('click', close); }, [open]);
  const hex = '22,1 42,12.5 42,35.5 22,47 2,35.5 2,12.5';
  return (
    <div className="dex">
      <button type="button" className="dex-btn" aria-haspopup="dialog" aria-expanded={open} aria-label="Dex, Hex’s AI agent" title="Dex · AI agent" onClick={() => setOpen(!open)}>
        <svg width="44" height="48" viewBox="0 0 44 48" aria-hidden="true">
          <defs>
            <linearGradient id={`${g}s`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#FBFCFE" /><stop offset="0.28" stopColor="#C9CED6" /><stop offset="0.5" stopColor="#EEF1F5" />
              <stop offset="0.72" stopColor="#9EA6B1" /><stop offset="1" stopColor="#DDE2E8" />
            </linearGradient>
            <linearGradient id={`${g}e`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFFFFF" /><stop offset="1" stopColor="#7E8893" /></linearGradient>
            <linearGradient id={`${g}h`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset="0.5" stopColor="#fff" stopOpacity="0.85" /><stop offset="1" stopColor="#fff" stopOpacity="0" />
            </linearGradient>
            <clipPath id={`${g}c`}><polygon points={hex} /></clipPath>
          </defs>
          <polygon points={hex} fill={`url(#${g}s)`} stroke={`url(#${g}e)`} strokeWidth="1.6" />
          <polygon points="22,7.5 36.3,15.75 36.3,32.25 22,40.5 7.7,32.25 7.7,15.75" fill="#0B0F14" opacity="0.94" />
          <g clipPath={`url(#${g}c)`}><rect className="dex-sheen" x="-30" y="-6" width="18" height="60" fill={`url(#${g}h)`} transform="skewX(-20)" /></g>
        </svg>
        <span className="dex-mark"><DexMark size={16} /></span>
      </button>
      {open && <div className="dex-panel" role="dialog" aria-label="Dex">
        <div className="dex-panel-head"><span className="dex-panel-mark"><DexMark size={22} /></span><span><strong>Dex</strong><span className="muted">Hex’s AI agent</span></span></div>
        <p>Dex will answer questions about your databases in plain words: why one is slow, what a problem’s cause means, what changed since yesterday, and what to try first.</p>
        <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>Coming soon. This button is its home in Hex.</p>
      </div>}
    </div>
  );
}
