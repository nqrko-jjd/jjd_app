'use client';
import { tr } from '@/lib/ui-language';
import { SkeletonRows, ErrorState, EmptyState } from '@/components/States';
import { PeppolStatus } from '@/components/PeppolStatus';
import { FileText } from 'lucide-react';
import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useApi } from '@/lib/use-api';
import { useAuth } from '@/lib/auth';
import { api, apiBlobUrl, apiUpload } from '@/lib/api';
import { PageHead, Money, formatEur, formatDateBE } from '@/lib/ui';
import { DocStatusBadge, DOC_KIND_LABEL } from '@/lib/doc-ui';
import { ContextMenu, useContextMenu, openActions, type MenuItem } from '@/components/ContextMenu';
import { PaginationBar } from '@/components/PaginationBar';
import { DocumentWorksiteModal } from '@/components/DocumentWorksiteModal';
import { CreditLinkModal } from '@/components/CreditLinkModal';
import { rowNav } from '@/lib/rowNav';
import { DOC_STATUS_LABEL } from '@jjd/shared';

interface Row {
  id: string; kind: string; number: string | null; draftRef: string | null; status: string;
  title: string | null; issuedOn: string | null; dueOn: string | null; totalTtc: number; paidAmount: number;
  paidOn: string | null; createdAt: string; billedPct?: number; billedHt?: number;
  originalPdf: string | null; source: string | null;
  peppolId: string | null; peppolStatus: string | null;
  worksite: { id: string; ref: string; title: string } | null; contact: { id: string; name: string } | null;
  parent?: { id: string; kind: string; number: string | null } | null; // facture annulée (sur une note de crédit)
  children?: { id: string; number: string | null; totalTtc: number; lockedAt: string | null }[]; // notes de crédit rattachées (sur une facture)
}

const TABS: { key: string; label: string; kind?: string; scope?: string }[] = [
  { key: 'quotes', label: 'Devis', kind: 'quote' },
  { key: 'invoices', label: 'Factures', kind: 'invoice' },
  { key: 'credit', label: 'Notes de crédit', kind: 'credit_note' },
  { key: 'drafts', label: 'Brouillons', scope: 'drafts' },
];

const SORTS: { key: string; label: string }[] = [
  { key: '', label: 'Trier : plus récents' },
  { key: 'number_desc', label: 'N° (décroissant)' },
  { key: 'number_asc', label: 'N° (croissant)' },
  { key: 'contact_asc', label: 'Client (A→Z)' },
  { key: 'worksite_asc', label: 'Chantier (A→Z)' },
  { key: 'dueOn_asc', label: 'Échéance (proche d’abord)' },
  { key: 'paidOn_desc', label: 'Date de paiement (récent d’abord)' },
  { key: 'paidOn_asc', label: 'Date de paiement (ancien d’abord)' },
  { key: 'totalTtc_desc', label: 'Montant (élevé d’abord)' },
  { key: 'totalTtc_asc', label: 'Montant (faible d’abord)' },
];

export default function DocumentsPage() {
  return (
    <Suspense fallback={<SkeletonRows />}>
      <DocumentsInner />
    </Suspense>
  );
}

const STATUS_BY_KIND: Record<string, string[]> = {
  quote: ['draft', 'sent', 'accepted', 'declined', 'expired'],
  invoice: ['draft', 'sent', 'partial', 'paid', 'overdue', 'credited'],
  credit_note: ['draft', 'sent', 'paid'],
};

