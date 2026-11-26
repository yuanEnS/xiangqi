// 生活园的图片：存在 Cloudflare R2（wrangler.toml 的 IMAGES），地址是 https://api.yuanens.com/img/<key>。
// 会员才能传图：初级会员一篇文章（或园地里的一条）最多 1 张，高级会员最多 9 张。园主自动是高级会员，
// 其他人由园主在写文章页面下面的「会员」里开通。
//   POST /api/life/image   请求体就是图片本身（网页先压缩成 JPEG），返回 { url }
//   GET  /img/u12/xxxx.jpg  看图
// 图片记在 images 表：kind/ref_id 是用到它的文章（post）或园地条目（item）。传了没用上的、
// 从文章里删掉的，orphan_at 记下时间，每天的定时任务把放了一天以上的删掉。
import { ApiError, overLimit } from './accounts.js';

export const IMAGE_LIMIT = [0, 1, 9]; // 按会员等级：0 不是会员、1 初级、2 高级
export const LEVEL_NAME = ['普通账号', '初级会员', '高级会员'];
const MAX_BYTES = 3 * 1024 * 1024; // 网页会压缩到 1 MB 左右，这里留些余量
const UPLOADS_PER_DAY = [0, 20, 100];
const UNUSED_MAX = 30; // 传了还没用上的最多几张，防止拿来当图床
const ORPHAN_MS = 86400000;
const KEY = /^u\d+\/[0-9a-f]{24}\.(jpg|png|webp)$/;
const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

// 园主（LIFE_ADMIN_EMAIL_HASH 对应的账号）自动是高级会员
export async function memberLevel(env, user, admin) {
  if (!user || !user.email) return 0;
  if (admin) return 2;
  const row = await env.DB.prepare('SELECT member FROM users WHERE id = ?').bind(user.id).first();
  return row ? Math.max(0, Math.min(2, row.member || 0)) : 0;
}

// 正文里用到的本站图片（去重）
export function imageKeys(text) {
  const keys = new Set();
  for (const m of String(text || '').matchAll(/\/img\/(u\d+\/[0-9a-f]{24}\.(?:jpg|png|webp))\b/g)) keys.add(m[1]);
  return [...keys];
}

// 保存前检查张数。原来就超过（比如会员降级了）的旧文章，只要没有多加图，照样能改字
export function checkImages(level, oldText, newText) {
  const limit = IMAGE_LIMIT[level];
  const now = imageKeys(newText).length;
  if (now <= limit || now <= imageKeys(oldText).length) return;
  if (!limit) throw new ApiError(403, '会员才能在文章里放上传的图片');
  throw new ApiError(400, `${LEVEL_NAME[level]}一篇最多放 ${limit} 张图片，现在有 ${now} 张`);
}

// 保存后把正文里的图片记到这篇（这一条）名下；去掉的图片等定时任务清理
export async function linkImages(env, kind, refId, text) {
  const keys = imageKeys(text);
  const now = Date.now();
  const marks = keys.map(() => '?').join(',');
  const statements = [
    env.DB.prepare(
      `UPDATE images SET kind = NULL, ref_id = NULL, orphan_at = ? WHERE kind = ? AND ref_id = ?${keys.length ? ` AND key NOT IN (${marks})` : ''}`
    ).bind(now, kind, refId, ...keys),
  ];
  if (keys.length) {
    statements.push(env.DB.prepare(
      `UPDATE images SET kind = ?, ref_id = ?, orphan_at = NULL WHERE kind IS NULL AND key IN (${marks})`
    ).bind(kind, refId, ...keys));
  }
  await env.DB.batch(statements);
}

async function removeKeys(env, keys) {
  for (let i = 0; i < keys.length; i += 500) {
    const part = keys.slice(i, i + 500);
    if (env.IMAGES) await env.IMAGES.delete(part);
    await env.DB.prepare(`DELETE FROM images WHERE key IN (${part.map(() => '?').join(',')})`).bind(...part).run();
  }
}

// 同一张图可能被复制到别的文章、条目里：还有地方用着的，记到那里名下，没人用的才删
async function release(env, keys) {
  const unused = [];
  for (const key of keys) {
    const like = `%/img/${key}%`;
    const post = await env.DB.prepare('SELECT id FROM posts WHERE body LIKE ? LIMIT 1').bind(like).first();
    const item = post ? null : await env.DB.prepare('SELECT id FROM garden_items WHERE body LIKE ? LIMIT 1').bind(like).first();
    if (post || item) {
      await env.DB.prepare('UPDATE images SET kind = ?, ref_id = ?, orphan_at = NULL WHERE key = ?')
        .bind(post ? 'post' : 'item', (post || item).id, key).run();
    } else {
      unused.push(key);
    }
  }
  await removeKeys(env, unused);
  return unused.length;
}

