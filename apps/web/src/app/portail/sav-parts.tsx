'use client';
import { dateLocale } from '@/lib/ui-language';
import Link from 'next/link';
import { ShieldCheck } from 'lucide-react';
import { usePortalApi } from '@/lib/portal';

export interface SavData {
  worksites: { id: string; ref: string; title: string; building: string | null; endedOn: string | null }[];
  requests: { id: string; reference: string; worksiteId: string; ref: string; title: string; description: string; createdAt: string; statusLabel: string }[];
}

export const savDate = (s: string) => new Date(s).toLocaleDateString(dateLocale());

/** Sur la fiche d'un chantier terminé : accès direct au SAV et suivi des demandes déjà envoyées. */
export function SavCard({ worksiteId }: { worksiteId: string }) {
  const { data } = usePortalApi<SavData>('/sav');
  if (!data?.worksites.some((w) => w.id === worksiteId)) return null;
  const requests = data.requests.filter((r) => r.worksiteId === worksiteId);
  return (
    <div className="p-sav">
      <span className="ic"><ShieldCheck size={26} /></span>
      <div className="txt">
        <strong>Service après-vente</strong>
        <span>Nos travaux sont terminés, notre suivi continue. Un souci sur ce chantier ? Dites-le-nous.</span>
        {requests.length > 0 && (
          <div className="p-sav-list">
            {requests.map((r) => <div key={r.id}><b>{r.reference}</b> · {savDate(r.createdAt)} · {r.statusLabel}</div>)}
          </div>
        )}
      </div>
      <Link href={`/portail/sav?chantier=${worksiteId}`} className="go">Demander un SAV</Link>
    </div>
  );
}

/** Sur l'accueil : rappelle que le SAV existe, dès que le client a des travaux terminés. */
export function SavBanner() {
  const { data } = usePortalApi<SavData>('/sav');
  if (!data?.worksites.length) return null;
  return (
    <div className="p-sav">
      <span className="ic"><ShieldCheck size={26} /></span>
      <div className="txt">
        <strong>Service après-vente JJD</strong>
        <span>Nous suivons nos chantiers une fois terminés. Un souci après nos travaux ? Votre demande prend une minute.</span>
      </div>
      <Link href="/portail/sav" className="go">Faire une demande</Link>
    </div>
  );
}
