/* Sand Sky Atlas: every housing society in a city on one night map.
   Plain JavaScript + MapLibre GL. Data is built by pipeline/build.py. */
(() => {
  'use strict';
  const C = window.ATLAS_CONFIG;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isPhone = () => window.matchMedia('(max-width: 860px)').matches;
  const params = new URLSearchParams(location.search);

  const BUDGETS = [5e6, 1e7, 1.5e7, 2e7, 3e7, 5e7, 7.5e7, 1e8, 1.5e8, 2.5e8, 5e8, Infinity];
  const SIZES = [0, 400, 600, 800, 1000, 1250, 1500, 2000, 2500, 3000, 4000];
  const KIND = { apartment: 'Apartments', plots: 'Plots, floors or villas', society: 'Housing society' };
  const NEAR_LABEL = { park: 'Park', metro: 'Metro', school: 'School', hospital: 'Hospital', mall: 'Mall or supermarket' };
  const PAGE = 30;

  let DATA, S = [], byId = {}, IDEAL = {};
  let map, mapReady = false, shapesReady = false;
  let verdict = {};          // id -> 2 match, 1 cannot be checked, 0 no
  let matches = [], unknowns = 0, shown = PAGE, selected = null;
  const F = { picks: false, kinds: new Set(), status: 'any', budget: BUDGETS.length - 1, size: 0, near: new Set(), rera: false, exact: false, onlyList: false, q: '', sort: 'best' };
  let LIST = new Set();
  try { LIST = new Set(JSON.parse(localStorage.getItem('atlas-list') || '[]')); } catch (e) { /* private mode */ }

  // ------------------------------------------------------------ formatting
  const fmtPrice = (n) => {
    if (n == null) return null;
    if (n >= 1e7) { const v = n / 1e7; return '₹' + (v >= 100 ? Math.round(v) : +v.toFixed(2)) + ' Cr'; }
    return '₹' + +(n / 1e5).toFixed(1) + ' L';
  };
  const fmtDist = (m) => (m < 1000 ? `${m} m` : `${+(m / 1000).toFixed(1)} km`);
  const fmtDate = (iso) => { if (!iso) return ''; const [y, m] = iso.split('-'); return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m - 1] + ' ' + y; };
  const stageLabel = (s) => (s.status === 'built' ? 'Built' : s.status === 'under_construction' ? 'Under construction' : '');
  const wa = (text) => `https://wa.me/${C.whatsapp}?text=${encodeURIComponent(text)}`;
  const gmaps = (s) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(s.geo !== 'sector' ? `${s.lat},${s.lng}` : `${s.name}, ${s.loc || ''}, Gurugram`);
  const directions = (s) => 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(s.geo !== 'sector' ? `${s.lat},${s.lng}` : `${s.name}, ${s.loc || ''}, Gurugram`);
  const toast = (msg) => { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2200); };

  // ------------------------------------------------------------ filters
  function evaluate(s) {
    let unknown = false;
    if (F.picks && !s.pick) return 0;
    if (F.onlyList && !LIST.has(s.id)) return 0;
    if (F.kinds.size && !F.kinds.has(s.kind)) return 0;
    if (F.rera && !(s.rera && s.rera.length)) return 0;
    if (F.exact && s.geo === 'sector') return 0;
    if (F.q) {
      const hay = s._hay || (s._hay = `${s.name} ${s.dev || ''} ${s.loc || ''}`.toLowerCase());
      if (!F.q.split(/\s+/).every((w) => hay.includes(w))) return 0;
    }
    if (F.status !== 'any') { if (s.status === 'unknown') unknown = true; else if (s.status !== F.status) return 0; }
    if (BUDGETS[F.budget] !== Infinity) { if (s.price_from == null) unknown = true; else if (s.price_from > BUDGETS[F.budget]) return 0; }
    if (SIZES[F.size] > 0) {
      const sizes = (s.units_list || []).map((u) => u.carpet_sqft).filter(Boolean);
      if (!sizes.length) unknown = true; else if (Math.max(...sizes) < SIZES[F.size]) return 0;
    }
    for (const k of F.near) { const n = s.nearby && s.nearby[k]; if (!n || n.m > IDEAL[k]) return 0; }
    return unknown ? 1 : 2;
  }

  function sorter() {
    const price = (s) => (s.price_from == null ? Infinity : s.price_from);
    if (F.sort === 'score') return (a, b) => b.score - a.score || a.name.localeCompare(b.name);
    if (F.sort === 'price') return (a, b) => price(a) - price(b) || b.score - a.score;
    if (F.sort === 'name') return (a, b) => a.name.localeCompare(b.name);
    return (a, b) => (b.pick ? 1 : 0) - (a.pick ? 1 : 0) || (b.geo !== 'sector') - (a.geo !== 'sector') || b.score - a.score || a.name.localeCompare(b.name);
  }

  function apply() {
    verdict = {}; matches = []; unknowns = 0;
    for (const s of S) { const v = evaluate(s); verdict[s.id] = v; if (v === 2) matches.push(s); else if (v === 1) unknowns++; }
    matches.sort(sorter());
    shown = PAGE;
    renderCount(); renderResults(); paintMap(); syncUrl();
  }

  function activeFilters() {
    return F.picks || F.kinds.size || F.status !== 'any' || F.budget !== BUDGETS.length - 1 || F.size !== 0 || F.near.size || F.rera || F.exact || F.onlyList || F.q;
  }

  function renderCount() {
    $('#count').textContent = matches.length.toLocaleString('en-IN');
    $('#m-count').textContent = matches.length.toLocaleString('en-IN');
    const priceOrSize = BUDGETS[F.budget] !== Infinity || SIZES[F.size] > 0 || F.status !== 'any';
    $('#count-note').textContent = unknowns && priceOrSize
      ? `${unknowns.toLocaleString('en-IN')} more could fit but have no public figure for this filter. They stay faint on the map; ask us about any of them.`
      : '';
    $('#reset').hidden = !activeFilters();
  }

  function rowHtml(s) {
    const tags = (s.pick ? '<span class="tag">Sand Sky pick</span>' : '') + (s.geo === 'sector' && !s.pick ? '' : '');
    const sub = [s.loc, KIND[s.kind] && s.kind !== 'society' ? KIND[s.kind] : null, stageLabel(s) || null].filter(Boolean).join(' · ');
    const price = s.price_from != null ? fmtPrice(s.price_from) : '<span style="color:var(--muted);font-weight:500">Ask price</span>';
    return `<li data-id="${esc(s.id)}"><div class="r-name">${esc(s.name)}${tags}</div><div class="r-price">${price}</div>
      <div class="r-sub">${esc(sub)}</div><div class="r-score">location ${s.approx_near ? '~' : ''}${s.score}</div></li>`;
  }
  function renderResults() {
    $('#results').innerHTML = matches.slice(0, shown).map(rowHtml).join('') ||
      '<li style="cursor:default;display:block;color:var(--muted)">Nothing matches every filter. Loosen one, or message us and we will find it for you.</li>';
    const left = matches.length - shown;
    $('#more').hidden = left <= 0;
    $('#more').textContent = `Show more (${Math.max(left, 0).toLocaleString('en-IN')} left)`;
  }

  // ------------------------------------------------------------ map
  const FONT = ['Noto Sans Regular'], FONT_B = ['Noto Sans Bold'];
  const road = (id, classes, color, w, minzoom = 0) => ({
    id, type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom,
    filter: ['all', ['match', ['get', 'class'], classes, true, false], ['!=', ['get', 'brunnel'], 'tunnel']],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], ...w] },
  });
  const STYLE = {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: { ofm: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · <a href="https://openfreemap.org">OpenFreeMap</a>' } },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#09090a' } },
      { id: 'landcover', type: 'fill', source: 'ofm', 'source-layer': 'landcover', paint: { 'fill-color': '#0c110d', 'fill-opacity': 0.8 } },
      { id: 'park', type: 'fill', source: 'ofm', 'source-layer': 'park', paint: { 'fill-color': '#0e1610' } },
      { id: 'landuse', type: 'fill', source: 'ofm', 'source-layer': 'landuse', filter: ['match', ['get', 'class'], ['residential', 'suburb', 'neighbourhood'], true, false], paint: { 'fill-color': '#0d0d0f' } },
      { id: 'water', type: 'fill', source: 'ofm', 'source-layer': 'water', paint: { 'fill-color': '#0b151b' } },
      { id: 'waterway', type: 'line', source: 'ofm', 'source-layer': 'waterway', paint: { 'line-color': '#0b151b', 'line-width': 1.2 } },
      road('road-minor', ['minor', 'service', 'track'], '#17171a', [12, 0.3, 14, 1, 17, 5], 12),
      road('road-mid', ['tertiary', 'secondary'], '#232226', [9, 0.3, 13, 1.4, 17, 9], 9),
      road('road-main', ['primary', 'trunk'], '#40382a', [7, 0.4, 12, 1.6, 17, 12]),
      road('road-motorway', ['motorway'], '#7a6337', [6, 0.5, 11, 1.8, 17, 14]),
      { id: 'rail', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 10, filter: ['match', ['get', 'class'], ['rail', 'transit'], true, false],
        paint: { 'line-color': '#2b4354', 'line-width': 1.2, 'line-dasharray': [3, 2] } },
      { id: 'city-buildings', type: 'fill-extrusion', source: 'ofm', 'source-layer': 'building', minzoom: 14,
        paint: { 'fill-extrusion-color': '#131316', 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6], 'fill-extrusion-opacity': 0.75 } },
      { id: 'road-name', type: 'symbol', source: 'ofm', 'source-layer': 'transportation_name', minzoom: 13.5,
        layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']], 'text-font': FONT, 'text-size': 10, 'text-letter-spacing': 0.05 },
        paint: { 'text-color': '#6d675b', 'text-halo-color': '#09090a', 'text-halo-width': 1.2 } },
      { id: 'place', type: 'symbol', source: 'ofm', 'source-layer': 'place', minzoom: 9,
        filter: ['match', ['get', 'class'], ['city', 'town', 'suburb', 'neighbourhood', 'quarter', 'village'], true, false],
        layout: { 'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']], 'text-font': FONT, 'text-transform': 'uppercase', 'text-letter-spacing': 0.14,
          'text-size': ['match', ['get', 'class'], 'city', 13, 'town', 11, 9.5], 'text-max-width': 7 },
        paint: { 'text-color': ['match', ['get', 'class'], 'city', '#cfc6b2', '#7d776a'], 'text-halo-color': '#09090a', 'text-halo-width': 1.4 } },
    ],
  };

  const GOLD = '#f2d294', GOLD_DEEP = '#d9b06d', MID = '#77694a', DIM = '#2c2a26';
  const byM = (match, unk, no) => ['match', ['get', 'm'], 2, match, 1, unk, no];
  const fsM = (match, unk, no) => ['match', ['coalesce', ['feature-state', 'm'], 2], 2, match, 1, unk, no];

  function initMap() {
    const c = DATA.city;
    map = new maplibregl.Map({
      container: 'map', style: STYLE, center: c.center, zoom: c.zoom - 1.1, pitch: 0, maxPitch: 70, minZoom: 8.5, maxZoom: 18.5,
      attributionControl: { compact: true }, maxBounds: [[76.3, 27.9], [77.7, 28.9]],
    });
    map.dragRotate.enable(); map.touchZoomRotate.enableRotation();
    window.__atlas = { map, get data() { return DATA; }, F, open };
    map.on('load', () => {
      map.addSource('soc', { type: 'geojson', data: pointData() });
      map.addSource('shapes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'sid' });
      map.addSource('sel', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });

      map.addLayer({ id: 'site-fill', type: 'fill', source: 'shapes', filter: ['==', ['get', 'role'], 'site'], minzoom: 11.5,
        paint: { 'fill-color': fsM(GOLD_DEEP, MID, '#1b1a18'), 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 11.5, 0.05, 15, 0.16] } });
      map.addLayer({ id: 'site-line', type: 'line', source: 'shapes', filter: ['==', ['get', 'role'], 'site'], minzoom: 12.5,
        paint: { 'line-color': fsM(GOLD_DEEP, MID, '#2a2824'), 'line-width': 1, 'line-opacity': 0.7 } });
      map.addLayer({ id: 'sel-ring', type: 'line', source: 'sel', paint: { 'line-color': GOLD, 'line-width': 1, 'line-dasharray': [2, 3], 'line-opacity': 0.7 } });
      map.addLayer({ id: 'sel-fill', type: 'fill', source: 'sel', paint: { 'fill-color': GOLD, 'fill-opacity': 0.05 } });

      map.addLayer({ id: 'soc-glow', type: 'circle', source: 'soc', maxzoom: 15,
        paint: { 'circle-radius': ['interpolate', ['exponential', 1.6], ['zoom'], 9, 3, 12, 11, 15, 30], 'circle-color': GOLD_DEEP, 'circle-blur': 1,
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], 9, byM(0.55, 0.1, 0), 13, byM(0.4, 0.08, 0), 15, 0] } });
      map.addLayer({ id: 'soc-dot', type: 'circle', source: 'soc', filter: ['==', ['get', 'geo'], 'o'],
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 1.3, 12, 2.6, 16, 4.5], 'circle-color': byM(GOLD, MID, DIM),
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], 13.5, 1, 15.5, 0.25] } });
      map.addLayer({ id: 'soc-ring', type: 'circle', source: 'soc', filter: ['==', ['get', 'geo'], 's'],
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 1.2, 12, 3, 16, 7], 'circle-color': byM(GOLD, MID, DIM), 'circle-opacity': byM(0.22, 0.08, 0.05),
          'circle-stroke-color': byM(GOLD, MID, DIM), 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 13, 1.2] } });

      map.addLayer({ id: 'bldg', type: 'fill-extrusion', source: 'shapes', filter: ['==', ['get', 'role'], 'bldg'], minzoom: 12.2,
        paint: { 'fill-extrusion-color': fsM('#ecd3a0', '#6d6148', '#232226'), 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-opacity': 0.93,
          'fill-extrusion-vertical-gradient': true } });

      map.addLayer({ id: 'pick-ring', type: 'circle', source: 'soc', filter: ['==', ['get', 'pick'], 1],
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 5, 12, 9, 16, 16], 'circle-color': '#fff3d6', 'circle-opacity': byM(0.16, 0.08, 0.03),
          'circle-stroke-color': byM('#fff0c9', MID, DIM), 'circle-stroke-width': 1.6 } });
      map.addLayer({ id: 'pick-core', type: 'circle', source: 'soc', filter: ['==', ['get', 'pick'], 1],
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 2, 12, 3.4, 16, 5], 'circle-color': byM('#fff3d6', MID, DIM) } });

      map.addLayer({ id: 'pick-label', type: 'symbol', source: 'soc', filter: ['all', ['==', ['get', 'pick'], 1], ['>', ['get', 'm'], 0]], minzoom: 10.6,
        layout: { 'text-field': ['get', 'name'], 'text-font': FONT_B, 'text-size': 11.5, 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-max-width': 9, 'symbol-sort-key': 0 },
        paint: { 'text-color': '#fff0c9', 'text-halo-color': '#09090a', 'text-halo-width': 1.6 } });
      map.addLayer({ id: 'soc-label', type: 'symbol', source: 'soc', filter: ['all', ['==', ['get', 'pick'], 0], ['==', ['get', 'm'], 2]], minzoom: 13.2,
        layout: { 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 10.5, 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-max-width': 8,
          'symbol-sort-key': ['-', 10, ['get', 'score']] },
        paint: { 'text-color': '#e6dcc6', 'text-halo-color': '#09090a', 'text-halo-width': 1.4 } });

      mapReady = true;
      paintMap();
      wireMap();
      map.easeTo({ zoom: c.zoom, duration: 2200, padding: pad() });
      fetch(`data/${C.city}-shapes.geojson`).then((r) => r.json()).then((g) => {
        map.getSource('shapes').setData(g);
        shapesReady = true;
        map.once('idle', paintShapes);
        paintShapes();
      });
      const openId = params.get('open');
      if (openId && byId[openId]) setTimeout(() => open(openId), 900);
    });
  }

  const pad = () => (isPhone() ? { top: 60, bottom: selected ? window.innerHeight * 0.5 : 80, left: 10, right: 10 }
    : { left: document.body.classList.contains('hide-panels') ? 20 : 372, right: selected && !document.body.classList.contains('hide-panels') ? 400 : 20, top: 60, bottom: 30 });

  function pointData() {
    return { type: 'FeatureCollection', features: S.map((s) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lng, s.lat] },
      properties: { id: s.id, name: s.name, m: verdict[s.id] ?? 2, pick: s.pick ? 1 : 0, geo: s.geo === 'sector' ? 's' : 'o', score: s.score } })) };
  }
  function paintMap() {
    if (!mapReady) return;
    map.getSource('soc').setData(pointData());
    paintShapes();
  }
  function paintShapes() {
    if (!shapesReady) return;
    for (const s of S) if (s.geo === 'outline') map.setFeatureState({ source: 'shapes', id: s.id }, { m: verdict[s.id] ?? 2 });
  }

  function circlePoly(lng, lat, r) {
    const pts = [], kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540;
    for (let i = 0; i <= 64; i++) { const a = (i / 64) * 2 * Math.PI; pts.push([lng + (r * Math.cos(a)) / kx, lat + (r * Math.sin(a)) / ky]); }
    return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [pts] }, properties: {} };
  }

  function wireMap() {
    const layers = ['pick-core', 'pick-ring', 'soc-dot', 'soc-ring', 'bldg', 'site-fill'];
    const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12 });
    const idOf = (f) => f.properties.id || f.properties.sid;
    map.on('click', (e) => {
      const fs = map.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers });
      if (!fs.length) return;
      const best = fs.find((f) => f.layer.id.startsWith('pick')) || fs.find((f) => f.layer.type === 'circle') || fs[0];
      open(idOf(best));
    });
    map.on('mousemove', (e) => {
      if (isPhone()) return;
      const fs = map.queryRenderedFeatures(e.point, { layers });
      map.getCanvas().style.cursor = fs.length ? 'pointer' : '';
      if (!fs.length) { pop.remove(); return; }
      const s = byId[idOf(fs[0])]; if (!s) return;
      pop.setLngLat(e.lngLat).setHTML(`${esc(s.name)}<small>${esc([s.loc, s.price_from != null ? 'from ' + fmtPrice(s.price_from) : null].filter(Boolean).join(' · '))}</small>`).addTo(map);
    });
    map.on('pitchend', () => $('#c-3d').classList.toggle('on', map.getPitch() > 20));
  }

  // ------------------------------------------------------------ society card
  function open(id, fly = true) {
    const s = byId[id]; if (!s) return;
    selected = s;
    document.body.classList.remove('no-card', 'sheet-open');
    renderCard(s);
    if (mapReady) {
      map.getSource('sel').setData({ type: 'FeatureCollection', features: [circlePoly(s.lng, s.lat, 500)] });
      if (fly) map.flyTo({ center: [s.lng, s.lat], zoom: s.geo === 'outline' ? 16 : s.geo === 'pin' ? 15 : 14.4, pitch: s.geo === 'outline' ? 58 : 40, bearing: s.geo === 'outline' ? -18 : 0, padding: pad(), duration: 2000, essential: true });
    }
    syncUrl();
  }
  function closeCard() {
    selected = null; $('#card').hidden = true; document.body.classList.add('no-card');
    if (mapReady) map.getSource('sel').setData({ type: 'FeatureCollection', features: [] });
    syncUrl();
  }

  function renderCard(s) {
    const v = verdict[s.id];
    const badges = [
      s.pick ? '<span class="tag">Sand Sky pick</span>' : '',
      activeFilters() ? (v === 2 ? '<span class="tag">Matches your search</span>' : v === 1 ? '<span class="tag soft">Not enough public data</span>' : '<span class="tag soft">Outside your search</span>') : '',
      s.rera && s.rera.length ? '<span class="tag soft">RERA registered</span>' : '',
    ].join('');
    const facts = [
      s.units ? `${s.units.toLocaleString('en-IN')} ${s.kind === 'plots' ? 'plots' : 'homes'}` : null,
      (s.rera_towers || s.towers) ? `${s.rera_towers || s.towers} ${s.kind === 'plots' ? 'blocks' : 'towers'}` : null,
      s.floors ? `up to ${s.floors} floors` : null,
      (s.rera_acres || s.acres) ? `${s.rera_acres || s.acres} acres` : null,
      stageLabel(s) || null,
      s.completion ? (s.status === 'built' && s.completion > new Date().toISOString().slice(0, 10)
        ? `latest phase due ${fmtDate(s.completion)}` : `completion filed ${fmtDate(s.completion)}`) : null,
    ].filter(Boolean).join(' · ');
    const askMsg = `Hi Sand Sky, I am looking at ${s.name}${s.loc ? ' (' + s.loc + ')' : ''} on your Gurugram map. Please share today's price and availability.`;
    const visitMsg = `Hi Sand Sky, I would like to book a site visit for ${s.name}${s.loc ? ' (' + s.loc + ')' : ''}.`;

    const priceBox = s.price_from != null
      ? `<div class="box pick"><div class="price">${fmtPrice(s.price_from)}<small>onwards, plus taxes</small></div>
          ${s.blurb ? `<div class="sub" style="margin-top:8px;color:var(--text)">${esc(s.blurb)}</div>` : ''}
          <div class="cta"><a class="btn gold" target="_blank" rel="noopener" href="${wa(askMsg)}">Get price and availability</a><a class="btn" target="_blank" rel="noopener" href="${wa(visitMsg)}">Book a site visit</a></div>
          <div class="note" style="margin-top:8px">Indicative starting price from Sand Sky Estates. Exact price, floor and offers from your advisor.</div></div>`
      : `<div class="box${s.pick ? ' pick' : ''}"><div class="price" style="font-size:22px">Price on request</div>
          ${s.blurb ? `<div class="sub" style="margin-top:8px;color:var(--text)">${esc(s.blurb)}</div>` : `<div class="sub" style="margin-top:6px">We track resale and new-booking prices here. Ask and an advisor replies on WhatsApp.</div>`}
          <div class="cta"><a class="btn gold" target="_blank" rel="noopener" href="${wa(askMsg)}">Ask today's price</a><a class="btn" target="_blank" rel="noopener" href="${wa(visitMsg)}">Book a site visit</a></div></div>`;

    const order = ['metro', 'school', 'hospital', 'park', 'mall'];
    const near = order.map((k) => {
      const n = s.nearby && s.nearby[k];
      if (!n) return `<span class="k">${NEAR_LABEL[k]}</span><span class="n" style="color:var(--faint)">none mapped nearby</span><span class="d">·</span>`;
      const extra = n.name ? esc(n.name) : (n.n1km > 1 ? `${n.n1km} within 1 km` : '');
      return `<span class="k">${NEAR_LABEL[k]}</span><span class="n">${extra}</span><span class="d${n.m <= IDEAL[k] ? ' ok' : ''}">${s.approx_near ? '~' : ''}${fmtDist(n.m)}</span>`;
    }).join('');

    const units = (s.units_list || []).filter((u) => u.carpet_sqft).slice(0, 8);
    const unitsHtml = units.length ? `<div class="h">Home sizes filed with RERA</div><table><tr><th>Type</th><th class="num">Carpet area</th><th class="num">Homes</th></tr>
      ${units.map((u) => `<tr><td>${esc(u.bhk ? u.bhk + ' BHK · ' : '')}${esc(u.label)}</td><td class="num">${u.carpet_sqft.toLocaleString('en-IN')} sq ft</td><td class="num">${u.n}</td></tr>`).join('')}</table>` : '';
    const plots = s.plot_sizes && s.plot_sizes.length ? `<div class="h">Plot sizes filed with RERA</div><div class="facts">${s.plot_sizes[0]} to ${s.plot_sizes[s.plot_sizes.length - 1]} sq yd (gaj) · ${s.plot_sizes.length} size${s.plot_sizes.length > 1 ? 's' : ''}</div>` : '';

    const rera = (s.rera || []).slice(0, 6).map((r) => `<div class="rera-row"><div>${esc(r.id || 'Registration')}<small>${esc(r.name)}${r.lapsed ? ' · registration lapsed' : ''}</small></div>
      <div style="text-align:right;white-space:nowrap">${r.valid_to ? 'valid to ' + esc(r.valid_to) : ''}${r.pid ? `<small><a target="_blank" rel="noopener" href="https://haryanarera.gov.in/view_project/project_preview_open/${esc(r.pid)}">Open filing</a></small>` : ''}</div></div>`).join('');
    const reraHtml = rera ? `<div class="h">Haryana RERA</div><div class="box" style="margin-top:0;padding:4px 13px">${rera}</div>${s.rera.length > 6 ? `<div class="note">${s.rera.length - 6} more registrations for other phases.</div>` : ''}` : '';

    const where = s.geo === 'outline'
      ? (s.height_est ? 'Outline and buildings from OpenStreetMap. Heights are approximate where no floor count is mapped.' : 'Outline and buildings from OpenStreetMap.')
      : s.geo === 'pin' ? esc(s.pin_note || 'Position pinned by Sand Sky Estates.')
      : `Position is approximate: placed within ${esc(s.loc || 'its sector')} as filed with RERA, so distances are estimates.`;

    $('#card').innerHTML = `
      <div class="card-top"><div class="badges">${badges}</div>
        <div style="display:flex;gap:6px"><button class="icon-btn${LIST.has(s.id) ? ' on' : ''}" id="star" title="Add to my shortlist" aria-label="Add to my shortlist">${LIST.has(s.id) ? '★' : '☆'}</button>
        <button class="icon-btn" id="close" aria-label="Close">×</button></div></div>
      <h2>${esc(s.name)}</h2>
      <div class="sub">${esc([s.dev, s.loc, KIND[s.kind]].filter(Boolean).join(' · '))}</div>
      ${facts ? `<div class="facts">${esc(facts)}</div>` : ''}
      ${priceBox}
      <div class="h">Location score</div>
      <div class="score"><b>${s.approx_near ? '~' : ''}${s.score}</b><span>out of 10. Metro 25%, school, hospital and park 20% each, shopping 15%.</span></div>
      <div class="h">Nearby</div><div class="near">${near}</div>
      ${unitsHtml}${plots}${reraHtml}
      <div class="links"><a target="_blank" rel="noopener" href="${gmaps(s)}">Google Maps</a><a target="_blank" rel="noopener" href="${directions(s)}">Directions</a>
        <a href="#" id="share-one">Copy link</a></div>
      <div class="note">${where}</div>`;
    $('#card').hidden = false; $('#card').scrollTop = 0;
    $('#close').onclick = closeCard;
    $('#star').onclick = () => { toggleList(s.id); renderCard(s); };
    $('#share-one').onclick = (e) => { e.preventDefault(); copy(`${location.origin}${location.pathname}?open=${encodeURIComponent(s.id)}`); };
  }

  // ------------------------------------------------------------ shortlist, sharing, export
  function saveList() { try { localStorage.setItem('atlas-list', JSON.stringify([...LIST])); } catch (e) { /* ignore */ } renderListCount(); }
  function toggleList(id) { if (LIST.has(id)) LIST.delete(id); else LIST.add(id); saveList(); if (F.onlyList) apply(); }
  function renderListCount() { $('#list-count').textContent = LIST.size ? `${LIST.size} saved` : 'empty'; }
  function copy(text) {
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast('Link copied'), () => { prompt('Copy this link', text); });
  }
  function csv() {
    const cols = ['Name', 'Developer', 'Locality', 'Type', 'Stage', 'Starting price (INR)', 'RERA registrations', 'Location score', 'Metro (m)', 'School (m)', 'Hospital (m)', 'Park (m)', 'Position', 'Latitude', 'Longitude'];
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = matches.map((s) => [s.name, s.dev, s.loc, KIND[s.kind], stageLabel(s), s.price_from, (s.rera || []).map((r) => r.id).filter(Boolean).join(' / '), s.score,
      s.nearby?.metro?.m, s.nearby?.school?.m, s.nearby?.hospital?.m, s.nearby?.park?.m, s.geo === 'outline' ? 'mapped outline' : s.geo === 'pin' ? 'site pin' : 'sector level (approximate)', s.lat, s.lng].map(q).join(','));
    const blob = new Blob(['﻿' + cols.map(q).join(',') + '\n' + rows.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'sand-sky-atlas-gurugram.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function syncUrl() {
    const p = new URLSearchParams();
    if (selected) p.set('open', selected.id);
    if (F.picks) p.set('picks', '1');
    const qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
  }

  // ------------------------------------------------------------ intro
  function intro(force) {
    let seen = false; try { seen = localStorage.getItem('atlas-intro') === '1'; } catch (e) { /* ignore */ }
    if ((seen || params.has('nointro') || params.has('open')) && !force) return;
    const n = DATA.counts;
    const steps = [
      ['Gurugram, on one map', `${n.societies.toLocaleString('en-IN')} housing societies and projects: ${n.with_outline.toLocaleString('en-IN')} with their real outlines and ${n.buildings.toLocaleString('en-IN')} buildings, plus ${n.rera_registrations.toLocaleString('en-IN')} registrations from the Haryana RERA register.`],
      ['Start with what matters to you', 'Pick the type of home, the stage and your budget. Then add what you want close by, like a metro station within 1.5 km or a park within 500 m. The societies that fit stay lit.'],
      ['Open any society', 'Tap a building for its RERA registrations, home sizes as filed, what is nearby and a location score. Star the ones you like to build a shortlist you can share.'],
      ['Ask Sand Sky for the real numbers', 'Prices move every week. Tap "Ask today\'s price" and a Sand Sky Estates advisor replies on WhatsApp with current pricing, availability and site-visit slots.'],
    ];
    let i = 0;
    const draw = () => {
      $('#intro-steps').innerHTML = steps.map((_, k) => `<i class="${k <= i ? 'on' : ''}"></i>`).join('');
      $('#intro-h').textContent = steps[i][0]; $('#intro-p').textContent = steps[i][1];
      $('#intro-next').textContent = i === steps.length - 1 ? 'Explore the map' : 'Next';
    };
    const done = () => { $('#intro').hidden = true; try { localStorage.setItem('atlas-intro', '1'); } catch (e) { /* ignore */ } };
    $('#intro-next').onclick = () => { if (i < steps.length - 1) { i++; draw(); } else done(); };
    $('#intro-skip').onclick = done;
    draw(); $('#intro').hidden = false;
  }

  // ------------------------------------------------------------ wiring
  function wire() {
    const talk = wa('Hi Sand Sky, I am exploring homes on your Gurugram map. Can an advisor help me shortlist?');
    $('#btn-talk').href = talk; $('#m-talk').href = talk;
    $('#btn-tour').onclick = () => intro(true);
    $('#btn-picks').onclick = () => { F.picks = !F.picks; $('#btn-picks').setAttribute('aria-pressed', F.picks); apply(); if (F.picks && mapReady) map.easeTo({ center: DATA.city.center, zoom: DATA.city.zoom, pitch: 0, bearing: 0, padding: pad() }); };
    $('#btn-panels').onclick = () => { const h = document.body.classList.toggle('hide-panels'); $('#btn-panels').textContent = h ? 'Show panels' : 'Hide panels'; };

    $$('#kinds .chip').forEach((b) => (b.onclick = () => { const k = b.dataset.kind; F.kinds.has(k) ? F.kinds.delete(k) : F.kinds.add(k); b.classList.toggle('on'); apply(); }));
    $$('#near .chip').forEach((b) => (b.onclick = () => { const k = b.dataset.near; F.near.has(k) ? F.near.delete(k) : F.near.add(k); b.classList.toggle('on'); apply(); }));
    $$('#status button').forEach((b) => (b.onclick = () => { F.status = b.dataset.status; $$('#status button').forEach((x) => x.classList.toggle('on', x === b)); apply(); }));
    $('#budget').oninput = (e) => { F.budget = +e.target.value; $('#budget-val').textContent = BUDGETS[F.budget] === Infinity ? 'Any' : 'up to ' + fmtPrice(BUDGETS[F.budget]); apply(); };
    $('#size').oninput = (e) => { F.size = +e.target.value; $('#size-val').textContent = SIZES[F.size] ? `at least ${SIZES[F.size].toLocaleString('en-IN')} sq ft` : 'Any'; apply(); };
    $('#rera').onchange = (e) => { F.rera = e.target.checked; apply(); };
    $('#exact').onchange = (e) => { F.exact = e.target.checked; apply(); };
    $('#only-list').onchange = (e) => { F.onlyList = e.target.checked; apply(); };
    $('#sort').onchange = (e) => { F.sort = e.target.value; apply(); };
    let qt; $('#q').oninput = (e) => { clearTimeout(qt); qt = setTimeout(() => { F.q = e.target.value.trim().toLowerCase(); apply(); }, 120); };
    $('#q').onkeydown = (e) => { if (e.key === 'Enter' && matches[0]) { open(matches[0].id); e.target.blur(); } };
    $('#results').onclick = (e) => { const li = e.target.closest('li[data-id]'); if (li) open(li.dataset.id); };
    $('#more').onclick = () => { shown += PAGE * 2; renderResults(); };
    $('#csv').onclick = csv;
    $('#reset').onclick = () => {
      Object.assign(F, { picks: false, status: 'any', budget: BUDGETS.length - 1, size: 0, rera: false, exact: false, onlyList: false, q: '' });
      F.kinds.clear(); F.near.clear();
      $$('.chip.on').forEach((c) => c.classList.remove('on')); $$('#status button').forEach((x) => x.classList.toggle('on', x.dataset.status === 'any'));
      $('#budget').value = BUDGETS.length - 1; $('#size').value = 0; $('#budget-val').textContent = 'Any'; $('#size-val').textContent = 'Any';
      $('#rera').checked = $('#exact').checked = $('#only-list').checked = false; $('#q').value = ''; $('#btn-picks').setAttribute('aria-pressed', 'false');
      apply();
    };
    $('#share-list').onclick = () => { if (!LIST.size) return toast('Star a society first'); copy(`${location.origin}${location.pathname}?list=${[...LIST].join(',')}`); };
    $('#send-list').onclick = () => {
      if (!LIST.size) return toast('Star a society first');
      const names = [...LIST].map((id) => byId[id]).filter(Boolean).map((s) => `- ${s.name}${s.loc ? ' (' + s.loc + ')' : ''}`).join('\n');
      window.open(wa(`Hi Sand Sky, this is my shortlist from your Gurugram map:\n${names}\nPlease share prices and availability.`), '_blank', 'noopener');
    };

    $('#c-in').onclick = () => map.zoomIn(); $('#c-out').onclick = () => map.zoomOut();
    $('#c-home').onclick = () => map.easeTo({ center: DATA.city.center, zoom: DATA.city.zoom, pitch: 0, bearing: 0, padding: pad(), duration: 1400 });
    $('#c-3d').onclick = () => map.easeTo({ pitch: map.getPitch() > 20 ? 0 : 58, duration: 900 });
    $('#m-filters').onclick = () => document.body.classList.add('sheet-open');
    $('#grip').onclick = () => document.body.classList.toggle('sheet-open');
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); $('#q').focus(); }
      if (e.key === 'Escape') { if (!$('#intro').hidden) $('#intro-skip').click(); else if (selected) closeCard(); else document.body.classList.remove('sheet-open'); }
    });
  }

  function fine() {
    const n = DATA.counts;
    $('#fine').innerHTML = `${n.societies.toLocaleString('en-IN')} societies and projects · ${n.rera_registrations.toLocaleString('en-IN')} RERA registrations · data built ${esc(DATA.built)}.<br>
      Map and outlines © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors, tiles by OpenFreeMap. RERA facts are from the public
      <a href="https://haryanarera.gov.in/admincontrol/registered_projects/2" target="_blank" rel="noopener">Haryana RERA register</a>, as filed by each promoter; check the filing before you decide.
      Starting prices are indicative, from ${esc(C.company)}, and exclude taxes. This map is a guide, not an offer.<br>
      ${esc(C.company)} · ${esc(C.office)} · ${esc(C.phone)}${C.reraAgentNo ? ' · HRERA agent reg. ' + esc(C.reraAgentNo) : ''}`;
  }

  // ------------------------------------------------------------ start
  document.body.classList.add('no-card');
  fetch(`data/${C.city}.json`).then((r) => r.json()).then((d) => {
    DATA = d; S = d.societies; IDEAL = d.score.ideal_m;
    for (const s of S) byId[s.id] = s;
    const shared = params.get('list');
    if (shared) { shared.split(',').forEach((id) => byId[id] && LIST.add(id)); F.onlyList = true; }
    LIST = new Set([...LIST].filter((id) => byId[id]));
    if (params.get('picks')) F.picks = true;
    wire(); fine(); renderListCount();
    $('#only-list').checked = F.onlyList; $('#btn-picks').setAttribute('aria-pressed', F.picks);
    apply();
    initMap();
    intro(false);
  }).catch((err) => { console.error(err); document.body.insertAdjacentHTML('beforeend', '<div class="toast">Could not load the map data. Please refresh.</div>'); });
})();
