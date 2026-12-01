import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { markOverdueInvoices } from '../src/lib/documents.js';

let server: Server;
let base = '';
let token = '';
let wsId = '';

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  token = (
    await (
      await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'melvina@jjd-consult.be', password: 'jjd' }),
      })
    ).json()
  ).token;
  // repart d'un état propre : purge les brouillons manuels laissés par un run précédent
  await prisma.documentLine.deleteMany({ where: { document: { source: 'manual', number: null } } });
  await prisma.document.deleteMany({ where: { source: 'manual', number: null } });
  await prisma.counter.deleteMany({ where: { name: { startsWith: 'doc:' } } });
  const ws = await prisma.worksite.create({ data: { ref: 'R-DOCTEST', title: 'Doc test', source: 'test' } });
  wsId = ws.id;
});

after(async () => {
  await prisma.ledgerEntry.deleteMany({ where: { worksiteId: wsId } });
  await prisma.document.deleteMany({ where: { source: 'manual', worksiteId: wsId } });
  // scopé par id (pas par source:'test', qui matcherait aussi les chantiers créés
  // par d'autres fichiers de test tournant en parallèle)
  await prisma.worksite.deleteMany({ where: { id: wsId } });
  await prisma.counter.deleteMany({ where: { name: { startsWith: 'doc:' } } });
  server.close();
});

const auth = () => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });

test('dashboard : liens filtrés factures, encaissements et devis', async () => {
  const issuedOn = new Date();
  for (const status of ['paid','overdue','partial','sent','draft']) {
    // "collected" filtre sur paidOn (date de paiement réelle), pas issuedOn — voir le
    // correctif du 2026-09-30 (montant encaissé sous-compté car basé sur la date d'émission).
    await prisma.document.create({data:{kind:'invoice',source:'manual',worksiteId:wsId,status,issuedOn:status==='draft'?null:issuedOn,paidOn:status==='paid'?issuedOn:null,totalHt:100,totalTtc:121}});
  }
  await prisma.document.create({data:{kind:'quote',source:'manual',worksiteId:wsId,status:'sent',totalHt:500}});
  for (const [metric, count] of [['invoiced',4],['collected',1],['overdue',1],['receivable',3],['quotes',1]] as const) {
    const response = await fetch(`${base}/api/documents?worksiteId=${wsId}&dashboard=${metric}`,{headers:auth()});
    assert.equal(response.status,200);
    const result = await response.json();
    assert.equal(result.items.length,count,metric);
  }
});

test('Peppol absent : aucun envoi, verrouillage ou numéro créé', async () => {
  const doc = await prisma.document.create({data:{kind:'invoice',source:'manual',worksiteId:wsId,draftRef:'PEPPOL-SAFETY'}});
  const response = await fetch(`${base}/api/documents/${doc.id}/send`,{method:'POST',headers:auth(),body:JSON.stringify({peppol:true})});
  assert.equal(response.status,503);
  const after = await prisma.document.findUniqueOrThrow({where:{id:doc.id}});
  assert.equal(after.number,null);assert.equal(after.lockedAt,null);assert.equal(after.sentAt,null);assert.equal(after.peppolStatus,null);assert.equal(after.status,'draft');
});

test('Envoi externe : confirmation obligatoire et facture payée conservée', async () => {
  const doc = await prisma.document.create({data:{kind:'invoice',source:'manual',worksiteId:wsId,status:'paid',lockedAt:new Date(),number:'TEST-EXTERNAL-SEND'}});
  const send = (body: unknown) => fetch(`${base}/api/documents/${doc.id}/send`,{method:'POST',headers:auth(),body:JSON.stringify(body)});
  assert.equal((await send({})).status,422);
  assert.equal((await send({confirmedExternal:true})).status,200);
  const first = await prisma.document.findUniqueOrThrow({where:{id:doc.id}});
  assert.equal(first.status,'paid');assert.ok(first.sentAt);assert.equal(first.peppolStatus,null);
  assert.equal((await send({confirmedExternal:true})).status,200);
  const again = await prisma.document.findUniqueOrThrow({where:{id:doc.id}});
  assert.equal(again.sentAt!.getTime(),first.sentAt!.getTime());
});

test('devis : création brouillon -> totaux TVA ventilés', async () => {
  const r = await fetch(`${base}/api/documents`, {
    method: 'POST',
    headers: auth(),
    body: JSON.stringify({
      kind: 'quote',
      worksiteId: wsId,
      title: 'Rénovation salle de bain',
      lines: [
        { kind: 'section', label: 'Sanitaire' },
        { label: 'Douche italienne', qty: 1, unit: 'forfait', unitPriceHt: 2500, vatRate: 0.06 },
        { label: 'Robinetterie', qty: 3, unitPriceHt: 180, discountPct: 10, vatRate: 0.21 },
      ],
    }),
  });
  assert.equal(r.status, 201);
  const { document } = await r.json();
  assert.match(document.draftRef, /^BROUILLON-/);
  assert.equal(document.number, null);
  assert.equal(document.totalHt, 2986); // 2500 + 486
  assert.equal(document.totalVat, 252.06); // 150 + 102.06
  assert.equal(document.lines.length, 3);
});

