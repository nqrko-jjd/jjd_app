'use client';
import Link from 'next/link';
import { Plus, Mail } from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { PageHead, formatDateBE } from '@/lib/ui';
import { SkeletonRows, ErrorState } from '@/components/States';

interface Row { id: string; name: string; status: string; languages: string[]; updatedAt: string; sentAt: string | null; recipients: number; audience: { mode: string; ids?: string[] } }

const audienceLabel = (a: Row['audience']) => a.mode === 'ids' ? `${a.ids?.length ?? 0} société${(a.ids?.length ?? 0) > 1 ? 's' : ''} choisie${(a.ids?.length ?? 0) > 1 ? 's' : ''}` : a.mode === 'none' ? 'Pas encore de destinataires' : a.mode === 'segment' ? 'Segment sauvegardé' : 'Résultats filtrés de la liste Prospects';

export default function CampaignsPage() {
  const { data, loading, error, reload } = useApi<{ items: Row[] }>('/api/campaigns');
  return (
    <>
      <PageHead eyebrow="CRM & Marketing" title="Campagnes" sub="Mailings de prospection : audience, contenu FR/NL/EN, aperçus, contrôles et envoi par Brevo."
        action={<Link className="btn primary" href="/app/campagnes/nouvelle"><Plus size={15} aria-hidden /> Nouvelle campagne</Link>} />
      <div className="banner info campaign-banner" role="note">
        Rien ne part sans un clic sur « Envoyer » dans la campagne (un envoi d’essai est conseillé avant). Une campagne envoyée ne se modifie plus : dupliquez-la pour une relance.
      </div>
      {loading && !data && <SkeletonRows />}
      {error && !loading && <ErrorState message={`Impossible de charger les campagnes : ${error}`} onRetry={reload} />}
      {data && data.items.length === 0 && (
        <div className="card empty-hint" role="status">
          <p><strong>Aucune campagne pour l’instant.</strong></p>
          <p className="muted">Partez de la liste Prospects : filtrez (ex. Syndics · Bruxelles), cochez des sociétés ou prenez tous les résultats, puis « Préparer une campagne ».</p>
          <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
            <Link className="btn primary" href="/app/prospects?category=syndic">Choisir l’audience dans Prospects</Link>
            <Link className="btn" href="/app/campagnes/nouvelle">Nouvelle campagne</Link>
          </div>
        </div>
      )}
      {data && data.items.length > 0 && (
        <div className="campaign-list">
          {data.items.map((c) => (
            <Link key={c.id} href={`/app/campagnes/${c.id}`} className="card campaign-row">
              <Mail size={18} aria-hidden />
              <div>
                <strong>{c.name}</strong>
                <div className="muted prospect-sub">{c.status === 'draft' ? audienceLabel(c.audience) : `${c.recipients} destinataire${c.recipients > 1 ? 's' : ''}`} · {c.languages.map((l) => l.toUpperCase()).join(' / ')} · {c.sentAt ? `envoyée le ${formatDateBE(c.sentAt)}` : `modifié le ${formatDateBE(c.updatedAt)}`}</div>
              </div>
              {c.status === 'sent' ? <span className="badge ok">Envoyée</span> : c.status === 'sending' ? <span className="badge info">Envoi en cours</span> : <span className="badge plain">Brouillon</span>}
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
