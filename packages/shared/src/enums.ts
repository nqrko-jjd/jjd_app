/**
 * Vocabulaire métier JJD Consult, tiré du fichier de rentabilité et de TrustUp.
 * Chaque enum a un helper `label` FR (les traductions NL/EN de l'UI passent par
 * les fichiers de messages, pas ici).
 */

/* ------------------------------------------------------------------ Rôles */

export const ROLES = ['admin', 'office', 'foreman', 'worker', 'storekeeper', 'sales', 'client'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Administrateur',
  office: 'Bureau',
  foreman: 'Chef de chantier',
  worker: 'Ouvrier',
  storekeeper: 'Magasinier',
  sales: 'Commercial',
  client: 'Client',
};

/** Accès « interne » (tout sauf le client). */
export const INTERNAL_ROLES: Role[] = ['admin', 'office', 'foreman', 'worker', 'storekeeper', 'sales'];

/* ---------------------------------------------------- Fonction (fiche ouvrier) */
/**
 * Distinct du Rôle ci-dessus (qui conditionne l'accès à l'appli). C'est la
 * fonction affichée sur la fiche ouvrier — plus fine que juste « chef de
 * chantier / ouvrier ». « foreman » reste la valeur qui donne un compte
 * chef de chantier à la création (routes/people.ts, POST /:id/account) ;
 * les 3 autres valeurs restent de simples ouvriers côté accès.
 */
export const PERSON_ROLES = ['foreman', 'team_leader', 'qualified_worker', 'worker', 'manager', 'office', 'sales'] as const;
export type PersonRole = (typeof PERSON_ROLES)[number];

export const PERSON_ROLE_LABEL: Record<PersonRole, string> = {
  foreman: 'Chef de chantier',
  team_leader: "Chef d'équipe",
  qualified_worker: 'Ouvrier qualifié',
  worker: 'Ouvrier',
  manager: 'Gestionnaire de chantier',
  office: 'Bureau',
  sales: 'Commercial(e)',
};

/**
 * Effectif du planning : seuls les OUVRIERS comptent comme « disponibles pour le terrain » (ils tournent tous les jours).
 * Les sous-traitants sont appelés à la demande (comptés à part), les gestionnaires de chantier (Tonton, Julien) supervisent
 * et sont toujours disponibles par défaut (jamais dans l'effectif terrain, repris comme gestionnaire sur la fiche chantier),
 * le bureau n'est pas du terrain.
 */
export const WORKFORCE_CATEGORIES = ['ouvrier', 'sous_traitant', 'gestionnaire', 'bureau'] as const;
export type WorkforceCategory = (typeof WORKFORCE_CATEGORIES)[number];
export const WORKFORCE_CATEGORY_LABEL: Record<WorkforceCategory, string> = {
  ouvrier: 'Ouvriers',
  sous_traitant: 'Sous-traitants',
  gestionnaire: 'Gestionnaires de chantier',
  bureau: 'Bureau',
};
export function workforceCategory(p: { role: string; contractType?: string | null }): WorkforceCategory {
  if (p.role === 'manager') return 'gestionnaire';
  if (p.role === 'office' || p.role === 'sales') return 'bureau'; // commercial(e) : au bureau, pas dans l'effectif terrain
  if (p.contractType === 'subcontractor') return 'sous_traitant';
  return 'ouvrier';
}
/** Compte dans l'effectif disponible pour le terrain. */
export const isFieldWorker = (p: { role: string; contractType?: string | null }) => workforceCategory(p) === 'ouvrier';

/* ------------------------------------------------------ Entité d'attribution */
/**
 * jjd    = chantier JJD Consult
 * tonton = chantier apporté par GT Light Concept (« Tonton ») → part de 33 %
 * m7     = ancien associé, parti en 2024 — historique seulement
 */
export const ENTITIES = ['jjd', 'tonton', 'm7'] as const;
export type Entity = (typeof ENTITIES)[number];

export const ENTITY_LABEL: Record<Entity, string> = {
  jjd: 'JJD',
  tonton: 'Tonton',
  m7: 'M7 (historique)',
};

/** Part des bénéfices reversée à l'apporteur selon l'entité. */
export const ENTITY_PROFIT_SHARE: Record<Entity, number> = {
  jjd: 0, // partagé 50/50 David & Julien, hors de ce calcul
  tonton: 1 / 3, // 33 % à GT Light Concept
  m7: 0,
};

