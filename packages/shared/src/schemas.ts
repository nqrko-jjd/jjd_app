import { z } from 'zod';
import {
  PERSON_ROLES, ENTITIES, WORKSITE_STATUSES, WORKSITE_PRIORITIES, WORKSITE_SCOPES, WORKSITE_BILLING_MODES,
  WORKSITE_REQUEST_KINDS, WORKSITE_BILLING_CADENCES, WORKSITE_CONTACT_ROLES, WORKSITE_CONTACT_FOR,
  CRM_STAGES, CRM_LEGACY_STAGE, CRM_LOST_REASONS, CRM_CLIENT_TYPES, CRM_ACTIVITY_KINDS, CRM_ARCHIVE_REASONS, INTERVENTION_PROBLEM_TYPES,
  CONTACT_TYPES, CLIENT_KINDS, WORKER_CONTRACT_TYPES, LEGAL_DOC_TYPES, VEHICLE_DOC_TYPES,
  BUILDING_CONTACT_ROLES, OCCUPANT_KINDS, VEHICLE_STATUSES, ADJUSTMENT_TYPES,
  PLANNING_EVENT_STATUSES, PLANNING_EVENT_KINDS, ABSENCE_KINDS, ABSENCE_PARTS,
  PROSPECT_STATUSES, PROSPECT_REGIONS, PROSPECT_LANGUAGES, PROSPECT_POTENTIALS, PROSPECT_INTERESTS, PROSPECT_LEGAL_BASES, PROSPECT_EMAIL_KINDS,
} from './enums.js';

const nonEmpty = z.string().trim().min(1);

export const loginSchema = z.object({
  /** E-mail OU numéro de GSM (le nom du champ reste « email » pour ne pas casser les clients existants). */
  email: z.string().trim().min(3).max(200),
  password: z.string().min(1),
});

export const contactInput = z.object({
  name: nonEmpty,
  type: z.enum(CONTACT_TYPES).default('client'),
  kind: z.enum(CLIENT_KINDS).nullish(),
  email: z.string().trim().email().nullish().or(z.literal('')),
  phone: z.string().trim().nullish(),
  vat: z.string().trim().nullish(),
  address: z.string().trim().nullish(),
  box: z.string().trim().nullish(), // boîte / n° d'appartement
  postalCode: z.string().trim().nullish(),
  city: z.string().trim().nullish(),
  syndicId: z.string().nullish(),
  promoterId: z.string().nullish(),
  buildingId: z.string().nullish(),
  note: z.string().nullish(),
  jobTitle: z.string().trim().max(80).nullish(), // fonction (gestionnaire, comptable…)
  customerNumber: z.string().trim().nullish(), // fournisseur : notre n° de client chez lui
  onAccount: z.boolean().optional(), // fournisseur : achats en compte
});

export const contactPersonInput = z.object({
  role: z.string().trim().nullish(), // fonction, texte libre
  name: nonEmpty,
  email: z.string().trim().email().nullish().or(z.literal('')),
  phone: z.string().trim().nullish(),
});

export const buildingInput = z.object({
  name: nonEmpty,
  kind: z.enum(['acp', 'developer']).default('acp'),
  address: z.string().trim().nullish(),
  postalCode: z.string().trim().nullish(),
  city: z.string().trim().nullish(),
  syndicId: z.string().nullish(),
  promoterId: z.string().nullish(),
  reference: z.string().trim().nullish(),
  lotCount: z.coerce.number().int().nonnegative().nullish(),
  digicode: z.string().trim().nullish(),
  accessNote: z.string().trim().nullish(),
  note: z.string().nullish(),
});

export const buildingContactInput = z.object({
  role: z.enum(BUILDING_CONTACT_ROLES).default('contact'),
  name: nonEmpty,
  phone: z.string().trim().nullish(),
  email: z.string().trim().email().nullish().or(z.literal('')),
  note: z.string().trim().nullish(),
  contactId: z.string().nullish(),
});

export const buildingUnitInput = z.object({
  label: nonEmpty,
  floor: z.string().trim().nullish(),
  door: z.string().trim().nullish(),
  contactId: z.string().nullish(),
  occupantName: z.string().trim().nullish(),
  occupantPhone: z.string().trim().nullish(),
  occupantEmail: z.string().trim().email().nullish().or(z.literal('')),
  occupantKind: z.enum(OCCUPANT_KINDS).nullish(),
  note: z.string().trim().nullish(),
});

