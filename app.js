/* 주변 관광명소 안내 웹앱
 * - 위치: Geolocation API (watchPosition)
 * - 방향: DeviceOrientation (iOS webkitCompassHeading / Android deviceorientationabsolute), 없으면 GPS heading
 * - 명소: 한국어 위키백과 API (geosearch + pageviews + extracts), API 키 불필요
 */
(() => {
  'use strict';

  const CONFIG = {
    wikiApi: 'https://ko.wikipedia.org/w/api.php',
    radius: 10000,          // m, 위키백과 geosearch 최대값
    searchLimit: 100,       // 검색 후보 수
    perDirection: 3,        // 방향별 대표 명소 수
    refetchDistance: 200,   // m, 이 거리 이상 이동하면 다시 검색
    demo: { lat: 37.5796, lon: 126.9770, name: '경복궁' },
    nearRadius: 100,        // m, 근거리 건물·장소 반경
    nearRefetch: 30,        // m, 이 거리 이상 이동하면 근거리 다시 검색
    nearMax: 8,             // 근거리 표시 개수
    overpass: ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'],
    // 네이버 클라우드 플랫폼 Maps 애플리케이션의 Client ID(ncpKeyId). 비어 있으면 국내에서도 OpenStreetMap으로 표시
    naverMapKeyId: 'tzdh9633v0',
  };

  const DIRS = {
    N: { name: '북쪽', from: 315, to: 45 },
    E: { name: '동쪽', from: 45, to: 135 },
    S: { name: '남쪽', from: 135, to: 225 },
    W: { name: '서쪽', from: 225, to: 315 },
  };
  const COMPASS_16 = ['북', '북북동', '북동', '동북동', '동', '동남동', '남동', '남남동',
    '남', '남남서', '남서', '서남서', '서', '서북서', '북서', '북북서'];

  // 관광지와 거리가 먼 항목을 거르는 간단한 규칙
  const EXCLUDE_TITLE = /(역|역 \(.*\)|초등학교|중학교|고등학교|아파트|주민센터|행정복지센터|우체국|경찰서|파출소|소방서|정류장|나들목|교차로|분기점|터널|IC|JC)$/;
  const EXCLUDE_DESC = /(행정동|법정동|행정 구역|지하철역|철도역|버스|아파트|학교|정당|기업|회사)/;

  const state = {
    pos: null,              // { lat, lon, acc }
    lastFetchPos: null,
    heading: null,          // 0~360, 진북 기준(자기 편각 미보정)
    headingSource: null,
    pois: [],               // 화면에 표시 중인 명소
    nearby: [],             // 반경 100m 건물·장소
    lastNearPos: null,
    nearFetching: false,
    fetching: false,
    watchId: null,
    demo: false,
  };

  const $ = (sel) => document.querySelector(sel);
  const el = {
    start: $('#startBtn'), demo: $('#demoBtn'), status: $('#status'),
    lat: $('#lat'), lon: $('#lon'), acc: $('#acc'), heading: $('#heading'),
    headingSrc: $('#headingSrc'), dial: $('#dial'), compass: $('#compass'),
    mapBox: $('#mapBox'), mapSrc: $('#mapSrc'), recenter: $('#recenterBtn'),
  };

  /* ---------- 유틸 ---------- */
  const toRad = (d) => (d * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;
  const norm = (d) => ((d % 360) + 360) % 360;

  function distance(a, b) { // 하버사인, m
    const R = 6371000;
    const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function bearing(a, b) { // 초기 방위각, 0=북, 시계방향
    const φ1 = toRad(a.lat), φ2 = toRad(b.lat), Δλ = toRad(b.lon - a.lon);
    const y = Math.sin(Δλ) * Math.cos(φ2);
    const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
    return norm(toDeg(Math.atan2(y, x)));
  }

  function dirOf(deg) {
    deg = norm(deg);
    if (deg >= 315 || deg < 45) return 'N';
    if (deg < 135) return 'E';
    if (deg < 225) return 'S';
    return 'W';
  }

  const compassName = (deg) => COMPASS_16[Math.round(norm(deg) / 22.5) % 16];
  const fmtDist = (m) => (m < 1000 ? `${Math.round(m)}m` : `${(m / 1000).toFixed(1)}km`);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function setStatus(msg, isError = false) {
    el.status.textContent = msg;
    el.status.classList.toggle('error', isError);
  }

  /* ---------- 위치 ---------- */
  function startGeolocation() {
    if (!('geolocation' in navigator)) {
      setStatus('이 브라우저는 위치 정보를 지원하지 않습니다.', true);
      return;
    }
    if (!window.isSecureContext) {
      setStatus('위치 정보는 HTTPS 주소에서만 사용할 수 있습니다. HTTPS로 접속해 주세요.', true);
      return;
    }
    setStatus('현재 위치를 확인하는 중…');
    if (state.watchId !== null) navigator.geolocation.clearWatch(state.watchId);
    state.watchId = navigator.geolocation.watchPosition(onPosition, onPositionError, {
      enableHighAccuracy: true, maximumAge: 5000, timeout: 20000,
    });
  }

  function onPosition(p) {
    const { latitude, longitude, accuracy, heading, speed } = p.coords;
    updatePosition({ lat: latitude, lon: longitude, acc: accuracy });
    // 나침반이 없을 때 이동 방향(GPS heading)으로 대체
    if (state.headingSource !== 'compass' && heading !== null && !Number.isNaN(heading) && speed > 0.5) {
      state.headingSource = 'gps';
      setHeading(heading, true);
    }
  }

  function onPositionError(err) {
    const msg = {
      1: '위치 권한이 거부되었습니다. 브라우저 설정에서 위치 접근을 허용해 주세요.',
      2: '위치를 확인할 수 없습니다. GPS가 켜져 있는지 확인해 주세요.',
      3: '위치 확인 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.',
    }[err.code] || `위치 오류: ${err.message}`;
    setStatus(msg, true);
  }

  function updatePosition(pos) {
    state.pos = pos;
    el.lat.textContent = pos.lat.toFixed(5);
    el.lon.textContent = pos.lon.toFixed(5);
    el.acc.textContent = pos.acc != null ? `±${Math.round(pos.acc)}m` : '-';

    if (!state.lastFetchPos || distance(state.lastFetchPos, pos) >= CONFIG.refetchDistance) {
      loadAttractions(pos);
    }
    if (!state.lastNearPos || distance(state.lastNearPos, pos) >= CONFIG.nearRefetch) {
      loadNearby(pos);
    }
    recomputeGeometry();
    renderArrows();
    updateMap();
  }

  /* ---------- 방향(나침반) ---------- */
  async function startCompass() {
    const DOE = window.DeviceOrientationEvent;
    if (!DOE) { showHeadingHint('이 기기는 방향 센서를 지원하지 않습니다.'); return; }
    // iOS 13+ : 사용자 제스처 안에서 권한 요청 필요
    if (typeof DOE.requestPermission === 'function') {
      try {
        const res = await DOE.requestPermission();
        if (res !== 'granted') { showHeadingHint('나침반 권한이 거부되었습니다. 이동하면 GPS 방향으로 표시합니다.'); return; }
      } catch (e) {
        showHeadingHint('나침반 권한을 요청할 수 없습니다.'); return;
      }
    }
    if ('ondeviceorientationabsolute' in window) {
      window.addEventListener('deviceorientationabsolute', onOrientation, true);
    } else {
      window.addEventListener('deviceorientation', onOrientation, true);
    }
    // 일정 시간 동안 값이 없으면 안내
    setTimeout(() => {
      if (state.headingSource !== 'compass') {
        showHeadingHint('나침반 값을 받지 못했습니다. 이동하면 GPS 방향으로 표시합니다.' + (state.demo ? ' 나침반을 눌러 방향을 바꿔볼 수 있습니다.' : ''));
      }
    }, 3000);
  }

  function screenAngle() {
    if (screen.orientation && typeof screen.orientation.angle === 'number') return screen.orientation.angle;
    return typeof window.orientation === 'number' ? window.orientation : 0;
  }

  function onOrientation(e) {
    let h = null;
    if (typeof e.webkitCompassHeading === 'number' && !Number.isNaN(e.webkitCompassHeading)) {
      h = e.webkitCompassHeading;                         // iOS
    } else if (e.absolute === true && typeof e.alpha === 'number') {
      h = 360 - e.alpha;                                  // Android (absolute)
    } else if (e.type === 'deviceorientationabsolute' && typeof e.alpha === 'number') {
      h = 360 - e.alpha;
    }
    if (h === null) return;
    h = norm(h + screenAngle());
    if (state.headingSource !== 'compass') {
      state.headingSource = 'compass';
      showHeadingHint('나침반 센서 사용 중. 방향이 어긋나면 휴대폰을 8자로 돌려 보정해 주세요.');
    }
    setHeading(h, false);
  }

  function setHeading(h, immediate) {
    if (state.heading === null || immediate) {
      state.heading = norm(h);
    } else {
      // 원형 저역통과 필터로 떨림 완화
      const diff = ((h - state.heading + 540) % 360) - 180;
      state.heading = norm(state.heading + diff * 0.25);
    }
    renderHeading();
  }

  function showHeadingHint(msg) { el.headingSrc.textContent = msg; }

  // 나침반 다이얼은 누적 회전값으로 돌려서 359°→0° 구간에서 한 바퀴 도는 현상을 막는다
  let dialRotation = 0;
  function renderHeading() {
    const h = state.heading;
    if (h === null) return;
    el.heading.textContent = `${Math.round(h)}° ${compassName(h)}`;
    const target = -h;
    const delta = ((target - dialRotation + 540) % 360) - 180;
    dialRotation += delta;
    el.dial.style.transform = `rotate(${dialRotation}deg)`;

    const facing = dirOf(h);
    document.querySelectorAll('.dircard').forEach((c) => c.classList.toggle('facing', c.dataset.dir === facing));
    renderArrows();
    renderMapHeading();
  }

  /* ---------- 관광명소 검색 ---------- */
  async function wikiQuery(params) {
    const url = new URL(CONFIG.wikiApi);
    Object.entries({ format: 'json', formatversion: '2', origin: '*', ...params })
      .forEach(([k, v]) => url.searchParams.set(k, v));
    const res = await fetch(url);
    if (!res.ok) throw new Error(`위키백과 응답 오류 (${res.status})`);
    return res.json();
  }

  // continue 응답을 따라가며 페이지 정보를 합친다 (pageviews 등은 여러 번에 나눠 옴)
  async function wikiQueryAll(params, maxRounds = 5) {
    const pages = new Map();
    let cont = {};
    for (let i = 0; i < maxRounds; i++) {
      const data = await wikiQuery({ ...params, ...cont });
      for (const p of (data.query && data.query.pages) || []) {
        const prev = pages.get(p.pageid) || {};
        pages.set(p.pageid, { ...prev, ...p, pageviews: { ...(prev.pageviews || {}), ...(p.pageviews || {}) } });
      }
      if (!data.continue) break;
      cont = data.continue;
    }
    return [...pages.values()];
  }

  async function loadAttractions(pos) {
    if (state.fetching) return;
    state.fetching = true;
    state.lastFetchPos = { lat: pos.lat, lon: pos.lon };
    setStatus('주변 관광명소를 찾는 중…');
    showSkeletons();
    try {
      const pages = await wikiQueryAll({
        action: 'query',
        generator: 'geosearch',
        ggscoord: `${pos.lat}|${pos.lon}`,
        ggsradius: String(CONFIG.radius),
        ggslimit: String(CONFIG.searchLimit),
        ggsnamespace: '0',
        prop: 'coordinates|pageviews|description',
        pvipdays: '30',
      });

      const candidates = pages
        .filter((p) => p.coordinates && p.coordinates.length)
        .filter((p) => !EXCLUDE_TITLE.test(p.title) && !EXCLUDE_DESC.test(p.description || ''))
        .map((p) => {
          const c = { lat: p.coordinates[0].lat, lon: p.coordinates[0].lon };
          const views = Object.values(p.pageviews || {}).reduce((s, v) => s + (v || 0), 0);
          const dist = distance(pos, c);
          return {
            id: p.pageid, title: p.title, description: p.description || '',
            ...c, views, dist, bearing: bearing(pos, c),
            score: Math.log10(views + 10) - (dist / 1000) * 0.12, // 인기도 위주, 거리 약간 감점
          };
        })
        .filter((p) => p.dist > 30); // 바로 서 있는 곳은 제외

      // 방향별 상위 N개 선택
      const chosen = [];
      for (const d of Object.keys(DIRS)) {
        candidates.filter((p) => dirOf(p.bearing) === d)
          .sort((a, b) => b.score - a.score)
          .slice(0, CONFIG.perDirection)
          .forEach((p) => chosen.push({ ...p, dir: d }));
      }

      // 선택된 명소의 안내문(요약) 조회
      if (chosen.length) {
        const ext = await wikiQuery({
          action: 'query',
          pageids: chosen.map((p) => p.id).join('|'),
          prop: 'extracts|info',
          inprop: 'url',
          exintro: '1',
          explaintext: '1',
          exsentences: '3',
          exlimit: 'max',
        });
        const byId = new Map(((ext.query && ext.query.pages) || []).map((p) => [p.pageid, p]));
        chosen.forEach((p) => {
          const info = byId.get(p.id) || {};
          p.extract = cleanExtract(info.extract || '');
          p.url = info.fullurl || `https://ko.wikipedia.org/?curid=${p.id}`;
        });
      }

      state.pois = chosen;
      renderPois();
      setStatus(chosen.length
        ? `반경 ${CONFIG.radius / 1000}km 안에서 대표 명소 ${chosen.length}곳을 찾았습니다.`
        : '주변에서 안내할 명소를 찾지 못했습니다.');
    } catch (e) {
      console.error(e);
      state.lastFetchPos = null; // 다음 위치 갱신 때 다시 시도
      setStatus(`명소 정보를 불러오지 못했습니다: ${e.message}`, true);
      renderPois();
    } finally {
      state.fetching = false;
    }
  }

  function cleanExtract(t) {
    return t.replace(/\s*\([^()]*\)/g, (m) => (m.length > 40 ? '' : m)) // 긴 괄호(한자·영문 병기) 제거
      .replace(/\s+/g, ' ').trim();
  }

  function recomputeGeometry() {
    if (!state.pos) return;
    allItems().forEach((p) => {
      p.dist = distance(state.pos, p);
      p.bearing = bearing(state.pos, p);
    });
    document.querySelectorAll('.poi').forEach((node) => {
      const p = findItem(node.dataset.key);
      if (p) node.querySelector('.poi-dist').textContent = fmtDist(p.dist);
    });
  }

  /* ---------- 렌더링 ---------- */
  const ARROW_SVG = '<svg class="arrow" viewBox="-12 -12 24 24" aria-hidden="true"><path d="M0,-10 L7,8 L0,4 L-7,8 Z" fill="currentColor"/></svg>';

  function showSkeletons() {
    document.querySelectorAll('.dircard .list').forEach((l) => {
      l.classList.remove('empty');
      l.innerHTML = '<div class="skeleton" style="width:60%"></div><div class="skeleton"></div><div class="skeleton" style="width:85%"></div>';
    });
  }

  function renderPois() {
    for (const d of Object.keys(DIRS)) {
      const list = document.querySelector(`.dircard[data-dir="${d}"] .list`);
      const items = state.pois.filter((p) => p.dir === d);
      if (!items.length) {
        list.classList.add('empty');
        list.textContent = `${DIRS[d].name} 반경 ${CONFIG.radius / 1000}km 안에는 안내할 명소가 없습니다.`;
        continue;
      }
      list.classList.remove('empty');
      list.innerHTML = items.map((p) => `
        <div class="poi" data-key="w${p.id}">
          <div class="poi-head">
            ${ARROW_SVG}
            <span class="poi-name">${esc(p.title)}</span>
            <span class="poi-meta"><span class="poi-dist">${fmtDist(p.dist)}</span> · ${compassName(p.bearing)}</span>
          </div>
          <p class="poi-desc">${esc(p.extract || p.description || '안내 정보가 없습니다.')}</p>
          <div class="poi-links"><a class="poi-link" href="${esc(p.url)}" target="_blank" rel="noopener">자세히 보기 ›</a>${naverLink(p.title, p.lat, p.lon)}</div>
        </div>`).join('');
    }
    renderArrows();
    updateMap();
  }

  // 각 명소 옆 화살표: 휴대폰이 향한 방향 기준 상대 방향(방향 정보가 없으면 북쪽 기준)
  function renderArrows() {
    const h = state.heading || 0;
    document.querySelectorAll('.poi').forEach((node) => {
      const p = findItem(node.dataset.key);
      if (!p) return;
      node.querySelector('.arrow').style.transform = `rotate(${norm(p.bearing - h)}deg)`;
      const rel = node.querySelector('.rel');
      if (rel) {
        const r = relativeDir(p.bearing);
        rel.textContent = r ? `${r} ${Math.round(p.dist)}m` : `${compassName(p.bearing)}쪽 ${Math.round(p.dist)}m`;
        node.classList.toggle('ahead', r === '정면');
      }
    });
  }

  function allItems() { return [...state.pois, ...state.nearby]; }
  function findItem(key) { return allItems().find((x) => x.key === key || `w${x.id}` === key); }

  // 휴대폰이 향한 방향 기준 상대 방향 (나침반 값이 없으면 null)
  const REL_8 = ['정면', '오른쪽 앞', '오른쪽', '오른쪽 뒤', '뒤쪽', '왼쪽 뒤', '왼쪽', '왼쪽 앞'];
  function relativeDir(b) {
    if (state.heading === null) return null;
    return REL_8[Math.round(norm(b - state.heading) / 45) % 8];
  }

  /* ---------- 근거리(100m) 건물·장소: OpenStreetMap Overpass API ---------- */
  const TYPE_KO = {
    tourism: { attraction: '관광명소', museum: '박물관', gallery: '미술관', hotel: '호텔', motel: '모텔', guest_house: '게스트하우스', artwork: '예술 작품', viewpoint: '전망 지점', information: '관광 안내소', theme_park: '테마파크', zoo: '동물원', aquarium: '아쿠아리움', _: '관광 시설' },
    historic: { monument: '기념물', memorial: '기념비', castle: '성곽·궁궐', building: '역사 건축물', ruins: '유적', archaeological_site: '유적지', city_gate: '성문', wayside_shrine: '사당', tomb: '묘', heritage: '문화유산', _: '역사 유적' },
    amenity: { place_of_worship: '종교 시설', townhall: '관공서', courthouse: '법원', library: '도서관', school: '학교', university: '대학교', college: '대학', kindergarten: '유치원', hospital: '병원', clinic: '의원', police: '경찰서', fire_station: '소방서', post_office: '우체국', bank: '은행', cafe: '카페', restaurant: '음식점', fast_food: '패스트푸드점', bar: '주점', pub: '주점', theatre: '공연장', cinema: '영화관', arts_centre: '문화예술 시설', community_centre: '주민 문화 시설', fountain: '분수', marketplace: '시장', pharmacy: '약국', fuel: '주유소', bus_station: '버스 터미널', _: '편의 시설' },
    leisure: { park: '공원', garden: '정원', stadium: '경기장', playground: '놀이터', sports_centre: '체육 시설', square: '광장', _: '여가 시설' },
    railway: { station: '철도·지하철역', subway_entrance: '지하철 출입구', _: '철도 시설' },
    shop: { mall: '쇼핑몰', department_store: '백화점', supermarket: '슈퍼마켓', convenience: '편의점', _: '상점' },
    office: { government: '정부 기관', company: '회사', _: '사무실' },
    man_made: { tower: '탑', bridge: '다리', lighthouse: '등대', _: '구조물' },
    building: { church: '교회', cathedral: '성당', temple: '사찰', shrine: '사당', government: '관공서', public: '공공 건물', school: '학교 건물', university: '대학 건물', hospital: '병원 건물', commercial: '상업 건물', office: '업무 건물', retail: '상가 건물', apartments: '아파트', hotel: '호텔 건물', train_station: '역사(驛舍)', palace: '궁궐 건물', _: '건물' },
  };
  const TYPE_ORDER = ['tourism', 'historic', 'amenity', 'leisure', 'railway', 'shop', 'office', 'man_made', 'building'];
  const RELIGION_KO = { christian: '기독교', buddhist: '불교', catholic: '천주교', muslim: '이슬람교', confucian: '유교' };
  const IMPORTANT_AMENITY = /^(place_of_worship|townhall|courthouse|library|museum|university|college|school|hospital|theatre|cinema|arts_centre|marketplace|police|post_office|community_centre|fire_station|bus_station|fountain)$/;
  const SKIP_AMENITY = /^(parking|parking_entrance|toilets|bench|waste_basket|vending_machine|atm|bicycle_parking|telephone|charging_station|recycling|smoking_area|drinking_water)$/;

  function typeOf(t) {
    for (const k of TYPE_ORDER) {
      if (t[k]) {
        const m = TYPE_KO[k];
        return m[t[k]] || m._;
      }
    }
    return '장소';
  }

  function nearScore(t) {
    let s = 0;
    if (t.tourism || t.historic) s += 6;
    if (t.wikipedia || t.wikidata) s += 4;
    if (t.amenity && IMPORTANT_AMENITY.test(t.amenity)) s += 3;
    else if (t.amenity) s += 0.5;
    if (/^(park|garden|stadium|square)$/.test(t.leisure || '')) s += 3;
    if (t.railway === 'station' || t.public_transport === 'station') s += 3;
    if (/^(mall|department_store)$/.test(t.shop || '')) s += 2;
    else if (t.shop) s += 0.5;
    if (t.office) s += 1;
    if (t.building) s += 2;
    if (+t['building:levels'] >= 10) s += 1;
    return s;
  }

  async function overpass(query) {
    let lastErr;
    for (const url of CONFIG.overpass) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(query),
        });
        if (!res.ok) throw new Error(`지도 데이터 응답 오류 (${res.status})`);
        return await res.json();
      } catch (e) { lastErr = e; }
    }
    throw lastErr;
  }

  async function loadNearby(pos) {
    if (state.nearFetching) return;
    state.nearFetching = true;
    state.lastNearPos = { lat: pos.lat, lon: pos.lon };
    const list = document.querySelector('#nearList');
    if (!state.nearby.length) list.innerHTML = '<div class="skeleton" style="width:60%"></div><div class="skeleton"></div>';
    try {
      const r = CONFIG.nearRadius;
      const q = `[out:json][timeout:15];
        nwr(around:${r},${pos.lat},${pos.lon})[name][~"^(tourism|historic|amenity|leisure|railway|shop|office|man_made|building)$"~"."];
        out center tags 150;`;
      const data = await overpass(q);
      const seen = new Set();
      const items = (data.elements || [])
        .map((e) => {
          const t = e.tags || {};
          const c = e.type === 'node' ? { lat: e.lat, lon: e.lon } : (e.center ? { lat: e.center.lat, lon: e.center.lon } : null);
          if (!c) return null;
          if (SKIP_AMENITY.test(t.amenity || '')) return null;
          if (/^(platform|stop_position)$/.test(t.public_transport || '') || t.highway) return null;
          const name = t['name:ko'] || t.name;
          return {
            key: `o${e.type[0]}${e.id}`, name, tags: t, ...c,
            type: typeOf(t), score: nearScore(t),
            dist: distance(pos, c), bearing: bearing(pos, c),
          };
        })
        .filter((p) => p && p.dist <= r + 15)
        .filter((p) => { if (seen.has(p.name)) return false; seen.add(p.name); return true; })
        .sort((a, b) => (b.score - a.score) || (a.dist - b.dist))
        .slice(0, CONFIG.nearMax)
        .sort((a, b) => a.dist - b.dist);

      // 위키백과 문서가 연결된 장소는 요약문을 가져온다
      const wikiTitles = items
        .map((p) => (p.tags.wikipedia || '').match(/^ko:(.+)$/))
        .filter(Boolean).map((m) => m[1]);
      if (wikiTitles.length) {
        try {
          const ext = await wikiQuery({
            action: 'query', titles: wikiTitles.join('|'), redirects: '1',
            prop: 'extracts|info', inprop: 'url', exintro: '1', explaintext: '1', exsentences: '2', exlimit: 'max',
          });
          const norm2 = new Map(((ext.query && ext.query.redirects) || []).map((x) => [x.from, x.to]));
          ((ext.query && ext.query.normalized) || []).forEach((x) => norm2.set(x.from, norm2.get(x.to) || x.to));
          const byTitle = new Map(((ext.query && ext.query.pages) || []).map((p) => [p.title, p]));
          items.forEach((p) => {
            const m = (p.tags.wikipedia || '').match(/^ko:(.+)$/);
            if (!m) return;
            const pg = byTitle.get(norm2.get(m[1]) || m[1]);
            if (pg && pg.extract) { p.extract = cleanExtract(pg.extract); p.url = pg.fullurl; }
          });
        } catch (e) { console.warn(e); }
      }
      items.forEach((p) => { p.intro = nearIntro(p); });
      state.nearby = items;
      renderNearby();
    } catch (e) {
      console.error(e);
      state.lastNearPos = null;
      if (!state.nearby.length) {
        list.classList.add('empty');
        list.textContent = `주변 건물 정보를 불러오지 못했습니다: ${e.message}`;
      }
    } finally {
      state.nearFetching = false;
    }
  }

  function nearIntro(p) {
    const t = p.tags;
    const parts = [];
    const desc = t['description:ko'] || t.description;
    if (p.extract) parts.push(p.extract);
    else if (desc) parts.push(desc);
    else parts.push(`${p.name}은(는) ${p.type}입니다.`);
    const extra = [];
    if (t.religion && RELIGION_KO[t.religion]) extra.push(`${RELIGION_KO[t.religion]} 시설`);
    if (t['building:levels']) extra.push(`지상 ${t['building:levels']}층`);
    if (t.start_date) extra.push(`${t.start_date} 건립`);
    if (t.operator) extra.push(`운영: ${t.operator}`);
    if (t.opening_hours) extra.push(`운영시간: ${t.opening_hours}`);
    const addr = [t['addr:city'], t['addr:district'], t['addr:street'], t['addr:housenumber']].filter(Boolean).join(' ');
    if (addr) extra.push(`주소: ${addr}`);
    if (extra.length) parts.push(extra.join(' · '));
    return parts;
  }

  function renderNearby() {
    const list = document.querySelector('#nearList');
    if (!state.nearby.length) {
      list.classList.add('empty');
      list.textContent = `반경 ${CONFIG.nearRadius}m 안에 이름이 등록된 건물이나 장소가 없습니다.`;
      return;
    }
    list.classList.remove('empty');
    list.innerHTML = state.nearby.map((p) => {
      const link = p.url || (p.tags.website ? p.tags.website : '');
      return `
        <div class="poi near" data-key="${p.key}">
          <div class="poi-head">
            ${ARROW_SVG}
            <span class="poi-name">${esc(p.name)}</span>
            <span class="poi-meta rel"></span>
          </div>
          <div class="poi-type">${esc(p.type)} · <span class="poi-dist">${fmtDist(p.dist)}</span> · ${compassName(p.bearing)}</div>
          ${p.intro.map((x, i) => `<p class="${i ? 'poi-extra' : 'poi-desc'}">${esc(x)}</p>`).join('')}
          <div class="poi-links">${/^https?:\/\//.test(link) ? `<a class="poi-link" href="${esc(link)}" target="_blank" rel="noopener">자세히 보기 ›</a>` : ''}${naverLink(p.name, p.lat, p.lon)}</div>
        </div>`;
    }).join('');
    renderArrows();
    updateMap();
  }

  function drawTicks() {
    const g = el.compass.querySelector('.ticks');
    let s = '';
    for (let a = 0; a < 360; a += 15) {
      const long = a % 90 === 0;
      const r1 = long ? 80 : 85, r2 = 91;
      const x1 = Math.sin(toRad(a)) * r1, y1 = -Math.cos(toRad(a)) * r1;
      const x2 = Math.sin(toRad(a)) * r2, y2 = -Math.cos(toRad(a)) * r2;
      s += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
    }
    g.innerHTML = s;
  }

  /* ---------- 지도: 국내는 네이버 지도, 해외(또는 키 없음)는 OpenStreetMap(Leaflet) ---------- */
  const inKorea = (p) => p.lat > 33 && p.lat < 38.9 && p.lon > 124.5 && p.lon < 132;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.async = true;
      s.onload = resolve; s.onerror = () => reject(new Error(`load failed: ${src}`));
      document.head.appendChild(s);
    });
  }
  function loadCss(href) {
    if (document.querySelector(`link[href="${href}"]`)) return;
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.href = href;
    document.head.appendChild(l);
  }

  const ME_HTML = '<div class="mk-me"><svg viewBox="-12 -12 24 24"><circle class="dot" r="7"/><path class="arr" d="M0,-10 L7,8 L0,4 L-7,8 Z"/></svg></div>';
  const poiHtml = (p) => `<div class="mk ${p.kind}" title="${esc(p.label)}">${p.kind === 'near' ? '' : esc(p.label.slice(0, 12))}</div>`;

  // 공통 인터페이스: init(center) / setMe(pos) / setItems(items) / center(pos)
  const NaverProvider = {
    name: 'naver',
    async load() {
      if (!CONFIG.naverMapKeyId) throw new Error('no key');
      if (window.naver && window.naver.maps) return;
      // 키 인증 실패(미등록 도메인 등)는 스크립트 로드 후 이 전역 콜백으로 알려짐 → OSM으로 대체
      window.navermap_authFailure = () => {
        mapView.failedNaver = true;
        if (mapView.provider === NaverProvider) { mapView.provider = null; updateMap({ recenter: true }); }
      };
      await loadScript(`https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=${encodeURIComponent(CONFIG.naverMapKeyId)}`);
      if (!(window.naver && window.naver.maps)) throw new Error('naver not ready');
    },
    init(c) {
      const n = window.naver.maps;
      this.n = n;
      this.map = new n.Map('map', {
        center: new n.LatLng(c.lat, c.lon), zoom: 15,
        zoomControl: true, zoomControlOptions: { position: n.Position.TOP_RIGHT },
        mapDataControl: false, scaleControl: true,
      });
      this.markers = [];
    },
    setMe(pos) {
      const ll = new this.n.LatLng(pos.lat, pos.lon);
      if (!this.me) {
        this.me = new this.n.Marker({ position: ll, map: this.map, zIndex: 1000,
          icon: { content: ME_HTML, anchor: new this.n.Point(14, 14) } });
      } else this.me.setPosition(ll);
    },
    setItems(items) {
      this.markers.forEach((m) => m.setMap(null));
      this.markers = items.map((p) => {
        const m = new this.n.Marker({ position: new this.n.LatLng(p.lat, p.lon), map: this.map, title: p.label,
          icon: { content: poiHtml(p), anchor: new this.n.Point(p.kind === 'near' ? 6 : 8, p.kind === 'near' ? 6 : 8) } });
        this.n.Event.addListener(m, 'click', () => focusCard(p.key));
        return m;
      });
    },
    center(pos) { this.map.panTo(new this.n.LatLng(pos.lat, pos.lon)); },
    meNode() { return this.me && this.me.getElement && this.me.getElement(); },
  };

  const LeafletProvider = {
    name: 'osm',
    async load() {
      if (window.L) return;
      loadCss('https://unpkg.com/leaflet@1.9.4/dist/leaflet.css');
      await loadScript('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js');
    },
    init(c) {
      const L = window.L;
      this.map = L.map('map', { zoomControl: true }).setView([c.lat, c.lon], 15);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '© OpenStreetMap 기여자',
      }).addTo(this.map);
      this.layer = L.layerGroup().addTo(this.map);
    },
    setMe(pos) {
      const L = window.L;
      if (!this.me) {
        this.me = L.marker([pos.lat, pos.lon], { zIndexOffset: 1000,
          icon: L.divIcon({ html: ME_HTML, className: '', iconSize: [28, 28], iconAnchor: [14, 14] }) }).addTo(this.map);
      } else this.me.setLatLng([pos.lat, pos.lon]);
    },
    setItems(items) {
      const L = window.L;
      this.layer.clearLayers();
      items.forEach((p) => {
        L.marker([p.lat, p.lon], { title: p.label,
          icon: L.divIcon({ html: poiHtml(p), className: '', iconSize: null, iconAnchor: p.kind === 'near' ? [6, 6] : [8, 8] }) })
          .on('click', () => focusCard(p.key)).addTo(this.layer);
      });
    },
    center(pos) { this.map.panTo([pos.lat, pos.lon]); },
    meNode() { return this.me && this.me.getElement(); },
  };

  const mapView = { provider: null, loading: null, failedNaver: false };

  function mapItems() {
    return [
      ...state.pois.map((p) => ({ key: `w${p.id}`, lat: p.lat, lon: p.lon, label: p.title, kind: 'poi' })),
      ...state.nearby.map((p) => ({ key: p.key, lat: p.lat, lon: p.lon, label: p.name, kind: 'near' })),
    ].filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  }

  async function ensureMap(pos) {
    const want = inKorea(pos) && CONFIG.naverMapKeyId && !mapView.failedNaver ? NaverProvider : LeafletProvider;
    if (mapView.provider === want) return want;
    if (mapView.loading) return mapView.loading;
    mapView.loading = (async () => {
      const box = document.getElementById('map');
      try {
        await want.load();
        // 공급자 전환 시 이전 지도를 지우고 새 컨테이너에서 시작
        const fresh = document.createElement('div');
        fresh.id = 'map';
        box.replaceWith(fresh);
        want.me = null;
        want.init(pos);
        mapView.provider = want;
      } catch (e) {
        if (want === NaverProvider) { mapView.failedNaver = true; mapView.loading = null; return ensureMap(pos); }
        el.mapSrc.textContent = '지도를 불러오지 못했습니다.';
        throw e;
      } finally { mapView.loading = null; }
      el.mapSrc.textContent = want === NaverProvider
        ? '지도: 네이버 지도 (국내)'
        : (inKorea(pos) && mapView.failedNaver
          ? '지도: OpenStreetMap (네이버 지도 인증 실패로 대체 표시)'
          : '지도: OpenStreetMap');
      return want;
    })();
    return mapView.loading;
  }

  // 위치·명소가 바뀌면 지도 갱신
  async function updateMap({ recenter = false } = {}) {
    if (!state.pos) return;
    el.mapBox.hidden = false;
    let pv;
    try { pv = await ensureMap(state.pos); } catch (_) { return; }
    const first = !pv.me;
    pv.setMe(state.pos);
    pv.setItems(mapItems());
    if (first || recenter) pv.center(state.pos);
    renderMapHeading();
  }

  function renderMapHeading() {
    const pv = mapView.provider;
    const node = pv && pv.meNode && pv.meNode();
    const me = node && node.querySelector('.mk-me');
    if (!me) return;
    me.classList.toggle('no-heading', state.heading === null);
    me.style.transform = `rotate(${state.heading || 0}deg)`;
  }

  function focusCard(key) {
    const node = document.querySelector(`.poi[data-key="${CSS.escape(key)}"]`);
    if (!node) return;
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    node.classList.add('flash');
    setTimeout(() => node.classList.remove('flash'), 1500);
  }

  // 국내 장소는 네이버 지도 앱/웹에서 바로 열 수 있도록 링크 제공
  const naverLink = (name, lat, lon) => (inKorea({ lat, lon })
    ? `<a class="poi-link naver" href="https://map.naver.com/p/search/${encodeURIComponent(name)}?c=${lon},${lat},17,0,0,0,dh" target="_blank" rel="noopener">네이버 지도 ›</a>`
    : '');

  /* ---------- 시작 ---------- */
  el.start.addEventListener('click', () => {
    state.demo = false;
    startCompass();      // iOS 권한 요청은 클릭 이벤트 안에서 호출해야 함
    startGeolocation();
  });

  el.demo.addEventListener('click', () => {
    state.demo = true;
    if (state.watchId !== null) { navigator.geolocation.clearWatch(state.watchId); state.watchId = null; }
    state.lastFetchPos = null;
    state.lastNearPos = null;
    startCompass();
    if (state.heading === null) setHeading(0, true);
    updatePosition({ lat: CONFIG.demo.lat, lon: CONFIG.demo.lon, acc: null });
    setStatus(`데모: ${CONFIG.demo.name} 위치로 실행합니다.`);
    updateMap({ recenter: true });
  });

  el.recenter.addEventListener('click', () => updateMap({ recenter: true }));

  // 나침반 센서가 없는 기기(PC 등)에서 데모할 때: 나침반을 누르면 90°씩 회전
  el.compass.addEventListener('click', () => {
    if (state.headingSource === 'compass') return;
    setHeading((state.heading || 0) + 90, true);
    showHeadingHint('수동 방향 모드: 나침반을 누를 때마다 90°씩 돌아갑니다.');
  });

  drawTicks();
})();
