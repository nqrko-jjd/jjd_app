import { syncPeppolInbox, fillMissingWorksiteRefs } from './lib/peppol-inbox.js';
import os from 'node:os';
import { createApp } from './app.js';
import { env } from './env.js';
import { prisma } from './db.js';
import { invoiceMailboxConfigured, syncInvoiceMailbox } from './lib/invoice-mailbox.js';
import { mailSuggestionsConfigured, syncMailSuggestions } from './lib/lead-mailbox.js';
import { markOverdueInvoices, renumberFaDepositInvoices } from './lib/documents.js';
import { runAutoReminders } from './lib/reminders.js';
import { runAutoFollowups } from './lib/quote-followups.js';
import { runAutoReviewRequests } from './lib/review-requests.js';
import { syncVehiclePositions, gpsConfigured } from './lib/paj.js';
import { runArrivalNotices } from './lib/arrival-notices.js';
import { runDepartureReminders } from './lib/departure-reminders.js';
import { getDocPdfBuffer, runScheduledEmails } from './routes/documents.js';
import { backfillBankMatches } from './lib/bank-match.js';
import { migrateCrmStages, ensureCrmStageTrigger } from './lib/crm-sync.js';
import { rereadOldInvoiceLines } from './lib/purchase-lines.js';
import { defaultStockDisplayUnits } from './lib/stock.js';
import { linkUnlinkedSuppliers } from './lib/supplier-resolve.js';
import { dedupeCategories } from './lib/category-dedupe.js';
import { resumeCampaignSends } from './routes/campaigns.js';
import { backfillWorksiteGeo } from './lib/worksite-geo.js';
import { pontoConfigured } from './lib/ponto.js';
import { syncPonto } from './lib/ponto-sync.js';
import { sweepWorksiteStatuses } from './lib/worksite-status.js';
import { refreshPendingPeppol } from './lib/peppol.js';
import { migrateCompanyPersonsToContacts } from './lib/contact-members.js';
import { fillImportedVatAndCategory, fixPositiveImportedCreditNotes } from './lib/purchase-receipts.js';

function lanAddresses(): string[] {
  const out: string[] = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces ?? []) {
      if (i.family === 'IPv4' && !i.internal) out.push(i.address);
    }
  }
  return out;
}

/**
 * Rattrapage messagerie interne/client : avant la séparation par `audience`,
 * le fil client et le fil interne partageaient les mêmes messages. Seul un
 * message texte posté par le client via le portail n'a ni `authorId` (aucun
 * compte User) ni `source` (pas un import WhatsApp) — bascule ces messages
 * historiques en `audience: 'client'`. Idempotent : les messages créés après
 * ce changement posent déjà leur `audience` explicitement, donc plus rien ne
 * matche ce filtre une fois le rattrapage fait — sûr à rejouer à chaque démarrage.
 */
async function backfillMessageAudience() {
  const r = await prisma.message.updateMany({
    where: { audience: 'internal', authorId: null, source: null, kind: 'text' },
    data: { audience: 'client' },
  });
  if (r.count) {
    // eslint-disable-next-line no-console
    console.log(`[backfill] ${r.count} message(s) historique(s) du portail basculé(s) en audience "client"`);
  }
}

/**
 * Un chantier clôturé doit être archivé (sinon il continue d'encombrer les listes —
 * chantiers, messagerie…) : ce lien n'existait pas avant, rattrape les chantiers déjà
 * clôturés dans l'historique. Idempotent : plus aucun chantier ne matche une fois
 * rattrapé, sûr à rejouer à chaque démarrage.
 */
async function backfillArchivedClosed() {
  const r = await prisma.worksite.updateMany({
    where: { status: 'closed', archived: false },
    data: { archived: true },
  });
  if (r.count) {
    // eslint-disable-next-line no-console
    console.log(`[backfill] ${r.count} chantier(s) clôturé(s) archivé(s)`);
  }
}

await backfillMessageAudience();
await backfillArchivedClosed();
await migrateCrmStages();
await ensureCrmStageTrigger();
// relecture en tâche de fond (quelques minutes) : ne bloque pas le démarrage
void rereadOldInvoiceLines().catch((e) => console.error('[backfill] relecture des lignes', e));
void resumeCampaignSends().catch((e) => console.error('[campagne] reprise des envois', e));
void defaultStockDisplayUnits().catch((e) => console.error('[backfill] unité d’affichage du stock', e));
void fixPositiveImportedCreditNotes().then((n) => { if (n) console.log(`[backfill] ${n} note(s) de crédit importée(s) remise(s) en négatif`); }).catch((e) => console.error('[backfill] signe des notes de crédit', e));
void dedupeCategories().then((n) => { if (n) console.log(`[backfill] catégories en double fusionnées (${n} dépense(s))`); }).catch((e) => console.error('[backfill] catégories en double', e));
void linkUnlinkedSuppliers().then((n) => { if (n) console.log(`[backfill] ${n} dépense(s) reliée(s) à leur fiche fournisseur`); }).catch((e) => console.error('[backfill] fiches fournisseurs', e));
{
  const n = await backfillBankMatches();
  // eslint-disable-next-line no-console
  if (n) console.log(`[backfill] ${n} rapprochement(s) bancaire(s) migré(s) vers BankTransactionMatch`);
}
{
  const n = await renumberFaDepositInvoices();
  // eslint-disable-next-line no-console
  if (n) console.log(`[backfill] ${n} facture(s) d'acompte renumérotée(s) dans la série F`);
}

