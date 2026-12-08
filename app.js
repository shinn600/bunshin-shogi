// 分身将棋 画面・操作・AI連携・オンライン対戦
(function () {
  'use strict';
  const E = BunshinEngine();
  const $ = function (id) { return document.getElementById(id); };
  const BN = ['歩', '香', '桂', '銀', '金', '角', '飛', '玉'];
  const BPN = ['と', '杏', '圭', '全', '金', '馬', '龍', '玉'];
  const LEVELS = { 1: { t: 400, d: 1 }, 2: { t: 1500, d: 2 }, 3: { t: 4000, d: 4 }, 4: { t: 12000, d: 64 } }; // 最強は深さの上限なし(時間いっぱい読む)
  const PEER_URL = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';
  const PEER_PREFIX = 'bunshin-shogi-v1-';
  const MAXN = 4;
  // 意見フォーム(Googleフォーム)のURL。空のままなら意見欄は表示されない。
  // 例: 'https://docs.google.com/forms/d/e/xxxxxxxx/viewform'
  const FEEDBACK_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSfhdsoL59UGPXoy6lZOvtmnwXP-tksxFDBDgMdZGEQY85o8bg/viewform';

  (function setupFeedback() {
    if (!/^https:\/\/(docs\.google\.com\/forms\/|forms\.gle\/)/.test(FEEDBACK_URL)) return;
    $('feedback').hidden = false;
    $('feedbackLink').hidden = false;
    $('feedbackOpen').href = FEEDBACK_URL;
    $('feedbackLink').onclick = function (e) {
      if (!$('setup').hidden) return; // 設定画面ではページ内の意見欄へ移動
      e.preventDefault();
      window.open(FEEDBACK_URL, '_blank', 'noopener');
    };
    if (FEEDBACK_URL.indexOf('docs.google.com/forms/') >= 0) {
      const u = FEEDBACK_URL.split('#')[0];
      $('feedbackFrame').src = u + (u.indexOf('?') >= 0 ? '&' : '?') + 'embedded=true';
    } else $('feedbackEmbed').hidden = true; // 短縮URLは埋め込めないので新しいタブのみ
  })();

  let game = null, mode = 'ai', mySide = 0, level = 2;
  let setupMode = 'ai', setupSide = '0';
  let sel = null, busy = false, thinking = false, aiSeq = 0, aiPaused = false;
  let pool = null, workerFailed = false, threads = 1;
  let net = null; // {role, peer, conn, code, connected, hostSide}

  // ---------- 設定画面 ----------
  const countSel = [];
  (function buildSetup() {
    const box = $('counts');
    for (let k = 0; k < 7; k++) {
      const lab = document.createElement('label');
      lab.textContent = BN[k];
      const s = document.createElement('select');
      for (let n = 1; n <= MAXN; n++) { const o = document.createElement('option'); o.value = n; o.textContent = n + '枚'; s.appendChild(o); }
      s.value = 2;
      lab.appendChild(s); box.appendChild(lab); countSel.push(s);
    }
    document.querySelectorAll('[data-preset]').forEach(function (b) {
      b.onclick = function () {
        const p = b.dataset.preset;
        const v = p === 'p' ? [3, 2, 2, 2, 2, 1, 1] : new Array(7).fill(+p);
        countSel.forEach(function (s, i) { s.value = v[i]; });
      };
    });
    seg('modeSeg', 'mode', function (v) {
      setupMode = v;
      $('onlineCard').hidden = v !== 'online';
      $('startCard').hidden = v === 'online';
      $('sideCard').hidden = v === 'local';
      $('levelBox').hidden = v !== 'ai';
    });
    seg('sideSeg', 'side', function (v) { setupSide = v; });
    seg('levelSeg', 'level', function (v) { level = +v; });
    buildThreads();
    $('startBtn').onclick = function () {
      startGame(setupMode, getCounts(), pickSide());
    };
    $('hostBtn').onclick = hostRoom;
    $('joinBtn').onclick = function () { joinRoom($('roomInput').value); };
    const room = new URLSearchParams(location.search).get('room');
    if (room) {
      document.querySelector('[data-mode="online"]').click();
      $('roomInput').value = room.toUpperCase();
    }
  })();
  function seg(id, attr, fn) {
    const btns = $(id).querySelectorAll('button');
    btns.forEach(function (b) {
      b.onclick = function () {
        btns.forEach(function (x) { x.classList.toggle('on', x === b); });
        fn(b.dataset[attr]);
      };
    });
  }
  // 使用スレッド数: 選べるのは 1〜(コア数−1)。既定は PC がコア数の半分(最大4)、スマホは1
  function isMobile() {
    const ua = navigator.userAgent || '';
    if (/Android|iPhone|iPod|iPad|Mobile/i.test(ua)) return true;
    // iPadOS は Mac と同じ表記なので、タッチ操作が主かどうかでも判定する
    return navigator.maxTouchPoints > 1 && matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches;
  }
  function buildThreads() {
    const hc = navigator.hardwareConcurrency;
    const cores = Number.isInteger(hc) && hc > 0 ? hc : 2;
    const max = Math.max(1, cores - 1);
    const def = isMobile() ? 1 : Math.min(4, max, Math.max(1, Math.floor(cores / 2)));
    const s = $('threadSel');
    for (let n = 1; n <= max; n++) {
      const o = document.createElement('option');
      o.value = n; o.textContent = n + 'スレッド' + (n === def ? '（標準）' : '');
      s.appendChild(o);
    }
    let v = def;
    try { const saved = +localStorage.getItem('bunshin.threads'); if (saved >= 1 && saved <= max) v = saved; } catch (e) { /* 保存不可の環境 */ }
    s.value = threads = v;
    s.onchange = function () {
      threads = +s.value;
      try { localStorage.setItem('bunshin.threads', threads); } catch (e) { /* 保存不可の環境 */ }
    };
    $('coreInfo').textContent = Number.isInteger(hc) && hc > 0
      ? 'この端末の論理コア数: ' + hc + '（他のアプリ用に最低1つ残すため、最大' + max + 'スレッドまで選べます）'
      : 'この端末のコア数を取得できなかったため、最大' + max + 'スレッドまで選べます。';
  }
  function getCounts() { return countSel.map(function (s) { return +s.value; }); }
  function pickSide() { return setupSide === 'r' ? (Math.random() < 0.5 ? 0 : 1) : +setupSide; }

  // ---------- 対局の開始・終了 ----------
  function startGame(m, counts, side) {
    mode = m; mySide = m === 'local' ? 0 : side;
    game = E.newGame(counts);
    sel = null; cancelAI();
    $('setup').hidden = true; $('game').hidden = false;
    $('modeLabel').textContent = m === 'ai' ? 'コンピュータと対局' : m === 'local' ? '二人で対局' : 'オンライン対戦';
    render();
    maybeAI();
  }
  function toMenu() {
    cancelAI(); closeNet();
    game = null; sel = null;
    $('game').hidden = true; $('setup').hidden = false;
    $('modeLabel').textContent = ''; $('netStatus').textContent = '';
  }
  $('menuBtn').onclick = function () {
    if (game && !game.result && game.moves.length && !confirm('対局を中断してメニューに戻りますか？')) return;
    toMenu();
  };
  $('rematchBtn').onclick = function () {
    if (mode === 'online') {
      if (!net || net.role !== 'host' || !net.connected) return;
      net.hostSide = 1 - net.hostSide;
      net.conn.send({ type: 'start', counts: game.counts, hostSide: net.hostSide });
      startGame('online', game.counts, net.hostSide);
    } else {
      if (!game.result && game.moves.length && !confirm('この対局をやめて最初から始めますか？')) return;
      startGame(mode, game.counts, mySide);
    }
  };
  $('resignBtn').onclick = function () {
    if (!game || game.result) return;
    if (!confirm('投了しますか？')) return;
    const loser = mode === 'local' ? game.state.t : mySide;
    cancelAI(); sel = null;
    game.result = { winner: 1 - loser, reason: '投了' };
    if (mode === 'online' && net && net.connected) net.conn.send({ type: 'resign' });
    render();
  };
  $('undoBtn').onclick = function () {
    if (!game || mode === 'online' || !game.moves.length) return;
    cancelAI(); sel = null;
    E.undo(game, 1);
    if (mode === 'ai' && game.state.t !== mySide && game.moves.length) E.undo(game, 1);
    render();
    maybeAI();
  };
  $('confirmBtn').onclick = function () {
    if (sel && sel.type === 'g' && sel.units.every(function (u) { return u.rem === 0; })) commit({ t: 'm', parts: sel.parts });
  };
  $('resetBtn').onclick = function () { sel = null; render(); };

  function bottomSide() { return mode === 'local' ? 0 : mySide; }
  function humanTurn() {
    if (!game || game.result || thinking) return false;
    if (mode === 'local') return true;
    if (mode === 'online' && !(net && net.connected)) return false;
    return game.state.t === mySide;
  }

  // ---------- 描画 ----------
  function pieceHTML(o, k, prom, n, cls, dot) {
    const label = k === 7 ? (o === 0 ? '玉' : '王') : (prom ? BPN[k] : BN[k]);
    return '<div class="pw' + (o !== bottomSide() ? ' opp' : '') + (cls ? ' ' + cls : '') + '">' +
      '<div class="pc' + (prom && k !== 7 ? ' prom' : '') + '">' + label + '</div>' +
      (n > 1 ? '<span class="cnt">' + n + '</span>' : '') +
      (dot ? '<span class="dot" style="background:' + dot + '"></span>' : '') + '</div>';
  }

  function render() {
    if (!game) return;
    const s = game.state, b = s.b, flip = bottomSide() === 1;
    const ZEN = '９８７６５４３２１', KAN = '一二三四五六七八九';
    let fh = '', rh = '';
    for (let i = 0; i < 9; i++) {
      fh += '<div>' + ZEN[flip ? 8 - i : i] + '</div>';
      rh += '<div>' + KAN[flip ? 8 - i : i] + '</div>';
    }
    $('files').innerHTML = fh; $('ranks').innerHTML = rh;

    // リンクが複数マスに分かれている組には目印を付ける
    const span = {};
    for (let sq = 0; sq < 81; sq++) if (b[sq]) span[b[sq].g] = (span[b[sq].g] || 0) + 1;
    // 入力途中の手
    const rem = {}, add = {};
    let grpSq = {}, destSet = {}, curSq = -1;
    if (sel && sel.type === 'g') {
      sel.parts.forEach(function (p) {
        rem[p.f * 2 + p.p] = (rem[p.f * 2 + p.p] || 0) + p.n;
        const a = add[p.to] || (add[p.to] = { u: 0, p: 0 });
        if (p.p || p.pr) a.p += p.n; else a.u += p.n;
      });
      sel.units.forEach(function (u) { if (u.rem > 0) grpSq[u.sq] = 1; });
      if (sel.cur) { curSq = sel.cur.sq; sel.cur.d.forEach(function (d) { destSet[d] = 1; }); }
    } else if (sel && sel.type === 'd') {
      sel.d.forEach(function (d) { destSet[d] = 1; });
    }
    const lastSq = {};
    if (game.moves.length) {
      const lm = game.moves[game.moves.length - 1].mv;
      if (lm.t === 'd') lastSq[lm.to] = 1; else lm.parts.forEach(function (p) { lastSq[p.to] = 1; });
    }
    const chkSq = !game.result && E.inCheck(b, s.t) ? E.kingSq(b, s.t) : -1;

    let html = '';
    for (let i = 0; i < 81; i++) {
      const sq = flip ? 80 - i : i, st = b[sq];
      let inner = '', n = 0;
      if (st) {
        const u = st.u - (rem[sq * 2] || 0), p = st.p - (rem[sq * 2 + 1] || 0);
        const doomed = add[sq] && st.o !== s.t ? 'doomed' : '';
        const dot = span[st.g] > 1 ? 'hsl(' + (st.g * 67 % 360) + ',75%,42%)' : '';
        if (u > 0) { inner += pieceHTML(st.o, st.k, 0, u, doomed, dot); n++; }
        if (p > 0) { inner += pieceHTML(st.o, st.k, 1, p, doomed, dot); n++; }
      }
      if (add[sq]) {
        if (add[sq].u) { inner += pieceHTML(s.t, sel.k, 0, add[sq].u, 'ghost'); n++; }
        if (add[sq].p) { inner += pieceHTML(s.t, sel.k, 1, add[sq].p, 'ghost'); n++; }
      }
      let cls = 'cell';
      if (n > 1) cls += ' multi';
      if (n > 0) cls += ' hasp';
      if (lastSq[sq]) cls += ' last';
      if (grpSq[sq]) cls += ' grp';
      if (sq === curSq) cls += ' cur';
      if (destSet[sq]) cls += ' dest';
      if (sq === chkSq) cls += ' check';
      html += '<div class="' + cls + '" data-sq="' + sq + '"' + (st ? ' data-g="' + st.g + '"' : '') + '>' + inner + '</div>';
    }
    $('board').innerHTML = html;

    renderHand($('handTop'), 1 - bottomSide());
    renderHand($('handBottom'), bottomSide());

    // 状態表示
    const st = $('status');
    st.classList.toggle('over', !!game.result);
    if (game.result) {
      const r = game.result;
      st.textContent = r.winner === null ? '引き分け（' + r.reason + '）'
        : (r.winner === 0 ? '▲先手' : '△後手') + 'の勝ち（' + r.reason + '）' +
          (mode !== 'local' ? (r.winner === mySide ? ' あなたの勝ちです' : ' あなたの負けです') : '');
    } else {
      let t = (game.moves.length + 1) + '手目 ' + (s.t === 0 ? '▲先手' : '△後手') + 'の番';
      if (mode !== 'local') t += s.t === mySide ? '（あなた）' : thinking ? '（考え中…）' : aiPaused ? '（一時停止中）' : '（相手）';
      if (chkSq >= 0) t += ' 王手！';
      st.textContent = t;
    }
    $('hint').textContent = hintText();
    const ready = sel && sel.type === 'g' && sel.steps > 0;
    $('actionBar').hidden = !ready;
    if (ready) $('confirmBtn').disabled = !sel.units.every(function (u) { return u.rem === 0; });
    $('undoBtn').disabled = mode === 'online' || !game.moves.length;
    $('resignBtn').disabled = !!game.result || (mode !== 'local' && false);
    $('rematchBtn').hidden = mode === 'online' && !(net && net.role === 'host');
    $('rematchBtn').textContent = mode === 'online' ? '再戦（先後入替）' : '最初から';
    $('roomInfo').textContent = mode === 'online' && net
      ? '部屋: ' + net.code + (net.connected ? '（接続中）' : '（切断されました）') : '';
    const log = $('log');
    log.innerHTML = game.moves.map(function (m) { return '<li>' + m.text + '</li>'; }).join('');
    log.scrollTop = log.scrollHeight;
  }

  function renderHand(el, o) {
    const s = game.state, can = humanTurn() && s.t === o;
    let html = '<span class="who">' + (o === 0 ? '▲先手' : '△後手') + '</span>';
    for (let k = 6; k >= 0; k--) {
      const n = s.h[o][k];
      if (!n) continue;
      const on = sel && sel.type === 'd' && sel.k === k && s.t === o;
      html += '<button class="hp' + (on ? ' on' : '') + '" data-k="' + k + '"' + (can ? '' : ' disabled') + '>' +
        '<div class="pw"><div class="pc">' + BN[k] + '</div>' + (n > 1 ? '<span class="cnt">' + n + '</span>' : '') + '</div></button>';
    }
    const ny = E.nyugyoku(s, o, game.counts);
    if (ny) html += '<span class="note">入玉 ' + ny.pts + '/' + ny.need + '点・敵陣' + ny.pieces + '枚</span>';
    el.innerHTML = html;
    el.classList.toggle('turn', !game.result && s.t === o);
    el.dataset.o = o;
  }

  function hintText() {
    if (!game || game.result || !humanTurn()) return '';
    if (!sel) return '動かす駒か、打つ持ち駒を選んでください。';
    if (sel.type === 'd') return '打つマスを選んでください。';
    const left = sel.units.reduce(function (a, u) { return a + u.rem; }, 0);
    if (left === 0) return 'すべての駒の行き先が決まりました。「この手で確定」を押してください。';
    return 'リンクされた駒をすべて動かします（残り' + left + '枚）。青いマスの駒を選び、緑の印のマスへ動かしてください。';
  }

  // ---------- 入力 ----------
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast.tm);
    toast.tm = setTimeout(function () { t.hidden = true; }, 2800);
  }
  function choose(title, opts) {
    return new Promise(function (res) {
      const m = $('modal');
      m.innerHTML = '<div class="box"><h3></h3><div class="opts"></div></div>';
      m.querySelector('h3').textContent = title;
      const box = m.querySelector('.opts');
      const close = function (v) { m.hidden = true; m.onclick = null; res(v); };
      opts.forEach(function (o) {
        const b = document.createElement('button');
        b.textContent = o.label;
        b.onclick = function () { close(o.v); };
        box.appendChild(b);
      });
      m.onclick = function (e) { if (e.target === m) close(null); };
      m.hidden = false;
    });
  }
  function countOpts(n, min, unit) {
    const a = [];
    for (let i = n; i >= min; i--) a.push({ label: i + unit + (i === n && n > 1 ? '（全部）' : ''), v: i });
    return a;
  }

  $('board').addEventListener('click', function (e) {
    const c = e.target.closest('.cell');
    if (!c || busy || !humanTurn()) return;
    busy = true;
    onCell(+c.dataset.sq).catch(function (err) { console.error(err); }).then(function () { busy = false; });
  });
  $('board').addEventListener('mouseover', function (e) {
    const c = e.target.closest('.cell');
    document.querySelectorAll('.cell.link').forEach(function (x) { x.classList.remove('link'); });
    if (!c || !c.dataset.g) return;
    const same = document.querySelectorAll('.cell[data-g="' + c.dataset.g + '"]');
    if (same.length > 1) same.forEach(function (x) { x.classList.add('link'); });
  });
  $('board').addEventListener('mouseleave', function () {
    document.querySelectorAll('.cell.link').forEach(function (x) { x.classList.remove('link'); });
  });
  function onHand(e) {
    const btn = e.target.closest('.hp');
    if (!btn || busy || !humanTurn()) return;
    const o = +e.currentTarget.dataset.o, s = game.state;
    if (o !== s.t) return;
    if (sel && sel.type === 'g' && sel.steps > 0) { toast('先に「この手で確定」か「やり直し」を押してください'); return; }
    const k = +btn.dataset.k;
    if (sel && sel.type === 'd' && sel.k === k) { sel = null; render(); return; }
    const d = [];
    for (let to = 0; to < 81; to++) {
      if (E.dropOk(s.b, o, k, to) && E.legal(s, { t: 'd', k: k, n: 1, to: to })) d.push(to);
    }
    if (!d.length) { toast('この駒を打てるマスがありません'); sel = null; render(); return; }
    sel = { type: 'd', k: k, d: d };
    render();
  }
  $('handTop').addEventListener('click', onHand);
  $('handBottom').addEventListener('click', onHand);

  function selectGroup(sq) {
    const s = game.state, b = s.b, st = b[sq], o = s.t;
    const units = [];
    let total = 0;
    for (let s2 = 0; s2 < 81; s2++) {
      const t = b[s2];
      if (!t || t.g !== st.g) continue;
      if (t.u) { units.push({ sq: s2, prom: 0, rem: t.u, d: E.dests(b, o, t.g, t.k, 0, s2) }); total += t.u; }
      if (t.p) { units.push({ sq: s2, prom: 1, rem: t.p, d: E.dests(b, o, t.g, t.k, 1, s2) }); total += t.p; }
    }
    if (units.some(function (u) { return !u.d.length; })) {
      toast(total > 1 ? 'リンクされた駒の中に動けない駒があるため、この組は動かせません' : 'この駒は動けません');
      return;
    }
    if (total === 1) {
      const u = units[0];
      u.d = u.d.filter(function (to) {
        const pr = !u.prom && E.deadEnd(o, st.k, to) ? 1 : 0;
        return E.legal(s, { t: 'm', parts: [{ f: u.sq, p: u.prom, to: to, pr: pr, n: 1 }] });
      });
      if (!u.d.length) { toast('この駒を動かすと玉が取られてしまいます'); return; }
    }
    sel = { type: 'g', g: st.g, k: st.k, units: units, parts: [], steps: 0, cur: null };
    sel.cur = units.find(function (u) { return u.sq === sq; });
  }

  async function onCell(sq) {
    const s = game.state, st = s.b[sq], o = s.t;
    if (sel && sel.type === 'd') {
      if (sel.d.indexOf(sq) >= 0) {
        let n = 1;
        const have = s.h[o][sel.k];
        if (have > 1) {
          n = await choose(BN[sel.k] + 'を何枚打ちますか？', countOpts(have, 1, '枚').reverse());
          if (n == null) return;
        }
        commit({ t: 'd', k: sel.k, n: n, to: sq });
        return;
      }
      sel = null;
      if (st && st.o === o) selectGroup(sq);
      render();
      return;
    }
    if (sel && sel.type === 'g') {
      const cu = sel.cur;
      if (cu && cu.rem > 0 && cu.d.indexOf(sq) >= 0) { await assign(cu, sq); return; }
      const us = sel.units.filter(function (u) { return u.sq === sq && u.rem > 0; });
      if (us.length) {
        sel.cur = us[(us.indexOf(cu) + 1) % us.length];
        render();
        return;
      }
      if (sel.steps > 0) { toast('残りの駒の行き先を選ぶか、「やり直し」を押してください'); return; }
      sel = null;
      if (st && st.o === o) selectGroup(sq);
      render();
      return;
    }
    if (st && st.o === o) { selectGroup(sq); render(); }
  }

  async function assign(cu, to) {
    const o = game.state.t, k = sel.k, mySel = sel;
    let n = cu.rem;
    if (n > 1) {
      n = await choose((cu.prom ? BPN[k] : BN[k]) + 'を何枚ここへ動かしますか？', countOpts(cu.rem, 1, '枚'));
      if (n == null || sel !== mySel) return;
    }
    const canP = E.CAN_PROM[k] && !cu.prom && (E.inZone(o, cu.sq) || E.inZone(o, to));
    let np = 0;
    if (canP) {
      if (E.deadEnd(o, k, to)) np = n;
      else if (n === 1) {
        np = await choose('成りますか？', [{ label: '成る', v: 1 }, { label: '成らない', v: 0 }]);
      } else {
        np = await choose(n + '枚のうち何枚成りますか？', countOpts(n, 0, '枚'));
      }
      if (np == null || sel !== mySel) return;
    }
    if (np > 0) sel.parts.push({ f: cu.sq, p: 0, to: to, pr: 1, n: np });
    if (n - np > 0) sel.parts.push({ f: cu.sq, p: cu.prom, to: to, pr: 0, n: n - np });
    cu.rem -= n; sel.steps++;
    const next = sel.units.find(function (u) { return u.rem > 0; });
    if (!next) {
      if (sel.steps === 1) { commit({ t: 'm', parts: sel.parts }); return; }
      sel.cur = null;
    } else if (cu.rem === 0) sel.cur = next;
    render();
  }

  function commit(mv) {
    const err = E.play(game, mv);
    sel = null;
    if (err) { toast(err); render(); return; }
    if (mode === 'online' && net && net.connected) net.conn.send({ type: 'move', n: game.moves.length, mv: mv });
    render();
    maybeAI();
  }

  // ---------- コンピュータ ----------
  // 複数の Web Worker(スレッド)で考える。メモリは共有せず、最初の候補手を分担して読む。
  let workerURL = null;
  function makeWorker() {
    if (!workerURL) {
      const src = BunshinEngine.toString() + '\n' + BunshinAI.toString() +
        '\nvar E=BunshinEngine(),AI=BunshinAI(E);onmessage=function(e){var d=e.data;' +
        'if(d.cmd==="root"){postMessage({job:d.job,moves:AI.rootMoves(d.state)});}' +
        'else{var r=AI.searchRoot(d.state,d.moves,d.depth,d.deadline);postMessage({job:d.job,vals:r.vals,timeout:r.timeout});}};';
      workerURL = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    }
    return new Worker(workerURL);
  }
  function ensurePool(n) {
    if (pool && pool.length === n) return pool;
    stopPool();
    pool = [];
    for (let i = 0; i < n; i++) pool.push(makeWorker());
    return pool;
  }
  function stopPool() {
    if (pool) pool.forEach(function (w) { w.terminate(); });
    pool = null;
  }
  // 思考を中止する。計算中の Worker は止めて捨てる(次に考えるときに作り直す)
  function cancelAI() {
    aiSeq++;
    if (thinking) stopPool();
    thinking = false; aiPaused = false;
  }
  const CANCEL = { cancel: true };
  function ask(w, id, msg) {
    return new Promise(function (res, rej) {
      w.onmessage = function (e) { if (e.data.job === id) res(e.data); };
      w.onerror = function (e) { e.preventDefault(); rej(e); };
      msg.job = id;
      w.postMessage(msg);
    });
  }
  async function searchParallel(id, st, L) {
    const AI = BunshinAI(E), t0 = Date.now(), dl = t0 + L.t;
    const ws = ensurePool(threads);
    const moves = (await ask(ws[0], id, { cmd: 'root', state: st })).moves;
    if (id !== aiSeq) throw CANCEL;
    if (!moves.length) return null;
    if (moves.length === 1) return moves[0]; // 指せる手が1つだけなら考えない
    const ctx = { moves: moves, best: moves[0], score: 0, depth: 0 };
    for (let d = 1; d <= L.d; d++) {
      // 有望な順に並んだ候補手を、各スレッドへ順番に配る(1番目の手はスレッド1が最初に読む)
      const n = Math.min(ws.length, ctx.moves.length), buckets = [];
      for (let w = 0; w < n; w++) buckets.push([]);
      for (let i = 0; i < ctx.moves.length; i++) buckets[i % n].push(i);
      const rs = await Promise.all(buckets.map(function (idx, w) {
        return ask(ws[w], id, { cmd: 'search', state: st, depth: d, deadline: dl, moves: idx.map(function (i) { return ctx.moves[i]; }) });
      }));
      if (id !== aiSeq) throw CANCEL;
      const vals = new Array(ctx.moves.length);
      let timeout = false;
      rs.forEach(function (r, w) {
        r.vals.forEach(function (v, j) { vals[buckets[w][j]] = v; });
        if (r.timeout) timeout = true;
      });
      if (AI.merge(ctx, d, vals, timeout, Date.now() - t0, L.t)) break;
    }
    return ctx.best;
  }
  function maybeAI() {
    if (mode !== 'ai' || !game || game.result || game.state.t === mySide) return;
    if (document.hidden) { aiPaused = true; return; }
    thinking = true; render();
    const id = ++aiSeq, L = LEVELS[level], st = game.state, t0 = Date.now();
    const done = function (mv) {
      const wait = Math.max(0, 350 - (Date.now() - t0));
      setTimeout(function () {
        if (id !== aiSeq) return;
        thinking = false;
        if (mv) { const err = E.play(game, mv); if (err) toast('コンピュータの手でエラー: ' + err); }
        render();
      }, wait);
    };
    // Web Worker が使えない環境では、画面と同じスレッドで短めに考える
    const fallback = function () {
      setTimeout(function () { if (id === aiSeq) done(BunshinAI(E).think(st, Math.min(L.t, 2000), L.d).move); }, 30);
    };
    if (workerFailed) { fallback(); return; }
    searchParallel(id, st, L).then(done, function (e) {
      if (e === CANCEL || id !== aiSeq) return;
      console.error(e);
      workerFailed = true; stopPool();
      fallback();
    });
  }
  // タブが裏に回ったら考えるのをやめ、表に戻ったら考え直す
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      if (thinking) { cancelAI(); aiPaused = true; render(); }
    } else if (aiPaused) {
      aiPaused = false;
      maybeAI();
    }
  });

  // ---------- オンライン対戦 (PeerJS / WebRTC) ----------
  function netMsg(t) { $('netStatus').textContent = t; }
  function loadPeer() {
    return new Promise(function (res, rej) {
      if (window.Peer) return res();
      const s = document.createElement('script');
      s.src = PEER_URL;
      s.onload = function () { res(); };
      s.onerror = function () { rej(new Error('通信ライブラリを読み込めませんでした（インターネット接続を確認してください）')); };
      document.head.appendChild(s);
    });
  }
  function closeNet() {
    if (!net) return;
    const n = net; net = null;
    try { if (n.conn) n.conn.close(); } catch (e) { /* ignore */ }
    try { if (n.peer) n.peer.destroy(); } catch (e) { /* ignore */ }
  }
  function peerError(e) {
    const t = e && e.type;
    const msg = t === 'peer-unavailable' ? 'その合言葉の部屋が見つかりません'
      : t === 'unavailable-id' ? '合言葉が重複しました。もう一度部屋を作ってください'
      : t === 'network' || t === 'server-error' || t === 'socket-error' ? '接続サーバーに繋がりません'
      : '通信エラー: ' + (t || e);
    if (game && mode === 'online') toast(msg); else netMsg(msg);
  }
  function bindConn(c) {
    c.on('data', onNetData);
    c.on('close', function () {
      if (!net || net.conn !== c) return;
      net.connected = false;
      if (game && mode === 'online') { toast('相手との接続が切れました'); render(); }
      else netMsg('接続が切れました');
    });
    c.on('error', peerError);
  }
  async function hostRoom() {
    closeNet();
    netMsg('準備中…');
    try { await loadPeer(); } catch (e) { netMsg(e.message); return; }
    const AB = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += AB[Math.floor(Math.random() * AB.length)];
    const me = net = { role: 'host', code: code, connected: false, conn: null, peer: new Peer(PEER_PREFIX + code), hostSide: 0 };
    const counts = getCounts(), side = pickSide();
    me.peer.on('open', function () {
      if (net !== me) return;
      const url = location.protocol.indexOf('http') === 0 ? location.origin + location.pathname + '?room=' + code : '';
      netMsg('合言葉: ' + code + ' ― 相手の入室を待っています…' + (url ? ' 招待URL: ' + url : ''));
    });
    me.peer.on('connection', function (c) {
      if (net !== me || me.conn) { c.close(); return; }
      me.conn = c;
      bindConn(c);
      c.on('open', function () {
        me.connected = true; me.hostSide = side;
        c.send({ type: 'start', counts: counts, hostSide: side });
        startGame('online', counts, side);
      });
    });
    me.peer.on('error', peerError);
  }
  async function joinRoom(raw) {
    const code = (raw || '').trim().toUpperCase();
    if (code.length !== 6) { netMsg('合言葉（6文字）を入力してください'); return; }
    closeNet();
    netMsg('接続中…');
    try { await loadPeer(); } catch (e) { netMsg(e.message); return; }
    const me = net = { role: 'guest', code: code, connected: false, conn: null, peer: new Peer() };
    me.peer.on('open', function () {
      if (net !== me) return;
      const c = me.conn = me.peer.connect(PEER_PREFIX + code, { reliable: true });
      bindConn(c);
      c.on('open', function () { me.connected = true; netMsg('接続しました。対局開始を待っています…'); });
    });
    me.peer.on('error', peerError);
  }
  function onNetData(d) {
    if (!net || !d || typeof d !== 'object') return;
    if (d.type === 'start' && net.role === 'guest') {
      const c = d.counts;
      if (!Array.isArray(c) || c.length !== 7 || !c.every(function (x) { return Number.isInteger(x) && x >= 1 && x <= MAXN; })) return;
      startGame('online', c, d.hostSide === 0 ? 1 : 0);
    } else if (d.type === 'move') {
      if (!game || mode !== 'online' || game.result || game.state.t === mySide || d.n !== game.moves.length + 1) return;
      const err = E.play(game, d.mv);
      if (err) { toast('相手から不正な手が届きました: ' + err); return; }
      sel = null; $('modal').hidden = true;
      render();
    } else if (d.type === 'resign') {
      if (!game || mode !== 'online' || game.result) return;
      sel = null;
      game.result = { winner: mySide, reason: '投了' };
      render();
    }
  }
})();
