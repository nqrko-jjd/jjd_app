'use client';
import '../backoffice-ux.css';
import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Shell } from '@/components/Shell';
import { useRequireAuth } from '@/lib/auth';
import { AppLanguage } from '@/components/AppLanguage';

/** Espaces accessibles au magasinier : tout le reste (chantiers, devis, finances…) lui est fermé côté API. */
const STOREKEEPER_PREFIXES = ['/app/stock', '/app/materiel', '/app/profil'];
/** Espaces de la commerciale : pipeline, devis, chantiers, clients, équipe (sans paie ni horaires) et ses heures — le reste est fermé côté API. */
const SALES_PREFIXES = ['/app/crm', '/app/prospects', '/app/campagnes', '/app/documents', '/app/planning', '/app/chantiers', '/app/immeubles', '/app/contacts', '/app/equipe', '/app/mes-heures', '/app/profil'];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useRequireAuth();
  const pathname = usePathname();
  const router = useRouter();
  const allowed = user?.role === 'storekeeper' ? STOREKEEPER_PREFIXES : user?.role === 'sales' ? SALES_PREFIXES : null;
  const blocked = !!allowed && !allowed.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  // session client restée ouverte sur l'app du bureau (avant ce correctif) : direction le portail client
  const isClient = user?.role === 'client';
  useEffect(() => {
    if (isClient) { try { localStorage.removeItem('jjd_token'); } catch { /* */ } window.location.href = '/portail/connexion'; }
  }, [isClient]);
  useEffect(() => {
    if (blocked) router.replace(user?.role === 'sales' ? '/app/crm' : '/app/stock/preparations');
  }, [blocked, router, user?.role]);

  if (loading) return <div className="empty">Chargement…</div>;
  if (!user || blocked || isClient) return <div className="empty">Redirection…</div>;

  return <AppLanguage><Shell>{children}</Shell></AppLanguage>;
}
