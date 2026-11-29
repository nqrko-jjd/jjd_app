'use client';
import { dateLocale } from '@/lib/ui-language';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ClipboardList } from 'lucide-react';
import { portalDownload, usePortalApi, usePortalGuard } from '@/lib/portal';
import { EmptyState, ErrorState, SkeletonRows } from '@/components/States';
import { PortalShell } from '../PortalShell';

interface Dash {
  greeting: { name: string; isSyndic: boolean; access: 'full' | 'limited' };
  singleProject: {
    id: string; ref: string; title: string; building: string | null; address: string | null;
    photoThumbUrl: string | null; status: string; statusLabel: string; progressPct: number;
    nextStep: string | null; manager: string | null;
  } | null;
  portfolio: { id: string; name: string; city: string | null; lotCount: number | null; photoThumbUrl: string | null; open: number }[];
  kpis: { buildings: number; interventionsActive: number; quotesToValidate: number | null; urgent: number };
  urgentItems: { id: string; ref: string; title: string; building: string | null; statusLabel: string; priority: string }[];
  recentInterventions: {
    coverUrl: string | null; id: string; ref: string; title: string; building: string | null; status: string; statusLabel: string;
    priority: string; priorityLabel: string; manager: string | null; updatedAt: string; invoiceStatus: string | null;
  }[];
  weekPlanning: { days: { label: string; date: string; items: { time: string; label: string; worksiteId: string | null }[] }[] };
  quotesToValidate: { id: string; number: string; title: string | null; totalHt: number; building: string | null; worksiteId: string | null; worksiteRef: string | null; issuedOn: string | null }[];
  recentDocuments: { id: string; kind: string; kindLabel: string; number: string; title: string | null; building: string | null; issuedOn: string | null; hasPdf: boolean; status: string }[];
}

/** Étiquette payé/impayé (mêmes valeurs que Document.status pour kind "invoice"). */
function invoiceTag(status: string | null) {
  if (!status) return null;
  return (
    <span className={`p-tag ${status === 'paid' ? 'ok' : status === 'overdue' ? 'crit' : 'gold'}`}>
      {status === 'paid' ? 'Payée' : status === 'overdue' ? 'En retard' : 'À payer'}
    </span>
  );
}

