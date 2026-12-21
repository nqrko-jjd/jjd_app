import { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { HttpError } from './http.js';
import { fuelDefaults } from './fuel-suppliers.js';
import { resolveSupplier, supplierKey } from './supplier-resolve.js';

export interface PurchaseData {
  direction: 'purchase' | 'credit_note' | 'delivery_slip';
  docNumber: string | null; supplierName: string | null; supplierVat?: string | null;
  contactId: string | null; date: string | null; dueDate?: string | null;
  ht: number | null; ttc: number | null; vatRate?: number | null;
  worksiteId?: string | null; worksiteRef?: string | null;
}
export const docTypeOf = (direction: string) =>
  direction === 'credit_note' ? 'Note de crédit' : direction === 'delivery_slip' ? 'Bordereau' : "Facture d'achat";
/**
 * TVA d'une facture importée (Peppol, mail) : montant = TTC − HT, taux déduit si absent — sans cela le montant
 * de TVA restait vide jusqu'à ce qu'on retouche un chiffre à la main.
 */
export function vatFields(ht: number, ttc: number, rate?: number | null): { vatRecup: number; vatRate: number | null } {
  const vat = Math.round((Math.abs(ttc) - Math.abs(ht)) * 100) / 100;
  if (rate != null) return { vatRecup: vat, vatRate: rate };
  if (!ht) return { vatRecup: vat, vatRate: null };
  const guess = [0.21, 0.12, 0.06, 0].find((r) => Math.abs(Math.abs(ht) * r - vat) <= Math.max(0.05, Math.abs(ht) * 0.002));
  return { vatRecup: vat, vatRate: guess ?? null };
}
/** Catégorie habituelle du fournisseur (≥ 60 % de ses achats déjà catégorisés, au moins 2) — ex. Sani Mat → Matériel. */
export async function supplierCategory(tx: Prisma.TransactionClient, contactId: string | null): Promise<string | null> {
  if (!contactId) return null;
  const hist = await tx.ledgerEntry.groupBy({
    by: ['categoryCode'], where: { direction: 'purchase', contactId, categoryCode: { not: null }, source: { not: 'demo' } },
    _count: true, orderBy: { _count: { categoryCode: 'desc' } },
  });
  const total = hist.reduce((s, h) => s + h._count, 0);
  const top = hist[0];
  return top?.categoryCode && total >= 2 && top._count / total >= 0.6 ? top.categoryCode : null;
}
const payloadOf = (r: { payload: Prisma.JsonValue }) => (r.payload ?? {}) as unknown as Partial<PurchaseData>;
/** Facture et bordereau se confondent souvent à la lecture du PDF ; une note de crédit, jamais. */
const sameFamily = (a: string, b: string) => (a === 'credit_note') === (b === 'credit_note');
export const normVat = (s?: string | null) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const norm = (s?: string | null) => (s ?? '').normalize('NFKC').trim().toUpperCase().replace(/\s+/g, '');
function complete(d: PurchaseData) {
  return !!(d.docNumber && d.supplierName && d.date && /^\d{4}-\d{2}-\d{2}$/.test(d.date) && Number.isFinite(Date.parse(d.date))
    && d.ht != null && Number.isFinite(d.ht) && d.ttc != null && Number.isFinite(d.ttc));
}
export async function purchaseMatches(tx: Prisma.TransactionClient, d: PurchaseData) {
  if (!d.docNumber) return { exact: [], possible: [] };
  // Compare normalized references, never amount alone. Legacy entries do not have a normalized key.
  const rows = await tx.ledgerEntry.findMany({where:{direction:d.direction,docNumber:{not:null}},select:{
    id:true,docNumber:true,contactId:true,supplierName:true,supplierVat:true,date:true,ttc:true,
    contact:{select:{vat:true}},
  }});
  const vat = normVat(d.supplierVat);
  const key = supplierKey(d.supplierName);
  const possible = rows.filter(e => norm(e.docNumber) === norm(d.docNumber) && (
    (vat && normVat(e.supplierVat || e.contact?.vat) === vat) ||
    (d.contactId && e.contactId === d.contactId) ||
    (norm(d.supplierName) && norm(e.supplierName) === norm(d.supplierName)) ||
    // même fournisseur écrit autrement (« GT Light Concept » / « GT Light Concept BV »)
    (key.length >= 3 && supplierKey(e.supplierName) === key) ||
    // même n° et même montant TTC : la même facture reçue deux fois (mail + Peppol), quel que soit le nom
    (d.ttc != null && e.ttc != null && Math.abs(Math.abs(e.ttc) - Math.abs(d.ttc)) <= 0.020001) ||
    (!e.supplierName && !e.contactId)
  ));
  const exact = possible.filter(e => {
    const eVat = normVat(e.supplierVat || e.contact?.vat);
    const identity = vat && eVat ? vat === eVat : !!d.contactId && d.contactId === e.contactId;
    return identity && complete(d) && e.ttc != null && Math.abs(Math.abs(e.ttc)-Math.abs(d.ttc!)) <= 0.020001 &&
      e.date?.toISOString().slice(0,10) === d.date;
  });
  return {exact,possible};
}
async function serial<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt=0;;attempt++) {
    try { return await prisma.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:20000}); }
    catch (e) {
      if (attempt>=3 || !(e instanceof Prisma.PrismaClientKnownRequestError) || !['P2034','P2002'].includes(e.code)) throw e;
    }
  }
}
/**
 * `reviewOnly` (import de l'historique) : jamais de dépense créée automatiquement — seul un achat retrouvé
 * avec certitude reçoit le PDF ; tout le reste part dans « Documents à vérifier » avec ce motif.
 */