test('devis : émission attribue un numéro continu et verrouille', async () => {
  const created = await (
    await fetch(`${base}/api/documents`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ kind: 'quote', worksiteId: wsId, lines: [{ label: 'Poste', qty: 1, unitPriceHt: 1000, vatRate: 0.21 }] }),
    })
  ).json();

  const issued = await fetch(`${base}/api/documents/${created.document.id}/issue`, { method: 'POST', headers: auth(), body: '{}' });
  assert.equal(issued.status, 200);
  const { document } = await issued.json();
  assert.match(document.number, /^D\d{4}-\d{3}$/);
  assert.ok(document.lockedAt);
  assert.equal(document.draftRef, null);

  // le type reste verrouillé après émission…
  const badKind = await fetch(`${base}/api/documents/${document.id}`, {
    method: 'PATCH',
    headers: auth(),
    body: JSON.stringify({ kind: 'invoice' }),
  });
  assert.equal(badKind.status, 409);

  // …mais les lignes restent modifiables (phase de test), et c'est tracé dans l'audit log
  const patch = await fetch(`${base}/api/documents/${document.id}`, {
    method: 'PATCH',
    headers: auth(),
    body: JSON.stringify({ lines: [{ label: 'Poste corrigé', qty: 1, unitPriceHt: 1200, vatRate: 0.21 }] }),
  });
  assert.equal(patch.status, 200);
  const patched = await patch.json();
  assert.equal(patched.document.lines.length, 1);
  assert.equal(patched.document.totalHt, 1200);
  assert.equal(patched.document.number, document.number, 'le numéro déjà émis ne change pas');

  const log = await prisma.auditLog.findFirst({ where: { entity: 'document', entityId: document.id, action: 'edit_issued_lines' } });
  assert.ok(log, 'la modification post-émission est tracée dans l’audit log');
});

test('facture depuis devis : lignes copiées + communication structurée belge', async () => {
  const quote = await (
    await fetch(`${base}/api/documents`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ kind: 'quote', worksiteId: wsId, lines: [{ label: 'Chantier complet', qty: 1, unitPriceHt: 8000, vatRate: 0.06 }] }),
    })
  ).json();
  await fetch(`${base}/api/documents/${quote.document.id}/issue`, { method: 'POST', headers: auth(), body: '{}' });

  const conv = await fetch(`${base}/api/documents/${quote.document.id}/convert`, { method: 'POST', headers: auth(), body: '{}' });
  assert.equal(conv.status, 201);
  const invDraft = (await conv.json()).document;
  assert.equal(invDraft.kind, 'invoice');
  assert.equal(invDraft.totalHt, 8000);
  assert.equal(invDraft.parent.id, quote.document.id);

  const issued = await (await fetch(`${base}/api/documents/${invDraft.id}/issue`, { method: 'POST', headers: auth(), body: '{}' })).json();
  assert.match(issued.document.number, /^F\d{4}-\d{3}$/);
  assert.match(issued.document.structuredComm, /^\+\+\+\d{3}\/\d{4}\/\d{5}\+\+\+$/);
  assert.ok(issued.document.dueOn);

  // devis marqué accepté
  const q = await (await fetch(`${base}/api/documents/${quote.document.id}`, { headers: auth() })).json();
  assert.equal(q.document.status, 'accepted');
});

test('facture : encaissement partiel puis complet', async () => {
  const inv = await (
    await fetch(`${base}/api/documents`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ kind: 'invoice', worksiteId: wsId, lines: [{ label: 'X', qty: 1, unitPriceHt: 100, vatRate: 0 }] }),
    })
  ).json();
  await fetch(`${base}/api/documents/${inv.document.id}/issue`, { method: 'POST', headers: auth(), body: '{}' });

  let r = await (await fetch(`${base}/api/documents/${inv.document.id}/mark-paid`, { method: 'POST', headers: auth(), body: JSON.stringify({ amount: 40 }) })).json();
  assert.equal(r.document.status, 'partial');
  r = await (await fetch(`${base}/api/documents/${inv.document.id}/mark-paid`, { method: 'POST', headers: auth(), body: JSON.stringify({ amount: 60 }) })).json();
  assert.equal(r.document.status, 'paid');
});

