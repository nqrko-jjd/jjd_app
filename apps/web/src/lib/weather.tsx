'use client';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useApi } from '@/lib/use-api';

/** Météo du planning (Open-Meteo via /api/planning/weather) : un picto, les températures et la pluie par jour. */
export interface DayWeather { date: string; code: number; tmax: number | null; tmin: number | null; rain: number | null; rainProb: number | null; gust: number | null }

type Kind = 'sun' | 'partly' | 'cloud' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm';

/** Codes météo WMO → type de picto et libellé. */
export function weatherInfo(code: number): { kind: Kind; label: string } {
  if (code === 0) return { kind: 'sun', label: 'Ensoleillé' };
  if (code === 1) return { kind: 'partly', label: 'Plutôt ensoleillé' };
  if (code === 2) return { kind: 'partly', label: 'Éclaircies' };
  if (code === 3) return { kind: 'cloud', label: 'Couvert' };
  if (code === 45 || code === 48) return { kind: 'fog', label: code === 48 ? 'Brouillard givrant' : 'Brouillard' };
  if (code >= 51 && code <= 55) return { kind: 'drizzle', label: 'Bruine' };
  if (code === 56 || code === 57) return { kind: 'drizzle', label: 'Bruine verglaçante' };
  if (code >= 61 && code <= 65) return { kind: 'rain', label: code === 65 ? 'Forte pluie' : code === 63 ? 'Pluie' : 'Pluie faible' };
  if (code === 66 || code === 67) return { kind: 'rain', label: 'Pluie verglaçante' };
  if (code >= 71 && code <= 77) return { kind: 'snow', label: 'Neige' };
  if (code >= 80 && code <= 82) return { kind: 'rain', label: code === 82 ? 'Fortes averses' : 'Averses' };
  if (code === 85 || code === 86) return { kind: 'snow', label: 'Averses de neige' };
  if (code >= 95) return { kind: 'storm', label: 'Orage' };
  return { kind: 'cloud', label: 'Météo' };
}

/** Ce qui peut gêner un chantier extérieur : pluie marquée, gel, neige, orage, vent fort. */
export function weatherWarnings(w: DayWeather): string[] {
  const out: string[] = [];
  if ((w.rain ?? 0) >= 5 || ((w.rain ?? 0) >= 2 && (w.rainProb ?? 0) >= 70)) out.push(`pluie ${Math.round(w.rain!)} mm`);
  if (w.tmin !== null && w.tmin <= 0) out.push(`gel ${Math.round(w.tmin)}°`);
  if ((w.code >= 71 && w.code <= 77) || w.code === 85 || w.code === 86) out.push('neige');
  if (w.code === 56 || w.code === 57 || w.code === 66 || w.code === 67) out.push('verglas');
  if (w.code >= 95) out.push('orage');
  if ((w.gust ?? 0) >= 60) out.push(`rafales ${Math.round(w.gust!)} km/h`);
  return out;
}

/** Picto météo dessiné (trait fin, couleurs sobres) — remplace les émojis. */
export function WeatherIcon({ code, size = 34 }: { code: number; size?: number }) {
  const { kind } = weatherInfo(code);
  const sun = (cx: number, cy: number, r: number) => (
    <g className="wx-sun">
      <circle cx={cx} cy={cy} r={r} />
      {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => {
        const rad = (a * Math.PI) / 180;
        return <line key={a} x1={cx + Math.cos(rad) * (r + 2.2)} y1={cy + Math.sin(rad) * (r + 2.2)} x2={cx + Math.cos(rad) * (r + 4.4)} y2={cy + Math.sin(rad) * (r + 4.4)} />;
      })}
    </g>
  );
  const cloud = <path className="wx-cloud" d="M9.5 24h14a5 5 0 0 0 .6-9.96A7 7 0 0 0 10.6 13.6 5.2 5.2 0 0 0 9.5 24Z" />;
  return (
    <svg className={`wx-svg wx-${kind}`} width={size} height={size} viewBox="0 0 32 32" aria-hidden fill="none" strokeLinecap="round" strokeLinejoin="round">
      {kind === 'sun' && sun(16, 16, 5.5)}
      {kind === 'partly' && <>{sun(12, 11, 4)}{cloud}</>}
      {(kind === 'cloud' || kind === 'drizzle' || kind === 'rain' || kind === 'snow' || kind === 'storm') && <g transform={kind === 'cloud' ? undefined : 'translate(0 -4)'}>{cloud}</g>}
      {kind === 'fog' && <g className="wx-cloud">{cloud}<line x1="7" y1="27.5" x2="25" y2="27.5" /><line x1="10" y1="30" x2="22" y2="30" /></g>}
      {kind === 'drizzle' && <g className="wx-drop"><line x1="12" y1="24" x2="11" y2="26" /><line x1="17" y1="24" x2="16" y2="26" /><line x1="22" y1="24" x2="21" y2="26" /></g>}
      {kind === 'rain' && <g className="wx-drop"><line x1="12" y1="23" x2="10" y2="28" /><line x1="17" y1="23" x2="15" y2="28" /><line x1="22" y1="23" x2="20" y2="28" /></g>}
      {kind === 'snow' && <g className="wx-flake"><circle cx="11" cy="26" r="1" /><circle cx="16" cy="28" r="1" /><circle cx="21" cy="26" r="1" /></g>}
      {kind === 'storm' && <path className="wx-bolt" d="M17 21l-3.5 5h3l-1.5 4.5L20 25h-3l1.5-4z" />}
    </svg>
  );
}

