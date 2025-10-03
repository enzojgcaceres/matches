// matches.js
import express from 'express';
import axios from 'axios';

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// ====== CONFIG ======
const EMAIL = process.env.PLAYTOMIC_EMAIL || 'tropicalpadelpv@gmail.com';
const PASSWORD = process.env.PLAYTOMIC_PASSWORD || 'tropicalPADEL2025';
const TENANT_ID = process.env.PLAYTOMIC_TENANT || 'ab9c7555-3ba5-4b57-bbf8-6c7e7f344178';

// ====== UTILS ======
const toYMD = (d) => (d || new Date().toISOString().slice(0, 10));
const isTrue = (v) => String(v).toLowerCase() === 'true';
const chunk = (arr, size) => {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

// ====== AUTH (login Playtomic web) ======
async function login() {
  const { data } = await axios.post(
    'https://playtomic.io/api/v3/auth/login',
    { email: EMAIL, password: PASSWORD },
    { headers: { 'Content-Type': 'application/json' } }
  );
  return data.access_token;
}

// ====== STEP 1: obtener match_ids del día desde Manager ======
// Leemos /v1/occupancy/daily y tomamos los locks con object_type === "MATCH"
async function getDailyMatchIds(token, ymd) {
  const url = `https://api.playtomic.io/v1/occupancy/daily?tenant_id=${TENANT_ID}&local_day=${ymd}`;
  const { data } = await axios.get(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      'x-requested-with': 'com.playtomic.manager',
      Accept: 'application/json'
    }
  });

  const ids = [];
  (data || []).forEach((resource) => {
    (resource.locks || []).forEach((lock) => {
      // En algunas respuestas el ID viene como object_id + object_type=MATCH
      // en otras viene lock.match_id. Cubrimos ambos.
      const mid = lock?.match_id || (lock?.object_type === 'MATCH' ? lock?.object_id : null);
      if (mid) ids.push(mid);
    });
  });
  return [...new Set(ids)];
}

// ====== STEP 2: traer detalles de matches por lotes ======
async function getMatchesByIds(token, ids) {
  if (!ids?.length) return [];

  // Para evitar URLs gigantes, hacemos lotes (20 por request suele ir bien)
  const batches = chunk(ids, 20);
  const results = [];

  for (const batch of batches) {
    const params = new URLSearchParams({
      disable_price_calculation: 'true',
      match_id: batch.join(','),
    });
    const url = `https://api.playtomic.io/v1/matches?${params.toString()}`;

    const { data } = await axios.get(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        'x-requested-with': 'com.playtomic.manager',
        Accept: 'application/json'
      }
    });

    if (Array.isArray(data)) results.push(...data);
  }

  return results;
}

// ====== Normalizador mínimo para respuesta limpia ======
function normalizeMatch(m) {
  return {
    match_id: m.match_id,
    reservation_id: m.reservation_id ?? null,
    court_id: m.court_id ?? m.resource_id ?? null,
    court_name: m.resource_name ?? m.court_name ?? null,
    location: m.location?.name ?? m.location_name ?? null,
    start: m.start_date ?? m.start_time ?? null,
    end: m.end_date ?? null,
    duration: m.duration ?? null,
    game_status: m.game_status ?? m.status ?? null,     // CONFIRMED / CANCELED / etc.
    match_type: m.match_type ?? null,                   // BOOKING / LOCK / ...
    match_origin: m.match_origin ?? null,               // PLAYTOMIC_MANAGER / ...
    is_playtomic_managed: m.is_playtomic_managed ?? null,
    price: m.price ?? null,
    notes: m.notes ?? null,
    teams: m.teams ?? []
  };
}

// ====== Reglas básicas para "cancelable" ======
function isCancelable(m) {
  // Ajusta reglas si ves algún caso que requiera más condiciones
  return (
    m.match_id &&
    m.game_status !== 'CANCELED' // no cancelar lo ya cancelado
    // Podrías añadir: && m.match_type === 'BOOKING'
    // o comprobar pagos si lo necesitas (cuando tengamos ese campo en el dump)
  );
}

// ====== GET /matches?fecha=YYYY-MM-DD[&solo_cancelables=true] ======
app.get('/matches', async (req, res) => {
  try {
    const fecha = toYMD(req.query.fecha);
    const onlyCancelables = isTrue(req.query.solo_cancelables || 'false');

    const token = await login();

    // 1) match_ids del día (lo que realmente ves en la grilla)
    const ids = await getDailyMatchIds(token, fecha);
    if (!ids.length) {
      return res.json({ fecha, total: 0, matches: [] });
    }

    // 2) detalles
    const raw = await getMatchesByIds(token, ids);
    let matches = raw.map(normalizeMatch);

    if (onlyCancelables) {
      matches = matches.filter(isCancelable);
    }

    res.json({ fecha, total: matches.length, matches });
  } catch (err) {
    console.error('List /matches error:', err.response?.data || err.message);
    res.status(500).json({
      error: 'Error listando matches',
      details: err.response?.data || err.message
    });
  }
});

// ====== POST /matches/:match_id/cancel ======
app.post('/matches/:match_id/cancel', async (req, res) => {
  try {
    const { match_id } = req.params;
    const token = await login();

    const payload = { cancellation_reason_code: 'CANCELED_BY_ADMIN' };
    const url = `https://api.playtomic.io/v1/matches/${match_id}/cancellation`;

    const { data } = await axios.post(url, payload, {
      headers: {
        Authorization: `Bearer ${token}`,
        'x-requested-with': 'com.playtomic.manager',
        'Content-Type': 'application/json'
      }
    });

    res.json({ ok: true, message: 'Reserva cancelada', data });
  } catch (err) {
    console.error('Cancel error:', err.response?.data || err.message);
    res.status(500).json({
      error: 'Error al cancelar reserva',
      details: err.response?.data || err.message
    });
  }
});

app.listen(PORT, () => {
  console.log(`🎛️  matches.js activo en http://localhost:${PORT}`);
  console.log(`➡️  GET  /matches?fecha=YYYY-MM-DD[&solo_cancelables=true]`);
  console.log(`➡️  POST /matches/:match_id/cancel`);
});


