'use client';
import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Check, ShieldCheck, X } from 'lucide-react';
import { portalApi, portalUpload, usePortalApi, usePortalGuard } from '@/lib/portal';
import { EmptyState, ErrorState, SkeletonRows } from '@/components/States';
import { PortalShell } from '../PortalShell';
import { savDate, type SavData } from '../sav-parts';

export default function PortalSavPage() {
  return (
    <Suspense fallback={null}>
      <Sav />
    </Suspense>
  );
}

function Sav() {
  const { me, loading } = usePortalGuard();
  const selected = useSearchParams().get('chantier');
  const { data, error, reload } = usePortalApi<SavData>(me ? '/sav' : null);
  const [search, setSearch] = useState('');

  if (loading || !me) return null;

  const chosen = data?.worksites.find((w) => w.id === selected) ?? null;
  const q = search.trim().toLowerCase();
  const list = (data?.worksites ?? []).filter((w) => !q || `${w.title} ${w.ref} ${w.building ?? ''}`.toLowerCase().includes(q));

  return (
    <PortalShell title="Service après-vente" subtitle="Nos travaux sont terminés, notre suivi continue.">
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !data ? (
        <SkeletonRows rows={4} height={72} />
      ) : chosen && me.canRequest === false ? (
        <div className="p-card p-card-pad" style={{ maxWidth: 560 }}><p>Votre compte ne peut pas introduire de demande de SAV. Demandez à votre gérant, ou écrivez à JJD depuis la messagerie.</p></div>
      ) : chosen ? (
        <SavForm key={chosen.id} worksite={chosen} contactName={me.label} onSent={reload} />
      ) : data.worksites.length === 0 ? (
        <EmptyState icon={ShieldCheck} title="Aucun chantier terminé pour l’instant" text="Le service après-vente s’ouvre dès que des travaux sont terminés. Pendant le chantier, écrivez-nous par la messagerie." action={<Link href="/portail/messages" className="btn primary">Ouvrir la messagerie</Link>} />
      ) : (
        <div className="p-panel">
          <div className="p-panel-h"><h2>Sur quel chantier ?</h2></div>
          {data.worksites.length > 6 && <input className="p-input" type="search" aria-label="Rechercher un chantier" placeholder="Rechercher un chantier…" value={search} onChange={(e) => setSearch(e.target.value)} />}
          {list.map((w) => (
            <div key={w.id} className="p-sav-row">
              <div className="body">
                <strong>{w.title}</strong>
                <span>{[w.building, w.ref, w.endedOn ? `terminé le ${savDate(w.endedOn)}` : null].filter(Boolean).join(' · ')}</span>
              </div>
              <Link href={`/portail/sav?chantier=${w.id}`} className="p-btn-primary">Demander un SAV</Link>
            </div>
          ))}
          {list.length === 0 && <p className="p-note">Aucun chantier ne correspond.</p>}
        </div>
      )}

      {data && data.requests.length > 0 && (
        <div className="p-panel">
          <div className="p-panel-h"><h2>Vos demandes de SAV</h2></div>
          {data.requests.map((r) => (
            <div key={r.id} className="p-sav-row">
              <div className="body">
                <strong>{r.title}</strong>
                <span>{r.reference} · {r.ref} · {savDate(r.createdAt)}</span>
                <span>{r.description}</span>
              </div>
              <span className="p-dot gold">{r.statusLabel}</span>
            </div>
          ))}
        </div>
      )}
    </PortalShell>
  );
}

const URGENCIES = [['normal', 'Pas urgent'], ['soon', 'Cette semaine'], ['urgent', 'Urgent']] as const;

