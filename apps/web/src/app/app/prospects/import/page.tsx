'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Upload, CheckCircle2, AlertTriangle, Copy, RotateCcw } from 'lucide-react';
import { api, apiUpload } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { PageHead } from '@/lib/ui';
import { CRM_CLIENT_TYPES, CRM_CLIENT_TYPE_LABEL, PROSPECT_LANGUAGES, PROSPECT_LANGUAGE_LABEL, PROSPECT_LEGAL_BASES, PROSPECT_LEGAL_BASIS_LABEL, PROSPECT_REGION_LABEL } from '@jjd/shared';
import type { Owner } from '@/components/prospects/shared';

interface Preview { fileName: string; headers: string[]; rows: Record<string, string>[]; mapping: Record<string, string>; fields: { key: string; label: string }[] }
interface Dup { id: string; name: string; type: string; city: string | null; why: string[] }
interface Row {
  line: number; name: string; email: string | null; phone: string | null; vat: string | null; city: string | null; postalCode: string | null;
  profile: { category: string | null; region: string | null; buildingsManaged: number | null };
  person: { name: string; role: string | null; email: string | null } | null;
  errors: string[]; existing: Dup[]; sameAsLine: number | null;
}
type Decision = { action: 'create' | 'skip' | 'merge'; targetId?: string };
interface Result { batch: string; created: number; merged: number; skipped: number; errors: { line: number; error: string }[] }

/** Choix par défaut : doublon sûr (TVA / e-mail) → compléter la fiche existante ; doublon dans le fichier ou erreur → ignorer. */
function defaultDecision(r: Row): Decision {
  if (!r.name) return { action: 'skip' };
  if (r.sameAsLine) return { action: 'skip' };
  const strong = r.existing.find((d) => d.why.some((w) => w.includes('TVA') || w.includes('e-mail')) || d.why.length >= 2);
  if (strong) return { action: 'merge', targetId: strong.id };
  return { action: 'create' };
}

