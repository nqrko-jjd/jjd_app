import { clientErrorsRouter } from './routes/client-errors.js';
import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { env } from './env.js';
import { UPLOADS_DIR } from './lib/media.js';
import { attachUser } from './lib/auth.js';
import { errorMiddleware } from './lib/http.js';
import { authRouter } from './routes/auth.js';
import { worksitesRouter } from './routes/worksites.js';
import { contactsRouter } from './routes/contacts.js';
import { buildingsRouter } from './routes/buildings.js';
import { peopleRouter } from './routes/people.js';
import { crmRouter } from './routes/crm.js';
import { prospectsRouter } from './routes/prospects.js';
import { campaignsRouter } from './routes/campaigns.js';
import { mailSuggestionsRouter } from './routes/mail-suggestions.js';
import { dashboardRouter, metaRouter, importsRouter } from './routes/misc.js';
import { planningRouter, teamsRouter, vehiclesRouter, equipmentRouter, consumablesRouter, absencesRouter } from './routes/planning.js';
import { timesheetRouter, statementsRouter } from './routes/timesheet.js';
import { threadRouter } from './routes/thread.js';
import { worksiteFilesRouter } from './routes/worksite-files.js';
import { worksiteMailsRouter } from './routes/worksite-mails.js';
import { messagerieRouter } from './routes/messagerie.js';
import { translateRouter } from './routes/translate.js';
import { gpsRouter } from './routes/gps.js';
import { portalRouter } from './routes/portal.js';
import { financeRouter } from './routes/finance.js';
import { expensesRouter } from './routes/expenses.js';
import { cardsRouter } from './routes/cards.js';
import { pontoRouter } from './routes/ponto.js';
import { documentsRouter, priceItemsRouter } from './routes/documents.js';
import { progressRouter } from './routes/progress.js';
import { remindersRouter } from './routes/reminders.js';
import { pvRouter } from './routes/pv.js';
import { settingsRouter } from './routes/settings.js';
import { entityScopeMiddleware } from './lib/entity-scope.js';
import { publicRouter } from './routes/public.js';
import { brevoHookRouter } from './routes/campaigns.js';
import { worksiteReportsRouter, reportsRouter } from './routes/reports.js';
import { worksiteTasksRouter, tasksRouter, worksitePhasesRouter, phasesRouter } from './routes/tasks.js';
import { materielRouter } from './routes/materiel.js';
import { stockRouter } from './routes/stock.js';
import { stockOrdersRouter } from './routes/stock-orders.js';
import { purchasingRouter } from './routes/purchasing.js';
import { assistantRouter } from './routes/assistant.js';
import { cdcRouter } from './routes/cdc.js';
import { quoteToolsRouter } from './routes/quote-tools.js';
import { purchaseListsRouter, publicPurchaseListRouter } from './routes/purchase-lists.js';
import { quoteSignRouter, publicSignRouter } from './routes/quote-sign.js';
import { geocodeRouter } from './routes/geocode.js';
import { usersRouter } from './routes/users.js';
import { pushRouter } from './routes/push.js';
import { gifsRouter } from './routes/gifs.js';
import { moderationRouter } from './routes/moderation.js';
import { journalRouter } from './routes/journal.js';
import { activityLog } from './lib/activity-log.js';
import { claudeMcpRouter } from './routes/claude-mcp.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // un seul relais (nginx) : req.ip = vraie adresse du visiteur, X-Forwarded-For falsifié ignoré
  app.disable('x-powered-by');
  app.use(cors({ origin: env.corsOrigins.includes('*') ? true : env.corsOrigins }));
  app.use(express.json({ limit: '2mb' }));
  morgan.token('safeurl', (req) => String((req as express.Request).originalUrl).replace(/\/mcp\/[^/?\s]+/, '/mcp/***').replace(/\/(sign|public|listes?|purchase-lists)\/([A-Za-z0-9_-]{16,})/g, '/$1/***'));
  if (process.env.NODE_ENV !== 'test') app.use(morgan(':method :safeurl :status :response-time ms'));
  app.use(attachUser);
  app.use(activityLog); // journal « qui fait quoi » (voir lib/activity-log.ts)
  app.use(entityScopeMiddleware); // comptes limités à une entité : liste blanche de routes + filtrage des données (voir lib/entity-scope.ts)

  app.get('/health', (_req, res) => res.json({ ok: true, service: 'jjd-api' }));
  // copies de mails et pièces jointes : seulement par les routes authentifiées (le chemin est décodé : « %5Fprivate » ne contourne pas)
  app.use('/uploads', (req, res, next) => {
    let p = req.path;
    try { p = decodeURIComponent(p); } catch { return res.status(400).end(); }
    if (/(^|\/)_private(\/|$)/i.test(p) || p.includes('..')) return res.status(404).end();
    next();
  });
  app.use('/uploads', express.static(UPLOADS_DIR, {
    maxAge: '7d', dotfiles: 'deny', index: false,
    setHeaders: (res, filePath) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // un fichier actif (page web, SVG, script) ne doit jamais s'exécuter sur notre site : téléchargement forcé + bac à sable
      if (/\.(html?|xhtml|svg|xml|js|mjs|php)$/i.test(filePath)) {
        res.setHeader('Content-Disposition', 'attachment');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      }
    },
  }));

  app.use('/api/auth', authRouter);
  app.use('/api/public', publicRouter);
  app.use('/api/brevo-webhook', brevoHookRouter); // événements Brevo (livré, rejeté, ouvert…), protégé par un jeton dans l'adresse
  app.use('/api/client-errors', clientErrorsRouter);
  app.use('/api/portal', portalRouter);
  app.use('/api/worksites/:worksiteId/thread', threadRouter);
  app.use('/api/worksites/:worksiteId/files', worksiteFilesRouter);
  app.use('/api/worksites/:worksiteId/mails', worksiteMailsRouter);
  app.use('/api/messagerie', messagerieRouter);
  app.use('/api/messagerie/moderation', moderationRouter);
  app.use('/api/translate', translateRouter);
  app.use('/api/gps', gpsRouter);
  app.use('/api/push', pushRouter);
  app.use('/api/gifs', gifsRouter);
  app.use('/api/worksites/:worksiteId/reports', worksiteReportsRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/worksites/:worksiteId/phases', worksitePhasesRouter);
  app.use('/api/phases', phasesRouter);
  app.use('/api/worksites/:worksiteId/tasks', worksiteTasksRouter);
  app.use('/api/tasks', tasksRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/worksites', worksitesRouter);
  app.use('/api/contacts', contactsRouter);
  app.use('/api/buildings', buildingsRouter);
  app.use('/api/people', peopleRouter);
  app.use('/api/crm', crmRouter);
  app.use('/api/prospects', prospectsRouter);
  app.use('/api/campaigns', campaignsRouter);
  app.use('/api/mail-suggestions', mailSuggestionsRouter);
  app.use('/api/finance/expenses', expensesRouter);
  app.use('/api/finance/cards', cardsRouter);
  app.use('/api/finance', financeRouter);
  app.use('/api/ponto', pontoRouter);
  app.use('/api/documents', documentsRouter);
  app.use('/api/progress', progressRouter);
  app.use('/api/reminders', remindersRouter);
  app.use('/api/pv', pvRouter);
  app.use('/api/price-items', priceItemsRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/planning', planningRouter);
  app.use('/api/teams', teamsRouter);
  app.use('/api/vehicles', vehiclesRouter);
  app.use('/api/equipment', equipmentRouter);
  app.use('/api/consumables', consumablesRouter);
  app.use('/api/absences', absencesRouter);
  app.use('/api/timesheet', timesheetRouter);
  app.use('/api/statements', statementsRouter);
  app.use('/api/meta', metaRouter);
  app.use('/api/imports', importsRouter);
  app.use('/api/materiel', materielRouter);
  app.use('/api/stock', stockRouter);
  app.use('/api/stock-orders', stockOrdersRouter);
  app.use('/api/purchasing', purchasingRouter);
  app.use('/api/assistant', assistantRouter);
  app.use('/api/cdc', cdcRouter);
  app.use('/api/quote-tools', quoteToolsRouter);
  app.use('/api/purchase-lists', purchaseListsRouter);
  app.use('/api/public/purchase-list', publicPurchaseListRouter);
  app.use('/api/quote-sign', quoteSignRouter);
  app.use('/api/public/sign', publicSignRouter);
  app.use('/api/geocode', geocodeRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/journal', journalRouter);
  app.use('/mcp', claudeMcpRouter); // connecteur Claude (voir routes/claude-mcp.ts)

  app.use(errorMiddleware);
  return app;
}
