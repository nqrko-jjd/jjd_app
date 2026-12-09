'use client';
import { useEffect, useRef, useState } from 'react';

/**
 * Zone de signature tactile/souris — canvas nu, sans dépendance externe
 * (l'équivalent mobile utilise react-native-signature-canvas, indisponible
 * sur web). `onEmpty` prévient si on tente de valider sans avoir dessiné.
 */
export function SignaturePad({ onDone, onEmpty }: { onDone: (dataUrl: string) => void; onEmpty: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const dirty = useRef(false);
  const [empty, setEmpty] = useState(true);

  function ctx() {
    return canvasRef.current?.getContext('2d') ?? null;
  }

  function resize() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = rect.width * ratio;
    canvas.height = rect.height * ratio;
    const c = ctx();
    if (!c) return;
    c.scale(ratio, ratio);
    c.lineWidth = 2.2;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = '#1c2b25';
  }

  useEffect(() => {
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function point(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function start(e: React.PointerEvent<HTMLCanvasElement>) {
    e.preventDefault();
    // le doigt reste « attaché » au cadre même s'il en sort : pas de trait coupé, pas de geste du navigateur
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* */ }
    drawing.current = true;
    const c = ctx();
    if (!c) return;
    const p = point(e);
    c.beginPath();
    c.moveTo(p.x, p.y);
  }
  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    e.preventDefault();
    const c = ctx();
    if (!c) return;
    const p = point(e);
    c.lineTo(p.x, p.y);
    c.stroke();
    dirty.current = true;
    if (empty) setEmpty(false);
  }
  function end() {
    drawing.current = false;
  }

  // iPad / Safari : un trait parti du bord gauche déclenchait « page précédente », et le défilement suivait le doigt.
  // Les gestes tactiles sont bloqués sur le cadre (écouteurs non passifs) et le rebond de page est coupé pendant la signature.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const stop = (ev: TouchEvent) => { if (ev.cancelable) ev.preventDefault(); };
    canvas.addEventListener('touchstart', stop, { passive: false });
    canvas.addEventListener('touchmove', stop, { passive: false });
    const html = document.documentElement; const prev = html.style.overscrollBehavior;
    html.style.overscrollBehavior = 'none';
    return () => { canvas.removeEventListener('touchstart', stop); canvas.removeEventListener('touchmove', stop); html.style.overscrollBehavior = prev; };
  }, []);

  function clear() {
    const canvas = canvasRef.current;
    const c = ctx();
    if (!canvas || !c) return;
    c.clearRect(0, 0, canvas.width, canvas.height);
    dirty.current = false;
    setEmpty(true);
  }

  function confirm() {
    if (!dirty.current || !canvasRef.current) { onEmpty(); return; }
    onDone(canvasRef.current.toDataURL('image/png'));
  }

  return (
    <div>
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: 260, touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', background: '#fff', border: '1px solid var(--line)', borderRadius: 10, cursor: 'crosshair' }}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      />
      <div className="row" style={{ marginTop: '0.7rem', justifyContent: 'space-between' }}>
        <button type="button" className="btn" onClick={clear}>Effacer</button>
        <button type="button" className="btn primary" onClick={confirm} disabled={empty}>Valider la signature</button>
      </div>
    </div>
  );
}
