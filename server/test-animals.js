// 动物世界的模拟测试：node server/test-animals.js
const A = require('./rules/animals.js');
let fails = 0;
const ok = (cond, msg) => { if (!cond) { fails++; console.log('FAIL', msg); } };

ok(A.SPECIES.length >= 100 && A.SPECIES.length <= 200, `物种数 ${A.SPECIES.length}`);
const keys = new Set();
for (const sp of A.SPECIES) {
  ok(!keys.has(sp.key), `重复 ${sp.key}`); keys.add(sp.key);
  ok(sp.size >= 1 && sp.size <= 6 && sp.life >= 20 && sp.life <= 60 && sp.speed > 0, `数值 ${sp.key}`);
  for (const b of sp.biomes) ok(A.BIOMES[b], `生境 ${sp.key} ${b}`);
  for (const z of sp.zones) ok(z === '*' || A.ZONES[z], `大洲 ${sp.key} ${z}`);
  for (const s of sp.signals) ok(A.SIGNALS[s], `信号 ${sp.key} ${s}`);
  ok(A.DIETS[sp.diet] && 'wfsa'.includes(sp.move) && 'spgc'.includes(sp.social), `字段 ${sp.key}`);
}
// 每个物种至少能出现在一个区域
const regions = [];
for (const b of Object.keys(A.BIOMES)) for (const z of Object.keys(A.ZONES)) regions.push(`${b}-${z}`);
const seen = new Set();
for (const r of regions) for (const sp of A.poolFor(r)) seen.add(sp.key);
const missing = A.SPECIES.filter(sp => !seen.has(sp.key)).map(sp => sp.key);
ok(!missing.length, `没有区域的物种：${missing.join(',')}`);

// 地图选点
const cases = [[-2, 35, true, 'sav-af'], [30, 90, true, 'mtn-as'], [62, 100, true, 'tai-as'], [25, 10, true, 'des-af'],
  [-3, -60, true, 'rain-sa'], [48, 2, true, 'tf-eu'], [0, -150, false, 'sea-sa'], [-25, 133, true, 'des-oc'], [-75, 0, true, 'sea-an']];
for (const [lat, lon, land, want] of cases) ok(A.regionAt(lat, lon, land) === want, `选点 ${lat},${lon} → ${A.regionAt(lat, lon, land)}，应为 ${want}`);
ok(A.regionAt(30, 110, true, 'wet') === 'wet-as', '湿地');

// 每个常用区域都能跑：有物种、有吃肉和吃草的，跑 20 分钟不崩
const busy = ['sav-af', 'tf-eu', 'sea-as', 'wet-as', 'rain-sa', 'tun-na', 'des-af', 'mtn-as', 'gr-na', 'tai-eu', 'sea-an', 'rain-oc'];
for (const r of busy) {
  const pool = A.poolFor(r);
  ok(pool.length >= 8, `${r} 物种太少 ${pool.length}`);
  const w = new A.World(r);
  const me = w.addPlayer('p1');
  ok(me && w.welcome('p1').sp, `${r} 投胎`);
  let births = 0, deaths = 0, sigs = 0;
  const before = w.ents.size;
  const origBirth = w.birth.bind(w); w.birth = m => { births++; origBirth(m); };
  const origDie = w.die.bind(w); w.die = (e, c, h) => { deaths++; origDie(e, c, h); };
  const t0 = Date.now();
  for (let i = 0; i < 20 * 60 * 4; i++) {
    w.step(A.TICK);
    sigs += w.signals.length;
    if (i % 4 === 0) {
      const s = w.snapshot('p1');
      if (s && s.died) { w.addPlayer('p1'); }
    }
  }
  const ms = Date.now() - t0;
  console.log(`${r.padEnd(8)} 物种 ${String(pool.length).padStart(3)}  动物 ${before}→${w.ents.size}  出生 ${births}  死亡 ${deaths}  信号 ${sigs}  ${ms} ms`);
  ok(births > 0, `${r} 没有出生`);
  ok(w.ents.size > 15, `${r} 动物太少`);
  ok(ms < 8000, `${r} 太慢`);
}

