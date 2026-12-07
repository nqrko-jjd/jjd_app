'use client';
import { tr, dateLocale } from '@/lib/ui-language';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { ABSENCE_KINDS, ABSENCE_KIND_LABEL, ABSENCE_PARTS, ABSENCE_PART_LABEL } from '@jjd/shared';
import type { PlanAbsence, PlanPerson } from './planningTypes';

// Heure locale — jamais toISOString() : décalerait la date d'un jour pour un fuseau en
// avance sur UTC (Belgique, UTC+1/+2).
function toDateInput(iso: string) { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function todayLocal() { return toDateInput(new Date().toISOString()); }

function personLabel(p: PlanPerson) { return p.displayName || p.firstName; }

export function PlanningAbsenceModal({
  people, existing, prefill, onClose, onSaved,
}: {
  people: PlanPerson[];
  existing?: PlanAbsence | null;
  prefill?: { personId?: string; date?: string };
  onClose: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState(() => ({
    personId: existing?.personId ?? prefill?.personId ?? '',
    kind: existing?.kind ?? 'leave',
    startsOn: existing ? toDateInput(existing.startsOn) : prefill?.date ?? todayLocal(),
    endsOn: existing ? toDateInput(existing.endsOn) : prefill?.date ?? todayLocal(),
    note: existing?.note ?? '',
    part: (existing?.part ?? 'full') as 'full' | 'am' | 'pm',
  }));
  // demi-journée possible seulement sur un seul jour
  const oneDay = !!f.startsOn && f.startsOn === f.endsOn;
  const part = oneDay ? f.part : 'full';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // où la personne est prévue pendant ces jours : elle en sera retirée à l'enregistrement
  const [clashes, setClashes] = useState<{ eventId: string; day: string; startAt: string; ref: string; title: string }[]>([]);
  useEffect(() => {
    if (!f.personId || !f.startsOn || !f.endsOn || f.endsOn < f.startsOn) { setClashes([]); return; }
    let live = true;
    api<{ items: typeof clashes }>(`/api/absences/clashes?personId=${encodeURIComponent(f.personId)}&startsOn=${f.startsOn}&endsOn=${f.endsOn}&part=${part}`)
      .then((r) => { if (live) setClashes(r.items); }).catch(() => { if (live) setClashes([]); });
    return () => { live = false; };
  }, [f.personId, f.startsOn, f.endsOn, part]);

  async function submit() {
    if (!f.personId || !f.startsOn || !f.endsOn) { setError('Personne et période requises.'); return; }
    if (f.endsOn < f.startsOn) { setError('La date de fin est avant la date de début.'); return; }
    setBusy(true);
    setError(null);
    try {
      const body = { personId: f.personId, kind: f.kind, startsOn: f.startsOn, endsOn: f.endsOn, part, note: f.note.trim() || null };
      if (existing) await api(`/api/absences/${existing.id}`, { method: 'PATCH', body });
      else await api('/api/absences', { method: 'POST', body });
      onSaved();
    } catch (e) {
      setError((e as Error).message ?? 'Erreur');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-scrim">
      <form className="modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="modal-head"><h2>{existing ? 'Modifier l’absence' : 'Congé / formation'}</h2><button type="button" className="btn ghost" onClick={onClose}>✕</button></div>
        <div className="modal-body">
          {error && <div className="plan-form-error" style={{ gridColumn: '1 / -1' }}>{error}</div>}
          <div className="field full">
            <label>Personne</label>
            <select className="select" value={f.personId} onChange={(e) => setF({ ...f, personId: e.target.value })}>
              <option value="">—</option>
              {people.map((p) => <option key={p.id} value={p.id}>{personLabel(p)}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Type</label>
            <select className="select" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
              {ABSENCE_KINDS.map((k) => <option key={k} value={k}>{ABSENCE_KIND_LABEL[k]}</option>)}
            </select>
          </div>
          <div className="field"><label>Du</label><input className="input" type="date" value={f.startsOn} onChange={(e) => { const v = e.target.value; setF({ ...f, startsOn: v, endsOn: !f.endsOn || f.endsOn < v ? v : f.endsOn }); }} /></div>
          <div className="field"><label>Au</label><input className="input" type="date" min={f.startsOn || undefined} value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></div>
          {oneDay && (
            <div className="field full" style={{ gridColumn: '1 / -1' }}>
              <label>Durée</label>
              <div className="row" role="radiogroup" aria-label="Durée" style={{ gap: '0.4rem' }}>
                {ABSENCE_PARTS.map((p) => (
                  <button key={p} type="button" role="radio" aria-checked={part === p} className={`btn${part === p ? ' primary' : ''}`} onClick={() => setF({ ...f, part: p })}>
                    {p === 'full' ? 'Journée entière' : ABSENCE_PART_LABEL[p]}
                  </button>
                ))}
              </div>
              {part !== 'full' && <span className="muted" style={{ fontSize: '0.8rem' }}>{part === 'am' ? 'Absent le matin (jusqu’à midi)' : 'Absent l’après-midi (à partir de midi)'} — il reste sur les créneaux de l’autre moitié de journée.</span>}
            </div>
          )}
          {clashes.length > 0 && (
            <div className="plan-form-warn" style={{ gridColumn: '1 / -1' }} role="status">
              <b>Déjà prévu au planning pendant cette absence</b>
              <span>À l’enregistrement, la personne est retirée de ces affectations (et du rôle de conducteur ou de chef d’équipe) :</span>
              <ul>{clashes.map((c) => <li key={c.eventId}>{new Date(c.startAt).toLocaleDateString(dateLocale(), { weekday: 'long', day: 'numeric', month: 'long' })} · {c.ref} {c.title}</li>)}</ul>
            </div>
          )}
          <div className="field full"><label>{tr("Note (facultatif)")}</label><input className="input" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
        </div>
        <div className="modal-foot">
          {existing && (
            <button type="button" className="btn" style={{ color: 'var(--crit)', marginRight: 'auto' }} onClick={async () => {
              if (!confirm('Supprimer cette absence ?')) return;
              await api(`/api/absences/${existing.id}`, { method: 'DELETE' });
              onSaved();
            }}>{tr("Supprimer")}</button>
          )}
          <button type="button" className="btn" onClick={onClose}>{tr("Annuler")}</button>
          <button className="btn primary" disabled={busy} type="submit">{busy ? tr("Enregistrement…") : tr("Enregistrer")}</button>
        </div>
      </form>
    </div>
  );
}
