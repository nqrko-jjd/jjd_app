'use client';
/* Un devis lisible ligne par ligne, et la décision juste à côté : accepter, poser une question, décliner. */
import Link from 'next/link';
import { use, useEffect, useState } from 'react';
import { Download, MessageCircle } from 'lucide-react';
import { portalApi, portalDownload, usePortalGuard } from '@/lib/portal';
import { ErrorState, SkeletonRows } from '@/components/States';
import { PortalShell } from '../../PortalShell';
import { Tracker, eur, fdate } from '../../parts';

interface Line { id: string; kind: string; label: string; description: string | null; qty: number; unit: string | null; unitPriceHt: number; totalHt: number; vatRate: number; optional: boolean }
interface Data {
  quote: {
    id: string; number: string; title: string | null; status: string; intro: string | null; acceptedOn: string | null;
    issuedOn: string | null; validUntil: string | null; expired: boolean;
    totalHt: number; totalVat: number; totalTtc: number; terms: string | null; lines: Line[];
  };
  worksite: { id: string; ref: string; title: string; stage: number; address: string; building: string | null; manager: string | null } | null;
}
const STATUS: Record<string, [string, string]> = { sent: ['À valider', 'gold'], accepted: ['Accepté', 'ok'], declined: ['Décliné', 'crit'], expired: ['Expiré', 'grey'] };
const qty = (n: number) => n.toLocaleString('fr-BE', { maximumFractionDigits: 2 });

