// 动物世界的服务器：每个区域（生境-大洲，比如 sav-af 非洲的热带稀树草原）一个 Durable Object，
// 区域里的玩家和电脑动物都在它的内存里，模拟规则在 server/rules/animals.js（网页单机版用的是同一份）。
//
// 免费套餐按请求数计费（收到的 WebSocket 消息 20 条算一次），所以：
//   - 网页只在操作变了时发消息，这里每个连接每秒最多收 8 条；
//   - 没人连着的时候不跑模拟（不用 alarm，alarm 也算请求），世界留在内存里，对象被回收了就重新开始。
import { DurableObject } from 'cloudflare:workers';
import animals from '../../server/rules/animals.js';

const { World, parseRegion, poolFor, TICK } = animals;
const MAX_PLAYERS = 40;

export class WorldObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.world = null;
    this.clients = new Map(); // pid → { socket, budget }
    this.timer = null;
    this.nextPid = 1;
  }

  start() {
    if (this.timer) return;
    this.last = Date.now();
    this.timer = setInterval(() => this.tick(), TICK * 1000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  tick() {
    // 定时器有时会晚，按实际过去的时间补步，但一次最多补 2 秒
    const now = Date.now();
    let behind = Math.min(2, (now - this.last) / 1000);
    this.last = now;
    while (behind >= TICK * 0.5) {
      this.world.step(TICK);
      behind -= TICK;
    }
    for (const [pid, client] of this.clients) {
      client.budget = Math.min(8, client.budget + 8 * TICK);
      const snap = this.world.snapshot(pid);
      if (snap) this.send(client, snap);
    }
  }

  send(client, msg) {
    try {
      client.socket.send(JSON.stringify(msg));
    } catch (e) {
      // 连接已经断开
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const region = url.searchParams.get('region');
    if (!parseRegion(region) || !poolFor(region).length) return new Response('没有这个区域', { status: 400 });
    if (this.clients.size >= MAX_PLAYERS) return new Response('这个区域人满了', { status: 503 });
    if (!this.world) this.world = new World(region);

    const [clientSocket, socket] = Object.values(new WebSocketPair());
    socket.accept();
    const pid = `p${this.nextPid++}`;
    const client = { socket, budget: 8, joined: false };
    this.clients.set(pid, client);
    this.start();

    socket.addEventListener('message', event => {
      if (client.budget < 1) return; // 发得太快，丢掉
      client.budget -= 1;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (e) {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'join') {
        // 新投胎，或者凭 lifeKey 接着当上次那只（死了、换了区域就重新投胎）
        if (client.joined && this.world.players.get(pid)?.ent) return;
        const lifeKey = typeof msg.lifeKey === 'string' && msg.lifeKey.length < 40 && !msg.fresh ? msg.lifeKey : null;
        if (client.joined) this.world.removePlayer(pid);
        this.world.addPlayer(pid, lifeKey);
        client.joined = true;
        this.send(client, this.world.welcome(pid));
        return;
      }
      if (client.joined) this.world.input(pid, msg);
    });
    const closed = () => {
      if (!this.clients.has(pid)) return;
      this.clients.delete(pid);
      this.world.removePlayer(pid);
      if (!this.clients.size) this.stop();
      try {
        socket.close();
      } catch (e) {}
    };
    socket.addEventListener('close', closed);
    socket.addEventListener('error', closed);

    return new Response(null, { status: 101, webSocket: clientSocket });
  }
}
