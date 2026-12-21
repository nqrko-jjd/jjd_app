'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';

export interface SupplierOption { id: string; name: string; vat?: string | null }

const LEGAL = /\b(srl|sprl|sa|nv|bv|bvba|vof|scomm|scs|scrl|sc|sas|sarl|gmbh|ltd|cv|cvba|asbl|vzw)\b/g;
const key = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(LEGAL, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Choix d'un fournisseur dans la liste — une vraie liste déroulante (plus le champ libre du navigateur, peu clair) :
 * recherche sans accents ni forme juridique, n° de TVA affiché, flèches + Entrée au clavier.
 * Un nom qui n'est pas dans la liste n'est jamais gardé tel quel : on choisit une fiche, ou on la crée (« Créer le fournisseur … »).
 * `freeName` : nom libre d'une ancienne dépense pas encore reliée — signalé pour qu'on la relie.
 */
export function SupplierPicker({ value, onChange, options, freeName, placeholder = 'Chercher un fournisseur…', allowCreate = true, onCreated, style }: {
  value: string; // id du fournisseur ('' = aucun)
  onChange: (id: string) => void;
  options: SupplierOption[];
  freeName?: string | null;
  placeholder?: string;
  allowCreate?: boolean;
  onCreated?: (s: SupplierOption) => void;
  style?: React.CSSProperties;
}) {
  const current = options.find((o) => o.id === value) ?? null;
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const hits = useMemo(() => {
    const k = key(q);
    const digits = q.replace(/\D/g, '');
    if (!k && !digits) return options.slice(0, 50);
    return options.filter((o) => key(o.name).includes(k) || (digits.length >= 4 && (o.vat ?? '').replace(/\D/g, '').includes(digits))).slice(0, 50);
  }, [q, options]);
  const exact = hits.some((o) => key(o.name) === key(q));
  const canCreate = allowCreate && q.trim().length >= 2 && !exact;
  const total = hits.length + (canCreate ? 1 : 0);

  function pick(o: SupplierOption) { onChange(o.id); setQ(''); setOpen(false); setErr(''); }
  async function create() {
    setBusy(true); setErr('');
    try {
      const r = await api<{ contact: { id: string; name: string; vat: string | null } }>('/api/contacts', { method: 'POST', body: { name: q.trim(), type: 'supplier' } });
      const s = { id: r.contact.id, name: r.contact.name, vat: r.contact.vat };
      onCreated?.(s);
      pick(s);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }

  if (current && !open) {
    return (
      <div className="sp-chosen" style={style}>
        <span><b>{current.name}</b>{current.vat ? <span className="muted"> · TVA {current.vat}</span> : null}</span>
        <button type="button" className="btn ghost" onClick={() => { setOpen(true); setQ(''); }}>Changer</button>
        <button type="button" className="btn ghost" aria-label="Retirer le fournisseur" onClick={() => onChange('')}>✕</button>
      </div>
    );
  }
  return (
    <div className="sp" ref={box} style={style}>
      <input
        className="input"
        value={q}
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setHi(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(total - 1, h + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
          else if (e.key === 'Enter') { e.preventDefault(); if (hi < hits.length && hits[hi]) pick(hits[hi]!); else if (canCreate) void create(); }
          else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {freeName && !current && <div className="sp-warn">« {freeName} » n’est pas dans votre liste de fournisseurs : choisissez la bonne fiche, ou créez-la.</div>}
      {open && (
        <ul className="sp-list" role="listbox">
          {hits.length === 0 && !canCreate && <li className="sp-empty">Aucun fournisseur trouvé</li>}
          {hits.map((o, i) => (
            <li key={o.id} role="option" aria-selected={i === hi} className={i === hi ? 'on' : ''} onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); pick(o); }}>
              <span>{o.name}</span>{o.vat ? <span className="muted">TVA {o.vat}</span> : null}
            </li>
          ))}
          {canCreate && (
            <li className={`sp-create${hi === hits.length ? ' on' : ''}`} onMouseEnter={() => setHi(hits.length)} onMouseDown={(e) => { e.preventDefault(); void create(); }}>
              {busy ? 'Création…' : <>+ Créer le fournisseur « {q.trim()} »</>}
            </li>
          )}
        </ul>
      )}
      {err && <div className="sp-warn">{err}</div>}
    </div>
  );
}
