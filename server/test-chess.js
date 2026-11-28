// 国际象棋规则和电脑的自测
//   node test-chess.js                    规则（易位、过路兵、升变、各种和棋）、perft 对照标准数值、电脑会杀棋、限时
//   node test-chess.js match 1 0 20       第 1 档（业余）对第 0 档（入门）下 20 盘，双方轮流执白
//   node test-chess.js match 4 3 10 0.25  第 4 档对第 3 档，各自的思考时间乘 0.25（省时间，比例不变）
//   node test-chess.js ladder 10 0.25     相邻两档各下 10 盘
const Chess = require('./rules/chess.js');
const Engine = require('./rules/chess-engine.js');

let failed = 0;
function check(cond, label) {
  if (cond) console.log(`  ✓ ${label}`);
  else {
    failed++;
    console.log(`  ✗ ${label}`);
  }
}
const sq = s => Chess.parseSquare(s);
const mv = (from, to, promo) => ({ from: sq(from), to: sq(to), promo });
function play(game, list) {
  for (const text of list.split(' ')) if (!game.move(text)) throw new Error(`走不了 ${text}（${game.fen()}）`);
  return game;
}
const sans = game => game.history.map(h => h.san).join(' ');

function rulesTests() {
  console.log('开局');
  {
    const g = new Chess.Game();
    check(g.legalMoves().length === 20, '开局 20 种走法');
    check(g.fen() === Chess.START_FEN, 'FEN 一致');
    check(!g.move(mv('e2', 'e5')), '兵不能一次走三格');
    check(!g.move(mv('e7', 'e5')), '白先走，不能动黑子');
    check(g.move(mv('e2', 'e4')) && g.fen() === 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1', '走 e4 后 FEN（含过路兵格 e3）');
  }

  console.log('王车易位');
  {
    const g = new Chess.Game('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    const castles = g.legalMoves().filter(m => m.castle).map(Chess.uci).sort();
    check(castles.join(',') === 'e1c1,e1g1', '两边都能易位');
    g.move('e1g1');
    check(g.board[7][6] === 'K' && g.board[7][5] === 'R' && !g.board[7][7], '短易位：王到 g1，车到 f1');
    check(g.fen().split(' ')[2] === 'kq', '白方易位后失去易位权');
    g.move('e8c8');
    check(g.board[0][2] === 'k' && g.board[0][3] === 'r' && !g.board[0][0], '长易位：王到 c8，车到 d8');
    check(sans(g) === 'O-O O-O-O', '记谱 O-O、O-O-O');
    g.undo();
    check(g.board[0][4] === 'k' && g.board[0][0] === 'r' && g.fen().split(' ')[2] === 'kq', '悔棋恢复易位前的局面和易位权');

    const through = new Chess.Game('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    play(through, 'a1a2 h8h7'); // 动过车
    check(through.legalMoves().filter(m => m.castle).map(Chess.uci).join() === 'e1g1', '车动过的那边不能易位');
    play(through, 'a2a1 h7h8');
    check(through.legalMoves().filter(m => m.castle).map(Chess.uci).join() === 'e1g1', '车走回原位也不能再易位');
    check(through.fen().split(' ')[2] === 'Kq', '易位权记录正确');

    const king = new Chess.Game('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    play(king, 'e1f1 e8d8 f1e1 d8e8');
    check(!king.legalMoves().some(m => m.castle), '王动过就不能易位（走回原位也不行）');

    const checked = new Chess.Game('r3k2r/8/8/8/4r3/8/8/R3K2R w KQkq - 0 1');
    check(!checked.legalMoves().some(m => m.castle), '被将军时不能易位');
    const pass = new Chess.Game('r3k2r/8/8/8/5r2/8/8/R3K2R w KQkq - 0 1');
    check(pass.legalMoves().filter(m => m.castle).map(Chess.uci).join() === 'e1c1', '王经过的格子（f1）被攻击，不能短易位');
    const land = new Chess.Game('r3k2r/8/8/8/2r5/8/8/R3K2R w KQkq - 0 1');
    check(land.legalMoves().filter(m => m.castle).map(Chess.uci).join() === 'e1g1', '王落到的格子（c1）被攻击，不能长易位');
    const b1 = new Chess.Game('r3k2r/8/8/8/1r6/8/8/R3K2R w KQkq - 0 1');
    check(b1.legalMoves().filter(m => m.castle).length === 2, 'b1 被攻击不影响长易位（王不经过 b1）');
    const blocked = new Chess.Game('r3k2r/8/8/8/8/8/8/RN2K1NR w KQkq - 0 1');
    check(!blocked.legalMoves().some(m => m.castle), '中间有子不能易位');
    const captured = new Chess.Game('r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1');
    play(captured, 'h8h1');
    check(captured.fen().split(' ')[2] === 'Qq', '角上的车被吃掉，那一边的易位权没了');
  }

  console.log('吃过路兵');
  {
    const g = play(new Chess.Game(), 'e2e4 a7a6 e4e5 d7d5');
    const ep = g.legalMoves().filter(m => m.ep).map(Chess.uci);
    check(ep.join() === 'e5d6', '对方兵走两格停在旁边，可以吃过路兵');
    g.move('e5d6');
    check(!g.board[3][3] && g.board[2][3] === 'P', '吃过路兵：兵到 d6，d5 的黑兵被拿掉');
    check(g.history[g.history.length - 1].san === 'exd6', '记谱 exd6');
    g.undo();
    check(g.board[3][3] === 'p' && g.board[3][4] === 'P' && !g.board[2][3], '悔棋把被吃的兵放回去');
    play(g, 'h2h3 h7h6');
    check(!g.legalMoves().some(m => m.ep), '过一步就不能再吃过路兵');

    const pinned = new Chess.Game('8/8/8/K2pP2r/8/8/8/7k w - d6 0 1');
    check(!pinned.legalMoves().some(m => m.ep), '吃过路兵后王会被将（横线牵制），不能吃');
    const evade = new Chess.Game('8/8/8/2kpP3/8/8/8/4K3 w - d6 0 1');
    check(evade.legalMoves().some(m => m.ep), '普通情况可以吃过路兵');
    const checkEp = new Chess.Game('8/8/3k4/2pP4/8/8/8/4K3 w - c6 0 1');
    check(checkEp.legalMoves().some(m => m.ep), '吃过路兵也可以用来解将（c5 兵将军，吃掉它）');
  }

  console.log('兵升变');
  {
    const g = new Chess.Game('7k/P7/8/8/8/8/8/K7 w - - 0 1');
    const promos = g.legalMoves().filter(m => m.promo).map(m => m.promo).sort().join('');
    check(promos === 'bnqr', '升变可以选后、车、象、马');
    check(!g.move(mv('a7', 'a8')), '升变必须选一种棋子');
    check(g.move(mv('a7', 'a8', 'n')) && g.board[0][0] === 'N', '升变成马');
    check(g.history[0].san === 'a8=N', '记谱 a8=N');
    g.undo();
    check(g.board[1][0] === 'P' && !g.board[0][0], '悔棋变回兵');
    g.move('a7a8q');
    check(g.history[0].san === 'a8=Q+', '升变成后将军：a8=Q+');
    const cap = new Chess.Game('1r5k/P7/8/8/8/8/8/K7 w - - 0 1');
    check(cap.move('a7b8r') && cap.board[0][1] === 'R', '吃子同时升变');
    const black = new Chess.Game('k7/8/8/8/8/8/p7/7K b - - 0 1');
    check(black.move('a2a1q') && black.board[7][0] === 'q', '黑兵升变成黑后');
  }

  console.log('将死和逼和');
  {
    const fool = play(new Chess.Game(), 'f2f3 e7e5 g2g4 d8h4');
    check(fool.winner === 'b' && fool.reason === 'mate', '愚人杀：黑胜');
    check(fool.history[3].san === 'Qh4#', '将死记谱带 #');
    check(!fool.move('a2a3'), '结束后不能再走');
    const scholar = play(new Chess.Game(), 'e2e4 e7e5 f1c4 b8c6 d1h5 g8f6 h5f7');
    check(scholar.winner === 'w' && scholar.reason === 'mate', '学者杀：白胜');
    const stale = new Chess.Game('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    check(stale.winner === 'draw' && stale.reason === 'stalemate', '无子可动又没被将军：逼和');
    const notStale = new Chess.Game('7k/5Q2/6K1/8/8/p7/8/8 b - - 0 1');
    check(!notStale.winner, '还有兵能走就不是逼和');
    const g = new Chess.Game('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1');
    g.move('a1a8');
    check(g.winner === 'w' && g.reason === 'mate', '底线杀');
    const pinMove = new Chess.Game('4k3/4r3/8/8/8/8/4B3/4K3 w - - 0 1');
    check(!pinMove.targets(6, 4).length, '被牵制的象不能离开（会让王被将）');
    const kingNear = new Chess.Game('8/8/8/3k4/8/3K4/8/8 w - - 0 1');
    check(!kingNear.targets(5, 3).some(t => t[0] === 4), '两个王不能挨着');
  }

  console.log('和棋');
  {
    const g = new Chess.Game();
    play(g, 'g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1');
    check(!g.winner && g.repetitions() === 2, '同一局面第二次出现还没结束');
    g.move('f6g8');
    check(g.winner === 'draw' && g.reason === 'repetition', '同一局面出现三次：和棋');
    g.undo();
    check(!g.winner, '悔棋后和棋取消');

    // 过路兵：能吃过路兵的局面和不能吃的不算同一局面
    const ep = new Chess.Game('4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1');
    play(ep, 'e2e4'); // 黑方可以吃过路兵：这个局面和后面王走回来的局面不一样
    play(ep, 'e8d8 e1d1 d8e8 d1e1 e8d8 e1d1 d8e8 d1e1');
    check(!ep.winner, '摆放相同，但第一次能吃过路兵，不算同一局面（只出现两次）');
    ep.move('e8d8');
    check(ep.reason === 'repetition', '王来回走，同一局面第三次：和棋');

    const fifty = new Chess.Game('4k3/8/8/8/8/8/8/R3K3 w - - 98 80');
    fifty.move('a1a2');
    check(!fifty.winner, '第 99 个半步还没到五十步');
    fifty.move('e8d8');
    check(fifty.winner === 'draw' && fifty.reason === 'fifty', '双方各 50 步没吃子没动兵：和棋');
    const reset = new Chess.Game('4k3/8/8/8/8/8/4P3/R3K3 w - - 98 80');
    reset.move('e2e3');
    check(reset.fen().split(' ')[4] === '0', '动兵把五十步计数清零');

    check(new Chess.Game('8/8/8/4k3/8/8/8/4K3 w - - 0 1').reason === 'material', '王对王：子力不足');
    check(new Chess.Game('8/8/8/4k3/8/8/8/3NK3 w - - 0 1').reason === 'material', '王马对王：子力不足');
    check(new Chess.Game('8/8/8/4k3/8/8/8/3BK3 w - - 0 1').reason === 'material', '王象对王：子力不足');
    check(new Chess.Game('8/8/8/4kb2/8/8/8/3BK3 w - - 0 1').reason === 'material', '双方各一只同色格的象：子力不足');
    check(!new Chess.Game('8/8/8/4k1b1/8/8/8/3BK3 w - - 0 1').winner, '双方的象不同色：还能下');
    check(!new Chess.Game('8/8/8/4k3/8/8/8/2NNK3 w - - 0 1').winner, '王双马对王：不算子力不足');
    check(!new Chess.Game('8/8/8/4k3/8/8/8/3RK3 w - - 0 1').winner, '王车对王：还能下');
    const capture = new Chess.Game('8/8/8/4k3/8/8/4r3/3NK3 w - - 0 1');
    capture.move('e1e2');
    check(capture.winner === 'draw' && capture.reason === 'material', '吃掉最后一个车后子力不足：和棋');
  }

  console.log('记谱');
  {
    const g = new Chess.Game('4k3/8/8/8/8/8/8/R4RK1 w - - 0 1');
    g.move('a1d1');
    check(g.history[0].san === 'Rad1', '两只车都能到 d1：写出发的列 Rad1');
    const rank = new Chess.Game('4k3/8/8/R7/8/8/8/R3K3 w - - 0 1');
    rank.move('a1a3');
    check(rank.history[0].san === 'R1a3', '同一列的两只车：写出发的行 R1a3');
    const n = play(new Chess.Game(), 'g1f3 d7d5 b1c3 e7e5 c3d5');
    check(sans(n) === 'Nf3 d5 Nc3 e5 Nxd5', 'Nf3 d5 Nc3 e5 Nxd5');
    const zh = game => game.history.map(h => h.zh).join(' | ');
    check(zh(n) === '马 g1→f3 | 兵 d7→d5 | 马 b1→c3 | 兵 e7→e5 | 马 c3→d5 吃兵', `中文棋谱：${zh(n)}`);
    const fool = play(new Chess.Game(), 'f2f3 e7e5 g2g4 d8h4');
    check(fool.history[3].zh === '后 d8→h4，将死', '中文棋谱：将死');
    const castle = play(new Chess.Game('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'), 'e1g1 e8c8');
    check(zh(castle) === '王车短易位 | 王车长易位', '中文棋谱：易位');
    const ep = play(new Chess.Game('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1'), 'e5d6');
    check(ep.history[0].zh === '兵 e5→d6 吃过路兵', '中文棋谱：吃过路兵');
    const promo = play(new Chess.Game('1r5k/P7/8/8/8/8/8/K7 w - - 0 1'), 'a7b8q');
    check(promo.history[0].zh === '兵 a7→b8 吃车，升变为后，将军', `中文棋谱：吃子升变将军（${promo.history[0].zh}）`);
  }
}
const PERFT = [
  ['开局局面', Chess.START_FEN, [20, 400, 8902, 197281, 4865609]],
  ['Kiwipete（易位、过路兵、升变都有）', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039, 97862, 4085603]],
  ['残局（过路兵牵制）', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812, 43238, 674624]],
  ['局面 4（升变、被将军）', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264, 9467, 422333]],
  ['局面 5', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', [44, 1486, 62379, 2103487]],
  ['局面 6', 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', [46, 2079, 89890, 3894594]],
];

function perftTests() {
  console.log('perft：规则（网页判断走法用的那份）');
  for (const [name, fen, want] of PERFT) {
    const depth = Math.min(want.length, 3);
    const got = [];
    for (let d = 1; d <= depth; d++) got.push(Chess.perft(Chess.parseFen(fen), d));
    check(got.join() === want.slice(0, depth).join(), `${name}：${got.join(' / ')}`);
  }
  console.log('perft：电脑的走法生成');
  for (const [name, fen, want] of PERFT) {
    const got = want.map((_, i) => Engine.perft(fen, i + 1));
    check(got.join() === want.join(), `${name}：深度 ${want.length} = ${got[got.length - 1]}`);
  }
  console.log('规则和电脑的走法一致（随机对局里每一步都比）');
  let same = true, steps = 0;
  for (let n = 0; n < 40 && same; n++) {
    const game = new Chess.Game();
    const moves = [];
    while (!game.winner && moves.length < 200) {
      const a = game.legalMoves().map(Chess.uci).sort().join();
      const b = Engine.legalMoves(Chess.START_FEN, moves).sort().join();
      if (a !== b) {
        same = false;
        console.log(`    不一致：${game.fen()}\n    规则 ${a}\n    电脑 ${b}`);
        break;
      }
      const list = game.legalMoves();
      const m = list[Math.floor(Math.random() * list.length)];
      game.move(m);
      moves.push(Chess.uci(m));
      steps++;
    }
  }
  check(same, `${steps} 个随机局面走法完全一样`);
}

function engineTests() {
  console.log('电脑');
  const think = (fen, o) => Engine.think(Object.assign({ fen, moves: [] }, o));
  check(think('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', { timeMs: 500 }).move === 'a1a8', '一步杀：底线车杀');
  check(think('r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', { timeMs: 500 }).move === 'h5f7', '学者杀：Qxf7#');
  // 两步杀：后弃子后马闷杀（Philidor）
  const smother = think('r5rk/6pp/7N/8/8/8/1Q6/6K1 w - - 0 1', { timeMs: 2000 });
  check(smother.move === 'h6f7', `闷杀第一步 Nf7+（${smother.move}，分数 ${smother.score}）`);
  const r = think('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', { level: 0, random: () => 0.99 });
  check(r.move === 'a1a8', '入门档也会走一步杀（随机偏差不至于看不见杀棋）');
  const hang = think('rnb1kbnr/pppp1ppp/8/4p3/3qP3/2N5/PPPP1PPP/R1BQKBNR w KQkq - 0 1', { level: 2 });
  check(hang.move !== undefined, `高手档能出棋：${hang.move}`);
  const free = think('4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1', { level: 1, random: () => 0.5 });
  check(free.move === 'd1d5', '业余档会吃对方白送的后');
  const avoid = think('4k3/8/8/8/8/8/4q3/R3K3 w - - 0 1', { timeMs: 300 });
  check(avoid.move === 'e1e2', '被将军时吃掉没保护的后');
  // 限时
  for (const ms of [200, 1000]) {
    const t = Date.now();
    think('r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R2QK2R w KQ - 0 8', { timeMs: ms });
    const used = Date.now() - t;
    check(used <= ms + 150, `限时 ${ms} ms，实际 ${used} ms`);
  }
  const lv4 = Date.now();
  const top = Engine.think({ fen: 'r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R2QK2R w KQ - 0 8', moves: [], level: 4 });
  check(Date.now() - lv4 <= Engine.LEVELS[4].timeMs + 200, `最高档按时出棋（${Date.now() - lv4} ms，深度 ${top.depth}）`);
  const book = Engine.think({ moves: [], level: 3 });
  check(book.book && Engine.BOOK.some(line => line[0] === book.move), `开局库给出第一步 ${book.move}`);
  let bookOk = true;
  for (const line of Engine.BOOK) {
    const game = new Chess.Game();
    for (const m of line) if (!game.move(m)) { bookOk = false; console.log(`    开局库走法不合法：${line.join(' ')} 在 ${m}`); break; }
  }
  check(bookOk, `开局库 ${Engine.BOOK.length} 条主线全部合法`);
  const deep = Engine.think({ moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6', 'e1g1', 'f8e7', 'f1e1', 'b7b5', 'a4b3', 'd7d6', 'c2c3', 'e8g8'], level: 3 });
  check(!deep.book && deep.move, `出了开局库自己算：${deep.move}（深度 ${deep.depth}）`);
}

// ---------- 对战 ----------
function playGame(a, b, scale, maxPlies) {
  // a 执白，b 执黑；返回 'w' / 'b' / 'draw'
  const game = new Chess.Game();
  const moves = [];
  const cfg = level => {
    const o = { level };
    const L = Engine.LEVELS[level];
    if (L.timeMs) o.timeMs = Math.max(20, Math.round(L.timeMs * scale));
    return o;
  };
  while (!game.winner && moves.length < maxPlies) {
    const level = game.turn === 'w' ? a : b;
    const r = Engine.think(Object.assign({ moves }, cfg(level)));
    if (!r || !game.move(r.move)) throw new Error(`电脑走法不合法：${r && r.move}，${game.fen()}`);
    moves.push(r.move);
  }
  return { winner: game.winner || 'draw', reason: game.reason || 'long', plies: moves.length };
}

function match(a, b, games, scale) {
  const A = Engine.LEVELS[a].name, B = Engine.LEVELS[b].name;
  let wa = 0, wb = 0, draws = 0;
  const t = Date.now();
  for (let i = 0; i < games; i++) {
    const aWhite = i % 2 === 0;
    const r = playGame(aWhite ? a : b, aWhite ? b : a, scale, 400);
    const aWon = (r.winner === 'w' && aWhite) || (r.winner === 'b' && !aWhite);
    if (r.winner === 'draw') draws++;
    else if (aWon) wa++;
    else wb++;
    console.log(`    第 ${i + 1} 盘：${aWhite ? A : B}（白）对 ${aWhite ? B : A}（黑）→ ${r.winner === 'draw' ? '和' : aWon ? `${A}胜` : `${B}胜`}（${r.reason}，${r.plies} 步）`);
  }
  const score = (wa + draws / 2) / games;
  console.log(`  ${A} 对 ${B}：${wa} 胜 ${draws} 和 ${wb} 负，得分率 ${(score * 100).toFixed(0)}%（${Math.round((Date.now() - t) / 1000)} 秒）`);
  return score;
}

const [mode, ...args] = process.argv.slice(2);
if (mode === 'match') {
  const [a, b, games = 10, scale = 1] = args.map(Number);
  match(a, b, games, scale);
} else if (mode === 'ladder') {
  const [games = 10, scale = 1] = args.map(Number);
  for (let lv = 1; lv < Engine.LEVELS.length; lv++) {
    const s = match(lv, lv - 1, games, scale);
    check(s > 0.5, `${Engine.LEVELS[lv].name} 强于 ${Engine.LEVELS[lv - 1].name}（得分率 ${(s * 100).toFixed(0)}%）`);
  }
} else {
  rulesTests();
  perftTests();
  engineTests();
  // 低档对局快，顺便跑几盘
  console.log('对战（快速）');
  const s = match(1, 0, 6, 1);
  check(s > 0.5, '业余强于入门');
}
if (failed) {
  console.log(`\n${failed} 项没通过`);
  process.exit(1);
}
console.log('\n全部通过');
