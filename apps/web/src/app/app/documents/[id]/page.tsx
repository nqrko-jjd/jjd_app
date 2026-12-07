'use client';
import { tr } from '@/lib/ui-language';
import { SkeletonRows } from '@/components/States';
import { use, useEffect, useMemo, useState, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, apiDownload, apiUpload } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useAuth } from '@/lib/auth';
import { formatEur, formatDateBE } from '@/lib/ui';
import { DocStatusBadge, DOC_KIND_LABEL, addressLines, clientIdLabel, type DocFull, type DocLine } from '@/lib/doc-ui';
import { ContactPicker } from '@/components/ContactPicker';
import { AssigneePicker } from '@/components/AssigneePicker';
import { WorksitePicker, type WsPickerOption } from '@/components/WorksitePicker';
import { DocumentDelivery } from '@/components/DocumentDelivery';
import { CreditNoteModal } from '@/components/CreditNoteModal';
import { CreditLinkCard } from '@/components/CreditLinkModal';
import { DepositModal } from '@/components/DepositModal';
import { InvoiceWizardModal } from '@/components/InvoiceWizardModal';
import { IssueModal } from '@/components/IssueModal';
import { DepositPlanEditor, type PlanItem } from '@/components/DepositPlanEditor';
import { RichText } from '@/components/RichText';
import { QuotePlanModal } from '@/components/QuotePlanModal';
import { aiNote, setFlash, AI_WAIT, type AiInfo } from '@/lib/ai-flash';
import { ChevronDown, MoreHorizontal, CalendarDays, ListChecks, ShoppingCart, BookOpen, Send, Save, Eye } from 'lucide-react';
import { computeDocTotals, computeMargin, VAT_RATES } from '@jjd/shared';

/** Un <br> ou une balise vide compte comme "rien" — l'utilisateur n'a en réalité rien tapé. */

const hasLineText = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;|&#xA0;/gi, ' ').replace(/[\u200B-\u200D\uFEFF]/g, '').trim().length > 0;

type Picker = {
  clients: { id: string; name: string }[];
  worksites: { id: string; name: string; clientId: string | null; city?: string | null }[];
  people: { id: string; name: string }[];
};

const UNIT_OPTIONS: { value: string; label: string }[] = [
  { value: 'forfait', label: 'Forfait' }, { value: 'u', label: 'u' }, { value: 'm²', label: 'm²' },
  { value: 'm³', label: 'm³' }, { value: 'ml', label: 'ml' }, { value: 'm', label: 'm' },
  { value: 'h', label: 'h' }, { value: 'jour', label: 'Jour' }, { value: 'kg', label: 'kg' },
  { value: 'L', label: 'L' }, { value: 'lot', label: 'Lot' }, { value: 'sac', label: 'Sac' },
  { value: 'pièce', label: 'Pièce' },
];

const emptyLine = (): DocLine => ({ kind: 'item', label: '', qty: 1, unit: '', unitPriceHt: 0, discountPct: 0, vatRate: 0.21 });
/** « R-047 · Toiture » -> { ref: "R-047", title: "R-047 · Toiture" } — même découpage que côté API (worksiteRef). */
const wsToPicker = (w: { id: string; name: string; city?: string | null }): WsPickerOption => ({ id: w.id, ref: w.name.split(' · ')[0]!, title: w.name, city: w.city ?? null });

