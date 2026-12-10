/**
 * Météo du planning : prévisions jour par jour (Open-Meteo, gratuit, sans clé) pour la zone de travail
 * de JJD — un point entre Bruxelles et le Brabant wallon (Overijse). 7 jours passés + 16 jours à venir,
 * gardées en mémoire une heure pour ne pas interroger le service à chaque affichage du planning.
 */
export interface DayWeather {
  date: string; // AAAA-MM-JJ, heure de Bruxelles
  code: number; // code météo WMO
  tmax: number | null;
  tmin: number | null;
  rain: number | null; // précipitations du jour, mm
  rainProb: number | null; // probabilité max de pluie, %
  gust: number | null; // rafales max, km/h
}

const LAT = 50.79;
const LNG = 4.47;
const TTL = 60 * 60 * 1000;
let cache: { at: number; days: DayWeather[] } | null = null;
let inflight: Promise<DayWeather[]> | null = null;

async function fetchForecast(): Promise<DayWeather[]> {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.search = new URLSearchParams({
    latitude: String(LAT),
    longitude: String(LNG),
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_gusts_10m_max',
    timezone: 'Europe/Brussels',
    past_days: '7',
    forecast_days: '16',
  }).toString();
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const j = (await res.json()) as { daily?: Record<string, (number | string | null)[]> };
  const d = j.daily;
  if (!d?.time) return [];
  const num = (k: string, i: number) => { const v = d[k]?.[i]; return typeof v === 'number' ? Math.round(v * 10) / 10 : null; };
  return (d.time as string[]).map((date, i) => ({
    date,
    code: (d.weather_code?.[i] as number | null) ?? 0,
    tmax: num('temperature_2m_max', i),
    tmin: num('temperature_2m_min', i),
    rain: num('precipitation_sum', i),
    rainProb: num('precipitation_probability_max', i),
    gust: num('wind_gusts_10m_max', i),
  }));
}

/** Prévisions en cache ; en cas de panne du service on rend la dernière version connue (ou rien). */
export async function planningWeather(): Promise<DayWeather[]> {
  if (cache && Date.now() - cache.at < TTL) return cache.days;
  inflight ??= fetchForecast()
    .then((days) => { cache = { at: Date.now(), days }; return days; })
    .catch((e) => { console.warn('[météo]', (e as Error).message); return cache?.days ?? []; })
    .finally(() => { inflight = null; });
  return inflight;
}
