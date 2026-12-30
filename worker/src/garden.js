// 私人园里的园地：心愿单、旅行地图、纪念日，还有自己起名的「其他」（写文章、随笔）。主人可以邀请别的账号一起写。
// 园地默认只有主人和一起写的人能看，主人可以改成公开，公开的会出现在他的私人园里。
// 园地里还能开小园地（园中园），最多三层。小园地的主人、一起写的人、公开与否都跟着最外面那块走。
//   GET  /api/garden/list?author=昵称       某人公开的园地；不带 author 是自己的，含收到的邀请
//   GET  /api/garden/view?id=1              一块园地、一起写的人和全部条目
//   POST /api/garden/save {id?, parent?, kind, title, intro, public}   带 parent 是在那块园地里开小园地
//   POST /api/garden/delete {id}
//   POST /api/garden/item {garden, id?, title, body, date, lat, lon, done, date_type?, lunar?}
//        纪念日园地：date_type 是 anniversary 纪念日 / birthday 生日，lunar 为真按农历过（完整日期存阳历，只记月日存所选历法的 --MM-DD）
//   POST /api/garden/cycle/day、/cycle/remind     经期记录，见 cycle.js
//   POST /api/garden/remind {item, days}    给纪念日园地的一条设邮件提醒：days 是提醒日列表，比如 [0, 3, 7]（0 是当天），空的就取消
//   POST /api/garden/item/delete {id}
//   POST /api/garden/invite {id, name}      主人按昵称邀请
//   POST /api/garden/answer {id, accept}    受邀的人答应或拒绝
//   POST /api/garden/remove {id, name?}     主人请人离开；不带 name 是自己退出
//   GET  /api/garden/geo?q=地名             搜城市或地点，给旅行地图用（转发 OpenStreetMap Nominatim）
import Lunar from '../../server/lunar.js';
import { setReminder } from './dates.js';
import { cycleData, cycleRoute } from './cycle.js';
import { memberLevel, checkImages, linkImages, dropImages } from './images.js';
import { ApiError, overLimit } from './accounts.js';
import { isAdmin, validDate } from './life.js';

export const KINDS = ['wish', 'travel', 'guide', 'dates', 'notes', 'cycle']; // cycle 经期记录：只有主人能看，见 cycle.js
const TITLE_MAX = 40;
const INTRO_MAX = 300;
const ITEM_TITLE_MAX = 100;
const ITEM_BODY_MAX = 5000;
const NOTE_BODY_MAX = 20000; // 「其他」园地写的是文章，可以长一些
const GARDENS_MAX = 20; // 每人最多开几块最外面的园地
const ALL_GARDENS_MAX = 200; // 连小园地在内，每人名下最多几块
const DEPTH_MAX = 3; // 园中园最多几层
const CHILDREN_MAX = 30; // 一块园地里最多几块小园地
const MEMBERS_MAX = 9; // 除了主人，最多几人一起写（含没答应的）
const ITEMS_MAX = 300;
// 地点搜索：经服务器转发，用户的 IP 不会发给 OpenStreetMap；同样的搜索缓存一周，按它的使用规定不多打扰
const GEO_URL = 'https://nominatim.openstreetmap.org/search';
const GEO_AGENT = 'gamesyuan-travel-map/1.0 (+https://yuanens.com/)';
const GEO_PER_HOUR = 60;
const GEO_CACHE_SECONDS = 7 * 86400;

const SUMMARY = `g.id, g.kind, g.title, g.public, u.name AS owner,
  (SELECT COUNT(*) FROM garden_items WHERE garden_id = g.id) AS items,
  (SELECT COUNT(*) FROM garden_members WHERE garden_id = g.id AND joined = 1) AS members,
  (SELECT COUNT(*) FROM gardens WHERE parent_id = g.id) AS children`;
// 一块园地和它下面所有的小园地
const TREE = `WITH RECURSIVE tree(id) AS (
  SELECT id FROM gardens WHERE id = ? UNION ALL SELECT g.id FROM gardens g JOIN tree t ON g.parent_id = t.id)`;
