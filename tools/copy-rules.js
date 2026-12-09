// 把网页新棋的规则（server/rules/）和农历换算（server/lunar.js）复制到网站仓库，服务器和网页用同一份。
// 用法：node tools/copy-rules.js [网站仓库目录，默认 ../yuanEnS.github.io]
const fs = require('fs');
const path = require('path');

const from = path.join(__dirname, '..', 'server', 'rules');
const site = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'yuanEnS.github.io'));
const to = path.join(site, 'games', 'rules');
fs.mkdirSync(to, { recursive: true });
for (const name of fs.readdirSync(from).filter(n => n.endsWith('.js'))) {
  fs.copyFileSync(path.join(from, name), path.join(to, name));
  console.log(`已复制 ${name} → ${path.relative(process.cwd(), path.join(to, name))}`);
}
// 音效：小游戏和网页游戏共用（网页上是 /games/kit/sound.js）
fs.copyFileSync(path.join(__dirname, '..', 'minigame', 'js', 'sound.js'), path.join(site, 'games', 'kit', 'sound.js'));
console.log(`已复制 sound.js → ${path.relative(process.cwd(), path.join(site, 'games', 'kit', 'sound.js'))}`);
// 农历换算（纪念日、生日）：网页 life/lunar.js 和 Worker 的提醒共用
fs.copyFileSync(path.join(__dirname, '..', 'server', 'lunar.js'), path.join(site, 'life', 'lunar.js'));
console.log(`已复制 lunar.js → ${path.relative(process.cwd(), path.join(site, 'life', 'lunar.js'))}`);
// 经期记录的预测：网页 life/cycle.js 和 Worker 的提醒共用
fs.copyFileSync(path.join(__dirname, '..', 'server', 'cycle.js'), path.join(site, 'life', 'cycle.js'));
console.log(`已复制 cycle.js → ${path.relative(process.cwd(), path.join(site, 'life', 'cycle.js'))}`);
