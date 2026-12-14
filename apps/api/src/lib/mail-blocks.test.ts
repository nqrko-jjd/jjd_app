import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeBlocks, contentToBlocks, type Block } from './mail-blocks.js';
import { renderEmail, checkCampaign, TEMPLATES } from './campaign-render.js';

test('blocs : aucun script, événement ni lien javascript ne passe', () => {
  const [t, h, i, b] = sanitizeBlocks([
    { id: '1', type: 'text', html: '<p onclick="x()">Bonjour <script>alert(1)</script><a href="javascript:alert(1)">ici</a> <b>gras</b></p>' },
    { id: '2', type: 'html', html: '<table><tr><td style="color:red">ok</td></tr></table><iframe src="https://x"></iframe><img src="javascript:x" onerror="y">' },
    { id: '3', type: 'image', src: 'javascript:alert(1)', alt: '', width: 100 },
    { id: '4', type: 'button', label: 'Go', url: 'javascript:alert(1)' },
  ] as Block[]) as [Extract<Block, { type: 'text' }>, Extract<Block, { type: 'html' }>, Extract<Block, { type: 'image' }>, Extract<Block, { type: 'button' }>];
  assert.ok(!/script|onclick|javascript/i.test(t.html) && t.html.includes('<b>gras</b>'));
  assert.ok(!/iframe|onerror|javascript/i.test(h.html) && h.html.includes('<td style="color:red">'));
  assert.equal(i.src, '');
  assert.equal(b.url, '');
});

test('blocs : le modèle syndics converti se rend, variables échappées, version texte', () => {
  const fr = { ...TEMPLATES.syndics_presentation!.content.fr };
  const blocks = contentToBlocks(fr);
  assert.ok(blocks.some((b) => b.type === 'button') && blocks.some((b) => b.type === 'heading'));
  const out = renderEmail({ ...fr, blocks }, 'fr', { company: '<b>ACME</b> & Cie', firstName: 'Marc' });
  assert.ok(out.html.includes('Marc'));
  assert.ok(!out.html.includes('<b>ACME</b>'), 'une valeur de variable ne doit jamais injecter du HTML');
  assert.ok(out.text.includes('Marc') && !out.text.includes('<p'));
  const checks = checkCampaign({ name: 'x', senderName: 'JJD', senderEmail: 'commercial@jjd-consult.be', replyTo: null, languages: ['fr'], content: { fr: { ...fr, blocks: [...blocks, { id: 'i', type: 'image', src: '', alt: '', width: 100 }] } }, eligible: 1, byLanguage: { fr: 1 } });
  assert.ok(checks.some((c) => c.level === 'error' && /sans fichier/.test(c.message)));
});
