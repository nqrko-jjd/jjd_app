import type { Prisma } from '@prisma/client';
import { prisma } from '../db.js';

const cents = (n: number) => Math.round(Math.abs(n) * 100);
const slipInvoiceId = (l: { direction?: string | null; linkedInvoice?: { id: string } | null } | null | undefined) => (l?.direction === 'delivery_slip' && l.linkedInvoice ? l.linkedInvoice.id : null);
export interface AllocationLine {
  id: string; transactionId: string; invoiceId: string;
  transactionTotal: number; invoiceTotal: number; amount: number | null;
}

/** Explicit shares are authoritative. Legacy links consume only the remaining invoice/payment. */
export function allocateLines(lines: AllocationLine[]) {
  const amounts = new Map<string, number>();
  const invoices = new Map<string, number>();
  const transactions = new Map<string, number>();
  for (const line of [...lines.filter(l => l.amount != null), ...lines.filter(l => l.amount == null)]) {
    const paid = invoices.get(line.invoiceId) ?? 0;
    const used = transactions.get(line.transactionId) ?? 0;
    const amount = line.amount != null ? cents(line.amount) : Math.max(0, Math.min(cents(line.invoiceTotal) - paid, cents(line.transactionTotal) - used));
    amounts.set(line.id, amount / 100);
    invoices.set(line.invoiceId, paid + amount);
    transactions.set(line.transactionId, used + amount);
  }
  return { amounts, invoices: new Map([...invoices].map(([id,n]) => [id,n/100])), transactions: new Map([...transactions].map(([id,n]) => [id,n/100])) };
}

export async function allocationSnapshot(db: Prisma.TransactionClient = prisma) {
  const matches = await db.bankTransactionMatch.findMany({
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { bankTransaction: true, ledgerEntry: { include: { linkedInvoice: { select: { id: true, ttc: true, ht: true } } } }, document: true },
  });
  const numbers = matches.flatMap(m => m.ledgerEntry?.direction === 'sale' && m.ledgerEntry.docNumber ? [m.ledgerEntry.docNumber] : []);
  const docs = numbers.length ? await db.document.findMany({ where: { number: { in: numbers }, kind: { in: ['invoice', 'deposit_invoice'] } }, select: { id: true, number: true, contactId: true, totalTtc: true } }) : [];
  const keyFor = (m: typeof matches[number]) => {
    const l = m.ledgerEntry;
    const twins = l?.direction === 'sale' ? docs.filter(d => d.number === l.docNumber && (!l.contactId || d.contactId === l.contactId)) : [];
    const id = m.documentId ?? l?.documentId ?? (twins.length === 1 ? twins[0]!.id : null);
    // un paiement rapproché d'un bordereau relié à une facture est un paiement de cette facture (une seule dépense)
    return id ? `document:${id}` : `ledger:${slipInvoiceId(l) ?? m.ledgerEntryId}`;
  };
  const result = allocateLines(matches.map(m => ({ id: m.id, transactionId: m.bankTransactionId, invoiceId: keyFor(m), transactionTotal: m.bankTransaction.amount ?? 0, invoiceTotal: m.document?.totalTtc ?? (slipInvoiceId(m.ledgerEntry) ? (m.ledgerEntry!.linkedInvoice!.ttc ?? m.ledgerEntry!.linkedInvoice!.ht) : (m.ledgerEntry?.ttc ?? m.ledgerEntry?.ht ?? 0)), amount: m.amount })));
  const ledgerPaid = new Map<string, number>();
  const docPaid = new Map<string, number>();
  for (const m of matches) {
    const key = keyFor(m);
    if (m.ledgerEntryId) ledgerPaid.set(m.ledgerEntryId, result.invoices.get(key) ?? 0);
    const viaSlip = slipInvoiceId(m.ledgerEntry);
    if (viaSlip) ledgerPaid.set(viaSlip, result.invoices.get(key) ?? 0);
    if (key.startsWith('document:')) docPaid.set(key.slice(9), result.invoices.get(key) ?? 0);
  }
  // Avoirs imputés sur des factures d'achat : un règlement de la facture sans virement ; le crédit de l'avoir diminue d'autant.
  const creditApplied = new Map<string, number>();
  for (const a of await db.creditApplication.findMany({ select: { creditId: true, invoiceId: true, amount: true } })) {
    ledgerPaid.set(a.invoiceId, Math.round(((ledgerPaid.get(a.invoiceId) ?? 0) + a.amount) * 100) / 100);
    creditApplied.set(a.creditId, Math.round(((creditApplied.get(a.creditId) ?? 0) + a.amount) * 100) / 100);
  }
  // Historical advances absorbed by a confirmed supplier statement are already consumed.
  const reconciliations = await db.auditLog.findMany({ where: { action: 'supplier_statement_reconciled', entity: 'Contact' }, orderBy: [{ at: 'desc' }, { id: 'desc' }], select: { entityId: true, meta: true } });
  const seen = new Set<string>();
  const absorbed = new Map<string, number>();
  for (const r of reconciliations) {
    const meta = r.meta as { accountSettlement?: { absorbedAdvances: { id: string; amount: number }[] } } | null;
    if (!r.entityId || seen.has(r.entityId) || !meta?.accountSettlement) continue;
    seen.add(r.entityId);
    for (const a of meta.accountSettlement.absorbedAdvances) if (Number.isFinite(a.amount) && a.amount > 0) absorbed.set(a.id, a.amount);
  }
  if (absorbed.size) {
    const banks = await db.bankTransaction.findMany({ where: { id: { in: [...absorbed.keys()] } }, select: { id: true, amount: true } });
    for (const bank of banks) result.transactions.set(bank.id, Math.min(cents(bank.amount ?? 0), cents(result.transactions.get(bank.id) ?? 0) + cents(absorbed.get(bank.id) ?? 0)) / 100);
  }
  return { ...result, matches, ledgerPaid, docPaid, creditApplied, invoiceKeys: new Map(matches.map(m => [m.id, keyFor(m)])) };
}

/** Freeze inferred historical shares before any edit, so deleting a link cannot move money. */
export async function freezeLegacyAllocations(db: Prisma.TransactionClient, target: { transactionId: string; ledgerId?: string | null; documentId?: string | null } | { transactionId: string; ledgerId?: string | null; documentId?: string | null }[]) {
  const snapshot = await allocationSnapshot(db);
  const targets = Array.isArray(target) ? target : [target];
  const transactions = new Set(targets.map(t => t.transactionId));
  const invoices = new Set(snapshot.matches.filter(m => targets.some(t => t.ledgerId && m.ledgerEntryId === t.ledgerId || t.documentId && snapshot.invoiceKeys.get(m.id) === `document:${t.documentId}`)).map(m => snapshot.invoiceKeys.get(m.id)!));
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const m of snapshot.matches) {
      const key = snapshot.invoiceKeys.get(m.id)!;
      if (transactions.has(m.bankTransactionId) || invoices.has(key)) {
        if (!transactions.has(m.bankTransactionId)) { transactions.add(m.bankTransactionId); expanded = true; }
        if (!invoices.has(key)) { invoices.add(key); expanded = true; }
      }
    }
  }
  for (const m of snapshot.matches) if (m.amount == null && transactions.has(m.bankTransactionId)) await db.bankTransactionMatch.update({ where: { id: m.id }, data: { amount: snapshot.amounts.get(m.id) ?? 0 } });
  return snapshot;
}
