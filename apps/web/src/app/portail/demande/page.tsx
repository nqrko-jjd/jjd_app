'use client';
import { uuid } from '@/lib/uuid';
import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Check, AlertTriangle, Building2, Plus, FileText, X }  from 'lucide-react';
import { portalApi, portalUpload, usePortalGuard } from '@/lib/portal';
import { PortalShell } from '../PortalShell';
import { RequestBriefCard } from '@/components/RequestBriefCard';
import { REQUEST_GOALS, REQUEST_ROLES, REQUEST_LOCATIONS, type RequestBrief, requestBriefInput } from '@jjd/shared';
import { INTERVENTION_PROBLEM_TYPES, INTERVENTION_PROBLEM_TYPE_LABEL, type InterventionProblemType } from '@jjd/shared';

const TYPE_ICON: Record<InterventionProblemType, string> = {
  fuite: '💧', electricite: '⚡', chauffage: '🔥', porte: '🚪', peinture: '🎨', toiture: '🏠', autre: '✏️',
};

// 1. quoi (le plus simple d'abord : une tuile, une photo) · 2. où · 3. quand et comment entrer · 4. relire et envoyer
const STEPS = ['Le problème', 'Où ?', 'Urgence et accès', 'Envoi'] as const;

/** Parties communes proposées en un clic (s'ajoutent aux lots connus de l'immeuble). */
const COMMON_ZONES = ['Hall d’entrée', 'Cage d’escalier', 'Ascenseur', 'Caves', 'Parking / garage', 'Local poubelles', 'Local technique', 'Façade', 'Toiture', 'Jardin / abords'] as const;

type Urgency = 'normal' | 'soon' | 'urgent';
const URGENCIES: { key: Urgency; label: string; hint: string }[] = [
  { key: 'normal', label: 'Normal', hint: 'Sans échéance particulière' },
  { key: 'soon', label: 'Rapide', hint: 'À traiter cette semaine' },
  { key: 'urgent', label: 'Urgent', hint: 'Dégât en cours ou sécurité' },
];

interface Building { id: string; name: string; address: string }
interface RequestContext { units: { label: string }[]; contacts: { id: string; name: string; phone: string; email: string }[]; worksites: { id: string; ref: string; title: string }[] }
interface Photo { url: string; thumbUrl: string | null }
type FieldKey = 'buildingId' | 'newAddress' | 'problemType';
/** Valeur du sélecteur pour un immeuble que JJD ne connaît pas encore. */
const NEW_BUILDING = '__new__';
/** Un champ obligatoire manquant : le champ + l'étape où le corriger (nommés dans le bandeau). */
interface Blocker { field: FieldKey; label: string; step: number }

export default function DemandePage() {
  return (
    <Suspense fallback={null}>
      <DemandeInner />
    </Suspense>
  );
}