const WITH_OWNER = 'FROM gardens g JOIN users u ON u.id = g.owner_id';

function text(value, max, label, required = false) {
  const result = String(value ?? '').trim();
  if (required && !result) throw new ApiError(400, `${label}不能为空`);
  if ([...result].length > max) throw new ApiError(400, `${label}最多 ${max} 个字`);
  return result;
}

// 我在这块园地里的身份：owner 主人、member 一起写、invited 收到邀请还没答应、none 路人。
// 小园地往上找到最外面那块（root），身份和公开与否都看它；path 是从最外面到上一层的园地
export async function openGarden(env, id, user) {
  return open(env, id, user);
}

async function open(env, id, user) {
  const garden = await env.DB.prepare(`SELECT g.*, u.name AS owner ${WITH_OWNER} WHERE g.id = ?`).bind(Number(id) || 0).first();
  if (!garden) throw new ApiError(404, '这块园地不存在');
  const path = [];
  let root = garden;
  while (root.parent_id && path.length < DEPTH_MAX) {
    const parent = await env.DB.prepare('SELECT id, parent_id, owner_id, kind, title, public FROM gardens WHERE id = ?')
      .bind(root.parent_id).first();
    if (!parent) throw new ApiError(404, '这块园地不存在');
    path.unshift({ id: parent.id, title: parent.title, kind: parent.kind });
    root = parent;
  }
  let role = 'none';
  if (user && root.owner_id === user.id) role = 'owner';
  else if (user) {
    const member = await env.DB.prepare('SELECT joined FROM garden_members WHERE garden_id = ? AND user_id = ?')
      .bind(root.id, user.id).first();
    if (member) role = member.joined ? 'member' : 'invited';
  }
  if (role === 'none' && !root.public) throw new ApiError(404, '这块园地不存在');
  return { garden, root, role, path };
}

function needWriter(role) {
  if (role !== 'owner' && role !== 'member') throw new ApiError(403, '只有一起写的人才能改');
}

function needOwner(role) {
  if (role !== 'owner') throw new ApiError(403, '只有园地的主人能这样做');
}

async function touch(env, id) {
  await env.DB.prepare('UPDATE gardens SET updated_at = ? WHERE id = ?').bind(Date.now(), id).run();
}

async function list(env, user, author) {
  if (author) {
    const { results } = await env.DB.prepare(
      `SELECT ${SUMMARY} ${WITH_OWNER} WHERE u.name = ? AND g.public = 1 AND g.parent_id IS NULL ORDER BY g.updated_at DESC`
    ).bind(author).all();
    return { list: results };
  }
  const [mine, invites] = await Promise.all([
    env.DB.prepare(
      `SELECT ${SUMMARY}, g.owner_id = ?1 AS owned ${WITH_OWNER}
       WHERE g.parent_id IS NULL
         AND (g.owner_id = ?1 OR g.id IN (SELECT garden_id FROM garden_members WHERE user_id = ?1 AND joined = 1))
       ORDER BY g.updated_at DESC`
    ).bind(user.id).all(),
    env.DB.prepare(
      `SELECT ${SUMMARY} ${WITH_OWNER}
       WHERE g.id IN (SELECT garden_id FROM garden_members WHERE user_id = ? AND joined = 0)
       ORDER BY g.updated_at DESC`
    ).bind(user.id).all(),
  ]);
  return { list: mine.results, invites: invites.results };
}

