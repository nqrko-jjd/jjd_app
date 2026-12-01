'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Phone, Mail, Languages } from 'lucide-react';
import { PERSON_ROLE_LABEL, type PersonRole } from '@jjd/shared';
import { useApi } from '@/lib/use-api';
import { PageHead, Avatar } from '@/lib/ui';
import { SkeletonRows, ErrorState, EmptyState } from '@/components/States';
import { tr } from '@/lib/ui-language';

/** Ce que l'API renvoie à la commerciale : l'identité et les compétences, jamais la paie ni les horaires. */
interface Member {
  id: string; firstName: string; lastName: string | null; displayName: string | null; role: string;
  phone: string | null; email: string | null; languages: string[] | null; specialties: string[] | null;
  active: boolean; photoThumbUrl: string | null; photoUrl?: string | null;
}

const LANG: Record<string, string> = { fr: 'FR', nl: 'NL', en: 'EN', de: 'DE', pt: 'PT', pl: 'PL', ro: 'RO', es: 'ES', it: 'IT', ar: 'AR', tr: 'TR', ru: 'RU', uk: 'UK', bg: 'BG' };
const name = (m: Member) => m.displayName || [m.firstName, m.lastName].filter(Boolean).join(' ');
const roleLabel = (r: string) => tr(PERSON_ROLE_LABEL[r as PersonRole] ?? r);

function Card({ m, big }: { m: Member; big?: boolean }) {
  return (
    <div className="card team-card" style={{ padding: big ? '1.4rem' : '1rem', display: 'flex', gap: '0.9rem', alignItems: 'flex-start' }}>
      <Avatar src={big ? (m.photoUrl ?? m.photoThumbUrl) : m.photoThumbUrl} label={name(m)} size={big ? 72 : 44} />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontWeight: 600, fontSize: big ? '1.2rem' : undefined }}>{name(m)}</div>
        <div className="muted" style={{ fontSize: '0.85rem' }}>{roleLabel(m.role)}</div>
        {!!m.specialties?.length && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginTop: '0.5rem' }}>
            {m.specialties.map((s) => <span key={s} className="pill">{s}</span>)}
          </div>
        )}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.8rem', marginTop: '0.6rem', fontSize: '0.85rem' }}>
          {!!m.languages?.length && <span className="muted"><Languages size={13} /> {m.languages.map((l) => LANG[l] ?? l.toUpperCase()).join(' · ')}</span>}
          {m.phone && <a href={`tel:${m.phone.replace(/\s/g, '')}`} onClick={(e) => e.stopPropagation()}><Phone size={13} /> {m.phone}</a>}
          {big && m.email && <a href={`mailto:${m.email}`}><Mail size={13} /> {m.email}</a>}
        </div>
      </div>
    </div>
  );
}

/** Annuaire de l'équipe pour la commerciale : qui fait quoi, quelles langues, comment joindre. */
export function TeamDirectory() {
  const { data, loading, error, reload } = useApi<{ items: Member[] }>('/api/people');
  const [q, setQ] = useState('');
  const items = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data?.items ?? [])
      .filter((m) => m.active)
      .filter((m) => !s || [name(m), roleLabel(m.role), ...(m.specialties ?? [])].join(' ').toLowerCase().includes(s))
      .sort((a, b) => name(a).localeCompare(name(b)));
  }, [data, q]);

  return (
    <div>
      <PageHead eyebrow="Équipe" title="L'équipe JJD" sub="Qui fait quoi, les langues parlées et comment joindre chacun." />
      <input className="input" placeholder={tr('Rechercher un nom, un métier…')} value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 360, marginBottom: '1rem' }} />
      {loading ? <SkeletonRows /> : error ? <ErrorState message={String(error)} onRetry={reload} /> : !items.length ? <EmptyState title="Personne trouvé" text="Essaie un autre nom ou métier." /> : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '0.8rem' }}>
          {items.map((m) => <Link key={m.id} href={`/app/equipe/${m.id}`} style={{ color: 'inherit', textDecoration: 'none' }}><Card m={m} /></Link>)}
        </div>
      )}
    </div>
  );
}

export function TeamMemberCard({ id }: { id: string }) {
  const { data, loading, error, reload } = useApi<{ person: Member } | Member>(`/api/people/${id}`);
  const m = data ? ('person' in data ? data.person : data) : null;
  return (
    <div>
      <div style={{ marginBottom: '0.8rem' }}><Link href="/app/equipe">← {tr("L'équipe")}</Link></div>
      {loading ? <SkeletonRows /> : error ? <ErrorState message={String(error)} onRetry={reload} /> : m ? <div style={{ maxWidth: 640 }}><Card m={m} big /></div> : null}
    </div>
  );
}
