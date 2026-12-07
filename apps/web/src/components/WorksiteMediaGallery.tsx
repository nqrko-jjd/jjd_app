'use client';
import { useMemo, useState } from 'react';
import { CheckCircle2, Circle, Eye, EyeOff, Play } from 'lucide-react';
import { api } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { formatDateBE } from '@/lib/ui';
import { Lightbox } from '@/components/Lightbox';

interface Media { id: string; kind: string; fileUrl: string | null; thumbUrl: string | null; body: string | null; createdAt: string; sharedWithClient?: boolean; audience?: string; unitId?: string | null }
interface Unit { id: string; display: string }

const PAGE = 120;

/**
 * Galerie des photos/vidéos du fil du chantier, côté bureau : on sélectionne plusieurs médias
 * (ou tous) et on les rend visibles / invisibles pour le client en une fois.
 */
export function WorksiteMediaGallery({ worksiteId }: { worksiteId: string }) {
  const { data, reload } = useApi<{ messages: Media[] }>(`/api/worksites/${worksiteId}/thread`);
  // lots de l'immeuble : chaque photo peut être classée dans le dossier d'un étage (visible seulement de son occupant)
  const { data: unitsData } = useApi<{ units: Unit[] }>(`/api/worksites/${worksiteId}/reports/units`);
  const units = unitsData?.units ?? [];
  const unitName = (id: string | null | undefined) => units.find((u) => u.id === id)?.display.split(' – ')[0] ?? null;
  const [folder, setFolder] = useState<string>('all'); // all | none | <unitId>
  const [target, setTarget] = useState('');
  const [filter, setFilter] = useState<'all' | 'shared' | 'hidden'>('all');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [selecting, setSelecting] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState('');
  const [lb, setLb] = useState<number | null>(null); // visionneuse : index dans la liste affichée (dossier / filtre)

  const media = useMemo(() => (data?.messages ?? [])
    .filter((m) => (m.kind === 'photo' || m.kind === 'video') && m.fileUrl)
    .reverse(), [data]); // les plus récentes d'abord
  const visible = (m: Media) => !!m.sharedWithClient || m.audience === 'client';
  const shown = media
    .filter((m) => filter === 'all' || (filter === 'shared' ? visible(m) : !visible(m)))
    .filter((m) => folder === 'all' || (folder === 'none' ? !m.unitId : m.unitId === folder));
  const nShared = media.filter(visible).length;

  if (!data || media.length === 0) return null;

  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  async function apply(shared: boolean) {
    // un média posté directement « pour le client » reste visible : seul le partage des médias internes se règle ici
    const ids = [...sel];
    setBusy(true); setFlash('');
    try {
      const r = await api<{ updated: number }>(`/api/worksites/${worksiteId}/thread/messages/share-bulk`, { method: 'PATCH', body: { ids, shared } });
      setFlash(`${r.updated} média${r.updated > 1 ? 's' : ''} ${shared ? 'visible' : 'masqué'}${r.updated > 1 ? 's' : ''} pour le client.`);
      setSel(new Set()); setSelecting(false); reload();
    } catch (e) { setFlash((e as Error).message); } finally { setBusy(false); }
  }

  async function classify() {
    const ids = [...sel];
    setBusy(true); setFlash('');
    try {
      const r = await api<{ updated: number }>(`/api/worksites/${worksiteId}/thread/messages/unit-bulk`, { method: 'PATCH', body: { ids, unitId: target === 'none' ? null : target } });
      setFlash(target === 'none' ? `${r.updated} média(s) retiré(s) des dossiers d’étage.` : `${r.updated} média(s) classé(s) dans « ${unitName(target)} ».`);
      setSel(new Set()); setSelecting(false); reload();
    } catch (e) { setFlash((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="card card-pad" style={{ marginTop: '1.2rem' }}>
      {lb != null && <Lightbox items={shown.map((m) => ({ id: m.id, url: m.fileUrl!, thumbUrl: m.thumbUrl, caption: m.body, date: m.createdAt, video: m.kind === 'video' }))} index={lb} onClose={() => setLb(null)} />}
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.6rem', marginBottom: '0.8rem' }}>
        <div>
          <strong>Galerie du chantier</strong>
          <div className="muted" style={{ fontSize: '0.82rem' }}>{media.length} photos et vidéos · {nShared} visibles par le client</div>
        </div>
        <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
          {units.length > 0 && (
            <select className="input" style={{ width: 'auto' }} value={folder} onChange={(e) => { setFolder(e.target.value); setLimit(PAGE); }} aria-label="Dossier d’étage">
              <option value="all">Tous les étages</option>
              <option value="none">Sans étage ({media.filter((m) => !m.unitId).length})</option>
              {units.map((u) => <option key={u.id} value={u.id}>{u.display.split(' – ')[0]} ({media.filter((m) => m.unitId === u.id).length})</option>)}
            </select>
          )}
          <select className="input" style={{ width: 'auto' }} value={filter} onChange={(e) => { setFilter(e.target.value as typeof filter); setLimit(PAGE); }}>
            <option value="all">Toutes</option>
            <option value="shared">Visibles par le client</option>
            <option value="hidden">Non visibles</option>
          </select>
          {selecting ? (
            <>
              <button className="btn" onClick={() => setSel(new Set(shown.map((m) => m.id)))}>Tout sélectionner ({shown.length})</button>
              <button className="btn" onClick={() => { setSel(new Set()); setSelecting(false); }}>Annuler</button>
            </>
          ) : <button className="btn" onClick={() => setSelecting(true)}>Sélectionner</button>}
        </div>
      </div>

      {selecting && (
        <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.8rem', position: 'sticky', top: 0, zIndex: 2, background: 'var(--card, #fff)', padding: '0.5rem 0' }}>
          <strong>{sel.size} sélectionné{sel.size > 1 ? 's' : ''}</strong>
          <button className="btn primary" disabled={busy || !sel.size} onClick={() => apply(true)}><Eye size={14} /> Rendre visible au client</button>
          <button className="btn" disabled={busy || !sel.size} onClick={() => apply(false)}><EyeOff size={14} /> Masquer au client</button>
          {units.length > 0 && (
            <span className="row" style={{ gap: '0.3rem' }}>
              <select className="input" style={{ width: 'auto' }} value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Classer dans l’étage">
                <option value="">Classer dans l’étage…</option>
                {units.map((u) => <option key={u.id} value={u.id}>{u.display}</option>)}
                <option value="none">— Aucun étage (visible de tous)</option>
              </select>
              <button className="btn" disabled={busy || !sel.size || !target} onClick={classify}>Classer</button>
            </span>
          )}
        </div>
      )}
      {flash && <p className="muted" role="status" style={{ margin: '0 0 0.8rem', fontSize: '0.85rem' }}>✓ {flash}</p>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: 6 }}>
        {shown.slice(0, limit).map((m, idx) => {
          const on = sel.has(m.id);
          const content = (
            <>
              {m.kind === 'video'
                ? <div style={{ width: '100%', aspectRatio: '1', background: '#1d2b26', display: 'grid', placeItems: 'center', color: '#fff', borderRadius: 6 }}><Play size={26} /></div>
                // eslint-disable-next-line @next/next/no-img-element
                : <img src={m.thumbUrl ?? m.fileUrl!} alt="" loading="lazy" style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 6, display: 'block' }} />}
              <span title={visible(m) ? 'Visible par le client' : 'Non visible par le client'} style={{ position: 'absolute', left: 4, bottom: 4, background: visible(m) ? 'var(--ok, #2f7d4f)' : 'rgba(0,0,0,.55)', color: '#fff', borderRadius: 999, padding: '1px 6px', fontSize: '0.68rem', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                {visible(m) ? <Eye size={11} /> : <EyeOff size={11} />}{visible(m) ? 'Client' : 'Interne'}
              </span>
              {m.unitId && unitName(m.unitId) && <span title={unitName(m.unitId)!} style={{ position: 'absolute', left: 4, top: 4, maxWidth: 'calc(100% - 34px)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', background: 'rgba(197,163,93,.95)', color: '#1d2b26', borderRadius: 999, padding: '1px 6px', fontSize: '0.66rem', fontWeight: 600 }}>{unitName(m.unitId)}</span>}
              {selecting && <span style={{ position: 'absolute', right: 4, top: 4, color: on ? 'var(--primary, #1f6f50)' : '#fff', background: on ? '#fff' : 'rgba(0,0,0,.35)', borderRadius: 999, display: 'grid' }}>{on ? <CheckCircle2 size={20} /> : <Circle size={20} />}</span>}
            </>
          );
          return selecting ? (
            <button key={m.id} type="button" onClick={() => toggle(m.id)} title={formatDateBE(m.createdAt)}
              style={{ position: 'relative', padding: 0, border: on ? '3px solid var(--primary, #1f6f50)' : '3px solid transparent', borderRadius: 9, background: 'none', cursor: 'pointer' }}>
              {content}
            </button>
          ) : (
            <button key={m.id} type="button" onClick={() => setLb(idx)} title={formatDateBE(m.createdAt)} style={{ position: 'relative', display: 'block', padding: 0, background: 'none', cursor: 'zoom-in', border: '3px solid transparent' }}>
              {content}
            </button>
          );
        })}
      </div>
      {shown.length > limit && (
        <div style={{ textAlign: 'center', marginTop: '0.8rem' }}>
          <button className="btn" onClick={() => setLimit((l) => l + PAGE)}>Afficher plus ({shown.length - limit} restantes)</button>
        </div>
      )}
    </div>
  );
}
