'use client';
import { tr } from '@/lib/ui-language';
import { SkeletonRows, ErrorState } from '@/components/States';
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useApi } from '@/lib/use-api';
import { api } from '@/lib/api';
import { PageHead, Avatar } from '@/lib/ui';
import { FormModal } from '@/components/FormModal';
import { ContextMenu, useContextMenu, openActions, type MenuItem } from '@/components/ContextMenu';
import { PaginationBar } from '@/components/PaginationBar';
import { useFullRows } from '@/lib/full-rows';
import { ViewToggle, useViewMode } from '@/components/ViewToggle';
import { useSort, useColumnFilter, SortTh } from '@/lib/sort';
import { rowNav } from '@/lib/rowNav';
import { CONTACT_FIELDS, composeContactPayload } from '@/lib/forms';
import { CLIENT_KIND_LABEL, formatVat } from '@jjd/shared';

const CONTACT_TYPE_LABEL: Record<string, string> = { client: 'Client', supplier: 'Fournisseur', both: 'Client + Fournisseur', prospect: 'Prospect' };

interface Contact {
  id: string; name: string; type: string; kind: string | null;
  email: string | null; phone: string | null; vat: string | null; city: string | null;
  photoThumbUrl: string | null;
  syndic: { name: string } | null;
  building: { id: string; name: string } | null;
  _count: { worksites: number };
  matchedPersons?: { id: string; name: string; role: string | null; email: string | null; phone: string | null }[];
}

export default function ContactsPage() {
  return (
    <Suspense fallback={<SkeletonRows />}>
      <ContactsInner />
    </Suspense>
  );
}

