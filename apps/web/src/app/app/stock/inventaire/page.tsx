'use client';
/**
 * Mode inventaire : on parcourt le dépôt (rack par rack, ou en scannant), on tape la quantité réellement
 * comptée de chaque article, puis on valide d'un coup. Le comptage est gardé sur l'appareil tant qu'il
 * n'est pas validé (rechargement, téléphone en veille…). Les articles non comptés ne sont pas touchés.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ClipboardCheck, ArrowLeft, Search, CheckCircle2, AlertTriangle, RotateCcw } from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { SkeletonRows } from '@/components/States';
import { ScanInput, type ScanInputHandle } from '@/components/ScanInput';

interface Item {
  id: string; ref: string | null; name: string; brand: string | null; model: string | null; unit: string; qty: number; avgCost: number | null;
  location: string | null; displayUnitName: string | null; units: { name: string; factor: number }[]; photoThumbUrl: string | null;
}
type Count = { qty: string; unit: string; at: number };
const KEY = 'jjd_inventory_draft_v1';
const fmt = (n: number) => new Intl.NumberFormat('fr-BE', { maximumFractionDigits: 2 }).format(n);
const eur = (n: number) => new Intl.NumberFormat('fr-BE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n);
const num = (s: string) => Number(s.replace(',', '.'));

function factor(it: Item, unit: string) { return !unit || unit === it.unit ? 1 : it.units.find((u) => u.name === unit)?.factor ?? 1; }
function prefUnit(it: Item) { return it.displayUnitName && it.units.some((u) => u.name === it.displayUnitName) ? it.displayUnitName : it.unit; }

export default function InventoryPage() {
  const { user } = useAuth();
  const canManage = ['admin', 'office', 'storekeeper'].includes(user?.role ?? '');
  const { data, loading, error, reload } = useApi<{ items: Item[] }>('/api/stock/items');
  const [counts, setCounts] = useState<Record<string, Count>>({});
  const [loaded, setLoaded] = useState(false);
  const [rack, setRack] = useState('');
  const [q, setQ] = useState('');
  const [only, setOnly] = useState<'all' | 'todo' | 'diff'>('all');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [flash, setFlash] = useState<string | null>(null);
  const scanRef = useRef<ScanInputHandle>(null);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});

  // brouillon gardé sur l'appareil
  useEffect(() => { try { const raw = localStorage.getItem(KEY); if (raw) setCounts(JSON.parse(raw).counts ?? {}); } catch { /* rien */ } setLoaded(true); }, []);
  useEffect(() => { if (!loaded) return; try { localStorage.setItem(KEY, JSON.stringify({ counts })); } catch { /* rien */ } }, [counts, loaded]);

  const items = data?.items ?? [];
  const racks = useMemo(() => [...new Set(items.map((i) => i.location).filter(Boolean) as string[])].sort(), [items]);
  const diffOf = (it: Item) => { const c = counts[it.id]; if (!c || c.qty.trim() === '' || Number.isNaN(num(c.qty))) return null; return num(c.qty) * factor(it, c.unit) - it.qty; };
  const counted = items.filter((i) => diffOf(i) !== null);
  const withDiff = counted.filter((i) => Math.abs(diffOf(i)!) >= 0.005);
  const valueDelta = withDiff.reduce((s, i) => s + diffOf(i)! * (i.avgCost ?? 0), 0);

  const shown = items
    .filter((i) => !rack || (rack === '__none' ? !i.location : i.location === rack))
    .filter((i) => { const t = q.trim().toLowerCase(); return !t || [i.name, i.ref, i.brand, i.model].some((x) => x?.toLowerCase().includes(t)); })
    .filter((i) => only === 'all' || (only === 'todo' ? diffOf(i) === null : diffOf(i) !== null && Math.abs(diffOf(i)!) >= 0.005))
    .sort((a, b) => (a.location ?? '~').localeCompare(b.location ?? '~') || a.name.localeCompare(b.name));

  const setCount = (it: Item, patch: Partial<Count>) => setCounts((c) => ({ ...c, [it.id]: { qty: c[it.id]?.qty ?? '', unit: c[it.id]?.unit ?? prefUnit(it), at: Date.now(), ...patch } }));

  async function onScan(code: string) {
    setErr('');
    try {
      const r = await api<{ kind: 'rack'; code: string } | { kind: 'stock'; item: Item; unitName: string | null }>(`/api/stock/scan/${encodeURIComponent(code)}`);
      if (r.kind === 'rack') { setRack(r.code); setFlash(`Rack ${r.code}`); return; }
      const it = items.find((i) => i.id === r.item.id);
      if (!it) { setErr(`${r.item.name} : article désactivé.`); return; }
      // le scan d'un conditionnement (« sac ») ajoute 1 de ce conditionnement au comptage
      const unit = r.unitName ?? counts[it.id]?.unit ?? prefUnit(it);
      const cur = counts[it.id];
      const base = cur && cur.unit === unit && cur.qty.trim() !== '' ? num(cur.qty) : 0;
      setCount(it, { qty: String(base + 1), unit });
      setRack(''); setQ(''); setOnly('all'); setFlash(`${it.name} : ${fmt(base + 1)} ${unit}`);
      setTimeout(() => { const el = inputs.current[it.id]; el?.scrollIntoView({ block: 'center', behavior: 'smooth' }); el?.select(); }, 60);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Code inconnu.'); }
  }
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(null), 2500); return () => clearTimeout(t); }, [flash]);

  async function validate() {
    setBusy(true); setErr('');
    try {
      const body = { counts: counted.map((i) => ({ stockItemId: i.id, qty: num(counts[i.id]!.qty), unit: counts[i.id]!.unit === i.unit ? null : counts[i.id]!.unit })) };
      const r = await api<{ changed: number; unchanged: number; valueDelta: number }>('/api/stock/inventory', { method: 'POST', body });
      setMsg(`Inventaire validé : ${r.changed} article${r.changed > 1 ? 's' : ''} corrigé${r.changed > 1 ? 's' : ''}, ${r.unchanged} sans écart. Écart de valeur : ${eur(r.valueDelta)}.`);
      setCounts({}); try { localStorage.removeItem(KEY); } catch { /* rien */ }
      setConfirm(false); reload();
    } catch (e) { setErr(e instanceof Error ? e.message : 'Validation impossible.'); } finally { setBusy(false); }
  }

  if (!canManage) return <p className="state">L’inventaire est réservé au bureau et au magasinier.</p>;
  return (
    <div className="inv">
      <Link href="/app/stock" className="back-link"><ArrowLeft size={15} aria-hidden /> Stock</Link>
      <header className="inv-head">
        <div>
          <h1><ClipboardCheck size={22} aria-hidden /> Inventaire</h1>
          <p className="muted">Scannez ou cherchez chaque article et tapez la quantité <b>réellement comptée</b>. Rien n’est modifié avant « Valider l’inventaire » ; le comptage est gardé sur cet appareil en attendant.</p>
        </div>
        <div className="inv-progress" aria-live="polite">
          <span><b>{counted.length}</b> / {items.length} comptés</span>
          <div className="inv-bar"><span style={{ width: `${items.length ? (100 * counted.length) / items.length : 0}%` }} /></div>
          <small>{withDiff.length} écart{withDiff.length > 1 ? 's' : ''}{withDiff.length ? ` · ${valueDelta >= 0 ? '+' : ''}${eur(valueDelta)}` : ''}</small>
        </div>
      </header>

      {msg && <div className="banner info" role="status">{msg}</div>}
      {err && <p className="state error" role="alert">{err}</p>}

      <div className="inv-scan">
        <ScanInput ref={scanRef} onScan={onScan} placeholder="Scanner un article ou l’étiquette d’un rack…" hint="Chaque scan ajoute 1 (dans le conditionnement scanné)." />
        {flash && <span className="inv-flash" role="status"><CheckCircle2 size={15} aria-hidden /> {flash}</span>}
      </div>

      <div className="inv-filters">
        <label className="inv-search"><Search size={15} aria-hidden /><span className="sr-only">Chercher</span><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nom, réf., marque…" /></label>
        <label className="sr-only" htmlFor="inv-rack">Rack</label>
        <select id="inv-rack" className="select" value={rack} onChange={(e) => setRack(e.target.value)}>
          <option value="">Tous les racks</option>
          {racks.map((r) => <option key={r} value={r}>{r}</option>)}
          <option value="__none">Sans rack</option>
        </select>
        <div className="seg" role="radiogroup" aria-label="Afficher">
          {([['all', 'Tout'], ['todo', 'À compter'], ['diff', 'Écarts']] as const).map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={only === k} className={only === k ? 'on' : ''} onClick={() => setOnly(k)}>{l}</button>)}
        </div>
      </div>

      {loading && <SkeletonRows />}
      {error && <p className="state error">{error}</p>}
      {data && (
        <ul className="inv-list">
          {shown.length === 0 && <li className="muted inv-empty">Aucun article pour ce filtre.</li>}
          {shown.map((it) => {
            const c = counts[it.id];
            const unit = c?.unit ?? prefUnit(it);
            const f = factor(it, unit);
            const d = diffOf(it);
            const unitsList = [it.unit, ...it.units.map((u) => u.name)];
            return (
              <li key={it.id} className={`inv-row${d === null ? '' : Math.abs(d) < 0.005 ? ' ok' : ' diff'}`}>
                <div className="inv-name">
                  <b>{it.name}</b>
                  <span className="muted">{[it.ref, it.location ? `rack ${it.location}` : 'sans rack'].filter(Boolean).join(' · ')}</span>
                </div>
                <div className="inv-theo"><span className="muted">Théorique</span> {fmt(it.qty / f)} {unit}</div>
                <div className="inv-input">
                  <label className="sr-only" htmlFor={`inv-${it.id}`}>Quantité comptée pour {it.name}</label>
                  <input
                    id={`inv-${it.id}`} ref={(el) => { inputs.current[it.id] = el; }} className="input" inputMode="decimal" placeholder="compté"
                    value={c?.qty ?? ''} onChange={(e) => setCount(it, { qty: e.target.value.replace(/[^0-9.,]/g, '') })}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const i = shown.indexOf(it); inputs.current[shown[i + 1]?.id ?? '']?.focus(); } }}
                  />
                  {unitsList.length > 1
                    ? <select className="select" aria-label={`Unité pour ${it.name}`} value={unit} onChange={(e) => setCount(it, { unit: e.target.value })}>{unitsList.map((u) => <option key={u} value={u}>{u}</option>)}</select>
                    : <span className="inv-unit">{unit}</span>}
                </div>
                <div className="inv-diff">
                  {d === null ? <span className="muted">—</span> : Math.abs(d) < 0.005 ? <span className="inv-ok"><CheckCircle2 size={14} aria-hidden /> OK</span>
                    : <span className={d > 0 ? 'inv-plus' : 'inv-minus'}>{d > 0 ? '+' : '−'}{fmt(Math.abs(d) / f)} {unit}</span>}
                  {c && <button type="button" className="icon-btn" aria-label={`Effacer le comptage de ${it.name}`} onClick={() => setCounts((x) => { const n = { ...x }; delete n[it.id]; return n; })}><RotateCcw size={13} /></button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="inv-foot">
        <span>{counted.length} compté{counted.length > 1 ? 's' : ''} · {withDiff.length} écart{withDiff.length > 1 ? 's' : ''}</span>
        <button type="button" className="btn ghost" disabled={!counted.length} onClick={() => { if (window.confirm('Effacer tout le comptage en cours ?')) setCounts({}); }}>Tout effacer</button>
        <button type="button" className="btn primary" disabled={!counted.length} onClick={() => setConfirm(true)}>Valider l’inventaire</button>
      </div>

      {confirm && (
        <div className="modal-scrim" onClick={() => setConfirm(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="inv-confirm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2 id="inv-confirm">Valider l’inventaire</h2><button type="button" className="btn ghost" aria-label="Fermer" onClick={() => setConfirm(false)}>✕</button></div>
            <div className="modal-body" style={{ display: 'block' }}>
              <p style={{ marginTop: 0 }}><b>{counted.length}</b> article{counted.length > 1 ? 's' : ''} compté{counted.length > 1 ? 's' : ''} : <b>{withDiff.length}</b> avec un écart (le stock prendra la quantité comptée), {counted.length - withDiff.length} sans écart. Les {items.length - counted.length} articles non comptés ne changent pas.</p>
              {withDiff.length > 0 && (
                <div className="tbl-wrap" style={{ maxHeight: '45vh', overflow: 'auto' }}>
                  <table className="tbl">
                    <thead><tr><th>Article</th><th style={{ textAlign: 'right' }}>Théorique</th><th style={{ textAlign: 'right' }}>Compté</th><th style={{ textAlign: 'right' }}>Écart</th><th style={{ textAlign: 'right' }}>Valeur</th></tr></thead>
                    <tbody>{withDiff.map((i) => { const c = counts[i.id]!; const f = factor(i, c.unit); const d = diffOf(i)!; return (
                      <tr key={i.id}><td>{i.name}</td><td style={{ textAlign: 'right' }}>{fmt(i.qty / f)} {c.unit}</td><td style={{ textAlign: 'right' }}>{c.qty} {c.unit}</td><td style={{ textAlign: 'right' }} className={d > 0 ? 'inv-plus' : 'inv-minus'}>{d > 0 ? '+' : '−'}{fmt(Math.abs(d) / f)}</td><td style={{ textAlign: 'right' }}>{i.avgCost ? eur(d * i.avgCost) : '—'}</td></tr>
                    ); })}</tbody>
                  </table>
                </div>
              )}
              {withDiff.length > 0 && <p className="muted" style={{ fontSize: '0.85rem' }}>Écart total de valeur : <b>{valueDelta >= 0 ? '+' : ''}{eur(valueDelta)}</b> (au coût moyen). Chaque correction est enregistrée comme mouvement « inventaire » dans l’historique de l’article.</p>}
              {withDiff.length > 10 && <p className="inv-warn"><AlertTriangle size={14} aria-hidden /> Beaucoup d’écarts : vérifiez l’unité choisie (sacs ou kg) sur les plus gros.</p>}
              {err && <p className="state error" role="alert">{err}</p>}
            </div>
            <div className="modal-foot row" style={{ justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button type="button" className="btn ghost" onClick={() => setConfirm(false)}>Continuer à compter</button>
              <button type="button" className="btn primary" disabled={busy} onClick={validate}>{busy ? 'Validation…' : 'Valider'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
