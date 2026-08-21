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

function publicUser(userId) {
  const row = db
    .prepare(
      `SELECT id, username, avatar_color, avatar_url, custom_status, about_me
       FROM users WHERE id = ?`
    )
    .get(userId);
  if (!row) return null;
  return { ...row, avatar_url: row.avatar_url || null };
}

function normalizeVoiceState(value = {}) {
  const source = ["camera", "screen", "none"].includes(value.videoSource) ? value.videoSource : "none";
  const quality = ["2160p", "1440p", "1080p", "720p"].includes(value.quality) ? value.quality : null;
  const fps = [15, 30, 60].includes(Number(value.fps)) ? Number(value.fps) : null;
  return {
    muted: Boolean(value.muted),
    camera: source === "camera",
    screen: source === "screen",
    videoSource: source,
    quality,
    fps,
  };
}

function setupSocket(io) {
  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      const payload = jwt.verify(token, JWT_SECRET);
      socket.user = payload;
      next();
    } catch (error) {
      next(new Error("unauthorized"));
    }
  });

  function describePeer(socketId) {
    const peerSocket = io.sockets.sockets.get(socketId);
    if (!peerSocket) return null;
    return {
      socketId,
      user: publicUser(peerSocket.user.id),
      voiceState: peerSocket.data.voiceState || normalizeVoiceState(),
    };
  }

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
          `SELECT m.id, m.content, m.created_at, u.id as user_id, u.username,
                  u.avatar_color
           FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?`
        )
        .get(info.lastInsertRowid);

      io.to(`channel:${channelId}`).emit("new_message", { channelId, message: row });
    });

    socket.on("typing", ({ channelId }) => {
      const latestUser = publicUser(socket.user.id);
      socket.to(`channel:${channelId}`).emit("user_typing", {
        channelId,
        username: latestUser?.username || socket.user.username,
      });
    });

    // ---------- CHAMADAS DE VOZ/VÍDEO ----------
    socket.on("voice_join", ({ channelId }) => {
      const serverId = channelServerId(channelId);
      if (!serverId || !getMembership(serverId, socket.user.id)) return;
      if (socket.data.voiceRoom) leaveVoice(socket);

      const room = `voice:${channelId}`;
      if (!voiceRooms.has(room)) voiceRooms.set(room, new Set());
      const peers = voiceRooms.get(room);
      const existingPeers = [...peers].map(describePeer).filter(Boolean);

      socket.join(room);
      peers.add(socket.id);
      socket.data.voiceRoom = room;
      socket.data.voiceState = normalizeVoiceState();

      const self = {
        socketId: socket.id,
        user: publicUser(socket.user.id),
        voiceState: socket.data.voiceState,
      };
      socket.emit("voice_peers", { peers: existingPeers, self });
      socket.to(room).emit("voice_user_joined", self);
    });

    socket.on("voice_state", (nextState = {}) => {
      const room = socket.data.voiceRoom;
      if (!room) return;
      socket.data.voiceState = normalizeVoiceState(nextState);
      socket.to(room).emit("voice_user_state", {
        socketId: socket.id,
        voiceState: socket.data.voiceState,
      });
    });

    socket.on("voice_signal", ({ to, signal } = {}) => {
      if (!socket.data.voiceRoom) return;
      if (typeof to !== "string" || !signal || typeof signal !== "object") return;
      const target = io.sockets.sockets.get(to);
      if (!target || target.data.voiceRoom !== socket.data.voiceRoom) return;
      io.to(to).emit("voice_signal", {
        from: socket.id,
        signal,
        user: publicUser(socket.user.id),
      });
    });

    socket.on("voice_leave", () => leaveVoice(socket));
    socket.on("disconnect", () => leaveVoice(socket));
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
    socket.data.voiceState = null;
  }
}

module.exports = setupSocket;
