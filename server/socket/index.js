const jwt = require("jsonwebtoken");
const db = require("../db/db");
const { JWT_SECRET } = require("../middleware/auth");
const { getMembership } = require("../db/permissions");

// canal de voz -> Set de socket ids conectados
const voiceRooms = new Map();

function channelServerId(channelId) {
  const row = db.prepare("SELECT server_id FROM channels WHERE id = ?").get(channelId);
  return row?.server_id;
}

function setupSocket(io) {
  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      const payload = jwt.verify(token, JWT_SECRET);
      socket.user = payload; // { id, username }
      next();
    } catch (e) {
      next(new Error("unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    // ---------- CHAT DE TEXTO ----------
    socket.on("join_channel", (channelId) => {
      const serverId = channelServerId(channelId);
      if (!serverId || !getMembership(serverId, socket.user.id)) return;
      socket.join(`channel:${channelId}`);
    });

    socket.on("leave_channel", (channelId) => {
      socket.leave(`channel:${channelId}`);
    });

    socket.on("send_message", ({ channelId, content }) => {
      if (!content || !content.trim()) return;
      const serverId = channelServerId(channelId);
      if (!serverId || !getMembership(serverId, socket.user.id)) return;

      const info = db
        .prepare("INSERT INTO messages (channel_id, user_id, content) VALUES (?, ?, ?)")
        .run(channelId, socket.user.id, content.trim().slice(0, 4000));

      const row = db
        .prepare(
          `SELECT m.id, m.content, m.created_at, u.id as user_id, u.username, u.avatar_color
           FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?`
        )
        .get(info.lastInsertRowid);

      io.to(`channel:${channelId}`).emit("new_message", { channelId, message: row });
    });

    socket.on("typing", ({ channelId }) => {
      socket.to(`channel:${channelId}`).emit("user_typing", { channelId, username: socket.user.username });
    });

    // ---------- CHAMADAS DE VOZ/VÍDEO (sinalização WebRTC, malha ponto-a-ponto) ----------
    socket.on("voice_join", ({ channelId }) => {
      const serverId = channelServerId(channelId);
      if (!serverId || !getMembership(serverId, socket.user.id)) return;

      const room = `voice:${channelId}`;
      if (!voiceRooms.has(room)) voiceRooms.set(room, new Set());
      const peers = voiceRooms.get(room);

      // avisa quem já estava na sala sobre o novo peer, e vice-versa
      const existingPeers = [...peers];
      socket.join(room);
      peers.add(socket.id);

      socket.emit("voice_peers", { peers: existingPeers, self: { socketId: socket.id, username: socket.user.username } });
      socket.to(room).emit("voice_user_joined", { socketId: socket.id, username: socket.user.username });
      socket.data.voiceRoom = room;
    });

    socket.on("voice_signal", ({ to, signal }) => {
      io.to(to).emit("voice_signal", { from: socket.id, signal, username: socket.user.username });
    });

    socket.on("voice_leave", () => {
      leaveVoice(socket);
    });

    socket.on("disconnect", () => {
      leaveVoice(socket);
    });
  });

  function leaveVoice(socket) {
    const room = socket.data.voiceRoom;
    if (!room) return;
    const peers = voiceRooms.get(room);
    if (peers) {
      peers.delete(socket.id);
      if (peers.size === 0) voiceRooms.delete(room);
    }
    socket.to(room).emit("voice_user_left", { socketId: socket.id });
    socket.leave(room);
    socket.data.voiceRoom = null;
  }
}

module.exports = setupSocket;
