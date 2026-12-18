'use client';
import { tr } from '@/lib/ui-language';
import { SkeletonRows } from '@/components/States';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '@/lib/use-api';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { PageHead, Money, formatDateBE, Avatar } from '@/lib/ui';
import type { Company } from '@/lib/doc-ui';
import { VAT_RATES, ROLES, ROLE_LABEL, INTERNAL_ROLES, loginLabel } from '@jjd/shared';
import { AddressAutocomplete } from '@/components/AddressAutocomplete';
import { FormModal, type FieldDef } from '@/components/FormModal';
import { downloadCsv, pickAndImportCsv, summarizeImport } from '@/lib/csvIO';

interface PriceItem {
  id: string; ref: string | null; label: string; description: string | null;
  unit: string | null; unitPriceHt: number; vatRate: number; category: string | null;
}

export default function ParametresPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<'company' | 'library' | 'pointage' | 'depot' | 'users' | 'io' | 'mailing'>('company');
  const admin = user?.role === 'admin';
  return (
    <>
      <PageHead eyebrow={tr("Administration")} title="Paramètres" sub="Société, bibliothèque de prix, dépôt, pointage, utilisateurs, import/export" />
      <div className="seg" style={{ marginBottom: '1rem' }}>
        <button className={tab === 'company' ? 'on' : ''} onClick={() => setTab('company')}>{tr("Société")}</button>
        <button className={tab === 'depot' ? 'on' : ''} onClick={() => setTab('depot')}>Dépôt</button>
        <button className={tab === 'library' ? 'on' : ''} onClick={() => setTab('library')}>Bibliothèque de prix</button>
        <button className={tab === 'pointage' ? 'on' : ''} onClick={() => setTab('pointage')}>{tr("Pointage")}</button>
        <button className={tab === 'io' ? 'on' : ''} onClick={() => setTab('io')}>Import / Export</button>
        {(admin || user?.role === 'office') && <button className={tab === 'mailing' ? 'on' : ''} onClick={() => setTab('mailing')}>Envoi des campagnes</button>}
        {admin && <button className={tab === 'users' ? 'on' : ''} onClick={() => setTab('users')}>Utilisateurs</button>}
      </div>
      {tab === 'company' ? <CompanyForm canEdit={admin} />
        : tab === 'depot' ? <DepotForm canEdit={admin} />
        : tab === 'library' ? <PriceLibrary />
        : tab === 'users' ? <UsersTab />
        : tab === 'mailing' ? <BrevoForm />
        : tab === 'io' ? <ImportExportTab />
        : <GeoForm canEdit={admin} />}
    </>
  );
}

interface IoEntity { key: string; label: string; exportPath: string; importPath?: string; hint: string }

// les 5 entités qui suivent déjà la convention générique CSV export/import du backend
// (table-io.ts) — les autres (banque, tarifs fournisseurs, PDF devis/factures, zip achats)
// restent sur leur page d'origine : ce sont des flux liés à une sélection ou un fichier
// précis, pas des tableaux qu'on exporte/corrige/réimporte en masse.
const IO_ENTITIES: IoEntity[] = [
  {
    key: 'worksites', label: 'Chantiers',
    exportPath: '/api/worksites/export.csv?archived=all',
    importPath: '/api/worksites/import',
    hint: 'Actifs et clôturés. Une ligne sans id connu n’est pas créée — l’import sert à corriger l’existant en masse.',
  },
  {
    key: 'people', label: 'Équipe',
    exportPath: '/api/people/export.csv',
    importPath: '/api/people/import',
    hint: 'Une ligne avec id connu met à jour la fiche ; sans id, une nouvelle fiche est créée.',
  },
  {
    key: 'sales', label: 'Ventes',
    exportPath: '/api/finance/sales/export.csv',
    importPath: '/api/finance/sales/import',
    hint: 'Grand livre des ventes.',
  },
  {
    key: 'expenses', label: 'Achats / Dépenses',
    exportPath: '/api/finance/expenses/export.csv',
    importPath: '/api/finance/expenses/import',
    hint: 'Grand livre des achats (hors pièces jointes — voir la page Achats pour le zip des PDF).',
  },
  {
    key: 'timesheet', label: 'Pointage',
    exportPath: '/api/timesheet/entries/export.csv',
    importPath: '/api/timesheet/entries/import',
    hint: 'Les lignes réimportées repassent en file de validation, quel que soit leur statut dans le fichier.',
  },
];