async function view(env, id, user) {
  const { garden, root, role, path } = await open(env, id, user);
  const insider = role !== 'none';
  const [members, items, children] = await Promise.all([
    env.DB.prepare(
      `SELECT u.name, m.joined FROM garden_members m JOIN users u ON u.id = m.user_id
       WHERE m.garden_id = ? ${insider ? '' : 'AND m.joined = 1'} ORDER BY m.created_at`
    ).bind(root.id).all(),
    env.DB.prepare(
      `SELECT i.id, i.title, i.body, i.date, i.lat, i.lon, i.done, i.updated_at, i.date_type, i.lunar, i.stop_info,
         COALESCE(u.name, '') AS author, i.author_id = ? AS mine,
         (SELECT group_concat(r.days) FROM date_reminders r WHERE r.item_id = i.id AND r.user_id = ?) AS remind
       FROM garden_items i LEFT JOIN users u ON u.id = i.author_id
       WHERE i.garden_id = ? ORDER BY i.date, i.id LIMIT ?`
    ).bind(user ? user.id : -1, user ? user.id : -1, garden.id, ITEMS_MAX).all(),
    env.DB.prepare(`SELECT ${SUMMARY} ${WITH_OWNER} WHERE g.parent_id = ? ORDER BY g.created_at, g.id`).bind(garden.id).all(),
  ]);
  return {
    garden: {
      id: garden.id, kind: garden.kind, title: garden.title, intro: garden.intro, itinerary: JSON.parse(garden.itinerary || "null"),
      public: root.public, owner: garden.owner, role,
      root: root.id, depth: path.length + 1, canNest: garden.kind !== 'cycle' && path.length + 1 < DEPTH_MAX,
      // 开这块小园地的人也能删它
      created: !!(user && garden.parent_id && garden.created_by === user.id),
    },
    path,
    members: members.results,
    // 我设的提醒日：[0, 3, 7] 这样，没设是 null
    items: items.results.map(item => ({
      ...item, stop: JSON.parse(item.stop_info || 'null'), stop_info: undefined, remind: item.remind === null || item.remind === undefined ? null : String(item.remind).split(',').map(Number).sort((a, b) => a - b),
    })),
    children: children.results,
    cycle: await cycleData(env, garden, role),
  };
}

