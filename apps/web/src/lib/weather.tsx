'use client';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useApi } from '@/lib/use-api';

/** Météo du planning (Open-Meteo via /api/planning/weather) : un picto, les températures et la pluie par jour. */
export interface DayWeather { date: string; code: number; tmax: number | null; tmin: number | null; rain: number | null; rainProb: number | null; gust: number | null }

/** Codes météo WMO → picto et libellé. */
export function weatherInfo(code: number): { icon: string; label: string } {
  if (code === 0) return { icon: '☀️', label: 'Ensoleillé' };
  if (code === 1) return { icon: '🌤️', label: 'Plutôt ensoleillé' };
  if (code === 2) return { icon: '⛅', label: 'Partiellement nuageux' };
  if (code === 3) return { icon: '☁️', label: 'Couvert' };
  if (code === 45 || code === 48) return { icon: '🌫️', label: code === 48 ? 'Brouillard givrant' : 'Brouillard' };
  if (code >= 51 && code <= 55) return { icon: '🌦️', label: 'Bruine' };
  if (code === 56 || code === 57) return { icon: '🌧️', label: 'Bruine verglaçante' };
  if (code >= 61 && code <= 65) return { icon: '🌧️', label: code === 65 ? 'Forte pluie' : code === 63 ? 'Pluie' : 'Pluie faible' };
  if (code === 66 || code === 67) return { icon: '🌧️', label: 'Pluie verglaçante' };
  if (code >= 71 && code <= 77) return { icon: '🌨️', label: 'Neige' };
  if (code >= 80 && code <= 82) return { icon: '🌦️', label: code === 82 ? 'Fortes averses' : 'Averses' };
  if (code === 85 || code === 86) return { icon: '🌨️', label: 'Averses de neige' };
  if (code >= 95) return { icon: '⛈️', label: 'Orage' };
  return { icon: '🌡️', label: 'Météo' };
}

/** Ce qui peut gêner un chantier extérieur : pluie marquée, gel, neige, orage, vent fort. */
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

const Ctx = createContext<Map<string, DayWeather>>(new Map());

export function WeatherProvider({ children }: { children: ReactNode }) {
  const { data } = useApi<{ days: DayWeather[] }>('/api/planning/weather');
  const map = useMemo(() => new Map((data?.days ?? []).map((d) => [d.date, d])), [data]);
  return <Ctx.Provider value={map}>{children}</Ctx.Provider>;
}

/** Petite pastille météo d'un jour (AAAA-MM-JJ) ; rien si le jour est hors prévisions. `compact` : picto + max seulement. */
export function DayWeatherBadge({ day, compact = false }: { day: string; compact?: boolean }) {
  const w = useContext(Ctx).get(day);
  if (!w) return null;
  const { icon, label } = weatherInfo(w.code);
  const warn = weatherWarnings(w);
  const temp = compact
    ? (w.tmax !== null ? `${Math.round(w.tmax)}°` : '')
    : (w.tmin !== null && w.tmax !== null ? `${Math.round(w.tmin)}°/${Math.round(w.tmax)}°` : '');
  const title = [
    label,
    w.tmin !== null && w.tmax !== null ? `${Math.round(w.tmin)}° à ${Math.round(w.tmax)}°` : '',
    w.rain ? `pluie ${w.rain} mm${w.rainProb !== null ? ` (${w.rainProb} %)` : ''}` : 'pas de pluie',
    w.gust !== null ? `rafales ${Math.round(w.gust)} km/h` : '',
    warn.length ? `⚠ chantier extérieur : ${warn.join(', ')}` : '',
  ].filter(Boolean).join(' · ');
  return (
    <span className={`wx-badge${warn.length ? ' warn' : ''}`} title={title} aria-label={title}>
      <span className="wx-icon">{icon}</span>
      {temp && <span className="wx-temp">{temp}</span>}
      {!compact && (w.rain ?? 0) >= 1 && <span className="wx-rain">{Math.round(w.rain!)} mm</span>}
    </span>
  );
}
