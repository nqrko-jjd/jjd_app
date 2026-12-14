'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Target, Phone, Mail, Handshake, FileText, Trophy, Users, UserPlus, BellRing, TrendingUp, Euro, Settings2 } from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { PageHead, Money } from '@/lib/ui';
import { SkeletonRows, ErrorState } from '@/components/States';
import { CRM_CLIENT_TYPES, CRM_CLIENT_TYPE_LABEL, PROSPECT_REGIONS, PROSPECT_REGION_LABEL } from '@jjd/shared';
import type { Owner } from '@/components/prospects/shared';

interface Kpis {
  prospects: number; newProspects: number; contacted: number; calls: number; emails: number; meetingsHeld: number; meetingsObtained: number;
  quotesSent: number; quotesSentValue: number; won: number; lost: number; conversionRate: number | null; revenue: number; pipelineValue: number;
  openDeals: number; followUpsDue: number; noNextAction: number; repliesReceived: number | null;
}
type Goal = { newProspects?: number; meetings?: number; quotes?: number; won?: number; revenue?: number };
interface Dash {
  period: { from: string; to: string; unit: 'week' | 'month' };
  kpis: Kpis;
  byOwner: { id: string; name: string; role: string; prospects: number; calls: number; emails: number; meetings: number; quotes: number; won: number; revenue: number; pipeline: number }[];
  series: { key: string; calls: number; emails: number; meetings: number; quotes: number; won: number; revenue: number }[];
  objectives: { team?: Goal; perOwner?: Record<string, Goal> } | null;
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function periodRange(p: string): [string, string] {
  const now = new Date(); const y = now.getFullYear(); const m = now.getMonth();
  if (p === 'last_month') return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
  if (p === 'quarter') { const q = Math.floor(m / 3) * 3; return [iso(new Date(y, q, 1)), iso(now)]; }
  if (p === 'year') return [iso(new Date(y, 0, 1)), iso(now)];
  if (p === '12m') return [iso(new Date(y, m - 11, 1)), iso(now)];
  return [iso(new Date(y, m, 1)), iso(now)];
}
const PERIODS = [['month', 'Ce mois'], ['last_month', 'Mois dernier'], ['quarter', 'Ce trimestre'], ['year', 'Cette année'], ['12m', '12 derniers mois']] as const;
const fmtKey = (k: string, unit: 'week' | 'month') => unit === 'month'
  ? new Date(k + '-01').toLocaleDateString('fr-BE', { month: 'short', year: '2-digit' })
  : new Date(k).toLocaleDateString('fr-BE', { day: '2-digit', month: 'short' });

export default function CrmDashboardPage() {
  const { user } = useAuth();
  const isSales = user?.role === 'sales';
  const isAdmin = user?.role === 'admin';
  const [period, setPeriod] = useState('month');
  const [owner, setOwner] = useState('');
  const [category, setCategory] = useState('');
  const [region, setRegion] = useState('');
  const [editGoals, setEditGoals] = useState(false);
  const [from, to] = periodRange(period);
  const qs = useMemo(() => { const p = new URLSearchParams({ from, to }); if (owner) p.set('owner', owner); if (category) p.set('category', category); if (region) p.set('region', region); return p.toString(); }, [from, to, owner, category, region]);
  const { data, loading, error, reload } = useApi<Dash>(`/api/crm/dashboard?${qs}`);
  const owners = useApi<{ items: Owner[] }>(isSales ? null : '/api/prospects/owners').data?.items ?? [];
  const k = data?.kpis;
  // objectifs mensuels ramenés à la période affichée (en mois)
  const months = data ? Math.max(1, Math.round((new Date(data.period.to).getTime() - new Date(data.period.from).getTime()) / (30.4 * 864e5))) : 1;
  const goal: Goal | undefined = owner ? data?.objectives?.perOwner?.[owner] : isSales && user ? data?.objectives?.perOwner?.[user.id] : data?.objectives?.team;

  return (
    <>
      <PageHead eyebrow="CRM & Marketing" title="Tableau de bord commercial" sub={isSales ? 'Vos chiffres, depuis la pipeline, le journal des échanges et les devis' : 'L’activité de l’équipe commerciale, depuis la pipeline, le journal des échanges et les devis'}
        action={isAdmin ? <button className="btn" onClick={() => setEditGoals(true)}><Settings2 size={15} /> Objectifs</button> : undefined} />
      <div className="cdash-filters">
        <div className="seg">{PERIODS.map(([key, label]) => <button key={key} className={period === key ? 'on' : ''} onClick={() => setPeriod(key)}>{label}</button>)}</div>
        {!isSales && <select className="select" value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Commercial"><option value="">Toute l’équipe</option>{owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>}
        <select className="select" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Catégorie"><option value="">Toutes catégories</option>{CRM_CLIENT_TYPES.map((t) => <option key={t} value={t}>{CRM_CLIENT_TYPE_LABEL[t]}</option>)}</select>
        <select className="select" value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Région"><option value="">Toutes régions</option>{PROSPECT_REGIONS.map((r) => <option key={r} value={r}>{PROSPECT_REGION_LABEL[r]}</option>)}</select>
      </div>
      {data && <p className="cdash-scope" role="status">Période du {new Date(data.period.from).toLocaleDateString('fr-BE')} au {new Date(data.period.to).toLocaleDateString('fr-BE')} · {isSales ? 'vos chiffres' : owner ? `commercial : ${owners.find((o) => o.id === owner)?.name ?? '…'}` : 'toute l’équipe'}{category ? ` · ${CRM_CLIENT_TYPE_LABEL[category as keyof typeof CRM_CLIENT_TYPE_LABEL]}` : ''}{region ? ` · ${PROSPECT_REGION_LABEL[region as keyof typeof PROSPECT_REGION_LABEL]}` : ''}. Le CA potentiel et les relances sont des valeurs du jour, indépendantes de la période.</p>}
      {editGoals && data && <GoalsModal current={data.objectives} owners={owners} onClose={() => setEditGoals(false)} onSaved={reload} />}

      {loading && !data && <SkeletonRows />}
      {error && !loading && <ErrorState message={error} onRetry={reload} />}
      {k && data && <>
        <div className="cdash-tiles">
          <Tile ic={<Euro size={18} />} label="Chiffre d’affaires signé" value={<Money value={k.revenue} />} hint={owner || isSales ? 'devis acceptés de ses affaires' : 'devis acceptés des affaires commerciales'} src="Source : devis faits après l’ouverture d’une affaire du pipeline, date d’acceptation" goal={goal?.revenue ? goal.revenue * months : undefined} cur={k.revenue} money strong />
          <Tile ic={<TrendingUp size={18} />} label="CA potentiel en cours" value={<Money value={k.pipelineValue} />} hint={`${k.openDeals} affaire${k.openDeals > 1 ? 's' : ''} ouverte${k.openDeals > 1 ? 's' : ''}`} src="Source : pipeline, aujourd’hui (hors période)" href="/app/crm" />
          <Tile ic={<Trophy size={18} />} label="Clients acquis" value={k.won} hint={k.conversionRate === null ? 'aucune affaire clôturée' : `taux de conversion ${k.conversionRate} % (${k.lost} perdue${k.lost > 1 ? 's' : ''})`} goal={goal?.won ? goal.won * months : undefined} cur={k.won} src="Source : historique des étapes (depuis le 11/12/2026)" />
          <Tile ic={<BellRing size={18} />} label="Relances à faire" value={k.followUpsDue} hint={k.noNextAction ? `${k.noNextAction} affaire${k.noNextAction > 1 ? 's' : ''} sans prochaine action` : 'aujourd’hui ou en retard'} warn={k.followUpsDue > 0 || k.noNextAction > 0} src="Source : prospects et pipeline, aujourd’hui" href="/app/prospects?due=1" />
        </div>

        <section className="card cdash-funnel">
          <h2 className="card-title">De la prospection à la signature</h2>
          <div className="cdash-steps">
            <Step ic={<Users size={16} />} label="Prospects" value={k.prospects} sub={`+${k.newProspects} nouveau${k.newProspects > 1 ? 'x' : ''}`} goal={goal?.newProspects ? goal.newProspects * months : undefined} cur={k.newProspects} src="fiches ; nouveaux = créés sur la période" />
            <Step ic={<UserPlus size={16} />} label="Contactés" value={k.contacted} sub="sociétés ou affaires" src="journal des échanges" />
            <Step ic={<Phone size={16} />} label="Appels" value={k.calls} src="journal des échanges" />
            <Step ic={<Mail size={16} />} label="E-mails notés" value={k.emails} src="journal des échanges (pas encore la boîte mail)" />
            <Step ic={<Mail size={16} />} label="Réponses reçues" value={k.repliesReceived} src={k.repliesReceived === null ? 'Indisponible : demande la connexion des boîtes mail' : 'boîtes mail'} />
            <Step ic={<Handshake size={16} />} label="Rendez-vous obtenus" value={k.meetingsObtained} sub={`${k.meetingsHeld} effectué${k.meetingsHeld > 1 ? 's' : ''} (journal)`} goal={goal?.meetings ? goal.meetings * months : undefined} cur={k.meetingsObtained} src="étapes RDV, depuis le 11/12/2026" />
            <Step ic={<FileText size={16} />} label="Devis envoyés" value={k.quotesSent} sub={<Money value={k.quotesSentValue} />} goal={goal?.quotes ? goal.quotes * months : undefined} cur={k.quotesSent} src="devis des affaires du pipeline, date d’envoi" />
            <Step ic={<Trophy size={16} />} label="Clients acquis" value={k.won} src="étapes, depuis le 11/12/2026" />
          </div>
        </section>

        <div className="cdash-two">
          <section className="card">
            <h2 className="card-title">Évolution {data.period.unit === 'week' ? 'par semaine' : 'par mois'}</h2>
            <Chart series={data.series} unit={data.period.unit} />
          </section>
          {!isSales && (
            <section className="card">
              <h2 className="card-title">Par commercial</h2>
              {data.byOwner.length === 0 ? <p className="muted">Pas encore d’activité commerciale notée sur la période.</p> : (
                <div className="tbl-wrap"><table className="tbl cdash-owner-tbl">
                  <thead><tr><th>Commercial</th><th title="Prospects attribués">Prosp.</th><th>Appels</th><th>E-mails</th><th title="Rendez-vous et visites notés">RDV</th><th>Devis</th><th>Gagnées</th><th>CA signé</th><th>En cours</th></tr></thead>
                  <tbody>{data.byOwner.map((o) => (
                    <tr key={o.id} className="row-link" onClick={() => setOwner(o.id)}>
                      <td><strong>{o.name}</strong></td><td className="tnum">{o.prospects}</td><td className="tnum">{o.calls}</td><td className="tnum">{o.emails}</td><td className="tnum">{o.meetings}</td>
                      <td className="tnum">{o.quotes}</td><td className="tnum">{o.won}</td><td className="tnum"><Money value={o.revenue} /></td><td className="tnum"><Money value={o.pipeline} /></td>
                    </tr>
                  ))}</tbody>
                </table></div>
              )}
              <p className="muted cdash-note">Un devis compte pour le commercial de l’affaire de son chantier, sinon pour son auteur.</p>
            </section>
          )}
        </div>
        <section className="card cdash-later">
          <Target size={18} />
          <div><strong>Performances par campagne</strong> · arrivent avec les campagnes e-mail (phase 3) : envois, ouvertures, clics, réponses, rendez-vous et clients acquis par campagne.</div>
        </section>
      </>}
    </>
  );
}

function Tile({ ic, label, value, hint, src, goal, cur, money, strong, warn, href }: { ic: React.ReactNode; label: string; value: React.ReactNode; hint?: React.ReactNode; src?: string; goal?: number; cur?: number; money?: boolean; strong?: boolean; warn?: boolean; href?: string }) {
  const body = (
    <>
      <div className="cdash-tile-head">{ic}<span>{label}</span></div>
      <div className="cdash-tile-value">{value}</div>
      {hint && <div className="cdash-tile-hint">{hint}</div>}
      {src && <small className="cdash-src">{src}</small>}
      {goal ? <Progress cur={cur ?? 0} goal={goal} money={money} /> : null}
    </>
  );
  const cls = `card cdash-tile${strong ? ' strong' : ''}${warn ? ' warn' : ''}`;
  return href ? <Link href={href} className={cls}>{body}</Link> : <div className={cls}>{body}</div>;
}
function Step({ ic, label, value, sub, src, goal, cur }: { ic: React.ReactNode; label: string; value: number | null; sub?: React.ReactNode; src?: string; goal?: number; cur?: number }) {
  return (
    <div className="cdash-step">
      <div className="cdash-step-head">{ic}<span>{label}</span></div>
      {value === null ? <span className="cdash-na">Indisponible</span> : <b>{value}</b>}
      {sub && <small>{sub}</small>}
      {src && <small className="cdash-src">{src}</small>}
      {goal ? <Progress cur={cur ?? value ?? 0} goal={goal} /> : null}
    </div>
  );
}
function Progress({ cur, goal, money }: { cur: number; goal: number; money?: boolean }) {
  const pct = Math.min(100, Math.round((cur / goal) * 100));
  return (
    <div className="cdash-progress" title={`Objectif : ${money ? new Intl.NumberFormat('fr-BE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(goal) : goal}`}>
      <div><span style={{ width: `${pct}%` }} /></div><small>{pct} % de l’objectif</small>
    </div>
  );
}

/** Barres : CA signé (hauteur) + activité (appels, e-mails, RDV) sous chaque période. */
function Chart({ series, unit }: { series: Dash['series']; unit: 'week' | 'month' }) {
  const maxRev = Math.max(1, ...series.map((s) => s.revenue));
  const maxAct = Math.max(1, ...series.map((s) => s.calls + s.emails + s.meetings));
  if (!series.length) return <p className="muted">Pas de données sur la période.</p>;
  return (
    <div className="cdash-chart" role="img" aria-label="Chiffre d’affaires signé et activité par période">
      <div className="cdash-legend"><span className="lg rev" /> CA signé <span className="lg act" /> Appels, e-mails, RDV</div>
      <div className="cdash-bars">
        {series.map((s) => {
          const act = s.calls + s.emails + s.meetings;
          return (
            <div key={s.key} className="cdash-bar" title={`${fmtKey(s.key, unit)} · CA signé ${Math.round(s.revenue).toLocaleString('fr-BE')} € · ${s.calls} appels, ${s.emails} e-mails, ${s.meetings} RDV, ${s.quotes} devis, ${s.won} gagnée(s)`}>
              <div className="cdash-bar-stack">
                <span className="rev" style={{ height: `${(s.revenue / maxRev) * 100}%` }} />
                <span className="act" style={{ height: `${(act / maxAct) * 40}%` }} />
              </div>
              <small>{fmtKey(s.key, unit)}</small>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function GoalsModal({ current, owners, onClose, onSaved }: { current: Dash['objectives']; owners: Owner[]; onClose: () => void; onSaved: () => void }) {
  const [team, setTeam] = useState<Goal>(current?.team ?? {});
  const [per, setPer] = useState<Record<string, Goal>>(current?.perOwner ?? {});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const num = (v: string) => (v === '' ? undefined : Math.max(0, Number(v)));
  async function save() {
    setBusy(true); setErr('');
    try { await api('/api/crm/objectives', { method: 'PUT', body: { team, perOwner: Object.fromEntries(Object.entries(per).map(([id, g]) => [id, { meetings: g.meetings, quotes: g.quotes, won: g.won, revenue: g.revenue }])) } }); onSaved(); onClose(); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Enregistrement impossible.'); setBusy(false); }
  }
  const fields: [keyof Goal, string][] = [['newProspects', 'Nouveaux prospects'], ['meetings', 'Rendez-vous'], ['quotes', 'Devis envoyés'], ['won', 'Clients acquis'], ['revenue', 'CA signé (€ HT)']];
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Objectifs commerciaux" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 720 }}>
        <div className="modal-head"><div className="modal-heading"><span className="modal-eyebrow">CRM & Marketing</span><h2>Objectifs mensuels</h2></div><button className="btn ghost" onClick={onClose} aria-label="Fermer">✕</button></div>
        <div className="modal-body" style={{ display: 'block' }}>
          <p className="muted">Par mois ; le tableau de bord les ramène à la période affichée (ex. ×3 pour un trimestre).</p>
          <h3 className="prospect-subtitle">Toute l’équipe</h3>
          <div className="cdash-goal-grid">{fields.map(([key, label]) => <label key={key} className="field"><span>{label}</span><input className="input" type="number" min={0} value={team[key] ?? ''} onChange={(e) => setTeam({ ...team, [key]: num(e.target.value) })} /></label>)}</div>
          {owners.filter((o) => o.role === 'sales').map((o) => (
            <div key={o.id}>
              <h3 className="prospect-subtitle">{o.name}</h3>
              <div className="cdash-goal-grid">{fields.filter(([k2]) => k2 !== 'newProspects').map(([key, label]) => <label key={key} className="field"><span>{label}</span><input className="input" type="number" min={0} value={per[o.id]?.[key] ?? ''} onChange={(e) => setPer({ ...per, [o.id]: { ...per[o.id], [key]: num(e.target.value) } })} /></label>)}</div>
            </div>
          ))}
          {err && <p className="state error" role="alert">{err}</p>}
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>Annuler</button><button className="btn primary" disabled={busy} onClick={save}>Enregistrer</button></div>
      </div>
    </div>
  );
}
