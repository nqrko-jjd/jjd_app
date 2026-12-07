import { normalizeName } from '@jjd/shared';
import { prisma } from '../db.js';
import { HttpError } from './http.js';

type UnitLite = { label: string; floor: string | null; door: string | null; occupantName: string | null; contact: { name: string } | null };

/** « 2e étage · App 2A – Mme Martin » : ce qu'on lit sur le rapport, le PDF, la galerie et le portail. */
export function unitDisplay(u: UnitLite): string {
  const where = [u.floor, u.label, u.door].filter((x, i, a) => x && a.indexOf(x) === i).join(' · ');
  const who = u.contact?.name ?? u.occupantName;
  return who ? `${where} – ${who}` : where;
}

/** Lot choisi pour un rapport ou un PV : doit appartenir à l'immeuble du chantier ; sinon un libellé libre (« 3e étage »). */
export async function resolveUnit(worksiteId: string, unitId: string | null | undefined, unitLabel: string | null | undefined) {
  if (unitId === undefined && unitLabel === undefined) return {};
  if (unitId) {
    const ws = await prisma.worksite.findUnique({ where: { id: worksiteId }, select: { acpId: true } });
    const unit = await prisma.buildingUnit.findUnique({ where: { id: unitId }, include: { contact: { select: { name: true } } } });
    if (!unit || !ws?.acpId || unit.acpId !== ws.acpId) throw new HttpError(422, 'Ce lot n’appartient pas à l’immeuble du chantier');
    return { unitId, unitLabel: unitDisplay(unit) };
  }
  return { unitId: null, unitLabel: unitLabel?.trim() || null };
}

/**
 * Signature sur place d'un rapport / PV de lot : si le lot n'a pas d'occupant connu, la personne qui signe le devient
 * (fiche contact créée avec le téléphone / l'e-mail relevés). Renvoie le nouveau libellé du lot le cas échéant.
 */
export async function captureOccupant(unitId: string | null | undefined, clientName: string, phone?: string | null, email?: string | null): Promise<string | undefined> {
  if (!unitId) return undefined;
  const unit = await prisma.buildingUnit.findUnique({ where: { id: unitId }, include: { contact: true } });
  if (unit && !unit.contactId) {
    const contact = await prisma.contact.create({
      data: { name: clientName, normalizedName: normalizeName(clientName), kind: 'individual', phone: phone || null, email: email || null, linkedAcpId: unit.acpId, source: 'manual' },
    });
    const linked = await prisma.buildingUnit.update({ where: { id: unit.id }, data: { contactId: contact.id }, include: { contact: { select: { name: true } } } });
    return unitDisplay(linked);
  }
  if (unit?.contact && ((phone && !unit.contact.phone) || (email && !unit.contact.email))) {
    await prisma.contact.update({ where: { id: unit.contact.id }, data: { phone: unit.contact.phone || phone || null, email: unit.contact.email || email || null } });
  }
  return undefined;
}
