/**
 * Étapes de la pipeline telles que la direction les a réglées : libellé et masquage, les clés restant fixes (CRM_STAGES).
 * Une étape masquée disparaît des colonnes ; ses affaires restent visibles dans « Toutes les affaires » tant qu'elles y sont.
 */
import { CRM_STAGES, CRM_STAGE_LABEL, CRM_OPEN_STAGES, type CrmStage, type CrmStageSetting } from '@jjd/shared';
import { prisma } from '../db.js';

const KEY = 'crmStages';

export async function crmStageSettings(): Promise<CrmStageSetting[]> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  const saved = (row?.value ?? {}) as Partial<Record<CrmStage, { label?: string; hidden?: boolean }>>;
  return CRM_STAGES.map((key) => ({
    key,
    label: saved[key]?.label?.trim() || CRM_STAGE_LABEL[key],
    // seules les colonnes de la pipeline se masquent : gagné / perdu / sans suite restent toujours
    hidden: (CRM_OPEN_STAGES as readonly string[]).includes(key) ? !!saved[key]?.hidden : false,
  }));
}

export async function saveCrmStageSettings(input: { key: CrmStage; label?: string | null; hidden?: boolean }[]): Promise<CrmStageSetting[]> {
  const value: Record<string, { label?: string; hidden?: boolean }> = {};
  for (const s of input) {
    if (!CRM_STAGES.includes(s.key)) continue;
    const label = s.label?.trim();
    value[s.key] = { ...(label && label !== CRM_STAGE_LABEL[s.key] ? { label: label.slice(0, 60) } : {}), ...(s.hidden ? { hidden: true } : {}) };
  }
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  return crmStageSettings();
}
