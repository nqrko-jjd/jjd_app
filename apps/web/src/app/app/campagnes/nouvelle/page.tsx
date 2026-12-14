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
  const templates = useApi<{ templates: { key: string; label: string }[] }>(fromList ? null : '/api/campaigns/templates').data?.templates ?? [];
  const [tpl, setTpl] = useState('vierge');
  const [name, setName] = useState('');
  const [langs, setLangs] = useState<string[]>(['fr']);
  const [err, setErr] = useState('');
  const key = useRef<string>('');
  if (!key.current) key.current = (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(`campaign-key:${ids.join(',')}${filters}`)) || `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  async function create(audience: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    setErr('');
    try {
      try { sessionStorage.setItem(`campaign-key:${ids.join(',')}${filters}`, key.current); } catch { /* navigation privée */ }
      const r = await api<{ campaign: { id: string } }>('/api/campaigns', { method: 'POST', body: { clientKey: key.current, audience, templateKey: 'syndics_presentation', ...extra } });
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
      <PageHead eyebrow="CRM & Marketing" title="Nouvelle campagne" sub="Préparez d’abord le mail, ou partez d’une liste de destinataires" />
      <div className="campaign-start">
        <section className="card">
          <h2 className="card-title">Brouillon de mail, sans destinataires</h2>
          <p className="muted">Pour rédiger un mail ou un modèle maintenant ; les destinataires se choisissent plus tard (étape « Audience »).</p>
          <label className="field"><span>Nom</span><input className="input" value={name} placeholder="ex. Relance syndics janvier" onChange={(e) => setName(e.target.value)} /></label>
          <label className="field"><span>Point de départ</span>
            <select className="select" value={tpl} onChange={(e) => setTpl(e.target.value)}>
              {(templates.length ? templates : [{ key: 'vierge', label: 'Mail vierge (à rédiger)' }]).map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select></label>
          <fieldset className="campaign-langs"><legend>Langues</legend>
            {[['fr', 'Français'], ['nl', 'Néerlandais'], ['en', 'Anglais']].map(([l, lb]) => (
              <label key={l}><input type="checkbox" checked={langs.includes(l!)} onChange={(e) => setLangs((x) => e.target.checked ? [...x, l!] : x.filter((y) => y !== l))} /> {lb}</label>
            ))}
          </fieldset>
          <button className="btn primary" disabled={!langs.length} onClick={() => create({ mode: 'none' }, { templateKey: tpl, name: name.trim(), languages: langs })}>Créer le brouillon</button>
        </section>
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