export type BuildingContactInput = z.infer<typeof buildingContactInput>;
export type BuildingUnitInput = z.infer<typeof buildingUnitInput>;

export const worksiteContactInput = z.object({
  unitLabel: z.string().trim().nullish(),
  contactId: z.string().nullish(),
  role: z.enum(WORKSITE_CONTACT_ROLES).default('sur_place'),
  name: nonEmpty,
  phone: z.string().trim().nullish(),
  email: z.string().trim().email().nullish().or(z.literal('')),
  contactFor: z.enum(WORKSITE_CONTACT_FOR).nullish(),
});

export type WorksiteContactInput = z.infer<typeof worksiteContactInput>;

export const worksiteInput = z.object({
  title: nonEmpty,
  entity: z.enum(ENTITIES).default('jjd'),
  status: z.enum(WORKSITE_STATUSES).default('to_plan'),
  priority: z.enum(WORKSITE_PRIORITIES).default('normal'),
  scope: z.enum(WORKSITE_SCOPES).nullish(),
  billingMode: z.enum(WORKSITE_BILLING_MODES).nullish(),
  requestKind: z.enum(WORKSITE_REQUEST_KINDS).nullish(),
  statusTags: z.array(z.string()).default([]),
  statusRaw: z.string().trim().nullish(),
  billTo: z.string().trim().nullish(),
  billToContactId: z.string().nullish(),
  billToAttn: z.string().trim().nullish(),
  billToEmail: z.string().trim().email().nullish().or(z.literal('')),
  clientRef: z.string().trim().nullish(),
  billingCadence: z.enum(WORKSITE_BILLING_CADENCES).nullish(),
  billingConditions: z.string().trim().nullish(),
  quoteRef: z.string().trim().nullish(),
  clientId: z.string().nullish(),
  buildingId: z.string().nullish(),
  managerId: z.string().nullish(),
  address: z.string().trim().nullish(),
  box: z.string().trim().nullish(), // boîte / n° d'appartement
  postalCode: z.string().trim().nullish(),
  city: z.string().trim().nullish(),
  unitLabel: z.string().trim().nullish(),
  accessNotes: z.string().trim().nullish(),
  outdoor: z.boolean().optional(), // travaux extérieurs (alerte météo dans le planning)
  siteBrief: z.string().trim().max(3000).nullish(),
  partType: z.enum(['commun', 'privatif']).nullish().or(z.literal('').transform(() => null)),
  startedOn: z.coerce.date().nullish(),
  endedOn: z.coerce.date().nullish(),
  quotedHt: z.number().nonnegative().nullish(),
  description: z.string().nullish(),
  ownerName: z.string().trim().nullish(),
  ownerPhone: z.string().trim().nullish(),
  ownerEmail: z.string().trim().nullish(),
  tenantName: z.string().trim().nullish(),
  tenantPhone: z.string().trim().nullish(),
  tenantPhone2: z.string().trim().nullish(),
  tenantEmail: z.string().trim().nullish(),
  contacts: z.array(worksiteContactInput).nullish(),
});

export const personInput = z.object({
  firstName: nonEmpty,
  lastName: z.string().trim().nullish(),
  displayName: z.string().trim().nullish(),
  role: z.enum(PERSON_ROLES).default('worker'),
  contractType: z.enum(WORKER_CONTRACT_TYPES).default('employee'),
  hourlyRate: z.number().nonnegative().nullish(),
  payoutPerDay: z.number().nonnegative().nullish(),
  dailyHours: z.coerce.number().positive().max(24).default(10),
  phone: z.string().trim().nullish(),
  email: z.string().trim().email().nullish().or(z.literal('')),
  address: z.string().trim().nullish(),
  box: z.string().trim().nullish(), // boîte / n° d'appartement
  languages: z.array(z.string()).default([]),
  specialties: z.array(z.string()).default([]),
  emergencyContact: z.string().trim().nullish(),
  payeeContactId: z.string().nullish().or(z.literal('').transform(() => null)), // payé via cette société
  active: z.boolean().default(true),
  note: z.string().nullish(),
});