export default function PortalQuote({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { me, loading } = usePortalGuard();
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<null | 'question' | 'decline'>(null);
  const [text, setText] = useState('');
  const [flash, setFlash] = useState<string | null>(null);
  const [justAccepted, setJustAccepted] = useState(false);

  const load = () => portalApi<Data>(`/quotes/${id}`).then((x) => { setD(x); setErr(null); }).catch((e) => setErr(e instanceof Error ? e.message : 'Erreur'));
  useEffect(() => { if (me) load(); }, [me, id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading || !me) return null;

  async function accept() {
    setBusy(true);
    try { await portalApi(`/quotes/${id}/accept`, { method: 'POST', body: {} }); setJustAccepted(true); await load(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    catch (e) { setFlash(e instanceof Error ? e.message : 'Erreur'); }
    finally { setBusy(false); }
  }
  async function send() {
    if (!modal) return;
    setBusy(true);
    try {
      if (modal === 'question') { await portalApi(`/quotes/${id}/question`, { method: 'POST', body: { body: text } }); setFlash('Question envoyée : JJD vous répond dans la messagerie du chantier.'); }
      else { await portalApi(`/quotes/${id}/decline`, { method: 'POST', body: { note: text } }); await load(); setFlash('Devis décliné. Merci pour votre retour.'); }
      setModal(null); setText('');
    } catch (e) { setFlash(e instanceof Error ? e.message : 'Erreur'); }
    finally { setBusy(false); }
  }

  if (!d) return <PortalShell><Link href="/portail/devis" className="p-back">← Devis</Link>{err ? <ErrorState message={err} onRetry={load} /> : <SkeletonRows rows={6} height={64} />}</PortalShell>;
  const q = d.quote;
  const w = d.worksite;
  const open = q.status === 'sent' && !q.expired;
  const running = (w?.stage ?? 0) >= 3; // avenant sur un chantier déjà en cours
  const [stLabel, stTone] = q.expired ? STATUS.expired! : STATUS[q.status] ?? [q.status, 'grey'];
  const priced = q.lines.filter((l) => l.kind === 'item');
  const vatRates = [...new Set(priced.map((l) => l.vatRate))];
  let n = 0;

  return (
    <PortalShell>
      <Link href="/portail/devis" className="p-back">← Devis</Link>
      {flash && <div className="p-card p-card-pad p-rise" role="status" onClick={() => setFlash(null)} style={{ borderColor: 'var(--p-green-600)' }}>{flash}</div>}

      {justAccepted && q.status === 'accepted' && (
        <div className="p-panel p-decided p-rise">
          <svg className="okmark" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="28" /><path d="M20 33l8 8 16-17" /></svg>
          <h2>Merci, votre accord est bien enregistré</h2>
          <p className="p-note" style={{ maxWidth: '60ch' }}>{running ? 'JJD Consult reçoit votre validation à l’instant. Ces travaux s’ajoutent au chantier en cours, selon ce qui a été convenu sur place.' : 'JJD Consult reçoit votre validation à l’instant. Vous recevez une proposition de dates sous 48 h ouvrables, puis vous suivez chaque étape ici.'}</p>
          <div style={{ width: '100%', maxWidth: 560 }}><Tracker stage={Math.max(2, w?.stage ?? 2)} /></div>
          {w && <Link href={`/portail/chantier/${w.id}`} className="p-btn-primary">Suivre le chantier</Link>}
        </div>
      )}

      <div className="p-qdoc">
        <article className="p-panel">
          <div className="p-qhead">
            <div>
              <div className="row" style={{ gap: '.5rem', alignItems: 'center' }}><span className="p-note">Devis {q.number}</span><span className={`p-tag ${stTone}`}>{stLabel}</span></div>
              <h1 style={{ marginTop: '.4rem' }}>{q.title ?? 'Devis'}</h1>
              <div className="p-qmeta">
                {(w?.building || w?.address) && <span>{w.building ?? w.address}</span>}
                <span>Reçu le {fdate(q.issuedOn)}</span>
                {q.status === 'sent' && q.validUntil && <span>{q.expired ? 'Expiré le' : 'Valable jusqu’au'} {fdate(q.validUntil)}</span>}
                {q.status === 'accepted' && q.acceptedOn && <span>Accepté le {fdate(q.acceptedOn)}</span>}
                {w?.manager && <span>Votre interlocuteur : {w.manager}</span>}
              </div>
            </div>
            <button type="button" className="p-btn-line" onClick={() => portalDownload(`/documents/${q.id}/pdf`).catch(() => setFlash('PDF indisponible pour le moment.'))}><Download size={16} /> PDF</button>
          </div>
          {q.intro && <p className="p-qintro">{q.intro}</p>}

          {!q.lines.length ? (
            <p className="p-note" style={{ margin: '1rem 0' }}>Le détail ligne par ligne de ce devis se trouve dans le PDF ci-dessus.</p>
          ) : <table className="p-qlines">
            <thead><tr><th>Description</th><th className="r hide-sm">Quantité</th><th className="r hide-sm">Prix unitaire</th><th className="r">Total HTVA</th></tr></thead>
            <tbody>
              {q.lines.map((l) => {
                n++;
                if (l.kind === 'section') return <tr key={l.id} className="sec" style={{ ['--i' as string]: n }}><td colSpan={4} dangerouslySetInnerHTML={{ __html: l.label }} /></tr>;
                if (l.kind === 'text') return <tr key={l.id} style={{ ['--i' as string]: n }}><td colSpan={4} className="p-note" dangerouslySetInnerHTML={{ __html: l.label }} /></tr>;
                return (
                  <tr key={l.id} className={l.optional ? 'opt' : ''} style={{ ['--i' as string]: n }}>
                    {/* libellé et détail : HTML de mise en forme déjà nettoyé côté serveur (même règle que le PDF) */}
                    <td><span dangerouslySetInnerHTML={{ __html: l.label }} />{l.optional && <span className="p-tag grey" style={{ marginLeft: 6 }}>Option</span>}{l.description && <span className="desc" dangerouslySetInnerHTML={{ __html: l.description }} />}</td>
                    <td className="r hide-sm">{qty(l.qty)} {l.unit ?? ''}</td>
                    <td className="r hide-sm">{eur(l.unitPriceHt)}</td>
                    <td className="r"><b>{eur(l.totalHt)}</b></td>
                  </tr>
                );
              })}
            </tbody>
          </table>}
          <div className="p-qtot">
            <div><span>Total HTVA</span><span>{eur(q.totalHt)}</span></div>
            <div><span>TVA {vatRates.length === 1 ? `${Math.round(vatRates[0]! * 100)} %` : ''}</span><span>{eur(q.totalVat)}</span></div>
            <div className="all"><span>Total TVAC</span><span>{eur(q.totalTtc)}</span></div>
          </div>
          {q.terms && <div className="p-qterms"><b style={{ color: 'var(--p-ink)' }}>Conditions</b>{'\n'}{q.terms}</div>}
        </article>

        <aside className="p-panel p-decide" id="decision">
          {open ? (
            <>
              <span className="eyebrow" style={{ fontSize: '.72rem', fontWeight: 800, letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--p-ink-3)' }}>Votre décision</span>
              <div className="total">{eur(q.totalTtc)}<small>TVAC</small></div>
              <p className="p-note">{running ? 'Complément au chantier en cours : après votre accord, l’équipe l’intègre au planning.' : 'Après votre accord, JJD vous propose des dates d’intervention sous 48 h.'}</p>
              <Tracker stage={Math.max(1, w?.stage ?? 1)} />
              {me?.canValidate === false ? (
                <>
                  <p className="p-note">Seul votre gérant peut accepter ou décliner ce devis. Vous pouvez le lire et poser une question à JJD.</p>
                  <button type="button" className="p-btn-line" onClick={() => setModal('question')}><MessageCircle size={16} /> Poser une question</button>
                </>
              ) : (<>
              <label className="agree"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> J’ai lu ce devis et j’en accepte le contenu et les conditions.</label>
              <button type="button" className="p-btn-primary p-btn-gold" disabled={!agree || busy} onClick={accept}>{busy ? 'Envoi…' : 'Accepter le devis'}</button>
              <button type="button" className="p-btn-line" onClick={() => setModal('question')}><MessageCircle size={16} /> Poser une question</button>
              <button type="button" className="linkish" onClick={() => setModal('decline')}>Décliner ce devis</button>
              </>)}
            </>
          ) : (
            <>
              <span className={`p-tag ${stTone}`} style={{ justifySelf: 'start' }}>{stLabel}</span>
              <div className="total">{eur(q.totalTtc)}<small>TVAC</small></div>
              {q.status === 'accepted' && w && <><p className="p-note">Où en est le chantier :</p><Tracker stage={Math.max(2, w.stage)} /><Link href={`/portail/chantier/${w.id}`} className="p-btn-primary">Suivre le chantier</Link></>}
              {q.status === 'declined' && <p className="p-note">Vous avez décliné ce devis. Un changement d’avis ? Écrivez à JJD, on reprend le dossier.</p>}
              {q.expired && <p className="p-note">Ce devis a dépassé sa date de validité. Demandez-en une mise à jour, les prix sont revus si nécessaire.</p>}
              <button type="button" className="p-btn-line" onClick={() => setModal('question')}><MessageCircle size={16} /> Écrire à JJD</button>
            </>
          )}
        </aside>
      </div>

      {open && me?.canValidate !== false && <div className="p-mob-decide"><b>{eur(q.totalTtc)}</b><a href="#decision" className="p-btn-primary p-btn-gold">Accepter…</a></div>}

      {modal && (
        <div className="p-modal-scrim" onClick={() => setModal(null)}>
          <div className="p-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <span className="eyebrow">Devis {q.number}</span>
            <h3>{modal === 'question' ? 'Votre question' : 'Décliner le devis'}</h3>
            <p className="p-note">{modal === 'question' ? 'JJD vous répond dans la messagerie du chantier, en général le jour même.' : 'Facultatif : dites-nous pourquoi (budget, délai, autre solution…). Cela nous aide à vous faire une meilleure proposition.'}</p>
            <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={modal === 'question' ? 'Ex. : peut-on décaler le début des travaux d’une semaine ?' : 'Votre raison (facultatif)'} autoFocus />
            <div className="acts">
              <button type="button" className="p-btn-line" onClick={() => setModal(null)}>Annuler</button>
              <button type="button" className={modal === 'decline' ? 'p-btn-line' : 'p-btn-primary'} disabled={busy || (modal === 'question' && text.trim().length < 2)} onClick={send} style={modal === 'decline' ? { color: 'var(--p-crit)', borderColor: 'var(--p-crit)' } : undefined}>{modal === 'question' ? 'Envoyer' : 'Décliner le devis'}</button>
            </div>
          </div>
        </div>
      )}
    </PortalShell>
  );
}