test('worker ne voit pas les documents', async () => {
  const wt = (
    await (
      await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ouvrier@jjd-consult.be', password: 'jjd' }),
      })
    ).json()
  ).token;
  const r = await fetch(`${base}/api/documents`, { headers: { authorization: `Bearer ${wt}` } });
  assert.equal(r.status, 403);
});

test('émission : adresse de facturation "c/o syndic" quand le contact (ACP) a un syndic lié', async () => {
  const syndic = await prisma.syndic.create({ data: { name: 'Baltimo', normalizedName: 'baltimo', address: 'Rue du Siège 1', city: '1000 Bruxelles' } });
  const acp = await prisma.contact.create({
    data: { name: 'ACP Les Tilleuls', normalizedName: 'acp les tilleuls', type: 'client', kind: 'acp', address: 'Avenue du Chantier 5', city: '1050 Ixelles', syndicId: syndic.id, source: 'test' },
  });
  try {
    const created = await (
      await fetch(`${base}/api/documents`, { method: 'POST', headers: auth(), body: JSON.stringify({ kind: 'quote', worksiteId: wsId, contactId: acp.id, lines: [{ label: 'Poste', qty: 1, unitPriceHt: 100 }] }) })
    ).json();
    const issued = await (await fetch(`${base}/api/documents/${created.document.id}/issue`, { method: 'POST', headers: auth(), body: '{}' })).json();
    assert.equal(issued.document.billingName, 'ACP Les Tilleuls');
    assert.match(issued.document.billingAddress, /^c\/o Baltimo/);
    assert.match(issued.document.billingAddress, /Rue du Siège 1/);
    assert.doesNotMatch(issued.document.billingAddress, /Avenue du Chantier/, 'ne doit pas utiliser l’adresse du chantier (ACP), mais celle du siège du syndic');
  } finally {
    await prisma.contact.deleteMany({ where: { id: acp.id } });
    await prisma.syndic.deleteMany({ where: { id: syndic.id } });
  }
});

test('émission : sans syndic lié, adresse de facturation = adresse du contact (comportement inchangé)', async () => {
  const client = await prisma.contact.create({
    data: { name: 'Client Sans Syndic', normalizedName: 'client sans syndic', type: 'client', address: 'Rue Directe 9', city: '1200 Woluwe', source: 'test' },
  });
  try {
    const created = await (
      await fetch(`${base}/api/documents`, { method: 'POST', headers: auth(), body: JSON.stringify({ kind: 'quote', worksiteId: wsId, contactId: client.id, lines: [{ label: 'Poste', qty: 1, unitPriceHt: 100 }] }) })
    ).json();
    const issued = await (await fetch(`${base}/api/documents/${created.document.id}/issue`, { method: 'POST', headers: auth(), body: '{}' })).json();
    assert.doesNotMatch(issued.document.billingAddress ?? '', /^c\/o/);
    assert.match(issued.document.billingAddress, /Rue Directe 9/);
  } finally {
    await prisma.contact.deleteMany({ where: { id: client.id } });
  }
});

test('brouillon : coordonnées de facturation, réf. client et acompte réglés directement — respectés à l’émission', async () => {
  const created = await (
    await fetch(`${base}/api/documents`, { method: 'POST', headers: auth(), body: JSON.stringify({ kind: 'invoice', worksiteId: wsId, lines: [{ label: 'Poste', qty: 1, unitPriceHt: 1000, vatRate: 0.21 }] }) })
  ).json();
  const id = created.document.id;

  const patched = await (
    await fetch(`${base}/api/documents/${id}`, {
      method: 'PATCH', headers: auth(),
      body: JSON.stringify({
        billingName: 'Facturation SA', billingVat: 'BE0123456789', billingAddress: 'Rue Facturée 3, 1000 Bruxelles',
        billingEmail: 'compta@exemple.be', customerRef: 'BC-2026-042', paidAmount: 250,
      }),
    })
  ).json();
  assert.equal(patched.document.billingName, 'Facturation SA');
  assert.equal(patched.document.billingVat, 'BE0123456789');
  assert.equal(patched.document.billingEmail, 'compta@exemple.be');
  assert.equal(patched.document.customerRef, 'BC-2026-042');
  assert.equal(patched.document.paidAmount, 250);

  // effacer une coordonnée (null explicite) doit bien la vider, pas juste ignorer
  const cleared = await (
    await fetch(`${base}/api/documents/${id}`, { method: 'PATCH', headers: auth(), body: JSON.stringify({ billingEmail: null }) })
  ).json();
  assert.equal(cleared.document.billingEmail, null);
  assert.equal(cleared.document.billingName, 'Facturation SA', 'les autres champs ne doivent pas être touchés');

  // l'émission ne doit pas écraser une coordonnée déjà saisie manuellement (cf. issueDocument : `doc.billingName ?? …`)
  const issued = await (await fetch(`${base}/api/documents/${id}/issue`, { method: 'POST', headers: auth(), body: '{}' })).json();
  assert.equal(issued.document.billingName, 'Facturation SA');
  assert.equal(issued.document.customerRef, 'BC-2026-042');
  assert.equal(issued.document.paidAmount, 250);
});

