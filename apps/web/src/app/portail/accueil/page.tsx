'use client';
import { dateLocale } from '@/lib/ui-language';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CalendarClock, ClipboardList, MessageCircle, Plus } from 'lucide-react';
import { portalDownload, usePortalApi, usePortalGuard } from '@/lib/portal';
import { BuildingArt, invoicePayable, invoiceStatus, PayModal, Phases, Ring, STAGES, TodoList, Tracker, visitLabel, type Phase, type Todo } from '../parts';
import { EmptyState, ErrorState, SkeletonRows } from '@/components/States';
import { PortalShell } from '../PortalShell';
import { SavBanner } from '../sav-parts';

interface Dash {
  greeting: { name: string; isSyndic: boolean; access: 'full' | 'limited' };
  singleProject: {
    id: string; ref: string; title: string; building: string | null; address: string | null;
    photoThumbUrl: string | null; status: string; statusLabel: string; progressPct: number;
    nextStep: string | null; manager: string | null;
    stage: number; phases: Phase[]; nextVisit: { startAt: string; endAt: string; allDay: boolean } | null;
  } | null;
  todo: Todo[];
  portfolio: { id: string; name: string; city: string | null; lotCount: number | null; photoThumbUrl: string | null; open: number }[];
  kpis: { buildings: number; interventionsActive: number; quotesToValidate: number | null; urgent: number };
  urgentItems: { id: string; ref: string; title: string; building: string | null; statusLabel: string; priority: string }[];
  recentInterventions: {
    coverUrl: string | null; id: string; ref: string; title: string; building: string | null; status: string; statusLabel: string;
    priority: string; priorityLabel: string; manager: string | null; updatedAt: string; invoiceStatus: string | null;
    stage: number; nextVisit: { startAt: string; allDay: boolean } | null;
  }[];
  weekPlanning: { days: { label: string; date: string; items: { time: string; label: string; worksiteId: string | null }[] }[] };
  quotesToValidate: { id: string; number: string; title: string | null; totalHt: number; building: string | null; worksiteId: string | null; worksiteRef: string | null; issuedOn: string | null }[];
  recentDocuments: { id: string; kind: string; kindLabel: string; number: string; title: string | null; building: string | null; issuedOn: string | null; hasPdf: boolean; status: string }[];
}

