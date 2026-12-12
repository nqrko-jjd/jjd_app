'use client';
import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Plus, Upload, Phone, Mail, CalendarClock, ShieldCheck, ShieldAlert, SlidersHorizontal, X, Send, Bookmark } from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { api } from '@/lib/api';
import { PageHead, formatDateBE } from '@/lib/ui';
import { SkeletonRows, ErrorState } from '@/components/States';
import { PaginationBar } from '@/components/PaginationBar';
import { type ProspectRow, type Owner, STATUS_TONE, ownerName, dueTone, sinceDays, ProspectCreateModal } from '@/components/prospects/shared';
import {
  CRM_CLIENT_TYPES, CRM_CLIENT_TYPE_LABEL, PROSPECT_STATUSES, PROSPECT_STATUS_LABEL, PROSPECT_REGIONS, PROSPECT_REGION_LABEL,
  PROSPECT_LANGUAGES, PROSPECT_LANGUAGE_LABEL, PROSPECT_POTENTIALS, PROSPECT_POTENTIAL_LABEL, PROSPECT_INTERESTS, PROSPECT_INTEREST_LABEL,
} from '@jjd/shared';

interface ListResp { items: ProspectRow[]; page: number; pageSize: number; totalCount: number; totalPages: number }

export default function ProspectsPage() {
  return <Suspense fallback={<SkeletonRows />}><ProspectsInner /></Suspense>;
}

/** Filtres de la liste : gardés dans l'adresse, pour qu'un retour depuis une fiche retrouve recherche, filtres et page. */
const FILTER_KEYS = ['q', 'owner', 'status', 'category', 'region', 'language', 'potential', 'interest', 'type', 'due'] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
type Filters = Record<FilterKey, string> & { sort: string; page: number; pageSize: number };
const EMPTY: Filters = { q: '', owner: '', status: '', category: '', region: '', language: '', potential: '', interest: '', type: '', due: '', sort: 'next', page: 1, pageSize: 50 };

function readFilters(sp: URLSearchParams): Filters {
  const f = { ...EMPTY };
  for (const k of FILTER_KEYS) f[k] = sp.get(k) ?? '';
  f.sort = sp.get('sort') ?? 'next';
  f.page = Math.max(1, Number(sp.get('page')) || 1);
  f.pageSize = [25, 50, 100, 200].includes(Number(sp.get('pageSize'))) ? Number(sp.get('pageSize')) : 50;
  return f;
}
function toQuery(f: Filters, forApi = false): string {
  const p = new URLSearchParams();
  for (const k of FILTER_KEYS) if (f[k]) p.set(k, f[k]);
  if (f.sort !== 'next' || forApi) p.set('sort', f.sort);
  if (f.page > 1 || forApi) p.set('page', String(f.page));
  if (f.pageSize !== 50 || forApi) p.set('pageSize', String(f.pageSize));
  return p.toString();
}

