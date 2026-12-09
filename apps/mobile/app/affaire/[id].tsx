/** Fiche affaire (commercial) : appeler, noter l'échange, fixer la suite, photos de visite, devis, clôturer. */
import { useCallback, useState } from 'react';
import { ScrollView, View, Pressable, Linking, TextInput, Alert, Image, RefreshControl } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { Text } from '@/lib/AppText';
import { apiGet, apiSend, apiUploadPhoto, API_URL } from '@/lib/api';
import { Loading, eur, dateBE } from '@/lib/ui';
import { T } from '@/lib/theme';
import { tr } from '@/lib/i18n';
import { s, due, callTo, CRM_STAGE_LABEL, CRM_OPEN_STAGES, CRM_CLIENT_TYPE_LABEL, CRM_ACTIVITY_LABEL, CRM_ARCHIVE_REASON_LABEL, CRM_LOST_LABEL } from '@/lib/crm';

interface Deal {
  id: string; title: string; stage: string; estimatedValue: number | null; clientType: string | null; source: string | null;
  nextActionOn: string | null; nextActionNote: string | null; note: string | null; createdAt: string;
  accessNotes: string | null; visitPreference: string | null; archivedReason: string | null; lostReason: string | null;
  contact: { id: string; name: string; phone: string | null; email: string | null; address: string | null; postalCode: string | null; city: string | null } | null;
  acp: { id: string; name: string } | null;
  worksite: { id: string; ref: string } | null;
  photos: { id: string; url: string; thumbUrl: string | null }[];
  activities: { id: string; kind: string; at: string; note: string | null; authorName: string | null }[];
}
interface Quote { id: string; number: string | null; draftRef: string | null; status: string; totalHt: number }
const QUOTE_STATUS: Record<string, string> = { draft: 'Brouillon', sent: 'Envoyé', accepted: 'Accepté', declined: 'Refusé', cancelled: 'Annulé' };
const KINDS = ['call', 'email', 'sms', 'meeting', 'visit', 'note'] as const;
const ICON: Record<string, keyof typeof Feather.glyphMap> = { call: 'phone', email: 'mail', sms: 'message-square', meeting: 'users', visit: 'search', quote: 'file-text', note: 'edit-3' };
const iso = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const abs = (u: string) => (u.startsWith('http') ? u : `${API_URL}${u}`);