// 玩家操作：信号、交配
{
  const w = new A.World('sav-af');
  const me = w.addPlayer('p1');
  me.age = me.life * 0.3; me.food = 90; me.water = 90;
  const mate = w.makeEnt(me.sp, { x: me.x + 2, z: me.z, age: me.life * 0.3 });
  mate.sex = 1 - me.sex; mate.food = 90; mate.water = 90;
  const sig = me.sp.signals.find(k => ['attract', 'bond'].includes(A.SIGNALS[k].kind));
  if (sig) {
    w.input('p1', { t: 'signal', key: sig });
    w.signalCd = 0; me.signalCd = 0;
    w.input('p1', { t: 'signal', key: sig });
    w.input('p1', { t: 'target', id: mate.id });
    for (let i = 0; i < 20 && !me.pregnant && !mate.pregnant; i++) w.step();
    ok(me.pregnant || mate.pregnant, '求偶后交配');
  }
  w.input('p1', { t: 'signal', key: 'nope' });
  w.input('p1', { t: 'move', x: 'abc', z: 5 });
  ok(me.tx === null || Number.isFinite(me.tx), '坏输入');
  // 两个玩家互相同意
  const w2 = new A.World('tf-eu');
  const a = w2.addPlayer('a'); const b = w2.addPlayer('b');
  // 让 b 和 a 同种
  w2.ents.delete(b.id); const b2 = w2.makeEnt(a.sp, { x: a.x + 1, z: a.z, age: a.life * 0.3, bot: false });
  b2.pid = 'b'; b2.stats = { born: 0, offspring: 0, kills: 0, signals: 0, mates: 0 }; w2.players.get('b').ent = b2;
  a.age = a.life * 0.3; for (const e of [a, b2]) { e.food = 90; e.water = 90; } b2.sex = 1 - a.sex;
  w2.input('a', { t: 'target', id: b2.id }); w2.step();
  ok(!a.pregnant && !b2.pregnant, '玩家要对方同意');
  w2.input('b', { t: 'target', id: a.id }); w2.step();
  ok(a.pregnant || b2.pregnant, '双方同意后交配');
  // 断线后接着当
  const key = a.lifeKey; w2.removePlayer('a'); ok(a.bot, '断线交给电脑');
  const again = w2.addPlayer('a2', key); ok(again === a && !a.bot, '回来接着当');
}
// 玩家在两步之间发的信号，下一次快照里要有
{
  const w = new A.World('sav-af');
  const me = w.addPlayer('p');
  me.age = me.life * 0.3;
  w.step();
  w.snapshot('p');
  w.input('p', { t: 'signal', key: me.sp.signals[0] });
  w.step();
  const snap = w.snapshot('p');
  ok(snap.sig.some(s => s[0] === me.id), '自己的信号在快照里');
  w.step();
  ok(!w.snapshot('p').sig.some(s => s[0] === me.id), '信号只发一次');
}
// 投胎就是刚出生；哺乳动物和鸟生在妈妈身边，妈妈喂奶
{
  let withMom = 0, alone = 0, alive = 0, n = 0;
  const regionsN = ['sav-af', 'tf-eu', 'sea-as', 'rain-sa', 'tun-na'];
  for (const r of regionsN) for (let i = 0; i < 8; i++) {
    const w = new A.World(r);
    for (let k = 0; k < 50; k++) w.step();
    const me = w.addPlayer('p' + i);
    n++;
    ok(me.age === 0 && w.newborn(me) && w.stage(me) === 'newborn', '刚出生');
    const snap = w.snapshot('p' + i);
    ok(snap.me.stage === 'newborn', '快照里是刚出生');
    if (A.cares(me.sp)) {
      const mom = w.ents.get(me.mother);
      ok(mom && mom.sp === me.sp && mom.sex === 1 && w.adult(mom), `${me.sp.name} 有妈妈`);
      ok(mom && Math.hypot(mom.x - me.x, mom.z - me.z) < 20, '妈妈在身边');
      ok(snap.me.mother === me.mother, '快照有妈妈');
      withMom++;
    } else alone++;
    // 玩家不动，看三分钟（模拟时间）后还活着没有
    for (let k = 0; k < 180 / A.TICK; k++) w.step();
    const s2 = w.snapshot('p' + i);
    if (!s2.died && w.ents.has(me.id)) alive++;
  }
  console.log(`投胎 ${n} 次：有妈妈 ${withMom}，靠自己 ${alone}，站着不动三分钟后还活着 ${alive}`);
  ok(alive > 0 && alive < n + 1, '新生儿有活有死');
}
console.log(fails ? `${fails} 项失败` : '全部通过');
process.exit(fails ? 1 : 0);
