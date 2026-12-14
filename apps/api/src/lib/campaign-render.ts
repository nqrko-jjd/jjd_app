/**
 * Contenu d'une campagne : modèles JJD (FR / NL / EN), variables de personnalisation avec valeurs de repli, rendu
 * HTML pour e-mail (tableaux, styles en ligne, texte alternatif) + version texte brut, et contrôles avant validation.
 * Le rendu est local : aucun appel à un prestataire d'envoi. Le lien de désinscription n'existe pas encore (il sera
 * généré par le lot « envoi ») : l'aperçu le montre comme tel.
 */
import { renderBlocks, blocksText, blocksAllText, sanitizeBlocks, DEFAULT_DESIGN, type Block, type Design } from './mail-blocks.js';

export type Lang = 'fr' | 'nl' | 'en';
export interface LangContent {
  subject: string; preheader: string; heading: string; intro: string;
  paragraphs: string[]; bullets: string[]; ctaLabel: string; ctaUrl: string; closing: string;
  /** éditeur à blocs : quand il est présent, c'est lui qui fait le corps du mail (les champs ci-dessus servent de repli) */
  blocks?: Block[]; design?: Design;
}
export type CampaignContent = Partial<Record<Lang, LangContent>>;

export interface RenderContext {
  firstName?: string | null; lastName?: string | null; civility?: string | null; company?: string | null;
  senderName?: string | null; salesName?: string | null; salesPhone?: string | null; salesEmail?: string | null;
  bookingUrl?: string | null; demoUrl?: string | null; unsubscribeUrl?: string | null;
}

/** Variables disponibles, avec leur valeur de repli par langue (le destinataire ne voit jamais « {{…}} »). */
export const VARIABLES: { key: string; label: string; from: (c: RenderContext) => string | null | undefined; fallback: Record<Lang, string> }[] = [
  { key: 'prenom', label: 'Prénom du contact', from: (c) => c.firstName, fallback: { fr: '', nl: '', en: '' } },
  { key: 'nom', label: 'Nom du contact', from: (c) => c.lastName, fallback: { fr: '', nl: '', en: '' } },
  { key: 'civilite', label: 'Civilité', from: (c) => c.civility, fallback: { fr: '', nl: '', en: '' } },
  { key: 'societe', label: 'Nom de l’entreprise', from: (c) => c.company, fallback: { fr: 'votre société', nl: 'uw organisatie', en: 'your company' } },
  { key: 'commercial_nom', label: 'Nom du commercial', from: (c) => c.salesName, fallback: { fr: 'L’équipe JJD Consult', nl: 'Het team van JJD Consult', en: 'The JJD Consult team' } },
  { key: 'commercial_tel', label: 'Téléphone du commercial', from: (c) => c.salesPhone, fallback: { fr: '+32 2 887 92 39', nl: '+32 2 887 92 39', en: '+32 2 887 92 39' } },
  { key: 'commercial_email', label: 'E-mail du commercial', from: (c) => c.salesEmail, fallback: { fr: 'commercial@jjd-consult.be', nl: 'commercial@jjd-consult.be', en: 'commercial@jjd-consult.be' } },
  { key: 'lien_rdv', label: 'Lien de prise de rendez-vous', from: (c) => c.bookingUrl, fallback: { fr: 'mailto:commercial@jjd-consult.be?subject=Rendez-vous', nl: 'mailto:commercial@jjd-consult.be?subject=Afspraak', en: 'mailto:commercial@jjd-consult.be?subject=Meeting' } },
  { key: 'lien_demo', label: 'Lien du portail de démonstration', from: (c) => c.demoUrl, fallback: { fr: 'https://demo.jjd-consult.be/portail', nl: 'https://demo.jjd-consult.be/portail', en: 'https://demo.jjd-consult.be/portail' } },
  { key: 'lien_desinscription', label: 'Lien de désinscription', from: (c) => c.unsubscribeUrl, fallback: { fr: '#desinscription-generee-a-l-envoi', nl: '#desinscription-generee-a-l-envoi', en: '#desinscription-generee-a-l-envoi' } },
];
const VAR_KEYS = new Set(VARIABLES.map((v) => v.key));