export const legalDocInput = z.object({
  personId: nonEmpty,
  type: z.enum(LEGAL_DOC_TYPES),
  label: z.string().trim().nullish(),
  number: z.string().trim().nullish(),
  issuedOn: z.coerce.date().nullish(),
  expiresOn: z.coerce.date().nullish(),
});

export const vehicleDocInput = z.object({
  vehicleId: nonEmpty,
  type: z.enum(VEHICLE_DOC_TYPES),
  label: z.string().trim().nullish(),
  number: z.string().trim().nullish(),
  issuedOn: z.coerce.date().nullish(),
  expiresOn: z.coerce.date().nullish(),
});

/** Frais de réparation / entretien ponctuel (garage) — distinct des coûts fixes de revient (fiche véhicule). */
export const vehicleRepairInput = z.object({
  ledgerEntryId: nonEmpty.nullish(),
  vehicleId: nonEmpty,
  date: z.coerce.date().nullish(),
  description: z.string().trim().nullish(),
  garage: z.string().trim().nullish(),
  amount: z.coerce.number().nonnegative().nullish(),
  km: z.string().trim().nullish(),
});

/** Avance versée ou dette imputée à un ouvrier — à déduire de sa prochaine paie. */
export const personAdjustmentInput = z.object({
  type: z.enum(ADJUSTMENT_TYPES),
  amount: z.coerce.number().positive(),
  date: z.coerce.date(),
  note: z.string().trim().nullish(),
});

/** Étape d'affaire ; une ancienne clé (appli pas encore mise à jour) est convertie. */
const crmStage = z.preprocess((v) => (typeof v === 'string' && CRM_LEGACY_STAGE[v]) || v, z.enum(CRM_STAGES));

export const crmOpportunityInput = z.object({
  title: nonEmpty,
  stage: crmStage.default('to_prospect'),
  contactId: z.string().nullish(),
  acpId: z.string().nullish(),
  worksiteId: z.string().nullish(),
  estimatedValue: z.number().nonnegative().nullish(),
  source: z.string().trim().nullish(),
  nextActionOn: z.coerce.date().nullish(),
  nextActionNote: z.string().trim().nullish(),
  lostReason: z.enum(CRM_LOST_REASONS).nullish(),
  clientType: z.enum(CRM_CLIENT_TYPES).nullish(),
  note: z.string().nullish(),
  problemType: z.enum(INTERVENTION_PROBLEM_TYPES).nullish(),
  unitLabel: z.string().trim().nullish(),
  urgent: z.boolean().default(false),
  onSiteContactName: z.string().trim().nullish(),
  onSiteContactPhone: z.string().trim().nullish(),
  accessNotes: z.string().trim().nullish(),
  visitPreference: z.string().trim().nullish(),
  photos: z.array(z.object({ url: z.string(), thumbUrl: z.string().nullish() })).default([]),
});

export const crmActivityInput = z.object({
  kind: z.enum(CRM_ACTIVITY_KINDS),
  note: z.string().trim().max(4000).nullish(),
  at: z.coerce.date().nullish(),
  // en notant l'échange, on fixe la suite : prochaine action (et l'étape si elle avance)
  nextActionOn: z.coerce.date().nullish(),
  nextActionNote: z.string().trim().max(300).nullish(),
  stage: crmStage.nullish(),
});

export const crmArchiveInput = z.object({ reason: z.enum(CRM_ARCHIVE_REASONS), note: z.string().trim().max(500).nullish() });