async function save(env, body, user) {
  const title = text(body.title, TITLE_MAX, '名字', true);
  const intro = text(body.intro, INTRO_MAX, '介绍');
  let pub = body.public ? 1 : 0;
  const now = Date.now();
  if (body.id) {
    const { garden, role } = await open(env, body.id, user);
    if (garden.parent_id) {
      // 小园地：一起写的人都能改名字和介绍；公开与否跟着最外面那块
      needWriter(role);
      await env.DB.prepare('UPDATE gardens SET title = ?, intro = ?, updated_at = ? WHERE id = ?')
        .bind(title, intro, now, garden.id).run();
    } else {
      needOwner(role);
      if (garden.kind === 'cycle') pub = 0; // 经期记录永远不公开
      await env.DB.prepare('UPDATE gardens SET title = ?, intro = ?, public = ?, updated_at = ? WHERE id = ?')
        .bind(title, intro, pub, now, garden.id).run();
    }
    return { id: garden.id };
  }
  if (!KINDS.includes(body.kind)) throw new ApiError(400, '不认识的园地种类');
  if (body.kind === 'cycle') {
    if (body.parent) throw new ApiError(400, '经期记录只能单独开一块，不能放在别的园地里');
    pub = 0;
  }
  let ownerId = user.id;
  let parentId = null;
  if (body.parent) {
    const { garden: parent, root, role, path } = await open(env, body.parent, user);
    needWriter(role);
    if (parent.kind === 'cycle') throw new ApiError(400, '经期记录里不能再开小园地');
    if (path.length + 1 >= DEPTH_MAX) throw new ApiError(400, `园中园最多 ${DEPTH_MAX} 层`);
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM gardens WHERE parent_id = ?').bind(parent.id).first();
    if (n >= CHILDREN_MAX) throw new ApiError(400, `一块园地里最多开 ${CHILDREN_MAX} 块小园地`);
    ownerId = root.owner_id;
    parentId = parent.id;
  } else {
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM gardens WHERE owner_id = ? AND parent_id IS NULL')
      .bind(user.id).first();
    if (n >= GARDENS_MAX) throw new ApiError(400, `每人最多开 ${GARDENS_MAX} 块园地`);
  }
  const { n: all } = await env.DB.prepare('SELECT COUNT(*) AS n FROM gardens WHERE owner_id = ?').bind(ownerId).first();
  if (all >= ALL_GARDENS_MAX) throw new ApiError(400, `连小园地在内，最多 ${ALL_GARDENS_MAX} 块`);
  const row = await env.DB.prepare(
    `INSERT INTO gardens (owner_id, parent_id, created_by, kind, title, intro, public, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  ).bind(ownerId, parentId, user.id, body.kind, title, intro, parentId ? 0 : pub, now, now).first();
  if (parentId) await touch(env, parentId);
  return { id: row.id };
}

export function deleteGardens(env, where, value) {
  const ids = `SELECT id FROM gardens WHERE ${where}`;
  return [
    // 注销账号时：纪念日提醒、经期记录也一起删
    env.DB.prepare(`DELETE FROM date_reminders WHERE item_id IN (SELECT id FROM garden_items WHERE garden_id IN (${ids}))`).bind(value),
    env.DB.prepare(`DELETE FROM cycle_days WHERE garden_id IN (${ids})`).bind(value),
    env.DB.prepare(`DELETE FROM cycle_reminders WHERE garden_id IN (${ids})`).bind(value),
    env.DB.prepare(`DELETE FROM garden_items WHERE garden_id IN (${ids})`).bind(value),
    env.DB.prepare(`DELETE FROM garden_members WHERE garden_id IN (${ids})`).bind(value),
    env.DB.prepare(`DELETE FROM gardens WHERE ${where}`).bind(value),
  ];
}

// 删一块园地，连同里面的小园地和条目
function deleteTree(env, id) {
  return [
    env.DB.prepare(`${TREE} DELETE FROM date_reminders WHERE item_id IN (SELECT id FROM garden_items WHERE garden_id IN (SELECT id FROM tree))`).bind(id),
    env.DB.prepare(`${TREE} DELETE FROM cycle_days WHERE garden_id IN (SELECT id FROM tree)`).bind(id),
    env.DB.prepare(`${TREE} DELETE FROM cycle_reminders WHERE garden_id IN (SELECT id FROM tree)`).bind(id),
    env.DB.prepare(`${TREE} DELETE FROM garden_items WHERE garden_id IN (SELECT id FROM tree)`).bind(id),
    env.DB.prepare(`${TREE} DELETE FROM garden_members WHERE garden_id IN (SELECT id FROM tree)`).bind(id),
    env.DB.prepare(`${TREE} DELETE FROM gardens WHERE id IN (SELECT id FROM tree)`).bind(id),
  ];
}

async function remove(env, id, user) {
  const { garden, root, role } = await open(env, id, user);
  // 主人都能删；开小园地的人能删自己开的；园主可以删掉公开的、不合适的园地
  const creator = garden.parent_id && garden.created_by === user.id && role === 'member';
  if (role !== 'owner' && !creator && !(root.public && await isAdmin(env, user))) needOwner(role);
  await env.DB.batch(deleteTree(env, garden.id));
  if (garden.parent_id) await touch(env, garden.parent_id);
  return { ok: true };
}

async function saveItem(env, body, user) {
  const { garden, role } = await open(env, body.garden, user);
  needWriter(role);
  const title = text(body.title, ITEM_TITLE_MAX, '标题', true);
  const note = text(body.body, garden.kind === 'notes' ? NOTE_BODY_MAX : ITEM_BODY_MAX, '内容');
  const date = String(body.date || '');
  if (date && !validDate(date) && !(garden.kind === 'dates' && Lunar.monthDay(date, body.lunar))) throw new ApiError(400, '日期不对');
  if (garden.kind === 'dates' && !date) throw new ApiError(400, '纪念日要填日期');
  let lat = null, lon = null;
  if (garden.kind === 'travel' || garden.kind === 'guide') {
    lat = Number(body.lat);
    lon = Number(body.lon);
    if (body.lat === null || body.lat === undefined || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) {
      throw new ApiError(400, '在地图上点一下，选出这个地方');
    }
    const scale = garden.kind === 'guide' ? 100000 : 100;
    lat = Math.round(lat * scale) / scale;
    lon = Math.round(lon * scale) / scale;
  }
  let stop = null;
  if (garden.kind === 'guide' && body.stop) {
    const {day, order, time = '', duration = '', cost = ''} = body.stop;
    if (!Number.isInteger(day) || day < 0 || day > 60 || !Number.isInteger(order) || order < 1 || order > 999 ||
        typeof time !== 'string' || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) throw new ApiError(400, '请检查行程天数、顺序和时间');
    stop = JSON.stringify({day, order, time, duration:text(duration,40,'时长'), cost:text(cost,40,'费用')});
  }
  const done = garden.kind === 'wish' && body.done ? 1 : 0;
  // 纪念日园地：这一条是纪念日还是生日、按不按农历过（农历的 date 存当初那天的阳历日期）
  const dateType = garden.kind === 'dates' && body.date_type === 'birthday' ? 'birthday' : 'anniversary';
  const lunar = garden.kind === 'dates' && body.lunar ? 1 : 0;
  const now = Date.now();
  // 图片张数按保存的人的会员等级算
  const old = body.id
    ? await env.DB.prepare('SELECT body, lat, lon FROM garden_items WHERE id = ? AND garden_id = ?').bind(body.id, garden.id).first()
    : null;
  // 仅编辑说明时保留导入路线的原始坐标，新选点仍按旅行地图的精度保存。
  if (garden.kind === 'travel' && old && old.lat === body.lat && old.lon === body.lon) {
    lat = old.lat;
    lon = old.lon;
  }
  checkImages(await memberLevel(env, user, await isAdmin(env, user)), old ? old.body : '', note);

  let row;
  if (body.id) {
    row = await env.DB.prepare(
      `UPDATE garden_items SET title = ?, body = ?, date = ?, lat = ?, lon = ?, done = ?, date_type = ?, lunar = ?, stop_info = COALESCE(?, stop_info), updated_at = ?
       WHERE id = ? AND garden_id = ? RETURNING id`
    ).bind(title, note, date, lat, lon, done, dateType, lunar, stop, now, body.id, garden.id).first();
    if (!row) throw new ApiError(404, '这一条不存在');
  } else {
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM garden_items WHERE garden_id = ?').bind(garden.id).first();
    if (n >= ITEMS_MAX) throw new ApiError(400, `一块园地最多 ${ITEMS_MAX} 条`);
    row = await env.DB.prepare(
      `INSERT INTO garden_items (garden_id, author_id, title, body, date, lat, lon, done, date_type, lunar, stop_info, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
    ).bind(garden.id, user.id, title, note, date, lat, lon, done, dateType, lunar, stop, now, now).first();
  }
  await linkImages(env, 'item', row.id, note);
  await touch(env, garden.id);
  return { id: row.id };
}