function SavForm({ worksite, contactName, onSent }: { worksite: SavData['worksites'][number]; contactName: string; onSent: () => void }) {
  const [description, setDescription] = useState('');
  const [urgency, setUrgency] = useState<'normal' | 'soon' | 'urgent'>('normal');
  const [name, setName] = useState(contactName);
  const [phone, setPhone] = useState('');
  const [photos, setPhotos] = useState<{ url: string; thumbUrl: string }[]>([]);
  const [busy, setBusy] = useState<'photo' | 'send' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  // un double clic ou un renvoi après coupure ne crée qu'une seule demande
  const [requestKey] = useState(() => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : undefined));
  const ready = description.trim().length >= 10;

  async function addPhotos(files: FileList | null) {
    if (!files?.length) return;
    setBusy('photo');
    setFailure(null);
    try {
      for (const file of Array.from(files).slice(0, 10 - photos.length)) {
        const form = new FormData();
        form.append('file', file);
        const photo = await portalUpload<{ url: string; thumbUrl: string }>('/requests/photos', form);
        setPhotos((p) => [...p, photo]);
      }
    } catch (e) {
      setFailure(`Photo non ajoutée : ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  async function send() {
    if (!ready || busy) return;
    setBusy('send');
    setFailure(null);
    try {
      const r = await portalApi<{ reference: string }>(`/worksites/${worksite.id}/sav`, {
        method: 'POST', body: { description: description.trim(), urgency, contactName: name.trim(), contactPhone: phone.trim(), photos, requestKey },
      });
      setReference(r.reference);
      onSent();
    } catch (e) {
      setFailure(`Demande non envoyée : ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  if (reference) {
    return (
      <div className="p-panel p-sav-form" role="status">
        <div className="p-allgood"><span className="ok"><Check size={20} strokeWidth={3} /></span><div><b>Demande envoyée à JJD</b><span>Référence {reference}. Nous l’examinons et revenons vers vous.</span></div></div>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
          <Link href={`/portail/chantier/${worksite.id}`} className="p-btn-primary">Retour au chantier</Link>
          <Link href="/portail/sav" className="p-btn-line">Mes demandes de SAV</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="p-panel p-sav-form">
      <Link href="/portail/sav" className="p-back">← Choisir un autre chantier</Link>
      <h2>{worksite.title}</h2>
      <p className="p-note">{[worksite.building, worksite.ref, worksite.endedOn ? `terminé le ${savDate(worksite.endedOn)}` : null].filter(Boolean).join(' · ')}</p>

      <div className="p-field">
        <label htmlFor="sav-text">Qu’est-ce qui ne va pas ?</label>
        <textarea id="sav-text" className="p-textarea" rows={5} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ex. : le joint de la douche se décolle depuis quelques jours." />
      </div>
      <div className="p-field">
        <label htmlFor="sav-photo">Photos (conseillé)</label>
        <div className="p-sav-photos">
          {photos.map((p) => (
            <figure key={p.url}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.thumbUrl} alt="Photo jointe" />
              <button type="button" aria-label="Retirer la photo" onClick={() => setPhotos((list) => list.filter((x) => x.url !== p.url))}><X size={14} /></button>
            </figure>
          ))}
          {photos.length < 10 && <input id="sav-photo" type="file" accept="image/*" multiple disabled={!!busy} onChange={(e) => { addPhotos(e.target.files); e.target.value = ''; }} />}
          {busy === 'photo' && <span className="p-note">Envoi de la photo…</span>}
        </div>
      </div>
      <div className="p-field">
        <label>Est-ce urgent ?</label>
        <div className="p-sav-urg" role="group" aria-label="Urgence">
          {URGENCIES.map(([value, label]) => <button type="button" key={value} className={urgency === value ? 'on' : ''} aria-pressed={urgency === value} onClick={() => setUrgency(value)}>{label}</button>)}
        </div>
      </div>
      <div className="p-field-2col">
        <div className="p-field"><label htmlFor="sav-name">Personne à contacter</label><input id="sav-name" className="p-input" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="p-field"><label htmlFor="sav-phone">Téléphone</label><input id="sav-phone" className="p-input" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
      </div>
      {failure && <p className="p-field-error" role="alert">{failure}</p>}
      <button type="button" className="p-btn-primary" onClick={send} disabled={!ready || !!busy} style={{ opacity: ready ? 1 : 0.55 }}>{busy === 'send' ? 'Envoi…' : 'Envoyer ma demande'}</button>
      {!ready && <p className="p-note" style={{ marginTop: 8 }}>Décrivez le problème en quelques mots pour pouvoir envoyer.</p>}
    </div>
  );
}