export const planningEventInput = z.object({
  // obligatoire pour une intervention ; facultatif pour un rendez-vous (rattaché sinon au poste « Rendez-vous sans chantier »)
  worksiteId: z.string().trim().nullish(),
  title: z.string().trim().nullish(),
  startAt: z.coerce.date(),
  endAt: z.coerce.date(),
  allDay: z.boolean().default(false),
  status: z.enum(PLANNING_EVENT_STATUSES).default('confirmed'),
  kind: z.enum(PLANNING_EVENT_KINDS).default('intervention'),
  teamId: z.string().nullish(),
  // un événement peut réserver plusieurs véhicules, chacun avec son propre conducteur
  vehicles: z.array(z.object({ vehicleId: nonEmpty, driverPersonId: z.string().nullish() })).default([]),
  personIds: z.array(z.string()).default([]),
  leadPersonId: z.string().nullish(),
  driverPersonId: z.string().nullish(), // legacy — conducteur unique, conservé pour les événements créés avant les conducteurs par véhicule
  departureAt: z.coerce.date().nullish(),
  departureFrom: z.string().trim().nullish(),
  meetingOnSite: z.boolean().default(true),
  meetingAddress: z.string().trim().nullish(),
  meetingBox: z.string().trim().nullish(),
  meetingPostalCode: z.string().trim().nullish(),
  meetingCity: z.string().trim().nullish(),
  tasksNote: z.string().trim().nullish(),
  accessNote: z.string().trim().nullish(),
  equipmentIds: z.array(z.string()).default([]),
  consumables: z.array(z.object({ consumableId: nonEmpty, qty: z.number().positive().default(1) })).default([]),
  materialsNote: z.string().trim().nullish(),
  note: z.string().trim().nullish(),
});

export const absenceInput = z.object({
  personId: nonEmpty,
  kind: z.enum(ABSENCE_KINDS).default('leave'),
  startsOn: z.coerce.date(),
  endsOn: z.coerce.date(),
  note: z.string().trim().nullish(),
  // demi-journée : seulement pour une absence d'un seul jour (la fin est alors ramenée au début)
  part: z.enum(ABSENCE_PARTS).default('full'),
});

export type AbsenceInput = z.infer<typeof absenceInput>;

export const teamInput = z.object({
  name: nonEmpty,
  color: z.string().trim().nullish(),
  memberIds: z.array(z.string()).default([]),
});

export const consumableInput = z.object({
  name: nonEmpty,
  unit: z.string().trim().default('pièce'),
  note: z.string().trim().nullish(),
});

export const timeEntryInput = z.object({
  personId: nonEmpty,
  worksiteId: z.string().nullish(),
  date: z.coerce.date(),
  hours: z.number().positive().nullish(),
  amount: z.number().nonnegative().nullish(),
  task: z.string().trim().nullish(),
  note: z.string().trim().nullish(),
});

/** Démarrage du compteur mobile (l'app envoie l'heure locale de début). */
export const timerStartInput = z.object({
  operationId: z.string().min(1).max(100).optional(),
  worksiteId: nonEmpty,
  startedAt: z.coerce.date().optional(),
  task: z.string().trim().nullish(),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
});

export const timerStopInput = z.object({
  operationId: z.string().min(1).max(100).optional(),
  startedAt: z.coerce.date().optional(),
  endedAt: z.coerce.date().optional(),
  note: z.string().trim().nullish(),
});

export const documentLineInput = z.object({
  id: z.string().optional(),
  kind: z.enum(['item', 'section', 'text']).default('item'),
  label: z.string().trim().min(1),
  description: z.string().trim().nullish(),
  qty: z.number().default(1),
  unit: z.string().trim().nullish(),
  unitPriceHt: z.number().default(0),
  discountPct: z.number().min(0).max(100).default(0),
  vatRate: z.number().default(0.21),
  priceItemId: z.string().nullish(),
  optional: z.boolean().optional(),
  costHt: z.number().min(0).nullish(),
});

/** Déclencheurs d'un acompte prévu sur un devis. */
export const DEPOSIT_TRIGGERS = { signature: 'à la signature', order: 'à la commande', start: 'au début des travaux', half: 'à la moitié des travaux', custom: 'libellé personnalisé' } as const;
export const depositPlanItem = z.object({
  id: z.string().optional(),
  kind: z.enum(['pct', 'amount']).default('pct'),
  value: z.coerce.number().positive(),
  trigger: z.enum(['signature', 'order', 'start', 'half', 'custom']).default('signature'),
  label: z.string().trim().max(120).nullish(),
  invoiceId: z.string().nullish(),
});
export type DepositPlanItem = z.infer<typeof depositPlanItem>;