export async function receivePurchase(input: {sourceRef:string;source:'email'|'peppol';data:PurchaseData;pdfPath:string|null;xmlPath?:string|null;reason?:string|null;reviewOnly?:string|null}) {
  return serial(async tx => {
    const old = await tx.purchaseReceipt.findUnique({where:{sourceRef:input.sourceRef}});
    if (old) return old;
    const d = { ...input.data };
    // fournisseur relié à sa fiche (par n° de TVA ou nom), fiche créée si inconnu mais n° de TVA présent
    if (!d.contactId) { const hit = await resolveSupplier(tx, { name: d.supplierName, vat: d.supplierVat }, { create: true }); if (hit) { d.contactId = hit.id; d.supplierName = hit.name; } }
    const matches = await purchaseMatches(tx,d);
    let ledgerEntryId: string | null = null;
    let reason = input.reason || (!complete(d) ? 'Données incomplètes : vérifier le document.' : null);
    if (!reason && matches.exact.length===1 && matches.possible.length===1) {
      ledgerEntryId = matches.exact[0]!.id;
      // Retain payment allocations, worksite and Fox tracking. Only fill a missing attachment.
      if (input.pdfPath) await tx.ledgerEntry.updateMany({where:{id:ledgerEntryId,pdfPath:null},data:{pdfPath:input.pdfPath}});
    } else if (!reason && matches.possible.length) {
      reason = 'Doublon possible : ' + matches.possible.map(e=>e.id).join(', ');
    } else if (!reason && input.reviewOnly) {
      reason = input.reviewOnly;
    } else if (!reason) {
      const date = new Date(d.date!);
      const fuel = await fuelDefaults(tx, d);
      const categoryCode = fuel?.categoryCode ?? (d.direction === 'delivery_slip' ? null : await supplierCategory(tx, d.contactId));
      const sg = d.direction === 'credit_note' ? -1 : 1; // une note de crédit fournisseur est négative (elle réduit les achats)
      const vf = vatFields(d.ht!, d.ttc!, d.vatRate);
      const row = await tx.ledgerEntry.create({data:{
        ...vf, vatRecup: sg * Math.abs(vf.vatRecup), categoryCode,
        direction:d.direction,docType:docTypeOf(d.direction),
        docNumber:d.docNumber,supplierName:d.supplierName,supplierVat:d.supplierVat,contactId:d.contactId,
        date,dueDate:d.dueDate?new Date(d.dueDate):null,year:date.getFullYear(),month:String(date.getMonth()+1),quarter:'T'+Math.ceil((date.getMonth()+1)/3),
        ht:sg*Math.abs(d.ht!),ttc:sg*Math.abs(d.ttc!),worksiteId:d.worksiteId??fuel?.worksiteId,worksiteRef:d.worksiteRef??(fuel?.worksiteId?fuel.worksiteRef:undefined),
        pdfPath:input.pdfPath,source:input.source,paymentStatus:'Non payé',
      }});
      ledgerEntryId=row.id;
    }
    return tx.purchaseReceipt.create({data:{
      sourceRef:input.sourceRef,source:input.source,payload:d as unknown as Prisma.InputJsonValue,pdfPath:input.pdfPath,xmlPath:input.xmlPath,
      ledgerEntryId,status:ledgerEntryId?'imported':'review',reason,
    }});
  });
}
/** Explicit manual link only: ambiguous documents never create a second expense automatically. */
export async function linkPurchaseReceipt(id: string, entryId: string, actorId: string) {
  return serial(async tx => {
    const receipt = await tx.purchaseReceipt.findUnique({where:{id}});
    const entry = await tx.ledgerEntry.findUnique({where:{id:entryId}});
    if (!receipt || !entry) throw new HttpError(404,'Document ou achat introuvable.');
    if (receipt.status !== 'review') throw new HttpError(409,'Ce document est déjà traité.');
    const d=receipt.payload as unknown as PurchaseData;
    // Le type deviné à la lecture du PDF peut se tromper entre facture et bordereau : le choix
    // de l'achat existant fait foi. Seule une note de crédit reste séparée des deux autres.
    if (!sameFamily(entry.direction,d.direction)) throw new HttpError(422,'Une note de crédit ne peut être rattachée qu’à une note de crédit.');
    if (!entry.pdfPath && receipt.pdfPath) await tx.ledgerEntry.update({where:{id:entryId},data:{pdfPath:receipt.pdfPath}});
    const updated=await tx.purchaseReceipt.update({where:{id},data:{ledgerEntryId:entryId,status:'imported',reason:null}});
    await tx.auditLog.create({data:{actorId,action:'link_receipt',entity:'ledgerEntry',entityId:entryId,meta:{receiptId:id}}});
    return updated;
  });
}

