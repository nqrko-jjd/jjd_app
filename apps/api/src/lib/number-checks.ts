/**
 * « Contrôle des chiffres » — vérifications automatiques que les totaux concordent et que les données qui les alimentent
 * sont propres (étape 2 de l'audit des calculs du 29/12/2026). Lecture seule : chaque point renvoie la liste des lignes à
 * corriger, avec un lien vers la fiche. Les règles viennent de lib/figures.ts (les mêmes que les pages).
 */
import { prisma } from '../db.js';
import { round2 } from '@jjd/shared';
import { consolidatedPnl } from './consolidated.js';
import { revenueHt, expenseHt } from './figures.js';
import { supplierAccounts } from './supplier-account.js';
import { worksiteMarketBatch, worksiteInvoicedHtBatch } from './worksite-margin.js';

export type CheckSeverity = 'error' | 'warning' | 'info';
export interface CheckItem { label: string; detail?: string; amount?: number; href?: string }
export interface NumberCheck { key: string; label: string; why: string; severity: CheckSeverity; count: number; amount?: number; items: CheckItem[] }

const MAX_ITEMS = 50;
const eur = (n: number) => `${round2(n).toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10).split('-').reverse().join('/') : '—');
const achatsHref = (q: string | null | undefined) => `/app/achats?q=${encodeURIComponent(q ?? '')}`;

function check(key: string, label: string, why: string, severity: CheckSeverity, items: CheckItem[], withAmount = true): NumberCheck {
  const amount = withAmount ? round2(items.reduce((s, i) => s + Math.abs(i.amount ?? 0), 0)) : undefined;
  return { key, label, why, severity, count: items.length, amount, items: items.slice(0, MAX_ITEMS) };
}

export async function numberChecks(now = new Date()): Promise<{ generatedAt: string; year: number; checks: NumberCheck[] }> {
  const year = now.getUTCFullYear();
  const from = new Date(Date.UTC(year - 1, 0, 1)); // contrôles de données : année en cours + précédente
  const yearFrom = new Date(Date.UTC(year, 0, 1));
  const yearTo = new Date(Date.UTC(year + 1, 0, 1));
  const checks: NumberCheck[] = [];

  /* 1. Les totaux de Finances = recalcul ligne à ligne avec les règles communes */
  const [pnl, yearLedger] = await Promise.all([
    consolidatedPnl({ year }),
    prisma.ledgerEntry.findMany({ where: { date: { gte: yearFrom, lt: yearTo }, source: { not: 'demo' } }, select: { direction: true, ht: true, categoryRaw: true, linkedInvoiceId: true } }),
  ]);
  let rev = 0, exp = 0;
  for (const e of yearLedger) { rev += revenueHt(e) ?? 0; exp += expenseHt(e) ?? 0; }
  const drift: CheckItem[] = [];
  if (Math.abs(round2(rev) - pnl.revenue.net) > 1) drift.push({ label: `CA ${year}`, detail: `Finances ${eur(pnl.revenue.net)} · recalcul ${eur(rev)}`, amount: rev - pnl.revenue.net, href: '/app/finances' });
  if (Math.abs(round2(exp) - pnl.expenses.total) > 1) drift.push({ label: `Dépenses ${year}`, detail: `Finances ${eur(pnl.expenses.total)} · recalcul ${eur(exp)}`, amount: exp - pnl.expenses.total, href: '/app/finances' });
  checks.push(check('totals', `Totaux ${year} de Finances`, 'Le CA et les dépenses de la page Finances doivent être égaux au recalcul ligne à ligne avec les règles communes (celles d’Analyse et des fiches chantier).', 'error', drift));

  /* 2. Factures de l'app absentes du grand livre */
  const [docs, ledgerDocs] = await Promise.all([
    prisma.document.findMany({
      where: { kind: { in: ['invoice', 'deposit_invoice', 'credit_note'] }, status: { not: 'draft' }, number: { not: null }, source: { not: 'demo' } },
      select: { id: true, number: true, kind: true, totalHt: true, issuedOn: true },
    }),
    prisma.ledgerEntry.findMany({ where: { direction: { in: ['sale', 'credit_note'] } }, select: { documentId: true, docNumber: true } }),
  ]);
  const inLedgerIds = new Set(ledgerDocs.map((l) => l.documentId).filter(Boolean));
  const inLedgerNumbers = new Set(ledgerDocs.map((l) => l.docNumber).filter(Boolean));
  checks.push(check('missing_ledger', 'Factures de l’app absentes du grand livre', 'Une facture ou note de crédit émise qui n’est pas dans le grand livre manque dans le CA de Finances et d’Analyse.', 'error',
    docs.filter((d) => !inLedgerIds.has(d.id) && !inLedgerNumbers.has(d.number)).map((d) => ({ label: d.number!, detail: `${d.kind === 'credit_note' ? 'Note de crédit' : 'Facture'} du ${day(d.issuedOn)}`, amount: d.totalHt, href: `/app/documents/${d.id}` }))));

  /* 3. Achats : doublons, notes de crédit au mauvais signe, sans catégorie, sans fournisseur */
  const buys = await prisma.ledgerEntry.findMany({
    where: { direction: { in: ['purchase', 'credit_note'] }, date: { gte: from }, source: { not: 'demo' } },
    select: { id: true, direction: true, docNumber: true, date: true, ht: true, ttc: true, categoryRaw: true, contactId: true, supplierName: true, contact: { select: { name: true } } },
  });
  const supplierOf = (b: (typeof buys)[number]) => b.contact?.name ?? b.supplierName ?? 'Fournisseur inconnu';
  const groups = new Map<string, typeof buys>();
  for (const b of buys) {
    if (!b.docNumber || b.direction !== 'purchase') continue;
    const k = `${b.contactId ?? (b.supplierName ?? '').trim().toLowerCase()}|${b.docNumber.replace(/\s/g, '')}|${Math.round(Math.abs(b.ttc ?? b.ht) * 100)}`;
    groups.set(k, [...(groups.get(k) ?? []), b]);
  }
  checks.push(check('duplicates', 'Achats en double', 'Même fournisseur, même numéro, même montant : la dépense est comptée deux fois.', 'error',
    [...groups.values()].filter((g) => g.length > 1).map((g) => ({ label: `${supplierOf(g[0]!)} · ${g[0]!.docNumber}`, detail: `${g.length} lignes · ${g.map((x) => day(x.date)).join(', ')}`, amount: Math.abs(g[0]!.ht) * (g.length - 1), href: achatsHref(g[0]!.docNumber) }))));
  checks.push(check('credit_sign', 'Notes de crédit fournisseurs saisies en positif', 'Les calculs les comptent déjà en négatif, mais la ligne est trompeuse dans la liste des achats. À corriger à la source quand c’est possible.', 'info',
    buys.filter((b) => b.direction === 'credit_note' && b.ht > 0.01).map((b) => ({ label: `${supplierOf(b)} · ${b.docNumber ?? 'sans numéro'}`, detail: day(b.date), amount: b.ht, href: achatsHref(b.docNumber) }))));
  checks.push(check('no_category', 'Achats sans catégorie', 'Sans catégorie, la dépense tombe dans « Autres » et fausse la répartition des dépenses.', 'warning',
    buys.filter((b) => b.direction === 'purchase' && !b.categoryRaw?.trim()).map((b) => ({ label: `${supplierOf(b)} · ${b.docNumber ?? 'sans numéro'}`, detail: day(b.date), amount: b.ht, href: achatsHref(b.docNumber ?? supplierOf(b)) }))));
  checks.push(check('no_supplier', 'Achats sans fournisseur lié', 'Une dépense non reliée à une fiche fournisseur n’apparaît pas dans son compte, ni dans le rapprochement automatique.', 'warning',
    buys.filter((b) => b.direction === 'purchase' && !b.contactId).map((b) => ({ label: `${b.supplierName ?? 'Nom vide'} · ${b.docNumber ?? 'sans numéro'}`, detail: day(b.date), amount: b.ht, href: achatsHref(b.docNumber ?? b.supplierName) }))));

  /* 4. Banque : mouvements de plus de 7 jours liés à rien */
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
  const txs = await prisma.bankTransaction.findMany({
    where: { bookingDate: { gte: from, lt: weekAgo }, pairedTxId: null, matchedLedgerId: null, matchedDocumentId: null, matches: { none: {} } },
    select: { id: true, bookingDate: true, amount: true, counterpartyName: true, description: true },
    orderBy: { bookingDate: 'desc' },
  });
  const txItem = (t: (typeof txs)[number]): CheckItem => ({ label: t.counterpartyName || (t.description ?? '').slice(0, 60) || 'Mouvement', detail: day(t.bookingDate), amount: t.amount ?? 0, href: `/app/finances/banque?transactionId=${t.id}` });
  checks.push(check('bank_in', 'Encaissements non rapprochés', 'De l’argent reçu qui n’est lié à aucune facture : facture marquée impayée à tort, ou acompte à facturer.', 'warning', txs.filter((t) => (t.amount ?? 0) > 0).map(txItem)));
  checks.push(check('bank_out', 'Paiements non rapprochés', 'De l’argent sorti qui n’est lié à aucune dépense : facture d’achat manquante, ou paiement à lier.', 'warning', txs.filter((t) => (t.amount ?? 0) < 0).map(txItem)));

  /* 5. Factures fournisseurs payées en partie */
  const accounts = await supplierAccounts();
  checks.push(check('supplier_partial', 'Factures fournisseurs payées en partie', 'Paiement inférieur à la facture : note de crédit à imputer, montant mal encodé, ou reste vraiment dû.', 'warning',
    accounts.flatMap((g) => g.invoices.filter((i) => i.paid > 0.01 && i.remaining > 0.01).map((i) => ({ label: `${g.name} · ${i.number ?? 'sans numéro'}`, detail: `Payé ${eur(i.paid)} sur ${eur(i.total)} · ${day(i.date)}`, amount: i.remaining, href: '/app/finances/fournisseurs' })))));

  /* 6. Chantiers terminés pas entièrement facturés, devis acceptés en double */
  const finishedWs = await prisma.worksite.findMany({ where: { kind: 'project', status: { in: ['invoiced', 'closed'] }, source: { not: 'demo' } }, select: { id: true, ref: true, title: true } });
  const [market, invoiced] = await Promise.all([worksiteMarketBatch(finishedWs.map((w) => w.id)), worksiteInvoicedHtBatch(finishedWs.map((w) => w.id))]);
  checks.push(check('finished_gap', 'Chantiers terminés pas entièrement facturés', 'Le chantier est « Facturé » ou « Clôturé » mais ses devis acceptés dépassent le facturé : travail oublié, ou devis remplacé à passer en « refusé ».', 'warning',
    finishedWs.map((w) => ({ w, gap: (market.get(w.id)?.acceptedHt ?? 0) - (invoiced.get(w.id) ?? 0) })).filter((x) => x.gap > 50).sort((a, b) => b.gap - a.gap)
      .map(({ w, gap }) => ({ label: `${w.ref} ${w.title}`, detail: `Devis acceptés ${eur(market.get(w.id)!.acceptedHt)} · facturé ${eur(invoiced.get(w.id) ?? 0)}`, amount: gap, href: `/app/chantiers/${w.id}` }))));

  const accepted = await prisma.document.findMany({ where: { kind: 'quote', status: 'accepted', worksiteId: { not: null }, source: { not: 'demo' } }, select: { id: true, number: true, totalHt: true, worksiteId: true, worksite: { select: { ref: true } } } });
  const sameQuote = new Map<string, typeof accepted>();
  for (const q of accepted) { const k = `${q.worksiteId}|${Math.round(q.totalHt * 100)}`; sameQuote.set(k, [...(sameQuote.get(k) ?? []), q]); }
  checks.push(check('quote_duplicates', 'Devis acceptés en double sur un chantier', 'Deux devis acceptés du même montant sur le même chantier : le marché (et le reste à facturer) est compté deux fois.', 'warning',
    [...sameQuote.values()].filter((g) => g.length > 1 && g[0]!.totalHt > 0).map((g) => ({ label: `${g[0]!.worksite?.ref ?? ''} · ${g.map((q) => q.number).join(' + ')}`, detail: `${g.length} devis de ${eur(g[0]!.totalHt)}`, amount: g[0]!.totalHt * (g.length - 1), href: `/app/chantiers/${g[0]!.worksiteId}` }))));

  const order: Record<CheckSeverity, number> = { error: 0, warning: 1, info: 2 };
  checks.sort((a, b) => order[a.severity] - order[b.severity] || (a.count === 0 ? 1 : 0) - (b.count === 0 ? 1 : 0));
  return { generatedAt: now.toISOString(), year, checks };
}
