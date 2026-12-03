'use client';
/* Éléments partagés du portail client : parcours en 5 étapes, anneau d'avancement, étapes du chantier,
   liste « À faire de votre côté » et fenêtre de paiement (IBAN + QR de virement). */
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy, Download, Euro, FileSignature, Inbox, X } from 'lucide-react';
import { dateLocale } from '@/lib/ui-language';
import { portalApi } from '@/lib/portal';

export const STAGES = ['Demandée', 'Devis', 'Planifiée', 'En cours', 'Terminée'] as const;

export const eur = (n: number, dec = 2) => `${n.toLocaleString('fr-BE', { minimumFractionDigits: dec, maximumFractionDigits: dec })} €`;
export const fdate = (s: string | null | undefined, o: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' }) => (s ? new Date(s).toLocaleDateString(dateLocale(), o) : '—');

/** « lundi 30 novembre · 7 h 30 » — prochain passage de l'équipe. */
export function visitLabel(v: { startAt: string; allDay: boolean } | null | undefined) {
  if (!v) return null;
  const d = new Date(v.startAt);
  const day = d.toLocaleDateString(dateLocale(), { weekday: 'long', day: 'numeric', month: 'long' });
  return v.allDay ? day : `${day} · ${d.toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' })}`;
}

/** Parcours client : Demandée → Devis → Planifiée → En cours → Terminée. */
export function Tracker({ stage, compact = false }: { stage: number; compact?: boolean }) {
  if (stage < 0) return null;
  return (
    <ol className={`p-track${compact ? ' compact' : ''}`} aria-label={`Étape ${stage + 1} sur ${STAGES.length} : ${STAGES[stage]}`}>
      {STAGES.map((l, i) => (
        <li key={l} className={i < stage ? 'done' : i === stage ? 'cur' : ''} style={{ ['--i' as string]: i }}>
          <i aria-hidden="true" />
          {!compact && <span>{l}</span>}
        </li>
      ))}
    </ol>
  );
}

/** Anneau d'avancement animé. */
export function Ring({ pct, size = 120, label = 'avancement' }: { pct: number; size?: number; label?: string }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const [shown, setShown] = useState(0);
  useEffect(() => { const t = requestAnimationFrame(() => setShown(pct)); return () => cancelAnimationFrame(t); }, [pct]);
  return (
    <div className="p-ring" style={{ width: size, height: size }} role="img" aria-label={`${pct} % ${label}`}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r={r} className="bg" />
        <circle cx="60" cy="60" r={r} className="v" strokeDasharray={c} strokeDashoffset={c * (1 - shown / 100)} />
      </svg>
      <div className="lbl"><b>{pct}<small>%</small></b><span>{label}</span></div>
    </div>
  );
}

export interface Phase { name: string; state: 'done' | 'current' | 'todo'; dueOn: string | null }
/** Les grandes étapes du chantier : faites, en cours, à venir. */
export function Phases({ phases }: { phases: Phase[] }) {
  return (
    <ol className="p-phases">
      {phases.map((p, i) => (
        <li key={p.name + i} className={p.state} style={{ ['--i' as string]: i }}>
          <span className="pd" aria-hidden="true">{p.state === 'done' && <Check size={12} strokeWidth={3} />}</span>
          <div>
            <b>{p.name}</b>
            <span className="st">{p.state === 'done' ? 'Terminé' : p.state === 'current' ? 'En cours' : 'À venir'}</span>
          </div>
          <span className="when">{p.dueOn ? fdate(p.dueOn, { day: 'numeric', month: 'short' }) : ''}</span>
        </li>
      ))}
    </ol>
  );
}

export interface Todo { kind: 'quote' | 'invoice' | 'request'; id: string; title: string; number?: string; building: string | null; amount: number | null; date: string | null; due: string | null; overdue?: boolean; href: string }
const TODO_META = {
  quote: { ic: FileSignature, type: 'Devis à valider', cta: 'Lire et valider', tone: 'gold' },
  invoice: { ic: Euro, type: 'Facture à régler', cta: 'Payer', tone: 'green' },
  request: { ic: Inbox, type: 'Signalement d’un résident', cta: 'Voir', tone: 'blue' },
} as const;

/** « À faire de votre côté » : une ligne, une action. */
export function TodoList({ items, onPay, max = 5 }: { items: Todo[]; onPay: (id: string) => void; max?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, max);
  if (items.length === 0) {
    return (
      <div className="p-allgood">
        <span className="ok"><Check size={20} strokeWidth={3} /></span>
        <div><b>Tout est à jour</b><span>Rien n’attend votre réponse. Vous serez prévenu par e-mail dès qu’il le faudra.</span></div>
      </div>
    );
  }
  return (
    <div className="p-todo">
      {shown.map((t, i) => {
        const m = TODO_META[t.kind];
        const Ic = m.ic;
        // chaque morceau dans son propre nœud de texte : la traduction (NL/EN) reconnaît la phrase entière
        const when = t.kind === 'invoice' && t.due ? `${t.overdue ? 'Échue depuis le' : 'À payer avant le'} ${fdate(t.due)}` : t.date ? `reçu le ${fdate(t.date)}` : null;
        const sub = [t.kind === 'invoice' && t.number ? `Facture ${t.number}` : null, t.building, when].filter((x): x is string => !!x);
        return (
          <div key={t.kind + t.id} className={`row ${m.tone}${t.overdue ? ' late' : ''}`} style={{ ['--i' as string]: i }}>
            <span className="ic" aria-hidden="true"><Ic size={19} /></span>
            <div className="tx">
              <span className="type">{t.overdue ? 'Facture en retard' : m.type}</span>
              <b>{t.title}</b>
              {sub.length > 0 && <span className="sub">{sub.map((x, k) => <span key={k}>{k > 0 && ' · '}<span>{x}</span></span>)}</span>}
            </div>
            {t.amount != null && <b className="amt">{eur(t.amount)}</b>}
            {t.kind === 'invoice'
              ? <button type="button" className="p-btn-primary" onClick={() => onPay(t.id)}>{m.cta}</button>
              : <Link href={t.href} className={`p-btn-primary${t.kind === 'quote' ? ' p-btn-gold' : ''}`}>{m.cta}</Link>}
          </div>
        );
      })}
      {items.length > max && !all && <button type="button" className="p-more" onClick={() => setAll(true)}>{`Voir les ${items.length - max} autres ›`}</button>}
    </div>
  );
}

interface Payment { number: string; title: string | null; amount: number; paid: boolean; dueOn: string | null; beneficiary: string; iban: string; communication: string; structured: boolean; qr: string | null }

/** Fenêtre « Payer » : tout ce qu'il faut pour faire le virement, et un QR à scanner avec l'appli de sa banque. */
export function PayModal({ id, onClose }: { id: string; onClose: () => void }) {
  const [p, setP] = useState<Payment | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => { portalApi<Payment>(`/invoices/${id}/payment`).then(setP).catch((e) => setErr(e instanceof Error ? e.message : 'Erreur')); }, [id]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  const copy = (k: string, v: string) => { navigator.clipboard?.writeText(v).then(() => { setCopied(k); setTimeout(() => setCopied(null), 1500); }).catch(() => {}); };
  return (
    <div className="p-modal-scrim" onClick={onClose}>
      <div className="p-modal p-pay" role="dialog" aria-modal="true" aria-label="Payer la facture" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="x" onClick={onClose} aria-label="Fermer"><X size={18} /></button>
        {err ? <p>{err}</p> : !p ? <div className="p-skel" style={{ height: 260 }} /> : p.paid ? (
          <div className="p-allgood"><span className="ok"><Check size={20} strokeWidth={3} /></span><div><b>Facture {p.number} réglée</b><span>Merci, rien à payer.</span></div></div>
        ) : (
          <>
            <span className="eyebrow">Facture {p.number}</span>
            <div className="big">{eur(p.amount)}</div>
            {p.dueOn && <p className="p-note">À payer avant le {fdate(p.dueOn, { day: 'numeric', month: 'long', year: 'numeric' })}</p>}
            <div className="grid">
              {p.qr && (
                <figure>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.qr} alt="QR de virement" width={176} height={176} />
                  <figcaption>Scannez avec l’appli de votre banque : le virement est pré-rempli.</figcaption>
                </figure>
              )}
              <dl>
                {([['Bénéficiaire', p.beneficiary, null], ['IBAN', p.iban, 'iban'], ['Montant', eur(p.amount), 'amt'], ['Communication', p.communication, 'com']] as const).map(([l, v, k]) => (
                  <div key={l}>
                    <dt>{l}</dt>
                    <dd>
                      <span>{v}</span>
                      {k && <button type="button" onClick={() => copy(k, k === 'amt' ? p.amount.toFixed(2) : v)} aria-label={`Copier ${l}`}>{copied === k ? <Check size={14} /> : <Copy size={14} />}</button>}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
            {p.structured && <p className="p-note">Merci d’utiliser la communication structurée : votre paiement est reconnu automatiquement.</p>}
          </>
        )}
      </div>
    </div>
  );
}

/** Illustration d'immeuble quand il n'y a pas encore de photo : une façade dessinée, différente pour chaque nom
 *  (couleur de brique ou d'enduit, nombre d'étages, toit). C'est un dessin, jamais une fausse photo. */
export function BuildingArt({ seed }: { seed: string }) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const r = (n: number) => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) % n; };
  const walls = ['#c98b6b', '#d9b48f', '#e7dccb', '#b9766a', '#cfc6b4', '#a8b5a2'];
  const wall = walls[r(walls.length)]!;
  const floors = 3 + r(3);
  const cols = 3 + r(2);
  const w = 46 + cols * 22;
  const x0 = (320 - w) / 2;
  const fh = 26;
  const top = 150 - floors * fh;
  const flat = r(2) === 0;
  const win = [];
  for (let f = 0; f < floors; f++) for (let c = 0; c < cols; c++) {
    const x = x0 + 14 + c * ((w - 28) / cols) + 3;
    const y = top + 6 + f * fh;
    win.push(<rect key={`${f}-${c}`} x={x} y={y} width={(w - 28) / cols - 8} height={15} rx={1.5} fill={(f + c + r(3)) % 4 === 0 ? '#f5e6b8' : '#5d7a86'} opacity={0.92} />);
  }
  return (
    <svg viewBox="0 0 320 170" preserveAspectRatio="xMidYMax slice" role="img" aria-label="Illustration de l’immeuble" style={{ width: '100%', height: '100%', display: 'block' }}>
      <rect width="320" height="170" fill="#e8efe8" />
      <circle cx={60 + r(200)} cy={34} r={16} fill="#f3ead8" />
      <rect x="0" y="150" width="320" height="20" fill="#d6e2d6" />
      {flat ? <rect x={x0 - 4} y={top - 8} width={w + 8} height={8} fill="#3f4a46" /> : <path d={`M${x0 - 8} ${top} L${x0 + w / 2} ${top - 30} L${x0 + w + 8} ${top} Z`} fill="#4b5752" />}
      <rect x={x0} y={top} width={w} height={floors * fh + 2} fill={wall} />
      {win}
      <rect x={x0 + w / 2 - 9} y={150 - 22} width={18} height={22} rx={2} fill="#2b5d4d" />
      <circle cx={x0 - 26} cy={136} r={16} fill="#7fa08a" /><rect x={x0 - 27.5} y={140} width={3} height={12} fill="#6b5a48" />
      <circle cx={x0 + w + 24} cy={140} r={12} fill="#93b39b" />
    </svg>
  );
}

