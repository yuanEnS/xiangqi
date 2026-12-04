// 生活园传图片、会员张数自测，要先启动本地 Worker：cd worker && npm run dev
// 本地的园主是 admin@test.local（package.json 里的 LIFE_ADMIN_EMAIL_HASH）
const HOST = process.env.SERVER_HOST || '127.0.0.1:8787';
const BASE = `http://${HOST}`;
const API = `${BASE}/api`;

function check(cond, label) {
  console.log((cond ? '✓ ' : '✗ ') + label);
  if (!cond) process.exitCode = 1;
}

async function api(route, body, token) {
  const res = await fetch(API + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, ...(await res.json()) };
}

async function signIn(email) {
  const sent = await api('/login/email/send', { email });
  return (await api('/login/email/verify', { email, code: sent.testCode })).token;
}

// 最小的 JPEG 文件头就够服务器认出来
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

async function upload(token, bytes = JPEG) {
  const res = await fetch(`${API}/life/image`, {
    method: 'POST',
    headers: { 'content-type': 'image/jpeg', Authorization: `Bearer ${token}` },
    body: bytes,
  });
  return { status: res.status, ...(await res.json()) };
}

const body = urls => `正文\n\n${urls.map(u => `![](${u})`).join('\n\n')}`;
let day = 0;
const post = (token, urls, extra = {}) => api('/life/save', {
  title: '传图测试', date: '2026-01-01', tags: '', body: body(urls), draft: true, ...extra,
}, token);