function ImportExportTab() {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function doExport(e: IoEntity) {
    setBusy(e.key);
    try {
      await downloadCsv(e.exportPath, `${e.key}-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (err) {
      setMsg(`${e.label} — ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  }
  function doImport(e: IoEntity) {
    if (!e.importPath) return;
    pickAndImportCsv(
      e.importPath,
      (r) => setMsg(`${e.label} — ${summarizeImport(r)}`),
      (message) => setMsg(`${e.label} — ${message}`),
    );
  }

  return (
    <>
      {msg && (
        <div className="card card-pad" style={{ marginBottom: '1rem', whiteSpace: 'pre-wrap' }}>
          {msg} <button className="btn ghost" style={{ marginLeft: '0.5rem' }} onClick={() => setMsg(null)}>✕</button>
        </div>
      )}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.8rem' }}>
        {IO_ENTITIES.map((e) => (
          <div key={e.key} className="card card-pad">
            <div className="section-title">{e.label}</div>
            <p className="muted" style={{ fontSize: '0.84rem', marginTop: 0 }}>{e.hint}</p>
            <div className="row" style={{ gap: '0.5rem', marginTop: '0.6rem' }}>
              <button className="btn" disabled={busy === e.key} onClick={() => doExport(e)}>
                {busy === e.key ? 'Export…' : '⇩ Exporter CSV'}
              </button>
              {e.importPath && <button className="btn" onClick={() => doImport(e)}>⇧ Importer</button>}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

interface UserRow {
  id: string; email: string; role: string; active: boolean; portalAccess: string; portalRole: string | null; portalName: string | null; isPortfolio: boolean;
  lastLoginAt: string | null; label: string; link: string | null; personId: string | null;
  photoThumbUrl: string | null;
}

function UsersTab() {
  const { data, reload } = useApi<{ items: UserRow[] }>('/api/users');
  const [msg, setMsg] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const msgRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (msg) msgRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, [msg]);
  const { data: pick } = useApi<{ people: { id: string; name: string }[] }>(creating ? '/api/meta/pickers' : null);
  const linkedPersonIds = new Set((data?.items ?? []).map((u) => u.personId).filter(Boolean));
  const unlinkedPeople = (pick?.people ?? []).filter((p) => !linkedPersonIds.has(p.id));

  const createFields: FieldDef[] = [
    { name: 'email', label: 'E-mail ou n° de GSM (ouvriers sans e-mail)', required: true },
    { name: 'role', label: 'Rôle', type: 'select', required: true, options: INTERNAL_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] })) },
    {
      name: 'personId', label: 'Fiche Équipe liée (optionnel)', type: 'select',
      options: unlinkedPeople.map((p) => ({ value: p.id, label: p.name })),
    },
  ];

  async function setRole(id: string, role: string) {
    await api(`/api/users/${id}`, { method: 'PATCH', body: { role } });
    reload();
  }
  async function setGerant(id: string, gerant: boolean) {
    try { await api(`/api/users/${id}`, { method: 'PATCH', body: { portalRole: gerant ? 'gerant' : null } }); } catch (e) { setMsg((e as Error).message); }
    reload();
  }
  async function setActive(id: string, active: boolean) {
    await api(`/api/users/${id}`, { method: 'PATCH', body: { active } });
    reload();
  }
  async function rename(id: string, current: string) {
    const typed = prompt('Nom affiché pour ce compte (ex. le nom de la personne). Laisse vide pour revenir au nom de la société.', current);
    if (typed === null) return;
    try {
      await api(`/api/users/${id}`, { method: 'PATCH', body: { portalName: typed.trim() } });
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }
  async function changeLogin(id: string, current: string) {
    const typed = prompt('Nouvel identifiant de connexion (e-mail ou n° de GSM) :', current);
    if (typed === null || !typed.trim() || typed.trim() === current) return;
    try {
      const r = await api<{ user: { login: string } }>(`/api/users/${id}`, { method: 'PATCH', body: { email: typed.trim() } });
      setMsg(`Identifiant changé : la personne se connecte maintenant avec ${r.user.login} (même mot de passe qu'avant).`);
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }
  async function resetPassword(id: string) {
    const typed = prompt('Nouveau mot de passe pour ce compte (6 caractères minimum). Laisse vide pour en générer un automatiquement.');
    if (typed === null) return;
    try {
      const r = await api<{ login: string; password: string }>(`/api/users/${id}/reset-password`, { method: 'POST', body: typed.trim() ? { password: typed.trim() } : {} });
      setMsg(`Nouveau mot de passe pour ${r.login} : ${r.password} — à communiquer à la personne, il ne sera plus affiché.`);
    } catch (e) {
      setMsg((e as Error).message);
    }
  }
  async function removeUser(id: string) {
    if (!confirm('Supprimer ce compte de connexion ? La fiche personne/contact liée est conservée.')) return;
    try {
      await api(`/api/users/${id}`, { method: 'DELETE' });
      reload();
    } catch (e) {
      alert((e as Error).message);
    }
  }

  if (!data) return <SkeletonRows />;
  return (
    <>
      {creating && (
        <FormModal
          title="Nouveau compte"
          fields={createFields}
          initial={{ role: 'worker' }}
          onClose={() => setCreating(false)}
          onSubmit={async (v) => {
            const r = await api<{ login: string; password: string }>('/api/users', { method: 'POST', body: v });
            setMsg(`Compte créé pour ${r.login} — code provisoire : ${r.password} (à communiquer à la personne, il ne sera plus affiché).`);
            reload();
          }}
        />
      )}
      {msg && (
        <div ref={msgRef} className="card card-pad" style={{ marginBottom: '1rem', borderColor: 'var(--ok)' }}>
          {msg} <button className="btn ghost" style={{ marginLeft: '0.5rem' }} onClick={() => setMsg(null)}>✕</button>
        </div>
      )}
      <div className="row" style={{ marginBottom: '1rem' }}>
        <button className="btn primary" onClick={() => setCreating(true)}>+ Nouveau compte</button>
      </div>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Compte</th><th>E-mail</th><th>Rôle</th><th>Actif</th><th>Dernière connexion</th><th></th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((u) => (
              <tr key={u.id}>
                <td>
                  <Avatar src={u.photoThumbUrl} label={u.label} />
                  {u.link ? <a href={u.link}>{u.label}</a> : u.label}
                  {u.role === 'client' && u.isPortfolio && u.portalRole !== 'gestionnaire' && (
                    <label className="muted" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', marginTop: '0.2rem' }} title="Le gérant ajoute ses gestionnaires depuis son espace client, choisit leurs immeubles et leurs droits.">
                      <input type="checkbox" checked={u.portalRole === 'gerant'} onChange={(e) => setGerant(u.id, e.target.checked)} />
                      Gérant (gère son équipe)
                    </label>
                  )}
                  {u.portalRole === 'gestionnaire' && <div className="muted" style={{ fontSize: '0.78rem' }}>Gestionnaire · invité par son gérant</div>}
                </td>
                <td className="muted" style={{ fontSize: '0.85rem' }}>{loginLabel(u.email)}</td>
                <td>
                  <select className="select" value={u.role} onChange={(e) => setRole(u.id, e.target.value)}>
                    {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </select>
                </td>
                <td>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <input type="checkbox" checked={u.active} onChange={(e) => setActive(u.id, e.target.checked)} />
                    {u.active ? 'Actif' : 'Désactivé'}
                  </label>
                </td>
                <td className="muted" style={{ fontSize: '0.82rem' }}>{u.lastLoginAt ? formatDateBE(u.lastLoginAt) : 'Jamais'}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {u.role === 'client' && <button className="btn ghost" style={{ fontSize: '0.78rem' }} onClick={() => rename(u.id, u.portalName ?? '')}>Renommer</button>}
                  <button className="btn ghost" style={{ fontSize: '0.78rem' }} onClick={() => changeLogin(u.id, loginLabel(u.email))}>Changer l'e-mail</button>
                  <button className="btn ghost" style={{ fontSize: '0.78rem' }} onClick={() => resetPassword(u.id)}>Réinitialiser mdp</button>
                  <button className="btn ghost" style={{ fontSize: '0.78rem' }} onClick={() => removeUser(u.id)}>{tr("Supprimer")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

interface Depot {
  label: string; address: string; postalCode: string; city: string;
  lat: number | null; lng: number | null; roadFactor: number; workDaysPerYear: number;
}

function DepotForm({ canEdit }: { canEdit: boolean }) {
  const { data } = useApi<{ depot: Depot }>('/api/settings/depot');
  const [f, setF] = useState<Depot | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data) setF(data.depot); }, [data]);
  if (!f) return <SkeletonRows />;

  const save = async () => {
    setBusy(true); setMsg(null);
    try { await api('/api/settings/depot', { method: 'PUT', body: f }); setMsg('Enregistré.'); }
    finally { setBusy(false); }
  };
  const geocode = async () => {
    setBusy(true); setMsg(null);
    try {
      await api('/api/settings/depot', { method: 'PUT', body: f }); // sauve l'adresse d'abord
      const r = await api<{ depot: Depot; matched: string }>('/api/settings/depot/geocode', { method: 'POST' });
      setF(r.depot);
      setMsg(`Point GPS fixé : ${r.matched}`);
    } catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); }
  };

  const upd = (k: keyof Depot, v: string | number) => { setF({ ...f, [k]: v }); setMsg(null); };

  return (
    <div className="card card-pad" style={{ maxWidth: 620 }}>
      <div className="section-title">Dépôt de l’entreprise</div>
      <p className="muted" style={{ fontSize: '0.88rem', marginTop: 0 }}>
        Point de départ des véhicules. Sert à estimer le <strong>coût véhicule</strong> de chaque chantier :
        chaque jour où un véhicule est planifié sur un chantier, on impute aux charges un aller-retour dépôt ↔ chantier
        (carburant + usure) <strong>et</strong> une quote-part des coûts fixes du véhicule (assurance, financement, taxe,
        parking…) = coût mensuel ÷ jours ouvrés par mois.
      </p>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
        <label className="field" style={{ gridColumn: '1 / -1' }}><span>{tr("Adresse")}</span>
          <AddressAutocomplete
            disabled={!canEdit}
            value={f.address}
            onChange={(v) => upd('address', v)}
            onSelect={(hit) => { setF({ ...f, address: hit.street, postalCode: hit.postalCode || f.postalCode, city: hit.city || f.city }); setMsg(null); }}
          /></label>
        <label className="field"><span>Code postal</span>
          <input className="input" disabled={!canEdit} value={f.postalCode} onChange={(e) => upd('postalCode', e.target.value)} /></label>
        <label className="field"><span>Ville</span>
          <input className="input" disabled={!canEdit} value={f.city} onChange={(e) => upd('city', e.target.value)} /></label>
        <label className="field"><span>Facteur routier (vol d’oiseau → route)</span>
          <input className="input" type="number" step={0.05} min={1} max={2.5} disabled={!canEdit}
            value={f.roadFactor} onChange={(e) => upd('roadFactor', Number(e.target.value))} /></label>
        <label className="field"><span>Jours ouvrés / an</span>
          <input className="input" type="number" step={1} min={120} max={365} disabled={!canEdit}
            value={f.workDaysPerYear} onChange={(e) => upd('workDaysPerYear', Number(e.target.value))} /></label>
      </div>
      <p className="muted" style={{ fontSize: '0.84rem', marginTop: '0.6rem' }}>
        {f.lat != null && f.lng != null
          ? <>Point GPS : <a href={`https://www.google.com/maps?q=${f.lat},${f.lng}`} target="_blank" rel="noreferrer">{f.lat.toFixed(5)}, {f.lng.toFixed(5)}</a></>
          : 'Aucun point GPS — clique « Géolocaliser » après avoir renseigné l’adresse.'}
      </p>
      {canEdit && (
        <div className="row" style={{ marginTop: '0.9rem', gap: '0.5rem' }}>
          <button className="btn primary" disabled={busy} onClick={save}>{tr("Enregistrer")}</button>
          <button className="btn" disabled={busy || !f.address} onClick={geocode}>Géolocaliser l’adresse</button>
          {msg && <span className="muted">{msg}</span>}
        </div>
      )}
    </div>
  );
}

function GeoForm({ canEdit }: { canEdit: boolean }) {
  const { data } = useApi<{ radiusM: number }>('/api/settings/geo');
  const [m, setM] = useState<number | ''>('');
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (data) setM(data.radiusM); }, [data]);
  return (
    <div className="card card-pad" style={{ maxWidth: 560 }}>
      <div className="section-title">Contrôle du lieu de pointage</div>
      <p className="muted" style={{ fontSize: '0.88rem', marginTop: 0 }}>
        Quand un ouvrier démarre son compteur, l’app enregistre sa position. Le <strong>1<sup>er</sup> pointage</strong> sur
        un chantier fixe le point de référence. Les pointages suivants faits à plus du rayon ci-dessous sont
        <strong> acceptés mais signalés « hors zone »</strong> dans la file de validation (mode souple, jamais bloquant).
      </p>
      <label className="field" style={{ maxWidth: 200 }}>
        <span>Rayon toléré (mètres)</span>
        <input className="input" type="number" min={50} max={5000} step={50} disabled={!canEdit}
          value={m} onChange={(e) => { setM(e.target.value === '' ? '' : Number(e.target.value)); setSaved(false); }} />
      </label>
      {canEdit && (
        <div className="row" style={{ marginTop: '0.9rem' }}>
          <button className="btn primary" onClick={async () => { await api('/api/settings/geo', { method: 'PUT', body: { radiusM: m } }); setSaved(true); }}>{tr("Enregistrer")}</button>
          {saved && <span className="muted">Enregistré.</span>}
        </div>
      )}
      <p className="hint" style={{ marginTop: '0.9rem' }}>
        Le point GPS d’un chantier se corrige sur sa fiche (section « Localisation »).
      </p>
    </div>
  );
}

const FIELDS: { name: keyof Company; label: string; full?: boolean; area?: boolean; address?: boolean }[] = [
  { name: 'name', label: 'Raison sociale' },
  { name: 'vat', label: 'N° TVA' },
  { name: 'address', label: 'Adresse', full: true, address: true },
  { name: 'postalCode', label: 'Code postal' },
  { name: 'city', label: 'Ville' },
  { name: 'iban', label: 'IBAN principal — QR de paiement et Peppol' },
  { name: 'bankDetails', label: 'Comptes bancaires sur les devis et factures — un compte par ligne', full: true, area: true },
  { name: 'phone', label: 'Téléphone' },
  { name: 'email', label: 'E-mail' },
  { name: 'website', label: 'Site web' },
  { name: 'quoteTerms', label: 'Conditions — devis', full: true, area: true },
  { name: 'invoiceTerms', label: 'Conditions — factures', full: true, area: true },
  { name: 'vatNote6', label: 'Mention TVA 6 % (habitation de plus de 10 ans) — affichée sous le total quand une ligne est à 6 %. Vide = aucune mention.', full: true, area: true },
  { name: 'vatNote0', label: 'Mention autoliquidation (TVA 0 %) — affichée quand une ligne est à 0 %. Vide = aucune mention.', full: true, area: true },
];

function CompanyForm({ canEdit }: { canEdit: boolean }) {
  const { data } = useApi<{ company: Company }>('/api/settings/company');
  const [form, setForm] = useState<Company | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (data) setForm(data.company); }, [data]);
  if (!form) return <SkeletonRows />;

  return (
    <div className="card card-pad" style={{ maxWidth: 720 }}>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        {FIELDS.map((f) => (
          <label key={f.name} className="field" style={f.full ? { gridColumn: '1 / -1' } : undefined}>
            <span>{f.label}</span>
            {f.area ? (
              <textarea className="input" rows={f.name === 'vatNote6' ? 7 : f.name === 'vatNote0' ? 4 : 2} disabled={!canEdit} value={form[f.name]} onChange={(e) => { setForm({ ...form, [f.name]: e.target.value }); setSaved(false); }} />
            ) : f.address ? (
              <AddressAutocomplete
                disabled={!canEdit}
                value={form.address}
                onChange={(v) => { setForm({ ...form, address: v }); setSaved(false); }}
                onSelect={(hit) => { setForm({ ...form, address: hit.street, postalCode: hit.postalCode || form.postalCode, city: hit.city || form.city }); setSaved(false); }}
              />
            ) : (
              <input className="input" disabled={!canEdit} value={form[f.name]} onChange={(e) => { setForm({ ...form, [f.name]: e.target.value }); setSaved(false); }} />
            )}
          </label>
        ))}
      </div>
      {canEdit ? (
        <div className="row" style={{ marginTop: '1rem' }}>
          <button className="btn primary" onClick={async () => { await api('/api/settings/company', { method: 'PUT', body: form }); setSaved(true); }}>{tr("Enregistrer")}</button>
          {saved && <span className="muted">Enregistré — utilisé sur les PDF de devis et factures.</span>}
        </div>
      ) : (
        <p className="hint" style={{ marginTop: '1rem' }}>Seul un administrateur peut modifier ces informations.</p>
      )}
    </div>
  );
}

function PriceLibrary() {
  const [q, setQ] = useState('');
  const { data, reload } = useApi<{ items: PriceItem[]; categories: string[] }>(`/api/price-items?${q ? `q=${encodeURIComponent(q)}` : ''}`);
  const [draft, setDraft] = useState<Partial<PriceItem>>({ vatRate: 0.21 });

  async function add() {
    if (!draft.label) return;
    await api('/api/price-items', { method: 'POST', body: { ...draft, unitPriceHt: Number(draft.unitPriceHt) || 0 } });
    setDraft({ vatRate: 0.21 });
    reload();
  }

  return (
    <>
      <div className="card card-pad" style={{ marginBottom: '1rem' }}>
        <div className="section-title">Ajouter un ouvrage</div>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}>
          <label className="field"><span>Libellé</span><input className="input" value={draft.label ?? ''} onChange={(e) => setDraft({ ...draft, label: e.target.value })} /></label>
          <label className="field"><span>{tr("Catégorie")}</span><input className="input" value={draft.category ?? ''} onChange={(e) => setDraft({ ...draft, category: e.target.value })} /></label>
          <label className="field"><span>Unité</span><input className="input" value={draft.unit ?? ''} onChange={(e) => setDraft({ ...draft, unit: e.target.value })} /></label>
          <label className="field"><span>P.U. HT</span><input className="input" type="number" value={draft.unitPriceHt ?? ''} onChange={(e) => setDraft({ ...draft, unitPriceHt: Number(e.target.value) })} /></label>
          <label className="field"><span>TVA</span>
            <select className="select" value={draft.vatRate} onChange={(e) => setDraft({ ...draft, vatRate: Number(e.target.value) })}>
              {VAT_RATES.map((r) => <option key={r} value={r}>{Math.round(r * 100)}%</option>)}
            </select>
          </label>
          <div className="field"><span>&nbsp;</span><button className="btn primary" onClick={add}>{tr("Ajouter")}</button></div>
        </div>
      </div>

      <input className="input" style={{ maxWidth: 260, marginBottom: '1rem' }} placeholder={tr("Rechercher…")} value={q} onChange={(e) => setQ(e.target.value)} />
      {!data ? <SkeletonRows /> : data.items.length === 0 ? (
        <div className="empty">Bibliothèque vide.</div>
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>{tr("Catégorie")}</th><th>Libellé</th><th>Unité</th><th style={{ textAlign: 'right' }}>P.U. HT</th><th>TVA</th><th></th></tr></thead>
            <tbody>
              {data.items.map((it) => (
                <tr key={it.id}>
                  <td>{it.category ?? '—'}</td>
                  <td>{it.label}</td>
                  <td>{it.unit ?? '—'}</td>
                  <td style={{ textAlign: 'right' }}><Money value={it.unitPriceHt} /></td>
                  <td>{Math.round(it.vatRate * 100)}%</td>
                  <td style={{ textAlign: 'right' }}>
                    <button className="btn ghost" style={{ padding: '0.15rem 0.4rem', fontSize: '0.75rem' }} onClick={async () => { await api(`/api/price-items/${it.id}`, { method: 'DELETE' }); reload(); }}>✕</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** Branchement de Brevo pour l'envoi des campagnes : la clé API se colle ici (jamais réaffichée). */
function BrevoForm() {
  type St = { configured: boolean; ok?: boolean; error?: string; account?: string; fromEnv?: boolean; senders?: { email: string; active: boolean }[]; credits?: { type: string; credits: number; unit: string | null }[]; webhookUrl: string | null };
  const { data, loading, reload } = useApi<St>('/api/campaigns/sending/status');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  async function saveKey(k: string | null) {
    setBusy(true); setErr('');
    try { await api('/api/campaigns/sending/key', { method: 'PUT', body: { key: k } }); setKey(''); reload(); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Enregistrement impossible.'); } finally { setBusy(false); }
  }
  if (loading && !data) return <SkeletonRows />;
  return (
    <div className="card" style={{ padding: '1.1rem 1.2rem', display: 'flex', flexDirection: 'column', gap: '0.9rem', maxWidth: 760 }}>
      <div>
        <h2 className="card-title" style={{ margin: 0 }}>Envoi des campagnes (Brevo)</h2>
        <p className="muted" style={{ margin: '0.3rem 0 0', fontSize: '0.88rem' }}>Les campagnes partent par Brevo, un mail personnalisé par destinataire. Désinscriptions, adresses rejetées et plaintes reviennent automatiquement dans l’application.</p>
      </div>
      {data?.configured && data.ok && (
        <div className="banner info" role="status">Branché sur le compte <b>{data.account}</b>{data.credits?.length ? ` · ${data.credits.map((c) => `${c.credits} ${c.unit === 'sendLimit' ? 'mails disponibles' : 'crédits'}`).join(' · ')}` : ''}.</div>
      )}
      {data?.configured && !data.ok && <p className="state error" role="alert">La clé enregistrée ne fonctionne pas : {data.error}</p>}
      {data?.fromEnv ? <p className="muted">La clé est définie sur le serveur (BREVO_API_KEY).</p> : (
        <div className="field">
          <label htmlFor="brevo-key">{data?.configured ? 'Remplacer la clé API Brevo' : 'Clé API Brevo'}</label>
          <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
            <input id="brevo-key" className="input" type="password" autoComplete="off" style={{ flex: 1, minWidth: 260 }} placeholder="xkeysib-…" value={key} onChange={(e) => setKey(e.target.value)} />
            <button type="button" className="btn primary" disabled={busy || key.trim().length < 20} onClick={() => saveKey(key.trim())}>Enregistrer</button>
            {data?.configured && <button type="button" className="btn ghost" disabled={busy} onClick={() => { if (window.confirm('Débrancher Brevo ? Plus aucune campagne ne pourra partir.')) saveKey(null); }}>Débrancher</button>}
          </div>
          <span className="muted" style={{ fontSize: '0.78rem' }}>Brevo → menu du compte → SMTP &amp; API → Clés API → « Générer une nouvelle clé ». Elle est gardée sur le serveur et n’est plus jamais affichée.</span>
        </div>
      )}
      {err && <p className="state error" role="alert">{err}</p>}
      {data?.configured && data.ok && (
        <>
          <div className="field">
            <label>Adresses d’envoi validées chez Brevo</label>
            {data.senders?.length ? <ul style={{ margin: 0, paddingLeft: '1.1rem' }}>{data.senders.map((s) => <li key={s.email}>{s.email} {s.active ? <span className="badge ok">validée</span> : <span className="badge warn">à valider</span>}</li>)}</ul>
              : <p className="muted" style={{ margin: 0 }}>Aucune : ajoutez commercial@jjd-consult.be dans Brevo → Expéditeurs, domaines et IP.</p>}
          </div>
          {data.webhookUrl && (
            <div className="field">
              <label htmlFor="brevo-hook">Adresse du webhook (à coller dans Brevo)</label>
              <div className="row" style={{ gap: '0.4rem' }}>
                <input id="brevo-hook" className="input" readOnly value={data.webhookUrl} style={{ flex: 1, minWidth: 0 }} onFocus={(e) => e.currentTarget.select()} />
                <button type="button" className="btn" onClick={() => { void navigator.clipboard?.writeText(data.webhookUrl!); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? 'Copié' : 'Copier'}</button>
              </div>
              <span className="muted" style={{ fontSize: '0.78rem' }}>Brevo → Transactionnel → Paramètres → Webhook → « Ajouter » : collez cette adresse et cochez Délivré, Rejet définitif, Rejet temporaire, Bloqué, Adresse invalide, Plainte, Désinscrit, Ouvert, Cliqué.</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