async function removeItem(env, id, user) {
  const item = await env.DB.prepare('SELECT garden_id, author_id FROM garden_items WHERE id = ?').bind(Number(id) || 0).first();
  if (!item) return { ok: true };
  const { role } = await open(env, item.garden_id, user);
  needWriter(role);
  // 一起写的人能改任何一条，但只能删自己写的；主人都能删
  if (role !== 'owner' && item.author_id !== user.id) throw new ApiError(403, '只能删自己写的，或者请主人删');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM date_reminders WHERE item_id = ?').bind(id),
    env.DB.prepare('DELETE FROM garden_items WHERE id = ?').bind(id),
  ]);
  await dropImages(env, 'item', Number(id));
  await touch(env, item.garden_id);
  return { ok: true };
}

// 一起写的人记在最外面那块园地上，小园地跟着它
async function invite(env, body, user) {
  const { root: garden, role } = await open(env, body.id, user);
  needOwner(role);
  if (garden.kind === 'cycle') throw new ApiError(400, '经期记录只有你自己能看，不能邀请别人');
  const name = String(body.name || '').trim();
  const guest = await env.DB.prepare('SELECT id, email FROM users WHERE name = ?').bind(name).first();
  if (!guest) throw new ApiError(404, '没有这个昵称的账号');
  if (guest.id === user.id) throw new ApiError(400, '不用邀请自己');
  if (!guest.email) throw new ApiError(400, '对方是游客账号，要先用邮箱或 Google 登录');
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM garden_members WHERE garden_id = ?').bind(garden.id).first();
  if (n >= MEMBERS_MAX) throw new ApiError(400, `最多邀请 ${MEMBERS_MAX} 人一起写`);
  await env.DB.prepare('INSERT OR IGNORE INTO garden_members (garden_id, user_id, joined, created_at) VALUES (?, ?, 0, ?)')
    .bind(garden.id, guest.id, Date.now()).run();
  return { ok: true };
}

