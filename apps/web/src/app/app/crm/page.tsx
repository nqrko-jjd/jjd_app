'use client';
import { tr } from '@/lib/ui-language';
import { SkeletonRows, ErrorState } from '@/components/States';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useApi } from '@/lib/use-api';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { PageHead, Money, formatDateBE, stageLabel, setStageLabels } from '@/lib/ui';
import { FormModal, type FieldDef } from '@/components/FormModal';
import { Lightbox } from '@/components/Lightbox';
import {
  CRM_OPEN_STAGES, CRM_SOURCES, CRM_CLIENT_TYPES, CRM_CLIENT_TYPE_LABEL, CRM_ACTIVITY_KINDS, CRM_ACTIVITY_LABEL,
  CRM_ARCHIVE_REASONS, CRM_ARCHIVE_REASON_LABEL, CRM_LOST_REASONS, INTERVENTION_PROBLEM_TYPES, INTERVENTION_PROBLEM_TYPE_LABEL,
} from '@jjd/shared';
import { RequestBriefCard } from '@/components/RequestBriefCard';
import { DocStatusBadge } from '@/lib/doc-ui';
import type { RequestBrief } from '@jjd/shared';
import { Plus, Phone, Mail, MapPin, CalendarClock, FileText, Archive, Trash2, RotateCcw, Trophy, X } from 'lucide-react';

type ClientType = (typeof CRM_CLIENT_TYPES)[number];
type ActivityKind = (typeof CRM_ACTIVITY_KINDS)[number];

interface Opp {
  requestBrief?: RequestBrief | null;
  id: string; title: string; stage: string; estimatedValue: number | null;
  source: string | null; nextActionOn: string | null; nextActionNote: string | null;
  clientType: ClientType | null; lastActivityAt: string | null; createdAt: string; updatedAt: string;
  contact: { id: string; name: string; phone: string | null; email: string | null; kind: string | null; address?: string | null; postalCode?: string | null; city?: string | null } | null;
  acp: { id: string; name: string } | null;
  owner: { id: string; email: string; person: { displayName: string | null; firstName: string | null } | null } | null;
  worksite?: { id: string; ref: string; status: string } | null;
  problemType: string | null; unitLabel: string | null; urgent: boolean;
  onSiteContactName: string | null; onSiteContactPhone: string | null;
  accessNotes: string | null; visitPreference: string | null;
  note: string | null; lostReason: string | null; archivedReason: string | null; archivedNote: string | null;
  photos: { id: string; url: string; thumbUrl: string | null }[];
  activities: { id?: string; kind: ActivityKind; at: string; note: string | null; authorName?: string | null }[];
}
interface Board { columns: { stage: string; label?: string; items: Opp[] }[]; today: Opp[]; noAction: number; stages?: { key: string; label: string; hidden: boolean }[] }

const ACT_ICON: Record<ActivityKind, string> = { call: '📞', email: '✉️', sms: '💬', meeting: '🤝', visit: '🔎', quote: '📄', note: '📝' };
const sourceLabel = (s: string | null) => CRM_SOURCES.find((x) => x.value === s)?.label ?? s;
const dayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
function dueState(iso: string | null): 'late' | 'today' | 'later' | null {
  if (!iso) return null;
  const t = new Date(iso).getTime(); const s = dayStart();
  return t < s ? 'late' : t < s + 864e5 ? 'today' : 'later';
}
function ago(iso: string | null) {
  if (!iso) return null;
  const d = Math.floor((dayStart() + 864e5 - new Date(iso).getTime()) / 864e5);
  return d <= 0 ? 'aujourd’hui' : d === 1 ? 'hier' : `il y a ${d} j`;
}
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const inDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return isoDay(d); };

export default function CrmPage() {
  return (
    <Suspense fallback={<SkeletonRows />}>
      <CrmInner />
    </Suspense>
  );
}