/* ------------------------------------------------------- Statut de chantier */
/**
 * Cycle de vie interne. Le texte d'origine (souvent composé, ex. « Terminé,
 * A facturer ») est conservé à part dans `statusRaw` + `statusTags`.
 */
export const WORKSITE_STATUSES = [
  'lead', // demande / devis pas encore accepté
  'quote_needed', // demande reçue, devis à rédiger
  'quote_sent', // devis envoyé au client, en attente de sa réponse (c'est ce statut qui déclenche les relances de devis)
  'to_plan', // accepté, à planifier
  'scheduled', // planifié
  'in_progress', // en cours
  'on_hold', // en attente (client, météo, matériel…)
  'done', // terminé sur le terrain
  'to_invoice', // terminé, à facturer
  'invoiced', // facturé
  'closed', // facturé + payé, clôturé
  'refused', // devis refusé par le client
  'cancelled', // abandonné
] as const;
export type WorksiteStatus = (typeof WORKSITE_STATUSES)[number];

/**
 * Statut vu par le client / syndic sur le portail : son parcours (demande → devis → travaux → réglé), sans le
 * vocabulaire interne (« À facturer », « Devis à faire »…).
 */
export const PORTAL_STATUS_LABEL: Record<WorksiteStatus, string> = {
  lead: 'Demande reçue',
  quote_needed: 'Devis en préparation',
  quote_sent: 'Devis à valider',
  to_plan: 'Accepté · à planifier',
  scheduled: 'Intervention planifiée',
  in_progress: 'En cours',
  on_hold: 'En attente',
  done: 'Travaux terminés',
  to_invoice: 'Travaux terminés',
  invoiced: 'Facture envoyée',
  closed: 'Terminé et réglé',
  refused: 'Devis non retenu',
  cancelled: 'Annulé',
};
/** Libellé portail, affiné par l'état de la facture quand il y en a une (à régler / réglée). */
export function portalStatusLabel(status: string, invoiceStatus?: string | null): string {
  if ((status === 'invoiced' || status === 'to_invoice' || status === 'done') && invoiceStatus) {
    if (invoiceStatus === 'paid') return 'Terminé et réglé';
    if (['sent', 'partial', 'overdue'].includes(invoiceStatus)) return 'Facture à régler';
  }
  return PORTAL_STATUS_LABEL[status as WorksiteStatus] ?? status;
}

export const WORKSITE_STATUS_LABEL: Record<WorksiteStatus, string> = {
  lead: 'Demande',
  quote_needed: 'Devis à faire',
  quote_sent: 'Devis envoyé',
  to_plan: 'À planifier',
  scheduled: 'Planifié',
  in_progress: 'En cours',
  on_hold: 'En observation / attente',
  done: 'Terminé',
  to_invoice: 'À facturer',
  invoiced: 'Facturé',
  closed: 'Clôturé',
  refused: 'Refusé',
  cancelled: 'Abandonné',
};

export const WORKSITE_STATUS_OPEN: WorksiteStatus[] = [
  'lead', 'quote_needed', 'quote_sent', 'to_plan', 'scheduled', 'in_progress', 'on_hold', 'done', 'to_invoice',
];

/**
 * Avancement indicatif par statut (pas un suivi précis chantier par chantier — juste un
 * repère visuel dans les listes, sur le cycle de vie du dossier).
 */
export const WORKSITE_PROGRESS_PCT: Record<WorksiteStatus, number> = {
  lead: 0, quote_needed: 0, quote_sent: 3, to_plan: 5, scheduled: 15, in_progress: 55, on_hold: 40,
  done: 90, to_invoice: 95, invoiced: 100, closed: 100, refused: 0, cancelled: 0,
};

/**
 * Relecture interne d'un rapport de chantier signé (bureau/chef de chantier) — distincte du
 * statut de signature (draft/signed) : le client a déjà signé sur place, cette relecture est
 * un contrôle qualité côté JJD qui ne rouvre jamais le rapport au client.
 */
export const REPORT_REVIEW_STATUSES = ['pending', 'approved', 'needs_info'] as const;
export type ReportReviewStatus = (typeof REPORT_REVIEW_STATUSES)[number];

export const REPORT_REVIEW_STATUS_LABEL: Record<ReportReviewStatus, string> = {
  pending: 'À valider',
  approved: 'Validé',
  needs_info: 'À compléter',
};