/**
 * Écarte un document reçu qui n'est pas une pièce comptable (conditions générales, rappel d'une facture déjà connue…).
 * Rien n'est supprimé : le document passe en « ignoré », sort de la liste à vérifier et ne revient pas au prochain import
 * (l'import reconnaît le PDF à son empreinte).
 */
export async function ignorePurchaseReceipt(id:string,reason:string|null,actorId:string) {
  return serial(async tx=>{
    const receipt=await tx.purchaseReceipt.findUnique({where:{id}});
    if(!receipt) throw new HttpError(404,'Document introuvable.');
    if(receipt.status!=='review') throw new HttpError(409,'Document déjà traité.');
    const updated=await tx.purchaseReceipt.update({where:{id},data:{status:'ignored',reason:reason?.trim()||'Ignoré'}});
    await tx.auditLog.create({data:{actorId,action:'ignore_receipt',entity:'purchaseReceipt',entityId:id,meta:{reason:updated.reason}}});
    return updated;
  });
}

export async function createReviewedPurchase(id:string,input:PurchaseData,actorId:string) {
  let d=input;
  if(!complete(d)) throw new HttpError(422,'Complétez le fournisseur, le numéro, la date et les montants.');
  return serial(async tx=>{
    const receipt=await tx.purchaseReceipt.findUnique({where:{id}});
    if(!receipt) throw new HttpError(404,'Document introuvable.');
    if(receipt.status!=='review') throw new HttpError(409,'Document déjà traité.');
    if(!d.contactId){ const hit=await resolveSupplier(tx,{name:d.supplierName,vat:d.supplierVat},{create:true}); if(hit){ d={...d,contactId:hit.id,supplierName:hit.name}; } }
    const date=new Date(d.date!);
    const fuel=await fuelDefaults(tx,d);
    const categoryCode=fuel?.categoryCode??(d.direction==='delivery_slip'?null:await supplierCategory(tx,d.contactId));
    const sg=d.direction==='credit_note'?-1:1;
    const vf=vatFields(d.ht!,d.ttc!,d.vatRate);
    const row=await tx.ledgerEntry.create({data:{
      ...vf,vatRecup:sg*Math.abs(vf.vatRecup),categoryCode,
      direction:d.direction,docType:docTypeOf(d.direction),
      docNumber:d.docNumber,supplierName:d.supplierName,supplierVat:d.supplierVat,contactId:d.contactId,
      date,dueDate:d.dueDate?new Date(d.dueDate):null,year:date.getFullYear(),month:String(date.getMonth()+1),quarter:'T'+Math.ceil((date.getMonth()+1)/3),
      ht:sg*Math.abs(d.ht!),ttc:sg*Math.abs(d.ttc!),pdfPath:receipt.pdfPath,source:receipt.source,paymentStatus:'Non payé',createdById:actorId,
      // Garde le chantier lu sur le PDF : un bordereau sert justement à répartir la facture par chantier.
      worksiteId:payloadOf(receipt).worksiteId??fuel?.worksiteId??null,worksiteRef:payloadOf(receipt).worksiteRef??(fuel?.worksiteId?fuel.worksiteRef:null),
    }});
    await tx.purchaseReceipt.update({where:{id},data:{ledgerEntryId:row.id,status:'imported',reason:null}});
    await tx.auditLog.create({data:{actorId,action:'create_from_receipt',entity:'ledgerEntry',entityId:row.id,meta:{receiptId:id,manualReview:true}}});
    return row;
  });
}

