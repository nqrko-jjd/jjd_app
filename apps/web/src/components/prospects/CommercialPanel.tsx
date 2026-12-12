'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Briefcase, CalendarClock, Target, ArrowRight } from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { api } from '@/lib/api';
import { formatDateBE, stageLabel } from '@/lib/ui';
import { PROSPECT_STATUS_LABEL, CRM_CLIENT_TYPE_LABEL } from '@jjd/shared';

interface Summary {
  contact: {
    id: string; name: string; type: string;
    crmProfile: { status: string; category: string | null; lastInteractionAt: string | null; nextActionOn: string | null; nextActionNote: string | null; owner: { email: string; person: { displayName: string | null; firstName: string | null } | null } | null } | null;
    opportunities: { id: string; title: string; stage: string }[];
  };
}

/**
 * Bloc « Suivi commercial » de la fiche Contact : la même société vue côté prospection (statut, commercial, prochaine
 * action, affaires) avec les liens vers sa fiche de prospection et la création d'une affaire préremplie.
 * Une fiche Contacts et une fiche Prospects sont la même fiche : le volet prospection s'y ajoute, il ne la duplique pas.
 */
export function CommercialPanel({ contactId, contactType }: { contactId: string; contactType: string }) {
  const router = useRouter();
  const { data, reload } = useApi<Summary>(contactType === 'supplier' ? null : `/api/prospects/${contactId}`);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (contactType === 'supplier' || !data) return null;
  const p = data.contact.crmProfile;
  const open = data.contact.opportunities.filter((o) => !['won', 'lost', 'archived'].includes(o.stage));
  const owner = p?.owner ? (p.owner.person?.displayName ?? p.owner.person?.firstName ?? p.owner.email) : null;

  async function activate() {
    setBusy(true); setErr('');
    try { await api(`/api/prospects/${contactId}/profile`, { method: 'PUT', body: {} }); reload(); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Action impossible.'); }
    finally { setBusy(false); }
  }
  async function newDeal() {
    setBusy(true); setErr('');
    try {
      const r = await api<{ opportunity: { id: string } }>(`/api/prospects/${contactId}/opportunity`, { method: 'POST', body: { title: `Nouvelle affaire — ${data!.contact.name}` } });
      router.push(`/app/crm?id=${r.opportunity.id}`);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Création impossible.'); setBusy(false); }
  }

  return (
    <section className="card commercial-panel" aria-label="Suivi commercial">
      <div className="commercial-panel-head">
        <Target size={18} aria-hidden />
        <h2>Suivi commercial</h2>
        {p && <span className="badge plain">{PROSPECT_STATUS_LABEL[p.status as keyof typeof PROSPECT_STATUS_LABEL] ?? p.status}</span>}
        {data.contact.type === 'prospect' && <span className="badge info">Prospect</span>}
      </div>
      {p ? (
        <div className="commercial-panel-body">
          <dl>
            {p.category && <div><dt>Catégorie</dt><dd>{CRM_CLIENT_TYPE_LABEL[p.category as keyof typeof CRM_CLIENT_TYPE_LABEL] ?? p.category}</dd></div>}
            <div><dt>Commercial</dt><dd>{owner ?? '—'}</dd></div>
            <div><dt>Dernier échange</dt><dd>{p.lastInteractionAt ? formatDateBE(p.lastInteractionAt) : 'jamais'}</dd></div>
            <div><dt>Prochaine action</dt><dd>{p.nextActionOn ? <><CalendarClock size={13} aria-hidden /> {formatDateBE(p.nextActionOn)}{p.nextActionNote ? ` · ${p.nextActionNote}` : ''}</> : '—'}</dd></div>
            <div><dt>Affaires en cours</dt><dd>{open.length ? open.map((o, i) => <span key={o.id}>{i ? ', ' : ''}<Link href={`/app/crm?id=${o.id}`}>{o.title}</Link> ({stageLabel(o.stage)})</span>) : 'aucune'}</dd></div>
          </dl>
        </div>
      ) : (
        <p className="muted">Cette fiche n’a pas encore de suivi commercial. L’activer ajoute le statut, le commercial, le journal des échanges et les règles de mailing, sans rien changer au reste de la fiche.</p>
      )}
      <div className="row commercial-panel-actions">
        {p
          ? <Link className="btn" href={`/app/prospects/${contactId}`}>Fiche de prospection <ArrowRight size={14} aria-hidden /></Link>
          : <button className="btn" disabled={busy} onClick={activate}>Activer le suivi commercial</button>}
        <button className="btn primary" disabled={busy} onClick={newDeal}><Briefcase size={14} aria-hidden /> Nouvelle affaire liée</button>
      </div>
      {err && <p className="state error" role="alert">{err}</p>}
    </section>
  );
}