/**
 * Factures envoyées/partielles dont l'échéance est dépassée -> "En retard".
 * Repasse au démarrage puis toutes les heures (le statut affiché reste donc
 * à jour à une heure près, sans avoir à recalculer à chaque lecture).
 */
async function runMarkOverdue() {
  const count = await markOverdueInvoices();
  if (count) {
    // eslint-disable-next-line no-console
    console.log(`[overdue] ${count} facture(s) passée(s) en retard`);
  }
}
await runMarkOverdue();
// une seule fois : les « personnes de contact » des syndics/promoteurs deviennent de vraies fiches (gestionnaires)
migrateCompanyPersonsToContacts()
  .then((r) => { if (r) console.log(`[contacts] gestionnaires : ${r.created} fiche(s) créée(s), ${r.reused} reprise(s), ${r.relinked} lien(s) mis à jour`); })
  .catch((e) => console.error('[contacts] reprise des gestionnaires échouée :', e.message));
// connexion bancaire Ponto : synchro automatique (3 par jour : la banque limite les accès sans client présent), puis rapprochement
if (pontoConfigured()) {
  const runPonto = () => syncPonto()
    .then((r) => { if (r.imported) console.log(`[ponto] ${r.imported} nouvelle(s) transaction(s), rapprochement : ${JSON.stringify(r.match)}`); })
    .catch((e) => console.error('[ponto] synchro automatique échouée :', e.message));
  setTimeout(runPonto, 90_000);
  setInterval(runPonto, 8 * 3600_000);
}
// chantier dont une intervention démarre aujourd'hui : « À planifier » / « Planifié » → « En cours »
const runStatusSweep = () => sweepWorksiteStatuses().then((n) => { if (n) console.log(`[statuts] ${n} chantier(s) passé(s) « En cours »`); }).catch((e) => console.error('[statuts] échec :', e.message));
setTimeout(runStatusSweep, 60_000);
setInterval(runStatusSweep, 60 * 60_000);
// statut de livraison des factures transmises par Peppol (sans effet tant que la clé n'est pas installée)
setInterval(() => { refreshPendingPeppol().then((n) => { if (n) console.log(`[peppol] ${n} statut(s) de livraison mis à jour`); }).catch((e) => console.error('[peppol] échec :', e.message)); }, 30 * 60_000);
// chantiers actifs sans point GPS : géolocalisés en arrière-plan à partir de leur adresse (1 requête/seconde max, voir lib/geocode.ts)
setTimeout(() => { backfillWorksiteGeo().then((n) => { if (n) console.log(`[geo] ${n} chantier(s) géolocalisé(s) d'après leur adresse`); }).catch(() => {}); }, 45_000);
setInterval(() => { runMarkOverdue().catch((e) => console.error('[overdue] échec :', e.message)); }, 60 * 60_000);
// relances de paiement automatiques (désactivées tant que le bureau n'a pas activé le mode automatique dans « Relances »)
const runReminders = () => Promise.all([
  runAutoReminders(getDocPdfBuffer).then((n) => { if (n) console.log(`[relances] ${n} relance(s) envoyée(s)`); }),
  runAutoFollowups(getDocPdfBuffer).then((n) => { if (n) console.log(`[suivi devis] ${n} suivi(s) envoyé(s)`); }),
  runAutoReviewRequests().then((n) => { if (n) console.log(`[avis] ${n} demande(s) d’avis envoyée(s)`); }),
]).catch((e) => console.error('[relances] échec :', e.message));
// e-mails programmés (« envoyer plus tard » sur un document)
setInterval(() => { runScheduledEmails().then((n) => { if (n) console.log(`[envoi programmé] ${n} e-mail(s) envoyé(s)`); }).catch((e) => console.error('[envoi programmé] échec :', e.message)); }, 5 * 60_000);
// positions des traceurs PAJ + avis d'arrivée aux clients (sans effet tant que le compte PAJ n'est pas configuré et les avis activés)
setInterval(() => { if (!gpsConfigured()) return; syncVehiclePositions().then(() => runArrivalNotices()).then((n) => { if (n) console.log(`[arrivée] ${n} avis d’arrivée envoyé(s)`); }).catch((e) => console.error('[paj] échec :', e.message)); }, 2 * 60_000);
setTimeout(runReminders, 120_000);
setInterval(runReminders, 30 * 60_000);

