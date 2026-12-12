'use client';
import { CommercialPanel } from '@/components/prospects/CommercialPanel';
import { tr } from '@/lib/ui-language';
import { SkeletonRows, EmptyState, ErrorState } from '@/components/States';
import { Fragment, use, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useApi } from '@/lib/use-api';
import { api, apiBlobUrl } from '@/lib/api';
import { PageHead, StatusBadge, Money, formatDateBE, Kpi, formatEur } from '@/lib/ui';
import { Wallet, Euro, Scale, FileText, Users, Layers } from 'lucide-react';
import { FormModal, type FieldDef } from '@/components/FormModal';
import { CollapsibleSection } from '@/components/CollapsibleSection';
import { ComboBox } from '@/components/ComboBox';
import { PhotoHeader } from '@/components/PhotoHeader';
import { ContactLinks, LinkGroups, type LinkGroup } from '@/components/ContactLinks';
import { useSort, SortTh } from '@/lib/sort';
import { CONTACT_FIELDS, composeContactPayload, splitContactName } from '@/lib/forms';
import { CLIENT_KIND_LABEL, formatVat } from '@jjd/shared';

const PAGE = 30;

type ContactTab = 'info' | 'worksites' | 'client-open' | 'client-hist' | 'supplier-open' | 'supplier-hist' | 'pallets';
interface ClientDoc {
  id: string; kind: string; number: string | null; status: string; totalTtc: number | null; paidAmount?: number | null;
  issuedOn: string | null; dueOn: string | null; worksite?: { ref: string } | null;
}
const KIND_LABEL: Record<string, string> = { invoice: 'Facture', deposit_invoice: 'Facture d’acompte', credit_note: 'Note de crédit' };
const STATUS_LABEL: Record<string, string> = { paid: 'Payée', sent: 'Envoyée', partial: 'Partiellement payée', overdue: 'En retard', draft: 'Brouillon', cancelled: 'Annulée' };

/** « +12 jours » (échu) / « −5 jours » (à venir), comme Horus. */
function DueBadge({ due }: { due: string | null }) {
  if (!due) return <span className="muted">—</span>;
  const days = Math.round((Date.now() - new Date(due).getTime()) / 86_400_000);
  const cls = days > 30 ? 'crit' : days > 0 ? 'warn' : 'ok';
  return <span className={`badge ${cls}`}>{days > 0 ? `+${days}` : days} jour{Math.abs(days) > 1 ? 's' : ''}</span>;
}

