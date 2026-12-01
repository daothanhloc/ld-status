// Weather from Open-Meteo (no API key).
const INTERVAL_MS = 15 * 60e3;

const CODES = [
  [[0], '☀️', 'Clear'],
  [[1], '🌤️', 'Mostly clear'],
  [[2], '⛅', 'Partly cloudy'],
  [[3], '☁️', 'Overcast'],
  [[45, 48], '🌫️', 'Fog'],
  [[51, 53, 55, 56, 57], '🌦️', 'Drizzle'],
  [[61, 63, 65, 66, 67], '🌧️', 'Rain'],
  [[71, 73, 75, 77, 85, 86], '🌨️', 'Snow'],
  [[80, 81, 82], '🌦️', 'Showers'],
  [[95, 96, 99], '⛈️', 'Thunderstorm'],
];

export function describeCode(code) {
  const hit = CODES.find(([codes]) => codes.includes(code));
  return hit ? { emoji: hit[1], label: hit[2] } : { emoji: '🌡️', label: '—' };
}

export function weatherUrl(config) {
  const q = new URLSearchParams({
    latitude: String(config.lat),
    longitude: String(config.lon),
    current: 'temperature_2m,weather_code',
    daily: 'temperature_2m_max,temperature_2m_min',
    hourly: 'precipitation_probability',
    timezone: config.tz,
    forecast_days: '1',
  });
  return `https://api.open-meteo.com/v1/forecast?${q}`;
}

// nowLocalIso: local time in the forecast's timezone, "YYYY-MM-DDTHH:MM".
export function parseWeather(json, nowLocalIso) {
  const { emoji, label } = describeCode(json.current.weather_code);
  const today = nowLocalIso.slice(0, 10);
  let rainAt = null;
  const times = json.hourly?.time ?? [];
  const probs = json.hourly?.precipitation_probability ?? [];
  for (let i = 0; i < times.length; i++) {
    if (times[i].startsWith(today) && times[i] >= nowLocalIso && probs[i] >= 50) {
      rainAt = times[i].slice(11, 16);
      break;
    }
  }
  return {
    status: 'ok',
    temp: Math.round(json.current.temperature_2m),
    label,
    emoji,
    max: Math.round(json.daily.temperature_2m_max[0]),
    min: Math.round(json.daily.temperature_2m_min[0]),
    rainAt,
    updatedAt: Date.now(),
  };
}

function localIso(tz, ms = Date.now()) {
  // sv-SE formats as "YYYY-MM-DD HH:MM"
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(ms).replace(' ', 'T');
}

export function createWeatherPoller({ config, fetchFn = fetch, onUpdate }) {
  let last = { status: 'unavailable', temp: null, label: null, emoji: null, max: null, min: null,
    rainAt: null, updatedAt: null };
  let timer = null;

  async function pollOnce() {
    try {
      const res = await fetchFn(weatherUrl(config), { signal: AbortSignal.timeout(15e3) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      last = parseWeather(await res.json(), localIso(config.tz));
    } catch {
      last = { ...last, status: 'unavailable' };
    }
    onUpdate(last);
    return last;
  }

  return {
    start() {
      if (timer) return;
      pollOnce();
      timer = setInterval(pollOnce, INTERVAL_MS);
    },
    stop() { clearInterval(timer); timer = null; },
    pollOnce,
  };
}
