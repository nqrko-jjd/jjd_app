/**
 * Règles de calcul communes à toutes les pages (Finances, Analyse, fiche et liste des chantiers, tableau de bord, CRM,
 * comptes clients, portail). Une règle se corrige ICI et vaut partout — c'est l'objet de l'audit des calculs du 29/12/2026 :
 * les mêmes chiffres étaient calculés à onze endroits avec des règles différentes.
 *
 * Décisions de David (29/12/2026) : R-069 et R-152 restent comptés comme des chantiers en perte ; le partage des bénéfices
 * se calcule depuis le début (pas par année).
 */
const norm = (s: string | null) => (s ?? '').toLowerCase().trim();

/**
 * Une note de crédit peut réduire une vente ("Note de crédit vente") ou un achat
 * ("Note de crédit") — le montant (déjà négatif) doit rejoindre le bon camp
 * (CA / coût), sinon vente et achat se neutralisent l'un l'autre à tort.
 */
export function isCreditNoteSale(cat: string | null): boolean {
  return norm(cat).includes('vente');
}

/**
 * Crédit / leasing véhicule : un financement, pas une dépense d'exploitation — seuls
 * les frais/intérêts réels (déjà dans « Charges ») comptent comme charge. Le capital
 * emprunté ou remboursé n'entre donc pas dans le calcul des dépenses.
 */
export function isVehicleFinancing(cat: string | null): boolean {
  return norm(cat) === 'crédit auto' || norm(cat) === 'credit auto';
}

/**
 * TVA (versements à l'État et remboursements du SPF Finances) : le compte de résultat est HORS TVA — ces mouvements n'en
 * font pas partie. Ils sont souvent remboursés (crédit de TVA) et ont parfois été saisis avec le mauvais signe ; on les
 * sort du résultat et on les montre à part.
 */
export function isVat(cat: string | null): boolean {
  return norm(cat) === 'tva';
}

/**
 * Montant HT signé : une note de crédit (fournisseur ou client) est TOUJOURS négative — elle réduit les achats (de l'argent
 * pour nous) ou le CA — quel que soit le signe sous lequel elle a été saisie ou importée.
 */
export function htOf(e: { direction: string; ht: number }): number {
  return e.direction === 'credit_note' ? -Math.abs(e.ht) : e.ht;
}

/** Bordereau déjà relié à sa facture : la facture porte la dépense, le bordereau ne compte pas une seconde fois. */
export function isLinkedSlip(e: { direction: string; linkedInvoiceId?: string | null }): boolean {
  return e.direction === 'delivery_slip' && !!e.linkedInvoiceId;
}

type LedgerLite = { direction: string; ht: number; categoryRaw: string | null; linkedInvoiceId?: string | null };

/** Hors résultat : TVA, bordereau déjà porté par sa facture, crédit / leasing véhicule (financement). */
export function isOutsideResult(e: LedgerLite): boolean {
  return isLinkedSlip(e) || isVat(e.categoryRaw) || isVehicleFinancing(e.categoryRaw);
}

/** Part d'une écriture dans le chiffre d'affaires HT (vente +, note de crédit de vente −), sinon null. */
export function revenueHt(e: LedgerLite): number | null {
  if (isOutsideResult(e)) return null;
  if (e.direction === 'sale') return e.ht;
  if (e.direction === 'credit_note' && isCreditNoteSale(e.categoryRaw)) return htOf(e);
  return null;
}

/** Part d'une écriture dans les dépenses HT (achat +, note de crédit fournisseur −, bordereau non relié +), sinon null. */
export function expenseHt(e: LedgerLite): number | null {
  if (isOutsideResult(e)) return null;
  if (e.direction === 'sale') return null;
  if (e.direction === 'credit_note' && isCreditNoteSale(e.categoryRaw)) return null;
  return htOf(e);
}

/** Reste dû sur une facture de l'app (TVAC) : total − paiements reçus − notes de crédit émises dessus. */
export function documentDueTtc(d: { status?: string | null; totalTtc: number | null; paidAmount: number | null }, creditedTtc = 0): number {
  if (d.status === 'credited') return 0;
  return Math.max(0, Math.round(((d.totalTtc ?? 0) - (d.paidAmount ?? 0) - creditedTtc) * 100) / 100);
}

/** Devis « facture de solde » : sert seulement à sortir la dernière facture ; le solde fait déjà partie du devis principal. */
export const isSoldeTitle = (t: string | null | undefined) => /\bsolde\b/i.test(t ?? '');

/**
 * Devis qui forment le marché d'un chantier : on écarte les devis « facture de solde » quand le chantier a un autre devis
 * (sinon le solde compte deux fois). Utilisé par la fiche chantier, la liste, le prévisionnel Finances et le CA signé CRM.
 */
export function marketQuotes<T extends { worksiteId: string | null; title: string | null }>(quotes: T[]): T[] {
  const hasMain = new Set(quotes.filter((q) => q.worksiteId && !isSoldeTitle(q.title)).map((q) => q.worksiteId!));
  return quotes.filter((q) => !(q.worksiteId && isSoldeTitle(q.title) && hasMain.has(q.worksiteId)));
}

/** Chantier terminé : statut « Facturé » ou « Clôturé », ou facture de solde payée — il n'y a plus rien à facturer. */
export const FINISHED_STATUSES = ['invoiced', 'closed'];
export function isFinishedWorksite(status: string | null | undefined, invoices: { status: string; title: string | null }[] = []): boolean {
  return FINISHED_STATUSES.includes(status ?? '') || invoices.some((d) => d.status === 'paid' && isSoldeTitle(d.title));
}

/** Début du mois (décalage 0 = mois en cours) en heure de Bruxelles, comme instant UTC. */
export function brusselsMonthStart(offset = 0, now = new Date()): Date {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels', year: 'numeric', month: '2-digit' }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === 'year')!.value);
  const m = Number(parts.find((p) => p.type === 'month')!.value) - 1 + offset;
  const guess = new Date(Date.UTC(y, m, 1));
  // décalage de Bruxelles à cette date (1 h l'hiver, 2 h l'été)
  const local = new Date(guess.toLocaleString('en-US', { timeZone: 'Europe/Brussels' }));
  const utc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess.getTime() - (local.getTime() - utc.getTime()));
}
