/**
 * Photos de la démo commerciale (avant / pendant / après, façades des immeubles).
 * Les images ne sont PAS dans le dépôt (il est public) : elles sont déposées à la main sur le serveur de démo dans
 * UPLOADS_DIR/demo-photos (manifest.json + fichiers .webp). Sans ce dossier, la démo se crée simplement sans photo.
 */
import type { PrismaClient } from '@prisma/client';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Lang = 'fr' | 'nl' | 'en';
type Step = 'avant' | 'pendant' | 'apres';
interface Shot { file: string; step: Step; caption: Record<Lang, string> }
interface Manifest { series: Record<string, Shot[]>; covers: string[] }
export interface DemoSite { id: string; template: number; status: string; clientName: string; lang: Lang }

const SERIES: Record<number, string> = { 0: 'salle-de-bain', 2: 'toiture', 3: 'peinture', 4: 'facade', 5: 'renovation', 7: 'terrasse', 9: 'electricite' };
const RANK: Record<Step, number> = { avant: 0, pendant: 1, apres: 2 };
const STEP_LABEL: Record<Lang, Record<Step, string>> = {
  fr: { avant: 'Avant', pendant: 'Pendant', apres: 'Après' },
  nl: { avant: 'Voor', pendant: 'Tijdens', apres: 'Na' },
  en: { avant: 'Before', pendant: 'In progress', apres: 'After' },
};
const CHAT: Record<Lang, [string, string, string]> = {
  fr: ['Bonjour, nous avons ajouté de nouvelles photos du chantier. N’hésitez pas si vous avez une question.', 'Merci, c’est très clair. Les occupants apprécient d’être tenus au courant.', 'Avec plaisir. Nous vous prévenons dès que l’étape suivante est planifiée.'],
  nl: ['Hallo, we hebben nieuwe foto’s van de werf toegevoegd. Laat gerust weten als u een vraag heeft.', 'Bedankt, heel duidelijk. De bewoners waarderen dat ze op de hoogte blijven.', 'Graag gedaan. We verwittigen u zodra de volgende stap gepland is.'],
  en: ['Hello, we have added new photos from the site. Let us know if you have any question.', 'Thank you, very clear. The residents appreciate being kept informed.', 'You are welcome. We will let you know as soon as the next step is scheduled.'],
};
const DONE = ['done', 'to_invoice', 'invoiced', 'closed'];
const RUNNING = ['in_progress', 'on_hold'];
const UPCOMING = ['scheduled', 'to_plan', 'quote_sent'];

export async function addDemoPhotos(prisma: PrismaClient, sites: DemoSite[], team: { id: string; name: string }, buildingIds: string[]) {
  const uploads = process.env.UPLOADS_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'uploads');
  const dir = path.join(uploads, 'demo-photos');
  const file = path.join(dir, 'manifest.json');
  if (!existsSync(file)) { console.log('Pas de photos de démonstration (dossier demo-photos absent).'); return; }
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
  const url = (name: string) => `/uploads/demo-photos/${name}.webp`;
  const present = (name: string) => existsSync(path.join(dir, `${name}.webp`));

  const covers = manifest.covers.filter(present);
  for (const [i, id] of buildingIds.entries()) {
    const cover = covers[i % covers.length];
    if (cover) await prisma.contact.update({ where: { id }, data: { photoUrl: url(cover), photoThumbUrl: url(cover) } });
  }

  const now = Date.now();
  const hoursAgo = (h: number) => new Date(now - h * 3_600_000);
  let count = 0;
  for (const site of sites) {
    const all = [...(manifest.series[SERIES[site.template] ?? ''] ?? [])].filter((s) => present(s.file)).sort((a, b) => RANK[a.step] - RANK[b.step]);
    const shots = DONE.includes(site.status) ? all
      : RUNNING.includes(site.status) ? all.filter((s) => s.step !== 'apres')
      : UPCOMING.includes(site.status) ? all.filter((s) => s.step === 'avant')
      : [];
    if (!shots.length) continue;

    const thread = (await prisma.thread.findFirst({ where: { worksiteId: site.id } })) ?? (await prisma.thread.create({ data: { worksiteId: site.id } }));
    // une photo par jour environ, la plus avancée en dernier (c'est elle qui sert d'image de tête)
    const end = DONE.includes(site.status) ? 12 : 1;
    for (const [i, s] of shots.entries()) {
      await prisma.message.create({
        data: {
          threadId: thread.id, authorId: team.id, authorName: team.name, kind: 'photo', source: 'manual', sharedWithClient: true,
          body: `${STEP_LABEL[site.lang][s.step]} · ${s.caption[site.lang]}`, fileUrl: url(s.file), thumbUrl: url(`${s.file}-t`),
          createdAt: hoursAgo((end + shots.length - 1 - i) * 24 - (i % 5)),
        },
      });
      count++;
    }

    const [hello, reply, follow] = CHAT[site.lang];
    const talk: [string | null, string, string, number][] = [[team.id, team.name, hello, 30], [null, site.clientName, reply, 27], [team.id, team.name, follow, 26]];
    for (const [authorId, authorName, body, ago] of talk) {
      await prisma.message.create({ data: { threadId: thread.id, authorId, authorName, kind: 'text', body, source: 'manual', audience: 'client', createdAt: hoursAgo(ago) } });
    }

    const photos = (list: Shot[]) => list.map((s) => ({ url: url(s.file), thumbUrl: url(`${s.file}-t`), caption: `${STEP_LABEL[site.lang][s.step]} · ${s.caption[site.lang]}` }));
    if (DONE.includes(site.status)) {
      const report = await prisma.worksiteReport.findFirst({ where: { worksiteId: site.id, status: 'signed' } });
      if (report) await prisma.reportPhoto.createMany({ data: photos(shots.slice(-3)).map((p) => ({ ...p, reportId: report.id })) });
    } else if (RUNNING.includes(site.status)) {
      await prisma.worksiteReport.create({
        data: {
          worksiteId: site.id, authorName: team.name, date: hoursAgo(72), status: 'signed', clientName: site.clientName, signedAt: hoursAgo(70),
          workDone: 'Visite d’avancement : travaux conformes au planning.', notes: 'Prochaine visite à convenir.',
          photos: { create: photos(shots.slice(-2)) },
        },
      });
    }
  }
  console.log(`Photos de démonstration : ${count} photos partagées, ${covers.length ? buildingIds.length : 0} immeubles illustrés.`);
}
