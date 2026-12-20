'use client';
import { tr } from '@/lib/ui-language';
import { ContactsDialog } from '@/components/ContactRoleEditor';
import { Lightbox, type LightboxItem } from '@/components/Lightbox';
import { DocStatusBadge, docStatus } from '@/lib/doc-ui';
import { HardHat } from 'lucide-react';
import { SkeletonRows, EmptyState, ErrorState } from '@/components/States';
import { use, useMemo, useState, useEffect } from 'react';
import { GanttChart, eventsToGantt, type GanttRow } from '@/components/GanttChart';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useApi } from '@/lib/use-api';
import { api } from '@/lib/api';
import { PageHead, StatusBadge, PriorityBadge, EntityBadge, ScopeBadge, BillingModeBadge, Money, formatDateBE, Kpi } from '@/lib/ui';
import { FormModal, toDateInput, type FieldDef } from '@/components/FormModal';
import MessagingWorkspace from '@/components/MessagingWorkspace';
import { WorksiteTasks } from '@/components/WorksiteTasks';
import { WorksiteFiles } from '@/components/WorksiteFiles';
import { WorksiteMediaGallery } from '@/components/WorksiteMediaGallery';
import { WorksiteMails } from '@/components/WorksiteMails';
import { useAuth } from '@/lib/auth';
import { WorksiteLabourDetail } from '@/components/WorksiteLabourDetail';
import { WorksiteProfitability } from '@/components/WorksiteProfitability';
import { WorksiteFinanceSummary } from '@/components/WorksiteFinanceSummary';
import { CollapsibleSection } from '@/components/CollapsibleSection';
import { StackedBar, ProgressBars } from '@/lib/charts';
import {
  WORKSITE_STATUSES, WORKSITE_STATUS_LABEL, WORKSITE_PRIORITIES, WORKSITE_PRIORITY_LABEL,
  WORKSITE_SCOPES, WORKSITE_SCOPE_LABEL, WORKSITE_BILLING_MODES, WORKSITE_BILLING_MODE_LABEL,
  WORKSITE_REQUEST_KINDS, WORKSITE_REQUEST_KIND_LABEL, WORKSITE_BILLING_CADENCES, WORKSITE_BILLING_CADENCE_LABEL,
  WORKSITE_CONTACT_ROLE_LABEL, WORKSITE_CONTACT_FOR_LABEL,
  ENTITIES, ENTITY_LABEL, formatHours, type WorksiteMargin,
} from '@jjd/shared';
import { Percent } from 'lucide-react';

interface Detail {
  worksite: {
    id: string; ref: string; title: string; status: string; priority: string; statusRaw: string | null;
    scope: string | null; billingMode: string | null; requestKind: string | null;
    postalCode: string | null; entity: string; address: string | null; box: string | null; city: string | null; unitLabel: string | null; billTo: string | null;
    lat: number | null; lng: number | null; geoSetAt: string | null;
    startedOn: string | null; endedOn: string | null; quotedHt: number | null; quoteRef: string | null; description: string | null;
    accessNotes: string | null; siteBrief: string | null; partType: string | null; outdoor?: boolean;
    billToAttn: string | null; billToEmail: string | null; clientRef: string | null;
    billingCadence: string | null; billingConditions: string | null;
    ownerName: string | null; ownerPhone: string | null; ownerEmail: string | null;
    tenantName: string | null; tenantPhone: string | null; tenantPhone2: string | null; tenantEmail: string | null;
    client: { id: string; name: string } | null;
    billToContact: { id: string; name: string } | null;
    contacts: { unitLabel?: string | null; contactId?: string | null; id: string; role: string; name: string; phone: string | null; email: string | null; contactFor: string | null }[];
    building: { id: string; name: string; photoThumbUrl: string | null; syndic: { name: string } | null } | null;
    manager: { id: string; displayName: string | null; firstName: string } | null;
    documents: { id: string; kind: string; number: string | null; draftRef: string | null; totalHt: number; status: string; issuedOn: string | null; parentId?: string | null }[];
    events: { id: string; startAt: string; endAt: string; note: string | null; vehicle: { plate: string | null } | null; assignments: { person: { displayName: string | null; firstName: string } }[] }[];
    reports: {
      id: string; date: string; authorName: string; workDone: string | null; status: string; kind?: string; receptionResult?: string | null;
      clientName: string | null; signedAt: string | null; unitLabel?: string | null;
      photos: { id: string; thumbUrl: string | null; url: string }[];
    }[];
  };
  margin: (WorksiteMargin & {
    toCollectTtc?: number;
    toCollectCount?: number;
    transport: {
      cost: number; fuelCost: number; fixedCost: number; note: string | null; oneWayKm: number | null;
      trips: { date: string; vehicleLabel: string; roundTripKm: number; fuelCost: number; fixedCost: number; cost: number }[];
    };
    labour: { date: string; personId: string; personName: string; hours: number; amount: number; pending: boolean }[];
  }) | null;
  activity: { id: string; label: string; by: string | null; at: string }[];
}