/** Rattrapage unique : TVA et catégorie des factures déjà importées (Peppol / mail) où elles manquent. */
export async function fillImportedVatAndCategory(): Promise<{ vat: number; category: number }> {
  const rows = await prisma.ledgerEntry.findMany({
    where: { source: { in: ['peppol', 'email'] }, direction: { in: ['purchase', 'credit_note'] }, OR: [{ vatRecup: null }, { categoryCode: null }] },
    select: { id: true, ht: true, ttc: true, vatRate: true, vatRecup: true, categoryCode: true, contactId: true, direction: true },
  });
  let vat = 0, category = 0;
  const cache = new Map<string, string | null>();
  for (const r of rows) {
    const data: Record<string, unknown> = {};
    if (r.vatRecup == null && r.ttc != null) { const v = vatFields(r.ht, r.ttc, r.vatRate); data.vatRecup = v.vatRecup; if (r.vatRate == null) data.vatRate = v.vatRate; vat++; }
    if (r.categoryCode == null && r.contactId && r.direction === 'purchase') {
      if (!cache.has(r.contactId)) cache.set(r.contactId, await supplierCategory(prisma, r.contactId));
      const c = cache.get(r.contactId);
      if (c) { data.categoryCode = c; category++; }
    }
    if (Object.keys(data).length) await prisma.ledgerEntry.update({ where: { id: r.id }, data });
  }
  return { vat, category };
}

/** Rattrapage unique : notes de crédit reçues par Peppol / mail enregistrées en positif (elles s'ajoutaient aux achats au lieu de les réduire). */
export async function fixPositiveImportedCreditNotes(): Promise<number> {
  const KEY = 'creditNoteSign1';
  if (await prisma.setting.findUnique({ where: { key: KEY } })) return 0;
  const rows = await prisma.ledgerEntry.findMany({ where: { direction: 'credit_note', source: { in: ['peppol', 'email'] }, ht: { gt: 0 } }, select: { id: true, ht: true, ttc: true, vatRecup: true } });
  for (const r of rows) await prisma.ledgerEntry.update({ where: { id: r.id }, data: { ht: -Math.abs(r.ht), ttc: r.ttc == null ? null : -Math.abs(r.ttc), vatRecup: r.vatRecup == null ? null : -Math.abs(r.vatRecup) } });
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: rows.length }, update: {} });
  return rows.length;
}
