'use client';
import { tr } from '@/lib/ui-language';
import { SkeletonRows, ErrorState } from '@/components/States';
import { Fragment, Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useApi } from '@/lib/use-api';
import { api, apiUpload, apiBlobUrl } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { PageHead, Money, formatDateBE } from '@/lib/ui';
import { PaginationBar } from '@/components/PaginationBar';
import { FormModal } from '@/components/FormModal';
import { BankClientAssign } from '@/components/BankClientAssign';
import { BankExpenseCreate } from '@/components/BankExpenseCreate';

interface Match {
  id: string;
  amount?: number | null;
  ledgerEntry: { id: string; docNumber: string | null; supplierName: string | null; direction: string; documentId: string | null; ttc: number | null; ht: number; worksite: { ref: string } | null } | null;
  document: { id: string; number: string | null; kind: string; totalTtc: number | null; contact: { name: string } | null; worksite: { ref: string } | null } | null;
}
interface Tx {
  id: string; bookingDate: string | null; bank: string | null; counterpartyName: string | null;
  description: string | null; amount: number | null; communication: string | null;
  matchConfidence: string | null;
  contact?: { id: string; name: string } | null;
  // plusieurs factures possibles pour une même transaction — un acompte réglé en une fois,
  // décompté ensuite par le fournisseur sur plusieurs factures reçues
  matches: Match[];
  // remboursement lié : entrée + sortie du même montant qui s'annulent (aucune facture concernée)
  pairedTxId?: string | null;
  pairNote?: string | null;
  pairedTx?: PairTx | null;
}
interface PairTx {
  id: string; bookingDate: string | null; bank: string | null; amount: number | null;
  counterpartyName: string | null; communication: string | null;
}
interface Suggestion {
  kind: 'ledger' | 'document';
  id: string; label: string; amount: number | null; date: string | null;
  direction: string; worksiteRef: string | null; status?: string;
}
interface PontoStatus {
  configured: boolean; connected: boolean; redirectUri: string;
  accounts: { id: string; iban: string | null; label: string | null; rawLabel?: string | null; balance: number | null; balanceAt: string | null; lastSyncAt: string | null }[];
}

const CONF_LABEL: Record<string, string> = { excel: 'Excel', strong: 'auto ✓✓', good: 'auto ✓', manual: 'manuel', rule: 'règle', fleet: 'flotte' };

function matchAmount(m: Match): number {
  if (m.amount != null) return m.amount; // part du virement affectée à cette facture (paiement groupé)
  if (m.ledgerEntry) return m.ledgerEntry.ttc ?? m.ledgerEntry.ht;
  if (m.document) return m.document.totalTtc ?? 0;
  return 0;
}
function matchLabel(m: Match): string {
  if (m.ledgerEntry) {
    const l = m.ledgerEntry;
    return [l.worksite?.ref, l.docNumber ?? l.supplierName].filter(Boolean).join(' · ');
  }
  if (m.document) {
    const d = m.document;
    return [d.worksite?.ref, `facture ${d.number ?? ''}`, d.contact?.name].filter(Boolean).join(' · ');
  }
  return '';
}
// La ligne de grand livre peut représenter un achat OU une vente/NDC (ex : factures historiques
// importées puis rattachées à leur Document) — ne pas renvoyer vers « Achats » dans ce cas.
function matchDocumentId(m: Match): string | null {
  return m.document?.id ?? m.ledgerEntry?.documentId ?? null;
}
function isPurchaseLedger(m: Match): boolean {
  return !m.document && !!m.ledgerEntry && !m.ledgerEntry.documentId && m.ledgerEntry.direction === 'purchase';
}
function isSaleLedgerOnly(m: Match): boolean {
  return !m.document && !!m.ledgerEntry && !m.ledgerEntry.documentId && m.ledgerEntry.direction !== 'purchase';
}

export default function BanquePage() {
  return (
    <Suspense fallback={<SkeletonRows />}>
      <BanqueInner />
    </Suspense>
  );
}

