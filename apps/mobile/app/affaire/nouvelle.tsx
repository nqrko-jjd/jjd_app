/** Nouvelle affaire, saisie sur le terrain : client existant ou nouveau (nom + téléphone), type, origine, budget, prochaine action. */
import { useEffect, useState } from 'react';
import { ScrollView, View, Pressable, TextInput, Alert } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { Text } from '@/lib/AppText';
import { apiGet, apiSend } from '@/lib/api';
import { T } from '@/lib/theme';
import { tr } from '@/lib/i18n';
import { s, CRM_CLIENT_TYPE_LABEL, CRM_SOURCES } from '@/lib/crm';

interface C { id: string; name: string; city: string | null }
const iso = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default function NouvelleAffaire() {
  const router = useRouter();
  const [title, setTitle] = useState('');
  const [q, setQ] = useState('');
  const [all, setAll] = useState<C[]>([]);
  const [contact, setContact] = useState<C | null>(null);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [type, setType] = useState('particulier');
  const [source, setSource] = useState('Appel');
  const [value, setValue] = useState('');
  const [next, setNext] = useState(1);
  const [nextNote, setNextNote] = useState('Premier appel');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { apiGet<{ items: C[] } | C[]>('/api/contacts?type=client').then((r) => setAll(Array.isArray(r) ? r : r.items)).catch(() => {}); }, []);
  const hits = q.trim().length >= 2 && !contact ? all.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 6) : [];

  async function save() {
    if (title.trim().length < 2) { Alert.alert('Nouvelle affaire', 'Décrivez le projet en quelques mots.'); return; }
    setBusy(true);
    try {
      const body = {
        title: title.trim(), clientType: type, source, estimatedValue: value ? Number(value.replace(',', '.')) : null,
        nextActionOn: iso(next), nextActionNote: nextNote.trim() || null, note: note.trim() || null,
        ...(contact ? { contactId: contact.id } : q.trim().length >= 2 ? { newContact: { name: q.trim(), phone: phone.trim() || null, email: email.trim() || null } } : {}),
      };
      const r = await apiSend<{ opportunity: { id: string } }>('/api/crm', 'POST', body, false) as { opportunity: { id: string } };
      router.replace(`/affaire/${r.opportunity.id}` as never);
    } catch (e) { Alert.alert('Erreur', (e as Error).message); } finally { setBusy(false); }
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: T.paper }} contentContainerStyle={{ ...T.content, gap: 14, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: 'Nouvelle affaire', headerBackTitle: tr('Retour') }} />
      <Field label="Projet / besoin *"><TextInput style={s.search} placeholder="ex. Salle de bain, entretien d’immeuble…" placeholderTextColor={T.ink3} value={title} onChangeText={setTitle} /></Field>
      <Field label="Client">
        {contact ? (
          <Pressable style={[s.chip, s.chipOn, { alignSelf: 'flex-start' }]} onPress={() => { setContact(null); setQ(''); }}><Text style={s.chipTxtOn}>{contact.name}  ✕</Text></Pressable>
        ) : <>
          <TextInput style={s.search} placeholder="Rechercher ou saisir un nouveau client" placeholderTextColor={T.ink3} value={q} onChangeText={setQ} />
          {hits.map((c) => <Pressable key={c.id} style={s.todayRow} onPress={() => setContact(c)}><Text style={{ color: T.ink, fontWeight: '600' }}>{c.name}</Text><Text style={{ color: T.ink2 }}>{c.city ?? ''}</Text></Pressable>)}
          {q.trim().length >= 2 && <>
            <Text style={{ color: T.ink2, fontSize: 12 }}>Nouveau client « {q.trim()} » :</Text>
            <TextInput style={s.search} placeholder="Téléphone" keyboardType="phone-pad" placeholderTextColor={T.ink3} value={phone} onChangeText={setPhone} />
            <TextInput style={s.search} placeholder="E-mail" keyboardType="email-address" autoCapitalize="none" placeholderTextColor={T.ink3} value={email} onChangeText={setEmail} />
          </>}
        </>}
      </Field>
      <Field label="Type de client"><Chips options={Object.entries(CRM_CLIENT_TYPE_LABEL)} value={type} onChange={setType} /></Field>
      <Field label="Origine"><Chips options={CRM_SOURCES.map((x) => [x, x])} value={source} onChange={setSource} /></Field>
      <Field label="Budget estimé HT (€)"><TextInput style={s.search} keyboardType="decimal-pad" placeholder="si connu" placeholderTextColor={T.ink3} value={value} onChangeText={setValue} /></Field>
      <Field label="Prochaine action">
        <Chips options={[['0', 'Aujourd’hui'], ['1', 'Demain'], ['3', 'Dans 3 j'], ['7', '1 semaine']]} value={String(next)} onChange={(v) => setNext(Number(v))} />
        <TextInput style={s.search} placeholder="ex. Rappeler, fixer la visite…" placeholderTextColor={T.ink3} value={nextNote} onChangeText={setNextNote} />
      </Field>
      <Field label="Notes"><TextInput style={[s.search, { minHeight: 80, textAlignVertical: 'top', paddingTop: 12 }]} multiline placeholder="Ce que le client attend, contraintes…" placeholderTextColor={T.ink3} value={note} onChangeText={setNote} /></Field>
      <Pressable disabled={busy} style={[s.newBtn, busy && { opacity: 0.6 }]} onPress={save}><Text style={{ color: '#fff', fontWeight: '700', fontSize: 15 }}>Créer l’affaire</Text></Pressable>
    </ScrollView>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <View style={{ gap: 8 }}><Text style={s.h}>{label}</Text>{children}</View>;
}
function Chips({ options, value, onChange }: { options: (readonly [string, string] | string[])[]; value: string; onChange: (v: string) => void }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {options.map(([k, l]) => <Pressable key={k} style={[s.chip, value === k && s.chipOn]} onPress={() => onChange(k!)}><Text style={[s.chipTxt, value === k && s.chipTxtOn]}>{l}</Text></Pressable>)}
    </View>
  );
}
