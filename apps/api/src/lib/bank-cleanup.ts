import { prisma } from '../db.js';
import { allocationSnapshot } from './bank-allocation.js';
import { autoMatchAll, recomputeDocumentPayment, suspiciousMatchTxIds } from './bank-match.js';
import { purchaseRemaining } from './payment-tolerance.js';

/**
 * Remise en ordre des rapprochements bancaires, en trois temps :
 *  1. Reprise de l'Excel : chaque facture importée du fichier « Calculs rentabilité » garde dans `bankComm` le libellé exact
 *     de la ligne bancaire qui l'a payée (colonne « Communication bancaire » de la feuille Facture — les lignes vertes de la
 *     feuille Belfius). On retrouve cette ligne dans la banque de l'appli (référence « REF. : … », sinon libellé identique)
 *     et on pose le lien. Les liens posés par la machine qui contredisent l'Excel sont retirés ; les liens faits à la main
 *     ou par communication structurée ne sont jamais touchés (signalés comme conflits).
 *  2. Les rapprochements automatiques douteux restants (montant identique, fournisseur sans rapport) sont défaits.
 *  3. Le rapprochement automatique (qui vérifie maintenant le fournisseur) repasse sur ce qui est libre.
 */

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
const refsOf = (s: string | null | undefined) => [...(s ?? '').matchAll(/REF\.?\s*:\s*([A-Za-z0-9]{8,})/gi)].map((m) => m[1]!.toUpperCase());
const MACHINE = (c: string | null) => c === null || c === 'good';

export interface CleanupReport {
  excel: { invoicesWithBankText: number; found: number; alreadyOk: number; added: number; replacedMachineLinks: number; conflicts: number; conflictSamples: string[] };
  suspicious: { transactions: number; linksRemoved: number };
  autoMatch: { strong: number; good: number } | null;
  applied: boolean;
}

function sideOk(amount: number, direction: string) {
  if (direction === 'purchase') return amount < 0;
  if (direction === 'sale') return amount > 0;
  return true; // note de crédit : remboursement dans un sens ou dans l'autre
}

