/* QueueFlow — Clima + Notícias da região
 * Localização: geolocalização do navegador; se negada/indisponível, São Paulo, SP.
 * Também aceita ?lat=..&lon=..&cidade=..&uf=.. na URL para fixar a região (ex.: TV sem HTTPS).
 * Clima:   Open-Meteo (sem chave)  https://open-meteo.com
 * Cidade:  BigDataCloud reverse-geocode-client (sem chave)
 * Notícias: /api/news (servidor Node busca o Google News RSS pt-BR, sem chave)
 */
(function () {
  const SP = { lat: -23.5505, lon: -46.6333, city: 'São Paulo', uf: 'SP', fallback: true };
  const WEATHER_MS = 15 * 60 * 1000;
  const NEWS_MS = 10 * 60 * 1000;

  // Código WMO -> [descrição pt-BR, ícone]
  const WMO = {
    0: ['Céu limpo', '☀️'], 1: ['Predomínio de sol', '🌤️'], 2: ['Parcialmente nublado', '⛅'], 3: ['Nublado', '☁️'],
    45: ['Neblina', '🌫️'], 48: ['Neblina', '🌫️'],
    51: ['Garoa fraca', '🌦️'], 53: ['Garoa', '🌦️'], 55: ['Garoa forte', '🌧️'],
    56: ['Garoa congelante', '🌧️'], 57: ['Garoa congelante', '🌧️'],
    61: ['Chuva fraca', '🌦️'], 63: ['Chuva', '🌧️'], 65: ['Chuva forte', '🌧️'],
    66: ['Chuva congelante', '🌧️'], 67: ['Chuva congelante', '🌧️'],
    71: ['Neve fraca', '🌨️'], 73: ['Neve', '🌨️'], 75: ['Neve forte', '❄️'], 77: ['Grãos de neve', '🌨️'],
    80: ['Pancadas de chuva', '🌦️'], 81: ['Pancadas de chuva', '🌧️'], 82: ['Pancadas fortes', '⛈️'],
    85: ['Pancadas de neve', '🌨️'], 86: ['Pancadas de neve', '🌨️'],
    95: ['Tempestade', '⛈️'], 96: ['Tempestade com granizo', '⛈️'], 99: ['Tempestade com granizo', '⛈️']
  };
  const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const wmo = (c, night) => {
    const w = WMO[c] || ['—', '🌡️'];
    return { text: w[0], icon: night && (c === 0 || c === 1) ? '🌙' : w[1] };
  };

  function geolocate() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('sem geolocalização'));
      navigator.geolocation.getCurrentPosition(
        p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
        reject, { timeout: 8000, maximumAge: 10 * 60 * 1000 }
      );
    });
  }

  async function reverse(lat, lon) {
    const url = 'https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=' + lat +
      '&longitude=' + lon + '&localityLanguage=pt';
    const r = await fetch(url);
    if (!r.ok) throw new Error('geocode ' + r.status);
    const d = await r.json();
    // Às vezes "city" vem como "Região Metropolitana de X"; nesse caso preferimos o município (locality).
    const city = (d.city && !/^regi[ãa]o/i.test(d.city)) ? d.city : (d.locality || d.city || '');
    const sub = d.principalSubdivisionCode || '';          // ex.: "BR-SP"
    const uf = sub.startsWith('BR-') ? sub.slice(3) : '';
    return { city, uf, region: d.principalSubdivision || '' };
  }

  async function resolveLocation() {
    const q = new URLSearchParams(location.search);
    const qLat = parseFloat(q.get('lat')), qLon = parseFloat(q.get('lon'));
    if (q.get('cidade')) {
      return {
        lat: isFinite(qLat) ? qLat : SP.lat, lon: isFinite(qLon) ? qLon : SP.lon,
        city: q.get('cidade').slice(0, 60), uf: (q.get('uf') || '').slice(0, 30), fallback: false, fixed: true
      };
    }
    let pos = null;
    try { pos = await geolocate(); } catch (e) { /* negado / indisponível / HTTP sem HTTPS */ }
    if (!pos) return { ...SP };
    try {
      const g = await reverse(pos.lat, pos.lon);
      return { ...pos, city: g.city || 'Sua região', uf: g.uf, fallback: false };
    } catch (e) {
      return { ...pos, city: 'Sua região', uf: '', fallback: false };
    }
  }

  async function fetchWeather(loc) {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + loc.lat + '&longitude=' + loc.lon +
      '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
      '&timezone=auto&forecast_days=4';
    const r = await fetch(url);
    if (!r.ok) throw new Error('clima ' + r.status);
    const d = await r.json();
    const c = d.current, w = wmo(c.weather_code, c.is_day === 0);
    const days = d.daily.time.map((t, i) => {
      const dt = new Date(t + 'T12:00:00');
      const x = wmo(d.daily.weather_code[i]);
      return {
        label: i === 0 ? 'Hoje' : (i === 1 ? 'Amanhã' : DIAS[dt.getDay()]),
        icon: x.icon, text: x.text,
        max: Math.round(d.daily.temperature_2m_max[i]), min: Math.round(d.daily.temperature_2m_min[i]),
        rain: d.daily.precipitation_probability_max ? d.daily.precipitation_probability_max[i] : null
      };
    });
    return {
      temp: Math.round(c.temperature_2m), feels: Math.round(c.apparent_temperature),
      humidity: Math.round(c.relative_humidity_2m), wind: Math.round(c.wind_speed_10m),
      icon: w.icon, text: w.text, days: days.slice(0, 4)
    };
  }

  async function fetchNews(loc) {
    const p = new URLSearchParams({ cidade: loc.city === 'Sua região' ? '' : loc.city, uf: loc.uf || '' });
    const r = await fetch('/api/news?' + p);
    if (!r.ok) throw new Error('notícias ' + r.status);
    const d = await r.json();
    return d.items || [];
  }

  /* start({ onLocation, onWeather, onNews, onWeatherError, onNewsError })
   * Retorna { stop() }. Atualiza clima a cada ~15 min e notícias a cada ~10 min. */
  function start(cb) {
    let loc = null, timers = [], stopped = false;
    const retrying = new Set();
    const run = async (fn, ok, fail) => {
      try { const v = await fn(); retrying.delete(fn); if (!stopped && ok) ok(v, loc); }
      catch (e) {
        console.warn('[QFInfo]', e.message);
        if (!stopped && fail) fail(e);
        if (!stopped && !retrying.has(fn)) { // tenta de novo em 1 min (uma tentativa pendente por fonte)
          retrying.add(fn);
          setTimeout(() => { retrying.delete(fn); run(fn, ok, fail); }, 60 * 1000);
        }
      }
    };
    (async () => {
      loc = await resolveLocation();
      if (stopped) return;
      cb.onLocation && cb.onLocation(loc);
      const w = () => run(() => fetchWeather(loc), cb.onWeather, cb.onWeatherError);
      const n = () => run(() => fetchNews(loc), cb.onNews, cb.onNewsError);
      w(); n();
      timers.push(setInterval(w, WEATHER_MS), setInterval(n, NEWS_MS));
    })();
    return { stop() { stopped = true; timers.forEach(clearInterval); } };
  }

  window.QFInfo = { start };
})();
