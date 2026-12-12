'use client';
import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { api } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { PageHead } from '@/lib/ui';
import { SkeletonRows } from '@/components/States';

/**
 * Création d'un brouillon : depuis la sélection de la liste Prospects (?ids= ou ?filters=), ou depuis un segment.
 * La clé d'idempotence évite deux brouillons si la page est rechargée ou le bouton cliqué deux fois.
 */
export default function NewCampaignPage() {
  return <Suspense fallback={<SkeletonRows />}><Inner /></Suspense>;
}

function Inner() {
  const router = useRouter();
  const sp = useSearchParams();
  const ids = sp.get('ids')?.split(',').filter(Boolean) ?? [];
  const filters = sp.get('filters') ?? '';
  const fromList = ids.length > 0 || !!filters;
  const segments = useApi<{ items: { id: string; name: string }[] }>(fromList ? null : '/api/campaigns/segments').data?.items ?? [];
  const [segmentId, setSegmentId] = useState('');
  const [err, setErr] = useState('');
  const key = useRef<string>('');
  if (!key.current) key.current = (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(`campaign-key:${ids.join(',')}${filters}`)) || `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  async function create(audience: Record<string, unknown>) {
    setErr('');
    try {
      try { sessionStorage.setItem(`campaign-key:${ids.join(',')}${filters}`, key.current); } catch { /* navigation privée */ }
      const r = await api<{ campaign: { id: string } }>('/api/campaigns', { method: 'POST', body: { clientKey: key.current, audience, templateKey: 'syndics_presentation' } });
      router.replace(`/app/campagnes/${r.campaign.id}`);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Création impossible.'); }
  }
  useEffect(() => {
    if (ids.length) void create({ mode: 'ids', ids });
    else if (filters) void create({ mode: 'filters', filters });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (fromList) return err ? <p className="state error" role="alert">{err}</p> : <SkeletonRows />;
  return (
    <>
      <PageHead eyebrow="CRM & Marketing" title="Nouvelle campagne" sub="Choisissez l’audience" />
      <div className="campaign-start">
        <section className="card">
          <h2 className="card-title">Depuis la liste Prospects</h2>
          <p className="muted">Filtrez (catégorie, région, langue, commercial, statut, prestation), cochez des sociétés ou prenez tous les résultats filtrés, puis « Préparer une campagne ».</p>
          <Link className="btn primary" href="/app/prospects?category=syndic">Ouvrir Prospects</Link>
        </section>
        <section className="card">
          <h2 className="card-title">Depuis un segment sauvegardé</h2>
          {segments.length === 0 ? <p className="muted">Aucun segment. Dans Prospects, filtrez puis « Enregistrer comme segment ».</p> : <>
            <label className="field"><span>Segment</span><select className="select" value={segmentId} onChange={(e) => setSegmentId(e.target.value)}><option value="">—</option>{segments.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            <button className="btn primary" disabled={!segmentId} onClick={() => create({ mode: 'segment', segmentId })}>Créer le brouillon</button>
          </>}
        </section>
      </div>
      {err && <p className="state error" role="alert">{err}</p>}
    </>
  );
}