test('émission facture : écriture du grand livre créée automatiquement (source document-sync)', async () => {
  const created = await (
    await fetch(`${base}/api/documents`, { method: 'POST', headers: auth(), body: JSON.stringify({ kind: 'invoice', worksiteId: wsId, lines: [{ label: 'Poste', qty: 1, unitPriceHt: 1000, vatRate: 0.21 }] }) })
  ).json();
  const id = created.document.id;

  // brouillon : pas encore d'écriture
  assert.equal(await prisma.ledgerEntry.findUnique({ where: { documentId: id } }), null);

  const issued = await (await fetch(`${base}/api/documents/${id}/issue`, { method: 'POST', headers: auth(), body: '{}' })).json();
  const entry = await prisma.ledgerEntry.findUnique({ where: { documentId: id } });
  assert.ok(entry, 'une écriture doit exister après émission');
  assert.equal(entry!.direction, 'sale');
  assert.equal(entry!.docNumber, issued.document.number);
  assert.equal(entry!.worksiteId, wsId);
  assert.equal(entry!.ht, 1000);
  assert.equal(entry!.ttc, 1210);
  assert.equal(entry!.paymentStatus, 'Non payé');
  assert.equal(entry!.source, 'document-sync');

  // encaissement -> l'écriture (même id, pas de doublon) passe "Payé"
  await fetch(`${base}/api/documents/${id}/mark-paid`, { method: 'POST', headers: auth(), body: JSON.stringify({ amount: 1210 }) });
  const paid = await prisma.ledgerEntry.findUnique({ where: { documentId: id } });
  assert.equal(paid!.id, entry!.id, 'même écriture mise à jour, pas une nouvelle');
  assert.equal(paid!.paymentStatus, 'Payé');
  assert.ok(paid!.paidOn);

  const count = await prisma.ledgerEntry.count({ where: { documentId: id } });
  assert.equal(count, 1, 'jamais plus d’une écriture par document');
});

test('devis émis : aucune écriture du grand livre (ce n’est pas du CA)', async () => {
  const created = await (
    await fetch(`${base}/api/documents`, { method: 'POST', headers: auth(), body: JSON.stringify({ kind: 'quote', worksiteId: wsId, lines: [{ label: 'Poste', qty: 1, unitPriceHt: 500, vatRate: 0.21 }] }) })
  ).json();
  await fetch(`${base}/api/documents/${created.document.id}/issue`, { method: 'POST', headers: auth(), body: '{}' });
  const entry = await prisma.ledgerEntry.findUnique({ where: { documentId: created.document.id } });
  assert.equal(entry, null);
});

test('note de crédit émise : écriture "vente" (réduit le CA, pas un achat)', async () => {
  const inv = await (
    await fetch(`${base}/api/documents`, { method: 'POST', headers: auth(), body: JSON.stringify({ kind: 'invoice', worksiteId: wsId, lines: [{ label: 'Poste', qty: 1, unitPriceHt: 200, vatRate: 0.21 }] }) })
  ).json();
  await fetch(`${base}/api/documents/${inv.document.id}/issue`, { method: 'POST', headers: auth(), body: '{}' });
  const cn = await (await fetch(`${base}/api/documents/${inv.document.id}/credit-note`, { method: 'POST', headers: auth(), body: '{}' })).json();
  await fetch(`${base}/api/documents/${cn.document.id}/issue`, { method: 'POST', headers: auth(), body: '{}' });

  const entry = await prisma.ledgerEntry.findUnique({ where: { documentId: cn.document.id } });
  assert.ok(entry);
  assert.equal(entry!.direction, 'credit_note');
  assert.match(entry!.categoryRaw ?? '', /vente/i);
});

test('paidAmount corrigé à la main après émission (PATCH) : écriture resynchronisée', async () => {
  const created = await (
    await fetch(`${base}/api/documents`, { method: 'POST', headers: auth(), body: JSON.stringify({ kind: 'invoice', worksiteId: wsId, lines: [{ label: 'Poste', qty: 1, unitPriceHt: 100, vatRate: 0 }] }) })
  ).json();
  const id = created.document.id;
  await fetch(`${base}/api/documents/${id}/issue`, { method: 'POST', headers: auth(), body: '{}' });

  await fetch(`${base}/api/documents/${id}`, { method: 'PATCH', headers: auth(), body: JSON.stringify({ paidAmount: 100 }) });
  const entry = await prisma.ledgerEntry.findUnique({ where: { documentId: id } });
  assert.equal(entry!.paymentStatus, 'Payé');
});