export const documentInput = z.object({
  kind: z.enum(['quote', 'invoice', 'credit_note', 'deposit_invoice']).default('quote'),
  worksiteId: z.string().nullish(),
  contactId: z.string().nullish(),
  title: z.string().trim().nullish(),
  intro: z.string().trim().nullish(),
  terms: z.string().trim().nullish(),
  issuedOn: z.coerce.date().nullish(),
  dueOn: z.coerce.date().nullish(),
  validUntil: z.coerce.date().nullish(),
  note: z.string().trim().nullish(),
  parentId: z.string().nullish(),
  lines: z.array(documentLineInput).default([]),
  // coordonnées de facturation (éditables, indépendantes de la fiche contact/chantier)
  billingName: z.string().trim().nullish(),
  billingVat: z.string().trim().nullish(),
  billingAddress: z.string().trim().nullish(),
  billingEmail: z.string().trim().nullish(),
  customerRef: z.string().trim().nullish(),
  poNumber: z.string().trim().max(160).nullish(),
  depositPlan: z.array(depositPlanItem).max(8).nullish(),
  retentionPct: z.coerce.number().min(0).max(30).nullish(),
  // acompte déjà réglé, saisi directement pendant la rédaction (distinct de /mark-paid, qui
  // ajoute un règlement a posteriori sur un document déjà émis)
  paidAmount: z.coerce.number().nonnegative().nullish(),
});

/**
 * Facture/devis historique dont le numéro est déjà connu (papier, ancien système avant
 * TrustUp…) et pour lequel il n'y a pas de PDF à importer — saisie directe avec le numéro
 * d'origine, jamais via le compteur auto (qui ne s'applique qu'aux documents réellement émis
 * depuis l'appli).
 */
export const documentBackfillInput = z.object({
  number: z.string().trim().min(1),
  kind: z.enum(['quote', 'invoice', 'credit_note', 'deposit_invoice']).default('invoice'),
  worksiteId: z.string().nullish(),
  contactId: z.string().nullish(),
  title: z.string().trim().nullish(),
  issuedOn: z.coerce.date(),
  ht: z.number(),
  vatRate: z.number().min(0).max(1).default(0),
  paid: z.boolean().default(false),
});

/**
 * Facture d'achat / dépense — une ligne du grand livre saisie à la main.
 * `delivery_slip` (bordereau) : preuve d'enlèvement/paiement reçue chez certains fournisseurs
 * avant la facture elle-même — voir `linkInvoiceInput` pour la relier une fois la facture reçue.
 */
export const expenseInput = z.object({
  date: z.coerce.date(),
  dueDate: z.coerce.date().nullish(),
  direction: z.enum(['purchase', 'credit_note', 'delivery_slip']).default('purchase'),
  supplierName: z.string().trim().nullish(),
  contactId: z.string().nullish(),
  docNumber: z.string().trim().nullish(),
  categoryCode: z.string().trim().nullish(),
  worksiteId: z.string().nullish(),
  vehicleId: z.string().nullish(),
  ht: z.coerce.number(),
  vatRecup: z.coerce.number().nullish(),
  ttc: z.coerce.number().nullish(),
  vatRate: z.coerce.number().min(0).max(1).nullish(),
  notes: z.string().trim().nullish(),
  paymentStatus: z.enum(['Non payé', 'Payé']).default('Non payé'),
});
export type ExpenseInput = z.infer<typeof expenseInput>;

/** Relie (ou délie, `invoiceId: null`) un bordereau à la facture d'achat reçue ensuite. */
export const linkInvoiceInput = z.object({ invoiceId: z.string().nullish() });
export type LinkInvoiceInput = z.infer<typeof linkInvoiceInput>;

/**
 * Écriture "Facture de vente" du grand livre saisie/rattrapée à la main (ex. import xlsx pas
 * encore à jour) — distincte de expenseInput qui ne couvre que achats/dépenses.
 */
export const saleEntryBackfillInput = z.object({
  date: z.coerce.date(),
  docNumber: z.string().trim().nullish(),
  worksiteId: z.string().nullish(),
  contactId: z.string().nullish(),
  clientName: z.string().trim().nullish(),
  categoryRaw: z.string().trim().nullish(),
  ht: z.coerce.number(),
  vatDue: z.coerce.number().nullish(),
  ttc: z.coerce.number().nullish(),
  paymentStatus: z.enum(['Non payé', 'Payé']).default('Non payé'),
});
export type SaleEntryBackfillInput = z.infer<typeof saleEntryBackfillInput>;

