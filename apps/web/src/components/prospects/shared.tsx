'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import {
  CRM_CLIENT_TYPES, CRM_CLIENT_TYPE_LABEL, PROSPECT_REGIONS, PROSPECT_REGION_LABEL,
  PROSPECT_LANGUAGES, PROSPECT_LANGUAGE_LABEL, PROSPECT_POTENTIALS, PROSPECT_POTENTIAL_LABEL, PROSPECT_INTERESTS, PROSPECT_INTEREST_LABEL, CRM_SOURCES,
} from '@jjd/shared';

/** Prospects (CRM & Marketing) : types, petits utilitaires et fenêtre de création, partagés par la liste et la fiche. */
export interface ProspectRow {
  id: string; name: string; type: string; kind: string | null; email: string | null; phone: string | null; vat: string | null; city: string | null;
  crmProfile: {
    category: string | null; region: string | null; language: string | null; potential: string | null; potentialValue: number | null; status: string;
    interests: string[]; buildingsManaged: number | null; lastInteractionAt: string | null; nextActionOn: string | null; nextActionNote: string | null;
    owner: { id: string; email: string; person: { displayName: string | null; firstName: string | null } | null } | null;
  } | null;
  _count: { contactPersons: number; opportunities: number; worksites: number };
  eligibility: { ok: boolean; reason: string };
}
export type Owner = { id: string; name: string; role: string };

export const STATUS_TONE: Record<string, string> = { to_prospect: 'plain', in_progress: 'info', interested: 'warn', client: 'ok', not_interested: 'plain', do_not_contact: 'crit' };
export const ownerName = (o: ProspectRow['crmProfile'] extends infer P ? P extends { owner: infer O } ? O : never : never) =>
  o ? (o.person?.displayName ?? o.person?.firstName ?? o.email) : '—';
const dayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
export function dueTone(iso: string | null) { if (!iso) return null; const t = new Date(iso).getTime(); const s = dayStart(); return t < s ? 'crit' : t < s + 864e5 ? 'warn' : 'plain'; }
export function sinceDays(iso: string | null) { if (!iso) return null; return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 864e5)); }

/* ---------------------------------------------------------------- création */

