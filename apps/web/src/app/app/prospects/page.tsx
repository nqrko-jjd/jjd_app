'use client';
import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Plus, Upload, Phone, Mail, CalendarClock, ShieldCheck, ShieldAlert } from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { api, ApiError } from '@/lib/api';
import { PageHead, formatDateBE } from '@/lib/ui';
import { SkeletonRows, ErrorState } from '@/components/States';
import { PaginationBar } from '@/components/PaginationBar';
import { type ProspectRow, type Owner, STATUS_TONE, ownerName, dueTone, sinceDays, ProspectCreateModal } from '@/components/prospects/shared';
import {
  CRM_CLIENT_TYPES, CRM_CLIENT_TYPE_LABEL, PROSPECT_STATUSES, PROSPECT_STATUS_LABEL, PROSPECT_REGIONS, PROSPECT_REGION_LABEL,
  PROSPECT_LANGUAGES, PROSPECT_LANGUAGE_LABEL, PROSPECT_POTENTIALS, PROSPECT_POTENTIAL_LABEL, PROSPECT_INTERESTS, PROSPECT_INTEREST_LABEL, CRM_SOURCES,
} from '@jjd/shared';

interface ListResp { items: ProspectRow[]; page: number; pageSize: number; totalCount: number; totalPages: number }

export default function ProspectsPage() {
  return <Suspense fallback={<SkeletonRows />}><ProspectsInner /></Suspense>;
}