async function answer(env, body, user) {
  const { root: garden, role } = await open(env, body.id, user);
  if (role !== 'invited') throw new ApiError(400, '没有这个邀请');
  if (body.accept) {
    await env.DB.prepare('UPDATE garden_members SET joined = 1 WHERE garden_id = ? AND user_id = ?').bind(garden.id, user.id).run();
  } else {
    await env.DB.prepare('DELETE FROM garden_members WHERE garden_id = ? AND user_id = ?').bind(garden.id, user.id).run();
  }
  return { ok: true };
}

async function removeMember(env, body, user) {
  const { root: garden, role } = await open(env, body.id, user);
  if (!body.name || body.name === user.name) {
    if (role === 'owner') throw new ApiError(400, '主人不能退出，可以删掉整块园地');
    if (role === 'none') throw new ApiError(400, '你不在这块园地里');
    await env.DB.prepare('DELETE FROM garden_members WHERE garden_id = ? AND user_id = ?').bind(garden.id, user.id).run();
    return { ok: true };
  }
  needOwner(role);
  await env.DB.prepare(
    'DELETE FROM garden_members WHERE garden_id = ? AND user_id = (SELECT id FROM users WHERE name = ?)'
  ).bind(garden.id, String(body.name)).run();
  return { ok: true };
}

