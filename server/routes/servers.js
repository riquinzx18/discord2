const express = require("express");
const { nanoid } = require("nanoid");
const db = require("../db/db");
const { requireAuth } = require("../middleware/auth");
const { isOwner, hasPermission, getMembership, getPermissions } = require("../db/permissions");

const router = express.Router();
router.use(requireAuth);

/** Lista todos os servidores dos quais o usuário faz parte */
router.get("/", (req, res) => {
  const rows = db
    .prepare(
      `SELECT s.* FROM servers s
       JOIN server_members sm ON sm.server_id = s.id
       WHERE sm.user_id = ?
       ORDER BY s.created_at ASC`
    )
    .all(req.user.id);
  res.json(rows);
});

/** Cria um novo servidor. O criador vira dono e ganha um cargo "Admin" automático. */
router.post("/", (req, res) => {
  const { name } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: "Nome do servidor é obrigatório" });

  const inviteCode = nanoid(8);
  const txn = db.transaction(() => {
    const serverInfo = db
      .prepare("INSERT INTO servers (name, owner_id, invite_code) VALUES (?, ?, ?)")
      .run(name.trim(), req.user.id, inviteCode);
    const serverId = serverInfo.lastInsertRowid;

    db.prepare("INSERT INTO channels (server_id, name, type, position) VALUES (?, 'geral', 'text', 0)").run(serverId);
    db.prepare("INSERT INTO channels (server_id, name, type, position) VALUES (?, 'Sala de Voz', 'voice', 1)").run(serverId);

    const roleInfo = db
      .prepare(
        `INSERT INTO roles (server_id, name, color, position, can_manage_server, can_manage_roles, can_manage_channels, can_kick_members, can_manage_messages, is_default)
         VALUES (?, 'Admin', '#f0b232', 1, 1, 1, 1, 1, 1, 0)`
      )
      .run(serverId);

    db.prepare(
      `INSERT INTO roles (server_id, name, color, position, is_default) VALUES (?, '@everyone', '#99aab5', 0, 1)`
    ).run(serverId);

    const memberInfo = db
      .prepare("INSERT INTO server_members (server_id, user_id) VALUES (?, ?)")
      .run(serverId, req.user.id);

    db.prepare("INSERT INTO member_roles (member_id, role_id) VALUES (?, ?)").run(
      memberInfo.lastInsertRowid,
      roleInfo.lastInsertRowid
    );

    return serverId;
  });

  const serverId = txn();
  const server = db.prepare("SELECT * FROM servers WHERE id = ?").get(serverId);
  res.status(201).json(server);
});

/** Detalhe de um servidor: canais, cargos e membros (com seus cargos) */
router.get("/:id", (req, res) => {
  const serverId = Number(req.params.id);
  const member = getMembership(serverId, req.user.id);
  if (!member) return res.status(403).json({ error: "Você não é membro desse servidor" });

  const server = db.prepare("SELECT * FROM servers WHERE id = ?").get(serverId);
  if (!server) return res.status(404).json({ error: "Servidor não encontrado" });

  const channels = db
    .prepare("SELECT * FROM channels WHERE server_id = ? ORDER BY type, position, id")
    .all(serverId);

  const roles = db
    .prepare("SELECT * FROM roles WHERE server_id = ? ORDER BY position DESC")
    .all(serverId);

  const members = db
    .prepare(
      `SELECT sm.id as member_id, sm.nickname, u.id as user_id, u.username,
              u.avatar_color, u.avatar_url, u.custom_status, u.about_me
       FROM server_members sm JOIN users u ON u.id = sm.user_id
       WHERE sm.server_id = ?`
    )
    .all(serverId)
    .map((m) => {
      const memberRoles = db
        .prepare(
          `SELECT r.id, r.name, r.color FROM member_roles mr
           JOIN roles r ON r.id = mr.role_id WHERE mr.member_id = ?`
        )
        .all(m.member_id);
      return { ...m, roles: memberRoles, is_owner: m.user_id === server.owner_id };
    });

  res.json({
    ...server,
    channels,
    roles,
    members,
    current_user_permissions: getPermissions(serverId, req.user.id),
  });
});

/** Edita nome/ícone do servidor — requer permissão can_manage_server */
router.patch("/:id", (req, res) => {
  const serverId = Number(req.params.id);
  if (!hasPermission(serverId, req.user.id, "can_manage_server")) {
    return res.status(403).json({ error: "Sem permissão para editar este servidor" });
  }
  const { name, icon } = req.body || {};
  const server = db.prepare("SELECT * FROM servers WHERE id = ?").get(serverId);
  if (!server) return res.status(404).json({ error: "Servidor não encontrado" });

  db.prepare("UPDATE servers SET name = ?, icon = ? WHERE id = ?").run(
    name?.trim() || server.name,
    icon !== undefined ? icon : server.icon,
    serverId
  );
  res.json(db.prepare("SELECT * FROM servers WHERE id = ?").get(serverId));
});

/** Exclui o servidor — somente o dono pode */
router.delete("/:id", (req, res) => {
  const serverId = Number(req.params.id);
  if (!isOwner(serverId, req.user.id)) {
    return res.status(403).json({ error: "Somente o dono pode excluir o servidor" });
  }
  db.prepare("DELETE FROM servers WHERE id = ?").run(serverId);
  res.json({ ok: true });
});

/** Entrar em um servidor por código de convite */
router.post("/join/:code", (req, res) => {
  const server = db.prepare("SELECT * FROM servers WHERE invite_code = ?").get(req.params.code);
  if (!server) return res.status(404).json({ error: "Convite inválido ou expirado" });

  const already = getMembership(server.id, req.user.id);
  if (already) return res.json({ server_id: server.id, already_member: true });

  const everyoneRole = db
    .prepare("SELECT id FROM roles WHERE server_id = ? AND is_default = 1 ORDER BY position ASC LIMIT 1")
    .get(server.id);

  const txn = db.transaction(() => {
    const memberInfo = db
      .prepare("INSERT INTO server_members (server_id, user_id) VALUES (?, ?)")
      .run(server.id, req.user.id);
    if (everyoneRole) {
      db.prepare("INSERT INTO member_roles (member_id, role_id) VALUES (?, ?)").run(
        memberInfo.lastInsertRowid,
        everyoneRole.id
      );
    }
  });
  txn();

  res.json({ server_id: server.id, already_member: false });
});

/** Gera/retorna o código de convite atual (qualquer membro pode ver e compartilhar) */
router.get("/:id/invite", (req, res) => {
  const serverId = Number(req.params.id);
  if (!getMembership(serverId, req.user.id)) return res.status(403).json({ error: "Não é membro" });
  const server = db.prepare("SELECT invite_code FROM servers WHERE id = ?").get(serverId);
  res.json({ invite_code: server.invite_code });
});

/** Regenera o código de convite — requer permissão can_manage_server */
router.post("/:id/invite/regenerate", (req, res) => {
  const serverId = Number(req.params.id);
  if (!hasPermission(serverId, req.user.id, "can_manage_server")) {
    return res.status(403).json({ error: "Sem permissão" });
  }
  const newCode = nanoid(8);
  db.prepare("UPDATE servers SET invite_code = ? WHERE id = ?").run(newCode, serverId);
  res.json({ invite_code: newCode });
});

module.exports = router;
