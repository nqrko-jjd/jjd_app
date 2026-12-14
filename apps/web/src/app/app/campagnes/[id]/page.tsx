'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, Users, AtSign, Type, FileText, Eye, Monitor, Smartphone, AlertTriangle, Info, CheckCircle2, Copy, Trash2, Plus, X, RefreshCw } from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { useAuth } from '@/lib/auth';
import { api, ApiError } from '@/lib/api';
import { formatDateBE } from '@/lib/ui';
import { SkeletonRows, ErrorState } from '@/components/States';

type Lang = 'fr' | 'nl' | 'en';
interface LangContent { subject: string; preheader: string; heading: string; intro: string; paragraphs: string[]; bullets: string[]; ctaLabel: string; ctaUrl: string; closing: string }
interface Recipient { email: string; name: string | null; firstName: string | null; contactId: string; contactName: string; personId: string | null; kind: string; language: Lang; languageGuessed: boolean; reason: string; sources: { contactId: string; contactName: string }[] }
interface Exclusion { contactId: string; contactName: string; name: string | null; email: string | null; code: string; reason: string }
interface Audience { recipients: Recipient[]; excluded: Exclusion[]; ambiguities: { code: string; detail: string }[]; counts: { contacts: number; candidates: number; eligible: number; excluded: number; byLanguage: Record<string, number>; byReason: Record<string, number> } }
interface Campaign { id: string; name: string; status: string; audience: { mode: string; ids?: string[]; filters?: string; segmentId?: string; include?: string }; senderName: string; senderEmail: string; replyTo: string | null; languages: Lang[]; content: Partial<Record<Lang, LangContent>>; version: number; updatedAt: string; createdById: string | null }
interface Check { level: 'error' | 'warning' | 'info'; field: string; message: string }
interface Detail { campaign: Campaign; audience: Audience; checks: Check[] }
interface Tpl { key: string; label: string; content: Record<Lang, LangContent> }

const STEPS = [
  { key: 'audience', label: 'Audience', ic: Users },
  { key: 'sender', label: 'Expéditeur', ic: AtSign },
  { key: 'subject', label: 'Objet et pré-en-tête', ic: Type },
  { key: 'content', label: 'Contenu', ic: FileText },
  { key: 'preview', label: 'Aperçu et contrôles', ic: Eye },
] as const;
const LANG_LABEL: Record<Lang, string> = { fr: 'Français', nl: 'Néerlandais', en: 'Anglais' };
const REASON_LABEL: Record<string, string> = { no_email: 'Sans adresse', invalid_email: 'Adresse invalide', opted_out: 'Désinscrites / opposées', rejected: 'Rejetées précédemment', do_not_contact: 'Ne plus contacter', not_eligible: 'Non éligibles (règle d’envoi)', duplicate: 'Doublons d’adresse' };
const SENDERS = ['commercial@jjd-consult.be', 'info@jjd-consult.be', 'david@jjd-consult.be'];