function CrmInner() {
  const sp = useSearchParams();
  const [mine, setMine] = useState(false);
  const { data, loading, error, reload } = useApi<Board>(`/api/crm${mine ? '?mine=1' : ''}`);
  const [creating, setCreating] = useState(sp.get('new') === '1');
  const [openId, setOpenId] = useState<string | null>(sp.get('id'));
  const [actionError, setActionError] = useState('');
  const [moving, setMoving] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [view, setView] = useState<'board' | 'closed'>('board');
  // glisser-déposer d'une carte vers une autre colonne (souris) ; la liste « Étape » reste pour le tactile et le clavier
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const [editingStages, setEditingStages] = useState(false);
  // écran étroit : la pipeline devient une liste avec choix de l'étape (les colonnes n'y tiennent pas)
  const [narrow, setNarrow] = useState(false);
  const [mobileStage, setMobileStage] = useState('');
  useEffect(() => { const m = window.matchMedia('(max-width: 720px)'); const on = () => setNarrow(m.matches); on(); m.addEventListener('change', on); return () => m.removeEventListener('change', on); }, []);
  const { user } = useAuth();

  async function move(id: string, stage: string) {
    if (moving) return;
    setMoving(id); setActionError('');
    try { await api(`/api/crm/${id}`, { method: 'PATCH', body: { stage } }); reload(); }
    catch (e) { setActionError(e instanceof Error ? e.message : 'Impossible de changer l’étape.'); }
    finally { setMoving(null); }
  }

  const match = (o: Opp) => {
    if (type && o.clientType !== type) return false;
    if (!q.trim()) return true;
    const n = q.trim().toLowerCase();
    return [o.title, o.contact?.name, o.acp?.name, o.note].some((x) => x?.toLowerCase().includes(n));
  };
  setStageLabels(data?.stages);
  const columns = data?.columns.map((c) => ({ ...c, items: c.items.filter(match) })) ?? [];
  const today = (data?.today ?? []).filter(match);
  const openValue = columns.reduce((s, c) => s + c.items.reduce((t, o) => t + (o.estimatedValue ?? 0), 0), 0);
  const leads = columns.find((c) => c.stage === 'to_prospect')?.items.length ?? 0;

  const createFields: FieldDef[] = [
    { name: 'title', label: 'Projet / besoin', required: true, full: true, placeholder: 'ex. Entretien courant de l’immeuble, salle de bain…' },
    { name: 'contactId', label: 'Client ou prospect', type: 'contact', contactTypeFilter: 'client', placeholder: 'Nom du client ou du prospect…' },
    { name: 'clientType', label: 'Type de client', type: 'select', options: CRM_CLIENT_TYPES.map((t) => ({ value: t, label: CRM_CLIENT_TYPE_LABEL[t] })) },
    { name: 'acpId', label: 'Immeuble / ACP / projet (facultatif)', type: 'contact', contactTypeFilter: 'client', contactKindFilter: ['acp', 'developer'], placeholder: 'Nom de l’immeuble…' },
    { name: 'source', label: 'Origine', type: 'select', options: CRM_SOURCES.filter((s) => s.value !== 'email-ia' && s.value !== 'devis envoyé').map((s) => ({ value: s.value, label: s.label })) },
    { name: 'estimatedValue', label: 'Budget estimé HT (€)', type: 'number', placeholder: 'si connu' },
    { name: 'nextActionOn', label: 'Prochaine action le', type: 'date' },
    { name: 'nextActionNote', label: 'Prochaine action', placeholder: 'ex. Rappeler pour fixer la visite' },
    { name: 'note', label: 'Besoin et points à clarifier', type: 'textarea', full: true },
  ];

  const renderCard = (o: Opp, draggable = true) => {
                      const st = dueState(o.nextActionOn);
                      const last = o.activities?.[0];
                      return (
                        <div key={o.id} className={`kanban-card${dragId === o.id ? ' dragging' : ''}`} aria-busy={moving === o.id}
                          draggable={draggable && moving === null}
                          onDragStart={(e) => { e.dataTransfer.setData('text/plain', o.id); e.dataTransfer.effectAllowed = 'move'; setDragId(o.id); }}
                          onDragEnd={() => { setDragId(null); setOverCol(null); }}>
                          <div className="crm-card-top">
                            <span className="eyebrow-mini">{o.contact?.name ?? o.acp?.name ?? 'Client à préciser'}</span>
                            {o.clientType && <span className="chip">{CRM_CLIENT_TYPE_LABEL[o.clientType]}</span>}
                          </div>
                          <button type="button" className="crm-card-title" onClick={() => setOpenId(o.id)}>{o.title}</button>
                          <div className="row" style={{ gap: '0.3rem', flexWrap: 'wrap' }}>
                            {o.urgent && <span className="badge crit" style={{ fontSize: '0.68rem' }}>Urgent</span>}
                            {o.source && <span className="badge plain" style={{ fontSize: '0.68rem' }}>{o.source === 'email-ia' ? '🤖 Mail (à vérifier)' : sourceLabel(o.source)}</span>}
                            {o.worksite && <a className="badge" style={{ fontSize: '0.68rem' }} href={`/app/chantiers/${o.worksite.id}`}>🏗 {o.worksite.ref}</a>}
                            {o.photos.length > 0 && <span className="badge plain" style={{ fontSize: '0.68rem' }}>📷 {o.photos.length}</span>}
                          </div>
                          {o.estimatedValue != null && <div className="amount"><Money value={o.estimatedValue} /></div>}
                          {o.nextActionOn ? (
                            <div className={`crm-next ${st}`}>
                              <CalendarClock size={13} /> {st === 'today' ? 'Aujourd’hui' : formatDateBE(o.nextActionOn)}{o.nextActionNote ? ` · ${o.nextActionNote}` : ''}
                            </div>
                          ) : <div className="crm-next none">Pas de prochaine action</div>}
                          {last && <div className="muted" style={{ fontSize: '0.74rem', marginTop: '0.3rem' }}>{ACT_ICON[last.kind]} {CRM_ACTIVITY_LABEL[last.kind]} {ago(last.at)}</div>}
                          <div className="crm-card-actions">
                            {o.contact?.phone && <a className="btn ghost small" href={`tel:${o.contact.phone}`} title={o.contact.phone}><Phone size={14} /></a>}
                            {o.contact?.email && <a className="btn ghost small" href={`mailto:${o.contact.email}`} title={o.contact.email}><Mail size={14} /></a>}
                            <select className="select" aria-label={`Étape : ${o.title}`} disabled={moving !== null} value={o.stage} onChange={(e) => move(o.id, e.target.value)}>
                              {CRM_OPEN_STAGES.map((s) => <option key={s} value={s}>{stageLabel(s)}</option>)}
                            </select>
                          </div>
                        </div>
                      );
  };

  return (
    <>
      <PageHead
        eyebrow="CRM & Marketing"
        title="Pipeline"
        sub="Du premier contact à la signature"
        action={<button className="btn primary" onClick={() => setCreating(true)}><Plus size={15} strokeWidth={2} /> Nouvelle affaire</button>}
      />

      {creating && (
        <FormModal
          title="Nouvelle affaire"
          fields={createFields}
          initial={{ stage: 'to_prospect', nextActionOn: inDays(1), nextActionNote: 'Premier appel' }}
          onClose={() => setCreating(false)}
          onSubmit={async (v) => { const r = await api<{ opportunity: { id: string } }>('/api/crm', { method: 'POST', body: v }); reload(); setOpenId(r.opportunity.id); }}
        />
      )}
      {openId && <DealPanel id={openId} onClose={() => setOpenId(null)} onChanged={reload} />}
      {editingStages && data?.stages && <StagesModal stages={data.stages} onClose={() => setEditingStages(false)} onSaved={reload} />}

      <div className="crm-toolbar">
        <div className="crm-toolbar-group" role="group" aria-label="Statut des affaires">
          <span className="crm-toolbar-label">Affaires</span>
          <div className="seg" role="tablist" aria-label="Statut des affaires">
            <button role="tab" aria-selected={view === 'board'} className={view === 'board' ? 'on' : ''} onClick={() => setView('board')}>En cours</button>
            <button role="tab" aria-selected={view === 'closed'} className={view === 'closed' ? 'on' : ''} onClick={() => setView('closed')}>Clôturées</button>
          </div>
        </div>
        {view === 'board' && (
          <div className="crm-toolbar-group crm-filters" role="group" aria-label="Filtrer les affaires">
            <span className="crm-toolbar-label">Filtrer</span>
            <div className="seg" aria-label="Affaires de qui">
              <button aria-pressed={!mine} className={!mine ? 'on' : ''} onClick={() => setMine(false)}>Toute l’équipe</button>
              <button aria-pressed={mine} className={mine ? 'on' : ''} onClick={() => setMine(true)}>Mes affaires</button>
            </div>
            <input className="input" type="search" aria-label="Rechercher une affaire" placeholder="Rechercher un client, un projet…" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="select" aria-label="Type de client" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">Tous les types de client</option>
              {CRM_CLIENT_TYPES.map((t) => <option key={t} value={t}>{CRM_CLIENT_TYPE_LABEL[t]}</option>)}
            </select>
            {user?.role === 'admin' && <button className="btn ghost" onClick={() => setEditingStages(true)}>Étapes…</button>}
          </div>
        )}
      </div>

      {view === 'closed' ? <ClosedList onOpen={setOpenId} /> : <>
        {loading && <SkeletonRows />}
        {actionError && <p className="state error" role="alert">{actionError}</p>}
        {error && !loading && <ErrorState message={error} onRetry={reload} />}
        {data && (
          <>
            <div className="crm-kpis">
              <div className="crm-kpi"><b>{today.length}</b><span>action{today.length > 1 ? 's' : ''} à faire aujourd’hui</span></div>
              <div className="crm-kpi"><b>{leads}</b><span>{stageLabel('to_prospect').toLowerCase()}</span></div>
              <div className="crm-kpi"><b><Money value={openValue} /></b><span>en cours (HT)</span></div>
              {data.noAction > 0 && <div className="crm-kpi warn"><b>{data.noAction}</b><span>affaire{data.noAction > 1 ? 's' : ''} sans prochaine action</span></div>}
            </div>

            {today.length > 0 && (
              <section className="card crm-today">
                <h2><CalendarClock size={17} /> À faire aujourd’hui</h2>
                {today.map((o) => {
                  const st = dueState(o.nextActionOn);
                  return (
                    <button key={o.id} type="button" className="crm-today-row" onClick={() => setOpenId(o.id)}>
                      <span className={`badge ${st === 'late' ? 'crit' : 'warn'}`}>{st === 'late' ? `En retard · ${formatDateBE(o.nextActionOn)}` : 'Aujourd’hui'}</span>
                      <strong>{o.nextActionNote || 'Prochaine action'}</strong>
                      <span className="muted">{o.contact?.name ?? o.acp?.name ?? '—'} · {o.title}</span>
                      {o.contact?.phone && <a className="btn ghost small" href={`tel:${o.contact.phone}`} onClick={(e) => e.stopPropagation()}><Phone size={14} /> Appeler</a>}
                    </button>
                  );
                })}
              </section>
            )}

            {narrow ? (
              <div className="crm-mobile">
                <label className="field"><span>Étape</span>
                  <select className="select" value={mobileStage} onChange={(e) => setMobileStage(e.target.value)}>
                    <option value="">Toutes les étapes ({columns.reduce((n, c) => n + c.items.length, 0)}) · par prochaine action</option>
                    {columns.map((c) => <option key={c.stage} value={c.stage}>{stageLabel(c.stage)} ({c.items.length})</option>)}
                  </select>
                </label>
                {(() => {
                  const list = (mobileStage ? columns.filter((c) => c.stage === mobileStage) : columns).flatMap((c) => c.items)
                    .sort((x, y) => (x.nextActionOn ?? '9999').localeCompare(y.nextActionOn ?? '9999'));
                  return list.length ? <div className="crm-mobile-list">{list.map((o) => renderCard(o, false))}</div> : <p className="muted">Aucune affaire à cette étape.</p>;
                })()}
              </div>
            ) : (
            <div className="kanban crm-board">
              {columns.map((col) => {
                const total = col.items.reduce((s, o) => s + (o.estimatedValue ?? 0), 0);
                return (
                  <div key={col.stage} className={`kanban-col${overCol === col.stage && dragId ? ' drop-on' : ''}`}
                    onDragOver={(e) => { if (!dragId) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (overCol !== col.stage) setOverCol(col.stage); }}
                    onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOverCol(null); }}
                    onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData('text/plain') || dragId; setOverCol(null); setDragId(null); const card = columns.flatMap((c) => c.items).find((x) => x.id === id); if (id && card && card.stage !== col.stage) void move(id, col.stage); }}>
                    <h3>{stageLabel(col.stage)}<span>{col.items.length}</span></h3>
                    {total > 0 && <div className="total"><Money value={total} /></div>}
                    {col.items.length === 0 && <p className="muted" style={{ fontSize: '0.8rem' }}>Aucune affaire</p>}
                    {col.items.map((o) => renderCard(o))}
                  </div>
                );
              })}
            </div>
            )}
          </>
        )}
      </>}
    </>
  );
}

