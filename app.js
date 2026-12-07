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
    fetching: false,
    watchId: null,
    demo: false,
  };

  const $ = (sel) => document.querySelector(sel);
  const el = {
    start: $('#startBtn'), demo: $('#demoBtn'), status: $('#status'),
    lat: $('#lat'), lon: $('#lon'), acc: $('#acc'), heading: $('#heading'),
    headingSrc: $('#headingSrc'), dial: $('#dial'), compass: $('#compass'),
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
    } else {
      recomputeGeometry();
      renderArrows();
    }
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
    state.pois.forEach((p) => {
      p.dist = distance(state.pos, p);
      p.bearing = bearing(state.pos, p);
    });
    document.querySelectorAll('.poi').forEach((node) => {
      const p = state.pois.find((x) => String(x.id) === node.dataset.id);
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
        <div class="poi" data-id="${p.id}">
          <div class="poi-head">
            ${ARROW_SVG}
            <span class="poi-name">${esc(p.title)}</span>
            <span class="poi-meta"><span class="poi-dist">${fmtDist(p.dist)}</span> · ${compassName(p.bearing)}</span>
          </div>
          <p class="poi-desc">${esc(p.extract || p.description || '안내 정보가 없습니다.')}</p>
          <a class="poi-link" href="${esc(p.url)}" target="_blank" rel="noopener">자세히 보기 ›</a>
        </div>`).join('');
    }
    renderArrows();
  }

  // 각 명소 옆 화살표: 휴대폰이 향한 방향 기준 상대 방향(방향 정보가 없으면 북쪽 기준)
  function renderArrows() {
    const h = state.heading || 0;
    document.querySelectorAll('.poi').forEach((node) => {
      const p = state.pois.find((x) => String(x.id) === node.dataset.id);
      if (!p) return;
      node.querySelector('.arrow').style.transform = `rotate(${norm(p.bearing - h)}deg)`;
    });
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
    startCompass();
    if (state.heading === null) setHeading(0, true);
    updatePosition({ lat: CONFIG.demo.lat, lon: CONFIG.demo.lon, acc: null });
    setStatus(`데모: ${CONFIG.demo.name} 위치로 실행합니다.`);
  });

  // 나침반 센서가 없는 기기(PC 등)에서 데모할 때: 나침반을 누르면 90°씩 회전
  el.compass.addEventListener('click', () => {
    if (state.headingSource === 'compass') return;
    setHeading((state.heading || 0) + 90, true);
    showHeadingHint('수동 방향 모드: 나침반을 누를 때마다 90°씩 돌아갑니다.');
  });

  drawTicks();
})();