test('facture envoyée, échéance dépassée : passe automatiquement "en retard"', async () => {
  const created = await (
    await fetch(`${base}/api/documents`, { method: 'POST', headers: auth(), body: JSON.stringify({ kind: 'invoice', worksiteId: wsId, lines: [{ label: 'Poste', qty: 1, unitPriceHt: 100, vatRate: 0 }] }) })
  ).json();
  const id = created.document.id;
  const issuedOn = new Date(Date.now() - 40 * 86400_000); // dueOn par défaut = +30j -> déjà dépassée
  await fetch(`${base}/api/documents/${id}/issue`, { method: 'POST', headers: auth(), body: JSON.stringify({ issuedOn: issuedOn.toISOString() }) });
  assert.equal((await prisma.document.findUnique({ where: { id } }))!.status, 'sent');

  const count = await markOverdueInvoices();
  assert.ok(count >= 1);
  assert.equal((await prisma.document.findUnique({ where: { id } }))!.status, 'overdue');

  // idempotent : un second passage ne trouve plus rien à faire pour ce document
  await markOverdueInvoices();
  assert.equal((await prisma.document.findUnique({ where: { id } }))!.status, 'overdue');
});

test('facture "en retard" dont on corrige l’échéance dans le futur : repasse envoyée', async () => {
  const created = await (
    await fetch(`${base}/api/documents`, { method: 'POST', headers: auth(), body: JSON.stringify({ kind: 'invoice', worksiteId: wsId, lines: [{ label: 'Poste', qty: 1, unitPriceHt: 100, vatRate: 0 }] }) })
  ).json();
  const id = created.document.id;
  const issuedOn = new Date(Date.now() - 40 * 86400_000);
  await fetch(`${base}/api/documents/${id}/issue`, { method: 'POST', headers: auth(), body: JSON.stringify({ issuedOn: issuedOn.toISOString() }) });
  await markOverdueInvoices();
  assert.equal((await prisma.document.findUnique({ where: { id } }))!.status, 'overdue');

  const future = new Date(Date.now() + 10 * 86400_000);
  await fetch(`${base}/api/documents/${id}`, { method: 'PATCH', headers: auth(), body: JSON.stringify({ dueOn: future.toISOString() }) });
  assert.equal((await prisma.document.findUnique({ where: { id } }))!.status, 'sent');
});

test('facture d’acompte : numérotée dans la série F des factures (pas de série FA)', async () => {
  const mk = async (kind: string) => {
    const c = await (await fetch(`${base}/api/documents`, { method: 'POST', headers: auth(), body: JSON.stringify({ kind, worksiteId: wsId, lines: [{ label: 'Poste', qty: 1, unitPriceHt: 100, vatRate: 0 }] }) })).json();
    const i = await (await fetch(`${base}/api/documents/${c.document.id}/issue`, { method: 'POST', headers: auth(), body: '{}' })).json();
    return i.document as { id: string; number: string };
  };
  const a = await mk('invoice');
  const dep = await prisma.document.create({ data: { kind: 'deposit_invoice', direction: 'sale', draftRef: 'BROUILLON-DEPTEST', status: 'draft', worksiteId: wsId, source: 'manual' } });
  const issued = await (await fetch(`${base}/api/documents/${dep.id}/issue`, { method: 'POST', headers: auth(), body: '{}' })).json();
  const n = (s: string) => Number(s.match(/(\d+)$/)![1]);
  assert.match(issued.document.number, /^F\d{4}-\d+$/);
  assert.equal(n(issued.document.number), n(a.number) + 1);
  const b = await mk('invoice');
  assert.equal(n(b.number), n(a.number) + 2, 'la série continue sans trou ni doublon');
});

test('rattrapage : une facture d’acompte « FA… » est renumérotée dans la série F', async () => {
  const { renumberFaDepositInvoices } = await import('../src/lib/documents.js');
  const dep = await prisma.document.create({
    data: { kind: 'deposit_invoice', direction: 'sale', number: 'FA2026-001', status: 'sent', worksiteId: wsId, source: 'manual', issuedOn: new Date(), lockedAt: new Date() },
  });
  await renumberFaDepositInvoices();
  const after = await prisma.document.findUnique({ where: { id: dep.id } });
  assert.match(after!.number!, /^F\d{4}-\d+$/);
  assert.ok(after!.structuredComm);
});

