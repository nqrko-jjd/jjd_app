'use client';
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react';
import { formatDateBE } from '@/lib/ui';

export interface LightboxItem { id: string; url: string; thumbUrl?: string | null; caption?: string | null; date?: string | null; video?: boolean }

/**
 * Visionneuse plein écran (bureau, fil de chantier, rapports) : flèches / clavier / glisser pour passer d'une photo
 * à l'autre, bande de miniatures, vidéos lues sur place, téléchargement. Même usage que la galerie du portail.
 */
export function Lightbox({ items, index, onClose }: { items: LightboxItem[]; index: number; onClose: () => void }) {
  const [i, setI] = useState(Math.min(Math.max(index, 0), Math.max(items.length - 1, 0)));
  const x0 = useRef<number | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const n = items.length;
  const go = (d: number) => setI((v) => (v + d + n) % n);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); if (e.key === 'ArrowRight') go(1); if (e.key === 'ArrowLeft') go(-1); };
    window.addEventListener('keydown', k);
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = prev; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n]);
  // précharge les voisines ; garde la miniature active visible dans la bande
  useEffect(() => {
    [1, -1].forEach((d) => { const it = items[(i + d + n) % n]; if (it && !it.video) { const im = new Image(); im.src = it.url; } });
    strip.current?.querySelector<HTMLElement>(`[data-k="${i}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [i, items, n]);
  const it = items[i];
  if (!it) return null;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div className="lbx" role="dialog" aria-modal="true" aria-label="Photos" onClick={onClose}
      onTouchStart={(e) => { x0.current = e.touches[0]!.clientX; }}
      onTouchEnd={(e) => { if (x0.current == null) return; const dx = e.changedTouches[0]!.clientX - x0.current; x0.current = null; if (Math.abs(dx) > 45) go(dx < 0 ? 1 : -1); }}>
      <style>{CSS}</style>
      <div className="lbx-top" onClick={stop}>
        <span>{i + 1} / {n}</span>
        <span style={{ display: 'flex', gap: '0.4rem' }}>
          <a className="lbx-btn" href={it.url} download target="_blank" rel="noreferrer" aria-label="Télécharger" title="Télécharger"><Download size={20} /></a>
          <button type="button" className="lbx-btn" onClick={onClose} aria-label="Fermer" title="Fermer (Échap)"><X size={22} /></button>
        </span>
      </div>
      {n > 1 && <button type="button" className="lbx-btn lbx-nav l" onClick={(e) => { stop(e); go(-1); }} aria-label="Précédente"><ChevronLeft size={28} /></button>}
      {it.video
        ? <video key={it.id} className="lbx-media" src={it.url} controls autoPlay playsInline onClick={stop} />
        // eslint-disable-next-line @next/next/no-img-element
        : <img key={it.id} className="lbx-media" src={it.url} alt={it.caption ?? ''} onClick={stop} />}
      {n > 1 && <button type="button" className="lbx-btn lbx-nav r" onClick={(e) => { stop(e); go(1); }} aria-label="Suivante"><ChevronRight size={28} /></button>}
      {(it.caption || it.date) && <div className="lbx-cap" onClick={stop}>{it.caption && <strong>{it.caption}</strong>}{it.date && <span>{formatDateBE(it.date)}</span>}</div>}
      {n > 1 && (
        <div className="lbx-strip" ref={strip} onClick={stop}>
          {items.map((t, k) => (
            <button type="button" key={t.id} data-k={k} className={k === i ? 'on' : ''} onClick={() => setI(k)} aria-label={`Photo ${k + 1}`}>
              {t.video ? <span className="lbx-vid">▶</span> : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={t.thumbUrl ?? t.url} alt="" loading="lazy" />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const CSS = `
.lbx { position: fixed; inset: 0; z-index: 2000; background: rgba(8,20,16,.95); display: flex; align-items: center; justify-content: center; touch-action: pan-y; }
.lbx-media { max-width: min(92vw, 1400px); max-height: calc(100vh - 220px); margin-bottom: 40px; object-fit: contain; border-radius: 6px; box-shadow: 0 10px 40px rgba(0,0,0,.5); user-select: none; background: #000; }
.lbx-top { position: absolute; top: 0; left: 0; right: 0; display: flex; justify-content: space-between; align-items: center; padding: .8rem 1rem; color: #fff; font-size: .9rem; font-weight: 600; }
.lbx-btn { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; border-radius: 999px; border: 0; background: rgba(255,255,255,.12); color: #fff; cursor: pointer; text-decoration: none; }
.lbx-btn:hover { background: rgba(255,255,255,.24); }
.lbx-nav { position: absolute; top: 50%; transform: translateY(-50%); width: 52px; height: 52px; }
.lbx-nav.l { left: 1rem; } .lbx-nav.r { right: 1rem; }
.lbx-cap { position: absolute; bottom: 86px; left: 0; right: 0; text-align: center; color: rgba(255,255,255,.85); font-size: .88rem; display: flex; flex-direction: column; gap: .15rem; padding: 0 1rem; pointer-events: none; }
.lbx-cap strong { color: #fff; }
.lbx-strip { position: absolute; bottom: 12px; left: 0; right: 0; display: flex; gap: 6px; overflow-x: auto; padding: 0 1rem; scrollbar-width: thin; }
.lbx-strip::before, .lbx-strip::after { content: ''; margin: auto; }
.lbx-strip button { flex: none; width: 60px; height: 46px; padding: 0; border: 2px solid transparent; border-radius: 5px; overflow: hidden; background: #1d2b26; opacity: .45; cursor: pointer; }
.lbx-strip button.on { opacity: 1; border-color: #fff; }
.lbx-strip img { width: 100%; height: 100%; object-fit: cover; display: block; }
.lbx-vid { color: #fff; font-size: 16px; display: grid; place-items: center; height: 100%; }
@media (max-width: 700px) { .lbx-nav { display: none; } .lbx-media { max-width: 100vw; border-radius: 0; } }
`;