function BanqueInner() {
  const { user } = useAuth();
  const sp = useSearchParams();
  const [matched, setMatched] = useState('0');
  const [q, setQ] = useState('');
  const [bank, setBank] = useState('');
  // filtre de date : « all » (toutes), « day » (une date précise) ou « range » (du … au …)
  const [dateMode, setDateMode] = useState<'all' | 'day' | 'range'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [sort, setSort] = useState('bookingDate');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [busy, setBusy] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [editTx, setEditTx] = useState<Tx | null>(null);
  const [allocation, setAllocation] = useState<{ txId: string; matchId?: string; ledgerId?: string; documentId?: string; label: string; amount: number } | null>(null);
  // Arrivée depuis la fiche d'une facture ("payée le …", cliquable) : ne montre que les
  // transactions qui l'ont réglée, prioritaire sur le filtre "matched" habituel.
  const [documentFilter, setDocumentFilter] = useState<string | null>(null);
  useEffect(() => { setDocumentFilter(sp.get('documentId')); }, [sp]);
  useEffect(() => { const q0 = sp.get('q'); if (q0) setQ(q0); }, [sp]);

  useEffect(() => { setPage(1); }, [q, bank, matched, documentFilter, dateMode, dateFrom, dateTo]);

  const qs = new URLSearchParams({ matched, page: String(page), pageSize: String(pageSize), sort, dir });
  if (q) qs.set('q', q);
  if (bank) qs.set('bank', bank);
  if (dateMode === 'day' && dateFrom) { qs.set('from', dateFrom); qs.set('to', dateFrom); }
  if (dateMode === 'range') { if (dateFrom) qs.set('from', dateFrom); if (dateTo) qs.set('to', dateTo); }
  if (documentFilter) qs.set('documentId', documentFilter);
  if (sp.get('transactionId')) qs.set('transactionId', sp.get('transactionId')!);
  const { data, loading, error, reload } = useApi<{
    items: Tx[]; matched: number; total: number; byBank: { bank: string | null; _count: number }[];
    page: number; totalPages: number; totalCount: number;
  }>(`/api/finance/bank?${qs}`);
  const { data: ponto, reload: reloadPonto } = useApi<PontoStatus>('/api/ponto/status');
  const { data: aiStatus } = useApi<{ enabled: boolean }>('/api/assistant/status');
  const [openTx, setOpenTx] = useState<string | null>(null);
  useEffect(() => { if (sp.get('transactionId')) setOpenTx(sp.get('transactionId')); }, [sp]);
  // Échap ferme la fenêtre de rapprochement (sauf si la fenêtre « montant affecté » est ouverte par-dessus)
  useEffect(() => {
    if (!openTx) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelectorAll('.modal-scrim')[1]) { setOpenTx(null); setManualQ(''); setPairQ(''); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openTx]);
  const [manualQ, setManualQ] = useState('');
  const suggQs = manualQ.trim() ? `?q=${encodeURIComponent(manualQ.trim())}` : '';
  const { data: sugg, loading: suggLoading, reload: reloadSugg } = useApi<{ items: Suggestion[]; remaining: number }>(openTx ? `/api/finance/bank/${openTx}/suggestions${suggQs}` : null);
  const openTxRow = data?.items.find((t) => t.id === openTx) ?? null;
  const canPair = !!openTxRow && openTxRow.matches.length === 0 && !openTxRow.pairedTxId;
  const [pairQ, setPairQ] = useState('');
  const pairQs = pairQ.trim() ? `?q=${encodeURIComponent(pairQ.trim())}` : '';
  const { data: pairSugg, loading: pairLoading } = useApi<{ items: PairTx[] }>(canPair ? `/api/finance/bank/${openTx}/pair-suggestions${pairQs}` : null);
  const fileRef = useRef<HTMLInputElement>(null);
  const screenshotRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const p = sp.get('ponto');
    if (p === 'connected') { setFlash('Banque connectée. Lance une synchronisation.'); reloadPonto(); }
    else if (p === 'error') setFlash(`Échec de la connexion Ponto : ${sp.get('msg') ?? ''}`);
  }, [sp, reloadPonto]);

  // laisse le tiroir ouvert après l'ajout : un paiement peut couvrir plusieurs factures
  // (acompte décompté ensuite) — on peut donc en ajouter une autre tout de suite
  async function addMatch(txId: string, body: { ledgerId?: string | null; documentId?: string | null }) {
    await api(`/api/finance/bank/${txId}/matches`, { method: 'POST', body });
    setManualQ('');
    reload();
    reloadSugg();
  }
  async function removeMatch(txId: string, matchId: string) {
    await api(`/api/finance/bank/${txId}/matches/${matchId}`, { method: 'DELETE' });
    reload();
    reloadSugg();
  }
  // « Lier un remboursement » : le paiement et son remboursement s'annulent, les deux sortent
  // de « À rapprocher » sans toucher aucune facture
  async function pairTx(txId: string, other: PairTx) {
    const note = window.prompt('Note (facultative) — ex. « Double paiement F2026-105 remboursé » :', 'Remboursement');
    if (note === null) return;
    try {
      await api(`/api/finance/bank/${txId}/pair`, { method: 'POST', body: { otherId: other.id, note } });
      setFlash(`Remboursement lié : ${formatDateBE(other.bookingDate)} · ${(other.amount ?? 0).toLocaleString('fr-BE', { minimumFractionDigits: 2 })} €.`);
      setOpenTx(null); setPairQ('');
      reload();
    } catch (e) { setFlash((e as Error).message); }
  }
  async function unpairTx(txId: string) {
    if (!window.confirm('Délier ce remboursement ? Les deux transactions repasseront « à rapprocher ».')) return;
    try {
      await api(`/api/finance/bank/${txId}/pair`, { method: 'DELETE' });
      reload();
    } catch (e) { setFlash((e as Error).message); }
  }
  function toggleSort(key: string) {
    if (sort === key) setDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSort(key); setDir(key === 'amount' ? 'desc' : 'asc'); }
  }
  function sortIndicator(key: string) {
    if (sort !== key) return '';
    return dir === 'asc' ? ' ▲' : ' ▼';
  }
  async function saveTx(id: string, values: Record<string, unknown>) {
    await api(`/api/finance/bank/${id}`, { method: 'PATCH', body: values });
    setEditTx(null);
    reload();
  }
  async function connect() {
    const r = await api<{ url: string }>('/api/ponto/connect');
    window.location.href = r.url;
  }
  async function sync() {
    setBusy('sync'); setFlash(null);
    try {
      const r = await api<{ imported: number; match: { strong: number; good: number } }>('/api/ponto/sync', { method: 'POST' });
      setFlash(`${r.imported} nouvelle(s) transaction(s) · ${r.match.strong + r.match.good} rapprochée(s) automatiquement.`);
      reload(); reloadPonto();
    } catch (e) { setFlash((e as Error).message); }
    finally { setBusy(null); }
  }
  async function renameBank(from: string) {
    const to = window.prompt(`Renommer « ${from} » en :`, from);
    if (!to || !to.trim() || to.trim() === from) return;
    try {
      const r = await api<{ renamed: number }>('/api/finance/bank/rename', { method: 'POST', body: { from, to: to.trim() } });
      setFlash(`${r.renamed} transaction(s) renommée(s) « ${from} » → « ${to.trim()} ».`);
      setBank(to.trim());
      reload();
    } catch (e) { setFlash((e as Error).message); }
  }
  async function autoMatch() {
    setBusy('match'); setFlash(null);
    try {
      const r = await api<{ strong: number; good: number; scanned: number; byRule?: number }>('/api/finance/bank/auto-match', { method: 'POST' });
      setFlash(`${r.strong + r.good} transaction(s) rapprochée(s) (${r.strong} sûres, ${r.good} probables) sur ${r.scanned} examinées.${r.byRule ? ` ${r.byRule} paiement(s) sans facture classé(s) (flotte ou règle).` : ''}`);
      reload();
    } catch (e) { setFlash((e as Error).message); }
    finally { setBusy(null); }
  }
  /** Remise en ordre : reprise des rapprochements de l'Excel, liens douteux défaits, puis rapprochement auto — aperçu d'abord. */
  async function cleanup() {
    type R = { excel: { invoicesWithBankText: number; found: number; alreadyOk: number; added: number; replacedMachineLinks: number; conflicts: number }; suspicious: { transactions: number; linksRemoved: number }; autoMatch: { strong: number; good: number } | null };
    setBusy('cleanup'); setFlash(null);
    try {
      const p = await api<R>('/api/finance/bank/cleanup', { method: 'POST', body: { apply: false } });
      const ok = window.confirm(
        `Remise en ordre des rapprochements :\n\n` +
        `• Excel : ${p.excel.found} factures retrouvées sur ${p.excel.invoicesWithBankText} (dont ${p.excel.alreadyOk} déjà bien liées)\n` +
        `• ${p.excel.added} liens de l'Excel à remettre, ${p.excel.replacedMachineLinks} liens automatiques contraires retirés\n` +
        `• ${p.excel.conflicts} conflit(s) avec un lien fait à la main : non touchés\n` +
        `• ${p.suspicious.linksRemoved} liens douteux défaits (${p.suspicious.transactions} transactions)\n\n` +
        `Puis le rapprochement automatique repasse sur ce qui est libre. Continuer ?`);
      if (!ok) return;
      const r = await api<R>('/api/finance/bank/cleanup', { method: 'POST', body: { apply: true } });
      setFlash(`Fait : ${r.excel.added} liens repris de l'Excel, ${r.excel.replacedMachineLinks + r.suspicious.linksRemoved} liens faux retirés, ${(r.autoMatch?.strong ?? 0) + (r.autoMatch?.good ?? 0)} nouveaux rapprochements automatiques.`);
      reload();
    } catch (e) { setFlash((e as Error).message); }
    finally { setBusy(null); }
  }
  async function importFile(file: File) {
    setBusy('csv'); setFlash(null);
    const label = window.prompt('Libellé de ce relevé (ex. « Visa Belfius ») :', file.name.replace(/\.(csv|pdf)$/i, ''));
    if (label === null) { setBusy(null); return; }
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('bank', label);
      const r = await apiUpload<{ imported: number; duplicates: number; skipped?: number; period?: string; match: { strong: number; good: number } }>('/api/finance/bank/import', fd);
      const parts = [
        `${r.imported} ligne(s) importée(s)`,
        `${r.duplicates} déjà présente(s)`,
        r.skipped ? `${r.skipped} ignorée(s)` : null,
        `${r.match.strong + r.match.good} rapprochée(s)`,
      ].filter(Boolean);
      setFlash((r.period ? `Relevé ${r.period} — ` : '') + parts.join(' · ') + '.');
      reload();
    } catch (e) { setFlash((e as Error).message); }
    finally { setBusy(null); if (fileRef.current) fileRef.current.value = ''; }
  }
  async function importScreenshots(files: FileList) {
    setBusy('screenshot'); setFlash(null);
    const label = window.prompt('Libellé de cette carte (ex. « Visa Belfius ») :', 'Carte (capture)');
    if (label === null) { setBusy(null); return; }
    try {
      const fd = new FormData();
      for (const f of files) fd.append('files', f);
      fd.append('bank', label);
      const r = await apiUpload<{ imported: number; duplicates: number; match: { strong: number; good: number } }>('/api/finance/bank/import-screenshot', fd);
      setFlash(`${r.imported} dépense(s) lue(s) sur ${files.length} capture(s) · ${r.duplicates} déjà présente(s) · ${r.match.strong + r.match.good} rapprochée(s).`);
      reload();
    } catch (e) { setFlash((e as Error).message); }
    finally { setBusy(null); if (screenshotRef.current) screenshotRef.current.value = ''; }
  }

  const admin = user?.role === 'admin';

  return (
    <>
      <PageHead
        title="Rapprochement bancaire"
        sub={data ? `${data.matched} / ${data.total} transactions rapprochées · page ${data.page}/${data.totalPages}` : undefined}
        action={<><Link href="/app/finances/banque/domiciliations" className="btn">Domiciliations</Link><Link href="/app/finances/cartes" className="btn">Cartes</Link><Link href="/app/finances" className="btn">← Finances</Link></>}
      />

      {documentFilter && (
        <div
          className="card card-pad"
          style={{
            marginBottom: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.7rem',
            ...(data && data.totalCount === 0 ? { background: 'var(--warn-soft)', color: 'var(--warn)' } : {}),
          }}
        >
          {!data ? (
            <span>Recherche de la transaction ayant réglé cette facture…</span>
          ) : data.totalCount === 0 ? (
            <span>⚠ Aucune transaction bancaire trouvée pour cette facture — la date affichée sur la facture n'est donc pas confirmée par un rapprochement réel (souvent un import historique dont on n'a pas retrouvé le paiement exact).</span>
          ) : (
            <span>Filtré : {data.totalCount} transaction(s) ayant réglé cette facture.</span>
          )}
          <button type="button" className="btn" onClick={() => setDocumentFilter(null)}>Retirer le filtre</button>
        </div>
      )}

      <div className="card card-pad" style={{ marginBottom: '1rem' }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.7rem' }}>
          <div>
            <strong>Connexion bancaire (Ponto)</strong>
            <div className="muted" style={{ fontSize: '0.85rem' }}>
              {!ponto ? 'Chargement…'
                : !ponto.configured ? 'Non configurée — il manque PONTO_CLIENT_ID et PONTO_CLIENT_SECRET (intégration Ponto) sur le serveur.'
                : !ponto.connected ? 'Configurée, pas encore connectée à une banque.'
                : `${ponto.accounts.length} compte(s) · ${ponto.accounts.map((a) => a.label ?? a.iban).filter(Boolean).join(', ') || '—'}`}
            </div>
            {ponto?.connected && ponto.accounts.some((a) => a.lastSyncAt) && (
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                Dernière synchro : {formatDateBE(ponto.accounts.map((a) => a.lastSyncAt).filter(Boolean).sort().slice(-1)[0] ?? null)}
              </div>
            )}
          </div>
          <div className="row" style={{ gap: '0.4rem' }}>
            {ponto?.configured && !ponto.connected && admin && (
              <button className="btn primary" onClick={connect}>Connecter une banque</button>
            )}
            {ponto?.connected && (
              <button className="btn primary" disabled={busy === 'sync'} onClick={sync}>
                {busy === 'sync' ? 'Synchro…' : 'Synchroniser'}
              </button>
            )}
            <button className="btn" disabled={busy === 'match'} onClick={autoMatch}>
              {busy === 'match' ? 'Rapprochement…' : 'Rapprocher automatiquement'}
            </button>
            {admin && <button className="btn" disabled={busy === 'cleanup'} onClick={cleanup} title="Reprend les rapprochements du fichier Excel et défait les liens douteux">
              {busy === 'cleanup' ? 'Analyse…' : 'Remettre de l’ordre'}
            </button>}
            <button className="btn" disabled={busy === 'csv'} onClick={() => fileRef.current?.click()}>
              {busy === 'csv' ? 'Import…' : 'Importer un relevé'}
            </button>
            <input
              ref={fileRef} type="file" accept=".csv,text/csv,.pdf,application/pdf" hidden
              onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); }}
            />
            <button
              className="btn"
              disabled={busy === 'screenshot' || !aiStatus?.enabled}
              onClick={() => screenshotRef.current?.click()}
              title={aiStatus?.enabled ? 'Photo(s) de l’historique de l’appli carte — pour rapprocher avant l’arrivée du relevé PDF officiel du mois' : 'Lecture IA non configurée côté serveur (clé Anthropic absente)'}
            >
              {busy === 'screenshot' ? 'Lecture…' : '📸 Importer une capture d’écran'}
            </button>
            <input
              ref={screenshotRef} type="file" accept="image/png,image/jpeg" multiple hidden
              onChange={(e) => { const files = e.target.files; if (files?.length) importScreenshots(files); }}
            />
          </div>
        </div>
        {ponto && ponto.accounts.length > 0 && (
          <div style={{ marginTop: '0.8rem', borderTop: '1px solid var(--line, #dfe6e2)', paddingTop: '0.7rem' }}>
            <strong>Solde des comptes</strong>
            <table className="tbl" style={{ marginTop: '0.4rem' }}>
              <thead><tr><th>Compte</th><th>IBAN</th><th style={{ textAlign: 'right' }}>Solde</th><th>Au</th></tr></thead>
              <tbody>
                {ponto.accounts.map((a) => (
                  <tr key={a.id}>
                    <td>{a.label ?? '—'}{a.rawLabel && a.rawLabel !== a.label ? <span className="muted" style={{ fontSize: '0.78rem' }}> · {a.rawLabel}</span> : null}</td>
                    <td className="muted">{a.iban ?? '—'}</td>
                    <td style={{ textAlign: 'right', fontWeight: 600 }}>{a.balance != null ? <Money value={a.balance} /> : <span className="muted">inconnu</span>}</td>
                    <td className="muted">{a.balanceAt ? new Date(a.balanceAt).toLocaleString('fr-BE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                  </tr>
                ))}
              </tbody>
              {ponto.accounts.filter((a) => a.balance != null).length > 1 && (
                <tfoot>
                  <tr>
                    <td colSpan={2}><strong>Total</strong></td>
                    <td style={{ textAlign: 'right', fontWeight: 700 }}><Money value={ponto.accounts.reduce((s, a) => s + (a.balance ?? 0), 0)} /></td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
            <div className="muted" style={{ fontSize: '0.8rem', marginTop: '0.3rem' }}>Soldes donnés par la banque à chaque synchronisation (bouton « Synchroniser »). Les cartes Visa/Mastercard importées par relevé n’ont pas de solde.</div>
          </div>
        )}
        <div className="muted" style={{ marginTop: '0.5rem', fontSize: '0.82rem' }}>
          « Importer un relevé » = pour les paiements absents du flux Ponto (cartes Visa/Mastercard). CSV, ou PDF « État des dépenses » de carte. « Capture d’écran » = photo de l’historique de l’appli carte, lue par IA — utile avant l’arrivée du relevé PDF officiel du mois. Ré-importer les mêmes lignes ne crée pas de doublons.
        </div>
        {flash && <div className="muted" style={{ marginTop: '0.6rem', fontSize: '0.85rem' }}>{flash}</div>}
      </div>

      <div className="row" style={{ marginBottom: '1rem' }}>
        <input className="input" style={{ maxWidth: 280 }} placeholder="Nom, communication…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="select" style={{ maxWidth: 180 }} value={matched} onChange={(e) => setMatched(e.target.value)}>
          <option value="0">À rapprocher</option>
          <option value="1">Rapprochées</option>
          <option value="suspect">À vérifier (rapprochement douteux)</option>
          <option value="">{tr("Toutes")}</option>
        </select>
        <select className="select" style={{ maxWidth: 150 }} value={bank} onChange={(e) => setBank(e.target.value)}>
          <option value="">Tous les comptes</option>
          {(data?.byBank ?? []).filter((b) => b.bank).map((b) => (
            <option key={b.bank} value={b.bank!}>{b.bank} ({b._count})</option>
          ))}
        </select>
        {bank && (
          <button className="btn" title="Renomme ce libellé pour toutes ses transactions" onClick={() => renameBank(bank)}>
            Renommer
          </button>
        )}
        <select className="select" style={{ maxWidth: 170 }} value={dateMode} aria-label="Filtre de date" onChange={(e) => { const m = e.target.value as 'all' | 'day' | 'range'; setDateMode(m); if (m === 'all') { setDateFrom(''); setDateTo(''); } if (m === 'day') setDateTo(''); }}>
          <option value="all">Toutes les dates</option>
          <option value="day">Une date précise</option>
          <option value="range">Une période</option>
        </select>
        {dateMode === 'day' && (
          <input className="input" type="date" style={{ maxWidth: 170 }} aria-label="Date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
        )}
        {dateMode === 'range' && (
          <>
            <label className="row" style={{ gap: 6, alignItems: 'center' }}><span className="muted">du</span><input className="input" type="date" style={{ maxWidth: 170 }} aria-label="Date de début" value={dateFrom} max={dateTo || undefined} onChange={(e) => setDateFrom(e.target.value)} /></label>
            <label className="row" style={{ gap: 6, alignItems: 'center' }}><span className="muted">au</span><input className="input" type="date" style={{ maxWidth: 170 }} aria-label="Date de fin" value={dateTo} min={dateFrom || undefined} onChange={(e) => setDateTo(e.target.value)} /></label>
            <button type="button" className="btn ghost" onClick={() => { const n = new Date(); const f = new Date(n.getFullYear(), n.getMonth(), 1); const l = new Date(n.getFullYear(), n.getMonth() + 1, 0); const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; setDateFrom(iso(f)); setDateTo(iso(l)); }}>Ce mois</button>
            <button type="button" className="btn ghost" onClick={() => { const n = new Date(); const f = new Date(n.getFullYear(), n.getMonth() - 1, 1); const l = new Date(n.getFullYear(), n.getMonth(), 0); const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; setDateFrom(iso(f)); setDateTo(iso(l)); }}>Mois dernier</button>
          </>
        )}
        {dateMode !== 'all' && (dateFrom || dateTo) && (
          <button type="button" className="btn ghost" onClick={() => { setDateMode('all'); setDateFrom(''); setDateTo(''); }} title="Retirer le filtre de date">✕ Effacer la date</button>
        )}
      </div>

      {matched === 'suspect' && (
        <div className="card card-pad" style={{ marginBottom: '1rem', fontSize: '0.86rem', background: 'var(--warn-soft)' }}>
          Rapprochements faits automatiquement « au montant », dont le fournisseur ne correspond pas au libellé bancaire
          (ex. un Supercharger Tesla lié à un ticket Baustoff du même prix). Pour chacun : <strong>✕</strong> à côté de la facture
          s’il est faux, ou <strong>« C’est bien ça »</strong> s’il est juste (il ne sera plus signalé, et le nom sera retenu pour la suite).
        </div>
      )}
      {loading && <SkeletonRows />}

      {error && !loading && <ErrorState message={error} onRetry={reload} />}
      {data && (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('bookingDate')}>{tr("Date")}{sortIndicator('bookingDate')}</th>
                <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('bank')}>Banque{sortIndicator('bank')}</th>
                <th style={{ cursor: 'pointer', width: 140 }} onClick={() => toggleSort('counterparty')}>Contrepartie{sortIndicator('counterparty')}</th>
                <th style={{ minWidth: 340 }}>Libellé bancaire (compte · date · REF)</th>
                <th style={{ textAlign: 'right', cursor: 'pointer' }} onClick={() => toggleSort('amount')}>Montant{sortIndicator('amount')}</th>
                <th>Rapprochement</th>
                <th></th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((t) => (
                <Fragment key={t.id}>
                  <tr>
                    <td className="tnum">{formatDateBE(t.bookingDate)}</td>
                    <td>{t.bank ?? '—'}</td>
                    <td style={{ maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={t.counterpartyName ?? t.description ?? ''}>{t.counterpartyName ?? <span className="muted" style={{ fontSize: '0.8rem' }}>{t.description ?? ''}</span>}</td>
                    <td style={{ fontSize: '0.76rem', lineHeight: 1.45, wordBreak: 'break-word' }}>
                      {t.communication && !(t.description ?? '').toLowerCase().includes(t.communication.toLowerCase()) && <div className="mono" style={{ marginBottom: 2 }}>{t.communication}</div>}
                      <span className="muted">{(t.description ?? '').split(/(REF\.?\s*:\s*[A-Za-z0-9]+|(?<![A-Za-z0-9])[FD]\d{4}-?\d{2,7}(?![A-Za-z0-9]))/gi).map((part, i) => (/^REF/i.test(part) ? <span key={i} style={{ opacity: 0.55 }}>{part}</span> : /^[FD]\d{4}-?\d{2,7}$/i.test(part) ? <strong key={i} style={{ color: 'var(--ink)' }}>{part}</strong> : part))}</span>
                    </td>
                    <td style={{ textAlign: 'right' }}><Money value={t.amount} sign /></td>
                    <td style={{ fontSize: '0.8rem' }}>
                      {t.pairedTx ? (
                        <div className="bank-match-card">
                          <span className="badge plain">↔ remboursement</span>
                          <div className="bank-match-document">
                            <strong>Lié à {(t.pairedTx.amount ?? 0) < 0 ? 'la sortie' : 'l’entrée'} du {formatDateBE(t.pairedTx.bookingDate)} · <Money value={t.pairedTx.amount} sign /></strong>
                            <div className="muted" style={{ fontSize: '0.74rem' }}>
                              {[t.pairedTx.counterpartyName, t.pairNote].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <button
                            className="btn ghost"
                            style={{ padding: '0.1rem 0.35rem', fontSize: '0.72rem' }}
                            onClick={() => unpairTx(t.id)}
                            title="Délier ce remboursement"
                          >
                            ✕
                          </button>
                        </div>
                      ) : t.matches.length === 0 ? (
                        <span className="muted">—</span>
                      ) : (
                        <div className="grid" style={{ gap: '0.25rem' }}>
                          {t.matches.map((m) => (
                            <div key={m.id} className="bank-match-card">
                              <span className={`badge ${t.matchConfidence === 'strong' || t.matchConfidence === 'excel' ? 'ok' : t.matchConfidence === 'good' ? 'warn' : 'plain'}`}>
                                {CONF_LABEL[t.matchConfidence ?? ''] ?? 'lié'}
                              </span>
                              <div className="bank-match-document"><strong>{matchLabel(m)}</strong><div className="row">
                                {matchDocumentId(m) && <Link className="bank-document-link" href={`/app/documents/${matchDocumentId(m)}`}>Ouvrir la facture</Link>}
                                {isPurchaseLedger(m) && <Link className="bank-document-link" href={`/app/achats?q=${encodeURIComponent(m.ledgerEntry!.docNumber || m.ledgerEntry!.supplierName || '')}`}>Voir l’achat</Link>}
                                {isSaleLedgerOnly(m) && <Link className="bank-document-link" href={`/app/documents?q=${encodeURIComponent(m.ledgerEntry!.docNumber || '')}`}>Voir la vente</Link>}
                                <button className="bank-document-link" onClick={async()=>{try {const docId=matchDocumentId(m);const url=await apiBlobUrl(docId?`/api/documents/${docId}/pdf`:`/api/finance/expenses/${m.ledgerEntry!.id}/pdf`);window.open(url,'_blank','noopener');}catch(e){setFlash((e as Error).message);}}}>Voir le justificatif</button>
                              </div></div>
                              <button className="bank-document-link tnum" title="Modifier le montant affecté" onClick={() => setAllocation({ txId: t.id, matchId: m.id, label: matchLabel(m), amount: matchAmount(m) })}><Money value={matchAmount(m)} /> · Modifier le montant</button>
                              <button
                                className="btn ghost"
                                style={{ padding: '0.1rem 0.35rem', fontSize: '0.72rem' }}
                                onClick={() => removeMatch(t.id, m.id)}
                                title="Détacher cette facture"
                              >
                                ✕
                              </button>
                            </div>
                          ))}
                          {t.matches.length > 0 && (
                            <div className="muted" style={{ fontSize: '0.74rem' }}>
                              Total rapproché : <Money value={t.matches.reduce((s, m) => s + matchAmount(m), 0)} /> / <Money value={Math.abs(t.amount ?? 0)} />
                            </div>
                          )}
                        </div>
                      )}
                      {matched === 'suspect' && t.matches.length > 0 && (
                        <button className="btn" style={{ marginTop: 4, padding: '0.15rem 0.5rem', fontSize: '0.74rem' }} onClick={async () => { await api(`/api/finance/bank/${t.id}/confirm-match`, { method: 'POST' }); reload(); }}>✓ C’est bien ça</button>
                      )}
                      {(t.amount ?? 0) !== 0 && !t.pairedTx && (
                        <BankClientAssign
                          supplier={(t.amount ?? 0) < 0}
                          txId={t.id}
                          amount={t.amount ?? 0}
                          shares={t.matches.map((m) => m.amount ?? null)}
                          contact={t.contact ?? null}
                          onDone={reload}
                        />
                      )}
                    </td>
                    <td>
                      {!t.pairedTx && <button className="btn" style={{ padding: '0.2rem 0.5rem', fontSize: '0.76rem' }} onClick={() => { setOpenTx(t.id); setManualQ(''); setPairQ(''); }}>
                        {t.matches.length ? '+ Ajouter' : 'Rapprocher'}
                      </button>}
                    </td>
                    <td>
                      <button className="btn ghost" style={{ padding: '0.2rem 0.5rem', fontSize: '0.76rem' }} onClick={() => setEditTx(t)} title="Corriger cette ligne (date, banque, montant, communication…)"> {tr("Modifier")} </button>
                    </td>
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && (
        <PaginationBar page={data.page} totalPages={data.totalPages} pageSize={pageSize} onPage={setPage} onPageSize={(s) => { setPageSize(s); setPage(1); }} />
      )}

      {openTxRow && !openTxRow.pairedTx && (() => {
        const t = openTxRow;
        const close = () => { setOpenTx(null); setManualQ(''); setPairQ(''); };
        return (
          <div className="modal-scrim">
            <div className="modal" role="dialog" aria-modal="true" aria-labelledby="bank-rec-title" style={{ maxWidth: 860 }}>
              <div className="modal-head">
                <div className="modal-heading"><span className="modal-eyebrow">Rapprochement bancaire</span><h2 id="bank-rec-title">{t.counterpartyName ?? t.bank ?? 'Transaction'} · <Money value={t.amount} sign /></h2></div>
                <button type="button" className="btn ghost" onClick={close} aria-label={tr("Fermer")}>✕</button>
              </div>
              <div style={{ padding: '1rem 1.15rem', display: 'grid', gap: '1.1rem' }}>
                <div className="muted" style={{ fontSize: '0.82rem', lineHeight: 1.45 }}>
                  <strong style={{ color: 'var(--ink)' }}>{formatDateBE(t.bookingDate)}</strong>{t.bank ? ` · ${t.bank}` : ''}
                  {t.communication && <div className="mono">{t.communication}</div>}
                  {t.description && <div style={{ wordBreak: 'break-word' }}>{t.description}</div>}
                </div>

                {t.matches.length > 0 && (
                  <div className="muted" style={{ fontSize: '0.82rem' }}>
                    Déjà rapproché : {t.matches.map(matchLabel).join(', ')} — <Money value={t.matches.reduce((s, m) => s + matchAmount(m), 0)} /> / <Money value={Math.abs(t.amount ?? 0)} />
                  </div>
                )}

                <section>
                  <div className="row" style={{ marginBottom: '0.6rem', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <div className="eyebrow" style={{ margin: 0 }}>{manualQ.trim() ? 'Recherche' : 'Factures proposées (achat & vente)'}</div>
                    {sugg && <span className="muted" style={{ fontSize: '0.8rem' }}>reste à affecter : <Money value={sugg.remaining} /></span>}
                    <input className="input" style={{ maxWidth: 260, marginLeft: 'auto' }} placeholder="Chercher : n°, fournisseur, chantier…" value={manualQ} onChange={(e) => setManualQ(e.target.value)} />
                  </div>
                  {suggLoading || !sugg ? <span className="muted">{tr("Recherche…")}</span> : sugg.items.length === 0 ? (
                    <span className="muted">{manualQ.trim() ? 'Aucune correspondance.' : 'Aucune facture proposée — cherchez ci-dessus, ou créez la dépense ci-dessous s’il n’y a pas de facture.'}</span>
                  ) : (
                    <div className="grid" style={{ gap: '0.4rem', maxHeight: 280, overflowY: 'auto' }}>
                      {sugg.items.map((s) => (
                        <button
                          key={`${s.kind}-${s.id}`}
                          className="btn"
                          style={{ justifyContent: 'space-between', textAlign: 'left' }}
                          onClick={() => setAllocation({ txId: t.id, ...(s.kind === 'ledger' ? { ledgerId: s.id } : { documentId: s.id }), label: s.label, amount: Math.min(s.amount ?? 0, sugg.remaining) })}
                        >
                          <span>
                            <span className={`badge ${s.direction === 'sale' ? 'ok' : 'plain'}`} style={{ marginRight: 6 }}>{s.direction === 'sale' ? 'Vente' : 'Achat'}</span>
                            {s.worksiteRef ? `${s.worksiteRef} · ` : ''}{s.label} · {formatDateBE(s.date)}
                          </span>
                          <span>Reste à régler : <Money value={s.amount} /></span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                {(t.amount ?? 0) < 0 && (
                  <section style={{ paddingTop: '0.9rem', borderTop: '1px solid var(--line)' }}>
                    <div className="eyebrow" style={{ marginBottom: '0.5rem' }}>Pas de facture ? Créer la dépense</div>
                    <BankExpenseCreate key={t.id} txId={t.id} onDone={(msg) => { setFlash(msg); close(); reload(); }} />
                  </section>
                )}

                {t.matches.length === 0 && (
                  <section style={{ paddingTop: '0.9rem', borderTop: '1px solid var(--line)' }}>
                    <div className="row" style={{ marginBottom: '0.5rem', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      <div className="eyebrow" style={{ margin: 0 }}>Ou lier un remboursement</div>
                      <span className="muted" style={{ fontSize: '0.8rem' }}>
                        {(t.amount ?? 0) > 0 ? 'une sortie' : 'une entrée'} du même montant qui annule celle-ci (double paiement remboursé…)
                      </span>
                      <input className="input" style={{ maxWidth: 220, marginLeft: 'auto' }} placeholder="Chercher : nom, communication…" value={pairQ} onChange={(e) => setPairQ(e.target.value)} />
                    </div>
                    {pairLoading || !pairSugg ? <span className="muted">{tr("Recherche…")}</span> : pairSugg.items.length === 0 ? (
                      <span className="muted">Aucune transaction de sens opposé et de même montant.</span>
                    ) : (
                      <div className="grid" style={{ gap: '0.4rem' }}>
                        {pairSugg.items.map((p) => (
                          <button key={p.id} className="btn" style={{ justifyContent: 'space-between' }} onClick={() => pairTx(t.id, p)}>
                            <span>
                              <span className="badge plain" style={{ marginRight: 6 }}>↔</span>
                              {formatDateBE(p.bookingDate)} · {p.counterpartyName ?? p.bank ?? '—'}
                              {p.communication ? <span className="muted"> · {p.communication.replace(/\s+/g, ' ').slice(0, 70)}</span> : null}
                            </span>
                            <Money value={p.amount} sign />
                          </button>
                        ))}
                      </div>
                    )}
                  </section>
                )}
              </div>
              <div className="modal-foot"><button type="button" className="btn" onClick={close}>{tr("Fermer")}</button></div>
            </div>
          </div>
        );
      })()}

      {allocation && <FormModal
        title={'Montant affecté · ' + allocation.label}
        fields={[{ name: 'amount', label: 'Montant à affecter à cette facture (€)', type: 'number', required: true }]}
        initial={{ amount: allocation.amount }}
        onClose={() => setAllocation(null)}
        onSubmit={async values => {
          if (allocation.matchId) await api('/api/finance/bank/' + allocation.txId + '/matches/' + allocation.matchId, { method: 'PATCH', body: { amount: values.amount } });
          else await api('/api/finance/bank/' + allocation.txId + '/matches', { method: 'POST', body: { ledgerId: allocation.ledgerId, documentId: allocation.documentId, amount: values.amount } });
          setAllocation(null); reload(); reloadSugg();
        }}
      />}
      {editTx && (
        <FormModal
          title="Corriger une transaction bancaire"
          initial={{
            bookingDate: editTx.bookingDate ? editTx.bookingDate.slice(0, 10) : '',
            bank: editTx.bank ?? '',
            counterpartyName: editTx.counterpartyName ?? '',
            communication: editTx.communication ?? '',
            description: editTx.description ?? '',
            amount: editTx.amount ?? '',
          }}
          fields={[
            { name: 'bookingDate', label: 'Date', type: 'date', required: true },
            { name: 'bank', label: 'Banque' },
            { name: 'counterpartyName', label: 'Contrepartie' },
            { name: 'amount', label: 'Montant (négatif = sortie)', type: 'number', required: true },
            { name: 'communication', label: 'Communication', full: true },
            { name: 'description', label: 'Description / libellé brut', type: 'textarea', full: true },
          ]}
          onClose={() => setEditTx(null)}
          onSubmit={(values) => saveTx(editTx.id, values)}
        />
      )}
    </>
  );
}
