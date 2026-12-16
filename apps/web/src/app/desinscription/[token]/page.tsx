'use client';
import { use, useEffect, useState } from 'react';

const BASE = '/jjd-api/api/public/unsubscribe';

/** Page publique (sans compte) : le destinataire d'une campagne se désinscrit en un clic. */
export default function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [info, setInfo] = useState<{ email: string; unsubscribed: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    fetch(`${BASE}/${token}`).then(async (r) => {
      if (!r.ok) throw new Error('Ce lien de désinscription n’est pas valable.');
      const j = await r.json(); setInfo(j); if (j.unsubscribed) setDone(true);
    }).catch((e) => setError(e instanceof Error ? e.message : 'Chargement impossible.'));
  }, [token]);

  async function go() {
    setBusy(true);
    try { const r = await fetch(`${BASE}/${token}`, { method: 'POST' }); if (!r.ok) throw new Error(); setDone(true); }
    catch { setError('La désinscription n’a pas abouti. Réessayez, ou écrivez à info@jjd-consult.be.'); } finally { setBusy(false); }
  }

  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: '1.5rem', background: '#f2f4f1', fontFamily: 'Arial, Helvetica, sans-serif', color: '#1f2d27' }}>
      <div style={{ background: '#fff', borderRadius: 12, maxWidth: 460, width: '100%', overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,.08)' }}>
        <div style={{ background: '#174c39', color: '#fff', padding: '18px 24px', fontWeight: 'bold', letterSpacing: 0.5 }}>JJD CONSULT</div>
        <div style={{ padding: '22px 24px 26px', lineHeight: 1.55 }}>
          {error ? <p role="alert" style={{ margin: 0 }}>{error}</p>
            : !info ? <p style={{ margin: 0 }}>Chargement…</p>
            : done ? (
              <>
                <h1 style={{ fontSize: 20, margin: '0 0 10px' }}>C’est fait.</h1>
                <p style={{ margin: 0 }}>L’adresse <b>{info.email}</b> ne recevra plus nos mails de présentation. Les échanges liés à un chantier ou à un devis en cours ne sont pas concernés.</p>
              </>
            ) : (
              <>
                <h1 style={{ fontSize: 20, margin: '0 0 10px' }}>Se désinscrire</h1>
                <p style={{ margin: '0 0 18px' }}>Vous ne souhaitez plus recevoir les mails de présentation de JJD Consult à l’adresse <b>{info.email}</b> ?</p>
                <button type="button" onClick={go} disabled={busy} style={{ background: '#174c39', color: '#fff', border: 0, borderRadius: 8, padding: '12px 20px', fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}>{busy ? 'Un instant…' : 'Me désinscrire'}</button>
              </>
            )}
          <p style={{ margin: '22px 0 0', fontSize: 12, color: '#6b7a72' }}>JJD Consult SRL · Gieterijstraat 49, 1601 Ruisbroek · info@jjd-consult.be</p>
        </div>
      </div>
    </main>
  );
}