test('« Devisé HT » d’un chantier = devis du logiciel (acceptés, sinon envoyés), pas le montant Excel', async () => {
  const ws = await prisma.worksite.create({ data: { ref: 'R-DEVISTEST', title: 'Devisé test', source: 'test', quotedHt: 13083 } });
  try {
    const mk = async (ht: number) => {
      const c = await (await fetch(`${base}/api/documents`, { method: 'POST', headers: auth(), body: JSON.stringify({ kind: 'quote', worksiteId: ws.id, lines: [{ label: 'Poste', qty: 1, unitPriceHt: ht, vatRate: 0.21 }] }) })).json();
      await fetch(`${base}/api/documents/${c.document.id}/issue`, { method: 'POST', headers: auth(), body: '{}' });
      return c.document.id as string;
    };
    const get = async () => (await (await fetch(`${base}/api/worksites/${ws.id}`, { headers: auth() })).json());

    // sans devis émis : on garde le montant importé d'Excel
    assert.equal((await get()).margin.quotedHt, 13083);

    const q1 = await mk(26166);
    let r = await get();
    assert.equal(r.margin.quotedHt, 26166);
    assert.equal(r.worksite.quotedHt, 26166);

    // un devis accepté prime sur les devis simplement envoyés
    await mk(9999);
    await fetch(`${base}/api/documents/${q1}/status`, { method: 'POST', headers: auth(), body: JSON.stringify({ status: 'accepted' }) });
    r = await get();
    assert.equal(r.margin.quotedHt, 26166);
  } finally {
    await prisma.document.deleteMany({ where: { worksiteId: ws.id } });
    await prisma.worksite.delete({ where: { id: ws.id } });
  }
});

test('onglet Factures : la liste inclut aussi les factures d’acompte', async () => {
  const dep = await prisma.document.create({ data: { kind: 'deposit_invoice', direction: 'sale', number: 'F2099-001', status: 'sent', worksiteId: wsId, source: 'manual', issuedOn: new Date(), lockedAt: new Date() } });
  const r = await (await fetch(`${base}/api/documents?kind=invoice&q=F2099-001`, { headers: auth() })).json();
  assert.ok(r.items.some((d: { id: string }) => d.id === dep.id));
});

test('remplacer le PDF d’origine d’un document importé', async () => {
  const dep = await prisma.document.create({ data: { kind: 'invoice', direction: 'sale', draftRef: 'BROUILLON-PDFTEST', status: 'draft', worksiteId: wsId, source: 'manual', originalPdf: 'ancien.pdf' } });
  const fd = new FormData();
  fd.append('file', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'x.pdf');
  const r = await fetch(`${base}/api/documents/${dep.id}/original.pdf`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: fd });
  assert.equal(r.status, 200);
  const after = await prisma.document.findUnique({ where: { id: dep.id } });
  assert.notEqual(after!.originalPdf, 'ancien.pdf');
  assert.match(after!.originalPdf!, /\.pdf$/);
  const removed = await fetch(`${base}/api/documents/${dep.id}/original.pdf`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
  assert.equal(removed.status, 200);
  assert.equal((await prisma.document.findUnique({ where: { id: dep.id } }))!.originalPdf, null);
  const bad = new FormData();
  bad.append('file', new Blob(['x'], { type: 'text/plain' }), 'x.txt');
  assert.equal((await fetch(`${base}/api/documents/${dep.id}/original.pdf`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: bad })).status, 422);
});

test('devis facturé en plusieurs fois : acompte 50 %, puis 10 % du solde, puis le solde déduit les acomptes', async () => {
  const quote = await (await fetch(`${base}/api/documents`, {
    method: 'POST', headers: auth(),
    body: JSON.stringify({ kind: 'quote', worksiteId: wsId, lines: [{ label: 'Travaux', qty: 1, unitPriceHt: 10000, vatRate: 0.21 }] }),
  })).json();
  const qid = quote.document.id as string;
  await fetch(`${base}/api/documents/${qid}/issue`, { method: 'POST', headers: auth(), body: '{}' });
  const convert = (body: object) => fetch(`${base}/api/documents/${qid}/convert`, { method: 'POST', headers: auth(), body: JSON.stringify(body) });
  const billing = async () => (await (await fetch(`${base}/api/documents/${qid}`, { headers: auth() })).json()).document.billing;

  const a1 = await (await convert({ depositPct: 50 })).json();
  assert.equal(a1.document.kind, 'deposit_invoice');
  assert.equal(a1.document.totalHt, 5000);
  assert.equal((await billing()).billedPct, 50);

  const a2 = await (await convert({ depositPct: 10 })).json();
  assert.equal(a2.document.totalHt, 500, '10 % de ce qu’il reste (5 000), pas du devis');
  assert.match(a2.document.lines[0].label, /acompte n° 2 de 10 %/);
  const b = await billing();
  assert.equal(b.billedHt, 5500); assert.equal(b.remainingHt, 4500); assert.equal(b.billedPct, 55);

  const solde = await (await convert({})).json();
  assert.equal(solde.document.kind, 'invoice');
  assert.equal(solde.document.totalHt, 4500, 'le solde = devis moins les acomptes déjà facturés');
  assert.equal(solde.document.lines.filter((l: { unitPriceHt: number }) => l.unitPriceHt < 0).length, 2);
  assert.equal((await billing()).billedPct, 100);

  assert.equal((await convert({ depositPct: 20 })).status, 422, 'devis déjà entièrement facturé');
  assert.equal((await convert({ depositPct: 150 })).status, 422);
});

