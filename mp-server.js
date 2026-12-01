/**
 * NEON//BREACH 最小多人服务端（零依赖）
 * 运行: node server/mp-server.js [port]
 * 协议一: WebSocket JSON
 *   C->S {t:'join', name, cls, color, room, phone}
 *   C->S {t:'move', x, y}
 *   C->S {t:'chat', text}
 *   S->C {t:'welcome', id, players:[...]}
 *   S->C {t:'state', players:[{id,name,cls,color,x,y}]}
 *   S->C {t:'chat', id, name, text}
 *   S->C {t:'left', id}
 * 协议二: HTTP 轮询（抖音云 HTTP 网关可用，路径需加入访问控制授权）
 *   POST /api/join  {name, cls, color, room, phone} -> {ok, id, chatSeq, players}
 *   POST /api/sync  {id, x, y, chatSeq, chat?} -> {ok, players, chat, chatSeq}
 *   POST /api/leave {id} -> {ok}
 */
const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || process.argv[2] || 8000);
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const clients = new Map();
const httpPlayers = new Map();
let nextId = 1;
let chatSeq = 0;
const chatHistory = [];

function encodeFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  return Buffer.concat([header, payload]);
}

function send(client, obj) {
  if (!client || client.socket.destroyed) return;
  try { client.socket.write(encodeFrame(JSON.stringify(obj))); } catch (e) {}
}

function broadcast(room, obj, exceptId) {
  for (const c of clients.values()) {
    if (c.room !== room || c.id === exceptId) continue;
    send(c, obj);
  }
}

function roomRoster(room, exceptId) {
  const list = [];
  for (const c of clients.values()) {
    if (c.room !== room || c.id === exceptId) continue;
    list.push({ id: c.id, name: c.name, cls: c.cls, color: c.color, x: c.x, y: c.y, phone: c.phone });
  }
  for (const p of httpPlayers.values()) {
    if (p.room !== room || p.id === exceptId) continue;
    list.push({ id: p.id, name: p.name, cls: p.cls, color: p.color, x: p.x, y: p.y, phone: p.phone });
  }
  return list;
}

function recordChat(room, id, name, text) {
  chatSeq++;
  chatHistory.push({ seq: chatSeq, room, id, name, text, at: Date.now() });
  if (chatHistory.length > 100) chatHistory.shift();
  return chatSeq;
}

function chatsSince(room, since) {
  const list = [];
  const from = isFinite(since) ? since : chatSeq;
  for (const c of chatHistory) {
    if (c.room !== room || c.seq <= from) continue;
    list.push({ seq: c.seq, id: c.id, name: c.name, text: c.text });
    if (list.length >= 30) break;
  }
  return list;
}

function handleMessage(client, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (e) { return; }
  if (!msg || !msg.t) return;

  if (msg.t === 'join') {
    client.name = String(msg.name || 'PLAYER').slice(0, 16);
    client.cls = String(msg.cls || 'ghost').slice(0, 10);
    client.color = Number(msg.color) || 0;
    client.phone = Number(msg.phone) || 1;
    client.room = String(msg.room || 'sector-04').slice(0, 24);
    client.x = 250;
    client.y = 420;
    send(client, { t: 'welcome', id: client.id, players: roomRoster(client.room, client.id) });
    broadcast(client.room, { t: 'state', players: roomRoster(client.room, null) }, null);
    console.log('[join]', client.id, client.name, 'room=' + client.room, 'online=' + clients.size);
    return;
  }
  if (!client.room) return;

  if (msg.t === 'move') {
    const x = Number(msg.x);
    const y = Number(msg.y);
    if (!isFinite(x) || !isFinite(y)) return;
    client.x = Math.round(x);
    client.y = Math.round(y);
    const now = Date.now();
    if (!client.lastBroadcast || now - client.lastBroadcast > 90) {
      client.lastBroadcast = now;
      broadcast(client.room, { t: 'state', players: roomRoster(client.room, null) }, null);
    }
    return;
  }
  if (msg.t === 'chat') {
    const text = String(msg.text || '').slice(0, 80);
    if (!text) return;
    recordChat(client.room, client.id, client.name, text);
    broadcast(client.room, { t: 'chat', id: client.id, name: client.name, text: text });
    console.log('[chat]', client.name + ':', text);
  }
}

function parseFrames(client, chunk) {
  client.buffer = Buffer.concat([client.buffer || Buffer.alloc(0), chunk]);
  while (true) {
    const buf = client.buffer;
    if (buf.length < 2) return;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) === 0x80;
    let len = buf[1] & 0x7f;
    let offset = 2;

    if (len === 126) {
      if (buf.length < 4) return;
      len = buf.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (buf.length < 10) return;
      len = Number(buf.readBigUInt64BE(2));
      offset = 10;
    }
    const maskLen = masked ? 4 : 0;
    if (buf.length < offset + maskLen + len) return;

    const mask = masked ? buf.slice(offset, offset + 4) : null;
    offset += maskLen;
    const data = Buffer.from(buf.slice(offset, offset + len));
    if (mask) {
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
    }
    client.buffer = buf.slice(offset + len);

    if (opcode === 0x8) {
      client.socket.end();
      return;
    }
    if (opcode === 0x9) {
      client.socket.write(Buffer.from([0x8a, 0x00]));
      continue;
    }
    if (opcode === 0x1) handleMessage(client, data.toString('utf8'));
  }
}

