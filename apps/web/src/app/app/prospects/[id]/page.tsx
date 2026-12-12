'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Phone, Mail, Globe, CalendarClock, Plus, Trash2, ShieldCheck, ShieldAlert, Briefcase, UserPlus, ArrowLeft, Ban } from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { api } from '@/lib/api';
import { formatDateBE, stageLabel, Money } from '@/lib/ui';
import { SkeletonRows, ErrorState } from '@/components/States';
import {
  CRM_CLIENT_TYPES, CRM_CLIENT_TYPE_LABEL, CRM_ACTIVITY_KINDS, CRM_ACTIVITY_LABEL, CRM_SOURCES,
  PROSPECT_STATUSES, PROSPECT_STATUS_LABEL, PROSPECT_REGIONS, PROSPECT_REGION_LABEL, PROSPECT_LANGUAGES, PROSPECT_LANGUAGE_LABEL,
  PROSPECT_POTENTIALS, PROSPECT_POTENTIAL_LABEL, PROSPECT_INTERESTS, PROSPECT_INTEREST_LABEL,
  PROSPECT_LEGAL_BASES, PROSPECT_LEGAL_BASIS_LABEL, PROSPECT_EMAIL_KINDS, PROSPECT_EMAIL_KIND_LABEL,
} from '@jjd/shared';
import { STATUS_TONE, type Owner } from '@/components/prospects/shared';

type Elig = { ok: boolean; reason: string };
interface Profile {
  category: string | null; bce: string | null; region: string | null; website: string | null; language: string | null; buildingsManaged: number | null;
  potential: string | null; potentialValue: number | null; ownerId: string | null; origin: string | null; status: string; interests: string[];
  emailKind: string | null; legalBasis: string | null; consentAt: string | null; consentSource: string | null; doNotContact: boolean;
  lastInteractionAt: string | null; nextActionOn: string | null; nextActionNote: string | null; notes: string | null;
}
interface Detail {
  contact: {
    id: string; name: string; type: string; kind: string | null; email: string | null; phone: string | null; vat: string | null; address: string | null; postalCode: string | null; city: string | null; createdAt: string;
    crmProfile: Profile | null;
    opportunities: { id: string; title: string; stage: string; estimatedValue: number | null; nextActionOn: string | null; nextActionNote: string | null; worksite: { id: string; ref: string; status: string } | null }[];
    worksites: { id: string; ref: string; title: string; status: string; createdAt: string }[];
    documents: { id: string; kind: string; number: string | null; status: string; totalHt: number; createdAt: string }[];
  };
  activities: { id: string; kind: string; note: string | null; at: string; authorName: string | null; opportunityId: string | null; contactId: string | null }[];
  eligibility: Elig;
  persons: { id: string; name: string; role: string | null; email: string | null; phone: string | null; optedOut: boolean; eligibility: Elig }[];
  optedOut: boolean;
  duplicates: { id: string; name: string; type: string; city: string | null; why: string[] }[];
}

const ACT_ICON: Record<string, string> = { call: '📞', email: '✉️', sms: '💬', meeting: '🤝', visit: '🔎', quote: '📄', note: '📝' };
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const inDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return isoDay(d); };
const dateInput = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '');

