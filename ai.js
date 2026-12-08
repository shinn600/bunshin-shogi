// 分身将棋 思考エンジン (反復深化 αβ探索)
// 注意: この関数は toString() して Web Worker に渡すため、外部の変数を参照しないこと。
function BunshinAI(E) {
  'use strict';
  const VAL = [100, 300, 350, 500, 550, 800, 1000, 0];
  const PVAL = [520, 500, 500, 540, 550, 1100, 1300, 0];
  const HV = [110, 320, 370, 540, 590, 860, 1080];
  const PG = [420, 200, 150, 40, 0, 300, 300, 0];
  const MATE = 1e7, TIME = { timeout: true };

  function dist(a, b) { return Math.max(Math.abs(((a / 9) | 0) - ((b / 9) | 0)), Math.abs(a % 9 - b % 9)); }
  function stackVal(st) { return st.k === 7 ? 1e6 : st.u * VAL[st.k] + st.p * PVAL[st.k]; }
  function comb(n, r) { let x = 1; for (let i = 1; i <= r; i++) x = x * (n - r + i) / i; return x; }

  // 候補手生成(擬似合法手)。組み合わせが cap を超える組は評価の低い移動先から削る。
  function gen(s, cap, capOnly, full) {
    const o = s.t, b = s.b, ek = E.kingSq(b, 1 - o), out = [];
    for (const e of E.groupsOf(b, o)) {
      const g = e[0], units = e[1];
      let ok = true, anyCap = false;
      for (let i = 0; i < units.length; i++) {
        const u = units[i], ds = E.dests(b, o, g, u.k, u.prom, u.sq), opts = [];
        const fromBonus = ek >= 0 ? 10 - dist(u.sq, ek) : 0;
        for (let j = 0; j < ds.length; j++) {
          const to = ds[j], v = b[to];
          const cv = (v && v.o !== o) ? stackVal(v) : 0;
          const q = (ek >= 0 ? 10 - dist(to, ek) : 0) - fromBonus;
          const canP = E.CAN_PROM[u.k] && !u.prom && (E.inZone(o, u.sq) || E.inZone(o, to));
          const dead = !u.prom && E.deadEnd(o, u.k, to);
          if (canP) {
            opts.push({ to: to, pr: 1, cv: cv, q: q + PG[u.k] });
            if ((u.k === 3 || u.k === 2) && !dead) opts.push({ to: to, pr: 0, cv: cv, q: q });
          } else opts.push({ to: to, pr: 0, cv: cv, q: q });
          if (cv > 0) anyCap = true;
        }
        if (!opts.length) { ok = false; break; }
        opts.sort(function (x, y) { return (y.cv * 10 + y.q) - (x.cv * 10 + x.q); });
        u.opts = opts;
      }
      if (!ok || (capOnly && !anyCap)) continue;
      for (;;) {
        let tot = 1;
        for (let i = 0; i < units.length; i++) tot *= comb(units[i].opts.length + units[i].n - 1, units[i].n);
        if (tot <= cap) break;
        let big = null;
        for (let i = 0; i < units.length; i++) if (units[i].opts.length > 1 && (!big || units[i].opts.length > big.opts.length)) big = units[i];
        if (!big) break;
        big.opts.pop();
      }
      const stack = [];
      let sc = 0, nc = 0;
      const rec = function (ui, j, left) {
        if (ui === units.length) {
          if (!capOnly || nc > 0) {
            out.push({ t: 'm', sc: sc, parts: stack.map(function (x) { return { f: x.f, p: x.p, to: x.to, pr: x.pr, n: x.n }; }) });
          }
          return;
        }
        const u = units[ui];
        if (left === 0) { rec(ui + 1, 0, ui + 1 < units.length ? units[ui + 1].n : 0); return; }
        if (j >= u.opts.length) return;
        const op = u.opts[j], last = j === u.opts.length - 1;
        for (let c = left; c >= (last ? left : 0); c--) {
          if (c > 0) {
            stack.push({ f: u.sq, p: u.prom, to: op.to, pr: op.pr, n: c });
            sc += op.cv * 10 + op.q * c; if (op.cv > 0) nc++;
          }
          rec(ui, j + 1, left - c);
          if (c > 0) { stack.pop(); sc -= op.cv * 10 + op.q * c; if (op.cv > 0) nc--; }
        }
      };
      rec(0, 0, units[0].n);
    }
    if (!capOnly) {
      const ok_ = E.kingSq(b, o);
      for (let k = 0; k < 7; k++) {
        const n = s.h[o][k];
        if (!n) continue;
        const ns = full ? (n > 2 ? [1, 2, n] : n > 1 ? [1, 2] : [1]) : [1];
        for (let to = 0; to < 81; to++) {
          if (!E.dropOk(b, o, k, to)) continue;
          const de = ek >= 0 ? dist(to, ek) : 9, dk = ok_ >= 0 ? dist(to, ok_) : 9;
          if (!full && de > 2 && dk > 1) continue;
          for (let i = 0; i < ns.length; i++) out.push({ t: 'd', k: k, n: ns[i], to: to, sc: (10 - de) * 3 + (dk <= 1 ? 5 : 0) - ns[i] });
        }
      }
    }
    return out;
  }

  function evaluate(s) {
    const b = s.b, ks = [E.kingSq(b, 0), E.kingSq(b, 1)];
    let v = 0;
    for (let sq = 0; sq < 81; sq++) {
      const st = b[sq];
      if (!st || st.k === 7) continue;
      const o = st.o, n = st.u + st.p, r = (sq / 9) | 0;
      let x = st.u * VAL[st.k] + st.p * PVAL[st.k] + n * (o === 0 ? 8 - r : r) * 3;
      const ekq = ks[1 - o], okq = ks[o];
      if (ekq >= 0 && (st.k !== 0 || st.p)) { const d = dist(sq, ekq); if (d <= 3) x += n * (4 - d) * 12; }
      if (okq >= 0 && (st.k === 3 || st.k === 4 || (st.p && st.k < 4)) && dist(sq, okq) <= 1) x += n * 20;
      v += o === 0 ? x : -x;
    }
    for (let k = 0; k < 7; k++) v += (s.h[0][k] - s.h[1][k]) * HV[k];
    return s.t === 0 ? v : -v;
  }

  let nodes = 0, deadline = 0;
  function tick() { if ((++nodes & 255) === 0 && Date.now() > deadline) throw TIME; }
  function bySc(a, b) { return b.sc - a.sc; }

  function qs(s, alpha, beta, ply, qd) {
    tick();
    if (s.kc) return -(MATE - ply);
    let best = evaluate(s);
    if (best >= beta || qd <= 0) return best;
    if (best > alpha) alpha = best;
    const ms = gen(s, 12, true, false).sort(bySc);
    for (let i = 0; i < ms.length; i++) {
      const sc = -qs(E.apply(s, ms[i]), -beta, -alpha, ply + 1, qd - 1);
      if (sc > best) { best = sc; if (sc > alpha) { alpha = sc; if (alpha >= beta) break; } }
    }
    return best;
  }

  function nm(s, depth, alpha, beta, ply) {
    if (s.kc) return -(MATE - ply);
    if (depth <= 0) return qs(s, alpha, beta, ply, 3);
    tick();
    const ms = gen(s, 60, false, false).sort(bySc);
    if (!ms.length) return -(MATE - ply);
    if (ms.length > 48) ms.length = 48;
    let best = -Infinity;
    for (let i = 0; i < ms.length; i++) {
      const sc = -nm(E.apply(s, ms[i]), depth - 1, -beta, -alpha, ply + 1);
      if (sc > best) { best = sc; if (sc > alpha) { alpha = sc; if (alpha >= beta) break; } }
    }
    return best;
  }

  // ---- 探索の分担 ----
  // 複数スレッドで考えるときは、最初の候補手(ルートの手)を各スレッドに分けて読ませる。
  // スレッド間でメモリは共有しない。1つの深さを読み終えるごとに結果をまとめて、次の深さへ進む。

  // 合法な最初の候補手を、有望そうな順に並べて返す
  function rootMoves(s) {
    const root = gen(s, 300, false, true).filter(function (m) { return E.legal(s, m); });
    for (let i = 0; i < root.length; i++) root[i].sc += Math.random() * 4;
    root.sort(bySc);
    return root.map(function (m) { return { t: m.t, k: m.k, n: m.n, to: m.to, parts: m.parts }; });
  }

  // 渡された候補手を深さ depth で順に読む。時刻 dl を過ぎたら、読み終えた分だけ返す
  function searchRoot(s, moves, depth, dl) {
    nodes = 0; deadline = dl;
    const vals = [];
    let alpha = -Infinity;
    try {
      for (let i = 0; i < moves.length; i++) {
        const v = -nm(E.apply(s, moves[i]), depth - 1, -Infinity, -alpha, 1) + (depth === 1 ? Math.random() * 6 : 0);
        vals.push(v);
        if (v > alpha) alpha = v;
      }
    } catch (e) {
      if (e !== TIME) throw e;
      return { vals: vals, timeout: true, nodes: nodes };
    }
    return { vals: vals, timeout: false, nodes: nodes };
  }

  // 1つの深さの結果を ctx = {moves, best, score, depth} に反映する。探索を打ち切るなら true
  // vals[i] は ctx.moves[i] の評価値(時間切れで読めなかった手は undefined)
  function merge(ctx, d, vals, timeout, elapsed, timeMs) {
    if (timeout) {
      // 前の深さの最善手(先頭)を読み終えていれば、読み終えた手の中から最善を採用する
      if (d === 1 || vals[0] !== undefined) {
        let bi = -1;
        for (let i = 0; i < ctx.moves.length; i++) if (vals[i] !== undefined && (bi < 0 || vals[i] > vals[bi])) bi = i;
        if (bi >= 0) { ctx.best = ctx.moves[bi]; ctx.score = vals[bi]; }
      }
      return true;
    }
    const order = ctx.moves.map(function (m, i) { return i; }).sort(function (a, b) { return vals[b] - vals[a]; });
    ctx.moves = order.map(function (i) { return ctx.moves[i]; });
    if (ctx.moves.length > 60) ctx.moves.length = 60;
    ctx.best = ctx.moves[0]; ctx.score = vals[order[0]]; ctx.depth = d;
    // 詰みを読み切ったとき以外は、時間いっぱいまで次の深さを読み続ける(途中で時間が切れたら、読み終えた分を使う)
    return Math.abs(ctx.score) > MATE - 100;
  }

  // 1スレッドで考える(Web Worker が使えないときと、Node.js でのテスト用)
  function think(s, timeMs, maxDepth) {
    const start = Date.now(), dl = start + timeMs;
    const moves = rootMoves(s);
    if (!moves.length) return { move: null, score: 0, depth: 0 };
    if (moves.length === 1) return { move: moves[0], score: 0, depth: 0 }; // 指せる手が1つだけなら考えない
    const ctx = { moves: moves, best: moves[0], score: 0, depth: 0 };
    let total = 0;
    for (let d = 1; d <= maxDepth; d++) {
      const r = searchRoot(s, ctx.moves, d, dl);
      total += r.nodes;
      if (merge(ctx, d, r.vals, r.timeout, Date.now() - start, timeMs)) break;
    }
    return { move: ctx.best, score: ctx.score, depth: ctx.depth, nodes: total };
  }

  return { think: think, rootMoves: rootMoves, searchRoot: searchRoot, merge: merge, gen: gen, evaluate: evaluate };
}
if (typeof module !== 'undefined') module.exports = BunshinAI;
