/* 갤 미리보기 — 화면이 그려지기 전에 먼저 도는 부분
   새 화면(3단)을 쓰는 중이면 디시 원래 화면이 잠깐 비치지 않게 처음부터 가려 둔다.
   '쓰는 중인지'는 지난번에 적어 둔 표시(이 사이트의 localStorage 'dcp-app')로 안다 — 확장 저장소는 바로 읽을 수 없어서.
   본 프로그램이 4초 안에 새 화면을 못 띄우면 가림을 스스로 푼다(빈 화면 방지). */
try {
  if (/\/board\/lists/.test(location.pathname) && localStorage.getItem('dcp-app') === '1') {
    document.documentElement.classList.add('dcp-app-early');
    if (localStorage.getItem('dcp-app-light') === '1') document.documentElement.classList.add('dcp-app-light');
    setTimeout(() => document.documentElement.classList.remove('dcp-app-early'), 4000);
  }
} catch (e) { /* 저장소를 못 읽으면 그냥 넘어감 */ }