const Ctx = createContext<Map<string, DayWeather>>(new Map());

export function WeatherProvider({ children }: { children: ReactNode }) {
  const { data } = useApi<{ days: DayWeather[] }>('/api/planning/weather');
  const map = useMemo(() => new Map((data?.days ?? []).map((d) => [d.date, d])), [data]);
  return <Ctx.Provider value={map}>{children}</Ctx.Provider>;
}

/** Ce qui gêne un chantier extérieur ce jour-là (vide si rien, ou hors prévisions). */
export function useDayWarnings(day: string): string[] {
  const w = useContext(Ctx).get(day);
  return w ? weatherWarnings(w) : [];
}

function detail(w: DayWeather, warn: string[]) {
  const { label } = weatherInfo(w.code);
  return [
    label,
    w.tmin !== null && w.tmax !== null ? `${Math.round(w.tmin)}° à ${Math.round(w.tmax)}°` : '',
    (w.rain ?? 0) >= 0.5 ? `pluie ${Math.round(w.rain!)} mm${w.rainProb !== null ? ` (${w.rainProb} %)` : ''}` : 'pas de pluie',
    w.gust !== null ? `rafales ${Math.round(w.gust)} km/h` : '',
    warn.length ? `chantiers extérieurs déconseillés : ${warn.join(', ')}` : '',
  ].filter(Boolean).join(' · ');
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * Météo d'un jour (AAAA-MM-JJ) ; rien si le jour est hors prévisions.
 * Deux lignes seulement : picto + températures, puis le temps en clair (avec la pluie s'il en tombe).
 * Jour à risque pour l'extérieur : la 2e ligne devient une pastille rouge avec la raison.
 * Le détail complet (probabilité, rafales…) reste au survol. `compact` (vue mois) : picto + max.
 */
export function DayWeatherBadge({ day, compact = false }: { day: string; compact?: boolean }) {
  const w = useContext(Ctx).get(day);
  if (!w) return null;
  const warn = weatherWarnings(w);
  const full = detail(w, warn);
  if (compact) {
    return (
      <span className={`wx-mini${warn.length ? ' warn' : ''}`} title={full} aria-label={full}>
        <WeatherIcon code={w.code} size={22} />
        {w.tmax !== null && <span>{Math.round(w.tmax)}°</span>}
      </span>
    );
  }
  const { label } = weatherInfo(w.code);
  const rain = (w.rain ?? 0) >= 1 ? ` · ${Math.round(w.rain!)} mm` : '';
  return (
    <span className={`wx-day${warn.length ? ' warn' : ''}`} title={full} aria-label={full}>
      <span className="wx-main">
        <WeatherIcon code={w.code} />
        {w.tmin !== null && w.tmax !== null && <span className="wx-temp">{Math.round(w.tmin)}°<span className="wx-sep">/</span>{Math.round(w.tmax)}°</span>}
      </span>
      {warn.length
        ? <span className="wx-alert">{cap(warn[0]!)}{warn.length > 1 ? ` +${warn.length - 1}` : ''}</span>
        : <span className="wx-label">{label}{rain}</span>}
    </span>
  );
}

/** Petite alerte sur une affectation d'un chantier extérieur quand la météo gêne ce jour-là. */
export function OutdoorAlert({ day, outdoor }: { day: string; outdoor?: boolean }) {
  const warn = useDayWarnings(day);
  if (!outdoor || !warn.length) return null;
  return <span className="wx-outdoor" title={`Chantier extérieur — ${warn.join(', ')}`}>Extérieur · {warn[0]}</span>;
}
