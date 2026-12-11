/** Commercial : pipeline des affaires (onglet « Affaires » du rôle commercial, écran « Opportunités » du bureau). */
import { useCallback, useState } from 'react';
import { ScrollView, View, RefreshControl, Pressable, Linking, StyleSheet, TextInput } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { Text } from '@/lib/AppText';
import { apiGet } from '@/lib/api';
import { Loading, eur, dateBE, ScreenHeader } from '@/lib/ui';
import { T } from '@/lib/theme';
// (copie des libellés de packages/shared/enums.ts : l'appli n'embarque pas ce paquet)
export const CRM_OPEN_STAGES = ['to_prospect', 'first_contact', 'awaiting_reply', 'interested', 'meeting_planned', 'meeting_done', 'offer_sent', 'first_job', 'follow_later'] as const;
export const CRM_STAGE_LABEL: Record<string, string> = {
  to_prospect: 'À prospecter', first_contact: 'Premier contact effectué', awaiting_reply: 'En attente de réponse', interested: 'Prospect intéressé',
  meeting_planned: 'Rendez-vous planifié', meeting_done: 'Rendez-vous effectué', offer_sent: 'Offre envoyée', first_job: 'Première intervention à réaliser',
  won: 'Client acquis', follow_later: 'À relancer plus tard', lost: 'Prospect perdu', archived: 'Sans suite',
};
/** Libellés réglés par la direction (réponse de /api/crm : `stages`), qui priment sur ceux ci-dessus. */
export function setCrmStageLabels(stages: { key: string; label: string }[] | undefined) {
  for (const x of stages ?? []) CRM_STAGE_LABEL[x.key] = x.label;
}
export const CRM_CLIENT_TYPE_LABEL: Record<string, string> = {
  particulier: 'Particulier', syndic: 'Syndic', conseil_copro: 'Conseil de copropriété', promoteur: 'Promoteur',
  architecte: 'Architecte / bureau d’études', entreprise: 'Entreprise', commerce: 'Commerce / horeca', public: 'Pouvoir public', autre: 'Autre',
};
export const CRM_ACTIVITY_LABEL: Record<string, string> = {
  call: 'Appel', email: 'E-mail', sms: 'SMS / WhatsApp', meeting: 'Rendez-vous', visit: 'Visite technique', quote: 'Devis', note: 'Note',
};
export const CRM_ARCHIVE_REASON_LABEL: Record<string, string> = {
  spam: 'Spam / démarchage', doublon: 'Doublon', hors_zone: 'Hors zone', hors_metier: 'Pas notre métier',
  injoignable: 'Client injoignable', pas_de_projet: 'Pas de vrai projet', autre: 'Autre',
};
export const CRM_LOST_LABEL: Record<string, string> = { prix: 'Prix', delai: 'Délai', sans_reponse: 'Sans réponse', concurrent: 'Concurrent choisi', projet_annule: 'Projet annulé', hors_zone: 'Hors zone', autre: 'Autre' };
export const CRM_SOURCES = ['Site internet', 'Appel', 'E-mail', 'Recommandation', 'Client existant', 'Réseaux sociaux', 'Salon / événement', 'Prospection', 'Panneau de chantier', 'Partenaire'];

export interface CrmCard {
  id: string; title: string; stage: string; estimatedValue: number | null; urgent: boolean;
  nextActionOn: string | null; nextActionNote: string | null; clientType: string | null; source: string | null;
  contact: { id: string; name: string; phone: string | null; email: string | null } | null;
  acp: { id: string; name: string } | null;
  activities: { kind: string; at: string }[];
  photos: { id: string }[];
}

const dayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
export function due(iso: string | null): 'late' | 'today' | 'later' | null {
  if (!iso) return null;
  const t = new Date(iso).getTime(); const s = dayStart();
  return t < s ? 'late' : t < s + 864e5 ? 'today' : 'later';
}
export const ago = (iso: string | null) => {
  if (!iso) return '';
  const d = Math.floor((dayStart() + 864e5 - new Date(iso).getTime()) / 864e5);
  return d <= 0 ? 'aujourd’hui' : d === 1 ? 'hier' : `il y a ${d} j`;
};
export const callTo = (phone: string) => Linking.openURL(`tel:${phone.replace(/[^\d+]/g, '')}`);