export default function ProspectImportPage() {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [defaults, setDefaults] = useState({ category: '', origin: 'Import', language: 'fr' });
  const [ownerId, setOwnerId] = useState('');
  const [legalBasis, setLegalBasis] = useState('legitimate_interest');
  const [rows, setRows] = useState<Row[]>([]);
  const [decisions, setDecisions] = useState<Record<number, Decision>>({});
  const [filter, setFilter] = useState<'all' | 'dup' | 'err'>('all');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [undone, setUndone] = useState<string | null>(null);
  const owners = useApi<{ items: Owner[] }>('/api/prospects/owners').data?.items ?? [];

  const mappedRows = useMemo(() => (preview?.rows ?? []).map((r) => {
    const o: Record<string, string> = {};
    for (const [h, f] of Object.entries(mapping)) if (f) o[f] = (o[f] ? o[f] + ' ' : '') + (r[h] ?? '');
    return o;
  }), [preview, mapping]);
  const nameMapped = Object.values(mapping).includes('name');

  async function upload(file: File) {
    setBusy(true); setErr('');
    try {
      const fd = new FormData(); fd.append('file', file);
      const p = await apiUpload<Preview>('/api/prospects/import/preview', fd);
      setPreview(p); setMapping(p.mapping); setStep(2);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Lecture impossible.'); }
    finally { setBusy(false); }
  }
  async function analyze() {
    setBusy(true); setErr('');
    try {
      const r = await api<{ rows: Row[] }>('/api/prospects/import/analyze', { method: 'POST', body: { rows: mappedRows, defaults: { ...defaults, category: defaults.category || null } } });
      setRows(r.rows); setDecisions(Object.fromEntries(r.rows.map((x) => [x.line, defaultDecision(x)]))); setStep(3);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Vérification impossible.'); }
    finally { setBusy(false); }
  }
  async function commit() {
    setBusy(true); setErr('');
    try {
      const r = await api<Result>('/api/prospects/import/commit', { method: 'POST', body: {
        rows: mappedRows, defaults: { ...defaults, category: defaults.category || null }, ownerId: ownerId || null, legalBasis,
        decisions: rows.map((x) => ({ line: x.line, ...decisions[x.line]! })),
      } });
      setResult(r); setStep(4);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Import impossible.'); }
    finally { setBusy(false); }
  }
  async function undo() {
    if (!result) return;
    setBusy(true);
    try { const r = await api<{ removed: number; kept: number }>(`/api/prospects/import/${result.batch}`, { method: 'DELETE' }); setUndone(`${r.removed} fiche${r.removed > 1 ? 's' : ''} retirée${r.removed > 1 ? 's' : ''}${r.kept ? `, ${r.kept} gardée${r.kept > 1 ? 's' : ''} (déjà utilisées)` : ''}. Les fiches complétées ne sont pas modifiées.`); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Annulation impossible.'); }
    finally { setBusy(false); }
  }

  const counts = { create: 0, merge: 0, skip: 0 };
  for (const d of Object.values(decisions)) counts[d.action]++;
  const shown = rows.filter((r) => filter === 'all' || (filter === 'dup' ? (r.existing.length > 0 || r.sameAsLine) : r.errors.length > 0));

  return (
    <div className="pimport">
      <Link href="/app/prospects" className="back-link"><ArrowLeft size={15} /> Prospects</Link>
      <PageHead eyebrow="CRM & Marketing" title="Importer des prospects" sub="Excel (.xlsx) ou CSV · rien n’est enregistré avant votre confirmation" />
      <ol className="pimport-steps">
        {['Fichier', 'Colonnes', 'Vérification', 'Terminé'].map((l, i) => <li key={l} className={step === i + 1 ? 'on' : step > i + 1 ? 'done' : ''}><span>{i + 1}</span>{l}</li>)}
      </ol>
      {err && <p className="state error" role="alert">{err}</p>}

      {step === 1 && (
        <section className="card pimport-drop">
          <Upload size={28} />
          <p><strong>Choisissez votre fichier de prospects</strong></p>
          <p className="muted">Une ligne par société. Colonnes reconnues automatiquement : société, type, e-mail, téléphone, TVA, adresse, code postal, ville, nombre d’immeubles, interlocuteur, fonction… 5 000 lignes maximum.</p>
          <label className="btn primary">{busy ? 'Lecture…' : 'Choisir un fichier'}
            <input type="file" accept=".xlsx,.csv,.tsv,.txt" hidden disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
          </label>
        </section>
      )}

      {step === 2 && preview && (
        <section className="card">
          <h2 className="card-title">{preview.fileName} · {preview.rows.length} ligne{preview.rows.length > 1 ? 's' : ''}</h2>
          <p className="muted">Pour chaque colonne de votre fichier, choisissez le champ à remplir (ou « Ne pas importer »).</p>
          <div className="pimport-map">
            {preview.headers.map((h) => (
              <div key={h} className="pimport-map-row">
                <div><strong>{h}</strong><div className="muted pimport-sample">{preview.rows.slice(0, 3).map((r) => r[h]).filter(Boolean).join(' · ') || '(vide)'}</div></div>
                <select className="select" value={mapping[h] ?? ''} onChange={(e) => setMapping((m) => ({ ...m, [h]: e.target.value }))}>
                  <option value="">Ne pas importer</option>
                  {preview.fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                </select>
              </div>
            ))}
          </div>
          <h3 className="prospect-subtitle">Pour toutes les lignes</h3>
          <div className="pform-grid">
            <label className="field"><span>Catégorie si la colonne est vide</span><select className="select" value={defaults.category} onChange={(e) => setDefaults({ ...defaults, category: e.target.value })}><option value="">— (Entreprise)</option>{CRM_CLIENT_TYPES.map((t) => <option key={t} value={t}>{CRM_CLIENT_TYPE_LABEL[t]}</option>)}</select></label>
            <label className="field"><span>Langue si inconnue</span><select className="select" value={defaults.language} onChange={(e) => setDefaults({ ...defaults, language: e.target.value })}>{PROSPECT_LANGUAGES.map((l) => <option key={l} value={l}>{PROSPECT_LANGUAGE_LABEL[l]}</option>)}</select></label>
            <label className="field"><span>Origine (d’où vient cette liste ?)</span><input className="input" value={defaults.origin} onChange={(e) => setDefaults({ ...defaults, origin: e.target.value })} placeholder="ex. Salon Batibouw 2026, annuaire des syndics…" /></label>
            <label className="field"><span>Commercial responsable</span><select className="select" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}><option value="">Moi</option>{owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
            <label className="field full"><span>Base juridique pour les mailings</span><select className="select" value={legalBasis} onChange={(e) => setLegalBasis(e.target.value)}>{PROSPECT_LEGAL_BASES.map((b) => <option key={b} value={b}>{PROSPECT_LEGAL_BASIS_LABEL[b]}</option>)}</select>
              <small className="muted">Avec l’intérêt légitime, seules les adresses génériques (info@, contact@…) des sociétés pourront recevoir un mailing ; les adresses nominatives demanderont un consentement.</small></label>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
            <button className="btn ghost" onClick={() => { setStep(1); setPreview(null); }}>Autre fichier</button>
            <button className="btn primary" disabled={busy || !nameMapped} onClick={analyze}>{busy ? 'Vérification…' : nameMapped ? 'Vérifier les doublons' : 'Choisissez la colonne « Société »'}</button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="card">
          <div className="pimport-summary">
            <span><b>{counts.create}</b> à créer</span><span><b>{counts.merge}</b> fiche{counts.merge > 1 ? 's' : ''} existante{counts.merge > 1 ? 's' : ''} à compléter</span><span><b>{counts.skip}</b> ignorée{counts.skip > 1 ? 's' : ''}</span>
            <div className="seg" style={{ marginLeft: 'auto' }}>
              <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>Toutes ({rows.length})</button>
              <button className={filter === 'dup' ? 'on' : ''} onClick={() => setFilter('dup')}>Doublons ({rows.filter((r) => r.existing.length || r.sameAsLine).length})</button>
              <button className={filter === 'err' ? 'on' : ''} onClick={() => setFilter('err')}>Erreurs ({rows.filter((r) => r.errors.length).length})</button>
            </div>
          </div>
          <div className="tbl-wrap">
            <table className="tbl pimport-tbl">
              <thead><tr><th>Ligne</th><th>Société</th><th>Contrôle</th><th>Que faire ?</th></tr></thead>
              <tbody>
                {shown.map((r) => {
                  const d = decisions[r.line]!;
                  return (
                    <tr key={r.line} className={d.action === 'skip' ? 'pimport-skip' : ''}>
                      <td className="muted">{r.line}</td>
                      <td><strong>{r.name || '(sans nom)'}</strong>
                        <div className="muted prospect-sub">{[r.profile.category ? CRM_CLIENT_TYPE_LABEL[r.profile.category as keyof typeof CRM_CLIENT_TYPE_LABEL] : null, r.city, r.profile.region ? PROSPECT_REGION_LABEL[r.profile.region as keyof typeof PROSPECT_REGION_LABEL] : null, r.email, r.phone].filter(Boolean).join(' · ')}</div>
                        {r.person && <div className="prospect-sub">👤 {r.person.name}{r.person.role ? ` · ${r.person.role}` : ''}{r.person.email ? ` · ${r.person.email}` : ''}</div>}</td>
                      <td>
                        {r.errors.map((e) => <div key={e} className="pimport-err"><AlertTriangle size={13} /> {e}</div>)}
                        {r.sameAsLine && <div className="pimport-dup"><Copy size={13} /> Même société qu’à la ligne {r.sameAsLine}</div>}
                        {r.existing.map((x) => <div key={x.id} className="pimport-dup"><Copy size={13} /> Déjà en base : <Link href={`/app/prospects/${x.id}`} target="_blank">{x.name}</Link> ({x.why.join(', ')})</div>)}
                        {!r.errors.length && !r.sameAsLine && !r.existing.length && <span className="pimport-ok"><CheckCircle2 size={13} /> Nouveau</span>}
                      </td>
                      <td>
                        <select className="select" value={d.action === 'merge' ? `merge:${d.targetId}` : d.action} disabled={!r.name}
                          onChange={(e) => { const v = e.target.value; setDecisions((m) => ({ ...m, [r.line]: v.startsWith('merge:') ? { action: 'merge', targetId: v.slice(6) } : { action: v as 'create' | 'skip' } })); }}>
                          <option value="create">Créer un nouveau prospect</option>
                          {r.existing.map((x) => <option key={x.id} value={`merge:${x.id}`}>Compléter « {x.name} »</option>)}
                          <option value="skip">Ignorer cette ligne</option>
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: '0.82rem' }}>« Compléter » ajoute seulement ce qui manque à la fiche existante (e-mail, téléphone, adresse, interlocuteur, volet prospection) : rien n’y est écrasé.</p>
          <div className="row" style={{ justifyContent: 'flex-end', gap: '0.5rem' }}>
            <button className="btn ghost" onClick={() => setStep(2)}>Revenir aux colonnes</button>
            <button className="btn primary" disabled={busy || counts.create + counts.merge === 0} onClick={commit}>{busy ? 'Import…' : `Importer ${counts.create + counts.merge} ligne${counts.create + counts.merge > 1 ? 's' : ''}`}</button>
          </div>
        </section>
      )}

      {step === 4 && result && (
        <section className="card pimport-done">
          <CheckCircle2 size={30} className="ok-ic" />
          <h2>Import terminé</h2>
          <p><b>{result.created}</b> prospect{result.created > 1 ? 's' : ''} créé{result.created > 1 ? 's' : ''} · <b>{result.merged}</b> fiche{result.merged > 1 ? 's' : ''} complétée{result.merged > 1 ? 's' : ''} · <b>{result.skipped}</b> ligne{result.skipped > 1 ? 's' : ''} ignorée{result.skipped > 1 ? 's' : ''}</p>
          {result.errors.length > 0 && <div className="banner warn">{result.errors.map((e) => <div key={e.line}>Ligne {e.line} : {e.error}</div>)}</div>}
          {undone ? <p className="state-inline">{undone}</p> : (
            <div className="row" style={{ gap: '0.5rem', justifyContent: 'center' }}>
              <Link className="btn primary" href="/app/prospects?sort=recent">Voir les prospects</Link>
              <button className="btn ghost" disabled={busy} onClick={undo}><RotateCcw size={14} /> Annuler cet import</button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
