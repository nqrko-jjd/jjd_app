type UnitLite = { label: string; floor: string | null; door: string | null; occupantName: string | null; contact: { name: string } | null };

/** « 2e étage · App 2A – Mme Martin » : ce qu'on lit sur le rapport, le PDF, la galerie et le portail. */
export function unitDisplay(u: UnitLite): string {
  const where = [u.floor, u.label, u.door].filter((x, i, a) => x && a.indexOf(x) === i).join(' · ');
  const who = u.contact?.name ?? u.occupantName;
  return who ? `${where} – ${who}` : where;
}