export default function Affaire() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [d, setD] = useState<{ opportunity: Deal; quotes: Quote[] } | null>(null);
  const [kind, setKind] = useState<string>('call');
  const [note, setNote] = useState('');
  const [next, setNext] = useState(2);
  const [nextNote, setNextNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => { try { setD(await apiGet(`/api/crm/${id}`)); } catch (e) { Alert.alert('Affaire', (e as Error).message); } }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  if (!d) return <Loading />;
  const o = d.opportunity;
  const open = (CRM_OPEN_STAGES as readonly string[]).includes(o.stage);
  const addr = o.contact && [o.contact.address, [o.contact.postalCode, o.contact.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');

  async function run(fn: () => Promise<unknown>, back = false) {
    setBusy(true);
    try { await fn(); if (back) router.back(); else await load(); }
    catch (e) { Alert.alert('Erreur', (e as Error).message); }
    finally { setBusy(false); }
  }
  const save = () => run(async () => {
    await apiSend(`/api/crm/${o.id}/activities`, 'POST', { kind, note: note.trim() || null, nextActionOn: next >= 0 ? iso(next) : null, nextActionNote: nextNote.trim() || null }, false);
    setNote(''); setNextNote('');
  });
  const photo = async (camera: boolean) => {
    const perm = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const r = camera ? await ImagePicker.launchCameraAsync({ quality: 0.7 }) : await ImagePicker.launchImageLibraryAsync({ quality: 0.7, allowsMultipleSelection: true });
    if (r.canceled) return;
    await run(async () => { for (const a of r.assets) await apiUploadPhoto(`/api/crm/${o.id}/photos`, a.uri); });
  };
  const moveTo = (stage: string) => run(() => apiSend(`/api/crm/${o.id}`, 'PATCH', { stage }, false));
  const close = () => Alert.alert('Clôturer l’affaire', undefined, [
    { text: 'Gagnée → chantier', onPress: () => run(async () => { const r = await apiSend<{ worksite: { id: string } }>(`/api/crm/${o.id}/win`, 'POST', {}, false) as { worksite: { id: string } }; router.replace(`/chantier/${r.worksite.id}` as never); }) },
    { text: 'Perdue…', onPress: () => Alert.alert('Pourquoi perdue ?', undefined, [...Object.entries(CRM_LOST_LABEL).map(([k, l]) => ({ text: l, onPress: () => run(() => apiSend(`/api/crm/${o.id}`, 'PATCH', { stage: 'lost', lostReason: k, nextActionOn: null, nextActionNote: null }, false), true) })), { text: tr('Annuler'), style: 'cancel' as const }]) },
    { text: 'Sans suite…', onPress: () => Alert.alert('Pourquoi sans suite ?', 'Elle reste consultable et peut revenir dans la pipeline.', [...Object.entries(CRM_ARCHIVE_REASON_LABEL).map(([k, l]) => ({ text: l, onPress: () => run(() => apiSend(`/api/crm/${o.id}/archive`, 'POST', { reason: k }, false), true) })), { text: tr('Annuler'), style: 'cancel' as const }]) },
    { text: 'Supprimer définitivement', style: 'destructive', onPress: () => Alert.alert('Supprimer cette affaire ?', 'Photos et journal compris, sans retour possible.', [{ text: tr('Annuler'), style: 'cancel' }, { text: 'Supprimer', style: 'destructive', onPress: () => run(() => apiSend(`/api/crm/${o.id}`, 'DELETE', undefined, false), true) }]) },
    { text: tr('Annuler'), style: 'cancel' },
  ]);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: T.paper }} contentContainerStyle={{ ...T.content, gap: 16, paddingBottom: 60 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}>
      <Stack.Screen options={{ title: CRM_STAGE_LABEL[o.stage] ?? 'Affaire', headerBackTitle: tr('Retour') }} />

      <View style={s.card}>
        <Text style={{ color: T.ink2, fontSize: 12, fontWeight: '600' }}>{o.clientType ? CRM_CLIENT_TYPE_LABEL[o.clientType] : 'Affaire'}{o.source ? ` · ${o.source}` : ''}</Text>
        <Text style={{ fontSize: 20, fontWeight: '800', color: T.ink }}>{o.title}</Text>
        <Text style={{ fontWeight: '700', color: T.ink }}>{o.contact?.name ?? 'Client à préciser'}</Text>
        {o.acp && <Text style={{ color: T.ink2 }}>🏢 {o.acp.name}</Text>}
        {addr ? <Text style={{ color: T.ink2 }}>{addr}</Text> : null}
        {o.estimatedValue != null && <Text style={{ fontWeight: '800', fontSize: 17, color: T.ink, marginTop: 4 }}>{eur(o.estimatedValue)} HT</Text>}
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          {o.contact?.phone && <Btn icon="phone" label="Appeler" onPress={() => callTo(o.contact!.phone!)} primary />}
          {o.contact?.phone && <Btn icon="message-circle" label="WhatsApp" onPress={() => Linking.openURL(`https://wa.me/${o.contact!.phone!.replace(/[^\d]/g, '').replace(/^0/, '32')}`)} />}
          {o.contact?.email && <Btn icon="mail" label="E-mail" onPress={() => Linking.openURL(`mailto:${o.contact!.email}?subject=${encodeURIComponent(o.title)}`)} />}
          {addr ? <Btn icon="navigation" label="Itinéraire" onPress={() => Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addr)}`)} /> : null}
        </View>
      </View>

      <View style={s.card}>
        <Text style={s.h}>Prochaine action</Text>
        <Text style={{ color: due(o.nextActionOn) === 'late' ? T.crit : due(o.nextActionOn) === 'today' ? T.warn : T.ink, fontWeight: '700' }}>
          {o.nextActionOn ? `${dateBE(o.nextActionOn)}${o.nextActionNote ? ` · ${o.nextActionNote}` : ''}` : 'Aucune — fixez-en une ci-dessous'}
        </Text>
      </View>

      {open && <View style={s.card}>
        <Text style={s.h}>Noter un échange</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {KINDS.map((k) => <Pressable key={k} style={[s.chip, kind === k && s.chipOn, { flexDirection: 'row', gap: 6, alignItems: 'center' }]} onPress={() => setKind(k)}><Feather name={ICON[k]} size={14} color={kind === k ? '#fff' : T.ink2} /><Text style={[s.chipTxt, kind === k && s.chipTxtOn]}>{CRM_ACTIVITY_LABEL[k]}</Text></Pressable>)}
        </View>
        <TextInput style={[s.search, { minHeight: 90, textAlignVertical: 'top', paddingTop: 12 }]} multiline placeholder="Ce qui a été dit, mesures, points à chiffrer…" placeholderTextColor={T.ink3} value={note} onChangeText={setNote} />
        <Text style={{ color: T.ink2, fontSize: 12, fontWeight: '600' }}>Et ensuite</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {[[1, 'Demain'], [2, 'Dans 2 j'], [3, 'Dans 3 j'], [7, '1 semaine'], [-1, 'Rien']].map(([n, l]) => <Pressable key={l} style={[s.chip, next === n && s.chipOn]} onPress={() => setNext(n as number)}><Text style={[s.chipTxt, next === n && s.chipTxtOn]}>{l}</Text></Pressable>)}
        </View>
        {next >= 0 && <TextInput style={s.search} placeholder="Prochaine action : envoyer le devis, rappeler…" placeholderTextColor={T.ink3} value={nextNote} onChangeText={setNextNote} />}
        <Pressable disabled={busy || (kind === 'note' && !note.trim())} style={[s.newBtn, busy && { opacity: 0.6 }]} onPress={save}><Text style={{ color: '#fff', fontWeight: '700' }}>Enregistrer</Text></Pressable>
      </View>}

      {open && <View style={s.card}>
        <Text style={s.h}>Étape</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {CRM_OPEN_STAGES.map((st) => <Pressable key={st} disabled={busy} style={[s.chip, o.stage === st && s.chipOn]} onPress={() => moveTo(st)}><Text style={[s.chipTxt, o.stage === st && s.chipTxtOn]}>{CRM_STAGE_LABEL[st]}</Text></Pressable>)}
        </ScrollView>
      </View>}

      <View style={s.card}>
        <Text style={s.h}>Photos et notes de visite</Text>
        {o.photos.length > 0 && <ScrollView horizontal contentContainerStyle={{ gap: 8 }}>{o.photos.map((p) => <Image key={p.id} source={{ uri: abs(p.thumbUrl ?? p.url) }} style={{ width: 84, height: 84, borderRadius: 10 }} />)}</ScrollView>}
        {o.note ? <Text style={{ color: T.ink }}>{o.note}</Text> : null}
        {o.accessNotes ? <Text style={{ color: T.ink2 }}>Accès : {o.accessNotes}</Text> : null}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Btn icon="camera" label="Photo" onPress={() => photo(true)} />
          <Btn icon="image" label="Galerie" onPress={() => photo(false)} />
        </View>
      </View>

      <View style={s.card}>
        <Text style={s.h}>Devis</Text>
        {d.quotes.length === 0 && <Text style={{ color: T.ink3 }}>Aucun devis pour l’instant.</Text>}
        {d.quotes.map((q) => (
          <Pressable key={q.id} style={s.todayRow} onPress={() => router.push(`/document/${q.id}` as never)}>
            <Feather name="file-text" size={16} color={T.primary} />
            <Text style={{ flex: 1, fontWeight: '700', color: T.ink }}>{q.number ?? q.draftRef ?? 'Brouillon'} <Text style={{ color: T.ink2, fontWeight: '400' }}>· {QUOTE_STATUS[q.status] ?? q.status}</Text></Text>
            <Text style={{ fontWeight: '700', color: T.ink }}>{eur(q.totalHt)}</Text>
          </Pressable>
        ))}
        {open && <Text style={{ color: T.ink2, fontSize: 12 }}>Les devis se rédigent sur new.jjd (bouton « Préparer le devis » de l’affaire) ; ici vous les consultez et les envoyez.</Text>}
        {o.worksite && <Btn icon="home" label={`Chantier ${o.worksite.ref}`} onPress={() => router.push(`/chantier/${o.worksite!.id}` as never)} />}
      </View>

      <View style={s.card}>
        <Text style={s.h}>Journal</Text>
        {o.activities.length === 0 && <Text style={{ color: T.ink3 }}>Aucun échange noté.</Text>}
        {o.activities.map((a) => (
          <View key={a.id} style={{ flexDirection: 'row', gap: 10, paddingVertical: 6 }}>
            <Feather name={ICON[a.kind] ?? 'circle'} size={16} color={T.primary} style={{ marginTop: 2 }} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '700', color: T.ink }}>{CRM_ACTIVITY_LABEL[a.kind] ?? a.kind} <Text style={{ color: T.ink2, fontWeight: '400', fontSize: 12 }}>· {dateBE(a.at)}{a.authorName ? ` · ${a.authorName}` : ''}</Text></Text>
              {a.note ? <Text style={{ color: T.ink }}>{a.note}</Text> : null}
            </View>
          </View>
        ))}
        <Text style={{ color: T.ink3, fontSize: 12 }}>Affaire créée le {dateBE(o.createdAt)}</Text>
      </View>

      {open ? <Pressable style={[s.chip, { alignSelf: 'center', paddingHorizontal: 22 }]} onPress={close}><Text style={s.chipTxt}>Clôturer : gagnée, perdue, sans suite…</Text></Pressable>
        : <View style={s.card}><Text style={s.h}>{CRM_STAGE_LABEL[o.stage]}{o.archivedReason ? ` · ${CRM_ARCHIVE_REASON_LABEL[o.archivedReason] ?? ''}` : ''}{o.lostReason ? ` · ${CRM_LOST_LABEL[o.lostReason] ?? ''}` : ''}</Text>
          {!(o.stage === 'won' && o.worksite) && <Btn icon="rotate-ccw" label="Remettre dans la pipeline" onPress={() => run(() => apiSend(`/api/crm/${o.id}/restore`, 'POST', {}, false))} />}</View>}
    </ScrollView>
  );
}

function Btn({ icon, label, onPress, primary }: { icon: keyof typeof Feather.glyphMap; label: string; onPress: () => void; primary?: boolean }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, minHeight: 42, borderRadius: 14, backgroundColor: primary ? T.primary : T.primarySoft }, pressed && { opacity: 0.8 }]}>
      <Feather name={icon} size={16} color={primary ? '#fff' : T.primary} />
      <Text style={{ color: primary ? '#fff' : T.primary, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );
}