function DemandeInner() {
  const { me, loading } = usePortalGuard();
  const router = useRouter();
  const sp = useSearchParams();
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [buildingsLoaded, setBuildingsLoaded] = useState(false);
  const [newBuilding, setNewBuilding] = useState({ name: '', address: '' });
  const [step, setStep] = useState(1);
  const [f, setF] = useState({
    buildingId: sp.get('building') ?? '',
    unitLabel: '',
    title: '',
    problemType: '' as InterventionProblemType | '',
    details: '',
    urgency: 'normal' as Urgency,
    accessNotes: '',
    visitPreference: '',
  });
  const [brief, setBrief] = useState<RequestBrief>(() => requestBriefInput.parse({}));
  const [context, setContext] = useState<RequestContext>({ units: [], contacts: [], worksites: [] });
  const [contextLoading, setContextLoading] = useState(false);
  const [buildingError, setBuildingError] = useState('');
  const [requestKey] = useState(() => uuid());
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ reference: string } | null>(null);
  const [blocked, setBlocked] = useState<Blocker | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [otherZone, setOtherZone] = useState('');
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!me) return;
    let live = true;
    portalApi<{ buildings: Building[] }>('/buildings').then(r => {
      if (!live) return; setBuildings(r.buildings); setBuildingsLoaded(true); setBuildingError('');
      if (r.buildings.length === 1) setF(prev => ({ ...prev, buildingId: prev.buildingId || r.buildings[0].id }));
    }).catch(() => { if (live) setBuildingError('Impossible de charger vos immeubles. Rechargez la page pour réessayer.'); });
    return () => { live = false; };
  }, [me]);
  useEffect(() => {
    let live = true; setContext({ units: [], contacts: [], worksites: [] });
    if (!f.buildingId || f.buildingId === NEW_BUILDING) { setContextLoading(false); return; }
    setContextLoading(true);
    portalApi<RequestContext>(`/requests/context?buildingId=${encodeURIComponent(f.buildingId)}`).then(r => { if (live) setContext(r); }).catch(() => { if (live) setFailure('Préremplissage indisponible. Vous pouvez décrire les lieux et renseigner les contacts manuellement.'); }).finally(() => { if (live) setContextLoading(false); });
    return () => { live = false; };
  }, [f.buildingId]);
  function changeBuilding(id: string) {
    setF(prev => ({ ...prev, buildingId: id, unitLabel: '' }));
    setBrief(prev => ({ ...prev, units: [], contacts: [], relatedWorksiteId: null }));
    setBlocked(null);
  }
  const patchBrief = (patch: Partial<RequestBrief>) => setBrief(prev => ({ ...prev, ...patch }));
  function patchContact(index: number, patch: Partial<RequestBrief['contacts'][number]>) {
    setBrief(prev => ({ ...prev, contacts: prev.contacts.map((c, i) => i === index ? { ...c, ...patch } : c) }));
  }

  // à chaque changement d'étape, on remonte en haut de la carte (mobile : le formulaire est long)
  // (uniquement si le haut de la carte est sorti de l'écran, jamais au premier affichage)
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    const top = cardRef.current?.getBoundingClientRect().top;
    if (top !== undefined && top < 0) window.scrollBy({ top: top - 16, behavior: 'smooth' });
  }, [step]);

  if (loading || !me) return null;
  if (me.canRequest === false) return (
    <PortalShell title="Nouvelle demande" subtitle="Votre compte ne peut pas introduire de demande.">
      <div className="p-card p-card-pad" style={{ maxWidth: 560 }}><p>Demandez à votre gérant d’introduire cette demande, ou écrivez directement à JJD depuis la messagerie.</p></div>
    </PortalShell>
  );

  const selectedBuilding = buildings.find((b) => b.id === f.buildingId) ?? null;
  const needsBuilding = !!(me.isSyndic || me.isPromoter || buildings.length);
  // Premier immeuble (aucun encore enregistré) ou immeuble absent de la liste : on demande son adresse.
  const noBuilding = buildingsLoaded && buildings.length === 0;
  const isNewBuilding = f.buildingId === NEW_BUILDING || noBuilding;
  const newAddress = newBuilding.address.trim();
  const requestBrief: RequestBrief = { ...brief, newBuilding: isNewBuilding && newAddress.length >= 3 ? { name: newBuilding.name.trim(), address: newAddress } : null };

  /** Champs obligatoires manquants pour les étapes jusqu'à `upTo` (dans l'ordre du parcours). */
  function missing(upTo: number): Blocker[] {
    const out: Blocker[] = [];
    if (upTo >= 1 && f.problemType === '') out.push({ field: 'problemType', label: 'Type de problème', step: 1 });
    if (upTo >= 2 && needsBuilding) {
      if (isNewBuilding) { if (newAddress.length < 3) out.push({ field: 'newAddress', label: 'Adresse de l’immeuble', step: 2 }); }
      else if (!buildings.some(b => b.id === f.buildingId)) out.push({ field: 'buildingId', label: 'Immeuble concerné', step: 2 });
    }
    return out;
  }
  const fieldErr = (k: FieldKey) => (blocked?.field === k ? blocked : null);
  // objet facultatif : sans saisie, « Électricité — Hall d’entrée »
  const zonesText = brief.units.map(u => u.label.trim()).filter(Boolean).join(', ');
  const autoTitle = [f.problemType ? INTERVENTION_PROBLEM_TYPE_LABEL[f.problemType] : 'Demande d’intervention', zonesText].filter(Boolean).join(' — ');
  const effectiveTitle = f.title.trim().length >= 3 ? f.title.trim() : autoTitle;
  const hasZone = (label: string) => brief.units.some(u => u.label.trim().toLowerCase() === label.toLowerCase());
  function toggleZone(label: string) {
    patchBrief({ units: hasZone(label) ? brief.units.filter(u => u.label.trim().toLowerCase() !== label.toLowerCase()) : [...brief.units, { label, purpose: 'affected' }] });
  }
  function addOtherZone() { const z = otherZone.trim(); if (z && !hasZone(z)) patchBrief({ units: [...brief.units, { label: z, purpose: 'affected' }] }); setOtherZone(''); }

  function goNext() {
    const first = missing(step)[0];
    if (first) { setBlocked(first); return; }
    setBlocked(null);
    setStep((s) => s + 1);
  }

  async function addPhotos(files: FileList | null) {
    if (!files?.length) return;
    let pdfCount = brief.attachments.length;
    setUploading(true);
    setFailure(null);
    try {
      for (const file of Array.from(files)) {
        if (file.size > 15 * 1024 * 1024) throw new Error('Fichier trop volumineux : 15 Mo maximum.');
        if (file.type === 'application/pdf') {
          if (pdfCount >= 8) throw new Error('Limite de 8 PDF par demande.');
          const fd = new FormData(); fd.append('file', file);
          const attachment = await portalUpload<RequestBrief['attachments'][number]>('/requests/attachments', fd);
          setBrief(prev => ({ ...prev, attachments: [...prev.attachments, attachment] })); pdfCount++; continue;
        }
        const fd = new FormData();
        fd.append('file', file);
        const p = await portalUpload<Photo>('/requests/photos', fd);
        setPhotos((prev) => [...prev, p]);
      }
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'Fichier non envoyé. Réessayez.');
    } finally {
      setUploading(false);
    }
  }

  async function submit() {
    if (busy || uploading) return;
    if (brief.contacts.some(c => !c.name.trim())) { setFailure('Renseignez le nom de chaque personne ou retirez la ligne vide.'); setStep(3); return; }
    if (brief.contacts.some(c => c.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email))) { setFailure('Vérifiez les adresses e-mail des personnes à joindre.'); setStep(3); return; }
    if (brief.units.some(u => !u.label.trim())) { setFailure('Renseignez chaque appartement ou retirez la ligne vide.'); setStep(2); return; }
    const first = missing(3)[0];
    if (first) { setBlocked(first); return; }
    setBusy(true);
    setFailure(null);
    try {
      const r = await portalApi<{ id: string; reference: string }>('/requests', {
        method: 'POST',
        body: {
          requestKey,
          requestBrief,
          title: effectiveTitle,
          buildingId: isNewBuilding ? null : f.buildingId || null,
          unitLabel: brief.units.length ? brief.units.map(u => u.label).join(', ') : f.unitLabel.trim() || null,
          details: f.details.trim() || null,
          urgency: f.urgency,
          urgent: f.urgency === 'urgent',
          problemType: f.problemType || null,
          onSiteContactName: brief.contacts[0]?.name || null,
          onSiteContactPhone: brief.contacts[0]?.phone || null,
          accessNotes: f.accessNotes.trim() || null,
          visitPreference: f.visitPreference.trim() || null,
          photos,
        },
      });
      setDone({ reference: r.reference ?? '' });
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'Envoi impossible. Vos informations sont conservées.');
    } finally {
      setBusy(false);
    }
  }

  const urgencyLabel = URGENCIES.find((u) => u.key === f.urgency)!;
  const edit = (to: number) => <button type="button" className="edit" onClick={() => { setBlocked(null); setStep(to); }}>Modifier</button>;

  return (
    <PortalShell title="Nouvelle demande d’intervention" subtitle="Décrivez le besoin, nous revenons vers vous">
      <Link href="/portail/accueil" className="p-back">← Retour</Link>
      <div className="p-request-layout">
        {done ? (
          <div className="p-card p-card-pad">
            <div className="p-done" role="status">
              <div className="ok"><Check size={26} strokeWidth={2.4} /></div>
              <h2>Demande transmise à JJD Consult</h2>
              <p className="p-note" style={{ marginTop: '0.4rem' }}>Gardez cette référence pour tout échange.</p>
              {done.reference && <span className="ref">{done.reference}</span>}
              <ol className="p-req-next">
                <li className="on"><b>Demande reçue</b><span>JJD l’analyse et vous recontacte si une précision manque.</span></li>
                <li><b>Passage planifié</b><span>La date et l’équipe apparaissent dans « Interventions » et « Planning ».</span></li>
                <li><b>Intervention</b><span>Photos et rapport signé sur place, visibles dans votre espace.</span></li>
                <li><b>Facture</b><span>Rattachée à l’intervention, dans « Documents ».</span></li>
              </ol>
              <div className="acts">
                <button className="p-btn-primary" onClick={() => router.push('/portail/interventions')}>Suivre l’intervention</button>
                <button className="p-btn-line" onClick={() => router.push('/portail/accueil')}>Retour à l’accueil</button>
              </div>
            </div>
          </div>
        ) : (
          <div className="p-card p-card-pad" ref={cardRef} style={{ scrollMarginTop: '1rem' }}>
            <div className="p-steps">
              {STEPS.map((label, i) => (
                <div key={label} className={`p-step${i + 1 === step ? ' active' : i + 1 < step ? ' done' : ''}`}>
                  <div className="bar" />
                  <span className="lbl">{i + 1}. {label}</span>
                </div>
              ))}
            </div>

            {blocked && (
              <div className="p-banner crit" role="alert">
                <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <strong>Envoi bloqué : « {blocked.label} » manque</strong>
                  À renseigner à l’étape {blocked.step} — {STEPS[blocked.step - 1]}.
                </div>
                {blocked.step !== step && <button type="button" className="p-btn-line" onClick={() => { setStep(blocked.step); }}>Aller à l’étape {blocked.step}</button>}
              </div>
            )}
            {buildingError && <div className="p-banner warn" role="alert">{buildingError}</div>}
            {failure && (
              <div className="p-banner warn" role="alert">
                <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>{failure}</div>
              </div>
            )}

            {step === 1 && (
              <>
                <h2 className="p-req-q">Quel est le problème ?</h2>
                <div className="p-type-grid">
                  {INTERVENTION_PROBLEM_TYPES.map((t) => (
                    <button key={t} type="button" aria-pressed={f.problemType === t} className={`p-type-btn${f.problemType === t ? ' on' : ''}`} onClick={() => { setF({ ...f, problemType: t }); setBlocked(null); }}>
                      <span className="ic">{TYPE_ICON[t]}</span>
                      {INTERVENTION_PROBLEM_TYPE_LABEL[t]}
                    </button>
                  ))}
                </div>
                {fieldErr('problemType') && <span className="p-field-error" style={{ display: 'block', marginTop: '-0.4rem', marginBottom: '0.8rem' }}>Choisissez le type de problème (« Autre » si vous hésitez).</span>}

                <div className="p-field">
                  <label>Une photo vaut mieux qu’un long message</label>
                  <div className="p-photo-grid">
                    {photos.map((p, i) => (
                      <div key={i} className="p-photo-thumb">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={p.thumbUrl ?? p.url} alt="" />
                        <button type="button" onClick={() => setPhotos((prev) => prev.filter((_, idx) => idx !== i))} aria-label="Retirer">✕</button>
                      </div>
                    ))}
                    <label className="p-photo-add p-photo-add-big">
                      {uploading ? 'Envoi…' : <><span aria-hidden>📷</span><span>{photos.length ? 'Ajouter' : 'Prendre ou joindre une photo'}</span></>}
                      <input type="file" accept="image/*,application/pdf" multiple hidden disabled={uploading} onChange={(e) => { void addPhotos(e.target.files); e.target.value = ''; }} />
                    </label>
                  </div>
                  <span className="p-note" style={{ fontSize: '0.78rem' }}>Photos ou PDF (rapport, plan…), 15 Mo maximum par fichier.</span>
                  <div className="p-request-files">{brief.attachments.map((a, i) => <div key={i}><FileText size={18}/><span>{a.name}</span><button className="p-btn-line" aria-label={`Retirer ${a.name}`} onClick={() => patchBrief({ attachments: brief.attachments.filter((_, j) => j !== i) })}><X size={16}/></button></div>)}</div>
                </div>

                <div className="p-field">
                  <label htmlFor="dem-details">En quelques mots <span style={{ fontWeight: 500, color: 'var(--p-ink-3)' }}>— facultatif</span></label>
                  <textarea id="dem-details" className="p-textarea" rows={3} value={f.details} onChange={(e) => setF({ ...f, details: e.target.value })} placeholder="ex. L’éclairage du hall ne s’allume plus depuis lundi, l’interrupteur ne répond pas." />
                </div>

                <details className="p-req-more">
                  <summary>Ajouter des précisions <span>(facultatif : titre, historique, mesures prises, référence…)</span></summary>
                  <div className="p-field">
                    <label htmlFor="dem-title">Titre de la demande</label>
                    <input id="dem-title" className="p-input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder={autoTitle} />
                    <span className="p-note" style={{ fontSize: '0.78rem' }}>Laissé vide : « {autoTitle} ».</span>
                  </div>
                  <div className="p-field"><label className="p-request-check"><input type="checkbox" checked={brief.repeated} onChange={e => patchBrief({ repeated: e.target.checked })}/> Ce problème s’est déjà produit</label></div>
                  {brief.repeated && <div className="p-field"><label htmlFor="dem-history">Dates et interventions précédentes</label><textarea id="dem-history" className="p-textarea" rows={3} value={brief.history} onChange={e => patchBrief({ history: e.target.value })} placeholder="Dates connues, réparations déjà tentées, évolution…"/>{context.worksites.length > 0 && <><label htmlFor="dem-related">Dossier JJD déjà connu</label><select id="dem-related" className="p-select" value={brief.relatedWorksiteId ?? ''} onChange={e => patchBrief({ relatedWorksiteId: e.target.value || null })}><option value="">Aucun / je ne sais pas</option>{context.worksites.map(w => <option key={w.id} value={w.id}>{w.ref} · {w.title}</option>)}</select></>}</div>}
                  <div className="p-field"><label htmlFor="dem-measures">Mesures déjà prises</label><textarea id="dem-measures" className="p-textarea" rows={2} value={brief.measures} onChange={e => patchBrief({ measures: e.target.value })} placeholder="Ex. eau coupée, protection installée, aucune pour le moment…"/></div>
                  <fieldset className="p-request-goals"><legend>Qu’attendez-vous de notre passage ?</legend>{Object.entries(REQUEST_GOALS).map(([key, label]) => <label key={key} className="p-request-check"><input type="checkbox" checked={brief.goals.includes(key as keyof typeof REQUEST_GOALS)} onChange={e => patchBrief({ goals: e.target.checked ? [...brief.goals, key as keyof typeof REQUEST_GOALS] : brief.goals.filter(g => g !== key) })}/>{label}</label>)}</fieldset>
                  <div className="p-field"><label htmlFor="dem-reference">Votre référence de dossier / sinistre</label><input id="dem-reference" className="p-input" value={brief.clientReference} onChange={e => patchBrief({ clientReference: e.target.value })} placeholder="ex. SIN 2026-03"/></div>
                </details>
              </>
            )}

            {step === 2 && (
              <>
                <h2 className="p-req-q">Où se trouve le problème ?</h2>
                {needsBuilding && !noBuilding && (buildings.length > 1 || f.buildingId === NEW_BUILDING || !selectedBuilding) && (
                  <div className="p-field">
                    <label htmlFor="dem-building">Immeuble *</label>
                    <select id="dem-building" className={`p-select${fieldErr('buildingId') ? ' error' : ''}`} value={f.buildingId} onChange={(e) => changeBuilding(e.target.value)}>
                      <option value="">Choisir un immeuble…</option>
                      {buildings.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                      <option value={NEW_BUILDING}>+ Nouvel immeuble (pas dans la liste)</option>
                    </select>
                    {(brief.units.length > 0 || brief.contacts.length > 0) && <p className="p-note">Changer d’immeuble réinitialise les endroits et les personnes sélectionnés.</p>}
                    {fieldErr('buildingId') && <span className="p-field-error">Choisissez l’immeuble concerné pour continuer.</span>}
                  </div>
                )}
                {selectedBuilding && buildings.length === 1 && <p className="p-req-building">🏢 <strong>{selectedBuilding.name}</strong>{selectedBuilding.address && <span className="p-note">{selectedBuilding.address}</span>}<button type="button" className="edit" onClick={() => changeBuilding(NEW_BUILDING)}>Autre immeuble</button></p>}
                {selectedBuilding && buildings.length > 1 && selectedBuilding.address && <p className="p-note" style={{ marginTop: '-0.5rem' }}>📍 {selectedBuilding.address}</p>}
                {!needsBuilding && !noBuilding && <p className="p-note">Cette demande concerne : <strong>{me.scopeLabel ?? me.label}</strong></p>}
                {isNewBuilding && (
                  <>
                    <div className="p-field">
                      <label htmlFor="dem-new-address">{needsBuilding ? 'Adresse de l’immeuble *' : 'Adresse des travaux (facultative)'}</label>
                      <input id="dem-new-address" className={`p-input${fieldErr('newAddress') ? ' error' : ''}`} autoComplete="street-address" maxLength={300} value={newBuilding.address} onChange={(e) => { setNewBuilding({ ...newBuilding, address: e.target.value }); setBlocked(null); }} placeholder="Rue, numéro, code postal, commune" />
                      {fieldErr('newAddress') && <span className="p-field-error">Indiquez l’adresse de l’immeuble pour continuer.</span>}
                      <p className="p-note" style={{ marginTop: '0.2rem' }}>JJD vérifie et enregistre l’adresse à la réception de votre demande.</p>
                    </div>
                    <div className="p-field">
                      <label htmlFor="dem-new-name">Nom de l’immeuble (facultatif)</label>
                      <input id="dem-new-name" className="p-input" maxLength={200} value={newBuilding.name} onChange={(e) => setNewBuilding({ ...newBuilding, name: e.target.value })} placeholder="ex. Résidence Les Tilleuls" />
                    </div>
                  </>
                )}

                <div className="p-field">
                  <label>Touchez les endroits concernés <span style={{ fontWeight: 500, color: 'var(--p-ink-3)' }}>— un ou plusieurs</span></label>
                  {contextLoading && <p role="status" className="p-note">Chargement des appartements de l’immeuble…</p>}
                  <div className="p-zone-chips" role="group" aria-label="Parties communes">
                    {COMMON_ZONES.map((z) => <button key={z} type="button" aria-pressed={hasZone(z)} className={`p-zone${hasZone(z) ? ' on' : ''}`} onClick={() => toggleZone(z)}>{hasZone(z) && <Check size={14} />}{z}</button>)}
                  </div>
                  {context.units.length > 0 && (
                    <>
                      <p className="p-note" style={{ margin: '0.6rem 0 0.3rem' }}>Appartements</p>
                      <div className="p-zone-chips" role="group" aria-label="Appartements">
                        {context.units.map((u) => <button key={u.label} type="button" aria-pressed={hasZone(u.label)} className={`p-zone${hasZone(u.label) ? ' on' : ''}`} onClick={() => toggleZone(u.label)}>{hasZone(u.label) && <Check size={14} />}{u.label}</button>)}
                      </div>
                    </>
                  )}
                  <div className="p-zone-other">
                    <input className="p-input" aria-label="Autre endroit" value={otherZone} onChange={(e) => setOtherZone(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addOtherZone(); } }} placeholder={context.units.length ? 'Autre endroit…' : 'Appartement ou endroit, ex. App 3B, 2e étage…'} />
                    <button type="button" className="p-btn-line" disabled={!otherZone.trim()} onClick={addOtherZone}><Plus size={16}/> Ajouter</button>
                  </div>
                </div>
                {brief.units.length > 1 && (
                  <div className="p-field">
                    <label>Précisez si besoin le rôle de chaque endroit</label>
                    {brief.units.map((unit, i) => <div className="p-request-unit" key={i}><span className="p-input" style={{ display: 'flex', alignItems: 'center' }}>{unit.label}</span><select className="p-select" aria-label={`Situation de ${unit.label}`} value={unit.purpose} onChange={e => patchBrief({ units: brief.units.map((u, j) => j === i ? { ...u, purpose: e.target.value as typeof u.purpose } : u) })}>{Object.entries(REQUEST_LOCATIONS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select><button type="button" className="p-btn-line" aria-label={`Retirer ${unit.label}`} onClick={() => patchBrief({ units: brief.units.filter((_, j) => j !== i) })}><X size={16}/></button></div>)}
                  </div>
                )}
                {!brief.units.length && <p className="p-request-empty">Vous ne savez pas exactement ? Continuez, nous le verrons sur place.</p>}
              </>
            )}

            {step === 3 && (
              <>
                <h2 className="p-req-q">C’est urgent ?</h2>
                <div className="p-urg-grid" role="radiogroup" aria-label="Urgence">
                  {URGENCIES.map((u) => (
                    <button key={u.key} type="button" role="radio" aria-checked={f.urgency === u.key} className={`p-urg ${u.key}${f.urgency === u.key ? ' on' : ''}`} onClick={() => setF({ ...f, urgency: u.key })}>
                      <b>{u.label}</b>
                      <span>{u.hint}</span>
                    </button>
                  ))}
                </div>
                {f.urgency === 'urgent' && <p className="p-banner warn" style={{ marginTop: '0.6rem' }}><AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} /> <span>Dégât des eaux ou danger en cours : envoyez la demande, puis appelez-nous pour que nous intervenions au plus vite.</span></p>}

                <h2 className="p-req-q" style={{ marginTop: '1.2rem' }}>Comment entrer ?</h2>
                <div className="p-field">
                  <label htmlFor="dem-access">Accès</label>
                  <textarea id="dem-access" className="p-textarea" rows={2} value={f.accessNotes} onChange={(e) => setF({ ...f, accessNotes: e.target.value })} placeholder="ex. Code de la porte, clé chez le concierge, badge…" />
                </div>
                <div className="p-field">
                  <label htmlFor="dem-visit">Quand passer ?</label>
                  <input id="dem-visit" className="p-input" value={f.visitPreference} onChange={(e) => setF({ ...f, visitPreference: e.target.value })} placeholder="ex. Matinée, après 17h, peu importe…" />
                </div>

                <div className="p-request-section-head"><h2>Qui contacter sur place ? <span style={{ fontWeight: 500, fontSize: '0.85rem', color: 'var(--p-ink-3)' }}>— facultatif</span></h2><button type="button" className="p-btn-line" onClick={() => patchBrief({ contacts: [...brief.contacts, { name: '', phone: '', phone2: '', email: '', role: 'unknown', unitLabel: '' }] })}><Plus size={16}/> Ajouter une personne</button></div>
                {brief.contacts.map((c, i) => <section className="p-request-person" key={i}>
                  <div className="p-request-section-head"><strong>Personne {i + 1}</strong><button type="button" className="p-btn-line" onClick={() => patchBrief({ contacts: brief.contacts.filter((_, j) => j !== i) })}>Retirer</button></div>
                  {!!context.contacts.length && <div className="p-field"><label htmlFor={`person-known-${i}`}>Personne connue de l’immeuble</label><select id={`person-known-${i}`} className="p-select" value={c.contactId ?? ''} onChange={e => { const person = context.contacts.find(p => p.id === e.target.value); patchContact(i, person ? { contactId: person.id, name: person.name, phone: person.phone, email: person.email } : { contactId: null }); }}><option value="">Nouvelle personne / coordonnées à confirmer</option>{context.contacts.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
                  {c.contactId ? <p className="p-request-empty"><strong>{c.name}</strong><br/>{[c.phone,c.email].filter(Boolean).join(' · ') || 'Coordonnées à confirmer'}<br/><span>Pour communiquer des coordonnées différentes, choisissez « Nouvelle personne / coordonnées à confirmer ».</span></p> : <div className="p-field-2col"><div className="p-field"><label htmlFor={`person-name-${i}`}>Nom</label><input id={`person-name-${i}`} className="p-input" value={c.name} onChange={e => patchContact(i, { name: e.target.value })}/></div><div className="p-field"><label htmlFor={`person-phone-${i}`}>Téléphone</label><input id={`person-phone-${i}`} type="tel" className="p-input" value={c.phone} onChange={e => patchContact(i, { phone: e.target.value })}/></div><div className="p-field"><label htmlFor={`person-email-${i}`}>E-mail</label><input id={`person-email-${i}`} type="email" className="p-input" value={c.email} onChange={e => patchContact(i, { email: e.target.value })}/></div></div>}
                  <div className="p-field-2col"><div className="p-field"><label htmlFor={`person-role-${i}`}>Rôle</label><select id={`person-role-${i}`} className="p-select" value={c.role} onChange={e => patchContact(i, { role: e.target.value as typeof c.role })}>{Object.entries(REQUEST_ROLES).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></div><div className="p-field"><label htmlFor={`person-lot-${i}`}>Appartement / lot</label><input id={`person-lot-${i}`} className="p-input" value={c.unitLabel} onChange={e => patchContact(i, { unitLabel: e.target.value })} placeholder="App 3B…"/></div><div className="p-field"><label htmlFor={`person-phone2-${i}`}>Autre téléphone (facultatif)</label><input id={`person-phone2-${i}`} type="tel" className="p-input" value={c.phone2} onChange={e => patchContact(i, { phone2: e.target.value })}/></div></div>
                </section>)}
                {!brief.contacts.length && <p className="p-request-empty">Personne à prévenir ? Continuez : nous vous recontactons pour organiser l’accès.</p>}
              </>
            )}

            {step === 4 && (
              <>
                <div style={{ margin: '0.5rem 0 0' }}>
                  <div className="p-recap-row"><span className="k">Demande</span><span className="v"><strong>{effectiveTitle}</strong></span>{edit(1)}</div>
                  <div className="p-recap-row"><span className="k">Type</span><span className="v">{f.problemType ? `${TYPE_ICON[f.problemType]} ${INTERVENTION_PROBLEM_TYPE_LABEL[f.problemType]}` : '—'}</span>{edit(1)}</div>
                  <div className="p-recap-row"><span className="k">Description</span><span className="v">{f.details || '—'}</span>{edit(1)}</div>
                  {selectedBuilding && <div className="p-recap-row"><span className="k">Immeuble</span><span className="v">{selectedBuilding.name}</span>{edit(2)}</div>}
                  <div className="p-recap-row"><span className="k">Endroit</span><span className="v">{zonesText || 'À préciser sur place'}</span>{edit(2)}</div>
                  <div className="p-recap-row"><span className="k">Urgence</span><span className="v">{urgencyLabel.label} — {urgencyLabel.hint.toLowerCase()}</span>{edit(3)}</div>
                  <div className="p-recap-row">
                    <span className="k">Photos</span>
                    {photos.length > 0 ? (
                      <div className="v p-photo-grid" style={{ margin: 0 }}>
                        {photos.map((p, i) => (
                          <div key={i} className="p-photo-thumb">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={p.thumbUrl ?? p.url} alt="" />
                          </div>
                        ))}
                      </div>
                    ) : <span className="v">Aucune</span>}
                    {edit(1)}
                  </div>

                  <div className="p-recap-row"><span className="k">Accès</span><span className="v">{f.accessNotes || '—'}</span>{edit(3)}</div>
                  <div className="p-recap-row"><span className="k">Préférence de passage</span><span className="v">{f.visitPreference || '—'}</span>{edit(3)}</div>
                </div>
                <RequestBriefCard brief={requestBrief}/>
                <p className="p-notice">JJD vérifie la demande, les personnes à joindre et les modalités d’intervention avant de planifier. Vous retrouvez votre demande dans « Interventions ». Les responsabilités et le destinataire de facturation restent à confirmer.</p>
              </>
            )}

            <div className="p-wizard-nav">
              {step > 1 ? <button className="p-btn-line" onClick={() => { setBlocked(null); setStep((s) => s - 1); }}>← Précédent</button> : <span />}
              {step < 4 ? (
                <button className="p-btn-primary" disabled={uploading || !!buildingError} onClick={goNext}>Suivant →</button>
              ) : (
                <button className="p-btn-primary" disabled={busy || uploading || !!buildingError} onClick={submit}>{busy ? 'Envoi…' : 'Envoyer la demande'}</button>
              )}
            </div>
          </div>
        )}
      </div>
    </PortalShell>
  );
}
