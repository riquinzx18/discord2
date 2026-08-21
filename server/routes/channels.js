const express = require("express");
const db = require("../db/db");
const { requireAuth } = require("../middleware/auth");
const { hasPermission, getMembership } = require("../db/permissions");

const router = express.Router();
router.use(requireAuth);

function channelServerId(channelId) {
  const row = db.prepare("SELECT server_id FROM channels WHERE id = ?").get(channelId);
  return row?.server_id;
}

/** Cria canal em um servidor — requer can_manage_channels */
router.post("/server/:serverId", (req, res) => {
  const serverId = Number(req.params.serverId);
  if (!hasPermission(serverId, req.user.id, "can_manage_channels")) {
    return res.status(403).json({ error: "Sem permissão para criar canais" });
  }
  const { name, type } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: "Nome do canal é obrigatório" });
  const chType = type === "voice" ? "voice" : "text";

  const maxPos = db
    .prepare("SELECT COALESCE(MAX(position), -1) as m FROM channels WHERE server_id = ? AND type = ?")
    .get(serverId, chType).m;

  const info = db
    .prepare("INSERT INTO channels (server_id, name, type, position) VALUES (?, ?, ?, ?)")
    .run(serverId, name.trim().toLowerCase().replace(/\s+/g, "-"), chType, maxPos + 1);

  res.status(201).json(db.prepare("SELECT * FROM channels WHERE id = ?").get(info.lastInsertRowid));
});

/** Edita nome de um canal */
router.patch("/:id", (req, res) => {
  const channelId = Number(req.params.id);
  const serverId = channelServerId(channelId);
  if (!serverId) return res.status(404).json({ error: "Canal não encontrado" });
  if (!hasPermission(serverId, req.user.id, "can_manage_channels")) {
    return res.status(403).json({ error: "Sem permissão para editar canais" });
  }
  const { name } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: "Nome inválido" });

  db.prepare("UPDATE channels SET name = ? WHERE id = ?").run(
    name.trim().toLowerCase().replace(/\s+/g, "-"),
    channelId
  );
  res.json(db.prepare("SELECT * FROM channels WHERE id = ?").get(channelId));
});

/** Exclui um canal */
router.delete("/:id", (req, res) => {
  const channelId = Number(req.params.id);
  const serverId = channelServerId(channelId);
  if (!serverId) return res.status(404).json({ error: "Canal não encontrado" });
  if (!hasPermission(serverId, req.user.id, "can_manage_channels")) {
    return res.status(403).json({ error: "Sem permissão para excluir canais" });
  }
  db.prepare("DELETE FROM channels WHERE id = ?").run(channelId);
  res.json({ ok: true });
});

/** Histórico de mensagens de um canal de texto */
router.get("/:id/messages", (req, res) => {
  const channelId = Number(req.params.id);
  const serverId = channelServerId(channelId);
  if (!serverId) return res.status(404).json({ error: "Canal não encontrado" });
  if (!getMembership(serverId, req.user.id)) return res.status(403).json({ error: "Não é membro" });

  const rows = db
    .prepare(
      `SELECT m.id, m.content, m.created_at, u.id as user_id, u.username,
              u.avatar_color
       FROM messages m JOIN users u ON u.id = m.user_id
       WHERE m.channel_id = ? ORDER BY m.created_at ASC LIMIT 200`
    )
    .all(channelId);
  res.json(rows);
});

module.exports = router;
