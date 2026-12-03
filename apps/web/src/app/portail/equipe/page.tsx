'use client';
/* « Mon équipe » : le gérant d'un syndic / promoteur ajoute ses gestionnaires, choisit leurs immeubles et leurs droits. */
import { useState } from 'react';
import { Users } from 'lucide-react';
import { portalApi, usePortalApi, usePortalGuard } from '@/lib/portal';
import { PortalShell } from '../PortalShell';
import { EmptyState, ErrorState, SkeletonRows } from '@/components/States';

type Member = { id: string; email: string; name: string; active: boolean; access: 'full' | 'limited'; canValidate: boolean; canRequest: boolean; lastLoginAt: string | null; buildingIds: string[] };
type TeamData = { members: Member[]; buildings: { id: string; name: string }[] };
type Draft = { email: string; name: string; access: 'full' | 'limited'; canValidate: boolean; canRequest: boolean; buildingIds: string[] };
const EMPTY: Draft = { email: '', name: '', access: 'full', canValidate: false, canRequest: true, buildingIds: [] };

export default function TeamPage() {
  const { me, loading } = usePortalGuard();
  const { data, error, reload } = usePortalApi<TeamData>(me?.teamRole === 'gerant' ? '/team' : null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  if (loading || !me) return null;
  if (me.teamRole !== 'gerant') {
    return (
      <PortalShell title="Mon équipe" subtitle="Réservé au gérant du compte.">
        <EmptyState icon={Users} title="Cette page est réservée au gérant" text="Si vous devez gérer une équipe, demandez à JJD de vous désigner gérant." />
      </PortalShell>
    );
  }

  const buildings = data?.buildings ?? [];
  const nameOf = (id: string) => buildings.find((b) => b.id === id)?.name ?? '—';

  function open(m?: Member) {
    setErr(null);
    if (m) { setEditing(m.id); setDraft({ email: m.email, name: m.name, access: m.access, canValidate: m.canValidate, canRequest: m.canRequest, buildingIds: m.buildingIds }); }
    else { setEditing('new'); setDraft(EMPTY); }
  }
  function toggleBuilding(id: string) {
    setDraft((d) => ({ ...d, buildingIds: d.buildingIds.includes(id) ? d.buildingIds.filter((x) => x !== id) : [...d.buildingIds, id] }));
  }
  async function save() {
    setErr(null);
    if (editing === 'new' && !/.+@.+\..+/.test(draft.email)) return setErr('Indiquez une adresse e-mail valide.');
    if (!draft.buildingIds.length) return setErr('Choisissez au moins un immeuble : sans immeuble, cette personne ne verrait rien.');
    setBusy(true);
    try {
      const body = { name: draft.name, access: draft.access, canValidate: draft.canValidate, canRequest: draft.canRequest, buildingIds: draft.buildingIds };
      if (editing === 'new') {
        await portalApi('/team', { method: 'POST', body: { ...body, email: draft.email } });
        setFlash('Gestionnaire ajouté. Un e-mail lui explique comment se connecter.');
      } else {
        await portalApi(`/team/${editing}`, { method: 'PATCH', body });
        setFlash('Modifications enregistrées.');
      }
      setEditing(null);
      reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Une erreur est survenue.');
    } finally { setBusy(false); }
  }
  async function setActive(m: Member, active: boolean) {
    try {
      if (active) await portalApi(`/team/${m.id}`, { method: 'PATCH', body: { active: true } });
      else if (confirm(`Retirer l’accès de ${m.name || m.email} ? Cette personne ne pourra plus se connecter.`)) await portalApi(`/team/${m.id}`, { method: 'DELETE' });
      else return;
      setFlash(active ? 'Accès rétabli.' : 'Accès retiré.');
      reload();
    } catch (e) { setFlash(e instanceof Error ? e.message : 'Une erreur est survenue.'); }
  }

  return (
    <PortalShell title="Mon équipe" subtitle="Ajoutez vos gestionnaires, choisissez leurs immeubles et ce qu’ils peuvent faire."
      action={editing ? undefined : <button type="button" className="p-btn-primary" onClick={() => open()}>Ajouter un gestionnaire</button>}>
      {flash && <p className="p-notice" role="status" style={{ marginBottom: '1rem' }}>{flash}</p>}
      {error ? <ErrorState message={error} onRetry={reload} /> : !data ? <SkeletonRows rows={3} height={72} /> : (
        <>
          {editing && (
            <section className="p-card p-card-pad" style={{ marginBottom: '1.2rem', maxWidth: 720 }}>
              <h2 style={{ marginTop: 0 }}>{editing === 'new' ? 'Nouveau gestionnaire' : 'Modifier ce gestionnaire'}</h2>
              <div className="p-field">
                <label htmlFor="tm-email">Adresse e-mail</label>
                <input id="tm-email" className="p-input" type="email" value={draft.email} disabled={editing !== 'new'} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
                {editing === 'new' && <span className="p-note">Il se connectera avec cette adresse : il reçoit un lien par e-mail, sans mot de passe à retenir.</span>}
              </div>
              <div className="p-field">
                <label htmlFor="tm-name">Nom</label>
                <input id="tm-name" className="p-input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </div>
              <div className="p-field">
                <label>Immeubles qu’il gère</label>
                <div style={{ display: 'grid', gap: '.35rem', maxHeight: 260, overflow: 'auto', padding: '.2rem 0' }}>
                  {buildings.length === 0 && <span className="p-note">Aucun immeuble dans votre portefeuille.</span>}
                  {buildings.map((b) => (
                    <label key={b.id} style={{ display: 'flex', gap: '.5rem', alignItems: 'center' }}>
                      <input type="checkbox" checked={draft.buildingIds.includes(b.id)} onChange={() => toggleBuilding(b.id)} /> {b.name}
                    </label>
                  ))}
                </div>
                {buildings.length > 1 && (
                  <button type="button" className="linkish" onClick={() => setDraft({ ...draft, buildingIds: draft.buildingIds.length === buildings.length ? [] : buildings.map((b) => b.id) })}>
                    {draft.buildingIds.length === buildings.length ? 'Tout décocher' : 'Tout cocher'}
                  </button>
                )}
              </div>
              <div className="p-field">
                <label>Ce qu’il peut faire</label>
                <label style={{ display: 'flex', gap: '.5rem', alignItems: 'center' }}>
                  <input type="checkbox" checked={draft.access === 'full'} onChange={(e) => setDraft({ ...draft, access: e.target.checked ? 'full' : 'limited', canValidate: e.target.checked ? draft.canValidate : false })} /> Voir les devis, factures et montants
                </label>
                <label style={{ display: 'flex', gap: '.5rem', alignItems: 'center' }}>
                  <input type="checkbox" checked={draft.canValidate} disabled={draft.access !== 'full'} onChange={(e) => setDraft({ ...draft, canValidate: e.target.checked })} /> Accepter ou décliner un devis
                </label>
                <label style={{ display: 'flex', gap: '.5rem', alignItems: 'center' }}>
                  <input type="checkbox" checked={draft.canRequest} onChange={(e) => setDraft({ ...draft, canRequest: e.target.checked })} /> Introduire une demande d’intervention ou de SAV
                </label>
                <span className="p-note">Dans tous les cas, il suit les chantiers de ses immeubles et écrit à JJD.</span>
              </div>
              <div role="alert" aria-live="polite">{err && <p className="p-field-error" style={{ marginBottom: '.7rem' }}>{err}</p>}</div>
              <div style={{ display: 'flex', gap: '.6rem' }}>
                <button type="button" className="p-btn-primary" disabled={busy} onClick={save}>{busy ? 'Enregistrement…' : editing === 'new' ? 'Ajouter et prévenir par e-mail' : 'Enregistrer'}</button>
                <button type="button" className="p-btn-line" disabled={busy} onClick={() => setEditing(null)}>Annuler</button>
              </div>
            </section>
          )}
          {data.members.length === 0 && !editing ? (
            <EmptyState icon={Users} title="Aucun gestionnaire pour l’instant" text="Ajoutez vos collaborateurs : chacun ne voit que les immeubles que vous lui confiez." action={<button type="button" className="p-btn-primary" onClick={() => open()}>Ajouter un gestionnaire</button>} />
          ) : (
            <section style={{ display: 'grid', gap: '.8rem' }}>
              {data.members.map((m) => (
                <div key={m.id} className="p-card p-card-pad" style={{ opacity: m.active ? 1 : .6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
                    <div>
                      <strong>{m.name || m.email}</strong>{!m.active && <span className="p-dot grey" style={{ marginLeft: '.6rem' }}>Accès retiré</span>}
                      <div className="p-note">{m.email} · {m.lastLoginAt ? `dernière connexion le ${new Date(m.lastLoginAt).toLocaleDateString('fr-BE')}` : 'ne s’est pas encore connecté'}</div>
                    </div>
                    <div style={{ display: 'flex', gap: '.5rem', alignItems: 'start' }}>
                      <button type="button" className="p-btn-line" onClick={() => open(m)}>Modifier</button>
                      {m.active ? <button type="button" className="linkish" onClick={() => setActive(m, false)}>Retirer l’accès</button> : <button type="button" className="p-btn-line" onClick={() => setActive(m, true)}>Rétablir</button>}
                    </div>
                  </div>
                  <p className="p-note" style={{ margin: '.6rem 0 0' }}>
                    Immeubles : {m.buildingIds.length ? m.buildingIds.map(nameOf).join(', ') : 'aucun'}<br />
                    {m.access === 'full' ? 'Voit les montants' : 'Sans montants'} · {m.canValidate ? 'valide les devis' : 'ne valide pas les devis'} · {m.canRequest ? 'peut introduire des demandes' : 'ne peut pas introduire de demandes'}
                  </p>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </PortalShell>
  );
}