export interface GalleryItem { id: string; url: string; thumbUrl?: string | null; caption?: string | null; date?: string | null }

/** Galerie plein écran : flèches, clavier (← → Échap) et glisser du doigt sur mobile. */
export function Gallery({ items, index, onClose, onDownload }: { items: GalleryItem[]; index: number; onClose: () => void; onDownload?: (id: string) => void }) {
  const [i, setI] = useState(index);
  const x0 = useRef<number | null>(null);
  const n = items.length;
  const go = (d: number) => setI((v) => (v + d + n) % n);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); if (e.key === 'ArrowRight') go(1); if (e.key === 'ArrowLeft') go(-1); };
    window.addEventListener('keydown', k);
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = prev; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n]);
  // précharge les voisines pour un défilement sans attente
  useEffect(() => { [1, -1].forEach((d) => { const it = items[(i + d + n) % n]; if (it) { const im = new Image(); im.src = it.url; } }); }, [i, items, n]);
  const it = items[i];
  if (!it) return null;
  return (
    <div className="p-gal" role="dialog" aria-modal="true" aria-label="Photos" onClick={onClose}
      onTouchStart={(e) => { x0.current = e.touches[0]!.clientX; }}
      onTouchEnd={(e) => { if (x0.current == null) return; const dx = e.changedTouches[0]!.clientX - x0.current; x0.current = null; if (Math.abs(dx) > 45) { e.preventDefault(); go(dx < 0 ? 1 : -1); } }}>
      <div className="p-gal-top" onClick={(e) => e.stopPropagation()}>
        <span>{i + 1} / {n}</span>
        <span style={{ display: 'flex', gap: '0.4rem' }}>
          {onDownload
            ? <button type="button" className="p-gal-btn" onClick={() => onDownload(it.id)} aria-label="Télécharger"><Download size={20} /></button>
            : <a className="p-gal-btn" href={it.url} download target="_blank" rel="noreferrer" aria-label="Télécharger"><Download size={20} /></a>}
          <button type="button" className="p-gal-btn" onClick={onClose} aria-label="Fermer"><X size={22} /></button>
        </span>
      </div>
      {n > 1 && <button type="button" className="p-gal-btn p-gal-nav l" onClick={(e) => { e.stopPropagation(); go(-1); }} aria-label="Photo précédente"><ChevronLeft size={28} /></button>}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img key={it.id} src={it.url} alt={it.caption ?? ''} onClick={(e) => e.stopPropagation()} />
      {n > 1 && <button type="button" className="p-gal-btn p-gal-nav r" onClick={(e) => { e.stopPropagation(); go(1); }} aria-label="Photo suivante"><ChevronRight size={28} /></button>}
      {(it.caption || it.date) && <div className="p-gal-cap" onClick={(e) => e.stopPropagation()}>{it.caption && <strong>{it.caption}</strong>}{it.date && <span>{fdate(it.date, { day: 'numeric', month: 'long', year: 'numeric' })}</span>}</div>}
      {n > 1 && n <= 40 && (
        <div className="p-gal-strip" onClick={(e) => e.stopPropagation()}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {items.map((t, k) => <img key={t.id} src={t.thumbUrl ?? t.url} alt="" className={k === i ? 'on' : ''} onClick={() => setI(k)} />)}
        </div>
      )}
    </div>
  );
}

/** Facture encore à régler par le client (une facture annulée par note de crédit ne l'est plus). */
export const invoicePayable = (status: string | null | undefined) => status === 'sent' || status === 'overdue' || status === 'partial';
/** Étiquette du statut d'une facture, identique partout dans le portail. */
export function invoiceStatus(status: string | null | undefined): { cls: string; label: string } {
  if (status === 'paid') return { cls: 'ok', label: 'Payée' };
  if (status === 'credited') return { cls: 'grey', label: 'Annulée (note de crédit)' };
  if (status === 'overdue') return { cls: 'crit', label: 'En retard' };
  if (status === 'partial') return { cls: 'gold', label: 'Partiellement payée' };
  return { cls: 'gold', label: 'À payer' };
}
