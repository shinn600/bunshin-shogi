// 分身将棋 ルールエンジン
// 注意: この関数は toString() して Web Worker にも渡すため、外部の変数を参照しないこと。
function BunshinEngine() {
  'use strict';
  const FU = 0, KY = 1, KE = 2, GI = 3, KI = 4, KA = 5, HI = 6, OU = 7;
  const NAME = ['歩', '香', '桂', '銀', '金', '角', '飛', '玉'];
  const PNAME = ['と', '成香', '成桂', '成銀', '金', '馬', '龍', '玉'];
  const CAN_PROM = [1, 1, 1, 1, 0, 1, 1, 0];
  const GOLD = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0]];
  const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const ORTH = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  // MV[駒種][成り] = {s: 1マス移動, l: 走り}  (先手視点。後手は上下反転)
  const MV = [
    [{ s: [[-1, 0]], l: [] }, { s: GOLD, l: [] }],
    [{ s: [], l: [[-1, 0]] }, { s: GOLD, l: [] }],
    [{ s: [[-2, -1], [-2, 1]], l: [] }, { s: GOLD, l: [] }],
    [{ s: [[-1, -1], [-1, 0], [-1, 1], [1, -1], [1, 1]], l: [] }, { s: GOLD, l: [] }],
    [{ s: GOLD, l: [] }, { s: GOLD, l: [] }],
    [{ s: [], l: DIAG }, { s: ORTH, l: DIAG }],
    [{ s: [], l: ORTH }, { s: DIAG, l: ORTH }],
    [{ s: DIAG.concat(ORTH), l: [] }, { s: DIAG.concat(ORTH), l: [] }],
  ];

  // 盤: sq = r*9 + c。r=0 が一段目、c=0 が9筋。先手(0)は下から上へ進む。
  // マスの中身: null または {o:持ち主, g:リンクID, k:駒種, u:不成枚数, p:成駒枚数}
  function initState(counts) {
    const b = new Array(81).fill(null);
    let ng = 1;
    const back = [KY, KE, GI, KI, OU, KI, GI, KE, KY];
    function put(sq, o, k) {
      const n = k === OU ? 1 : counts[k];
      if (n > 0) b[sq] = { o: o, g: ng++, k: k, u: n, p: 0 };
    }
    for (let c = 0; c < 9; c++) {
      put(c, 1, back[c]); put(72 + c, 0, back[c]);
      put(18 + c, 1, FU); put(54 + c, 0, FU);
    }
    put(9 + 1, 1, HI); put(9 + 7, 1, KA);
    put(63 + 1, 0, KA); put(63 + 7, 0, HI);
    return { b: b, h: [[0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0]], t: 0, ng: ng, kc: false };
  }

  function inZone(o, sq) { const r = (sq / 9) | 0; return o === 0 ? r <= 2 : r >= 6; }
  function deadEnd(o, k, sq) {
    const r = (sq / 9) | 0, rel = o === 0 ? r : 8 - r;
    return ((k === FU || k === KY) && rel === 0) || (k === KE && rel <= 1);
  }

  // リンクg の駒をすべて盤から持ち上げた状態での移動先一覧
  function dests(b, o, g, k, prom, sq) {
    const m = MV[k][prom], sg = o === 0 ? 1 : -1, r = (sq / 9) | 0, c = sq % 9, out = [];
    for (let i = 0; i < m.s.length; i++) {
      const rr = r + m.s[i][0] * sg, cc = c + m.s[i][1];
      if (rr < 0 || rr > 8 || cc < 0 || cc > 8) continue;
      const t = b[rr * 9 + cc];
      if (!t || t.g === g || t.o !== o) out.push(rr * 9 + cc);
    }
    for (let i = 0; i < m.l.length; i++) {
      const dr = m.l[i][0] * sg, dc = m.l[i][1];
      let rr = r + dr, cc = c + dc;
      while (rr >= 0 && rr <= 8 && cc >= 0 && cc <= 8) {
        const t = b[rr * 9 + cc];
        if (!t || t.g === g) { out.push(rr * 9 + cc); }
        else { if (t.o !== o) out.push(rr * 9 + cc); break; }
        rr += dr; cc += dc;
      }
    }
    return out;
  }

  function reaches(b, st, from, prom, to) {
    const m = MV[st.k][prom], sg = st.o === 0 ? 1 : -1;
    const fr = (from / 9) | 0, fc = from % 9;
    const dr = ((to / 9) | 0) - fr, dc = to % 9 - fc;
    for (let i = 0; i < m.s.length; i++) if (m.s[i][0] * sg === dr && m.s[i][1] === dc) return true;
    for (let i = 0; i < m.l.length; i++) {
      const lr = m.l[i][0] * sg, lc = m.l[i][1];
      let n;
      if (lr !== 0) { if (dr % lr !== 0 && lr !== 0) continue; n = dr / lr; } else n = dc / lc;
      if (n < 1 || lr * n !== dr || lc * n !== dc) continue;
      let ok = true;
      for (let j = 1; j < n; j++) {
        const t = b[(fr + lr * j) * 9 + fc + lc * j];
        if (t && t.g !== st.g) { ok = false; break; }
      }
      if (ok) return true;
    }
    return false;
  }

  // リンク内の全ての駒に動ける先があるか(1枚でも動けないとその組は動かせない)
  function groupMobile(b, st) {
    for (let sq = 0; sq < 81; sq++) {
      const t = b[sq];
      if (!t || t.g !== st.g) continue;
      if (t.u && !dests(b, t.o, t.g, t.k, 0, sq).length) return false;
      if (t.p && !dests(b, t.o, t.g, t.k, 1, sq).length) return false;
    }
    return true;
  }

  function attacked(b, sq, by) {
    for (let s2 = 0; s2 < 81; s2++) {
      const st = b[s2];
      if (!st || st.o !== by) continue;
      if ((st.u && reaches(b, st, s2, 0, sq)) || (st.p && reaches(b, st, s2, 1, sq))) {
        if (groupMobile(b, st)) return true;
      }
    }
    return false;
  }

  function kingSq(b, o) {
    for (let sq = 0; sq < 81; sq++) { const t = b[sq]; if (t && t.k === OU && t.o === o) return sq; }
    return -1;
  }
  function inCheck(b, o) { const k = kingSq(b, o); return k >= 0 && attacked(b, k, 1 - o); }

  function nifu(b, o, c) {
    for (let r = 0; r < 9; r++) { const t = b[r * 9 + c]; if (t && t.o === o && t.k === FU && t.u > 0) return true; }
    return false;
  }
  function dropOk(b, o, k, to) {
    if (b[to]) return false;
    if (deadEnd(o, k, to)) return false;
    if (k === FU && nifu(b, o, to % 9)) return false;
    return true;
  }

  // 手の形式:
  //  打つ:   {t:'d', k:駒種, n:枚数, to:マス}
  //  動かす: {t:'m', parts:[{f:元マス, p:元が成駒か(0/1), to:先マス, pr:成るか(0/1), n:枚数}, ...]}
  function apply(s, mv) {
    const b = s.b.slice(), h = [s.h[0].slice(), s.h[1].slice()], o = s.t;
    let ng = s.ng, kc = false;
    if (mv.t === 'd') {
      h[o][mv.k] -= mv.n;
      b[mv.to] = { o: o, g: ng++, k: mv.k, u: mv.n, p: 0 };
    } else {
      const st0 = s.b[mv.parts[0].f], g = st0.g, k = st0.k;
      for (let sq = 0; sq < 81; sq++) if (b[sq] && b[sq].g === g) b[sq] = null;
      for (let i = 0; i < mv.parts.length; i++) {
        const p = mv.parts[i];
        let d = b[p.to];
        if (d && d.o !== o) {
          if (d.k === OU) kc = true; else h[o][d.k] += d.u + d.p;
          d = null;
        }
        if (!d) { d = { o: o, g: g, k: k, u: 0, p: 0 }; b[p.to] = d; }
        if (p.p || p.pr) d.p += p.n; else d.u += p.n;
      }
    }
    return { b: b, h: h, t: 1 - o, ng: ng, kc: kc };
  }

  function groupsOf(b, o) {
    const m = new Map();
    for (let sq = 0; sq < 81; sq++) {
      const st = b[sq];
      if (!st || st.o !== o) continue;
      let a = m.get(st.g);
      if (!a) { a = []; m.set(st.g, a); }
      if (st.u) a.push({ sq: sq, prom: 0, n: st.u, k: st.k });
      if (st.p) a.push({ sq: sq, prom: 1, n: st.p, k: st.k });
    }
    return m;
  }

  function hasLegalMove(s) {
    const o = s.t, b = s.b;
    let base, units, mark;
    function rec(i) {
      if (i === units.length) return !inCheck(base, o);
      return subset(units[i], 0, units[i].n, i, false);
    }
    // 自玉の安全は「どのマスに駒が居るか」だけで決まるので、移動先の集合だけを列挙する
    function subset(u, start, left, i, any) {
      if (any && rec(i + 1)) return true;
      if (left === 0) return false;
      for (let j = start; j < u.d.length; j++) {
        const t = u.d[j], prev = base[t];
        base[t] = mark;
        const r = subset(u, j + 1, left - 1, i, true);
        base[t] = prev;
        if (r) return true;
      }
      return false;
    }
    for (const e of groupsOf(b, o)) {
      const g = e[0]; units = e[1];
      let ok = true;
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        u.d = dests(b, o, g, u.k, u.prom, u.sq);
        if (!u.d.length) { ok = false; break; }
      }
      if (!ok) continue;
      base = b.slice();
      for (let i = 0; i < units.length; i++) base[units[i].sq] = null;
      mark = { o: o, g: g, k: units[0].k, u: 1, p: 0 };
      if (rec(0)) return true;
    }
    for (let k = 0; k < 7; k++) {
      if (!s.h[o][k]) continue;
      for (let to = 0; to < 81; to++) {
        if (!dropOk(b, o, k, to)) continue;
        if (legal(s, { t: 'd', k: k, n: 1, to: to })) return true;
      }
    }
    return false;
  }

  // 形式チェック済みの手について、王手放置・自殺手・打ち歩詰めだけを調べる
  function legal(s, mv) {
    const s2 = apply(s, mv);
    if (s2.kc) return true;
    if (inCheck(s2.b, s.t)) return false;
    if (mv.t === 'd' && mv.k === FU && inCheck(s2.b, s2.t) && !hasLegalMove(s2)) return false;
    return true;
  }

  function isInt(x, lo, hi) { return Number.isInteger(x) && x >= lo && x <= hi; }

  // 反則なら理由(文字列)、合法なら null
  function validate(s, mv) {
    const o = s.t, b = s.b;
    if (!mv || typeof mv !== 'object') return '不正な手です';
    if (mv.t === 'd') {
      if (!isInt(mv.k, 0, 6) || !isInt(mv.n, 1, 999) || !isInt(mv.to, 0, 80)) return '不正な手です';
      if (s.h[o][mv.k] < mv.n) return '持ち駒が足りません';
      if (b[mv.to]) return '駒のあるマスには打てません';
      if (deadEnd(o, mv.k, mv.to)) return '行き所のない駒は打てません';
      if (mv.k === FU && nifu(b, o, mv.to % 9)) return '二歩です';
    } else if (mv.t === 'm') {
      if (!Array.isArray(mv.parts) || !mv.parts.length || mv.parts.length > 64) return '不正な手です';
      const p0 = mv.parts[0];
      if (!p0 || !isInt(p0.f, 0, 80)) return '不正な手です';
      const st0 = b[p0.f];
      if (!st0 || st0.o !== o) return '自分の駒ではありません';
      const g = st0.g, k = st0.k, need = {}, dc = {};
      for (let sq = 0; sq < 81; sq++) {
        const st = b[sq];
        if (st && st.g === g) { if (st.u) need[sq * 2] = st.u; if (st.p) need[sq * 2 + 1] = st.p; }
      }
      for (let i = 0; i < mv.parts.length; i++) {
        const p = mv.parts[i];
        if (!p || !isInt(p.f, 0, 80) || !isInt(p.to, 0, 80) || !isInt(p.n, 1, 999) || !isInt(p.p, 0, 1) || !isInt(p.pr, 0, 1)) return '不正な手です';
        const key = p.f * 2 + p.p;
        if (!(key in need)) return '不正な手です';
        need[key] -= p.n;
        if (need[key] < 0) return '不正な手です';
        const d = dc[key] || (dc[key] = dests(b, o, g, k, p.p, p.f));
        if (d.indexOf(p.to) < 0) return 'そこには動けません';
        if (p.pr) { if (p.p || !CAN_PROM[k] || !(inZone(o, p.f) || inZone(o, p.to))) return 'そこでは成れません'; }
        else if (!p.p && deadEnd(o, k, p.to)) return '行き所のない駒になります(成る必要があります)';
      }
      for (const key in need) if (need[key] !== 0) return 'リンクされた駒はすべて動かす必要があります';
    } else return '不正な手です';
    const s2 = apply(s, mv);
    if (inCheck(s2.b, o)) return inCheck(b, o) ? '王手を放置しています' : '自玉を取られてしまう手です';
    if (mv.t === 'd' && mv.k === FU && inCheck(s2.b, 1 - o) && !hasLegalMove(s2)) return '打ち歩詰めです';
    return null;
  }

  function key(s) {
    const map = {}; let n = 0, out = '';
    for (let sq = 0; sq < 81; sq++) {
      const st = s.b[sq];
      if (!st) { out += '.'; continue; }
      let c = map[st.g];
      if (c === undefined) c = map[st.g] = n++;
      out += (st.o ? 'v' : '^') + st.k + '_' + st.u + '_' + st.p + 'g' + c + ',';
    }
    return out + '|' + s.h[0].join(',') + '|' + s.h[1].join(',') + '|' + s.t;
  }

  // 入玉(27点法の一般化): 大駒5点・小駒1点、敵陣の駒+持ち駒で数える
  function totalPoints(counts) {
    const side = 9 * counts[FU] + 2 * (counts[KY] + counts[KE] + counts[GI] + counts[KI]) + 5 * (counts[KA] + counts[HI]);
    return side * 2;
  }
  function nyugyoku(s, o, counts) {
    const ks = kingSq(s.b, o);
    if (ks < 0 || !inZone(o, ks)) return null;
    let pieces = 0, pts = 0;
    for (let sq = 0; sq < 81; sq++) {
      const st = s.b[sq];
      if (!st || st.o !== o || st.k === OU || !inZone(o, sq)) continue;
      const n = st.u + st.p;
      pieces += n; pts += n * (st.k >= KA ? 5 : 1);
    }
    for (let k = 0; k < 7; k++) pts += s.h[o][k] * (k >= KA ? 5 : 1);
    const need = totalPoints(counts) / 2 + (o === 0 ? 1 : 0);
    return { ok: pieces >= 10 && pts >= need && !inCheck(s.b, o), pts: pts, need: need, pieces: pieces };
  }

  const ZEN = '１２３４５６７８９', KAN = '一二三四五六七八九';
  function sqName(sq) { return ZEN[8 - sq % 9] + KAN[(sq / 9) | 0]; }
  function moveText(s, mv) {
    const mark = s.t === 0 ? '▲' : '△';
    if (mv.t === 'd') return mark + sqName(mv.to) + NAME[mv.k] + '打' + (mv.n > 1 ? '×' + mv.n : '');
    const k = s.b[mv.parts[0].f].k;
    return mark + mv.parts.map(function (p) {
      return sqName(p.to) + (p.p ? PNAME[k] : NAME[k]) + (p.pr ? '成' : '') + (p.n > 1 ? '×' + p.n : '') +
        '(' + (9 - p.f % 9) + (((p.f / 9) | 0) + 1) + ')';
    }).join('・');
  }

  // ---- 対局管理 ----
  function newGame(counts) {
    const s = initState(counts);
    return { counts: counts.slice(), state: s, hist: [{ state: s, key: key(s), chk: false }], moves: [], result: null };
  }
  function judge(game) {
    const s = game.state, x = s.t, mover = 1 - x;
    if (s.kc) return { winner: mover, reason: '玉を取りました' };
    if (!hasLegalMove(s)) return { winner: mover, reason: inCheck(s.b, x) ? '詰み' : '合法手なし' };
    const ny = nyugyoku(s, x, game.counts);
    if (ny && ny.ok) return { winner: x, reason: '入玉宣言勝ち（' + ny.pts + '点／必要' + ny.need + '点）' };
    const h = game.hist, last = h.length - 1, k = h[last].key;
    let cnt = 0, first = -1;
    for (let i = 0; i <= last; i++) if (h[i].key === k) { cnt++; if (first < 0) first = i; }
    if (cnt >= 4) {
      for (let X = 0; X < 2; X++) {
        let all = true, any = false;
        for (let i = first + 1; i <= last; i++) {
          if (1 - h[i].state.t !== X) continue;
          any = true;
          if (!h[i].chk) { all = false; break; }
        }
        if (any && all) return { winner: 1 - X, reason: '連続王手の千日手（反則）' };
      }
      return { winner: null, reason: '千日手' };
    }
    return null;
  }
  function play(game, mv) {
    if (game.result) return '対局は終了しています';
    const err = validate(game.state, mv);
    if (err) return err;
    const o = game.state.t, text = moveText(game.state, mv);
    const s2 = apply(game.state, mv);
    game.state = s2;
    game.hist.push({ state: s2, key: key(s2), chk: inCheck(s2.b, s2.t) });
    game.moves.push({ mv: mv, text: text, o: o });
    game.result = judge(game);
    return null;
  }
  function undo(game, n) {
    while (n-- > 0 && game.moves.length) { game.moves.pop(); game.hist.pop(); }
    game.state = game.hist[game.hist.length - 1].state;
    game.result = null;
  }

  return {
    FU: FU, KY: KY, KE: KE, GI: GI, KI: KI, KA: KA, HI: HI, OU: OU,
    NAME: NAME, PNAME: PNAME, CAN_PROM: CAN_PROM,
    initState: initState, inZone: inZone, deadEnd: deadEnd, dests: dests, attacked: attacked,
    kingSq: kingSq, inCheck: inCheck, nifu: nifu, dropOk: dropOk, apply: apply, groupsOf: groupsOf,
    hasLegalMove: hasLegalMove, legal: legal, validate: validate, key: key,
    totalPoints: totalPoints, nyugyoku: nyugyoku, sqName: sqName, moveText: moveText,
    newGame: newGame, play: play, undo: undo, judge: judge,
  };
}
if (typeof module !== 'undefined') module.exports = BunshinEngine;
