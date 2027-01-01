// QuizHub: máy chủ web + relay phòng chơi. Không cần cài thêm thư viện.
// Chạy: node server.js
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os');
const PORT = process.env.PORT || 3000, MAX = 65536;
const PAGE = path.join(__dirname, 'quizhub-v3-ai-v3.html');
const rooms = new Map();
// Giữ sẵn quiz của từng phòng để người chỉ nhập mã vẫn vào được (tối đa 500 phòng, 6 giờ)
const quizzes = new Map();
function saveQuiz(code, quiz) {
  quizzes.delete(code);
  quizzes.set(code, { quiz, at: Date.now() });
  if (quizzes.size > 500) quizzes.delete(quizzes.keys().next().value);
}

const server = http.createServer((req, res) => {
  if (req.url.split('?')[0] !== '/') { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(PAGE).on('error', () => res.end('Thiếu file quizhub-v3-ai-v3.html')).pipe(res);
});

function frame(opcode, data) {
  const n = data.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n]) : Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]);
  return Buffer.concat([head, data.subarray(0, n)]);
}

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) return socket.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  let buf = Buffer.alloc(0), room = null;

  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 15;
      let len = buf[1] & 127, off = 2;
      if (len === 127 || !(buf[1] & 128)) return socket.destroy();
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
      buf = buf.subarray(off + 4 + len);
      if (opcode === 8) return socket.end(frame(8, Buffer.alloc(0)));
      if (opcode === 9) { socket.write(frame(10, data.subarray(0, 125))); continue; }
      if (opcode !== 1 || data.length >= MAX) continue;
      let msg;
      try { msg = JSON.parse(data.toString()); } catch (e) { continue; }
      if (!msg) continue;
      if (msg.type === 'join_room' && !room) {
        room = String(msg.roomId);
        if (!rooms.has(room)) rooms.set(room, new Set());
        rooms.get(room).add(socket);
      } else if (msg.type === 'set_quiz' && room && msg.quiz) {
        saveQuiz(room, msg.quiz);
      } else if (msg.type === 'get_quiz' && room) {
        const hit = quizzes.get(room);
        if (hit && Date.now() - hit.at < 6 * 3600e3) {
          const out = Buffer.from(JSON.stringify({ type: 'relay', roomId: room, payload: { type: 'quiz', code: room, quiz: hit.quiz } }));
          if (out.length < MAX) socket.write(frame(1, out));
        }
      } else if (msg.type === 'relay' && room) {
        const out = frame(1, data);
        for (const other of rooms.get(room)) if (other !== socket) other.write(out);
      }
    }
  });
  const ping = setInterval(() => { if (socket.writable) socket.write(frame(9, Buffer.alloc(0))); }, 25000);
  socket.on('close', () => clearInterval(ping));
  socket.on('error', () => {});
  socket.on('close', () => {
    const set = rooms.get(room);
    if (set) { set.delete(socket); if (!set.size) rooms.delete(room); }
  });
});

server.listen(PORT, () => {
  console.log('QuizHub đang chạy. Mở một trong các địa chỉ sau:');
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list) if (i.family === 'IPv4' && !i.internal) console.log('  http://' + i.address + ':' + PORT);
  console.log('  (chỉ trên máy này: http://localhost:' + PORT + ')');
});
