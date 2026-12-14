/**
 * Éditeur de mails « à blocs » (façon Mailchimp) : titres, texte mis en forme, images, boutons, colonnes, séparateurs,
 * espaces et HTML libre. Ce module définit les blocs, les nettoie (aucun script, aucun attribut d'événement), les
 * convertit depuis l'ancien formulaire et les rend en HTML d'e-mail (tableaux + styles en ligne, compatible Outlook).
 */
import sanitizeHtml from 'sanitize-html';
import { z } from 'zod';

export type Align = 'left' | 'center' | 'right';
const align = z.enum(['left', 'center', 'right']).optional();
const color = z.string().regex(/^#[0-9a-f]{3,8}$/i).optional();
const url = z.string().max(2000);

const col = z.object({ src: url.optional().default(''), alt: z.string().max(300).optional().default(''), href: url.optional().default(''), html: z.string().max(20000).default('') });

export const blockSchema = z.discriminatedUnion('type', [
  z.object({ id: z.string().max(40), type: z.literal('heading'), text: z.string().max(500), size: z.enum(['xl', 'l', 'm']).optional(), align, color }),
  z.object({ id: z.string().max(40), type: z.literal('text'), html: z.string().max(30000), align }),
  z.object({ id: z.string().max(40), type: z.literal('image'), src: url, alt: z.string().max(300).default(''), width: z.number().min(10).max(100).default(100), align, href: url.optional() }),
  z.object({ id: z.string().max(40), type: z.literal('button'), label: z.string().max(150), url, align, color }),
  z.object({ id: z.string().max(40), type: z.literal('divider') }),
  z.object({ id: z.string().max(40), type: z.literal('spacer'), height: z.number().min(4).max(120).default(24) }),
  z.object({ id: z.string().max(40), type: z.literal('columns'), left: col, right: col }),
  z.object({ id: z.string().max(40), type: z.literal('html'), html: z.string().max(60000) }),
]);
export type Block = z.infer<typeof blockSchema>;
export const designSchema = z.object({ bg: color, accent: color, header: z.boolean().optional(), headerImage: url.optional() });
export type Design = z.infer<typeof designSchema>;
export const DEFAULT_DESIGN = { bg: '#f2f4f1', accent: '#174c39', header: true } as const;

/* ------------------------------------------------------------------ nettoyage */

const SAFE_SCHEMES = ['http', 'https', 'mailto', 'tel'];
// texte mis en forme : ce que la barre d'outils produit (gras, italique, souligné, liens, listes, couleur)
const RICH: sanitizeHtml.IOptions = {
  allowedTags: ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 'a', 'ul', 'ol', 'li', 'span', 'div', 'h2', 'h3'],
  allowedAttributes: { a: ['href', 'target'], span: ['style'], p: ['style'], div: ['style'], li: ['style'] },
  allowedStyles: { '*': { color: [/^#[0-9a-f]{3,8}$/i, /^rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)$/], 'text-align': [/^(left|right|center|justify)$/], 'font-weight': [/^(bold|normal|[1-9]00)$/], 'font-size': [/^\d{1,2}px$/] } },
  allowedSchemes: SAFE_SCHEMES, allowProtocolRelative: false,
  transformTags: { a: (tag, attribs) => ({ tagName: 'a', attribs: { ...attribs, target: '_blank' } }) },
};
// bloc HTML libre : tableaux, images, styles en ligne… mais jamais de script, d'iframe, de formulaire ni d'événement
const FREE: sanitizeHtml.IOptions = {
  allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img', 'span', 'div', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'center', 'font', 'h1', 'h2', 'h3', 'h4', 'hr', 'u', 's', 'small', 'sup', 'sub'],
  allowedAttributes: { '*': ['style', 'align', 'valign', 'width', 'height', 'bgcolor', 'class', 'role', 'dir', 'lang', 'title'], a: ['href', 'target', 'name'], img: ['src', 'alt', 'width', 'height', 'style', 'border'], table: ['cellpadding', 'cellspacing', 'border', 'width', 'style', 'align', 'bgcolor', 'role'], td: ['colspan', 'rowspan', 'style', 'width', 'align', 'valign', 'bgcolor'], th: ['colspan', 'rowspan', 'style', 'width', 'align', 'valign', 'bgcolor'], font: ['color', 'face', 'size'] },
  allowedSchemes: SAFE_SCHEMES, allowedSchemesByTag: { img: ['http', 'https'] }, allowProtocolRelative: false,
  allowVulnerableTags: false,
};
const cleanUrl = (u: string | undefined) => {
  const v = (u ?? '').trim();
  if (!v) return '';
  if (/^\{\{\s*[a-z_]+\s*\}\}$/i.test(v)) return v; // une variable de lien
  return /^(https?:\/\/|mailto:|tel:)/i.test(v) ? v : '';
};
const cleanImg = (u: string | undefined) => { const v = (u ?? '').trim(); return /^https?:\/\//i.test(v) ? v : ''; };

export const sanitizeRich = (html: string) => sanitizeHtml(html, RICH);
export const sanitizeFree = (html: string) => sanitizeHtml(html, FREE);

/** Nettoie une liste de blocs avant de l'enregistrer (et avant tout rendu). */
export function sanitizeBlocks(blocks: Block[]): Block[] {
  return blocks.map((b): Block => {
    switch (b.type) {
      case 'text': return { ...b, html: sanitizeRich(b.html) };
      case 'html': return { ...b, html: sanitizeFree(b.html) };
      case 'image': return { ...b, src: cleanImg(b.src), href: cleanUrl(b.href) || undefined };
      case 'button': return { ...b, url: /^\s*(javascript|data|vbscript):/i.test(b.url) ? '' : b.url.trim() }; // un lien incomplet reste (signalé par les contrôles)
      case 'columns': return { ...b, left: { ...b.left, src: cleanImg(b.left.src), href: cleanUrl(b.left.href), html: sanitizeRich(b.left.html) }, right: { ...b.right, src: cleanImg(b.right.src), href: cleanUrl(b.right.href), html: sanitizeRich(b.right.html) } };
      default: return b;
    }
  });
}

/* ------------------------------------------------------------------ conversion depuis l'ancien formulaire */

const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
let seq = 0;
export const newId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Le contenu « formulaire » (titre, paragraphes, puces, bouton…) devient une suite de blocs modifiables. */
export function contentToBlocks(c: { heading: string; intro: string; paragraphs: string[]; bullets: string[]; ctaLabel: string; ctaUrl: string; closing: string }): Block[] {
  const out: Block[] = [];
  if (c.heading.trim()) out.push({ id: newId(), type: 'heading', text: c.heading, size: 'l' });
  const paras = [c.intro, ...c.paragraphs].filter((p) => p.trim());
  if (paras.length) out.push({ id: newId(), type: 'text', html: paras.map((p) => `<p>${escText(p)}</p>`).join('') });
  const bullets = c.bullets.filter((b) => b.trim());
  if (bullets.length) out.push({ id: newId(), type: 'text', html: `<ul>${bullets.map((b) => `<li>${escText(b)}</li>`).join('')}</ul>` });
  if (c.ctaLabel.trim() && c.ctaUrl.trim()) out.push({ id: newId(), type: 'button', label: c.ctaLabel, url: c.ctaUrl, align: 'left' });
  const end = [c.closing, '{{commercial_nom}}'].filter((p) => p.trim());
  out.push({ id: newId(), type: 'text', html: end.map((p) => `<p>${escText(p)}</p>`).join('') });
  return out;
}

/* ------------------------------------------------------------------ rendu e-mail */

const FONT = 'font-family:Arial,Helvetica,sans-serif';
const INK = '#1f2d27';
const al = (a?: Align) => a ?? 'left';

/** Styles en ligne sur le HTML du texte (les messageries ignorent les feuilles de style). */
function inlineRich(html: string, accent: string, alignment?: Align) {
  const ta = alignment && alignment !== 'left' ? `text-align:${alignment};` : '';
  return html
    .replace(/<p(\s+style="([^"]*)")?>/g, (_m, _s, st = '') => `<p style="margin:0 0 14px;${FONT};font-size:15px;line-height:1.6;color:${INK};${ta}${st}">`)
    .replace(/<div(\s+style="([^"]*)")?>/g, (_m, _s, st = '') => `<div style="${FONT};font-size:15px;line-height:1.6;color:${INK};${ta}${st}">`)
    .replace(/<ul>/g, `<ul style="margin:0 0 16px;padding-left:22px;${ta}">`).replace(/<ol>/g, `<ol style="margin:0 0 16px;padding-left:22px;${ta}">`)
    .replace(/<li(\s+style="([^"]*)")?>/g, (_m, _s, st = '') => `<li style="margin:0 0 8px;${FONT};font-size:15px;line-height:1.55;color:${INK};${st}">`)
    .replace(/<h2>/g, `<h2 style="margin:0 0 12px;${FONT};font-size:19px;line-height:1.3;color:${accent};${ta}">`)
    .replace(/<h3>/g, `<h3 style="margin:0 0 10px;${FONT};font-size:16px;line-height:1.3;color:${accent};${ta}">`)
    .replace(/<a /g, `<a style="color:${accent};text-decoration:underline" `);
}
/** Texte « nu » (pas dans un <p>) : on l'enveloppe pour garder la typographie du mail. */
function wrapLoose(html: string) {
  return /^\s*<(p|ul|ol|div|h2|h3)\b/i.test(html) ? html : `<div>${html}</div>`;
}

/**
 * Rend les blocs (déjà nettoyés). `fill` remplace les variables : `fill(t, true)` pour du HTML (valeurs échappées),
 * `fill(t, false)` pour un attribut ou un texte qui sera échappé ensuite.
 */
export function renderBlocks(blocks: Block[], design: Design | undefined, fill: (t: string, html: boolean) => string) {
  const accent = design?.accent ?? DEFAULT_DESIGN.accent;
  const rows: string[] = [];
  const pad = (inner: string, extra = '') => `<tr><td style="padding:0 28px;${extra}">${inner}</td></tr>`;
  for (const b of sanitizeBlocks(blocks)) {
    switch (b.type) {
      case 'heading': {
        const size = b.size === 'xl' ? 28 : b.size === 'm' ? 18 : 22;
        rows.push(pad(`<h1 style="margin:0 0 16px;${FONT};font-size:${size}px;line-height:1.3;color:${b.color ?? accent};text-align:${al(b.align)}">${escText(fill(b.text, false))}</h1>`));
        break;
      }
      case 'text': rows.push(pad(inlineRich(wrapLoose(fill(b.html, true).replace(/ +,/g, ',')), accent, b.align))); break; // « Bonjour {{prenom}}, » sans prénom → « Bonjour, »
      case 'image': {
        if (!b.src) break;
        const w = Math.round((544 * (b.width ?? 100)) / 100);
        let img = `<img src="${escText(b.src)}" alt="${escText(fill(b.alt ?? '', false))}" width="${w}" style="display:block;width:100%;max-width:${w}px;height:auto;border:0;border-radius:6px${b.align === 'center' ? ';margin:0 auto' : b.align === 'right' ? ';margin-left:auto' : ''}">`;
        const href = b.href ? cleanUrl(fill(b.href, false)) : '';
        if (href) img = `<a href="${escText(href)}" target="_blank">${img}</a>`;
        rows.push(pad(`<div style="margin:0 0 16px;text-align:${al(b.align)}">${img}</div>`));
        break;
      }
      case 'button': {
        const href = cleanUrl(fill(b.url, false)), label = fill(b.label, false);
        if (!href || !label) break;
        const bg = b.color ?? accent;
        const table = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 20px${b.align === 'center' ? ' auto' : b.align === 'right' ? ' 0 20px auto' : ''}"><tr><td style="background:${bg};border-radius:8px"><a href="${escText(href)}" target="_blank" style="display:inline-block;padding:13px 22px;${FONT};font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none">${escText(label)}</a></td></tr></table>`;
        rows.push(pad(b.align === 'center' ? `<div style="text-align:center">${table}</div>` : table));
        break;
      }
      case 'divider': rows.push(pad('<div style="border-top:1px solid #e3e8e4;margin:6px 0 20px;font-size:0;line-height:0">&nbsp;</div>')); break;
      case 'spacer': rows.push(`<tr><td style="height:${b.height}px;font-size:0;line-height:0">&nbsp;</td></tr>`); break;
      case 'columns': {
        const cell = (c: typeof b.left) => {
          let img = c.src ? `<img src="${escText(c.src)}" alt="${escText(fill(c.alt ?? '', false))}" width="262" style="display:block;width:100%;max-width:262px;height:auto;border:0;border-radius:6px;margin:0 0 12px">` : '';
          if (img && c.href) img = `<a href="${escText(fill(c.href, false))}" target="_blank">${img}</a>`;
          return `${img}${c.html.trim() ? inlineRich(wrapLoose(fill(c.html, true)), accent) : ''}`;
        };
        // deux colonnes qui s'empilent sur téléphone (inline-block à 50 %)
        rows.push(pad(`<div style="font-size:0;margin:0 0 6px">
<div style="display:inline-block;vertical-align:top;width:100%;max-width:272px;font-size:15px"><div style="padding:0 10px 10px 0">${cell(b.left)}</div></div><div style="display:inline-block;vertical-align:top;width:100%;max-width:272px;font-size:15px"><div style="padding:0 0 10px 10px">${cell(b.right)}</div></div></div>`));
        break;
      }
      case 'html': rows.push(pad(`<div style="margin:0 0 14px;${FONT};font-size:15px;line-height:1.6;color:${INK}">${sanitizeFree(fill(b.html, true))}</div>`)); break;
    }
  }
  return rows.join('\n');
}

/** Version texte (sans images) pour les messageries qui n'affichent pas le HTML. */
export function blocksText(blocks: Block[], fill: (t: string, html: boolean) => string) {
  const toText = (html: string) => sanitizeHtml(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h2|h3)>/gi, '\n\n').replace(/<li[^>]*>/gi, '- ').replace(/<\/li>/gi, '\n')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, '$2 ($1)'), { allowedTags: [], allowedAttributes: {} })
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/ +,/g, ',').trim();
  const out: string[] = [];
  for (const b of sanitizeBlocks(blocks)) {
    if (b.type === 'heading') out.push(fill(b.text, false).toUpperCase());
    else if (b.type === 'text') out.push(toText(fill(b.html, false)));
    else if (b.type === 'button' && b.label && b.url) out.push(`${fill(b.label, false)} : ${fill(b.url, false)}`);
    else if (b.type === 'columns') out.push([b.left.html, b.right.html].map((h) => toText(fill(h, false))).filter(Boolean).join('\n\n'));
    else if (b.type === 'html') out.push(toText(fill(b.html, false)));
    else if (b.type === 'divider') out.push('—');
  }
  return out.filter(Boolean).join('\n\n');
}

/** Tout le texte d'un mail à blocs (pour chercher les variables inconnues, mesurer s'il est vide…). */
export function blocksAllText(blocks: Block[]) {
  return blocks.map((b) => {
    switch (b.type) {
      case 'heading': return b.text;
      case 'text': case 'html': return b.html;
      case 'image': return `${b.alt} ${b.href ?? ''}`;
      case 'button': return `${b.label} ${b.url}`;
      case 'columns': return `${b.left.html} ${b.right.html} ${b.left.alt} ${b.right.alt} ${b.left.href} ${b.right.href}`;
      default: return '';
    }
  }).join(' ');
}
