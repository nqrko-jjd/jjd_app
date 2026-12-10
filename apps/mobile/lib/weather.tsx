import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Text } from '@/lib/AppText';
import { apiGet } from '@/lib/api';
import { T } from '@/lib/theme';

/** Météo du planning (même source et mêmes règles que le site : /api/planning/weather, Open-Meteo). */
export interface DayWeather { date: string; code: number; tmax: number | null; tmin: number | null; rain: number | null; rainProb: number | null; gust: number | null }

export function weatherInfo(code: number): { icon: string; label: string } {
  if (code === 0) return { icon: '☀️', label: 'Ensoleillé' };
  if (code === 1) return { icon: '🌤️', label: 'Plutôt ensoleillé' };
  if (code === 2) return { icon: '⛅', label: 'Partiellement nuageux' };
  if (code === 3) return { icon: '☁️', label: 'Couvert' };
  if (code === 45 || code === 48) return { icon: '🌫️', label: 'Brouillard' };
  if (code >= 51 && code <= 57) return { icon: '🌦️', label: 'Bruine' };
  if (code >= 61 && code <= 67) return { icon: '🌧️', label: 'Pluie' };
  if (code >= 71 && code <= 77) return { icon: '🌨️', label: 'Neige' };
  if (code >= 80 && code <= 82) return { icon: '🌦️', label: 'Averses' };
  if (code === 85 || code === 86) return { icon: '🌨️', label: 'Averses de neige' };
  if (code >= 95) return { icon: '⛈️', label: 'Orage' };
  return { icon: '🌡️', label: 'Météo' };
}

export function weatherWarnings(w: DayWeather): string[] {
  const out: string[] = [];
  if ((w.rain ?? 0) >= 5 || ((w.rain ?? 0) >= 2 && (w.rainProb ?? 0) >= 70)) out.push(`pluie ${w.rain} mm`);
  if (w.tmin !== null && w.tmin <= 0) out.push(`gel ${Math.round(w.tmin)}°`);
  if ((w.code >= 71 && w.code <= 77) || w.code === 85 || w.code === 86) out.push('neige');
  if (w.code === 56 || w.code === 57 || w.code === 66 || w.code === 67) out.push('verglas');
  if (w.code >= 95) out.push('orage');
  if ((w.gust ?? 0) >= 60) out.push(`rafales ${Math.round(w.gust!)} km/h`);
  return out;
}

/** Prévisions par jour (clé AAAA-MM-JJ), rechargées à chaque retour sur l'écran. */
export function useWeather(): Map<string, DayWeather> {
  const [map, setMap] = useState<Map<string, DayWeather>>(new Map());
  useFocusEffect(useCallback(() => {
    apiGet<{ days: DayWeather[] }>('/api/planning/weather').then((r) => setMap(new Map(r.days.map((d) => [d.date, d])))).catch(() => {});
  }, []));
  return map;
}

/** Pastille : picto, min/max, pluie ; en orange quand le temps peut gêner un chantier extérieur. `detail` ajoute la raison. */
export function WeatherBadge({ w, detail = false }: { w?: DayWeather; detail?: boolean }) {
  if (!w) return null;
  const { icon, label } = weatherInfo(w.code);
  const warn = weatherWarnings(w);
  const temp = w.tmin !== null && w.tmax !== null ? `${Math.round(w.tmin)}°/${Math.round(w.tmax)}°` : '';
  const rain = (w.rain ?? 0) >= 1 ? ` · ${Math.round(w.rain!)} mm` : '';
  return (
    <View accessibilityLabel={`${label} ${temp}${rain}`} style={{ alignItems: 'center', gap: 2, alignSelf: 'flex-start', borderRadius: 12, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: warn.length ? T.warnSoft : 'transparent' }}>
      <Text style={{ fontSize: detail ? 44 : 34, lineHeight: detail ? 50 : 40 }}>{icon}</Text>
      <Text style={{ fontSize: 13, fontWeight: '700', color: warn.length ? T.warn : T.ink2 }}>
        {temp}{rain}{detail && warn.length ? ` · ${warn.join(', ')}` : detail ? ` · ${label.toLowerCase()}` : ''}
      </Text>
    </View>
  );
}
