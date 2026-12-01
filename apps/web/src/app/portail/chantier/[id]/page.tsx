'use client';
import { dateLocale } from '@/lib/ui-language';
import { Suspense, use, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { portalApi, portalDownload, usePortalGuard } from '@/lib/portal';
import { PortalShell } from '../../PortalShell';
import { ErrorState, SkeletonRows } from '@/components/States';
import { Gallery, PayModal, Phases, Tracker, visitLabel, type GalleryItem, type Phase } from '../../parts';

interface Data {
  worksite: {
    id: string; ref: string; title: string; status: string; statusLabel: string;
    address: string; building: { id: string; name: string } | null;
    startedOn: string | null; endedOn: string | null; description: string | null;
    nextStep: string | null; stage: number; coverUrl: string | null;
  };
  phases: Phase[];
  nextVisit: { startAt: string; endAt: string; allDay: boolean } | null;
  manager: { name: string | null; phone: string | null } | null;
  quotes: { id: string; number: string; title: string | null; status: string; hasPdf: boolean; totalHt: number; totalTtc: number; issuedOn: string | null }[];
  invoices: { id: string; number: string; status: string; hasPdf: boolean; totalTtc: number; paidAmount: number; issuedOn: string | null; dueOn: string | null }[];
  photos: { id: string; url: string; thumbUrl: string | null; caption: string | null; createdAt: string; video?: boolean }[];
  messages: { id: string; body: string | null; kind: string; fileUrl?: string | null; thumbUrl?: string | null; authorName: string | null; createdAt: string; fromClient: boolean }[];
  reports: {
    id: string; date: string; authorName: string; workDone: string | null; notes: string | null;
    clientName: string | null; signedAt: string | null;
    photos: { id: string; url: string; thumbUrl: string | null; caption: string | null }[];
  }[];
  threadClosed: boolean;
  threadId: string | null;
  access: 'full' | 'limited';
}

function eur(n: number) { return `${n.toLocaleString('fr-BE', { maximumFractionDigits: 2 })} €`; }
function d(s: string | null) { return s ? new Date(s).toLocaleDateString(dateLocale()) : '—'; }

export default function PortalWorksite(props: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={null}>
      <PortalWorksiteInner {...props} />
    </Suspense>
  );
}

