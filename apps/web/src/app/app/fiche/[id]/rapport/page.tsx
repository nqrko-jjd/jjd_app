'use client';
import { tr } from '@/lib/ui-language';
import { SkeletonRows } from '@/components/States';
import { use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { api, apiUpload } from '@/lib/api';
import { PageHead } from '@/lib/ui';
import { SignaturePad } from '@/components/SignaturePad';
import { Lightbox } from '@/components/Lightbox';

interface Report {
  id: string; status: string; kind?: string; workDone: string | null; notes: string | null; clientName: string | null;
  unitId?: string | null; unitLabel?: string | null;
  photos: { id: string; url: string; thumbUrl: string | null }[];
}
interface UnitStat { draftId: string | null; signed: number }
interface UnitRow extends UnitStat { id: string; display: string; occupant: string | null }
interface Units { units: UnitRow[]; freeLabels: (UnitStat & { label: string })[]; whole: UnitStat }
/** Étage / lot visé par le rapport : un lot de l'immeuble, un libellé libre, ou le chantier entier. */
type Target = { unitId: string | null; unitLabel: string | null; occupant?: string | null; draftId: string | null };

export default function RapportChantierPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: worksiteId } = use(params);
  const [units, setUnits] = useState<Units | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [workDone, setWorkDone] = useState('');
  const [notes, setNotes] = useState('');
  const [clientName, setClientName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<'pick' | 'edit' | 'sign' | 'done'>('pick');
  const [other, setOther] = useState('');
  const [occPhone, setOccPhone] = useState('');
  const [occEmail, setOccEmail] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [delAsk, setDelAsk] = useState(false);
  const [lb, setLb] = useState<number | null>(null);

  const loadUnits = useCallback(async () => {
    const u = await api<Units>(`/api/worksites/${worksiteId}/reports/units`);
    setUnits(u);
    return u;
  }, [worksiteId]);

  const open = useCallback(async (t: Target) => {
    setErr(null); setBusy(true);
    try {
      const r = t.draftId
        ? (await api<{ report: Report }>(`/api/reports/${t.draftId}`)).report
        : (await api<{ report: Report }>(`/api/worksites/${worksiteId}/reports`, { method: 'POST', body: { unitId: t.unitId, unitLabel: t.unitId ? undefined : t.unitLabel } })).report;
      setTarget(t); setReport(r);
      setWorkDone(r.workDone ?? ''); setNotes(r.notes ?? '');
      setClientName(t.occupant ?? ''); setOccPhone(''); setOccEmail('');
      setMode('edit');
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, [worksiteId]);

  useEffect(() => {
    (async () => {
      try {
        const u = await loadUnits();
        // chantier sans lots ni étages déjà utilisés : on ouvre directement le rapport du chantier (comme avant)
        if (!u.units.length && !u.freeLabels.length) await open({ unitId: null, unitLabel: null, draftId: u.whole.draftId });
      } catch (e) { setErr((e as Error).message); }
    })();
  }, [loadUnits, open]);

  const save = useCallback(async (patch: { workDone?: string; notes?: string }) => {
    if (!report) return;
    await api(`/api/reports/${report.id}`, { method: 'PATCH', body: patch });
  }, [report]);

  async function addPhoto(files: FileList | null) {
    if (!report || !files?.length) return;
    setBusy(true);
    try {
      for (const f of Array.from(files)) {
        const fd = new FormData();
        fd.append('file', f);
        await apiUpload(`/api/reports/${report.id}/photos`, fd);
      }
      const { report: fresh } = await api<{ report: Report }>(`/api/reports/${report.id}`);
      setReport(fresh);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function onSignature(dataUrl: string) {
    if (!report || !clientName.trim()) { setErr('Indique le nom de la personne qui signe.'); return; }
    setBusy(true);
    setErr(null);
    try {
      await save({ workDone, notes });
      await api(`/api/reports/${report.id}/sign`, { method: 'POST', body: { clientName: clientName.trim(), signature: dataUrl, ...(askOccupant ? { occupantPhone: occPhone.trim() || null, occupantEmail: occEmail.trim() || null } : {}) } });
      setMode('done');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // brouillon fait par erreur : on le supprime (photos comprises) et on revient au choix de l'étage / au chantier
  async function deleteDraft() {
    if (!report) return;
    setBusy(true); setErr(null);
    try {
      await api(`/api/reports/${report.id}`, { method: 'DELETE' });
      setReport(null); setTarget(null); setDelAsk(false);
      const u = await loadUnits();
      if (!u.units.length && !u.freeLabels.length) { window.location.href = `/app/chantiers/${worksiteId}`; return; }
      setMode('pick');
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  async function removePhoto(photoId: string) {
    if (!report) return;
    try {
      await api(`/api/reports/${report.id}/photos/${photoId}`, { method: 'DELETE' });
      setReport({ ...report, photos: report.photos.filter((p) => p.id !== photoId) });
    } catch (e) { setErr((e as Error).message); }
  }

  async function backToPick() {
    if (report && mode === 'edit') await save({ workDone, notes }).catch(() => {});
    setReport(null); setTarget(null); setOther(''); setErr(null);
    await loadUnits().catch(() => {});
    setMode('pick');
  }

  if (err && !report && mode !== 'pick') return <div className="empty">{err}</div>;

  if (mode === 'pick') {
    if (!units) return err ? <div className="empty">{err}</div> : <SkeletonRows />;
    const state = (s: UnitStat) => (
      <span className="muted" style={{ fontSize: '0.78rem', whiteSpace: 'nowrap' }}>
        {s.draftId ? tr('Brouillon en cours') : ''}{s.draftId && s.signed ? ' · ' : ''}{s.signed ? `✓ ${s.signed} ${tr(s.signed > 1 ? 'signés' : 'signé')}` : ''}
      </span>
    );
    const row = (key: string, label: string, sub: string | null, s: UnitStat, t: Target) => (
      <button key={key} type="button" className="card card-pad" disabled={busy} onClick={() => open(t)}
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', width: '100%', textAlign: 'left', marginBottom: '0.5rem', cursor: 'pointer', borderColor: s.draftId ? 'var(--gold, #c5a35d)' : undefined }}>
        <span><strong>{label}</strong>{sub && <span className="muted" style={{ display: 'block', fontSize: '0.82rem' }}>{sub}</span>}</span>
        {state(s)}
      </button>
    );
    return (
      <>
        <PageHead title={tr('Rapport de chantier')} sub={tr('Pour quel étage / logement ?')} />
        {units.units.map((u) => row(u.id, u.display.split(' – ')[0]!, u.occupant ?? tr('Occupant à relever sur place'), u, { unitId: u.id, unitLabel: u.display, occupant: u.occupant, draftId: u.draftId }))}
        {units.freeLabels.map((f) => row(`free-${f.label}`, f.label, null, f, { unitId: null, unitLabel: f.label, draftId: f.draftId }))}
        {row('whole', tr('Tout le chantier'), tr('Rapport général, sans étage précis'), units.whole, { unitId: null, unitLabel: null, draftId: units.whole.draftId })}
        <div className="card card-pad" style={{ marginTop: '0.8rem' }}>
          <label className="muted" style={{ fontSize: '0.85rem' }}>{tr('Autre étage / logement')}</label>
          <div className="row" style={{ gap: '0.5rem', marginTop: '0.4rem' }}>
            <input className="input" value={other} onChange={(e) => setOther(e.target.value)} placeholder={tr('ex. 3e étage – M. Dupont')} />
            <button type="button" className="btn primary" disabled={busy || other.trim().length < 2} onClick={() => open({ unitId: null, unitLabel: other.trim(), draftId: null })}>{tr('Ouvrir')}</button>
          </div>
        </div>
        {err && <p style={{ color: 'var(--crit)', marginTop: '0.6rem' }}>{err}</p>}
      </>
    );
  }

  if (!report) return <SkeletonRows />;
  const where = report.unitLabel ?? target?.unitLabel ?? null;
  const hasChoice = !!units && (units.units.length > 0 || units.freeLabels.length > 0);
  // lot de l'immeuble sans occupant connu : on relève ses coordonnées à la signature (enregistrées sur la fiche du lot)
  const askOccupant = !!target?.unitId && !target.occupant;

  if (mode === 'done') {
    return (
      <div style={{ textAlign: 'center', padding: '3rem 1rem' }}>
        <div style={{ fontSize: '2.8rem' }}>✅</div>
        <h1 style={{ margin: '0.6rem 0 0.3rem' }}>{tr("Rapport signé par")} {report.clientName || clientName}</h1>
        {where && <p style={{ fontWeight: 600 }}>{where}</p>}
        <p className="muted">{tr("Le bureau et le client y ont accès.")}</p>
        <div className="row" style={{ gap: '0.6rem', justifyContent: 'center', marginTop: '1rem', flexWrap: 'wrap' }}>
          {hasChoice && <button type="button" className="btn" onClick={backToPick}>{tr('Rapport d’un autre étage')}</button>}
          <Link href={`/app/fiche/${worksiteId}`} className="btn primary">{tr("Terminer")}</Link>
        </div>
      </div>
    );
  }

  if (mode === 'sign') {
    return (
      <>
        <PageHead title={tr("Signature du client")} sub={where ?? undefined} />
        <div className="field" style={{ marginBottom: '0.8rem', maxWidth: 360 }}>
          <label>{tr("Nom de la personne qui signe")}</label>
          <input className="input" value={clientName} onChange={(e) => setClientName(e.target.value)} placeholder={tr("ex. M. Dupont")} />
        </div>
        {askOccupant && (
          <div className="card card-pad" style={{ marginBottom: '0.9rem', maxWidth: 420 }}>
            <div style={{ fontWeight: 600, marginBottom: '0.2rem' }}>{tr('Occupant de ce logement')}</div>
            <p className="muted" style={{ fontSize: '0.82rem', margin: '0 0 0.6rem' }}>{tr('Nous ne connaissons pas encore l’occupant : ses coordonnées seront enregistrées sur la fiche du lot (facultatif).')}</p>
            <div className="field" style={{ marginBottom: '0.5rem' }}>
              <label>{tr('Téléphone')}</label>
              <input className="input" type="tel" inputMode="tel" value={occPhone} onChange={(e) => setOccPhone(e.target.value)} placeholder="+32 4…" />
            </div>
            <div className="field">
              <label>{tr('E-mail (pour recevoir son rapport)')}</label>
              <input className="input" type="email" inputMode="email" value={occEmail} onChange={(e) => setOccEmail(e.target.value)} placeholder="nom@exemple.be" />
            </div>
          </div>
        )}
        <p className="muted" style={{ marginBottom: '0.6rem' }}>Fais signer le client au doigt (ou à la souris) dans le cadre ci-dessous.</p>
        <SignaturePad onDone={onSignature} onEmpty={() => setErr('La signature est vide.')} />
        {err && <p style={{ color: 'var(--crit)', marginTop: '0.6rem' }}>{err}</p>}
        {busy && <p className="muted" style={{ marginTop: '0.6rem' }}>{tr("Envoi…")}</p>}
        <button type="button" className="btn ghost" style={{ marginTop: '1rem' }} onClick={() => { setErr(null); setMode('edit'); }}>← Retour</button>
      </>
    );
  }

  return (
    <>
      <PageHead title={tr("Rapport de chantier")} sub={`${report.photos.length} photo${report.photos.length > 1 ? 's' : ''}`} />

      <div className="card card-pad" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', marginBottom: '0.9rem' }}>
        <span><span className="muted" style={{ fontSize: '0.8rem', display: 'block' }}>{tr('Étage / logement')}</span><strong>{where ?? tr('Tout le chantier')}</strong></span>
        <button type="button" className="btn ghost" onClick={backToPick}>{tr('Changer')}</button>
      </div>

      <div className="field" style={{ marginBottom: '0.9rem' }}>
        <label>{tr("Travaux réalisés")}</label>
        <textarea
          className="input" rows={5}
          value={workDone}
          onChange={(e) => setWorkDone(e.target.value)}
          onBlur={() => save({ workDone })}
          placeholder={tr("Ce qui a été fait aujourd'hui…")}
        />
      </div>

      <div className="field" style={{ marginBottom: '0.9rem' }}>
        <label>{tr("Remarques / réserves (optionnel)")}</label>
        <textarea
          className="input" rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => save({ notes })}
          placeholder={tr("Points à signaler, matériel manquant…")}
        />
      </div>

      <div className="card card-pad" style={{ marginBottom: '1.2rem' }}>
        <div className="muted" style={{ marginBottom: '0.4rem' }}>Photos ({report.photos.length})</div>
        {lb != null && <Lightbox items={report.photos.map((p) => ({ id: p.id, url: p.url, thumbUrl: p.thumbUrl }))} index={lb} onClose={() => setLb(null)} />}
        {report.photos.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: '0.7rem' }}>
            {report.photos.map((p, k) => (
              <span key={p.id} style={{ position: 'relative', display: 'inline-block' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img onClick={() => setLb(k)} src={p.thumbUrl ?? p.url} alt="" style={{ cursor: 'zoom-in', width: 74, height: 74, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--line)' }} />
                <button type="button" aria-label={tr('Retirer la photo')} title={tr('Retirer la photo')} onClick={() => removePhoto(p.id)}
                  style={{ position: 'absolute', top: -6, right: -6, width: 22, height: 22, borderRadius: 11, border: 0, background: 'rgba(0,0,0,.7)', color: '#fff', cursor: 'pointer', fontSize: 12, lineHeight: '22px', padding: 0 }}>✕</button>
              </span>
            ))}
          </div>
        )}
        <input ref={fileRef} type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => addPhoto(e.target.files)} />
        <button type="button" className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? tr("Envoi…") : '📷 Ajouter une photo'}
        </button>
      </div>

      {err && <p style={{ color: 'var(--crit)', marginBottom: '0.8rem' }}>{err}</p>}

      <button
        type="button" className="btn primary" style={{ width: '100%', padding: '0.8rem', fontSize: '0.95rem' }}
        onClick={async () => { await save({ workDone, notes }); setErr(null); setMode('sign'); }}
      > {tr("Faire signer le client")} </button>
      <p className="muted" style={{ textAlign: 'center', marginTop: '0.6rem' }}>
        {tr("Le rapport est enregistré automatiquement.")}{' '}
        {!hasChoice && <button type="button" className="linklike" style={{ background: 'none', border: 0, color: 'var(--primary, #1f6f50)', textDecoration: 'underline', cursor: 'pointer', padding: 0 }} onClick={backToPick}>{tr('Rapport pour un étage précis ?')}</button>}
      </p>
      <div style={{ textAlign: 'center', marginTop: '1.2rem' }}>
        {delAsk ? (
          <span className="row" style={{ gap: '0.5rem', justifyContent: 'center' }}>
            <span className="muted" style={{ fontSize: '0.85rem' }}>{tr('Supprimer ce brouillon et ses photos ?')}</span>
            <button type="button" className="btn" style={{ color: 'var(--crit)', borderColor: 'var(--crit)' }} disabled={busy} onClick={deleteDraft}>{tr('Oui, supprimer')}</button>
            <button type="button" className="btn ghost" onClick={() => setDelAsk(false)}>{tr('Annuler')}</button>
          </span>
        ) : (
          <button type="button" className="btn ghost" style={{ color: 'var(--crit)' }} onClick={() => setDelAsk(true)}>{tr('Supprimer ce brouillon')}</button>
        )}
      </div>
    </>
  );
}
