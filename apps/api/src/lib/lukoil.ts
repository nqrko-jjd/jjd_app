/**
 * Contrôle des factures mensuelles Lukoil (cartes carburant) : chaque plein payé par carte bancaire doit se
 * retrouver sur la facture globale du mois ; un paiement sans ligne de facture (carte de facturation oubliée à la
 * pompe) est à réclamer à Lukoil. Fonctions pures (lecture du texte du PDF + rapprochement), sans accès base.
 */
import { parseAmount } from '@jjd/shared';

export interface LukoilLine {
  card: string; // n° de carte carburant société
  date: string; // AAAA-MM-JJ
  time: string; // HH:MM
  article: string; // DIESEL, EUROSUPER95…
  station: string;
  amount: number; // TVAC
  quantity: number | null;
}
export interface LukoilInvoice {
  number: string | null;
  date: string | null; // AAAA-MM-JJ
  total: number | null; // TVAC
  lines: LukoilLine[];
  sum: number; // somme des lignes
}

const ARTICLES = ['AD BLUE', 'EUROSUPER95', 'SUPER+98', 'DIESEL', 'SUPER98', 'EUROSUPER98', 'LPG'];
const LINE = /^(\d{1,2})\.(\d{1,2})\.(\d{2})\s+(\d{1,2}):(\d{2})\s+(.+?)\s+([\d.]+,\d{2})\s+([\d.]+,\d{2})\s+\d{6,}\s+[\d.]+,\d{3,4}\s+([\d.]+,\d{2})\s*$/;
const iso = (d: string, m: string, y: string) => `20${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function parseLukoilInvoice(text: string): LukoilInvoice {
  const lines: LukoilLine[] = [];
  let card = '';
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const l = raw.trim();
    const c = l.match(/^Carte soci\S*t\S*\s*:\s*(\d{6,})/i);
    if (c) { card = c[1]!; continue; }
    const m = LINE.exec(l);
    if (!m || !card) continue;
    const label = m[6]!.trim();
    const art = ARTICLES.find((a) => label.toUpperCase().startsWith(a));
    const article = art ?? label.split(' ')[0]!;
    lines.push({
      card, date: iso(m[1]!, m[2]!, m[3]!), time: `${m[4]!.padStart(2, '0')}:${m[5]}`,
      article, station: label.slice(article.length).trim(), amount: parseAmount(m[9]) ?? 0, quantity: parseAmount(m[8]) ?? null,
    });
  }
  const head = text.match(/No\.?\s*Facture\s*:\s*(\d+)\s+Date\s+Facture\s*:\s*(\d{1,2})\/(\d{1,2})\/(\d{2})/i);
  const total = text.match(/^\s*EUR\s+([\d.]+,\d{2})\s*$/m)?.[1];
  return {
    number: head?.[1] ?? null,
    date: head ? iso(head[2]!, head[3]!, head[4]!) : null,
    total: total ? parseAmount(total) ?? null : null,
    lines, sum: round2(lines.reduce((s, x) => s + x.amount, 0)),
  };
}

export interface LukoilTx { id: string; date: string; /* AAAA-MM-JJ : jour du paiement */ amount: number; /* positif */ label: string }
export interface LukoilMatch { line: LukoilLine; tx: LukoilTx; dayDiff: number }
export interface LukoilCheck {
  matched: LukoilMatch[];
  /** paiements de la période sans ligne de facture → à réclamer à Lukoil */
  toClaim: LukoilTx[];
  /** paiements juste avant / après la période : peuvent figurer sur la facture voisine */
  edge: LukoilTx[];
  /** lignes de facture sans paiement bancaire retrouvé */
  invoiceOnly: LukoilLine[];
}

const dayNum = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
const cents = (n: number) => Math.round(n * 100);

/**
 * Chaque ligne de facture cherche un paiement de même montant (au centime) à ± `windowDays` jours ; à montant égal,
 * le jour le plus proche gagne. Période = du 1er du mois de la facture à sa date.
 */
export function checkLukoil(inv: LukoilInvoice, txs: LukoilTx[], windowDays = 4): LukoilCheck {
  const pairs: { li: number; ti: number; diff: number }[] = [];
  inv.lines.forEach((line, li) => txs.forEach((tx, ti) => {
    if (cents(line.amount) !== cents(tx.amount)) return;
    const diff = Math.abs(dayNum(line.date) - dayNum(tx.date));
    if (diff <= windowDays) pairs.push({ li, ti, diff });
  }));
  pairs.sort((a, b) => a.diff - b.diff || a.li - b.li || a.ti - b.ti);
  const usedL = new Set<number>(), usedT = new Set<number>();
  const matched: LukoilMatch[] = [];
  for (const p of pairs) {
    if (usedL.has(p.li) || usedT.has(p.ti)) continue;
    usedL.add(p.li); usedT.add(p.ti);
    matched.push({ line: inv.lines[p.li]!, tx: txs[p.ti]!, dayDiff: p.diff });
  }
  matched.sort((a, b) => a.line.date.localeCompare(b.line.date) || a.line.time.localeCompare(b.line.time));
  const end = inv.date ?? inv.lines.reduce((m, l) => (l.date > m ? l.date : m), '0000-00-00');
  const start = `${end.slice(0, 7)}-01`;
  const rest = txs.filter((_, i) => !usedT.has(i));
  return {
    matched,
    toClaim: rest.filter((t) => t.date >= start && t.date <= end).sort((a, b) => a.date.localeCompare(b.date)),
    edge: rest.filter((t) => t.date < start || t.date > end).sort((a, b) => a.date.localeCompare(b.date)),
    invoiceOnly: inv.lines.filter((_, i) => !usedL.has(i)),
  };
}