/** Remplace les variables ; rend aussi celles qui ont pris leur valeur de repli et celles qui n'existent pas. */
export function fillVariables(text: string, lang: Lang, ctx: RenderContext, escapeValues = false) {
  const usedFallback = new Set<string>(); const unknown = new Set<string>();
  const out = text.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_m, k: string) => {
    const key = k.toLowerCase();
    const v = VARIABLES.find((x) => x.key === key);
    if (!v) { unknown.add(key); return ''; }
    const val = v.from(ctx)?.trim();
    const out = val || v.fallback[lang];
    if (!val) usedFallback.add(key);
    return escapeValues ? out.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') : out;
  });
  // filet : aucune accolade de variable ne doit rester dans ce que reçoit le destinataire
  return { text: out.replace(/\{\{[^}]*\}\}/g, ''), usedFallback: [...usedFallback], unknown: [...unknown] };
}

/* ---------------------------------------------------------------- modèles */

/**
 * Modèle « Présentation JJD — syndics », repris du mailing réellement envoyé aux syndics le 02/11/2026 (faits : 20 ans
 * d'expérience, une vingtaine de copropriétés à Bruxelles et dans le Brabant wallon, équipes basées à Ruisbroek…).
 * Le néerlandais et l'anglais sont des traductions à faire relire avant tout envoi.
 */
export const TEMPLATES: Record<string, { label: string; content: Record<Lang, LangContent> }> = {
  vierge: {
    label: 'Mail vierge (à rédiger)',
    content: {
      fr: { subject: '', preheader: '', heading: '', intro: 'Bonjour {{prenom}},', paragraphs: [''], bullets: [], ctaLabel: '', ctaUrl: '', closing: 'Bien à vous,' },
      nl: { subject: '', preheader: '', heading: '', intro: 'Beste {{prenom}},', paragraphs: [''], bullets: [], ctaLabel: '', ctaUrl: '', closing: 'Met vriendelijke groeten,' },
      en: { subject: '', preheader: '', heading: '', intro: 'Dear {{prenom}},', paragraphs: [''], bullets: [], ctaLabel: '', ctaUrl: '', closing: 'Kind regards,' },
    },
  },
  syndics_presentation: {
    label: 'Syndics — Présentation JJD et portail démo',
    content: {
      fr: {
        subject: 'JJD Consult — Votre partenaire technique en copropriété',
        preheader: 'Urgences, entretien des parties communes et rénovation : un seul interlocuteur pour vos immeubles.',
        heading: 'Vous gérez vos copropriétés. Nous prenons en charge leur technique.',
        intro: 'Bonjour {{prenom}},',
        paragraphs: [
          'Vous recherchez un partenaire capable de prendre en charge les interventions techniques de {{societe}} avec réactivité, sérieux et transparence ?',
          'JJD Consult accompagne les syndics dans la gestion et l’entretien de leurs copropriétés : entreprise familiale forte de 20 ans d’expérience, nous intervenons aujourd’hui dans plus d’une vingtaine de copropriétés à Bruxelles et dans le Brabant wallon.',
          'Basées à Ruisbroek, nos équipes prennent en charge :',
        ],
        bullets: [
          'Les interventions urgentes : fuites, infiltrations, dégâts des eaux et pannes électriques, pour sécuriser les lieux et limiter les dommages.',
          'L’entretien et les réparations des parties communes : plomberie, électricité, égouttage, peinture, menuiserie et entretien général.',
          'Les travaux de rénovation : terrasses et balcons, colonnes d’évacuation, toitures, façades et espaces communs, y compris en immeuble occupé.',
          'Des devis détaillés prêts pour l’assemblée générale, ou des interventions en régie à un tarif horaire convenu à l’avance.',
          'Un interlocuteur unique, des rapports d’intervention datés, illustrés et signés sur place, et un espace client en ligne par immeuble (photos, rapports, devis à valider, planning).',
        ],
        ctaLabel: 'Découvrir le portail de démonstration',
        ctaUrl: '{{lien_demo}}',
        closing: 'Nous serions ravis de vous rencontrer pour vous présenter notre approche et échanger sur les besoins de votre portefeuille d’immeubles. Et si nous commencions par une première intervention ? Répondez simplement à ce message ou appelez-nous au {{commercial_tel}}.',
      },
      nl: {
        subject: 'JJD Consult — Uw technische partner voor mede-eigendommen',
        preheader: 'Dringende interventies, onderhoud van gemeenschappelijke delen en renovatie: één aanspreekpunt voor uw gebouwen.',
        heading: 'U beheert uw mede-eigendommen. Wij nemen de techniek voor onze rekening.',
        intro: 'Beste {{prenom}},',
        paragraphs: [
          'Zoekt u een partner die de technische interventies van {{societe}} snel, betrouwbaar en transparant opvolgt?',
          'JJD Consult ondersteunt syndici bij het beheer en onderhoud van hun mede-eigendommen: als familiebedrijf met 20 jaar ervaring zijn we vandaag actief in meer dan twintig mede-eigendommen in Brussel en Waals-Brabant.',
          'Vanuit Ruisbroek nemen onze ploegen het volgende op zich:',
        ],
        bullets: [
          'Dringende interventies: lekken, infiltraties, waterschade en elektrische pannes, om de plaats te beveiligen en de schade te beperken.',
          'Onderhoud en herstellingen van de gemeenschappelijke delen: sanitair, elektriciteit, riolering, schilderwerk, schrijnwerk en algemeen onderhoud.',
          'Renovatiewerken: terrassen en balkons, afvoerkolommen, daken, gevels en gemeenschappelijke ruimtes, ook in bewoonde gebouwen.',
          'Gedetailleerde offertes klaar voor de algemene vergadering, of interventies in regie tegen een vooraf afgesproken uurtarief.',
          'Eén aanspreekpunt, gedateerde interventierapporten met foto’s en handtekening ter plaatse, en een online klantenruimte per gebouw.',
        ],
        ctaLabel: 'Bekijk het demonstratieportaal',
        ctaUrl: '{{lien_demo}}',
        closing: 'Graag stellen we onze aanpak voor tijdens een ontmoeting. Zullen we beginnen met een eerste interventie? Antwoord gewoon op deze e-mail of bel ons op {{commercial_tel}}.',
      },
      en: {
        subject: 'JJD Consult — Your technical partner for co-owned buildings',
        preheader: 'Emergencies, common-area maintenance and renovation: one point of contact for your buildings.',
        heading: 'You manage your buildings. We take care of their technical side.',
        intro: 'Hello {{prenom}},',
        paragraphs: [
          'Are you looking for a partner who can handle the technical work for {{societe}} quickly, reliably and transparently?',
          'JJD Consult supports property managers with the upkeep of their buildings: a family business with 20 years of experience, we currently work in more than twenty co-owned buildings in Brussels and Walloon Brabant.',
          'From our base in Ruisbroek, our teams handle:',
        ],
        bullets: [
          'Emergencies: leaks, infiltrations, water damage and electrical failures, to make the premises safe and limit the damage.',
          'Maintenance and repairs of common areas: plumbing, electrical, drainage, painting, joinery and general upkeep.',
          'Renovation work: terraces and balconies, drainage stacks, roofs, façades and common areas, including in occupied buildings.',
          'Detailed quotes ready for the general meeting, or time-and-materials work at an hourly rate agreed in advance.',
          'A single point of contact, dated intervention reports with photos signed on site, and an online client area per building.',
        ],
        ctaLabel: 'See the demo portal',
        ctaUrl: '{{lien_demo}}',
        closing: 'We would be glad to meet you and present our approach. Why not start with a first job? Simply reply to this email or call us on {{commercial_tel}}.',
      },
    },
  },
};