function json(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(obj));
}

function readJson(req, cb) {
  let raw = '';
  let size = 0;
  let done = false;
  req.on('data', chunk => {
    size += chunk.length;
    if (size > 65536) { req.destroy(); return; }
    raw += chunk;
  });
  req.on('end', () => {
    if (done) return;
    done = true;
    if (!raw) { cb({}); return; }
    try { cb(JSON.parse(raw)); } catch (e) { cb(null); }
  });
  req.on('error', () => {
    if (done) return;
    done = true;
    cb(null);
  });
}

const server = http.createServer((req, res) => {
  const path = (req.url || '/').split('?')[0];

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400'
    });
    res.end();
    return;
  }

  if (req.method === 'POST' && path === '/api/join') {
    readJson(req, body => {
      if (!body) { json(res, 400, { ok: false, code: 'bad_json' }); return; }
      const id = 'h' + nextId++;
      const room = String(body.room || 'sector-04').slice(0, 24);
      const player = {
        id,
        name: String(body.name || 'PLAYER').slice(0, 16),
        cls: String(body.cls || 'ghost').slice(0, 10),
        color: Number(body.color) || 0,
        phone: Number(body.phone) || 1,
        room,
        x: 250,
        y: 420,
        lastSeen: Date.now()
      };
      httpPlayers.set(id, player);
      json(res, 200, {
        ok: true,
        id,
        room,
        chatSeq,
        players: roomRoster(room, id),
        online: httpPlayers.size + clients.size
      });
      console.log('[join:http]', id, player.name, 'room=' + room, 'online=' + (httpPlayers.size + clients.size));
    });
    return;
  }

  if (req.method === 'POST' && path === '/api/sync') {
    readJson(req, body => {
      if (!body) { json(res, 400, { ok: false, code: 'bad_json' }); return; }
      const player = httpPlayers.get(String(body.id || ''));
      if (!player) { json(res, 200, { ok: false, code: 'unknown_player' }); return; }
      player.lastSeen = Date.now();
      const x = Number(body.x);
      const y = Number(body.y);
      if (isFinite(x) && isFinite(y)) {
        player.x = Math.round(x);
        player.y = Math.round(y);
      }
      const chat = String(body.chat || '').slice(0, 80);
      if (chat) {
        recordChat(player.room, player.id, player.name, chat);
        broadcast(player.room, { t: 'chat', id: player.id, name: player.name, text: chat });
        console.log('[chat:http]', player.name + ':', chat);
      }
      const since = Number(body.chatSeq);
      json(res, 200, {
        ok: true,
        players: roomRoster(player.room, player.id),
        chat: chatsSince(player.room, isFinite(since) ? since : chatSeq),
        chatSeq,
        online: httpPlayers.size + clients.size
      });
    });
    return;
  }

  if (req.method === 'POST' && path === '/api/leave') {
    readJson(req, body => {
      const id = String((body && body.id) || '');
      if (httpPlayers.delete(id)) console.log('[leave:http]', id, 'online=' + (httpPlayers.size + clients.size));
      json(res, 200, { ok: true });
    });
    return;
  }

  json(res, 200, {
    service: 'neon-breach-mp',
    ok: true,
    online: httpPlayers.size + clients.size,
    httpPlayers: httpPlayers.size,
    wsPlayers: clients.size,
    rooms: [...new Set([...clients.values()].map(c => c.room).concat([...httpPlayers.values()].map(p => p.room)))],
    uptime: Math.round(process.uptime())
  });
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );

  const client = { id: 'p' + nextId++, socket, room: '', name: '', buffer: Buffer.alloc(0), lastSeen: Date.now() };
  clients.set(client.id, client);

  socket.on('data', chunk => {
    client.lastSeen = Date.now();
    parseFrames(client, chunk);
  });
  socket.on('error', () => {});
  socket.on('close', () => {
    clients.delete(client.id);
    if (client.room) broadcast(client.room, { t: 'left', id: client.id });
    console.log('[left]', client.id, 'online=' + clients.size);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('NEON//BREACH multiplayer server on port ' + PORT);
});

// 心跳与掉线清理：45 秒无上行数据即断开
setInterval(() => {
  const now = Date.now();
  for (const [id, p] of [...httpPlayers.entries()]) {
    if (now - p.lastSeen > 20000) {
      httpPlayers.delete(id);
      console.log('[timeout:http]', id, 'online=' + (httpPlayers.size + clients.size));
    }
  }
  for (const c of [...clients.values()]) {
    if (!c.lastSeen) c.lastSeen = now;
    if (now - c.lastSeen > 45000) {
      try { c.socket.destroy(); } catch (e) {}
      clients.delete(c.id);
      if (c.room) broadcast(c.room, { t: 'left', id: c.id }, null);
      console.log('[timeout]', c.id, 'online=' + clients.size);
    }
  }
}, 15000);
