'use client';
import { dateLocale } from '@/lib/ui-language';
import { Suspense, use, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { portalApi, portalDownload, usePortalGuard } from '@/lib/portal';
import { PortalShell } from '../../PortalShell';
import { ErrorState, SkeletonRows } from '@/components/States';
import { CheckCircle2, Circle, Download, MessageSquare, UserPlus, X } from 'lucide-react';
import { SavCard } from '../../sav-parts';
import { Gallery, invoicePayable, invoiceStatus, PayModal, Phases, Tracker, visitLabel, type GalleryItem, type Phase } from '../../parts';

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
  photos: { id: string; url: string; thumbUrl: string | null; caption: string | null; createdAt: string; video?: boolean; unitLabel?: string | null }[];
  messages: { id: string; body: string | null; kind: string; fileUrl?: string | null; thumbUrl?: string | null; authorName: string | null; createdAt: string; fromClient: boolean }[];
  reports: {
    id: string; date: string; authorName: string; workDone: string | null; notes: string | null;
    clientName: string | null; signedAt: string | null; unitLabel?: string | null;
    kind?: string; receptionResult?: string | null; reserves?: { id: string; description: string; liftedAt: string | null }[];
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
  const router = useRouter();
  const full = data?.access !== 'limited';
  const [pay, setPay] = useState<string | null>(null);
  const [gal, setGal] = useState<{ items: GalleryItem[]; index: number } | null>(null);
  // téléchargement des photos, comme sur WhatsApp : une, une sélection, ou tout d'un coup
  const [selecting, setSelecting] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [dl, setDl] = useState<{ busy: boolean; msg: string }>({ busy: false, msg: '' });
  const [limit, setLimit] = useState(60);
  // chantier à plusieurs logements : photos et rapports rangés par « dossier » d'étage
  const [folder, setFolder] = useState<string>('all');
  async function download(ids?: string[]) {
    setDl({ busy: true, msg: '' });
    try {
      const r = await portalApi<{ url: string; count: number }>(`/worksites/${id}/media/download`, { method: 'POST', body: ids ? { ids } : {} });
      // le navigateur télécharge directement (avec sa propre barre de progression), même pour un gros zip
      const a = document.createElement('a');
      a.href = r.url; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
      setDl({ busy: false, msg: r.count > 1 ? `Préparation de ${r.count} fichiers… le téléchargement démarre.` : '' });
      if (ids && ids.length > 1) { setSel(new Set()); setSelecting(false); }
    } catch (e) {
      setDl({ busy: false, msg: e instanceof Error ? e.message : 'Téléchargement impossible' });
    }
  }
  const toggleSel = (mid: string) => setSel((s) => { const n = new Set(s); if (n.has(mid)) n.delete(mid); else n.add(mid); return n; });

  const load = () => portalApi<Data>(`/worksites/${id}`).then((d) => { setData(d); setLoadError(null); }).catch((e) => setLoadError(e instanceof Error ? e.message : 'Erreur'));
  useEffect(() => { if (me) load(); }, [me, id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (sp.get('discussion') === '1') router.replace(`/portail/messages?chantier=${id}`);
  }, [sp, id, router]);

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
  const NONE = '__general';
  const folders = [...new Set([...data.reports.map((r) => r.unitLabel), ...data.photos.map((p) => p.unitLabel)].filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }));
  const inFolder = (label: string | null | undefined) => folder === 'all' || (folder === NONE ? !label : label === folder);
  const reports = data.reports.filter((r) => inFolder(r.unitLabel));
  const photos = data.photos.filter((p) => inFolder(p.unitLabel));
  // toutes les photos du dossier affiché (rapports puis galerie), dans l'ordre de la page — sans les vidéos
  const galleryItems: GalleryItem[] = [
    ...reports.flatMap((r) => r.photos.map((p) => ({ ...p, date: r.date }))),
    ...photos.filter((p) => !p.video).map((p) => ({ ...p, date: p.createdAt })),
  ];
  const openGallery = (id: string) => setGal({ items: galleryItems, index: Math.max(0, galleryItems.findIndex((p) => p.id === id)) });
  const allMediaIds = [...reports.flatMap((r) => r.photos.map((p) => p.id)), ...photos.map((p) => p.id)];

  const lastMessage = [...data.messages].reverse().find((m) => m.kind !== 'status');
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

        <SavCard worksiteId={w.id} />

        <Link href={`/portail/messages?chantier=${w.id}`} className="p-newmsg p-chat-cta">
          <span className="ic"><MessageSquare size={22} /></span>
          <span className="txt">
            <strong>{data.messages.length ? 'Votre conversation avec JJD' : 'Une question sur cette intervention ?'}</strong>
            <span>{lastMessage ? `${lastMessage.fromClient ? 'Vous' : lastMessage.authorName ?? 'JJD'} : ${lastMessage.body || 'Fichier'}` : 'Écrivez directement à l’équipe : la réponse arrive ici.'}</span>
          </span>
          <span className="go">{data.messages.length ? 'Voir et répondre' : 'Écrire à JJD'}</span>
        </Link>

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
                <div className="p-media-head">
                  <h3>Photos &amp; rapport</h3>
                  {allMediaIds.length > 0 && (
                    <div className="p-media-actions">
                      {selecting ? (
                        <>
                          <button type="button" className="p-btn-line p-btn-sm" onClick={() => setSel(new Set(allMediaIds))}>Tout sélectionner</button>
                          <button type="button" className="p-btn-line p-btn-sm" onClick={() => { setSelecting(false); setSel(new Set()); }}>Annuler</button>
                        </>
                      ) : (
                        <>
                          <button type="button" className="p-btn-line p-btn-sm" onClick={() => setSelecting(true)}>Sélectionner</button>
                          <button type="button" className="p-btn-primary p-btn-sm" disabled={dl.busy} onClick={() => download()}><Download size={15} /> Tout télécharger ({allMediaIds.length})</button>
                        </>
                      )}
                    </div>
                  )}
                </div>
                {selecting && (
                  <div className="p-media-bar">
                    <span><b>{sel.size}</b> sélectionnée{sel.size > 1 ? 's' : ''}</span>
                    <button type="button" className="p-btn-primary p-btn-sm" disabled={!sel.size || dl.busy} onClick={() => download([...sel])}><Download size={15} /> Télécharger</button>
                  </div>
                )}
                {dl.msg && <p className="p-note" role="status" style={{ marginBottom: '0.6rem' }}>{dl.msg}</p>}
                {folders.length > 0 && (
                  <div className="p-folders" role="tablist" aria-label="Dossiers par étage">
                    {[['all', 'Tout le chantier'], ...folders.map((f) => [f, f.split(' – ')[0]!]), ...(data.photos.some((p) => !p.unitLabel) || data.reports.some((r) => !r.unitLabel) ? [[NONE, 'Général']] : [])].map(([key, label]) => {
                      const n = key === 'all' ? data.photos.length + data.reports.length : [...data.photos, ...data.reports].filter((x) => (key === NONE ? !x.unitLabel : x.unitLabel === key)).length;
                      return <button key={key} type="button" role="tab" aria-selected={folder === key} className={folder === key ? 'on' : ''} onClick={() => { setFolder(key!); setLimit(60); setSel(new Set()); }}>📁 {label} <span>{n}</span></button>;
                    })}
                  </div>
                )}
                {reports.map((r) => (
                  <div key={r.id} style={{ marginBottom: '1.1rem' }}>
                    <p className="p-note" style={{ marginBottom: '0.3rem' }}>
                      {r.kind === 'reception' && <span className="p-pv">PV de réception{r.receptionResult === 'with_reserves' ? ' · avec réserves' : r.receptionResult === 'refused' ? ' · refusée' : ' · sans réserve'}</span>}
                      {r.unitLabel && <strong style={{ color: 'var(--p-green-900)' }}>{r.unitLabel} · </strong>}{d(r.date)} — {r.authorName}{r.clientName ? ` · signé par ${r.clientName}` : ''}
                    </p>
                    {r.kind === 'reception' && (
                      <>
                        {!!r.reserves?.length && (
                          <ol className="p-reserves">
                            {r.reserves.map((x) => <li key={x.id} className={x.liftedAt ? 'done' : ''}>{x.description} <span>{x.liftedAt ? `levée le ${d(x.liftedAt)}` : 'à lever'}</span></li>)}
                          </ol>
                        )}
                        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', margin: '0.3rem 0' }}>
                          <button type="button" className="p-btn-line p-btn-sm" onClick={() => portalDownload(`/worksites/${id}/pv/${r.id}/pdf`).catch(() => {})}><Download size={15} /> PV en PDF</button>
                          {!!r.reserves?.some((x) => x.liftedAt) && <button type="button" className="p-btn-line p-btn-sm" onClick={() => portalDownload(`/worksites/${id}/pv/${r.id}/pdf?lifted=1`).catch(() => {})}><Download size={15} /> PV de levée des réserves</button>}
                        </div>
                      </>
                    )}
                    {r.workDone && <p style={{ fontSize: '0.92rem', whiteSpace: 'pre-wrap' }}>{r.workDone}</p>}
                    {r.notes && <p className="p-note" style={{ marginTop: '0.3rem', whiteSpace: 'pre-wrap' }}>Remarques : {r.notes}</p>}
                    {r.photos.length > 0 && (
                      <div className="p-photos" style={{ marginTop: '0.6rem' }}>
                        {r.photos.map((p) => (
                          <button type="button" className={`p-ph${selecting && sel.has(p.id) ? ' on' : ''}`} key={p.id} onClick={() => (selecting ? toggleSel(p.id) : openGallery(p.id))} aria-label={selecting ? 'Sélectionner la photo' : 'Agrandir la photo'}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={p.thumbUrl ?? p.url} alt={p.caption ?? ''} />
                            {selecting && <span className="p-ph-check">{sel.has(p.id) ? <CheckCircle2 size={22} /> : <Circle size={22} />}</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                {photos.length > 0 && (
                  <div className="p-photos">
                    {photos.slice(0, limit).map((p) => (
                      p.video ? (
                        selecting ? (
                          <button type="button" key={p.id} className={`p-ph p-ph-video${sel.has(p.id) ? ' on' : ''}`} onClick={() => toggleSel(p.id)} aria-label="Sélectionner la vidéo">
                            <span>▶ Vidéo · {d(p.createdAt)}</span>
                            <span className="p-ph-check">{sel.has(p.id) ? <CheckCircle2 size={22} /> : <Circle size={22} />}</span>
                          </button>
                        ) : (
                          <video key={p.id} src={p.url} controls preload="none" style={{ width: '100%', borderRadius: 8, background: '#1d2b26' }} />
                        )
                      ) : (
                        <figure key={p.id}>
                          <button type="button" className={`p-ph${selecting && sel.has(p.id) ? ' on' : ''}`} onClick={() => (selecting ? toggleSel(p.id) : openGallery(p.id))} aria-label={selecting ? 'Sélectionner la photo' : 'Agrandir la photo'}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={p.thumbUrl ?? p.url} alt={p.caption ?? ''} loading="lazy" />
                            {selecting && <span className="p-ph-check">{sel.has(p.id) ? <CheckCircle2 size={22} /> : <Circle size={22} />}</span>}
                          </button>
                          <figcaption>{p.caption ? <strong>{p.caption}</strong> : null}<span>{d(p.createdAt)}</span></figcaption>
                        </figure>
                      )
                    ))}
                  </div>
                )}
                {photos.length > limit && (
                  <div style={{ textAlign: 'center', marginTop: '0.9rem' }}>
                    <button type="button" className="p-btn-line p-btn-sm" onClick={() => setLimit((l) => l + 60)}>Voir plus de photos ({photos.length - limit})</button>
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
                  <Link href={`/portail/messages?chantier=${w.id}`} className="p-btn-primary" style={{ padding: '0.5rem 1rem', fontSize: '0.85rem' }}>
                    Écrire
                  </Link>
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
                    <span className={`p-tag ${invoiceStatus(f.status).cls}`}>{invoiceStatus(f.status).label}</span>
                    {invoicePayable(f.status) && <button type="button" className="p-btn-primary" style={{ padding: '0.3rem 0.7rem', fontSize: '0.78rem' }} onClick={(e) => { e.stopPropagation(); setPay(f.id); }}>Payer</button>}
                  </div>
                ))}
              </div>
            )}

            {me?.canInvite && <GuestsPanel worksiteId={w.id} />}

          </div>
        </div>
      </div>
      {pay && <PayModal id={pay} onClose={() => { setPay(null); load(); }} />}
      {gal && <Gallery items={gal.items} index={gal.index} onClose={() => setGal(null)} onDownload={(mid) => download([mid])} />}
    </PortalShell>
  );
}

interface Guest { id: string; email: string; name: string; active: boolean; lastLoginAt: string | null; since: string; grantedBy: string | null; guestOnly: boolean }

/** Ouvrir ce dossier à quelqu'un d'autre (le locataire, l'occupant…) : il voit le suivi et les photos, pas les montants. */
function GuestsPanel({ worksiteId }: { worksiteId: string }) {
  const [guests, setGuests] = useState<Guest[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  useEffect(() => { portalApi<{ guests: Guest[] }>(`/interventions/${worksiteId}/guests`).then((r) => setGuests(r.guests)).catch(() => setGuests([])); }, [worksiteId]);
  async function add() {
    setBusy(true); setErr(''); setMsg('');
    try {
      const r = await portalApi<{ guests: Guest[] }>(`/interventions/${worksiteId}/guests`, { method: 'POST', body: { email: email.trim(), name: name.trim() || undefined } });
      setGuests(r.guests); setMsg(`Accès ouvert : ${email.trim()} reçoit un e-mail pour se connecter.`); setEmail(''); setName(''); setAdding(false);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Ajout impossible.'); } finally { setBusy(false); }
  }
  async function remove(g: Guest) {
    if (!window.confirm(`Retirer l’accès de ${g.name || g.email} à cette intervention ?`)) return;
    try { const r = await portalApi<{ guests: Guest[] }>(`/interventions/${worksiteId}/guests/${g.id}`, { method: 'DELETE' }); setGuests(r.guests); setMsg(''); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Retrait impossible.'); }
  }
  return (
    <div className="p-panel">
      <div className="p-panel-h"><h2>Accès au dossier</h2></div>
      <p className="p-note" style={{ marginTop: 0 }}>Ouvrez ce suivi à une autre personne, par exemple le locataire : elle verra l’avancement, les photos et les rapports de <b>cette intervention uniquement</b>, sans devis, factures ni montants.</p>
      {guests === null ? <p className="p-note">Chargement…</p> : guests.length === 0 ? null : (
        <ul className="p-guest-list">
          {guests.map((g) => (
            <li key={g.id}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: '0.88rem', overflowWrap: 'anywhere' }}>{g.name || g.email}</div>
                <div className="p-note">{g.name ? `${g.email} · ` : ''}{g.lastLoginAt ? `dernière visite le ${new Date(g.lastLoginAt).toLocaleDateString(dateLocale())}` : 'pas encore connecté'}{g.grantedBy ? ` · ajouté par ${g.grantedBy}` : ''}</div>
              </div>
              <button type="button" className="p-btn-line" style={{ padding: '0.3rem 0.6rem', fontSize: '0.78rem' }} aria-label={`Retirer l’accès de ${g.name || g.email}`} onClick={() => remove(g)}><X size={13} /> Retirer</button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <div className="p-guest-form">
          <label className="p-note" htmlFor="guest-email">Adresse e-mail</label>
          <input id="guest-email" className="p-input" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="locataire@exemple.be" />
          <label className="p-note" htmlFor="guest-name">Nom (facultatif)</label>
          <input id="guest-name" className="p-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. M. Dupont, locataire 2e étage" />
          <div className="row" style={{ gap: '0.4rem', marginTop: '0.3rem', flexWrap: 'wrap' }}>
            <button type="button" className="p-btn-primary" disabled={busy || !/^\S+@\S+\.\S+$/.test(email.trim())} onClick={add}>{busy ? 'Envoi…' : 'Donner l’accès et prévenir par e-mail'}</button>
            <button type="button" className="p-btn-line" disabled={busy} onClick={() => { setAdding(false); setErr(''); }}>Annuler</button>
          </div>
        </div>
      ) : (
        <button type="button" className="p-btn-line" onClick={() => { setAdding(true); setMsg(''); }}><UserPlus size={14} aria-hidden /> Donner l’accès à quelqu’un</button>
      )}
      {msg && <p className="p-note" role="status" style={{ color: 'var(--p-green, #174c39)' }}>{msg}</p>}
      {err && <p className="p-note" role="alert" style={{ color: '#b91c1c' }}>{err}</p>}
    </div>
  );
}
