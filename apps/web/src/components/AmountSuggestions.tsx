'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Money, formatDateBE } from '@/lib/ui';

interface Sug { id: string; date: string | null; docNumber: string | null; supplier: string | null; ttc: number; worksiteRef: string | null; diff: number }
/** Texte qui ressemble à un montant (« 441,83 », « € 1.234,56 », « 441 ») : au moins 2 chiffres. */
export const looksLikeAmount = (q: string) => /^[€\s]*\d[\d.,\s]*$/.test(q) && q.replace(/\D/g, '').length >= 2;

/** Propositions sous la barre de recherche quand on tape un montant : les achats au montant le plus proche (exact en tête). */
export function AmountSuggestions({ q, onPick }: { q: string; onPick: (text: string) => void }) {
  const [items, setItems] = useState<Sug[]>([]);
  const [open, setOpen] = useState(true);
  const picked = useRef<string | null>(null);
  useEffect(() => {
    setOpen(true);
    if (!looksLikeAmount(q) || q === picked.current) { setItems([]); return; }
    let live = true;
    const t = setTimeout(() => {
      api<{ items: Sug[] }>(`/api/finance/expenses/amount-suggestions?amount=${encodeURIComponent(q.trim())}`)
        .then((r) => { if (live) setItems(r.items); }).catch(() => { if (live) setItems([]); });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  if (!open || !items.length) return null;
  return (
    <div role="listbox" aria-label="Montants proches" className="card" style={{ position: 'absolute', zIndex: 20, top: '100%', left: 0, marginTop: 4, width: 'min(420px, 90vw)', padding: '0.4rem', boxShadow: '0 8px 24px rgba(0,0,0,.18)' }}>
      <div className="muted" style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}>Montants proches (TTC) — cliquez pour filtrer</div>
      {items.map((s) => (
        <button key={s.id} type="button" role="option" aria-selected="false" className="btn ghost"
          style={{ display: 'flex', width: '100%', justifyContent: 'space-between', gap: '0.6rem', textAlign: 'left', fontSize: '0.85rem' }}
          onClick={() => { const t = s.docNumber?.trim() || s.ttc.toFixed(2).replace('.', ','); picked.current = t; onPick(t); setOpen(false); }}>
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {s.supplier ?? '—'} <span className="muted">· {s.docNumber ?? 'sans n°'} · {s.date ? formatDateBE(s.date) : ''}</span>
          </span>
          <span style={{ whiteSpace: 'nowrap' }}><strong><Money value={s.ttc} /></strong>{s.diff < 0.005 ? <span className="badge ok" style={{ marginLeft: 6 }}>exact</span> : null}</span>
        </button>
      ))}
    </div>
  );
}
