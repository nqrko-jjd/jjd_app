import { useCallback, useEffect, useState } from 'react';
import { Tabs } from 'expo-router';
import { View, type ColorValue } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '@/lib/session';
import { apiGet } from '@/lib/api';
import { T } from '@/lib/theme';
import { BrandHeader } from '@/lib/BrandHeader';
import { tr } from '@/lib/i18n';

type FeatherName = keyof typeof Feather.glyphMap;

// Pastille claire derrière l'icône active, comme la pilule de nav de la maquette de référence.
function Icon({ name, color, focused }: { name: FeatherName; color: ColorValue; focused: boolean }) {
  return (
    <View
      style={{
        width: 44,
        height: 30,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: focused ? T.primarySoft : 'transparent',
      }}
    >
      <Feather name={name} size={19} color={color} />
    </View>
  );
}

export default function TabsLayout() {
  const { user } = useSession();
  const insets = useSafeAreaInsets();
  const role = user?.role ?? 'worker';
  const worker = role === 'worker';
  const foreman = role === 'foreman';
  const office = role === 'admin' || role === 'office';
  const sales = role === 'sales'; // commercial : version bureau (affaires, chantiers, planning), pas le pointage terrain
  const staff = foreman || office;
  const store = role === 'storekeeper';

  const [unread, setUnread] = useState(0);
  const loadUnread = useCallback(async () => {
    try {
      const r = await apiGet<{ internal: number }>('/api/messagerie/unread-count');
      setUnread(r.internal);
    } catch {
      /* hors ligne */
    }
  }, []);
  useEffect(() => {
    if (sales) return; // la messagerie interne n'est pas ouverte au commercial
    loadUnread();
    const t = setInterval(loadUnread, 20000);
    return () => clearInterval(t);
  }, [loadUnread, sales]);

  const hide = { href: null as null } as const;
  const tab = (title: string, ic: FeatherName, badge?: number) => ({
    title: tr(title),
    tabBarIcon: ({ color, focused }: { color: ColorValue; focused: boolean }) => <Icon name={ic} color={color} focused={focused} />,
    tabBarBadge: badge && badge > 0 ? badge : undefined,
    tabBarBadgeStyle: { backgroundColor: T.gold, color: '#241c05', fontSize: 10, fontWeight: '800' as const },
  });

  return (
    <Tabs
      screenLayout={({ children, options }) => (
        <View style={{ flex: 1, backgroundColor: T.paper, paddingTop: options.headerShown === false ? insets.top : 0 }}>
          {options.headerShown === false && <BrandHeader />}
          {children}
        </View>
      )}
      screenOptions={{
        headerStyle: { backgroundColor: T.paper },
        headerTitleStyle: { color: T.ink, fontWeight: '700', fontFamily: T.headingFont },
        headerShadowVisible: false,
        tabBarActiveTintColor: T.primary,
        tabBarInactiveTintColor: T.ink2,
        // hauteur/marge basse calculées à partir de l'inset système (barre de navigation Android classique
        // à 3 boutons, home indicator iOS…) : un height fixe sans ça fait chevaucher les boutons système
        // sur la barre flottante, notamment sur les vieux Android sans navigation gestuelle.
        tabBarStyle: {
          backgroundColor: T.surface,
          borderTopWidth: 1,
          borderTopColor: T.line,
          height: 68 + insets.bottom,
          paddingTop: 10,
          paddingBottom: 8 + insets.bottom,
          shadowColor: '#0f2a20',
          shadowOpacity: 0.03,
          shadowRadius: 16,
          shadowOffset: { width: 0, height: -4 },
          elevation: 3,
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600', fontFamily: 'DMSans_600SemiBold' },
      }}
    >
      <Tabs.Screen name="index" options={worker || foreman ? {...tab('Aujourd’hui', 'grid'),headerShown:false} : hide} />
      <Tabs.Screen name="heures" options={worker ? tab('Mes heures', 'clock') : { ...hide, title: tr('Mes heures') }} />
      <Tabs.Screen name="dashboard" options={office ? {...tab('Accueil', 'grid'),headerShown:false} : hide} />
      <Tabs.Screen name="affaires" options={sales ? { ...tab('Affaires', 'trending-up'), headerShown: false } : hide} />
      <Tabs.Screen name="chantiers" options={staff || worker || sales ? {...tab('Chantiers', 'home'),headerShown:false} : hide} />
      <Tabs.Screen name="planning" options={staff || sales ? {...tab('Planning', 'calendar'),headerShown:false} : hide} />
      <Tabs.Screen name="magasin" options={store ? { ...tab('Magasin', 'package'), headerShown: false } : hide} />
      <Tabs.Screen name="preparations" options={store ? { ...tab('Préparations', 'clipboard'), headerShown: false } : hide} />
      <Tabs.Screen name="scan" options={store ? { ...tab('Scanner', 'maximize'), headerShown: false } : { ...hide, headerShown: false }} />
      <Tabs.Screen name="valider" options={{ ...hide, title: tr('À valider') }} />
      <Tabs.Screen name="messages" options={sales ? { ...hide, headerShown: false } : {...tab('Messages', 'message-circle', unread),headerShown:false}} />
      <Tabs.Screen name="plus" options={{...tab('Plus', 'more-horizontal'),headerShown:false}} />
      <Tabs.Screen name="compte" options={{ ...hide, title: tr('Mon compte') }} />
    </Tabs>
  );
}