export const VEHICLE_STATUSES = [
  'active', // opérationnel
  'repair', // en réparation
  'breakdown', // en panne
  'sold', // vendu
  'retired', // réformé / hors service
] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

export const VEHICLE_STATUS_LABEL: Record<VehicleStatus, string> = {
  active: 'Opérationnel',
  repair: 'En réparation',
  breakdown: 'En panne',
  sold: 'Vendu',
  retired: 'Hors service',
};

/** Statut de paiement d'une dépense / facture (grand livre). */
export const EXPENSE_PAYMENT_STATUSES = ['Non payé', 'Payé'] as const;
export type ExpensePaymentStatus = (typeof EXPENSE_PAYMENT_STATUSES)[number];

/**
 * Devine un statut propre à partir du texte libre de la feuille « Data Projets »
 * (colonne Statut) — souvent composé, ex. « Terminé, Facturé » ou « Devis accepté, A planifier ».
 * L'ordre des tests compte : le premier qui matche gagne.
 */
export function guessWorksiteStatus(raw: string | null | undefined): WorksiteStatus {
  const s = (raw ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  if (!s || s === '/' || s === '-') return 'to_plan';

  // Perdu : devis refusé / chantier abandonné / annulé
  if (s.includes('abandon') || s.includes('refus') || s.includes('annul') || s.includes('perdu')) return 'cancelled';

  // Clôturé = statut terminal explicite (facturé + payé), qu'il soit ou non
  // accompagné des mots « facturé »/« payé » dans le texte (ex. juste « Clôturé »).
  if (s.includes('clotur')) return 'closed';

  const aFacturer = s.includes('a factur') || s.includes('non factur') || s.includes('pas factur') || s.includes('decompte');
  const facture = s.includes('factur') && !aFacturer;
  const termine = s.includes('termin') || s.includes('fini');
  const paye = s.includes('paye') || s.includes('encaiss') || s.includes('solde');

  if (facture && paye) return 'closed';
  if (facture) return 'invoiced';
  if (aFacturer) return 'to_invoice';
  if (termine) return 'done';
  if (s.includes('en cours') || s.includes('demarr')) return 'in_progress';

  const planifie = s.includes('planif') || s.includes('rdv');
  const accepte = s.includes('accept');
  // « Devis envoyé / à faire » sans acceptation ni planif = prospect commercial
  if ((s.includes('devis') || s.includes('demande') || s.includes('offre')) && !accepte && !planifie) return 'lead';
  if (s.includes('attente') || s.includes('expertise') || s.includes('report') || s.includes('pause')) return 'on_hold';
  // « À planifier » AVANT le générique « planif » (qui attrape aussi « Planifié »)
  if (s.includes('a planif') || s.includes('planifier')) return 'to_plan';
  if (planifie || accepte) return 'scheduled';
  return 'to_plan';
}

/** Découpe « Terminé, A vérifier, Relance » -> ['Terminé','A vérifier','Relance']. */
export function parseStatusTags(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(/[,;/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/* ---------------------------------------------------------- Pipeline CRM */

/**
 * Cycle de vente en 11 étapes (déc. 2026), de la prospection au client acquis. Les clés sont fixes (les automatismes
 * s'y réfèrent : devis envoyé → offer_sent, devis accepté → won…) ; la direction peut renommer ou masquer une étape
 * (réglage « crmStages », voir /api/crm/stages). Anciennes étapes migrées au démarrage par migrateCrmStages().
 */
export const CRM_STAGES = [
  'to_prospect', // à prospecter : prospect identifié ou demande reçue, personne ne l'a encore traitée
  'first_contact', // premier contact effectué
  'awaiting_reply', // en attente de réponse
  'interested', // prospect intéressé
  'meeting_planned', // rendez-vous / visite planifié
  'meeting_done', // rendez-vous effectué (souvent : devis à préparer)
  'offer_sent', // offre ou proposition (devis) envoyée
  'first_job', // première intervention à réaliser
  'won', // client acquis -> chantier
  'follow_later', // à relancer ultérieurement
  'lost', // prospect perdu
  'archived', // sans suite : spam, doublon, hors zone… (récupérable)
] as const;
export type CrmStage = (typeof CRM_STAGES)[number];
/** Étapes affichées en colonnes de la pipeline (affaires ouvertes), dans l'ordre. */
export const CRM_OPEN_STAGES = ['to_prospect', 'first_contact', 'awaiting_reply', 'interested', 'meeting_planned', 'meeting_done', 'offer_sent', 'first_job', 'follow_later'] as const satisfies readonly CrmStage[];
/** Étapes de clôture (hors pipeline). */
export const CRM_CLOSED_STAGES = ['won', 'lost', 'archived'] as const satisfies readonly CrmStage[];

export const CRM_STAGE_LABEL: Record<CrmStage, string> = {
  to_prospect: 'À prospecter',
  first_contact: 'Premier contact effectué',
  awaiting_reply: 'En attente de réponse',
  interested: 'Prospect intéressé',
  meeting_planned: 'Rendez-vous planifié',
  meeting_done: 'Rendez-vous effectué',
  offer_sent: 'Offre envoyée',
  first_job: 'Première intervention à réaliser',
  won: 'Client acquis',
  follow_later: 'À relancer plus tard',
  lost: 'Prospect perdu',
  archived: 'Sans suite',
};
/** Ancienne étape → nouvelle (cartes existantes, anciens clients de l'appli). */
export const CRM_LEGACY_STAGE: Record<string, CrmStage> = {
  new: 'to_prospect', to_qualify: 'to_prospect', contacted: 'first_contact', visit_scheduled: 'meeting_planned',
  quote_todo: 'meeting_done', quote_sent: 'offer_sent', negotiation: 'offer_sent', follow_up: 'offer_sent',
};
/** Réglage de la direction : libellé et masquage de chaque étape (clés fixes). */
export type CrmStageSetting = { key: CrmStage; label: string; hidden: boolean };

/* ---------------------------------------------------------- Prospects (fiche de prospection) */

/** Où en est la prospection de cette société (≠ étape d'une affaire). */
export const PROSPECT_STATUSES = ['to_prospect', 'in_progress', 'interested', 'client', 'not_interested', 'do_not_contact'] as const;
export const PROSPECT_STATUS_LABEL: Record<(typeof PROSPECT_STATUSES)[number], string> = {
  to_prospect: 'À prospecter', in_progress: 'En prospection', interested: 'Intéressé', client: 'Client',
  not_interested: 'Pas intéressé', do_not_contact: 'Ne plus contacter',
};
export const PROSPECT_REGIONS = ['bruxelles', 'brabant_wallon', 'brabant_flamand', 'hainaut', 'namur', 'liege', 'luxembourg', 'flandre', 'autre'] as const;
export const PROSPECT_REGION_LABEL: Record<(typeof PROSPECT_REGIONS)[number], string> = {
  bruxelles: 'Bruxelles', brabant_wallon: 'Brabant wallon', brabant_flamand: 'Brabant flamand', hainaut: 'Hainaut', namur: 'Namur',
  liege: 'Liège', luxembourg: 'Luxembourg', flandre: 'Flandre (autre)', autre: 'Autre',
};
export const PROSPECT_LANGUAGES = ['fr', 'nl', 'en'] as const;
export const PROSPECT_LANGUAGE_LABEL: Record<(typeof PROSPECT_LANGUAGES)[number], string> = { fr: 'Français', nl: 'Néerlandais', en: 'Anglais' };
export const PROSPECT_POTENTIALS = ['low', 'medium', 'high'] as const;
export const PROSPECT_POTENTIAL_LABEL: Record<(typeof PROSPECT_POTENTIALS)[number], string> = { low: 'Faible', medium: 'Moyen', high: 'Fort' };
/** Prestations JJD qui peuvent l'intéresser (segmentation des mailings). */
export const PROSPECT_INTERESTS = ['depannage', 'maintenance', 'toiture', 'facade', 'renovation', 'plomberie', 'electricite', 'egouttage', 'facility'] as const;
export const PROSPECT_INTEREST_LABEL: Record<(typeof PROSPECT_INTERESTS)[number], string> = {
  depannage: 'Dépannage / urgences', maintenance: 'Maintenance technique', toiture: 'Toitures / étanchéité', facade: 'Façades / terrasses / balcons',
  renovation: 'Rénovation', plomberie: 'Plomberie', electricite: 'Électricité', egouttage: 'Égouttage', facility: 'Facility management',
};
/** Base juridique de la prospection par e-mail (RGPD + AR du 4 avril 2003). */
export const PROSPECT_LEGAL_BASES = ['legitimate_interest', 'consent', 'client', 'none'] as const;
export const PROSPECT_LEGAL_BASIS_LABEL: Record<(typeof PROSPECT_LEGAL_BASES)[number], string> = {
  legitimate_interest: 'Intérêt légitime (adresse générique de société)', consent: 'Consentement donné', client: 'Client existant (services similaires)', none: 'Aucune : ne pas prospecter par e-mail',
};
export const PROSPECT_EMAIL_KINDS = ['generic', 'nominative'] as const;
export const PROSPECT_EMAIL_KIND_LABEL: Record<(typeof PROSPECT_EMAIL_KINDS)[number], string> = { generic: 'Générique (info@, contact@…)', nominative: 'Nominative (prenom.nom@…)' };

/** Classer sans suite : pourquoi (la suppression définitive reste possible pour le spam et les doublons). */
export const CRM_ARCHIVE_REASONS = ['spam', 'doublon', 'hors_zone', 'hors_metier', 'injoignable', 'pas_de_projet', 'autre'] as const;
export const CRM_ARCHIVE_REASON_LABEL: Record<(typeof CRM_ARCHIVE_REASONS)[number], string> = {
  spam: 'Spam / démarchage', doublon: 'Doublon', hors_zone: 'Hors zone', hors_metier: 'Pas notre métier',
  injoignable: 'Client injoignable', pas_de_projet: 'Pas de vrai projet', autre: 'Autre',
};

/** Type de client : oriente le discours (syndic ≠ particulier) et les statistiques. */
export const CRM_CLIENT_TYPES = ['particulier', 'syndic', 'conseil_copro', 'promoteur', 'architecte', 'entreprise', 'commerce', 'public', 'autre'] as const;
export const CRM_CLIENT_TYPE_LABEL: Record<(typeof CRM_CLIENT_TYPES)[number], string> = {
  particulier: 'Particulier', syndic: 'Syndic', conseil_copro: 'Conseil de copropriété', promoteur: 'Promoteur',
  architecte: 'Architecte / bureau d’études', entreprise: 'Entreprise', commerce: 'Commerce / horeca', public: 'Pouvoir public', autre: 'Autre',
};

/** D'où vient l'affaire (valeurs libres acceptées pour les anciennes cartes). */
export const CRM_SOURCES = [
  { value: 'Site internet', label: 'Site internet' },
  { value: 'portail', label: 'Espace client' },
  { value: 'Appel', label: 'Appel entrant' },
  { value: 'E-mail', label: 'E-mail' },
  { value: 'Recommandation', label: 'Recommandation' },
  { value: 'Client existant', label: 'Client existant' },
  { value: 'Réseaux sociaux', label: 'Réseaux sociaux' },
  { value: 'Salon / événement', label: 'Salon / événement' },
  { value: 'Prospection', label: 'Prospection' },
  { value: 'Panneau de chantier', label: 'Panneau de chantier' },
  { value: 'Partenaire', label: 'Partenaire / architecte' },
  { value: 'email-ia', label: 'Détectée par mail (IA)' },
  { value: 'devis envoyé', label: 'Devis envoyé (auto)' },
] as const;

/** Journal d'une affaire : ce qui s'est passé avec le client. */
export const CRM_ACTIVITY_KINDS = ['call', 'email', 'sms', 'meeting', 'visit', 'quote', 'note'] as const;
export const CRM_ACTIVITY_LABEL: Record<(typeof CRM_ACTIVITY_KINDS)[number], string> = {
  call: 'Appel', email: 'E-mail', sms: 'SMS / WhatsApp', meeting: 'Rendez-vous', visit: 'Visite technique', quote: 'Devis', note: 'Note',
};

export const CRM_LOST_REASONS = [
  'prix', 'delai', 'sans_reponse', 'concurrent', 'projet_annule', 'hors_zone', 'autre',
] as const;
export type CrmLostReason = (typeof CRM_LOST_REASONS)[number];

export const CRM_LOST_REASON_LABEL: Record<CrmLostReason, string> = {
  prix: 'Prix',
  delai: 'Délai',
  sans_reponse: 'Sans réponse',
  concurrent: 'Parti à la concurrence',
  projet_annule: 'Projet annulé',
  hors_zone: 'Hors zone',
  autre: 'Autre',
};

/** Type de problème d'une demande d'intervention (portail, étape 2 du parcours). */
export const INTERVENTION_PROBLEM_TYPES = [
  'fuite', 'electricite', 'chauffage', 'porte', 'peinture', 'toiture', 'autre',
] as const;
export type InterventionProblemType = (typeof INTERVENTION_PROBLEM_TYPES)[number];

export const INTERVENTION_PROBLEM_TYPE_LABEL: Record<InterventionProblemType, string> = {
  fuite: 'Fuite',
  electricite: 'Électricité',
  chauffage: 'Chauffage',
  porte: 'Porte',
  peinture: 'Peinture',
  toiture: 'Toiture',
  autre: 'Autre',
};

/* ---------------------------------------------------- Contacts & fournisseurs */

export const CONTACT_TYPES = ['client', 'supplier', 'both', 'prospect'] as const;
export type ContactType = (typeof CONTACT_TYPES)[number];

// 'developer' = un projet promoteur (ex. "Léopold Views" — fusion Contact/Immeuble, comme 'acp')
// 'promoter'  = le promoteur lui-même (ex. "Matexi" — même rôle que 'syndic' pour une ACP,
// voir Contact.promoterId / le modèle Promoter)
export const CLIENT_KINDS = ['individual', 'company', 'acp', 'syndic', 'developer', 'promoter', 'public'] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];

export const CLIENT_KIND_LABEL: Record<ClientKind, string> = {
  individual: 'Particulier',
  company: 'Société',
  acp: 'ACP / Copropriété',
  syndic: 'Syndic',
  developer: 'Projet (promoteur)',
  promoter: 'Promoteur',
  public: 'Pouvoir public',
};

/* --------------------------------------------------------- Devis / Factures */

export const QUOTE_STATUSES = ['draft', 'sent', 'accepted', 'declined', 'expired'] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const INVOICE_STATUSES = ['draft', 'sent', 'paid', 'partial', 'overdue', 'credited'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const DOC_KINDS = ['quote', 'invoice', 'credit_note', 'deposit_invoice'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

/* ------------------------------------------------------------- Pointage */

export const TIME_ENTRY_STATUSES = ['running', 'submitted', 'approved', 'rejected'] as const;
export type TimeEntryStatus = (typeof TIME_ENTRY_STATUSES)[number];

export const WORKER_CONTRACT_TYPES = ['employee', 'subcontractor', 'interim'] as const;
export type WorkerContractType = (typeof WORKER_CONTRACT_TYPES)[number];

export const WORKER_CONTRACT_LABEL: Record<WorkerContractType, string> = {
  employee: 'Salarié',
  subcontractor: 'Sous-traitant',
  interim: 'Intérim',
};

/** Types de documents légaux suivis sur une fiche personne (avec échéance). */
export const LEGAL_DOC_TYPES = [
  'id_card', 'work_permit', 'a1', 'limosa', 'vca', 'driving_license', 'medical', 'contract', 'other',
] as const;
export type LegalDocType = (typeof LEGAL_DOC_TYPES)[number];

export const LEGAL_DOC_LABEL: Record<LegalDocType, string> = {
  id_card: "Carte d'identité",
  work_permit: 'Permis de travail',
  a1: 'Document A1',
  limosa: 'Déclaration Limosa',
  vca: 'VCA / sécurité',
  driving_license: 'Permis de conduire',
  medical: 'Visite médicale',
  contract: 'Contrat',
  other: 'Autre',
};

/** Documents véhicule (registre Flotte, fiche d'un véhicule). */
export const VEHICLE_DOC_TYPES = ['registration', 'insurance', 'inspection', 'green_card', 'other'] as const;
export type VehicleDocType = (typeof VEHICLE_DOC_TYPES)[number];

export const VEHICLE_DOC_LABEL: Record<VehicleDocType, string> = {
  registration: "Certificat d'immatriculation",
  insurance: 'Assurance',
  inspection: 'Contrôle technique',
  green_card: 'Carte verte',
  other: 'Autre',
};

/** Niveau d'accès au portail client. */
export const PORTAL_ACCESS = ['full', 'limited'] as const;
export type PortalAccess = (typeof PORTAL_ACCESS)[number];
export const PORTAL_ACCESS_LABEL: Record<PortalAccess, string> = {
  full: 'Complet (devis, factures, montants)',
  limited: 'Limité (suivi, photos, messages)',
};

/** Priorité d'un chantier / d'une intervention. */
export const WORKSITE_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type WorksitePriority = (typeof WORKSITE_PRIORITIES)[number];

export const WORKSITE_PRIORITY_LABEL: Record<WorksitePriority, string> = {
  low: 'Basse',
  normal: 'Normale',
  high: 'Haute',
  urgent: 'Urgente',
};

/** Portée du chantier — informatif, modifiable à tout moment : une intervention peut grandir
 *  en cours de route (ex. une fuite qui oblige à casser plus haut) et devenir un chantier long
 *  terme, jamais figé à la création. */
export const WORKSITE_SCOPES = ['intervention', 'long_term'] as const;
export type WorksiteScope = (typeof WORKSITE_SCOPES)[number];

export const WORKSITE_SCOPE_LABEL: Record<WorksiteScope, string> = {
  intervention: 'Intervention',
  long_term: 'Chantier long terme',
};

/** Mode de facturation prévu — informatif, modifiable à tout moment : régie (temps/matériel
 *  facturé tel quel, sans devis préalable) tant que c'est rapide/pas cher, devis dès que
 *  l'intervention dure plus longtemps ou qu'on découvre beaucoup de travail. */
export const WORKSITE_BILLING_MODES = ['regie', 'devis', 'mixte', 'contrat'] as const;
export type WorksiteBillingMode = (typeof WORKSITE_BILLING_MODES)[number];

export const WORKSITE_BILLING_MODE_LABEL: Record<WorksiteBillingMode, string> = {
  regie: 'Régie',
  devis: 'Devis',
  mixte: 'Mixte : devis + régie',
  contrat: 'Contrat / garantie',
};

/** Nature de la demande à l'ouverture du dossier — informatif, ne conditionne rien d'autre
 *  dans l'app (contrairement à `scope`/`billingMode`, modifiables librement ensuite). */
export const WORKSITE_REQUEST_KINDS = ['ponctuelle', 'renovation', 'entretien', 'sav'] as const;
export type WorksiteRequestKind = (typeof WORKSITE_REQUEST_KINDS)[number];

export const WORKSITE_REQUEST_KIND_LABEL: Record<WorksiteRequestKind, string> = {
  ponctuelle: 'Intervention ponctuelle',
  renovation: 'Rénovation / chantier long',
  entretien: 'Entretien / maintenance',
  sav: 'SAV / levée de réserves',
};

/** Rythme de facturation propre à ce chantier (indicatif, pour cadrer la facturation). */
export const WORKSITE_BILLING_CADENCES = ['fin_intervention', 'acompte_avancement_solde', 'mensuel', 'contrat'] as const;
export type WorksiteBillingCadence = (typeof WORKSITE_BILLING_CADENCES)[number];

export const WORKSITE_BILLING_CADENCE_LABEL: Record<WorksiteBillingCadence, string> = {
  fin_intervention: 'En fin d’intervention',
  acompte_avancement_solde: 'Acompte + états d’avancement + solde',
  mensuel: 'Mensuel',
  contrat: 'Selon contrat',
};

/** Rôle d'une personne à joindre pour un chantier précis (distinct des contacts fixes de
 *  l'immeuble, cf. BUILDING_CONTACT_ROLES, et du client facturé). */
export const WORKSITE_CONTACT_ROLES = [
  'demandeur', 'gestionnaire', 'proprietaire', 'locataire', 'sur_place', 'architecte', 'facturation',
] as const;
export type WorksiteContactRole = (typeof WORKSITE_CONTACT_ROLES)[number];

export const WORKSITE_CONTACT_ROLE_LABEL: Record<WorksiteContactRole, string> = {
  demandeur: 'Demandeur',
  gestionnaire: 'Gestionnaire / syndic',
  proprietaire: 'Propriétaire',
  locataire: 'Locataire / occupant',
  sur_place: 'Contact sur place',
  architecte: 'Architecte',
  facturation: 'Responsable facturation',
};

/** Raison pour laquelle joindre cette personne de contact. */
export const WORKSITE_CONTACT_FOR = ['demande', 'rdv_acces', 'suivi_technique', 'factures', 'demande_acces_suivi'] as const;
export type WorksiteContactFor = (typeof WORKSITE_CONTACT_FOR)[number];

export const WORKSITE_CONTACT_FOR_LABEL: Record<WorksiteContactFor, string> = {
  demande: 'Demande et validation',
  rdv_acces: 'Rendez-vous / accès',
  suivi_technique: 'Suivi technique',
  factures: 'Factures',
  demande_acces_suivi: 'Demande, accès et suivi',
};

/** Rôles d'un contact rattaché à un immeuble / ACP. */
export const BUILDING_CONTACT_ROLES = [
  'concierge', 'president', 'council', 'syndic_manager', 'developer', 'contact', 'owner_rep', 'other',
] as const;
export type BuildingContactRole = (typeof BUILDING_CONTACT_ROLES)[number];

export const BUILDING_CONTACT_ROLE_LABEL: Record<BuildingContactRole, string> = {
  concierge: 'Concierge',
  president: "Président d'assemblée",
  council: 'Membre du conseil',
  syndic_manager: 'Gestionnaire syndic',
  developer: 'Promoteur',
  contact: 'Contact',
  owner_rep: 'Représentant des copropriétaires',
  other: 'Autre',
};

export const OCCUPANT_KINDS = ['owner', 'tenant', 'unknown'] as const;
export type OccupantKind = (typeof OCCUPANT_KINDS)[number];

export const OCCUPANT_KIND_LABEL: Record<OccupantKind, string> = {
  owner: 'Propriétaire',
  tenant: 'Locataire',
  unknown: 'Inconnu',
};

export const ADJUSTMENT_TYPES = ['advance', 'debt'] as const;
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

export const ADJUSTMENT_TYPE_LABEL: Record<AdjustmentType, string> = {
  advance: 'Avance',
  debt: 'Dette',
};

/* --------------------------------------------------------------- Planning */

/** Statut d'une affectation planning — informatif : "à confirmer" quand le créneau n'est pas
 *  encore garanti (rendez-vous à fixer, disponibilité à valider…). */
export const PLANNING_EVENT_STATUSES = ['confirmed', 'tentative'] as const;
export type PlanningEventStatus = (typeof PLANNING_EVENT_STATUSES)[number];

export const PLANNING_EVENT_STATUS_LABEL: Record<PlanningEventStatus, string> = {
  confirmed: 'Confirmée',
  tentative: 'À confirmer',
};

/** Nature d'un événement planning — l'intervention chantier (équipe, véhicules, matériel) reste
 *  le cas par défaut ; le rendez-vous d'affaire (archi, client, fournisseur…) est plus léger. */
export const PLANNING_EVENT_KINDS = ['intervention', 'meeting'] as const;
export type PlanningEventKind = (typeof PLANNING_EVENT_KINDS)[number];

export const PLANNING_EVENT_KIND_LABEL: Record<PlanningEventKind, string> = {
  intervention: 'Intervention',
  meeting: 'Rendez-vous d’affaire',
};

/** Nature d'une absence — bloque l'affectation de la personne sur la période. */
export const ABSENCE_KINDS = ['leave', 'training', 'other'] as const;
export type AbsenceKind = (typeof ABSENCE_KINDS)[number];

export const ABSENCE_KIND_LABEL: Record<AbsenceKind, string> = {
  leave: 'Congé',
  training: 'Formation',
  other: 'Autre',
};

/** Partie de journée d'une absence d'un seul jour : journée entière, matin ou après-midi. */
export const ABSENCE_PARTS = ['full', 'am', 'pm'] as const;
export type AbsencePart = (typeof ABSENCE_PARTS)[number];
export const ABSENCE_PART_LABEL: Record<AbsencePart, string> = { full: 'Journée', am: 'Matin', pm: 'Après-midi' };
/** Demi-journée : midi (heure belge) sépare le matin de l'après-midi. */
export const ABSENCE_NOON_MINUTES = 12 * 60;
/** « Congé », « Congé (après-midi) »… */
export function absenceLabel(kind: string, part?: string | null): string {
  const k = ABSENCE_KIND_LABEL[kind as AbsenceKind] ?? kind;
  return part === 'am' ? `${k} (matin)` : part === 'pm' ? `${k} (après-midi)` : k;
}

/* --------------------------------------------------------- Compta / TVA */

export const CATEGORY_KINDS = ['revenue', 'expense', 'salary', 'vat', 'tax', 'credit_note', 'internal'] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

export const DOC_DIRECTIONS = ['sale', 'purchase', 'credit_note'] as const;
export type DocDirection = (typeof DOC_DIRECTIONS)[number];