function ProspectsInner() {
  const router = useRouter();
  const sp = useSearchParams();
  const [q, setQ] = useState(sp.get('q') ?? '');
  const [debounced, setDebounced] = useState(q);
  const [status, setStatus] = useState(sp.get('status') ?? '');
  const [category, setCategory] = useState(sp.get('category') ?? '');
  const [region, setRegion] = useState('');
  const [language, setLanguage] = useState('');
  const [potential, setPotential] = useState('');
  const [interest, setInterest] = useState('');
  const [owner, setOwner] = useState(sp.get('owner') ?? '');
  const [type, setType] = useState(sp.get('type') ?? '');
  const [sort, setSort] = useState(sp.get('sort') ?? 'next');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [creating, setCreating] = useState(false);
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 250); return () => clearTimeout(t); }, [q]);
  useEffect(() => { setPage(1); }, [debounced, status, category, region, language, potential, interest, owner, type, sort]);

  const qs = useMemo(() => {
    const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize), sort });
    for (const [k, v] of Object.entries({ q: debounced, status, category, region, language, potential, interest, owner, type })) if (v) p.set(k, v);
    return p.toString();
  }, [debounced, status, category, region, language, potential, interest, owner, type, sort, page, pageSize]);
  const { data, loading, error, reload } = useApi<ListResp>(`/api/prospects?${qs}`);
  const owners = useApi<{ items: Owner[] }>('/api/prospects/owners').data?.items ?? [];
  const filtersOn = [status, category, region, language, potential, interest, owner, type].filter(Boolean).length;

  return (
    <>
      <PageHead
        eyebrow="CRM & Marketing"
        title="Prospects"
        sub={data ? `${data.totalCount} société${data.totalCount > 1 ? 's' : ''} · syndics, architectes, promoteurs, entreprises` : undefined}
        action={<div className="row" style={{ gap: '0.5rem' }}>
          <Link className="btn" href="/app/prospects/import"><Upload size={15} /> Importer Excel / CSV</Link>
          <button className="btn primary" onClick={() => setCreating(true)}><Plus size={15} /> Nouveau prospect</button>
        </div>}
      />
      {creating && <ProspectCreateModal owners={owners} onClose={() => setCreating(false)} onCreated={(id) => router.push(`/app/prospects/${id}`)} />}

      <div className="prospect-filters">
        <input className="input" placeholder="Société, interlocuteur, e-mail, ville, TVA…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="select" value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Commercial">
          <option value="">Tous les commerciaux</option>
          <option value="me">Mes prospects</option>
          <option value="none">Sans commercial</option>
          {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <select className="select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Statut">
          <option value="">Tous les statuts</option>
          {PROSPECT_STATUSES.map((s) => <option key={s} value={s}>{PROSPECT_STATUS_LABEL[s]}</option>)}
        </select>
        <select className="select" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Catégorie">
          <option value="">Toutes catégories</option>
          {CRM_CLIENT_TYPES.map((t) => <option key={t} value={t}>{CRM_CLIENT_TYPE_LABEL[t]}</option>)}
        </select>
        <details className="prospect-more">
          <summary className="btn ghost">Plus de filtres{filtersOn ? ` (${filtersOn})` : ''}</summary>
          <div className="prospect-more-body">
            <select className="select" value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Région">
              <option value="">Toutes régions</option>
              {PROSPECT_REGIONS.map((r) => <option key={r} value={r}>{PROSPECT_REGION_LABEL[r]}</option>)}
            </select>
            <select className="select" value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Langue">
              <option value="">Toutes langues</option>
              {PROSPECT_LANGUAGES.map((l) => <option key={l} value={l}>{PROSPECT_LANGUAGE_LABEL[l]}</option>)}
            </select>
            <select className="select" value={potential} onChange={(e) => setPotential(e.target.value)} aria-label="Potentiel">
              <option value="">Tout potentiel</option>
              {PROSPECT_POTENTIALS.map((p) => <option key={p} value={p}>{PROSPECT_POTENTIAL_LABEL[p]}</option>)}
            </select>
            <select className="select" value={interest} onChange={(e) => setInterest(e.target.value)} aria-label="Intérêt">
              <option value="">Toutes prestations</option>
              {PROSPECT_INTERESTS.map((i) => <option key={i} value={i}>{PROSPECT_INTEREST_LABEL[i]}</option>)}
            </select>
            <select className="select" value={type} onChange={(e) => setType(e.target.value)} aria-label="Prospect ou client">
              <option value="">Prospects et clients</option>
              <option value="prospect">Prospects seulement</option>
              <option value="client">Clients seulement</option>
            </select>
            <select className="select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Tri">
              <option value="next">Tri : prochaine action</option>
              <option value="last">Tri : dernier échange</option>
              <option value="recent">Tri : ajoutés récemment</option>
              <option value="name">Tri : nom</option>
            </select>
          </div>
        </details>
      </div>

      {loading && !data && <SkeletonRows />}
      {error && !loading && <ErrorState message={error} onRetry={reload} />}
      {data && data.items.length === 0 && (
        <div className="card empty-hint">
          <p><strong>Aucun prospect {filtersOn || debounced ? 'pour ces filtres' : 'pour l’instant'}.</strong></p>
          <p className="muted">Ajoutez une société à la main, ou importez votre liste (Excel / CSV) : les doublons sont détectés avant l’import.</p>
        </div>
      )}
      {data && data.items.length > 0 && (
        <div className="tbl-wrap">
          <table className="tbl prospect-tbl">
            <thead>
              <tr>
                <th>Société</th>
                <th>Catégorie</th>
                <th>Statut</th>
                <th>Prochaine action</th>
                <th>Dernier échange</th>
                <th>Commercial</th>
                <th title="Peut recevoir un mailing de prospection">Mailing</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((c) => {
                const p = c.crmProfile;
                const since = sinceDays(p?.lastInteractionAt ?? null);
                return (
                  <tr key={c.id} className="row-link" onClick={() => router.push(`/app/prospects/${c.id}`)}>
                    <td>
                      <Link href={`/app/prospects/${c.id}`} onClick={(e) => e.stopPropagation()}><strong>{c.name}</strong></Link>
                      <div className="muted prospect-sub">
                        {[c.city, p?.region ? PROSPECT_REGION_LABEL[p.region as keyof typeof PROSPECT_REGION_LABEL] : null, p?.buildingsManaged ? `${p.buildingsManaged} immeubles` : null].filter(Boolean).join(' · ') || '—'}
                      </div>
                      <div className="prospect-quick" onClick={(e) => e.stopPropagation()}>
                        {c.phone && <a href={`tel:${c.phone}`} title={c.phone}><Phone size={13} /> {c.phone}</a>}
                        {c.email && <a href={`mailto:${c.email}`} title={c.email}><Mail size={13} /> {c.email}</a>}
                      </div>
                    </td>
                    <td>{p?.category ? CRM_CLIENT_TYPE_LABEL[p.category as keyof typeof CRM_CLIENT_TYPE_LABEL] : '—'}
                      {p?.potential && <div className={`prospect-pot pot-${p.potential}`}>Potentiel {PROSPECT_POTENTIAL_LABEL[p.potential as keyof typeof PROSPECT_POTENTIAL_LABEL].toLowerCase()}</div>}</td>
                    <td><span className={`badge ${STATUS_TONE[p?.status ?? 'to_prospect']}`}>{PROSPECT_STATUS_LABEL[(p?.status ?? 'to_prospect') as keyof typeof PROSPECT_STATUS_LABEL]}</span>
                      {c._count.opportunities > 0 && <div className="muted prospect-sub">{c._count.opportunities} affaire{c._count.opportunities > 1 ? 's' : ''}</div>}</td>
                    <td>{p?.nextActionOn
                      ? <><span className={`badge ${dueTone(p.nextActionOn)}`}><CalendarClock size={12} /> {formatDateBE(p.nextActionOn)}</span><div className="prospect-sub">{p.nextActionNote}</div></>
                      : <span className="muted">—</span>}</td>
                    <td className={since !== null && since > 60 ? 'prospect-stale' : ''}>{since === null ? <span className="muted">jamais</span> : since === 0 ? 'aujourd’hui' : `il y a ${since} j`}</td>
                    <td>{p?.owner ? ownerName(p.owner) : <span className="muted">—</span>}</td>
                    <td title={c.eligibility.reason}>{c.eligibility.ok ? <ShieldCheck size={17} className="ok-ic" aria-label={c.eligibility.reason} /> : <ShieldAlert size={17} className="muted-ic" aria-label={c.eligibility.reason} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && <PaginationBar page={data.page} totalPages={data.totalPages} pageSize={pageSize} onPage={setPage} onPageSize={(s) => { setPageSize(s); setPage(1); }} />}
    </>
  );
}