export function Pipeline({ asTab }: { asTab?: boolean }) {
  const router = useRouter();
  const [data, setData] = useState<{ columns: { stage: string; items: CrmCard[] }[]; today: CrmCard[]; noAction: number; stages?: { key: string; label: string }[] } | null>(null);
  const [stage, setStage] = useState<string>('all');
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    try { const d = await apiGet<NonNullable<typeof data>>(`/api/crm${mine ? '?mine=1' : ''}`); setCrmStageLabels(d.stages); setData(d); setErr(''); } catch (e) { setErr((e as Error).message); }
  }, [mine]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  if (!data) return err ? <Text style={{ padding: 24, color: T.crit }}>{err}</Text> : <Loading />;

  const match = (o: CrmCard) => !q.trim() || [o.title, o.contact?.name, o.acp?.name].some((x) => x?.toLowerCase().includes(q.trim().toLowerCase()));
  const cols = data.columns.map((c) => ({ ...c, items: c.items.filter(match) }));
  const shown = stage === 'all' ? cols : cols.filter((c) => c.stage === stage);
  const total = cols.reduce((s, c) => s + c.items.reduce((t, o) => t + (o.estimatedValue ?? 0), 0), 0);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: T.paper }}
      contentContainerStyle={{ ...T.content, gap: 16, paddingBottom: 110 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
    >
      {asTab && <ScreenHeader eyebrow="Commercial" title="Mes affaires" description={`${cols.reduce((s, c) => s + c.items.length, 0)} en cours · ${eur(total)} HT`} />}

      <Pressable style={s.newBtn} onPress={() => router.push('/affaire/nouvelle' as never)} accessibilityRole="button">
        <Feather name="plus" size={18} color="#fff" /><Text style={{ color: '#fff', fontWeight: '700', fontSize: 15 }}>Nouvelle affaire</Text>
      </Pressable>

      {data.today.filter(match).length > 0 && (
        <View style={s.todayBox}>
          <Text style={s.h}>À faire aujourd’hui</Text>
          {data.today.filter(match).map((o) => (
            <Pressable key={o.id} style={s.todayRow} onPress={() => router.push(`/affaire/${o.id}` as never)}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontWeight: '700', color: T.ink }}>{o.nextActionNote || 'Prochaine action'}</Text>
                <Text style={{ color: due(o.nextActionOn) === 'late' ? T.crit : T.ink2, fontSize: 12 }}>
                  {due(o.nextActionOn) === 'late' ? `En retard · ${dateBE(o.nextActionOn)}` : 'Aujourd’hui'} · {o.contact?.name ?? o.acp?.name ?? o.title}
                </Text>
              </View>
              {o.contact?.phone && <Pressable hitSlop={8} style={s.round} onPress={() => callTo(o.contact!.phone!)}><Feather name="phone" size={17} color={T.primary} /></Pressable>}
            </Pressable>
          ))}
        </View>
      )}

      <View style={{ flexDirection: 'row', gap: 8 }}>
        <TextInput style={s.search} placeholder="Client, projet…" placeholderTextColor={T.ink3} value={q} onChangeText={setQ} />
        <Pressable style={[s.chip, mine && s.chipOn]} onPress={() => setMine(!mine)}><Text style={[s.chipTxt, mine && s.chipTxtOn]}>Mes affaires</Text></Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {[{ stage: 'all', n: cols.reduce((s2, c) => s2 + c.items.length, 0) }, ...cols.map((c) => ({ stage: c.stage, n: c.items.length }))].map((c) => (
          <Pressable key={c.stage} style={[s.chip, stage === c.stage && s.chipOn]} onPress={() => setStage(c.stage)}>
            <Text style={[s.chipTxt, stage === c.stage && s.chipTxtOn]}>{c.stage === 'all' ? 'Toutes' : CRM_STAGE_LABEL[c.stage]} {c.n}</Text>
          </Pressable>
        ))}
      </ScrollView>

      {shown.map((col) => (
        <View key={col.stage} style={{ gap: 8 }}>
          {stage === 'all' && <Text style={s.h}>{CRM_STAGE_LABEL[col.stage]} · {col.items.length}</Text>}
          {col.items.length === 0 && <Text style={{ color: T.ink3, fontSize: 13 }}>Aucune affaire</Text>}
          {col.items.map((o) => <DealCard key={o.id} o={o} onPress={() => router.push(`/affaire/${o.id}` as never)} />)}
        </View>
      ))}
    </ScrollView>
  );
}