/* ---------------------------------------------------------------- rendu */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const FOOTER: Record<Lang, { legal: string; unsub: string; why: string }> = {
  fr: { legal: 'JJD Consult SRL · Gieterijstraat 49, 1601 Ruisbroek · +32 2 887 92 39 · info@jjd-consult.be', unsub: 'Se désinscrire', why: 'Vous recevez ce message en tant que professionnel de la gestion immobilière.' },
  nl: { legal: 'JJD Consult SRL · Gieterijstraat 49, 1601 Ruisbroek · +32 2 887 92 39 · info@jjd-consult.be', unsub: 'Uitschrijven', why: 'U ontvangt dit bericht als professional in vastgoedbeheer.' },
  en: { legal: 'JJD Consult SRL · Gieterijstraat 49, 1601 Ruisbroek · +32 2 887 92 39 · info@jjd-consult.be', unsub: 'Unsubscribe', why: 'You are receiving this message as a property-management professional.' },
};

export interface Rendered { subject: string; preheader: string; html: string; text: string; usedFallback: string[]; unknown: string[] }

export function renderEmail(c: LangContent, lang: Lang, ctx: RenderContext): Rendered {
  const used = new Set<string>(); const unknown = new Set<string>();
  const f = (t: string, html = false) => { const r = fillVariables(t, lang, ctx, html); r.usedFallback.forEach((k) => used.add(k)); r.unknown.forEach((k) => unknown.add(k)); return r.text; };
  const blocks = c.blocks?.length ? c.blocks : null;
  const design = { ...DEFAULT_DESIGN, ...(c.design ?? {}) };
  // « Bonjour {{prenom}}, » sans prénom → « Bonjour, »
  const intro = f(c.intro).replace(/\s+,/g, ',').replace(/\s{2,}/g, ' ').trim();
  const subject = f(c.subject), preheader = f(c.preheader), heading = f(c.heading), closing = f(c.closing);
  const paragraphs = c.paragraphs.map((x) => f(x)).filter(Boolean), bullets = c.bullets.map((x) => f(x)).filter(Boolean);
  const ctaUrl = f(c.ctaUrl), ctaLabel = f(c.ctaLabel);
  const unsubUrl = f('{{lien_desinscription}}');
  const foot = FOOTER[lang];
  const sign = f('{{commercial_nom}}');
  const P = (t: string) => `<p style="margin:0 0 14px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1f2d27">${esc(t)}</p>`;
  const header = design.header === false ? '' : design.headerImage
    ? `<tr><td style="padding:0"><img src="${esc(design.headerImage)}" alt="JJD Consult" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0"></td></tr>`
    : `<tr><td style="background:${design.accent};padding:22px 28px;font-family:Arial,Helvetica,sans-serif;color:#ffffff">
<div style="font-size:20px;font-weight:bold;letter-spacing:0.5px">JJD CONSULT</div>
<div style="font-size:12px;color:#cfe0d6;margin-top:4px">Maintenance · Facility Management · Rénovation</div></td></tr>`;
  const body = blocks
    ? `<tr><td style="height:28px;font-size:0;line-height:0">&nbsp;</td></tr>\n${renderBlocks(blocks, design, f)}\n<tr><td style="height:8px;font-size:0;line-height:0">&nbsp;</td></tr>`
    : `<tr><td style="padding:28px 28px 8px">
<h1 style="margin:0 0 18px;font-family:Arial,Helvetica,sans-serif;font-size:22px;line-height:1.3;color:${design.accent}">${esc(heading)}</h1>
${P(intro)}${paragraphs.map(P).join('')}
${bullets.length ? `<ul style="margin:0 0 16px;padding-left:20px">${bullets.map((b) => `<li style="margin:0 0 8px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1f2d27">${esc(b)}</li>`).join('')}</ul>` : ''}
${ctaLabel && ctaUrl ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 22px"><tr><td style="background:${design.accent};border-radius:8px"><a href="${esc(ctaUrl)}" style="display:inline-block;padding:13px 22px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none">${esc(ctaLabel)}</a></td></tr></table>` : ''}
${P(closing)}${P(sign)}
</td></tr>`;
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${design.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${design.bg}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:10px;overflow:hidden">
${header}
${body}
<tr><td style="padding:18px 28px 24px;border-top:1px solid #e3e8e4;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#6b7a72">
${esc(foot.legal)}<br>${esc(foot.why)} <a href="${esc(unsubUrl)}" style="color:#6b7a72">${esc(foot.unsub)}</a></td></tr>
</table></td></tr></table></body></html>`;
  const text = blocks
    ? [blocksText(blocks, f), '', '—', foot.legal, `${foot.why} ${foot.unsub} : ${unsubUrl}`].join('\n')
    : [heading, '', intro, '', ...paragraphs.flatMap((p) => [p, '']), ...bullets.map((b) => `- ${b}`), '', ctaLabel && ctaUrl ? `${ctaLabel} : ${ctaUrl}` : '', '', closing, '', sign, '', '—', foot.legal, `${foot.why} ${foot.unsub} : ${unsubUrl}`].filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n');
  return { subject, preheader, html, text, usedFallback: [...used], unknown: [...unknown] };
}