function ProspectsInner() {
  const router = useRouter();
  const sp = useSearchParams();
  const [f, setF] = useState<Filters>(() => readFilters(new URLSearchParams(sp.toString())));
  const [qInput, setQInput] = useState(f.q);
  const [moreOpen, setMoreOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allFiltered, setAllFiltered] = useState(false);
  const [segName, setSegName] = useState<string | null>(null);
  const [segMsg, setSegMsg] = useState('');
  const set = (patch: Partial<Filters>) => { setF((cur) => ({ ...cur, page: 1, ...patch })); setSelected(new Set()); setAllFiltered(false); };
  useEffect(() => { const t = setTimeout(() => { if (qInput !== f.q) set({ q: qInput }); }, 250); return () => clearTimeout(t); }, [qInput]); // eslint-disable-line react-hooks/exhaustive-deps
  // l'adresse suit les filtres (replace : pas une entrée d'historique par frappe)
  useEffect(() => { const q = toQuery(f); router.replace(q ? `/app/prospects?${q}` : '/app/prospects', { scroll: false }); }, [f, router]);

  const { data, loading, error, reload } = useApi<ListResp>(`/api/prospects?${toQuery(f, true)}`);
  const owners = useApi<{ items: Owner[] }>('/api/prospects/owners').data?.items ?? [];

  const label = (k: FilterKey, v: string): string => {
    switch (k) {
      case 'q': return `« ${v} »`;
      case 'owner': return v === 'me' ? 'Mes prospects' : v === 'none' ? 'Sans commercial' : `Commercial : ${owners.find((o) => o.id === v)?.name ?? '…'}`;
      case 'status': return PROSPECT_STATUS_LABEL[v as keyof typeof PROSPECT_STATUS_LABEL] ?? v;
      case 'category': return CRM_CLIENT_TYPE_LABEL[v as keyof typeof CRM_CLIENT_TYPE_LABEL] ?? v;
      case 'region': return PROSPECT_REGION_LABEL[v as keyof typeof PROSPECT_REGION_LABEL] ?? v;
      case 'language': return PROSPECT_LANGUAGE_LABEL[v as keyof typeof PROSPECT_LANGUAGE_LABEL] ?? v;
      case 'potential': return `Potentiel ${(PROSPECT_POTENTIAL_LABEL[v as keyof typeof PROSPECT_POTENTIAL_LABEL] ?? v).toLowerCase()}`;
      case 'interest': return PROSPECT_INTEREST_LABEL[v as keyof typeof PROSPECT_INTEREST_LABEL] ?? v;
      case 'type': return v === 'prospect' ? 'Prospects seulement' : 'Clients seulement';
      case 'due': return 'Action à faire aujourd’hui ou en retard';
    }
  };
  const active = FILTER_KEYS.filter((k) => f[k]);
  const advancedOn = (['region', 'language', 'potential', 'interest', 'type'] as const).filter((k) => f[k]).length;
  const backHref = `/app/prospects${toQuery(f) ? `?${toQuery(f)}` : ''}`;
  const pageIds = data?.items.map((c) => c.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const selCount = allFiltered ? (data?.totalCount ?? 0) : selected.size;

  async function saveSegment(e: React.FormEvent) {
    e.preventDefault();
    if (!segName?.trim()) return;
    const filters: Record<string, string> = {};
    for (const k of FILTER_KEYS) if (f[k]) filters[k] = f[k];
    try {
      await api('/api/campaigns/segments', { method: 'POST', body: { name: segName.trim(), filters } });
      setSegMsg(`Segment « ${segName.trim()} » enregistré : il sera recalculé à chaque utilisation.`); setSegName(null);
    } catch (err) { setSegMsg(err instanceof Error ? err.message : 'Enregistrement impossible.'); }
  }

  function startCampaign() {
    // la sélection part vers le brouillon de campagne : la liste des fiches cochées, ou les filtres pour « tous les résultats »
    const params = allFiltered ? `filters=${encodeURIComponent(toQuery({ ...f, page: 1 }))}` : `ids=${[...selected].join(',')}`;
    router.push(`/app/campagnes/nouvelle?${params}`);
  }

  return (
    <>
      <PageHead
        eyebrow="CRM & Marketing"
        title="Prospects"
        sub={data ? `${data.totalCount} société${data.totalCount > 1 ? 's' : ''}${active.length ? ' pour ces filtres' : ''} · fiches Contacts avec un suivi commercial (prospects et clients suivis)` : undefined}
        action={<div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
          <Link className="btn" href="/app/prospects/import"><Upload size={15} aria-hidden /> Importer Excel / CSV</Link>
          <button className="btn primary" onClick={() => setCreating(true)}><Plus size={15} aria-hidden /> Nouveau prospect</button>
        </div>}
      />
      {creating && <ProspectCreateModal owners={owners} onClose={() => setCreating(false)} onCreated={(id) => router.push(`/app/prospects/${id}?back=${encodeURIComponent(backHref)}`)} />}

      <div className="prospect-filters" role="search" aria-label="Filtrer les prospects">
        <label className="sr-only" htmlFor="prospect-q">Rechercher</label>
        <input id="prospect-q" className="input" type="search" placeholder="Société, interlocuteur, e-mail, ville, TVA…" value={qInput} onChange={(e) => setQInput(e.target.value)} />
        <select className="select" value={f.owner} onChange={(e) => set({ owner: e.target.value })} aria-label="Commercial">
          <option value="">Tous les commerciaux</option>
          <option value="me">Mes prospects</option>
          <option value="none">Sans commercial</option>
          {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <select className="select" value={f.status} onChange={(e) => set({ status: e.target.value })} aria-label="Statut">
          <option value="">Tous les statuts</option>
          {PROSPECT_STATUSES.map((s2) => <option key={s2} value={s2}>{PROSPECT_STATUS_LABEL[s2]}</option>)}
        </select>
        <select className="select" value={f.category} onChange={(e) => set({ category: e.target.value })} aria-label="Catégorie">
          <option value="">Toutes catégories</option>
          {CRM_CLIENT_TYPES.map((t) => <option key={t} value={t}>{CRM_CLIENT_TYPE_LABEL[t]}</option>)}
        </select>
        <button type="button" className="btn ghost" aria-expanded={moreOpen} aria-controls="prospect-more" onClick={() => setMoreOpen((x) => !x)}>
          <SlidersHorizontal size={15} aria-hidden /> Plus de filtres{advancedOn ? ` (${advancedOn})` : ''}
        </button>
      </div>
      {moreOpen && (
        <div id="prospect-more" className="prospect-more-panel">
          <label className="field"><span>Région</span><select className="select" value={f.region} onChange={(e) => set({ region: e.target.value })}><option value="">Toutes</option>{PROSPECT_REGIONS.map((r) => <option key={r} value={r}>{PROSPECT_REGION_LABEL[r]}</option>)}</select></label>
          <label className="field"><span>Langue</span><select className="select" value={f.language} onChange={(e) => set({ language: e.target.value })}><option value="">Toutes</option>{PROSPECT_LANGUAGES.map((l) => <option key={l} value={l}>{PROSPECT_LANGUAGE_LABEL[l]}</option>)}</select></label>
          <label className="field"><span>Potentiel</span><select className="select" value={f.potential} onChange={(e) => set({ potential: e.target.value })}><option value="">Tous</option>{PROSPECT_POTENTIALS.map((x) => <option key={x} value={x}>{PROSPECT_POTENTIAL_LABEL[x]}</option>)}</select></label>
          <label className="field"><span>Prestation recherchée</span><select className="select" value={f.interest} onChange={(e) => set({ interest: e.target.value })}><option value="">Toutes</option>{PROSPECT_INTERESTS.map((i) => <option key={i} value={i}>{PROSPECT_INTEREST_LABEL[i]}</option>)}</select></label>
          <label className="field"><span>Prospects ou clients</span><select className="select" value={f.type} onChange={(e) => set({ type: e.target.value })}><option value="">Les deux</option><option value="prospect">Prospects seulement</option><option value="client">Clients seulement</option></select></label>
          <label className="field"><span>Trier par</span><select className="select" value={f.sort} onChange={(e) => set({ sort: e.target.value })}><option value="next">Prochaine action</option><option value="last">Dernier échange</option><option value="recent">Ajoutés récemment</option><option value="name">Nom</option></select></label>
        </div>
      )}
      {active.length > 0 && (
        <div className="prospect-chips" aria-label="Filtres actifs">
          {active.map((k) => (
            <button key={k} type="button" className="prospect-chip" onClick={() => { if (k === 'q') setQInput(''); set({ [k]: '' } as Partial<Filters>); }} aria-label={`Retirer le filtre ${label(k, f[k])}`}>
              {label(k, f[k])} <X size={12} aria-hidden />
            </button>
          ))}
          <button type="button" className="btn ghost small" onClick={() => { setQInput(''); set({ ...EMPTY }); }}>Réinitialiser</button>
          {segName === null
            ? <button type="button" className="btn ghost small" onClick={() => { setSegMsg(''); setSegName(''); }}><Bookmark size={13} aria-hidden /> Enregistrer comme segment</button>
            : (
              <form className="prospect-seg-form" onSubmit={saveSegment}>
                <label className="sr-only" htmlFor="seg-name">Nom du segment</label>
                <input id="seg-name" className="input" autoFocus value={segName} placeholder="ex. Syndics Bruxelles" onChange={(e) => setSegName(e.target.value)} />
                <button className="btn primary small" disabled={segName.trim().length < 2}>Enregistrer</button>
                <button type="button" className="btn ghost small" onClick={() => setSegName(null)}>Annuler</button>
              </form>
            )}
        </div>
      )}
      {segMsg && <p className="muted" role="status" style={{ fontSize: '0.85rem', margin: '0 0 0.6rem' }}>{segMsg}</p>}

      {loading && !data && <SkeletonRows />}
      {error && !loading && <ErrorState message={`Impossible de charger les prospects : ${error}`} onRetry={reload} />}
      {!error && data && data.items.length === 0 && (active.length ? (
        <div className="card empty-hint" role="status">
          <p><strong>Aucun résultat pour ces filtres.</strong></p>
          <p className="muted">{data.totalCount === 0 ? 'Aucune société ne correspond.' : ''} Retirez un filtre ou réinitialisez la recherche.</p>
          <button className="btn" onClick={() => { setQInput(''); set({ ...EMPTY }); }}>Réinitialiser les filtres</button>
        </div>
      ) : (
        <div className="card empty-hint" role="status">
          <p><strong>Aucun prospect pour l’instant.</strong></p>
          <p className="muted">Un prospect est une fiche Contacts avec un suivi commercial. Créez-en un, importez votre liste (Excel / CSV, doublons détectés avant l’import), ou activez le suivi commercial depuis une fiche Contacts existante.</p>
          <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="btn primary" onClick={() => setCreating(true)}><Plus size={15} aria-hidden /> Nouveau prospect</button>
            <Link className="btn" href="/app/prospects/import"><Upload size={15} aria-hidden /> Importer</Link>
            <Link className="btn ghost" href="/app/contacts">Ouvrir Contacts</Link>
          </div>
        </div>
      ))}

      {data && data.items.length > 0 && (
        <>
          {(selected.size > 0 || allFiltered) && (
            <div className="prospect-selbar" role="region" aria-label="Sélection">
              <span><b>{selCount}</b> société{selCount > 1 ? 's' : ''} sélectionnée{selCount > 1 ? 's' : ''}{allFiltered ? ' (tous les résultats filtrés)' : ' sur cette page'}</span>
              {!allFiltered && allOnPage && data.totalCount > pageIds.length && <button className="btn ghost small" onClick={() => setAllFiltered(true)}>Sélectionner les {data.totalCount} résultats filtrés</button>}
              {allFiltered && <button className="btn ghost small" onClick={() => setAllFiltered(false)}>Seulement cette page</button>}
              <span style={{ flex: 1 }} />
              <button className="btn ghost small" onClick={() => { setSelected(new Set()); setAllFiltered(false); }}>Vider</button>
              <button className="btn primary small" onClick={startCampaign}><Send size={14} aria-hidden /> Préparer une campagne</button>
            </div>
          )}
          <div className="tbl-wrap prospect-tbl-wrap">
            <table className="tbl prospect-tbl">
              <thead>
                <tr>
                  <th className="sel-col"><input type="checkbox" aria-label="Sélectionner toute la page" checked={allOnPage || allFiltered} onChange={(e) => { setAllFiltered(false); setSelected(e.target.checked ? new Set(pageIds) : new Set()); }} /></th>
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
                  const href = `/app/prospects/${c.id}?back=${encodeURIComponent(backHref)}`;
                  return (
                    <tr key={c.id} className="row-link" onClick={() => router.push(href)}>
                      <td className="sel-col" onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" aria-label={`Sélectionner ${c.name}`} checked={allFiltered || selected.has(c.id)} onChange={(e) => { setAllFiltered(false); setSelected((cur) => { const n = new Set(cur); if (e.target.checked) n.add(c.id); else n.delete(c.id); return n; }); }} />
                      </td>
                      <td>
                        <Link href={href} onClick={(e) => e.stopPropagation()}><strong>{c.name}</strong></Link>
                        {c.type === 'prospect' ? null : <span className="badge ok prospect-type">Client</span>}
                        <div className="muted prospect-sub">
                          {[c.city, p?.region ? PROSPECT_REGION_LABEL[p.region as keyof typeof PROSPECT_REGION_LABEL] : null, p?.language ? p.language.toUpperCase() : null, p?.buildingsManaged ? `${p.buildingsManaged} immeubles` : null].filter(Boolean).join(' · ') || '—'}
                        </div>
                        <div className="prospect-quick" onClick={(e) => e.stopPropagation()}>
                          {c.phone && <a href={`tel:${c.phone}`} title={c.phone}><Phone size={13} aria-hidden /> {c.phone}</a>}
                          {c.email && <a href={`mailto:${c.email}`} title={c.email}><Mail size={13} aria-hidden /> {c.email}</a>}
                        </div>
                      </td>
                      <td>{p?.category ? CRM_CLIENT_TYPE_LABEL[p.category as keyof typeof CRM_CLIENT_TYPE_LABEL] : '—'}
                        {p?.potential && <div className={`prospect-pot pot-${p.potential}`}>Potentiel {PROSPECT_POTENTIAL_LABEL[p.potential as keyof typeof PROSPECT_POTENTIAL_LABEL].toLowerCase()}</div>}</td>
                      <td><span className={`badge ${STATUS_TONE[p?.status ?? 'to_prospect']}`}>{PROSPECT_STATUS_LABEL[(p?.status ?? 'to_prospect') as keyof typeof PROSPECT_STATUS_LABEL]}</span>
                        {c._count.opportunities > 0 && <div className="muted prospect-sub">{c._count.opportunities} affaire{c._count.opportunities > 1 ? 's' : ''}</div>}</td>
                      <td>{p?.nextActionOn
                        ? <><span className={`badge ${dueTone(p.nextActionOn)}`}><CalendarClock size={12} aria-hidden /> {formatDateBE(p.nextActionOn)}</span><div className="prospect-sub">{p.nextActionNote}</div></>
                        : <span className="muted">—</span>}</td>
                      <td className={since !== null && since > 60 ? 'prospect-stale' : ''}>{since === null ? <span className="muted">jamais</span> : since === 0 ? 'aujourd’hui' : `il y a ${since} j`}</td>
                      <td>{p?.owner ? ownerName(p.owner) : <span className="muted">—</span>}</td>
                      <td>{c.eligibility.ok
                        ? <span className="prospect-elig-ic ok-ic" title={c.eligibility.reason}><ShieldCheck size={17} aria-hidden /><span className="sr-only">Mailing possible : {c.eligibility.reason}</span></span>
                        : <span className="prospect-elig-ic muted-ic" title={c.eligibility.reason}><ShieldAlert size={17} aria-hidden /><span className="sr-only">Pas de mailing : {c.eligibility.reason}</span></span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {data && data.totalCount > 0 && <PaginationBar page={data.page} totalPages={data.totalPages} pageSize={f.pageSize} onPage={(n) => setF((cur) => ({ ...cur, page: n }))} onPageSize={(n) => setF((cur) => ({ ...cur, pageSize: n, page: 1 }))} />}
    </>
  );
}