/** Affaires gagnées, perdues ou sans suite, avec remise en pipeline. */
function ClosedList({ onOpen }: { onOpen: (id: string) => void }) {
  const [stage, setStage] = useState('');
  const { data, loading, error, reload } = useApi<{ items: (Opp & { contact: { name: string } | null; worksite: { ref: string } | null })[] }>(`/api/crm/closed${stage ? `?stage=${stage}` : ''}`);
  return (
    <>
      <div className="seg" style={{ marginBottom: '0.8rem' }}>
        {[['', 'Toutes'], ['won', 'Gagnées'], ['lost', 'Perdues'], ['archived', 'Sans suite']].map(([k, l]) => <button key={k} className={stage === k ? 'on' : ''} onClick={() => setStage(k!)}>{l}</button>)}
      </div>
      {loading && <SkeletonRows />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && (
        <div className="card tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Affaire</th><th>Client</th><th>Issue</th><th>Montant HT</th><th>Mise à jour</th></tr></thead>
            <tbody>
              {data.items.length === 0 && <tr><td colSpan={5} className="muted">Aucune affaire clôturée.</td></tr>}
              {data.items.map((o) => (
                <tr key={o.id} className="clickable" onClick={() => onOpen(o.id)}>
                  <td><strong>{o.title}</strong>{o.worksite && <span className="muted"> · {o.worksite.ref}</span>}</td>
                  <td>{o.contact?.name ?? '—'}</td>
                  <td><span className={`badge ${o.stage === 'won' ? 'ok' : o.stage === 'lost' ? 'crit' : 'plain'}`}>{stageLabel(o.stage)}</span>
                    {o.stage === 'archived' && o.archivedReason && <span className="muted"> · {CRM_ARCHIVE_REASON_LABEL[o.archivedReason as keyof typeof CRM_ARCHIVE_REASON_LABEL] ?? o.archivedReason}</span>}
                    {o.stage === 'lost' && o.lostReason && <span className="muted"> · {o.lostReason}</span>}</td>
                  <td className="tnum">{o.estimatedValue != null ? <Money value={o.estimatedValue} /> : '—'}</td>
                  <td>{formatDateBE(o.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** Fiche affaire : client et coordonnées, journal des échanges, prochaine action, devis, clôture. */
function DealPanel({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const router = useRouter();
  const { data, loading, error, reload } = useApi<{ opportunity: Opp; quotes: { id: string; number: string | null; draftRef: string | null; status: string; totalHt: number; issuedOn: string | null }[] }>(`/api/crm/${id}`);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [act, setAct] = useState<{ kind: ActivityKind; note: string; next: string; nextNote: string }>({ kind: 'call', note: '', next: inDays(2), nextNote: '' });
  const [closing, setClosing] = useState<null | 'archive' | 'lost' | 'delete'>(null);
  const [reason, setReason] = useState('');
  const [reasonNote, setReasonNote] = useState('');
  const [lb, setLb] = useState<number | null>(null);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && lb == null) onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose, lb]);

  const o = data?.opportunity;
  const run = async (fn: () => Promise<unknown>, close = false) => {
    setBusy(true); setErr('');
    try { await fn(); onChanged(); if (close) onClose(); else reload(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  const editFields: FieldDef[] = useMemo(() => [
    { name: 'title', label: 'Projet / besoin', required: true, full: true },
    { name: 'contactId', label: 'Client ou prospect', type: 'contact', contactTypeFilter: 'client' },
    { name: 'clientType', label: 'Type de client', type: 'select', options: CRM_CLIENT_TYPES.map((t) => ({ value: t, label: CRM_CLIENT_TYPE_LABEL[t] })) },
    { name: 'acpId', label: 'Immeuble / ACP / projet', type: 'contact', contactTypeFilter: 'client', contactKindFilter: ['acp', 'developer'] },
    { name: 'source', label: 'Origine', type: 'select', options: CRM_SOURCES.map((s) => ({ value: s.value, label: s.label })) },
    { name: 'estimatedValue', label: 'Budget estimé HT (€)', type: 'number' },
    { name: 'stage', label: 'Étape', type: 'select', options: CRM_OPEN_STAGES.map((s) => ({ value: s, label: stageLabel(s) })) },
    { name: 'nextActionOn', label: 'Prochaine action le', type: 'date' },
    { name: 'nextActionNote', label: 'Prochaine action' },
    { name: 'note', label: 'Besoin et points à clarifier', type: 'textarea', full: true },
    { name: 'problemType', label: 'Type de problème', type: 'select', options: INTERVENTION_PROBLEM_TYPES.map((t) => ({ value: t, label: INTERVENTION_PROBLEM_TYPE_LABEL[t] })) },
    { name: 'unitLabel', label: 'Lot / appartement / zone' },
    { name: 'urgent', label: 'Urgent', type: 'checkbox' },
    { name: 'onSiteContactName', label: 'Contact sur place' },
    { name: 'onSiteContactPhone', label: 'Téléphone sur place' },
    { name: 'accessNotes', label: 'Consignes d’accès', type: 'textarea' },
    { name: 'visitPreference', label: 'Préférence de passage' },
  ], []);

  const open = o && (CRM_OPEN_STAGES as readonly string[]).includes(o.stage);
  const addr = o?.contact && [o.contact.address, [o.contact.postalCode, o.contact.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');

  return (
    <div className="modal-scrim" onClick={onClose}>
      <aside className="crm-panel" role="dialog" aria-modal="true" aria-label="Fiche affaire" onClick={(e) => e.stopPropagation()}>
        <div className="crm-panel-head">
          <div>
            <span className="eyebrow-mini">{o ? stageLabel(o.stage) : 'Affaire'}{o?.clientType ? ` · ${CRM_CLIENT_TYPE_LABEL[o.clientType]}` : ''}</span>
            <h2>{o?.title ?? '…'}</h2>
          </div>
          <button className="btn ghost" onClick={onClose} aria-label={tr('Fermer')}><X size={18} /></button>
        </div>
        {loading && !o && <SkeletonRows />}
        {error && <ErrorState message={error} onRetry={reload} />}
        {err && <p className="state error" role="alert">{err}</p>}
        {o && <div className="crm-panel-body">
          {editing && <FormModal title={o.title} fields={editFields} initial={{ ...o, contactId: o.contact?.id, acpId: o.acp?.id } as unknown as Record<string, unknown>} onClose={() => setEditing(false)} onSubmit={async (v) => { await api(`/api/crm/${o.id}`, { method: 'PATCH', body: v }); onChanged(); reload(); }} />}

          <section className="crm-sec">
            <div className="crm-client">
              <div>
                <strong>{o.contact?.name ?? 'Client à préciser'}</strong>
                {o.acp && <div className="muted">🏢 {o.acp.name}</div>}
                {addr && <div className="muted">{addr}</div>}
                {o.source && <div className="muted" style={{ fontSize: '0.8rem' }}>Origine : {sourceLabel(o.source)}</div>}
              </div>
              {o.estimatedValue != null && <div className="amount"><Money value={o.estimatedValue} /> <span className="muted" style={{ fontSize: '0.75rem' }}>HT estimé</span></div>}
            </div>
            <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.6rem' }}>
              {o.contact?.phone && <a className="btn" href={`tel:${o.contact.phone}`}><Phone size={15} /> {o.contact.phone}</a>}
              {o.contact?.email && <a className="btn" href={`mailto:${o.contact.email}?subject=${encodeURIComponent(o.title)}`}><Mail size={15} /> E-mail</a>}
              {addr && <a className="btn" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addr)}`}><MapPin size={15} /> Itinéraire</a>}
              {o.contact && <a className="btn ghost" href={`/app/contacts/${o.contact.id}`}>Fiche client →</a>}
              <button className="btn ghost" onClick={() => setEditing(true)}>Modifier</button>
            </div>
          </section>

          <section className="crm-sec">
            <h3>Prochaine action</h3>
            {o.nextActionOn ? (
              <p className={`crm-next ${dueState(o.nextActionOn)}`} style={{ fontSize: '0.9rem' }}><CalendarClock size={15} /> {formatDateBE(o.nextActionOn)}{o.nextActionNote ? ` · ${o.nextActionNote}` : ''}</p>
            ) : <p className="crm-next none">Aucune : fixez-en une pour ne pas oublier ce client.</p>}
          </section>

          {open && <section className="crm-sec">
            <h3>Noter un échange</h3>
            <div className="seg wrap">
              {CRM_ACTIVITY_KINDS.map((k) => <button key={k} type="button" className={act.kind === k ? 'on' : ''} onClick={() => setAct({ ...act, kind: k })}>{ACT_ICON[k]} {CRM_ACTIVITY_LABEL[k]}</button>)}
            </div>
            <textarea className="input" rows={3} style={{ marginTop: '0.5rem' }} placeholder="Ce qui a été dit, ce que le client attend…" value={act.note} onChange={(e) => setAct({ ...act, note: e.target.value })} />
            <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.5rem', alignItems: 'end' }}>
              <label className="field" style={{ margin: 0 }}><span className="muted" style={{ fontSize: '0.78rem' }}>Et ensuite, le</span><input className="input" type="date" value={act.next} onChange={(e) => setAct({ ...act, next: e.target.value })} /></label>
              <label className="field" style={{ margin: 0, flex: '1 1 200px' }}><span className="muted" style={{ fontSize: '0.78rem' }}>Prochaine action</span><input className="input" placeholder="ex. Envoyer le devis, rappeler…" value={act.nextNote} onChange={(e) => setAct({ ...act, nextNote: e.target.value })} /></label>
              <div className="row" style={{ gap: '0.3rem' }}>
                {[['Demain', 1], ['+3 j', 3], ['+1 sem.', 7]].map(([l, n]) => <button key={l} type="button" className="btn ghost small" onClick={() => setAct({ ...act, next: inDays(n as number) })}>{l}</button>)}
              </div>
              <button className="btn primary" disabled={busy || (!act.note.trim() && act.kind === 'note')} onClick={() => run(async () => {
                await api(`/api/crm/${o.id}/activities`, { method: 'POST', body: { kind: act.kind, note: act.note.trim() || null, nextActionOn: act.next || null, nextActionNote: act.nextNote.trim() || null } });
                setAct({ kind: act.kind, note: '', next: inDays(2), nextNote: '' });
              })}>Enregistrer</button>
            </div>
          </section>}

          <section className="crm-sec">
            <h3>Devis</h3>
            {data.quotes.length > 0 ? (
              <div className="crm-quotes">{data.quotes.map((d) => <a key={d.id} href={`/app/documents/${d.id}`} className="crm-quote"><FileText size={15} /> <strong>{d.number ?? d.draftRef ?? 'Brouillon'}</strong> <DocStatusBadge status={d.status} kind="quote" /> <Money value={d.totalHt} /></a>)}</div>
            ) : <p className="muted">Aucun devis pour l’instant.</p>}
            {open && <button className="btn" disabled={busy} style={{ marginTop: '0.5rem' }} onClick={() => run(async () => {
              const r = await api<{ worksiteId: string }>(`/api/crm/${o.id}/quote`, { method: 'POST', body: {} });
              const { document } = await api<{ document: { id: string } }>('/api/documents', { method: 'POST', body: { kind: 'quote', worksiteId: r.worksiteId } });
              router.push(`/app/documents/${document.id}`);
            }, true)}><FileText size={15} /> {data.quotes.length ? 'Nouveau devis' : 'Préparer le devis'}</button>}
            {o.worksite && <a className="btn ghost" style={{ marginLeft: '0.4rem' }} href={`/app/chantiers/${o.worksite.id}`}>🏗 Chantier {o.worksite.ref} →</a>}
          </section>

          {(o.requestBrief || o.photos.length > 0 || o.note || o.accessNotes) && <section className="crm-sec">
            <h3>La demande</h3>
            {o.note && <p style={{ whiteSpace: 'pre-wrap' }}>{o.note}</p>}
            {o.requestBrief && <RequestBriefCard brief={o.requestBrief} />}
            {o.accessNotes && <p><strong>Accès :</strong> {o.accessNotes}</p>}
            {o.visitPreference && <p><strong>Passage souhaité :</strong> {o.visitPreference}</p>}
            {o.photos.length > 0 && <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>{o.photos.map((p, k) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={p.id} src={p.thumbUrl ?? p.url} alt="" onClick={() => setLb(k)} style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 8, cursor: 'zoom-in', border: '1px solid var(--line)' }} />
            ))}</div>}
            {lb != null && <Lightbox items={o.photos.map((p) => ({ id: p.id, url: p.url, thumbUrl: p.thumbUrl }))} index={lb} onClose={() => setLb(null)} />}
          </section>}

          <section className="crm-sec">
            <h3>Journal</h3>
            {o.activities.length === 0 && <p className="muted">Aucun échange noté.</p>}
            <ol className="crm-log">
              {o.activities.map((a) => (
                <li key={a.id}>
                  <span className="ic">{ACT_ICON[a.kind]}</span>
                  <div>
                    <div><strong>{CRM_ACTIVITY_LABEL[a.kind]}</strong> <span className="muted">· {formatDateBE(a.at)}{a.authorName ? ` · ${a.authorName}` : ''}</span></div>
                    {a.note && <div style={{ whiteSpace: 'pre-wrap' }}>{a.note}</div>}
                  </div>
                  <button className="btn ghost small" title="Retirer du journal" onClick={() => run(() => api(`/api/crm/${o.id}/activities/${a.id}`, { method: 'DELETE' }))}><X size={13} /></button>
                </li>
              ))}
              <li className="muted"><span className="ic">✨</span><div>Affaire créée le {formatDateBE(o.createdAt)}</div></li>
            </ol>
          </section>

          <section className="crm-sec crm-close">
            {open ? <>
              <h3>Clôturer</h3>
              <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
                <button className="btn" disabled={busy} onClick={() => run(async () => { const r = await api<{ worksite: { id: string } }>(`/api/crm/${o.id}/win`, { method: 'POST', body: {} }); router.push(`/app/chantiers/${r.worksite.id}`); }, true)}><Trophy size={15} /> Gagnée → chantier</button>
                <button className="btn" onClick={() => { setClosing('lost'); setReason('prix'); }}>Perdue…</button>
                <button className="btn" onClick={() => { setClosing('archive'); setReason('spam'); }}><Archive size={15} /> Sans suite…</button>
                <button className="btn ghost" style={{ color: 'var(--crit)' }} onClick={() => setClosing('delete')}><Trash2 size={15} /> Supprimer</button>
              </div>
            </> : <>
              <h3>{stageLabel(o.stage)}{o.stage === 'archived' && o.archivedReason ? ` · ${CRM_ARCHIVE_REASON_LABEL[o.archivedReason as keyof typeof CRM_ARCHIVE_REASON_LABEL] ?? o.archivedReason}` : ''}</h3>
              {o.archivedNote && <p className="muted">{o.archivedNote}</p>}
              <div className="row" style={{ gap: '0.4rem' }}>
                {!(o.stage === 'won' && o.worksite) && <button className="btn" disabled={busy} onClick={() => run(() => api(`/api/crm/${o.id}/restore`, { method: 'POST', body: {} }))}><RotateCcw size={15} /> Remettre dans la pipeline</button>}
                {!(o.stage === 'won' && o.worksite) && <button className="btn ghost" style={{ color: 'var(--crit)' }} onClick={() => setClosing('delete')}><Trash2 size={15} /> Supprimer</button>}
              </div>
            </>}
            {closing === 'archive' && <div className="crm-confirm">
              <label>Pourquoi sans suite ?<select className="select" value={reason} onChange={(e) => setReason(e.target.value)}>{CRM_ARCHIVE_REASONS.map((r) => <option key={r} value={r}>{CRM_ARCHIVE_REASON_LABEL[r]}</option>)}</select></label>
              <input className="input" placeholder="Précision (facultative)" value={reasonNote} onChange={(e) => setReasonNote(e.target.value)} />
              <div className="row" style={{ gap: '0.4rem' }}><button className="btn primary" disabled={busy} onClick={() => run(() => api(`/api/crm/${o.id}/archive`, { method: 'POST', body: { reason, note: reasonNote || null } }), true)}>Classer sans suite</button><button className="btn ghost" onClick={() => setClosing(null)}>Annuler</button></div>
              <span className="muted" style={{ fontSize: '0.78rem' }}>Elle reste consultable dans « Clôturées » et peut revenir dans la pipeline.</span>
            </div>}
            {closing === 'lost' && <div className="crm-confirm">
              <label>Pourquoi perdue ?<select className="select" value={reason} onChange={(e) => setReason(e.target.value)}>{CRM_LOST_REASONS.map((r) => <option key={r} value={r}>{({ prix: 'Prix', delai: 'Délai', sans_reponse: 'Sans réponse', concurrent: 'Concurrent choisi', projet_annule: 'Projet annulé', hors_zone: 'Hors zone', autre: 'Autre' } as Record<string, string>)[r] ?? r}</option>)}</select></label>
              <div className="row" style={{ gap: '0.4rem' }}><button className="btn primary" disabled={busy} onClick={() => run(() => api(`/api/crm/${o.id}`, { method: 'PATCH', body: { stage: 'lost', lostReason: reason, nextActionOn: null, nextActionNote: null } }), true)}>Marquer perdue</button><button className="btn ghost" onClick={() => setClosing(null)}>Annuler</button></div>
            </div>}
            {closing === 'delete' && <div className="crm-confirm danger">
              <strong>Supprimer définitivement cette affaire ?</strong>
              <span>Photos et journal compris, sans retour possible. Pour une demande simplement sans suite, préférez « Sans suite ».</span>
              <div className="row" style={{ gap: '0.4rem' }}><button className="btn" style={{ color: 'var(--crit)', borderColor: 'var(--crit)' }} disabled={busy} onClick={() => run(() => api(`/api/crm/${o.id}`, { method: 'DELETE' }), true)}>Oui, supprimer</button><button className="btn ghost" onClick={() => setClosing(null)}>Annuler</button></div>
            </div>}
          </section>
        </div>}
      </aside>
    </div>
  );
}

/** Direction : renommer ou masquer les étapes de la pipeline (les clés restent, les automatismes aussi). */
function StagesModal({ stages, onClose, onSaved }: { stages: { key: string; label: string; hidden: boolean }[]; onClose: () => void; onSaved: () => void }) {
  const [rows, setRows] = useState(stages.map((x) => ({ ...x })));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const open = new Set<string>(CRM_OPEN_STAGES);
  async function save() {
    setBusy(true); setErr('');
    try { await api('/api/crm/stages', { method: 'PUT', body: { stages: rows } }); onSaved(); onClose(); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Enregistrement impossible.'); setBusy(false); }
  }
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Étapes de la pipeline" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
        <div className="modal-head"><h2>Étapes de la pipeline</h2><button className="btn ghost" onClick={onClose} aria-label="Fermer"><X size={16} /></button></div>
        <div className="modal-body" style={{ display: 'grid', gap: '0.5rem' }}>
          <p className="muted" style={{ margin: 0 }}>Renommez une étape ou masquez-la de la pipeline. L’ordre et les passages automatiques (devis envoyé, devis accepté, intervention commencée) restent les mêmes.</p>
          {rows.map((r, i) => (
            <div key={r.key} className="row" style={{ gap: '0.6rem', alignItems: 'center' }}>
              <span className="muted" style={{ width: 22, textAlign: 'right' }}>{i + 1}</span>
              <input className="input" value={r.label} maxLength={60} onChange={(e) => setRows((p) => p.map((x) => x.key === r.key ? { ...x, label: e.target.value } : x))} style={{ flex: 1 }} />
              {open.has(r.key)
                ? <label className="row" style={{ gap: '0.3rem', whiteSpace: 'nowrap' }}><input type="checkbox" checked={!r.hidden} onChange={(e) => setRows((p) => p.map((x) => x.key === r.key ? { ...x, hidden: !e.target.checked } : x))} /> Affichée</label>
                : <span className="muted" style={{ whiteSpace: 'nowrap', fontSize: '0.8rem' }}>clôture</span>}
            </div>
          ))}
          {err && <p className="state error" role="alert">{err}</p>}
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>Annuler</button><button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Enregistrement…' : 'Enregistrer'}</button></div>
      </div>
    </div>
  );
}
