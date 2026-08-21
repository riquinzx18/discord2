const express = require("express");
const db = require("../db/db");
const { requireAuth } = require("../middleware/auth");
const { hasPermission, isOwner } = require("../db/permissions");

const router = express.Router();
router.use(requireAuth);

/** Remove (kick) um membro do servidor */
router.delete("/server/:serverId/:memberId", (req, res) => {
  const serverId = Number(req.params.serverId);
  const memberId = Number(req.params.memberId);

  if (!hasPermission(serverId, req.user.id, "can_kick_members")) {
    return res.status(403).json({ error: "Sem permissão para remover membros" });
  }
  const member = db.prepare("SELECT * FROM server_members WHERE id = ? AND server_id = ?").get(memberId, serverId);
  if (!member) return res.status(404).json({ error: "Membro não encontrado" });
  if (member.user_id === req.user.id) {
    return res.status(400).json({ error: "Use a opção de sair do servidor para remover sua própria conta" });
  }
  if (isOwner(serverId, member.user_id)) {
    return res.status(400).json({ error: "Não é possível remover o dono do servidor" });
  }

  db.prepare("DELETE FROM server_members WHERE id = ?").run(memberId);
  res.json({ ok: true });
});

/** Sair de um servidor (o próprio usuário) */
router.post("/server/:serverId/leave", (req, res) => {
  const serverId = Number(req.params.serverId);
  if (isOwner(serverId, req.user.id)) {
    return res.status(400).json({ error: "O dono não pode sair — exclua o servidor em vez disso" });
  }
  db.prepare("DELETE FROM server_members WHERE server_id = ? AND user_id = ?").run(serverId, req.user.id);
  res.json({ ok: true });
});

module.exports = router;