test('états d’avancement : % cumulé par ligne, montants, acompte déduit au prorata, facture et reste à facturer', async () => {
  const quote = await (await fetch(`${base}/api/documents`, {
    method: 'POST', headers: auth(),
    body: JSON.stringify({ kind: 'quote', worksiteId: wsId, lines: [
      { label: 'Gros œuvre', qty: 1, unitPriceHt: 6000, vatRate: 0.06 },
      { label: 'Finitions', qty: 1, unitPriceHt: 4000, vatRate: 0.06 },
    ] }),
  })).json();
  const qid = quote.document.id as string;
  const call = (path: string, method = 'GET', body?: object) => fetch(`${base}/api/progress${path}`, { method, headers: auth(), body: body ? JSON.stringify(body) : undefined });
  assert.equal((await call(`/quote/${qid}`, 'POST')).status, 422, 'devis non émis');
  await fetch(`${base}/api/documents/${qid}/issue`, { method: 'POST', headers: auth(), body: '{}' });
  // acompte de 50 % (5 000 € HT)
  await fetch(`${base}/api/documents/${qid}/convert`, { method: 'POST', headers: auth(), body: JSON.stringify({ depositPct: 50 }) });

  const created = await (await call(`/quote/${qid}`, 'POST')).json();
  assert.equal(created.statements.length, 1);
  assert.match(created.statements[0].number, /^AV-\d{4}-\d+-1$/);
  assert.equal((await call(`/quote/${qid}`, 'POST')).status, 422, 'un seul brouillon à la fois');
  const [l1, l2] = created.items as { id: string }[];
  const st1 = created.statements[0].id as string;

  const saved = await (await call(`/${st1}`, 'PATCH', { lines: [{ quoteLineId: l1.id, cumulativePct: 80 }, { quoteLineId: l2.id, cumulativePct: 50 }] })).json();
  assert.equal(saved.statements[0].totalHt, 6800, '80 % de 6 000 + 50 % de 4 000');
  assert.equal((await call(`/${st1}`, 'PATCH', { lines: [{ quoteLineId: l1.id, cumulativePct: 120 }] })).status, 422);

  assert.equal((await call(`/${st1}/validate`, 'POST')).status, 200);
  const inv1 = (await (await call(`/${st1}/invoice`, 'POST')).json()).document;
  assert.equal(inv1.totalHt, 3400, 'état de 6 800 − acompte 50 % déduit au prorata');
  assert.ok(inv1.lines.some((l: { unitPriceHt: number }) => l.unitPriceHt < 0));
  assert.equal((await call(`/${st1}/invoice`, 'POST')).status, 422, 'déjà facturé');

  // état suivant : repart de l'état précédent, ne peut pas redescendre
  const next = await (await call(`/quote/${qid}`, 'POST')).json();
  const st2 = next.statements[1];
  assert.equal(st2.lines.find((l: { quoteLineId: string }) => l.quoteLineId === l1.id).cumulativePct, 80);
  assert.equal((await call(`/${st2.id}`, 'PATCH', { lines: [{ quoteLineId: l1.id, cumulativePct: 70 }] })).status, 422);
  await call(`/${st2.id}`, 'PATCH', { lines: [{ quoteLineId: l1.id, cumulativePct: 100 }, { quoteLineId: l2.id, cumulativePct: 100 }] });
  const inv2 = (await (await call(`/${st2.id}/invoice`, 'POST')).json()).document;
  assert.equal(inv2.totalHt, 1600, '3 200 − acompte 50 % déduit au prorata');

  const q = await (await fetch(`${base}/api/documents/${qid}`, { headers: auth() })).json();
  assert.equal(q.document.billing.billedHt, 10000, 'acompte 5 000 + 3 400 + 1 600');
  assert.equal(q.document.billing.billedPct, 100);
  const pdf = await call(`/${st1}/pdf`);
  assert.ok([200, 500].includes(pdf.status)); // PDF = Chromium (absent en local) : on vérifie seulement que la route répond
});