/** Étiquette payé/impayé (mêmes valeurs que Document.status pour kind "invoice"). */
function invoiceTag(status: string | null) {
  if (!status) return null;
  return (
    <span className={`p-tag ${invoiceStatus(status).cls}`}>{invoiceStatus(status).label}</span>
  );
}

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
  const residentReqs = usePortalApi<{ items: { id: string; title: string; reference: string; building: string | null; unit: string | null; createdAt: string; statusLabel: string; stage: number; worksiteId: string | null }[] }>(me?.access === 'limited' ? '/requests' : null).data;
  const [pay, setPay] = useState<string | null>(null);

  if (loading || !me) return null;

  async function openPdf(id: string) {
    try { await portalDownload(`/documents/${id}/pdf`); } catch { /* */ }
  }

  const name = d?.greeting.name ?? me.label;
  // pour un particulier on garde juste le prénom ; pour un syndic / une ACP on garde le nom complet
  // syndic / promoteur : le nom complet ; une famille ou un couple aussi (« Famille Dupont », « Marie et Luc ») ; sinon le prénom
  const greetName = me.isSyndic || me.scope === 'promoter' || /^(famille|familie|family)\b|\s(et|en|and|&)\s/i.test(name) ? name : name.split(/[\s,]+/)[0];
  const alert = d?.urgentItems[0];
  const portfolio = me.scope === 'syndic' || me.scope === 'promoter';
  const resident = me.access === 'limited';
  const portfolioLabel = me.scope === 'promoter' ? 'Vos projets' : 'Vos immeubles';

  return (
    <PortalShell>
      {error ? <ErrorState message={error} onRetry={reload} /> : !d ? <SkeletonRows rows={5} height={90} /> : (
        <>
          {/* « Mon chantier » : le particulier voit d'abord où en sont SES travaux */}
          {d.singleProject && (() => {
            const sp = d.singleProject;
            const cur = sp.phases.find((p) => p.state === 'current');
            const visit = visitLabel(sp.nextVisit);
            return (
              <div className="p-hero p-proj p-rise">
                <Ring pct={sp.progressPct} />
                <div className="head">
                  <div className="eyebrow">{`Bonjour ${greetName} · votre chantier ${sp.ref}`}</div>
                  <h1>{sp.title}</h1>
                  {sp.address && <div className="addr">{sp.address}</div>}
                </div>
                <Tracker stage={sp.stage} />
                <div className="facts">
                  {visit && <span className="p-chip"><CalendarClock size={15} /> Prochain passage : <b>{visit}</b></span>}
                  {cur && <span className="p-chip">En ce moment : <b>{cur.name}</b></span>}
                  <Link href={`/portail/messages?chantier=${sp.id}`} className="p-chip go"><MessageCircle size={15} /> {`Écrire à ${sp.manager ?? 'JJD'}`}</Link>
                  <Link href={`/portail/chantier/${sp.id}`} className="p-chip">Tout le chantier →</Link>
                </div>
              </div>
            );
          })()}

          {/* Hero */}
          {!d.singleProject && <div className="p-hero">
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
          </div>}

          <SavBanner />

          {/* À faire de votre côté : une ligne, une action (devis à lire et valider, facture à payer, signalement à traiter) */}
          {!resident && (
            <div className="p-panel p-rise" style={{ ['--i' as string]: 1 }}>
              <div className="p-panel-h"><h2>À faire de votre côté</h2>{d.todo.length > 0 && <span className="p-tag gold">{d.todo.length}</span>}</div>
              <TodoList items={d.todo} onPay={setPay} />
            </div>
          )}

          {/* Les étapes + documents (particulier) */}
          {d.singleProject && d.singleProject.phases.length > 0 && (
            <div className="p-two">
              <div className="p-panel p-rise" style={{ ['--i' as string]: 2 }}>
                <div className="p-panel-h"><h2>Les étapes du chantier</h2><span className="p-note">{`${d.singleProject.phases.filter((p) => p.state === 'done').length} / ${d.singleProject.phases.length} terminées`}</span></div>
                <Phases phases={d.singleProject.phases} />
              </div>
              <div className="p-panel p-rise" style={{ ['--i' as string]: 3 }}>
                <div className="p-panel-h"><h2>Documents et paiements</h2></div>
                {d.recentDocuments.map((doc) => (
                  <div key={doc.id} className="p-doc-row">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700 }}>{doc.kindLabel} {doc.number}</div>
                      <div className="p-note">{fdate(doc.issuedOn)}</div>
                    </div>
                    <span style={{ marginLeft: 'auto', display: 'flex', gap: '.4rem', alignItems: 'center' }}>
                      {doc.kind === 'quote' ? <span className={`p-tag ${doc.status === 'accepted' ? 'ok' : doc.status === 'sent' ? 'gold' : 'grey'}`}>{doc.status === 'accepted' ? 'Accepté' : doc.status === 'sent' ? 'À valider' : 'Clôturé'}</span> : invoiceTag(doc.status)}
                      {doc.kind === 'quote' ? <Link href={`/portail/devis/${doc.id}`} className="p-btn-line" style={{ padding: '0.3rem 0.6rem', fontSize: '0.78rem' }}>Lire</Link>
                        : invoicePayable(doc.status) && (doc.kind === 'invoice' || doc.kind === 'deposit_invoice') ? <button type="button" className="p-btn-primary" style={{ padding: '0.3rem 0.7rem', fontSize: '0.78rem' }} onClick={() => setPay(doc.id)}>Payer</button>
                        : <button type="button" className="p-btn-line" style={{ padding: '0.3rem 0.6rem', fontSize: '0.78rem' }} onClick={() => openPdf(doc.id)}>PDF</button>}
                    </span>
                  </div>
                ))}
                <Link href="/portail/documents" className="p-more">Tous les documents ›</Link>
              </div>
            </div>
          )}

          {/* Résident : ses signalements et leur avancement */}
          {resident && !me.guestOnly && ( /* un invité (ex. locataire ajouté par le syndic) suit son dossier, sans signalements */
            <div className="p-panel p-rise">
              <div className="p-panel-h"><h2>Mes signalements</h2><Link href="/portail/demande" className="p-btn-primary p-btn-gold" style={{ padding: '0.45rem 0.9rem', fontSize: '0.82rem' }}><Plus size={15} /> Signaler un problème</Link></div>
              {!residentReqs ? <SkeletonRows rows={2} height={70} /> : residentReqs.items.length === 0 ? <p className="p-note">Aucun signalement pour l’instant. Un problème chez vous ou dans l’immeuble ? Signalez-le en quelques questions, avec une photo.</p> : (
                <div style={{ display: 'grid', gap: '.9rem' }}>
                  {residentReqs.items.map((r, i) => (
                    <div key={r.id} className="p-card p-card-pad p-rise" style={{ ['--i' as string]: i }}>
                      <div className="row" style={{ justifyContent: 'space-between', gap: '.6rem', alignItems: 'flex-start' }}>
                        <div><b>{r.title}</b><div className="p-note">{[r.unit, `signalé le ${fdate(r.createdAt)}`, r.reference].filter(Boolean).join(' · ')}</div></div>
                        <span className={`p-tag ${r.stage >= 4 ? 'ok' : r.stage >= 2 ? 'gold' : 'grey'}`}>{r.stage >= 0 ? STAGES[r.stage] : r.statusLabel}</span>
                      </div>
                      <div style={{ marginTop: '.8rem' }}><Tracker stage={r.stage} /></div>
                      {r.worksiteId && <Link href={`/portail/chantier/${r.worksiteId}`} className="p-more" style={{ textAlign: 'left' }}>Suivre l’intervention ›</Link>}
                    </div>
                  ))}
                </div>
              )}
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
                      <div className="photo"><BuildingArt seed={b.name} /></div>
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
                        <div className="t">{w.title}</div>
                        <div className="s">{[w.building, w.ref].filter(Boolean).join(' · ')}</div>
                      </div>
                      <div className="right">
                        <div className="track-cell"><Tracker stage={w.stage} compact /><small>{w.statusLabel}</small></div>
                        {!resident && invoiceTag(w.invoiceStatus)}
                        <div className="d">{w.nextVisit ? `passage ${visitLabel(w.nextVisit)}` : fdate(w.updatedAt)}</div>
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
          {!resident && !d.singleProject && d.recentDocuments.length > 0 && (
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
      {pay && <PayModal id={pay} onClose={() => { setPay(null); reload(); }} />}
    </PortalShell>
  );
}
