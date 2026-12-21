/** Ventilation des charges existantes ; conserve les signes des avoirs. */
export function expenseBucket(section: string): 'purchases' | 'payroll' | 'otherExpenses' {
  if (section === 'salaires') return 'payroll';
  if (section === 'gt_light') return 'purchases';
  if (['materiel', 'sous_traitance', 'chantier_divers'].includes(section)) return 'purchases';
  return 'otherExpenses';
}
