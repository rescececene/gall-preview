/*
 * 갤 미리보기 (gall-preview) - Chrome extension for DCinside gallery lists
 * Copyright (C) 2026 rescececene
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, version 3.
 * This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without
 * even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU
 * General Public License for more details. You should have received a copy of the GNU General
 * Public License along with this program (file LICENSE). If not, see <https://www.gnu.org/licenses/>.
 *
 * Additional terms under section 7 of the License apply (the origin must not be misrepresented,
 * modified versions must be marked as such, no liability for third-party versions): see the file
 * 오픈소스_안내.txt . Official releases: https://github.com/rescececene/gall-preview/releases
 * SPDX-License-Identifier: GPL-3.0-only
 */
/* 갤 미리보기 — 디시 갤러리 글 목록에서 댓글 미리 보기 + 자동 새로고침
   - 댓글: 디시가 글 화면에서 쓰는 댓글 주소(/board/comment/)를 그대로 부름. 한 번에 하나씩, 사이를 두고.
   - 새로고침: 지금 보고 있는 목록 주소를 다시 받아 새 글만 맨 위에 끼워 넣음. 실패하면 간격을 늘려 쉼. */
(() => {
  'use strict';
  if (window.__dcpLoaded) return;
  window.__dcpLoaded = true;

  const ROW = 'tr.ub-content[data-no]';
  if (!document.querySelector(ROW)) { document.documentElement.classList.remove('dcp-app-early'); return; } // 글 목록이 없는 화면

  const IS_LIST = /\/board\/lists/.test(location.pathname);
  const GALL = new URLSearchParams(location.search).get('id') || '';
  const GTYPE = location.pathname.startsWith('/mgallery') ? 'M' : location.pathname.startsWith('/mini') ? 'MI' : 'G';
  const GAP = 450;          // 댓글 요청 사이 최소 간격(ms)
  const CACHE_MS = 60000;   // 같은 글 댓글을 다시 안 받는 시간
  const MAX_ROWS = 200;     // 목록에 쌓아 둘 글 수
  const MIN_SEC = 10;       // 자동 새로고침 가장 짧은 간격(초)

  // ---------------------------------------------------------------- 설정
  const DEF = { preview: 'hover', lines: 3, auto: true, sec: 10, dark: false, size: 'm', accent: '#5b6cff', skin: 'soft', sync: false,
                body: true, write: true, cmtColor: true, newMark: true, page: false, wide: false, heat: true, intro: false, noad: false, app: true, rail: true, peek: true,
                appLight: false, peekSec: 10, liveCmt: true, seen: true, pulse: true, freshMark: true, gifPlay: true, vidAuto: true, keys: true, liveOn: false, liveUrl: '', liveSide: 'right', dockFlow: true, follow: false, followSec: 10, alarm: true, followVid: true, writeDark: true, writeSkin: true, listW: 0, liveListW: 0, liveReadW: 0, cmtSort: 'D', wrAuto: true };
  const SKIN_AC = { soft: '#5b6cff', dc: '#3b4890', talk: '#fee500', win: '#000080' }; // 모양을 바꾸면 그 모양의 기본 색으로
  const S = { ...DEF };
  const store = (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) || null;
  const save = () => { try { if (store) store.set({ dcp: { ...S } }); } catch (e) { /* 확장이 새 판으로 바뀐 직후의 옛 화면 */ } };
  const NARROW_W = 1180;        // 이보다 좁은 창에서는 새 화면의 왼쪽 갤러리 칸을 저절로 접음 (읽기 창이 너무 좁아지지 않게)
  let railNarrowOpen = false;   // 좁은 창에서 내가 화살표로 펼쳐 둔 상태 (창이 넓어졌다 다시 좁아지면 처음으로)
  const railSlim = () => (innerWidth < NARROW_W ? !railNarrowOpen : !S.rail);

  // ---------------------------------------------------------------- 작은 도구
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const rows = () => [...document.querySelectorAll(ROW)];
  const isNormal = (r) => r.dataset.type !== 'icon_notice' && /^\d+$/.test((r.querySelector('.gall_num')?.textContent || '').trim());
  const cmtCount = (r) => {
    const m = (r.querySelector('.reply_num')?.textContent || '').match(/\d+/);
    return m ? +m[0] : 0;
  };
  const titleLink = (r) => r.querySelector('td.gall_tit a:not(.reply_numbox)');
  const textOn = (hex) => { // 색 위에 올릴 글자색
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return '#fff';
    const n = parseInt(m[1], 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return (r * 299 + g * 587 + b * 114) / 1000 > 165 ? '#1b1d24' : '#fff';
  };

  // ---------------------------------------------------------------- 댓글 받기
  let token = document.getElementById('e_s_n_o')?.value || '';
  const cache = new Map();   // 글 번호 -> { at, cnt, data } 또는 { promise }
  const queue = [];
  let pumping = false, lastReq = 0, pausedUntil = 0;
  const FAST_MAX = 4;       // 직접 연 글(fast)은 1초에 요청 네 번까지 간격 없이 보냄 (글 화면 + 댓글 = 글 두 개 몫)
  const sentAt = [];        // 최근 1초 동안 요청을 보낸 시각
  let pumpWake = null;      // 간격을 기다리는 중이면, 깨우는 함수
  const wakePump = () => { if (pumpWake) pumpWake(); };

  // 댓글 정렬: 디시 글 화면의 등록순(D) · 최신순(N) · 답글순(R)과 같은 값을 댓글 주소에 같이 보냄 (새 화면에서 고른 것만 · 등록순은 원래대로 빈 값)
  const cmtSortNow = () => (S.app && IS_LIST && /^[NR]$/.test(S.cmtSort) ? S.cmtSort : '');
  // 받은 차례가 고른 차례와 다르면(서버가 안 바꿔 줬으면) 댓글 묶음(댓글 + 그 답글)의 차례만 여기서 바꿈
  const orderThreads = (list, sort) => {
    if (!sort) return list;
    const th = [];
    for (const c of list) { if (+c.depth > 0 && th.length) th[th.length - 1].push(c); else th.push([c]); }
    const key = sort === 'N' ? (t) => +t[0].no || 0 : (t) => t.length - 1; // 최신순 = 댓글 번호가 큰 것부터 · 답글순 = 답글이 많은 것부터
    if (th.every((t, i) => !i || key(th[i - 1]) >= key(t))) return list;
    return th.map((t, i) => [t, i]).sort((a, b) => key(b[0]) - key(a[0]) || a[1] - b[1]).flatMap((x) => x[0]);
  };

  async function fetchComments(no, page) {
    const sort = cmtSortNow();
    const body = new URLSearchParams({
      id: GALL, no, cmt_id: GALL, cmt_no: no, e_s_n_o: token, comment_page: page || 1,
      sort, prevCnt: '', board_type: '', _GALLTYPE_: GTYPE,
    });
    const r = await fetch(location.origin + '/board/comment/', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body,
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const t = await r.text();
    const j = t ? JSON.parse(t) : {};
    const list = (j.comments || []).filter((c) => c
      && !String(c.memo || '').includes('comment_dory')
      && (c.is_delete == null || String(c.is_delete) === '0')
      && c.del_yn !== 'Y');
    const pages = Math.max(1, ...[...String(j.pagination || '').matchAll(/viewComments\((\d+)/g)].map((m) => +m[1])); // 댓글이 여러 쪽일 때 디시가 주는 쪽 번호 줄에서 마지막 쪽
    return { list: orderThreads(list, sort), total: +j.total_cnt || list.length, pages };
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    while (queue.length) {
      const now = Date.now();
      while (sentAt.length && now - sentAt[0] > 1000) sentAt.shift();
      const fast = !!queue[0].fast && sentAt.length < FAST_MAX; // 방금 직접 연 글: 간격을 안 둠
      const wait = Math.max(fast ? 0 : lastReq + GAP, pausedUntil) - now;
      if (wait > 0) { // 기다리는 사이에 직접 연 글이 맨 앞에 서면 바로 깨어나 다시 따짐
        await new Promise((ok) => { const t = setTimeout(ok, wait); pumpWake = () => { clearTimeout(t); ok(); }; });
        pumpWake = null;
        continue;
      }
      const job = queue.shift();
      if (!job) break; // 기다리는 사이에 설정이 바뀌어 줄이 비워진 경우
      lastReq = Date.now();
      sentAt.push(lastReq);
      const done = (async () => {
        try {
          job.ok(await (job.run ? job.run() : fetchComments(job.no)));
        } catch (e) {
          if (!e || !e.soft) pausedUntil = Date.now() + 60000; // 막히면 1분 쉼 (글 구조를 못 찾은 것은 막힌 게 아님)
          job.fail(e);
        }
      })();
      if (!fast) await done; // 직접 연 글의 요청(글 화면 · 댓글)은 앞 것이 끝나길 기다리지 않고 같이 보냄
    }
    pumping = false;
  }

  function getComments(no, cnt, urgent, fast) { // fast = 읽기 창에서 직접 연 글 (간격을 기다리지 않음)
    const c = cache.get(no);
    if (c && c.promise) {
      if (urgent) { // 기다리는 줄 맨 앞으로
        const i = queue.findIndex((q) => q.no === no);
        if (i > 0) queue.unshift(queue.splice(i, 1)[0]);
        if (fast && i >= 0) { queue[0].fast = true; wakePump(); }
      }
      return c.promise;
    }
    if (c && c.cnt === cnt && Date.now() - c.at < CACHE_MS) return Promise.resolve(c.data);
    const promise = new Promise((ok, fail) => {
      queue[urgent ? 'unshift' : 'push']({ no, ok, fail, fast: !!fast });
      if (fast) wakePump();
    }).then((data) => {
      cache.set(no, { at: Date.now(), cnt, data });
      return data;
    }, (e) => {
      cache.delete(no);
      throw e;
    });
    cache.set(no, { promise });
    pump();
    return promise;
  }

  // ---------------------------------------------------------------- 글 내용 · 짤 받기 (그 글 화면을 한 번 읽어 본문만 추림)
  const DC_HOST = /^(https?:)?\/\/([a-z0-9-]+\.)*dcinside\.(com|co\.kr)\//i; // 디시 서버 주소만 (이름 끝이 정확히 dcinside.com · dcinside.co.kr)
  const httpsOf = (u) => (u.startsWith('//') ? 'https:' + u : u.replace(/^http:/i, 'https:'));
  const BLOCKS = new Set(['P', 'DIV', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'TR', 'TABLE', 'SECTION', 'ARTICLE', 'PRE']);

  const isMovie = (u) => /\/board\/movie\//.test(u || '') && (DC_HOST.test(u || '') || sameSite(u || '')); // 디시 영상 플레이어 주소
  const POLL_OK = (u) => /^(https:)?\/\/([a-z0-9-]+\.)*dcinside\.(com|co\.kr)\//i.test(u || ''); // 투표 틀은 디시 서버 주소(https)일 때만
  const VID_OK = (u) => /^(https?:)?\/\/(www\.)?youtube(-nocookie)?\.com\/embed\/[\w-]{6,}/i.test(u || '') || isMovie(u);
  // 디시 영상 플레이어는 자기 높이를 바깥 글 화면의 틀(id=movieIcon번호)에 맞춰 넣는데, 여기에는 그 틀이 없어서 아래쪽(조작 줄 · 설명)이 잘렸음
  // → 플레이어가 다 뜨면 직접 높이를 재서 칸을 맞추고, 플레이어가 커지거나 줄면 따라감. (같은 디시 주소일 때만 잴 수 있음 — 못 재면 16:9 그대로)
  function fitMovie(f) {
    f.addEventListener('load', () => {
      let doc = null;
      try { doc = f.contentDocument; } catch (e) { doc = null; }
      const box = doc && (doc.getElementById('dcmv-wrap') || doc.body);
      if (!box) return;
      const fit = () => {
        const h = Math.ceil(box.offsetHeight || 0);
        if (h > 60 && f.isConnected) { f.style.aspectRatio = 'auto'; f.style.height = (h + 4) + 'px'; }
      };
      try { new doc.defaultView.ResizeObserver(fit).observe(box); } catch (e) { /* 못 지켜봐도 처음 한 번은 맞춤 */ }
      doc.addEventListener('loadedmetadata', fit, true);
      fit();
    });
  }
  const ytState = new WeakMap(); // 유튜브 칸 -> 재생 상태 (1 재생 중 · 3 불러오는 중 · 0 끝 · 2 멈춤)
  const ytMuted = new WeakMap(); // 유튜브 칸 -> 소리를 꺼 둔 상태인지
  function ytWatch(f) { // 유튜브 플레이어에게 재생 상태를 알려 달라고 말을 걺 (대답이 올 때까지 몇 번)
    let tries = 0;
    const ask = () => {
      if (!f.isConnected || ytState.has(f) || tries++ > 8) return;
      try {
        f.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), '*');
        f.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'addEventListener', args: ['onStateChange'], id: 1, channel: 'widget' }), '*');
      } catch (e) { /* 아직 안 떴으면 다음에 */ }
      setTimeout(ask, 700);
    };
    f.addEventListener('load', () => { tries = 0; ask(); });
  }
  addEventListener('message', (e) => { // 유튜브 플레이어가 보내는 상태만 받음
    if (e.origin !== 'https://www.youtube.com' && e.origin !== 'https://www.youtube-nocookie.com') return;
    let d = e.data, frames = [];
    try { if (typeof d === 'string') d = JSON.parse(d); } catch (err) { return; }
    if (!d || typeof d !== 'object') return;
    const info = d.info && typeof d.info === 'object' ? d.info : null;
    const st = d.event === 'onStateChange' ? d.info : (info ? info.playerState : undefined);
    const muted = info && typeof info.muted === 'boolean' ? info.muted : null;
    if (typeof st !== 'number' && muted === null) return;
    try { frames = root.querySelectorAll('iframe.dcp-vid'); } catch (err) { return; }
    for (const f of frames) {
      if (f.contentWindow !== e.source) continue;
      if (typeof st === 'number') ytState.set(f, st);
      if (muted !== null) ytMuted.set(f, muted);
    }
  });
  function makeVid(u, play, w, h) { // 영상 칸 (주소 확인은 부르는 쪽에서) · play = 유튜브를 소리 없이 바로 재생 · w,h = 글에 있던 원래 크기
    const f = el('iframe', 'dcp-vid');
    f.setAttribute('scrolling', 'no');                         // 칸 안에 스크롤 막대가 생기지 않게
    if (isMovie(u)) fitMovie(f);                                // 디시 영상: 플레이어 높이에 맞춤
    else if (w && h) { f.style.aspectRatio = w + ' / ' + h; f.style.width = 'min(100%, ' + Math.max(320, Math.min(720, +w)) + 'px)'; }
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups');
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.allowFullscreen = true;
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    let src = httpsOf(u);
    if (play && /youtube/i.test(src) && !/[?&]autoplay=/.test(src)) { src += (src.includes('?') ? '&' : '?') + 'autoplay=1&mute=1'; f.dataset.auto = '1'; } // 소리 없이 저절로 틂
    if (/youtube/i.test(src)) { if (!/[?&]enablejsapi=/.test(src)) src += (src.includes('?') ? '&' : '?') + 'enablejsapi=1'; ytWatch(f); } // 재생 상태를 알 수 있게
    f.src = src;
    return f;
  }
  function vidClick(e) { // '영상 보기'를 누르면 그 자리에 영상 칸을 넣음 (주소는 여기서 한 번 더 확인)
    const b = e.target instanceof Element ? e.target.closest('.dcp-vidbtn') : null;
    if (!b) return;
    const u = b.dataset.src || '';
    if (!VID_OK(u)) return;
    e.preventDefault();
    e.stopPropagation();
    b.replaceWith(makeVid(u, true, b.dataset.w, b.dataset.h));
  }
  function picError(e) { // 못 불러온 짤 · 움짤 처리 (복사해 쓴 것에도 통하게 한곳에서 받음)
    const t = e.target;
    if (t instanceof Element && t.matches('img.dcp-ogpic')) { t.remove(); return; } // 링크 카드의 작은 그림은 못 불러오면 그냥 뺌 (빈 칸 표시가 대신 보임)
    if (!(t instanceof Element) || !t.matches('img.dcp-pic, video.dcp-pic, img.dcp-con')) return;
    if (t.classList.contains('dcp-con')) { t.replaceWith('[디시콘]'); return; }
    let all = [];
    try { all = JSON.parse(t.dataset.all || '[]').filter((u) => DC_HOST.test(u)); } catch (err) { all = []; }
    const at = +(t.dataset.at || 0) + 1;
    if (at < all.length) { t.dataset.at = String(at); t.src = all[at]; return; }           // 같은 방식으로 다음 주소
    if (t.tagName === 'VIDEO' && all.length) {                                                // 영상으로는 안 됨 → 움직이는 그림으로
      const img = el('img', 'dcp-pic');
      img.alt = '움짤';
      img.referrerPolicy = 'no-referrer-when-downgrade';
      img.dataset.all = JSON.stringify(all);
      img.dataset.at = '0';
      if (t.dataset.poster) img.dataset.poster = t.dataset.poster;
      img.src = all[0];
      t.replaceWith(img);
      return;
    }
    if (t.dataset.poster && DC_HOST.test(t.dataset.poster) && t.src !== t.dataset.poster) { const ps = t.dataset.poster; delete t.dataset.poster; t.dataset.all = '[]'; t.src = ps; return; } // 멈춘 그림이라도
    t.replaceWith(t.dataset.all ? '[움짤을 못 불러왔어요]' : '[짤을 못 불러왔어요]');
  }
  document.addEventListener('click', vidClick);
  document.addEventListener('error', picError, true);

  // ── 글 본문의 색 · 양식: 글쓴이가 넣은 것 가운데 아래 것만 골라 표시(data-*)로 옮겨 두고, 보여 줄 때 바탕에 맞춰 입힘 (그 밖의 꾸밈 · 프로그램은 버림)
  let colorCtx = null;
  const hexOf = (v) => { // 색 값(이름 · #abc · rgb() 등) → '#rrggbb' (모르는 값 · 거의 투명한 색이면 '')
    v = String(v || '').trim();
    if (!v || v.length > 64 || /^(inherit|initial|unset|revert|currentcolor|transparent|windowtext|-webkit-)/i.test(v)) return '';
    try {
      if (!colorCtx) colorCtx = document.createElement('canvas').getContext('2d');
      colorCtx.fillStyle = '#010203'; colorCtx.fillStyle = v;
      let out = colorCtx.fillStyle;
      if (out === '#010203') { colorCtx.fillStyle = '#030201'; colorCtx.fillStyle = v; out = colorCtx.fillStyle; if (out === '#030201') return ''; }
      if (/^#[0-9a-f]{6}$/.test(out)) return out;
      const m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(out);
      return m && +m[4] >= 0.5 ? '#' + [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, '0')).join('') : '';
    } catch (e) { return ''; }
  };
  const sizeOf = (css, attr) => { // 글자 크기 → 'a배수'(디시 본문 기본 13px 에 대한 배수) 또는 'e배수'(둘레 글자에 대한 배수) · 없으면 ''
    const KEY = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 }, FONT = [0, 10, 13, 16, 18, 24, 32, 48];
    const fit = (kind, r) => (r > 0 && isFinite(r) ? kind + (Math.round(Math.min(3.2, Math.max(0.7, r)) * 100) / 100) : '');
    const v = String(css || '').trim().toLowerCase(), a = String(attr || '').trim();
    let m;
    if ((m = /^([\d.]+)px$/.exec(v))) return fit('a', +m[1] / 13);
    if ((m = /^([\d.]+)pt$/.exec(v))) return fit('a', +m[1] * 4 / 3 / 13);
    if (KEY[v]) return fit('a', KEY[v] / 13);
    if ((m = /^([\d.]+)r?em$/.exec(v))) return fit('e', +m[1]);
    if ((m = /^([\d.]+)%$/.exec(v))) return fit('e', +m[1] / 100);
    if (v === 'smaller') return 'e0.83';
    if (v === 'larger') return 'e1.2';
    if ((m = /^([+-])([1-7])$/.exec(a))) return fit('e', Math.pow(1.2, (m[1] === '+' ? 1 : -1) * +m[2]));
    if (/^[1-7]$/.test(a)) return fit('a', FONT[+a] / 13);
    return '';
  };
  const HEAD_FS = { H1: 'e2', H2: 'e1.5', H3: 'e1.17', H5: 'e0.83', H6: 'e0.75' };
  const fmtOf = (n, tag) => { // 이 칸에 글쓴이가 넣은 색 · 양식 (없으면 빈 것)
    const st = n.style, f = {};
    let v;
    if ((v = hexOf(st.color || (tag === 'FONT' ? n.getAttribute('color') : '')))) f.c = v;
    if ((v = hexOf(st.backgroundColor || n.getAttribute('bgcolor')))) f.bg = v;
    if ((v = sizeOf(st.fontSize, tag === 'FONT' ? n.getAttribute('size') : '') || HEAD_FS[tag])) f.fs = v;
    const w = String(st.fontWeight || '');
    if (tag === 'B' || tag === 'STRONG' || tag === 'TH' || /^H[1-6]$/.test(tag) || w === 'bold' || w === 'bolder' || +w >= 600) f.b = '1';
    else if (w === 'normal' || w === 'lighter' || (+w > 0 && +w <= 500)) f.b = '0';
    if (tag === 'I' || tag === 'EM' || st.fontStyle === 'italic' || st.fontStyle === 'oblique') f.i = '1';
    const td = String(st.textDecorationLine || st.textDecoration || '');
    const u = (tag === 'U' || tag === 'INS' || /underline/.test(td) ? 'u' : '') + (tag === 'S' || tag === 'STRIKE' || tag === 'DEL' || /line-through/.test(td) ? 's' : '');
    if (u) f.u = u;
    const al = tag === 'CENTER' ? 'center' : String(st.textAlign || n.getAttribute('align') || '').toLowerCase();
    if (/^(center|right|left|justify)$/.test(al)) f.al = al;
    if (tag === 'A') { // 링크: http(s) 주소만 (프로그램을 돌리는 주소는 버림)
      try { const h = new URL(n.getAttribute('href') || '', location.href); if (/^https?:$/.test(h.protocol)) f.href = h.href; } catch (e) { /* 주소가 아니면 글자로만 */ }
    }
    return f;
  };
  const rgbOfHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const lumOf = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const conOf = (a, b) => { const x = lumOf(a), y = lumOf(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hslOf = ([r, g, b]) => {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    if (!d) return [0, 0, l];
    const sat = d / (1 - Math.abs(2 * l - 1));
    const h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, sat, l];
  };
  const rgbOfHsl = ([h, sat, l]) => {
    const c = (1 - Math.abs(2 * l - 1)) * sat, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    const t = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return t.map((k) => Math.round((k + m) * 255));
  };
  const DARK_BG = [49, 51, 56];
  const onDark = (hex) => { // 흰 바탕에 맞춰 고른 글자 색을 어두운 바탕용으로: 밝기를 뒤집고(검정 → 흰색 · 흰색 → 바탕색), 원래만큼 또렷하지 않으면 조금씩 밝힘
    const rgb = rgbOfHex(hex), [h, sat, l] = hslOf(rgb);
    const want = Math.min(4.5, conOf(rgb, [255, 255, 255])); // 원래 흰 바탕에서 또렷했던 만큼만 (일부러 숨긴 흰 글씨는 그대로 숨김)
    let L = 0.2 + 0.75 * (1 - l), out = rgbOfHsl([h, sat, L]);
    for (let i = 0; i < 16 && L < 0.97 && conOf(out, DARK_BG) < want; i++) { L = Math.min(0.97, L + 0.05); out = rgbOfHsl([h, sat, L]); }
    return 'rgb(' + out.join(', ') + ')';
  };
  function paintPost(box, tone) { // 받아 둔 글에 적어 둔 표시(data-*)를 지금 바탕에 맞는 모양으로 입힘 (바탕이 바뀌면 다시 불러도 됨)
    const dark = tone === 'dark', HEX = /^#[0-9a-f]{6}$/;
    for (const e of box.querySelectorAll('[data-bg]')) { // 바탕색(형광펜 등): 흰색에 가까운 것은 '바탕 없음'으로 봄 — 긁어 붙인 글에 흔함
      const hex = e.dataset.bg, hsl = HEX.test(hex) ? hslOf(rgbOfHex(hex)) : null;
      const keep = !!hsl && !(hsl[2] > 0.92 && hsl[1] < 0.35);
      e.style.backgroundColor = keep ? hex : '';
      if (keep) { e.dataset.bgOn = '1'; e.style.color = lumOf(rgbOfHex(hex)) > 0.4 ? '#1b1d24' : '#ffffff'; } // 그 위의 글자는 디시에서처럼 (밝은 바탕 → 어두운 글자)
      else { delete e.dataset.bgOn; e.style.color = ''; }
    }
    for (const e of box.querySelectorAll('[data-c]')) {
      const hex = e.dataset.c;
      if (!HEX.test(hex)) continue;
      e.style.color = !dark || e.closest('[data-bg-on]') ? hex : onDark(hex); // 바탕색이 깔린 곳은 원래 색 그대로
    }
    for (const e of box.querySelectorAll('[data-fs]')) {
      const m = /^([ae])(\d(?:\.\d{1,2})?)$/.exec(e.dataset.fs);
      if (m) e.style.fontSize = m[1] === 'a' ? 'calc(var(--dcp-fs, 16px) * ' + m[2] + ')' : m[2] + 'em';
    }
    for (const e of box.querySelectorAll('[data-b]')) e.style.fontWeight = e.dataset.b === '1' ? '700' : '400';
    for (const e of box.querySelectorAll('[data-i]')) e.style.fontStyle = 'italic';
    for (const e of box.querySelectorAll('[data-u]')) e.style.textDecoration = ((e.dataset.u.includes('u') ? 'underline ' : '') + (e.dataset.u.includes('s') ? 'line-through' : '')).trim();
    for (const e of box.querySelectorAll('[data-al]')) if (/^(center|right|left|justify)$/.test(e.dataset.al)) e.style.textAlign = e.dataset.al;
    for (const e of box.querySelectorAll('div.dcp-og[data-href]')) { // 링크 카드: 카드 전체가 새 탭으로 여는 링크
      let ok = false;
      try { ok = /^https?:$/.test(new URL(e.dataset.href).protocol); } catch (err) { ok = false; }
      if (!ok) continue;
      const a = el('a', 'dcp-og');
      a.href = e.dataset.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = e.dataset.href;
      a.append(...e.childNodes);
      e.replaceWith(a);
    }
    for (const e of box.querySelectorAll('span[data-href]')) { // 링크는 새 탭으로
      let ok = false;
      try { ok = /^https?:$/.test(new URL(e.dataset.href).protocol); } catch (err) { ok = false; }
      if (!ok) continue;
      const a = el('a', 'dcp-a');
      a.href = e.dataset.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      for (const k of Object.keys(e.dataset)) a.dataset[k] = e.dataset[k];
      a.style.cssText = e.style.cssText;
      a.append(...e.childNodes);
      e.replaceWith(a);
    }
  }

  function bodyInto(target, src) {
    let pics = 0, vids = 0, chars = 0, cut = false;
    const pic = (url, into) => {
      if (!DC_HOST.test(url || '')) return false;
      if (++pics > 12) { cut = true; return true; }
      const img = el('img', 'dcp-pic');
      img.src = httpsOf(url);
      img.alt = '짤';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer-when-downgrade';
      img.addEventListener('error', () => img.replaceWith('[짤을 못 불러왔어요]'));
      into.append(img);
      return true;
    };
    const ogCard = (n, into) => { // 디시의 링크 카드(a.og-wrap: 그림 · 제목 · 설명 · 주소) → 같은 짜임으로 옮김 (카드 모양은 새 화면에서 입힘)
      const txt = (q) => (n.querySelector(q)?.textContent || '').replace(/\s+/g, ' ').trim();
      const title = [txt('.og-tit'), txt('.og-gallname')].filter(Boolean).join(' '), desc = txt('.og-txt'), link = txt('.og-lnk');
      if (!title && !desc && !link) return false;
      const card = el('div', 'dcp-og'), thumb = el('div', 'dcp-ogi'), info = el('div', 'dcp-ogt');
      try { const h = new URL(n.getAttribute('href') || '', location.href); if (/^https?:$/.test(h.protocol)) card.dataset.href = h.href; } catch (e) { /* 주소가 아니면 카드만 보임 */ }
      const im = n.querySelector('img');
      const url = im ? [im.getAttribute('data-original'), im.getAttribute('data-src'), im.getAttribute('src')].find((u) => DC_HOST.test(u || '')) : '';
      if (url) { const g = el('img', 'dcp-pic dcp-ogpic'); g.src = httpsOf(url); g.alt = ''; g.loading = 'lazy'; g.referrerPolicy = 'no-referrer-when-downgrade'; thumb.append(g); }
      if (title) info.append(el('div', 'dcp-ogh', title));
      if (desc) info.append(el('div', 'dcp-ogd', desc));
      if (link) info.append(el('div', 'dcp-ogl', link));
      chars += (title + desc + link).length;
      card.append(thumb, info);
      into.append(card);
      return true;
    };
    const walk = (node, into) => {
      for (const n of node.childNodes) {
        if (cut) return;
        if (n.nodeType === 3) {
          const t = n.nodeValue.replace(/\s+/g, ' ');
          if (!t.trim()) { // 빈칸뿐인 조각: 낱말 칸과 낱말 칸 사이의 띄어쓰기는 살림 (안 그러면 색이 다른 낱말끼리 붙어 버림)
            const lc = into.lastChild;
            if (lc && !(lc.nodeType === 1 && (lc.tagName === 'DIV' || lc.tagName === 'BR')) && !(lc.nodeType === 3 && /\s$/.test(lc.nodeValue))) into.append(' ');
            continue;
          }
          chars += t.length;
          if (chars > 3000) { into.append(t.slice(0, 200) + ' …'); cut = true; return; }
          into.append(t);
          continue;
        }
        if (n.nodeType !== 1) continue;
        const tag = n.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
        if (tag === 'BR') { into.append(document.createElement('br')); continue; }
        if (tag === 'A' && n.classList.contains('og-wrap') && ogCard(n, into)) continue;
        if (tag === 'IMG') {
          const url = [n.getAttribute('data-original'), n.getAttribute('data-src'), n.getAttribute('src')].find((u) => DC_HOST.test(u || ''));
          if (url) pic(url, into);
          continue;
        }
        if (tag === 'VIDEO') {
          // 디시 움짤은 영상 형식. 칸 안에 주소가 여러 개(영상 · 원본 그림 등) 들어 있어서, 디시 서버 주소만 모아 차례로 시도함
          //  → 영상으로 재생이 안 되면 다음 주소, 다 안 되면 움직이는 그림으로, 그것도 안 되면 멈춘 그림(poster) 순서 (picError 가 이어 감)
          const poster = n.getAttribute('poster');
          const cands = [...new Set([...[...n.querySelectorAll('source')].map((x) => x.getAttribute('src')), n.getAttribute('src'), n.getAttribute('data-src'), n.getAttribute('data-original')]
            .filter((u) => DC_HOST.test(u || '')).map(httpsOf))];
          if (cands.length && ++pics <= 12) {
            const v = el('video', 'dcp-pic');
            v.dataset.all = JSON.stringify(cands);
            v.dataset.at = '0';
            if (DC_HOST.test(poster || '')) v.dataset.poster = httpsOf(poster);
            v.muted = true; v.loop = true; v.playsInline = true; v.controls = false; v.preload = 'none';
            v.setAttribute('muted', '');
            // 주소(src) · 멈춘 그림(poster) · 자동 재생은 여기서 안 붙임: 이것은 받아 두는 원본이라 화면에 안 나오는데, 붙여 두면 안 보이는 채로 받아지고 계속 재생됨 → 화면에 쓸 사본을 만들 때(clonePost) 붙임
            into.append(v);
          } else if (!(poster && pic(poster, into))) into.append('[움짤]');
          continue;
        }
        if (tag === 'IFRAME' || tag === 'EMBED' || tag === 'OBJECT') {
          // 영상은 바로 틀지 않고 '영상 보기' 버튼으로 둠 → 누를 때에만 그 자리에 불러옴 (유튜브 · 디시 영상 주소만)
          const u = n.getAttribute('src') || n.getAttribute('data-src') || n.getAttribute('data') || '';
          const pollFr = tag === 'IFRAME' && (n.getAttribute('name') === 'pollFrame' || n.getAttribute('id') === 'pollFrame'); // 글 속 투표 (저장본으로 확인한 진짜 모양: iframe#pollFrame · 주소 /board/poll/vote?no=N)
          if (tag === 'IFRAME' && (pollFr || /(^|\s)dc-ai-poll(\s|$)/.test(n.getAttribute('class') || '') || n.getAttribute('name') === 'pollIcon')) {
            // 글 속 투표: 자리만 표시해 두고, 읽기 창에서 열 때 그 자리에 디시 투표 틀을 불러옴 (미리보기 · 새 글 칸에서는 글자만)
            const ph = el('div', 'dcp-poll', '[투표]');
            let pu = '';
            try { pu = u ? new URL(u, location.href).href : ''; } catch (e) { pu = ''; }
            if (pollFr && !target.querySelector('.dcp-poll[data-src]') && (!pu || POLL_OK(pu) || sameSite(pu))) { ph.dataset.src = pu || 'frame'; ph.dataset.kind = 'frame'; } // 이 갤러리와 같은 디시 주소의 투표 틀 (주소는 표시로만 적어 둠 — 불러오는 것은 그 글 화면)
            else if (POLL_OK(u) && !target.querySelector('.dcp-poll[data-src]')) {
              ph.dataset.src = httpsOf(u);
              const ph0 = parseInt(n.getAttribute('height') || '', 10);
              if (ph0 > 0) ph.dataset.h = String(Math.min(1200, ph0));
            }
            into.append(ph);
            continue;
          }
          if (VID_OK(u) && ++vids <= 4) {
            const b = el('button', 'dcp-vidbtn', '▶ 영상 보기');
            b.type = 'button';
            b.dataset.src = u;
            const vw = parseInt(n.getAttribute('width') || '', 10), vh = parseInt(n.getAttribute('height') || '', 10);
            if (vw > 50 && vh > 50 && vw / vh > 0.4 && vw / vh < 4) { b.dataset.w = vw; b.dataset.h = vh; }
            b.append(el('small', null, /youtube/i.test(u) ? '유튜브' : '디시 영상'));
            into.append(b);
          } else into.append('[영상]');
          continue;
        }
        const f = fmtOf(n, tag), blk = BLOCKS.has(tag) || tag === 'CENTER';
        if (blk || Object.keys(f).length) { // 줄 단위 칸이거나 글쓴이가 색 · 양식을 넣은 칸 → 표시만 옮겨 둠 (모양은 보여 줄 때 paintPost 가 입힘)
          const d = el(blk ? 'div' : 'span');
          for (const k of Object.keys(f)) if (blk || k !== 'al') d.dataset[k] = f[k];
          walk(n, d);
          if (d.childNodes.length) into.append(d);
          continue;
        }
        walk(n, into);
      }
    };
    walk(src, target);
    if (cut) target.append(el('div', 'dcp-more', '… 뒤쪽은 글을 열어서 보세요'));
    if (!target.childNodes.length) target.append(el('div', 'dcp-more', '글자 · 짤이 없는 글이에요'));
  }

  async function fetchView(url) { // 글 화면을 한 번 받아 옴
    if (!sameSite(url)) { const e = new Error('other site'); e.soft = true; throw e; }
    const r = await fetch(url, { credentials: 'same-origin' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return new DOMParser().parseFromString(await r.text(), 'text/html');
  }
  async function fetchPost(url) { return postFromDoc(await fetchView(url)); }
  function postFromDoc(doc) {
    const src = doc.querySelector('.write_div') || doc.querySelector('.writing_view_box');
    if (!src) { const e = new Error('no body'); e.soft = true; throw e; }
    const box = el('div');
    bodyInto(box, src);
    box.dataset.up = (doc.querySelector('.up_num')?.textContent || '').trim();
    box.dataset.down = (doc.querySelector('.down_num')?.textContent || '').trim();
    box.dataset.upfix = (doc.querySelector('.sup_num .smallnum')?.textContent || '').trim(); // 추천한 고정닉 수
    const tools = [...doc.querySelectorAll('.view_bottom_btnbox button, .view_bottom_btnbox a')].map((b) => b.textContent.replace(/\s+/g, ''));
    if (tools.includes('수정')) box.dataset.mod = '1'; // 디시가 보여 줄 때만 (내 글이거나 비밀번호로 쓴 글)
    if (tools.includes('삭제')) box.dataset.del = '1';
    if ([...doc.querySelectorAll('.useradmin_btnbox')].some((b) => !b.closest('.view_comment, .comment_wrap, .comment_box'))) box.dataset.mng = '1'; // 매니저에게만 내려오는 글 관리 단추 칸
    if (doc.querySelector('#minor_manager_checkbox-tmpl, #minor_manager_commment_buttons-tmpl')) box.dataset.mngc = '1';                          // 매니저에게만 내려오는 댓글 관리 틀
    return box;
  }

  // 글 속 투표 틀: 높이는 디시 투표 틀이 알려 주는 대로 맞춤 (디시 ai_poll.js 와 같은 약속 — 'dcvote:height' · 최대 1200px · 보낸 창과 주소가 그 틀과 같을 때만)
  const pollFrames = new Set();
  addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.type !== 'dcvote:height') return;
    for (const f of [...pollFrames]) {
      if (!f.isConnected) { pollFrames.delete(f); continue; }
      let o = '';
      try { o = new URL(f.src).origin; } catch (err) { o = ''; }
      if (f.contentWindow !== e.source || o !== e.origin) continue;
      f.style.height = Math.max(0, Math.min(1200, d.height | 0)) + 'px';
    }
  });
  function mountPolls(body, openDc, href) {
    for (const ph of body.querySelectorAll('.dcp-poll[data-src]')) {
      if (ph.dataset.kind !== 'frame' && !POLL_OK(ph.dataset.src)) continue;
      if (ph.dataset.kind === 'frame') {
        if (!href) continue;
        // 글 속 투표 틀(pollFrame): 그 글 화면을 틀로 불러와 투표 틀만 보여 줌. 이 투표 틀은 바깥 글 화면을 보고 움직여서(로그인 안내 · 원본 글인지 확인 · 높이 맞춤 · 글 주소 확인)
        // 글 화면 안에 있어야 디시에서처럼 돎 — 투표하기 · 결과 보기는 전부 디시가 처리함
        const pbox = el('div', 'dcp-pollbox fr'), pnote = el('div', 'dcp-pollnote', '투표가 안 보이면'), pgo = el('button', null, '디시 화면에서 열기');
        const pf = writeFrame(href, null, { title: '디시 투표', loading: '디시 투표 불러오는 중', fail: '투표를 불러오지 못했어요. 아래 [디시 화면에서 열기]로 봐 주세요.',
          css: 'html, body { background: ' + (S.appLight ? '#ffffff' : '#313338') + ' !important; } .dcp-keep { padding: 0 !important; } .dcp-keep iframe, iframe.dcp-keep { display: block !important; max-width: 100% !important; border: 0 !important; }',
          prepare: (doc) => {
            const f = doc.querySelector('.write_div iframe#pollFrame, .write_div iframe[name="pollFrame"]');
            if (!f) return null;
            const w = f.parentElement; // 디시는 틀을 빈 div 하나로 감싸 둠 → 그 div 를 보여 줌 (다른 것이 같이 들어 있으면 틀만)
            return w && w.tagName === 'DIV' && !w.classList.contains('write_div') && w.children.length === 1 ? w : f;
          } });
        pgo.type = 'button';
        pgo.addEventListener('click', openDc);
        pnote.append(pgo);
        pbox.append(pf.msg, pf.fr, pnote);
        ph.replaceWith(pbox);
        continue;
      }
      const box = el('div', 'dcp-pollbox'), f = el('iframe'), note = el('div', 'dcp-pollnote', '투표가 안 보이면'), go = el('button', null, '디시 화면에서 열기');
      f.src = ph.dataset.src;
      f.title = '디시 투표';
      f.style.height = (parseInt(ph.dataset.h || '', 10) || 320) + 'px';
      go.type = 'button';
      go.addEventListener('click', openDc);
      note.append(go);
      box.append(f, note);
      pollFrames.add(f);
      ph.replaceWith(box);
    }
  }

  // 목록에 없는 글(알림으로 온 옛 글 등)을 읽기 창에 띄울 때 쓰는 줄: 그 글 화면의 머리(제목 · 글쓴이 · 시각 · 조회 · 추천 · 댓글 수)를 목록 줄과 같은 꼴로 옮겨 적음
  const extraRows = new Map();
  let focusCno = ''; // 다음에 여는 글에서 찾아가 표시할 댓글 번호 (알림으로 온 댓글)
  function rowFromView(doc, no, href) {
    const head = doc.querySelector('.gallview_head'), subj = head && head.querySelector('.title_subject');
    if (!subj) return null;
    const tx = (q) => (head.querySelector(q)?.textContent || '').trim();
    const num = (q) => (tx(q).match(/\d[\d,]*/) || [''])[0];
    const tr = document.createElement('tr');
    tr.className = 'ub-content us-post';
    tr.dataset.no = no;
    tr.dataset.type = 'icon_txt';
    const td = (cls, text) => { const c = document.createElement('td'); c.className = cls; if (text != null) c.textContent = text; tr.append(c); return c; };
    td('gall_num', no);
    td('gall_subject', tx('.title_headtext').replace(/^\[|\]$/g, ''));
    const tit = td('gall_tit ub-word'), a = document.createElement('a');
    a.href = href;
    a.textContent = subj.textContent.trim();
    tit.append(a);
    const cn = num('.gall_comment').replace(/,/g, '');
    if (+cn > 0) { const rb = document.createElement('a'), rn = document.createElement('span'); rb.className = 'reply_numbox'; rn.className = 'reply_num'; rn.textContent = '[' + cn + ']'; rb.append(rn); tit.append(rb); }
    const w0 = head.querySelector('.gall_writer'), w = td('gall_writer ub-writer');
    if (w0) {
      w.dataset.nick = w0.dataset.nick || '';
      w.dataset.uid = w0.dataset.uid || '';
      w.dataset.ip = w0.dataset.ip || '';
      const ic = w0.querySelector('.writer_nikcon img');
      if (ic) { const k = document.createElement('a'), g = document.createElement('img'); k.className = 'writer_nikcon'; g.setAttribute('src', ic.getAttribute('src') || ''); k.append(g); w.append(k); } // 고정닉 · 반고정닉 표시
    }
    const dt = head.querySelector('.gall_date'), dc = td('gall_date', (dt?.textContent || '').trim());
    if (dt) dc.title = dt.getAttribute('title') || dt.textContent.trim();
    td('gall_count', num('.gall_count'));
    td('gall_recommend', num('.gall_reply_num'));
    return tr;
  }

  const postCache = new Map(); // 글 번호 -> { at, node } 또는 { promise }
  const prunePosts = () => { // 5분 지난 것은 다시 안 쓰니 버리고, 그래도 많으면 오래된 것부터 (40개까지) — 안 그러면 오래 켜 둘수록 끝없이 쌓임
    const now = Date.now();
    for (const [k, v] of postCache) if (!v.promise && now - v.at >= 300000) postCache.delete(k);
    let over = postCache.size - 40;
    for (const [k, v] of postCache) { if (over <= 0) break; if (!v.promise) { postCache.delete(k); over--; } }
  };
  function getPost(no, url, fast) { // fast = 읽기 창에서 직접 연 글 (간격을 기다리지 않음)
    const c = postCache.get(no);
    if (c && c.promise) {
      if (fast) { const i = queue.findIndex((q) => q.no === 'p' + no); if (i >= 0) { const j = queue.splice(i, 1)[0]; j.fast = true; queue.unshift(j); wakePump(); } } // 줄 서 있던 것이면 맨 앞으로
      return c.promise;
    }
    if (c && Date.now() - c.at < 300000) return Promise.resolve(c.node);
    const promise = new Promise((ok, fail) => {
      queue.unshift({ no: 'p' + no, run: () => fetchPost(url), ok, fail, fast: !!fast });
      if (fast) wakePump();
    }).then((node) => {
      postCache.set(no, { at: Date.now(), node });
      prunePosts();
      return node;
    }, (e) => {
      postCache.delete(no);
      throw e;
    });
    postCache.set(no, { promise });
    pump();
    return promise;
  }
  const clonePost = (node, play, tone) => { // 받아 둔 글 내용을 화면에 쓸 사본 (움짤 · 영상 설정 반영) · play = 읽기 창처럼 바로 재생해도 되는 자리 · tone = 'dark' | 'light' 를 주면 글쓴이의 색 · 양식을 그 바탕에 맞춰 입힘
    const c = node.cloneNode(true);
    if (tone) paintPost(c, tone);
    c.querySelectorAll('video').forEach((v) => {
      v.muted = true;
      if (!v.getAttribute('src') && v.dataset.all) { // 받아 둔 원본에는 주소가 없음 → 화면에 쓸 이 사본에만 붙임
        let all = [];
        try { all = JSON.parse(v.dataset.all); } catch (e) { all = []; }
        const u = all[+v.dataset.at || 0];
        v.removeAttribute('preload');
        if (v.dataset.poster && DC_HOST.test(v.dataset.poster)) v.poster = v.dataset.poster;
        if (u && DC_HOST.test(u)) v.src = u;
      }
      if (S.gifPlay) { v.autoplay = true; v.loop = true; }
      else { v.autoplay = false; v.removeAttribute('autoplay'); v.controls = true; v.preload = 'metadata'; }
    });
    if (S.vidAuto) c.querySelectorAll('.dcp-vidbtn').forEach((b) => { if (VID_OK(b.dataset.src || '')) b.replaceWith(makeVid(b.dataset.src, !!play, b.dataset.w, b.dataset.h)); }); // 영상을 버튼 없이 바로
    return c;
  };
  const hasView = (a) => { // 글 화면 주소인지: 같은 디시 주소(https) + /board/view 길
    if (!a) return false;
    try { const u = new URL(a.getAttribute('href') || '', location.href); return u.origin === location.origin && /^https?:$/.test(u.protocol) && /\/board\/view/.test(u.pathname); } catch (e) { return false; }
  };
  const sameSite = (href) => { try { return new URL(href, location.href).origin === location.origin; } catch (e) { return false; } };

  // ---------------------------------------------------------------- 댓글 그리기
  // 글자콘: 디시가 댓글에 내려 주는 색 칸(.coment_dccon_txt > .txtcon_txt)을 디시와 같은 모양(100×100 · 둥근 모서리 · 굵은 글씨)으로 그림.
  // 글자 크기도 디시(txtcon_view.js)와 같은 차례로 칸에 맞춤: 16~72px 중 들어가는 가장 큰 크기 → 안 들어가면 글자 단위로 꺾고 → 그래도 넘치면 10px 까지.
  const TC_CSS = `
    .dcp-tc { display: inline-flex; justify-content: center; align-items: center; vertical-align: top; width: 100px; height: 100px; margin: 4px 0 1px; padding: 10px 11px;
              border-radius: 10px; overflow: hidden; box-sizing: border-box; white-space: normal; cursor: default; }
    .dcp-tct { font: 700 16px "Malgun Gothic", "맑은 고딕", "Apple SD Gothic Neo", sans-serif; line-height: calc(1em + 4px); letter-spacing: -0.045em; text-align: center;
               white-space: pre-line; word-break: keep-all; overflow-wrap: normal; transform: translateY(-0.05em); }
    .dcp-tc2 { display: inline-flex; vertical-align: top; margin: 4px 0 1px; border-radius: 10px; overflow: hidden; }
    .dcp-tci { display: block; flex: none; width: 100px; height: 100px; overflow: hidden; }
    .dcp-tci .dcp-tc { margin: 0; border-radius: 0; }
    .dcp-tci img.dcp-con { display: block !important; width: 100px !important; height: 100px !important; margin: 0 !important; border-radius: 0 !important; }
  `;
  const tcClusters = (t) => { try { return [...new Intl.Segmenter('ko', { granularity: 'grapheme' }).segment(t)].map((x) => x.segment); } catch (e) { return Array.from(t); } };
  const tcWrap = (text) => String(text).replace(/\r\n|\r/g, '\n').split('\n').map((ln) => { // 한 줄 5자까지 (디시 TXTCON_MAX_LINE_LEN)
    const c = tcClusters(ln);
    if (c.length <= 5) return ln;
    const out = [];
    for (let j = 0; j < c.length; j += 5) out.push(c.slice(j, j + 5).join(''));
    return out.join('\n');
  }).join('\n');
  const tcFit = (box) => { // 칸이 화면에 놓인 뒤에 잼 (안 놓였으면 false → 놓일 때 다시)
    const t = box.firstElementChild, m = t && t.firstElementChild;
    if (!m || !box.clientWidth) return false;
    const cs = getComputedStyle(box);
    const aw = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), ah = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const set = (px) => { t.style.fontSize = px + 'px'; };
    const fit = (floor, keep) => {
      set(floor);
      const base = keep ? m.getClientRects().length : Infinity;
      let lo = floor, hi = 72, best = floor;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        set(mid);
        if (m.offsetWidth <= aw + 0.5 && m.offsetHeight <= ah + 0.5 && m.getClientRects().length <= base) { best = mid; lo = mid + 1; } else hi = mid - 1;
      }
      set(best);
    };
    t.style.wordBreak = 'keep-all';
    t.style.letterSpacing = t.style.transform = '';
    fit(16, true);
    if (m.offsetWidth > aw + 0.5) { t.style.wordBreak = 'break-all'; fit(16, true); }
    if (m.offsetHeight - ah > 4 || m.offsetWidth - aw > 4) fit(10, false);
    const n = Math.max(0, ...m.textContent.split('\n').map((ln) => tcClusters(ln).length)), slack = aw - m.offsetWidth;
    if (n > 1 && slack > 1) { // 남는 폭만큼 자간을 벌려 칸을 채움
      const sp = slack / n;
      t.style.letterSpacing = 'calc(-0.045em + ' + sp.toFixed(2) + 'px)';
      t.style.transform = 'translate(' + (sp / 2).toFixed(2) + 'px, -0.05em)';
    }
    box.dataset.fit = t.style.fontSize;
    return true;
  };
  const tcObs = typeof ResizeObserver === 'function' ? new ResizeObserver((es) => { for (const e of es) if (tcFit(e.target)) tcObs.unobserve(e.target); }) : null;
  const txtconBox = (n) => {
    const hex = (node, pre) => { const m = node && new RegExp('(?:^|\\s)' + pre + '_([0-9a-f]{6})(?:\\s|$)', 'i').exec(node.getAttribute('class') || ''); return m ? m[1].toLowerCase() : ''; };
    const p = n.querySelector('.txtcon_txt');
    const bg = hex(n, 'cbg') || '3b4890', fg = hex(p, 'ctxt') || 'ffffff'; // 색을 못 읽으면 디시 기본색
    const src = (p || n).cloneNode(true);
    src.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
    const text = tcWrap(src.textContent.replace(/^\s+|\s+$/g, ''));
    if (!text) return document.createTextNode('[글자콘]');
    const box = el('span', 'dcp-tc'), t = el('span', 'dcp-tct'), m = el('span', null, text);
    box.style.backgroundColor = '#' + bg;
    t.style.color = '#' + fg;
    if (bg === fg) t.style.textShadow = '0 0 4px ' + (fg === 'ffffff' ? 'rgba(51, 51, 51, .6)' : 'rgba(255, 255, 255, .6)'); // 같은 색끼리는 디시처럼 그림자로 구분
    box.title = '글자콘';
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', '글자콘: ' + text.replace(/\n/g, ' '));
    t.append(m);
    box.append(t);
    if (tcObs) tcObs.observe(box);
    return box;
  };

  function memoInto(target, memo) {
    const doc = new DOMParser().parseFromString('<div>' + memo + '</div>', 'text/html');
    const put = (n, into) => {
      if (n.nodeType === 3) { into.append(n.nodeValue); return; }
      if (n.nodeType !== 1) return;
      const tag = n.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE') return;
      if (tag === 'BR') { into.append(document.createElement('br')); return; }
      if (n.classList.contains('coment_dccon_txt')) { into.append(txtconBox(n)); return; }
      if (tag === 'IMG' || tag === 'VIDEO') {
        const m = n.outerHTML.match(/(?:https?:)?\/\/(?:[a-z0-9-]+\.)*dcinside\.(?:com|co\.kr)\/dccon\.php\?no=[0-9a-zA-Z]+/i);
        const src = m ? m[0] : (tag === 'IMG' ? n.getAttribute('src') || '' : '');
        if (DC_HOST.test(src)) {
          const img = el('img', 'dcp-con') /* 'con' 은 디시 모양 규칙과 이름이 겹쳐서 그림이 찌그러졌음 */;
          img.src = httpsOf(src);
          img.alt = '디시콘';
          img.loading = 'lazy';
          img.referrerPolicy = 'no-referrer-when-downgrade';
          img.addEventListener('error', () => img.replaceWith('[디시콘]'));
          into.append(img);
        } else into.append('[그림]');
        return;
      }
      if (tag === 'IFRAME' || tag === 'AUDIO') { into.append('[음성 댓글]'); return; }
      for (const k of n.childNodes) put(k, into);
    };
    // 더블콘: 칸이 딱 둘(글자콘 + 디시콘 · 글자콘 + 글자콘)이고 다른 글자가 없으면 한 덩어리로 붙임 (디시 comment.js 의 txtcon_double_html 과 같은 조건)
    const top = doc.body.firstElementChild, kids = top ? [...top.children] : [];
    if (kids.length === 2 && kids.some((k) => k.matches('.coment_dccon_txt')) && kids.every((k) => k.matches('.coment_dccon_txt, .written_dccon'))
      && ![...top.childNodes].some((k) => k.nodeType === 3 && k.nodeValue.trim())) {
      const pair = el('span', 'dcp-tc2');
      for (const k of kids) { const item = el('span', 'dcp-tci'); put(k, item); pair.append(item); }
      target.append(pair);
      return;
    }
    for (const k of doc.body.childNodes) put(k, target);
  }

  const today = (() => { const d = new Date(); return String(d.getMonth() + 1).padStart(2, '0') + '.' + String(d.getDate()).padStart(2, '0'); })();
  function shortTime(reg) {
    const m = /(\d\d\.\d\d) (\d\d:\d\d)/.exec(reg || '');
    if (!m) return reg || '';
    return m[1] === today ? m[2] : m[1] + ' ' + m[2];
  }
  function writerOf(row) {
    const w = row.querySelector('.gall_writer');
    return w ? { nick: w.dataset.nick || '', uid: w.dataset.uid || '', ip: w.dataset.ip || '' } : { nick: '', uid: '', ip: '' };
  }
  const isOp = (c, w) => (w.uid && c.user_id === w.uid) || (!w.uid && w.ip && c.ip === w.ip && c.name === w.nick);

  // ---------------------------------------------------------------- 버튼·창 (디시 글꼴·색이 섞이지 않게 따로 떼어 둠)
  const host = el('div');
  host.id = 'dcp-host';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    :host { all: initial; }
    * { box-sizing: border-box; }
    .w { --ac: #5b6cff; --on: #fff; --bg: #fff; --fg: #1b1d24; --sub: #7b8190; --line: #eceef2; --soft: #f5f6f9;
         --fs: 15px; --cw: 460px;
         font-family: "DCP Pretendard", "Malgun Gothic", sans-serif; font-size: var(--fs); line-height: 1.55;
         letter-spacing: -.012em; color: var(--fg); -webkit-font-smoothing: antialiased; }
    .w.dark { --bg: #1e2027; --fg: #eceef3; --sub: #949bab; --line: #2e313b; --soft: #272a33; }
    .w.s { --fs: 13px; --cw: 410px; }
    .w.l { --fs: 17px; --cw: 520px; }
    button { font: inherit; color: inherit; letter-spacing: inherit; cursor: pointer; border: 0; background: none; padding: 0; }

    /* 오른쪽 아래 버튼 */
    .pill { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; display: flex; align-items: center;
            height: 50px; padding: 0 7px; border-radius: 25px; background: var(--ac); color: var(--on); font-size: 15.5px;
            box-shadow: 0 8px 26px rgba(15, 18, 30, .34), 0 0 0 3px rgba(255, 255, 255, .9); user-select: none; }
    .pill.off { filter: grayscale(1) brightness(.8); }
    .tog { display: flex; align-items: center; gap: 9px; height: 38px; padding: 0 12px 0 8px; border-radius: 19px; font-weight: 800; }
    .tog:hover, .gear:hover { background: color-mix(in srgb, var(--on) 16%, transparent); }
    .ring { width: 24px; height: 24px; transform: rotate(-90deg); }
    .ring circle { fill: none; stroke-width: 3.6; }
    .ring .tr { stroke: var(--on); opacity: .28; }
    .ring .pr { stroke: var(--on); stroke-linecap: round; stroke-dasharray: 56.55; stroke-dashoffset: 56.55; }
    .pill.on .ring .pr { animation: dcp-ring var(--dur, 10s) linear forwards; }
    .pill.wait .ring .pr { animation-play-state: paused; }
    @keyframes dcp-ring { from { stroke-dashoffset: 56.55; } to { stroke-dashoffset: 0; } }
    .pill:not(.on) .lab { opacity: .7; }
    .lab small { font-size: 1em; font-weight: 600; color: inherit; opacity: .78; margin-left: 5px; }
    .new { display: none; margin-right: 4px; height: 28px; min-width: 28px; padding: 0 10px; border-radius: 14px;
           background: var(--on); color: var(--ac); font-size: 13.5px; font-weight: 800; align-items: center; justify-content: center; }
    .new.show { display: flex; }
    .gear { width: 38px; height: 38px; border-radius: 19px; display: grid; place-items: center; }
    .gear svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; opacity: .85; }

    /* 댓글 창 */
    .card { position: fixed; z-index: 2147483001; width: var(--cw); max-width: calc(100vw - 24px); display: none; flex-direction: column;
            background: var(--bg); border: 2.5px solid var(--ac); border-radius: 16px; overflow: hidden;
            box-shadow: 0 24px 64px rgba(15, 18, 30, .36), 0 3px 10px rgba(15, 18, 30, .14); }
    .card.show { display: flex; animation: dcp-pop .13s ease-out; }
    @keyframes dcp-pop { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
    .hd { display: flex; align-items: center; gap: 10px; padding: 11px 14px 11px 16px; background: var(--ac); color: var(--on); }
    .hd b { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 800; font-size: 1.04em; }
    .hd span { flex: none; padding: 1px 10px; border-radius: 11px; font-size: .88em; font-weight: 800;
               color: var(--on); background: color-mix(in srgb, var(--on) 20%, transparent); }
    .bd { overflow-y: auto; overscroll-behavior: contain; padding: 4px 0; scrollbar-width: thin; }
    .c { padding: 8px 16px 9px; }
    .c + .c { border-top: 1px solid var(--line); }
    .c.rep { padding-left: 34px; background: var(--soft); position: relative; }
    .c.rep::before { content: ""; position: absolute; left: 18px; top: 10px; width: 8px; height: 9px;
                     border-left: 1.5px solid var(--sub); border-bottom: 1.5px solid var(--sub); border-radius: 0 0 0 4px; opacity: .6; }
    .who { display: flex; align-items: center; gap: 6px; font-size: .86em; color: var(--sub); margin-bottom: 1px; }
    .who .id { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .who .nm { font-weight: 800; color: var(--fg); max-width: 12em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .who .nm.fl { font-weight: 600; color: var(--sub); }
    .who .op { padding: 0 6px; border-radius: 8px; background: var(--ac); color: var(--on); font-size: .86em; font-weight: 700; line-height: 1.55; }
    .who .tm { margin-left: auto; font-variant-numeric: tabular-nums; }
    .tx { word-break: break-all; white-space: pre-wrap; font-weight: 500; }
    .tx img.dcp-con { display: block; height: 76px; width: auto; margin: 3px 0 1px; border-radius: 6px; }
    ${TC_CSS}
    .msg { padding: 22px 16px; text-align: center; color: var(--sub); }
    .post { padding: 13px 16px 14px; border-bottom: 7px solid var(--soft); line-height: 1.7; word-break: break-all; font-weight: 500; }
    .post div { min-height: .5em; }
    .post :is(img, video) { display: block; max-width: 100%; max-height: 360px; width: auto; height: auto; margin: 6px 0; border-radius: 10px; }
    .post .dcp-more { color: var(--sub); font-size: .9em; }
    .post .dcp-vid { display: block; width: min(100%, 640px); aspect-ratio: 16 / 9; height: auto; border: 0; border-radius: 10px; margin: 8px 0; background: #000; width: 100%; }
    .post .dcp-vidbtn { display: inline-flex; align-items: center; gap: 8px; height: 40px; margin: 6px 0; padding: 0 16px; border-radius: 10px; font-size: 14px; font-weight: 700; cursor: pointer; background: var(--soft); color: var(--fg); border: 1px solid var(--line); }
    .post .dcp-vidbtn small { font-size: .85em; font-weight: 500; color: var(--sub); }
    .w.k-dc .post, .w.k-win .post { font-weight: 400; border-bottom-width: 1px; border-bottom-color: var(--line); }
    .w.k-dc .post img, .w.k-win .post img { border-radius: 0; }
    .w.k-talk .post { margin: 0 0 8px; border: 0; border-radius: 14px; background: rgba(255, 255, 255, .7); }
    .w.k-talk.dark .post { background: rgba(0, 0, 0, .22); }
    .w.k-win .post { color: #000; }
    .ft { padding: 9px 16px 10px; border-top: 1px solid var(--line); font-size: .86em; color: var(--sub); display: flex; justify-content: space-between; gap: 10px; }
    .ft a { color: var(--ac); font-weight: 700; text-decoration: none; }
    .w.dark .ft a { filter: brightness(1.35); }
    .ft a:hover { text-decoration: underline; }

    /* 설정 창 */
    .panel { position: fixed; right: 20px; bottom: 82px; z-index: 2147483002; width: 344px; scrollbar-width: thin; max-height: calc(100vh - 92px); overflow-y: auto;
             display: none; padding: 18px 18px 16px; background: var(--bg); border: 1px solid var(--line); border-radius: 16px;
             box-shadow: 0 18px 48px rgba(15, 18, 30, .22); font-size: 14px; }
    .panel.show { display: block; animation: dcp-pop .13s ease-out; }
    .panel h3 { margin: 0 0 12px; font-size: 16px; font-weight: 800; letter-spacing: -.02em; }
    .panel h4 { margin: 12px 0 6px; font-size: 12.5px; font-weight: 700; color: var(--sub); }
    .panel h5 { margin: 20px 0 2px; padding-top: 14px; border-top: 1px solid var(--line); font-size: 14.5px; font-weight: 800; color: var(--fg); letter-spacing: -.02em; }
    .panel h3 + h5 { margin-top: 4px; padding-top: 0; border-top: 0; }
    .w.k-win .panel h5 { margin: 12px 7px 0; padding-top: 8px; border-top: 1px solid #808080; font-size: 12px; color: #000080; }
    .w.k-dc .panel h5 { font-size: 13px; margin-top: 14px; padding-top: 10px; }
    .seg { display: flex; padding: 3px; border-radius: 10px; background: var(--soft); gap: 2px; }
    .seg button { flex: 1; height: 32px; border-radius: 8px; font-size: 13px; font-weight: 600; color: var(--sub); white-space: nowrap; padding: 0 4px; }
    .seg button.on { background: var(--bg); color: var(--fg); box-shadow: 0 1px 3px rgba(15, 18, 30, .14); }
    .w.dark .seg button.on { background: #3a3e4b; }
    .sw { display: flex; gap: 8px; align-items: center; }
    .sw button { width: 28px; height: 28px; border-radius: 50%; background: var(--c); position: relative; }
    .sw button.on::after { content: ""; position: absolute; inset: -4px; border-radius: 50%; border: 2px solid var(--c); }
    .sw label { margin-left: auto; position: relative; width: 28px; height: 28px; border-radius: 50%; overflow: hidden; cursor: pointer;
                background: conic-gradient(#ff5d5d, #ffc24a, #5fd07a, #4ab8ff, #8f6bff, #ff5db1, #ff5d5d); }
    .sw input { position: absolute; inset: -6px; width: 44px; height: 44px; opacity: 0; cursor: pointer; }
    .note { margin: 14px 0 0; font-size: 12px; color: var(--sub); line-height: 1.5; }
    .hide { display: none; }
    .toast { position: fixed; right: 20px; bottom: 82px; z-index: 2147483003; padding: 9px 14px; border-radius: 12px; background: #1b1d24; color: #fff;
             font-size: 13.5px; font-weight: 700; box-shadow: 0 8px 24px rgba(15, 18, 30, .3); animation: dcp-pop .2s ease-out; }

    /* ───────── 모양: 디시 그대로 (디시 댓글창의 글꼴 · 선 · 색을 따름) ───────── */
    .w.k-dc { --bg: #fff; --fg: #333; --sub: #999; --line: #eee; --soft: #fafafa; --fs: 13px; --cw: 540px;
              font-family: "Malgun Gothic", "맑은 고딕", 굴림, Gulim, sans-serif; letter-spacing: 0; line-height: 1.5; }
    .w.k-dc.s { --fs: 12px; --cw: 500px; }
    .w.k-dc.l { --fs: 15px; --cw: 600px; }
    .w.k-dc.dark { --bg: #222; --fg: #ddd; --sub: #888; --line: #333; --soft: #2a2a2a; }
    .w.k-dc .card, .w.k-dc .panel { border-radius: 0; border: 2px solid var(--ac); box-shadow: 3px 4px 12px rgba(0, 0, 0, .3); }
    .w.k-dc .hd { padding: 7px 12px; }
    .w.k-dc .hd b { font-weight: 700; font-size: 1em; }
    .w.k-dc .hd span { padding: 0; background: none; font-size: 1em; font-weight: 700; }
    .w.k-dc .bd { padding: 0; }
    .w.k-dc .c { display: grid; grid-template-columns: 122px 1fr auto; column-gap: 10px; align-items: start; padding: 7px 12px; }
    .w.k-dc .who { display: contents; }
    .w.k-dc .who .id { grid-column: 1; grid-row: 1; flex-wrap: wrap; gap: 1px 3px; font-size: .92em; color: var(--sub); }
    .w.k-dc .who .nm, .w.k-dc .who .nm.fl { color: var(--fg); font-weight: 700; font-size: 1.085em; max-width: 100%; }
    .w.k-dc .who .op { border-radius: 2px; padding: 0 4px; font-weight: 400; }
    .w.k-dc .who .tm { grid-column: 3; grid-row: 1; margin: 0; font-size: .92em; color: var(--sub); }
    .w.k-dc .tx { grid-column: 2; grid-row: 1; font-weight: 400; }
    .w.k-dc .c.rep { padding-left: 32px; grid-template-columns: 102px 1fr auto; }
    .w.k-dc .c.rep::before { left: 15px; top: 9px; border-color: #bbb; border-radius: 0; opacity: 1; }
    .w.k-dc .tx img.dcp-con { height: 70px; border-radius: 0; margin: 0; }
    .w.k-dc .ft { padding: 7px 12px; background: var(--soft); }
    .w.k-dc .ft a { filter: none; }
    .w.k-dc.dark .ft a { filter: brightness(1.5); }
    .w.k-dc .pill { right: 16px; bottom: 16px; height: 40px; padding: 0; border-radius: 2px; background: var(--ac); color: var(--on); font-size: 14px; box-shadow: 2px 3px 8px rgba(0, 0, 0, .35), 0 0 0 2px #fff; }
    .w.k-dc .tog { height: 40px; border-radius: 0; padding: 0 12px 0 10px; gap: 8px; font-weight: 700; }
    .w.k-dc .ring { width: 18px; height: 18px; }
    .w.k-dc .ring .tr { stroke: var(--on); opacity: .3; }
    .w.k-dc .ring .pr { stroke: var(--on); stroke-linecap: butt; }
    .w.k-dc .lab small { color: inherit; opacity: .75; }
    .w.k-dc .pill:not(.on) .lab { color: inherit; opacity: .7; }
    .w.k-dc .new { height: 20px; min-width: 0; padding: 0 6px; border-radius: 2px; font-size: 12px; }
    .w.k-dc .gear { width: 40px; height: 40px; border-radius: 0; border-left: 1px solid rgba(128, 128, 128, .4); }
    .w.k-dc .panel { right: 16px; bottom: 66px; padding: 14px; font-size: 13px; }
    .w.k-dc .panel h3 { font-size: 14px; margin-bottom: 8px; }
    .w.k-dc .panel h4 { font-size: 12px; margin: 12px 0 5px; color: #666; }
    .w.k-dc .seg { padding: 0; gap: 0; border-radius: 0; background: none; border: 1px solid #ccc; }
    .w.k-dc .seg button { height: 28px; border-radius: 0; font-weight: 400; color: var(--fg); background: var(--bg); }
    .w.k-dc .seg button + button { border-left: 1px solid #ccc; }
    .w.k-dc .seg button.on { background: var(--ac); color: var(--on); font-weight: 700; box-shadow: none; }

    /* ───────── 모양: 말풍선 (메신저 대화방처럼) ───────── */
    .w.k-talk { --bg: #b2c7d9; --fg: #1e1e1e; --sub: #51606c; --line: transparent; --soft: transparent; --cw: 410px; }
    .w.k-talk.s { --cw: 380px; }
    .w.k-talk.l { --cw: 470px; }
    .w.k-talk.dark { --bg: #2b3038; --fg: #f0f0f0; --sub: #a0a9b2; }
    .w.k-talk .card { border: 3px solid var(--ac); border-radius: 18px; }
    .w.k-talk .hd { padding: 11px 16px; border: 0; background: rgba(255, 255, 255, .5); color: var(--fg); }
    .w.k-talk.dark .hd, .w.k-talk.dark .ft { background: rgba(0, 0, 0, .22); }
    .w.k-talk .hd span { color: var(--on); background: var(--ac); }
    .w.k-talk .bd { padding: 10px 12px 12px; }
    .w.k-talk .c { display: grid; grid-template-columns: fit-content(82%) auto; justify-content: start; column-gap: 6px; padding: 5px 0; border: 0; background: none; }
    .w.k-talk .who { display: contents; }
    .w.k-talk .who .id { grid-column: 1 / -1; grid-row: 1; gap: 5px; margin: 0 0 3px 4px; font-size: .82em; color: var(--sub); }
    .w.k-talk .who .nm, .w.k-talk .who .nm.fl { color: var(--sub); font-weight: 600; }
    .w.k-talk .who .op { background: rgba(0, 0, 0, .42); color: #fff; }
    .w.k-talk .tx { font-weight: 500; grid-column: 1; grid-row: 2; padding: 7px 11px; border-radius: 4px 15px 15px 15px; background: #fff; color: #1e1e1e; box-shadow: 0 1px 1px rgba(0, 0, 0, .08); }
    .w.k-talk.dark .tx { background: #454b55; color: #f2f2f2; }
    .w.k-talk .who .tm { grid-column: 2; grid-row: 2; align-self: end; margin: 0 0 1px; font-size: .74em; color: var(--sub); }
    .w.k-talk .c.me { justify-content: end; grid-template-columns: auto fit-content(82%); }
    .w.k-talk .c.me .who .id { justify-content: flex-end; margin: 0 4px 3px 0; }
    .w.k-talk .c.me .tx { grid-column: 2; border-radius: 15px 4px 15px 15px; background: var(--ac); color: var(--on); }
    .w.k-talk .c.me .who .tm { grid-column: 1; }
    .w.k-talk .c.rep { padding-left: 24px; }
    .w.k-talk .c.rep::before { left: 7px; top: 11px; border-color: var(--sub); }
    .w.k-talk .tx img.dcp-con { height: 84px; margin: 0; }
    .w.k-talk .ft { border: 0; background: rgba(255, 255, 255, .5); }
    .w.k-talk .ft a, .w.k-talk.dark .ft a { color: var(--fg); filter: none; }
    .w.k-talk .pill { background: var(--ac); color: var(--on); box-shadow: 0 4px 14px rgba(0, 0, 0, .22); }
    .w.k-talk .ring .tr { stroke: var(--on); opacity: .18; }
    .w.k-talk .ring .pr { stroke: var(--on); }
    .w.k-talk .lab small { color: inherit; opacity: .6; }
    .w.k-talk .pill:not(.on) .lab { color: inherit; opacity: .5; }
    .w.k-talk .tog:hover, .w.k-talk .gear:hover { background: rgba(128, 128, 128, .18); }
    .w.k-talk .panel { --bg: #fff; --fg: #1e1e1e; --sub: #77818c; --line: #e6e9ee; --soft: #f1f3f6; border-radius: 18px; }
    .w.k-talk.dark .panel { --bg: #2b3038; --fg: #f0f0f0; --sub: #a0a9b2; --line: #3a4049; --soft: #383e47; }
    .w.k-talk .seg button.on { background: var(--ac); color: var(--on); }

    /* ───────── 모양: 옛날 창 (윈도우 98 창처럼) ───────── */
    .w.k-win { --bg: #c0c0c0; --fg: #000; --sub: #555; --line: #808080; --soft: #fff; --fs: 12px; --cw: 440px;
               font-family: "DCP Galmuri", 굴림, Gulim, sans-serif; letter-spacing: 0; line-height: 1.5; -webkit-font-smoothing: none; }
    .w.k-win.s { --fs: 12px; --cw: 400px; }
    .w.k-win.l { --fs: 15px; --cw: 500px; }
    .w.k-win .card, .w.k-win .panel { border: 0; border-radius: 0; padding: 3px; background: #c0c0c0; color: #000;
               box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #fff, inset -2px -2px #808080, inset 2px 2px #dfdfdf, 4px 4px 0 rgba(0, 0, 0, .28); }
    .w.k-win .hd, .w.k-win .panel h3 { align-items: center; gap: 6px; padding: 4px 3px 4px 6px; border: 0; color: #fff;
               background: linear-gradient(90deg, #000080, #1084d0); font-size: 12px; font-weight: 700; letter-spacing: 0; }
    .w.k-win .hd span { padding: 0; background: none; color: #fff; font-weight: 400; font-size: 1em; }
    .w.k-win .hd::after { content: "×"; flex: none; width: 16px; height: 14px; display: grid; place-items: center; background: #c0c0c0; color: #000;
               font: 700 12px/1 Arial, sans-serif; box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #fff, inset -2px -2px #808080, inset 2px 2px #dfdfdf; }
    .w.k-win .bd { margin: 6px 4px 5px; padding: 2px; background: #fff; box-shadow: inset -1px -1px #fff, inset 1px 1px #808080, inset -2px -2px #dfdfdf, inset 2px 2px #0a0a0a; }
    .w.k-win .c { padding: 5px 8px 6px; }
    .w.k-win .c + .c { border-top: 1px dotted #808080; }
    .w.k-win .c.rep { background: #fff; padding-left: 26px; }
    .w.k-win .c.rep::before { left: 10px; top: 8px; border-color: #000; border-radius: 0; opacity: 1; border-width: 1px; }
    .w.k-win .who { font-size: 1em; color: #555; }
    .w.k-win .who .nm { color: #000080; font-weight: 700; }
    .w.k-win .who .nm.fl { color: #000; font-weight: 400; }
    .w.k-win .who .op { border-radius: 0; padding: 0 4px; background: #000080; color: #fff; font-weight: 400; font-size: 1em; }
    .w.k-win .tx img.dcp-con { border-radius: 0; }
    .w.k-win .tx { font-weight: 400; }
    .w.k-win .hd b { font-size: 1em; font-weight: 700; }
    .w.k-win .pill.off { filter: none; }
    .w.k-win .msg { color: #000; }
    .w.k-win .ft { border: 0; padding: 0 4px 4px; align-items: center; font-size: 1em; color: #000; }
    .w.k-win .ft a, .w.k-win.dark .ft a { padding: 3px 14px; color: #000; font-weight: 400; filter: none; text-decoration: none; box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #fff, inset -2px -2px #808080, inset 2px 2px #dfdfdf; }
    .w.k-win .ft a:active { box-shadow: inset -1px -1px #fff, inset 1px 1px #0a0a0a, inset -2px -2px #dfdfdf, inset 2px 2px #808080; }
    .w.k-win .pill { height: 38px; padding: 4px; gap: 3px; border-radius: 0; background: #c0c0c0; color: #000; font-size: 12px;
               box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #fff, inset -2px -2px #808080, inset 2px 2px #dfdfdf, 3px 3px 0 rgba(0, 0, 0, .28); }
    .w.k-win .tog, .w.k-win .gear { height: 30px; border-radius: 0; background: #c0c0c0; box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #fff, inset -2px -2px #808080, inset 2px 2px #dfdfdf; }
    .w.k-win .tog { padding: 0 8px 0 5px; gap: 6px; font-weight: 700; }
    .w.k-win .gear { width: 30px; }
    .w.k-win .tog:hover, .w.k-win .gear:hover { background: #c0c0c0; }
    .w.k-win .tog:active, .w.k-win .gear:active { box-shadow: inset -1px -1px #fff, inset 1px 1px #0a0a0a, inset -2px -2px #dfdfdf, inset 2px 2px #808080; }
    .w.k-win .ring { width: 16px; height: 16px; }
    .w.k-win .ring .tr { stroke: #808080; }
    .w.k-win .ring .pr { stroke: #000080; stroke-linecap: butt; }
    .w.k-win .lab small { color: #000; font-weight: 400; }
    .w.k-win .pill:not(.on) .lab { color: #707070; }
    .w.k-win .new { height: 30px; margin: 0; border-radius: 0; background: #000080; color: #fff; font-weight: 400; font-size: 12px; }
    .w.k-win .panel { font-size: 12px; padding-bottom: 10px; }
    .w.k-win .panel h3 { display: flex; margin: 0 0 4px; }
    .w.k-win .panel h4 { margin: 10px 7px 4px; font-size: 12px; font-weight: 400; color: #000; }
    .w.k-win .seg { margin: 0 7px; padding: 0; gap: 3px; border-radius: 0; background: none; }
    .w.k-win .seg button { height: 24px; border-radius: 0; background: #c0c0c0; color: #000; font-size: 12px; font-weight: 400; box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #fff, inset -2px -2px #808080, inset 2px 2px #dfdfdf; }
    .w.k-win .seg button.on { background: #dfdfdf; color: #000; font-weight: 700; box-shadow: inset -1px -1px #fff, inset 1px 1px #0a0a0a, inset -2px -2px #dfdfdf, inset 2px 2px #808080; }
    .w.k-win .sw { margin: 0 7px; }
    .w.k-win .sw button, .w.k-win .sw label { border-radius: 0; }
    .w.k-win .sw button.on::after { border-radius: 0; border-color: #000; border-style: dotted; border-width: 1px; inset: -3px; }
    .w.k-win .note { margin: 10px 7px 0; color: #000; }
  </style>
  <div class="w">
    <div class="card"><div class="hd"><b></b><span></span></div><div class="bd"></div><div class="ft"><span></span><a>글 열기</a></div></div>
    <div class="panel"></div>
    <div class="pill">
      <button class="tog" title="자동 새로고침 켜기 · 끄기">
        <svg class="ring" viewBox="0 0 22 22"><circle class="tr" cx="11" cy="11" r="9"/><circle class="pr" cx="11" cy="11" r="9"/></svg>
        <span class="lab"></span>
      </button>
      <span class="new" title="아직 안 본 새 글"></span>
      <button class="gear" title="설정"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/></svg></button>
    </div>
  </div>`;
  (document.body || document.documentElement).append(host);

  const $ = (q) => root.querySelector(q);
  root.addEventListener('click', vidClick);
  root.addEventListener('error', picError, true);
  const wrap = $('.w'), pill = $('.pill'), card = $('.card'), panel = $('.panel');

  function applyWidths() { // 끌어서 정한 칸 폭을 적용 (0 = 처음 폭). 다른 칸이 너무 좁아지지 않게 창 폭에 맞춰 한도를 둠
    if (!appEl) return;
    const vw = innerWidth, rail = railSlim() ? 60 : 236;
    const put = (name, v) => { if (v > 0) appEl.style.setProperty(name, Math.round(v) + 'px'); else appEl.style.removeProperty(name); };
    put('--listw', S.listW > 0 ? Math.max(300, Math.min(S.listW, vw - rail - 380)) : 0);                 // 보통 화면의 글 목록 (읽는 칸을 380 은 남김)
    const ll = S.liveListW > 0 ? Math.max(240, Math.min(S.liveListW, vw - 380)) : 0;                     // 영상중계의 글 목록 (영상 칸을 380 은 남김)
    put('--llw', ll);
    const llNow = ll || Math.max(330, Math.min(400, vw * 0.23));
    put('--lrw', S.liveReadW > 0 ? Math.max(300, Math.min(S.liveReadW, vw - llNow - 300)) : 0);           // 영상중계의 읽는 칸 (영상 칸을 300 은 남김)
  }
  function applyLook() {
    if (!/^#[0-9a-f]{6}$/i.test(S.accent || '')) S.accent = DEF.accent;
    if (!SKIN_AC[S.skin]) S.skin = DEF.skin;
    wrap.className = 'w k-' + S.skin + (S.dark ? ' dark' : '') + (S.size === 's' ? ' s' : S.size === 'l' ? ' l' : '') + (appEl ? ' in-app' + (S.appLight ? ' app-light' : '') + (railSlim() ? ' slim' : '') + (S.liveOn ? ' livew' + (S.liveSide === 'left' ? ' lside' : '') : '') : '');
    wrap.style.setProperty('--ac', S.accent);
    wrap.style.setProperty('--on', textOn(S.accent));
    const de = document.documentElement, on = textOn(S.accent);
    de.style.setProperty('--dcp-ac', S.accent);
    de.style.setProperty('--dcp-on', on);
    de.style.setProperty('--dcp-act', on === '#fff' ? S.accent : `color-mix(in srgb, ${S.accent} 50%, #000)`); // 글자로 쓸 때 읽히는 색
    de.classList.toggle('dcp-mark', !!S.cmtColor);
    de.classList.toggle('dcp-click', S.preview === 'click');
    de.classList.toggle('dcp-dark', !!S.dark);
    de.classList.toggle('dcp-newmark', !!S.newMark);
    de.classList.toggle('dcp-noad', false);
    de.classList.toggle('dcp-skin', !!S.page);            // 디시 화면 꾸미기 (skin.css)
    de.classList.toggle('dcp-skin-dark', !!(S.page && S.dark));
    de.classList.toggle('dcp-wide', !!(S.page && S.wide));
    de.classList.toggle('dcp-heat', !!S.heat);
    de.classList.toggle('dcp-intro', !!S.intro);
    de.classList.toggle('dcp-app-light', !!(S.appLight && appEl));
    if (appEl) { appEl.classList.toggle('light', !!S.appLight); appEl.classList.toggle('no-seen', !S.seen); appEl.classList.toggle('no-fresh', !S.freshMark); appEl.classList.toggle('no-pulse', !S.pulse); }
    document.querySelectorAll('.dcp-in').forEach((n) => { n.className = n.className.replace(/ dcp-[sl]\b/g, '') + (S.size === 'm' ? '' : ' dcp-' + S.size); });
  }

  // ---------------------------------------------------------------- 마우스 올리면 뜨는 댓글 창
  let showT = 0, hideT = 0, cardNo = null;

  function placeCard(cell) {
    const r = cell.getBoundingClientRect();
    const W = Math.min(card.offsetWidth || 440, innerWidth - 24);
    const below = innerHeight - r.bottom - 18, above = r.top - 18;
    card.style.left = Math.max(12, Math.min(r.left + 28, innerWidth - W - 12)) + 'px';
    if (below >= 300 || below >= above) {
      card.style.top = r.bottom + 5 + 'px'; card.style.bottom = 'auto';
      card.style.maxHeight = Math.max(160, Math.min(below, 560)) + 'px';
    } else {
      card.style.bottom = innerHeight - r.top + 5 + 'px'; card.style.top = 'auto';
      card.style.maxHeight = Math.max(160, Math.min(above, 560)) + 'px';
    }
  }

  function commentNode(c, w) {
    const op = isOp(c, w);
    const box = el('div', 'c' + (+c.depth > 0 ? ' rep' : '') + (op ? ' me' : ''));
    const who = el('div', 'who'), id = el('span', 'id');
    id.append(el('span', 'nm' + (c.user_id ? '' : ' fl'), c.name || 'ㅇㅇ'));
    if (!c.user_id && c.ip) id.append(el('span', 'ip', '(' + c.ip + ')'));
    if (op) id.append(el('span', 'op', '글쓴이'));
    who.append(id, el('span', 'tm', shortTime(c.reg_date)));
    const tx = el('div', 'tx');
    memoInto(tx, c.memo || '');
    box.append(who, tx);
    return box;
  }

  function openCard(row, cell) {
    const no = row.dataset.no, cnt = cmtCount(row);
    const a = titleLink(row);
    const wantBody = S.body && hasView(a);
    if (!cnt && !wantBody) return;
    cardNo = no;
    $('.hd b').textContent = (a?.textContent || '').trim();
    $('.hd span').textContent = '댓글 ' + cnt;
    const bd = $('.bd'), ft = $('.ft');
    const w = writerOf(row);
    const st = { post: wantBody ? 'wait' : null, cm: cnt ? 'wait' : null, d: null };
    const draw = () => {
      if (cardNo !== no) return;
      const kids = [];
      if (st.post === 'wait') kids.push(el('div', 'msg', '글 불러오는 중'));
      else if (st.post === 'fail') kids.push(el('div', 'msg', '글 내용을 못 불러왔어요'));
      else if (st.post) kids.push(st.post);
      if (st.cm === 'wait') kids.push(el('div', 'msg', '댓글 불러오는 중'));
      else if (st.cm === 'fail') kids.push(el('div', 'msg', `댓글을 못 불러왔어요. ${Math.max(1, Math.ceil((pausedUntil - Date.now()) / 1000))}초쯤 뒤에 다시 올려 보세요.`));
      else if (st.d && st.d.list.length) kids.push(...st.d.list.map((c) => commentNode(c, w)));
      else if (st.d && !wantBody) kids.push(el('div', 'msg', '보여 줄 댓글이 없어요'));
      const keep = bd.scrollTop;
      bd.replaceChildren(...kids);
      bd.scrollTop = keep;
      placeCard(cell);
    };
    $('.ft span').textContent = '';
    $('.ft a').href = hasView(a) ? a.href : '#';
    ft.classList.remove('hide');
    card.classList.add('show');
    bd.scrollTop = 0;
    draw();
    if (wantBody) getPost(no, a.href).then((node) => {
      st.post = clonePost(node);
      st.post.className = 'post';
      st.post.querySelectorAll('img').forEach((im) => im.addEventListener('load', () => { if (cardNo === no) placeCard(cell); }));
      draw();
    }, () => { st.post = 'fail'; draw(); });
    if (cnt) getComments(no, cnt, true).then((d) => {
      st.d = d; st.cm = 'ok';
      if (cardNo === no) {
        const shown = d.list.length;
        $('.hd span').textContent = '댓글 ' + Math.max(d.total, shown);
        $('.ft span').textContent = d.total > shown ? `댓글은 앞쪽 ${shown}개만 보여 드려요` : '';
      }
      draw();
    }, () => { st.cm = 'fail'; draw(); });
  }
  function closeCard() { cardNo = null; card.classList.remove('show'); }

  document.addEventListener('mouseover', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    const row = t?.closest(ROW);
    if (row && row.classList.contains('dcp-new')) { row.classList.remove('dcp-new'); countNew(); }
    if (S.preview !== 'hover') return;
    const cell = t?.closest('td.gall_tit');
    if (!cell || !row) return;
    clearTimeout(hideT);
    if (cardNo === row.dataset.no) return;
    clearTimeout(showT);
    showT = setTimeout(() => openCard(row, cell), 260);
  });
  document.addEventListener('mouseout', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    const cell = t?.closest('td.gall_tit');
    if (!cell) return;
    const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
    if (to && cell.contains(to)) return;
    clearTimeout(showT);
    clearTimeout(hideT);
    hideT = setTimeout(closeCard, 240);
  });
  card.addEventListener('mouseenter', () => clearTimeout(hideT));
  card.addEventListener('mouseleave', () => { clearTimeout(hideT); hideT = setTimeout(closeCard, 240); });
  addEventListener('scroll', () => { if (cardNo) closeCard(); }, { passive: true });

  // ---------------------------------------------------------------- 목록에 펼쳐 두기
  const seen = new IntersectionObserver((list) => {
    for (const it of list) if (it.isIntersecting) { seen.unobserve(it.target); fillInline(it.target); }
  }, { rootMargin: '200px 0px' });

  function removeInline(row) {
    const nx = row.nextElementSibling;
    if (nx && nx.classList.contains('dcp-inline')) nx.remove();
    row.classList.remove('dcp-has-inline');
  }

  function inlineBox(row) { // 글 줄 바로 아래의 댓글 칸 (없으면 만듦)
    let tr = row.nextElementSibling;
    if (!tr || !tr.classList.contains('dcp-inline')) {
      tr = el('tr', 'dcp-inline');
      const td = el('td');
      td.colSpan = row.children.length;
      const cell = row.querySelector('td.gall_tit');
      const box = el('div', 'dcp-in' + (S.size === 'm' ? '' : ' dcp-' + S.size));
      box.style.marginLeft = (cell ? cell.offsetLeft : 0) + 'px';
      td.append(box);
      tr.append(td);
      row.after(tr);
      row.classList.add('dcp-has-inline');
    }
    return tr.querySelector('.dcp-in');
  }

  const listOf = (box) => { // 칸 안에서 글 내용 · 댓글 줄이 들어가는 자리 (쓰기 칸과 따로 둠)
    let l = box.querySelector(':scope > .dcp-in-list');
    if (!l) { l = el('div', 'dcp-in-list'); box.prepend(l); }
    return l;
  };

  // '다 펼침'(inline): 글마다 몇 줄씩 미리 깔아 둠 · '눌러 펼침'(click): 댓글 수를 누른 글만 전부 펼침
  function fillInline(row) {
    const mode = S.preview;
    if ((mode !== 'inline' && mode !== 'click') || !row.isConnected) return;
    const click = mode === 'click';
    if (!click && !isNormal(row)) return; // 공지 · 설문은 미리 깔아 두지 않음
    const no = row.dataset.no, cnt = cmtCount(row);
    if (!cnt) { removeInline(row); return; }
    const w = writerOf(row);
    if (click) {
      const l = listOf(inlineBox(row));
      if (!l.children.length) l.replaceChildren(el('div', 'dcp-in-msg', '댓글 불러오는 중'));
    }
    getComments(no, cnt, click).then((d) => {
      if (S.preview !== mode || !row.isConnected) return;
      if (click && !row.classList.contains('dcp-has-inline')) return; // 기다리는 사이에 접음
      if (!d.list.length) {
        if (click) listOf(inlineBox(row)).replaceChildren(el('div', 'dcp-in-msg', '보여 줄 댓글이 없어요'));
        else removeInline(row);
        return;
      }
      const box = inlineBox(row);
      const list = listOf(box);
      const a = titleLink(row);
      let bodyEl = null;
      if (click && S.body && hasView(a)) { // 눌러 펼친 글은 글 내용 · 짤부터
        bodyEl = el('div', 'dcp-in-body', '글 불러오는 중');
        getPost(no, a.href).then((node) => { bodyEl.replaceChildren(...clonePost(node).childNodes); }, () => { bodyEl.textContent = '글 내용을 못 불러왔어요'; });
      }
      const draw = (open) => {
        box.classList.toggle('dcp-open', open);
        const part = open ? d.list : d.list.slice(0, S.lines);
        list.replaceChildren(...(bodyEl ? [bodyEl] : []), ...part.map((c) => {
          const line = el('div', 'dcp-in-line' + (+c.depth > 0 ? ' dcp-rep' : ''));
          const tx = el('span', 'dcp-in-tx');
          memoInto(tx, open ? (c.memo || '') : (c.memo || '').replace(/<br\s*\/?>/gi, ' '));
          const op = isOp(c, w);
          const nm = el('span', 'dcp-in-nm' + (op ? ' dcp-op' : ''), op ? '글쓴이' : (c.name || 'ㅇㅇ'));
          if (!op && !c.user_id && c.ip) nm.append(el('i', null, ' (' + c.ip + ')'));
          nm.title = nm.textContent;
          line.append(nm, tx, el('span', 'dcp-in-tm', shortTime(c.reg_date)));
          return line;
        }));
        const rest = Math.max(d.total, d.list.length) - part.length;
        const acts = el('div', 'dcp-in-acts');
        const btn = (text, fn) => {
          const b = el('button', 'dcp-in-more', text);
          b.type = 'button';
          b.addEventListener('click', fn);
          acts.append(b);
        };
        if (click) btn('접기', () => removeInline(row));
        else if (!open && rest > 0) btn(`댓글 ${rest}개 더 보기`, () => draw(true));
        else if (open && d.list.length > S.lines) btn('접기', () => draw(false));
        if (S.write) {
          btn('댓글 쓰기', () => openWriter(row));
          acts.lastChild.classList.add('dcp-main');
        }
        if (acts.childNodes.length) list.append(acts);
      };
      draw(click || box.classList.contains('dcp-open'));
    }, () => {
      // 막혔으면: 눌러 펼친 글에는 알려 주고, 미리 깔아 두는 쪽은 조용히 건너뜀 (다음 새로고침 때 다시)
      if (click && row.classList.contains('dcp-has-inline')) listOf(inlineBox(row)).replaceChildren(el('div', 'dcp-in-msg', '댓글을 못 불러왔어요. 잠시 뒤에 다시 눌러 보세요.'));
    });
  }

  // 댓글 쓰기: 그 글 화면을 작은 칸에 불러와 디시의 진짜 쓰기 칸(닉네임 · 글 칸 · 디시콘 · 등록)만 보이게 함.
  // 등록은 디시 화면의 원래 프로그램이 그대로 처리함 (로그인 · 디시콘 · 자동입력 방지 포함) — 이 확장은 등록 요청을 만들지 않음.
  // 댓글 목록은 위쪽에 내가 그린 목록을 그대로 두고, 등록되면 다시 받아서 고침.
  const CROP_CSS = `
    html, body { overflow: hidden !important; margin: 0 !important; min-width: 0 !important; width: auto !important; background: #fff !important; }
    body * { visibility: hidden !important; }
    .dcp-keep, .dcp-keep * { visibility: visible !important; }
    #div_con, #div_con *, #div_txtcon, #div_txtcon * { visibility: visible !important; } /* 디시콘 · 글자콘 창: 디시가 댓글 영역 바깥(body 바로 아래)에 붙여 둠 */
    .dcp-keep { position: fixed !important; left: 0 !important; right: 0 !important; top: 0 !important; width: auto !important; min-width: 0 !important;
                margin: 0 !important; padding: 12px !important; box-sizing: border-box !important; border: 0 !important; }
    /* 디시는 이 칸을 폭 1160px 에 맞춰 못 박아 둠 → 좁은 칸에서도 안 밀리게 풀어 줌 */
    .dcp-keep > .fl { float: left !important; width: 132px !important; margin: 0 !important; }
    .dcp-keep > .fl * { max-width: 132px !important; box-sizing: border-box !important; }
    .dcp-keep .cmt_txt_cont { float: none !important; width: auto !important; margin: 0 0 0 144px !important; }
    .dcp-keep .cmt_write, .dcp-keep .cmt_cont_bottm { width: auto !important; }
    .dcp-keep .cmt_write > textarea { width: 100% !important; box-sizing: border-box !important; } /* 쓰기 칸의 글 칸만 — 디시는 디시콘 · 글자콘 창을 누른 단추 바로 뒤(쓰기 칸 안)에 붙여 띄우므로, 아래로 번지는 규칙을 쓰면 그 창 안이 깨짐 */
    .dcp-keep.cmt_edit .cmt_txt_cont { margin-left: 0 !important; } /* 댓글 수정 칸: 디시가 닉네임 칸 · 글 칸을 나란히(flex) 놓음 → 왼쪽 여백을 또 주면 사이가 벌어짐 */
    /* 디시콘 · 글자콘 창: 디시는 누른 단추 바로 뒤에 붙여 그 줄 기준으로 띄움(폭 640px) → 좁은 칸에서는 오른쪽이 잘림. 쓰기 칸 바로 아래 왼쪽 끝에 놓고, 칸이 더 좁으면 줄여서 다 보이게 함 (자리 · 배율은 writeFrame 이 잼) */
    html.dcp-popfix #div_con, html.dcp-popfix #div_txtcon { position: fixed !important; left: 0 !important; right: auto !important; bottom: auto !important; margin: 0 !important;
      zoom: var(--dcp-pop-zoom, 1); top: calc(var(--dcp-pop-top, 120px) / var(--dcp-pop-zoom, 1)) !important; }`;

  // 글 화면을 작은 칸에 불러와 디시의 쓰기 칸만 보이게 한 것을 돌려줌. onPosted = 댓글이 등록됐을 때 부를 것.
  // 댓글 입력창 단추에 넣는 작은 그림 (디시콘 = 접힌 스티커 + 웃는 얼굴 · 글자콘 = 접힌 스티커 + '가' · 등록 = 종이비행기). 그림 파일 없이 그 자리에 직접 그림
  const WICON = {
    sticker: '<path d="M14.5 20.5H7A3.5 3.5 0 013.5 17V7A3.5 3.5 0 017 3.5h10A3.5 3.5 0 0120.5 7v7.5z"/><path d="M20.5 14.5h-3a3 3 0 00-3 3v3"/><path d="M9 9.4v.9M14.4 9.4v.9"/><path d="M8.4 13.3c.8 1.4 2 2.1 3.4 2.1.9 0 1.7-.3 2.3-.8"/>',
    txt: '<path d="M14.5 20.5H7A3.5 3.5 0 013.5 17V7A3.5 3.5 0 017 3.5h10A3.5 3.5 0 0120.5 7v7.5z"/><path d="M20.5 14.5h-3a3 3 0 00-3 3v3"/><text x="10.6" y="14.9" text-anchor="middle">가</text>',
    send: '<path d="M3.4 20.4l17.45-7.48a1 1 0 000-1.84L3.4 3.6a.993.993 0 00-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z"/>',
  };
  const WICON_AT = [['.cmt_cont_bottm > .dccon_guidebox > .tx_dccon', 'sticker', '디시콘'], ['.cmt_cont_bottm > .dccon_guidebox > .tx_txtcon', 'txt', '글자콘'], ['.cmt_cont_bottm > .fr > .repley_add', 'send', '등록']];
  function writeIcons(doc, target) { // 쓰기 칸의 자기 단추에만 (창 안 단추는 건드리지 않음) · 이미 넣었으면 넘김
    for (const [q, name, tip] of WICON_AT) {
      const b = target.querySelector(q);
      if (!b || b.querySelector(':scope > svg.dcp-wi')) continue;
      const s = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      s.setAttribute('viewBox', '0 0 24 24');
      s.setAttribute('class', 'dcp-wi dcp-wi-' + name);
      s.setAttribute('aria-hidden', 'true');
      s.innerHTML = WICON[name]; // 위에 적어 둔 그림 글자만 (바깥 내용 아님)
      b.prepend(s);
      if (!b.getAttribute('title')) b.setAttribute('title', tip);
    }
  }
  function writeFrame(href, onPosted, opt) {
    opt = opt || {};
    const msg = el('div', 'dcp-in-msg', opt.loading || '디시 댓글 쓰기 칸 불러오는 중');
    const fr = el('iframe', 'dcp-wr-frame');
    fr.title = opt.title || '댓글 쓰기';
    if (!sameSite(href)) { msg.textContent = '디시 주소가 아니어서 불러오지 않았어요.'; return { msg, fr }; }
    fr.setAttribute('scrolling', 'no');
    fr.style.height = '0px';
    let ro = null, loads = 0;
    fr.addEventListener('load', () => {
      let doc = null;
      try { doc = fr.contentDocument; } catch (e) { doc = null; }
      if (opt.onLeave && ++loads > 1) { // 칸 안의 디시 화면이 다시 열림: 같은 글 화면이면 다시 잘라 보여 주고, 다른 곳(글을 지워 목록으로 간 것 등)이면 알려 줌
        let same = false;
        try { const u = new URL(doc.location.href), w = new URL(href, location.href); same = u.pathname === w.pathname && u.searchParams.get('no') === w.searchParams.get('no'); } catch (e) { same = false; }
        if (!same) { fr.style.height = '0px'; opt.onLeave(); return; }
      }
      const find = () => (opt.prepare ? opt.prepare(doc) : (opt.pick ? doc.querySelector(opt.pick) : (doc.querySelector('.view_comment .cmt_write_box') || doc.querySelector('.cmt_write_box'))));
      const fail = () => { msg.textContent = opt.fail || '이 글의 댓글 쓰기 칸을 불러오지 못했어요. 글을 열어서 써 주세요.'; msg.hidden = false; fr.style.height = '0px'; };
      let target = null, tries = 0;
      try { target = doc ? find() : null; } catch (e) { target = null; }
      if (!target && doc && opt.prepare) { // 댓글 목록처럼 화면이 뜬 뒤에 늦게 들어오는 것은 조금 기다림 (6초까지)
        const again = () => {
          if (!fr.isConnected) return;
          try { target = find(); } catch (e) { target = null; }
          if (target) ready(); else if (++tries > 24) fail(); else setTimeout(again, 250);
        };
        setTimeout(again, 250);
        return;
      }
      if (!target) { fail(); return; }
      ready();
      function ready() {
      const st = doc.createElement('style');
      st.textContent = CROP_CSS + (opt.css || '');
      doc.head.append(st);
      target.classList.add('dcp-keep');
      try { if (target.matches('.cmt_write_box, .cmt_edit')) writeIcons(doc, target); } catch (e) { /* 못 넣으면 글자 모양 아이콘이 그대로 보임 */ }
      const base = doc.createElement('base'); // 칸 안에서 누른 링크는 바깥 화면에서 열리게
      base.target = opt.target || '_top';
      doc.head.append(base);
      msg.hidden = true;
      const win = doc.defaultView;
      const popfix = target.matches('.cmt_write_box, .cmt_edit'); // 댓글 · 답글 · 수정 쓰기 칸일 때: 디시콘 · 글자콘 창 자리를 맞춤
      if (popfix) doc.documentElement.classList.add('dcp-popfix');
      for (const ev of ['mousemove', 'mousedown', 'keydown', 'wheel']) doc.addEventListener(ev, () => { readTouch = Date.now(); }, { passive: true, capture: true }); // 칸 안에서 움직이는 것도 '읽는 중'
      if (popfix) { // 쓰는 중인지: 글 칸에 커서가 있거나 · 글이 있거나 · 디시콘/글자콘 창이 열려 있을 때 → 글 칸을 키우고(.dcp-typing) 부른 쪽에 알림
        const popOpen = () => ['#div_con', '#div_txtcon'].some((id) => { const pp = doc.querySelector(id); return !!pp && win.getComputedStyle(pp).display !== 'none'; });
        const mark = () => {
          const ta = target.querySelector('textarea');
          const on = !!ta && (doc.activeElement === ta || !!ta.value);
          // 쓰기 칸 안의 단추를 누르는 중(커서가 그 단추에 가 있음)이거나 디시콘 · 글자콘 창이 열려 있으면 모양을 그대로 둠
          // — 안 그러면 누르는 사이에 칸이 접히면서 단추 자리가 바뀌어 눌림이 빗나감 (답글 칸은 글 칸에 커서가 든 채로 열려서 늘 그랬음)
          const ae = doc.activeElement, inside = !!ae && ae !== doc.body && ae !== target && target.contains(ae);
          target.classList.toggle('dcp-typing', on || inside || popOpen());
          if (opt.onTyping) opt.onTyping(on || popOpen());
        };
        for (const ev of ['focusin', 'focusout', 'input', 'click']) doc.addEventListener(ev, () => win.setTimeout(mark, 0), true);
        mark();
      }
      let lastH = -1;
      const fit = () => {
        let h = target.getBoundingClientRect().height;
        if (popfix) {
          const de = doc.documentElement;
          de.style.setProperty('--dcp-pop-top', Math.ceil(h + 4) + 'px');                                              // 쓰기 칸 바로 아래
          de.style.setProperty('--dcp-pop-zoom', String(Math.round(Math.min(1, Math.max(0.5, (de.clientWidth - 2) / 642)) * 1000) / 1000)); // 칸이 640px 보다 좁으면 그만큼 줄임
        }
        if (opt.fitAll) for (const k of target.querySelectorAll('*')) { const r = k.getBoundingClientRect(); if (r.width > 0 && r.height > 0) h = Math.max(h, r.bottom + 6); } // 그 칸 안에 뜨는 창(차단 사유 등)까지
        for (const id of ['#div_con', '#div_txtcon', '#cmt_delpw_box']) { // 디시콘 · 글자콘 창이 열리면 그 아래 끝까지 칸을 늘림
          const pop = doc.querySelector(id);
          if (pop && win.getComputedStyle(pop).display !== 'none') h = Math.max(h, pop.getBoundingClientRect().bottom + 10);
        }
        const hh = Math.ceil(h);
        fr.style.height = hh + 'px';
        if ((typeof opt.keepInView === 'function' ? opt.keepInView() : opt.keepInView) && hh !== lastH && fr.isConnected) fr.scrollIntoView({ block: 'nearest' }); // 칸이 커져서 아래쪽이 가려지면 보이는 데까지 내려 줌
        lastH = hh;
      };
      let raf = 0;
      const later = () => { if (!raf) raf = win.requestAnimationFrame(() => { raf = 0; fit(); }); };
      if (ro) ro.disconnect();
      ro = new ResizeObserver(later);
      ro.observe(target);
      new win.MutationObserver(later).observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] });
      fit();
      if (typeof opt.focus === 'function' ? opt.focus() : opt.focus) { const ta = target.querySelector('textarea'); if (ta) ta.focus(); }
      if (opt.onReady) opt.onReady(doc, target);
      if (opt.doneWhenGone && onPosted) { // 답글 칸 · 수정 칸처럼 일을 마치면 디시가 그 칸을 없애는 것 → 없어지면 끝난 것으로 봄
        let fired = false;
        new win.MutationObserver(() => {
          if (fired || target.isConnected || !fr.isConnected) return;
          fired = true;
          setTimeout(() => { if (fr.isConnected) onPosted(); }, 100);
        }).observe(doc.body, { subtree: true, childList: true });
      }
      // 댓글이 등록 · 삭제되면 디시가 자기 댓글 목록을 다시 그림 → 그 안의 댓글 번호들이 달라졌을 때 알려 줌 (번호들을 같이 넘김: '번호,번호,…|줄 수').
      // 디시는 그때마다 목록 칸(.comment_box)을 통째로 지우고 새로 만들어 끼우므로(comment.js viewComments), 그 칸이 아니라 바뀌지 않는 바깥 칸을 지켜봐야 함.
      // (틀이 처음 댓글을 불러올 때도 한 번 불림 — 받는 쪽이 이미 같은 댓글을 보여 주고 있으면 넘기면 됨)
      const cmtHost = onPosted ? (doc.querySelector('[id^="comment_wrap_"]') || doc.querySelector('.comment_wrap') || doc.querySelector('.view_comment')) : null;
      if (cmtHost) {
        const sig = () => {
          const lis = [...cmtHost.querySelectorAll('.comment_box li, ul.cmt_list li')];
          return [...new Set(lis.map((n) => (/^(?:comment|reply)_li_(\d+)$/.exec(n.id) || [])[1]).filter((v) => v && v !== '0'))].sort().join(',') + '|' + lis.length;
        };
        let last = sig(), t = 0;
        new win.MutationObserver(() => {
          clearTimeout(t);
          t = setTimeout(() => { const now = sig(); if (now !== last && fr.isConnected) { last = now; onPosted(now); } }, 120); // 디시가 자기 목록을 다 고친 직후에 바로
        }).observe(cmtHost, { subtree: true, childList: true });
      }
      } // ready
    });
    fr.src = href;
    return { msg, fr, focus: () => { try { fr.contentDocument.querySelector('.dcp-keep textarea')?.focus(); } catch (e) { /* 아직 안 떴으면 넘어감 */ } } };
  }

  function openWriter(row) {
    const a = titleLink(row);
    if (!hasView(a)) return;
    const no = row.dataset.no;
    const box = inlineBox(row);
    if (box.querySelector(':scope > .dcp-wr')) return; // 이미 열려 있음
    const wr = el('div', 'dcp-wr');
    const acts = el('div', 'dcp-in-acts');
    const close = el('button', 'dcp-in-more', '쓰기 칸 닫기');
    close.type = 'button';
    close.addEventListener('click', () => {
      wr.remove();
      box.classList.remove('dcp-writing');
      cache.delete(no);
      fillInline(row); // 방금 단 댓글까지 다시 받아 보여 줌
    });
    const open = el('a', 'dcp-in-more', '글 열기');
    open.href = a.href;
    acts.append(close, open);
    const f = writeFrame(a.href, () => { if (wr.isConnected) { cache.delete(no); fillInline(row); } });
    wr.append(f.msg, f.fr, acts);
    box.append(wr);
    box.classList.add('dcp-writing');
  }

  // 댓글 수 [n] 을 누르면 그 글 아래로 펼치고, 다시 누르면 접음
  document.addEventListener('click', (e) => {
    if (S.preview !== 'click' || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const a = e.target instanceof Element ? e.target.closest('a.reply_numbox') : null;
    const row = a ? a.closest(ROW) : null;
    if (!row) return;
    e.preventDefault();
    e.stopPropagation();
    if (row.classList.contains('dcp-has-inline')) removeInline(row);
    else fillInline(row);
  }, true);

  function applyPreviewMode() {
    closeCard();
    seen.disconnect();
    if (S.app && IS_LIST) { // 새 화면에서는 읽기 창이 그 일을 함
      document.querySelectorAll('tr.dcp-inline').forEach((n) => n.remove());
      document.querySelectorAll('tr.dcp-has-inline').forEach((n) => n.classList.remove('dcp-has-inline'));
      return;
    }
    if (S.preview === 'inline') rows().forEach((r) => seen.observe(r));
    else {
      queue.length = 0;
      for (const [k, v] of cache) if (v.promise) cache.delete(k);
      for (const [k, v] of postCache) if (v.promise) postCache.delete(k);
      document.querySelectorAll('tr.dcp-inline').forEach((n) => n.remove());
      document.querySelectorAll('tr.dcp-has-inline').forEach((n) => n.classList.remove('dcp-has-inline'));
    }
  }

  // ---------------------------------------------------------------- 자동 새로고침
  let timer = 0, backoff = 0, dueWhileHidden = false, refreshing = false;

  function markRows() {
    for (const r of rows()) {
      const n = cmtCount(r);
      const rn = r.querySelector('.reply_num');
      if (rn) rn.dataset.dcpN = n;
      r.dataset.dcpHeat = n >= 20 ? 3 : n >= 10 ? 2 : n >= 5 ? 1 : 0;
      const rec = +((r.querySelector('.gall_recommend')?.textContent || '').trim()) || 0;
      r.dataset.dcpRec = rec >= 10 ? 2 : rec >= 3 ? 1 : 0;
    }
  }

  function countNew() {
    const n = document.querySelectorAll('tr.ub-content.dcp-new').length;
    const b = $('.new');
    b.textContent = '새 글 ' + n;
    b.classList.toggle('show', n > 0);
  }

  function drawPill() {
    const on = IS_LIST && S.auto;
    pill.classList.toggle('on', on);
    pill.classList.toggle('off', IS_LIST && !S.auto);
    appStatus();
    const lab = $('.lab');
    if (!IS_LIST) lab.textContent = '댓글 미리보기';
    else if (!on) lab.textContent = '자동 새로고침 꺼짐';
    else {
      lab.textContent = '자동 새로고침';
      const s = el('small', null, backoff ? `쉬는 중 · ${backoff}초` : (S.sec >= 60 ? '1분' : S.sec + '초'));
      lab.append(s);
    }
  }

  function restartRing(sec) {
    const pr = $('.ring .pr');
    pill.style.setProperty('--dur', sec + 's');
    pr.style.animation = 'none';
    void pr.getBoundingClientRect();
    pr.style.animation = '';
  }

  function schedule() {
    clearTimeout(timer);
    drawPill();
    if (!IS_LIST || !S.auto) return;
    const sec = backoff || Math.max(MIN_SEC, +S.sec || 10);
    restartRing(sec);
    timer = setTimeout(tick, sec * 1000);
  }

  async function tick() {
    if (document.hidden) { dueWhileHidden = true; return; } // 다른 탭을 보는 동안은 쉼
    if (refreshing) return;
    refreshing = true;
    try {
      const r = await fetch(location.href, { credentials: 'same-origin', cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      merge(await r.text());
      backoff = 0;
    } catch (e) {
      backoff = Math.min(300, (backoff || S.sec) * 2); // 실패하면 간격을 두 배씩 늘림 (최대 5분)
    }
    refreshing = false;
    schedule();
  }

  function merge(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const fresh = [...doc.querySelectorAll(ROW)];
    if (!fresh.length) throw new Error('empty');
    const tk = doc.getElementById('e_s_n_o');
    if (tk && tk.value) token = tk.value;

    const cur = rows();
    const have = new Map(cur.map((r) => [r.dataset.no, r]));
    const normal = cur.filter(isNormal);
    const maxNo = normal.reduce((m, r) => Math.max(m, +r.dataset.no), 0);
    const tbody = (normal[0] || cur[0]).parentElement;
    const anchor = normal[0] || null;
    const adds = [];

    for (const fr of fresh) {
      const mine = have.get(fr.dataset.no);
      if (mine) { if (S.sync || appEl) syncRow(mine, fr); continue; } // 기본은 새 글만 끼워 넣고, 원래 있던 줄은 그대로 둠
      if (isNormal(fr) && +fr.dataset.no > maxNo) adds.push(fr);
    }
    adds.sort((a, b) => b.dataset.no - a.dataset.no);
    for (const fr of adds) {
      const n = document.importNode(fr, true);
      n.classList.add('dcp-new');
      tbody.insertBefore(n, anchor);
      if (S.preview === 'inline') seen.observe(n);
    }
    // 너무 길어지면 아래쪽부터 덜어 냄
    const all = rows().filter(isNormal);
    for (const r of all.slice(MAX_ROWS + moreRows)) { removeInline(r); cache.delete(r.dataset.no); r.remove(); } // 이어 불러온 글만큼은 더 쌓아 둠
    markRows();
    if (adds.length) countNew();
    if (appEl) {
      renderList();
      const news = adds.map((fr) => fr.dataset.no).filter((n) => { if (!fltOn()) return true; const r = rows().find((x) => x.dataset.no === n); return !!r && passFlt(rowData(r)); });
      if (news.length) { if (S.follow) pushFollow(news); else pushPeek(news); }
      const cur = appSel && rows().find((r) => r.dataset.no === appSel);
      if (S.liveCmt && cur && openReload && cmtCount(cur) !== openRowCnt && !appEl.querySelector('.cfr')) openReload(); // 읽고 있는 글에 댓글이 늘었으면 같이 고침 (답글 · 수정 칸을 열어 둔 동안은 미룸 — 다시 그리면 쓰던 칸이 사라짐)
    }
  }

  function syncRow(mine, fr) {
    for (const q of ['td.gall_tit', 'td.gall_count', 'td.gall_recommend']) {
      const a = mine.querySelector(q), b = fr.querySelector(q);
      if (!a || !b || a.textContent.trim() === b.textContent.trim()) continue;
      const before = q === 'td.gall_tit' ? cmtCount(mine) : -1;
      a.replaceWith(document.importNode(b, true));
      if (q === 'td.gall_tit' && cmtCount(mine) !== before) {
        if (!cache.get(mine.dataset.no)?.promise) cache.delete(mine.dataset.no);
        if (S.preview === 'inline' || (S.preview === 'click' && mine.classList.contains('dcp-has-inline'))) fillInline(mine);
      }
    }
  }

  document.addEventListener('visibilitychange', () => {
    pill.classList.toggle('wait', document.hidden);
    if (!document.hidden && dueWhileHidden) { dueWhileHidden = false; tick(); }
  });

  // ════════════════════════════════════════════════════════════════ 새 화면 (3단: 갤러리 목록 · 글 목록 · 읽기 창)
  // 디시 화면은 가려 두고(지우지 않음) 그 안의 글 줄을 읽어서 새로 그림. 자동 새로고침은 가려 둔 디시 목록을 고친 뒤 다시 그리는 식.
  const IC = {
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg>',
    pen: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>',
    gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    out: '<svg viewBox="0 0 24 24"><path d="M14 5h5v5M19 5l-8 8"/><path d="M19 14v4a1 1 0 01-1 1H6a1 1 0 01-1-1V6a1 1 0 011-1h4"/></svg>',
    turn: '<svg viewBox="0 0 24 24"><path d="M19 12a7 7 0 11-2.3-5.2"/><path d="M19 4v4h-4"/></svg>',
    tv: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M10.5 9.8v4.4l3.8-2.2-3.8-2.2z"/></svg>',
    swap: '<svg viewBox="0 0 24 24"><path d="M4 8h14M14 4l4 4-4 4"/><path d="M20 16H6M10 12l-4 4 4 4"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M6 6l8 6-8 6V6z"/><path d="M18 6v12"/></svg>',
    funnel: '<svg viewBox="0 0 24 24"><path d="M4 6h16l-6.2 7.2V18l-3.6 2v-6.8L4 6z"/></svg>',
    pic: '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.5"/><path d="M5 17l4.5-4 3.5 3 2.5-2 4 3.5"/></svg>',
    fold: '<svg viewBox="0 0 24 24"><path d="M14 6l-6 6 6 6"/></svg>',
    up: '<svg viewBox="0 0 24 24"><path d="M12 19V6M6 11.5L12 5.5l6 6"/></svg>',
    sticker: '<svg viewBox="0 0 24 24"><path d="M14.5 20.5H7A3.5 3.5 0 013.5 17V7A3.5 3.5 0 017 3.5h10A3.5 3.5 0 0120.5 7v7.5z"/><path d="M20.5 14.5h-3a3 3 0 00-3 3v3"/><path d="M9 9.4v.9M14.4 9.4v.9"/><path d="M8.4 13.3c.8 1.4 2 2.1 3.4 2.1.9 0 1.7-.3 2.3-.8"/></svg>',
    txtcon: '<svg viewBox="0 0 24 24"><path d="M14.5 20.5H7A3.5 3.5 0 013.5 17V7A3.5 3.5 0 017 3.5h10A3.5 3.5 0 0120.5 7v7.5z"/><path d="M20.5 14.5h-3a3 3 0 00-3 3v3"/><text x="10.6" y="14.9" text-anchor="middle">가</text></svg>',
    send: '<svg viewBox="0 0 24 24"><path class="fl" d="M3.4 20.4l17.45-7.48a1 1 0 000-1.84L3.4 3.6a.993.993 0 00-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z"/></svg>',
    talk: '<svg viewBox="0 0 24 24"><path d="M5 6.5h14a1.5 1.5 0 011.5 1.5v8a1.5 1.5 0 01-1.5 1.5h-6l-4 3v-3H5A1.5 1.5 0 013.5 16V8A1.5 1.5 0 015 6.5z"/></svg>',
    smile: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 007 0"/><path d="M9 9.5v.5M15 9.5v.5"/></svg>',
    star: '<svg viewBox="0 0 24 24"><path d="M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4.1-4 5.7-.8L12 3.8z"/></svg>',
    info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.4"/></svg>',
    user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0114 0"/></svg>',
    exit: '<svg viewBox="0 0 24 24"><path d="M10 5H6a1 1 0 00-1 1v12a1 1 0 001 1h4"/><path d="M14 8l4 4-4 4M18 12H9"/></svg>',
  };
  const svgEl = (name, cls) => { const s = el('span', 'ic' + (cls ? ' ' + cls : '')); s.innerHTML = IC[name]; return s; };
  const RAIL_COLORS = ['#5865f2', '#eb459e', '#23a55a', '#f0b232', '#00a8fc', '#f23f43', '#9b84ee', '#3ba55d'];
  const hueOf = (t) => { let h = 0; for (const ch of t) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
  let appEl = null, appSel = null, appNoticeOpen = false, railWatch = false, meNow = '';
  const knownNos = new Set(); // 목록에 한 번이라도 그린 글 번호
  const rowKeep = new Map();  // 그려 둔 글 줄 (글 번호 → { sig: 그릴 때 쓴 값, cls: 그릴 때의 이름표, node }) — 안 바뀐 줄은 다시 만들지 않음
  // 걸러 보기: 고른 말머리(탭)의 글만 · 짤 있는 글만. 갤러리마다 이 브라우저에 기억해 둠.
  const FLT_KEY = 'dcp-flt-' + GALL;
  let flt = { heads: [], pic: false }, fltOpen = false;
  try {
    const v = JSON.parse(localStorage.getItem(FLT_KEY) || 'null');
    if (v && Array.isArray(v.heads)) flt = { heads: v.heads.filter((h) => typeof h === 'string' && h.length <= 40).slice(0, 30), pic: !!v.pic };
  } catch (e) { /* 적어 둔 것이 없거나 깨졌으면 전체 보기 */ }
  const fltOn = () => flt.heads.length > 0 || flt.pic;
  const hasPic = (d) => /pic|img|movie/.test(d.type);
  const passFlt = (d) => (!flt.heads.length || flt.heads.includes(d.head || '')) && (!flt.pic || hasPic(d));
  const saveFlt = () => { try { if (fltOn()) localStorage.setItem(FLT_KEY, JSON.stringify(flt)); else localStorage.removeItem(FLT_KEY); } catch (e) { /* 못 적어도 이번 화면에서는 됨 */ } };
  let readMap = {};   // 글 번호 -> 읽었을 때의 댓글 수 (이 갤러리 것)
  let readTimer = 0;
  const markRead = (no, cnt) => {
    if (readMap[no] === cnt) return;
    delete readMap[no];
    readMap[no] = cnt;                       // 다시 넣어서 '가장 최근' 자리로
    const keys = Object.keys(readMap);
    for (const k of keys.slice(0, Math.max(0, keys.length - 400))) delete readMap[k];
    clearTimeout(readTimer);
    readTimer = setTimeout(() => {
      if (!store || !GALL) return;
      try { store.get('dcpRead', (got) => { const all = (got && got.dcpRead) || {}; delete all[GALL]; all[GALL] = readMap; const gs = Object.keys(all); for (const g of gs.slice(0, Math.max(0, gs.length - 60))) delete all[g]; store.set({ dcpRead: all }); }); /* 읽은 글 기록은 갤러리 60곳까지만 (오래 안 간 곳부터 지움) */ } catch (e) { /* 저장 못 해도 화면은 그대로 */ }
    }, 800);
  };

  const APP_CSS = `
    .w.in-app .pill { display: none; }
    .w.in-app { --rail: 236px; }
    .w.in-app.slim { --rail: 60px; }
    .w.in-app .panel { right: auto; left: calc(var(--rail) + 10px); bottom: 14px; max-height: calc(100vh - 28px); }
    /* 새 화면이 어두우면 설정 창도 어둡게 (전에는 늘 흰 창이라 어두운 화면에서 혼자 튀었음) */
    .w.k-soft.in-app:not(.app-light) .panel { --bg: #2b2d31; --fg: #f2f3f5; --sub: #b5bac1; --line: #3f4147; --soft: #1e1f22; color: var(--fg); box-shadow: 0 18px 48px rgba(0, 0, 0, .5); scrollbar-color: #4e5058 transparent; }
    .w.k-soft.in-app:not(.app-light) .panel .seg button.on { background: #404249; box-shadow: 0 1px 3px rgba(0, 0, 0, .3); }
    .w.k-soft.in-app.app-light .panel { --bg: #ffffff; --fg: #111214; --sub: #5c5f66; --line: #e3e5e8; --soft: #f2f3f5; color: var(--fg); }
    .w.in-app .toast { right: auto; left: calc(var(--rail) + 10px); bottom: 14px; }
    .app { position: fixed; inset: 0; z-index: 2147482000; display: grid; grid-template-columns: var(--rail, 236px) var(--listw, clamp(390px, 31.4vw, 520px)) minmax(0, 1fr);
           background: var(--b2); color: var(--f1); font-family: "DCP Pretendard", "Malgun Gothic", sans-serif; font-size: 14px; line-height: 1.45; letter-spacing: -.012em;
           -webkit-font-smoothing: antialiased; --a: #5865f2; --s: #b5bac1; --d: #949ba4; --hot: #f23f43; --warm: #f0b232;
           --b0: #1e1f22; --b1: #2b2d31; --b2: #313338; --b3: #383a40; --b4: #404249; --b5: #35373c; --ln: #3a3c43; --ln2: #26282c;
           --f0: #fff; --f1: #f2f3f5; --f2: #e6e8eb; --f3: #dbdee1; --seen: #8e9199; --sb: #1a1b1e; --p1b: #3c4270; --p1f: #c9cdfb; --p2b: #4a3a14; --p2f: #f0b232; }
    /* 밝은 바탕 */
    .app.light { --s: #4e5058; --d: #5f636b; --b0: #e3e5e8; --b1: #f2f3f5; --b2: #ffffff; --b3: #e1e3e7; --b4: #d4d7dc; --b5: #e8eaed; --ln: #dcdfe3; --ln2: #e6e8eb;
                  --f0: #060607; --f1: #111214; --f2: #2e3338; --f3: #313338; --seen: #9a9da6; --sb: #c4c9ce; --p1b: #e0e3ff; --p1f: #4752c4; --p2b: #fff0d1; --p2f: #a35c00; }
    .app svg { display: block; width: 100%; height: 100%; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .app .ic { display: inline-block; flex: none; width: 16px; height: 16px; }
    .app a { color: inherit; text-decoration: none; }
    .app .ell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .app .num { font-variant-numeric: tabular-nums; }
    .app ::-webkit-scrollbar { width: 8px; }
    .app ::-webkit-scrollbar-thumb { background: var(--sb); border-radius: 4px; }
    .app ::-webkit-scrollbar-track { background: transparent; }
    .app .msg { padding: 26px 10px !important; text-align: center !important; color: var(--d) !important; font-size: 13.5px; background: none !important; border: 0 !important; }

    .app .rail { background: var(--b0); padding: 14px 10px 10px; display: flex; flex-direction: column; min-height: 0; }
    .app .brand { display: flex; align-items: center; gap: 9px; padding: 4px 4px 16px 8px; font-size: 16px; font-weight: 800; }
    .app .brand a { display: flex; align-items: center; gap: 9px; margin-right: auto; }
    .app .brand i { flex: none; width: 30px; height: 30px; border-radius: 10px; background: var(--a); color: #fff; display: grid; place-items: center; font-style: normal; font-size: 13px; font-weight: 800; }
    .app .brand .fold { width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; color: var(--d); }
    .app .brand .fold:hover { background: var(--b1); color: var(--f0); }
    .app .brand .fold .ic { width: 16px; height: 16px; }
    /* 왼쪽 칸을 접었을 때: 아이콘만 남김 */
    .w.slim .app .rail { padding: 14px 8px 10px; }
    .w.slim .app .brand { flex-direction: column; gap: 6px; padding: 4px 0 12px; }
    .w.slim .app .brand a { margin: 0; }
    .w.slim .app .brand a span, .w.slim .app .g span, .w.slim .app .me button span:not(.ic) { display: none; }
    .w.slim .app .brand .fold .ic { transform: rotate(180deg); }
    .w.slim .app .rail h6 { height: 1px; padding: 0; margin: 8px 8px; background: var(--b1); font-size: 0; }
    .w.slim .app .g { justify-content: center; padding: 0; height: 40px; }
    .w.slim .app .gs { scrollbar-width: none; }
    .w.slim .app .gs::-webkit-scrollbar { display: none; }
    .w.slim .app .me { padding: 10px 0 2px; align-items: center; }
    .w.slim .app .me button { width: 40px; justify-content: center; padding: 0; }
    .w.slim .app .me .auto i { margin: 0; }
    .app .gfind { flex: none; display: flex; align-items: center; gap: 8px; height: 34px; margin: 0 2px 8px; padding: 0 10px; border-radius: 8px; background: var(--b1); color: var(--d); cursor: text; }
    .app .gfind .ic { width: 15px; height: 15px; }
    .app .gfind input { flex: 1; min-width: 0; align-self: stretch; border: 0; outline: 0; background: none; color: var(--f1); font: inherit; font-size: 13px; }
    .app .gfind input::placeholder { color: var(--d); }
    .app .gfind:focus-within { box-shadow: 0 0 0 2px var(--a); }
    .app .g.gmore i { background: var(--b3) !important; color: var(--s); }
    .app .g.gmore i .ic { width: 14px; height: 14px; }
    .w.slim .app .gfind { width: 40px; height: 40px; margin: 0 auto 6px; padding: 0; justify-content: center; cursor: pointer; }
    .w.slim .app .gfind:hover { background: var(--b3); color: var(--f0); }
    .w.slim .app .gfind input { display: none; }
    .w.slim .app .gfind .ic { width: 17px; height: 17px; }
    .app .rail h6 { margin: 0; padding: 8px 8px 6px; font-size: 12px; font-weight: 700; color: var(--d); }
    .app .gs { flex: 1; min-height: 0; overflow-y: auto; }
    .app .g { display: flex; align-items: center; gap: 10px; height: 40px; padding: 0 8px; border-radius: 8px; color: var(--s); font-weight: 600; cursor: pointer; }
    .app .g:hover { background: var(--b1); color: var(--f0); }
    .app .g i { flex: none; width: 26px; height: 26px; border-radius: 9px; display: grid; place-items: center; font-style: normal; font-size: 12px; font-weight: 800; color: #fff; }
    .app .g.on { background: var(--b4); color: var(--f0); }
    .app .me { margin-top: 8px; padding: 10px 4px 2px; border-top: 1px solid var(--b1); display: flex; flex-direction: column; gap: 4px; }
    .app .me button { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 8px; border-radius: 8px; color: var(--s); font-size: 13px; font-weight: 600; text-align: left; }
    .app .me button:hover { background: var(--b1); color: var(--f0); }
    .app .me .auto i { width: 8px; height: 8px; border-radius: 50%; background: #23a55a; margin: 0 4px; }
    .app .me .auto.off i { background: var(--d); }

    .app .list { background: var(--b1); display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    .app .lh { padding: 16px 16px 0; }
    .app .lh h1 { margin: 0; display: flex; align-items: center; gap: 10px; font-size: 19px; font-weight: 800; letter-spacing: -.03em; }
    .app .lh h1 span { margin-right: auto; }
    .app .lh h1 a { flex: none; height: 32px; padding: 0 13px; border-radius: 8px; background: var(--a); color: #fff; font-size: 13px; font-weight: 700; display: flex; align-items: center; gap: 6px; letter-spacing: -.012em; }
    .app .lh h1 a .ic { width: 15px; height: 15px; }
    .app .srch { display: flex; align-items: center; gap: 8px; height: 34px; margin-top: 12px; padding: 0 11px; border-radius: 8px; background: var(--b0); color: var(--d); }
    .app .srch .ic { width: 15px; height: 15px; }
    .app .srch input { flex: 1; min-width: 0; align-self: stretch; border: 0; outline: 0; background: none; color: var(--f1); font: inherit; font-size: 13px; }
    .app .srch:focus-within { box-shadow: 0 0 0 2px var(--a); }
    .app .srch input::placeholder { color: var(--d); }
    .app .tabs { display: flex; gap: 18px; margin-top: 14px; font-weight: 700; color: var(--d); border-bottom: 1px solid var(--ln); }
    .app .tabs a { padding-bottom: 9px; }
    .app .tabs a:hover { color: var(--s); }
    .app .tabs .on { color: var(--f0); box-shadow: 0 2px 0 var(--a); }
    .app .chips { display: flex; gap: 6px; padding: 10px 16px; overflow-x: auto; scrollbar-width: none; }
    .app .chips::-webkit-scrollbar { display: none; }
    .app .chips a { flex: none; height: 26px; padding: 0 10px; border-radius: 13px; background: var(--b3); color: var(--s); font-size: 12.5px; font-weight: 600; line-height: 26px; }
    .app .chips a:hover { color: var(--f0); }
    .app .chips .on { background: var(--f0); color: var(--b0); }
    .app .chipwrap { position: relative; }
    .app .chips { cursor: grab; user-select: none; }
    .app .chipwrap > button { position: absolute; top: 10px; width: 34px; height: 26px; display: none; align-items: center; color: var(--f0); z-index: 1; }
    .app .chipwrap > button .ic { width: 16px; height: 16px; }
    .app .chipwrap .pl { left: 0; padding-left: 8px; justify-content: flex-start; background: linear-gradient(90deg, var(--b1) 55%, transparent); }
    .app .chipwrap .pr { right: 0; padding-right: 8px; justify-content: flex-end; background: linear-gradient(270deg, var(--b1) 55%, transparent); }
    .app .chipwrap .pr .ic { transform: rotate(180deg); }
    .app .chipwrap.l .pl, .app .chipwrap.r .pr { display: flex; }
    .app .pulse { display: flex; align-items: center; gap: 7px; padding: 0 18px 8px; font-size: 12px; color: var(--d); }
    .app .pulse i { width: 6px; height: 6px; border-radius: 50%; background: #23a55a; box-shadow: 0 0 0 3px rgba(35, 165, 90, .18); }
    .app .pulse b { color: var(--s); font-weight: 700; }
    .app .pulse kbd { margin-left: auto; font: inherit; font-size: 11px; padding: 1px 6px; border-radius: 5px; background: var(--b3); color: var(--s); }
    .app .fbar { position: relative; flex: none; display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 0 12px 8px 16px; }
    .app .fbar .fbtn { display: flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px 0 9px; border-radius: 13px; background: var(--b3); color: var(--s); font-size: 12.5px; font-weight: 700; }
    .app .fbar .fbtn:hover { color: var(--f0); }
    .app .fbar .fbtn .ic { width: 13px; height: 13px; }
    .app .fbar.on .fbtn { background: var(--a); color: #fff; }
    .app .fbar .ftag { height: 26px; padding: 0 9px; border-radius: 13px; background: var(--p1b); color: var(--p1f); font-size: 12.5px; font-weight: 700; line-height: 26px; }
    .app .fbar .fcnt { font-size: 12px; color: var(--d); }
    .app .fbar .fclr { height: 26px; padding: 0 9px; border-radius: 13px; color: var(--s); font-size: 12.5px; font-weight: 700; }
    .app .fbar .fclr:hover { background: var(--b3); color: var(--f0); }
    .app .fbar .fol2 { margin-left: auto; display: flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border-radius: 13px; background: var(--b3); color: var(--s); font-size: 12.5px; font-weight: 700; }
    .app .fbar .fol2 i { width: 7px; height: 7px; border-radius: 50%; background: var(--d); }
    .app .fbar .fol2:hover { color: var(--f0); }
    .app .fbar .fol2.on { background: rgba(35, 165, 90, .18); color: #43d383; }
    .app .fbar .fol2.on i { background: #23a55a; }
    .app.light .fbar .fol2.on { color: #17804a; }
    .app .fpop { position: absolute; left: 12px; right: 12px; top: 32px; z-index: 3; padding: 12px 12px 10px; border-radius: 12px; background: var(--b0); box-shadow: 0 16px 40px rgba(0, 0, 0, .45), 0 0 0 1px var(--ln); }
    .app .fpop h6 { margin: 0 0 8px; font-size: 12px; font-weight: 700; color: var(--d); }
    .app .fpop .opts { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
    .app .fpop .opts button { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border-radius: 14px; background: var(--b3); color: var(--s); font-size: 12.5px; font-weight: 700; }
    .app .fpop .opts button:hover { color: var(--f0); }
    .app .fpop .opts button small { font-size: 11.5px; font-weight: 600; color: var(--d); }
    .app .fpop .opts button.on { background: var(--a); color: #fff; }
    .app .fpop .opts button.on small { color: #dfe2ff; }
    .app .fpop p { margin: 0; font-size: 12px; line-height: 1.5; color: var(--d); }
    .app .r.seen .t { color: var(--seen); font-weight: 500; }
    .app .r.seen.on .t { color: var(--f0); }
    .app.no-seen .r.seen .t { color: var(--f2); font-weight: 600; }
    .app.no-seen .r .cnt em { display: none; }
    .app.no-seen .r .cnt.more { background: var(--b3); color: var(--s); }
    .app.no-fresh .r.fresh::before { display: none; }
    .app.no-fresh .r.fresh .t { color: var(--f2); font-weight: 600; }
    .app.no-pulse .pulse { display: none !important; }
    .app .pulse[hidden] { display: none; }
    .app .fbar .pulse { flex: 0 1 auto; min-width: 0; padding: 0 0 0 4px; white-space: nowrap; overflow: hidden; } /* 탭 필터 줄 안에 (한 줄 아낌) */
    .app .fbar.on .pulse { display: none; } /* 걸러 보는 중에는 고른 탭 · 글 수가 그 자리에 */
    .app .r .cnt em { font-style: normal; margin-right: 5px; color: #fff; }
    .app .r .cnt .ic { width: 12px; height: 12px; margin-right: 4px; opacity: .85; } /* 댓글 수라는 표시 (추천 수 ↑ 와 헷갈리지 않게) */
    .app .r .cnt.more { background: var(--a); color: #dfe2ff; }
    /* Ctrl+K 빠른 이동 창 */
    .app .cmdk { position: absolute; inset: 0; z-index: 5; display: flex; justify-content: center; align-items: flex-start; padding-top: 14vh; background: rgba(0, 0, 0, .55); }
    .app .cmdk .box { width: min(560px, 90vw); border-radius: 14px; background: var(--b1); box-shadow: 0 24px 70px rgba(0, 0, 0, .5); overflow: hidden; }
    .app .cmdk input { width: 100%; height: 54px; padding: 0 18px; border: 0; outline: 0; background: none; color: var(--f1); font: inherit; font-size: 17px; font-weight: 600; border-bottom: 1px solid var(--ln); }
    .app .cmdk input::placeholder { color: var(--d); font-weight: 500; }
    .app .cmdk .res { max-height: 46vh; overflow-y: auto; padding: 6px; }
    .app .cmdk .it { display: flex; align-items: center; gap: 10px; height: 40px; padding: 0 12px; border-radius: 8px; color: var(--s); font-weight: 600; cursor: pointer; }
    .app .cmdk .it small { margin-left: auto; font-size: 12px; font-weight: 500; color: var(--d); }
    .app .cmdk .it.on { background: var(--a); color: #fff; }
    .app .cmdk .it.on small { color: #dfe2ff; }
    .app .rows { flex: 1; min-height: 0; overflow-y: auto; padding: 0 8px 14px; }
    .app .r { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; column-gap: 6px; align-items: center; padding: 9px 10px 10px; border-radius: 8px; cursor: pointer; }
    .app .r:hover { background: var(--b5); }
    .app .r .t { font-size: 15px; font-weight: 600; color: var(--f2); display: flex; align-items: center; gap: 6px; min-width: 0; }
    .app .r .t .ic { width: 15px; height: 15px; color: var(--d); }
    .app .r { position: relative; }
    .app .r.fresh::before { content: ""; position: absolute; left: -8px; top: 50%; width: 4px; height: 10px; margin-top: -5px; border-radius: 0 4px 4px 0; background: var(--f0); }
    .app .r .m { grid-column: 1; margin-top: 3px; font-size: 12.5px; color: var(--d); }
    .app .r .m b { font-weight: 600; color: var(--s); }
    .app img.nk { width: 12px; height: 11px; margin-left: 3px; vertical-align: -1px; border-radius: 0; }
    .app .r .m .tg { display: inline-block; margin-right: 6px; padding: 0 6px; border-radius: 5px; background: var(--b3); color: var(--s); font-size: 11.5px; font-weight: 700; line-height: 17px; vertical-align: 1px; }
    .app .r .m .tg.sp { background: var(--p1b); color: var(--p1f); }
    .app .r .rec { grid-row: 1 / 3; grid-column: 2; height: 22px; padding: 0 8px; border-radius: 11px; border: 1px solid var(--ln); color: var(--s); font-size: 12px; font-weight: 700; display: flex; align-items: center; gap: 4px; }
    .app .r .rec .ic { width: 12px; height: 12px; }
    .app .r .rec.hi { border-color: transparent; background: var(--hot); color: #fff; }
    .app .r .cnt { grid-row: 1 / 3; grid-column: 3; min-width: 28px; height: 22px; padding: 0 8px; border-radius: 11px; background: var(--b3); color: var(--s); font-size: 12px; font-weight: 700; display: flex; align-items: center; justify-content: center; white-space: nowrap; }
    .app .r .cnt.h1 { background: var(--p1b); color: var(--p1f); }
    .app .r .cnt.h2 { background: var(--p2b); color: var(--p2f); }
    .app .r .cnt.h3 { background: var(--hot); color: #fff; }
    .app .r.on, .app .r.on:hover { background: var(--b4); box-shadow: inset 3px 0 0 var(--a); }
    .app .r.on .t, .app .r.fresh .t { color: var(--f0); }
    .app .r.fresh .t { font-weight: 700; }
    .app .r.nt .t { font-size: 13.5px; color: var(--s); font-weight: 600; }
    .app .r.nt.sub { padding: 6px 10px 6px 22px; }
    .app .pager { display: flex; justify-content: center; gap: 8px; padding: 14px 0 4px; }
    .app .pager a { height: 30px; padding: 0 12px; border-radius: 8px; background: var(--b3); color: var(--s); font-size: 12.5px; font-weight: 700; line-height: 30px; }
    .app .pager a:hover { color: var(--f0); }
    .app .pager span { height: 30px; line-height: 30px; padding: 0 6px; color: var(--d); font-size: 12.5px; font-weight: 700; }

    .app .compose { grid-column: 2 / 4; grid-row: 1; z-index: 2; display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--b2); }
    .app .compose .bar { flex: none; display: flex; align-items: center; gap: 10px; height: 52px; padding: 0 16px 0 22px; border-bottom: 1px solid var(--ln2); font-size: 16px; font-weight: 800; }
    .app .compose .bar span { margin-right: auto; }
    .app .compose .bar small { font-size: 12.5px; font-weight: 500; color: var(--d); }
    .app .compose .bar :is(a, button) { height: 32px; padding: 0 12px; border-radius: 8px; background: var(--b3); color: var(--s); font-size: 13px; font-weight: 700; display: flex; align-items: center; gap: 6px; }
    .app .compose .bar :is(a, button):hover { color: var(--f0); }
    .app .compose .dcp-in-msg { padding: 30px; text-align: center; color: var(--d); }
    .app .compose .dcp-in-msg[hidden] { display: none; }
    .app .compose .bar .thm[hidden] { display: none; }
    .app .compose iframe { flex: 1; min-height: 0; width: 100%; border: 0; background: #fff; }
    .app .rail { grid-column: 1; grid-row: 1; }
    .app .list { grid-column: 2; grid-row: 1; }
    .app .read { grid-column: 3; grid-row: 1; }
    /* 중계 화면: 영상 + 옆에서 실시간으로 올라오는 글 (.app.live) · 글 칸 왼쪽이면 .lside · 글을 읽는 중이면 .reading */
    .w.in-app.livew .panel { left: 14px; right: auto; top: 62px; bottom: auto; max-height: calc(100vh - 76px); }
    .w.in-app.livew.lside .panel { left: auto; right: 14px; }
    .w.in-app.livew .toast { left: 14px; right: auto; bottom: 14px; }
    .w.in-app.livew.lside .toast { left: auto; right: 14px; }
    .app .stage { display: none; }
    .app .lh h1 .livebtn { flex: none; display: flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px 0 10px; border-radius: 8px; background: rgba(35, 165, 90, .18); color: #43d383; font-size: 13px; font-weight: 700; letter-spacing: -.012em; }
    .app .lh h1 .livebtn:hover { background: #23a55a; color: #fff; }
    .app .lh h1 .livebtn .ic { width: 17px; height: 17px; }
    .app.light .lh h1 .livebtn { background: rgba(35, 165, 90, .15); color: #17804a; }
    .app.light .lh h1 .livebtn:hover { background: #23a55a; color: #fff; }
    .app.live { grid-template-columns: minmax(0, 1fr) auto var(--llw, clamp(330px, 23vw, 400px)); }
    .app.live .rail { display: none; }
    .app.live .stage { grid-column: 1; grid-row: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0;
                       background: radial-gradient(110% 70% at 50% -10%, color-mix(in srgb, var(--a) 13%, transparent), transparent 62%), var(--b0); }
    .app.live .read { grid-column: 2; display: none; width: var(--lrw, clamp(380px, 28vw, 500px)); background: var(--b2); }
    .app.live.reading .read { display: flex; }
    .app.live .list { grid-column: 3; }
    .app.live.lside { grid-template-columns: var(--llw, clamp(330px, 23vw, 400px)) auto minmax(0, 1fr); }
    /* 칸 폭 조절 손잡이: 칸 사이의 가는 세로 띠 (끌어서 조절 · 두 번 누르면 처음 폭). 보통 화면 = 글 목록 오른쪽 가장자리 · 영상중계 = 글 목록 · 읽는 칸의 영상 쪽 가장자리 */
    .app .grip { position: relative; grid-row: 1; z-index: 3; width: 10px; cursor: col-resize; touch-action: none; outline: none; }
    .app .grip::after { content: ''; position: absolute; top: 0; bottom: 0; left: 4px; width: 3px; border-radius: 2px; background: var(--a); opacity: 0; transition: opacity .12s; }
    .app .grip:hover::after, .app .grip.on::after, .app .grip:focus-visible::after { opacity: .95; }
    .app .grip.gl { grid-column: 2; justify-self: end; margin-right: -5px; }
    .app .grip.gr { display: none; }
    .app.live .grip.gl { grid-column: 3; justify-self: start; margin: 0 0 0 -5px; }
    .app.live.reading .grip.gr { display: block; grid-column: 2; justify-self: start; margin-left: -5px; }
    .app.live.lside .grip.gl { grid-column: 1; justify-self: end; margin: 0 -5px 0 0; }
    .app.live.lside.reading .grip.gr { justify-self: end; margin: 0 -5px 0 0; }
    .app:has(.compose) .grip { display: none; }
    .app.gripping, .app.gripping * { cursor: col-resize !important; user-select: none; }
    .app.gripping iframe { pointer-events: none; }
    @media (prefers-reduced-motion: reduce) { .app .grip::after { transition: none; } }
    /* 영상중계: 글 목록 맨 아래의 '이어 불러오기' 줄 */
    .app .lmore { display: none; }
    .app.live .lmore { display: block; width: 100%; margin: 6px 0 14px; height: 36px; border-radius: 8px; background: var(--b3); color: var(--s); font-size: 12.5px; font-weight: 700; text-align: center; }
    .app.live .lmore:hover:not(:disabled) { background: var(--b4); color: var(--f0); }
    .app.live .lmore:disabled { background: transparent; color: var(--d); cursor: default; }
    .app.live.lside .list { grid-column: 1; }
    .app.live.lside .stage { grid-column: 3; }
    .app.live .lh { padding-bottom: 12px; border-bottom: 1px solid var(--ln); }
    .app.live .lh h1 :is(.gfav, .ginf) { display: none; } /* 갤러리 이름이 잘리지 않게: 별 · 정보 단추는 보통 화면에서 */
    .app.live .list { box-shadow: -1px 0 0 var(--ln2); }
    .app.live.lside .list { box-shadow: 1px 0 0 var(--ln2); }
    .app.live :is(.srch, .tabs, .chipwrap, .pager) { display: none; }
    .app.live .lh h1 .livebtn { display: none; }
    .app.live .fbar { padding-top: 10px; }
    .app.live .fbar .pulse { padding-top: 0; }
    .app.live .pulse kbd { display: none; }
    .app.live .rows { padding-top: 6px; }
    .app.live .rh { padding: 16px 20px 12px; }
    .app.live .rh h2 { font-size: 20px; }
    .app.live .scroll { padding: 16px 20px 8px; }
    .app.live .dock { margin: 8px 20px 16px; }
    .app.live .peek .ph { padding-left: 16px; }
    .app.live .peek .pb { padding: 2px 16px 12px; }
    @keyframes dcp-in { from { opacity: 0; transform: translateY(-10px); } to { opacity: 1; transform: none; } }
    @keyframes dcp-glow { from { background: var(--p1b); } to { background: transparent; } }
    .app.live .r.in { animation: dcp-in .35s ease-out, dcp-glow 2.6s ease-out; }
    @media (prefers-reduced-motion: reduce) { .app.live .r.in { animation: none; } }
    .app.live .compose { position: absolute; top: 0; bottom: 0; right: 0; width: min(1040px, 74vw); z-index: 4; box-shadow: -24px 0 60px rgba(0, 0, 0, .45); }
    .app.live.lside .compose { right: auto; left: 0; box-shadow: 24px 0 60px rgba(0, 0, 0, .45); }
    .app .sbar { flex: none; display: flex; align-items: center; gap: 8px; height: 62px; padding: 0 16px 0 22px; }
    .app .sbar .tag { flex: none; display: flex; align-items: center; gap: 8px; height: 30px; margin-right: 6px; padding: 0 13px 0 11px; border-radius: 15px; background: rgba(35, 165, 90, .16); color: #43d383; font-size: 13.5px; font-weight: 800; letter-spacing: -.02em; }
    .app.light .sbar .tag { color: #17804a; }
    .app .sbar .tag i { width: 8px; height: 8px; border-radius: 50%; background: #23a55a; }
    .app .sbar form { flex: 1 1 320px; min-width: 0; max-width: 600px; display: flex; gap: 6px; }
    .app .sbar input { flex: 1; min-width: 0; height: 38px; padding: 0 16px; border: 0; outline: 0; border-radius: 19px; background: var(--b1); color: var(--f1); font: inherit; font-size: 13.5px; }
    .app .sbar input::placeholder { color: var(--d); }
    .app .sbar input:focus { box-shadow: 0 0 0 2px var(--a); }
    .app .sbar button { flex: none; display: flex; align-items: center; gap: 6px; height: 34px; padding: 0 13px; border-radius: 17px; background: var(--b1); color: var(--s); font-size: 13px; font-weight: 700; white-space: nowrap; }
    .app .sbar button:hover { background: var(--b3); color: var(--f0); }
    /* 영상을 틀어 둔 동안(.play)에는 긴 주소 칸을 접고 [주소 바꾸기]만 — 누르면(.edit) 주소 칸이 다시 나옴 */
    .app .sbar button.chg { display: none; }
    @container dcpstage (max-width: 640px) { /* 영상 칸이 좁으면 주소 칸은 제 줄로 내려감 (찌그러지지 않게) */
      .app .stage:is(:not(.play), .edit) .sbar { flex-wrap: wrap; height: auto; min-height: 62px; row-gap: 8px; padding-top: 14px; padding-bottom: 10px; }
      .app .stage:is(:not(.play), .edit) .sbar form { order: 9; flex: 1 0 100%; max-width: none; }
    }
    .app .stage.play:not(.edit) .sbar form { display: none; }
    .app .stage.play:not(.edit) .sbar button.chg { display: flex; }
    .app .sbar button .ic { width: 16px; height: 16px; }
    .app .sbar .go, .app .sbar .go:hover { background: var(--a); color: #fff; }
    .app .sbar .go:hover { filter: brightness(1.12); }
    .app .sbar .sp { flex: 1 1 0; }
    .app .sbar .fol.on, .app .sbar .fol.on:hover { color: #23a55a; background: rgba(35, 165, 90, .14); }
    .app.live .stage { container-type: inline-size; container-name: dcpstage; }
    @container dcpstage (max-width: 900px) { .app .sbar button:not(.go, .chg) > span:not(.ic) { display: none; } .app .sbar button:not(.go, .chg) { padding: 0 10px; } }
    @container dcpstage (max-width: 520px) { .app .sbar button.chg > span:not(.ic) { display: none; } .app .sbar button.chg { padding: 0 10px; } } /* [주소 바꾸기]는 연필 그림만으로는 뜻을 알기 어려워 자리가 있는 한 글자를 둠 */
    .app .rh .top .fw { flex: none; height: 24px; padding: 0 10px; border-radius: 12px; background: var(--p1b); color: var(--p1f); font-size: 12px; font-weight: 700; }
    .app .rh .top .fw[hidden] { display: none; }
    .app .rh .top .fw.off { background: var(--b3); color: var(--s); }
    .app .screen { flex: 1; min-height: 0; margin: 2px 22px 22px; display: grid; place-items: center; container-type: size; } /* 검은 통 없이, 바탕 위에 영상만 둥근 카드로 */
    .app .screen .vid { width: min(100cqw, 100cqh * 16 / 9); aspect-ratio: 16 / 9; border-radius: 16px; overflow: hidden; background: #000; box-shadow: 0 26px 64px rgba(0, 0, 0, .5), 0 0 0 1px rgba(255, 255, 255, .07); }
    .app.light .screen .vid { box-shadow: 0 22px 54px rgba(30, 35, 80, .28), 0 0 0 1px rgba(0, 0, 0, .06); }
    .app .screen .vid :is(iframe, video) { display: block; width: 100%; height: 100%; border: 0; background: #000; }
    .app .screen .hint { max-width: 520px; padding: 34px 32px; border-radius: 18px; background: var(--b1); text-align: center; color: var(--s); box-shadow: 0 0 0 1px var(--ln2); }
    .app .screen .hint b { display: block; font-size: 22px; font-weight: 800; letter-spacing: -.03em; color: var(--f0); }
    .app .screen .hint p { margin: 10px 0 0; font-size: 14.5px; line-height: 1.7; }
    .app .screen .hint em { display: block; margin-top: 14px; font-style: normal; font-size: 14px; font-weight: 700; color: #f0b232; }
    .app .screen .hint em[hidden] { display: none; }
    .app .read { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    .app .main { flex: 1; min-height: 0; display: flex; flex-direction: column; }
    .app .peek { flex: none; max-height: 44%; display: flex; flex-direction: column; min-height: 0; background: var(--b1); border-bottom: 2px solid var(--a); }
    .app .peek[hidden] { display: none; }
    .app .peek .ph { flex: none; display: flex; align-items: center; gap: 8px; padding: 10px 14px 8px 20px; }
    .app .peek .ph em { flex: none; font-style: normal; height: 22px; padding: 0 9px; border-radius: 11px; background: var(--a); color: #fff; font-size: 12px; font-weight: 800; line-height: 22px; }
    .app .peek .ph b { min-width: 0; font-size: 16px; font-weight: 800; letter-spacing: -.02em; cursor: pointer; }
    .app .peek .ph b:hover { text-decoration: underline; }
    .app .peek .ph small { flex: none; font-size: 12.5px; color: var(--d); margin-right: auto; }
    .app .peek .ph button { flex: none; height: 28px; min-width: 28px; padding: 0 9px; border-radius: 7px; background: var(--b3); color: var(--s); font-size: 12.5px; font-weight: 700; display: grid; place-items: center; }
    .app .peek .ph button:hover { color: var(--f0); }
    .app .peek .ph button .ic { width: 15px; height: 15px; }
    .app .peek .ph .nx .ic { transform: rotate(180deg); }
    .app .peek .pb { flex: 1; min-height: 0; overflow-y: auto; padding: 2px 20px 14px; font-size: 15px; line-height: 1.7; color: var(--f3); word-break: break-all; }
    .app .peek .pb div { min-height: .4em; }
    .app .peek .pb :is(img, video) { display: block; max-width: min(100%, 420px); max-height: 260px; width: auto; height: auto; margin: 6px 0; border-radius: 8px; }
    .app .peek .pb .dcp-more { color: var(--d); font-size: 13px; }
    .app .none { margin: auto; color: var(--d); font-size: 15px; text-align: center; line-height: 1.7; }
    .app .none .keys { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px 16px; margin: 18px 0 0; font-size: 12.5px; }
    .app .none .keys kbd { display: inline-block; min-width: 22px; padding: 1px 6px; border-radius: 5px; background: var(--b3); color: var(--s); font: inherit; font-weight: 700; text-align: center; }
    .app .rh { padding: 18px 28px 14px; border-bottom: 1px solid var(--ln2); }
    .app .rh .top { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; color: var(--d); font-size: 12.5px; font-weight: 600; } /* 좁으면 단추 줄(.x)이 아래로 내려감 — 넘쳐서 닫기 단추가 잘리지 않게 */
    .app .rh .top em { flex: none; white-space: nowrap; font-style: normal; padding: 2px 8px; border-radius: 6px; background: var(--b4); color: var(--s); }
    .app .rh .top .x { margin-left: auto; display: flex; gap: 6px; }
    .app .rh .top .x :is(a, button) { width: 30px; height: 30px; border-radius: 8px; display: grid; place-items: center; color: var(--s); }
    .app .rh .top .x :is(a, button):hover { background: var(--b4); color: var(--f0); }
    .app .rh .top .x .ic { width: 17px; height: 17px; }
    .app .rh .top > span.ell { min-width: 0; flex: 0 1 auto; }
    .app .rh .top .x .tx { width: auto; padding: 0 9px; font-size: 12.5px; font-weight: 700; white-space: nowrap; }
    .app .rh .top .x .tx[hidden] { display: none; }
    .app .cm .n .cact { margin-left: auto; display: flex; gap: 2px; }
    .app .cm .n .cact button { height: 22px; padding: 0 7px; border-radius: 6px; font-size: 12px; font-weight: 600; color: var(--d); }
    .app .cm .n .cact button:hover { background: var(--b3); color: var(--f0); }
    .app .cfr { margin: 2px 0 8px 0; }
    .app .cfr .dcp-in-msg { padding: 8px 2px; color: var(--d); font-size: 13px; }
    .app .cfr .dcp-in-msg[hidden] { display: none; }
    .app .cfr iframe { display: block; width: 100%; border: 0; border-radius: 10px; background: var(--b2); }
    .app .cfr .cask { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 10px; background: var(--b1); font-size: 13.5px; color: var(--f2); }
    .app .cfr .cask button { height: 28px; padding: 0 12px; border-radius: 8px; background: var(--b3); color: var(--s); font-size: 12.5px; font-weight: 700; }
    .app .cfr .cask .yes { margin-left: auto; background: var(--hot); color: #fff; }
    .app .alarms { position: absolute; left: calc(var(--rail, 236px) + 12px); bottom: 14px; z-index: 4; display: flex; flex-direction: column; gap: 7px; width: min(400px, 80vw); }
    .app .alist { display: flex; flex-direction: column; gap: 8px; }
    /* 알림 묶음: 둘 이상이면 가장 새 것 한 장만 보이고, 뒤에 겹쳐 있는 모양 + '알림 N개' 머리 */
    .app .ahead { align-self: flex-start; display: flex; align-items: center; gap: 2px; height: 30px; padding: 0 4px 0 12px; border-radius: 15px; background: var(--b0);
                  box-shadow: 0 8px 24px rgba(0, 0, 0, .4), 0 0 0 1px var(--ln); font-size: 12.5px; font-weight: 700; color: var(--s); }
    .app .ahead[hidden] { display: none; }
    .app .ahead span { margin-right: 6px; }
    .app .ahead b { color: var(--f0); }
    .app .ahead button { height: 24px; padding: 0 9px; border-radius: 12px; font-size: 12px; font-weight: 700; color: var(--s); }
    .app .ahead button:hover { background: var(--b3); color: var(--f0); }
    .app .alarms.grp:not(.open) .alist { gap: 0; }
    .app .alarms.grp:not(.open) .alm:not(:last-child) { display: none; }
    .app .alarms.grp:not(.open) .alist::before { content: ''; order: -1; height: 7px; margin: 0 16px -1px; border-radius: 10px 10px 0 0; background: var(--b1); box-shadow: 0 0 0 1px var(--ln); }
    .app .alarms.grp.many:not(.open) .alist::after { content: ''; order: -2; height: 6px; margin: 0 30px -1px; border-radius: 9px 9px 0 0; background: var(--b3); box-shadow: 0 0 0 1px var(--ln); }
    .app .alarms.open .alist { max-height: min(60vh, 520px); margin: -2px; padding: 2px; overflow-y: auto; scrollbar-width: thin; border-radius: 13px; }
    .app .alarms.open .alm { flex: none; box-shadow: 0 0 0 1px var(--ln); }
    .app.live .alarms { left: 14px; }
    .app.live.lside .alarms { left: auto; right: 14px; }
    .app .alm { display: flex; align-items: center; gap: 10px; padding: 10px 8px 10px 14px; border-radius: 12px; background: var(--b0); box-shadow: 0 12px 32px rgba(0, 0, 0, .45), 0 0 0 1px var(--ln); animation: dcp-in .25s ease-out; }
    .app .alm > i { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--a); }
    .app .alm .tx { flex: 1; min-width: 0; font-size: 13.5px; font-weight: 600; line-height: 1.45; color: var(--f1); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-all; }
    .app .alm .acol { flex: 1; min-width: 0; }
    .app .alm .acv { margin-top: 4px; padding-left: 8px; border-left: 2px solid var(--b4); font-size: 13px; font-weight: 500; line-height: 1.45; color: var(--s); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-all; }
    .app .alm .go { flex: none; height: 30px; padding: 0 12px; border-radius: 8px; background: var(--a); color: #fff; font-size: 12.5px; font-weight: 700; }
    .app .alm .x { flex: none; width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; color: var(--d); }
    .app .alm .x:hover { background: var(--b3); color: var(--f0); }
    .app .alm .x .ic { width: 14px; height: 14px; }
    .app .srch .st { flex: none; height: 26px; margin-right: -5px; padding: 0 2px; border: 0; outline: 0; border-radius: 6px; background: var(--b3); color: var(--s); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
    .app .srch .st option, .app .pager .ln option { background: var(--b0); color: var(--f1); }
    .app .pager { flex-wrap: wrap; row-gap: 6px; }
    .app .pager a { min-width: 30px; padding: 0 9px; text-align: center; }
    .app .pager span.on { min-width: 30px; padding: 0 9px; border-radius: 8px; background: var(--a); color: #fff; text-align: center; }
    .app .pager .ln { height: 30px; padding: 0 6px; border: 0; outline: 0; border-radius: 8px; background: var(--b3); color: var(--s); font: inherit; font-size: 12.5px; font-weight: 700; cursor: pointer; }
    .app .who { cursor: pointer; }
    .app .who:hover { text-decoration: underline; }
    /* 이름표 'who' 는 옛 미리보기 창의 규칙(.who — 한 줄 차지 · 작고 흐린 글씨)과 겹침 → 새 화면에서는 글자처럼 흐르게 되돌림 */
    .app .cm .n .who { display: inline !important; margin: 0 !important; font-size: inherit !important; color: var(--f1) !important; }
    .app .rh .by .who { display: inline !important; margin: 0 !important; font-size: inherit !important; color: var(--s) !important; }
    .app .umenu { position: absolute; z-index: 6; width: 200px; padding: 6px; border-radius: 10px; background: var(--b0); box-shadow: 0 14px 36px rgba(0, 0, 0, .5), 0 0 0 1px var(--ln); }
    .app .umenu b { display: block; padding: 6px 10px 8px; font-size: 13px; font-weight: 800; color: var(--f1); }
    .app .umenu a { display: flex; align-items: center; height: 32px; padding: 0 10px; border-radius: 6px; color: var(--s); font-size: 13px; font-weight: 600; }
    .app .umenu a:hover { background: var(--b3); color: var(--f0); }
    .app .cmore { display: block; width: 100%; height: 36px; margin: 8px 0 4px; border-radius: 8px; background: var(--b1); color: var(--s); font-size: 13px; font-weight: 700; }
    .app .cmore:hover { color: var(--f0); }
    .app .rh h2 { margin: 8px 0 0; font-size: 24px; font-weight: 800; letter-spacing: -.035em; line-height: 1.3; word-break: break-all; }
    .app .rh .by { margin-top: 8px; font-size: 13px; color: var(--d); }
    .app .rh .by b { color: var(--s); font-weight: 600; }
    .app .scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 20px 28px 8px; }
    .app .body { font-size: 16px; line-height: 1.8; color: var(--f3); word-break: break-all; }
    .app .body div { min-height: .5em; }
    .app .body :is(img, video) { display: block; max-width: min(100%, 640px); max-height: 640px; width: auto; height: auto; margin: 8px 0; border-radius: 10px; }
    .app .body .dcp-more { color: var(--d); font-size: 13px; }
    .app .dcp-vid { display: block; width: min(100%, 640px); aspect-ratio: 16 / 9; height: auto; border: 0; border-radius: 10px; margin: 8px 0; background: #000; }
    .app .peek .dcp-vid { width: min(100%, 420px); }
    .app .dcp-vidbtn { display: inline-flex; align-items: center; gap: 8px; height: 40px; margin: 6px 0; padding: 0 16px; border-radius: 10px; font-size: 14px; font-weight: 700; cursor: pointer; background: var(--b0); color: var(--f0); }
    .app .dcp-vidbtn:hover { background: var(--a); color: #fff; }
    .app .dcp-vidbtn small { font-size: 12px; font-weight: 500; color: var(--d); }
    .app .dcp-vidbtn:hover small { color: #dfe2ff; }
    .app .vote { display: flex; align-items: center; gap: 8px; margin: 16px 0 20px; min-height: 34px; }
    .app .vote { flex-wrap: wrap; }
    .app .vote button { display: flex; align-items: center; height: 34px; padding: 0 13px; border-radius: 8px; background: var(--b1); font-size: 13.5px; font-weight: 700; color: var(--s); cursor: pointer; }
    .app .vote button.vup { color: var(--p1f); background: var(--p1b); }
    .app .vote button:hover { filter: brightness(1.2); }
    .app .vote .dcp-in-msg { color: var(--d); font-size: 13.5px; }
    .app .vote .dcp-in-msg[hidden] { display: none; }
    .app .vote iframe { display: block; width: 440px; max-width: 100%; border: 0; border-radius: 12px; background: var(--b2); }
    .app .ch { display: flex; align-items: center; gap: 5px; font-size: 13px; font-weight: 700; color: var(--d); padding: 12px 0 8px; border-top: 1px solid var(--ln); }
    .app .ch .csort { margin-left: auto; display: flex; gap: 2px; }
    .app .ch .csort button { height: 24px; padding: 0 8px; border-radius: 6px; font-size: 12px; font-weight: 700; color: var(--d); }
    .app .ch .csort button:hover { background: var(--b3); color: var(--f0); }
    .app .ch .csort button.on { background: var(--b4); color: var(--f0); }
    .app .ch b { color: var(--f0); }
    .app .cm { padding: 8px 0; }
    .app .cm .n { font-size: 14px; font-weight: 700; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .app .cm .n small { font-size: 11.5px; font-weight: 500; color: var(--d); }
    .app .cm .n em { font-style: normal; padding: 0 6px; border-radius: 6px; background: var(--a); color: #fff; font-size: 11px; font-weight: 700; line-height: 1.6; }
    .app .cm .x { margin-top: 1px; font-size: 14.5px; line-height: 1.55; color: var(--f3); word-break: break-all; white-space: pre-wrap; }
    .app .cm .x img { display: block; height: 96px; width: auto; border-radius: 8px; margin-top: 4px; }
    ${TC_CSS}
    .app .cm .x > .dcp-tc, .app .cm .x > .dcp-tc2 { margin-top: 5px; } /* 더블콘 안쪽 칸까지 밀리면 위쪽 둥근 모서리가 잘려 보임 */
    /* 글 속 투표: 디시 투표 틀을 그대로 (디시 색 그대로 · 높이는 디시가 알려 주는 대로) */
    .app .dcp-pollbox { max-width: 520px; margin: 10px 0; }
    .app .dcp-pollbox iframe { display: block; width: 100%; min-height: 60px; border: 0; border-radius: 12px; background: #fff; }
    .app .dcp-pollbox.fr iframe { min-height: 0; border-radius: 0; background: transparent; }
    .app .dcp-pollbox .dcp-in-msg { padding: 8px 0; color: var(--d); font-size: 13px; }
    .app .dcp-pollbox .dcp-in-msg[hidden] { display: none; }
    .app .dcp-pollnote { margin-top: 6px; font-size: 12px; color: var(--d); }
    .app .dcp-pollnote button { margin-left: 4px; padding: 0; color: var(--l); font-size: 12px; text-decoration: underline; text-underline-offset: 2px; }
    .app .dcp-poll { color: var(--d); }
    .app .cm.rep { margin-left: 14px; padding-left: 14px; border-left: 2px solid var(--ln); }
    .app .dock { flex: none; margin: 3px 23px 4px; }
    .app .scroll .dock { margin: 14px 0 22px; }
    .app .cms .msg.empty { padding: 8px 0 0 !important; text-align: left !important; }
    .app .write { width: calc(100% - 10px); margin: 5px 5px 14px; display: flex; align-items: center; gap: 10px; height: 52px; padding: 0 7px 0 20px; border-radius: 26px; background: #2b2d31; color: var(--d); font-size: 15px; cursor: text;
                  box-shadow: 0 4px 14px rgba(0, 0, 0, .26), inset 0 0 0 1px rgba(255, 255, 255, .09); }
    .app.light .write { background: #fff; box-shadow: 0 4px 14px rgba(20, 24, 60, .10), inset 0 0 0 1px rgba(0, 0, 0, .11); }
    .app .write:hover { box-shadow: 0 6px 20px rgba(88, 101, 242, .28), inset 0 0 0 2px var(--a); }
    .app .write span:first-child { margin-right: auto; }
    .app .write .ic { width: 23px; height: 23px; margin: 0 7px; color: var(--s); }
    .app .write .ic svg { stroke-width: 1.65; overflow: visible; }
    .app .write .ic svg text { fill: currentColor; stroke: none; font: 800 9.6px "Malgun Gothic", "맑은 고딕", sans-serif; }
    .app .write b { width: 38px; height: 38px; margin-left: 6px; border-radius: 50%; background: var(--b4); color: var(--s); font-size: 0; display: grid; place-items: center; }
    .app .write b .ic { width: 19px; height: 19px; margin: 0 0 0 1px; color: inherit; }
    .app .write b .ic svg .fl { fill: currentColor; stroke: none; }
    .app .dock .dcp-in-msg { padding: 12px 4px; color: var(--d); font-size: 13.5px; }
    .app .dock .dcp-in-msg[hidden] { display: none; }
    .app .dock iframe { display: block; width: 100%; border: 0; background: var(--b2); }
    /* 미리 불러 둔 디시 칸(hidden)은 누르기 전까지 정말로 안 보이게 — 위의 'iframe { display: block }' 규칙들이 hidden 을 이겨서 마우스만 올려도 칸이 비쳤음 */
    .app iframe[hidden] { display: none !important; }
    /* 글 본문: 글쓴이가 넣은 색 · 양식 (paintPost 가 입힘) */
    .app .body { --dcp-fs: 16px; }
    .app .peek .pb { --dcp-fs: 15px; }
    .app :is(.body, .pb) a.dcp-a { color: var(--p1f); text-decoration: underline; text-underline-offset: 2px; }
    .app :is(.body, .pb) a.dcp-a:hover { color: var(--f0); }
    .app :is(.body, .pb) [data-al="center"] :is(img, video, .dcp-vid) { margin-left: auto; margin-right: auto; }
    .app :is(.body, .pb) [data-al="right"] :is(img, video, .dcp-vid) { margin-left: auto; margin-right: 0; }
    .app :is(.body, .pb) [data-bg-on] { border-radius: 3px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
    /* 내 글 · 내 댓글 이름표 */
    .app .mtag { display: inline-block; margin-right: 6px; padding: 0 6px; border-radius: 5px; background: rgba(35, 165, 90, .18); color: #43d383; font-size: 11.5px; font-weight: 700; line-height: 17px; vertical-align: 1px; white-space: nowrap; }
    .app.light .mtag { color: #0f6b3c; }
    .app .cm .n .mtag { margin-right: 0; }
    /* 새로 달린 댓글: 4초쯤 옅은 색으로 */
    .app .cm.cnew { border-radius: 6px; animation: dcp-cnew 4.4s ease-out; }
    @keyframes dcp-cnew { 0%, 40% { background-color: var(--p1b); box-shadow: 0 0 0 6px var(--p1b); } 100% { background-color: transparent; box-shadow: 0 0 0 6px transparent; } }
    @media (prefers-reduced-motion: reduce) { .app .cm.cnew { animation: none; background-color: var(--p1b); box-shadow: 0 0 0 6px var(--p1b); } }
    /* 고른 글 줄: 바탕이 밝아지므로 보조 글씨도 한 단계 진하게 */
    .app .r.on .m { color: var(--s); }
    /* 키보드로 옮겼을 때 어디에 있는지 (마우스로 누를 때는 안 보임) */
    .app :is(button, a, select, summary):focus-visible { outline: 2px solid var(--a); outline-offset: 2px; }
    .app.light .lh h1 .livebtn { color: #0f6b3c; }
    .app .srch .st:focus-visible, .app .pager .ln:focus-visible { outline: 2px solid var(--a); outline-offset: 1px; }
    .app .srch:focus-within { box-shadow: 0 0 0 2px var(--a); }
    .app.light .lh h1 .livebtn:hover { color: #fff; }
    @media (prefers-reduced-motion: reduce) { .app .alm, .app .r.in { animation: none !important; } }
    /* 짤 크게 보기 */
    .app :is(.body, .pb) img.dcp-pic:not(.dcp-ogpic) { cursor: zoom-in; }
    .app .zoom { position: absolute; inset: 0; z-index: 8; display: grid; place-items: center; background: rgba(0, 0, 0, .88); cursor: zoom-out; }
    .app .zoom img { max-width: 96vw; max-height: 94vh; width: auto; height: auto; border-radius: 6px; box-shadow: 0 20px 60px rgba(0, 0, 0, .6); }
    /* 링크 카드 (디시의 og 카드와 같은 짜임: 왼쪽 그림 104px + 제목 · 설명 · 주소) */
    .app :is(.body, .pb) .dcp-og { display: flex; width: min(100%, 640px); height: 105px; margin: 8px 0; border: 1px solid var(--ln); border-radius: 10px; overflow: hidden; background: var(--b1); color: inherit; text-decoration: none; line-height: 1.5; text-align: left; }
    .app :is(.body, .pb) a.dcp-og:hover { border-color: var(--a); }
    .app .dcp-og .dcp-ogi { flex: none; width: 104px; min-height: 0; display: grid; place-items: center; border-right: 1px solid var(--ln); background: var(--b3); }
    .app .dcp-og .dcp-ogi:empty::before { content: "\\2197"; font-size: 28px; line-height: 1; color: var(--d); }
    .app .dcp-og .dcp-ogi img { display: block; width: 100% !important; height: 100% !important; max-width: none !important; max-height: none !important; margin: 0 !important; border-radius: 0 !important; object-fit: cover; }
    .app .dcp-og .dcp-ogt { flex: 1; min-width: 0; min-height: 0; padding: 12px 14px; display: flex; flex-direction: column; justify-content: center; }
    .app .dcp-og .dcp-ogt > div { min-height: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .app .dcp-og .dcp-ogh { font-size: 14.5px; font-weight: 700; color: var(--f0); }
    .app .dcp-og .dcp-ogd { margin-top: 2px; font-size: 13px; color: var(--f3); }
    .app .dcp-og .dcp-ogl { margin-top: 9px; font-size: 12.5px; color: var(--p1f); }
    /* 추천 · 비추천 단추의 숫자 */
    .app .vote button b { margin-left: 6px; font-size: 14.5px; font-weight: 800; color: var(--f0); }
    .app .vote button.vup b { color: inherit; }
    .app .vote button small { margin-left: 9px; font-size: 11.5px; font-weight: 600; opacity: .8; }
    .app .vote button small[hidden] { display: none; }
    .app .vote button.vup.on { box-shadow: inset 0 0 0 2px var(--a); }
    .app .vote .vhold { flex: 0 0 100%; }
    .app .vote .vhold[hidden] { display: none; }
    /* 글 아래: 공유 · 스크랩 · 신고 (디시가 띄우는 창을 그 아래에 불러옴) */
    .app .vote button.va { padding: 0 10px; background: none; color: var(--d); font-weight: 600; }
    .app .vote button.va:hover { background: var(--b1); color: var(--f0); filter: none; }
    .app .vote button.va1 { margin-left: 6px; }
    .app .vlyr { margin: -10px 0 18px; }
    .app .vlyr[hidden] { display: none; }
    .app .vlyr .dcp-in-msg { padding: 2px 2px 0; color: var(--d); font-size: 13.5px; }
    .app .vlyr .dcp-in-msg[hidden] { display: none; }
    .app .vlyr iframe { display: block; width: 520px; max-width: 100%; border: 0; border-radius: 12px; background: var(--b2); }
    /* 갤러리 이름 옆: 즐겨찾기 별 · 갤러리 정보 */
    .app .lh { position: relative; }
    .app .lh h1 > span.ell { margin-right: 0; }
    .app .lh h1 .hbtn { flex: none; width: 28px; height: 28px; margin-left: -4px; border-radius: 8px; display: grid; place-items: center; color: var(--d); }
    .app .lh h1 .hbtn:hover { background: var(--b3); color: var(--f0); }
    .app .lh h1 .hbtn .ic { width: 17px; height: 17px; margin: 0; }
    .app .lh h1 .hbtn[hidden] { display: none; }
    .app .lh h1 .gfav.on { color: var(--warm); }
    .app .lh h1 .gfav.on svg { fill: currentColor; }
    .app .lh h1 .ginf { margin-right: auto; }
    .app .ginfo { position: absolute; left: 12px; right: 12px; top: 54px; z-index: 4; max-height: min(600px, 78vh); overflow-y: auto; padding: 14px; border-radius: 12px; background: var(--b0); box-shadow: 0 16px 40px rgba(0, 0, 0, .45), 0 0 0 1px var(--ln); font-size: 13px; }
    .app .ginfo .gtop { display: flex; align-items: center; gap: 12px; }
    .app .ginfo .gtop img { flex: none; width: 56px; height: 56px; border-radius: 12px; object-fit: cover; background: var(--b3); }
    .app .ginfo .gnm { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .app .ginfo .gnm b { font-size: 16px; font-weight: 800; color: var(--f0); word-break: break-all; }
    .app .ginfo .gnm small { font-size: 12px; color: var(--d); }
    .app .ginfo .gx { flex: none; align-self: flex-start; width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; color: var(--d); }
    .app .ginfo .gx:hover { background: var(--b3); color: var(--f0); }
    .app .ginfo .gx .ic { width: 14px; height: 14px; }
    .app .ginfo .gdesc { margin: 12px 0 0; font-size: 13.5px; line-height: 1.6; color: var(--f2); word-break: break-all; }
    .app .ginfo .gdesc.dim { color: var(--d); }
    .app .ginfo dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px 14px; margin: 14px 0 0; padding-top: 12px; border-top: 1px solid var(--ln); }
    .app .ginfo dt { font-size: 12px; font-weight: 700; color: var(--d); line-height: 22px; white-space: nowrap; }
    .app .ginfo dd { margin: 0; display: flex; flex-wrap: wrap; gap: 4px 6px; color: var(--f2); line-height: 22px; }
    .app .ginfo dd span { padding: 0 8px; border-radius: 6px; background: var(--b3); font-size: 12.5px; word-break: break-all; }
    .app .ginfo dd span:only-child { padding: 0; background: none; font-size: 13px; }
    .app .ginfo .gadr { display: flex; align-items: center; gap: 8px; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--ln); }
    .app .ginfo .gadr code { flex: 1; min-width: 0; font: inherit; font-size: 12.5px; color: var(--s); user-select: all; word-break: break-all; }
    .app .ginfo :is(.gadr, .grel) button { flex: none; height: 28px; padding: 0 11px; border-radius: 8px; background: var(--b3); color: var(--s); font-size: 12.5px; font-weight: 700; }
    .app .ginfo :is(.gadr, .grel) button:hover { color: var(--f0); }
    .app .ginfo .gadr .gf.on { background: var(--p2b); color: var(--p2f); }
    .app .ginfo .grel { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 10px; }
    .app .ginfo .grel h6 { margin: 0 4px 0 0; font-size: 12px; font-weight: 700; color: var(--d); }
    .app .ginfo .grel a { height: 26px; padding: 0 10px; border-radius: 13px; background: var(--b3); color: var(--s); font-size: 12.5px; font-weight: 600; line-height: 26px; }
    .app .ginfo .grel a:hover { color: var(--f0); }
    .app .ginfo .grel em { font-style: normal; font-size: 12.5px; color: var(--d); }
    /* 매니저: 글 관리 단추 칸 · 댓글 관리 칸 (디시 것을 불러옴) */
    .app .rh .top .x .tx.on { background: var(--b4); color: var(--f0); }
    .app .rh .mfr { margin-top: 12px; padding: 8px 10px; border-radius: 10px; background: var(--b1); }
    .app :is(.mfr, .mcfr) .dcp-in-msg { padding: 4px 2px; color: var(--d); font-size: 13px; }
    .app :is(.mfr, .mcfr) .dcp-in-msg[hidden] { display: none; }
    .app :is(.mfr, .mcfr) iframe { display: block; width: 100%; border: 0; border-radius: 8px; background: var(--b2); }
    .app .mcfr { margin: 4px 0 12px; }
    .app .ch .cmng { margin-left: 8px; height: 24px; padding: 0 9px; border-radius: 6px; background: var(--b3); color: var(--s); font-size: 12px; font-weight: 700; }
    .app .ch .cmng:hover { color: var(--f0); }
    .app .ch .cmng.on { background: var(--a); color: #fff; }
    .app .ch .cmng[hidden] { display: none; }
    /* 왼쪽 칸: 최근 방문 지우기 */
    .app .g .gdel { flex: none; width: 22px; height: 22px; margin-left: auto; margin-right: -2px; border-radius: 6px; display: none; place-items: center; color: var(--d); }
    .app .g:hover .gdel { display: grid; }
    .app .g .gdel:hover { background: var(--b4); color: var(--f0); }
    .app .g .gdel .ic { display: block; width: 12px; height: 12px; }
    .app .rail h6 { display: flex; align-items: center; }
    .app .rail h6 button { margin-left: auto; height: 20px; padding: 0 6px; border-radius: 5px; font-size: 11.5px; font-weight: 600; color: var(--d); opacity: 0; }
    .app .rail:hover h6 button, .app .rail h6 button:focus-visible { opacity: 1; }
    .app .rail h6 button:hover { background: var(--b1); color: var(--f0); }
    .w.slim .app .g .gdel, .w.slim .app .rail h6 button { display: none !important; }
    /* 왼쪽 칸 아래: 로그인 · 로그아웃 */
    .app .me .login { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 8px; border-radius: 8px; color: var(--s); font-size: 13px; font-weight: 600; }
    .app .me .login:hover { background: var(--b1); color: var(--f0); }
    .w.slim .app .me .login { width: 40px; justify-content: center; padding: 0; }
    .w.slim .app .me .login span:not(.ic) { display: none; }
  `;
  // 디시 쓰기 칸(댓글 · 답글 · 댓글 수정)을 새 화면의 입력 줄 모양으로 (칸 안쪽 디시 화면에 들어가는 규칙):
  //   둥근 한 칸 안에 글 칸 + 오른쪽에 디시콘 · 글자콘 · 등록 · 로그인한 내 닉네임 칸은 접음(유동의 닉네임 · 비밀번호 칸은 왼쪽에 그대로) · 쓰기 시작하면(.dcp-typing) 글 칸이 커짐.
  //   칸 · 단추는 전부 디시 것 그대로 — 자리와 색만 바꿈.
  const APP_WRITE_BASE = `
    html, body { background: var(--w-bg) !important; }
    .dcp-keep { padding: 0 !important; border: 0 !important; background: transparent !important; }
    .dcp-keep > .fl { width: 118px !important; }
    .dcp-keep > .fl * { max-width: 118px !important; }
    .dcp-keep > .fl:has(.user_info_input.id), .dcp-keep > .fl:has(.user_info_input.dis) { display: none !important; }
    .dcp-keep .user_info_input { background: var(--w-in) !important; border: 0 !important; border-radius: 8px !important; }
    .dcp-keep .user_info_input * { color: var(--w-s) !important; background: transparent !important; border-color: var(--w-hov) !important; }
    .dcp-keep .cmt_txt_cont { float: none !important; width: auto !important; margin: 0 !important; display: flex !important; flex-wrap: wrap; align-items: flex-end; gap: 4px 8px; padding: 6px 8px 6px 14px !important;
      border: 0 !important; border-radius: 10px !important; background: var(--w-box) !important; box-sizing: border-box !important; }
    .dcp-keep:has(> .fl .user_info_input:not(.id):not(.dis)) .cmt_txt_cont { margin-left: 128px !important; }
    .dcp-keep .cmt_txt_cont:focus-within { box-shadow: inset 0 0 0 2px var(--w-ac); }
    .dcp-keep .cmt_write { position: relative !important; flex: 1 1 220px; min-width: 0 !important; width: auto !important; height: auto !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important; float: none !important; }
    .dcp-keep .cmt_write > textarea { display: block !important; width: 100% !important; height: 34px !important; min-height: 0 !important; max-height: none !important; margin: 0 !important; padding: 7px 0 !important; border: 0 !important; outline: 0 !important;
      background: transparent !important; color: var(--w-f) !important; font-size: 14.5px !important; line-height: 20px !important; resize: none !important; box-sizing: border-box !important; overflow-y: auto !important; }
    .dcp-keep.dcp-typing .cmt_write > textarea { height: 74px !important; }
    .dcp-keep .cmt_textarea_label { display: block !important; position: absolute !important; left: 0 !important; right: 0 !important; top: 7px !important; height: 20px !important; margin: 0 !important; padding: 0 !important; background: transparent !important;
      color: var(--w-d) !important; font-size: 13.5px !important; line-height: 20px !important; white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important; pointer-events: none !important; }
    .dcp-keep.dcp-typing .cmt_textarea_label { display: none !important; }
    .dcp-keep .cmt_textarea_label br { display: none !important; }
    .dcp-keep .cmt_cont_bottm { flex: 0 0 auto; display: flex !important; align-items: center; gap: 6px; width: auto !important; height: auto !important; margin: 0 0 0 auto !important; padding: 0 !important; float: none !important; }
    .dcp-keep .dccon_guidebox { position: static !important; display: flex !important; align-items: center; gap: 2px; float: none !important; margin: 0 !important; }
    .dcp-keep .cmt_cont_bottm > .fr { float: none !important; display: flex !important; align-items: center; gap: 6px; margin: 0 !important; }
    /* 아래 단추 규칙은 쓰기 칸 자기 단추(디시콘 · 글자콘 · 등록 · 취소 · 저장)에만 — 창 안의 단추로 번지지 않게 바로 아래 자식만 고름 */
    .dcp-keep .cmt_cont_bottm > :is(.dccon_guidebox, .fr) > button, .dcp-keep .cmt_cont_bottm > button { height: 32px !important; width: auto !important; min-width: 0 !important; margin: 0 !important; padding: 0 10px !important; border: 0 !important; border-radius: 8px !important; background: transparent !important;
      color: var(--w-s) !important; font-size: 13px !important; font-weight: 600 !important; line-height: 32px !important; letter-spacing: 0 !important; box-sizing: border-box !important; cursor: pointer; }
    .dcp-keep .cmt_cont_bottm > :is(.dccon_guidebox, .fr) > button:hover, .dcp-keep .cmt_cont_bottm > button:hover { background: var(--w-hov) !important; color: var(--w-f) !important; }
    .dcp-keep .cmt_cont_bottm > :is(.dccon_guidebox, .fr) > button > .sp_img { display: none !important; }
    .dcp-keep .cmt_cont_bottm > .fr > :is(.repley_add, .btn_cmt_edit_save), .dcp-keep .cmt_cont_bottm > .fr > :is(.repley_add, .btn_cmt_edit_save):hover { padding: 0 15px !important; background: var(--w-ac) !important; color: #fff !important; font-weight: 700 !important; }
    .dcp-keep .cmt_cont_bottm > .fr > .btn_cmt_edit_cancel { background: var(--w-hov) !important; }
    .dcp-keep .cmt_cont_bottm > .fr > .cmt_timer { color: var(--w-s) !important; font-size: 12.5px !important; }
    /* ── 입력창 모양 (1.7.28 · 사용자가 고른 '요즘 채팅 입력창식'): 쉬는 동안은 둥근 한 줄, 쓰기 시작하면 카드로 펼쳐짐. 아이콘은 글자 모양이라 그림 파일을 안 씀. 단추 규칙은 바로 아래 자식만(창 안으로 안 번지게) */
    .dcp-keep { padding: 5px 5px 14px !important; }
    .dcp-keep .cmt_txt_cont { flex-wrap: nowrap !important; align-items: center !important; gap: 6px !important; min-height: 52px !important; padding: 7px 7px 7px 20px !important; border-radius: 26px !important; background: var(--w-card) !important;
      box-shadow: 0 4px 14px var(--w-sh), inset 0 0 0 1px var(--w-line) !important; transition: box-shadow .14s ease; }
    .dcp-keep .cmt_txt_cont:focus-within, .dcp-keep.dcp-typing .cmt_txt_cont { box-shadow: 0 6px 20px var(--w-glow), inset 0 0 0 2px var(--w-ac) !important; }
    .dcp-keep.dcp-typing .cmt_txt_cont { flex-direction: column !important; align-items: stretch !important; gap: 8px !important; padding: 14px 10px 10px 18px !important; border-radius: 22px !important; }
    .dcp-keep .cmt_write > textarea { font-size: 15px !important; }
    .dcp-keep.dcp-typing .cmt_write { flex: none !important; padding-bottom: 20px !important; }
    .dcp-keep.dcp-typing .cmt_write > textarea { height: 64px !important; padding: 2px 8px 2px 0 !important; }
    .dcp-keep .cmt_textarea_label { font-size: 0 !important; }
    .dcp-keep .cmt_textarea_label::before { content: "댓글 쓰기"; font-size: 15px; color: var(--w-d); }
    .dcp-keep.dcp-typing .cmt_textarea_label { display: block !important; top: auto !important; bottom: 0 !important; right: 8px !important; height: 16px !important; font-size: 11px !important; line-height: 16px !important; } /* 글 칸 아래에 작게 · 자리(폭)를 밀어내지 않게 띄워서 놓음 */
    .dcp-keep.dcp-typing .cmt_textarea_label::before { content: none; }
    .dcp-keep .cmt_cont_bottm, .dcp-keep .dccon_guidebox { gap: 6px !important; }
    .dcp-keep.dcp-typing .cmt_cont_bottm { width: 100% !important; margin: 0 !important; justify-content: space-between !important; }
    .dcp-keep.dcp-typing .dccon_guidebox { margin-left: -8px !important; }
    .dcp-keep .cmt_cont_bottm > .fr { margin-left: auto !important; }
    .dcp-keep .cmt_cont_bottm > .fr > .repley_add { order: 9; }
    .dcp-keep .cmt_cont_bottm > .dccon_guidebox > button { display: inline-flex !important; align-items: center; justify-content: center; gap: 6px; width: 38px !important; height: 38px !important; padding: 0 !important; border-radius: 19px !important; font-size: 0 !important; line-height: 1 !important; }
    .dcp-keep.dcp-typing .cmt_cont_bottm > .dccon_guidebox > button { width: auto !important; padding: 0 13px 0 10px !important; background: var(--w-chip) !important; font-size: 12.5px !important; font-weight: 700 !important; }
    .dcp-keep .cmt_cont_bottm > .dccon_guidebox > button:hover { background: var(--w-hov) !important; }
    .dcp-keep svg.dcp-wi { flex: none; display: block; width: 23px; height: 23px; fill: none; stroke: currentColor; stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; overflow: visible; }
    .dcp-keep svg.dcp-wi text { fill: currentColor; stroke: none; font: 800 9.6px "Malgun Gothic", "맑은 고딕", sans-serif; }
    .dcp-keep svg.dcp-wi-send { width: 19px; height: 19px; fill: currentColor; stroke: none; transform: translateX(1px); }
    .dcp-keep.dcp-typing .cmt_cont_bottm > .dccon_guidebox > button > svg.dcp-wi { width: 20px; height: 20px; }
    .dcp-keep .cmt_cont_bottm > .dccon_guidebox > button.tx_dccon:not(:has(> svg.dcp-wi))::before { content: "☺"; font-family: "Segoe UI Symbol", sans-serif; font-size: 21px; font-weight: 400; line-height: 1; }
    .dcp-keep .cmt_cont_bottm > .dccon_guidebox > button.tx_txtcon:not(:has(> svg.dcp-wi))::before { content: "가"; display: inline-grid; place-items: center; width: 19px; height: 19px; box-sizing: border-box; border: 1.8px solid currentColor; border-radius: 5px; font-size: 11px; font-weight: 800; line-height: 1; }
    .dcp-keep .cmt_cont_bottm > .fr > .repley_add, .dcp-keep .cmt_cont_bottm > .fr > .repley_add:hover { display: inline-flex !important; align-items: center; justify-content: center; width: 38px !important; height: 38px !important; padding: 0 !important; border-radius: 50% !important; background: var(--w-hov) !important; color: var(--w-s) !important; font-size: 0 !important; line-height: 1 !important; }
    .dcp-keep .cmt_cont_bottm > .fr > .repley_add:hover, .dcp-keep.dcp-typing .cmt_cont_bottm > .fr > .repley_add { background: var(--w-ac) linear-gradient(140deg, #7a84ff, rgba(122, 132, 255, 0) 62%) !important; color: #fff !important; } /* 바탕색 위에 옅은 빛 (그림이 안 그려져도 색은 남음) */
    .dcp-keep.dcp-typing .cmt_cont_bottm > .fr > .repley_add { box-shadow: 0 4px 14px var(--w-glow), inset 0 1px 0 rgba(255, 255, 255, .22); }
    .dcp-keep .cmt_cont_bottm > .fr > .repley_add:active { transform: scale(.94); }
    .dcp-keep .cmt_cont_bottm > .dccon_guidebox > button { color: var(--w-s) !important; transition: background .12s ease, color .12s ease; }
    .dcp-keep .cmt_cont_bottm > .dccon_guidebox > button:hover { color: var(--w-f) !important; }
    .dcp-keep .cmt_cont_bottm > .fr > .repley_add:not(:has(> svg.dcp-wi))::before { content: "↑"; font-family: "Segoe UI", sans-serif; font-size: 20px; font-weight: 700; }
    .dcp-keep .cmt_cont_bottm > .fr > :is(.btn_cmt_edit_save, .btn_cmt_edit_cancel) { height: 36px !important; padding: 0 16px !important; border-radius: 18px !important; }
  `;
  const APP_WRITE_CSS = `
    :root { --w-bg: #313338; --w-box: #383a40; --w-in: #1e1f22; --w-f: #f2f3f5; --w-s: #b5bac1; --w-d: #80848e; --w-hov: #404249; --w-ac: #5865f2; --w-card: #2b2d31; --w-line: rgba(255, 255, 255, .09); --w-glow: rgba(88, 101, 242, .32); --w-chip: rgba(255, 255, 255, .07); --w-sh: rgba(0, 0, 0, .26); }` + APP_WRITE_BASE + `
    /* 디시콘 · 글자콘 창도 어둡게: 창을 통째로 뒤집고(흰 바탕 → 어두운 회색), 디시콘 그림 · 글자콘 미리보기 · 색 고르는 동그라미는 원래 색으로 되돌림 */
    #div_con, #div_txtcon { filter: invert(.9) hue-rotate(180deg) !important; border-radius: 10px !important; }
    #div_con img, #div_con video, #div_txtcon img, #div_txtcon video, #div_txtcon .coment_dccon_txt, #div_txtcon .btn_color, #div_con .btn_blue, #div_txtcon .btn_blue { filter: invert(1) contrast(1.25) hue-rotate(180deg) !important; }
  `;
  const APP_WRITE_CSS_L = `
    :root { --w-bg: #ffffff; --w-box: #e8eaed; --w-in: #ffffff; --w-f: #111214; --w-s: #4e5058; --w-d: #6d717a; --w-hov: #d4d7dc; --w-ac: #5865f2; --w-card: #ffffff; --w-line: rgba(0, 0, 0, .11); --w-glow: rgba(88, 101, 242, .24); --w-chip: rgba(0, 0, 0, .055); --w-sh: rgba(20, 24, 60, .10); }` + APP_WRITE_BASE;

  // ── 글쓰기 · 글 수정 화면: 디시의 진짜 화면(#write_wrap)을 그대로 두고 모양만 새 화면에 맞춤 — 말머리 · 제목 · 편집기(summernote) · 임시저장 · 등록은 전부 디시 것 그대로 움직임.
  //    구조는 저장해 둔 디시 글쓰기 화면 기준 (.write_subject · #subject · .note-editor · #write_option_box · .btn_box.write). 이 화면이 아니면(#write_wrap 이 없으면) 입히지 않음.
  const APP_COMPOSE_BASE = `
    html, body { min-width: 0 !important; background: var(--c-bg) !important; color: var(--c-f) !important; scrollbar-color: var(--c-hov) transparent; }
    /* 글쓰기와 상관없는 디시 머리 · 꼬리 · 광고 */
    .skip, .dcheader, .gnb_bar, #visit_history, .visit_bookmark, .dcfoot, .login_box, .stickyunit_rail, .rightbanner1, ins.adsbygoogle, .kakao_ad_area,
    main#container > section > header, main#container > section > article:not(#write_wrap), #write_wrap form > div[style*="height:90px"] { display: none !important; }
    .dcwrap, #container, #container > section { width: auto !important; min-width: 0 !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important; }
    #write_wrap { max-width: 880px !important; margin: 0 auto !important; padding: 24px 22px 44px !important; border: 0 !important; background: transparent !important;
                  font-family: "DCP Pretendard", "Malgun Gothic", sans-serif !important; letter-spacing: -.012em; }
    #write_wrap fieldset, #write_wrap form > .clear { margin: 0 !important; padding: 0 !important; border: 0 !important; }
    #write_wrap form > input[style*="width:0px"] { opacity: 0 !important; }   /* 디시가 자동 채움을 막으려고 둔 크기 0 짜리 칸 (자국만 안 보이게) */
    /* 말머리: 동그란 단추 줄 */
    #write_wrap .write_subject { display: flex !important; align-items: flex-start; gap: 10px; min-width: 0 !important; width: auto !important; margin: 0 0 14px !important; padding: 0 !important; border: 0 !important; background: transparent !important; }
    #write_wrap .write_subject::before, #write_wrap .write_subject .obstruct::after { display: none !important; }
    #write_wrap .write_subject > .tit { float: none !important; flex: none; width: auto !important; height: 30px !important; background: transparent !important; color: var(--c-d) !important; font-size: 12.5px !important; font-weight: 700 !important; line-height: 30px !important; font-family: inherit !important; }
    #write_wrap .subject_list { float: none !important; display: flex !important; flex-wrap: wrap; gap: 6px; max-width: none !important; margin: 0 !important; }
    #write_wrap .subject_list li { float: none !important; max-width: none !important; height: 30px !important; margin: 0 !important; padding: 0 13px !important; border-radius: 15px !important; background: var(--c-in) !important;
                                   color: var(--c-s) !important; font-size: 13px !important; font-weight: 700 !important; line-height: 30px !important; font-family: inherit !important; text-shadow: none !important; }
    #write_wrap .subject_list li:not(.not):not(.sel):hover { background: var(--c-hov) !important; color: var(--c-f) !important; }
    #write_wrap .subject_list li.sel { background: var(--c-ac) !important; color: #fff !important; }
    #write_wrap .subject_list li.sel.red { background: #da373c !important; }
    #write_wrap .subject_list li.not { opacity: .42; }
    /* 제목 · (비로그인) 닉네임 · 비밀번호 칸 */
    #write_wrap .input_box { border: 0 !important; background: transparent !important; }
    #write_wrap .put_inquiry { border: 0 !important; border-radius: 9px !important; background: var(--c-box) !important; color: var(--c-f) !important; font-family: inherit !important; box-sizing: border-box !important; outline: 0 !important; }
    #write_wrap .put_inquiry:focus { box-shadow: inset 0 0 0 2px var(--c-ac) !important; }
    #write_wrap .input_write_tit { position: relative; float: none !important; clear: both; width: auto !important; margin: 0 !important; }
    #write_wrap .input_write_tit .put_inquiry { width: 100% !important; height: 50px !important; padding: 0 16px !important; border-radius: 10px !important; font-size: 18px !important; font-weight: 700 !important; }
    #write_wrap .input_write_tit .txt_placeholder { left: 16px !important; top: 0 !important; line-height: 50px !important; font-size: 18px !important; font-weight: 700 !important; color: var(--c-d) !important; }
    #write_wrap .txt_placeholder { color: var(--c-d) !important; }
    #write_wrap .write_infobox { margin: 10px 2px 4px !important; color: var(--c-d) !important; font-size: 12px !important; }
    #write_wrap .write_infobox p::before { display: none !important; }
    #write_wrap .write_infobox p > button { color: var(--c-s) !important; }
    /* 임시저장 */
    #write_wrap .temporary_save_box { height: 28px !important; margin: 8px 0 8px !important; }
    #write_wrap .temporary_save_box .btn_whiteblack { height: 28px !important; padding: 0 11px !important; margin-left: 6px !important; border: 0 !important; border-radius: 8px !important; background: var(--c-in) !important; color: var(--c-s) !important;
                                                      font-size: 12.5px !important; font-weight: 700 !important; line-height: 28px !important; font-family: inherit !important; }
    #write_wrap .temporary_save_box .btn_whiteblack:hover { background: var(--c-hov) !important; color: var(--c-f) !important; }
    #write_wrap .temporary_save_box .btn_temp_load .num { top: 0 !important; color: var(--c-acf) !important; }
    #write_wrap .tmpsave_time { color: var(--c-d) !important; font-size: 12px !important; }
    /* 편집기: 도구 줄 + 글 칸을 한 덩어리로 */
    #write_wrap .note-editor.note-frame { margin-top: 0 !important; border: 0 !important; border-radius: 12px !important; background: var(--c-box) !important; color: var(--c-f) !important; box-shadow: none !important; }
    #write_wrap .note-toolbar { padding: 8px 8px 5px !important; border: 0 !important; border-bottom: 1px solid var(--c-line) !important; border-radius: 12px 12px 0 0 !important; background: var(--c-box) !important; }
    #write_wrap .note-toolbar .note-btn:not(.note-color-btn) { border: 0 !important; border-radius: 7px !important; background-color: transparent !important; color: var(--c-s) !important; box-shadow: none !important; font-family: inherit; }
    #write_wrap .note-toolbar .note-btn:not(.note-color-btn):hover, #write_wrap .note-toolbar .note-btn:not(.note-color-btn).active, #write_wrap .note-toolbar .note-btn:not(.note-color-btn):focus-visible { background-color: var(--c-hov) !important; color: var(--c-f) !important; }
    #write_wrap .note-toolbar .note-btn label { color: inherit !important; }
    /* 'HTML' 칸: 디시는 폭 1020 에 맞춘 자리(left 940px)에 두므로, 도구 줄 오른쪽 끝에 붙게 고침 */
    #write_wrap .note-toolbar > .note-btn-group:first-of-type { position: static !important; }
    #write_wrap .note-toolbar > .note-btn-group:first-of-type > .note-btn { left: auto !important; right: 8px !important; top: 13px !important; }
    #write_wrap .note-toolbar .note-btn-group { border-color: var(--c-line) !important; }
    #write_wrap .note-toolbar .note-color-btn { border: 1px solid rgba(128, 128, 128, .35) !important; border-radius: 3px !important; }   /* 색 고르기 칸은 고른 색 그대로 */
    #write_wrap .note-dropdown-menu { border: 0 !important; border-radius: 10px !important; background: var(--c-pop) !important; color: var(--c-f) !important; box-shadow: 0 12px 32px rgba(0, 0, 0, .4), 0 0 0 1px var(--c-line) !important; }
    #write_wrap .note-dropdown-item { color: var(--c-f) !important; }
    #write_wrap .note-dropdown-item:hover { background: var(--c-hov) !important; }
    #write_wrap .note-palette-title { border-color: var(--c-line) !important; color: var(--c-s) !important; }
    #write_wrap .note-color-reset, #write_wrap .note-color-select { border: 0 !important; border-radius: 6px !important; background: var(--c-in) !important; color: var(--c-s) !important; }
    #write_wrap .note-editing-area, #write_wrap .note-editable { background: var(--c-box) !important; }
    #write_wrap .note-editable { padding: 16px 18px !important; color: var(--c-f) !important; }
    #write_wrap .note-codable { background: var(--c-pop) !important; color: var(--c-f) !important; }
    #write_wrap .note-placeholder, #write_wrap .wrt_guide_preview_inn { color: var(--c-d) !important; }
    #write_wrap .note-statusbar { border: 0 !important; border-radius: 0 0 12px 12px !important; background: var(--c-box) !important; }
    #write_wrap .note-statusbar .note-resizebar .note-icon-bar { border-color: var(--c-hov) !important; }
    #write_wrap .note-popover { border: 0 !important; border-radius: 10px !important; background: var(--c-pop) !important; box-shadow: 0 12px 32px rgba(0, 0, 0, .4), 0 0 0 1px var(--c-line) !important; }
    #write_wrap .note-popover .note-popover-arrow { display: none !important; }
    #write_wrap .note-popover .note-btn { border: 0 !important; border-radius: 7px !important; background-color: transparent !important; color: var(--c-s) !important; }
    #write_wrap .note-popover .note-btn:hover { background-color: var(--c-hov) !important; color: var(--c-f) !important; }
    #write_wrap .note-popover a { color: var(--c-acf) !important; }
    /* 아래 설정 단추 · 취소 · 등록 */
    #write_wrap .write_type_box { margin-top: 14px !important; }
    #write_wrap .write_type_box .inner { margin-right: 8px !important; }
    #write_wrap .btn_write_type { height: 30px !important; padding: 0 12px !important; border-radius: 8px !important; background: var(--c-in) !important; color: var(--c-s) !important; font-size: 12.5px !important; font-weight: 700 !important; line-height: 30px !important; font-family: inherit !important; }
    #write_wrap .btn_write_type:hover { background: var(--c-hov) !important; color: var(--c-f) !important; }
    #write_wrap .btn_write_type.on { background: var(--c-acb) !important; color: var(--c-acf) !important; text-decoration: none !important; }
    #write_wrap .btn_write_type { display: inline-flex !important; align-items: center; gap: 5px; vertical-align: top; }   /* 아이콘과 글자가 겹치지 않게 한 줄로 */
    #write_wrap .btn_write_type .dc-best-choice__icon { margin: 0 !important; fill: currentColor !important; }
    #write_wrap .btn_write_type .dc-best-choice__ban { fill: #f23f43 !important; }
    #write_wrap .btn_box.write { margin-top: 14px !important; }
    #write_wrap .btn_box.write > .cancle, #write_wrap .btn_box.write > .write { width: auto !important; min-width: 86px; height: 40px !important; padding: 0 20px !important; margin-left: 8px !important; border: 0 !important; border-radius: 9px !important;
                                                                             font-size: 14px !important; font-weight: 700 !important; line-height: 40px !important; text-shadow: none !important; box-shadow: none !important; font-family: inherit !important; }
    #write_wrap .btn_box.write > .cancle { background: var(--c-in) !important; color: var(--c-s) !important; }
    #write_wrap .btn_box.write > .cancle:hover { background: var(--c-hov) !important; color: var(--c-f) !important; }
    #write_wrap .btn_box.write > .write { background: var(--c-ac) !important; color: #fff !important; }
    /* 디시가 화면 한가운데 기준으로 띄우던 창: 폭이 달라졌으니 창 가운데에 */
    #leave_confirm_box, #write_wrap .layer_guide { position: fixed !important; left: 50% !important; top: 50% !important; right: auto !important; bottom: auto !important; margin: 0 !important; transform: translate(-50%, -50%); z-index: 1000 !important; }
  `;
  let COMPOSE_FONT = ''; // 새 화면과 같은 글꼴을 글쓰기 틀 안에서도 쓰게 (확장 안의 글꼴 파일 주소)
  try { COMPOSE_FONT = '@font-face { font-family: "DCP Pretendard"; src: url("' + chrome.runtime.getURL('fonts/PretendardVariable.woff2') + '") format("woff2"); font-weight: 100 900; font-display: swap; }'; } catch (e) { COMPOSE_FONT = ''; }
  const APP_COMPOSE_DARK = `
    :root { --c-bg: #313338; --c-box: #2b2d31; --c-in: #383a40; --c-hov: #404249; --c-line: #3a3c43; --c-pop: #1e1f22; --c-f: #f2f3f5; --c-s: #b5bac1; --c-d: #949ba4; --c-ac: #5865f2; --c-acb: #3c4270; --c-acf: #c9cdfb; color-scheme: dark; }
    /* 디시 그림 단추(짙은 색 그림)는 밝게 뒤집고, 디시가 띄우는 창(.pop_wrap · 편집기 창)은 통째로 어둡게 — 사진 · 디시콘은 되돌림 */
    #write_wrap .note-toolbar .note-btn.note-current-color-button { background-color: #d9dbe0 !important; }   /* 고른 글자색을 보여 주는 단추: 검은색을 골라도 보이게 밝은 칸 위에 */
    #write_wrap .note-mybutton .note-btn i, #write_wrap .btn_write_type .sp_img, #write_wrap .btn_slowrite_info .sp_img { filter: invert(.86) hue-rotate(180deg) !important; }
    .pop_wrap:not(.pop_wrap .pop_wrap), .note-modal-content { filter: invert(.9) hue-rotate(180deg) !important; }
    .pop_wrap img, .pop_wrap video, .pop_wrap canvas, .note-modal-content img { filter: invert(1) contrast(1.25) hue-rotate(180deg) !important; }
    /* 편집 칸 안의 검은 글씨는 어두운 바탕에서 안 보이니 밝게 (올라가는 글의 색은 그대로) */
    #write_wrap .note-editable [style*="color: rgb(0, 0, 0)"], #write_wrap .note-editable [style*="color: rgb(51, 51, 51)"], #write_wrap .note-editable font[color="#000000"], #write_wrap .note-editable font[color="#333333"] { color: var(--c-f) !important; }
  `;
  const APP_COMPOSE_LIGHT = `
    :root { --c-bg: #ffffff; --c-box: #f2f3f5; --c-in: #e3e5e8; --c-hov: #d4d7dc; --c-line: #dcdfe3; --c-pop: #ffffff; --c-f: #111214; --c-s: #4e5058; --c-d: #5f636b; --c-ac: #5865f2; --c-acb: #e0e3ff; --c-acf: #3a45c9; color-scheme: light; }
  `;

  // 디시 추천 칸을 새 화면 색에 맞춤 (아래 줄의 실베추 · 펌 · 공유 · 스크랩 · 신고는 원래 화면에서)
  const APP_VOTE_CSS = `
    html, body { background: #313338 !important; }
    .dcp-keep { right: auto !important; width: 416px !important; padding: 6px 0 !important; background: #2b2d31 !important; border-radius: 12px !important; }
    .dcp-keep .recom_bottom_box { display: none !important; }
    .dcp-keep .inner_box, .dcp-keep .inner { background: transparent !important; border-color: #3a3c43 !important; }
    .dcp-keep .down_num, .dcp-keep .sup_num, .dcp-keep .sup_num * { color: #b5bac1 !important; }
  `;

  const APP_CDEL_CSS = `
    html, body { background: #313338 !important; }
    .dcp-keep { background: #313338 !important; color: #dbdee1 !important; min-height: 46px !important; float: none !important; text-align: left !important; }
    .dcp-keep * { color: #dbdee1 !important; }
    .dcp-keep input { background: #1e1f22 !important; border: 1px solid #3a3c43 !important; color: #f2f3f5 !important; }
    .dcp-keep button { background: #383a40 !important; border: 0 !important; border-radius: 6px !important; padding: 4px 10px !important; cursor: pointer; }
  `;
  const APP_CDEL_CSS_L = `
    html, body { background: #fff !important; }
    .dcp-keep { background: #fff !important; min-height: 46px !important; float: none !important; text-align: left !important; }
  `;
  // 글 아래 단추 줄(.recom_bottom_box)에서 디시 단추는 가리고, 디시가 그 줄에 띄우는 창만 제자리(위로 띄우지 않고)로 보이게 함.
  // 어두운 바탕에서는 그 창을 통째로 뒤집어 어둡게(그림 · 서비스 아이콘은 되돌림) — 디시 창마다 색 규칙을 따로 맞추지 않아도 됨.
  const APP_LYR_BASE = `
    .dcp-keep { padding: 0 !important; border: 0 !important; background: transparent !important; text-align: left !important; height: auto !important; min-height: 0 !important; } /* 디시는 이 줄 높이를 36px 로 못 박아 둠 */
    .dcp-keep > button, .dcp-keep > a { display: none !important; }
    .dcp-keep > div { position: relative !important; left: auto !important; right: auto !important; top: auto !important; bottom: auto !important; margin: 0 !important; float: none !important; width: fit-content !important; max-width: 100% !important; }
  `;
  const APP_LYR_CSS = `
    html, body { background: #313338 !important; }` + APP_LYR_BASE + `
    .dcp-keep { filter: invert(.8) hue-rotate(180deg) !important; }
    .dcp-keep img, .dcp-keep .sp_sns, .dcp-keep .pop_head.bg, .dcp-keep .poply_whiteclose, .dcp-keep .btn_blue { filter: invert(1) contrast(1.6667) hue-rotate(180deg) !important; } /* 그림 · 서비스 아이콘 · 창 머리 · 파란 단추는 디시 원래 색으로 되돌림 */
  `;
  const APP_LYR_CSS_L = `
    html, body { background: #fff !important; }` + APP_LYR_BASE;
  const APP_MNG_BASE = `
    .dcp-keep { padding: 2px 0 6px !important; margin: 0 !important; border: 0 !important; background: transparent !important; text-align: left !important; height: auto !important; }
    .dcp-keep.useradmin_btnbox .pop_wrap, .dcp-keep .useradmin_btnbox .pop_wrap { position: relative !important; left: auto !important; right: auto !important; top: auto !important; bottom: auto !important; margin: 8px 0 0 !important; float: none !important; }
  `;
  const APP_MNG_CSS = `
    html, body { background: #313338 !important; }` + APP_MNG_BASE + `
    .dcp-keep { filter: invert(.8) hue-rotate(180deg) !important; }
    .dcp-keep img, .dcp-keep video { filter: invert(1) contrast(1.6667) hue-rotate(180deg) !important; }
  `;
  const APP_MNG_CSS_L = `
    html, body { background: #fff !important; }` + APP_MNG_BASE;
  const APP_VOTE_CSS_L = `
    html, body { background: #fff !important; }
    .dcp-keep { right: auto !important; width: 416px !important; padding: 6px 0 !important; background: #f2f3f5 !important; border: 0 !important; border-radius: 12px !important; }
    .dcp-keep .recom_bottom_box { display: none !important; }
    .dcp-keep .inner_box, .dcp-keep .inner { background: transparent !important; }
  `;

  // 디시가 글쓴이 옆에 붙이는 표시 그림(고정닉 · 매니저 등)의 주소 — 디시 서버 것만 씀
  const nickIcon = (scope) => {
    const im = scope && scope.querySelector('.writer_nikcon img');
    const src = im ? (im.getAttribute('src') || '') : '';
    try { const u = new URL(src, location.href).href; return src && DC_HOST.test(u) ? u : ''; } catch (e) { return ''; }
  };
  const nickIconOfHtml = (html) => { // 댓글은 표시가 글자(HTML)로 옴 → 실행되지 않게 읽어서 그림 주소만 꺼냄
    if (!html || typeof html !== 'string' || !html.includes('writer_nikcon')) return '';
    try { return nickIcon(new DOMParser().parseFromString(html, 'text/html')); } catch (e) { return ''; }
  };
  const nickMark = (src) => { const im = el('img', 'nk'); im.alt = ''; im.referrerPolicy = 'no-referrer-when-downgrade'; im.src = src; im.addEventListener('error', () => im.remove()); return im; };
  function blockRules() {
    const out = { word: [], nick: [], ip: [], id: [] };
    const add = (conf) => { if (!conf || !conf.on) return; for (const k of Object.keys(out)) if (conf[k]) out[k].push(...String(conf[k]).split('||').filter(Boolean)); };
    try {
      add(JSON.parse(localStorage.getItem('block_all') || 'null'));                                     // 모든 갤러리에 적용
      const parts = JSON.parse(localStorage.getItem('block_parts') || 'null');                          // 갤러리마다
      if (parts && typeof parts === 'object') add(parts[GALL + (GTYPE === 'MI' ? '^MI' : '')]);
    } catch (e) { /* 설정이 없거나 깨졌으면 차단 없음 */ }
    return out;
  }
  let blockCache = null, blockAt = 0;
  const dcBlocked = (it) => { // it = { text(제목 · 댓글 글자), nick, ip, uid } — 디시 user_block.js 와 같은 판정: 낱말은 들어 있으면, 닉네임 · IP · 아이디는 똑같으면
    if (!blockCache || Date.now() - blockAt > 5000) { blockCache = blockRules(); blockAt = Date.now(); }
    const b = blockCache;
    if (it.nick === '운영자') return false;
    return !!((it.nick && b.nick.includes(it.nick)) || (it.ip && b.ip.includes(it.ip)) || (it.uid && b.id.includes(it.uid)) || (it.text && b.word.some((w) => it.text.includes(w))));
  };
  const myUid = () => { // 로그인한 내 아이디: 디시가 화면에 적어 둔 내 갤로그 주소에서 읽음 (쿠키는 안 읽음 · 로그인 안 했으면 '')
    const a = document.querySelector('#user_data_lyr a[href*="gallog.dcinside.com/"]');
    const m = a ? /gallog\.dcinside\.com\/([\w.-]+)/.exec(a.getAttribute('href') || '') : null;
    return m ? m[1] : '';
  };
  const rowData = (r) => {
    const a = titleLink(r), w = r.querySelector('td.gall_writer');
    const txt = (q) => (r.querySelector(q)?.textContent || '').trim();
    const sub = r.querySelector('.gall_subject'), full = sub && sub.querySelector('.subject_inner'); // 이름이 길면 칸에는 줄인 이름, 숨긴 칸에 온전한 이름
    return { no: r.dataset.no, type: r.dataset.type || '', notice: r.dataset.type === 'icon_notice', head: ((full || sub)?.textContent || '').trim(), icon: nickIcon(w),
      title: (a?.textContent || '').trim(), href: hasView(a) ? a.href : '', cmt: cmtCount(r),
      nick: w ? (w.dataset.nick || w.textContent.trim()) : '', ip: w ? (w.dataset.ip || '') : '', uid: w ? (w.dataset.uid || '') : '',
      date: txt('.gall_date'), views: txt('.gall_count'), rec: txt('.gall_recommend'), isNew: r.classList.contains('dcp-new') };
  };
  const listUrl = (extra) => location.origin + location.pathname + '?id=' + encodeURIComponent(GALL) + (extra || '');
  // 디시 통합 검색 주소에 넣는 글자 바꾸기 (디시 globalSearch.js 의 uri_encode 와 같은 규칙: 특수 글자도 % 꼴로 바꾼 뒤 % 를 . 으로)
  const dcUri = (k) => encodeURIComponent(k).replace(/[.~!*()']/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%/g, '.');
  const gallSearchUrl = (q) => 'https://search.dcinside.com/gallery/q/' + dcUri(String(q).trim());                        // 갤러리 찾기 (디시 검색 화면)
  const SEARCH_TYPES = [['search_subject_memo', '제목+내용'], ['search_subject', '제목'], ['search_memo', '내용'], ['search_name', '글쓴이'], ['search_comment', '댓글']]; // 디시 아래쪽 검색 칸과 같은 종류
  const kwEnc = (type, q) => { const e = encodeURIComponent(q); return type === 'search_name' ? e.replace(/\./g, '%2E').replace(/%/g, '.') : e; }; // 디시 common.js search_keyword_encode: 글쓴이 검색만 점(.) 꼴
  const userPostsUrl = (who) => listUrl('&s_type=search_name&s_keyword=' + kwEnc('search_name', who.nick || '') + (!who.uid && who.ip ? '&s_ip=' + encodeURIComponent(who.ip) : '')); // 디시 글쓴이 메뉴의 '작성글 검색'과 같은 주소
  const postSearchUrl = (q, type) => listUrl('&s_type=' + (SEARCH_TYPES.some((x) => x[0] === type) ? type : 'search_subject_memo') + '&s_keyword=' + kwEnc(type, String(q).trim())); // 이 갤러리 안 글 검색 (디시 common.js 의 search_keyword_encode 와 같게)
  const whoInto = (into, d) => {
    into.append(el('b', null, d.nick || 'ㅇㅇ'));
    if (d.icon) into.append(nickMark(d.icon));
    if (d.ip) into.append(' (' + d.ip + ')');
  };

  // 글 줄 하나를 그릴 때 쓰는 값 전부 — 이것이 같으면 그려 둔 줄을 그대로 씀
  const rowSig = (d) => [d.no === appSel ? 1 : 0, d.isNew ? 1 : 0, readMap[d.no] ?? '', d.type, d.title, d.head, d.uid && d.uid === meNow ? 1 : 0, d.nick, d.icon, d.ip, d.date, d.views, d.rec, d.cmt].join('\u0001');
  function appRow(d) {
    const seenCnt = readMap[d.no];
    const r = el('div', 'r' + (d.no === appSel ? ' on' : '') + (d.isNew ? ' fresh' : '') + (seenCnt != null ? ' seen' : ''));
    r.dataset.no = d.no;
    const t = el('div', 't');
    if (/pic|img|movie/.test(d.type)) t.append(svgEl('pic'));
    t.append(el('span', 'ell', d.title));
    const m = el('div', 'm ell');
    if (d.head) m.append(el('span', 'tg' + (d.head === '일반' ? '' : ' sp'), d.head)); // 말머리(탭) — '일반'이 아닌 것은 색을 줘서 눈에 띄게
    if (d.uid && d.uid === meNow) m.append(el('span', 'mtag', '내 글'));
    whoInto(m, d);
    m.append(' · ' + d.date + ' · 조회 ' + d.views);
    r.append(t, m);
    if (+d.rec) { const rc = el('div', 'rec num' + (+d.rec >= 10 ? ' hi' : '')); rc.title = '추천 ' + d.rec; rc.append(svgEl('up'), String(d.rec)); r.append(rc); }
    if (d.cmt) {
      const more = seenCnt != null && d.cmt > seenCnt ? d.cmt - seenCnt : 0;   // 읽은 뒤에 늘어난 댓글
      const c = el('div', 'cnt num' + (more ? ' more' : d.cmt >= 20 ? ' h3' : d.cmt >= 10 ? ' h2' : d.cmt >= 5 ? ' h1' : ''));
      c.title = '댓글 ' + d.cmt + '개' + (more ? ' (읽은 뒤 ' + more + '개 늘었어요)' : '');
      c.append(svgEl('talk'));
      if (more) c.append(el('em', null, '+' + more));
      c.append(String(d.cmt));
      r.append(c);
    }
    return r;
  }

  // ── 영상중계 화면: 글 목록을 아래로 이어 불러오기. 끝까지 내리면(또는 맨 아래 줄을 누르면) 지금 주소의 다음 쪽을 받아 아래에 붙임 — 디시의 [다음 쪽]과 같은 요청 한 번씩.
  const MORE_MAX = 20;                   // 이어 불러오는 쪽 수 한도
  let moreAt = 0, moreRows = 0, moreBusy = false, moreEnd = false, moreKeep = false;
  function drawMore() {
    const b = appEl && appEl.querySelector('.lmore');
    if (!b) return;
    b.disabled = moreBusy || moreEnd || moreAt >= MORE_MAX;
    b.textContent = moreBusy ? '불러오는 중' : moreEnd ? '더 불러올 글이 없어요' : moreAt >= MORE_MAX ? '여기까지 불러왔어요' : '이전 글 더 보기';
  }
  async function loadMore() {
    if (moreBusy || moreEnd || !appEl || moreAt >= MORE_MAX) return;
    moreBusy = true;
    drawMore();
    try {
      const u = new URL(location.href), n = +(u.searchParams.get('page') || 1) + moreAt + 1;
      u.searchParams.set('page', String(n));
      const doc = await new Promise((ok, fail) => {
        queue.unshift({ no: 'l' + n, ok, fail, run: async () => { // 직접 누른(내린) 것이라 기다리는 줄 맨 앞에 — 뒤에 서면 글을 여러 개 연 직후에는 한참 기다림
          const r = await fetch(u.href, { credentials: 'same-origin', cache: 'no-store' });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return new DOMParser().parseFromString(await r.text(), 'text/html');
        } });
        pump();
      });
      const cur = rows(), have = new Set(cur.map((r) => r.dataset.no)), normal = cur.filter(isNormal);
      const tbody = (normal[0] || cur[0]).parentElement;
      let added = 0;
      for (const fr of doc.querySelectorAll(ROW)) {
        if (!isNormal(fr) || have.has(fr.dataset.no)) continue; // 그 사이 새 글이 올라와 쪽이 밀렸으면 겹치는 글은 넘김
        tbody.append(document.importNode(fr, true));
        added++;
      }
      moreAt++;
      moreRows += added;
      if (!added) moreEnd = true;
      markRows();
      moreBusy = false;
      moreKeep = true;
      try { renderList(); } finally { moreKeep = false; }
    } catch (e) { moreBusy = false; drawMore(); } // 못 받으면 그대로 두고, 다시 내리거나 누르면 또 해 봄
  }
  function renderList() {
    if (!appEl) return;
    meNow = myUid(); // 로그인한 내 아이디 (내 글 표시용 · 로그인 안 했으면 빈 글자)
    const all = rows().filter((r) => !r.classList.contains('block-disable')).map(rowData).filter((d) => d.href && !dcBlocked({ text: d.title, nick: d.nick, ip: d.ip, uid: d.uid })); // 디시에서 차단해 둔 글쓴이 · 낱말의 글은 뺌
    const notices = all.filter((d) => d.notice), every = all.filter((d) => !d.notice), posts = fltOn() ? every.filter(passFlt) : every;
    const box = appEl.querySelector('.rows');
    const keepTop = box.scrollTop, keepH = box.scrollHeight;
    const kids = [];
    if (notices.length) {
      const sum = el('div', 'r nt');
      sum.dataset.act = 'notice';
      const t = el('div', 't');
      t.append(el('span', 'ell', `공지 ${notices.length}개 ${appNoticeOpen ? '접기' : '· ' + notices[0].title}`));
      sum.append(t);
      kids.push(sum);
      if (appNoticeOpen) for (const d of notices) {
        const r = el('div', 'r nt sub' + (d.no === appSel ? ' on' : ''));
        r.dataset.no = d.no;
        const tt = el('div', 't');
        tt.append(el('span', 'ell', d.title));
        r.append(tt);
        if (d.cmt) { const nc = el('div', 'cnt num'); nc.title = '댓글 ' + d.cmt + '개'; nc.append(svgEl('talk'), String(d.cmt)); r.append(nc); }
        kids.push(r);
      }
    }
    const used = new Set();
    for (const d of posts) {
      const sig = rowSig(d), k = used.has(d.no) ? null : rowKeep.get(d.no);
      used.add(d.no);
      if (k) {
        k.node.classList.remove('in'); // 들어오는 움직임은 처음 한 번만
        if (k.sig === sig && k.node.className === k.cls) { kids.push(k.node); continue; } // 값도 그대로, 다른 데서 손댄 것(연 글 표시 등)도 없음 → 그대로 씀
      }
      const node = appRow(d);
      rowKeep.set(d.no, { sig, cls: node.className, node });
      kids.push(node);
    }
    for (const no of [...rowKeep.keys()]) if (!used.has(no)) rowKeep.delete(no);
    if (!posts.length) kids.push(el('div', 'msg', fltOn() && every.length ? '탭 필터에 맞는 글이 아직 없어요' : '글이 없어요'));
    // 쪽 넘기기 (지금 주소의 page 값을 바꿔서 이동)
    const page = +(new URL(location.href).searchParams.get('page') || 1);
    const pager = el('div', 'pager');
    const go = (n, text) => { const a = el('a', null, text); const v = new URL(location.href); v.searchParams.set('page', n); a.href = v.href; return a; };
    const dcPg = [...document.querySelectorAll('.bottom_paging_box')].find((b) => b.querySelector('a[href*="page="]')); // 디시의 쪽 번호 줄
    if (dcPg) {
      const NAME = { page_first: '처음', page_prev: '이전', page_next: '다음', page_end: '끝' };
      for (const c of dcPg.children) {
        if (c.tagName === 'EM') { pager.append(el('span', 'on', c.textContent.trim())); continue; }
        if (c.tagName !== 'A') continue;
        let u = null;
        try { u = new URL(c.getAttribute('href') || '', location.href); } catch (e) { u = null; }
        if (!u || u.origin !== location.origin || !/\/lists/.test(u.pathname)) continue;
        const key = Object.keys(NAME).find((k) => c.classList.contains(k));
        const text = key ? NAME[key] : c.textContent.trim();
        if (!text) continue;
        const a = el('a', key ? 'nav' : '', text);
        a.href = u.href;
        pager.append(a);
      }
    } else {
      if (page > 1) pager.append(go(page - 1, '앞 쪽'));
      pager.append(el('span', null, page + '쪽'));
      if (every.length >= 10) pager.append(go(page + 1, '다음 쪽'));
    }
    const curNum = +(document.getElementById('list_num')?.value || new URL(location.href).searchParams.get('list_num') || 0);
    const num = el('select', 'ln');
    num.title = '한 쪽에 보일 글 수';
    for (const n of [30, 50, 100]) { const o = el('option', null, n + '개씩'); o.value = String(n); num.append(o); }
    if ([30, 50, 100].includes(curNum)) num.value = String(curNum);
    else { const o = el('option', null, curNum ? curNum + '개씩' : '글 수'); o.value = ''; num.prepend(o); num.value = ''; }
    num.addEventListener('change', () => { if (!num.value) return; const v = new URL(location.href); v.searchParams.set('list_num', num.value); v.searchParams.set('page', '1'); location.href = v.href; });
    pager.append(num);
    kids.push(pager);
    const lm = el('button', 'lmore'); // 영상중계 화면에서만 보임 (그 화면에는 쪽 넘기기 줄이 없음)
    lm.type = 'button';
    lm.addEventListener('click', loadMore);
    kids.push(lm);
    // 그대로인 줄은 건드리지 않고 달라진 자리만 바꿈 — 글이 많이 쌓여도(영상중계에서 이전 글을 이어 받았을 때) 새로고침 값이 늘지 않게
    const keep = new Set(kids);
    let at = box.firstChild;
    for (const k of kids) {
      while (at && !keep.has(at)) { const nx = at.nextSibling; at.remove(); at = nx; }
      if (at === k) { at = at.nextSibling; continue; }
      box.insertBefore(k, at);
    }
    while (at) { const nx = at.nextSibling; at.remove(); at = nx; }
    drawMore();
    const drawn = [...box.querySelectorAll('.r[data-no]')];
    if (knownNos.size) for (const n of drawn) if (!knownNos.has(n.dataset.no)) n.classList.add('in');
    for (const n of drawn) knownNos.add(n.dataset.no);
    for (const d of every) knownNos.add(d.no); // 걸러져 안 보이던 글이 나중에 보일 때 '새로 들어온 글'처럼 움직이지 않게
    drawFlt(every, posts.length);
    box.scrollTop = moreKeep ? keepTop : keepTop > 0 ? keepTop + (box.scrollHeight - keepH) : 0; // 위에 새 글이 끼어도 보던 자리 그대로 (아래에 이어 붙인 때는 자리 그대로)
    // 실시간 줄: 이 쪽에 있는 글들의 올라온 시각으로 셈
    const pulse = appEl._pulse || appEl.querySelector('.pulse');
    const times = rows().filter((r) => r.dataset.type !== 'icon_notice').map((r) => Date.parse((r.querySelector('.gall_date')?.getAttribute('title') || '').replace(' ', 'T'))).filter((v) => !isNaN(v));
    if (pulse && times.length >= 2) {
      const min = Math.max(1, Math.round((Math.max(...times) - Math.min(...times)) / 60000));
      const span = min >= 120 ? Math.round(min / 60) + '시간' : min + '분';
      pulse.replaceChildren(el('i'), '최근 ', el('b', null, span), ' 동안 글 ', el('b', null, times.length + '개'));
      pulse.title = '이 쪽에 있는 글들이 올라온 시간 폭';
      pulse.hidden = false;
    } else if (pulse) pulse.hidden = true;
    appStatus();
  }

  const headLoaded = new Set();
  async function loadHead(name) { // 탭 필터로 고른 탭은 지금 목록에 글이 몇 개 없을 수 있음 → 그 탭의 최근 글을 디시에서 한 번 받아 와 끼워 넣음 (새 글 표시 없이)
    const h = appEl && (appEl._heads || []).find((x) => x.name === name);
    if (!h || headLoaded.has(h.id)) return;
    headLoaded.add(h.id);
    try {
      const r = await fetch(listUrl('&search_head=' + encodeURIComponent(h.id)), { credentials: 'same-origin', cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
      const have = new Set(rows().map((x) => x.dataset.no));
      const first = rows().filter(isNormal)[0] || rows()[0];
      if (!first) return;
      let added = 0;
      for (const fr of doc.querySelectorAll(ROW)) {
        if (!isNormal(fr) || have.has(fr.dataset.no)) continue;
        const n = document.importNode(fr, true);
        const older = rows().filter(isNormal).find((x) => +x.dataset.no < +n.dataset.no); // 번호 순서에 맞는 자리
        if (older) older.parentElement.insertBefore(n, older); else first.parentElement.append(n);
        knownNos.add(n.dataset.no);
        added++;
      }
      if (added && appEl) { markRows(); renderList(); }
    } catch (e) { headLoaded.delete(h.id); /* 못 받아 오면 지금 있는 글에서만 거름 — 다시 고르면 또 해 봄 */ }
  }

  function drawFlt(every, shown) {
    const bar = appEl && appEl.querySelector('.fbar');
    if (!bar) return;
    const count = new Map();
    for (const d of every) if (d.head) count.set(d.head, (count.get(d.head) || 0) + 1);
    const tabs = (appEl._heads || []).map((h) => h.name);
    const names = [...tabs, ...[...count.keys(), ...flt.heads].filter((h) => !tabs.includes(h))].filter((h, i, all) => all.indexOf(h) === i); // 갤러리의 탭 전부(디시 순서) + 목록에만 보이는 말머리
    const heads = names.map((h) => [h, count.get(h) || 0]);
    const redraw = () => { saveFlt(); renderList(); };
    const btn = el('button', 'fbtn');
    btn.type = 'button';
    btn.title = '탭(말머리)을 골라 그 글만 보기 · 짤 있는 글만 보기';
    btn.append(svgEl('funnel'), '탭 필터');
    btn.addEventListener('click', () => { fltOpen = !fltOpen; drawFlt(every, shown); });
    const kids = [btn];
    if (fltOn()) {
      for (const h of flt.heads) kids.push(el('span', 'ftag', h));
      if (flt.pic) kids.push(el('span', 'ftag', '짤 있는 글'));
      kids.push(el('span', 'fcnt', shown + '개'));
      const clr = el('button', 'fclr', '전체 보기');
      clr.type = 'button';
      clr.addEventListener('click', () => { flt = { heads: [], pic: false }; fltOpen = false; redraw(); });
      kids.push(clr);
    }
    if (fltOpen) {
      const pop = el('div', 'fpop'), opts = el('div', 'opts'), extra = el('div', 'opts');
      for (const [h, n] of heads) {
        const b = el('button', flt.heads.includes(h) ? 'on' : '');
        b.type = 'button';
        b.append(h, el('small', null, String(n)));
        b.addEventListener('click', () => { const on = !flt.heads.includes(h); flt.heads = on ? [...flt.heads, h] : flt.heads.filter((x) => x !== h); redraw(); if (on) loadHead(h); });
        opts.append(b);
      }
      const pic = el('button', flt.pic ? 'on' : '');
      pic.type = 'button';
      pic.append('짤 · 영상 있는 글만', el('small', null, String(every.filter(hasPic).length)));
      pic.addEventListener('click', () => { flt.pic = !flt.pic; redraw(); });
      extra.append(pic);
      pop.append(el('h6', null, heads.length ? '탭 — 여러 개 고를 수 있어요 (숫자는 지금 목록에 있는 글 수)' : '이 갤러리에는 탭이 없어요'), opts, extra,
        el('p', null, '고른 탭의 최근 글을 받아 와서 보여 줘요. 새 글이 오면 같이 걸러지고, 화면을 새로 열지 않아요.'));
      kids.push(pop);
    }
    const fol = el('button', 'fol2' + (S.follow ? ' on' : ''));
    fol.type = 'button';
    fol.append(el('i'), S.follow ? '자동 열기 켬' : '자동 열기 끔');
    fol.title = S.follow ? '새 글이 오면 자동으로 여는 중 — 누르면 꺼요' : '누르면 새 글이 올 때 자동으로 열어요';
    fol.addEventListener('click', () => change('follow', !S.follow));
    kids.splice(fltOpen ? kids.length - 1 : kids.length, 0, ...(appEl._pulse ? [appEl._pulse] : []), fol); // 실시간 줄 · 자동 열기 단추 순서로 · 고르는 창(.fpop)은 맨 끝에 둠
    bar.classList.toggle('on', fltOn());
    bar.replaceChildren(...kids);
  }

  function userMenu(anchor, who) { // 글쓴이를 누르면: 그 사람이 쓴 글 찾기 · 갤로그
    if (!appEl) return;
    appEl.querySelectorAll('.umenu').forEach((n) => n.remove());
    const box = el('div', 'umenu'), r = anchor.getBoundingClientRect();
    box.append(el('b', 'ell', (who.nick || 'ㅇㅇ') + (!who.uid && who.ip ? ' (' + who.ip + ')' : '')));
    const item = (text, href, blank) => { const a = el('a', null, text); a.href = href; if (blank) { a.target = '_blank'; a.rel = 'noopener'; } box.append(a); };
    item('작성글 검색', userPostsUrl(who));
    if (who.uid && /^[\w.-]+$/.test(who.uid)) {
      item('갤로그', 'https://gallog.dcinside.com/' + who.uid, true);
      item('갤로그 게시물', 'https://gallog.dcinside.com/' + who.uid + '/posting', true);
      item('갤로그 댓글', 'https://gallog.dcinside.com/' + who.uid + '/comment', true);
    }
    box.style.left = Math.max(8, Math.min(innerWidth - 210, r.left)) + 'px';
    box.style.top = Math.max(8, Math.min(innerHeight - 200, r.bottom + 6)) + 'px';
    appEl.append(box);
  }
  document.addEventListener('keydown', (e) => { // 글쓴이 메뉴가 떠 있으면 Esc 는 그 메뉴만 닫음
    const m = e.key === 'Escape' && appEl ? appEl.querySelector('.zoom, .umenu, .ginfo') : null;
    if (m) { m.remove(); e.stopImmediatePropagation(); }
  }, true);

  function appStatus() {
    if (!appEl) return;
    const b = appEl.querySelector('.me .auto');
    b.classList.toggle('off', !S.auto);
    b.lastChild.textContent = S.auto ? (backoff ? `자동 새로고침 쉬는 중 · ${backoff}초` : `자동 새로고침 ${S.sec >= 60 ? '1분' : S.sec + '초'}`) : '자동 새로고침 꺼짐';
  }

  function appComment(c, w) {
    const op = isOp(c, w);
    const box = el('div', 'cm' + (+c.depth > 0 ? ' rep' : ''));
    const main = el('div'), n = el('div', 'n');
    const nm = el('span', 'who', c.name || 'ㅇㅇ');
    nm.title = '이 사람의 글 찾기 · 갤로그';
    nm.dataset.nick = c.name || '';
    nm.dataset.uid = c.user_id || '';
    nm.dataset.ip = c.ip || '';
    n.append(nm);
    const cic = nickIconOfHtml(c.gallog_icon);
    if (cic) n.append(nickMark(cic));
    if (!c.user_id && c.ip) n.append(el('small', null, '(' + c.ip + ')'));
    if (op) n.append(el('em', null, '글쓴이'));
    // 내가 쓴 댓글: 로그인한 내 아이디와 댓글 쓴 아이디가 같을 때만. 디시의 my_cmt 는 '비밀번호 없이 바로 지울 수 있는 댓글'이라는 뜻이라(comment.js) 남의 댓글에도 Y 가 올 수 있음 → 이름표에는 안 씀
    const meC = myUid(), isMineC = !!c.user_id && !!meC && c.user_id === meC;
    if (isMineC) n.append(el('span', 'mtag', '내 댓글'));
    n.append(el('small', null, shortTime(c.reg_date)));
    if (/^\d+$/.test(String(c.no || '')) && c.no !== '0') { // 디시 댓글 번호가 있어야 답글 · 삭제를 걸 수 있음
      box.dataset.cno = String(c.no);
      const act = el('span', 'cact');
      const mk = (cls, text, tip) => { const b = el('button', cls, text); b.type = 'button'; b.title = tip; return b; };
      act.append(mk('cre', '답글', '이 댓글에 답글 달기'));
      if (isMineC && +c.modify_remain > 0) act.append(mk('cmod', '수정', '이 댓글 고치기'));                                   // 고치기는 내가 쓴 댓글만
      if ((isMineC || c.my_cmt === 'Y') && c.del_btn === 'Y') act.append(mk('cdel', '삭제', '이 댓글 지우기'));                // 지우기는 디시가 바로 지울 수 있다고 알려 준 댓글 (비밀번호로 쓴 댓글은 [디시 화면]에서)
      n.append(act);
    }
    const x = el('div', 'x');
    memoInto(x, c.memo || '');
    main.append(n, x);
    box.append(main);
    return box;
  }

  let wrIO = null; // 쓰기 칸이 화면 가까이 오는지 지켜보는 것 (글마다 하나)
  function closePost() {
    if (wrIO) { wrIO.disconnect(); wrIO = null; }
    appSel = null;
    openReload = null;
    if (!appEl) return;
    appEl.classList.remove('reading');
    appEl.querySelectorAll('.r.on').forEach((n) => n.classList.remove('on'));
    const none = el('div', 'none');
    none.append('왼쪽에서 글을 고르면', document.createElement('br'), '여기에 글과 댓글이 보여요');
    const keys = el('p', 'keys');
    for (const [k, t] of [['J', '다음 글'], ['K', '이전 글'], ['Esc', '닫기'], ['Ctrl K', '빠른 이동']]) { const it = el('span'); it.append(el('kbd', null, k), ' ' + t); keys.append(it); }
    none.append(keys);
    appEl.querySelector('.read .main').replaceChildren(none);
  }

  function openPost(no, auto) {
    const row = rows().find((r) => r.dataset.no === no) || extraRows.get(no); // 목록에 없으면 알림 등으로 받아 둔 줄
    let wantCno = focusCno; // 알림으로 온 댓글: 댓글을 그린 뒤 그 댓글로 내려가 잠깐 표시
    focusCno = '';
    if (!row || !appEl) return;
    if (row.classList.contains('dcp-new')) { row.classList.remove('dcp-new'); countNew(); }
    const d = rowData(row), w = writerOf(row);
    if (!d.href) return;
    appSel = no;
    if (!auto) { followAt = Date.now(); followQ = followQ.filter((n) => n !== no); } // 내가 고른 글은 적어도 followSec 초 동안은 넘기지 않음 · 자동으로 열 차례를 기다리던 글이면 그 줄에서 뺌 (이미 봤으니 또 열지 않게)
    appEl.classList.add('reading');
    markRead(no, d.cmt);
    appEl.querySelectorAll('.r').forEach((n) => {
      n.classList.toggle('on', n.dataset.no === no);
      if (n.dataset.no === no) { n.classList.remove('fresh'); n.classList.add('seen'); const c = n.querySelector('.cnt'); if (c) { c.classList.remove('more'); c.replaceChildren(svgEl('talk'), String(d.cmt)); } }
    });

    const rh = el('div', 'rh'), top = el('div', 'top'), acts = el('div', 'x');
    if (d.head) top.append(el('em', null, d.head));
    top.append(el('span', 'ell', appEl.dataset.gall || ''));
    const fw = el('button', 'fw');
    fw.type = 'button';
    fw.addEventListener('click', () => change('follow', !S.follow));
    top.append(fw);
    const reload = el('button'); reload.title = '댓글 다시 받기'; reload.append(svgEl('turn'));
    const out = el('a'); out.href = d.href; out.target = '_blank'; out.rel = 'noopener'; out.title = '디시 원래 화면에서 열기'; out.append(svgEl('out'));
    const shut = el('button'); shut.title = '닫기'; shut.append(svgEl('x'));
    shut.addEventListener('click', closePost);
    const tx = (text, tip, fn) => { const b = el('button', 'tx', text); b.type = 'button'; b.title = tip; b.addEventListener('click', fn); return b; };
    const bMod = tx('수정', '이 글 고치기 (디시의 수정 화면이 이 창에 떠요)', () => openCompose(editUrl(d.href, 'modify'), 'modify', no));
    const bDel = tx('삭제', '이 글 지우기 (디시의 삭제 화면이 이 창에 떠요)', () => openCompose(editUrl(d.href, 'delete'), 'delete', no));
    const bDc = tx('디시 화면', '디시 원래 글 화면을 이 창에서 열기 (여기 없는 디시 기능은 거기서)', () => openCompose(d.href, 'view', no));
    bMod.hidden = bDel.hidden = true; // 글을 받아 온 뒤, 디시가 수정 · 삭제 단추를 보여 주는 글에서만 켬
    // 매니저 단추: 디시가 이 글에 매니저용 단추 칸을 내려 줄 때만 보임. 누르면 그 칸을 통째로 불러와 보여 줌 (단추를 누르는 것 · 확인 · 처리는 디시 것 그대로)
    const mfr = el('div', 'mfr'), mcBox = el('div', 'mcfr');
    mfr.hidden = mcBox.hidden = true;
    let mf = null, mc = null;
    const shutMng = () => { mf = null; mfr.replaceChildren(); mfr.hidden = true; bMng.classList.remove('on'); };
    const bMng = tx('관리', '매니저 단추 (디시가 이 글에 보여 주는 관리 단추 칸을 그대로 불러와요)', () => {
      if (mf) { shutMng(); return; }
      mf = writeFrame(d.href, null, { prepare: (doc) => [...doc.querySelectorAll('.useradmin_btnbox')].find((b) => !b.closest('.view_comment, .comment_wrap, .comment_box')) || null,
        css: S.appLight ? APP_MNG_CSS_L : APP_MNG_CSS, target: '_blank', fitAll: true, title: '글 관리', loading: '디시 관리 단추 불러오는 중',
        fail: '이 글의 관리 단추를 불러오지 못했어요. [디시 화면]에서 해 주세요.',
        onLeave: () => { // 글을 지우는 등으로 디시가 다른 화면으로 넘어감 → 칸을 닫고 목록 · 글을 다시 확인
          shutMng();
          postCache.delete(no);
          backoff = 0;
          tick();
          if (appSel === no) openPost(no);
        } });
      mfr.replaceChildren(mf.msg, mf.fr);
      mfr.hidden = false;
      bMng.classList.add('on');
    });
    const mcBtn = el('button', 'cmng', '댓글 관리');
    mcBtn.type = 'button';
    mcBtn.title = '매니저 댓글 관리 (디시의 댓글 영역을 그대로 불러와요 — 선택 · 삭제 · 차단 단추 포함)';
    mcBtn.addEventListener('click', () => {
      if (mc) { mc = null; mcBox.replaceChildren(); mcBox.hidden = true; cms.hidden = false; mcBtn.classList.remove('on'); loadComments(true); return; }
      mc = writeFrame(d.href, null, { pick: '.view_comment', css: S.appLight ? APP_MNG_CSS_L : APP_MNG_CSS, target: '_blank', title: '댓글 관리', loading: '디시 댓글 관리 화면 불러오는 중',
        fail: '디시 댓글 영역을 불러오지 못했어요. [디시 화면]에서 해 주세요.' });
      mcBox.replaceChildren(mc.msg, mc.fr);
      mcBox.hidden = false;
      cms.hidden = true;
      mcBtn.classList.add('on');
    });
    bMng.hidden = mcBtn.hidden = true;
    const cmtGap = () => ch.getBoundingClientRect().top - scroll.getBoundingClientRect().top; // 댓글 머리가 읽는 칸 위쪽에서 얼마나 떨어져 있는지
    const bCm = tx('댓글로', '댓글이 시작하는 곳으로 가기 (거기 있을 때는 맨 위로)', () => {
      const atCmt = cmtGap() <= 24 || scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2 && scroll.scrollTop > 0; // 댓글에 와 있거나 더 내려갈 곳이 없으면
      scroll.scrollTo({ top: atCmt ? 0 : scroll.scrollTop + cmtGap() - 8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
    acts.append(bCm, bMod, bDel, bMng, bDc, reload, out, shut);
    top.append(acts);
    const by = el('div', 'by');
    whoInto(by, d);
    const nb = by.querySelector('b');
    if (nb) { nb.classList.add('who'); nb.title = '이 글쓴이의 글 찾기 · 갤로그'; nb.addEventListener('click', () => userMenu(nb, { nick: d.nick, uid: w.uid, ip: d.ip })); }
    by.append(' · ' + (row.querySelector('.gall_date')?.getAttribute('title') || d.date) + ' · 조회 ' + d.views);
    if (w.uid && w.uid === myUid()) by.prepend(el('span', 'mtag', '내 글'));
    rh.append(top, el('h2', null, d.title), by, mfr);

    const scroll = el('div', 'scroll'), body = el('div', 'body'), vote = el('div', 'vote'), vlyr = el('div', 'vlyr'), ch = el('div', 'ch'), cms = el('div', 'cms');
    body.append(el('div', 'msg', '글 불러오는 중'));
    const csort = el('div', 'csort'); // 댓글 정렬: 디시 글 화면의 등록순 · 최신순 · 답글순
    const setCh = (n) => ch.replaceChildren('댓글 ', el('b', null, String(n)), mcBtn, csort);
    for (const [v, name] of [['D', '등록순'], ['N', '최신순'], ['R', '답글순']]) {
      const b = el('button', (cmtSortNow() || 'D') === v ? 'on' : '', name);
      b.type = 'button';
      b.dataset.sort = v;
      b.addEventListener('click', () => {
        if (b.classList.contains('on')) return;
        S.cmtSort = v;
        save();
        for (const x of csort.children) x.classList.toggle('on', x === b);
        cache.clear(); // 다른 글에 받아 둔 댓글도 옛 차례라 버림
        cPages = 1;
        loadComments(true);
      });
      csort.append(b);
    }
    setCh(d.cmt);
    vlyr.hidden = true;
    cms.append(el('div', 'msg', '댓글 불러오는 중'));
    scroll.append(body, vote, vlyr, ch, mcBox, cms);
    scroll.addEventListener('scroll', () => { bCm.textContent = cmtGap() <= 24 || scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2 && scroll.scrollTop > 0 ? '맨 위로' : '댓글로'; }, { passive: true });

    const dock = el('div', 'dock'), ph = el('button', 'write');
    ph.type = 'button';
    const phGo = el('b');
    phGo.append(svgEl('send'));
    ph.append(el('span', null, '댓글 쓰기'), svgEl('sticker'), svgEl('txtcon'), phGo);
    dock.append(ph);
    if (S.dockFlow) { scroll.append(dock); appEl.querySelector('.read .main').replaceChildren(rh, scroll); } // 입력칸이 댓글 끝에 붙어 따라다님 (댓글이 없으면 글 바로 밑)
    else appEl.querySelector('.read .main').replaceChildren(rh, scroll, dock);
    dropPeek(no);
    drawFollow();

    getPost(no, d.href, !auto).then((node) => { // 내가 직접 연 글은 간격 없이 (자동으로 열린 글은 전처럼)
      if (appSel !== no) return;
      body.replaceChildren(...clonePost(node, !auto, S.appLight ? 'light' : 'dark').childNodes); // 자동으로 연 글에서는 유튜브를 저절로 틀지 않음
      mountPolls(body, () => openCompose(d.href, 'view', no), d.href);
      const mine = !!w.uid && w.uid === myUid(); // 내가 쓴 글일 때만 (비밀번호로 쓴 글은 [디시 화면]에서 수정 · 삭제)
      bMod.hidden = !(mine && node.dataset.mod);
      bDel.hidden = !(mine && node.dataset.del);
      bMng.hidden = !node.dataset.mng;
      mcBtn.hidden = !node.dataset.mngc;
      // 추천 · 비추천: 단추에 지금 숫자를 보여 주고, 누르면 그 글 화면의 진짜 추천 칸(안 보이게 불러 둠)의 단추를 한 번 대신 눌러 줌.
      // 숫자는 디시가 그 칸에 고쳐 적는 것을 그대로 옮김 (결과 알림은 디시 것이 그대로 뜸). 마우스를 올리면 미리 불러 두고, 그때 숫자도 지금 것으로 맞춤.
      const up = el('button', 'vup'), down = el('button', 'vdn'), upN = el('b', null, '0'), downN = el('b', null, '0'), upFix = el('small'), vh = el('div', 'vhold');
      const setCnt = (u, fx, dn) => {
        if (u !== '') upN.textContent = u;
        if (dn !== '') downN.textContent = dn;
        if (fx !== '') { upFix.textContent = '고정닉 ' + fx; upFix.hidden = false; }
      };
      upFix.hidden = vh.hidden = true;
      upFix.title = '추천한 고정닉 수';
      up.append('추천 ', upN, ' ', upFix);
      down.append('비추천 ', downN);
      setCnt(node.dataset.up || d.rec || '', node.dataset.upfix || '', node.dataset.down || '');
      let vf = null, vbox = null, want = '';
      const readDc = () => { // 디시 추천 칸에 적힌 지금 숫자를 단추로 옮김
        if (!vbox) return;
        const t = (q) => (vbox.querySelector(q)?.textContent || '').trim();
        setCnt(t('.up_num'), t('.sup_num .smallnum'), t('.down_num'));
        up.classList.toggle('on', !!vbox.querySelector('.btn_recom_up.on'));
        if (t('.up_num')) node.dataset.up = t('.up_num'); // 이 글을 다시 열어도 고친 숫자가 보이게
        if (t('.down_num')) node.dataset.down = t('.down_num');
        if (t('.sup_num .smallnum')) node.dataset.upfix = t('.sup_num .smallnum');
      };
      const hit = () => { const b = vbox.querySelector(want === 'up' ? '.btn_recom_up' : '.btn_recom_down'); want = ''; if (b) b.click(); readDc(); };
      const vload = () => {
        if (vf) return;
        vf = writeFrame(d.href, null, { pick: '.btn_recommend_box', css: S.appLight ? APP_VOTE_CSS_L : APP_VOTE_CSS, title: '추천 · 비추천', loading: '디시 추천 버튼 불러오는 중',
          fail: '추천 버튼을 불러오지 못했어요. 위쪽 [디시 화면]에서 눌러 주세요.',
          onReady: (doc, target) => {
            vbox = target;
            new doc.defaultView.MutationObserver(readDc).observe(target, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
            readDc();
            if (want) hit();
          } });
        vf.fr.hidden = true; // 디시 추천 칸은 보이지 않게 두고 숫자만 옮김
        vh.append(vf.msg, vf.fr);
      };
      const press = (which) => { want = which; vload(); vh.hidden = false; if (vbox) hit(); };
      up.type = down.type = 'button';
      let vhov = 0; // 마우스가 스치기만 한 것은 넘김 (0.18초 머물 때 미리 불러 둠 — 디시 글 화면을 통째로 불러오는 일이라)
      for (const b of [up, down]) { b.addEventListener('mouseenter', () => { clearTimeout(vhov); vhov = setTimeout(vload, 180); }); b.addEventListener('mouseleave', () => clearTimeout(vhov)); }
      up.addEventListener('click', () => press('up'));
      down.addEventListener('click', () => press('down'));
      // 공유 · 스크랩 · 신고: 그 글 화면의 진짜 단추 줄(.recom_bottom_box)을 안 보이게 불러 두고, 누르면 디시 단추를 한 번 대신 눌러 줌.
      // 그러면 디시가 띄우는 창(공유하기 · 스크랩 · 신고하기)만 글 아래에 보임 — 그 뒤의 확인 · 저장 · 신고 접수는 전부 디시 것 그대로.
      const ASEL = { share: ['.btn_snsmore', '공유'], scrap: ['.btn_snscrap', '스크랩'], report: ['.btn_report', '신고'] };
      let af = null, abox = null, awant = '';
      const ahit = () => {
        const [q, name] = ASEL[awant];
        awant = '';
        const b = abox.querySelector(q);
        if (b) { af.msg.hidden = true; b.click(); return; }
        af.msg.textContent = `이 글에는 디시 ${name} 단추가 없어요. 위쪽 [디시 화면]에서 확인해 주세요.`;
        af.msg.hidden = false;
      };
      const aload = () => {
        if (af) return;
        af = writeFrame(d.href, null, { pick: '.recom_bottom_box', target: '_blank', css: S.appLight ? APP_LYR_CSS_L : APP_LYR_CSS, title: '공유 · 스크랩 · 신고', loading: '디시 공유 · 스크랩 · 신고 창 불러오는 중',
          fail: '공유 · 스크랩 · 신고 창을 불러오지 못했어요. 위쪽 [디시 화면]에서 해 주세요.',
          onReady: (doc, target) => {
            abox = target;
            const sync = () => vlyr.classList.toggle('has', [...target.children].some((k) => k.tagName === 'DIV')); // 디시 창이 떠 있는 동안
            new doc.defaultView.MutationObserver(sync).observe(target, { childList: true });
            sync();
            if (awant) ahit();
          } });
        vlyr.append(af.msg, af.fr);
      };
      const mkA = (kind, tip, first) => {
        const b = el('button', 'va' + (first ? ' va1' : ''), ASEL[kind][1]);
        b.type = 'button';
        b.title = tip;
        b.dataset.act = kind;
        b.addEventListener('mouseenter', aload);
        b.addEventListener('click', () => { awant = kind; aload(); vlyr.hidden = false; if (abox) ahit(); });
        return b;
      };
      vote.replaceChildren(up, down, mkA('share', '이 글 공유 (디시의 공유하기 창)', true), mkA('scrap', '이 글 스크랩 (디시 스크랩에 저장)'), mkA('report', '이 글 신고 (디시의 신고하기 창)'), vh);
    }, () => { if (appSel === no) body.replaceChildren(el('div', 'msg', '글 내용을 못 불러왔어요. 오른쪽 위 화살표로 원래 화면에서 열어 보세요.')); });

    let cPages = 1; // [댓글 더 보기]로 펼쳐 둔 쪽 수
    let shownIds = ''; // 지금 보여 주는 댓글 번호들 (디시 쓰기 칸 쪽 목록과 견줌)
    let seenCmt = null; // 이 글에서 이미 보여 준 댓글 번호들 — 다시 받았을 때 여기 없는 것이 '새로 달린 댓글'
    const dcChanged = (sig) => { // 디시 쓰기 칸이 든 글 화면의 댓글 목록이 달라짐: 우리 목록과 같으면(그 화면이 처음 댓글을 불러온 것) 그대로, 다르면(방금 등록 · 삭제) 바로 다시 받음
      if (appSel !== no) return;
      const ids = String(sig || '').split('|')[0];
      if (ids && ids === shownIds) return;
      loadComments(true);
    };
    const loadComments = (fresh) => {
      if (fresh) cache.delete(no);
      openRowCnt = cmtCount(row);
      getComments(no, fresh ? -1 : cmtCount(row), true, !auto).then(function draw(data) {
        if (appSel !== no) return;
        const shown = data.list.filter((c) => !dcBlocked({ text: String(c.memo || '').replace(/<[^>]*>/g, ''), nick: c.name, ip: c.ip, uid: c.user_id })); // 디시에서 차단해 둔 사람 · 낱말의 댓글은 뺌
        setCh(Math.max(data.total, data.list.length));
        markRead(no, Math.max(data.total, data.list.length, cmtCount(row)));
        shownIds = [...new Set(data.list.map((c) => String(c.no)).filter((v) => /^\d+$/.test(v) && v !== '0'))].sort().join(',');
        const nodes = shown.map((c) => appComment(c, w));
        if (seenCmt) nodes.forEach((n, i) => { // 처음 연 때가 아니면: 전에 없던 댓글을 잠깐 표시
          if (seenCmt.has(String(shown[i].no))) return;
          n.classList.add('cnew');
          setTimeout(() => n.classList.remove('cnew'), 4500);
        });
        seenCmt = seenCmt || new Set();
        for (const c of data.list) seenCmt.add(String(c.no));
        if (nodes.length) cms.replaceChildren(...nodes);
        else cms.replaceChildren(el('div', 'msg empty', '아직 댓글이 없어요'));
        const at = data.page || 1;
        if ((data.pages || 1) > at) { // 댓글이 여러 쪽이면 다음 쪽을 이어 붙임
          const more = el('button', 'cmore', `댓글 더 보기 (${at + 1}/${data.pages}쪽)`);
          more.type = 'button';
          more.addEventListener('click', () => {
            more.disabled = true;
            more.textContent = '댓글 불러오는 중';
            new Promise((ok, fail) => { queue.unshift({ no: 'c' + no + '-' + (at + 1), run: () => fetchComments(no, at + 1), ok, fail }); pump(); }).then((nx) => {
              const have = new Set(data.list.map((c) => String(c.no)));
              data.list.push(...nx.list.filter((c) => !have.has(String(c.no))));
              if (seenCmt) for (const c of nx.list) seenCmt.add(String(c.no)); // 더 보기로 펼친 옛 댓글은 '새 댓글'이 아님
              data.page = at + 1;
              cPages = Math.max(cPages, data.page);
              draw(data);
            }, () => { more.disabled = false; more.textContent = '댓글을 못 불러왔어요 — 다시 누르기'; });
          });
          cms.append(more);
          if (cPages > at) more.click(); // 댓글을 다시 받았을 때(새 댓글이 달려 저절로 고쳐질 때 등) 펼쳐 둔 쪽까지 다시 이어 붙임
        }
        if (fresh && dock.classList.contains('writing')) dock.scrollIntoView({ block: 'nearest' }); // 쓰는 중이면 방금 단 댓글 아래의 입력칸이 계속 보이게
        if (wantCno) { // 알림으로 온 댓글: 뒤쪽에 있으면 [댓글 더 보기]로 펼쳐 가며 찾음 (12쪽까지)
          const hit = cms.querySelector('.cm[data-cno="' + wantCno + '"]'), more = cms.querySelector('.cmore');
          if (hit) {
            wantCno = '';
            hit.classList.add('cnew', 'cfoc');
            setTimeout(() => hit.classList.remove('cnew', 'cfoc'), 4500);
            requestAnimationFrame(() => hit.scrollIntoView({ block: 'center' }));
          } else if (more && !more.disabled && at < 12) more.click();
          else if (!more || at >= 12) wantCno = '';
        }
      }, () => { if (appSel === no) cms.replaceChildren(el('div', 'msg', '댓글을 못 불러왔어요. 잠시 뒤에 위쪽 돌림 화살표를 눌러 보세요.')); });
    };
    loadComments(false);
    cms.addEventListener('click', (e) => { // 댓글의 [답글] · [삭제]: 그 글 화면에서 디시의 답글 칸 · 삭제 단추만 잘라서 불러옴 (등록 · 비밀번호 확인은 디시가 함)
      const who = e.target instanceof Element ? e.target.closest('.who') : null;
      if (who) { userMenu(who, { nick: who.dataset.nick, uid: who.dataset.uid, ip: who.dataset.ip }); return; }
      const b = e.target instanceof Element ? e.target.closest('.cact button') : null;
      const cm = b && b.closest('.cm');
      const cno = cm && cm.dataset.cno;
      if (!cno) return;
      const isRep = cm.classList.contains('rep'), kind = b.classList.contains('cdel') ? 'd' : b.classList.contains('cmod') ? 'm' : 'r';
      const old = cms.querySelector('.cfr');
      const same = old && old.dataset.cno === cno && old.dataset.kind === kind;
      if (old) old.remove();
      if (same) return; // 같은 단추를 다시 누르면 닫음
      const holder = el('div', 'cfr' + (kind === 'd' ? ' del' : ''));
      holder.dataset.cno = cno;
      holder.dataset.kind = kind;
      cm.after(holder);
      let fin = false;
      const done = () => { if (fin) return; fin = true; holder.remove(); loadComments(true); };
      const li = (isRep ? '#reply_li_' : '#comment_li_') + cno;
      let pressed = false;
      const write = { css: S.appLight ? APP_WRITE_CSS_L : APP_WRITE_CSS, focus: true, keepInView: true, doneWhenGone: true };
      const OPT = {
        r: { ...write, title: '답글 쓰기', loading: '디시 답글 칸 불러오는 중', fail: '답글 칸을 불러오지 못했어요. 위쪽 [디시 화면]에서 달아 주세요.',
          prepare: (doc) => {
            if (!pressed) {
              const t = doc.querySelector(li + (isRep ? ' .btn_re_reply_write_all' : ' .btn_reply_write_all'));
              if (!t) return null;
              pressed = true;
              t.click(); // 디시가 이 댓글 아래에 답글 칸(#cmt_write_box)을 만듦
            }
            return doc.getElementById('cmt_write_box');
          } },
        m: { ...write, title: '댓글 수정', loading: '디시 댓글 수정 칸 불러오는 중', fail: '댓글 수정 칸을 불러오지 못했어요. 쓴 지 15분이 지난 댓글은 디시에서 고칠 수 없어요.',
          prepare: (doc) => {
            if (!pressed) {
              const t = doc.querySelector(li + ' .btn_cmt_modify');
              if (!t) return null;
              pressed = true;
              t.click(); // 디시가 그 댓글 안에 수정 칸(.cmt_edit — 닉네임 · 글 칸 · 남은 시간 · 취소 · 저장)을 만듦
            }
            return doc.querySelector(li + ' .cmt_edit');
          } },
        d: { css: S.appLight ? APP_CDEL_CSS_L : APP_CDEL_CSS, doneWhenGone: true, title: '댓글 삭제', loading: '디시 댓글 삭제 단추 불러오는 중', fail: '이 댓글의 삭제 단추를 불러오지 못했어요. 위쪽 [디시 화면]에서 지워 주세요.',
          prepare: (doc) => {
            const boxd = doc.querySelector(li + ' .cmt_mdf_del'), btn = boxd && boxd.querySelector('.btn_cmt_delete');
            if (!btn) return null;
            if (!pressed) { pressed = true; setTimeout(() => btn.click(), 60); } // 칸을 보여 준 다음에 눌러 줌 → 비밀번호 칸 · 확인 창은 디시 것이 뜸
            return boxd;
          } },
      };
      const start = () => { const f = writeFrame(d.href, done, OPT[kind]); holder.replaceChildren(f.msg, f.fr); };
      if (kind !== 'd') { start(); return; }
      const ask = el('div', 'cask'), yes = el('button', 'yes', '지우기'), nope = el('button', null, '취소');
      yes.type = nope.type = 'button';
      yes.addEventListener('click', start);
      nope.addEventListener('click', () => holder.remove());
      ask.append('이 댓글을 지울까요?', yes, nope);
      holder.append(ask);
    });
    openReload = () => { if (appSel === no) loadComments(true); };
    reload.addEventListener('click', () => loadComments(true));
    // 쓰려고 할 때에만 디시 쓰기 칸을 불러옴 (읽기만 할 때는 가볍게). 입력칸에 마우스를 올리면 미리 불러 두어서 눌렀을 때 바로 뜨게 함.
    let wf = null, wshown = false; // wshown = 내가 쓰려고 한 적이 있음(자리 표시 칸을 눌렀거나 글 칸에 커서를 넣음)
    const wload = (show) => {
      if (wf) return;
      wf = writeFrame(d.href, dcChanged, { css: S.appLight ? APP_WRITE_CSS_L : APP_WRITE_CSS, focus: () => wshown, keepInView: () => wshown,
        onTyping: (on) => { if (on) wshown = true; dock.classList.toggle('writing', on); }, // '쓰는 중'은 칸이 떠 있는 것만으로는 아님 — 글 칸에 커서 · 글이 있거나 디시콘 창이 열렸을 때
        onReady: () => { if (show && ph.isConnected) { ph.remove(); wf.fr.hidden = false; } } }); // 준비되면 자리 표시 칸 대신 디시 쓰기 칸을 그 자리에
      wf.msg.hidden = wf.fr.hidden = true;
      dock.append(wf.msg, wf.fr);
    };
    let phov = 0;
    ph.addEventListener('mouseenter', () => { clearTimeout(phov); phov = setTimeout(() => wload(false), 180); });
    ph.addEventListener('mouseleave', () => clearTimeout(phov));
    ph.addEventListener('click', () => {
      const first = !wf;
      wload(false);
      wshown = true;
      dock.classList.add('writing'); // 여기서부터 '쓰는 중'
      ph.remove();
      wf.fr.hidden = false;
      if (first || wf.fr.style.height === '0px') wf.msg.hidden = !!wf.fr.contentDocument?.querySelector('.dcp-keep'); // 아직 불러오는 중이면 안내를 보임
      wf.focus();
    });
    // 내가 연 글에는 디시 쓰기 칸을 바로 불러와 보여 줌 (누르지 않아도 됨 · 커서는 가져가지 않음). 글을 빠르게 넘길 때는 건너뛰려고 잠깐 뒤에, 자동으로 열린 글은 전처럼 누를 때.
    // 디시 글 화면을 통째로 한 번 더 불러오는 일이라, 쓰기 칸이 화면 가까이(아래로 700px 안) 왔을 때만 — 긴 글 · 댓글 많은 글을 위쪽만 보고 넘기면 안 불러옴
    if (wrIO) { wrIO.disconnect(); wrIO = null; }
    if (S.wrAuto && !auto) setTimeout(() => {
      if (appSel !== no || !dock.isConnected || wf) return;
      if (typeof IntersectionObserver !== 'function') { wload(true); return; }
      if (wrIO) wrIO.disconnect();
      const io = wrIO = new IntersectionObserver((es) => {
        if (!es.some((e) => e.isIntersecting)) return;
        io.disconnect();
        if (wrIO === io) wrIO = null;
        if (appSel === no && dock.isConnected) wload(true);
      }, { root: dock.closest('.scroll'), rootMargin: '0px 0px 700px 0px' });
      io.observe(dock);
    }, 900);
  }

  // 디시 글쓰기 화면에서 위 · 아래 군더더기만 가림 (글쓰기 칸 자체는 건드리지 않음)
  const COMPOSE_CSS = `
    .dcheader, .gnb_bar, #visit_history, .visit_bookmark, .dcfoot, .stickyunit_rail, .rightbanner1, ins.adsbygoogle { display: none !important; }
    html, body { background: #fff !important; }
  `;

  // 어두운 테마: 흰 바탕을 짙은 회색으로 뒤집음(invert .8 → #333). 사진 · 영상은 정확히 되돌림(invert 1 뒤 contrast 1.6667 = 뒤집기 .8 의 거꾸로)
  const PIC_BACK = 'img, video, canvas, embed, object { filter: invert(1) contrast(1.6667) hue-rotate(180deg) !important; }';
  const COMPOSE_DARK_CSS = 'html { background: #fff !important; filter: invert(.8) hue-rotate(180deg) !important; } ' + PIC_BACK;
  const editUrl = (href, kind) => { // 글 화면 주소 → 그 글의 수정 · 삭제 화면 주소 (디시 주소 꼴: /board/view/ → /board/modify/ · /board/delete/)
    const u = new URL(href, location.href);
    const v = new URL(u.origin + u.pathname.replace(/\/view\/?$/, '/' + kind + '/'));
    v.searchParams.set('id', u.searchParams.get('id') || GALL);
    v.searchParams.set('no', u.searchParams.get('no') || '');
    return v.href;
  };
  const FRAME_KIND = {
    write: { title: '글쓰기', note: '등록하면 이 창이 닫히고 목록에 바로 보여요', out: '원래 화면에서 쓰기', stay: /\/write/, load: '디시 글쓰기 화면 불러오는 중' },
    modify: { title: '글 수정', note: '수정을 마치면 이 창이 닫혀요', out: '원래 화면에서 수정', stay: /\/modify/, load: '디시 글 수정 화면 불러오는 중' },
    delete: { title: '글 삭제', note: '삭제를 마치면 이 창이 닫혀요', out: '원래 화면에서 삭제', stay: /\/delete/, load: '디시 글 삭제 화면 불러오는 중' },
    view: { title: '디시 원래 글 화면', note: '여기 없는 디시 기능은 이 창에서 쓰세요', out: '새 탭으로 열기', stay: null, load: '디시 글 화면 불러오는 중' },
  };
  function openCompose(href, kind, no) {
    if (!appEl || appEl.querySelector('.compose') || !sameSite(href)) return;
    const K = FRAME_KIND[kind] || FRAME_KIND.write;
    const box = el('section', 'compose'), bar = el('div', 'bar');
    const msg = el('div', 'dcp-in-msg', K.load);
    const fr = el('iframe');
    fr.title = K.title;
    const out = el('a', null, K.out); out.href = href; out.target = '_blank'; out.rel = 'noopener';
    const shut = el('button', 'shut', '닫기'); shut.type = 'button';
    const canTheme = K !== FRAME_KIND.view && !S.appLight; // (옛 방식) 색 뒤집기는 어두운 바탕에서만 · [디시 화면]은 원래 색 그대로
    const thm = el('button', 'thm'); thm.type = 'button'; thm.hidden = true;
    const paint = () => { // 디시 글쓰기 · 수정 화면이면 새 화면 모양을 입히고, 그 밖의 화면(삭제 화면 등)은 전처럼 색만 뒤집음
      let doc = null;
      try { doc = fr.contentDocument; } catch (e) { doc = null; }
      const hasForm = K !== FRAME_KIND.view && !!(doc && doc.querySelector('#write_wrap')); // 디시 글쓰기 칸이 있는 화면
      const skin = hasForm && S.writeSkin !== false;   // 새 모양 (어둡게 · 밝게는 새 화면 바탕을 따름)
      const flip = !hasForm && canTheme && S.writeDark;
      thm.hidden = !hasForm;
      thm.textContent = skin ? '디시 모양으로 보기' : '새 모양으로 보기';
      thm.title = skin ? '디시 원래 글쓰기 모양으로 보기 (기능은 똑같아요)' : '새 화면에 맞춘 모양으로 보기';
      fr.style.background = skin ? (S.appLight ? '#fff' : '#313338') : flip ? '#333' : '#fff';
      if (!doc || !doc.head) return;
      const put = (d, id, css, on) => {
        let st = d.getElementById(id);
        if (on) { if (!st) { st = d.createElement('style'); st.id = id; d.head.append(st); } if (st.textContent !== css) st.textContent = css; } else if (st) st.remove();
      };
      put(doc, 'dcp-compose', COMPOSE_FONT + (S.appLight ? APP_COMPOSE_LIGHT : APP_COMPOSE_DARK) + APP_COMPOSE_BASE, skin);
      put(doc, 'dcp-dark', COMPOSE_DARK_CSS, flip);
      for (const inner of doc.querySelectorAll('iframe')) { // 안쪽에 또 있는 틀: 사진만 원래 색으로
        let d2 = null;
        try { d2 = inner.contentDocument; } catch (e) { d2 = null; }
        if (d2 && d2.head) put(d2, 'dcp-dark-pic', PIC_BACK, flip);
      }
    };
    thm.addEventListener('click', () => { S.writeSkin = S.writeSkin === false; save(); paint(); });
    const close = (done, path) => {
      box.remove();
      if (K === FRAME_KIND.view) { if (no && appSel === no && openReload) openReload(); return; } // 원래 화면에서 댓글을 달았을 수 있으니 댓글만 다시 받음
      if (!done) return;
      if (no) postCache.delete(no);
      if (K === FRAME_KIND.delete && no && !/\/board\/view/.test(path || '')) { // 지운 글은 목록에서도 뺌 (글 화면으로 돌아왔으면 지우지 않은 것)
        const r = rows().find((x) => x.dataset.no === no);
        if (r) r.remove();
        if (appSel === no) closePost();
        renderList();
      } else if (no && appSel === no) openPost(no);        // 고친 내용으로 다시 보여 줌
      backoff = 0;
      tick();
    };
    shut.addEventListener('click', () => close(false));
    bar.append(el('span', null, K.title), el('small', null, K.note), thm, out, shut);
    paint();
    // 디시 원래 화면이 비치지 않게: 틀은 숨겨 둔 채로 불러오고, 화면이 뜨기 시작하자마자 가림 규칙 · 모양을 끼운 뒤(다 불러올 때까지 기다리지 않음) 보여 줌.
    // 일을 마쳐 디시가 다른 화면(목록 · 글 화면)으로 넘어가면 그 화면이 비치기 전에 바로 닫음.
    let loads = 0, seenStay = false, shown = false, closed = false;
    fr.style.visibility = 'hidden';
    const reveal = () => { if (shown) return; shown = true; fr.style.visibility = ''; msg.hidden = true; };
    const dress = () => { // 틀 안 화면에 가림 규칙 + 모양을 끼움 (여러 번 불러도 한 번씩만 들어감). 아직 빈 화면이면 false
      const doc = fr.contentDocument;
      if (!doc || !doc.documentElement || !/^https?:$/.test(doc.location.protocol)) return false;
      if (!doc.getElementById('dcp-base')) { const st = doc.createElement('style'); st.id = 'dcp-base'; st.textContent = COMPOSE_CSS; (doc.head || doc.documentElement).append(st); }
      paint();
      return true;
    };
    const leave = (path) => { if (closed) return; closed = true; close(true, path); };
    const watch = () => {
      if (!box.isConnected || closed) return;
      let ok = false, path = '';
      try { ok = dress(); path = ok ? fr.contentWindow.location.pathname : ''; } catch (e) { ok = false; }
      if (ok) {
        if (K.stay && K.stay.test(path)) seenStay = true;
        else if (K.stay && seenStay && path) { leave(path); return; } // 일을 마쳐서 목록 · 글 화면으로 넘어가는 중
        if (fr.contentDocument.readyState !== 'loading') reveal();
      }
      setTimeout(watch, shown ? 250 : 40); // 보여 준 뒤에는 느긋하게 (바탕을 바꾸거나 디시가 화면을 고쳐 그릴 때 다시 맞춤)
    };
    fr.addEventListener('load', () => {
      let path = '';
      try { path = fr.contentWindow.location.pathname; } catch (e) { path = ''; }
      loads++;
      if (!box.isConnected || closed) return;
      if (K.stay && loads > 1 && path && !K.stay.test(path)) { leave(path); return; } // 일을 마쳐서 목록 · 글 화면으로 넘어감
      let ok = false;
      try { ok = dress(); } catch (e) { ok = false; }
      if (ok) reveal(); // 틀을 처음 붙일 때 빈 화면(about:blank)이 먼저 '다 불러옴'으로 잡히는 것은 넘김 — 진짜 화면이 아님
    });
    setTimeout(() => { // 아주 느리거나 못 불러올 때: 기다리게만 하지 않고 보여 주고, 화면이 없으면 안내
      if (!box.isConnected || shown) return;
      let ok = false;
      try { ok = dress(); } catch (e) { ok = false; }
      reveal();
      if (!ok) { msg.hidden = false; msg.textContent = K.title + ' 화면을 불러오지 못했어요. [' + K.out + ']를 눌러 주세요.'; }
    }, 8000);
    box.append(bar, msg, fr);
    appEl.append(box);
    fr.src = href;
    watch();
  }

  // ── 새 글 칸: 자동 새로고침으로 들어온 글의 내용을 읽기 창 위쪽에 바로 보여 줌 (보던 글은 아래에 그대로)
  let peekList = [], peekAt = 0;   // 새로 온 글 번호들 (맨 앞이 가장 새 글)
  let openReload = null, openRowCnt = -1; // 지금 읽는 글의 댓글 다시 받기 · 마지막으로 받았을 때 목록에 적혀 있던 댓글 수
  function dropPeek(no) {
    const i = peekList.indexOf(no);
    if (i < 0) return;
    peekList.splice(i, 1);
    peekAt = Math.min(peekAt, Math.max(0, peekList.length - 1));
    showPeek();
  }
  let peekTimer = 0, peekTouch = 0;
  function armPeek() {
    clearTimeout(peekTimer);
    if (!(S.peekSec > 0) || !peekList.length) return;
    peekTimer = setTimeout(function shut() {
      if (Date.now() - peekTouch < 6000) { peekTimer = setTimeout(shut, 4000); return; } // 방금 그 칸에서 마우스를 움직이거나 굴렸으면(보는 중) 조금 뒤에 다시 봄 — 가만히 올려져만 있는 것은 치지 않음
      peekList = [];
      showPeek();
    }, S.peekSec * 1000);
  }
  function pushPeek(nos) {
    if (!appEl || !S.peek) return;
    if (appEl.classList.contains('live') && !appSel) return; // 중계 화면에서 글을 안 읽는 동안은 새 글 칸이 안 보이니 내용도 받지 않음
    const fresh = nos.filter((n) => n !== appSel && !peekList.includes(n));
    if (!fresh.length) return;
    peekList = [...fresh, ...peekList].slice(0, 20);
    peekAt = 0;
    showPeek();
    armPeek();
  }
  function showPeek() {
    if (!appEl) return;
    const box = appEl.querySelector('.peek');
    let row = null;
    while (peekList.length && !(row = rows().find((r) => r.dataset.no === peekList[peekAt]))) { peekList.splice(peekAt, 1); peekAt = Math.min(peekAt, Math.max(0, peekList.length - 1)); }
    if (!peekList.length || !row || !S.peek) { box.hidden = true; box.replaceChildren(); return; }
    const no = peekList[peekAt], d = rowData(row);
    const ph = el('div', 'ph'), pb = el('div', 'pb');
    const title = el('b', 'ell', d.title);
    title.title = '이 글을 아래 읽기 창에서 열기';
    title.addEventListener('click', () => openPost(no));
    const by = el('small', null, (d.nick || 'ㅇㅇ') + (d.ip ? ' (' + d.ip + ')' : '') + ' · ' + d.date);
    const mk = (cls, icon, text, tip, fn) => { const b = el('button', cls); b.type = 'button'; b.title = tip; if (icon) b.append(svgEl(icon)); if (text) b.append(text); b.addEventListener('click', fn); return b; };
    ph.append(el('em', null, peekList.length > 1 ? `새 글 ${peekAt + 1}/${peekList.length}` : '새 글'), title, by);
    if (peekList.length > 1) ph.append(mk('pv', 'fold', '', '더 새 글', () => { peekAt = Math.max(0, peekAt - 1); showPeek(); }), mk('nx', 'fold', '', '앞서 온 글', () => { peekAt = Math.min(peekList.length - 1, peekAt + 1); showPeek(); }));
    ph.append(mk('', '', '읽기', '아래 읽기 창에서 열기', () => openPost(no)), mk('', 'x', '', '새 글 칸 닫기', () => { peekList = []; showPeek(); }));
    pb.append(el('div', 'msg', '글 불러오는 중'));
    box.replaceChildren(ph, pb);
    box.hidden = false;
    if (!d.href) { pb.replaceChildren(el('div', 'msg', '이 글은 여기서 못 보여 드려요')); return; }
    getPost(no, d.href).then((node) => { if (peekList[peekAt] === no && pb.isConnected) pb.replaceChildren(...clonePost(node, false, S.appLight ? 'light' : 'dark').childNodes); },
      () => { if (peekList[peekAt] === no && pb.isConnected) pb.replaceChildren(el('div', 'msg', '글 내용을 못 불러왔어요')); });
  }

  // ── 알림: 디시가 받아 온 알림을 새 화면 모양으로. (디시 알림 칸은 새 화면에서 가려져 있음)
  const alarmSeen = new Set();
  const alarmBoxes = new WeakSet();
  let alarmObs = null, alarmT = 0;
  function openLoose(href, fc) { // 지금 목록에 없는 이 갤러리 글을 읽기 창에: 그 글 화면을 한 번 받아 줄을 만들어서 엶. 못 받으면(지워진 글 등) 디시 글 화면을 창 안에 띄움
    let u = null;
    try { u = new URL(href, location.href); } catch (e) { return; }
    const no = u.searchParams.get('no') || '';
    const clean = u.origin + u.pathname + '?id=' + encodeURIComponent(GALL) + '&no=' + encodeURIComponent(no);
    const wait = el('div', 'toast', '글 불러오는 중');
    wrap.append(wait);
    setTimeout(() => wait.remove(), 1500);
    new Promise((ok, fail) => { queue.unshift({ no: 'v' + no, run: () => fetchView(clean), ok, fail }); pump(); }).then((doc) => {
      const row = rowFromView(doc, no, clean);
      if (!row) throw new Error('no head');
      extraRows.set(no, row);
      if (extraRows.size > 30) extraRows.delete(extraRows.keys().next().value);
      try { postCache.set(no, { at: Date.now(), node: postFromDoc(doc) }); } catch (e) { postCache.delete(no); } // 본문도 같이 받아 둠 (한 번만 받게)
      cache.delete(no);
      focusCno = fc || '';
      openPost(no);
    }).catch(() => openCompose(u.href, 'view', ''));
  }
  function openAlarm(href) { // [보기]: 이 갤러리 글이면 읽기 창에(목록에 없으면 그 글을 받아서) · 다른 갤러리 글이면 그 갤러리의 새 화면으로 가서 · 디시 밖 주소면 새 탭에
    let u = null;
    try { u = new URL(href, location.href); } catch (e) { return; }
    if (u.origin !== location.origin && !(u.protocol === 'https:' && DC_HOST.test(u.href))) return;
    const no = u.searchParams.get('no') || '', id = u.searchParams.get('id') || '', fc0 = u.searchParams.get('fcno') || '', fc = /^\d{1,14}$/.test(fc0) ? fc0 : '';
    if (u.origin === location.origin && /\/board\/view/.test(u.pathname)) {
      if (!/^\d{1,12}$/.test(no) || !/^[\w-]{1,60}$/.test(id)) { openCompose(u.href, 'view', ''); return; }
      if (id !== GALL) { location.assign(u.origin + u.pathname.replace(/\/board\/view\/?$/, '/board/lists/') + '?id=' + encodeURIComponent(id) + '#dcp-open=' + no + (fc ? '&fc=' + fc : '')); return; }
      if (rows().some((r) => r.dataset.no === no)) { cache.delete(no); focusCno = fc; openPost(no); }
      else openLoose(u.href, fc);
    } else window.open(u.href, '_blank', 'noopener');
  }
  function openFromHash() { // 다른 갤러리의 알림 [보기]로 넘어왔을 때: 주소 끝에 적어 둔 글(#dcp-open=번호&fc=댓글번호)을 엶
    const m = /^#dcp-open=(\d{1,12})(?:&fc=(\d{1,14}))?$/.exec(location.hash || '');
    if (!m) return;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* 주소만 못 지움 */ }
    if (rows().some((r) => r.dataset.no === m[1])) { focusCno = m[2] || ''; openPost(m[1]); }
    else openLoose(location.origin + location.pathname.replace(/\/lists\/?$/, '/view/') + '?id=' + encodeURIComponent(GALL) + '&no=' + m[1], m[2] || '');
  }
  const memoText = (memo) => { // 댓글 내용(디시가 준 글자)을 한 줄 글자로: 디시콘 · 그림 · 음성은 글자로 바꿈
    const d = new DOMParser().parseFromString('<div>' + String(memo || '') + '</div>', 'text/html');
    d.querySelectorAll('script, style').forEach((n) => n.remove());
    d.querySelectorAll('img, video').forEach((n) => n.replaceWith(/dccon/i.test(n.outerHTML) ? '[디시콘]' : '[그림]'));
    d.querySelectorAll('iframe, audio').forEach((n) => n.replaceWith('[음성 댓글]'));
    d.querySelectorAll('.coment_dccon_txt').forEach((n) => n.prepend('[글자콘] '));
    d.querySelectorAll('br').forEach((n) => n.replaceWith(' '));
    return d.body.textContent.replace(/\s+/g, ' ').trim();
  };
  const alarmTarget = (href) => { // 알림 주소에서 글 · 댓글 번호를 읽음 (같은 디시 주소의 글 화면이고 댓글 번호 fcno 가 있을 때만)
    let u = null;
    try { u = new URL(href, location.href); } catch (e) { return null; }
    if (u.origin !== location.origin || !/\/board\/view/.test(u.pathname)) return null;
    const id = u.searchParams.get('id') || '', no = u.searchParams.get('no') || '', fc = u.searchParams.get('fcno') || '', fp = u.searchParams.get('fpno') || '';
    if (!/^[\w-]{1,60}$/.test(id) || !/^\d{1,12}$/.test(no) || !/^\d{1,14}$/.test(fc)) return null;
    return { id, no, fc, fp: /^-?\d{1,14}$/.test(fp) ? fp : '', type: u.pathname.startsWith('/mgallery') ? 'M' : u.pathname.startsWith('/mini') ? 'MI' : u.pathname.startsWith('/person') ? 'PR' : 'G' };
  };
  async function fetchAlarmComment(w) { // 그 댓글이 든 쪽을 받아 그 댓글의 글자만 돌려줌 (못 받으면 빈 글자 — 알림 글만 보이면 됨)
    try {
      const body = new URLSearchParams({ id: w.id, no: w.no, cmt_id: w.id, cmt_no: w.no, focus_cno: w.fc, focus_pno: w.fp, e_s_n_o: token, comment_page: 1, sort: '', prevCnt: '', board_type: '', _GALLTYPE_: w.type });
      const r = await fetch(location.origin + '/board/comment/', { method: 'POST', credentials: 'same-origin',
        headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }, body });
      if (!r.ok) return '';
      const t = await r.text(), j = t ? JSON.parse(t) : {};
      const c = (j.comments || []).find((x) => x && String(x.no) === w.fc);
      if (!c) return '';
      const text = memoText(c.memo);
      return dcBlocked({ text, nick: c.name, ip: c.ip, uid: c.user_id }) ? '' : text; // 디시에서 차단해 둔 사람 · 낱말이면 보여 주지 않음
    } catch (e) { return ''; }
  }
  const ALARM_KEEP = 60; // 알림이 떠 있는 시간(초). 지나면 새 화면에서만 사라짐 — 디시 알림 목록에서는 지우지 않음. 마우스를 올려 두거나 펼쳐 둔 동안은 멈춤
  const ALARM_MAX = 20;  // 모아 두는 알림 수 (넘으면 오래된 것부터 뺌)
  function alarmLayout() { // 알림이 둘 이상이면 한 묶음으로: 가장 새 것 한 장 + '알림 N개' 머리(눌러서 펼침)
    const stack = appEl && appEl.querySelector('.alarms');
    if (!stack) return;
    const n = stack.querySelectorAll('.alm').length;
    if (!n) { stack.remove(); return; }
    if (n < 2) stack.classList.remove('open');
    const open = stack.classList.contains('open'), head = stack.querySelector('.ahead'), tg = head.querySelector('.tg');
    stack.classList.toggle('grp', n > 1);
    stack.classList.toggle('many', n > 2);
    head.hidden = n < 2;
    head.querySelector('b').textContent = String(n);
    tg.textContent = open ? '접기' : '모두 보기';
    tg.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) { const list = stack.querySelector('.alist'); list.scrollTop = list.scrollHeight; } // 가장 새 것(맨 아래)이 보이게
  }
  function alarmStack() {
    let stack = appEl.querySelector('.alarms');
    if (stack) return stack;
    stack = el('div', 'alarms');
    const head = el('div', 'ahead'), lab = el('span'), tg = el('button', 'tg', '모두 보기'), all = el('button', 'all', '모두 닫기');
    tg.type = all.type = 'button';
    all.title = '알림을 모두 닫기 (디시 알림 목록에서도 지워요)';
    lab.append('알림 ', el('b', null, '0'), '개');
    head.hidden = true;
    head.append(lab, tg, all);
    tg.addEventListener('click', () => { stack.classList.toggle('open'); alarmLayout(); });
    all.addEventListener('click', () => { for (const b of [...stack.querySelectorAll('.alm')]) if (b._dismiss) b._dismiss(); });
    stack.append(head, el('div', 'alist'));
    appEl.append(stack);
    const id = setInterval(() => { // 1초마다 남은 시간을 줄임
      if (!stack.isConnected) { clearInterval(id); return; }
      if (stack.classList.contains('open') || stack.matches(':hover')) return; // 보고 있는 동안은 멈춤
      let gone = false;
      for (const b of [...stack.querySelectorAll('.alm')]) {
        const left = (parseInt(b.dataset.left, 10) || 0) - 1;
        b.dataset.left = String(left);
        if (left <= 0) { b.remove(); gone = true; } // 우리 화면에서만 치움 (읽은 것으로 치지 않음)
      }
      if (gone) alarmLayout();
    }, 1000);
    return stack;
  }
  function showAlarm(text, href, li) {
    const stack = alarmStack(), list = stack.querySelector('.alist');
    const box = el('div', 'alm'), go = el('button', 'go', '보기'), x = el('button', 'x');
    go.type = x.type = 'button';
    x.title = '알림 닫기';
    x.append(svgEl('x'));
    const dismiss = () => { box.remove(); try { li.querySelector('.removeAlarm')?.click(); } catch (e) { /* 디시 쪽 줄이 이미 없어졌으면 넘어감 */ } alarmLayout(); }; // 디시 알림 목록에서도 지움
    box._dismiss = dismiss;
    box.dataset.left = String(ALARM_KEEP);
    go.addEventListener('click', () => { dismiss(); openAlarm(href); });
    x.addEventListener('click', dismiss);
    const col = el('div', 'acol');
    col.append(el('div', 'tx', text));
    box.append(el('i'), col);
    if (href) box.append(go);
    box.append(x);
    list.append(box);
    while (list.children.length > ALARM_MAX) list.firstElementChild.remove(); // 너무 많이 쌓이면 오래된 것부터 뺌
    alarmLayout();
    // 댓글 알림이면 그 댓글이 무슨 내용인지 미리 보여 줌 (알림 주소에 적힌 댓글 번호로 그 글의 댓글을 한 번 받아 옴 — 다른 댓글 받기와 같은 줄에 서서 차례로)
    const want = alarmTarget(href);
    if (want) new Promise((ok, fail) => { queue.push({ no: 'a' + want.no + '-' + want.fc, run: () => fetchAlarmComment(want), ok, fail }); pump(); }).then((t) => {
      if (!t || !box.isConnected) return;
      const v = el('div', 'acv', t.length > 160 ? t.slice(0, 160) + '…' : t);
      v.title = t.slice(0, 400);
      col.append(v);
    }, () => { /* 못 받아 오면 알림 글만 */ });
  }
  function scanAlarms() {
    if (!appEl || !S.alarm) return;
    for (const box of document.querySelectorAll('.alarm_layer, .alarmPopup')) {
      if (alarmBoxes.has(box) || !alarmObs) continue;
      alarmBoxes.add(box);
      alarmObs.observe(box, { childList: true, subtree: true });
    }
    for (const li of document.querySelectorAll('.alarm_layer .one_noticewrap, .alarmPopup .one_noticewrap')) {
      const a = li.querySelector('.one_notice_txt');
      if (!a) continue;
      const c = a.cloneNode(true);
      c.querySelectorAll('.new, .blind').forEach((n) => n.remove()); // 'NEW' 같은 숨은 글자
      const text = c.textContent.replace(/\s+/g, ' ').trim();
      const key = (a.getAttribute('data-no') || '') + '|' + (a.getAttribute('href') || '') + '|' + text.slice(0, 60);
      if (!text || alarmSeen.has(key)) continue;
      alarmSeen.add(key);
      showAlarm(text.slice(0, 200), a.getAttribute('href') || '', li);
    }
  }
  function watchAlarms() { // 새 화면이 켜져 있고 설정이 켜져 있는 동안만 디시 알림 칸을 지켜봄
    if (alarmObs) { alarmObs.disconnect(); alarmObs = null; }
    clearTimeout(alarmT);
    if (!appEl || !S.alarm) { if (appEl) appEl.querySelector('.alarms')?.remove(); return; }
    alarmObs = new MutationObserver(() => { clearTimeout(alarmT); alarmT = setTimeout(scanAlarms, 150); });
    alarmObs.observe(document.body, { childList: true }); // 알림 칸이 나중에 붙는 경우
    document.querySelectorAll('.alarm_layer, .alarmPopup').forEach((b) => alarmBoxes.delete(b));
    scanAlarms();
  }

  // ── 새 글 자동 열기: 새 글이 오면 읽기 창이 그 글로 넘어감. 여러 개면 올라온 순서대로 followSec 초씩.
  //    읽기 창에서 마우스를 움직이거나 굴리는 중 · 댓글이나 글을 쓰는 중에는 넘기지 않고 기다림.
  const FOLLOW_MAX = 12;          // 밀린 글은 이만큼만 기억 (더 밀리면 오래된 것부터 건너뜀)
  let followQ = [], followTimer = 0, followAt = 0, readTouch = 0, mediaWas = false;
  const followBusy = () => !!appEl && (!!appEl.querySelector('.dock.writing, .cfr, .compose, .cmdk, .umenu, .zoom, .vlyr.has, .mfr:not([hidden]), .mcfr:not([hidden])') || Date.now() - readTouch < 6000); // 댓글 · 답글 · 글을 쓰는 중이거나 방금 읽기 창에서 움직였으면
  const MEDIA_MAX = 15 * 60 * 1000; // 영상을 기다리는 가장 긴 시간
  function mediaBusy() { // 지금 읽는 글에서 저절로 도는 영상(움짤 · 디시 영상)이 아직 한 번 다 안 돌았는지
    if (!appEl || !S.followVid) return false;
    const body = appEl.querySelector('.read .main .body');
    const since = Date.now() - followAt;
    if (!body || since > MEDIA_MAX) return false;
    for (const v of body.querySelectorAll('video')) { // 움짤: 되풀이해서 도니까 한 바퀴(길이만큼)만 기다림
      if (!v.paused && isFinite(v.duration) && v.duration > 0 && since < v.duration * 1000) return true;
    }
    for (const f of body.querySelectorAll('iframe.dcp-vid')) { // 디시 영상: 재생 중이면 끝날 때까지 (같은 디시 주소일 때만 볼 수 있음)
      let v = null;
      try { v = f.contentDocument ? f.contentDocument.querySelector('video') : null; } catch (e) { v = null; }
      if (v && !v.paused && !v.ended) return true;
      const st = ytState.get(f);
      if ((st === 1 || st === 3) && !(f.dataset.auto === '1' && ytMuted.get(f) !== false)) return true; // 유튜브: 내가 튼 것만 (저절로 도는 것은 소리를 켰을 때만)
    }
    return false;
  }
  function drawFollow() {
    if (!appEl) return;
    const chip = appEl.querySelector('.rh .fw');
    if (chip) {
      chip.hidden = !S.follow; // 껐을 때는 글 목록 위 단추 하나로 충분 (같은 단추가 두 군데 보여 복잡했음) — 켰을 때는 '다음 글 몇 개' 진행을 알려 주는 자리라 보임
      chip.classList.toggle('off', !S.follow);
      chip.textContent = !S.follow ? '자동 열기 끔' : followQ.length ? (mediaBusy() ? `자동 열기 · 영상 끝나면 다음 글 ${followQ.length}개` : `자동 열기 · 다음 글 ${followQ.length}개`) : '자동 열기 켬';
      chip.title = S.follow ? '새 글이 오면 자동으로 여는 중 — 누르면 꺼요' : '누르면 새 글이 올 때 자동으로 열어요 (여러 개면 올라온 순서대로)';
    }
    const tg = appEl.querySelector('.fbar .fol2'); // 글 목록 위의 켜고 끄는 단추
    if (tg) { tg.classList.toggle('on', !!S.follow); tg.lastChild.textContent = S.follow ? '자동 열기 켬' : '자동 열기 끔'; tg.title = S.follow ? '새 글이 오면 자동으로 여는 중 — 누르면 꺼요' : '누르면 새 글이 올 때 자동으로 열어요'; }
    const b = appEl.querySelector('.sbar .fol');
    if (b) { b.classList.toggle('on', !!S.follow); b.title = S.follow ? '새 글 자동 열기 끄기' : '새 글이 오면 자동으로 열기'; }
  }
  function pushFollow(nos) {
    if (!appEl || !S.follow) return;
    const add = nos.map(String).filter((n) => n !== appSel && !followQ.includes(n) && readMap[n] == null).sort((a, b) => a - b); // 먼저 올라온 글부터 (이미 열어 본 글은 뺌)
    if (!add.length) return;
    followQ = [...followQ, ...add].slice(-FOLLOW_MAX);
    stepFollow();
  }
  function stepFollow() {
    clearTimeout(followTimer);
    followTimer = 0;
    if (!appEl || !S.follow) { followQ = []; drawFollow(); return; }
    while (followQ.length && (readMap[followQ[0]] != null || !rows().some((r) => r.dataset.no === followQ[0]))) followQ.shift(); // 그새 내가 열어 본 글 · 목록에서 빠진 글은 건너뜀
    if (!followQ.length) { drawFollow(); return; }
    const media = mediaBusy();
    if (media) mediaWas = true;
    else if (mediaWas) { mediaWas = false; followAt = Date.now(); } // 영상이 방금 끝났으면 그때부터 '보여 주는 시간'을 다시 셈
    const sec = Math.max(3, +S.followSec || 10);
    const wait = followAt + sec * 1000 - Date.now(); // 지금 보여 주는 글의 남은 시간
    const hold = followBusy() || media; // 읽는 중 · 쓰는 중이거나, 영상이 아직 도는 중
    if (wait > 0 || hold) { followTimer = setTimeout(stepFollow, Math.max(wait, hold ? 1500 : 0, 250)); drawFollow(); return; }
    const no = followQ.shift();
    openPost(no, true);
    followAt = Date.now();
    if (followQ.length) followTimer = setTimeout(stepFollow, sec * 1000);
    drawFollow();
  }

  // ── 중계 화면: 영상을 크게 틀어 두고, 옆 칸에서 새 글이 실시간으로 올라옴. 글을 누르면 영상과 글 칸 사이에 읽기 창이 열림.
  let liveNow = ''; // 지금 틀어 둔 주소
  function liveSrc(raw) { // 넣은 주소 → 틀 수 있는 주소. https 만 받고, 디시 주소는 받지 않음.
    let u;
    try { u = new URL(String(raw).trim()); } catch (e) { return null; }
    if (u.protocol !== 'https:' || u.origin === location.origin || /(^|\.)dcinside\.(com|co\.kr)$/i.test(u.hostname)) return null;
    const h = u.hostname.replace(/^(www|m)\./, '');
    let m;
    if (h === 'youtu.be' && (m = /^\/([\w-]{6,})/.exec(u.pathname))) return { kind: 'iframe', known: true, src: 'https://www.youtube.com/embed/' + m[1] + '?autoplay=1' };
    if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
      const v = u.searchParams.get('v') || '';
      const id = /^[\w-]{6,}$/.test(v) ? v : ((m = /^\/(?:live|shorts|embed)\/([\w-]{6,})/.exec(u.pathname)) ? m[1] : '');
      return id ? { kind: 'iframe', known: true, src: 'https://www.youtube.com/embed/' + id + '?autoplay=1' } : null; // 채널 주소(@이름/live)는 영상 번호를 알 수 없어서 못 틂
    }
    if (h === 'twitch.tv' && (m = /^\/(\w{2,})\/?$/.exec(u.pathname))) return { kind: 'iframe', known: true, src: 'https://player.twitch.tv/?channel=' + m[1] + '&parent=' + location.hostname };
    if (/\.(mp4|webm)$/i.test(u.pathname)) return { kind: 'video', src: u.href };
    return { kind: 'iframe', src: u.href }; // 그 밖의 주소는 그대로 끼워 넣어 봄 (끼워 넣기를 막아 둔 사이트는 빈 화면이 됨)
  }
  function liveHint(err) {
    const box = el('div', 'hint'), em = el('em', null, err || '');
    em.hidden = !err;
    box.append(el('b', null, '영상을 틀어 놓고 갤을 봐요'), el('p', null, '위 칸에 유튜브 영상이나 생방송 주소를 붙여 넣고 엔터를 누르세요. 낱말을 넣으면 유튜브 검색 결과가 새 탭으로 열려요. 옆 칸에는 새 글이 저절로 올라오고, 글을 누르면 영상 옆에 펼쳐져요.'), em);
    return box;
  }
  function playLive(raw) { // 주소 칸에서 [틀기]
    const v = String(raw || '').trim();
    if (v && liveSrc(v)) { change('liveUrl', v); return true; }
    if (v && !/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[\w-]+(\.[\w-]+)+([/?#]|$)/.test(v)) { // 주소가 아니라 낱말 → 유튜브 검색 결과를 새 탭으로 (볼 영상의 주소를 복사해 와서 붙여 넣으면 됨)
      window.open('https://www.youtube.com/results?search_query=' + encodeURIComponent(v), '_blank', 'noopener');
      const t = el('div', 'toast', '유튜브 검색 결과를 새 탭에 열었어요. 볼 영상의 주소를 복사해 와서 여기에 붙여 넣으세요.');
      wrap.append(t);
      setTimeout(() => t.remove(), 6000);
      return false;
    }
    const why = !v ? '영상 주소를 넣어 주세요.' : /youtube\.com\/(@|c\/|channel\/|user\/)/i.test(v) ? '채널 주소는 못 틀어요. 방송 화면(영상) 주소를 넣어 주세요.' : /dcinside\./i.test(v) ? '디시 주소는 틀 수 없어요. 영상 주소를 넣어 주세요.' : 'https:// 로 시작하는 영상 주소를 넣어 주세요.';
    const screen = appEl && appEl.querySelector('.screen');
    if (screen && !screen.querySelector('.vid')) screen.replaceChildren(liveHint(why));
    else { const t = el('div', 'toast', why); wrap.append(t); setTimeout(() => t.remove(), 4000); }
    return false;
  }
  function syncLive(focus) { // 설정(liveOn · liveSide · liveUrl)에 화면을 맞춤. 이미 틀어 둔 영상은 건드리지 않음(끊기지 않게).
    if (!appEl) return;
    const on = !!S.liveOn, stage = appEl.querySelector('.stage'), screen = stage.querySelector('.screen'), inp = stage.querySelector('.sbar input');
    appEl.classList.toggle('live', on);
    appEl.classList.toggle('lside', on && S.liveSide === 'left');
    stage.querySelector('.side span:last-child').textContent = S.liveSide === 'left' ? '글 칸 오른쪽으로' : '글 칸 왼쪽으로';
    drawFollow();
    if (!on) { screen.replaceChildren(); liveNow = ''; stage.classList.remove('play', 'edit'); return; } // 끄면 영상도 멈춤
    const it = S.liveUrl ? liveSrc(S.liveUrl) : null;
    if (!it) {
      liveNow = '';
      stage.classList.remove('play', 'edit');
      if (!screen.querySelector('.hint')) screen.replaceChildren(liveHint(''));
      if (focus) setTimeout(() => inp.focus(), 0);
      return;
    }
    stage.classList.add('play'); // 틀어 둔 영상이 있음 → 주소 칸은 접어 둠
    if (liveNow === S.liveUrl && screen.querySelector('.vid')) return;
    let media;
    if (it.kind === 'video') { media = el('video'); media.controls = true; media.autoplay = true; media.src = it.src; }
    else {
      media = el('iframe');
      media.title = '중계 영상';
      // 끼워 넣은 화면이 이 탭을 다른 곳으로 보내지 못하게 막아 둔 칸. 유튜브 · 트위치가 아닌 사이트는 새 창 띄우기 · 양식 보내기도 막고, 어디서 왔는지도 알려 주지 않음
      media.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation' + (it.known ? ' allow-popups allow-forms' : ''));
      media.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      media.allowFullscreen = true;
      media.referrerPolicy = it.known ? 'strict-origin-when-cross-origin' : 'no-referrer';
      media.src = it.src;
    }
    const vid = el('div', 'vid');
    vid.append(media);
    screen.replaceChildren(vid);
    stage.classList.remove('edit');
    liveNow = S.liveUrl;
    inp.value = S.liveUrl;
  }

  function openCmdk() {
    if (!appEl || appEl.querySelector('.cmdk')) return;
    const veil = el('div', 'cmdk'), box = el('div', 'box'), inp = el('input'), res = el('div', 'res');
    inp.type = 'text';
    inp.placeholder = '갤러리 이름 · 검색어 · 할 일';
    const galls = appEl._galls || [];
    const seenHref = new Set();
    const base = galls.filter((g) => !seenHref.has(g.href) && seenHref.add(g.href));
    const writeHref = appEl.querySelector('.lh h1 a')?.href;
    let items = [], at = 0;
    const close = () => veil.remove();
    const draw = () => {
      const q = inp.value.trim(), low = q.toLowerCase();
      items = [];
      if (q) items.push({ name: `'${q}' 이 갤러리에서 검색`, hint: '제목 + 내용', run: () => { location.href = postSearchUrl(q); } });
      if (q) items.push({ name: `'${q}' 갤러리 찾기`, hint: '디시 검색', run: () => { location.href = gallSearchUrl(q); } });
      const acts = [
        { name: '글쓰기', hint: '이 화면에서', run: () => { close(); if (writeHref) openCompose(writeHref); } },
        { name: '개념글 보기', hint: '탭', run: () => { location.href = listUrl('&exception_mode=recommend'); } },
        { name: '전체글 보기', hint: '탭', run: () => { location.href = listUrl(); } },
        { name: S.auto ? '자동 새로고침 끄기' : '자동 새로고침 켜기', hint: '설정', run: () => { close(); change('auto', !S.auto); } },
        { name: S.follow ? '새 글 자동 열기 끄기' : '새 글 자동 열기 켜기', hint: '설정', run: () => { close(); change('follow', !S.follow); } },
        { name: S.liveOn ? '영상중계 화면 닫기' : '영상중계 화면 (영상 틀어 놓고 갤 보기)', hint: '기능', run: () => { close(); change('liveOn', !S.liveOn); } },
        { name: '디시 원래 화면으로', hint: '설정', run: () => { close(); change('app', false); } },
      ];
      for (const g of base) if (!low || g.name.toLowerCase().includes(low)) items.push({ name: g.name, hint: '갤러리', run: () => { location.href = g.href; } });
      for (const a of acts) if (!low || a.name.includes(q)) items.push(a);
      at = Math.min(at, Math.max(0, items.length - 1));
      res.replaceChildren(...items.slice(0, 40).map((it, i) => {
        const row = el('div', 'it' + (i === at ? ' on' : ''));
        row.append(el('span', 'ell', it.name), el('small', null, it.hint));
        row.addEventListener('click', () => it.run());
        row.addEventListener('mousemove', () => { if (at !== i) { at = i; draw(); } });
        return row;
      }));
    };
    inp.addEventListener('input', () => { at = 0; draw(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); at = Math.min(items.length - 1, at + 1); draw(); res.querySelector('.it.on')?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, at - 1); draw(); res.querySelector('.it.on')?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter') { e.preventDefault(); if (items[at]) items[at].run(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    });
    veil.addEventListener('mousedown', (e) => { if (e.target === veil) close(); });
    box.append(inp, res);
    veil.append(box);
    appEl.append(veil);
    draw();
    inp.focus();
  }

  function moveSel(step) {
    if (!appEl) return;
    const list = [...appEl.querySelectorAll('.rows .r[data-no]')];
    if (!list.length) return;
    const i = list.findIndex((n) => n.dataset.no === appSel);
    const next = list[Math.max(0, Math.min(list.length - 1, i < 0 ? 0 : i + step))];
    if (!next || next.dataset.no === appSel) return;
    openPost(next.dataset.no);
    next.scrollIntoView({ block: 'nearest' });
  }

  function buildApp() {
    const st = document.createElement('style');
    st.textContent = APP_CSS;
    const root0 = el('div', 'app');
    const h2a = document.querySelector('.page_head h2 a');
    const gall = (h2a ? (h2a.childNodes[0]?.nodeValue || h2a.textContent) : document.title).replace(/\s+/g, ' ').trim();
    root0.dataset.gall = gall;

    // 왼쪽: 최근 방문 갤러리
    const rail = el('aside', 'rail'), brand = el('div', 'brand'), home = el('a'), fold = el('button', 'fold'), gs = el('div', 'gs');
    home.href = 'https://gall.dcinside.com/';
    home.title = '디시 갤러리 첫 화면';
    home.append(el('i', null, 'dc'), el('span', null, '디시'));
    fold.type = 'button';
    fold.title = '왼쪽 칸 접기 · 펴기';
    fold.append(svgEl('fold'));
    fold.addEventListener('click', () => { if (innerWidth < NARROW_W) { railNarrowOpen = !railNarrowOpen; applyLook(); } else change('rail', !S.rail); }); // 좁은 창에서는 이번만 펼치고 접음 (설정은 그대로)
    brand.append(home, fold);
    const gfind = el('label', 'gfind'), gq = el('input');
    let railQ = ''; // 갤러리 검색 칸에 적은 말
    gq.type = 'text';
    gq.placeholder = '갤러리 검색';
    gq.spellcheck = false;
    gq.autocomplete = 'off';
    gfind.title = '갤러리 검색';
    gfind.append(svgEl('search'), gq);
    gfind.addEventListener('click', (e) => { if (railSlim()) { e.preventDefault(); openCmdk(); } }); // 접어 둔 칸에서는 빠른 이동 창으로
    gq.addEventListener('input', () => { railQ = gq.value; fillRail(); });
    gq.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && gq.value) { e.stopPropagation(); gq.value = railQ = ''; fillRail(); return; }
      if (e.key !== 'Enter' || !gq.value.trim()) return;
      const first = gs.querySelector('.g:not(.gmore)'); // 내 목록에 있으면 그 갤러리로, 없으면 디시 갤러리 검색으로
      location.href = first ? first.href : gallSearchUrl(gq.value);
    });
    const fillRail = () => {
      // 디시 위쪽 줄에는 목록이 둘 있음: 즐겨찾기(bkmark_listbox) · 최근 방문(vst_listbox, 화면에 안 보이는 것까지 수십 개)
      const cur = new RegExp('[?&]id=' + GALL.replace(/[^\w-]/g, '') + '(&|$)');
      const pick = (q, max) => {
        const seen = new Set(), out = [];
        for (const li of document.querySelectorAll(q)) {
          const a = li.querySelector('a[href]');
          if (!a || !/^https?:\/\/([a-z0-9-]+\.)*dcinside\.com\//i.test(a.href) && !sameSite(a.href) || seen.has(a.href) || out.length >= max) continue;
          seen.add(a.href);
          out.push({ name: a.textContent.trim(), href: a.href, cur: !!GALL && cur.test(a.href), del: li.querySelector('button.btn_visit_del') }); // del = 디시가 그 줄에 붙여 둔 삭제 단추 (최근 방문에만 있음)
        }
        return out;
      };
      const favs = pick('.newvisit_list.bkmark_listbox li', 30);
      let visits = pick('.newvisit_list.vst_listbox li', 20);
      if (!visits.length && !favs.length) visits = pick('.newvisit_list li', 20);
      if (![...favs, ...visits].some((v) => v.cur)) visits.unshift({ name: gall, href: listUrl(), cur: true });
      root0._galls = [...favs, ...visits].map((v) => ({ name: v.name, href: v.href }));
      const ql = railQ.trim().toLowerCase();
      let marked = false, n = 0;
      const group = (title, list, canDel) => {
        if (ql) list = list.filter((v) => v.name.toLowerCase().includes(ql));
        if (!list.length) return [];
        const head = el('h6', null, title), out = [head];
        const dcAll = canDel && !ql && list.some((v) => v.del) ? document.querySelector('.visit_tablist .list_modi') : null; // 디시의 '최근 방문 전체 삭제' 단추
        if (dcAll) {
          const clr = el('button', null, '모두 지우기');
          clr.type = 'button';
          clr.title = '최근 방문 갤러리 목록을 모두 지우기 (디시가 한 번 더 물어봐요)';
          clr.addEventListener('click', () => { dcAll.click(); fillRail(); });
          head.append(clr);
        }
        for (const v of list) {
          const g = el('a', 'g' + (v.cur && !marked ? ' on' : ''));
          if (v.cur) marked = true;
          g.href = v.href;
          g.title = v.name;
          const ic = el('i', null, [...v.name][0] || '갤');
          ic.style.background = RAIL_COLORS[n % RAIL_COLORS.length];
          const tile = rgbOfHex(RAIL_COLORS[n++ % RAIL_COLORS.length]);
          ic.style.color = conOf(tile, [27, 29, 36]) >= conOf(tile, [255, 255, 255]) ? '#1b1d24' : '#fff'; // 바탕색에 더 잘 보이는 글자색 (노랑 · 초록 바탕에 흰 글자는 흐렸음)
          g.append(ic, el('span', 'ell', v.name));
          if (canDel && v.del) { // 최근 방문에서 지우기: 디시의 삭제 단추를 그대로 눌러 줌 (목록 · 저장해 둔 것은 디시가 고침)
            const x = el('button', 'gdel');
            x.type = 'button';
            x.title = '최근 방문에서 지우기';
            x.append(svgEl('x'));
            x.addEventListener('click', (e) => {
              e.preventDefault();
              e.stopPropagation();
              const li = v.del.closest('li');
              v.del.click();
              if (li && li.isConnected) say('디시 목록에서 지우지 못했어요');
              fillRail();
            });
            g.append(x);
          }
          out.push(g);
        }
        return out;
      };
      const kids = [...group('즐겨찾기', favs), ...group('최근 방문', visits, true)];
      if (ql) {
        if (!kids.length) kids.push(el('h6', null, '내 목록에는 없어요'));
        const more = el('a', 'g gmore'), ic = el('i');
        more.href = gallSearchUrl(railQ);
        more.title = '디시 갤러리 검색 결과로 가요';
        ic.append(svgEl('search'));
        more.append(ic, el('span', 'ell', `디시에서 '${railQ.trim()}' 찾기`));
        kids.push(more);
      }
      gs.replaceChildren(...kids);
    };
    fillRail();
    root0._fillRail = fillRail;
    const me = el('div', 'me');
    const auto = el('button', 'auto'); auto.title = '자동 새로고침 켜기 · 끄기'; auto.append(el('i'), el('span'));
    auto.addEventListener('click', () => change('auto', !S.auto));
    const gear = el('button'); gear.title = '설정'; gear.append(svgEl('gear'), el('span', null, '설정'));
    gear.addEventListener('click', () => panel.classList.toggle('show'));
    const back = el('button'); back.title = '디시 원래 화면으로'; back.append(svgEl('out'), el('span', null, '디시 원래 화면으로'));
    back.addEventListener('click', () => change('app', false));
    // 로그인 · 로그아웃: 디시 위쪽 줄의 그 링크(a.btn_top_loginout)와 같은 주소로 보냄 (디시 로그인 화면 주소만)
    const dcLog = document.querySelector('a.btn_top_loginout');
    const loggedIn = dcLog ? dcLog.textContent.trim() === '로그아웃' : !!myUid();
    let logHref = '';
    try { const u = new URL(dcLog ? dcLog.getAttribute('href') || '' : '', location.href); if (u.protocol === 'https:' && u.hostname === 'sign.dcinside.com') logHref = u.href; } catch (e) { logHref = ''; }
    if (!logHref) logHref = 'https://sign.dcinside.com/' + (loggedIn ? 'logout' : 'login') + '?s_url=' + encodeURIComponent(location.href);
    const log = el('a', 'login');
    log.href = logHref;
    log.title = loggedIn ? '디시 로그아웃' : '디시 로그인 화면으로';
    log.append(svgEl(loggedIn ? 'exit' : 'user'), el('span', null, loggedIn ? '로그아웃' : '로그인'));
    me.append(log, auto, gear, back);
    rail.append(brand, gfind, gs, me);

    // 가운데: 글 목록
    const list = el('section', 'list'), lh = el('div', 'lh'), h1 = el('h1'), write = el('a');
    const wm = (document.querySelector('.btn_write')?.getAttribute('onclick') || '').match(/goWrite\('([^']+)'\)/);
    write.href = wm && sameSite(wm[1]) && /^(https?:)?\//.test(wm[1]) ? wm[1] : location.origin + location.pathname.replace(/\/lists\/?$/, '/write/') + '?id=' + encodeURIComponent(GALL);
    write.append(svgEl('pen'), '글쓰기');
    write.addEventListener('click', (e) => { // 그냥 누르면 이 화면에서, Ctrl · 가운데 버튼으로 누르면 새 탭에서
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0 || !sameSite(write.href)) return;
      e.preventDefault();
      openCompose(write.href);
    });
    const liveBtn = el('button', 'livebtn');
    liveBtn.type = 'button';
    liveBtn.title = '영상중계 화면: 영상을 틀어 놓고 갤 보기';
    liveBtn.append(svgEl('tv'), '영상중계');
    liveBtn.addEventListener('click', () => change('liveOn', true));
    const say = (text) => { const t = el('div', 'toast', text); wrap.append(t); setTimeout(() => t.remove(), 3500); };
    const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
    // 즐겨찾기: 디시 갤러리 이름 옆의 별 단추(.favorite button)를 그대로 눌러 줌 — 추가 · 해제는 디시가 함
    const dcFav = () => document.querySelector('.page_head .favorite button');
    const favBtn = el('button', 'hbtn gfav'), infoBtn = el('button', 'hbtn ginf');
    favBtn.type = infoBtn.type = 'button';
    favBtn.append(svgEl('star'));
    infoBtn.append(svgEl('info'));
    infoBtn.title = '갤러리 정보';
    const favOn = () => { const b = dcFav(); return !!b && b.classList.contains('on'); };
    const syncFav = () => {
      favBtn.hidden = !dcFav();
      favBtn.classList.toggle('on', favOn());
      favBtn.title = favOn() ? '즐겨찾기에 있는 갤러리 — 누르면 빼요' : '즐겨찾기에 추가';
      const gf = lh.querySelector('.ginfo .gf');
      if (gf) { gf.classList.toggle('on', favOn()); gf.textContent = favOn() ? '즐겨찾기에서 빼기' : '즐겨찾기 추가'; }
    };
    const toggleFav = () => {
      const b = dcFav();
      if (!b) return;
      b.click();
      syncFav();
      say(favOn() ? '즐겨찾기에 추가했어요' : '즐겨찾기에서 뺐어요');
      for (const ms of [700, 2000, 4500]) setTimeout(() => { if (appEl === root0) { syncFav(); root0._fillRail(); } }, ms); // 디시가 즐겨찾기 목록을 다시 받아 오면 왼쪽 칸도 맞춤
    };
    favBtn.addEventListener('click', toggleFav);
    // 갤러리 정보: 디시가 목록 위에 적어 둔 소개 칸(.minor_intro_box — 마이너 · 미니 갤러리)을 읽어서 보여 줌
    const gallInfo = () => {
      const own = (n) => clean([...n.childNodes].map((k) => (k.nodeType === 3 ? k.nodeValue : k.nodeType === 1 && !k.classList.contains('mng_nick') ? k.textContent : '')).join('')); // 디시는 부매니저 이름표를 겹쳐 적어 둠 → 제 몫의 글자만
      const cv = document.querySelector('.minor_intro_box .mintro_imgbox .cover');
      const cm = cv ? /url\(\s*(['"]?)(.*?)\1\s*\)/.exec(cv.getAttribute('style') || '') : null;
      let cover = '';
      try { const u = cm && cm[2] ? new URL(cm[2], location.href).href : ''; if (u && DC_HOST.test(u)) cover = u; } catch (e) { cover = ''; }
      const rows = [];
      for (const c of document.querySelectorAll('.minor_intro_box .info_cont')) {
        const t = clean(c.querySelector('.tit')?.textContent), pp = c.querySelector('.cont');
        if (!t || !pp) continue;
        const names = [...pp.querySelectorAll('.mng_nick')].map(own).filter(Boolean);
        const vals = names.length ? names : [clean(pp.textContent)].filter(Boolean);
        if (vals.length) rows.push([t, vals]);
      }
      return { cover, desc: clean(document.querySelector('.minor_intro_box .mintro_txt')?.textContent), rows };
    };
    const gallAddr = 'https://gall.dcinside.com/' + (GTYPE === 'MI' ? 'mini/' : location.pathname.startsWith('/person') ? 'person/' : '') + GALL; // 디시 [갤주소 복사]와 같은 주소 (gallery_top.js copy_gall_url)
    const readRel = () => { // 디시의 연관 갤러리 창(#relation_popup)에 채워진 목록 (12개씩 쪽이 나뉘어 있어 다음 쪽 단추를 눌러 가며 모음)
      const out = [], seen = new Set();
      for (const key of ['mutual', 'following']) {
        const part = document.querySelector('#relation_popup .' + key);
        if (!part) continue;
        for (let i = 0; i < 20; i++) {
          for (const a of part.querySelectorAll('.list_box a[href]')) {
            let href = '';
            try { href = new URL(a.getAttribute('href') || '', location.href).href; } catch (e) { href = ''; }
            if (!href || !(sameSite(href) || DC_HOST.test(href)) || seen.has(href)) continue;
            seen.add(href);
            out.push({ name: clean(a.textContent), href });
          }
          const nx = part.querySelector('.btn_next.on');
          if (!nx) break;
          nx.click();
        }
      }
      return out;
    };
    const drawInfo = () => {
      const old = lh.querySelector('.ginfo');
      if (old) { old.remove(); return; }
      const gi = gallInfo(), box = el('div', 'ginfo'), top = el('div', 'gtop'), nm = el('div', 'gnm'), gx = el('button', 'gx');
      if (gi.cover) { const im = el('img'); im.alt = ''; im.src = gi.cover; top.append(im); }
      nm.append(el('b', null, gall), el('small', null, GTYPE === 'M' ? '마이너 갤러리' : GTYPE === 'MI' ? '미니 갤러리' : location.pathname.startsWith('/person') ? '인물 갤러리' : '갤러리'));
      gx.type = 'button';
      gx.title = '닫기';
      gx.append(svgEl('x'));
      gx.addEventListener('click', () => box.remove());
      top.append(nm, gx);
      box.append(top);
      if (gi.desc) box.append(el('p', 'gdesc', gi.desc));
      if (gi.rows.length) {
        const dl = el('dl');
        for (const [t, vals] of gi.rows) { const dd = el('dd'); for (const v of vals) dd.append(el('span', null, v)); dl.append(el('dt', null, t), dd); }
        box.append(dl);
      } else if (!gi.desc) box.append(el('p', 'gdesc dim', '이 갤러리에는 디시가 보여 주는 소개 칸이 없어요.'));
      const adr = el('div', 'gadr'), cp = el('button', null, '주소 복사');
      cp.type = 'button';
      cp.addEventListener('click', () => {
        const no = () => say('복사하지 못했어요. 주소를 끌어서 직접 복사해 주세요');
        try { navigator.clipboard.writeText(gallAddr).then(() => say('갤러리 주소를 복사했어요'), no); } catch (e) { no(); }
      });
      adr.append(el('code', null, gallAddr), cp);
      if (dcFav()) { const gf = el('button', 'gf'); gf.type = 'button'; gf.addEventListener('click', toggleFav); adr.append(gf); }
      box.append(adr);
      const relBtn = document.querySelector('.gall_issuebox button.relate'), pop = document.getElementById('relation_popup');
      if (relBtn && pop) { // 연관 갤러리: 누르면 디시의 [연관 갤러리] 단추를 한 번 눌러 목록을 받아 오게 하고, 그 목록을 여기에 옮김
        const rel = el('div', 'grel'), cnt = (/\((\d+)\)/.exec(relBtn.textContent) || [])[1];
        const fill = () => {
          const list = readRel();
          rel.replaceChildren(el('h6', null, '연관 갤러리'));
          if (!list.length) rel.append(el('em', null, '없어요'));
          for (const g of list) { const a = el('a', null, g.name); a.href = g.href; rel.append(a); }
        };
        if (pop.getAttribute('loaded')) fill();
        else {
          const show = el('button', null, '연관 갤러리' + (cnt ? ' ' + cnt + '개' : '') + ' 보기');
          show.type = 'button';
          show.addEventListener('click', () => {
            relBtn.click();
            if (pop.style.display !== 'none') relBtn.click(); // 디시 창은 다시 접어 둠
            if (pop.getAttribute('loaded')) fill(); else say('연관 갤러리를 불러오지 못했어요');
          });
          rel.append(show);
        }
        box.append(rel);
      }
      lh.append(box);
      syncFav();
    };
    infoBtn.addEventListener('click', drawInfo);
    h1.append(el('span', 'ell', gall), favBtn, infoBtn, liveBtn, write);
    syncFav();
    const q = new URL(location.href).searchParams, mode = q.get('exception_mode') || '', head = q.get('search_head');
    const srch = el('label', 'srch'), inp = el('input');
    inp.type = 'search';
    inp.placeholder = '이 갤러리에서 검색';
    const stype = el('select', 'st');
    stype.title = '검색 종류';
    for (const [v, name] of SEARCH_TYPES) { const o = el('option', null, name); o.value = v; stype.append(o); }
    stype.value = SEARCH_TYPES.some((x) => x[0] === q.get('s_type')) ? q.get('s_type') : 'search_subject_memo';
    const kw = q.get('s_keyword') || '';
    const dotForm = q.get('s_type') === 'search_name' || /^(\.[0-9A-Fa-f]{2})+$/.test(kw); // 글쓴이 검색은 디시가 검색어를 점(.) 꼴로 적음
    try { inp.value = dotForm ? decodeURIComponent(kw.replace(/\.([0-9A-Fa-f]{2})/g, '%$1')) : kw; } catch (e) { inp.value = kw; }
    inp.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !inp.value.trim()) return;
      location.href = postSearchUrl(inp.value, stype.value);
    });
    srch.append(svgEl('search'), inp, stype);
    const tabs = el('div', 'tabs');
    for (const [name, m] of [['전체글', ''], ['개념글', 'recommend'], ['공지', 'notice']]) {
      const a = el('a', mode === m ? 'on' : '', name);
      a.href = listUrl(m ? '&exception_mode=' + m : '');
      tabs.append(a);
    }
    lh.append(h1, srch, tabs);
    const chips = el('div', 'chips'), tabList = [];
    root0._heads = tabList; // 이 갤러리의 탭(말머리) 전부 — 탭 필터가 씀
    for (const a0 of document.querySelectorAll('.list_array_option .center_box a[onclick*="listSearchHead"]')) {
      const m = /listSearchHead\('?(\w+)'?\)/.exec(a0.getAttribute('onclick') || '');
      if (!m) continue;
      if (m[1] !== 'all') tabList.push({ id: m[1], name: a0.textContent.trim() });
      const a = el('a', (m[1] === 'all' ? head == null : head === m[1]) ? 'on' : '', a0.textContent.trim());
      a.href = listUrl(m[1] === 'all' ? '' : '&search_head=' + m[1]);
      chips.append(a);
    }
    const rowsBox = el('div', 'rows');
    rowsBox.addEventListener('scroll', () => { // 영상중계 화면에서 거의 끝까지 내리면 다음 쪽을 이어 불러옴
      if (appEl && appEl.classList.contains('live') && rowsBox.scrollTop + rowsBox.clientHeight >= rowsBox.scrollHeight - 500) loadMore();
    }, { passive: true });
    rowsBox.addEventListener('click', (e) => {
      const r = e.target instanceof Element ? e.target.closest('.r') : null;
      if (!r) return;
      if (r.dataset.act === 'notice') { appNoticeOpen = !appNoticeOpen; renderList(); }
      else if (r.dataset.no) openPost(r.dataset.no);
    });
    const chipwrap = el('div', 'chipwrap'), pl = el('button', 'pl'), pr = el('button', 'pr');
    pl.type = pr.type = 'button';
    pl.title = '앞쪽 말머리'; pr.title = '뒤쪽 말머리';
    pl.append(svgEl('fold')); pr.append(svgEl('fold'));
    const edge = () => { chipwrap.classList.toggle('l', chips.scrollLeft > 4); chipwrap.classList.toggle('r', chips.scrollLeft + chips.clientWidth < chips.scrollWidth - 4); };
    pl.addEventListener('click', () => chips.scrollBy({ left: -220, behavior: 'smooth' }));
    pr.addEventListener('click', () => chips.scrollBy({ left: 220, behavior: 'smooth' }));
    chips.addEventListener('scroll', edge, { passive: true });
    chips.addEventListener('wheel', (e) => { // 마우스 휠을 굴리면 옆으로 넘어감
      if (chips.scrollWidth <= chips.clientWidth) return;
      e.preventDefault();
      chips.scrollLeft += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY);
    }, { passive: false });
    let drag = null; // 잡고 끌어도 넘어감 (끈 뒤에는 그 말머리가 눌리지 않게)
    chips.addEventListener('mousedown', (e) => { drag = { x: e.clientX, left: chips.scrollLeft, moved: false }; });
    root0.addEventListener('mousemove', (e) => { if (!drag) return; const dx = e.clientX - drag.x; if (Math.abs(dx) > 4) drag.moved = true; if (drag.moved) chips.scrollLeft = drag.left - dx; });
    root0.addEventListener('mouseup', () => { if (drag) setTimeout(() => { drag = null; }, 0); });
    chips.addEventListener('click', (e) => { if (drag && drag.moved) e.preventDefault(); }, true);
    chips.addEventListener('dragstart', (e) => e.preventDefault());
    chipwrap.append(pl, chips, pr);
    const pulse = el('div', 'pulse');
    pulse.hidden = true;
    const fbar = el('div', 'fbar');
    list.append(lh, ...(chips.childNodes.length ? [chipwrap] : []), fbar, rowsBox); // 실시간 줄(pulse)은 탭 필터 줄(fbar) 안에 넣어 한 줄로 (drawFlt)
    root0._pulse = pulse;
    root0._edge = edge;

    const read = el('section', 'read'), peek = el('div', 'peek');
    peek.hidden = true;
    for (const ev of ['mousemove', 'wheel', 'mousedown']) peek.addEventListener(ev, () => { peekTouch = Date.now(); }, { passive: true });
    read.append(peek, el('div', 'main'));
    for (const ev of ['mousemove', 'wheel', 'mousedown', 'keydown']) read.addEventListener(ev, () => { readTouch = Date.now(); }, { passive: true });
    // 중계 화면의 영상 칸 (설정 liveOn 이 켜졌을 때만 보임)
    const stage = el('section', 'stage'), sbar = el('div', 'sbar'), tag = el('div', 'tag'), form = el('form'), url = el('input'), go = el('button', 'go', '틀기'), screen = el('div', 'screen');
    tag.append(el('i'), '영상중계');
    url.type = 'text';
    url.placeholder = '유튜브 주소 붙여 넣기 · 낱말을 넣으면 유튜브 검색';
    url.spellcheck = false;
    url.autocomplete = 'off';
    go.type = 'submit';
    form.append(url, go);
    form.addEventListener('submit', (e) => { e.preventDefault(); if (playLive(url.value)) stage.classList.remove('edit'); });
    url.addEventListener('keydown', (e) => { // 주소를 바꾸려다 그만둘 때: Esc 로 다시 접음 (틀어 둔 영상이 있을 때)
      if (e.key !== 'Escape' || !stage.classList.contains('play')) return;
      e.preventDefault();
      e.stopPropagation();
      url.value = S.liveUrl || '';
      stage.classList.remove('edit');
    });
    form.addEventListener('focusout', (e) => { // 주소를 안 고치고 딴 데를 누르면 저절로 접힘 (고치던 글자가 있으면 그대로 둠)
      if (form.contains(e.relatedTarget) || !stage.classList.contains('play')) return;
      if (url.value.trim() === (S.liveUrl || '')) stage.classList.remove('edit');
    });
    const sb = (cls, icon, text, tip, fn) => { const b = el('button', cls); b.type = 'button'; b.title = tip; b.append(svgEl(icon), el('span', null, text)); b.addEventListener('click', fn); return b; };
    sbar.append(tag, form, sb('chg', 'pen', '주소 바꾸기', '다른 영상 주소 넣기', () => { stage.classList.add('edit'); url.focus(); url.select(); }), el('span', 'sp'),
      sb('fol', 'next', '자동 열기', '새 글이 오면 자동으로 열기', () => change('follow', !S.follow)),
      sb('side', 'swap', '', '글 칸을 반대쪽으로 옮기기', () => change('liveSide', S.liveSide === 'left' ? 'right' : 'left')),
      sb('', 'gear', '설정', '설정', () => panel.classList.toggle('show')),
      sb('end', 'x', '중계 끝내기', '영상중계 화면을 닫고 원래 3단 화면으로', () => change('liveOn', false)));
    stage.append(sbar, screen);
    root0.append(rail, list, read, stage);
    const mkGrip = (cls, pane, keyOf, tip) => { // 칸 사이 손잡이: 끌면 그 칸의 폭이 바뀜 (손잡이가 칸의 왼쪽에 있으면 왼쪽으로 끌 때 넓어짐)
      const g = el('div', 'grip ' + cls);
      g.title = tip;
      g.tabIndex = 0;
      g.setAttribute('role', 'separator');
      g.setAttribute('aria-orientation', 'vertical');
      g.setAttribute('aria-label', tip);
      const onLeft = () => { const p = pane.getBoundingClientRect(); return g.getBoundingClientRect().left < p.left + p.width / 2; };
      const settle = (key) => { S[key] = Math.round(pane.getBoundingClientRect().width); save(); }; // 한도에 걸려 실제로 적용된 폭을 기억
      g.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const key = keyOf(), w0 = pane.getBoundingClientRect().width, x0 = e.clientX, flip = onLeft();
        g.classList.add('on');
        root0.classList.add('gripping');
        try { g.setPointerCapture(e.pointerId); } catch (err) { /* 잡지 못해도 끄는 동안은 틀이 마우스를 안 가져가게 해 둠 */ }
        const move = (ev) => { S[key] = Math.max(1, Math.round(w0 + (flip ? x0 - ev.clientX : ev.clientX - x0))); applyWidths(); };
        const up = () => { g.removeEventListener('pointermove', move); g.classList.remove('on'); root0.classList.remove('gripping'); settle(key); };
        g.addEventListener('pointermove', move);
        g.addEventListener('pointerup', up, { once: true });
        g.addEventListener('pointercancel', up, { once: true });
      });
      g.addEventListener('dblclick', () => { S[keyOf()] = 0; applyWidths(); save(); });
      g.addEventListener('keydown', (e) => { // 키보드: 좌우 화살표로 16px 씩
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const key = keyOf(), d = (e.key === 'ArrowRight' ? 16 : -16) * (onLeft() ? -1 : 1);
        S[key] = Math.max(1, Math.round(pane.getBoundingClientRect().width + d));
        applyWidths();
        settle(key);
      });
      return g;
    };
    root0.append(mkGrip('gl', list, () => (root0.classList.contains('live') ? 'liveListW' : 'listW'), '끌어서 글 목록 폭 조절 (두 번 누르면 처음 폭)'),
      mkGrip('gr', read, () => 'liveReadW', '끌어서 읽는 칸 폭 조절 (두 번 누르면 처음 폭)'));
    root0.addEventListener('mousedown', (e) => {
      if (!(e.target instanceof Element && e.target.closest('.me, .sbar'))) panel.classList.remove('show');
      if (fltOpen && !(e.target instanceof Element && e.target.closest('.fbar'))) { fltOpen = false; renderList(); } // 바깥을 누르면 고르는 창을 닫음
      if (!(e.target instanceof Element && e.target.closest('.umenu, .who'))) root0.querySelectorAll('.umenu').forEach((n) => n.remove());
      if (!(e.target instanceof Element && e.target.closest('.ginfo, .ginf'))) root0.querySelectorAll('.ginfo').forEach((n) => n.remove());
    });
    root0._style = st;
    wrap.prepend(st, root0);
    appEl = root0;
    applyWidths();
    closePost();
    renderList();
    syncLive();
    for (const h of flt.heads) loadHead(h); // 지난번에 골라 둔 탭의 글을 채움
    watchAlarms();
    // 짤 크게 보기: 글 속 그림을 누르면 화면 가득 보여 주고, 다시 누르거나 Esc 로 닫음 (이미 불러온 그 그림 주소 그대로)
    root0.addEventListener('click', (e) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      const z = t.closest('.zoom');
      if (z) { z.remove(); return; }
      const im = t.closest('.read .body img.dcp-pic:not(.dcp-ogpic), .peek .pb img.dcp-pic:not(.dcp-ogpic)');
      if (!im || !DC_HOST.test(im.currentSrc || im.src || '') || t.closest('a')) return;
      const box = el('div', 'zoom'), big = el('img');
      box.title = '누르면 닫혀요 (Esc)';
      big.alt = '크게 본 짤';
      big.referrerPolicy = 'no-referrer-when-downgrade';
      big.src = im.currentSrc || im.src;
      box.append(big);
      root0.append(box);
    });
    // 아이콘만 있는 단추에 이름을 붙임 (화면 읽어 주는 프로그램용 · 마우스를 올리면 뜨는 설명과 같은 말)
    const nameIcons = () => { for (const b of root0.querySelectorAll('button[title]:not([aria-label]), a[title]:not([aria-label])')) if (!b.textContent.trim()) b.setAttribute('aria-label', b.title); };
    let nameT = 0;
    new MutationObserver(() => { clearTimeout(nameT); nameT = setTimeout(nameIcons, 300); }).observe(root0, { childList: true, subtree: true });
    nameIcons();
    root0._edge();
    addEventListener('resize', root0._edge);
    if (!railWatch) { // 창 폭이 기준을 넘나들 때 왼쪽 칸을 접거나 폄
      railWatch = true;
      let wasNarrow = innerWidth < NARROW_W;
      addEventListener('resize', applyWidths); // 창이 좁아지면 끌어 둔 폭도 한도 안으로
      addEventListener('resize', () => { const now = innerWidth < NARROW_W; if (now !== wasNarrow) { wasNarrow = now; railNarrowOpen = false; if (appEl) applyLook(); } });
    }
    const again = () => { if (appEl === root0) root0._fillRail(); };
    if (document.readyState !== 'complete') addEventListener('load', () => { again(); setTimeout(again, 1500); }, { once: true });
    else setTimeout(again, 1500);
  }

  function dropApp() {
    peekList = [];
    if (appEl) { removeEventListener('resize', appEl._edge); if (appEl._style) appEl._style.remove(); appEl.remove(); }
    rowKeep.clear();
    appEl = null;
    appSel = null;
    if (alarmObs) { alarmObs.disconnect(); alarmObs = null; }
    headLoaded.clear();
    clearTimeout(followTimer);
    followQ = [];
    liveNow = '';
    knownNos.clear();
  }

  function syncApp() { // 설정에 맞춰 새 화면을 올리거나 내림. 올리다 오류가 나면 원래 화면으로 되돌림(빈 화면 방지).
    const want = !!(S.app && IS_LIST);
    if (want && !appEl) {
      try { buildApp(); } catch (e) {
        dropApp();
        S.app = false;
        save();
        const t = el('div', 'toast', '새 화면을 띄우다 오류가 나서 디시 원래 화면으로 돌아왔어요');
        wrap.append(t);
        setTimeout(() => t.remove(), 6000);
      }
      if (appEl) openFromHash();
    } else if (!want && appEl) dropApp();
    else if (appEl) renderList();
    document.documentElement.classList.toggle('dcp-app', !!appEl); // 이 표시가 붙어야 디시 화면이 가려짐
    document.documentElement.classList.remove('dcp-app-early');    // 처음부터 가려 두던 것은 여기서 품
    try { if (IS_LIST) { localStorage.setItem('dcp-app', appEl ? '1' : '0'); localStorage.setItem('dcp-app-light', S.appLight ? '1' : '0'); } } catch (e) { /* 다음에 열 때 미리 가릴지 · 무슨 색으로 가릴지 적어 둠 */ }
  }

  document.addEventListener('keydown', (e) => { // 새 화면: Ctrl+K 빠른 이동, J · K 또는 위아래 화살표로 글 넘기기, Esc 로 읽기 창 닫기
    if (appEl && (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); openCmdk(); return; }
    if (!appEl || e.ctrlKey || e.metaKey || e.altKey) return;
    const path = e.composedPath ? e.composedPath() : [];
    if (path.some((n) => n instanceof Element && /^(INPUT|TEXTAREA|SELECT|IFRAME)$/.test(n.tagName))) return;
    if (S.keys && (e.key === 'j' || e.key === 'J' || e.key === 'ArrowDown')) { e.preventDefault(); moveSel(1); }
    else if (S.keys && (e.key === 'k' || e.key === 'K' || e.key === 'ArrowUp')) { e.preventDefault(); moveSel(-1); }
    else if (e.key === 'Escape' && !panel.classList.contains('show') && !appEl.querySelector('.cmdk')) closePost();
  });

  // ---------------------------------------------------------------- 설정 창
  const COLORS = ['#5b6cff', '#3b4890', '#8a5cf6', '#ef5da8', '#12a594', '#f08c2e'];
  const ON = [[true, '켬'], [false, '끔']];
  const APP_KEYS = new Set(['app', 'appLight', 'auto', 'sec', 'peek', 'peekSec', 'liveCmt', 'seen', 'pulse', 'freshMark', 'gifPlay', 'vidAuto', 'keys', 'liveOn', 'liveSide', 'dockFlow', 'follow', 'followSec', 'alarm', 'followVid', 'wrAuto']); // 새 화면에서 쓰이는 설정
  const FORM = [
    ['#', '화면 방식'],
    ['글 목록 화면', 'app', [[true, '새 화면 (3단)'], [false, '디시 화면']], () => IS_LIST],
    ['새 화면 바탕', 'appLight', [[false, '어둡게'], [true, '밝게']], () => IS_LIST && S.app],
    ['#', '댓글 · 글 미리보기'],
    ['보는 방식', 'preview', [['off', '끔'], ['hover', '창으로'], ['click', '눌러 펼침'], ['inline', '다 펼침']]],
    ['글 내용 · 짤도 보이기', 'body', ON, () => S.preview === 'hover' || S.preview === 'click'],
    ['펼쳐 둘 댓글 수', 'lines', [[2, '2개'], [3, '3개'], [5, '5개']], () => S.preview === 'inline'],
    ['댓글 쓰기 버튼', 'write', ON, () => S.preview === 'click' || S.preview === 'inline'],
    ['댓글 수에 색 입히기', 'cmtColor', ON],
    ['#', '자동 새로고침'],
    ['자동 새로고침', 'auto', ON, () => IS_LIST],
    ['새로고침 간격', 'sec', [[10, '10초'], [20, '20초'], [30, '30초'], [60, '1분']], () => IS_LIST && S.auto],
    ['새 글이 없을 때', 'sync', [[false, '화면 그대로'], [true, '댓글 수 · 조회수 갱신']], () => IS_LIST && S.auto],
    ['새 글 표시 (NEW 딱지 · 색 바탕)', 'newMark', ON, () => IS_LIST && S.auto],
    ['#', '새 화면 기능'],
    ['새 글이 오면 위쪽에 내용 띄우기 (화면 분할)', 'peek', ON, () => IS_LIST && S.app && !S.follow],
    ['새 글 칸이 저절로 닫히는 시간', 'peekSec', [[10, '10초'], [20, '20초'], [30, '30초'], [0, '안 닫힘']], () => IS_LIST && S.app && S.peek && !S.follow],
    ['댓글 입력칸 자리', 'dockFlow', [[true, '댓글 바로 아래'], [false, '창 맨 아래 고정']], () => IS_LIST && S.app],
    ['댓글 입력칸 바로 띄우기', 'wrAuto', [[true, '글을 열면 바로'], [false, '누르면 불러옴']], () => IS_LIST && S.app],
    ['새 글이 오면 자동으로 열기 (여러 개면 올라온 순서대로)', 'follow', ON, () => IS_LIST && S.app],
    ['자동으로 연 글을 보여 주는 시간', 'followSec', [[5, '5초'], [10, '10초'], [20, '20초'], [30, '30초']], () => IS_LIST && S.app && S.follow],
    ['움짤 · 디시 영상은 끝까지 본 뒤 넘기기', 'followVid', ON, () => IS_LIST && S.app && S.follow],
    ['디시 알림을 새 화면에 띄우기 (내 글에 댓글 등)', 'alarm', ON, () => IS_LIST && S.app],
    ['읽고 있는 글의 댓글도 같이 새로고침', 'liveCmt', ON, () => IS_LIST && S.app],
    ['읽은 글 흐리게 · 늘어난 댓글 +n 표시', 'seen', ON, () => IS_LIST && S.app],
    ['새 글 표시 (흰 막대 · 굵은 글씨)', 'freshMark', ON, () => IS_LIST && S.app],
    ['목록 위 실시간 줄 (최근 몇 분 동안 글 몇 개)', 'pulse', ON, () => IS_LIST && S.app],
    ['움짤 저절로 재생', 'gifPlay', ON, () => IS_LIST && S.app],
    ['영상 바로 보이기 (유튜브 · 디시 영상)', 'vidAuto', ON, () => IS_LIST && S.app],
    ['키보드로 글 넘기기 (J · K · 화살표)', 'keys', ON, () => IS_LIST && S.app],
    ['#', '영상중계'],
    ['영상중계 화면 (영상 + 실시간 글)', 'liveOn', ON, () => IS_LIST && S.app],
    ['글 칸 위치', 'liveSide', [['left', '왼쪽'], ['right', '오른쪽']], () => IS_LIST && S.app && S.liveOn],
    ['#', '디시 화면 꾸미기'],
    ['화면 꾸미기', 'page', ON],
    ['목록 넓게 (오른쪽 칸 접기)', 'wide', ON, () => S.page],
    ['댓글 많은 글을 색으로 표시', 'heat', ON, () => S.page],
    ['갤러리 소개 칸', 'intro', [[true, '보이기'], [false, '숨기기']], () => S.page],
    ['#', '창 · 버튼 모양'],
    ['모양', 'skin', [['soft', '둥근 카드'], ['dc', '디시 그대로'], ['talk', '말풍선'], ['win', '옛날 창']]],
    ['바탕', 'dark', [[false, '밝게'], [true, '어둡게']]],
    ['글자 크기', 'size', [['s', '작게'], ['m', '보통'], ['l', '크게']]],
  ];

  function change(key, val) {
    S[key] = val;
    if (key === 'skin') S.accent = SKIN_AC[val] || S.accent;
    save();
    applyAll(key);
  }

  function applyAll(key) {
    applyLook();
    if (!key || key === 'preview' || key === 'lines' || key === 'body' || key === 'write') applyPreviewMode();
    if (!key || key === 'app' || key === 'appLight') { syncApp(); applyLook(); }
    if (key === 'appLight' && appEl) for (const b of appEl.querySelectorAll('.read .body, .peek .pb')) paintPost(b, S.appLight ? 'light' : 'dark'); // 보고 있는 글의 색도 새 바탕에 맞춤
    if (key === 'liveOn' || key === 'liveSide' || key === 'liveUrl') syncLive(key === 'liveOn');
    if (key === 'peek' && !S.peek) { peekList = []; showPeek(); }
    if (key === 'peekSec') armPeek();
    if (key === 'alarm') watchAlarms();
    if (key === 'follow' || key === 'followSec') { if (key === 'follow' && S.follow) { peekList = []; showPeek(); } stepFollow(); }
    if (!key || key === 'auto' || key === 'sec') { backoff = 0; schedule(); }
    drawPanel();
  }

  function drawPanel() {
    const kids = [el('h3', null, '갤 미리보기 설정')];
    for (const [title, key, opts, when] of FORM) {
      const inApp = S.app && IS_LIST;
      if (title === '#') { if (inApp ? (key === '화면 방식' || key === '자동 새로고침' || key === '새 화면 기능' || key === '영상중계') : (key !== '새 화면 기능' && key !== '영상중계')) kids.push(el('h5', null, key)); continue; }
      if (when && !when()) continue;
      if (inApp && !APP_KEYS.has(key)) continue;
      kids.push(el('h4', null, title));
      const seg = el('div', 'seg');
      for (const [val, name] of opts) {
        const b = el('button', S[key] === val ? 'on' : '', name);
        b.addEventListener('click', () => change(key, val));
        seg.append(b);
      }
      kids.push(seg);
    }
    if (S.app && IS_LIST) { panel.replaceChildren(...kids, el('p', 'note', '새 화면에서는 글을 누르면 오른쪽에 글과 댓글이 펼쳐져요. J · K 나 위아래 화살표로 글을 넘길 수 있어요.')); return; }
    kids.push(el('h4', null, '색'));
    const sw = el('div', 'sw');
    for (const c of COLORS) {
      const b = el('button', S.accent.toLowerCase() === c ? 'on' : '');
      b.style.setProperty('--c', c);
      b.title = c;
      b.addEventListener('click', () => change('accent', c));
      sw.append(b);
    }
    const lb = el('label');
    lb.title = '다른 색 고르기';
    const inp = el('input');
    inp.type = 'color';
    inp.value = S.accent;
    inp.addEventListener('input', () => { S.accent = inp.value; applyLook(); });
    inp.addEventListener('change', () => change('accent', inp.value));
    lb.append(inp);
    sw.append(lb);
    kids.push(sw);
    const NOTE = { hover: '제목에 마우스를 올리면 창이 떠요. 글 내용까지 보면 그 글을 한 번 연 것으로 쳐서 조회수가 올라가요.', click: '댓글 수 [n] 을 누르면 그 글 아래로 댓글이 전부 펼쳐져요. 다시 누르면 접혀요.', inline: '화면에 보이는 글마다 댓글을 미리 깔아 둬요. 디시에 부담이 덜 가게 1초에 두 글씩만 받아요.' }[S.preview];
    if (NOTE) kids.push(el('p', 'note', NOTE));
    panel.replaceChildren(...kids);
  }

  $('.gear').addEventListener('click', () => panel.classList.toggle('show'));
  $('.tog').addEventListener('click', () => { if (IS_LIST) change('auto', !S.auto); else panel.classList.toggle('show'); });
  document.addEventListener('mousedown', (e) => { if (e.target !== host) panel.classList.remove('show'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { panel.classList.remove('show'); closeCard(); } });

  // ---------------------------------------------------------------- 옛 탭 돌보기
  // 확장이 새 판으로 바뀌는 순간, 이미 열려 있던 탭에서는 이 코드(옛 판)만 남고 모양 규칙(content.css)이 빠져서 화면이 깨져 보임.
  // 2초마다 확인해서 그렇게 됐으면 화면을 새로 고침. 댓글 · 글을 쓰는 중이면 지우지 않고 알림만 띄움.
  if (typeof chrome !== 'undefined' && chrome.runtime) {
    const iv = setInterval(() => {
      let alive = true;
      try { alive = !!chrome.runtime.id; } catch (e) { alive = false; }
      if (alive) return;
      clearInterval(iv);
      const typing = !!root.querySelector('.dock.writing iframe, .cfr iframe, .compose iframe') || !!document.querySelector('.dcp-wr-frame');
      if (!typing) { location.reload(); return; }
      const t = el('div', 'toast', '갤 미리보기가 새 판으로 바뀌었어요. 쓰던 글을 마친 뒤 F5 를 눌러 주세요.');
      wrap.append(t);
    }, 2000);
  }

  // ---------------------------------------------------------------- 시작
  const start = () => { markRows(); applyAll(); countNew(); };
  host.dataset.v = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest) ? chrome.runtime.getManifest().version : '';
  if (store) {
    store.get('dcpUpdatedNote', (got) => { // 방금 새 판으로 바뀌었으면 잠깐 알려 줌
      const n = got && got.dcpUpdatedNote;
      if (!n || Date.now() - n.at > 30000) return;
      store.remove('dcpUpdatedNote');
      const t = el('div', 'toast', `갤 미리보기 ${n.to} 판으로 바뀌었어요`);
      wrap.append(t);
      setTimeout(() => t.remove(), 4500);
    });
    store.get(['dcp', 'dcpRead'], (got) => {
      Object.assign(S, (got && got.dcp) || {});
      readMap = ((got && got.dcpRead) || {})[GALL] || {};
      start();
    });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local' || !ch.dcp || !ch.dcp.newValue) return;
      const nv = ch.dcp.newValue;
      if (Object.keys(DEF).every((k) => nv[k] === S[k])) return; // 내가 방금 바꾼 것
      Object.assign(S, nv);
      applyAll();
    });
  } else start();
})();