export default function DocumentEditor({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { data, reload } = useApi<{ document: DocFull }>(`/api/documents/${id}`);
  // commercial(e) : le devis sans prix d'achat ni marge, sans préparation de chantier (cahier des charges, achats, tâches)
  const isSales = useAuth().user?.role === 'sales';
  const { data: pick } = useApi<Picker>('/api/meta/pickers');

  const [doc, setDoc] = useState<DocFull | null>(null);
  const [lines, setLines] = useState<DocLine[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [libQ, setLibQ] = useState('');
  const [tasksModal, setTasksModal] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [creditOpen, setCreditOpen] = useState(false);
  const [depositOpen, setDepositOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [plan, setPlan] = useState<PlanItem[]>([]);
  // lien « Facture d'acompte… » de la liste des devis : ouvre directement la fenêtre de choix du pourcentage
  useEffect(() => { if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('acompte') === '1') setDepositOpen(true); }, []);
  const [billingOpen, setBillingOpen] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  useEffect(() => {
    if (!doc?.id) return;
    let frame = 0;
    const reveal = () => {
      if (window.location.hash !== '#document-delivery') return;
      setDeliveryOpen(true);
      frame = requestAnimationFrame(() => document.getElementById('document-delivery')?.scrollIntoView({ block: 'start' }));
    };
    reveal();
    window.addEventListener('hashchange', reveal);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('hashchange', reveal); };
  }, [doc?.id]);
  const moreActions = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: MouseEvent | KeyboardEvent) => {
      const menu = moreActions.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent && event.key === 'Escape') {
        menu.open = false; menu.querySelector('summary')?.focus();
      } else if (event instanceof MouseEvent && !menu.contains(event.target as Node)) menu.open = false;
    };
    document.addEventListener('keydown', close); document.addEventListener('click', close);
    return () => { document.removeEventListener('keydown', close); document.removeEventListener('click', close); };
  }, []);
  const [showDiscount, setShowDiscount] = useState(false);
  const [showCost, setShowCost] = useState(false);
  const [openDesc, setOpenDesc] = useState<Set<number>>(new Set());
  // cahier des charges déjà généré depuis ce devis ?
  const { data: cdcList } = useApi<{ items: { id: string }[] }>(isSales ? null : `/api/cdc?quoteId=${id}`);
  const { data: plList } = useApi<{ items: { id: string }[] }>(isSales ? null : `/api/purchase-lists?quoteId=${id}`);
  const { data: peppol } = useApi<{ enabled: boolean }>('/api/settings/peppol');
  const { data: mailCfg } = useApi<{ enabled: boolean }>('/api/settings/email');
  const { data: lib } = useApi<{ items: { id: string; label: string; unit: string | null; unitPriceHt: number; vatRate: number; purchasePriceHt?: number | null }[] }>(
    libQ.length >= 2 ? `/api/price-items?q=${encodeURIComponent(libQ)}` : null,
  );

  useEffect(() => {
    if (data?.document) {
      setDoc(data.document);
      // Document importé sans détail de lignes mais avec un montant stocké : on pré-remplit UNE ligne à ce montant, pour que
      // le récapitulatif affiche le vrai total (et non 0) et que le montant soit modifiable ; sans quoi l'éditeur partait
      // d'une ligne vide à 0 €, et enregistrer sans désignation ne changeait rien.
      const d = data.document;
      // (seulement si le taux de TVA du total stocké est un taux standard : sinon enregistrer fausserait le total)
      const ratio = d.totalHt > 0 ? d.totalVat / d.totalHt : 0;
      const stdRate = [0, 0.06, 0.12, 0.21].find((r) => Math.abs(r - ratio) < 0.003);
      const imported0: DocLine | null = !d.lines.length && d.totalHt > 0 && stdRate !== undefined
        ? { kind: 'item', label: 'Reprise du montant importé', qty: 1, unit: 'forfait', unitPriceHt: d.totalHt, discountPct: 0, vatRate: stdRate }
        : null;
      const initLines = d.lines.length ? d.lines : [imported0 ?? emptyLine()];
      setLines(initLines);
      setPlan(((d.depositPlan ?? []) as PlanItem[]).map((p) => ({ ...p })));
      setDirty(false);
      setBillingOpen(!!(data.document.billingName || data.document.billingVat || data.document.billingAddress || data.document.billingEmail));
      setShowDiscount(initLines.some((l) => l.discountPct > 0));
      setShowCost(initLines.some((l) => l.costHt != null));
      setOpenDesc(new Set(initLines.map((l, i) => (l.description ? i : -1)).filter((i) => i >= 0)));
    }
  }, [data]);

  const locked = !!doc?.lockedAt || (!!doc?.number && doc?.source !== 'manual');
  // Documents importés de TrustUp (sans détail de lignes d'origine) : juste une info
  // affichée désormais, ça ne bloque plus l'édition (phase de test — même logique que
  // les documents émis par l'app, voir `locked`).
  const imported = !!doc?.source && doc.source !== 'manual';
  const totals = useMemo(() => computeDocTotals(lines), [lines]);
  const margin = useMemo(() => computeMargin(lines), [lines]);

  if (!doc) return <SkeletonRows />;

  const patch = (p: Partial<DocFull>) => { setDoc({ ...doc, ...p }); setDirty(true); };
  const setLine = (i: number, p: Partial<DocLine>) => {
    setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
    setDirty(true);
  };
  const addLine = (kind: DocLine['kind']) => { setLines([...lines, { ...emptyLine(), kind }]); setDirty(true); };
  const removeLine = (i: number) => {
    setLines(lines.filter((_, j) => j !== i));
    setOpenDesc((s) => new Set([...s].filter((j) => j !== i).map((j) => (j > i ? j - 1 : j))));
    setDirty(true);
  };
  const duplicateLine = (i: number) => {
    setLines([...lines.slice(0, i + 1), { ...lines[i]!, id: undefined }, ...lines.slice(i + 1)]);
    setDirty(true);
  };
  const moveLine = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= lines.length) return;
    const next = [...lines];
    [next[i], next[j]] = [next[j], next[i]];
    setLines(next);
    setDirty(true);
  };
  const toggleDesc = (i: number) => setOpenDesc((s) => { const next = new Set(s); if (next.has(i)) next.delete(i); else next.add(i); return next; });

  async function save() {
    // une ligne avec un prix mais sans désignation était écartée en silence à l'enregistrement (« ça ne change rien »)
    if (lines.some((l) => l.kind === 'item' && !hasLineText(l.label) && (l.unitPriceHt > 0 || l.qty > 1))) {
      setMsg('Chaque ligne avec un montant doit avoir une désignation (colonne « Désignation ») — sinon elle n’est pas enregistrée.');
      return false;
    }
    setBusy('save');
    try {
      await api(`/api/documents/${id}`, {
        method: 'PATCH',
        body: {
          contactId: doc!.contact?.id ?? null,
          worksiteId: doc!.worksite?.id ?? null,
          title: doc!.title,
          intro: doc!.intro,
          terms: doc!.terms,
          note: doc!.note,
          issuedOn: doc!.issuedOn,
          dueOn: doc!.dueOn,
          validUntil: doc!.validUntil,
          billingName: doc!.billingName,
          billingVat: doc!.billingVat,
          billingAddress: doc!.billingAddress,
          billingEmail: doc!.billingEmail,
          customerRef: doc!.customerRef,
          poNumber: doc!.poNumber ?? null,
          paidAmount: doc!.paidAmount,
          ...(doc!.kind === 'quote' ? { depositPlan: plan } : {}),
          lines: lines.filter((l) => hasLineText(l.label)),
        },
      });
      await reload();
      setMsg('Enregistré.');
      return true;
    } catch (e) {
      setMsg((e as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  // total déjà crédité par des notes de crédit émises (rattachées à cette facture)
  const creditedTtc = doc ? Math.round(doc.children.filter((c) => c.kind === 'credit_note' && c.lockedAt).reduce((s, c) => s + Math.abs(c.totalTtc ?? 0), 0) * 100) / 100 : 0;
  const creditRemaining = doc ? Math.round((Math.abs(doc.totalTtc) - creditedTtc) * 100) / 100 : 0;

  /** Remplace (fichier choisi) ou retire (sans fichier) le PDF joint au document. */
  async function changeJoinedPdf(file?: File) {
    if (file && file.type !== 'application/pdf') { setMsg('Choisissez un fichier PDF.'); return; }
    const question = file
      ? `Utiliser « ${file.name} » comme PDF de ce document ?`
      : 'Retirer le PDF joint et utiliser celui créé par JJD à partir des lignes du document ? Vérifiez l’aperçu avant : un document importé peut ne pas avoir le détail des lignes. Le PDF ne sera plus proposé dans l’espace client.';
    if (!window.confirm(question)) return;
    setBusy('pdf');
    try {
      if (file) { const form = new FormData(); form.append('file', file); await apiUpload(`/api/documents/${id}/original.pdf`, form); }
      else await api(`/api/documents/${id}/original.pdf`, { method: 'DELETE' });
      await reload();
      setMsg(file ? 'Le PDF du document a été remplacé.' : 'PDF joint retiré : « Télécharger le PDF » donne maintenant celui créé par JJD.');
      moreActions.current?.removeAttribute('open');
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  function pickPdf() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/pdf';
    input.onchange = () => { const file = input.files?.[0]; if (file) void changeJoinedPdf(file); };
    input.click();
  }

  async function act(path: string, body?: unknown, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(path);
    try {
      if (dirty && !await save()) return;
      setBusy(path);
      const r = await api<{ document?: { id: string }; note?: string; ok?: boolean }>(`/api/documents/${id}${path}`, {
        method: path ? 'POST' : 'PATCH',
        body: body ?? {},
      });
      if (r.note) setMsg(r.note);
      if (path === '' ) return;
      if (path.startsWith('/convert') || path.startsWith('/credit-note') || path.startsWith('/duplicate')) {
        if (r.document) router.push(`/app/documents/${r.document.id}`);
        return;
      }
      await reload();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function del() {
    if (!window.confirm('Supprimer ce brouillon ?')) return;
    await api(`/api/documents/${id}`, { method: 'DELETE' });
    router.push('/app/documents');
  }

  // /api/meta/pickers n'expose que les chantiers actifs (non archivés) — un document déjà lié
  // à un chantier depuis archivé doit quand même pouvoir afficher son libellé dans le champ,
  // sinon il paraît "sans chantier" alors que le lien existe bel et bien en base.
  const worksiteOpts: WsPickerOption[] = (() => {
    const base = (pick?.worksites ?? []).map(wsToPicker);
    if (doc.worksite && !base.some((w) => w.id === doc.worksite!.id)) {
      base.push({ id: doc.worksite.id, ref: doc.worksite.ref, title: doc.worksite.title, city: null });
    }
    return base;
  })();
  const isQuote = doc.kind === 'quote';
  async function openCdc() {
    setBusy('/cdc');
    try {
      if (dirty && !await save()) return;
      setBusy('/cdc');
      setMsg(AI_WAIT);
      const r = await api<{ cdc: { id: string }; existing?: boolean; ai?: AiInfo }>(`/api/cdc/from-quote/${id}`, { method: 'POST', body: {} });
      if (!r.existing) setFlash(aiNote(r.ai));
      router.push(`/app/cdc/${r.cdc.id}`);
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(null); }
  }
  async function openPurchaseList() {
    setBusy('/purchase-list');
    try {
      if (dirty && !await save()) return;
      setBusy('/purchase-list');
      setMsg(AI_WAIT);
      const r = await api<{ list: { id: string }; existing?: boolean; ai?: AiInfo }>(`/api/purchase-lists/from-quote/${id}`, { method: 'POST', body: {} });
      if (!r.existing) setFlash(aiNote(r.ai));
      router.push(`/app/liste-achats/${r.list.id}`);
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(null); }
  }
  async function openPlan() {
    if (dirty) { setBusy('/plan'); try { if (!await save()) return; } catch (e) { setMsg((e as Error).message); setBusy(null); return; } setBusy(null); }
    setPlanOpen(true);
  }
  const isInvoiceLike = doc.kind === 'invoice' || doc.kind === 'deposit_invoice';
  const remaining = Math.max(0, totals.totalTtc - doc.paidAmount - (isInvoiceLike ? creditedTtc : 0)); // les notes de crédit déjà émises se déduisent du reste à payer
  const colspan = 5 + (showDiscount ? 1 : 0) + (showCost ? 1 : 0);
  function prepareDelivery() { setDeliveryOpen(true); requestAnimationFrame(() => document.getElementById('document-delivery')?.scrollIntoView({ behavior: 'smooth', block: 'start' })); }

  return (
    <div className="document-editor-clean">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.9rem' }}>
        <Link href="/app/documents" className="btn ghost">← Devis & factures</Link>
      </div>
      <div className="detail-hero document-reference-heading">
        <div className="eyebrow">{DOC_KIND_LABEL[doc.kind]}</div>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'nowrap', gap: '1rem' }}>
          <h1>{doc.number ?? doc.draftRef ?? `Nouveau·elle ${DOC_KIND_LABEL[doc.kind].toLowerCase()}`}</h1>
          <DocStatusBadge status={doc.status} kind={doc.kind} parentId={doc.parent?.id} />
        </div>
        <div className="sub">{locked ? `Émis le ${doc.issuedOn?.slice(0, 10)}` : 'Brouillon modifiable — du travail réalisé à un document clair.'}</div>
      </div>

      {msg && <div className="card card-pad" style={{ marginBottom: '1rem', borderLeft: '3px solid var(--primary)' }}>{msg}</div>}
      {doc.eSignature && <div className="badge ok" style={{ marginBottom: '1rem', padding: '0.5rem 0.8rem' }}>✓ Signé en ligne par {doc.eSignature.signerName} le {new Date(doc.eSignature.signedAt).toLocaleString('fr-BE', { dateStyle: 'long', timeStyle: 'short' })}</div>}
      {imported && (
        <div className="card card-pad muted" style={{ marginBottom: '1rem', fontSize: '0.85rem', borderLeft: '3px solid var(--warn)' }}>
          Document importé de TrustUp (le détail des lignes n’a pas été repris à l’import — la liste ci-dessous est
          donc vide au départ). Pour changer son PDF : Actions → PDF et impression. Modifiable comme les autres pendant la phase de
          test.
        </div>
      )}
      {locked && !imported && (
        <div className="card card-pad muted" style={{ marginBottom: '1rem', fontSize: '0.85rem', borderLeft: '3px solid var(--warn)' }}>
          Document déjà émis (n° {doc.number}) — modifier les lignes ici change directement le document émis, sans
          passer par une note de crédit. Autorisé pendant la phase de test ; à repasser en lecture seule une fois en
          production.
        </div>
      )}

      {issueOpen && <IssueModal docId={id} kindLabel={isQuote ? 'ce devis' : 'ce document'} busy={!!busy} onClose={() => setIssueOpen(false)} onConfirm={async () => { setIssueOpen(false); await act('/issue', {}); }} />}
      {wizardOpen && <InvoiceWizardModal quote={{ id: doc.id, number: doc.number, draftRef: doc.draftRef, status: doc.status, totalHt: doc.totalHt, vatRate: doc.vatRate, billing: doc.billing }} onClose={() => setWizardOpen(false)} onCreated={(nid) => router.push(`/app/documents/${nid}`)} onFreeDeposit={() => { setWizardOpen(false); setDepositOpen(true); }} />}
      {depositOpen && <DepositModal quote={{ id: doc.id, number: doc.number, draftRef: doc.draftRef, vatRate: doc.vatRate, totalHt: doc.totalHt, billing: doc.billing }} onClose={() => setDepositOpen(false)} onCreated={(nid) => router.push(`/app/documents/${nid}`)} />}
      {creditOpen && <CreditNoteModal invoice={{ id: doc.id, number: doc.number, totalTtc: doc.totalTtc }} creditedTtc={creditedTtc} onClose={() => setCreditOpen(false)} onCreated={(nid) => router.push(`/app/documents/${nid}`)} />}

      {/* lien facture ↔ note de crédit : encadré visible + rattachement après coup */}
      <CreditLinkCard doc={doc} onChanged={(m) => { if (m) setMsg(m); void reload(); }} />
      {((doc.parent && doc.kind !== 'credit_note') || doc.children.some((c) => c.kind !== 'credit_note')) && (
      <div className="row" style={{ marginBottom: '1rem', gap: '0.4rem' }}>
        {doc.parent && doc.kind !== 'credit_note' && (
          <Link href={`/app/documents/${doc.parent.id}`} className="chip">
            ← {DOC_KIND_LABEL[doc.parent.kind]} {doc.parent.number ?? doc.parent.draftRef}
          </Link>
        )}
        {doc.children.filter((c) => c.kind !== 'credit_note').map((c) => (
          <Link key={c.id} href={`/app/documents/${c.id}`} className="chip">
            {DOC_KIND_LABEL[c.kind]} {c.number ?? c.draftRef} →
          </Link>
        ))}
      </div>
      )}

      <div className="doc-commandbar">            <div className="doc-recap-actions">
              {dirty ? <button className="btn primary" disabled={!!busy} onClick={save}><Save size={16}/>{busy === 'save' ? tr("Enregistrement…") : tr("Enregistrer les modifications")}</button> : !locked ? <button className="btn primary" disabled={!!busy} onClick={() => setIssueOpen(true)}>Émettre {isQuote ? 'le devis' : 'le document'} <ChevronDown size={15}/></button> : <button className="btn primary" disabled={!!busy} onClick={prepareDelivery}><Send size={16}/>{doc.sentAt ? 'Préparer un nouvel envoi' : 'Préparer l’envoi'}</button>}
              {dirty && !locked && <button className="btn ghost" disabled={!!busy} onClick={() => setIssueOpen(true)}>Enregistrer et émettre</button>}
              {!dirty && isQuote && locked && <button className="btn primary" disabled={!!busy} onClick={() => setWizardOpen(true)}>Facturer…</button>}
              {!dirty && <span className="doc-saved">Modifications enregistrées</span>}
              <a className="doc-preview-link" href={`/imprimer/${id}`} target="_blank" rel="noreferrer"><Eye size={16}/>Aperçu du document</a>
            </div>
            <details ref={moreActions} className="doc-more-actions"><summary><MoreHorizontal size={18}/>Actions <ChevronDown size={15}/></summary><div className="doc-more-panel">
              <div className="doc-action-group"><h3>Suivi du document</h3>
              {locked && isInvoiceLike && doc.status !== 'paid' && <button disabled={!!busy} onClick={() => act('/mark-paid', {})}>Marquer comme payée</button>}
              {isQuote && <button disabled={!!busy} onClick={() => { moreActions.current?.removeAttribute('open'); setDepositOpen(true); }}>Créer une facture d’acompte (%)…</button>}
              {isQuote && locked && <button disabled={!!busy} onClick={() => router.push(`/app/documents/${id}/avancement`)}>États d’avancement</button>}
              {isQuote && <button disabled={!!busy} onClick={() => act('/convert', {})}>{doc.billing && doc.billing.billedHt > 0.01 ? `Facturer le solde (${formatEur(doc.billing.remainingHt)} HT)` : 'Créer une facture à partir du devis'}</button>}
              {isQuote && locked && <><button disabled={!!busy} onClick={() => act('/status', { status: 'accepted' })}>Marquer le devis accepté</button><button disabled={!!busy} onClick={() => act('/status', { status: 'declined' })}>Marquer le devis refusé</button></>}
              {isInvoiceLike && locked && creditRemaining > 0.01 && <button disabled={!!busy} onClick={() => setCreditOpen(true)}>Créer une note de crédit</button>}
</div>
              <div className="doc-action-group"><h3>{tr("Dupliquer")}</h3>
                <button disabled={!!busy} onClick={() => act('/duplicate', {})}>Copier à l’identique</button>
                {doc.kind !== 'quote' && <button disabled={!!busy} onClick={() => act('/duplicate', { kind: 'quote' })}>Copier en devis</button>}
                {doc.kind !== 'invoice' && <button disabled={!!busy} onClick={() => act('/duplicate', { kind: 'invoice' })}>Copier en facture</button>}
                {doc.kind !== 'deposit_invoice' && <button disabled={!!busy} onClick={() => act('/duplicate', { kind: 'deposit_invoice' })}>Copier en facture d’acompte</button>}
                {doc.kind !== 'credit_note' && !(isInvoiceLike && locked) && <button disabled={!!busy} onClick={() => act('/duplicate', { kind: 'credit_note' })}>Copier en note de crédit libre</button>}
              </div>
              <div className="doc-action-group"><h3>PDF et impression</h3>
                <button onClick={async () => { try { await apiDownload(`/api/documents/${id}/pdf`); } catch (e) { setMsg((e as Error).message); } }}>Télécharger le PDF</button>
                {doc.originalPdf && <button onClick={async () => { try { await apiDownload(`/api/documents/${id}/original.pdf`); } catch (e) { setMsg((e as Error).message); } }}>Voir le PDF joint (TrustUp ou remplacé)</button>}
                {(doc.originalPdf || imported) && <button disabled={!!busy} onClick={pickPdf}>{doc.originalPdf ? 'Remplacer le PDF…' : 'Joindre un PDF…'}</button>}
                {doc.originalPdf && <button disabled={!!busy} onClick={() => void changeJoinedPdf()}>Utiliser le PDF créé par JJD</button>}
              </div>
              {!locked && <div className="doc-action-group"><button className="danger" disabled={!!busy} onClick={del}>Supprimer ce brouillon</button></div>}
            </div></details></div>

      <div className="doc-layout">
        <div className="doc-main">
          <div className="doc-sheet">
          {/* Client & chantier */}
          <div className="doc-sheet-section">
            <div className="doc-sheet-section-head"><h2>Client & chantier</h2></div>
            <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
              <label className="field">
                <span>Client</span>
                <ContactPicker
                  value={doc.contact?.id ?? ''}
                  onChange={(cid, name) => {
                    patch({ contact: cid ? { id: cid, name, vat: null, address: null, box: null, postalCode: null, city: null, email: null } : null });
                  }}
                />
              </label>
              <label className="field">
                <span>Chantier lié</span>
                <WorksitePicker
                  value={doc.worksite?.id ?? ''}
                  onChange={(wid) => {
                    const w = worksiteOpts.find((x) => x.id === wid);
                    patch({ worksite: w ? { id: w.id, ref: w.ref, title: w.title } : null });
                  }}
                  options={worksiteOpts}
                  placeholder="Sans chantier lié"
                />
              </label>
              <label className="field" style={{ gridColumn: '1 / -1' }}>
                <span>Objet {isInvoiceLike ? 'de la facture' : 'du devis'}</span>
                <input className="input" value={doc.title ?? ''} onChange={(e) => patch({ title: e.target.value })} placeholder="Rénovation salle de bain" />
              </label>
              <div className="grid" style={{ gridColumn: '1 / -1', gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))' }}>
                <label className="field">
                  <span>Référence client / bon de commande</span>
                  <input className="input" value={doc.customerRef ?? ''} onChange={(e) => patch({ customerRef: e.target.value || null })} />
                </label>
                <label className="field">
                  <span>Numéro de PO</span>
                  <input className="input" type="text" maxLength={160} value={doc.poNumber ?? ''} onChange={(e) => patch({ poNumber: e.target.value || null })} placeholder="Ex. 456789402" />
                  <small className="muted">Affiché sur le document comme « Référence de commande ».</small>
                </label>
              </div>
              {/* ACP : ce que les syndics exigent sur chaque facture (Baltimo…) — repris du chantier, imprimé dans le bloc « Intervention » */}
              {doc.intervention && isInvoiceLike && doc.intervention.missing.length > 0 && (
                <div className="card card-pad" style={{ gridColumn: '1 / -1', background: 'var(--warn-soft)', fontSize: '0.85rem' }}>
                  <strong>Facture pour une ACP : il manque encore</strong>
                  <ul style={{ margin: '0.3rem 0 0.3rem 1.1rem', padding: 0 }}>{doc.intervention.missing.map((m) => <li key={m}>{m}</li>)}</ul>
                  <span className="muted">Le syndic demande ces informations pour valider la facture sans retard de paiement. Elles se complètent sur la fiche du chantier{doc.worksite ? <> (<a href={`/app/chantiers/${doc.worksite.id}`} target="_blank" rel="noreferrer">ouvrir {doc.worksite.ref}</a>)</> : null}, puis rechargez cette page.</span>
                </div>
              )}
            </div>
            {isQuote && (
              <label className="field" style={{ marginTop: '0.7rem' }}>
                <span>Texte d’introduction</span>
                <textarea className="input" rows={2} value={doc.intro ?? ''} onChange={(e) => patch({ intro: e.target.value })} />
              </label>
            )}

            {/* Ce qui sera imprimé dans « Adressé à » : vient de la fiche client (c/o du syndic pour une ACP) ;
                le bloc ci-dessous ne sert qu'à facturer, pour CE document, quelqu'un d'autre que le client. */}
            {(() => {
              const custom = !!(doc.billingName || doc.billingVat || doc.billingAddress || doc.billingEmail);
              const name = doc.billingName ?? doc.contact?.name ?? '';
              const addr = addressLines(doc.billingAddress || doc.billingAddressEffective || null);
              const coOnly = addr.length === 1 && /^c\/o\s/i.test(addr[0]!);
              return (
                <div className="doc-billing-preview" style={{ marginTop: '0.9rem', padding: '0.7rem 0.9rem', border: '1px solid var(--line, #ddd)', borderRadius: 8 }}>
                  <div className="row" style={{ gap: '0.5rem', alignItems: 'baseline', flexWrap: 'wrap' }}>
                    <strong>Adressé à</strong>
                    <span className="muted" style={{ fontSize: '0.8rem' }}>{custom ? 'coordonnées personnalisées pour ce document' : 'automatique, d’après la fiche du client'}</span>
                  </div>
                  {name ? <div style={{ marginTop: 4 }}>{name}</div> : <div className="muted" style={{ marginTop: 4 }}>Choisissez d’abord le client.</div>}
                  {addr.map((l, i) => <div key={i}>{l}</div>)}
                  {(doc.billingVat ?? doc.contact?.vat) && <div className="muted">{clientIdLabel(doc.contact?.kind)} {doc.billingVat ?? doc.contact?.vat}</div>}
                  {doc.contact && !custom && (addr.length === 0 || coOnly) && (
                    <div className="badge warn" style={{ marginTop: 6 }}>{coOnly ? 'Adresse du syndic manquante : complétez sa fiche contact.' : 'Adresse manquante : complétez la fiche du client.'}</div>
                  )}
                </div>
              );
            })()}

            <button type="button" className="doc-billing-toggle" onClick={() => setBillingOpen((o) => !o)}>
              {billingOpen ? '▾' : '▸'} Facturer quelqu’un d’autre que le client
              <span className="doc-billing-note">uniquement si c’est différent de la fiche client — sinon, ne rien remplir</span>
            </button>
            {billingOpen && (
              <>
                <p className="muted" style={{ fontSize: '0.84rem', margin: '0.5rem 0 0' }}>
                  Ces champs remplacent, pour ce document seulement, les coordonnées de la fiche client
                  {doc.billingAddressEffective && /^c\/o\s/i.test(doc.billingAddressEffective) ? ' (y compris le « c/o » du syndic)' : ''}. Laissez-les vides dans tous les autres cas.
                </p>
                <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', marginTop: '0.7rem' }}>
                  <label className="field">
                    <span>Autre nom / raison sociale</span>
                    <input className="input" value={doc.billingName ?? ''} onChange={(e) => patch({ billingName: e.target.value || null })} placeholder={doc.contact?.name ?? 'Nom du client'} />
                  </label>
                  <label className="field">
                    <span>{doc.contact?.kind === 'acp' ? 'Autre n° BCE' : 'Autre n° de TVA'}</span>
                    <input className="input" value={doc.billingVat ?? ''} onChange={(e) => patch({ billingVat: e.target.value || null })} placeholder={doc.contact?.vat ?? 'BE0…'} />
                  </label>
                  <label className="field" style={{ gridColumn: '1 / -1' }}>
                    <span>Autre adresse de facturation</span>
                    <textarea className="input" rows={3} value={doc.billingAddress ?? ''} onChange={(e) => patch({ billingAddress: e.target.value || null })} placeholder={doc.billingAddressEffective ?? doc.contact?.address ?? ''} />
                  </label>
                  <label className="field">
                    <span>Autre e-mail de facturation</span>
                    <input className="input" type="email" value={doc.billingEmail ?? ''} onChange={(e) => patch({ billingEmail: e.target.value || null })} placeholder={doc.contact?.email ?? ''} />
                  </label>
                </div>
                {(doc.billingName || doc.billingVat || doc.billingAddress || doc.billingEmail) && (
                  <button type="button" className="btn ghost" style={{ marginTop: '0.5rem' }} onClick={() => patch({ billingName: null, billingVat: null, billingAddress: null, billingEmail: null })}>
                    Revenir aux coordonnées de la fiche client
                  </button>
                )}
              </>
            )}
          </div>

          {/* Prestations & fournitures */}
          <div className="doc-sheet-section">
            <div className="doc-sheet-section-head">
              <h2>Prestations & fournitures</h2>
              <label className="row" style={{ marginLeft: 'auto', gap: '0.4rem', fontSize: '0.82rem', fontWeight: 600, color: 'var(--ink-2)' }}>
                <input type="checkbox" checked={showDiscount} onChange={(e) => setShowDiscount(e.target.checked)} /> Remises
              </label>
              {doc.kind === 'quote' && !isSales && <label className="row" style={{ gap: '0.4rem', fontSize: '0.82rem', fontWeight: 600, color: 'var(--ink-2)' }} title="Saisissez le prix d'achat de chaque ligne pour connaître la marge prévue du devis">
                <input type="checkbox" checked={showCost} onChange={(e) => setShowCost(e.target.checked)} /> Prix d’achat (marge)
              </label>}
            </div>
            <div className="tbl-wrap">
              {/* table-layout: fixed + une seule colonne sans largeur (Désignation) : elle absorbe
                  tout l'espace restant au lieu que les colonnes numériques (Qté…) se gonflent.
                  minWidth évite que Désignation s'écrase sur un écran étroit — ça déborde plutôt
                  (le .tbl-wrap défile alors horizontalement) que de devenir illisible. Les icônes
                  d'action (déplacer/dupliquer/supprimer) sont empilées à la verticale plutôt qu'à
                  l'horizontale pour tenir dans une colonne étroite. */}
              <table className="tbl document-lines-table" style={{ tableLayout: 'fixed', width: '100%', minWidth: 800 + (showDiscount ? 100 : 0) + (showCost ? 106 : 0) }}>
                <thead>
                  <tr>
                    <th style={{ width: 32 }} aria-label="Numéro de ligne">#</th>
                    <th>Désignation</th>
                    <th style={{ width: 88, textAlign: 'right' }}>Quantité</th>
                    <th style={{ width: 80 }}>Unité</th>
                    <th style={{ width: 106, textAlign: 'right' }}>Prix HT</th>
                    {showCost && <th style={{ width: 106, textAlign: 'right' }}>P.A. HT</th>}
                    {showDiscount && <th style={{ width: 100, textAlign: 'right' }}>Rem.%</th>}
                    <th style={{ width: 78 }}>TVA %</th>
                    <th style={{ width: 104, textAlign: 'right' }}>Total HT</th>
                    <th style={{ width: 40 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={i}>
                      <td style={{ padding: '0.3rem' }}>
                        <span className="doc-line-number">{i + 1}</span>
                        {l.optional && <span className="badge warn" style={{ display: 'block', marginTop: 4, fontSize: '0.62rem', padding: '0 4px' }} title="Ligne optionnelle : affichée mais hors total">Option</span>}
                      </td>
                      <td>
                        <RichText
                          bold={l.kind === 'section'}
                          placeholder={l.kind === 'section' ? 'Titre de section' : l.kind === 'text' ? 'Texte libre' : 'Désignation'}
                          value={l.label}
                          onChange={(v) => setLine(i, { label: v })}
                        />
                        {l.kind === 'item' && (
                          openDesc.has(i) ? (
                            <div style={{ marginTop: 4 }}>
                              <RichText
                                placeholder="Description détaillée (optionnel) — Entrée pour aller à la ligne"
                                value={l.description ?? ''}
                                onChange={(v) => setLine(i, { description: v })}
                                autoFocus
                                minHeight={140}
                              />
                            </div>
                          ) : (
                            <button type="button" className="btn ghost" style={{ ...btnMini, marginTop: 4 }} onClick={() => toggleDesc(i)}>
                              + Description détaillée
                            </button>
                          )
                        )}
                      </td>
                      {l.kind === 'item' ? (
                        <>
                          <td><input aria-label={`Quantité ligne ${i + 1}`} className="input" type="number" step="any" style={{ textAlign: 'right' }} value={l.qty} onChange={(e) => setLine(i, { qty: Number(e.target.value) })} /></td>
                          <td>
                            <select className="select" value={l.unit ?? ''} onChange={(e) => setLine(i, { unit: e.target.value })}>
                              <option value="">—</option>
                              {l.unit && !UNIT_OPTIONS.some((o) => o.value === l.unit) && <option value={l.unit}>{l.unit}</option>}
                              {UNIT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </select>
                          </td>
                          <td><input className="input" type="number" style={{ textAlign: 'right' }} value={l.unitPriceHt} onChange={(e) => setLine(i, { unitPriceHt: Number(e.target.value) })} /></td>
                          {showCost && (
                            <td><input aria-label={`Prix d’achat ligne ${i + 1}`} className="input" type="number" min="0" step="any" style={{ textAlign: 'right' }} value={l.costHt ?? ''} placeholder="—" onChange={(e) => setLine(i, { costHt: e.target.value === '' ? null : Number(e.target.value) })} /></td>
                          )}
                          {showDiscount && (
                            <td><input className="input" type="number" style={{ textAlign: 'right' }} value={l.discountPct} onChange={(e) => setLine(i, { discountPct: Number(e.target.value) })} /></td>
                          )}
                          <td>
                            <select className="select" value={l.vatRate} onChange={(e) => setLine(i, { vatRate: Number(e.target.value) })}>
                              {VAT_RATES.map((r) => <option key={r} value={r}>{r === 0 ? 'Cocontractant' : r === 0.06 ? '6 % · rénovation' : `${Math.round(r * 100)} %`}</option>)}
                            </select>
                          </td>
                          <td style={{ textAlign: 'right' }} className="tnum">
                            {formatEur(l.qty * l.unitPriceHt * (1 - l.discountPct / 100))}
                          </td>
                        </>
                      ) : (
                        <td colSpan={colspan}></td>
                      )}
                      <td style={{ padding: '0.3rem' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <details className="doc-line-menu"><summary aria-label={`Actions ligne ${i + 1}`}><MoreHorizontal size={18}/></summary><div className="doc-line-options">
                            <button type="button" disabled={i === 0} onClick={() => moveLine(i, -1)}>Monter</button>
                            <button type="button" disabled={i === lines.length - 1} onClick={() => moveLine(i, 1)}>Descendre</button>
                            {l.kind === 'item' && <button type="button" onClick={() => setLine(i, { optional: !l.optional })}>{l.optional ? 'Rendre la ligne obligatoire' : 'Rendre la ligne optionnelle'}</button>}
                            <button type="button" onClick={() => duplicateLine(i)}>Dupliquer la ligne</button>
                            <button type="button" className="danger" onClick={() => removeLine(i)}>Supprimer la ligne</button>
                          </div></details>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="row" style={{ gap: '0.4rem', marginTop: '0.7rem', flexWrap: 'wrap' }}>
              <button className="btn doc-add-line" onClick={() => addLine('item')}>+ Ajouter une ligne</button>
              <details className="doc-add-options"><summary>Section ou texte <ChevronDown size={14}/></summary><div><button type="button" onClick={() => addLine('section')}>Ajouter une section</button><button type="button" onClick={() => addLine('text')}>Ajouter un texte libre</button></div></details>
              <input
                className="input"
                style={{ maxWidth: 220, marginLeft: 'auto' }}
                placeholder="⌕ Bibliothèque de postes"
                value={libQ}
                onChange={(e) => setLibQ(e.target.value)}
              />
            </div>
            {lib && lib.items.length > 0 && (
              <div className="card" style={{ marginTop: 6, padding: 6 }}>
                {lib.items.slice(0, 8).map((it) => (
                  <button
                    key={it.id}
                    className="btn ghost"
                    style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 2 }}
                    onClick={() => {
                      setLines([...lines, { kind: 'item', label: it.label, qty: 1, unit: it.unit ?? '', unitPriceHt: it.unitPriceHt, discountPct: 0, vatRate: it.vatRate, priceItemId: it.id, costHt: it.purchasePriceHt ?? null }]);
                      setDirty(true);
                      setLibQ('');
                    }}
                  >
                    {it.label} — {formatEur(it.unitPriceHt)}{it.unit ? ` / ${it.unit}` : ''}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Règlement */}
          <div className="doc-sheet-section">
            <div className="doc-sheet-section-head"><h2>Règlement</h2></div>
            <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
              <label className="field">
                <span>{tr("Date")} {isInvoiceLike ? 'de facture' : 'du devis'}</span>
                <input className="input" type="date" value={doc.issuedOn?.slice(0, 10) ?? ''} onChange={(e) => patch({ issuedOn: e.target.value || null })} />
              </label>
              {isQuote && (
                <label className="field">
                  <span>Validité</span>
                  <input className="input" type="date" value={doc.validUntil?.slice(0, 10) ?? ''} onChange={(e) => patch({ validUntil: e.target.value || null })} />
                </label>
              )}
              {isInvoiceLike && (
                <>
                  <label className="field">
                    <span>Échéance</span>
                    <input className="input" type="date" value={doc.dueOn?.slice(0, 10) ?? ''} onChange={(e) => patch({ dueOn: e.target.value || null })} />
                  </label>
                  <label className="field">
                    <span>Acompte déjà réglé (€ TTC)</span>
                    <input className="input" type="number" min={0} step="0.01" value={doc.paidAmount} onChange={(e) => patch({ paidAmount: Number(e.target.value) })} />
                  </label>
                </>
              )}
            </div>
          </div>
          </div>

          <section id="document-delivery" className="doc-delivery-block">
            <button type="button" className="doc-disclosure" aria-expanded={deliveryOpen} aria-controls="document-delivery-content" onClick={() => setDeliveryOpen(!deliveryOpen)}><Send size={18}/><span><strong>{tr("Envoi")}{isQuote ? ' et signature' : ''}</strong><small>{doc.sentAt ? 'Envoi enregistré · consulter ou renvoyer' : 'Choisir le canal et préparer le message'}</small></span><ChevronDown size={17}/></button>
            <div id="document-delivery-content" hidden={!deliveryOpen}><DocumentDelivery doc={doc} busy={!!busy} onExternal={() => act('/send', { confirmedExternal: true })} onError={setMsg} emailEnabled={!!mailCfg?.enabled} onEmail={(m) => act('/email', m)} peppolEnabled={!!peppol?.enabled} onPeppol={() => act('/send', { peppol: true })} onPeppolRefresh={() => act('/peppol/refresh', {})} /></div>
          </section>

          {isQuote && !isSales && <details className="doc-tools doc-card"><summary><BookOpen size={18}/><span><strong>Préparer le chantier</strong><small>Cahier des charges, planning, achats et tâches</small></span><ChevronDown size={17}/></summary><div className="doc-tool-actions">              {isQuote && doc.worksite && (
                <button className="btn" disabled={!!busy} onClick={() => setTasksModal(true)}><ListChecks size={18}/>Créer les tâches</button>
              )}
              {isQuote && (
                <button
                  className="btn" disabled={!!busy || !doc.worksite} onClick={openCdc}
                  title={doc.worksite ? 'Brouillon de cahier des charges : ce qui est compris ou non, finitions, choix des produits' : 'Rattachez d’abord le devis à un chantier'}
                >
                  <BookOpen size={18}/>{cdcList?.items.length ? 'Ouvrir le cahier des charges' : 'Préparer le cahier des charges'}
                </button>
              )}
              {isQuote && (
                <button
                  className="btn" disabled={!!busy || !doc.worksite} onClick={openPlan}
                  title={doc.worksite ? 'Programme proposé d’après le budget du devis, affiché en Gantt sur le chantier (rien n’est écrit dans le planning des équipes)' : 'Rattachez d’abord le devis à un chantier'}
                >
                  <CalendarDays size={18}/>Programme prévisionnel (Gantt)
                </button>
              )}
              {isQuote && (
                <button
                  className="btn" disabled={!!busy || !doc.worksite} onClick={openPurchaseList}
                  title={doc.worksite ? 'Matériel à acheter + produits à faire valider par le client' : 'Rattachez d’abord le devis à un chantier'}
                >
                  <ShoppingCart size={18}/>{plList?.items.length ? 'Ouvrir la liste d’achats' : 'Préparer la liste d’achats'}
                </button>
              )}
</div></details>}

        </div>

        {/* Récapitulatif — sticky */}
        <aside className="doc-recap">
          {isQuote && <DepositPlanEditor plan={plan} status={doc.billing?.plan ?? []} totalHt={totals.totalHt} vatRatio={totals.totalHt > 0 ? totals.totalTtc / totals.totalHt : 1.21} onChange={(p) => { setPlan(p); setDirty(true); }} disabled={false} />}
          {isQuote && showCost && (
            <div className="doc-card" style={{ marginTop: '1rem' }}>
              <span className="eyebrow" style={{ margin: 0 }}>Rentabilité prévue</span>
              <div className="kpi" style={{ margin: '0.6rem 0' }}>
                <div className="value" style={{ color: margin.marginHt < 0 ? 'var(--crit)' : undefined }}>{formatEur(margin.marginHt)}</div>
                <div className="label">marge HT{margin.marginPct != null ? ` · ${String(margin.marginPct).replace('.', ',')} %` : ''}</div>
              </div>
              <div className="doc-recap-rows">
                <div className="doc-recap-row"><span>Vendu HT</span><span>{formatEur(margin.revenueHt)}</span></div>
                <div className="doc-recap-row"><span>Coût d’achat</span><span>{formatEur(margin.costHt)}</span></div>
              </div>
              {margin.coverage < 0.999 && <p className="muted" style={{ margin: '0.5rem 0 0', fontSize: '0.8rem' }}>{margin.costedLines}/{margin.itemLines} lignes ont un prix d’achat ({Math.round(margin.coverage * 100)} % du montant) : la marge réelle sera plus basse.</p>}
            </div>
          )}
          <div className="doc-card">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.9rem' }}>
              <span className="eyebrow" style={{ margin: 0 }}>Récapitulatif</span>
              <DocStatusBadge status={doc.status} kind={doc.kind} parentId={doc.parent?.id} />
            </div>
            <div className="kpi hero" style={{ marginBottom: '0.9rem' }}>
              <div className="kpi-head"><span className="label">Total TTC</span></div>
              <div className="value">{formatEur(totals.totalTtc)}</div>
            </div>
            <div className="doc-recap-rows">
              <div className="doc-recap-row"><span>Total HT</span><span>{formatEur(totals.totalHt)}</span></div>
              {Object.entries(totals.vatBreakdown).map(([rate, b]) => (
                <div className="doc-recap-row" key={rate}><span>TVA {Math.round(Number(rate) * 100)}%</span><span>{formatEur(b.vat)}</span></div>
              ))}
              {isInvoiceLike && doc.paidAmount > 0 && (
                <div className="doc-recap-row"><span>{doc.status === 'paid' ? 'Réglé' : 'Acompte déjà réglé'}</span><span>− {formatEur(doc.paidAmount)}</span></div>
              )}
              {isInvoiceLike && creditedTtc > 0.005 && (
                <div className="doc-recap-row"><span>{creditedTtc + 0.5 >= Math.abs(doc.totalTtc) ? 'Facture créditée' : 'Notes de crédit'}</span><span>− {formatEur(creditedTtc)}</span></div>
              )}
              {isInvoiceLike && (
                <div className="doc-recap-row strong"><span>Reste à payer</span><span>{formatEur(remaining)}</span></div>
              )}
              {doc.structuredComm && <div className="doc-recap-row" style={{ marginTop: '0.3rem' }}><span>Communication</span><span className="mono" style={{ fontSize: '0.78rem' }}>{doc.structuredComm}</span></div>}
            </div>

            {isInvoiceLike && locked && (
              <div className={doc.status === 'paid' ? (doc.hasBankMatch ? 'doc-recap-paid ok' : 'doc-recap-paid warn') : doc.status === 'partial' ? 'doc-recap-paid warn' : 'doc-recap-paid'}>
                {doc.status === 'paid' && (
                  <span>
                    {doc.hasBankMatch ? '✓ Payée intégralement' : '⚠ Marquée payée'}
                    {doc.paidOn && (
                      <> le <Link href={`/app/finances/banque?documentId=${id}`} style={{ textDecoration: 'underline' }}>{formatDateBE(doc.paidOn)}</Link></>
                    )}
                    {!doc.hasBankMatch && ' — aucune transaction bancaire retrouvée, date non confirmée'}
                  </span>
                )}
                {doc.status === 'partial' && (
                  <span>
                    ◐ Paiement partiel — {formatEur(doc.paidAmount)} reçu
                    {doc.paidOn && (
                      <> (dernier le <Link href={`/app/finances/banque?documentId=${id}`} style={{ textDecoration: 'underline' }}>{formatDateBE(doc.paidOn)}</Link>)</>
                    )}
                    , {formatEur(remaining)} restant
                    {!doc.hasBankMatch && ' — aucune transaction bancaire retrouvée'}
                  </span>
                )}
                {doc.status !== 'paid' && doc.status !== 'partial' && (
                  <span>Aucun paiement enregistré — {formatEur(remaining)} dû</span>
                )}
              </div>
            )}

            {isInvoiceLike && (doc.payments?.length ?? 0) > 0 && (
              <div className="doc-recap-rows" style={{ marginTop: '0.6rem' }}>
                <div className="eyebrow" style={{ margin: '0 0 0.3rem' }}>Paiements reçus ({doc.payments!.length})</div>
                {doc.payments!.map((p) => (
                  <div key={p.matchId} className="doc-recap-row" style={{ alignItems: 'baseline' }}>
                    <span style={{ minWidth: 0 }}>
                      <Link href={`/app/finances/banque?documentId=${id}`} style={{ textDecoration: 'underline' }}>{p.date ? formatDateBE(p.date) : '—'}</Link>
                      <span className="muted" style={{ fontSize: '0.76rem' }}> · {[p.bank, p.counterparty].filter(Boolean).join(' · ')}</span>
                    </span>
                    <span>{formatEur(p.amount)}</span>
                  </div>
                ))}
                {doc.payments!.length > 1 && (
                  <div className="doc-recap-row strong"><span>Total encaissé</span><span>{formatEur(doc.payments!.reduce((s, p) => s + p.amount, 0))}</span></div>
                )}
              </div>
            )}

            {dirty && <div className="doc-recap-dirty">Modifications non enregistrées</div>}


          </div>
        </aside>
      </div>

      {planOpen && <QuotePlanModal quoteId={id} onClose={() => setPlanOpen(false)} />}
      {tasksModal && (
        <TasksFromLinesModal
          docId={id}
          lines={lines.filter((l) => l.kind === 'item' && l.label.trim())}
          people={pick?.people ?? []}
          onClose={() => setTasksModal(false)}
          onDone={(created, updated) => { setTasksModal(false); setMsg(`${created} tâche(s) créée(s)${updated ? `, ${updated} complétée(s) (liste des travaux ajoutée)` : ''} sur le chantier — visibles dans l'onglet Tâches de sa fiche.`); }}
        />
      )}
    </div>
  );
}

const btnMini: React.CSSProperties = { padding: '0.15rem 0.4rem', fontSize: '0.75rem', minWidth: 0 };

function TasksFromLinesModal({
  docId,
  lines,
  people,
  onClose,
  onDone,
}: {
  docId: string;
  lines: DocLine[];
  people: { id: string; name: string }[];
  onClose: () => void;
  onDone: (created: number, updated: number) => void;
}) {
  const linesWithId = lines.filter((l): l is DocLine & { id: string } => !!l.id);
  const [checked, setChecked] = useState<Set<string>>(new Set(linesWithId.map((l) => l.id)));
  const [assigneeIds, setAssigneeIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function toggle(id: string) {
    setChecked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function submit() {
    if (!checked.size) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ tasks: unknown[]; created: number; updated: number }>(`/api/documents/${docId}/tasks-from-lines`, {
        method: 'POST',
        body: { lineIds: [...checked], assigneeIds },
      });
      onDone(r.created, r.updated);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="modal-scrim">
      <div className="modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Créer des tâches depuis ce devis</h2>
          <button type="button" className="btn ghost" onClick={onClose} aria-label={tr("Fermer")}>✕</button>
        </div>
        <div className="modal-body">
          {linesWithId.length === 0 ? (
            <p className="muted">Ce devis n’a pas encore de ligne enregistrée — enregistre-le d’abord.</p>
          ) : (
            <div className="grid" style={{ gap: '0.3rem' }}>
              <p className="muted" style={{ margin: '0 0 0.4rem', fontSize: '0.84rem' }}>Une tâche par poste. Les travaux détaillés dans la description du poste deviennent sa liste à cocher, et les sections du devis deviennent des phases. Les tâches déjà créées depuis ce devis sont complétées, pas dupliquées.</p>
              {linesWithId.map((l) => (
                <label key={l.id} className="row" style={{ gap: '0.5rem', alignItems: 'center' }}>
                  <input type="checkbox" checked={checked.has(l.id)} onChange={() => toggle(l.id)} />
                  <span>{l.label}</span>
                </label>
              ))}
            </div>
          )}
          <div className="field" style={{ marginTop: '0.9rem' }}>
            <label>Assigner à (optionnel)</label>
            <AssigneePicker people={people} value={assigneeIds} onChange={setAssigneeIds} />
          </div>
        </div>
        {err && <div className="badge crit" style={{ margin: '0 1.15rem', padding: '0.4rem 0.7rem' }}>{err}</div>}
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>{tr("Annuler")}</button>
          <button type="button" className="btn primary" disabled={busy || !checked.size} onClick={submit}>
            {busy ? 'Création…' : `Créer ${checked.size} tâche${checked.size > 1 ? 's' : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