const STATUS_DOT: Record<string, string> = {
  scheduled: 'gold', in_progress: 'ok', on_hold: 'blue', done: 'ok', to_invoice: 'ok',
  invoiced: 'grey', closed: 'grey', lead: 'grey', quote_sent: 'grey', to_plan: 'grey', cancelled: 'crit',
};
function fdate(s: string | null) {
  if (!s) return '—';
  return new Date(s).toLocaleDateString(dateLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
}
function eur(n: number) {
  return `${n.toLocaleString('fr-BE', { maximumFractionDigits: 0 })} €`;
}

export default function PortalDashboard() {
  const { me, loading } = usePortalGuard();
  const router = useRouter();
  const { data: d, error, reload } = usePortalApi<Dash>(me ? '/dashboard' : null);

  if (loading || !me) return null;

  async function openPdf(id: string) {
    try { await portalDownload(`/documents/${id}/pdf`); } catch { /* */ }
  }

  const name = d?.greeting.name ?? me.label;
  // pour un particulier on garde juste le prénom ; pour un syndic / une ACP on garde le nom complet
  const greetName = me.isSyndic || me.access === 'limited' ? name : name.split(/[\s,]+/)[0];
  const alert = d?.urgentItems[0];
  const portfolio = me.scope === 'syndic' || me.scope === 'promoter';
  const resident = me.access === 'limited';
  const portfolioLabel = me.scope === 'promoter' ? 'Vos projets' : 'Vos immeubles';

  return (
    <PortalShell>
      {error ? <ErrorState message={error} onRetry={reload} /> : !d ? <SkeletonRows rows={5} height={90} /> : (
        <>
          {/* Hero */}
          <div className="p-hero">
            <div className="eyebrow">{resident ? 'Espace résident' : me.scope === 'syndic' ? 'Espace syndic' : me.scope === 'promoter' ? 'Espace promoteur' : 'Votre projet'}</div>
            <h1>Bonjour, {greetName}</h1>
            <div className="sub">{resident ? 'Votre intervention, vos rendez-vous et vos échanges avec JJD.' : portfolio ? 'Vos dossiers et les prochaines actions, en un regard.' : 'L’avancement de vos travaux et votre prochaine étape.'}</div>
            <Link href="/portail/demande" className="p-btn-primary p-btn-gold cta">+ Nouvelle demande</Link>
            <div className="p-hero-stats">
              {portfolio && <Link href="/portail/immeubles" className="p-hero-stat link">
                <div className="v">{String(d.kpis.buildings).padStart(2, '0')}</div>
                <div className="l">{me.scope === 'promoter' ? 'Projets' : 'Immeubles'} <span className="chev">→</span></div>
              </Link>}
              <Link href="/portail/interventions" className="p-hero-stat link">
                <div className="v">{String(d.kpis.interventionsActive).padStart(2, '0')}</div>
                <div className="l">Interventions en cours <span className="chev">→</span></div>
              </Link>
              {!resident && d.kpis.quotesToValidate != null && (
                <Link href="/portail/devis" className="p-hero-stat link">
                  <div className="v">{String(d.kpis.quotesToValidate).padStart(2, '0')}</div>
                  <div className="l">Devis à valider <span className="chev">→</span></div>
                </Link>
              )}
            </div>
          </div>

          {/* Devis à valider */}
          {!resident && d.quotesToValidate.length > 0 && (
            <div className="p-panel" style={{ marginTop: '1.4rem' }}>
              <div className="p-panel-h"><h2>Devis à valider</h2><span className="p-tag gold">{d.kpis.quotesToValidate ?? d.quotesToValidate.length} en attente</span></div>
              {d.quotesToValidate.map((q) => (
                <div key={q.id} className="p-doc-row">
                  <span className="p-quote"><span className="ico">▤</span></span>
                  <div>
                    <div style={{ fontWeight: 700 }}>{q.title ?? 'Devis'} · <span className="amt">{eur(q.totalHt)} HTVA</span></div>
                    <div className="p-note">{q.building ?? q.worksiteRef ?? ''} · reçu le {fdate(q.issuedOn)}</div>
                  </div>
                  <Link href={q.worksiteId ? `/portail/chantier/${q.worksiteId}` : '/portail/devis'} className="p-btn-primary p-btn-gold" style={{ marginLeft: 'auto' }}>Consulter le devis</Link>
                </div>
              ))}
              <Link href="/portail/devis" className="p-more">Voir tous les devis ›</Link>
            </div>
          )}

          {/* Portefeuille (syndic) — photos des immeubles en avant sur l'accueil, comme la maquette */}
          {portfolio && d.portfolio.length > 0 && (
            <>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', margin: '1.6rem 0 0.9rem' }}>
                <h2 style={{ margin: 0 }}>{portfolioLabel}</h2>
                <Link href="/portail/immeubles" className="p-more" style={{ margin: 0 }}>Tout voir ›</Link>
              </div>
              <div className="p-bgrid">
                {d.portfolio.map((b) => (
                  <Link key={b.id} href={`/portail/immeuble/${b.id}`} className="p-bcard">
                    {b.photoThumbUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <div className="photo"><img src={b.photoThumbUrl} alt="" /></div>
                    ) : (
                      <div className="photo" style={{ display: 'grid', placeItems: 'center', fontSize: '1.6rem', color: 'var(--p-green-600)' }}>⌂</div>
                    )}
                    <div className="body">
                      {b.city && <div className="eyebrow">{b.city}</div>}
                      <div className="name">{b.name}</div>
                      {b.lotCount != null && <div className="meta">{me.scope === 'promoter' ? 'Projet' : 'Copropriété'} · {b.lotCount} lots</div>}
                      <div className="foot">
                        <span className="meta">{b.open > 0 ? `${b.open} intervention${b.open > 1 ? 's' : ''} ouverte${b.open > 1 ? 's' : ''}` : 'Dossiers à jour'}</span>
                      </div>
                    </div>
                  </Link>
                ))}
              </div>
            </>
          )}

          {/* Projet unique (client particulier) — avancement des travaux, comme la maquette */}
          {d.singleProject && (
            <Link href={`/portail/chantier/${d.singleProject.id}`} className="p-card" style={{ display: 'block', overflow: 'hidden' }}>
              {d.singleProject.photoThumbUrl && (
                <div style={{ height: 200 }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={d.singleProject.photoThumbUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                </div>
              )}
              <div className="p-card-pad">
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    {d.singleProject.building && <div className="eyebrow">{d.singleProject.building}</div>}
                    <h2>{d.singleProject.title}</h2>
                    {d.singleProject.address && <p className="p-note" style={{ marginTop: '0.2rem' }}>{d.singleProject.address}</p>}
                  </div>
                  <span className="p-tag">{d.singleProject.statusLabel}</span>
                </div>
                <div style={{ marginTop: '1rem' }}>
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                    <span style={{ fontWeight: 700, fontSize: '0.88rem' }}>Avancement des travaux</span>
                    <span style={{ fontWeight: 700 }}>{d.singleProject.progressPct}%</span>
                  </div>
                  <div className="p-progress-track"><div className="p-progress-fill" style={{ width: `${d.singleProject.progressPct}%` }} /></div>
                  {d.singleProject.nextStep && <p className="p-note" style={{ marginTop: '0.5rem' }}>Prochaine étape : {d.singleProject.nextStep}</p>}
                </div>
              </div>
            </Link>
          )}

          {/* Interlocuteur JJD (client particulier) — contact humain direct, comme la maquette */}
          {d.singleProject?.manager && (
            <div className="p-card p-card-pad" style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
              <span className="p-avatar">{d.singleProject.manager.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('')}</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 700 }}>{d.singleProject.manager}</div>
                <div className="p-note">Votre interlocuteur · Chef de chantier</div>
              </div>
              <Link href={`/portail/chantier/${d.singleProject.id}?discussion=1`} className="p-btn-primary" style={{ padding: '0.5rem 1rem', fontSize: '0.85rem' }}>
                Écrire
              </Link>
            </div>
          )}

          {/* Alert */}
          {alert && (
            <Link href={`/portail/chantier/${alert.id}`} className="p-alert">
              <span className="ico">◈</span>
              <div className="tx">
                <strong>{alert.title}{alert.building ? ` · ${alert.building}` : ''}</strong>
                <span>{alert.ref} — {alert.statusLabel}</span>
              </div>
              <span className="p-tag gold">{alert.priority === 'urgent' ? 'Urgent' : 'Prioritaire'}</span>
              <span className="chev">›</span>
            </Link>
          )}

          <div className={`p-cols${!portfolio ? ' p-cols-single' : ''}`}>
            {/* Interventions récentes */}
            <div className="p-panel">
              <div className="p-panel-h">
                <h2>Interventions récentes</h2>
              </div>
              {d.recentInterventions.length === 0 ? <EmptyState icon={ClipboardList} title="Aucune intervention pour l’instant" text="Signalez un besoin : JJD Consult revient vers vous et l’intervention apparaît ici dès qu’elle est créée." action={<Link href="/portail/demande" className="btn primary">Nouvelle demande</Link>} /> : (
                <div className="p-ilist">
                  {d.recentInterventions.map((w) => (
                    <div key={w.id} className="p-irow" onClick={() => router.push(`/portail/chantier/${w.id}`)}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {w.coverUrl ? <img className="thumb" src={w.coverUrl} alt="" loading="lazy" /> : <span className="ico">⌂</span>}
                      <div className="body">
                        <div className="t">{w.building ?? w.title}</div>
                        <div className="s">{w.ref}</div>
                      </div>
                      <div className="right">
                        <span className={`p-dot ${STATUS_DOT[w.status] ?? 'grey'}`}>{w.statusLabel}</span>
                        {invoiceTag(w.invoiceStatus)}
                        <div className="d">{fdate(w.updatedAt)}</div>
                      </div>
                      <span className="chev">→</span>
                    </div>
                  ))}
                </div>
              )}
              <Link href="/portail/interventions" className="p-more">Voir toutes les interventions ›</Link>
            </div>

            {/* Planning de la semaine */}
            {portfolio && <div className="p-panel">
              <div className="p-panel-h"><h2>Planning de la semaine</h2></div>
              <div className="p-week">
                {d.weekPlanning.days.map((day) => (
                  <div className="p-day" key={day.label + day.date}>
                    <div className="d">{day.label}<b>{day.date}</b></div>
                    <div className="ev">
                      {day.items.length === 0 ? <span className="empty">—</span> : day.items.map((it, i) => (
                        <div className="row" key={i}>
                          <span className="t">{it.time || '·'}</span>
                          <span>{it.label}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <Link href="/portail/planning" className="p-more">Voir tout le planning ›</Link>
            </div>}
          </div>

          {/* Documents récents */}
          {!resident && d.recentDocuments.length > 0 && (
            <div>
              <h2 style={{ marginBottom: '0.9rem' }}>Documents et activité récente</h2>
              <div className="p-docs">
                {d.recentDocuments.slice(0, 3).map((doc) => (
                  <div key={doc.id} className="p-doc">
                    <span className="ico">▤</span>
                    <div className="meta">
                      <b>{doc.kindLabel} {doc.number}</b>
                      <span>{doc.building ?? ''} · {fdate(doc.issuedOn)}</span>
                    </div>
                    {doc.kind === 'invoice' && invoiceTag(doc.status)}
                    {doc.hasPdf && <button onClick={() => openPdf(doc.id)} aria-label="Télécharger">⤓</button>}
                  </div>
                ))}
              </div>
              <Link href="/portail/documents" className="p-more">Voir tous les documents ›</Link>
            </div>
          )}
        </>
      )}
    </PortalShell>
  );
}
