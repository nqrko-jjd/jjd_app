'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { UI_LANGUAGES, isUiLocale } from '@/lib/ui-language';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { portalApi, usePortal } from '@/lib/portal';
import { LayoutGrid, Building2, Wrench, FileText, CalendarDays, FolderOpen, MessageSquare, Menu, X, LogOut, KeyRound, ShieldCheck, Users, type LucideIcon } from 'lucide-react';

/** Émis par la messagerie quand une conversation vient d'être lue : le compteur se met à jour tout de suite. */
export const PORTAL_READ_EVENT = 'jjd-portal-read';
type UnreadThread = { worksiteId: string; title: string; subject?: string; lastMessage: string; unread: number };

type NavItem = { href: string; label: string; ic: LucideIcon; full?: boolean; portfolio?: boolean; gerant?: boolean };

const NAV: NavItem[] = [
  { href: '/portail/accueil', label: 'Accueil', ic: LayoutGrid },
  { href: '/portail/messages', label: 'Messages', ic: MessageSquare },
  // portfolio : n'a de sens que pour qui gère plusieurs immeubles (syndic) — un client
  // particulier avec son propre projet en direct n'en a pas besoin (comme la maquette).
  { href: '/portail/immeubles', label: 'Immeubles & projets', ic: Building2, portfolio: true },
  { href: '/portail/interventions', label: 'Interventions', ic: Wrench },
  { href: '/portail/sav', label: 'Service après-vente', ic: ShieldCheck },
  { href: '/portail/devis', label: 'Devis', ic: FileText, full: true },
  { href: '/portail/planning', label: 'Planning', ic: CalendarDays, portfolio: true },
  { href: '/portail/documents', label: 'Documents', ic: FolderOpen, full: true },
  { href: '/portail/equipe', label: 'Mon équipe', ic: Users, gerant: true },
  { href: '/portail/mot-de-passe', label: 'Mon mot de passe', ic: KeyRound },
];