function DealCard({ o, onPress }: { o: CrmCard; onPress: () => void }) {
  const st = due(o.nextActionOn);
  const last = o.activities?.[0];
  return (
    <Pressable style={({ pressed }) => [s.card, pressed && { opacity: 0.85 }]} onPress={onPress} accessibilityRole="button">
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
        <Text style={{ color: T.ink2, fontSize: 12, fontWeight: '600', flex: 1 }} numberOfLines={1}>{o.contact?.name ?? o.acp?.name ?? 'Client à préciser'}</Text>
        {o.clientType && <Text style={s.type}>{CRM_CLIENT_TYPE_LABEL[o.clientType] ?? o.clientType}</Text>}
      </View>
      <Text style={{ fontWeight: '700', color: T.ink, fontSize: 15 }}>{o.title}</Text>
      {o.estimatedValue != null && <Text style={{ fontWeight: '700', color: T.ink }}>{eur(o.estimatedValue)} HT</Text>}
      <Text style={{ fontSize: 12, color: st === 'late' ? T.crit : st === 'today' ? T.warn : o.nextActionOn ? T.ink2 : T.ink3, fontWeight: st === 'late' || st === 'today' ? '700' : '400' }}>
        {o.nextActionOn ? `${st === 'today' ? 'Aujourd’hui' : dateBE(o.nextActionOn)}${o.nextActionNote ? ` · ${o.nextActionNote}` : ''}` : 'Pas de prochaine action'}
      </Text>
      {last && <Text style={{ fontSize: 11.5, color: T.ink3 }}>{CRM_ACTIVITY_LABEL[last.kind] ?? last.kind} {ago(last.at)}</Text>}
      {(o.contact?.phone || o.contact?.email) && (
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
          {o.contact?.phone && <Pressable hitSlop={6} style={s.round} onPress={() => callTo(o.contact!.phone!)}><Feather name="phone" size={16} color={T.primary} /></Pressable>}
          {o.contact?.email && <Pressable hitSlop={6} style={s.round} onPress={() => Linking.openURL(`mailto:${o.contact!.email}`)}><Feather name="mail" size={16} color={T.primary} /></Pressable>}
        </View>
      )}
    </Pressable>
  );
}

export const s = StyleSheet.create({
  h: { fontSize: 11, fontWeight: '700', letterSpacing: 1.1, textTransform: 'uppercase', color: T.ink2 },
  newBtn: { flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: T.primary, borderRadius: 16, paddingVertical: 14 },
  todayBox: { backgroundColor: T.surface, borderRadius: 18, borderWidth: 1, borderColor: T.line, padding: 14, gap: 4 },
  todayRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderTopWidth: 1, borderTopColor: T.line },
  round: { width: 38, height: 38, borderRadius: 19, backgroundColor: T.primarySoft, alignItems: 'center', justifyContent: 'center' },
  search: { flex: 1, backgroundColor: T.surface, borderRadius: 14, borderWidth: 1, borderColor: T.line, paddingHorizontal: 14, minHeight: 44, color: T.ink },
  chip: { paddingHorizontal: 14, minHeight: 40, borderRadius: 20, borderWidth: 1, borderColor: T.line, backgroundColor: T.surface, justifyContent: 'center' },
  chipOn: { backgroundColor: T.primary, borderColor: T.primary },
  chipTxt: { color: T.ink2, fontWeight: '600', fontSize: 13 },
  chipTxtOn: { color: '#fff' },
  card: { backgroundColor: T.surface, borderRadius: 18, borderWidth: 1, borderColor: T.line, padding: 14, gap: 4 },
  type: { fontSize: 10.5, color: T.primary, backgroundColor: T.primarySoft, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, overflow: 'hidden', fontWeight: '700' },
});
