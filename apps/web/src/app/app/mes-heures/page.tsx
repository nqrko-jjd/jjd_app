'use client';
import { uuid } from '@/lib/uuid';
import { tr } from '@/lib/ui-language';
import { useState } from 'react';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { PageHead, Money, formatDateBE, Kpi } from '@/lib/ui';
import { Sigma, Euro, Clock } from 'lucide-react';
import { formatHours } from '@jjd/shared';

interface Entry {
  id: string; date: string | null; hours: number | null; amount: number | null; status: string; task: string | null;
  worksite: { ref: string; title: string } | null;
}
interface Statement {
  totalHours: number; totalAmount: number; totalDays?: number; pendingCount: number;
}

const STATUS_LABEL: Record<string, string> = {
  running: 'en cours', submitted: 'à valider', approved: 'validé', rejected: 'refusé',
};

const MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];

interface Running { id: string; startedAt: string; worksite: { ref: string; title: string } | null }

/** Pointage de la commerciale : début et fin de journée, sans chantier imposé. */
function DayClock({ onChange }: { onChange: () => void }) {
  const { data, reload } = useApi<{ running: Running | null; linked?: boolean }>('/api/timesheet/timer');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!data) return null;
  if (data.linked === false) return <div className="card card-pad muted" style={{ marginBottom: '1.2rem' }}>{tr("Ton compte n'est pas encore relié à ta fiche équipe : demande au bureau.")}</div>;
  const run = data.running;
  async function go(path: 'start' | 'stop') {
    setBusy(true); setErr('');
    try {
      await api(`/api/timesheet/timer/${path}`, { method: 'POST', body: path === 'start' ? { operationId: uuid(), task: 'Commercial' } : { endedAt: new Date().toISOString() } });
      reload(); onChange();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const since = run ? new Date(run.startedAt).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' }) : '';
  return (
    <div className="card card-pad" style={{ marginBottom: '1.2rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
      <div>
        <div style={{ fontWeight: 700 }}>{run ? `${tr('Journée en cours depuis')} ${since}` : tr("Tu n'as pas encore pointé")}</div>
        <div className="muted" style={{ fontSize: '0.85rem' }}>{run ? tr('Pense à arrêter le compteur en fin de journée.') : tr('Lance le compteur quand tu commences à travailler.')}</div>
        {err && <div className="crit" style={{ fontSize: '0.85rem', marginTop: '0.3rem' }}>{err}</div>}
      </div>
      {run
        ? <button className="btn" style={{ background: 'var(--crit)', color: '#fff', borderColor: 'var(--crit)' }} disabled={busy} onClick={() => go('stop')}>{tr('Terminer ma journée')}</button>
        : <button className="btn primary" disabled={busy} onClick={() => go('start')}>{tr('Commencer ma journée')}</button>}
    </div>
  );
}

export default function MesHeuresPage() {
  const { person, user } = useAuth();
  const isSales = user?.role === 'sales';
  const now = new Date();
  const [y, setY] = useState(now.getFullYear());
  const [m, setM] = useState(now.getMonth() + 1);
  const isCurrentMonth = y === now.getFullYear() && m === now.getMonth() + 1;

  function shift(delta: number) {
    const d = new Date(y, m - 1 + delta, 1);
    setY(d.getFullYear()); setM(d.getMonth() + 1);
  }

  const from = new Date(y, m - 1, 1).toISOString();
  const to = new Date(y, m, 1).toISOString();

  const { data: mine, reload: reloadMine } = useApi<{ items: Entry[] }>(`/api/timesheet/mine?from=${from}&to=${to}`);
  const { data: statement, reload: reloadStatement } = useApi<Statement>(person ? `/api/statements/${person.id}?year=${y}&month=${m}` : null);

  return (
    <>
      <PageHead eyebrow={tr(isSales ? "Mon espace" : "Mon espace ouvrier")} title={tr("Mes heures")} sub={tr("Historique de pointage")} />
      {isSales && isCurrentMonth && <DayClock onChange={() => { reloadMine(); reloadStatement(); }} />}

      <div className="row" style={{ marginBottom: '1.2rem' }}>
        <button className="btn" onClick={() => shift(-1)}>←</button>
        <strong style={{ minWidth: 150, textAlign: 'center' }}>{MONTHS[m - 1]} {y}</strong>
        <button className="btn" onClick={() => shift(1)} disabled={isCurrentMonth}>→</button>
        {!isCurrentMonth && <button className="btn ghost" onClick={() => { setY(now.getFullYear()); setM(now.getMonth() + 1); }}>{tr("Ce mois-ci")}</button>}
      </div>

      {statement && (
        <div className="kpis" style={{ marginBottom: '1.2rem' }}>
          <Kpi ic={Sigma} label={tr("Jours travaillés")} value={statement.totalDays ?? 0} sub={`${formatHours(statement.totalHours)} · ${MONTHS[m - 1]} ${y}`} hero />
          <Kpi ic={Euro} label="Montant" value={<Money value={statement.totalAmount} />} sub={tr("Tarif en main par jour · avant retenues")} />
          {statement.pendingCount > 0 && (
            <Kpi ic={Clock} label={tr("À valider")} value={statement.pendingCount} sub={tr("En attente du bureau")} warn />
          )}
        </div>
      )}

      <div className="section-title">{tr("Détail")}</div>
      {(mine?.items.length ?? 0) === 0 && <div className="card card-pad muted">{tr("Aucun pointage sur ce mois.")}</div>}
      {mine?.items.map((e) => (
        <div key={e.id} className="card card-pad" style={{ marginBottom: '0.6rem' }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 700 }}>{e.worksite?.ref ?? (e.task || '—')}</span>
            <span className="muted">{e.date ? formatDateBE(e.date) : ''}</span>
          </div>
          <div className="muted">{e.worksite?.title}</div>
          <div className="row" style={{ justifyContent: 'space-between', marginTop: '0.3rem' }}>
            <span>{e.hours != null ? formatHours(e.hours) : '—'}{e.amount != null ? <> · <Money value={e.amount} /> {tr("(jour)")}</> : ''}</span>
            <span className={`badge ${e.status === 'approved' ? 'ok' : e.status === 'rejected' ? 'crit' : ''}`}>{STATUS_LABEL[e.status] ?? e.status}</span>
          </div>
        </div>
      ))}
    </>
  );
}
