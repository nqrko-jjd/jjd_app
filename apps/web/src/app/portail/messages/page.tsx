'use client';
import { dateLocale } from '@/lib/ui-language';
import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Info, MessageSquare, Send } from 'lucide-react';
import { portalApi, usePortalApi, usePortalGuard } from '@/lib/portal';
import { EmptyState, ErrorState, SkeletonRows } from '@/components/States';
import { GifImage, gifUrl } from '@/components/MessageExtras';
import { PORTAL_READ_EVENT, PortalShell } from '../PortalShell';

interface Thread {
  threadId: string | null; worksiteId: string; ref: string; title: string; subject: string; building: string | null;
  statusLabel: string; lastMessage: string; lastFromClient: boolean; lastAt: string | null; unread: number;
}
interface Msg {
  id: string; body: string | null; kind: string; fileUrl: string | null; thumbUrl: string | null;
  authorName: string | null; createdAt: string; fromClient: boolean;
}
interface Conversation {
  worksite: { id: string; ref: string; title: string; building: string | null; statusLabel: string };
  manager: string | null; threadId: string | null; messages: Msg[];
}

function shortDate(s: string | null) {
  if (!s) return '';
  const d = new Date(s);
  if (d.toDateString() === new Date().toDateString()) return d.toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString(dateLocale(), { day: '2-digit', month: '2-digit' });
}
const hour = (s: string) => new Date(s).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
const day = (s: string) => new Date(s).toLocaleDateString(dateLocale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export default function PortalMessagesPage() {
  return (
    <Suspense fallback={null}>
      <Messages />
    </Suspense>
  );
}

function Messages() {
  const { me, loading } = usePortalGuard();
  const router = useRouter();
  const selected = useSearchParams().get('chantier');
  const { data, error, reload } = usePortalApi<{ items: Thread[] }>(me ? '/messages?all=1' : null);
  const [items, setItems] = useState<Thread[] | null>(null);
  const [search, setSearch] = useState('');
  // on garde la liste affichée pendant les rafraîchissements
  useEffect(() => { if (data) setItems(data.items); }, [data]);
  useEffect(() => {
    if (!me) return;
    const t = setInterval(reload, 20000);
    window.addEventListener(PORTAL_READ_EVENT, reload);
    return () => { clearInterval(t); window.removeEventListener(PORTAL_READ_EVENT, reload); };
  }, [me, reload]);

  if (loading || !me) return null;

  const q = search.trim().toLowerCase();
  const shown = (items ?? []).filter((t) => !q || `${t.subject} ${t.building ?? ''} ${t.ref}`.toLowerCase().includes(q));
  const started = shown.filter((t) => t.lastAt);
  const fresh = shown.filter((t) => !t.lastAt);
  const open = (id: string) => router.push(`/portail/messages?chantier=${id}`, { scroll: false });

  const row = (t: Thread) => (
    <button type="button" key={t.worksiteId} className={`p-conv${selected === t.worksiteId ? ' active' : ''}${t.unread > 0 ? ' unread' : ''}`} aria-current={selected === t.worksiteId ? 'true' : undefined} onClick={() => open(t.worksiteId)}>
      <span className="body">
        <span className="t">{t.subject}</span>
        <span className="s">{[t.building, t.ref].filter(Boolean).join(' · ')}</span>
        {t.lastAt && <span className="m">{t.lastFromClient ? 'Vous : ' : 'JJD : '}{t.lastMessage}</span>}
      </span>
      <span className="right">
        {shortDate(t.lastAt)}
        {t.unread > 0 && <span className="count" aria-label={`${t.unread} message(s) non lu(s)`}>{t.unread}</span>}
      </span>
    </button>
  );

  return (
    <PortalShell title="Messages" subtitle="Écrivez à JJD : une conversation par intervention.">
      {error && !items ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !items ? (
        <SkeletonRows rows={5} height={64} />
      ) : items.length === 0 ? (
        <EmptyState icon={MessageSquare} title="Aucune conversation pour l’instant" text="Chaque intervention a sa conversation avec JJD Consult. Faites une demande pour commencer à échanger avec l’équipe." action={<Link href="/portail/demande" className="btn primary">Nouvelle demande</Link>} />
      ) : (
        <div className={`p-chat${selected ? ' open' : ''}`}>
          <div className="p-chat-list">
            {items.length > 6 && <input className="p-input p-chat-search" type="search" aria-label="Rechercher une conversation" placeholder="Rechercher une intervention…" value={search} onChange={(e) => setSearch(e.target.value)} />}
            <div className="p-chat-scroll">
              {started.length > 0 && <h2 className="p-chat-label">Vos conversations</h2>}
              {started.map(row)}
              {fresh.length > 0 && <h2 className="p-chat-label">Écrire à propos d’une autre intervention</h2>}
              {fresh.map(row)}
              {shown.length === 0 && <p className="p-note" style={{ padding: 16 }}>Aucune intervention ne correspond.</p>}
            </div>
          </div>
          <section className="p-chat-pane" aria-label="Conversation">
            {selected ? (
              <ConversationPane key={selected} worksiteId={selected} onBack={() => router.push('/portail/messages', { scroll: false })} onSent={reload} />
            ) : (
              <div className="p-chat-msgs">
                <div className="p-chat-hint">
                  <MessageSquare size={36} />
                  <strong>Choisissez une conversation</strong>
                  <span>Cliquez sur une intervention à gauche pour lire les messages de JJD et répondre.</span>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </PortalShell>
  );
}

function ConversationPane({ worksiteId, onBack, onSent }: { worksiteId: string; onBack: () => void; onSent: () => void }) {
  const [data, setData] = useState<Conversation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // reste collé au dernier message tant que le client n'est pas remonté dans l'historique
  const stick = useRef(true);
  const toBottom = () => { const el = box.current; if (el && stick.current) el.scrollTop = el.scrollHeight; };

  const load = () => portalApi<Conversation>(`/worksites/${worksiteId}/messages`)
    .then((d) => { setData(d); setError(null); })
    .catch((e) => setError(e instanceof Error ? e.message : 'Erreur'));

  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [worksiteId]); // eslint-disable-line react-hooks/exhaustive-deps

  const count = data?.messages.length ?? 0;
  // à l'ouverture et à chaque nouveau message : descendre en bas et marquer comme lu
  useEffect(() => {
    toBottom();
    if (data?.threadId) {
      portalApi(`/messages/${data.threadId}/read`, { method: 'POST' })
        .then(() => window.dispatchEvent(new Event(PORTAL_READ_EVENT)))
        .catch(() => {});
    }
  }, [count, data?.threadId]);

  async function send() {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setSendError(null);
    try {
      await portalApi(`/worksites/${worksiteId}/messages`, { method: 'POST', body: { body } });
      setText('');
      stick.current = true;
      await load();
      onSent();
    } catch (e) {
      setSendError(`Message non envoyé : ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="p-chat-head">
        <button type="button" className="p-chat-back" onClick={onBack} aria-label="Retour aux conversations"><ArrowLeft size={18} /></button>
        <div className="body">
          <h2>{data?.worksite.title ?? 'Conversation'}</h2>
          {data && <p>{[data.worksite.building, data.worksite.ref, data.worksite.statusLabel].filter(Boolean).join(' · ')}</p>}
        </div>
        <Link href={`/portail/chantier/${worksiteId}`} className="p-btn-line p-chat-open" aria-label="Voir l’intervention"><Info size={18} /><span>Voir l’intervention</span></Link>
      </div>
      <div
        className="p-chat-msgs" ref={box} aria-live="polite"
        // les photos prennent leur hauteur après coup : on redescend à chaque chargement
        onLoadCapture={toBottom} onLoadedMetadataCapture={toBottom}
        onScroll={() => { const el = box.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
      >
        {!data && (error ? <ErrorState message={error} onRetry={load} /> : <SkeletonRows rows={3} height={50} />)}
        {data && count === 0 && (
          <div className="p-chat-hint">
            <MessageSquare size={36} />
            <strong>Aucun message pour l’instant</strong>
            <span>Écrivez votre question ci-dessous. {data.manager ? `${data.manager} et l’équipe JJD vous répondent ici.` : 'L’équipe JJD vous répond ici.'}</span>
          </div>
        )}
        {data?.messages.map((m, i) => {
          const newDay = i === 0 || day(data.messages[i - 1]!.createdAt) !== day(m.createdAt);
          const gif = gifUrl(m.body);
          return (
            <div key={m.id} style={{ display: 'contents' }}>
              {newDay && <div className="p-chat-day">{day(m.createdAt)}</div>}
              {m.kind === 'status' ? (
                <div className="p-chat-day">{m.body}</div>
              ) : (
                <div className={`p-chat-msg${m.fromClient ? ' mine' : ''}`}>
                  <div className="who"><b>{m.fromClient ? m.authorName ?? 'Vous' : `${m.authorName ?? 'Équipe'} · JJD`}</b> · {hour(m.createdAt)}</div>
                  {m.kind === 'photo' && m.fileUrl && (
                    <a href={m.fileUrl} target="_blank" rel="noreferrer">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={m.thumbUrl ?? m.fileUrl} alt={m.body ?? 'Photo envoyée par JJD'} />
                    </a>
                  )}
                  {m.kind === 'video' && m.fileUrl && <video src={m.fileUrl} controls preload="metadata" />}
                  {m.kind === 'audio' && m.fileUrl && <audio src={m.fileUrl} controls preload="metadata" />}
                  {m.kind === 'file' && m.fileUrl
                    ? <div className="bubble"><a href={m.fileUrl} target="_blank" rel="noreferrer">{m.body || 'Ouvrir le fichier'}</a></div>
                    : gif ? <GifImage url={gif} /> : m.body && <div className="bubble">{m.body}</div>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="p-chat-compose">
        <label htmlFor="portal-message">Votre message à JJD</label>
        <div className="line">
          <textarea
            id="portal-message" className="p-input" rows={1} value={text} placeholder="Écrivez ici…"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) { e.preventDefault(); send(); }
            }}
          />
          <button type="button" className="p-btn-primary" onClick={send} disabled={busy || !text.trim()}><Send size={16} />Envoyer</button>
        </div>
        {sendError && <p className="p-chat-error" role="alert">{sendError}</p>}
      </div>
    </>
  );
}