export const stockItemUnitInput = z.object({
  name: z.string().trim().min(1),
  factor: z.coerce.number().positive(), // unités de base dans 1 de cette unité (ex. sac = 25 kg)
});

export const stockSupplierInput = z.object({
  contactId: z.string().min(1),
  supplierRef: z.string().trim().nullish(),
  unitName: z.string().trim().nullish(), // unité d'achat ; vide = unité de base
  price: z.coerce.number().min(0).nullish(), // HT par unité d'achat
  preferred: z.boolean().optional(),
  note: z.string().trim().nullish(),
});

export const stockItemInput = z.object({
  name: z.string().trim().min(1),
  unit: z.string().trim().min(1), // unité de base du stock
  ref: z.string().trim().nullish(), // référence interne ; générée (ART-0001) si absente à la création
  brand: z.string().trim().nullish(),
  model: z.string().trim().nullish(), // référence fabricant
  note: z.string().trim().nullish(),
  category: z.string().trim().nullish(),
  minQty: z.coerce.number().min(0).nullish(),
  units: z.array(stockItemUnitInput).optional(), // unités alternatives (remplace la liste si fournie)
  // unité affichée en priorité (ex. "sac") au lieu de l'unité de base (ex. "kg") sur les écrans
  // de consultation — vide/absent = unité de base, comme avant. Doit être l'unité de base ou
  // l'un des `units` ci-dessus.
  displayUnitName: z.string().trim().nullish(),
  // réactive un article désactivé (DELETE le désactive au lieu de le supprimer s'il a un
  // historique) — jamais envoyé à la création, seulement pour le remettre actif depuis la liste.
  active: z.boolean().optional(),
  // rack de rangement — correction directe possible depuis la fiche, sans passer par un
  // mouvement (celui-ci reste un historique immuable, pas un formulaire de correction).
  location: z.string().trim().max(40).nullish(),
  suppliers: z.array(stockSupplierInput).optional(), // fournisseurs à lier dès la création (plusieurs, un prix par conditionnement)
});

export const stockBarcodeInput = z.object({
  code: z.string().trim().min(3, 'Code trop court'),
  unitName: z.string().trim().nullish(), // vide = unité de base
  note: z.string().trim().nullish(),
});

export type StockItemInput = z.infer<typeof stockItemInput>;

export const stockMovementInput = z.object({
  stockItemId: z.string(),
  type: z.enum(['in', 'out', 'adjustment']),
  qty: z.coerce.number(), // positive pour in/out ; valeur cible (pas un delta) pour adjustment — dans `unit`
  unit: z.string().trim().nullish(), // unité de saisie (ex. « sac ») ; absent = unité de base
  contactId: z.string().nullish(), // fournisseur (entrée)
  unitCost: z.coerce.number().min(0).nullish(), // par unité de saisie
  worksiteId: z.string().nullish(),
  requestedByName: z.string().trim().nullish(),
  note: z.string().trim().nullish(),
  location: z.string().trim().max(40).nullish(), // rack de rangement (entrée) — « R-01-A » ou l'étiquette scannée « BRZ-R-01-A »
});
export type StockMovementInput = z.infer<typeof stockMovementInput>;

export const worksiteReportInput = z.object({
  eventId: z.string().nullish(),
  unitId: z.string().nullish(), // lot de l'immeuble (étage / appartement) concerné
  unitLabel: z.string().trim().max(120).nullish(), // ou libellé libre (« 3e étage ») sans fiche lot
  date: z.coerce.date().optional(),
  workDone: z.string().trim().nullish(),
  notes: z.string().trim().nullish(),
});

export const taskChecklistItemInput = z.object({
  label: nonEmpty,
  done: z.boolean().default(false),
});