// 文章、条目删掉时，它的图片马上删
export async function dropImages(env, kind, refId) {
  const { results } = await env.DB.prepare('SELECT key FROM images WHERE kind = ? AND ref_id = ?').bind(kind, refId).all();
  await release(env, results.map(r => r.key));
}

// 注销账号：自己传的图全部删掉
export async function dropUserImages(env, userId) {
  const { results } = await env.DB.prepare('SELECT key FROM images WHERE user_id = ?').bind(userId).all();
  await removeKeys(env, results.map(r => r.key));
}

// 每天的定时任务：文章、条目已经不在了的图片（比如整块园地删掉了）也算没用上；没用上满一天的删掉
export async function cleanImages(env, now = Date.now()) {
  const gone = now - ORPHAN_MS - 1; // 文章、条目已经删了的，这次就清理，不用再等一天
  await env.DB.batch([
    env.DB.prepare(`UPDATE images SET kind = NULL, ref_id = NULL, orphan_at = ?
      WHERE kind = 'post' AND ref_id NOT IN (SELECT id FROM posts)`).bind(gone),
    env.DB.prepare(`UPDATE images SET kind = NULL, ref_id = NULL, orphan_at = ?
      WHERE kind = 'item' AND ref_id NOT IN (SELECT id FROM garden_items)`).bind(gone),
  ]);
  const { results } = await env.DB.prepare('SELECT key FROM images WHERE kind IS NULL AND orphan_at < ? LIMIT 200')
    .bind(now - ORPHAN_MS).all();
  return release(env, results.map(r => r.key));
}

function sniff(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  const ascii = (from, to) => String.fromCharCode(...bytes.slice(from, to));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  return null;
}

export async function uploadImage(request, env, user, admin) {
  if (!env.IMAGES) throw new ApiError(503, '图片存储还没开通');
  const level = await memberLevel(env, user, admin);
  if (!level) throw new ApiError(403, '会员才能上传图片');
  if (Number(request.headers.get('Content-Length') || 0) > MAX_BYTES) throw new ApiError(413, '图片太大了');
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) throw new ApiError(400, '没有收到图片');
  if (bytes.length > MAX_BYTES) throw new ApiError(413, '图片太大了');
  const ext = sniff(bytes);
  if (!ext) throw new ApiError(400, '只能上传 JPEG、PNG、WebP 图片');
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM images WHERE user_id = ? AND kind IS NULL').bind(user.id).first();
  if (n >= UNUSED_MAX) throw new ApiError(429, '传了太多还没用上的图片，先保存文章，明天再传');
  if (await overLimit(env, `img:${user.id}`, UPLOADS_PER_DAY[level], ORPHAN_MS)) {
    throw new ApiError(429, `今天传的图片太多了（${LEVEL_NAME[level]}每天最多 ${UPLOADS_PER_DAY[level]} 张）`);
  }
  const random = [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
  const key = `u${user.id}/${random}.${ext}`;
  await env.IMAGES.put(key, bytes, { httpMetadata: { contentType: TYPES[ext] } });
  await env.DB.prepare('INSERT INTO images (key, user_id, size, created_at, orphan_at) VALUES (?, ?, ?, ?, ?)')
    .bind(key, user.id, bytes.length, Date.now(), Date.now()).run();
  // 本地测试时 package.json 把 IMAGE_BASE 设成 http://127.0.0.1:8787
  return { url: `${env.IMAGE_BASE || 'https://api.yuanens.com'}/img/${key}` };
}

// 地址里有随机数，猜不到；不公开的文章里的图片，知道地址的人也能看到
export async function serveImage(env, key) {
  const object = KEY.test(key) && env.IMAGES ? await env.IMAGES.get(key) : null;
  if (!object) return new Response('没有这张图片', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(object.body, {
    headers: {
      'content-type': TYPES[key.split('.').pop()],
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
      ETag: object.httpEtag,
    },
  });
}

// 园主管会员：GET /api/life/members 列出会员；POST /api/life/member {name, level}
export async function listMembers(env) {
  const { results } = await env.DB.prepare(
    'SELECT name, member AS level FROM users WHERE member > 0 ORDER BY member DESC, name LIMIT 500'
  ).all();
  return { list: results };
}

export async function setMember(env, body) {
  const name = String(body.name || '').trim();
  const level = Number(body.level);
  if (![0, 1, 2].includes(level)) throw new ApiError(400, '会员等级不对');
  const row = await env.DB.prepare('SELECT id, email FROM users WHERE name = ?').bind(name).first();
  if (!row) throw new ApiError(404, '没有这个昵称');
  if (!row.email) throw new ApiError(400, '游客账号不能开会员');
  await env.DB.prepare('UPDATE users SET member = ? WHERE id = ?').bind(level, row.id).run();
  return listMembers(env);
}
