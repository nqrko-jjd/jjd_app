'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, Users, AtSign, Type, FileText, Eye, Monitor, Smartphone, AlertTriangle, Info, CheckCircle2, Copy, Trash2, RefreshCw, Send } from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { useAuth } from '@/lib/auth';
import MailBuilder, { type Block, type Design } from '@/components/campaigns/MailBuilder';
import { api, ApiError } from '@/lib/api';
import { formatDateBE } from '@/lib/ui';
import { SkeletonRows, ErrorState } from '@/components/States';

type Lang = 'fr' | 'nl' | 'en';
interface LangContent { subject: string; preheader: string; heading: string; intro: string; paragraphs: string[]; bullets: string[]; ctaLabel: string; ctaUrl: string; closing: string; blocks?: Block[]; design?: Design }
interface Recipient { email: string; name: string | null; firstName: string | null; contactId: string; contactName: string; personId: string | null; kind: string; language: Lang; languageGuessed: boolean; reason: string; sources: { contactId: string; contactName: string }[] }
interface Exclusion { contactId: string; contactName: string; name: string | null; email: string | null; code: string; reason: string }
interface Audience { recipients: Recipient[]; excluded: Exclusion[]; ambiguities: { code: string; detail: string }[]; counts: { contacts: number; candidates: number; eligible: number; excluded: number; byLanguage: Record<string, number>; byReason: Record<string, number> } }
interface Campaign { id: string; name: string; status: string; audience: { mode: string; ids?: string[]; filters?: string; segmentId?: string; include?: string; added?: string[]; removed?: string[] }; senderName: string; senderEmail: string; replyTo: string | null; languages: Lang[]; content: Partial<Record<Lang, LangContent>>; version: number; updatedAt: string; createdById: string | null }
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
const REASON_LABEL: Record<string, string> = { no_email: 'Sans adresse', invalid_email: 'Adresse invalide', opted_out: 'Désinscrites / opposées', rejected: 'Rejetées précédemment', do_not_contact: 'Ne plus contacter', not_eligible: 'Non éligibles (règle d’envoi)', duplicate: 'Doublons d’adresse', removed: 'Retirés à la main' };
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
  const [sending, setSending] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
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
  const dupDialog = duplicating && <DuplicateDialog id={id} onClose={() => setDuplicating(false)} onDone={(newId) => router.push(`/app/campagnes/${newId}`)} />;
  if (draft.status !== 'draft') return <>{dupDialog}<SentView id={id} name={draft.name} onDuplicate={() => setDuplicating(true)} /></>;
  const aud = draft.audience;
  const removed = aud.removed ?? [];
  const added = aud.added ?? [];
  const setAud = (patch: Partial<Campaign['audience']>) => save({ audience: { ...aud, ...patch } });

  return (
    <div className="campaign-editor">
      {dupDialog}
      <Link href="/app/campagnes" className="back-link"><ArrowLeft size={15} aria-hidden /> Campagnes</Link>
      <header className="campaign-head">
        <div style={{ flex: 1, minWidth: 0 }}>
          <label className="sr-only" htmlFor="campaign-name">Nom de la campagne</label>
          <input id="campaign-name" className="campaign-name" value={draft.name} onChange={(e) => edit({ name: e.target.value })} placeholder="Nom de la campagne" />
          <div className="campaign-state" role="status" aria-live="polite">
            <span className="badge plain">Brouillon</span>
            {dirty ? <span className="campaign-dirty">Modifications non enregistrées</span> : <span className="muted">Brouillon enregistré{savedAt ? ` le ${formatDateBE(savedAt)} à ${new Date(savedAt).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' })}` : ''}</span>}
            <span className="muted">· {a.counts.eligible} destinataire{a.counts.eligible > 1 ? 's' : ''}</span>
          </div>
        </div>
        <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
          <button className="btn ghost" onClick={() => setDuplicating(true)}><Copy size={14} aria-hidden /> Dupliquer</button>
          <button className="btn ghost" onClick={async () => { if (!confirm('Supprimer ce brouillon ?')) return; await api(`/api/campaigns/${id}`, { method: 'DELETE' }); router.push('/app/campagnes'); }}><Trash2 size={14} aria-hidden /> Supprimer</button>
          <button className={`btn${dirty ? ' primary' : ''}`} disabled={!dirty || saving} onClick={() => save()}>{saving ? 'Enregistrement…' : 'Enregistrer le brouillon'}</button>
          <button className={`btn${dirty ? '' : ' primary'}`} onClick={() => setSending(true)}><Send size={14} aria-hidden /> Envoyer…</button>
        </div>
      </header>
      {sending && <SendDialog id={id} draft={draft} dirty={dirty} eligible={a.counts.eligible} byLanguage={a.counts.byLanguage} errors={errors} userEmail={user?.email ?? ''} recipients={a.recipients} onClose={() => setSending(false)} onSent={() => { setSending(false); reload(); }} />}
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
          <AddProspect busy={saving} onAdd={(cid) => { if (!added.includes(cid) && !(aud.ids ?? []).includes(cid)) setAud({ added: [...added, cid] }); }} />
          {(aud.mode !== 'none' || added.length > 0) && <>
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
            <thead><tr><th>Adresse</th><th>Personne</th><th>Société</th><th>Langue</th><th>Type</th><th>Pourquoi inclus</th><th></th></tr></thead>
            <tbody>{a.recipients.map((r) => (
              <tr key={r.email}>
                <td>{r.email}</td><td>{r.name ?? <span className="muted">adresse générale</span>}</td>
                <td><Link href={`/app/prospects/${r.contactId}`}>{r.contactName}</Link>{r.sources.length > 1 && <div className="muted prospect-sub">+ {r.sources.slice(1).map((x) => x.contactName).join(', ')}</div>}</td>
                <td>{r.language.toUpperCase()}{r.languageGuessed && <span className="muted"> (par défaut)</span>}</td>
                <td>{r.kind === 'generic' ? 'Générique' : r.kind === 'nominative' ? 'Nominative' : '—'}</td>
                <td className="muted">{r.reason}</td>
                <td style={{ textAlign: 'right' }}><button className="btn ghost" style={{ fontSize: '0.78rem' }} disabled={saving} onClick={() => setAud({ removed: [...removed, r.email] })}>Retirer</button></td>
              </tr>
            ))}</tbody>
          </table></div>
          {a.excluded.length > 0 && <>
            <h3 className="prospect-subtitle">Exclus ({a.excluded.length})</h3>
            {Object.entries(a.counts.byReason).map(([code, n]) => (
              <details key={code} className="campaign-excl">
                <summary>{REASON_LABEL[code] ?? code} · {n}</summary>
                <ul>{a.excluded.filter((e) => e.code === code).map((e, i) => <li key={i}><Link href={`/app/prospects/${e.contactId}`}>{e.contactName}</Link>{e.name ? ` · ${e.name}` : ''}{e.email ? ` · ${e.email}` : ''} — <span className="muted">{e.reason}</span>
                  {code === 'removed' && e.email && <button className="btn ghost" style={{ fontSize: '0.78rem', marginLeft: '0.4rem' }} disabled={saving} onClick={() => setAud({ removed: removed.filter((x) => x !== e.email) })}>Remettre</button>}</li>)}</ul>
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
            <div style={{ marginTop: '0.8rem' }}>
              <MailBuilder key={lang} blocks={draft.content[lang]!.blocks ?? []} design={draft.content[lang]!.design} variables={tpls?.variables ?? []} onChange={(v) => editContent(lang, v)} />
            </div>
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
    const keep = { include: audience.include, added: audience.added, removed: audience.removed };
    if (mode === 'none') onChange({ mode: 'none', ...keep });
    else if (mode === 'segment') onChange({ mode: 'segment', segmentId: seg, ...keep });
    else onChange({ mode: 'filters', filters: new URLSearchParams(Object.entries({ category: cat, region: reg, language: lng }).filter(([, v]) => v)).toString(), ...keep });
  };
  return (
    <fieldset className="campaign-audience-pick">
      <legend>Destinataires</legend>
      {audience.mode === 'none' && !audience.added?.length && <p className="muted" style={{ margin: 0 }}>Pas encore de destinataires : le mail peut être rédigé et prévisualisé (destinataire fictif). Choisissez l’audience quand vous êtes prêt.</p>}
      {audience.mode === 'ids' && <p className="muted" style={{ margin: 0 }}>Actuellement : {audience.ids?.length ?? 0} société(s) cochée(s) dans la liste Prospects.</p>}
      <div className="row" style={{ gap: '0.6rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field"><span>Source</span>
          <select className="select" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="none">{audience.added?.length ? 'Seulement les prospects ajoutés' : 'Aucun pour l’instant'}</option>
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

/* ------------------------------------------------------------------ envoi */

function SendDialog({ id, draft, dirty, eligible, byLanguage, errors, userEmail, recipients, onClose, onSent }: {
  id: string; draft: Campaign; dirty: boolean; eligible: number; byLanguage: Record<string, number>; errors: Check[]; userEmail: string; recipients: Recipient[]; onClose: () => void; onSent: () => void;
}) {
  const status = useApi<{ configured: boolean; ok?: boolean; error?: string; senders?: { email: string; active: boolean }[]; credits?: { type: string; credits: number; unit: string | null }[] }>('/api/campaigns/sending/status');
  const [to, setTo] = useState(userEmail);
  const [testLang, setTestLang] = useState<Lang>(draft.languages[0] ?? 'fr');
  const [testMsg, setTestMsg] = useState('');
  const [busy, setBusy] = useState<'' | 'test' | 'send'>('');
  const [err, setErr] = useState('');
  const [ok, setOk] = useState(false);
  const st = status.data;
  const senderOk = !st?.senders?.length || st.senders.some((x) => x.email === draft.senderEmail.toLowerCase() && x.active);
  const blocked = dirty ? 'Enregistrez d’abord le brouillon.' : errors.length ? 'Il reste des erreurs dans « Aperçu et contrôles ».' : !eligible ? 'Aucun destinataire éligible.' : !st ? '' : !st.configured ? 'L’envoi n’est pas encore branché : le bureau doit ajouter la clé Brevo (Paramètres → Envoi des campagnes).' : !st.ok ? `Brevo injoignable : ${st.error ?? ''}` : !senderOk ? `L’adresse ${draft.senderEmail} n’est pas validée chez Brevo.` : '';
  async function test() {
    setBusy('test'); setErr(''); setTestMsg('');
    try { const r = await api<{ as: { email: string; name: string } | null }>(`/api/campaigns/${id}/test`, { method: 'POST', body: { lang: testLang, to } }); setTestMsg(`Envoyé à ${to}${r.as ? `, comme si c’était ${r.as.name}` : ''}. Vérifiez la boîte de réception (et les indésirables).`); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Envoi d’essai impossible.'); } finally { setBusy(''); }
  }
  async function send() {
    setBusy('send'); setErr('');
    try { await api(`/api/campaigns/${id}/send`, { method: 'POST', body: { version: draft.version, confirm: true } }); onSent(); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Envoi impossible.'); } finally { setBusy(''); }
  }
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="send-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head"><h2 id="send-title">Envoyer la campagne</h2><button type="button" className="btn ghost" aria-label="Fermer" onClick={onClose}>✕</button></div>
        <div className="modal-body" style={{ display: 'block' }}>
          <dl className="send-facts">
            <dt>De</dt><dd>{draft.senderName} &lt;{draft.senderEmail}&gt;</dd>
            {draft.replyTo && <><dt>Réponses à</dt><dd>{draft.replyTo}</dd></>}
            <dt>Destinataires</dt><dd><b>{eligible}</b> ({(['fr', 'nl', 'en'] as Lang[]).filter((l) => byLanguage[l]).map((l) => `${l.toUpperCase()} ${byLanguage[l]}`).join(' · ')})</dd>
            {st?.credits?.[0] && <><dt>Crédit Brevo</dt><dd>{st.credits.map((c) => `${c.credits} ${c.unit === 'sendLimit' ? 'mails' : 'crédits'}`).join(' · ')}</dd></>}
          </dl>

          <fieldset className="send-test">
            <legend>1. Envoi d’essai (conseillé)</legend>
            <p className="muted" style={{ margin: '0 0 0.4rem', fontSize: '0.85rem' }}>Le vrai mail, avec le prénom et la société d’un destinataire, envoyé à vous seul (objet précédé de [TEST]).</p>
            <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
              <label className="sr-only" htmlFor="send-test-to">Adresse de l’essai</label>
              <input id="send-test-to" className="input" type="email" style={{ flex: 1, minWidth: 200 }} value={to} onChange={(e) => setTo(e.target.value)} />
              {draft.languages.length > 1 && <select className="select" aria-label="Langue de l’essai" value={testLang} onChange={(e) => setTestLang(e.target.value as Lang)}>{draft.languages.map((l) => <option key={l} value={l}>{l.toUpperCase()}</option>)}</select>}
              <button type="button" className="btn" disabled={!!busy || dirty || !st?.configured || !st?.ok || !/^\S+@\S+\.\S+$/.test(to)} onClick={test}>{busy === 'test' ? 'Envoi…' : 'Envoyer l’essai'}</button>
            </div>
            {testMsg && <p className="send-ok" role="status"><CheckCircle2 size={14} aria-hidden /> {testMsg}</p>}
          </fieldset>

          <fieldset className="send-test">
            <legend>2. Envoi réel</legend>
            {blocked ? <p className="state error" role="alert" style={{ margin: 0 }}>{blocked}</p> : (
              <label className="row" style={{ gap: '0.45rem', alignItems: 'flex-start' }}>
                <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} style={{ marginTop: 3 }} />
                <span>J’ai relu l’aperçu. J’envoie à <b>{eligible} destinataire{eligible > 1 ? 's' : ''}</b> ; une fois parti, le mail ne peut plus être rappelé.</span>
              </label>
            )}
          </fieldset>
          {recipients.length > 0 && <details className="send-list"><summary>Voir les {recipients.length} adresses</summary><ul>{recipients.map((r) => <li key={r.email}>{r.email} <span className="muted">· {r.contactName}</span></li>)}</ul></details>}
          {err && <p className="state error" role="alert">{err}</p>}
        </div>
        <div className="modal-foot row" style={{ justifyContent: 'flex-end', gap: '0.5rem' }}>
          <button type="button" className="btn ghost" onClick={onClose}>Annuler</button>
          <button type="button" className="btn primary" disabled={!!blocked || !ok || !!busy} onClick={send}><Send size={14} aria-hidden /> {busy === 'send' ? 'Lancement…' : `Envoyer à ${eligible}`}</button>
        </div>
      </div>
    </div>
  );
}

interface SendRow { email: string; name: string | null; contactId: string | null; language: string; status: string; error: string | null; sentAt: string | null; openedAt: string | null; clickedAt: string | null }
interface SendStats { total: number; queued: number; sent: number; delivered: number; failed: number; bounced: number; complaints: number; unsubscribed: number; opened: number; clicked: number }
const SEND_LABEL: Record<string, string> = { queued: 'En attente', sent: 'Envoyé', delivered: 'Délivré', failed: 'Échec', bounced: 'Rejeté', complaint: 'Signalé indésirable', unsubscribed: 'Désinscrit' };

/** Campagne envoyée (ou en cours) : ce qui est parti, ce qui a été lu, ce qui a échoué. */
function SentView({ id, name, onDuplicate }: { id: string; name: string; onDuplicate: () => void }) {
  const { data, reload } = useApi<{ status: string; sentAt: string | null; sendStartedAt: string | null; stats: SendStats; rows: SendRow[] }>(`/api/campaigns/${id}/sends`);
  useEffect(() => { if (data?.status !== 'sending') return; const t = setInterval(reload, 3000); return () => clearInterval(t); }, [data?.status, reload]);
  const s = data?.stats;
  const pct = (n: number) => (s && s.sent ? `${Math.round((100 * n) / s.sent)} %` : '—');
  return (
    <div className="campaign-editor">
      <Link href="/app/campagnes" className="back-link"><ArrowLeft size={15} aria-hidden /> Campagnes</Link>
      <header className="campaign-head">
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 className="campaign-name" style={{ border: 0 }}>{name}</h1>
          <div className="campaign-state">
            {data?.status === 'sending' ? <span className="badge info">Envoi en cours… {s ? `${s.total - s.queued} / ${s.total}` : ''}</span> : <span className="badge ok">Envoyée</span>}
            {data?.sentAt && <span className="muted">le {formatDateBE(data.sentAt)} à {new Date(data.sentAt).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' })}</span>}
          </div>
        </div>
        <button className="btn" onClick={onDuplicate}><Copy size={14} aria-hidden /> Dupliquer pour une relance</button>
      </header>
      {s && (
        <div className="campaign-kpis" style={{ marginBottom: '1rem' }}>
          <div><b>{s.sent}</b><span>envoyés sur {s.total}</span></div>
          <div><b>{s.opened}</b><span>ouverts ({pct(s.opened)})</span></div>
          <div><b>{s.clicked}</b><span>clics ({pct(s.clicked)})</span></div>
          <div><b>{s.bounced + s.failed}</b><span>rejetés ou en échec</span></div>
          <div><b>{s.unsubscribed + s.complaints}</b><span>désinscrits{s.complaints ? ` (dont ${s.complaints} plainte${s.complaints > 1 ? 's' : ''})` : ''}</span></div>
        </div>
      )}
      <p className="muted" style={{ fontSize: '0.82rem' }}>Les ouvertures sont approximatives : certaines messageries les bloquent, d’autres les déclenchent toutes seules. Les adresses rejetées, désinscrites ou plaintives ne recevront plus aucune campagne.</p>
      {data && (
        <div className="tbl-wrap campaign-tbl-wrap"><table className="tbl">
          <thead><tr><th>Adresse</th><th>Langue</th><th>État</th><th>Ouvert</th><th>Clic</th><th>Détail</th></tr></thead>
          <tbody>{data.rows.map((r) => (
            <tr key={r.email}>
              <td>{r.contactId ? <Link href={`/app/prospects/${r.contactId}`}>{r.email}</Link> : r.email}{r.name && <div className="muted prospect-sub">{r.name}</div>}</td>
              <td>{r.language.toUpperCase()}</td>
              <td><span className={`badge ${['failed', 'bounced', 'complaint'].includes(r.status) ? 'warn' : r.status === 'queued' ? 'plain' : 'ok'}`}>{SEND_LABEL[r.status] ?? r.status}</span></td>
              <td>{r.openedAt ? formatDateBE(r.openedAt) : '—'}</td>
              <td>{r.clickedAt ? formatDateBE(r.clickedAt) : '—'}</td>
              <td className="muted">{r.error ?? ''}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}

/** Ajoute une société à la campagne (en plus de la source choisie) : recherche dans la liste Prospects. */
function AddProspect({ busy, onAdd }: { busy: boolean; onAdd: (contactId: string) => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ id: string; name: string; email: string | null; city?: string | null }[]>([]);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setHits([]); return; }
    let alive = true;
    const h = setTimeout(() => {
      api<{ items: { id: string; name: string; email: string | null; city?: string | null }[] }>(`/api/prospects?q=${encodeURIComponent(t)}&pageSize=8`)
        .then((r) => { if (alive) setHits(r.items); }).catch(() => { if (alive) setHits([]); });
    }, 250);
    return () => { alive = false; clearTimeout(h); };
  }, [q]);
  return (
    <div className="campaign-add">
      <label className="field" style={{ margin: 0 }}><span>Ajouter un prospect à cette campagne</span>
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nom, e-mail ou ville…" /></label>
      {hits.length > 0 && (
        <ul className="campaign-add-hits">{hits.map((h) => (
          <li key={h.id}>
            <span><b>{h.name}</b>{h.email ? <span className="muted"> · {h.email}</span> : ''}{h.city ? <span className="muted"> · {h.city}</span> : ''}</span>
            <button className="btn ghost" style={{ fontSize: '0.78rem' }} disabled={busy} onClick={() => { onAdd(h.id); setQ(''); setHits([]); }}>Ajouter</button>
          </li>
        ))}</ul>
      )}
    </div>
  );
}

/** Dupliquer : on choisit ce qu'on reprend (le mail, les destinataires). Expéditeur et langues sont toujours repris. */
function DuplicateDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (newId: string) => void }) {
  const [content, setContent] = useState(true);
  const [audience, setAudience] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function go() {
    setBusy(true); setErr('');
    try {
      const r = await api<{ campaign: { id: string } }>(`/api/campaigns/${id}/duplicate`, { method: 'POST', body: { content, audience } });
      onDone(r.campaign.id);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Copie impossible.'); setBusy(false); }
  }
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="dup-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head"><h2 id="dup-title">Dupliquer la campagne</h2><button type="button" className="btn ghost" aria-label="Fermer" onClick={onClose}>✕</button></div>
        <div className="modal-body" style={{ display: 'block' }}>
          <p className="muted" style={{ marginTop: 0 }}>Que voulez-vous reprendre dans la copie ?</p>
          <label className="row" style={{ gap: '0.45rem', alignItems: 'flex-start', marginBottom: '0.6rem' }}>
            <input type="checkbox" checked={content} onChange={(e) => setContent(e.target.checked)} />
            <span><b>Le mail</b><br /><span className="muted" style={{ fontSize: '0.85rem' }}>Objet, texte, images et mise en page. Décoché : un mail vierge à rédiger.</span></span>
          </label>
          <label className="row" style={{ gap: '0.45rem', alignItems: 'flex-start' }}>
            <input type="checkbox" checked={audience} onChange={(e) => setAudience(e.target.checked)} />
            <span><b>Les destinataires</b><br /><span className="muted" style={{ fontSize: '0.85rem' }}>La même liste de prospects (avec les ajouts et retraits). Décoché : aucun destinataire, à choisir ensuite.</span></span>
          </label>
          <p className="muted" style={{ fontSize: '0.82rem' }}>L’expéditeur et les langues sont toujours repris.</p>
          {err && <p className="state error" role="alert">{err}</p>}
          <div className="row" style={{ gap: '0.5rem', justifyContent: 'flex-end', marginTop: '0.8rem' }}>
            <button className="btn ghost" onClick={onClose}>Annuler</button>
            <button className="btn primary" disabled={busy} onClick={go}>{busy ? 'Copie…' : 'Créer la copie'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