const eur = (n: number) => n.toLocaleString('fr-BE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

export default function ChantierDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { data, loading, error, reload } = useApi<Detail>(`/api/worksites/${id}`);
  const { data: pick } = useApi<{
    clients: { id: string; name: string }[];
    buildings: { id: string; name: string }[];
    people: { id: string; name: string; role?: string }[];
  }>('/api/meta/pickers');
  const [editingContacts, setEditingContacts] = useState(false);
  const [editing, setEditing] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [invoicing, setInvoicing] = useState<string | null>(null);
  // suppression d'un brouillon (rapport ou PV) : 2 clics, le second confirme
  const [delAsk, setDelAsk] = useState<string | null>(null);
  const [rlb, setRlb] = useState<{ items: LightboxItem[]; index: number } | null>(null); // photos d'un rapport en visionneuse
  const [delErr, setDelErr] = useState<string | null>(null);
  const [tab, setTab] = useState<'overview' | 'planning' | 'tasks' | 'finances' | 'photos' | 'files' | 'mails' | 'discussion'>('overview');
  // lien direct vers un onglet : /app/chantiers/<id>?tab=planning
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    if (t === 'planning' || t === 'tasks' || t === 'finances' || t === 'photos' || t === 'files' || t === 'mails' || t === 'discussion') setTab(t);
  }, []);
  // nombre de documents (pastille de l'onglet « Documents »)
  const { user: me } = useAuth();
  const isSales = me?.role === 'sales'; // commercial(e) : vue d'ensemble, planning, devis et photos ; pas de tâches, fichiers ni discussion
  const { data: filesInfo, reload: reloadFiles } = useApi<{ items: unknown[] }>(isSales ? null : `/api/worksites/${id}/files`);
  // suivi des mails : réservé au bureau (les chefs de chantier et ouvriers ne le voient pas)
  const { user } = useAuth();
  const canSeeMails = user?.role === 'admin' || user?.role === 'office';
  const { data: mailsInfo, reload: reloadMails } = useApi<{ items: unknown[] }>(canSeeMails ? `/api/worksites/${id}/mails` : null);

  if (loading) return <SkeletonRows />;
  if (!data) {
    return error
      ? <ErrorState message={error} onRetry={reload} />
      : <EmptyState icon={HardHat} title="Chantier introuvable" text="Ce chantier n’existe plus ou a été supprimé. Retournez à la liste des chantiers." action={<Link href="/app/chantiers" className="btn primary">Retour aux chantiers</Link>} />;
  }
  const w = data.worksite;
  // Prochaine étape / équipe affectée : le plus proche créneau à venir, sinon le plus récent passé.
  const now = new Date();
  const nextEvent = [...w.events].filter((e) => new Date(e.startAt) >= now).sort((a, b) => +new Date(a.startAt) - +new Date(b.startAt))[0] ?? w.events[0] ?? null;

  /** Raccourci « Facturer » depuis un rapport signé : ouvre une facture pré-remplie
   * (chantier, client, texte de départ repris du rapport) — le bureau chiffre les lignes. */
  async function invoiceFromReport(r: Detail['worksite']['reports'][number]) {
    setInvoicing(r.id);
    try {
      const { document } = await api<{ document: { id: string } }>('/api/documents', { method: 'POST', body: { kind: 'invoice' } });
      await api(`/api/documents/${document.id}`, {
        method: 'PATCH',
        body: {
          worksiteId: w.id,
          contactId: w.client?.id ?? null,
          title: `Intervention du ${formatDateBE(r.date)}`,
          intro: r.workDone ?? undefined,
        },
      });
      router.push(`/app/documents/${document.id}`);
    } finally {
      setInvoicing(null);
    }
  }

  const editFields: FieldDef[] = [
    { name: 'title', label: 'Intitulé', required: true, full: true },
    { name: 'clientId', label: 'Client / donneur d’ordre', type: 'contact', full: true },
    { name: 'buildingId', label: 'Immeuble / ACP / projet', type: 'contact', contactKindFilter: ['acp', 'developer'], placeholder: 'Chercher un immeuble / ACP / projet…', full: true, fillAddressFrom: { address: 'address', postalCode: 'postalCode', city: 'city' } },
    // gestionnaires de chantier (Tonton, Julien…) d'abord : ils supervisent le chantier et sont repris sur sa fiche
    { name: 'managerId', label: 'Gestionnaire de chantier', type: 'select', options: [...(pick?.people ?? [])].sort((a, b) => Number(b.role === 'manager') - Number(a.role === 'manager')).map((p) => ({ value: p.id, label: p.role === 'manager' ? `${p.name} (gestionnaire)` : p.name })) },
    { name: 'entity', label: 'Entité', type: 'select', options: ENTITIES.map((e) => ({ value: e, label: ENTITY_LABEL[e] })) },
    { name: 'status', label: 'Statut', type: 'select', options: WORKSITE_STATUSES.map((s) => ({ value: s, label: WORKSITE_STATUS_LABEL[s] })) },
    { name: 'priority', label: 'Priorité', type: 'select', options: WORKSITE_PRIORITIES.map((p) => ({ value: p, label: WORKSITE_PRIORITY_LABEL[p] })) },
    { name: 'scope', label: 'Portée', type: 'select', options: WORKSITE_SCOPES.map((s) => ({ value: s, label: WORKSITE_SCOPE_LABEL[s] })) },
    { name: 'billingMode', label: 'Facturation', type: 'select', options: WORKSITE_BILLING_MODES.map((b) => ({ value: b, label: WORKSITE_BILLING_MODE_LABEL[b] })) },
    { name: 'requestKind', label: 'Type de demande', type: 'select', options: WORKSITE_REQUEST_KINDS.map((k) => ({ value: k, label: WORKSITE_REQUEST_KIND_LABEL[k] })) },
    { name: 'address', label: 'Adresse', full: true, type: 'address', addressFill: { postalCode: 'postalCode', city: 'city' } },
    { name: 'box', label: 'Boîte', placeholder: 'ex. 4 (sans « bte »)' },
    { name: 'postalCode', label: 'Code postal' },
    { name: 'city', label: 'Ville' },
    { name: 'unitLabel', label: 'Lot, étage, bâtiment ou zone' },
    { name: 'outdoor', label: 'Travaux à l’extérieur (alerte dans le planning les jours de pluie, gel ou vent)', type: 'checkbox', full: true },
    { name: 'partType', label: 'Partie concernée (pour les factures ACP)', type: 'select', options: [{ value: '', label: '—' }, { value: 'commun', label: 'Partie commune' }, { value: 'privatif', label: 'Partie privative' }] },
    { name: 'startedOn', label: 'Début', type: 'date' },
    { name: 'endedOn', label: 'Fin', type: 'date' },
    { name: 'quotedHt', label: 'Total devisé HT', type: 'number' },
    { name: 'quoteRef', label: 'Référence du devis' },
    { name: 'billToContactId', label: 'Facturé à (si différent du client)', type: 'contact', full: true },
    { name: 'billToAttn', label: 'À l’attention de / chez' },
    { name: 'billToEmail', label: 'E-mail de facturation (si différent)' },
    { name: 'clientRef', label: 'Référence client / bon de commande' },
    { name: 'billingCadence', label: 'Rythme de facturation', type: 'select', options: WORKSITE_BILLING_CADENCES.map((c) => ({ value: c, label: WORKSITE_BILLING_CADENCE_LABEL[c] })) },
    { name: 'billingConditions', label: 'Conditions convenues', type: 'textarea', full: true },
    { name: 'siteBrief', label: 'À faire sur place (résumé des travaux)', type: 'textarea', full: true },
    { name: 'accessNotes', label: 'Accès et prise de rendez-vous', type: 'textarea', full: true },
    { name: 'description', label: 'Description', type: 'textarea', full: true },

  ];

  return (
    <>
      {editingContacts && <ContactsDialog title="Personnes de contact du chantier" initial={w.contacts} onClose={() => setEditingContacts(false)} onSave={async contacts => { await api(`/api/worksites/${id}`, { method: 'PATCH', body: { contacts } }); reload(); }}/>}
      {duplicating && (
        <FormModal
          title={`Dupliquer ${w.ref} — nouveau chantier`}
          fields={[{ name: 'title', label: 'Objet du nouveau chantier', required: true, full: true }]}
          initial={{ title: w.title }}
          onClose={() => setDuplicating(false)}
          onSubmit={async (values) => {
            const result = await api<{ worksite: { id: string } }>(`/api/worksites/${id}/duplicate`, { method: 'POST', body: { title: values.title } });
            setDuplicating(false);
            router.push(`/app/chantiers/${result.worksite.id}`);
          }}
        />
      )}
      {editing && (
        <FormModal
          title={`Modifier ${w.ref}`}
          fields={editFields}
          initial={{
            title: w.title, clientId: w.client?.id ?? '', buildingId: w.building?.id ?? '', managerId: w.manager?.id ?? '',
            entity: w.entity, status: w.status, priority: w.priority, scope: w.scope, billingMode: w.billingMode, requestKind: w.requestKind,
            address: w.address, box: w.box, postalCode: w.postalCode, city: w.city, unitLabel: w.unitLabel,
            startedOn: toDateInput(w.startedOn), endedOn: toDateInput(w.endedOn),
            quotedHt: w.quotedHt, quoteRef: w.quoteRef, billToContactId: w.billToContact?.id ?? '', statusRaw: w.statusRaw, description: w.description,
            billToAttn: w.billToAttn, billToEmail: w.billToEmail, clientRef: w.clientRef,
            billingCadence: w.billingCadence, billingConditions: w.billingConditions, accessNotes: w.accessNotes, siteBrief: w.siteBrief, partType: w.partType ?? '', outdoor: !!w.outdoor,
            ownerName: w.ownerName, ownerPhone: w.ownerPhone, ownerEmail: w.ownerEmail,
            tenantName: w.tenantName, tenantPhone: w.tenantPhone, tenantPhone2: w.tenantPhone2, tenantEmail: w.tenantEmail,
          }}
          onClose={() => setEditing(false)}
          onSubmit={async (v) => { await api(`/api/worksites/${id}`, { method: 'PATCH', body: v }); reload(); }}
        />
      )}
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.9rem', flexWrap: 'wrap' }}>
        <Link href="/app/chantiers" className="btn ghost">← Tous les chantiers</Link>
        <div className="row">
          {data.margin && (
            <a href={`/imprimer/chantier/${id}`} target="_blank" rel="noreferrer" className="btn">
              Résumé facturation →
            </a>
          )}
          {canSeeMails && <button className="btn" onClick={() => setDuplicating(true)}>Dupliquer le chantier</button>}
          <button className="btn" onClick={() => setEditing(true)}>{tr("Modifier")}</button>
        </div>
      </div>

      <div className="detail-hero worksite-reference-hero">
        <div className="detail-hero-content">
          <div className="eyebrow">Dossier {w.ref}</div>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'nowrap', gap: '1rem' }}>
            <h1>{w.title}</h1>
            <StatusBadge status={w.status} />
          </div>
          <div className="sub">{[w.address, w.box && `bte ${w.box}`, w.city].filter(Boolean).join(', ') || 'Adresse non renseignée'}</div>
          <div className="row detail-hero-tags">
            <PriorityBadge priority={w.priority} />
            <EntityBadge entity={w.entity} />
            <ScopeBadge scope={w.scope} />
            <BillingModeBadge billingMode={w.billingMode} />
            {w.statusRaw && w.statusRaw !== w.status && <span className="chip">{w.statusRaw}</span>}
          </div>
        </div>
      </div>

      {w.building?.photoThumbUrl && <details className="worksite-building-photo"><summary>Voir le bâtiment · {w.building.name}</summary><img src={w.building.photoThumbUrl} alt={w.building.name}/><Link href={`/app/immeubles/${w.building.id}`}>Ouvrir la fiche immeuble</Link></details>}
      <div className="page-tabs">
        <button className={`page-tab${tab === 'overview' ? ' active' : ''}`} onClick={() => setTab('overview')}>Vue d’ensemble</button>
        <button className={`page-tab${tab === 'planning' ? ' active' : ''}`} onClick={() => setTab('planning')}>{tr("Planning")}</button>
        {!isSales && <button className={`page-tab${tab === 'tasks' ? ' active' : ''}`} onClick={() => setTab('tasks')}>{tr("Tâches")}</button>}
        <button className={`page-tab${tab === 'finances' ? ' active' : ''}`} onClick={() => setTab('finances')}>{isSales ? 'Devis' : 'Finances & rentabilité'}</button>
        <button className={`page-tab${tab === 'photos' ? ' active' : ''}`} onClick={() => setTab('photos')}>Photos &amp; rapports <span className="n">{w.reports.length}</span></button>
        {!isSales && <button className={`page-tab${tab === 'files' ? ' active' : ''}`} onClick={() => setTab('files')}>Documents{filesInfo?.items.length ? <> <span className="n">{filesInfo.items.length}</span></> : null}</button>}
        {canSeeMails && <button className={`page-tab${tab === 'mails' ? ' active' : ''}`} onClick={() => setTab('mails')}>{tr("Suivi mails")}{mailsInfo?.items.length ? <> <span className="n">{mailsInfo.items.length}</span></> : null}</button>}
        {!isSales && <button className={`page-tab${tab === 'discussion' ? ' active' : ''}`} onClick={() => setTab('discussion')}>Discussion</button>}
      </div>

      {tab === 'overview' && (
        <>
          <SiteBrief worksiteId={w.id} value={w.siteBrief} description={w.description} canEdit={canSeeMails} onSaved={reload} />

          <Glance w={w} nextEvent={nextEvent} onTab={setTab} />

          <div className="chart-2col wide-left" style={{ alignItems: 'start' }}>
            <div>
              <div className="card card-pad" style={{ marginBottom: '1rem' }}>
                <div className="section-title" style={{ marginTop: 0 }}>Informations du chantier</div>
                <div className="info-grid">
                  <Info label="Client" value={w.client ? <Link href={`/app/contacts/${w.client.id}`}>{w.client.name}</Link> : '—'} />
                  {w.building && (
                    <Info label="Immeuble / ACP" value={<Link href={`/app/immeubles/${w.building.id}`}>{w.building.name}{w.building.syndic ? ` · ${w.building.syndic.name}` : ''}</Link>} />
                  )}
                  <Info label="Responsable" value={w.manager?.displayName ?? w.manager?.firstName ?? '—'} />
                  <Info label="Localisation" value={(() => {
                    const full = [w.address, w.box && `bte ${w.box}`, w.unitLabel, w.city].filter(Boolean).join(', ');
                    const q = [w.address, w.postalCode, w.city].filter(Boolean).join(' ');
                    return full ? <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`} target="_blank" rel="noreferrer">{full}</a> : '—';
                  })()} />
                  <Info label="Début des travaux" value={formatDateBE(w.startedOn)} />
                  <Info label="Fin prévisionnelle" value={formatDateBE(w.endedOn)} />
                  {(w.billToContact || w.billTo) && (
                    <Info
                      label="Facturé à"
                      value={w.billToContact ? <Link href={`/app/contacts/${w.billToContact.id}`}>{w.billToContact.name}</Link> : w.billTo}
                    />
                  )}
                  {w.accessNotes && <Info label="Accès et RDV" value={w.accessNotes} />}
                </div>
              </div>

              {(
                <div className="card card-pad" style={{ marginBottom: '1rem' }}>
                  <div className="wiz-section-head"><div className="section-title" style={{ marginTop: 0 }}>{tr("Personnes de contact")}</div><button className="btn" onClick={() => setEditingContacts(true)}>Gérer les contacts</button></div>{w.contacts.length === 0 && <p className="muted">Ajoutez les personnes à joindre pour les rendez-vous et le suivi.</p>}
                  <div className="info-grid">
                    {w.contacts.map((c) => (
                      <Info
                        key={c.id}
                        label={WORKSITE_CONTACT_ROLE_LABEL[c.role as keyof typeof WORKSITE_CONTACT_ROLE_LABEL] ?? c.role}
                        value={<span>{c.contactId ? <Link href={`/app/contacts/${c.contactId}`}>{c.name}</Link> : c.name}{c.unitLabel ? ` · ${c.unitLabel}` : ''}{c.phone && <> · <a href={`tel:${c.phone}`}>{c.phone}</a></>}{c.email ? ` · ${c.email}` : ''}{c.contactFor ? ` — ${WORKSITE_CONTACT_FOR_LABEL[c.contactFor as keyof typeof WORKSITE_CONTACT_FOR_LABEL] ?? c.contactFor}` : ''}</span>}
                      />
                    ))}
                  </div>
                </div>
              )}

              {(w.ownerName || w.tenantName) && (
                <details className="card card-pad" style={{ marginBottom: '1rem' }}>
                  <summary>Anciennes coordonnées · conservées</summary><p className="wiz-hint">Rattachez les personnes dans « Gérer les contacts ». Ces informations restent disponibles pour vérification.</p>
                  <div className="info-grid">
                    {w.ownerName && (
                      <Info label="Propriétaire · coordonnées historiques" value={`${w.ownerName}${w.ownerPhone ? ` · ${w.ownerPhone}` : ''}${w.ownerEmail ? ` · ${w.ownerEmail}` : ''}`} />
                    )}
                    {w.tenantName && (
                      <Info
                        label="Locataire · coordonnées historiques"
                        value={`${w.tenantName}${w.tenantPhone ? ` · ${w.tenantPhone}` : ''}${w.tenantPhone2 ? ` / ${w.tenantPhone2}` : ''}${w.tenantEmail ? ` · ${w.tenantEmail}` : ''}`}
                      />
                    )}
                  </div>
                </details>
              )}

              {w.description && (
                <details className="card card-pad" style={{ marginBottom: '1rem' }}>
                  <summary>Description du chantier</summary>
                  <p style={{ margin: '0.6rem 0 0', whiteSpace: 'pre-wrap' }}>{w.description}</p>
                </details>
              )}
            </div>

            <div className="card card-pad">
              <div className="section-title" style={{ marginTop: 0 }}>{tr("Dernière activité")}</div>
              {data.activity.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>Rien de récent.</p>
              ) : (
                <div className="activity-feed">
                  {data.activity.map((a) => (
                    <div key={a.id} className="activity-item">
                      <span className="activity-dot" />
                      <div>
                        <div className="activity-label">{a.label}</div>
                        <div className="activity-meta">{formatDateBE(a.at)}{a.by ? ` · ${a.by}` : ''}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

        </>
      )}

      {tab === 'planning' && <PlanningTab worksiteId={w.id} />}

      {tab === 'tasks' && !isSales && <WorksiteTasks worksiteId={w.id} />}

      {tab === 'finances' && (
        <>
          {data.margin && <WorksiteFinanceSummary margin={data.margin} worksiteId={w.id} billingName={w.billToContact?.name ?? w.billTo ?? w.client?.name ?? 'Non renseigné'} billingContactId={w.billToContact?.id ?? (w.billTo ? null : w.client?.id)} labour={data.margin.labour} documentCount={w.documents.length} />}
          {data.margin && (
            <>
              <WorksiteProfitability quoted={data.margin.quotedHt} invoiced={data.margin.invoicedHt} paid={data.margin.paidHt} totalCost={data.margin.totalCost} costs={[{label:'Main-d’œuvre',amount:data.margin.labourCost},{label:'Achats / matériaux',amount:data.margin.materialCost},{label:'Transport',amount:data.margin.vehicleCost}]} />
              {data.margin.partnerShare > 0 && <Kpi ic={Percent} label="Part GT (33 %)" value={<Money value={data.margin.partnerShare} />} sub="Apporteur d'affaire" />}
              <TransportDetail t={data.margin.transport} />
              <div className="chart-2col" style={{ marginBottom: '1.5rem' }}>
                {data.margin.totalCost > 0 && (
                  <div className="card card-pad">
                    <div className="eyebrow" style={{ marginBottom: '0.6rem' }}>Répartition des coûts</div>
                    <StackedBar
                      data={[
                        { label: 'Matériaux', total: data.margin.materialCost },
                        { label: "Main-d'œuvre", total: data.margin.labourCost },
                        { label: 'Véhicule', total: data.margin.vehicleCost },
                      ].filter((d) => d.total > 0)}
                    />
                  </div>
                )}
                {data.margin.quotedHt > 0 && (
                  <div className="card card-pad">
                    <div className="eyebrow" style={{ marginBottom: '0.9rem' }}>
                      Avancement <span className="hint">sur le devisé HT</span>
                    </div>
                    <ProgressBars
                      rows={[
                        { label: 'Facturé', value: data.margin.invoicedHt, of: data.margin.quotedHt, tone: 'primary' },
                        { label: 'Encaissé', value: data.margin.paidHt, of: data.margin.quotedHt, tone: 'gold' },
                        { label: 'Coûts engagés', value: data.margin.totalCost, of: data.margin.quotedHt, tone: 'muted' },
                      ]}
                    />
                  </div>
                )}
              </div>
              <WorksiteLabourDetail rows={data.margin.labour} />
            </>
          )}

          {/* Devis et factures séparés : un seul tableau mélangé devenait illisible dès qu'il y avait beaucoup de pièces */}
          {(() => {
            const quotes = w.documents.filter((d) => d.kind === 'quote');
            const invoices = w.documents.filter((d) => d.kind !== 'quote');
            const signed = (d: { kind: string; totalHt: number }) => (d.kind === 'credit_note' ? -Math.abs(d.totalHt) : d.totalHt);
            const byStatus = (list: typeof quotes) => {
              const m = new Map<string, { n: number; ht: number }>();
              for (const d of list) { const st = d.kind === 'credit_note' ? docStatus(d.status, d.kind, d.parentId).label : (DOC_STATUS[d.status] ?? d.status); const v = m.get(st) ?? { n: 0, ht: 0 }; v.n++; v.ht += signed(d); m.set(st, v); }
              return [...m.entries()].map(([st, v]) => `${v.n} ${st.toLowerCase()}`).join(' · ');
            };
            const table = (list: typeof quotes) => (
              <div className="tbl-wrap" style={list.length > 10 ? { maxHeight: 380, overflowY: 'auto' } : undefined}>
                <table className="tbl">
                  <thead><tr><th>Type</th><th>Numéro</th><th>{tr("Date")}</th><th style={{ textAlign: 'right' }}>HT</th><th>Statut</th></tr></thead>
                  <tbody>
                    {list.map((d) => (
                      <tr key={d.id}>
                        <td>{DOC_KIND[d.kind] ?? d.kind}</td>
                        <td className="mono"><Link href={`/app/documents/${d.id}`}>{d.number ?? d.draftRef ?? '—'}</Link></td>
                        <td className="tnum">{formatDateBE(d.issuedOn)}</td>
                        <td style={{ textAlign: 'right' }}><Money value={signed(d)} /></td>
                        <td>{d.kind === 'credit_note' ? <DocStatusBadge status={d.status} kind={d.kind} parentId={d.parentId} /> : <span className={`badge ${DOC_TONE[d.status] ?? ''}`}>{DOC_STATUS[d.status] ?? d.status}</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr><td colSpan={3}>Total HT</td><td style={{ textAlign: 'right' }}><Money value={list.reduce((sum, d) => sum + signed(d), 0)} /></td><td /></tr>
                  </tfoot>
                </table>
              </div>
            );
            return (
              <>
                <CollapsibleSection
                  title={tr("Devis")}
                  defaultOpen
                  summary={quotes.length ? `${quotes.length} · ${formatEuro(quotes.reduce((sum, d) => sum + d.totalHt, 0))} HT${byStatus(quotes) ? ` — ${byStatus(quotes)}` : ''}` : 'Aucun'}
                >
                  {quotes.length === 0 ? <p className="muted" style={{ margin: 0 }}>Aucun devis rattaché.</p> : table(quotes)}
                </CollapsibleSection>
                <CollapsibleSection
                  title={tr("Factures")}
                  hint="acomptes et notes de crédit compris"
                  defaultOpen
                  summary={invoices.length ? `${invoices.length} · ${formatEuro(invoices.reduce((sum, d) => sum + signed(d), 0))} HT${byStatus(invoices) ? ` — ${byStatus(invoices)}` : ''}` : 'Aucune'}
                >
                  {data.margin && data.margin.quotedHt > 0 && (
                    <InvoicedProgress invoicedHt={data.margin.invoicedHt} quotedHt={data.margin.quotedHt} />
                  )}
                  {invoices.length === 0 ? <p className="muted" style={{ margin: 0 }}>Aucune facture rattachée.</p> : table(invoices)}
                  <Link href={`/app/documents?worksiteId=${encodeURIComponent(w.id)}`} className="btn" style={{ marginTop: '0.7rem' }}>Documents de ce chantier</Link>
                </CollapsibleSection>
              </>
            );
          })()}

          <WorksiteExpenses worksiteId={w.id} />
        </>
      )}

      {tab === 'photos' && (
        <>
          <div className="row" style={{ justifyContent: 'flex-end', marginBottom: '1rem' }}>
            <Link href={`/app/fiche/${w.id}/rapport`} className="btn" title="Texte + photos, comme sur le terrain — la signature n'a de sens que si le client est présent">
              + Nouveau rapport
            </Link>
            <Link href={`/app/pv/new?worksite=${w.id}`} className="btn primary" title="Valider une prestation avec le client : réserves, signature, PDF">
              + PV de réception
            </Link>
          </div>
          {w.reports.length === 0 ? (
            <div className="card card-pad muted">Aucun rapport pour l’instant. Les ouvriers les créent depuis l’app mobile, ou utilisez le bouton ci-dessus.</div>
          ) : (
          <>
          {w.reports.some((r) => r.unitLabel) && (
            // chantier à plusieurs logements : où en est chaque étage (un rapport signé par client)
            <div className="card card-pad" style={{ marginBottom: '0.8rem' }}>
              <div className="muted" style={{ fontSize: '0.82rem', marginBottom: '0.4rem' }}>Rapports et PV par étage / logement</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                {[...new Set(w.reports.map((r) => r.unitLabel ?? 'Tout le chantier'))].map((u) => {
                  const mine = w.reports.filter((r) => (r.unitLabel ?? 'Tout le chantier') === u);
                  const rap = mine.filter((r) => r.kind !== 'reception'), pv = mine.filter((r) => r.kind === 'reception');
                  const ok = (l: typeof mine) => l.filter((r) => r.status === 'signed').length;
                  const parts = [
                    rap.length ? (ok(rap) ? `${ok(rap)} rapport${ok(rap) > 1 ? 's' : ''} signé${ok(rap) > 1 ? 's' : ''}` : 'rapport à signer') : null,
                    pv.length ? (ok(pv) ? `PV signé` : 'PV à signer') : null,
                  ].filter(Boolean);
                  const allOk = mine.every((r) => r.status === 'signed');
                  return <span key={u} className={`badge ${allOk ? 'ok' : 'warn'}`}>{u} · {parts.join(' · ')}</span>;
                })}
              </div>
            </div>
          )}
          {rlb && <Lightbox items={rlb.items} index={rlb.index} onClose={() => setRlb(null)} />}
          {delErr && <div className="badge warn" style={{ marginBottom: '0.6rem', padding: '0.4rem 0.7rem' }}>{delErr}</div>}
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
            {w.reports.map((r) => (
              <div key={r.id} className="card card-pad">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>{formatDateBE(r.date)}</strong>
                  {r.status === 'signed'
                    ? <span className="badge ok">Signé{r.clientName ? ` · ${r.clientName}` : ''}</span>
                    : <span className="badge warn">{tr("Brouillon")}</span>}
                </div>
                {r.kind === 'reception' && <div><span className="badge primary">PV de réception{r.receptionResult === 'with_reserves' ? ' · avec réserves' : r.receptionResult === 'refused' ? ' · refusé' : ''}</span></div>}
                {r.unitLabel && <div style={{ fontWeight: 600, fontSize: '0.88rem', marginTop: '0.2rem' }}>{r.unitLabel}</div>}
                <div className="muted" style={{ fontSize: '0.82rem' }}>par {r.authorName}</div>
                {r.workDone && <p style={{ fontSize: '0.88rem', margin: '0.4rem 0 0', whiteSpace: 'pre-wrap' }}>{r.workDone.slice(0, 160)}</p>}
                {r.photos.length > 0 && (
                  <div style={{ display: 'flex', gap: 4, marginTop: '0.5rem', flexWrap: 'wrap' }}>
                    {r.photos.slice(0, 4).map((p, k) => (
                      <button key={p.id} type="button" onClick={() => setRlb({ items: r.photos.map((x) => ({ id: x.id, url: x.url, thumbUrl: x.thumbUrl, date: r.date, caption: r.unitLabel ?? null })), index: k })}
                        style={{ padding: 0, border: 0, background: 'none', cursor: 'zoom-in' }} aria-label="Agrandir la photo">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={p.thumbUrl ?? p.url} alt="" style={{ width: 52, height: 52, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--line)', display: 'block' }} />
                      </button>
                    ))}
                    {r.photos.length > 4 && <button type="button" className="muted" onClick={() => setRlb({ items: r.photos.map((x) => ({ id: x.id, url: x.url, thumbUrl: x.thumbUrl, date: r.date, caption: r.unitLabel ?? null })), index: 4 })} style={{ fontSize: '0.8rem', alignSelf: 'center', border: 0, background: 'none', cursor: 'pointer' }}>+{r.photos.length - 4}</button>}
                  </div>
                )}
                <div className="row" style={{ gap: '0.4rem', marginTop: '0.6rem' }}>
                  {r.kind === 'reception'
                    ? <Link className="btn" style={{ padding: '0.25rem 0.6rem', fontSize: '0.78rem' }} href={`/app/pv/${r.id}`}>Ouvrir le PV →</Link>
                    : <a className="btn" style={{ padding: '0.25rem 0.6rem', fontSize: '0.78rem' }} href={`/rapport/${r.id}`} target="_blank" rel="noreferrer">Voir / imprimer →</a>}
                  {(r.status !== 'signed' || canSeeMails) && (delAsk === r.id ? (
                    <>
                      <button className="btn" style={{ padding: '0.25rem 0.6rem', fontSize: '0.78rem', color: 'var(--crit)', borderColor: 'var(--crit)' }}
                        onClick={async () => { setDelErr(null); try { await api(`/api/reports/${r.id}`, { method: 'DELETE' }); setDelAsk(null); reload(); } catch (e) { setDelErr((e as Error).message); } }}>{r.status === 'signed' ? `Oui, supprimer ${r.kind === 'reception' ? 'ce PV signé' : 'ce rapport signé'}` : 'Oui, supprimer'}</button>
                      <button className="btn ghost" style={{ padding: '0.25rem 0.6rem', fontSize: '0.78rem' }} onClick={() => setDelAsk(null)}>Annuler</button>
                    </>
                  ) : (
                    <button className="btn ghost" style={{ padding: '0.25rem 0.6rem', fontSize: '0.78rem' }} title={r.status === 'signed' ? 'Supprimer définitivement (rapport de test, signé par erreur…) — le client ne le verra plus' : 'Supprimer ce brouillon (photos comprises)'} onClick={() => { setDelAsk(r.id); setDelErr(null); }}>Supprimer</button>
                  ))}
                  {r.status === 'signed' && (
                    <button
                      className="btn primary"
                      style={{ padding: '0.25rem 0.6rem', fontSize: '0.78rem' }}
                      disabled={invoicing === r.id}
                      onClick={() => invoiceFromReport(r)}
                      title="Ouvre une nouvelle facture pré-remplie (chantier, client) pour ce chantier"
                    >
                      {invoicing === r.id ? 'Création…' : 'Facturer →'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
          </>
          )}
          {!isSales && <WorksiteMediaGallery worksiteId={w.id} />}
        </>
      )}

      {tab === 'files' && !isSales && (
        <>
          <CdcCard worksiteId={w.id} />
          <WorksiteFiles key={w.id} worksiteId={w.id} onChanged={reloadFiles} />
        </>
      )}

      {tab === 'mails' && canSeeMails && <WorksiteMails key={w.id} worksiteId={w.id} onChanged={reloadMails} />}

      {tab === 'discussion' && !isSales && <MessagingWorkspace key={w.id} worksiteId={w.id}/>}
    </>
  );
}

/** Barre « facturé vs devisé », sous la table Devis & factures (le donut « Avancement » en résume l'essentiel plus haut). */
function InvoicedProgress({ invoicedHt, quotedHt }: { invoicedHt: number; quotedHt: number }) {
  const pct = Math.max(0, Math.round((invoicedHt / quotedHt) * 100));
  return (
    <div style={{ marginBottom: '1rem' }}>
      <div className="row" style={{ justifyContent: 'space-between', fontSize: '0.85rem', marginBottom: '0.3rem' }}>
        <span className="muted">Facturé à ce jour</span>
        <strong>{formatEuro(invoicedHt)} / {formatEuro(quotedHt)} devisé · {pct}%</strong>
      </div>
      <div className="progress-bar">
        <div className={`progress-fill${pct > 100 ? ' over' : ''}`} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
    </div>
  );
}

interface WsExpense {
  id: string; date: string | null; docNumber: string | null; supplier: string | null;
  categoryLabel: string | null; ht: number; ttc: number | null; paid: boolean; hasPdf: boolean;
  paidAmount?: number; remainingAmount?: number;
}

function WorksiteExpenses({ worksiteId }: { worksiteId: string }) {
  const { data } = useApi<{ items: WsExpense[]; totals: { ht: number; ttc: number; unpaidTtc: number } }>(
    `/api/finance/expenses?worksiteId=${worksiteId}`,
  );
  return (
    <CollapsibleSection
      title={tr("Dépenses")}
      summary={data ? `${data.items.length} · ${formatEuro(data.totals.ht)} HT` : undefined}
    >
      {!data ? <p className="muted" style={{ margin: 0 }}>Chargement…</p>
        : data.items.length === 0 ? <p className="muted" style={{ margin: 0 }}>Aucune facture d’achat rattachée à ce chantier.</p>
        : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>{tr("Date")}</th><th>{tr("Fournisseur")}</th><th>{tr("Catégorie")}</th><th style={{ textAlign: 'right' }}>HT</th><th style={{ textAlign: 'right' }}>TTC</th><th>Statut</th></tr></thead>
              <tbody>
                {data.items.map((e) => (
                  <tr key={e.id}>
                    <td className="tnum">{formatDateBE(e.date)}</td>
                    <td>{e.supplier ?? '—'} {e.hasPdf && '📎'}</td>
                    <td>{e.categoryLabel ?? '—'}</td>
                    <td style={{ textAlign: 'right' }}><Money value={e.ht} /></td>
                    <td style={{ textAlign: 'right' }}><Money value={e.ttc ?? e.ht} /></td>
                    <td>
                      <span className={`badge ${e.paid ? 'ok' : 'warn'}`}>{e.paid ? tr("Payé") : (e.paidAmount ?? 0) > 0.01 ? tr("Partiellement payé") : tr("Non payé")}</span>
                      {!e.paid && (e.paidAmount ?? 0) > 0.01 && <div className="muted" style={{ fontSize: '0.76rem', marginTop: 3 }}>Payé : <Money value={e.paidAmount ?? 0} /><br />Reste : <Money value={e.remainingAmount ?? 0} /></div>}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={3}>Total</td><td style={{ textAlign: 'right' }}><Money value={data.totals.ht} /></td><td style={{ textAlign: 'right' }}><Money value={data.totals.ttc} /></td><td /></tr></tfoot>
            </table>
          </div>
        )}
      <Link href="/app/achats" className="btn" style={{ marginTop: '0.7rem', padding: '0.2rem 0.6rem', fontSize: '0.78rem' }}>Toutes les dépenses →</Link>
    </CollapsibleSection>
  );
}

function formatEuro(n: number): string {
  return new Intl.NumberFormat('fr-BE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n);
}

const DOC_KIND: Record<string, string> = { quote: 'Devis', invoice: 'Facture', credit_note: 'Note de crédit', deposit_invoice: 'Acompte' };
const DOC_STATUS: Record<string, string> = {
  draft: 'Brouillon', sent: 'Envoyé', accepted: 'Accepté', declined: 'Décliné', expired: 'Expiré',
  paid: 'Payé', partial: 'Payée partiellement', overdue: 'En retard', credited: 'Annulé',
};
const DOC_TONE: Record<string, string> = {
  paid: 'ok', accepted: 'ok', sent: 'primary', overdue: 'crit', declined: 'crit', partial: 'warn',
};

function TransportDetail({ t }: { t: NonNullable<Detail['margin']>['transport'] }) {
  if (!t.trips.length) {
    return t.note
      ? <p className="hint" style={{ marginTop: '-0.8rem', marginBottom: '1.5rem' }}>Transport : {t.note}</p>
      : null;
  }
  return (
    <CollapsibleSection
      icon="🚐"
      title="Détail transport"
      hint={t.note ?? undefined}
      summary={`${t.trips.length} trajet${t.trips.length > 1 ? 's' : ''} · ${new Intl.NumberFormat('fr-BE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(t.cost)}`}
    >
      <div className="tbl-wrap">
        <table className="tbl">
          <thead><tr><th>{tr("Date")}</th><th>{tr("Véhicule")}</th><th style={{ textAlign: 'right' }}>Km A/R</th><th style={{ textAlign: 'right' }}>Route</th><th style={{ textAlign: 'right' }}>Fixe/jour</th><th style={{ textAlign: 'right' }}>Total</th></tr></thead>
          <tbody>
            {t.trips.map((tr, i) => (
              <tr key={i}>
                <td className="tnum">{formatDateBE(tr.date)}</td>
                <td>{tr.vehicleLabel}</td>
                <td className="tnum" style={{ textAlign: 'right' }}>{tr.roundTripKm || '—'}</td>
                <td style={{ textAlign: 'right' }}><Money value={tr.fuelCost} /></td>
                <td style={{ textAlign: 'right' }}><Money value={tr.fixedCost} /></td>
                <td style={{ textAlign: 'right' }}><Money value={tr.cost} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </CollapsibleSection>
  );
}

interface ProgramLot { id: string; quoteId: string | null; title: string; budgetHt: number; days: number; startDay: string; startPart: number; endDay: string; endPart: number; plannedAt: string | null }

/**
 * Onglet Planning : en haut le PROGRAMME prévisionnel d'après le devis (Gantt par poste, dates ajustables) — il n'écrit rien dans le planning des équipes ;
 * en bas les interventions réellement planifiées pour les équipes. « Créer dans le planning » transforme le programme en créneaux « à confirmer », après validation.
 */
function PlanningTab({ worksiteId }: { worksiteId: string }) {
  const { data, reload: reloadEvents } = useApi<{ items: Parameters<typeof eventsToGantt>[0] }>(`/api/planning?worksiteId=${worksiteId}`);
  const { data: prog, reload: reloadProg } = useApi<{ lots: ProgramLot[] }>(`/api/quote-tools/worksite/${worksiteId}/program`);
  const rows = useMemo(() => eventsToGantt(data?.items ?? []), [data]);
  const lots = prog?.lots ?? [];
  const progRows: GanttRow[] = useMemo(() => lots.map((l) => ({
    id: l.id, label: l.title, sub: `${String(l.days).replace('.', ',')} j · ${l.budgetHt.toLocaleString('fr-BE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })}${l.plannedAt ? ' · dans le planning' : ''}`,
    startDay: l.startDay, startPart: l.startPart === 0.5 ? 0.5 : 0, endDay: l.endDay, endPart: l.endPart === 0.5 ? 0.5 : 1, tentative: !l.plannedAt,
  })), [lots]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = lots.filter((l) => !l.plannedAt);

  async function run(fn: () => Promise<string | void>) {
    setBusy(true); setMsg(null);
    try { const t = await fn(); if (t) setMsg({ ok: true, text: t }); reloadProg(); reloadEvents(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); }
  }
  const patch = (l: ProgramLot, body: { startDay?: string; endDay?: string }) => run(async () => { await api(`/api/quote-tools/program/${l.id}`, { method: 'PATCH', body }); });
  const toPlanning = () => {
    if (!window.confirm(`Créer ${pending.length} lot${pending.length > 1 ? 's' : ''} dans le planning des équipes ? Les créneaux seront « à confirmer » (rien n’est envoyé à Google Agenda avant leur confirmation).`)) return;
    run(async () => { const r = await api<{ lots: number; created: number }>(`/api/quote-tools/worksite/${worksiteId}/program/to-planning`, { method: 'POST', body: {} }); return `${r.lots} lot${r.lots > 1 ? 's' : ''} créé${r.lots > 1 ? 's' : ''} dans le planning (${r.created} créneaux « à confirmer »).`; });
  };
  const remove = () => {
    if (!window.confirm('Supprimer le programme ? Les lots déjà créés dans le planning des équipes ne sont pas touchés.')) return;
    run(async () => { for (const q of new Set(pending.map((l) => l.quoteId).filter(Boolean))) await api(`/api/quote-tools/${q}/plan`, { method: 'DELETE' }); return 'Programme supprimé.'; });
  };

  return (
    <div style={{ display: 'grid', gap: '1rem' }}>
      <section className="card card-pad">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
          <div className="section-title" style={{ margin: 0 }}>Programme prévisionnel</div>
          <div className="row" style={{ gap: '0.4rem' }}>
            {pending.length > 0 && <button className="btn primary" disabled={busy} onClick={toPlanning}>Créer dans le planning des équipes</button>}
            {pending.length > 0 && <button className="btn" disabled={busy} onClick={remove}>Supprimer le programme</button>}
          </div>
        </div>
        {msg && <div className={`badge ${msg.ok ? 'ok' : 'crit'}`} style={{ marginBottom: '0.6rem', padding: '0.4rem 0.7rem' }}>{msg.text}</div>}
        {!prog ? <p className="muted" style={{ margin: 0 }}>Chargement…</p>
          : lots.length === 0 ? <p className="muted" style={{ margin: 0 }}>Aucun programme. Depuis le devis accepté, « Planning » propose un programme d’après son budget : il s’affiche ici, sans rien écrire dans le planning des équipes.</p>
          : (
            <>
              <p className="muted" style={{ margin: '0 0 0.6rem', fontSize: '0.84rem' }}>Proposition d’après le budget du devis (hachuré = pas encore dans le planning des équipes). Ajuste les dates, puis crée-le dans le planning quand tu le valides.</p>
              <GanttChart rows={progRows} />
              <div className="tbl-wrap" style={{ marginTop: '0.8rem' }}>
                <table className="tbl">
                  <thead><tr><th>Lot</th><th style={{ textAlign: 'right' }}>Durée</th><th>Début</th><th>Fin</th><th /></tr></thead>
                  <tbody>
                    {lots.map((l) => (
                      <tr key={l.id}>
                        <td>{l.title}</td>
                        <td style={{ textAlign: 'right' }}>{String(l.days).replace('.', ',')} j</td>
                        <td><input className="input" type="date" disabled={busy || !!l.plannedAt} defaultValue={l.startDay} key={`s${l.startDay}`} onBlur={(e) => e.target.value && e.target.value !== l.startDay && patch(l, { startDay: e.target.value })} /></td>
                        <td><input className="input" type="date" disabled={busy || !!l.plannedAt} defaultValue={l.endDay} key={`e${l.endDay}`} onBlur={(e) => e.target.value && e.target.value !== l.endDay && patch(l, { endDay: e.target.value })} /></td>
                        <td>{l.plannedAt ? <span className="badge ok">dans le planning</span> : <span className="badge plain">proposé</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
      </section>

      <section className="card card-pad">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: '0.5rem' }}>
          <div className="section-title" style={{ margin: 0 }}>{tr("Planning")} · interventions des équipes</div>
          <Link href="/app/planning" className="hint">Ouvrir le planning des équipes →</Link>
        </div>
        {!data ? <p className="muted" style={{ margin: 0 }}>Chargement…</p>
          : rows.length === 0 ? <p className="muted" style={{ margin: 0 }}>Aucune intervention planifiée sur ce chantier.</p>
          : <GanttChart rows={rows} />}
      </section>
    </div>
  );
}

/** Ce qu'il faut voir en premier sur un chantier : la prochaine intervention, les tâches ouvertes, ce qui reste à encaisser et le dernier rapport. */
function Glance({ w, nextEvent, onTab }: { w: Detail['worksite']; nextEvent: Detail['worksite']['events'][number] | null; onTab: (t: 'planning' | 'tasks' | 'finances' | 'photos') => void }) {
  const isSales = useAuth().user?.role === 'sales';
  const { data: tasks } = useApi<{ items: { id: string; title: string; status: string; dueOn: string | null }[] }>(isSales ? null : `/api/worksites/${w.id}/tasks`);
  const now = new Date();
  const upcoming = nextEvent && new Date(nextEvent.endAt) >= now ? nextEvent : null;
  const team = upcoming ? [...new Set(upcoming.assignments.map((a) => a.person.displayName || a.person.firstName))] : [];
  const open = (tasks?.items ?? []).filter((t) => t.status !== 'done');
  const late = open.filter((t) => t.dueOn && new Date(t.dueOn) < now);
  const unpaid = w.documents.filter((d) => (d.kind === 'invoice' || d.kind === 'deposit_invoice') && ['sent', 'partial', 'overdue'].includes(d.status));
  const unpaidHt = unpaid.reduce((sum, d) => sum + d.totalHt, 0);
  const waiting = w.documents.filter((d) => d.kind === 'quote' && d.status === 'sent');
  const lastReport = [...w.reports].sort((a, b) => +new Date(b.date) - +new Date(a.date))[0] ?? null;
  return (
    <div className="glance">
      <button type="button" className="glance-tile" onClick={() => onTab('planning')}>
        <div className="k">Prochaine intervention</div>
        <div className="v">{upcoming ? formatDateBE(upcoming.startAt) : 'Rien de planifié'}</div>
        <div className="s">{upcoming ? (team.length ? team.join(', ') : 'Équipe à désigner') : 'Voir le planning →'}</div>
      </button>
      {!isSales && <button type="button" className="glance-tile" onClick={() => onTab('tasks')}>
        <div className="k">Tâches ouvertes</div>
        <div className="v">{tasks ? open.length : '…'}</div>
        <div className={`s${late.length ? ' crit' : ''}`}>{!tasks ? ' ' : late.length ? `${late.length} en retard` : open.length ? open.slice(0, 2).map((t) => t.title).join(' · ') : 'Tout est fait'}</div>
      </button>}
      <button type="button" className="glance-tile" onClick={() => onTab('finances')}>
        <div className="k">{isSales ? 'Devis' : 'Factures à encaisser'}</div>
        <div className="v">{isSales ? (waiting.length ? `${waiting.length} en attente` : 'Aucun en attente') : unpaid.length ? `${unpaid.length} · ${eur(unpaidHt)} HT` : 'Aucune'}</div>
        <div className="s">{waiting.length ? `${waiting.length} devis en attente de réponse` : unpaid.length ? unpaid.slice(0, 2).map((d) => d.number ?? 'brouillon').join(' · ') : tr("Rien en attente")}</div>
      </button>
      <button type="button" className="glance-tile" onClick={() => onTab('photos')}>
        <div className="k">Dernier rapport</div>
        <div className="v">{lastReport ? formatDateBE(lastReport.date) : tr("Aucun")}</div>
        <div className="s">{lastReport ? [lastReport.authorName, lastReport.workDone].filter(Boolean).join(' · ') : 'Les rapports des ouvriers apparaissent ici'}</div>
      </button>
    </div>
  );
}

/** Cahiers des charges du chantier (générés depuis un devis) : accès direct, ou comment en créer un. */
function CdcCard({ worksiteId }: { worksiteId: string }) {
  const { data } = useApi<{ items: { id: string; title: string; status: string; updatedAt: string }[] }>(`/api/cdc?worksiteId=${worksiteId}`);
  if (!data) return null;
  return (
    <section className="card card-pad" style={{ marginBottom: '1rem' }}>
      <div className="section-title" style={{ marginTop: 0 }}>Cahier des charges</div>
      {data.items.length === 0 ? (
        <p className="muted" style={{ margin: 0, fontSize: '0.88rem' }}>Aucun pour l’instant. Ouvre le devis du chantier et clique sur « Générer le cahier des charges » : il fixe ce qui est compris ou non, les finitions et le choix des produits.</p>
      ) : (
        <div style={{ display: 'grid', gap: '0.4rem' }}>
          {data.items.map((c) => (
            <Link key={c.id} href={`/app/cdc/${c.id}`} className="row" style={{ justifyContent: 'space-between', gap: '0.6rem' }}>
              <span>{c.title}</span>
              <span className={`badge ${c.status === 'validated' ? 'ok' : 'warn'}`}>{c.status === 'validated' ? 'Validé' : tr("Brouillon")}</span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="info-cell">
      <div className="k">{label}</div>
      <div className="v">{value}</div>
    </div>
  );
}

/**
 * « À faire sur place » : quelques lignes sur les travaux à réaliser, en tête de la fiche — ce que l'équipe doit
 * savoir en arrivant. Modifiable directement ici (bureau).
 */
function SiteBrief({ worksiteId, value, description, canEdit, onSaved }: { worksiteId: string; value: string | null; description: string | null; canEdit: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { if (!editing) setText(value ?? ''); }, [value, editing]);

  async function save() {
    setBusy(true); setErr('');
    try {
      await api(`/api/worksites/${worksiteId}`, { method: 'PATCH', body: { siteBrief: text.trim() || null } });
      setEditing(false);
      onSaved();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <section className="card card-pad" style={{ marginBottom: '1rem', borderLeft: '4px solid var(--primary)' }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
        <div className="section-title" style={{ margin: 0 }}>À faire sur place</div>
        {canEdit && !editing && <button className="btn" onClick={() => setEditing(true)}>{value ? 'Modifier' : 'Écrire le résumé'}</button>}
      </div>
      {editing ? (
        <div style={{ display: 'grid', gap: '0.5rem' }}>
          <textarea
            className="input"
            rows={6}
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'Une ligne par point, par exemple :\n- Démonter l’ancienne baignoire, poser le receveur de douche\n- Carrelage mural 60×120 (choix client à confirmer)\n- Attention : clé chez le concierge, ascenseur à protéger'}
            style={{ resize: 'vertical', fontFamily: 'inherit' }}
          />
          {!text && description && (
            <button type="button" className="btn ghost" style={{ justifySelf: 'start' }} onClick={() => setText(description)}>Reprendre la description du chantier</button>
          )}
          {err && <p role="alert" className="badge crit" style={{ margin: 0 }}>{err}</p>}
          <div className="row" style={{ gap: '0.5rem' }}>
            <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Enregistrement…' : 'Enregistrer'}</button>
            <button className="btn" onClick={() => { setEditing(false); setText(value ?? ''); }}>Annuler</button>
          </div>
        </div>
      ) : value ? (
        <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{value}</div>
      ) : (
        <p className="muted" style={{ margin: 0 }}>
          Pas encore de résumé. {canEdit ? 'Quelques lignes sur les travaux à réaliser et les points d’attention : c’est la première chose que l’équipe verra.' : ''}
        </p>
      )}
    </section>
  );
}