(async () => {
  const stamp = Date.now();
  const admin = await signIn('admin@test.local');
  const plain = await signIn(`img-plain-${stamp}@test.local`);
  const junior = await signIn(`img-junior-${stamp}@test.local`);
  const juniorName = (await api('/me', undefined, junior)).user.name;
  const plainName = (await api('/me', undefined, plain)).user.name;

  // 会员等级
  check((await api('/life/level', undefined, admin)).imageLimit === 9, '园主自动是高级会员，每篇 9 张');
  check((await api('/life/level', undefined, plain)).imageLimit === 0, '普通账号不能放图');
  check((await upload(plain)).status === 403, '普通账号不能上传');
  check((await api('/life/member', { name: juniorName, level: 1 }, plain)).status === 403, '只有园主能开会员');
  const set = await api('/life/member', { name: juniorName, level: 1 }, admin);
  check(set.list && set.list.some(m => m.name === juniorName && m.level === 1), '园主给人开初级会员');
  check((await api('/life/mine', undefined, junior)).imageLimit === 1, '初级会员每篇 1 张');

  // 上传和看图
  const bad = await upload(junior, new TextEncoder().encode('<svg></svg>'));
  check(bad.status === 400, '不是图片的不收');
  const a = await upload(junior);
  check(a.status === 200 && a.url.startsWith(`${BASE}/img/`) && /\/img\/u\d+\/[0-9a-f]{24}\.jpg$/.test(a.url), `上传成功：${a.url}`);
  if (!a.url || !a.url.startsWith(BASE)) return console.log('图片地址不是本地的，停止测试');
  const got = await fetch(a.url);
  const bytes = new Uint8Array(await got.arrayBuffer());
  check(got.status === 200 && got.headers.get('content-type') === 'image/jpeg' && bytes.length === JPEG.length, '能看到图片');
  check((await fetch(`${BASE}/img/u1/%2e%2e%2fx.svg`)).status === 404, '奇怪的地址拿不到东西');

  // 张数
  const b = await upload(junior);
  const two = await post(junior, [a.url, b.url]);
  check(two.status === 400 && /1 张/.test(two.error), `初级会员放 2 张不行：${two.error}`);
  const one = await post(junior, [a.url]);
  check(one.status === 200, '初级会员放 1 张可以');
  const same = await post(junior, [a.url, a.url], { id: one.id });
  check(same.status === 200, '同一张放两次只算一张');

  // 降级以后：旧文章不多加图还能改
  await api('/life/member', { name: juniorName, level: 0 }, admin);
  check((await post(junior, [a.url], { id: one.id, title: '改了标题' })).status === 200, '降成普通账号后，旧文章不加图照样能改');
  check((await post(junior, [a.url, b.url], { id: one.id })).status === 403, '但不能再加图');
  check((await post(plain, [b.url])).status === 403, '普通账号的新文章不能放上传的图');

  // 高级会员 9 张
  await api('/life/member', { name: plainName, level: 2 }, admin);
  const urls = [];
  for (let i = 0; i < 10; i++) urls.push((await upload(plain)).url);
  check((await post(plain, urls)).status === 400, '高级会员放 10 张不行');
  const nine = await post(plain, urls.slice(0, 9));
  check(nine.status === 200, '高级会员放 9 张可以');
  const members = await api('/life/members', undefined, admin);
  check(members.list.some(m => m.name === plainName && m.level === 2), '会员名单里有高级会员');

  // 园地条目也算
  const garden = await api('/garden/save', { kind: 'travel', title: '传图测试', intro: '', public: false }, plain);
  const item = await api('/garden/item', { garden: garden.id, title: '一处', body: body(urls.slice(0, 2)), lat: 30, lon: 120 }, plain);
  check(item.status === 200, '旅行地图的条目也能放图');
  const tooMany = await api('/garden/item', { garden: garden.id, title: '一处', body: body(urls), lat: 30, lon: 120 }, plain);
  check(tooMany.status === 400, '条目也不能超过 9 张');

  // 清理：没用上的过一天删掉；删文章，图片马上删
  const removed = await fetch(`${API}/test/images`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ now: Date.now() + 2 * 86400000 }),
  }).then(r => r.json());
  check(removed.removed >= 2, `一天后清理没用上的图片（删了 ${removed.removed} 张）`);
  check((await fetch(b.url)).status === 404, '没用上的那张已经删了');
  check((await fetch(urls[9])).status === 404, '第 10 张没用上，也删了');
  check((await fetch(urls[0])).status === 200, '文章里用着的还在');
  await api('/life/delete', { id: nine.id }, plain);
  check((await fetch(urls[5])).status === 404, '删了文章，只在这篇里的图片也删了');
  check((await fetch(urls[0])).status === 200, '文章删了，但旅行条目里还用着的那张留着');
  await api('/garden/delete', { id: garden.id }, plain);
  await fetch(`${API}/test/images`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ now: Date.now() + 2 * 86400000 }),
  });
  check((await fetch(urls[0])).status === 404, '整块园地删掉以后，定时清理把它删了');
  await api('/life/delete', { id: one.id }, junior);
  check((await fetch(a.url)).status === 404, '初级会员的文章删了，图片也删了');

  // 导出：高级会员、自己写的才行
  const mineSenior = await post(plain, [], { draft: false, date: '2026-01-02' });
  const exported = await api(`/life/export?id=${mineSenior.id}`, undefined, plain);
  check(exported.status === 200 && exported.post.title === '传图测试' && exported.url.endsWith(`?id=${mineSenior.id}`), '高级会员能导出自己的文章，带网址');
  check((await api(`/life/post?id=${mineSenior.id}`, undefined, plain)).post.canExport === true, '文章页告诉作者可以导出');
  check((await api(`/life/post?id=${mineSenior.id}`, undefined, junior)).post.canExport === false, '别人看这篇不能导出');
  check((await api(`/life/export?id=${mineSenior.id}`, undefined, junior)).status === 404, '不能导出别人的文章');
  check((await api(`/life/export?id=${mineSenior.id}`)).status === 401, '没登录不能导出');
  await api('/life/member', { name: juniorName, level: 1 }, admin);
  const mineJunior = await post(junior, []);
  check((await api(`/life/export?id=${mineJunior.id}`, undefined, junior)).status === 403, '初级会员不能导出');
  check((await api(`/life/post?id=${mineJunior.id}`, undefined, junior)).post.canExport === false, '初级会员的文章页没有导出');
  check((await api(`/life/export?id=${mineJunior.id}`, undefined, admin)).status === 404, '园主也不能导出别人的文章');

  // 注销账号：图片全删
  const c = await upload(plain);
  await api('/delete', {}, plain);
  check((await fetch(c.url)).status === 404, '注销账号后传过的图片都删了');
  await api('/delete', {}, junior);
})();
