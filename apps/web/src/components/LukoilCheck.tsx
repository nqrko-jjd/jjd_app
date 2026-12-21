'use client';
import { useState } from 'react';
import { apiUpload } from '@/lib/api';
import { Money, formatDateBE } from '@/lib/ui';

interface Tx { id: string; date: string; amount: number; label: string }
interface Line { card: string; date: string; time: string; article: string; station: string; amount: number }
interface Result {
  invoice: { number: string | null; date: string; total: number | null; sum: number; lines: number; consistent: boolean };
  matched: { line: Line; tx: Tx; dayDiff: number }[];
  toClaim: Tx[]; edge: Tx[]; invoiceOnly: Line[];
  totals: { matched: number; toClaim: number; invoiceOnly: number };
}
const eur = (n: number) => n.toLocaleString('fr-BE', { style: 'currency', currency: 'EUR' });

/** Texte du mail à envoyer à Lukoil pour les paiements sans ligne de facture. */
function claimText(r: Result) {
  const list = r.toClaim.map((t) => `- ${formatDateBE(t.date)} : ${eur(t.amount)}`).join('\n');
  return `Bonjour,\n\nSur la facture ${r.invoice.number ?? ''} du ${formatDateBE(r.invoice.date)} (client 072925, JJD Consult), je ne retrouve pas les pleins suivants, pourtant payés par carte bancaire à la pompe :\n\n${list}\n\nPourriez-vous nous envoyer les factures ou bordereaux correspondants ?\n\nMerci d’avance,\nJJD Consult`;
}

/** Contrôle d'une facture mensuelle Lukoil : quels pleins payés ne figurent pas sur la facture globale. */
export function LukoilCheck() {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  async function upload(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    setBusy(true); setErr(null); setRes(null); setCopied(false);
    try {
      const fd = new FormData();
      fd.append('file', f);
      setRes(await apiUpload<Result>('/api/finance/lukoil/check', fd));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); setOpen(true); }
  }
  const close = () => { setOpen(false); setRes(null); setErr(null); };
  async function copy() {
    if (!res) return;
    try { await navigator.clipboard.writeText(claimText(res)); setCopied(true); } catch { setErr('Copie impossible : sélectionnez le texte à la main.'); }
  }

  return (
    <>
      <label className="btn" style={{ cursor: busy ? 'wait' : 'pointer' }}>
        {busy ? 'Lecture de la facture…' : 'Contrôler une facture Lukoil'}
        <input type="file" accept="application/pdf" hidden disabled={busy} onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
      </label>
      {open && (
        <div className="modal-scrim" onClick={close}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="lk-title" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><div className="modal-heading"><span className="modal-eyebrow">Carburant</span><h2 id="lk-title">Contrôle de la facture Lukoil</h2></div>
              <button type="button" className="btn ghost" onClick={close} aria-label="Fermer">✕</button></div>
            <div style={{ padding: '1rem 1.15rem', display: 'grid', gap: '1rem', maxHeight: '70vh', overflow: 'auto' }}>
              {err && <p className="badge crit" role="alert" style={{ whiteSpace: 'normal' }}>{err}</p>}
              {res && (
                <>
                  <p style={{ margin: 0 }}>
                    Facture <strong>{res.invoice.number}</strong> du {formatDateBE(res.invoice.date)} · {res.invoice.lines} pleins · <Money value={res.invoice.total} />
                    {!res.invoice.consistent && <span className="badge warn" style={{ marginLeft: '0.5rem' }}>la somme des lignes ({eur(res.invoice.sum)}) ne correspond pas au total</span>}
                  </p>
                  <p style={{ margin: 0 }}>
                    <span className="badge ok">{res.matched.length} pleins retrouvés</span>{' '}
                    <span className={`badge ${res.toClaim.length ? 'crit' : 'ok'}`}>{res.toClaim.length} à réclamer à Lukoil ({eur(res.totals.toClaim)})</span>{' '}
                    {res.invoiceOnly.length > 0 && <span className="badge warn">{res.invoiceOnly.length} sur la facture sans paiement retrouvé ({eur(res.totals.invoiceOnly)})</span>}
                  </p>

                  <section>
                    <h3 style={{ margin: '0 0 0.4rem' }}>À réclamer à Lukoil</h3>
                    {res.toClaim.length === 0 ? <p className="muted" style={{ margin: 0 }}>Tous les paiements Lukoil du mois figurent sur la facture.</p> : (
                      <>
                        <table className="tbl"><thead><tr><th>Date</th><th>Libellé bancaire</th><th style={{ textAlign: 'right' }}>Montant</th></tr></thead>
                          <tbody>{res.toClaim.map((t) => <tr key={t.id}><td>{formatDateBE(t.date)}</td><td>{t.label}</td><td style={{ textAlign: 'right' }}><Money value={t.amount} /></td></tr>)}</tbody></table>
                        <textarea readOnly className="input" rows={9} style={{ width: '100%', marginTop: '0.6rem', fontSize: '0.85rem' }} value={claimText(res)} onFocus={(e) => e.currentTarget.select()} />
                        <button type="button" className="btn primary" style={{ marginTop: '0.4rem' }} onClick={copy}>{copied ? 'Texte copié ✓' : 'Copier le texte du mail'}</button>
                      </>
                    )}
                  </section>

                  {res.edge.length > 0 && (
                    <section>
                      <h3 style={{ margin: '0 0 0.4rem' }}>À vérifier : début ou fin de mois</h3>
                      <p className="muted" style={{ margin: '0 0 0.4rem', fontSize: '0.85rem' }}>Ces paiements sont juste avant ou après la période : ils sont peut-être sur la facture du mois voisin.</p>
                      <ul style={{ margin: 0, paddingLeft: '1.1rem' }}>{res.edge.map((t) => <li key={t.id}>{formatDateBE(t.date)} : <Money value={t.amount} /></li>)}</ul>
                    </section>
                  )}

                  {res.invoiceOnly.length > 0 && (
                    <section>
                      <h3 style={{ margin: '0 0 0.4rem' }}>Sur la facture, sans paiement retrouvé</h3>
                      <p className="muted" style={{ margin: '0 0 0.4rem', fontSize: '0.85rem' }}>Plein facturé mais aucun paiement Lukoil de même montant dans la banque (relevé pas encore importé, ou autre moyen de paiement).</p>
                      <ul style={{ margin: 0, paddingLeft: '1.1rem' }}>{res.invoiceOnly.map((l, i) => <li key={i}>{formatDateBE(l.date)} {l.time} · {l.article} · {l.station} : <Money value={l.amount} /> <span className="muted">(carte ••{l.card.slice(-4)})</span></li>)}</ul>
                    </section>
                  )}
                </>
              )}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={close}>Fermer</button></div>
          </div>
        </div>
      )}
    </>
  );
}
