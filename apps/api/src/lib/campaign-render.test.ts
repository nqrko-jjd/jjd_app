import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderEmail, fillVariables, checkCampaign, TEMPLATES, type Lang } from './campaign-render.js';

test('aucune variable non remplacée, valeurs de repli', () => {
  for (const lang of ['fr', 'nl', 'en'] as Lang[]) {
    const r = renderEmail(TEMPLATES.syndics_presentation!.content[lang], lang, {});
    assert.ok(!/\{\{|\}\}/.test(r.html + r.text + r.subject), `variables restantes en ${lang}`);
    assert.ok(r.usedFallback.includes('societe'));
    assert.ok(r.html.includes('https://demo.jjd-consult.be/portail'));
  }
  const fr = renderEmail(TEMPLATES.syndics_presentation!.content.fr, 'fr', { firstName: 'Claire', company: 'Syndic Horizon' });
  assert.ok(fr.html.includes('Bonjour Claire,') && fr.html.includes('Syndic Horizon'));
  const none = renderEmail(TEMPLATES.syndics_presentation!.content.fr, 'fr', {});
  assert.ok(none.text.includes('Bonjour,') && none.html.includes('votre société'));
  assert.deepEqual(fillVariables('a {{inconnue}} b', 'fr', {}).unknown, ['inconnue']);
});

test('contrôles avant validation', () => {
  const content = { fr: { ...TEMPLATES.syndics_presentation!.content.fr, subject: '' } };
  const checks = checkCampaign({ name: '', senderName: 'JJD', senderEmail: 'x', replyTo: null, languages: ['fr'], content, eligible: 0, byLanguage: { fr: 2, nl: 1 } });
  const fields = checks.filter((c) => c.level === 'error').map((c) => c.field);
  for (const f of ['name', 'senderEmail', 'languages.nl', 'content.fr.subject']) assert.ok(fields.includes(f), f);
});