test('échéancier d’acomptes sur le devis : facturé acompte par acompte, jamais deux fois ; lignes optionnelles hors total ; contrôles avant émission', async () => {
  const mk = async () => (await (await fetch(`${base}/api/documents`, {
    method: 'POST', headers: auth(),
    body: JSON.stringify({ kind: 'quote', worksiteId: wsId, lines: [
      { label: 'Travaux', qty: 1, unitPriceHt: 8000, vatRate: 0.06 },
      { label: 'Option terrasse', qty: 1, unitPriceHt: 2000, vatRate: 0.06, optional: true },
    ] }),
  })).json()).document as { id: string; totalHt: number };
  const q = await mk();
  assert.equal(q.totalHt, 8000, 'la ligne optionnelle ne compte pas dans le total');

  // contrôles avant émission : un devis complet n'a pas d'erreur bloquante, mais des recommandations
  const checks = await (await fetch(`${base}/api/documents/${q.id}/checks`, { headers: auth() })).json();
  assert.ok(checks.errors.some((e: string) => /client/i.test(e)), 'pas de client : bloquant');
  assert.ok(checks.recommendations.some((r: string) => /acompte/i.test(r)));

  const plan = [{ kind: 'pct', value: 30, trigger: 'signature' }, { kind: 'pct', value: 40, trigger: 'start' }];
  const patched = await fetch(`${base}/api/documents/${q.id}`, { method: 'PATCH', headers: auth(), body: JSON.stringify({ depositPlan: plan }) });
  assert.equal(patched.status, 200);
  assert.equal((await fetch(`${base}/api/documents/${q.id}`, { method: 'PATCH', headers: auth(), body: JSON.stringify({ depositPlan: [{ kind: 'pct', value: 70, trigger: 'signature' }, { kind: 'pct', value: 40, trigger: 'start' }] }) })).status, 422, 'plus de 100 %');

  await fetch(`${base}/api/documents/${q.id}/issue`, { method: 'POST', headers: auth(), body: '{}' });
  const detail = async () => (await (await fetch(`${base}/api/documents/${q.id}`, { headers: auth() })).json()).document;
  const d1 = await detail();
  assert.equal(d1.billing.plan.length, 2);
  assert.equal(d1.billing.plan[0].amountHt, 2400);
  const [p1, p2] = d1.billing.plan as { id: string }[];

  const inv = await (await fetch(`${base}/api/documents/${q.id}/convert`, { method: 'POST', headers: auth(), body: JSON.stringify({ planId: p1.id }) })).json();
  assert.equal(inv.document.kind, 'deposit_invoice');
  assert.equal(inv.document.totalHt, 2400, '30 % de 8 000 (ligne optionnelle exclue)');
  assert.match(inv.document.lines[0].label, /30 %.*signature/);
  const d2 = await detail();
  assert.equal(d2.billing.plan[0].invoiceId, inv.document.id);
  assert.equal((await fetch(`${base}/api/documents/${q.id}/convert`, { method: 'POST', headers: auth(), body: JSON.stringify({ planId: p1.id }) })).status, 422, 'déjà facturé');
  assert.equal((await fetch(`${base}/api/documents/${q.id}`, { method: 'PATCH', headers: auth(), body: JSON.stringify({ depositPlan: [{ id: p2.id, kind: 'pct', value: 40, trigger: 'start' }] }) })).status, 409, 'un acompte facturé ne se retire pas');

  // brouillon supprimé : la ligne redevient « à facturer »
  await fetch(`${base}/api/documents/${inv.document.id}`, { method: 'DELETE', headers: auth() });
  assert.equal((await detail()).billing.plan[0].invoiceId, null);

  // solde : la ligne optionnelle n'est pas facturée
  const solde = await (await fetch(`${base}/api/documents/${q.id}/convert`, { method: 'POST', headers: auth(), body: '{}' })).json();
  assert.equal(solde.document.totalHt, 8000);
});

test('rentabilité prévue d’un devis : marge = vendu − prix d’achat des lignes qui en ont un', async () => {
  const q = await (await fetch(`${base}/api/documents`, {
    method: 'POST', headers: auth(),
    body: JSON.stringify({ kind: 'quote', worksiteId: wsId, lines: [
      { label: 'Carrelage', qty: 10, unitPriceHt: 100, vatRate: 0.21, costHt: 60 },
      { label: 'Main-d’œuvre', qty: 5, unitPriceHt: 80, vatRate: 0.21 },
      { label: 'Option', qty: 1, unitPriceHt: 500, vatRate: 0.21, costHt: 400, optional: true },
    ] }),
  })).json();
  const d = (await (await fetch(`${base}/api/documents/${q.document.id}`, { headers: auth() })).json()).document;
  assert.equal(d.margin.revenueHt, 1400, 'ligne optionnelle exclue');
  assert.equal(d.margin.costHt, 600);
  assert.equal(d.margin.marginHt, 800);
  assert.ok(d.margin.coverage > 0.7 && d.margin.coverage < 0.72, 'seule la ligne carrelage (1 000 sur 1 400) a un prix d’achat');
  assert.equal(d.lines.find((l: { label: string }) => l.label === 'Carrelage').costHt, 60);
});