/** Export Excel (CSV ; séparateur ; et virgule décimale pour Excel belge). */
function downloadCsv(filename: string, head: string[], rows: (string | number | null)[][]) {
  const cell = (v: string | number | null) => typeof v === 'number' ? v.toFixed(2).replace('.', ',') : `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = '\ufeff' + [head.map(cell), ...rows.map((r) => r.map(cell))].map((r) => r.join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function TabFoot({ label, total, onExport }: { label: string; total: number; onExport: () => void }) {
  return (
    <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', margin: '0.7rem 0 1.4rem', flexWrap: 'wrap', gap: '0.6rem' }}>
      <div className="card card-pad" style={{ padding: '0.45rem 0.8rem' }}>{label} : <strong><Money value={total} /></strong></div>
      <div className="row" style={{ gap: '0.4rem' }}>
        <button className="btn" onClick={onExport}>Export Excel</button>
        <button className="btn" onClick={() => window.print()}>Imprimer / PDF</button>
      </div>
    </div>
  );
}

function ClientDocsTable({ docs, open, name }: { docs: ClientDoc[]; open?: boolean; name: string }) {
  const sign = (d: ClientDoc) => (d.kind === 'credit_note' ? -1 : 1) * Math.abs(d.totalTtc ?? 0);
  const left = (d: ClientDoc) => Math.max(0, Math.abs(d.totalTtc ?? 0) - (d.paidAmount ?? 0));
  const total = docs.reduce((s, d) => s + (open ? left(d) : sign(d)), 0);
  return (
    <>
      {docs.length === 0 ? <div className="card card-pad muted">{open ? 'Aucune facture impayée.' : 'Aucune facture.'}</div> : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Date</th><th>Type</th><th>N°</th><th>Chantier</th><th style={{ textAlign: 'right' }}>Montant</th>{open ? <><th style={{ textAlign: 'right' }}>Reste dû</th><th>Échéance</th><th></th></> : <th>Statut</th>}</tr></thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.id}>
                  <td className="tnum">{formatDateBE(d.issuedOn)}</td>
                  <td>{KIND_LABEL[d.kind] ?? d.kind}</td>
                  <td><Link href={`/app/documents/${d.id}`}>{d.number}</Link></td>
                  <td>{d.worksite?.ref ?? '—'}</td>
                  <td style={{ textAlign: 'right' }}><Money value={sign(d)} /></td>
                  {open ? <><td style={{ textAlign: 'right' }}><strong><Money value={left(d)} /></strong></td><td className="tnum">{formatDateBE(d.dueOn)}</td><td><DueBadge due={d.dueOn} /></td></>
                    : <td><span className={`badge ${d.status === 'paid' ? 'ok' : d.status === 'overdue' ? 'crit' : 'plain'}`}>{STATUS_LABEL[d.status] ?? d.status}</span></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <TabFoot label={open ? 'Reste à encaisser' : 'Total facturé TTC'} total={total} onExport={() => downloadCsv(`${name} - ${open ? 'impayes' : 'historique'} client.csv`,
        ['Date', 'Type', 'N°', 'Chantier', 'Montant TTC', ...(open ? ['Reste dû', 'Échéance'] : ['Statut'])],
        docs.map((d) => [formatDateBE(d.issuedOn), KIND_LABEL[d.kind] ?? d.kind, d.number, d.worksite?.ref ?? '', sign(d), ...(open ? [left(d), formatDateBE(d.dueOn)] : [STATUS_LABEL[d.status] ?? d.status])]))} />
    </>
  );
}

interface PalletsData {
  net: number; valueHt: number;
  byType: { type: string; out: number; back: number; lost?: number; net: number; unitPriceHt: number; valueHt: number }[];
  moves: { entryId: string; date: string | null; docNumber: string | null; credit: boolean; label: string; type: string; qty: number; unitPriceHt: number; totalHt: number; lostId?: string }[];
}

/** Palettes consignées chez ce fournisseur : chaque palette facturée est « à rendre », une note de crédit la remet à zéro. */
function SupplierPallets({ data: initial, contactId }: { data: PalletsData; contactId: string }) {
  const [data, setData] = useState(initial);
  useEffect(() => setData(initial), [initial]);
  const [lose, setLose] = useState<{ type: string; qty: string; note: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<PalletsData>) {
    setBusy(true); setErr(null);
    try { setData(await fn()); setLose(null); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const declare = () => lose && run(() => api<PalletsData>(`/api/contacts/${contactId}/pallets/lost`, { method: 'POST', body: { type: lose.type, qty: Number(lose.qty), note: lose.note.trim() || null } }));
  const undo = (lossId: string) => run(() => api<PalletsData>(`/api/contacts/${contactId}/pallets/lost/${lossId}`, { method: 'DELETE' }));
  return (
    <div className="grid" style={{ gap: '1rem', marginBottom: '1.4rem' }}>
      <div className="kpis">
        <Kpi ic={Layers} label="Palettes à rendre" value={data.net} warn={data.net > 0} sub={data.net > 0 ? 'facturées, pas encore reprises' : data.net < 0 ? 'plus rendues que facturées : à vérifier' : 'tout est rendu'} />
        <Kpi ic={Wallet} label="Caution à récupérer" value={<Money value={Math.max(0, data.valueHt)} />} sub="HTVA, au prix facturé" />
      </div>
      {err && <div className="badge warn" style={{ padding: '0.4rem 0.7rem' }}>{err}</div>}
      <div className="card tbl-wrap"><table className="tbl"><thead><tr><th>Type de palette</th><th>Facturées</th><th>Rendues</th><th>Perdues</th><th>À rendre</th><th>Caution</th><th></th></tr></thead><tbody>
        {data.byType.map((b) => <Fragment key={b.type}>
          <tr><td><strong>{b.type === 'Palette' ? 'Palette' : `Palette ${b.type.toLowerCase()}`}</strong> <span className="muted">· <Money value={b.unitPriceHt} /> pièce</span></td><td className="tnum">{b.out}</td><td className="tnum">{b.back}</td><td className="tnum">{b.lost || '—'}</td><td className="tnum">{b.net > 0 ? <span className="badge warn">{b.net}</span> : b.net}</td><td className="tnum"><Money value={b.valueHt} /></td>
            <td style={{ textAlign: 'right' }}>{b.net > 0 && lose?.type !== b.type && <button type="button" className="btn ghost" style={{ padding: '0.2rem 0.6rem', fontSize: '0.78rem' }} onClick={() => setLose({ type: b.type, qty: '1', note: '' })}>Perdue…</button>}</td></tr>
          {lose?.type === b.type && <tr><td colSpan={7}>
            <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <span>Combien de palettes perdues ?</span>
              <input className="input" type="number" min={1} max={b.net} value={lose.qty} onChange={(e) => setLose({ ...lose, qty: e.target.value })} style={{ width: 80 }} />
              <input className="input" placeholder="Note (facultative) : cassée, non reprise…" value={lose.note} onChange={(e) => setLose({ ...lose, note: e.target.value })} style={{ flex: '1 1 220px' }} />
              <button type="button" className="btn primary" disabled={busy || !(Number(lose.qty) >= 1 && Number(lose.qty) <= b.net)} onClick={declare}>Déclarer perdue{Number(lose.qty) > 1 ? 's' : ''}</button>
              <button type="button" className="btn ghost" onClick={() => setLose(null)}>Annuler</button>
            </div>
            <span className="muted" style={{ fontSize: '0.8rem' }}>Elle{Number(lose.qty) > 1 ? 's sortent' : ' sort'} du compte « à rendre » ; la caution ({new Intl.NumberFormat('fr-BE', { style: 'currency', currency: 'EUR' }).format((Number(lose.qty) || 0) * b.unitPriceHt)} HTVA) est considérée comme perdue.</span>
          </td></tr>}
        </Fragment>)}
      </tbody></table></div>
      <div className="card tbl-wrap"><table className="tbl"><thead><tr><th>Date</th><th>Document</th><th>Ligne</th><th>Palettes</th><th>Montant HTVA</th></tr></thead><tbody>
        {data.moves.map((m, i) => <tr key={`${m.entryId}-${i}`}><td>{formatDateBE(m.date)}</td>
          <td>{m.lostId ? <span className="badge warn">Déclarée perdue</span> : <Link href={`/app/achats?q=${encodeURIComponent(m.docNumber ?? '')}`}>{m.credit ? 'Note de crédit' : 'Facture'} {m.docNumber ?? ''}</Link>}</td>
          <td className="muted">{m.lostId ? `Palette ${m.type.toLowerCase()} · ${m.label}` : m.label}{m.lostId && <> <button type="button" className="btn ghost" style={{ padding: '0.1rem 0.5rem', fontSize: '0.75rem', marginLeft: '0.4rem' }} disabled={busy} onClick={() => undo(m.lostId!)}>Annuler</button></>}</td>
          <td className="tnum">{m.qty > 0 ? `+${m.qty}` : m.qty}</td><td className="tnum"><Money value={m.totalHt} /></td></tr>)}
      </tbody></table></div>
    </div>
  );
}

function SupplierOpenTable({ rows, name, credits, advances }: { rows: { id: string; number: string | null; date: string | null; dueDate: string | null; total: number; paid: number; remaining: number }[]; name: string; credits: number; advances: number }) {
  const total = rows.reduce((s, r) => s + r.remaining, 0);
  const sorted = [...rows].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  return (
    <>
      {sorted.length === 0 ? <div className="card card-pad muted">Aucune facture fournisseur à régler.</div> : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Date</th><th>N°</th><th style={{ textAlign: 'right' }}>Montant</th><th style={{ textAlign: 'right' }}>Reste à payer</th><th>Échéance</th><th></th></tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id}>
                  <td className="tnum">{formatDateBE(r.date)}</td>
                  <td><Link href={`/app/achats?q=${encodeURIComponent(r.number ?? '')}`}>{r.number ?? '—'}</Link></td>
                  <td style={{ textAlign: 'right' }}><Money value={r.total} /></td>
                  <td style={{ textAlign: 'right' }}><strong><Money value={r.remaining} /></strong></td>
                  <td className="tnum">{formatDateBE(r.dueDate)}</td>
                  <td><DueBadge due={r.dueDate} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(credits > 0.01 || advances > 0.01) && <p className="muted" style={{ fontSize: '0.84rem', margin: '0.5rem 0 0' }}>À déduire : {credits > 0.01 ? <>notes de crédit non imputées <Money value={credits} /></> : null}{credits > 0.01 && advances > 0.01 ? ' · ' : ''}{advances > 0.01 ? <>paiements non répartis <Money value={advances} /></> : null}.</p>}
      <TabFoot label="Reste à payer" total={total} onExport={() => downloadCsv(`${name} - impayes fournisseur.csv`, ['Date', 'N°', 'Montant TTC', 'Reste à payer', 'Échéance'], sorted.map((r) => [formatDateBE(r.date), r.number, r.total, r.remaining, formatDateBE(r.dueDate)]))} />
    </>
  );
}

interface ContactPerson { id: string; role: string | null; name: string; email: string | null; phone: string | null }
interface Purchase {
  id: string; date: string | null; docNumber: string | null; categoryRaw: string | null;
  ht: number; ttc: number | null; direction: string; paid: boolean; hasPdf: boolean;
  paidAmount?: number; remainingAmount?: number;
  worksite: { ref: string; title: string } | null;
}
interface BalanceLine { id: string; date: string | null; docNumber: string | null; direction: string; ht: number; ttc: number; balance: number }
interface Detail {
  contact: {
    id: string; name: string; type: string; kind: string | null;
    email: string | null; phone: string | null; vat: string | null;
    address: string | null; box: string | null; postalCode: string | null; city: string | null; note: string | null;
    photoUrl: string | null; photoThumbUrl: string | null;
    customerNumber: string | null; onAccount: boolean;
    syndic: { id: string; name: string } | null;
    promoter: { id: string; name: string } | null;
    building: { id: string; name: string } | null;
    worksites: { id: string; ref: string; title: string; status: string; quotedHt: number | null }[];
    user?: { email: string } | null;
    contactPersons: ContactPerson[];
    jobTitle?: string | null;
    members?: { id: string; name: string; jobTitle: string | null; email: string | null; phone: string | null; user: { email: string; lastLoginAt: string | null } | null }[];
    personDossiers?: { id: string; ref: string; title: string; status: string; city: string | null }[];
    purchases: Purchase[];
    purchaseBalance: BalanceLine[];
    supplierAccount?: { openTtc: number; unallocatedTotal: number; overdue: number; overdueNet?: number; credits?: number; balance?: number; invoices?: { id: string; number: string | null; date: string | null; dueDate: string | null; total: number; paid: number; remaining: number }[] };
    purchaseSummary: { count: number; ht: number; ttc: number; balance: number };
    clientAccount: {
      invoicedTtc: number; openTtc: number; unallocatedTotal: number; balance: number;
      unallocated: { id: string; date: string | null; bank: string | null; amount: number; remaining: number; description: string }[];
    };
  };
}

const PERSON_FIELDS: FieldDef[] = [
  { name: 'role', label: 'Fonction', placeholder: 'Commercial, Comptabilité, Direction…' },
  { name: 'name', label: 'Nom', required: true },
  { name: 'email', label: 'E-mail' },
  { name: 'phone', label: 'Téléphone' },
];

export default function ContactDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { data, loading, error, reload } = useApi<Detail>(`/api/contacts/${id}`);
  const { data: pick } = useApi<{ buildings: { id: string; name: string }[]; syndics: { id: string; name: string }[]; promoters: { id: string; name: string }[] }>('/api/meta/pickers');
  const [editing, setEditing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [dupId, setDupId] = useState('');
  const [finalName, setFinalName] = useState('');
  const [mergeBusy, setMergeBusy] = useState(false);
  const [linksKey, setLinksKey] = useState(0);
  // aperçu avant fusion : ce qui sera déplacé / complété / non repris
  const { data: preview } = useApi<{
    remove: { id: string; name: string };
    moves: LinkGroup[];
    fill: { field: string; label: string; value: string }[];
    differing: { field: string; label: string; keepValue: string; removedValue: string }[];
    warnings: string[];
  }>(merging && dupId ? `/api/contacts/merge-preview?keepId=${id}&removeId=${dupId}` : null);
  const { data: allContacts } = useApi<{ items: { id: string; name: string; type: string; vat: string | null; city: string | null }[] }>(merging ? '/api/contacts' : null);
  const [personModal, setPersonModal] = useState<'new' | ContactPerson | null>(null);
  const [memberModal, setMemberModal] = useState(false);
  // fiche en onglets (inspiré d'Horus) : tout le compte du tiers, client ET fournisseur, sans tout faire défiler
  const [tab, setTab] = useState<ContactTab>('info');
  const { data: clientDocs } = useApi<{ items: ClientDoc[] }>(`/api/documents?contactId=${id}&pageSize=500`);
  const supplierLike = data?.contact.type === 'supplier' || data?.contact.type === 'both';
  const { data: pallets } = useApi<PalletsData>(supplierLike ? `/api/contacts/${id}/pallets` : null);
  const [portalInfo, setPortalInfo] = useState<{ email: string; portal: string } | null>(null);
  const [purchasesShown, setPurchasesShown] = useState(PAGE);
  const [balanceShown, setBalanceShown] = useState(PAGE);
  const purchaseSort = useSort<Purchase>(data?.contact.purchases ?? [], {
    date: (p) => (p.date ? new Date(p.date) : null),
    docNumber: (p) => p.docNumber,
    worksite: (p) => p.worksite?.ref,
    category: (p) => p.categoryRaw,
    ht: (p) => p.ht,
    ttc: (p) => p.ttc ?? p.ht,
    status: (p) => (p.paid ? 1 : 0),
  });
  const balanceSort = useSort<BalanceLine>(data?.contact.purchaseBalance ?? [], {
    date: (b) => (b.date ? new Date(b.date) : null),
    docNumber: (b) => b.docNumber,
    debit: (b) => (b.ttc > 0 ? b.ttc : null),
    credit: (b) => (b.ttc < 0 ? -b.ttc : null),
    balance: (b) => b.balance,
  });
  if (loading) return <SkeletonRows />;
  if (!data) {
    return error
      ? <ErrorState message={error} onRetry={reload} />
      : <EmptyState icon={Users} title="Contact introuvable" text="Ce contact n’existe plus ou a été fusionné. Retournez à la liste des contacts." action={<Link href="/app/contacts" className="btn primary">Retour aux contacts</Link>} />;
  }
  const c = data.contact;
  const isSupplier = c.type === 'supplier' || c.type === 'both';
  const isClientLike = c.type === 'client' || c.type === 'both';

  async function grantPortal() {
    const email = prompt('E-mail du client pour l’accès portail :', c.email ?? '');
    if (!email) return;
    try {
      const r = await api<{ email: string; portal: string }>(`/api/contacts/${id}/portal-access`, { method: 'POST', body: { email } });
      setPortalInfo(r);
      reload();
    } catch (e) {
      alert((e as Error).message);
    }
  }
  async function viewPurchasePdf(purchaseId: string) {
    const url = await apiBlobUrl(`/api/finance/expenses/${purchaseId}/pdf`);
    window.open(url, '_blank');
  }
  async function removePerson(pid: string) {
    if (!confirm('Supprimer cette personne de contact ?')) return;
    await api(`/api/contacts/${id}/persons/${pid}`, { method: 'DELETE' });
    reload();
  }
  async function doMerge() {
    const dup = allContacts?.items.find((x) => x.id === dupId);
    if (!dup) return;
    if (!confirm(`Fusionner « ${dup.name} » dans « ${finalName || c.name} » ? Tous ses devis, factures, achats et chantiers seront rattachés à cette fiche, puis « ${dup.name} » sera supprimée.`)) return;
    setMergeBusy(true);
    try {
      await api('/api/contacts/merge', { method: 'POST', body: { keepId: id, removeIds: [dupId], name: finalName || undefined } });
      setMerging(false); setDupId(''); setLinksKey((k) => k + 1); reload();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setMergeBusy(false);
    }
  }
  async function removeContact() {
    if (!confirm(`Supprimer définitivement « ${c.name} » ? Cette action est irréversible.`)) return;
    try {
      await api(`/api/contacts/${id}`, { method: 'DELETE' });
      router.push('/app/contacts');
    } catch (e) {
      alert((e as Error).message);
      // la fiche dit à quoi elle est rattachée : on amène l'utilisateur sur cette section
      document.getElementById('contact-links')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  return (
    <>
      {merging && (
        <div className="modal-scrim">
          <div className="modal" style={{ maxWidth: 640, maxHeight: '92vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>Fusionner un doublon dans « {c.name} »</h2><button className="btn ghost" onClick={() => setMerging(false)} aria-label={tr("Fermer")}>✕</button></div>
            <div style={{ padding: '1rem', display: 'grid', gap: '0.8rem' }}>
              <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>La fiche choisie disparaît : ses devis, factures, achats, chantiers et contacts sont rattachés à « {c.name} ». Vous pouvez répéter l’opération pour plusieurs doublons.</p>
              <div className="field"><label>Fiche en doublon</label>
                <ComboBox placeholder="Rechercher une fiche…" value={dupId} onChange={setDupId} options={(allContacts?.items ?? []).filter((x) => x.id !== id).map((x) => ({ value: x.id, label: `${x.name}${x.vat ? ` · ${x.vat}` : ''}${x.city ? ` · ${x.city}` : ''}` }))} />
              </div>
              <div className="field"><label>Nom final de la fiche</label><input className="input" value={finalName} onChange={(e) => setFinalName(e.target.value)} placeholder={c.name} /></div>
              {dupId && !preview && <p className="muted" style={{ margin: 0 }}>Analyse des deux fiches…</p>}
              {preview && (
                <div style={{ display: 'grid', gap: '0.8rem', fontSize: '0.86rem' }}>
                  <div className="card card-pad" style={{ borderLeft: '3px solid var(--ok)' }}>
                    <strong>Fiche conservée : « {c.name} »</strong> · fiche supprimée : « {preview.remove.name} ».<br />
                    <span className="muted">Rien de ce qui est déjà renseigné sur « {c.name} » n’est écrasé : seuls les champs vides sont complétés.</span>
                  </div>
                  {preview.warnings.map((w) => <div key={w} className="card card-pad" style={{ borderLeft: '3px solid var(--warn)' }}>{w}</div>)}
                  <div>
                    <div className="eyebrow" style={{ marginBottom: '0.35rem' }}>Rattachements de « {preview.remove.name} » déplacés vers « {c.name} »</div>
                    {preview.moves.length === 0 ? <span className="muted">Aucun rattachement.</span> : <LinkGroups groups={preview.moves} />}
                  </div>
                  <div>
                    <div className="eyebrow" style={{ marginBottom: '0.35rem' }}>Complété à partir de « {preview.remove.name} »</div>
                    {preview.fill.length === 0 ? <span className="muted">Rien à compléter.</span> : (
                      <ul style={{ margin: 0, paddingLeft: '1.1rem' }}>{preview.fill.map((f) => <li key={f.field}><strong>{f.label}</strong> : {f.value}</li>)}</ul>
                    )}
                  </div>
                  <div>
                    <div className="eyebrow" style={{ marginBottom: '0.35rem' }}>Valeurs différentes : celle de « {c.name} » est gardée</div>
                    {preview.differing.length === 0 ? <span className="muted">Aucun conflit.</span> : (
                      <ul style={{ margin: 0, paddingLeft: '1.1rem' }}>{preview.differing.map((f) => <li key={f.field}><strong>{f.label}</strong> : <span>gardé « {f.keepValue || '—'} »</span> · <span className="muted">perdu « {f.removedValue} »</span></li>)}</ul>
                    )}
                  </div>
                  <p className="muted" style={{ margin: 0 }}>Tu préfères garder l’autre fiche ? Ferme cette fenêtre, ouvre l’autre fiche et fusionne celle-ci dedans.</p>
                </div>
              )}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setMerging(false)}>{tr("Annuler")}</button><button className="btn primary" disabled={!dupId || mergeBusy} onClick={doMerge}>{mergeBusy ? 'Fusion…' : 'Fusionner'}</button></div>
          </div>
        </div>
      )}
      {editing && (
        <FormModal
          title={`Modifier ${c.name}`}
          fields={CONTACT_FIELDS(c.type, pick?.syndics ?? [], pick?.promoters ?? [])}
          initial={{
            name: c.name, ...(c.kind === 'individual' ? splitContactName(c.name) : {}), type: c.type, kind: c.kind, email: c.email, phone: c.phone,
            vat: c.vat, address: c.address, box: c.box, postalCode: c.postalCode, city: c.city, note: c.note, jobTitle: c.jobTitle ?? '',
            buildingId: c.building?.id ?? '', syndicId: c.syndic?.id ?? '', promoterId: c.promoter?.id ?? '', customerNumber: c.customerNumber, onAccount: c.onAccount,
          }}
          onClose={() => setEditing(false)}
          onSubmit={async (v) => { await api(`/api/contacts/${id}`, { method: 'PATCH', body: composeContactPayload(v) }); reload(); }}
        />
      )}
      {memberModal && (
        <FormModal
          title={`Nouveau gestionnaire · ${c.name}`}
          fields={[
            { name: 'firstName', label: 'Prénom', required: true },
            { name: 'lastName', label: 'Nom' },
            { name: 'jobTitle', label: 'Fonction', placeholder: 'Gestionnaire, comptabilité…' },
            { name: 'email', label: 'E-mail' },
            { name: 'phone', label: 'Téléphone' },
          ]}
          initial={{ jobTitle: 'Gestionnaire' }}
          onClose={() => setMemberModal(false)}
          onSubmit={async (v) => {
            await api('/api/contacts', {
              method: 'POST',
              body: { ...composeContactPayload(v), type: 'client', kind: 'individual', ...(c.kind === 'syndic' ? { syndicId: c.syndic?.id } : { promoterId: c.promoter?.id }) },
            });
            setMemberModal(false);
            reload();
          }}
        />
      )}
      {personModal && (
        <FormModal
          title={personModal === 'new' ? 'Nouvelle personne de contact' : 'Modifier la personne de contact'}
          fields={PERSON_FIELDS}
          initial={personModal === 'new' ? {} : (personModal as unknown as Record<string, unknown>)}
          onClose={() => setPersonModal(null)}
          onSubmit={async (v) => {
            const path = personModal === 'new' ? `/api/contacts/${id}/persons` : `/api/contacts/${id}/persons/${(personModal as ContactPerson).id}`;
            await api(path, { method: personModal === 'new' ? 'POST' : 'PATCH', body: v });
            setPersonModal(null);
            reload();
          }}
        />
      )}
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.9rem', flexWrap: 'wrap' }}>
        <Link href="/app/contacts" className="btn ghost">← Contacts</Link>
        <div className="row">
          <button className="btn" onClick={() => setEditing(true)}>{tr("Modifier")}</button>
          <button className="btn" onClick={() => { setFinalName(c.name); setMerging(true); }}>Fusionner un doublon</button>
          <button className="btn" onClick={removeContact}>{tr("Supprimer")}</button>
        </div>
      </div>

      <CommercialPanel contactId={c.id} contactType={c.type} />

      <div className="identity-dossier">
        <div>
        <div className="eyebrow">Contact</div>
        <h1>{c.name}</h1>
        <div className="sub">{c.kind ? CLIENT_KIND_LABEL[c.kind as keyof typeof CLIENT_KIND_LABEL] : c.type === 'supplier' ? tr("Fournisseur") : c.type === 'both' ? 'Client + Fournisseur' : 'Client'}</div>
        </div>
      <PhotoHeader
        basePath={`/api/contacts/${c.id}`}
        photoUrl={c.photoUrl}
        alt={c.name}
        shape="round"
        fallback={c.name.slice(0, 2).toUpperCase()}
        onChange={reload}
      />
      </div>



      {/* bandeau d'identité toujours visible : adresse, téléphone, e-mail (comme Horus) */}
      <div className="contact-band">
        {[[c.address, c.box && `bte ${c.box}`].filter(Boolean).join(', '), [c.postalCode, c.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ') && <span>📍 {[[c.address, c.box && `bte ${c.box}`].filter(Boolean).join(', '), [c.postalCode, c.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ')}</span>}
        {c.phone && <a href={`tel:${c.phone}`}>📞 {c.phone}</a>}
        {c.email && <a href={`mailto:${c.email}`}>✉️ {c.email}</a>}
        {c.vat && <span>{c.kind === 'acp' ? 'BCE' : 'TVA'} {formatVat(c.vat)}</span>}
      </div>

      {tab === 'info' && <div className="info-grid" style={{ marginBottom: '1.4rem' }}>
        <Info label="E-mail" value={c.email ?? '—'} />
        <Info label={tr("Téléphone")} value={c.phone ?? '—'} />
        <Info label={c.kind === 'acp' ? 'N° BCE' : 'TVA'} value={formatVat(c.vat) ?? '—'} />
        <Info label={tr("Adresse")} value={[[c.address, c.box && `bte ${c.box}`].filter(Boolean).join(', '), c.postalCode, c.city].filter(Boolean).join(' ') || '—'} />
        {isSupplier && <Info label="N° de client chez lui" value={c.customerNumber ?? '—'} />}
        {isSupplier && <Info label={tr("Paiement")} value={c.onAccount ? 'En compte' : 'Comptant'} />}
        {c.syndic && <Info label={tr("Syndic")} value={<Link href={`/app/immeubles?syndicId=${c.syndic.id}`}>{c.syndic.name}</Link>} />}
        {c.promoter && <Info label={tr("Promoteur")} value={<Link href={`/app/immeubles?promoterId=${c.promoter.id}`}>{c.promoter.name}</Link>} />}
        {c.building && <Info label="Immeuble / ACP" value={<Link href={`/app/immeubles/${c.building.id}`}>{c.building.name}</Link>} />}
        {isClientLike && (
          <div className="info-cell">
            <div className="k">Accès portail client</div>
            <div className="v">
              {c.user ? (
                <><span className="badge ok">Actif</span> <span className="muted" style={{ fontSize: '0.82rem' }}>{c.user.email}</span></>
              ) : (
                <button className="btn" style={{ marginTop: '0.2rem' }} onClick={grantPortal}>Ouvrir un accès</button>
              )}
            </div>
          </div>
        )}
      </div>}

      {portalInfo && (
        <div className="card card-pad" style={{ marginBottom: '1.4rem', borderLeft: '3px solid var(--ok)' }}>
          <div className="eyebrow">Accès portail créé</div>
          <p style={{ margin: '0.4rem 0 0' }}>
            <strong>{portalInfo.email}</strong> peut se connecter sur <strong>{portalInfo.portal}</strong> (lien magique, sans mot de passe).
          </p>
        </div>
      )}

      {(() => {
        const docs = (clientDocs?.items ?? []).filter((d) => d.kind !== 'quote' && d.number);
        const openDocs = docs.filter((d) => d.kind !== 'credit_note' && ['sent', 'partial', 'overdue'].includes(d.status));
        const supOpen = (c.supplierAccount?.invoices ?? []).filter((i) => i.remaining > 0.01);
        const showClient = isClientLike || docs.length > 0;
        const tabs: [ContactTab, string, number | null][] = [
          ['info', 'Informations', null],
          ...(showClient ? [['worksites', 'Chantiers', c.worksites.length] as [ContactTab, string, number]] : []),
          ...(showClient ? [['client-open', 'Impayés client', openDocs.length] as [ContactTab, string, number], ['client-hist', 'Historique client', docs.length] as [ContactTab, string, number]] : []),
          ...(isSupplier ? [['supplier-open', 'Impayés fournisseur', supOpen.length] as [ContactTab, string, number], ['supplier-hist', 'Historique fournisseur', c.purchases.length] as [ContactTab, string, number]] : []),
          ...(isSupplier && pallets && pallets.moves.length ? [['pallets', 'Palettes', pallets.net] as [ContactTab, string, number]] : []),
        ];
        return (
          <>
            <div className="page-tabs" style={{ marginBottom: '1rem' }}>
              {tabs.map(([k, label, n]) => (
                <button key={k} className={`page-tab${tab === k ? ' active' : ''}`} onClick={() => setTab(k)}>{label}{n ? <> <span className="n">{n}</span></> : null}</button>
              ))}
            </div>
            {tab === 'client-open' && <ClientDocsTable docs={openDocs} open name={c.name} />}
            {tab === 'client-hist' && <ClientDocsTable docs={docs} name={c.name} />}
            {tab === 'pallets' && pallets && <SupplierPallets data={pallets} contactId={id} />}
            {tab === 'supplier-open' && <SupplierOpenTable rows={supOpen} name={c.name} credits={c.supplierAccount?.credits ?? 0} advances={c.supplierAccount?.unallocatedTotal ?? 0} />}
          </>
        );
      })()}

      {tab === 'info' && (<>
      <ContactLinks id={c.id} refreshKey={linksKey} />

      {/* Syndic / promoteur : ses gestionnaires sont des fiches à part entière (recherche, chantiers, accès portail à SES dossiers) */}
      {c.members && (c.kind === 'syndic' || c.kind === 'promoter') && (
        <>
          <div className="section-title">Gestionnaires <span className="hint">{c.members.length}</span>
            <button className="btn" style={{ marginLeft: 'auto', padding: '0.2rem 0.6rem', fontSize: '0.78rem' }} onClick={() => setMemberModal(true)}>+ Ajouter un gestionnaire</button>
          </div>
          {c.members.length === 0 ? (
            <div className="card card-pad muted" style={{ marginBottom: '1.6rem' }}>Aucun gestionnaire. Chacun a sa fiche : on peut le choisir sur un chantier ou un immeuble, et lui ouvrir un accès au portail limité à ses dossiers.</div>
          ) : (
            <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', marginBottom: '1.6rem' }}>
              {c.members.map((m) => (
                <Link key={m.id} href={`/app/contacts/${m.id}`} className="card card-pad" style={{ display: 'block' }}>
                  {m.jobTitle && <div className="eyebrow">{m.jobTitle}</div>}
                  <div style={{ fontWeight: 700, margin: '0.2rem 0' }}>{m.name}</div>
                  {m.phone && <div>{m.phone}</div>}
                  {m.email && <div className="muted" style={{ fontSize: '0.85rem' }}>{m.email}</div>}
                  <div style={{ marginTop: '0.4rem' }}>{m.user ? <span className="badge ok">Accès portail</span> : <span className="badge plain">Pas d’accès portail</span>}</div>
                </Link>
              ))}
            </div>
          )}
        </>
      )}

      {/* Personne : les dossiers où elle intervient (contact du chantier ou de l'immeuble) — ce qu'elle verra sur le portail */}
      {c.personDossiers && c.personDossiers.length > 0 && (
        <>
          <div className="section-title">Ses dossiers <span className="hint">{c.personDossiers.length}</span></div>
          <div className="card card-pad" style={{ marginBottom: '1.6rem', display: 'grid', gap: '0.35rem' }}>
            {c.personDossiers.map((w) => (
              <Link key={w.id} href={`/app/chantiers/${w.id}`} className="row" style={{ justifyContent: 'space-between', gap: '0.6rem' }}>
                <span><strong>{w.ref}</strong> · {w.title}{w.city ? <span className="muted"> · {w.city}</span> : null}</span>
                <span className="muted" style={{ fontSize: '0.8rem' }}>{w.status}</span>
              </Link>
            ))}
          </div>
        </>
      )}

      {!(c.kind === 'syndic' || c.kind === 'promoter') && (<>
      {/* Personnes de contact — utile pour tout type, en particulier les fournisseurs */}
      <div className="section-title"> {tr("Personnes de contact")} <span className="hint">{c.contactPersons.length}</span>
        <button className="btn" style={{ marginLeft: 'auto', padding: '0.2rem 0.6rem', fontSize: '0.78rem' }} onClick={() => setPersonModal('new')}>+ Ajouter</button>
      </div>
      {c.contactPersons.length === 0 ? (
        <div className="card card-pad muted" style={{ marginBottom: '1.6rem' }}>Aucune personne renseignée (commercial, comptabilité, direction…).</div>
      ) : (
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', marginBottom: '1.6rem' }}>
          {c.contactPersons.map((p) => (
            <div key={p.id} className="card card-pad">
              {p.role && <div className="eyebrow">{p.role}</div>}
              <div style={{ fontWeight: 700, margin: '0.2rem 0' }}>{p.name}</div>
              {p.phone && <div><a href={`tel:${p.phone}`}>{p.phone}</a></div>}
              {p.email && <div className="muted" style={{ fontSize: '0.85rem' }}><a href={`mailto:${p.email}`}>{p.email}</a></div>}
              <div className="row" style={{ marginTop: '0.5rem', gap: '0.3rem' }}>
                <button className="btn ghost" style={mini} onClick={() => setPersonModal(p)}>{tr("Modifier")}</button>
                <button className="btn ghost" style={mini} onClick={() => removePerson(p.id)}>✕</button>
              </div>
            </div>
          ))}
        </div>
      )}

      </>)}

      </>)}

      {/* Compte client : facturé, reste à encaisser, et argent reçu SANS facture (acompte à facturer, trop-perçu à rendre) */}
      {(tab === 'client-open' || tab === 'client-hist') && (c.clientAccount.invoicedTtc !== 0 || c.clientAccount.unallocatedTotal > 0) && (
        <>
          <div className="section-title">Compte client</div>
          <div className="kpis" style={{ marginBottom: '1rem' }}>
            <Kpi ic={Wallet} label="Facturé TTC" value={<Money value={c.clientAccount.invoicedTtc} />} sub="Factures moins notes de crédit" />
            <Kpi ic={Euro} label="Reste à encaisser" value={<Money value={c.clientAccount.openTtc} />} sub="Sur les factures ouvertes" warn={c.clientAccount.openTtc > 0.01} />
            <Kpi ic={Scale} label="Reçu sans facture" value={<Money value={c.clientAccount.unallocatedTotal} />} sub="Déjà sur votre compte : à facturer ou à rembourser" warn={c.clientAccount.unallocatedTotal > 0.01} />
            <Kpi
              ic={FileText}
              label={c.clientAccount.balance < 0 ? 'Crédit du client' : 'Solde du compte'}
              value={<Money value={Math.abs(c.clientAccount.balance)} />}
              sub={c.clientAccount.balance < 0 ? 'Vous lui devez (facture à émettre ou remboursement)' : c.clientAccount.balance > 0 ? 'Il vous doit encore' : 'Compte soldé'}
            />
          </div>
          {c.clientAccount.unallocated.length > 0 && (
            <div className="card card-pad" style={{ marginBottom: '1.4rem', borderLeft: '3px solid var(--gold)' }}>
              <div className="eyebrow">Argent reçu sans facture correspondante</div>
              <p className="muted" style={{ margin: '0.3rem 0 0.7rem', fontSize: '0.84rem' }}>
                Ces montants sont déjà sur votre compte. Émettez une facture d’acompte ou rattachez-les à une facture, ou remboursez-les au client.
              </p>
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead><tr><th>{tr("Date")}</th><th>Banque</th><th style={{ textAlign: 'right' }}>Non affecté</th><th style={{ textAlign: 'right' }}>Virement</th><th>Communication</th><th /></tr></thead>
                  <tbody>
                    {c.clientAccount.unallocated.map((u) => (
                      <tr key={u.id}>
                        <td className="tnum">{formatDateBE(u.date)}</td>
                        <td>{u.bank ?? '—'}</td>
                        <td style={{ textAlign: 'right' }}><strong><Money value={u.remaining} /></strong></td>
                        <td style={{ textAlign: 'right' }}><Money value={u.amount} /></td>
                        <td style={{ fontSize: '0.78rem', maxWidth: 420 }} title={u.description}>{u.description.length > 140 ? `${u.description.slice(0, 140)}…` : u.description}</td>
                        <td><Link className="btn ghost" style={mini} href={`/app/finances/banque?q=${encodeURIComponent((u.description || '').slice(0, 30))}`}>Voir la ligne</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* Achats — fournisseurs uniquement */}
      {isSupplier && tab === 'supplier-hist' && (
        <>
          <div className="section-title">Achats chez ce fournisseur</div>
          <div className="kpis" style={{ marginBottom: '1rem' }}>
            <Kpi ic={Wallet} label="Total HT" value={<Money value={c.purchaseSummary.ht} />} sub="Hors TVA" />
            <Kpi ic={Euro} label="Total TTC" value={<Money value={c.purchaseSummary.ttc} />} sub={`dont ${formatEur(c.purchaseSummary.ttc - c.purchaseSummary.ht)} de TVA`} />
            <Kpi
              ic={Scale}
              label={c.purchaseSummary.balance < 0 ? 'Avoir en votre faveur' : 'Solde du compte'}
              value={<Money value={Math.abs(c.purchaseSummary.balance)} />}
              sub={c.purchaseSummary.balance < 0 ? 'Ce fournisseur vous doit' : c.purchaseSummary.balance > 0 ? 'À régler' : 'Compte soldé'}
              warn={c.purchaseSummary.balance > 0}
            />
            <Kpi ic={FileText} label={tr("Factures")} value={c.purchaseSummary.count} sub="Achats enregistrés" />
          </div>
          {c.supplierAccount && <div className="kpis" style={{ marginBottom: '1rem' }}>
            <Kpi ic={FileText} label="Reste à payer" value={<Money value={Math.max(0, c.supplierAccount.balance ?? c.supplierAccount.openTtc)} />} sub={(c.supplierAccount.credits ?? 0) + c.supplierAccount.unallocatedTotal > 0.01 ? `factures ouvertes ${formatEur(c.supplierAccount.openTtc)} − crédits ${formatEur((c.supplierAccount.credits ?? 0) + c.supplierAccount.unallocatedTotal)}` : 'Factures ouvertes'} />
            <Kpi ic={Wallet} label="Acomptes disponibles" value={<Money value={c.supplierAccount.unallocatedTotal} />} sub="Paiements à répartir sur les factures" />
            <Kpi ic={Scale} label="Échu à payer" value={<Money value={c.supplierAccount.overdueNet ?? c.supplierAccount.overdue} />} warn={(c.supplierAccount.overdueNet ?? c.supplierAccount.overdue) > 0} sub={(c.supplierAccount.overdueNet ?? c.supplierAccount.overdue) < c.supplierAccount.overdue - 0.01 ? `factures échues ${formatEur(c.supplierAccount.overdue)}, notes de crédit déduites` : undefined} />
          </div>}
          <div className="row" style={{ marginBottom: '1rem' }}><Link className="btn" href="/app/finances/fournisseurs">Gérer les comptes fournisseurs</Link></div>
          <CollapsibleSection
            title="Historique des achats"
            summary={`${c.purchases.length} ligne${c.purchases.length > 1 ? 's' : ''}`}
          >
            {c.purchases.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>Aucune facture d’achat enregistrée pour ce fournisseur.</p>
            ) : (
              <>
                <div className="tbl-wrap">
                  <table className="tbl">
                    <thead>
                      <tr>
                        <SortTh k="date" sort={purchaseSort}>{tr("Date")}</SortTh>
                        <SortTh k="docNumber" sort={purchaseSort}>N°</SortTh>
                        <SortTh k="worksite" sort={purchaseSort}>{tr("Chantier")}</SortTh>
                        <SortTh k="category" sort={purchaseSort}>{tr("Catégorie")}</SortTh>
                        <SortTh k="ht" sort={purchaseSort} align="right">HT</SortTh>
                        <SortTh k="ttc" sort={purchaseSort} align="right">TTC</SortTh>
                        <SortTh k="status" sort={purchaseSort}>Statut</SortTh>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {purchaseSort.rows.slice(0, purchasesShown).map((p) => (
                        <tr key={p.id}>
                          <td className="tnum">{formatDateBE(p.date)}</td>
                          <td className="mono" style={{ fontSize: '0.82rem' }}>{p.docNumber ?? '—'}{p.direction === 'credit_note' && <span className="badge warn" style={{ marginLeft: 6 }}>NC</span>}</td>
                          <td>{p.worksite ? `${p.worksite.ref} · ${p.worksite.title}` : '—'}</td>
                          <td>{p.categoryRaw ?? '—'}</td>
                          <td style={{ textAlign: 'right' }}><Money value={p.ht} /></td>
                          <td style={{ textAlign: 'right' }}><Money value={p.ttc ?? p.ht} /></td>
                          <td>
                            {(() => { const partial = !p.paid && p.direction !== 'credit_note' && (p.paidAmount ?? 0) > 0.01; return (<>
                              <span className={`badge ${p.paid ? 'ok' : 'warn'}`}>{p.paid ? tr("Payé") : partial ? tr("Partiellement payé") : tr("Non payé")}</span>
                              {partial && <div className="muted" style={{ fontSize: '0.76rem', marginTop: 3 }}>Payé : <Money value={p.paidAmount ?? 0} /><br />Reste : <Money value={p.remainingAmount ?? 0} /></div>}
                            </>); })()}
                          </td>
                          <td>{p.hasPdf && <button className="btn ghost" style={mini} onClick={() => viewPurchasePdf(p.id)}>📎</button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {purchaseSort.rows.length > purchasesShown && (
                  <button className="btn" style={{ marginTop: '0.7rem' }} onClick={() => setPurchasesShown((n) => n + PAGE)}>
                    Charger la suite ({purchaseSort.rows.length - purchasesShown} restantes)
                  </button>
                )}
              </>
            )}
          </CollapsibleSection>

          {c.purchaseBalance.length > 0 && (
            <CollapsibleSection
              title="Solde du compte"
              hint="factures non soldées et notes de crédit"
              summary={<Money value={c.purchaseSummary.balance} />}
            >
              <p className="muted" style={{ marginTop: 0, fontSize: '0.82rem' }}>
                Utile quand vous êtes en compte chez ce fournisseur (paiement différé, pas à l’enlèvement) : les notes de crédit viennent en déduction des factures ouvertes.
              </p>
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <SortTh k="date" sort={balanceSort}>{tr("Date")}</SortTh>
                      <SortTh k="docNumber" sort={balanceSort}>N°</SortTh>
                      <SortTh k="debit" sort={balanceSort} align="right">Débit</SortTh>
                      <SortTh k="credit" sort={balanceSort} align="right">Crédit</SortTh>
                      <SortTh k="balance" sort={balanceSort} align="right">Solde</SortTh>
                    </tr>
                  </thead>
                  <tbody>
                    {balanceSort.rows.slice(0, balanceShown).map((b) => (
                      <tr key={b.id}>
                        <td className="tnum">{formatDateBE(b.date)}</td>
                        <td className="mono" style={{ fontSize: '0.82rem' }}>{b.docNumber ?? '—'}{b.direction === 'credit_note' && <span className="badge warn" style={{ marginLeft: 6 }}>NC</span>}</td>
                        <td style={{ textAlign: 'right' }}>{b.ttc > 0 ? <Money value={b.ttc} /> : '—'}</td>
                        <td style={{ textAlign: 'right' }}>{b.ttc < 0 ? <Money value={-b.ttc} /> : '—'}</td>
                        <td style={{ textAlign: 'right' }} className="tnum"><strong><Money value={b.balance} /></strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {balanceSort.rows.length > balanceShown && (
                <button className="btn" style={{ marginTop: '0.7rem' }} onClick={() => setBalanceShown((n) => n + PAGE)}>
                  Charger la suite ({balanceSort.rows.length - balanceShown} restantes)
                </button>
              )}
            </CollapsibleSection>
          )}
        </>
      )}

      {tab === 'worksites' && (
        <section>
          <h2 style={{ marginBottom: '0.7rem' }}>{tr("Chantiers (")}{c.worksites.length})</h2>
          {c.worksites.length === 0 ? (
            <div className="card card-pad muted">Aucun chantier.</div>
          ) : (
            <div className="tbl-wrap">
              <table className="tbl">
                <thead><tr><th>Réf</th><th>{tr("Chantier")}</th><th>Statut</th><th style={{ textAlign: 'right' }}>Devisé</th></tr></thead>
                <tbody>
                  {c.worksites.map((w) => (
                    <tr key={w.id}>
                      <td className="mono">{w.ref}</td>
                      <td><Link href={`/app/chantiers/${w.id}`}>{w.title}</Link></td>
                      <td><StatusBadge status={w.status} /></td>
                      <td style={{ textAlign: 'right' }}><Money value={w.quotedHt} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}

const mini: React.CSSProperties = { padding: '0.15rem 0.45rem', fontSize: '0.75rem', minWidth: 0 };

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="info-cell">
      <div className="k">{label}</div>
      <div className="v">{value}</div>
    </div>
  );
}