export default function ProspectPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data, loading, error, reload } = useApi<Detail>(`/api/prospects/${id}`);
  const owners = useApi<{ items: Owner[] }>('/api/prospects/owners').data?.items ?? [];
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  // retour vers la liste avec ses filtres et sa page (paramètre ?back= posé par la liste)
  const [backHref, setBackHref] = useState('/app/prospects');
  useEffect(() => { const b = new URLSearchParams(window.location.search).get('back'); if (b && b.startsWith('/app/prospects')) setBackHref(b); }, []);

  async function run(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true); setMsg('');
    try { await fn(); reload(); if (ok) setMsg(ok); }
    catch (e) { setMsg(e instanceof Error ? e.message : 'Action impossible.'); }
    finally { setBusy(false); }
  }
  const saveProfile = (patch: Partial<Profile>) => run(() => api(`/api/prospects/${id}/profile`, { method: 'PUT', body: patch }));

  if (loading && !data) return <SkeletonRows />;
  if (error || !data) return <ErrorState message={error ?? 'Fiche introuvable'} onRetry={reload} />;
  const c = data.contact;
  const p: Profile = c.crmProfile ?? { category: null, bce: null, region: null, website: null, language: null, buildingsManaged: null, potential: null, potentialValue: null, ownerId: null, origin: null, status: c.type === 'prospect' ? 'to_prospect' : 'client', interests: [], emailKind: null, legalBasis: null, consentAt: null, consentSource: null, doNotContact: false, lastInteractionAt: null, nextActionOn: null, nextActionNote: null, notes: null };
  const isProspect = c.type === 'prospect';

  return (
    <div className="prospect-page">
      <Link href={backHref} className="back-link"><ArrowLeft size={15} aria-hidden /> Prospects</Link>
      <header className="card prospect-hero">
        <div className="prospect-hero-main">
          <span className="eyebrow-mini">{p.category ? CRM_CLIENT_TYPE_LABEL[p.category as keyof typeof CRM_CLIENT_TYPE_LABEL] : 'Société'}{c.city ? ` · ${c.city}` : ''}</span>
          <h1>{c.name}</h1>
          <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
            <span className={`badge ${isProspect ? 'plain' : 'ok'}`}>{isProspect ? 'Prospect' : 'Client'}</span>
            <span className={`badge ${STATUS_TONE[p.status]}`}>{PROSPECT_STATUS_LABEL[p.status as keyof typeof PROSPECT_STATUS_LABEL]}</span>
            {p.potential && <span className={`prospect-pot pot-${p.potential}`}>Potentiel {PROSPECT_POTENTIAL_LABEL[p.potential as keyof typeof PROSPECT_POTENTIAL_LABEL].toLowerCase()}</span>}
            {p.buildingsManaged ? <span className="badge plain">{p.buildingsManaged} immeubles gérés</span> : null}
          </div>
        </div>
        <div className="prospect-hero-actions">
          {c.phone && <a className="btn" href={`tel:${c.phone}`}><Phone size={15} /> {c.phone}</a>}
          {c.email && <a className="btn" href={`mailto:${c.email}`}><Mail size={15} /> E-mail</a>}
          {p.website && <a className="btn ghost" href={p.website.startsWith('http') ? p.website : `https://${p.website}`} target="_blank" rel="noreferrer"><Globe size={15} /> Site</a>}
          <NewDealButton id={c.id} name={c.name} onDone={(oid) => router.push(`/app/crm?id=${oid}`)} />
          {isProspect && <button className="btn ghost" disabled={busy} onClick={() => run(() => api(`/api/prospects/${id}/convert`, { method: 'POST', body: {} }), 'Passé en client.')}>Passer en client</button>}
          <Link className="btn ghost" href={`/app/contacts/${c.id}`}>Fiche contact complète</Link>
        </div>
      </header>

      {data.duplicates.length > 0 && (
        <div className="banner warn">
          <strong>Doublon possible :</strong>{' '}
          {data.duplicates.map((d, i) => <span key={d.id}>{i ? ', ' : ''}<Link href={`/app/prospects/${d.id}`}>{d.name}</Link> ({d.why.join(', ')})</span>)}
          {' '}— la fusion se fait depuis la <Link href={`/app/contacts/${c.id}`}>fiche contact</Link> (bouton « Fusionner »).
        </div>
      )}
      {msg && <p className="state-inline" role="status">{msg}</p>}

      <div className="prospect-grid">
        <div className="prospect-col">
          <ActivityBox id={c.id} profile={p} onDone={reload} />
          <section className="card">
            <h2 className="card-title">Historique des échanges <span className="hint">{data.activities.length}</span></h2>
            {data.activities.length === 0 && <p className="muted">Aucun échange noté pour l’instant.</p>}
            <ol className="prospect-journal">
              {data.activities.map((a) => {
                const opp = a.opportunityId ? c.opportunities.find((o) => o.id === a.opportunityId) : null;
                return (
                  <li key={a.id}>
                    <span className="pj-ic" aria-hidden>{ACT_ICON[a.kind] ?? '•'}</span>
                    <div>
                      <div className="pj-head"><strong>{CRM_ACTIVITY_LABEL[a.kind as keyof typeof CRM_ACTIVITY_LABEL] ?? a.kind}</strong>
                        <span className="muted">{formatDateBE(a.at)}{a.authorName ? ` · ${a.authorName}` : ''}{opp ? ` · affaire « ${opp.title} »` : ''}</span>
                        {a.contactId && <button className="icon-btn" title="Supprimer cet échange" aria-label="Supprimer cet échange" onClick={() => run(() => api(`/api/prospects/${id}/activities/${a.id}`, { method: 'DELETE' }))}><Trash2 size={13} /></button>}
                      </div>
                      {a.note && <p>{a.note}</p>}
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        </div>

        <div className="prospect-col">
          <QualificationCard profile={p} owners={owners} busy={busy} onSave={saveProfile} />
          <PersonsCard contactId={c.id} persons={data.persons} onChanged={reload} />
          <MailingCard email={c.email} profile={p} eligibility={data.eligibility} optedOut={data.optedOut} persons={data.persons} busy={busy} onSave={saveProfile}
            onOptOut={(email) => run(() => api('/api/prospects/opt-outs', { method: 'POST', body: { email, reason: 'request' } }), `${email} ajoutée à la liste d’opposition.`)} />
          <section className="card">
            <h2 className="card-title">Affaires <span className="hint">{c.opportunities.length}</span></h2>
            {c.opportunities.length === 0 && <p className="muted">Aucune affaire. « Nouvelle affaire » la crée dans la pipeline.</p>}
            {c.opportunities.map((o) => (
              <Link key={o.id} href={`/app/crm?id=${o.id}`} className="prospect-link-row">
                <span><strong>{o.title}</strong><span className="muted"> · {stageLabel(o.stage)}</span></span>
                <span>{o.estimatedValue ? <Money value={o.estimatedValue} /> : null}</span>
              </Link>
            ))}
            {(c.worksites.length > 0 || c.documents.length > 0) && <>
              <h3 className="prospect-subtitle">Chantiers et documents</h3>
              {c.worksites.map((w) => <Link key={w.id} href={`/app/chantiers/${w.id}`} className="prospect-link-row"><span><strong>{w.ref}</strong> {w.title}</span><span className="muted">{formatDateBE(w.createdAt)}</span></Link>)}
              {c.documents.map((d) => <Link key={d.id} href={`/app/documents/${d.id}`} className="prospect-link-row"><span>{d.kind === 'quote' ? 'Devis' : 'Facture'} {d.number ?? ''}</span><Money value={d.totalHt} /></Link>)}
            </>}
          </section>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ noter un échange */

function ActivityBox({ id, profile, onDone }: { id: string; profile: Profile; onDone: () => void }) {
  const [kind, setKind] = useState<string>('call');
  const [note, setNote] = useState('');
  const [next, setNext] = useState(dateInput(profile.nextActionOn) || inDays(3));
  const [nextNote, setNextNote] = useState(profile.nextActionNote ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { setNext(dateInput(profile.nextActionOn) || inDays(3)); setNextNote(profile.nextActionNote ?? ''); }, [profile.nextActionOn, profile.nextActionNote]);
  async function save() {
    setBusy(true); setErr('');
    try {
      await api(`/api/prospects/${id}/activities`, { method: 'POST', body: { kind, note: note || null, nextActionOn: next || null, nextActionNote: nextNote || null } });
      setNote(''); onDone();
    } catch (e) { setErr(e instanceof Error ? e.message : 'Enregistrement impossible.'); }
    finally { setBusy(false); }
  }
  return (
    <section className="card prospect-activity">
      <h2 className="card-title">Noter un échange</h2>
      <div className="pchip-row" role="radiogroup" aria-label="Type d’échange">
        {CRM_ACTIVITY_KINDS.filter((k) => k !== 'quote').map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} className={`pchip${kind === k ? ' on' : ''}`} onClick={() => setKind(k)}>{ACT_ICON[k]} {CRM_ACTIVITY_LABEL[k]}</button>
        ))}
      </div>
      <textarea className="input" rows={3} placeholder="Ce qui a été dit, ce qu’il faut retenir…" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="prospect-next">
        <label className="field"><span><CalendarClock size={13} /> Prochaine action le</span><input className="input" type="date" value={next} onChange={(e) => setNext(e.target.value)} /></label>
        <label className="field" style={{ flex: 2 }}><span>Quoi</span><input className="input" value={nextNote} placeholder="ex. Rappeler pour fixer un rendez-vous" onChange={(e) => setNextNote(e.target.value)} /></label>
      </div>
      <div className="row" style={{ gap: '0.35rem', flexWrap: 'wrap' }}>
        {[['Demain', 1], ['Dans 3 j', 3], ['1 semaine', 7], ['1 mois', 30]].map(([l, n]) => <button key={l} type="button" className="btn ghost small" onClick={() => setNext(inDays(n as number))}>{l}</button>)}
        <span style={{ flex: 1 }} />
        <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Enregistrement…' : 'Enregistrer'}</button>
      </div>
      {err && <p className="state error" role="alert">{err}</p>}
    </section>
  );
}

/* ------------------------------------------------------------ qualification */

function QualificationCard({ profile, owners, busy, onSave }: { profile: Profile; owners: Owner[]; busy: boolean; onSave: (p: Partial<Profile>) => void }) {
  const [v, setV] = useState(profile);
  useEffect(() => setV(profile), [profile]);
  const dirty = JSON.stringify(v) !== JSON.stringify(profile);
  const sel = <K extends keyof Profile>(k: K) => (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement | HTMLTextAreaElement>) => setV((p) => ({ ...p, [k]: e.target.value === '' ? null : e.target.value }));
  return (
    <section className="card">
      <h2 className="card-title">Qualification</h2>
      <div className="pform-grid">
        <label className="field"><span>Statut</span><select className="select" value={v.status} onChange={(e) => setV((p) => ({ ...p, status: e.target.value }))}>{PROSPECT_STATUSES.map((s) => <option key={s} value={s}>{PROSPECT_STATUS_LABEL[s]}</option>)}</select></label>
        <label className="field"><span>Commercial</span><select className="select" value={v.ownerId ?? ''} onChange={sel('ownerId')}><option value="">—</option>{owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
        <label className="field"><span>Catégorie</span><select className="select" value={v.category ?? ''} onChange={sel('category')}><option value="">—</option>{CRM_CLIENT_TYPES.map((t) => <option key={t} value={t}>{CRM_CLIENT_TYPE_LABEL[t]}</option>)}</select></label>
        <label className="field"><span>Origine</span><select className="select" value={v.origin ?? ''} onChange={sel('origin')}><option value="">—</option>{CRM_SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select></label>
        <label className="field"><span>Région</span><select className="select" value={v.region ?? ''} onChange={sel('region')}><option value="">—</option>{PROSPECT_REGIONS.map((r) => <option key={r} value={r}>{PROSPECT_REGION_LABEL[r]}</option>)}</select></label>
        <label className="field"><span>Langue</span><select className="select" value={v.language ?? ''} onChange={sel('language')}><option value="">—</option>{PROSPECT_LANGUAGES.map((l) => <option key={l} value={l}>{PROSPECT_LANGUAGE_LABEL[l]}</option>)}</select></label>
        <label className="field"><span>Potentiel</span><select className="select" value={v.potential ?? ''} onChange={sel('potential')}><option value="">—</option>{PROSPECT_POTENTIALS.map((x) => <option key={x} value={x}>{PROSPECT_POTENTIAL_LABEL[x]}</option>)}</select></label>
        <label className="field"><span>Potentiel annuel HT (€)</span><input className="input" type="number" min={0} value={v.potentialValue ?? ''} onChange={(e) => setV((p) => ({ ...p, potentialValue: e.target.value === '' ? null : Number(e.target.value) }))} /></label>
        <label className="field"><span>Immeubles gérés</span><input className="input" type="number" min={0} value={v.buildingsManaged ?? ''} onChange={(e) => setV((p) => ({ ...p, buildingsManaged: e.target.value === '' ? null : Math.trunc(Number(e.target.value)) }))} /></label>
        <label className="field"><span>Site internet</span><input className="input" value={v.website ?? ''} onChange={sel('website')} placeholder="www…" /></label>
        <label className="field"><span>N° BCE</span><input className="input" value={v.bce ?? ''} onChange={sel('bce')} /></label>
        <div className="field full"><span>Prestations qui l’intéressent</span>
          <div className="pchip-row">{PROSPECT_INTERESTS.map((i) => (
            <button key={i} type="button" className={`pchip${v.interests.includes(i) ? ' on' : ''}`} aria-pressed={v.interests.includes(i)} onClick={() => setV((p) => ({ ...p, interests: p.interests.includes(i) ? p.interests.filter((x) => x !== i) : [...p.interests, i] }))}>{PROSPECT_INTEREST_LABEL[i]}</button>
          ))}</div>
        </div>
        <label className="field full"><span>Notes internes</span><textarea className="input" rows={3} value={v.notes ?? ''} onChange={sel('notes')} /></label>
      </div>
      {dirty && <div className="row" style={{ justifyContent: 'flex-end', gap: '0.4rem', marginTop: '0.6rem' }}>
        <button className="btn ghost" onClick={() => setV(profile)}>Annuler</button>
        <button className="btn primary" disabled={busy} onClick={() => onSave({
          status: v.status, ownerId: v.ownerId, category: v.category, origin: v.origin, region: v.region, language: v.language, potential: v.potential,
          potentialValue: v.potentialValue, buildingsManaged: v.buildingsManaged, website: v.website, bce: v.bce, interests: v.interests, notes: v.notes,
        })}>Enregistrer</button>
      </div>}
    </section>
  );
}

/* ------------------------------------------------------------ interlocuteurs */

function PersonsCard({ contactId, persons, onChanged }: { contactId: string; persons: Detail['persons']; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const [v, setV] = useState({ name: '', role: '', email: '', phone: '' });
  const [err, setErr] = useState('');
  async function add() {
    if (!v.name.trim()) return;
    setErr('');
    try { await api(`/api/contacts/${contactId}/persons`, { method: 'POST', body: { name: v.name, role: v.role || null, email: v.email || '', phone: v.phone || null } }); setV({ name: '', role: '', email: '', phone: '' }); setAdding(false); onChanged(); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Ajout impossible.'); }
  }
  return (
    <section className="card">
      <h2 className="card-title">Interlocuteurs <span className="hint">{persons.length}</span>
        <button className="btn ghost small" style={{ marginLeft: 'auto' }} onClick={() => setAdding((x) => !x)}><UserPlus size={14} /> Ajouter</button></h2>
      {persons.length === 0 && !adding && <p className="muted">Aucun interlocuteur. Ajoutez le gestionnaire, le directeur, l’assistante…</p>}
      {persons.map((pp) => (
        <div key={pp.id} className="prospect-person">
          <div><strong>{pp.name}</strong>{pp.role && <span className="muted"> · {pp.role}</span>}</div>
          <div className="prospect-quick">
            {pp.phone && <a href={`tel:${pp.phone}`}><Phone size={13} /> {pp.phone}</a>}
            {pp.email && <a href={`mailto:${pp.email}`}><Mail size={13} /> {pp.email}</a>}
            {pp.email && <span title={pp.eligibility.reason} className={pp.eligibility.ok ? 'ok-ic' : 'muted-ic'}>{pp.eligibility.ok ? <ShieldCheck size={14} /> : <ShieldAlert size={14} />}</span>}
            {pp.optedOut && <span className="badge crit">Désinscrit</span>}
          </div>
        </div>
      ))}
      {adding && (
        <div className="pform-grid" style={{ marginTop: '0.6rem' }}>
          <label className="field"><span>Nom *</span><input className="input" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} autoFocus /></label>
          <label className="field"><span>Fonction</span><input className="input" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value })} placeholder="Gestionnaire, directeur…" /></label>
          <label className="field"><span>E-mail</span><input className="input" type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></label>
          <label className="field"><span>Téléphone</span><input className="input" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></label>
          <div className="field full row" style={{ justifyContent: 'flex-end', gap: '0.4rem', flexDirection: 'row' }}>
            <button className="btn ghost" onClick={() => setAdding(false)}>Annuler</button><button className="btn primary" onClick={add}>Ajouter</button>
          </div>
        </div>
      )}
      {err && <p className="state error" role="alert">{err}</p>}
    </section>
  );
}

/* ------------------------------------------------------------ mailing & RGPD */

function MailingCard({ email, profile, eligibility, optedOut, persons, busy, onSave, onOptOut }: {
  email: string | null; profile: Profile; eligibility: Elig; optedOut: boolean; persons: Detail['persons']; busy: boolean;
  onSave: (p: Partial<Profile>) => void; onOptOut: (email: string) => void;
}) {
  return (
    <section className="card">
      <h2 className="card-title">Mailing et RGPD</h2>
      <div className={`prospect-elig ${eligibility.ok ? 'ok' : 'no'}`}>
        {eligibility.ok ? <ShieldCheck size={18} /> : <ShieldAlert size={18} />}
        <div><strong>{eligibility.ok ? 'Peut recevoir un mailing de prospection' : 'Pas de mailing de prospection'}</strong><div>{eligibility.reason}{email ? ` · ${email}` : ''}</div></div>
      </div>
      <div className="pform-grid">
        <label className="field"><span>Base juridique</span><select className="select" value={profile.legalBasis ?? ''} disabled={busy} onChange={(e) => onSave({ legalBasis: e.target.value || null })}>
          <option value="">À préciser (règle automatique)</option>{PROSPECT_LEGAL_BASES.map((b) => <option key={b} value={b}>{PROSPECT_LEGAL_BASIS_LABEL[b]}</option>)}</select></label>
        <label className="field"><span>Adresse générale</span><select className="select" value={profile.emailKind ?? ''} disabled={busy} onChange={(e) => onSave({ emailKind: e.target.value || null })}>
          <option value="">Détection automatique</option>{PROSPECT_EMAIL_KINDS.map((k) => <option key={k} value={k}>{PROSPECT_EMAIL_KIND_LABEL[k]}</option>)}</select></label>
        {profile.legalBasis === 'consent' && <>
          <label className="field"><span>Consentement donné le</span><input className="input" type="date" value={dateInput(profile.consentAt)} disabled={busy} onChange={(e) => onSave({ consentAt: e.target.value || null })} /></label>
          <label className="field"><span>Comment (preuve)</span><input className="input" defaultValue={profile.consentSource ?? ''} placeholder="ex. formulaire salon, e-mail du 12/03" onBlur={(e) => e.target.value !== (profile.consentSource ?? '') && onSave({ consentSource: e.target.value || null })} /></label>
        </>}
      </div>
      <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.6rem' }}>
        <label className="row" style={{ gap: '0.35rem' }}><input type="checkbox" checked={profile.doNotContact} disabled={busy} onChange={(e) => onSave({ doNotContact: e.target.checked })} /> Ne plus contacter (opposition du prospect)</label>
        {email && !optedOut && <button className="btn ghost small" disabled={busy} onClick={() => onOptOut(email)}><Ban size={13} /> Mettre {email} en opposition</button>}
        {optedOut && <span className="badge crit">{email} est désinscrite</span>}
      </div>
      {persons.some((x) => x.email && !x.optedOut) && <p className="muted" style={{ fontSize: '0.8rem', marginTop: '0.5rem' }}>Les adresses nominatives des interlocuteurs demandent un consentement, sauf client existant. L’icône à côté de chaque adresse indique ce qui s’applique.</p>}
    </section>
  );
}

/* ------------------------------------------------------------ nouvelle affaire */

function NewDealButton({ id, name, onDone }: { id: string; name: string; onDone: (oppId: string) => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [value, setValue] = useState('');
  const [err, setErr] = useState('');
  async function create() {
    setErr('');
    try { const r = await api<{ opportunity: { id: string } }>(`/api/prospects/${id}/opportunity`, { method: 'POST', body: { title: title || `Première intervention — ${name}`, estimatedValue: value ? Number(value) : null } }); onDone(r.opportunity.id); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Création impossible.'); }
  }
  if (!open) return <button className="btn primary" onClick={() => setOpen(true)}><Briefcase size={15} /> Nouvelle affaire</button>;
  return (
    <div className="prospect-newdeal">
      <input className="input" autoFocus placeholder={`ex. Contrat d’entretien, toiture…`} value={title} onChange={(e) => setTitle(e.target.value)} />
      <input className="input" type="number" min={0} placeholder="Budget HT (€)" value={value} onChange={(e) => setValue(e.target.value)} style={{ maxWidth: 140 }} />
      <button className="btn primary" onClick={create}><Plus size={14} /> Créer</button>
      <button className="btn ghost" onClick={() => setOpen(false)}>Annuler</button>
      {err && <span className="state error">{err}</span>}
    </div>
  );
}