function DocumentsInner() {
  const router = useRouter();
  // la commerciale ne voit que les devis : pas de factures, notes de crédit ni chiffres d'encaissement
  const isSales = useAuth().user?.role === 'sales';
  const tabs = isSales ? TABS.filter((t) => t.key === 'quotes') : TABS;
  const sp = useSearchParams();
  const initialTab = TABS.find((t) => t.kind === sp.get('kind'))?.key ?? 'quotes';
  const [tab, setTab] = useState(initialTab);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState(sp.get('statut') ?? '');
  const [sort, setSort] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [importing, setImporting] = useState(false);
  const [linkDocument, setLinkDocument] = useState<Row | null>(null);
  const [creditLink, setCreditLink] = useState<Row | null>(null);
  const [linkNotice, setLinkNotice] = useState('');
  const [pendingImport, setPendingImport] = useState<File | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const active = TABS.find((t) => t.key === tab)!;

  // revient à la 1ère page à chaque changement de filtre/onglet
  useEffect(() => { setPage(1); }, [tab, status, q, sort]);

  const params = new URLSearchParams();
  const dashboard = sp.get('dashboard') || '';
  const dashboardLabels: Record<string, string> = { invoiced: 'Facturé ce mois', collected: 'Encaissé ce mois', overdue: 'Factures clients en retard', receivable: 'Factures restant à encaisser', quotes: 'Devis envoyés en attente' };
  if (dashboardLabels[dashboard]) params.set('dashboard', dashboard);
  const worksiteId = sp.get('worksiteId');
  if (worksiteId) params.set('worksiteId', worksiteId);
  if (active.kind) params.set('kind', active.kind);
  if (active.scope) params.set('scope', active.scope);
  if (status && active.kind) params.set('status', status);
  if (q) params.set('q', q);
  if (sort) {
    const [sortKey, sortDir] = sort.split('_');
    params.set('sort', sortKey);
    params.set('dir', sortDir);
  }
  params.set('page', String(page));
  params.set('pageSize', String(pageSize));
  const { data, loading, error, reload } = useApi<{ items: Row[]; page: number; pageSize: number; totalPages: number; totalCount: number }>(`/api/documents?${params}`);
  const { data: dash } = useApi<{ kpis: { invoicedMonth: number; receivableAmount: number; overdueAmount: number; quotesPendingAmount: number } }>(isSales ? null : '/api/dashboard');
  const ctx = useContextMenu<Row>();
  const statusOptions = active.kind ? (STATUS_BY_KIND[active.kind] ?? []) : [];

  async function post(url: string, body: Record<string, unknown>, navigate = false) {
    const r = await api<{ document?: { id: string } }>(url, { method: 'POST', body });
    if (navigate && r.document) router.push(`/app/documents/${r.document.id}`);
    else reload();
  }

  function rowMenu(d: Row): MenuItem[] {
    const isQuote = d.kind === 'quote';
    const isInvoice = d.kind === 'invoice' || d.kind === 'deposit_invoice' || d.kind === 'credit_note';
    return [
      ...openActions(`/app/documents/${d.id}`, (h) => router.push(h)),
      'separator',
      { label: d.worksite ? 'Changer le chantier lié' : 'Lier à un chantier', onClick: () => { setLinkNotice(''); setLinkDocument(d); } },
      ...(d.kind === 'credit_note' && d.status !== 'draft'
        ? [
            { label: d.parent ? 'Changer la facture annulée…' : 'Lier à une facture…', onClick: () => { setLinkNotice(''); setCreditLink(d); } },
            ...(d.parent ? [{ label: 'Délier de la facture', onClick: async () => { if (!window.confirm(`Retirer le rattachement de ${d.number ?? 'cette note'} à ${d.parent!.number ?? 'sa facture'} ?`)) return; await api(`/api/documents/${d.id}`, { method: 'PATCH', body: { parentId: null } }); setLinkNotice('Rattachement retiré.'); reload(); } }] : []),
          ]
        : []),
      ...((d.kind === 'invoice' || d.kind === 'deposit_invoice') && d.status !== 'draft'
        ? [{ label: 'Lier une note de crédit…', onClick: () => { setLinkNotice(''); setCreditLink(d); } }]
        : []),
      'separator',
      { label: 'Dupliquer', onClick: () => post(`/api/documents/${d.id}/duplicate`, {}, true) },
      ...(d.kind !== 'quote' ? [{ label: 'Dupliquer en devis', onClick: () => post(`/api/documents/${d.id}/duplicate`, { kind: 'quote' }, true) }] : []),
      ...(d.kind !== 'invoice' && !isSales ? [{ label: 'Dupliquer en facture', onClick: () => post(`/api/documents/${d.id}/duplicate`, { kind: 'invoice' }, true) }] : []),
      // une note de crédit sur une facture ÉMISE se fait depuis la facture (« Note de crédit… ») : lien, montant partiel, plafond
      ...(d.kind === 'quote' && !isSales ? [{ label: 'Dupliquer en note de crédit libre', onClick: () => post(`/api/documents/${d.id}/duplicate`, { kind: 'credit_note' }, true) }] : []),
      ...(isQuote && !isSales ? [{ label: 'Convertir en facture', onClick: () => post(`/api/documents/${d.id}/convert`, {}, true) }] : []),
      ...(isQuote && !isSales ? [{ label: 'Cahier des charges', onClick: async () => { try { const r = await api<{ cdc: { id: string } }>(`/api/cdc/from-quote/${d.id}`, { method: 'POST', body: {} }); router.push(`/app/cdc/${r.cdc.id}`); } catch (e) { alert((e as Error).message); } } }] : []),
      ...(isQuote ? [{ label: 'Facture d’acompte (%)…', onClick: () => router.push(`/app/documents/${d.id}?acompte=1`) }] : []),
      ...(isQuote && d.status === 'sent'
        ? [
            { label: 'Marquer accepté', onClick: () => post(`/api/documents/${d.id}/status`, { status: 'accepted' }) },
            { label: 'Marquer refusé', onClick: () => post(`/api/documents/${d.id}/status`, { status: 'declined' }) },
          ]
        : []),
      ...(isInvoice && d.status !== 'paid'
        ? [{ label: 'Marquer payée', onClick: () => post(`/api/documents/${d.id}/mark-paid`, {}) }]
        : []),
      ...(d.status === 'draft'
        ? [
            'separator' as const,
            {
              label: 'Supprimer le brouillon',
              danger: true,
              onClick: async () => { await api(`/api/documents/${d.id}`, { method: 'DELETE' }); reload(); },
            },
          ]
        : []),
    ];
  }
  async function create(kind: string) {
    setBusy(true);
    try {
      const { document } = await api<{ document: { id: string } }>('/api/documents', { method: 'POST', body: { kind, ...(worksiteId ? { worksiteId } : {}), ...(sp.get('billingContactId') ? { contactId: sp.get('billingContactId') } : {}) } });
      router.push(`/app/documents/${document.id}`);
    } finally {
      setBusy(false);
    }
  }

  async function importFile(file: File, kind: string) {
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append('kind', kind);
      fd.append('file', file);
      const r = await apiUpload<{
        document: { id: string };
        extraction: {
          contactName: string | null; contactConfidence: 'vat' | 'name' | null;
          worksiteRef: string | null; otherWorksiteRefs: string[]; totalTtc: number | null; textExtracted: boolean;
        };
      }>('/api/documents/import', fd);
      const ex = r.extraction;
      const lines: string[] = [];
      if (!ex.textExtracted) {
        lines.push('PDF sans texte lisible (scan/photo) — à compléter à la main.');
      } else {
        lines.push(ex.contactName ? `Client détecté : ${ex.contactName}${ex.contactConfidence === 'name' ? ' (à vérifier)' : ''}` : 'Client non détecté — à sélectionner sur la fiche.');
        if (ex.worksiteRef) lines.push(`Chantier détecté : ${ex.worksiteRef}`);
        if (ex.otherWorksiteRefs.length) lines.push(`Autres chantiers cités dans le document (non préremplis) : ${ex.otherWorksiteRefs.join(', ')}`);
        lines.push(ex.totalTtc != null ? `Montant détecté : ${ex.totalTtc.toFixed(2)} € TTC (à vérifier)` : 'Montant non détecté — à saisir à la main.');
      }
      alert(lines.join('\n'));
      router.push(`/app/documents/${r.document.id}`);
    } catch (e) {
      alert(`Échec de l’import : ${(e as Error).message}`);
    } finally {
      setImporting(false);
    }
  }

  function toggleSelected(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function toggleAll() {
    const rows = data?.items ?? [];
    setSelected((s) => (s.size === rows.length ? new Set() : new Set(rows.map((d) => d.id))));
  }
  async function exportZip() {
    if (!selected.size) return;
    setExporting(true);
    try {
      const url = await apiBlobUrl(`/api/documents/export.zip?ids=${[...selected].join(',')}`);
      const a = document.createElement('a');
      a.href = url;
      a.download = `documents-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
    } catch (e) {
      alert(`Échec de l’export : ${(e as Error).message}`);
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      {ctx.menu && <ContextMenu x={ctx.menu.x} y={ctx.menu.y} items={rowMenu(ctx.menu.row)} onClose={ctx.close} />}
      {linkDocument && <DocumentWorksiteModal
        document={linkDocument}
        onClose={() => setLinkDocument(null)}
        onLinked={(name) => { setLinkNotice(`${linkDocument.number ?? linkDocument.draftRef ?? 'Document'} lié à ${name}.`); reload(); }}
      />}
      {creditLink && <CreditLinkModal
        subject={{ id: creditLink.id, kind: creditLink.kind, number: creditLink.number, draftRef: creditLink.draftRef, totalTtc: creditLink.totalTtc, contact: creditLink.contact }}
        onClose={() => setCreditLink(null)}
        onLinked={(m) => { setLinkNotice(m); reload(); }}
      />}
      {linkNotice && <div className="worksite-context-banner" role="status"><span>{linkNotice}</span><button className="btn ghost" onClick={() => setLinkNotice('')} aria-label="Fermer la confirmation">✕</button></div>}
      <PageHead
        eyebrow="Facturation"
        title={tr("Devis & factures")}
        sub={data ? `${data.totalCount} document${data.totalCount > 1 ? 's' : ''} · page ${data.page}/${data.totalPages} · clic droit pour les actions rapides` : 'Création, émission, suivi des paiements'}
        action={
          <div className="row">
            {selected.size > 0 && (
              <button className="btn" disabled={exporting} onClick={exportZip} title="PDF de chaque document sélectionné, dans un seul .zip">
                📦 Exporter {selected.size} document{selected.size > 1 ? 's' : ''} (zip)
              </button>
            )}
            <input
              ref={importInputRef}
              type="file"
              accept="application/pdf"
              hidden
              onChange={(e) => { const f = e.target.files?.[0]; if (f) setPendingImport(f); e.target.value = ''; }}
            />
            {!isSales && <button className="btn" disabled={importing} onClick={() => importInputRef.current?.click()} title="Importer un PDF externe — client, chantier et montant pré-remplis quand c’est possible">
              {importing ? 'Import…' : '⬆ Importer un PDF'}
            </button>}
            <button className={isSales ? 'btn primary' : 'btn'} disabled={busy} onClick={() => create('quote')}>+ Devis</button>
            {!isSales && <button className="btn primary" disabled={busy} onClick={() => create('invoice')}>+ Facture</button>}
          </div>
        }
      />

      {pendingImport && (
        <div className="modal-scrim">
          <div className="modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Que veux-tu importer ?</h2>
              <button type="button" className="btn ghost" onClick={() => setPendingImport(null)} aria-label={tr("Fermer")}>✕</button>
            </div>
            <div style={{ padding: '1rem', display: 'grid', gap: '0.6rem' }}>
              <div className="muted" style={{ fontSize: '0.85rem', overflowWrap: 'anywhere' }}>{pendingImport.name}</div>
              {([['quote', 'Un devis'], ['invoice', 'Une facture'], ['deposit_invoice', 'Une facture d’acompte'], ['credit_note', 'Une note de crédit']] as const).map(([k, label]) => (
                <button key={k} type="button" className="btn" onClick={() => { const f = pendingImport; setPendingImport(null); importFile(f, k); }}>{label}</button>
              ))}
              <button type="button" className="btn ghost" onClick={() => { const f = pendingImport; setPendingImport(null); importFile(f, ''); }}>Laisser l’appli deviner</button>
            </div>
          </div>
        </div>
      )}

      {dashboardLabels[dashboard] && <div className="worksite-context-banner"><span><strong>{dashboardLabels[dashboard]}</strong>{dashboard === 'collected' && <small style={{display:'block'}}>Définition actuelle : factures émises ce mois et marquées payées, hors encaissements partiels.</small>}</span><Link href="/app" className="btn ghost">Retour au dashboard</Link><Link href={`/app/documents?kind=${active.kind || 'invoice'}`} className="btn ghost">Retirer le filtre</Link></div>}
      {worksiteId && <div className="worksite-context-banner"><span>Documents filtrés pour ce chantier</span><Link href={`/app/chantiers/${encodeURIComponent(worksiteId)}`} className="btn ghost">Retour au chantier</Link><Link href="/app/documents" className="btn ghost">Tous les documents</Link></div>}
      {dash && !worksiteId && (active.kind === 'quote' || active.kind === 'invoice') && (
        <div className="panel doc-stats" style={{ marginBottom: '1rem' }}>
          {active.kind === 'quote' && (
            <>
              <div className="doc-stat"><span className="label">Devis en attente</span><span className="value">{formatEur(dash.kpis.quotesPendingAmount)}</span></div>
              <div className="doc-stat"><span className="label">Facturé ce mois</span><span className="value">{formatEur(dash.kpis.invoicedMonth)}</span></div>
            </>
          )}
          {active.kind === 'invoice' && (
            <>
              <div className="doc-stat"><span className="label">Facturé ce mois</span><span className="value">{formatEur(dash.kpis.invoicedMonth)}</span></div>
              <div className="doc-stat"><span className="label">À encaisser</span><span className="value">{formatEur(dash.kpis.receivableAmount)}</span></div>
              <div className="doc-stat"><span className="label">{tr("En retard")}</span><span className="value crit">{formatEur(dash.kpis.overdueAmount)}</span></div>
            </>
          )}
        </div>
      )}

      <div className="row list-filters" style={{ marginBottom: '1rem', gap: '0.4rem', flexWrap: 'wrap' }}>
        <div className="seg">
          {tabs.map((t) => (
            <button key={t.key} className={tab === t.key ? 'on' : ''} onClick={() => { setTab(t.key); setStatus(''); setSelected(new Set()); if (dashboard) router.push(`/app/documents${t.kind ? `?kind=${t.kind}` : ''}`); }}>
              {t.label}{tab === t.key && data ? ` · ${data.totalCount}` : ''}
            </button>
          ))}
        </div>
        {statusOptions.length > 0 && (
          <select className="select" style={{ maxWidth: 180 }} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Tous les statuts</option>
            {statusOptions.map((s) => (
              <option key={s} value={s}>{DOC_STATUS_LABEL[s] ?? s}</option>
            ))}
          </select>
        )}
        <select className="select" style={{ maxWidth: 220 }} value={sort} onChange={(e) => setSort(e.target.value)}>
          {SORTS.map((s) => (
            <option key={s.key} value={s.key}>{s.label}</option>
          ))}
        </select>
        <input
          className="input"
          style={{ maxWidth: 240, marginLeft: 'auto' }}
          placeholder="N°, client, chantier…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {data && data.items.length > 0 && (
          <button type="button" className="btn" onClick={toggleAll}>
            {selected.size === data.items.length ? 'Tout désélectionner' : 'Tout sélectionner'}
          </button>
        )}
      </div>

      {loading && <SkeletonRows />}

      {error && !loading && <ErrorState message={error} onRetry={reload} />}
      {data && data.items.length === 0 && <EmptyState
          icon={FileText}
          title="Aucun document"
          text="Aucun devis ni facture ne correspond à ce filtre. Créez-en un, ou importez un PDF existant : client, chantier et montant sont pré-remplis quand c’est possible."
          action={<button className="btn primary" disabled={busy} onClick={() => create('invoice')}>+ Facture</button>}
          secondary={<button className="btn" disabled={busy} onClick={() => create('quote')}>+ Devis</button>}
        />}
      {data && data.items.length > 0 && (
        <div className="panel doc-list">
          {data.items.map((d) => (
            <div
              key={d.id}
              className={`doc-item${ctx.menu?.row.id === d.id ? ' ctx-target' : ''}`}
              onClick={rowNav(`/app/documents/${d.id}`, (h) => router.push(h))}
              onContextMenu={(e) => ctx.open(e, d)}
            >
              <input
                type="checkbox"
                className="doc-item-check"
                checked={selected.has(d.id)}
                onChange={() => toggleSelected(d.id)}
                onClick={(e) => e.stopPropagation()}
                aria-label="Sélectionner"
              />
              <div className="doc-item-body">
                <div className="doc-item-top" style={{ flexWrap: 'wrap' }}>
                  <Link href={`/app/documents/${d.id}`} className="mono doc-item-num" style={{ whiteSpace: 'nowrap' }}>{d.number ?? d.draftRef ?? '—'}</Link>
                  {d.originalPdf && <span title="PDF d’origine disponible">📄</span>}
                  {!d.number && <span className="badge plain">{DOC_KIND_LABEL[d.kind]}</span>}
                  {d.worksite
                    ? <span className="chip" style={{ whiteSpace: 'nowrap' }} title="Chantier lié">🏗 {d.worksite.ref}</span>
                    : <span className="chip" style={{ color: 'var(--ink-3)', borderStyle: 'dashed' }} title="Aucun chantier lié">Sans chantier</span>}
                  {d.kind === 'credit_note' && (d.parent
                    ? <Link href={`/app/documents/${d.parent.id}`} onClick={(e) => e.stopPropagation()} className="chip" style={{ whiteSpace: 'nowrap', borderColor: 'var(--primary)', color: 'var(--primary)' }} title="Facture annulée par cette note de crédit">↩ annule {d.parent.number ?? 'facture'}</Link>
                    : <span className="chip" style={{ whiteSpace: 'nowrap', color: 'var(--warn)', borderStyle: 'dashed', borderColor: 'var(--warn)' }} title="Clic droit → Lier à une facture">⚠ non liée à une facture</span>)}
                  {(d.kind === 'invoice' || d.kind === 'deposit_invoice') && (d.children ?? []).map((c) => (
                    <Link key={c.id} href={`/app/documents/${c.id}`} onClick={(e) => e.stopPropagation()} className="chip" style={{ whiteSpace: 'nowrap', borderColor: 'var(--primary)', color: 'var(--primary)' }} title="Note de crédit rattachée à cette facture">NC {c.number ?? '—'} · −{formatEur(Math.abs(c.totalTtc))}{c.lockedAt ? '' : ' (brouillon)'}</Link>
                  ))}
                  {d.source === 'ai-draft' && <span className="badge warn" title="Créé par l'assistant IA — à vérifier avant validation">✨ IA</span>}
                  <PeppolStatus peppolId={d.peppolId} peppolStatus={d.peppolStatus} compact href={`/app/documents/${d.id}#document-delivery`} />
                  {d.kind === 'quote' && (d.billedPct ?? 0) > 0
                    ? <span className={`badge ${d.status === 'accepted' ? 'ok' : 'primary'}`} title={`${d.billedPct} % facturé (${formatEur(d.billedHt ?? 0)} HT)`} style={{ backgroundImage: `linear-gradient(90deg, ${d.status === 'accepted' ? 'rgba(47,143,91,0.55)' : 'rgba(61,127,196,0.5)'} ${d.billedPct}%, transparent ${d.billedPct}%)` }}>{DOC_STATUS_LABEL[d.status] ?? d.status}</span>
                    : <DocStatusBadge status={d.status} kind={d.kind} parentId={d.parent?.id} />}
                  {(d.status === 'paid' || d.status === 'partial') && d.paidOn && (
                    <span className="muted" style={{ fontSize: '0.76rem' }}>le {formatDateBE(d.paidOn)}</span>
                  )}
                  {(d.kind === 'invoice' || d.kind === 'deposit_invoice') && !['paid', 'credited', 'draft'].includes(d.status) && d.paidAmount > 0.01 && d.totalTtc - d.paidAmount > 0.01 && (
                    <span className="badge warn" title="Paiement partiel reçu" style={{ whiteSpace: 'nowrap' }}>payé {formatEur(d.paidAmount)} · reste {formatEur(d.totalTtc - d.paidAmount)}</span>
                  )}
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginLeft: 'auto', flexShrink: 0 }}>
                  <span className="doc-item-amount"><Money value={d.totalTtc} /></span>
                  <button
                    type="button"
                    className="doc-item-more"
                    onClick={(e) => ctx.open(e, d)}
                    aria-label="Actions"
                    title="Actions"
                  >
                    …
                  </button>
                  </span>
                </div>
                <div className="doc-item-title">{d.title || DOC_KIND_LABEL[d.kind]}</div>
                <div className="doc-item-meta">
                  <span>{d.contact?.name || '—'}</span>
                  <span>Créée le {formatDateBE(d.createdAt)} · Échéance : {d.dueOn ? formatDateBE(d.dueOn) : '—'}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {data && (
        <PaginationBar page={data.page} totalPages={data.totalPages} pageSize={pageSize} onPage={setPage} onPageSize={(s) => { setPageSize(s); setPage(1); }} />
      )}
    </>
  );
}