createApp().listen(env.port, '0.0.0.0', () => {
  // eslint-disable-next-line no-console
  console.log('JJD API');
  console.log(`  local  : http://localhost:${env.port}   (health: /health)`);
  for (const ip of lanAddresses()) {
    // eslint-disable-next-line no-console
    console.log(`  réseau : http://${ip}:${env.port}`);
  }
});

/**
 * Boîte mail factures (invoices@…) : sans config, `invoiceMailboxConfigured()` renvoie
 * false et rien ne se lance — voir lib/invoice-mailbox.ts. Une passe au démarrage (délai
 * court pour laisser le serveur finir de démarrer) puis toutes les 20 minutes.
 */
if (invoiceMailboxConfigured()) {
  const runSync = () => {
    syncInvoiceMailbox()
      .then((stats) => {
        if (stats.pdfsImported || stats.errors.length) {
          // eslint-disable-next-line no-console
          console.log(`[invoices-mailbox] ${stats.messagesSeen} message(s), ${stats.pdfsImported} facture(s) importée(s)${stats.errors.length ? `, ${stats.errors.length} erreur(s) : ${stats.errors.join(' | ')}` : ''}`);
        }
      })
      .catch((e) => console.error('[invoices-mailbox] échec de synchronisation :', e.message));
  };
  setTimeout(runSync, 15_000);
  setInterval(runSync, 20 * 60_000);
}

/**
 * Boîte mail principale (info@/david@…) : sans config, `mailSuggestionsConfigured()` renvoie
 * false et rien ne se lance — voir lib/lead-mailbox.ts. Ne modifie jamais la boîte
 * (pas de \Seen, pas de déplacement) : décalage de démarrage différent de la boîte factures
 * pour ne pas les faire démarrer à la même seconde.
 */
// Boîte IA en pause (masquée dans le menu) : plus d'analyse automatique des mails — remettre à false pour la relancer.
const MAIL_SUGGESTIONS_PAUSED = true;
if (mailSuggestionsConfigured() && !MAIL_SUGGESTIONS_PAUSED) {
  const runMailSync = () => {
    syncMailSuggestions()
      .then((stats) => {
        if (stats.suggestionsCreated || stats.errors.length) {
          // eslint-disable-next-line no-console
          console.log(`[mail-suggestions] ${stats.messagesSeen} message(s) analysé(s), ${stats.suggestionsCreated} suggestion(s) créée(s)${stats.errors.length ? `, ${stats.errors.length} erreur(s) : ${stats.errors.join(' | ')}` : ''}`);
        }
      })
      .catch((e) => console.error('[mail-suggestions] échec de synchronisation :', e.message));
  };
  setTimeout(runMailSync, 30_000);
  setInterval(runMailSync, 20 * 60_000);
}

// une seule fois : chantier (R-xxx) relu dans les PDF des factures Peppol / e-mail déjà reçues sans chantier
setTimeout(async () => {
  try {
    if (!(await prisma.setting.findUnique({ where: { key: 'worksiteRefsFromPdf-1' } }))) {
      const filled = await fillMissingWorksiteRefs();
      await prisma.setting.create({ data: { key: 'worksiteRefsFromPdf-1', value: { at: new Date().toISOString(), filled } } });
      console.log(`[achats] chantier retrouvé dans le PDF pour ${filled} facture(s)`);
    }
  } catch (e) { console.error('[achats] reprise des chantiers échouée :', (e as Error).message); }
  try {
    if (await prisma.setting.findUnique({ where: { key: 'importedVatCategory-1' } })) return;
    const r = await fillImportedVatAndCategory();
    await prisma.setting.create({ data: { key: 'importedVatCategory-1', value: { at: new Date().toISOString(), ...r } } });
    console.log(`[achats] TVA complétée sur ${r.vat} facture(s), catégorie sur ${r.category}`);
  } catch (e) { console.error('[achats] reprise TVA / catégorie échouée :', (e as Error).message); }
}, 60_000);

// rappel de départ avant intervention (inactif tant que le réglage `departureReminders` n'est pas activé)
const runDepartureRemindersJob = () => runDepartureReminders().then((n) => { if (n) console.log(`[départ] ${n} rappel(s) envoyé(s)`); }).catch((e) => console.error('[départ] échec :', e.message));
setTimeout(runDepartureRemindersJob, 90_000);
setInterval(runDepartureRemindersJob, 2 * 60_000);

const runPeppolInbox=()=>syncPeppolInbox().catch(e=>console.error('[peppol-inbox]',e.message));
setTimeout(runPeppolInbox,75000);
setInterval(runPeppolInbox,10*60_000);