async function geocode(env, url, user) {
  const q = String(url.searchParams.get('q') || '').trim();
  if (!q) throw new ApiError(400, '输入城市或地点的名字');
  if ([...q].length > 60) throw new ApiError(400, '地名太长了');
  if (await overLimit(env, `geo:${user.id}`, GEO_PER_HOUR, 3600000)) throw new ApiError(429, '搜得太频繁了，过一会儿再试');
  const target = `${GEO_URL}?${new URLSearchParams({ q, format: 'jsonv2', limit: '6', 'accept-language': 'zh-CN,zh,en' })}`;
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  let res = cache && await cache.match(target);
  if (!res) {
    const fresh = await fetch(target, { headers: { 'User-Agent': GEO_AGENT, Referer: 'https://yuanens.com/' } });
    if (!fresh.ok) throw new ApiError(502, '地点搜索暂时用不了，可以先在地图上点');
    res = new Response(await fresh.text(), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${GEO_CACHE_SECONDS}` } });
    if (cache) await cache.put(target, res.clone());
  }
  const places = await res.json();
  const scale = url.searchParams.get('guide') === '1' ? 100000 : 100;
  return {
    list: places.map(place => ({
      name: place.name || place.display_name.split(',')[0],
      label: place.display_name,
      lat: Math.round(Number(place.lat) * scale) / scale,
      lon: Math.round(Number(place.lon) * scale) / scale,
    })),
  };
}

export async function gardenRoute(env, key, url, body, user) {
  const writer = () => {
    if (!user) throw new ApiError(401, '请先登录');
    if (!user.email) throw new ApiError(403, '游客账号没有私人园，请用邮箱或 Google 登录');
  };
  switch (key) {
    case 'GET /api/garden/list': {
      const author = url.searchParams.get('author');
      if (!author) writer();
      return list(env, user, author);
    }
    case 'GET /api/garden/view':
      return view(env, url.searchParams.get('id'), user);
  }
  writer();
  switch (key) {
    case 'POST /api/garden/reorder': {
      const { garden, role } = await open(env, body.garden, user);
      needWriter(role);
      const {ids,day} = body;
      if (garden.kind !== 'guide' || !Number.isInteger(day) || !Array.isArray(ids) ||
          !ids.length || ids.length > ITEMS_MAX || !ids.every(Number.isInteger) || new Set(ids).size !== ids.length)
        throw new ApiError(400, '行程顺序无效');
      const result = await env.DB.prepare(`
        WITH positions AS (SELECT value AS id, key+1 AS seq FROM json_each(?1))
        UPDATE garden_items SET stop_info=json_set(stop_info,'$.order',(SELECT seq FROM positions WHERE id=garden_items.id))
        WHERE garden_id=?2 AND json_extract(stop_info,'$.day')=?3 AND id IN (SELECT id FROM positions)
          AND (SELECT count(*) FROM garden_items WHERE garden_id=?2 AND json_extract(stop_info,'$.day')=?3 AND id IN (SELECT id FROM positions))=?4
      `).bind(JSON.stringify(ids),garden.id,day,ids.length).run();
      if (result.meta.changes!==ids.length) throw new ApiError(409, '行程已变化，请刷新后重试');
      return {ok:true};
    }
    case 'POST /api/garden/itinerary': {
      const { garden, role } = await open(env, body.garden, user);
      needWriter(role);
      if (garden.kind !== 'guide' || !Array.isArray(body.days) || !body.days.length || body.days.length > 60)
        throw new ApiError(400, '攻略支持 1 至 60 天');
      const days = body.days.map(d => {
        if (!/^#[a-f0-9]{6}$/i.test(d.color)) throw new ApiError(400, '颜色无效');
        return {name:text(d.name,30,'行程名'), color:d.color};
      });
      const city = text(body.city,40,'目的地');
      let center = null;
      if (body.center && body.center.length === 2 && Array.isArray(body.center) && body.center.every(Number.isFinite)
          && Math.abs(body.center[0]) <= 85 && Math.abs(body.center[1]) <= 180) center = body.center;
      await env.DB.prepare('UPDATE gardens SET itinerary=?, updated_at=? WHERE id=?')
        .bind(JSON.stringify({city,days,center}),Date.now(),garden.id).run();
      return {ok:true};
    }
    case 'GET /api/garden/maps': {
      // 沿用最外层的成员权限和可见性，列出可写的旅行地图（含小园地）。
      const { results } = await env.DB.prepare(`
        WITH RECURSIVE destinations(id, kind, path, public, owner, shared) AS (
          SELECT g.id, g.kind, g.title, g.public, u.name,
            EXISTS(SELECT 1 FROM garden_members m WHERE m.garden_id=g.id AND m.joined=1)
          FROM gardens g JOIN users u ON g.owner_id=u.id
          WHERE g.parent_id IS NULL AND (g.owner_id=?1 OR g.id IN
            (SELECT garden_id FROM garden_members WHERE user_id=?1 AND joined=1))
          UNION ALL
          SELECT g.id, g.kind, d.path || ' / ' || g.title, d.public, d.owner, d.shared
          FROM gardens g JOIN destinations d ON g.parent_id=d.id
        ) SELECT * FROM destinations WHERE kind='travel' ORDER BY path`).bind(user.id).all();
      return { list: results };
    }
    case 'GET /api/garden/geo':
      return geocode(env, url, user);
    case 'POST /api/garden/save':
      return save(env, body, user);
    case 'POST /api/garden/delete':
      return remove(env, body.id, user);
    case 'POST /api/garden/item':
      return saveItem(env, body, user);
    case 'POST /api/garden/item/delete':
      return removeItem(env, body.id, user);
    case 'POST /api/garden/invite':
      return invite(env, body, user);
    case 'POST /api/garden/answer':
      return answer(env, body, user);
    case 'POST /api/garden/remove':
      return removeMember(env, body, user);
    case 'POST /api/garden/remind':
      return setReminder(env, body, user);
    case 'POST /api/garden/cycle/day':
    case 'POST /api/garden/cycle/remind':
      return cycleRoute(env, key, body, user);
  }
  throw new ApiError(404, '接口不存在');
}