/* ---------------------------------------------------------------- contrôles */

export interface Check { level: 'error' | 'warning' | 'info'; field: string; message: string }

export function checkCampaign(x: { name: string; senderName: string; senderEmail: string; replyTo: string | null; languages: Lang[]; content: CampaignContent; eligible: number; byLanguage: Record<string, number>; noAudience?: boolean }): Check[] {
  const out: Check[] = [];
  const E = (field: string, message: string) => out.push({ level: 'error', field, message });
  const W = (field: string, message: string) => out.push({ level: 'warning', field, message });
  if (!x.name.trim()) E('name', 'Donnez un nom à la campagne.');
  if (!x.senderName.trim()) E('senderName', 'Nom d’expéditeur manquant.');
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(x.senderEmail)) E('senderEmail', 'Adresse d’expéditeur invalide.');
  if (x.replyTo && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(x.replyTo)) E('replyTo', 'Adresse de réponse invalide.');
  if (x.noAudience) W('audience', 'Pas encore de destinataires : le mail peut être préparé, l’audience se choisit à l’étape 1.');
  else if (!x.eligible) E('audience', 'Aucun destinataire éligible.');
  for (const [lang, n] of Object.entries(x.byLanguage)) if (n && !x.languages.includes(lang as Lang)) E(`languages.${lang}`, `${n} destinataire${n > 1 ? 's' : ''} en ${lang.toUpperCase()} mais pas de version ${lang.toUpperCase()} : ajoutez-la.`);
  for (const lang of x.languages) {
    const c = x.content[lang];
    const L = lang.toUpperCase();
    if (!c) { E(`content.${lang}`, `Version ${L} vide.`); continue; }
    if (!c.subject.trim()) E(`content.${lang}.subject`, `Objet ${L} manquant.`);
    else if (c.subject.length > 78) W(`content.${lang}.subject`, `Objet ${L} long (${c.subject.length} caractères) : il sera coupé sur téléphone.`);
    if (!c.preheader.trim()) W(`content.${lang}.preheader`, `Pré-en-tête ${L} vide : la messagerie affichera le début du texte.`);
    let all: string;
    if (c.blocks?.length) {
      const bl = sanitizeBlocks(c.blocks);
      const plain = blocksAllText(bl).replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
      if (!plain && !bl.some((b) => b.type === 'image' && b.src)) E(`content.${lang}.body`, `Mail ${L} vide : ajoutez au moins un bloc de texte.`);
      bl.forEach((b, i) => {
        const n = `bloc ${i + 1}`;
        if (b.type === 'button') {
          if (!b.label.trim()) E(`content.${lang}.blocks`, `Bouton ${L} (${n}) sans texte.`);
          if (!b.url.trim()) E(`content.${lang}.blocks`, `Bouton ${L} (${n}) sans lien.`);
          else if (!/^(https?:\/\/|mailto:|tel:|\{\{\s*lien_)/.test(b.url.trim())) E(`content.${lang}.blocks`, `Lien du bouton ${L} (${n}) invalide (https://… ou une variable de lien).`);
        }
        if (b.type === 'image') {
          if (!b.src) E(`content.${lang}.blocks`, `Image ${L} (${n}) sans fichier.`);
          else if (!b.alt.trim()) W(`content.${lang}.blocks`, `Image ${L} (${n}) sans texte alternatif : il s'affiche quand les images sont bloquées.`);
        }
        if (b.type === 'columns') for (const side of [b.left, b.right]) if (side.src && !side.alt.trim()) W(`content.${lang}.blocks`, `Image ${L} (${n}, colonnes) sans texte alternatif.`);
      });
      const imgs = bl.filter((b) => b.type === 'image' || b.type === 'columns').length;
      if (imgs && plain.length < 200) W(`content.${lang}.body`, `Version ${L} surtout faite d'images : beaucoup de messageries les bloquent et ce type de mail est souvent classé en indésirable.`);
      all = [c.subject, c.preheader, blocksAllText(bl)].join(' ');
    } else {
      if (!c.paragraphs.some((p) => p.trim()) && !c.bullets.some((b) => b.trim())) E(`content.${lang}.body`, `Texte ${L} vide.`);
      if (c.ctaLabel.trim() && !c.ctaUrl.trim()) E(`content.${lang}.ctaUrl`, `Bouton ${L} sans lien.`);
      if (c.ctaUrl.trim() && !/^(https?:\/\/|mailto:|\{\{\s*lien_)/.test(c.ctaUrl.trim())) E(`content.${lang}.ctaUrl`, `Lien du bouton ${L} invalide (https://… ou une variable de lien).`);
      all = [c.subject, c.preheader, c.heading, c.intro, ...c.paragraphs, ...c.bullets, c.ctaLabel, c.ctaUrl, c.closing].join(' ');
    }
    for (const m of all.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi)) if (!VAR_KEYS.has(m[1]!.toLowerCase())) E(`content.${lang}`, `Variable inconnue {{${m[1]}}} dans la version ${L}.`);
    if (/\{\{[^}]*$|^[^{]*\}\}/.test(all)) E(`content.${lang}`, `Accolades de variable mal fermées dans la version ${L}.`);
    if (lang !== 'fr') out.push({ level: 'info', field: `content.${lang}`, message: `Version ${L} : traduction à faire relire par un locuteur avant tout envoi.` });
  }
  out.push({ level: 'info', field: 'unsubscribe', message: 'Le lien de désinscription personnel sera généré au moment de l’envoi (lot « envoi », non activé).' });
  return out;
}
