/**
 * Filtre « type » de la liste des contacts. « both » (client ET fournisseur) compte comme client et comme fournisseur,
 * jamais comme prospect : avant déc. 2026 le filtre « Prospects » ajoutait aussi les « both », d'où des fiches
 * client+fournisseur listées comme prospects dans Contacts alors que la page Prospects n'en montrait aucune.
 */
export function contactTypeFilter(type: string, withProspects = false): { type: string }[] {
  if (type === 'prospect') return [{ type: 'prospect' }];
  if (type === 'client') return [{ type: 'client' }, { type: 'both' }, ...(withProspects ? [{ type: 'prospect' }] : [])];
  if (type === 'supplier') return [{ type: 'supplier' }, { type: 'both' }];
  return [{ type }];
}