export function PortalShell({
  title, subtitle, action, children,
}: { title?: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  const pathname = usePathname();
  const { me, signOut, locale, setLocale } = usePortal();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const initials = (me?.label ?? '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');
  const portfolio = me?.scope === 'syndic' || me?.scope === 'promoter';
  const profileLabel = me?.guestOnly ? 'Invité' : me?.access === 'limited' ? 'Résident' : me?.scope === 'syndic' ? 'Syndic' : me?.scope === 'promoter' ? 'Promoteur' : 'Particulier';
  const nav = NAV.filter((n) => (!n.full || me?.access !== 'limited') && (!n.portfolio || portfolio) && (!n.gerant || me?.teamRole === 'gerant') && (!me?.guestOnly || ['/portail/accueil', '/portail/messages', '/portail/interventions', '/portail/mot-de-passe'].includes(n.href))).map(n => ({...n,label: n.portfolio && me?.scope === 'promoter' && n.href.endsWith('immeubles') ? 'Mes projets' : n.label}));
  const primary = nav.filter(n => ['/portail/accueil', '/portail/immeubles', '/portail/interventions', '/portail/messages'].includes(n.href));
  const [unreadThreads, setUnreadThreads] = useState<UnreadThread[]>([]);
  const unread = unreadThreads.reduce((s, t) => s + t.unread, 0);
  const [pwBanner, setPwBanner] = useState(false);
  useEffect(() => {
    try { setPwBanner(localStorage.getItem('jjd_portal_pw_banner') === 'show'); } catch { /* */ }
  }, []);
  function dismissPwBanner() {
    setPwBanner(false);
    try { localStorage.setItem('jjd_portal_pw_banner', 'done'); } catch { /* */ }
  }
  useEffect(() => {
    if (!me) return;
    const check = () => portalApi<{ items: UnreadThread[] }>('/messages').then((r) => setUnreadThreads(r.items.filter((t) => t.unread > 0))).catch(() => {});
    check();
    const t = setInterval(check, 20000);
    window.addEventListener(PORTAL_READ_EVENT, check);
    return () => { clearInterval(t); window.removeEventListener(PORTAL_READ_EVENT, check); };
  }, [me]);

  return (
    <div className={`p-shell p-profile-${me?.scope ?? 'client'}${me?.access === 'limited' ? ' p-limited' : ''}`}>
      {mobileOpen && <div className="p-scrim" onClick={() => setMobileOpen(false)} />}
      <aside id="portal-navigation" aria-label="Navigation du portail" className={`p-side${collapsed ? ' collapsed' : ''}${mobileOpen ? ' open' : ''}`}>
        <button className="p-nav-close" aria-label="Fermer le menu" onClick={() => setMobileOpen(false)}><X size={20}/></button>
        <Link href="/portail/accueil" className="brand" onClick={() => setMobileOpen(false)}>
          <span className="mk"><img src="/brand/icon-white.png" alt="" /></span> <span className="lbl">JJD Consult</span>
        </Link>
        <div className="p-org-card">
          <span className="av">{initials}</span>
          <div>
            <div className="nm">{me?.label}</div>
            <div className="rl">{profileLabel}</div>
          </div>
        </div>
        <nav className="p-nav">
          {nav.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={pathname.startsWith(n.href) ? 'page' : undefined}
              title={collapsed ? n.label : undefined}
              className={pathname.startsWith(n.href) ? 'active' : ''}
              onClick={() => setMobileOpen(false)}
            >
              <span className="ic"><n.ic size={17} strokeWidth={2} /></span> <span className="lbl">{n.label}</span>
              {n.href === '/portail/messages' && unread > 0 && <span className="p-nav-badge">{unread}</span>}
            </Link>
          ))}
        </nav>
        <button className="p-collapse" onClick={() => setCollapsed((v) => !v)}>
          <span className="ic">{collapsed ? '›' : '‹'}</span> <span className="lbl">Réduire le menu</span>
        </button>
      <button className="p-side-signout" onClick={signOut} title="Se déconnecter"><LogOut size={16}/><span className="lbl">Se déconnecter</span></button>
      </aside>

      <div className="p-content">
        <div className="p-topbar">
          <button className="p-moburger" aria-label="Ouvrir le menu" aria-expanded={mobileOpen} aria-controls="portal-navigation" onClick={() => setMobileOpen(true)}><Menu size={20}/></button>
          {title ? (
            <div className="greet">
              <h1>{title}</h1>
              {subtitle && <p>{subtitle}</p>}
              {me?.access === 'limited' && (
                <p style={{ fontSize: '0.78rem', color: 'var(--p-gold)', fontWeight: 700 }}>
                  {me.guestOnly ? 'Accès invité' : `Accès résident${me.scopeLabel ? ` · ${me.scopeLabel}` : ''}`} — suivi, photos et messages
                </p>
              )}
            </div>
          ) : me?.access === 'limited' ? (
            <p style={{ fontSize: '0.78rem', color: 'var(--p-gold)', fontWeight: 700 }}>
              {me.guestOnly ? 'Accès invité' : `Accès résident${me.scopeLabel ? ` · ${me.scopeLabel}` : ''}`} — suivi, photos et messages
            </p>
          ) : <span />}
          <div className="actions">
            <div className="p-user">
              <span className="av">{initials}</span>
              <span>
                <span className="nm">{me?.label}</span>
                <span className="rl"> · {profileLabel}</span>
                <br />
                <select className="p-lang" value={locale} translate="no" aria-label="Langue" onChange={(e) => { if (isUiLocale(e.target.value)) setLocale(e.target.value); }}>
                  {UI_LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                </select>{' '}
                <button onClick={signOut}>Se déconnecter</button>
              </span>
            </div>
            {action}
          </div>
        </div>
        <div className="p-body">
          {pwBanner && me && !pathname.startsWith('/portail/mot-de-passe') && (
            <div className="p-banner warn" role="status">
              <div><strong>Choisissez un mot de passe</strong>pour vous connecter plus vite la prochaine fois.</div>
              <Link href="/portail/mot-de-passe" className="p-btn-line">Choisir</Link>
              <button type="button" className="p-btn-line" style={{ marginLeft: 0 }} onClick={dismissPwBanner}>Plus tard</button>
            </div>
          )}
          {unread > 0 && !pathname.startsWith('/portail/messages') && (
            <Link href={unreadThreads.length === 1 ? `/portail/messages?chantier=${unreadThreads[0]!.worksiteId}` : '/portail/messages'} className="p-newmsg" role="status">
              <span className="ic"><MessageSquare size={22} /></span>
              <span className="txt">
                <strong>{unread === 1 ? 'JJD vous a envoyé un message' : `JJD vous a envoyé ${unread} messages`}</strong>
                <span>{unreadThreads.length === 1 ? `${unreadThreads[0]!.subject ?? unreadThreads[0]!.title} : ${unreadThreads[0]!.lastMessage}` : `Dans ${unreadThreads.length} conversations`}</span>
              </span>
              <span className="go">Lire et répondre</span>
            </Link>
          )}
          {children}
        </div>
      </div>
      <nav className="p-bottom-tabs" aria-label="Navigation mobile client">{primary.map(n=><Link key={n.href} href={n.href} className={pathname.startsWith(n.href)?'active':''} aria-current={pathname.startsWith(n.href)?'page':undefined}><n.ic size={20}/><span>{n.href==='/portail/immeubles'?(me?.scope==='promoter'?'Projets':'Immeubles'):n.label}</span>{n.href==='/portail/messages' && unread>0 && <b>{unread}</b>}</Link>)}<button aria-label="Autres pages du portail" aria-expanded={mobileOpen} onClick={()=>setMobileOpen(true)}><Menu size={20}/><span>Plus</span></button></nav>
    </div>
  );
}