function PortalWorksiteInner({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { me, loading } = usePortalGuard();
  const sp = useSearchParams();
  const [data, setData] = useState<Data | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [msgOpen, setMsgOpen] = useState(sp.get('discussion') === '1');
  const full = data?.access !== 'limited';
  const [msg, setMsg] = useState('');
  const [pay, setPay] = useState<string | null>(null);
  const [gal, setGal] = useState<{ items: GalleryItem[]; index: number } | null>(null);

  const load = () => portalApi<Data>(`/worksites/${id}`).then((d) => { setData(d); setLoadError(null); }).catch((e) => setLoadError(e instanceof Error ? e.message : 'Erreur'));
  useEffect(() => { if (me) load(); }, [me, id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (msgOpen && data?.threadId) portalApi(`/messages/${data.threadId}/read`, { method: 'POST' }).catch(() => {});
  }, [msgOpen, data?.threadId]);

  if (loading || !me) return null;
  if (!data) {
    return (
      <PortalShell>
        <Link href="/portail/interventions" className="p-back">← Interventions</Link>
        {loadError ? <ErrorState message={loadError} onRetry={load} /> : <SkeletonRows rows={5} height={90} />}
      </PortalShell>
    );
  }
  const w = data.worksite;
  // toutes les photos du chantier (rapports puis galerie), dans l'ordre de la page — sans les vidéos
  const galleryItems: GalleryItem[] = [
    ...data.reports.flatMap((r) => r.photos.map((p) => ({ ...p, date: r.date }))),
    ...data.photos.filter((p) => !p.video).map((p) => ({ ...p, date: p.createdAt })),
  ];
  const openGallery = (id: string) => setGal({ items: galleryItems, index: Math.max(0, galleryItems.findIndex((p) => p.id === id)) });

  async function send() {
    if (!msg.trim()) return;
    await portalApi(`/worksites/${id}/messages`, { method: 'POST', body: { body: msg.trim() } });
    setMsg('');
    load();
  }
  async function openPdf(docId: string) {
    try { await portalDownload(`/documents/${docId}/pdf`); }
    catch { alert('PDF indisponible.'); }
  }

  return (
    <PortalShell>
      <div>
        <Link href={w.building ? `/portail/immeuble/${w.building.id}` : '/portail/interventions'} className="p-back">
          ← {w.building ? w.building.name : 'Retour'}
        </Link>

        <div className="eyebrow" style={{ color: 'var(--p-ink-3)' }}>INTERVENTION {w.ref}{w.address ? ` · ${w.address}` : ''}</div>
        <h1 style={{ margin: '0.3rem 0 1.2rem' }}>{w.title}</h1>

        {w.coverUrl && (
          <div className="p-cover">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={w.coverUrl} alt={w.title} />
          </div>
        )}

        <div className="p-cols">
          <div style={{ display: 'grid', gap: '1.3rem' }}>
            <div className="p-card p-card-pad">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: '1rem' }}>
                <span className="p-pill">{w.statusLabel}</span>
                <span className="p-note">Début : {d(w.startedOn)} · Fin prévue : {d(w.endedOn)}</span>
              </div>

              {w.description && (
                <>
                  <h3 style={{ marginBottom: '0.5rem' }}>Votre demande</h3>
                  <p style={{ whiteSpace: 'pre-wrap', marginBottom: '1.2rem' }}>{w.description}</p>
                </>
              )}

              <h3 style={{ marginBottom: '0.8rem' }}>Où en est votre intervention</h3>
              <Tracker stage={w.stage} />
              {data.nextVisit && <p style={{ marginTop: '0.9rem' }}><span className="p-chip light">Prochain passage de l’équipe : <b>{visitLabel(data.nextVisit)}</b></span></p>}
              {data.phases.length > 0 && <div style={{ marginTop: '1.3rem' }}><h3 style={{ marginBottom: '0.8rem' }}>Les étapes</h3><Phases phases={data.phases} /></div>}
              {w.nextStep && <p className="p-note" style={{ marginTop: '0.8rem' }}>Prochaine étape : {w.nextStep}</p>}
            </div>

            {(data.reports.length > 0 || data.photos.length > 0) && (
              <div className="p-card p-card-pad">
                <h3 style={{ marginBottom: '0.8rem' }}>Photos &amp; rapport</h3>
                {data.reports.map((r) => (
                  <div key={r.id} style={{ marginBottom: '1.1rem' }}>
                    <p className="p-note" style={{ marginBottom: '0.3rem' }}>
                      {d(r.date)} — {r.authorName}{r.clientName ? ` · signé par ${r.clientName}` : ''}
                    </p>
                    {r.workDone && <p style={{ fontSize: '0.92rem', whiteSpace: 'pre-wrap' }}>{r.workDone}</p>}
                    {r.notes && <p className="p-note" style={{ marginTop: '0.3rem', whiteSpace: 'pre-wrap' }}>Remarques : {r.notes}</p>}
                    {r.photos.length > 0 && (
                      <div className="p-photos" style={{ marginTop: '0.6rem' }}>
                        {r.photos.map((p) => (
                          <button type="button" className="p-ph" key={p.id} onClick={() => openGallery(p.id)} aria-label="Agrandir la photo">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={p.thumbUrl ?? p.url} alt={p.caption ?? ''} />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                {data.photos.length > 0 && (
                  <div className="p-photos">
                    {data.photos.map((p) => (
                      p.video ? (
                        <video key={p.id} src={p.url} controls preload="metadata" style={{ width: '100%', borderRadius: 8 }} />
                      ) : (
                        <figure key={p.id}>
                          <button type="button" className="p-ph" onClick={() => openGallery(p.id)} aria-label="Agrandir la photo">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={p.thumbUrl ?? p.url} alt={p.caption ?? ''} loading="lazy" />
                          </button>
                          <figcaption>{p.caption ? <strong>{p.caption}</strong> : null}<span>{d(p.createdAt)}</span></figcaption>
                        </figure>
                      )
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div style={{ display: 'grid', gap: '1.3rem', alignContent: 'start' }}>
            {data.manager?.name && (
              <div className="p-panel">
                <div className="p-panel-h"><h2>Votre interlocuteur</h2></div>
                <div className="row" style={{ gap: '0.7rem', alignItems: 'center' }}>
                  <span className="p-avatar">{data.manager.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('')}</span>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700 }}>{data.manager.name}</div>
                    <div className="p-note">Chef de chantier</div>
                  </div>
                  <button className="p-btn-primary" style={{ padding: '0.5rem 1rem', fontSize: '0.85rem' }} onClick={() => setMsgOpen(true)}>
                    Écrire
                  </button>
                </div>
              </div>
            )}

            {full && (
              <div className="p-panel">
                <div className="p-panel-h"><h2>Documents</h2></div>
                {data.quotes.length === 0 && data.invoices.length === 0 && <p className="p-note">Aucun devis ni facture pour cette intervention pour l’instant — ils apparaissent ici dès leur émission.</p>}
                {data.quotes.map((q) => (
                  <div key={q.id} className="p-doc-row">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.88rem' }}>Devis {q.number}{q.title ? ` · ${q.title}` : ''}</div>
                      <div className="p-note">{eur(q.totalTtc)} TVAC · {d(q.issuedOn)}</div>
                    </div>
                    {q.status === 'accepted' ? <span className="p-tag ok">Accepté</span> : q.status === 'declined' ? <span className="p-tag crit">Décliné</span> : q.status === 'sent' ? <span className="p-tag gold">À valider</span> : null}
                    <Link href={`/portail/devis/${q.id}`} className={q.status === 'sent' ? 'p-btn-primary p-btn-gold' : 'p-btn-line'} style={{ padding: '0.3rem 0.7rem', fontSize: '0.78rem' }}>{q.status === 'sent' ? 'Lire et valider' : 'Lire'}</Link>
                  </div>
                ))}
                {data.invoices.map((f) => (
                  <div key={f.id} className="p-doc-row" style={{ cursor: f.hasPdf ? 'pointer' : 'default' }} onClick={() => f.hasPdf && openPdf(f.id)}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.88rem' }}>Facture {f.number}</div>
                      <div className="p-note">{eur(f.totalTtc)} · {d(f.issuedOn)}</div>
                    </div>
                    <span className={`p-tag ${f.status === 'paid' ? 'ok' : f.status === 'overdue' ? 'crit' : 'gold'}`}>
                      {f.status === 'paid' ? 'Payée' : f.status === 'overdue' ? 'En retard' : 'À payer'}
                    </span>
                    {f.status !== 'paid' && <button type="button" className="p-btn-primary" style={{ padding: '0.3rem 0.7rem', fontSize: '0.78rem' }} onClick={(e) => { e.stopPropagation(); setPay(f.id); }}>Payer</button>}
                  </div>
                ))}
              </div>
            )}

            <div className="p-panel">
              <div className="p-panel-h"><h2>Échanger avec JJD</h2></div>
              <p className="p-note" style={{ marginBottom: '0.9rem' }}>Votre fil dédié à cette intervention.</p>
              <button className="p-btn-primary" onClick={() => setMsgOpen((v) => !v)}>
                {msgOpen ? 'Fermer la discussion' : `Ouvrir la discussion${data.messages.length ? ` (${data.messages.length})` : ''}`}
              </button>
            </div>

            {msgOpen && (
              <div className="p-panel">
                <div className="p-thread">
                  {data.messages.length === 0 && <p className="p-note">Aucun message pour l’instant. Écrivez à l’équipe ci-dessous : nous répondons ici.</p>}
                  {data.messages.map((m) => (
                    <div key={m.id} className={`p-msg ${m.fromClient ? 'mine' : ''} ${m.kind === 'status' ? 'status' : ''}`}>
                      {m.kind !== 'status' && <div className="who">{m.authorName} · {new Date(m.createdAt).toLocaleString('fr-BE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</div>}
                      {m.kind === 'file' && m.fileUrl
                        ? <div className="bubble"><a href={m.fileUrl} target="_blank" rel="noreferrer">📎 {m.body || 'Fichier'}</a></div>
                        : <div className="bubble">{m.body}</div>}
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem' }}>
                  <input className="p-input" placeholder="Votre message…" value={msg} onChange={(e) => setMsg(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} />
                  <button className="p-btn-primary" onClick={send} disabled={!msg.trim()}>Envoyer</button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {pay && <PayModal id={pay} onClose={() => { setPay(null); load(); }} />}
      {gal && <Gallery items={gal.items} index={gal.index} onClose={() => setGal(null)} />}
    </PortalShell>
  );
}