export async function cleanupBankMatches(apply: boolean): Promise<CleanupReport> {
  const [ledger, txs] = await Promise.all([
    prisma.ledgerEntry.findMany({
      where: { bankComm: { not: null }, direction: { in: ['purchase', 'sale', 'credit_note'] } },
      select: { id: true, bankComm: true, direction: true, docNumber: true, supplierName: true },
    }),
    prisma.bankTransaction.findMany({
      select: { id: true, description: true, amount: true, matchConfidence: true, pairedTxId: true, matches: { select: { id: true, ledgerEntryId: true, documentId: true } } },
    }),
  ]);

  const byRef = new Map<string, string>();
  const byText = new Map<string, string | null>();
  for (const t of txs) {
    for (const r of refsOf(t.description)) byRef.set(r, byRef.has(r) ? '' : t.id); // '' = référence ambiguë
    const k = norm(t.description);
    if (k.length >= 12) byText.set(k, byText.has(k) ? null : t.id);
  }
  const txById = new Map(txs.map((t) => [t.id, t]));

  // ligne bancaire de chaque facture d'après l'Excel
  const excelTx = new Map<string, Set<string>>(); // txId -> écritures
  const excelOf = new Map<string, string>(); // écriture -> txId
  const withText = ledger.filter((l) => l.bankComm && l.bankComm.trim() !== '/' && l.bankComm.trim().length > 3);
  for (const l of withText) {
    let txId: string | undefined;
    for (const r of refsOf(l.bankComm)) { const id = byRef.get(r); if (id) { txId = id; break; } }
    txId ??= byText.get(norm(l.bankComm)) ?? undefined;
    if (!txId) continue;
    const t = txById.get(txId)!;
    if (!sideOk(t.amount ?? 0, l.direction)) continue;
    excelOf.set(l.id, txId);
    (excelTx.get(txId) ?? excelTx.set(txId, new Set()).get(txId)!).add(l.id);
  }

  const toDelete = new Set<string>(); // ids de BankTransactionMatch
  const toCreate: { bankTransactionId: string; ledgerEntryId: string }[] = [];
  const touchedTx = new Set<string>();
  const touchedLedger = new Set<string>();
  const touchedDocs = new Set<string>();
  let alreadyOk = 0, conflicts = 0;
  const conflictSamples: string[] = [];

  for (const [txId, ids] of excelTx) {
    const t = txById.get(txId)!;
    const linked = new Set(t.matches.map((m) => m.ledgerEntryId).filter(Boolean) as string[]);
    const missing = [...ids].filter((id) => !linked.has(id));
    if (!missing.length) { alreadyOk += ids.size; continue; }
    if (t.pairedTxId || (!MACHINE(t.matchConfidence) && t.matches.length)) {
      conflicts++;
      if (conflictSamples.length < 15) conflictSamples.push(`${t.description?.replace(/\s+/g, ' ').slice(0, 70)} (${t.amount} €)`);
      continue;
    }
    alreadyOk += ids.size - missing.length;
    // liens machine de cette ligne qui ne sont pas dans l'Excel : retirés
    for (const m of t.matches) {
      if (m.ledgerEntryId && ids.has(m.ledgerEntryId)) continue;
      toDelete.add(m.id);
      if (m.ledgerEntryId) touchedLedger.add(m.ledgerEntryId);
      if (m.documentId) touchedDocs.add(m.documentId);
    }
    for (const id of missing) { toCreate.push({ bankTransactionId: txId, ledgerEntryId: id }); touchedLedger.add(id); }
    touchedTx.add(txId);
  }
  // une facture que l'Excel dit payée par la ligne X, mais que la machine a aussi liée à une autre ligne Y : lien Y retiré
  for (const t of txs) {
    if (!MACHINE(t.matchConfidence) || t.pairedTxId) continue;
    for (const m of t.matches) {
      if (!m.ledgerEntryId || toDelete.has(m.id)) continue;
      const x = excelOf.get(m.ledgerEntryId);
      if (x && x !== t.id && touchedTx.has(x)) { toDelete.add(m.id); touchedLedger.add(m.ledgerEntryId); touchedTx.add(t.id); }
    }
  }

  // 2. liens douteux restants
  const suspicious = (await suspiciousMatchTxIds()).filter((id) => !touchedTx.has(id));
  let suspiciousLinks = 0;
  for (const id of suspicious) {
    const t = txById.get(id);
    if (!t) continue;
    for (const m of t.matches) { if (!toDelete.has(m.id)) { toDelete.add(m.id); suspiciousLinks++; } if (m.ledgerEntryId) touchedLedger.add(m.ledgerEntryId); if (m.documentId) touchedDocs.add(m.documentId); }
    touchedTx.add(id);
  }

  const report: CleanupReport = {
    excel: { invoicesWithBankText: withText.length, found: excelOf.size, alreadyOk, added: toCreate.length, replacedMachineLinks: toDelete.size - suspiciousLinks, conflicts, conflictSamples },
    suspicious: { transactions: suspicious.length, linksRemoved: suspiciousLinks },
    autoMatch: null,
    applied: apply,
  };
  if (!apply) return report;

  const del = [...toDelete];
  for (let i = 0; i < del.length; i += 500) await prisma.bankTransactionMatch.deleteMany({ where: { id: { in: del.slice(i, i + 500) } } });
  for (let i = 0; i < toCreate.length; i += 500) await prisma.bankTransactionMatch.createMany({ data: toCreate.slice(i, i + 500) });
  const now = new Date();
  const excelIds = [...touchedTx].filter((id) => excelTx.has(id));
  for (let i = 0; i < excelIds.length; i += 500) await prisma.bankTransaction.updateMany({ where: { id: { in: excelIds.slice(i, i + 500) } }, data: { matchConfidence: 'excel', matchedAt: now } });
  const emptied = await prisma.bankTransaction.findMany({ where: { id: { in: [...touchedTx] }, matches: { none: {} }, pairedTxId: null }, select: { id: true } });
  if (emptied.length) await prisma.bankTransaction.updateMany({ where: { id: { in: emptied.map((t) => t.id) } }, data: { matchConfidence: null, matchedAt: null } });

  // 3. rapprochement automatique sur ce qui est libre
  const auto = await autoMatchAll();
  report.autoMatch = { strong: auto.strong, good: auto.good };

  // statuts de paiement des écritures touchées (une écriture importée de l'Excel sans plus aucun lien garde son statut d'origine)
  const snap = await allocationSnapshot();
  const rows = await prisma.ledgerEntry.findMany({ where: { id: { in: [...touchedLedger] } }, select: { id: true, documentId: true, direction: true, ttc: true, ht: true, source: true, paidOn: true } });
  for (const l of rows) {
    if (l.documentId) { touchedDocs.add(l.documentId); continue; }
    const paid = snap.ledgerPaid.get(l.id) ?? 0;
    const total = Math.abs(l.ttc ?? l.ht);
    if (paid === 0) { if (l.source !== 'xlsx') await prisma.ledgerEntry.update({ where: { id: l.id }, data: { paymentStatus: 'Non payé', paidOn: null } }); continue; }
    const full = l.direction === 'purchase' ? purchaseRemaining(total, paid) === 0 : paid + 0.01 >= total;
    await prisma.ledgerEntry.update({ where: { id: l.id }, data: { paymentStatus: full ? 'Payé' : 'Partiel' } });
  }
  for (const id of touchedDocs) await recomputeDocumentPayment(id);
  return report;
}