function ContactsInner() {
  const sp = useSearchParams();
  const router = useRouter();
  const [q, setQ] = useState(sp.get('q') ?? '');
  const [type, setType] = useState('all');
  const [creating, setCreating] = useState(sp.get('new') === '1');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [mode, setMode] = useViewMode('contacts');
  const ctx = useContextMenu<Contact>();

  useEffect(() => { setPage(1); }, [q, type]);

  const params = new URLSearchParams({ type });
  if (q) params.set('q', q);
  params.set('page', String(page));
  params.set('pageSize', String(pageSize));
  const { data, loading, error, reload } = useApi<{ items: Contact[]; page: number; pageSize: number; totalPages: number; totalCount: number }>(`/api/contacts?${params}`);
  const { data: pick } = useApi<{ buildings: { id: string; name: string }[]; syndics: { id: string; name: string }[] }>('/api/meta/pickers');

  async function patch(id: string, body: Record<string, unknown>) {
    await api(`/api/contacts/${id}`, { method: 'PATCH', body });
    reload();
  }

  function rowMenu(c: Contact): MenuItem[] {
    return [
      ...openActions(`/app/contacts/${c.id}`, (h) => router.push(h)),
      'separator',
      ...(c.phone ? [{ label: `Appeler ${c.phone}`, onClick: () => { window.location.href = `tel:${c.phone}`; } }] : []),
      ...(c.email ? [{ label: 'Envoyer un e-mail', onClick: () => { window.location.href = `mailto:${c.email}`; } }] : []),
      ...(c.phone || c.email ? ['separator' as const] : []),
      {
        label: 'Type',
        items: (['client', 'supplier', 'both'] as const).map((t) => ({
          label: CONTACT_TYPE_LABEL[t],
          check: c.type === t,
          disabled: c.type === t,
          onClick: () => patch(c.id, { type: t }),
        })),
      },
    ];
  }

  const contactAccessors = {
    name: (c: Contact) => c.name,
    kind: (c: Contact) => (c.kind ? CLIENT_KIND_LABEL[c.kind as keyof typeof CLIENT_KIND_LABEL] : c.type === 'supplier' ? 'Fournisseur' : ''),
    city: (c: Contact) => c.city,
    vat: (c: Contact) => c.vat,
    contact: (c: Contact) => c.email ?? c.phone,
    worksites: (c: Contact) => c._count.worksites,
  };
  // tri / filtres de colonnes sur TOUS les contacts (pas seulement la page de 100) : chargement complet dès qu'un des deux est actif
  const baseQs = (() => { const p = new URLSearchParams(params); p.delete('page'); p.delete('pageSize'); return p.toString(); })();
  const [needFull, setNeedFull] = useState(false);
  const full = useFullRows<Contact>('/api/contacts', baseQs, needFull, String(data?.totalCount ?? ''));
  const allContacts = full.rows ?? data?.items ?? [];
  const colFilter = useColumnFilter<Contact>(allContacts, contactAccessors);
  const sort = useSort<Contact>(colFilter.rows, contactAccessors);
  useEffect(() => { setNeedFull(colFilter.active || sort.sortKey != null); }, [colFilter.active, sort.sortKey]);
  const fullMode = full.rows != null;
  useEffect(() => { if (fullMode) setPage(1); }, [colFilter.filters, colFilter.multi, sort.sortKey, sort.sortDir, fullMode]);
  const viewRows = fullMode ? sort.rows.slice((page - 1) * pageSize, page * pageSize) : sort.rows;
  const viewPages = fullMode ? Math.max(1, Math.ceil(sort.rows.length / pageSize)) : (data?.totalPages ?? 1);

  return (
    <>
      {ctx.menu && <ContextMenu x={ctx.menu.x} y={ctx.menu.y} items={rowMenu(ctx.menu.row)} onClose={ctx.close} />}
      {creating && (
        <FormModal
          title="Nouveau contact"
          fields={CONTACT_FIELDS(type !== 'all' ? type : 'client', pick?.syndics ?? [])}
          initial={{ type: type !== 'all' ? type : 'client', kind: 'individual', onAccount: false }}
          onClose={() => setCreating(false)}
          onSubmit={async (v) => { await api('/api/contacts', { method: 'POST', body: composeContactPayload(v) }); reload(); }}
        />
      )}
      <PageHead
        eyebrow={tr("Gestion")}
        title="Contacts"
        sub={data ? (needFull
          ? (full.loading || !fullMode ? 'Chargement de tous les contacts pour trier / filtrer sur l’ensemble…' : `${sort.rows.length} résultat${sort.rows.length > 1 ? 's' : ''} sur ${data.totalCount} contacts (tri et filtres sur tous les contacts) · page ${page}/${viewPages}`)
          : `${data.totalCount} contacts · page ${data.page}/${data.totalPages} · clic droit pour les actions rapides`) : undefined}
        action={<button className="btn primary" onClick={() => setCreating(true)}>+ Nouveau contact</button>}
      />
      <div className="row list-filters" style={{ marginBottom: '1rem' }}>
        <input className="input" style={{ maxWidth: 280 }} placeholder="Nom, ville, TVA…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="select" style={{ maxWidth: 180 }} value={type} onChange={(e) => setType(e.target.value)}>
          <option value="all">{tr("Tous")}</option>
          <option value="client">Clients</option>
          <option value="supplier">Fournisseurs</option>
          <option value="prospect">Prospects</option>
        </select>
        <ViewToggle mode={mode} onChange={setMode} />
      </div>
      {loading && <SkeletonRows />}
      {error && !loading && <ErrorState message={error} onRetry={reload} />}
      {data && mode === 'gallery' && (
        <div className="gallery-grid">
          {viewRows.map((c) => (
            <Link key={c.id} href={`/app/contacts/${c.id}`} className="card gallery-card">
              <div className="gallery-thumb" style={{ borderRadius: '10px 10px 0 0' }}>
                <Avatar src={c.photoThumbUrl} label={c.name} size={56} />
              </div>
              <div className="gallery-body">
                <div className="gallery-title">{c.name}</div>
                {(c.matchedPersons ?? []).map((p) => <div key={p.id} style={{ fontSize: '0.8rem', marginTop: 2 }}>👤 <strong>{p.name}</strong>{p.role ? ` · ${p.role}` : ''}{p.phone ? ` · ${p.phone}` : ''}</div>)}
                <div className="gallery-sub">
                  {c.kind ? CLIENT_KIND_LABEL[c.kind as keyof typeof CLIENT_KIND_LABEL] : c.type === 'supplier' ? tr("Fournisseur") : '—'}
                  {c.city && ` · ${c.city}`}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
      {data && mode === 'list' && (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <SortTh k="name" sort={sort} filter={colFilter}>{tr("Nom")}</SortTh>
                <SortTh k="kind" sort={sort} filter={colFilter}>Type</SortTh>
                <SortTh k="city" sort={sort} filter={colFilter}>Ville</SortTh>
                <SortTh k="vat" sort={sort} filter={colFilter}>TVA / BCE</SortTh>
                <SortTh k="contact" sort={sort} filter={colFilter}>Contact</SortTh>
                <SortTh k="worksites" sort={sort} align="right" filter={colFilter}>{tr("Chantiers")}</SortTh>
                <th>Statut</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {viewRows.map((c) => (
                <tr
                  key={c.id}
                  className={`row-link${ctx.menu?.row.id === c.id ? ' ctx-target' : ''}`}
                  onClick={rowNav(`/app/contacts/${c.id}`, (h) => router.push(h))}
                  onContextMenu={(e) => ctx.open(e, c)}
                >
                  <td>
                    <Avatar src={c.photoThumbUrl} label={c.name} />
                    <Link href={`/app/contacts/${c.id}`}>{c.name}</Link>
                    {c.syndic && <div className="muted" style={{ fontSize: '0.78rem' }}>c/o {c.syndic.name}</div>}
                    {c.building && <div className="muted" style={{ fontSize: '0.78rem' }}>ACP : {c.building.name}</div>}
                    {(c.matchedPersons ?? []).map((p) => <div key={p.id} style={{ fontSize: '0.8rem', marginTop: 2 }}>👤 <strong>{p.name}</strong>{p.role ? ` · ${p.role}` : ''}{p.phone ? ` · ${p.phone}` : ''}</div>)}
                  </td>
                  <td>{c.kind ? CLIENT_KIND_LABEL[c.kind as keyof typeof CLIENT_KIND_LABEL] : c.type === 'supplier' ? tr("Fournisseur") : '—'}</td>
                  <td>{c.city ?? '—'}</td>
                  <td className="mono" style={{ fontSize: '0.82rem' }}>{formatVat(c.vat) ?? '—'}</td>
                  <td>{c.email ?? c.phone ?? '—'}</td>
                  <td style={{ textAlign: 'right' }} className="tnum">{c._count.worksites || ''}</td>
                  <td><span className={`badge ${c._count.worksites > 0 ? 'ok' : 'plain'}`}>{c.type === 'prospect' ? 'Prospect' : c._count.worksites > 0 ? 'Actif' : 'Sans chantier'}</span></td>
                  <td className="muted">→</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && (
        <PaginationBar page={fullMode ? page : data.page} totalPages={viewPages} pageSize={pageSize} onPage={setPage} onPageSize={(s) => { setPageSize(s); setPage(1); }} />
      )}
    </>
  );
}