export default function CampaignEditor() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data, loading, error, reload } = useApi<Detail>(`/api/campaigns/${id}`);
  const tpls = useApi<{ templates: Tpl[]; variables: { key: string; label: string; fallback: string }[] }>('/api/campaigns/templates').data;
  const [step, setStep] = useState<(typeof STEPS)[number]['key']>('audience');
  const [draft, setDraft] = useState<Campaign | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [conflict, setConflict] = useState('');
  const [err, setErr] = useState('');
  const [lang, setLang] = useState<Lang>('fr');
  const { user } = useAuth();
  const isSales = user?.role === 'sales';
  const owners = useApi<{ items: { id: string; name: string }[] }>(isSales ? null : '/api/prospects/owners').data?.items ?? [];

  // le brouillon local suit le serveur tant qu'on n'a rien modifié (sinon on ne l'écrase jamais en silence)
  useEffect(() => { if (data && !dirty) { setDraft(data.campaign); setSavedAt(data.campaign.updatedAt); if (!data.campaign.languages.includes(lang)) setLang(data.campaign.languages[0] ?? 'fr'); } }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const edit = (patch: Partial<Campaign>) => { setDraft((d) => (d ? { ...d, ...patch } : d)); setDirty(true); };
  const editContent = (l: Lang, patch: Partial<LangContent>) => setDraft((d) => { if (!d) return d; setDirty(true); return { ...d, content: { ...d.content, [l]: { ...d.content[l]!, ...patch } } }; });

  async function save(extra?: Partial<Campaign>) {
    if (!draft) return;
    setSaving(true); setErr(''); setConflict('');
    const body = { version: draft.version, ...(isSales || !draft.createdById ? {} : { ownerId: draft.createdById }), name: draft.name, senderName: draft.senderName, senderEmail: draft.senderEmail, replyTo: draft.replyTo, languages: draft.languages, content: draft.content, audience: draft.audience, ...extra };
    try {
      const r = await api<{ campaign: Campaign }>(`/api/campaigns/${id}`, { method: 'PUT', body });
      setDraft(r.campaign); setDirty(false); setSavedAt(r.campaign.updatedAt); reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(e.message);
      else setErr(e instanceof Error ? e.message : 'Enregistrement impossible.');
    } finally { setSaving(false); }
  }
  function discardAndReload() { setDirty(false); setConflict(''); setDraft(null); reload(); }

  function toggleLang(l: Lang, on: boolean) {
    if (!draft) return;
    const languages = on ? [...draft.languages, l].sort((a, b) => ['fr', 'nl', 'en'].indexOf(a) - ['fr', 'nl', 'en'].indexOf(b)) as Lang[] : draft.languages.filter((x) => x !== l);
    if (!languages.length) return;
    const base = tpls?.templates.find((t) => t.key === 'syndics_presentation')?.content[l];
    edit({ languages, content: on && !draft.content[l] && base ? { ...draft.content, [l]: base } : draft.content });
    if (on) setLang(l); else if (lang === l) setLang(languages[0]!);
  }

  if (loading && !data) return <SkeletonRows />;
  if (error || !data || !draft) return <ErrorState message={error ?? 'Campagne introuvable'} onRetry={reload} />;
  const a = data.audience;
  const errors = data.checks.filter((c) => c.level === 'error');

  return (
    <div className="campaign-editor">
      <Link href="/app/campagnes" className="back-link"><ArrowLeft size={15} aria-hidden /> Campagnes</Link>
      <header className="campaign-head">
        <div style={{ flex: 1, minWidth: 0 }}>
          <label className="sr-only" htmlFor="campaign-name">Nom de la campagne</label>
          <input id="campaign-name" className="campaign-name" value={draft.name} onChange={(e) => edit({ name: e.target.value })} placeholder="Nom de la campagne" />
          <div className="campaign-state" role="status" aria-live="polite">
            <span className="badge plain">Brouillon</span>
            {dirty ? <span className="campaign-dirty">Modifications non enregistrées</span> : <span className="muted">Brouillon enregistré{savedAt ? ` le ${formatDateBE(savedAt)} à ${new Date(savedAt).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' })}` : ''}</span>}
            <span className="muted">· envoi non activé</span>
          </div>
        </div>
        <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
          <button className="btn ghost" onClick={async () => { const r = await api<{ campaign: { id: string } }>(`/api/campaigns/${id}/duplicate`, { method: 'POST', body: {} }); router.push(`/app/campagnes/${r.campaign.id}`); }}><Copy size={14} aria-hidden /> Dupliquer</button>
          <button className="btn ghost" onClick={async () => { if (!confirm('Supprimer ce brouillon ?')) return; await api(`/api/campaigns/${id}`, { method: 'DELETE' }); router.push('/app/campagnes'); }}><Trash2 size={14} aria-hidden /> Supprimer</button>
          <button className="btn primary" disabled={!dirty || saving} onClick={() => save()}>{saving ? 'Enregistrement…' : 'Enregistrer le brouillon'}</button>
        </div>
      </header>
      {conflict && <div className="banner warn" role="alert"><strong>Conflit :</strong> {conflict} <button className="btn small" onClick={discardAndReload}><RefreshCw size={13} aria-hidden /> Recharger la dernière version</button></div>}
      {err && <p className="state error" role="alert">{err}</p>}

      <nav className="campaign-steps" aria-label="Étapes">
        {STEPS.map((s, i) => {
          const Ic = s.ic;
          const bad = s.key === 'audience' ? errors.some((c) => c.field.startsWith('audience') || c.field.startsWith('languages')) : s.key === 'sender' ? errors.some((c) => c.field.startsWith('sender') || c.field === 'replyTo' || c.field === 'name') : s.key === 'subject' ? errors.some((c) => /subject|preheader/.test(c.field)) : s.key === 'content' ? errors.some((c) => c.field.startsWith('content') && !/subject|preheader/.test(c.field)) : false;
          return (
            <button key={s.key} className={`campaign-step${step === s.key ? ' on' : ''}`} aria-current={step === s.key ? 'step' : undefined} onClick={() => setStep(s.key)}>
              <span className="n">{i + 1}</span><Ic size={15} aria-hidden /><span className="lbl">{s.label}</span>{bad && <AlertTriangle size={13} className="campaign-step-bad" aria-label="à compléter" />}
            </button>
          );
        })}
      </nav>

      {step === 'audience' && (
        <section className="card campaign-panel">
          <AudiencePicker audience={draft.audience} busy={saving} onChange={(audience) => save({ audience })} />
          {draft.audience.mode !== 'none' && <>
          <div className="campaign-kpis">
            <div><b>{a.counts.eligible}</b><span>destinataire{a.counts.eligible > 1 ? 's' : ''} éligible{a.counts.eligible > 1 ? 's' : ''}</span></div>
            <div><b>{a.counts.contacts}</b><span>société{a.counts.contacts > 1 ? 's' : ''} dans la sélection</span></div>
            <div><b>{a.counts.excluded}</b><span>adresse{a.counts.excluded > 1 ? 's' : ''} ou fiche{a.counts.excluded > 1 ? 's' : ''} exclue{a.counts.excluded > 1 ? 's' : ''}</span></div>
            <div><b>{(['fr', 'nl', 'en'] as Lang[]).filter((l) => a.counts.byLanguage[l]).map((l) => `${l.toUpperCase()} ${a.counts.byLanguage[l]}`).join(' · ') || '—'}</b><span>par langue</span></div>
          </div>
          <div className="row" style={{ gap: '0.6rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label className="field"><span>Qui reçoit le mail dans chaque société</span>
              <select className="select" value={draft.audience.include ?? 'all'} onChange={(e) => save({ audience: { ...draft.audience, include: e.target.value } })}>
                <option value="all">Adresse générale + interlocuteurs éligibles</option>
                <option value="generic">Seulement l’adresse générale (info@…)</option>
                <option value="people">Seulement les interlocuteurs</option>
              </select></label>
            <button className="btn ghost" onClick={reload}><RefreshCw size={14} aria-hidden /> Recalculer</button>
            <span className="muted" style={{ fontSize: '0.8rem' }}>Source : {draft.audience.mode === 'ids' ? `${draft.audience.ids?.length ?? 0} société(s) cochée(s)` : draft.audience.mode === 'segment' ? 'segment sauvegardé' : 'tous les résultats filtrés de Prospects'} · recalculé à chaque ouverture (statuts, oppositions)</span>
          </div>
          {a.ambiguities.length > 0 && (
            <div className="banner warn"><strong>À vérifier :</strong><ul className="campaign-amb">{a.ambiguities.map((x, i) => <li key={i}>{x.detail}</li>)}</ul></div>
          )}
          <h3 className="prospect-subtitle">Destinataires ({a.recipients.length})</h3>
          <div className="tbl-wrap campaign-tbl-wrap"><table className="tbl">
            <thead><tr><th>Adresse</th><th>Personne</th><th>Société</th><th>Langue</th><th>Type</th><th>Pourquoi inclus</th></tr></thead>
            <tbody>{a.recipients.map((r) => (
              <tr key={r.email}>
                <td>{r.email}</td><td>{r.name ?? <span className="muted">adresse générale</span>}</td>
                <td><Link href={`/app/prospects/${r.contactId}`}>{r.contactName}</Link>{r.sources.length > 1 && <div className="muted prospect-sub">+ {r.sources.slice(1).map((x) => x.contactName).join(', ')}</div>}</td>
                <td>{r.language.toUpperCase()}{r.languageGuessed && <span className="muted"> (par défaut)</span>}</td>
                <td>{r.kind === 'generic' ? 'Générique' : r.kind === 'nominative' ? 'Nominative' : '—'}</td>
                <td className="muted">{r.reason}</td>
              </tr>
            ))}</tbody>
          </table></div>
          {a.excluded.length > 0 && <>
            <h3 className="prospect-subtitle">Exclus ({a.excluded.length})</h3>
            {Object.entries(a.counts.byReason).map(([code, n]) => (
              <details key={code} className="campaign-excl">
                <summary>{REASON_LABEL[code] ?? code} · {n}</summary>
                <ul>{a.excluded.filter((e) => e.code === code).map((e, i) => <li key={i}><Link href={`/app/prospects/${e.contactId}`}>{e.contactName}</Link>{e.name ? ` · ${e.name}` : ''}{e.email ? ` · ${e.email}` : ''} — <span className="muted">{e.reason}</span></li>)}</ul>
              </details>
            ))}
          </>}
          </>}
        </section>
      )}

      {step === 'sender' && (
        <section className="card campaign-panel">
          <div className="pform-grid">
            <label className="field"><span>Nom de l’expéditeur</span><input className="input" value={draft.senderName} onChange={(e) => edit({ senderName: e.target.value })} /></label>
            <label className="field"><span>Adresse de l’expéditeur</span>
              <select className="select" value={draft.senderEmail} onChange={(e) => edit({ senderEmail: e.target.value })}>{[...new Set([draft.senderEmail, ...SENDERS])].map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
            {!isSales && (
              <label className="field full"><span>Commercial responsable (voit ce brouillon dans sa liste)</span>
                <select className="select" value={draft.createdById ?? ''} onChange={(e) => edit({ createdById: e.target.value || null })}>
                  {!draft.createdById && <option value="">—</option>}
                  {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </select></label>
            )}
            <label className="field full"><span>Réponses à (facultatif)</span><input className="input" type="email" value={draft.replyTo ?? ''} placeholder="ex. l’adresse du commercial" onChange={(e) => edit({ replyTo: e.target.value || null })} /></label>
          </div>
          <p className="muted" style={{ fontSize: '0.82rem' }}>L’adresse d’envoi devra être authentifiée (SPF, DKIM, DMARC) chez le prestataire choisi : ce réglage fera partie du lot « envoi ».</p>
        </section>
      )}

      {(step === 'subject' || step === 'content') && (
        <section className="card campaign-panel">
          <fieldset className="campaign-langs"><legend>Versions</legend>
            {(['fr', 'nl', 'en'] as Lang[]).map((l) => (
              <label key={l}><input type="checkbox" checked={draft.languages.includes(l)} onChange={(e) => toggleLang(l, e.target.checked)} /> {LANG_LABEL[l]}{a.counts.byLanguage[l] ? ` (${a.counts.byLanguage[l]} destinataire${a.counts.byLanguage[l] > 1 ? 's' : ''})` : ''}</label>
            ))}
          </fieldset>
          <div className="seg" role="tablist" aria-label="Langue modifiée">{draft.languages.map((l) => <button key={l} role="tab" aria-selected={lang === l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)}>{l.toUpperCase()}</button>)}</div>
          {draft.content[lang] && (step === 'subject' ? (
            <div className="pform-grid" style={{ marginTop: '0.8rem' }}>
              <label className="field full"><span>Objet ({draft.content[lang]!.subject.length} / 78 conseillés)</span><input className="input" value={draft.content[lang]!.subject} onChange={(e) => editContent(lang, { subject: e.target.value })} /></label>
              <label className="field full"><span>Pré-en-tête — texte gris affiché après l’objet ({draft.content[lang]!.preheader.length} car.)</span><input className="input" value={draft.content[lang]!.preheader} onChange={(e) => editContent(lang, { preheader: e.target.value })} /></label>
            </div>
          ) : (
            <ContentForm c={draft.content[lang]!} onChange={(p) => editContent(lang, p)} variables={tpls?.variables ?? []} />
          ))}
        </section>
      )}

      {step === 'preview' && <PreviewPanel id={id} draft={draft} recipients={a.recipients} checks={data.checks} dirty={dirty} />}
    </div>
  );
}

const CAT_OPTS: [string, string][] = [['syndic', 'Syndics'], ['conseil_copro', 'Conseils de copropriété'], ['architecte', 'Architectes'], ['promoteur', 'Promoteurs'], ['entreprise', 'Entreprises'], ['commerce', 'Commerces'], ['public', 'Pouvoirs publics'], ['particulier', 'Particuliers']];
const REG_OPTS: [string, string][] = [['bruxelles', 'Bruxelles'], ['brabant_wallon', 'Brabant wallon'], ['brabant_flamand', 'Brabant flamand'], ['hainaut', 'Hainaut'], ['namur', 'Namur'], ['liege', 'Liège'], ['luxembourg', 'Luxembourg'], ['flandre', 'Flandre']];

/** Choix (ou changement) des destinataires : aucun pour l'instant, un segment, ou des filtres simples. */
function AudiencePicker({ audience, busy, onChange }: { audience: Campaign['audience']; busy: boolean; onChange: (a: Campaign['audience']) => void }) {
  const segments = useApi<{ items: { id: string; name: string }[] }>('/api/campaigns/segments').data?.items ?? [];
  const cur = new URLSearchParams(audience.mode === 'filters' ? audience.filters ?? '' : '');
  const [mode, setMode] = useState<'none' | 'segment' | 'filters'>(audience.mode === 'ids' ? 'filters' : (audience.mode as 'none' | 'segment' | 'filters'));
  const [seg, setSeg] = useState(audience.segmentId ?? '');
  const [cat, setCat] = useState(cur.get('category') ?? 'syndic');
  const [reg, setReg] = useState(cur.get('region') ?? '');
  const [lng, setLng] = useState(cur.get('language') ?? '');
  const apply = () => {
    if (mode === 'none') onChange({ mode: 'none', include: audience.include });
    else if (mode === 'segment') onChange({ mode: 'segment', segmentId: seg, include: audience.include });
    else onChange({ mode: 'filters', filters: new URLSearchParams(Object.entries({ category: cat, region: reg, language: lng }).filter(([, v]) => v)).toString(), include: audience.include });
  };
  return (
    <fieldset className="campaign-audience-pick">
      <legend>Destinataires</legend>
      {audience.mode === 'none' && <p className="muted" style={{ margin: 0 }}>Pas encore de destinataires : le mail peut être rédigé et prévisualisé (destinataire fictif). Choisissez l’audience quand vous êtes prêt.</p>}
      {audience.mode === 'ids' && <p className="muted" style={{ margin: 0 }}>Actuellement : {audience.ids?.length ?? 0} société(s) cochée(s) dans la liste Prospects.</p>}
      <div className="row" style={{ gap: '0.6rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field"><span>Source</span>
          <select className="select" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="none">Aucun pour l’instant</option>
            <option value="filters">Prospects filtrés</option>
            <option value="segment" disabled={!segments.length}>Segment sauvegardé{segments.length ? '' : ' (aucun)'}</option>
          </select></label>
        {mode === 'segment' && <label className="field"><span>Segment</span><select className="select" value={seg} onChange={(e) => setSeg(e.target.value)}><option value="">—</option>{segments.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
        {mode === 'filters' && <>
          <label className="field"><span>Catégorie</span><select className="select" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">Toutes</option>{CAT_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className="field"><span>Région</span><select className="select" value={reg} onChange={(e) => setReg(e.target.value)}><option value="">Toutes</option>{REG_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className="field"><span>Langue</span><select className="select" value={lng} onChange={(e) => setLng(e.target.value)}><option value="">Toutes</option><option value="fr">FR</option><option value="nl">NL</option><option value="en">EN</option></select></label>
        </>}
        <button className="btn" disabled={busy || (mode === 'segment' && !seg)} onClick={apply}>Appliquer</button>
        <Link className="btn ghost" href="/app/prospects">Choisir dans la liste Prospects</Link>
      </div>
    </fieldset>
  );
}

function ContentForm({ c, onChange, variables }: { c: LangContent; onChange: (p: Partial<LangContent>) => void; variables: { key: string; label: string; fallback: string }[] }) {
  const list = (k: 'paragraphs' | 'bullets', label: string) => (
    <div className="field full"><span>{label}</span>
      {c[k].map((v, i) => (
        <div key={i} className="campaign-list-item">
          <textarea className="input" rows={k === 'paragraphs' ? 3 : 2} value={v} aria-label={`${label} ${i + 1}`} onChange={(e) => onChange({ [k]: c[k].map((x, j) => (j === i ? e.target.value : x)) } as Partial<LangContent>)} />
          <button type="button" className="icon-btn" aria-label={`Retirer ${label.toLowerCase()} ${i + 1}`} onClick={() => onChange({ [k]: c[k].filter((_, j) => j !== i) } as Partial<LangContent>)}><X size={15} /></button>
        </div>
      ))}
      <button type="button" className="btn ghost small" onClick={() => onChange({ [k]: [...c[k], ''] } as Partial<LangContent>)}><Plus size={13} aria-hidden /> Ajouter</button>
    </div>
  );
  return (
    <div className="campaign-content">
      <div className="pform-grid">
        <label className="field full"><span>Accroche (titre)</span><input className="input" value={c.heading} onChange={(e) => onChange({ heading: e.target.value })} /></label>
        <label className="field full"><span>Salutation</span><input className="input" value={c.intro} onChange={(e) => onChange({ intro: e.target.value })} /></label>
        {list('paragraphs', 'Paragraphe')}
        {list('bullets', 'Point de la liste')}
        <label className="field"><span>Bouton : texte</span><input className="input" value={c.ctaLabel} onChange={(e) => onChange({ ctaLabel: e.target.value })} /></label>
        <label className="field"><span>Bouton : lien</span><input className="input" value={c.ctaUrl} onChange={(e) => onChange({ ctaUrl: e.target.value })} /></label>
        <label className="field full"><span>Conclusion</span><textarea className="input" rows={3} value={c.closing} onChange={(e) => onChange({ closing: e.target.value })} /></label>
      </div>
      <aside className="campaign-vars" aria-label="Variables">
        <strong>Variables</strong>
        <p className="muted">À taper telles quelles ; si l’information manque, la valeur de repli est utilisée.</p>
        <ul>{variables.map((v) => <li key={v.key}><code>{`{{${v.key}}}`}</code> {v.label}{v.fallback ? <span className="muted"> · sinon « {v.fallback} »</span> : <span className="muted"> · sinon retiré</span>}</li>)}</ul>
      </aside>
    </div>
  );
}

function PreviewPanel({ id, draft, recipients, checks, dirty }: { id: string; draft: Campaign; recipients: Recipient[]; checks: Check[]; dirty: boolean }) {
  const [lang, setLang] = useState<Lang>(draft.languages[0]!);
  const [who, setWho] = useState('');
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [showText, setShowText] = useState(false);
  const [r, setR] = useState<{ subject: string; preheader: string; html: string; text: string; usedFallback: string[]; unknown: string[]; from: string } | null>(null);
  const [err, setErr] = useState('');
  const forLang = useMemo(() => recipients.filter((x) => x.language === lang).slice(0, 30), [recipients, lang]);
  useEffect(() => {
    let alive = true; setErr('');
    api<NonNullable<typeof r>>(`/api/campaigns/${id}/preview`, { method: 'POST', body: { lang, recipientEmail: who || undefined, content: draft.content[lang] } })
      .then((x) => { if (alive) setR(x); }).catch((e) => { if (alive) setErr(e instanceof Error ? e.message : 'Aperçu impossible.'); });
    return () => { alive = false; };
  }, [id, lang, who, draft.content]); // eslint-disable-line react-hooks/exhaustive-deps
  const errs = checks.filter((c) => c.level === 'error'), warns = checks.filter((c) => c.level === 'warning'), infos = checks.filter((c) => c.level === 'info');
  return (
    <div className="campaign-preview">
      <section className="card campaign-panel campaign-checks" aria-label="Contrôles">
        <h2 className="card-title">Contrôles{dirty ? ' (sur la dernière version enregistrée)' : ''}</h2>
        {errs.length === 0 ? <p className="campaign-ok"><CheckCircle2 size={16} aria-hidden /> Aucun champ manquant ni erreur bloquante.</p>
          : <ul className="campaign-check-list">{errs.map((c, i) => <li key={i} className="err"><AlertTriangle size={14} aria-hidden /> {c.message}</li>)}</ul>}
        {warns.length > 0 && <ul className="campaign-check-list">{warns.map((c, i) => <li key={i} className="warn"><AlertTriangle size={14} aria-hidden /> {c.message}</li>)}</ul>}
        <ul className="campaign-check-list">{infos.map((c, i) => <li key={i} className="info"><Info size={14} aria-hidden /> {c.message}</li>)}</ul>
      </section>
      <section className="card campaign-panel">
        <div className="campaign-preview-bar">
          <span className="badge info">Aperçu — rien n’est envoyé</span>
          <div className="seg" role="tablist" aria-label="Langue">{draft.languages.map((l) => <button key={l} role="tab" aria-selected={lang === l} className={lang === l ? 'on' : ''} onClick={() => { setLang(l); setWho(''); }}>{l.toUpperCase()}</button>)}</div>
          <label className="sr-only" htmlFor="pv-who">Destinataire de l’aperçu</label>
          <select id="pv-who" className="select" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Destinataire fictif (sans prénom ni société)</option>
            {forLang.map((x) => <option key={x.email} value={x.email}>{x.name ?? x.contactName} · {x.email}</option>)}
          </select>
          <div className="seg" role="tablist" aria-label="Appareil">
            <button role="tab" aria-selected={device === 'desktop'} className={device === 'desktop' ? 'on' : ''} onClick={() => setDevice('desktop')}><Monitor size={14} aria-hidden /> Ordinateur</button>
            <button role="tab" aria-selected={device === 'mobile'} className={device === 'mobile' ? 'on' : ''} onClick={() => setDevice('mobile')}><Smartphone size={14} aria-hidden /> Téléphone</button>
          </div>
          <label className="row" style={{ gap: '0.3rem' }}><input type="checkbox" checked={showText} onChange={(e) => setShowText(e.target.checked)} /> Version texte</label>
        </div>
        {err && <p className="state error" role="alert">{err}</p>}
        {r && <>
          <div className="campaign-envelope">
            <div><span className="muted">De :</span> {r.from}</div>
            <div><span className="muted">Objet :</span> <strong>{r.subject}</strong></div>
            <div className="muted">{r.preheader}</div>
            {r.usedFallback.length > 0 && <div className="campaign-fallback">Valeurs de repli utilisées : {r.usedFallback.map((k) => `{{${k}}}`).join(', ')}</div>}
            {r.unknown.length > 0 && <div className="state error">Variables inconnues retirées : {r.unknown.join(', ')}</div>}
          </div>
          {showText ? <pre className="campaign-text">{r.text}</pre> : (
            <div className={`campaign-frame ${device}`}><iframe title="Aperçu du mail" srcDoc={r.html} sandbox="" /></div>
          )}
        </>}
      </section>
    </div>
  );
}