export function ProspectCreateModal({ owners, onClose, onCreated }: { owners: Owner[]; onClose: () => void; onCreated: (id: string) => void }) {
  const [v, setV] = useState({ name: '', category: 'syndic', email: '', phone: '', vat: '', city: '', postalCode: '', address: '', region: '', language: 'fr', potential: '', ownerId: '', origin: 'Prospection', personName: '', personRole: '', personEmail: '', personPhone: '', notes: '' });
  const [interests, setInterests] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [dups, setDups] = useState<{ id: string; name: string; type: string; city: string | null; why: string[] }[] | null>(null);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((p) => ({ ...p, [k]: e.target.value }));

  async function lookupVat() {
    if (!v.vat.trim()) return;
    try {
      const r = await api<{ name?: string; address?: string; postalCode?: string; city?: string }>(`/api/contacts/vat-lookup?vat=${encodeURIComponent(v.vat)}`);
      setV((p) => ({ ...p, name: p.name || r.name || '', address: p.address || r.address || '', postalCode: p.postalCode || r.postalCode || '', city: p.city || r.city || '' }));
    } catch { /* n° introuvable : on garde la saisie */ }
  }
  async function submit(force = false) {
    if (!v.name.trim()) { setErr('Le nom de la société est obligatoire.'); return; }
    setBusy(true); setErr('');
    const body = {
      name: v.name, kind: v.category === 'particulier' ? 'individual' : 'company', email: v.email, phone: v.phone || null, vat: v.vat || null, address: v.address || null, postalCode: v.postalCode || null, city: v.city || null,
      profile: { category: v.category || null, region: v.region || null, language: v.language || null, potential: v.potential || null, ownerId: v.ownerId || null, origin: v.origin || null, interests, notes: v.notes || null, bce: v.vat ? v.vat.replace(/\D/g, '') || null : null },
      persons: v.personName.trim() ? [{ name: v.personName, role: v.personRole || null, email: v.personEmail, phone: v.personPhone || null }] : [],
    };
    try {
      const r = await api<{ id: string }>(`/api/prospects${force ? '?force=1' : ''}`, { method: 'POST', body });
      onCreated(r.id);
    } catch (e) {
      const d = e instanceof ApiError ? (e.body as { duplicates?: typeof dups })?.duplicates : null;
      if (d?.length) setDups(d);
      else setErr(e instanceof Error ? e.message : 'Création impossible.');
      setBusy(false);
    }
  }

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal prospect-modal" role="dialog" aria-modal="true" aria-label="Nouveau prospect" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="modal-heading"><span className="modal-eyebrow">CRM & Marketing</span><h2>Nouveau prospect</h2></div>
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Fermer">✕</button>
        </div>
        <div className="modal-body">
          {dups ? (
            <div className="prospect-dups">
              <p><strong>Cette société existe peut-être déjà :</strong></p>
              {dups.map((d) => (
                <Link key={d.id} className="prospect-dup" href={d.type === 'prospect' || d.type === 'client' || d.type === 'both' ? `/app/prospects/${d.id}` : `/app/contacts/${d.id}`}>
                  <strong>{d.name}</strong>{d.city ? ` · ${d.city}` : ''} <span className="badge plain">{d.type === 'prospect' ? 'Prospect' : 'Client'}</span>
                  <span className="muted"> — {d.why.join(', ')}</span>
                </Link>
              ))}
              <div className="row" style={{ gap: '0.5rem', marginTop: '0.8rem' }}>
                <button className="btn" onClick={() => setDups(null)}>Revenir au formulaire</button>
                <button className="btn primary" disabled={busy} onClick={() => submit(true)}>Créer quand même</button>
              </div>
            </div>
          ) : (
            <div className="pform-grid">
              <label className="field full"><span>Société *</span><input className="input" value={v.name} onChange={set('name')} autoFocus placeholder="ex. Syndic Horizon" /></label>
              <label className="field"><span>Catégorie</span><select className="select" value={v.category} onChange={set('category')}>{CRM_CLIENT_TYPES.map((t) => <option key={t} value={t}>{CRM_CLIENT_TYPE_LABEL[t]}</option>)}</select></label>
              <label className="field"><span>N° TVA / BCE</span><input className="input" value={v.vat} onChange={set('vat')} onBlur={lookupVat} placeholder="BE0xxx.xxx.xxx" /></label>
              <label className="field"><span>E-mail général</span><input className="input" type="email" value={v.email} onChange={set('email')} placeholder="info@…" /></label>
              <label className="field"><span>Téléphone</span><input className="input" value={v.phone} onChange={set('phone')} /></label>
              <label className="field"><span>Code postal</span><input className="input" value={v.postalCode} onChange={set('postalCode')} /></label>
              <label className="field"><span>Commune</span><input className="input" value={v.city} onChange={set('city')} /></label>
              <label className="field"><span>Région</span><select className="select" value={v.region} onChange={set('region')}><option value="">—</option>{PROSPECT_REGIONS.map((r) => <option key={r} value={r}>{PROSPECT_REGION_LABEL[r]}</option>)}</select></label>
              <label className="field"><span>Langue</span><select className="select" value={v.language} onChange={set('language')}>{PROSPECT_LANGUAGES.map((l) => <option key={l} value={l}>{PROSPECT_LANGUAGE_LABEL[l]}</option>)}</select></label>
              <label className="field"><span>Potentiel</span><select className="select" value={v.potential} onChange={set('potential')}><option value="">—</option>{PROSPECT_POTENTIALS.map((p) => <option key={p} value={p}>{PROSPECT_POTENTIAL_LABEL[p]}</option>)}</select></label>
              <label className="field"><span>Commercial</span><select className="select" value={v.ownerId} onChange={set('ownerId')}><option value="">Moi</option>{owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
              <label className="field"><span>Origine</span><select className="select" value={v.origin} onChange={set('origin')}>{CRM_SOURCES.filter((s) => s.value !== 'email-ia' && s.value !== 'devis envoyé').map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select></label>
              <div className="field full"><span>Prestations qui l’intéressent</span>
                <div className="pchip-row">{PROSPECT_INTERESTS.map((i) => (
                  <button key={i} type="button" className={`pchip${interests.includes(i) ? ' on' : ''}`} aria-pressed={interests.includes(i)} onClick={() => setInterests((p) => p.includes(i) ? p.filter((x) => x !== i) : [...p, i])}>{PROSPECT_INTEREST_LABEL[i]}</button>
                ))}</div>
              </div>
              <div className="field full prospect-person-head"><span>Interlocuteur (facultatif)</span></div>
              <label className="field"><span>Nom</span><input className="input" value={v.personName} onChange={set('personName')} placeholder="Prénom Nom" /></label>
              <label className="field"><span>Fonction</span><input className="input" value={v.personRole} onChange={set('personRole')} placeholder="Gestionnaire, directeur…" /></label>
              <label className="field"><span>E-mail</span><input className="input" type="email" value={v.personEmail} onChange={set('personEmail')} /></label>
              <label className="field"><span>Téléphone</span><input className="input" value={v.personPhone} onChange={set('personPhone')} /></label>
              <label className="field full"><span>Notes internes</span><textarea className="input" rows={3} value={v.notes} onChange={set('notes')} /></label>
            </div>
          )}
          {err && <p className="state error" role="alert">{err}</p>}
        </div>
        {!dups && <div className="modal-foot"><button className="btn" onClick={onClose}>Annuler</button><button className="btn primary" disabled={busy} onClick={() => submit()}>{busy ? 'Création…' : 'Créer le prospect'}</button></div>}
      </div>
    </div>
  );
}