export const worksiteTaskInput = z.object({
  worksiteId: z.string().nullish(), // absent = tâche générale (pas de chantier)
  phaseId: z.string().nullish(), // groupe d'affichage au sein du chantier ; absent = "sans phase"
  title: nonEmpty,
  description: z.string().trim().nullish(),
  status: z.enum(['todo', 'doing', 'done']).default('todo'),
  priority: z.enum(WORKSITE_PRIORITIES).default('normal'),
  checklist: z.array(taskChecklistItemInput).default([]),
  assigneeIds: z.array(z.string()).default([]),
  dueOn: z.coerce.date().nullish(),
});
export type WorksiteTaskInput = z.infer<typeof worksiteTaskInput>;

export const taskPhaseInput = z.object({
  name: nonEmpty,
});
export type TaskPhaseInput = z.infer<typeof taskPhaseInput>;

export const reportSignInput = z.object({
  clientName: z.string().trim().min(2),
  signature: z.string().min(20), // data URL PNG
  // coordonnées de l'occupant relevées sur place quand le lot n'en a pas encore (enregistrées sur la fiche du lot)
  occupantPhone: z.string().trim().max(40).nullish(),
  occupantEmail: z.string().trim().email().max(160).nullish().or(z.literal('')),
});

/** Relecture interne d'un rapport déjà signé (bureau/chef de chantier) — ne rouvre jamais le rapport au client. */
export const reportReviewInput = z.object({
  decision: z.enum(['approved', 'needs_info']),
  note: z.string().trim().nullish(),
});

export type WorksiteReportInput = z.infer<typeof worksiteReportInput>;

/** Coût de revient d'un véhicule (imputation aux chantiers). */
export const vehicleCostInput = z.object({
  fuelConsoL100: z.coerce.number().min(0).max(100).nullish(),
  fuelPricePerL: z.coerce.number().min(0).max(10).nullish(),
  costPerKmExtra: z.coerce.number().min(0).max(10).nullish(),
  parkingMonthly: z.coerce.number().min(0).max(5000).nullish(),
  otherMonthly: z.coerce.number().min(0).max(5000).nullish(),
});
export type VehicleCostInput = z.infer<typeof vehicleCostInput>;

/** Fiche véhicule — infos générales + statut. Le coût de revient se modifie dans la même fiche. */
export const vehicleInput = z.object({
  code: z.string().trim().nullish(),
  brand: z.string().trim().nullish(),
  model: z.string().trim().nullish(),
  plate: z.string().trim().nullish(),
  type: z.string().trim().nullish(),
  seats: z.coerce.number().int().positive().nullish(),
  fuel: z.string().trim().nullish(),
  vin: z.string().trim().nullish(),
  km: z.string().trim().nullish(),
  firstRegistration: z.coerce.date().nullish(),
  nextInspection: z.coerce.date().nullish(),
  circulationTax: z.coerce.number().nonnegative().nullish(),
  biv: z.coerce.number().nonnegative().nullish(),
  driver: z.string().trim().nullish(),
  equipment: z.string().trim().nullish(),
  depot: z.string().trim().nullish(),
  status: z.enum(VEHICLE_STATUSES).nullish(),
  excludedFromPlanning: z.boolean().nullish(),
  note: z.string().trim().nullish(),
  // acquisition / financement (contrat de crédit ou leasing : sert aussi à reconnaître les mensualités sur le relevé)
  acquisitionMode: z.string().trim().nullish(),
  purchaseDate: z.coerce.date().nullish(),
  purchasePriceHt: z.coerce.number().nonnegative().nullish(),
  financedAmount: z.coerce.number().nonnegative().nullish(),
  monthlyPayment: z.coerce.number().nonnegative().nullish(),
  downPayment: z.coerce.number().nonnegative().nullish(),
  residualValue: z.coerce.number().nonnegative().nullish(),
  financeMonths: z.coerce.number().int().nonnegative().nullish(),
  financeEndOn: z.coerce.date().nullish(),
  financeCompany: z.string().trim().nullish(),
  financeContract: z.string().trim().nullish(),
}).merge(vehicleCostInput);
export type VehicleInput = z.infer<typeof vehicleInput>;

/** Dépôt de l'entreprise — point de départ des trajets véhicules. */
export const depotInput = z.object({
  label: z.string().trim().default('Dépôt'),
  address: z.string().trim().default(''),
  postalCode: z.string().trim().default(''),
  city: z.string().trim().default(''),
  lat: z.coerce.number().min(-90).max(90).nullish(),
  lng: z.coerce.number().min(-180).max(180).nullish(),
  roadFactor: z.coerce.number().min(1).max(2.5).default(1.4),
  workDaysPerYear: z.coerce.number().int().min(120).max(365).default(220),
});
export type DepotInput = z.infer<typeof depotInput>;

