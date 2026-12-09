import { NotificationBridge } from '@/lib/notifications';
import { useEffect } from 'react';
import { TextInput, View, Text } from 'react-native';
import { isDemoEnvironment } from '@/lib/api';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Manrope_700Bold } from '@expo-google-fonts/manrope';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as SplashScreen from 'expo-splash-screen';
import {
  useFonts,
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_600SemiBold,
  DMSans_700Bold,
  DMSans_800ExtraBold,
} from '@expo-google-fonts/dm-sans';
import { SessionProvider, useSession } from '@/lib/session';
import { T } from '@/lib/theme';
import { Intro } from '@/lib/Intro';
import { LocaleProvider, useLocale } from '@/lib/i18n';
import { tr } from '@/lib/i18n';

SplashScreen.preventAutoHideAsync().catch(() => {});
// Les champs de saisie n'ont pas de variante custom par graisse — DM Sans normale suffit partout.
const TextInputAny = TextInput as any;
TextInputAny.defaultProps = { ...TextInputAny.defaultProps, style: [{ fontFamily: 'DMSans_400Regular' }, TextInputAny.defaultProps?.style] };

function Guard() {
  const { user, loading } = useSession();
  const { applyServerLocale } = useLocale();
  useEffect(() => { applyServerLocale(user?.locale); }, [user?.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    const first = segments[0] as string | undefined;
    const onLogin = first === 'login' || first === 'portail-login';
    const inPortal = first === '(portail)' || first === 'espace';
    if (!user && !onLogin) router.replace('/login');
    else if (user && user.role === 'client') {
      // un client ne voit que son espace, jamais les écrans de l'équipe
      if (!inPortal) router.replace('/accueil' as never);
    } else if (user && (onLogin || inPortal)) router.replace('/');
  }, [user, loading, segments, router]);

  return (<>
    {user && isDemoEnvironment() && <View style={{ backgroundColor: '#fff3cd', padding: 8 }}><Text style={{ textAlign: 'center', color: '#664d03' }}>Démonstration — données fictives</Text></View>}
    <Stack
      screenOptions={{
        contentStyle: { backgroundColor: T.paper },
        headerStyle: { backgroundColor: T.surface },
        headerTitleStyle: { color: T.ink, fontWeight: '700', fontFamily: T.headingFont },
        headerTintColor: T.primary,
        headerShadowVisible: false,
        headerBackTitle: tr('Retour'),
      }}
    >
      {/* écran d'aiguillage au lancement : sans en-tête (sinon « index » s'affiche en titre, notamment sur iPad) */}
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="login" options={{ headerShown: false }} />
      <Stack.Screen name="portail-login" options={{ headerShown: false }} />
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="(portail)" options={{ headerShown: false }} />
    </Stack></>
  );
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    Manrope_700Bold,
    DMSans_400Regular,
    DMSans_500Medium,
    DMSans_600SemiBold,
    DMSans_700Bold,
    DMSans_800ExtraBold,
  });

  useEffect(() => {
    if (fontsLoaded) SplashScreen.hideAsync().catch(() => {});
  }, [fontsLoaded]);

  if (!fontsLoaded) return null;

  return (
    <SafeAreaProvider>
      <LocaleProvider>
      <SessionProvider>
        <StatusBar style="dark" />
        <Guard />
        <NotificationBridge />
        <Intro />
      </SessionProvider>
      </LocaleProvider>
    </SafeAreaProvider>
  );
}