export const priceItemInput = z.object({
  ref: z.string().trim().nullish(),
  label: nonEmpty,
  description: z.string().trim().nullish(),
  unit: z.string().trim().nullish(),
  unitPriceHt: z.number().nonnegative().default(0),
  vatRate: z.number().default(0.21),
  category: z.string().trim().nullish(),
  active: z.boolean().default(true),
});

export type DocumentLineInput = z.infer<typeof documentLineInput>;
export type DocumentInput = z.infer<typeof documentInput>;
export type DocumentBackfillInput = z.infer<typeof documentBackfillInput>;
export type PriceItemInput = z.infer<typeof priceItemInput>;

export type ContactInput = z.infer<typeof contactInput>;
export type BuildingInput = z.infer<typeof buildingInput>;
export type WorksiteInput = z.infer<typeof worksiteInput>;
export type PersonInput = z.infer<typeof personInput>;
export type PersonAdjustmentInput = z.infer<typeof personAdjustmentInput>;
export type CrmOpportunityInput = z.infer<typeof crmOpportunityInput>;
export type PlanningEventInput = z.infer<typeof planningEventInput>;
export type TeamInput = z.infer<typeof teamInput>;
export type ConsumableInput = z.infer<typeof consumableInput>;
export type TimeEntryInput = z.infer<typeof timeEntryInput>;

/** Volet prospection d'une fiche (tout est facultatif : on qualifie au fil des appels). */
export const crmProfileInput = z.object({
  category: z.enum(CRM_CLIENT_TYPES).nullish(),
  bce: z.string().trim().max(20).nullish(),
  region: z.enum(PROSPECT_REGIONS).nullish(),
  website: z.string().trim().max(200).nullish(),
  language: z.enum(PROSPECT_LANGUAGES).nullish(),
  buildingsManaged: z.number().int().min(0).max(100000).nullish(),
  potential: z.enum(PROSPECT_POTENTIALS).nullish(),
  potentialValue: z.number().nonnegative().nullish(),
  ownerId: z.string().nullish(),
  origin: z.string().trim().max(60).nullish(),
  status: z.enum(PROSPECT_STATUSES).optional(),
  interests: z.array(z.enum(PROSPECT_INTERESTS)).optional(),
  emailKind: z.enum(PROSPECT_EMAIL_KINDS).nullish(),
  legalBasis: z.enum(PROSPECT_LEGAL_BASES).nullish(),
  consentAt: z.coerce.date().nullish(),
  consentSource: z.string().trim().max(200).nullish(),
  doNotContact: z.boolean().optional(),
  nextActionOn: z.coerce.date().nullish(),
  nextActionNote: z.string().trim().max(300).nullish(),
  notes: z.string().max(10000).nullish(),
});

/** Nouveau prospect : la société (fiche Contact) + son volet prospection + ses interlocuteurs. */
export const prospectCreateInput = z.object({
  name: nonEmpty,
  kind: z.enum(CLIENT_KINDS).nullish(),
  email: z.string().trim().email().nullish().or(z.literal('')),
  phone: z.string().trim().nullish(),
  vat: z.string().trim().nullish(),
  address: z.string().trim().nullish(),
  postalCode: z.string().trim().nullish(),
  city: z.string().trim().nullish(),
  profile: crmProfileInput.default({}),
  persons: z.array(z.object({ name: nonEmpty, role: z.string().trim().nullish(), email: z.string().trim().email().nullish().or(z.literal('')), phone: z.string().trim().nullish() })).default([]),
});

/** Échange noté sur une fiche (sans affaire). */
export const crmContactActivityInput = z.object({
  kind: z.enum(CRM_ACTIVITY_KINDS),
  note: z.string().trim().max(4000).nullish(),
  at: z.coerce.date().nullish(),
  nextActionOn: z.coerce.date().nullish(),
  nextActionNote: z.string().trim().max(300).nullish(),
  status: z.enum(PROSPECT_STATUSES).optional(),
});
