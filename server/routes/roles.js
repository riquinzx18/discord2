const express = require("express");
const db = require("../db/db");
const { requireAuth } = require("../middleware/auth");
const { hasPermission, isOwner } = require("../db/permissions");

const router = express.Router();
router.use(requireAuth);

const PERM_FIELDS = [
  "can_manage_server",
  "can_manage_roles",
  "can_manage_channels",
  "can_kick_members",
  "can_manage_messages",
];

function roleServerId(roleId) {
  const row = db.prepare("SELECT server_id FROM roles WHERE id = ?").get(roleId);
  return row?.server_id;
}

function sanitizePerms(body) {
  const out = {};
  for (const f of PERM_FIELDS) out[f] = body[f] ? 1 : 0;
  return out;
}

function roleHasProtectedPower(role) {
  return Boolean(role?.can_manage_server || role?.can_manage_roles);
}

function canGrantPermissions(serverId, userId, perms) {
  if (isOwner(serverId, userId)) return true;
  if (perms.can_manage_server || perms.can_manage_roles) return false;
  return PERM_FIELDS.every((permission) => !perms[permission] || hasPermission(serverId, userId, permission));
}

function canManageRole(serverId, userId, role) {
  if (isOwner(serverId, userId)) return true;
  if (!hasPermission(serverId, userId, "can_manage_roles")) return false;
  return !role.is_default && !roleHasProtectedPower(role);
}

function targetMember(serverId, memberId) {
  return db
    .prepare("SELECT * FROM server_members WHERE id = ? AND server_id = ?")
    .get(memberId, serverId);
}

/** Cria cargo — requer can_manage_roles */
router.post("/server/:serverId", (req, res) => {
  const serverId = Number(req.params.serverId);
  if (!hasPermission(serverId, req.user.id, "can_manage_roles")) {
    return res.status(403).json({ error: "Sem permissão para gerenciar cargos" });
  }
  const { name, color } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: "Nome do cargo é obrigatório" });
  const perms = sanitizePerms(req.body || {});
  if (!canGrantPermissions(serverId, req.user.id, perms)) {
    return res.status(403).json({ error: "Você não pode conceder permissões acima das suas" });
  }

  const maxPos = db
    .prepare("SELECT COALESCE(MAX(position), 0) as m FROM roles WHERE server_id = ?")
    .get(serverId).m;

  const info = db
    .prepare(
      `INSERT INTO roles (server_id, name, color, position, can_manage_server, can_manage_roles, can_manage_channels, can_kick_members, can_manage_messages)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      serverId,
      name.trim(),
      color || "#99aab5",
      maxPos + 1,
      perms.can_manage_server,
      perms.can_manage_roles,
      perms.can_manage_channels,
      perms.can_kick_members,
      perms.can_manage_messages
    );

  res.status(201).json(db.prepare("SELECT * FROM roles WHERE id = ?").get(info.lastInsertRowid));
});

/** Edita cargo (nome, cor, permissões) */
router.patch("/:id", (req, res) => {
  const roleId = Number(req.params.id);
  const serverId = roleServerId(roleId);
  if (!serverId) return res.status(404).json({ error: "Cargo não encontrado" });
  const existing = db.prepare("SELECT * FROM roles WHERE id = ?").get(roleId);
  if (!canManageRole(serverId, req.user.id, existing)) {
    return res.status(403).json({ error: "Somente o dono pode editar este cargo administrativo" });
  }
  const { name, color } = req.body || {};
  const perms = sanitizePerms({ ...existing, ...req.body });
  if (!canGrantPermissions(serverId, req.user.id, perms)) {
    return res.status(403).json({ error: "Você não pode conceder permissões acima das suas" });
  }

  db.prepare(
    `UPDATE roles SET name = ?, color = ?, can_manage_server = ?, can_manage_roles = ?, can_manage_channels = ?, can_kick_members = ?, can_manage_messages = ?
     WHERE id = ?`
  ).run(
    existing.is_default ? existing.name : (name?.trim() || existing.name),
    color || existing.color,
    perms.can_manage_server,
    perms.can_manage_roles,
    perms.can_manage_channels,
    perms.can_kick_members,
    perms.can_manage_messages,
    roleId
  );

  res.json(db.prepare("SELECT * FROM roles WHERE id = ?").get(roleId));
});

/** Exclui cargo (não permite excluir @everyone) */
router.delete("/:id", (req, res) => {
  const roleId = Number(req.params.id);
  const serverId = roleServerId(roleId);
  if (!serverId) return res.status(404).json({ error: "Cargo não encontrado" });
  const existing = db.prepare("SELECT * FROM roles WHERE id = ?").get(roleId);
  if (existing.is_default) return res.status(400).json({ error: "O cargo @everyone não pode ser excluído" });
  if (!canManageRole(serverId, req.user.id, existing)) {
    return res.status(403).json({ error: "Somente o dono pode excluir este cargo administrativo" });
  }

  db.prepare("DELETE FROM roles WHERE id = ?").run(roleId);
  res.json({ ok: true });
});

/** Atribui um cargo a um membro */
router.post("/:id/assign/:memberId", (req, res) => {
  const roleId = Number(req.params.id);
  const memberId = Number(req.params.memberId);
  const serverId = roleServerId(roleId);
  if (!serverId) return res.status(404).json({ error: "Cargo não encontrado" });
  const role = db.prepare("SELECT * FROM roles WHERE id = ?").get(roleId);
  if (!canManageRole(serverId, req.user.id, role)) {
    return res.status(403).json({ error: "Somente o dono pode atribuir este cargo administrativo" });
  }
  const member = targetMember(serverId, memberId);
  if (!member) return res.status(404).json({ error: "Membro não encontrado neste servidor" });
  if (!isOwner(serverId, req.user.id) && (member.user_id === req.user.id || isOwner(serverId, member.user_id))) {
    return res.status(403).json({ error: "Você não pode alterar os próprios cargos ou os do dono" });
  }
  if (role.is_default) return res.status(400).json({ error: "O cargo @everyone é automático" });
  db.prepare("INSERT OR IGNORE INTO member_roles (member_id, role_id) VALUES (?, ?)").run(memberId, roleId);
  res.json({ ok: true });
});

/** Remove um cargo de um membro */
router.delete("/:id/assign/:memberId", (req, res) => {
  const roleId = Number(req.params.id);
  const memberId = Number(req.params.memberId);
  const serverId = roleServerId(roleId);
  if (!serverId) return res.status(404).json({ error: "Cargo não encontrado" });
  const role = db.prepare("SELECT * FROM roles WHERE id = ?").get(roleId);
  if (!canManageRole(serverId, req.user.id, role)) {
    return res.status(403).json({ error: "Somente o dono pode remover este cargo administrativo" });
  }
  const member = targetMember(serverId, memberId);
  if (!member) return res.status(404).json({ error: "Membro não encontrado neste servidor" });
  if (!isOwner(serverId, req.user.id) && (member.user_id === req.user.id || isOwner(serverId, member.user_id))) {
    return res.status(403).json({ error: "Você não pode alterar os próprios cargos ou os do dono" });
  }
  if (role.is_default) return res.status(400).json({ error: "O cargo @everyone é automático" });
  db.prepare("DELETE FROM member_roles WHERE member_id = ? AND role_id = ?").run(memberId, roleId);
  res.json({ ok: true });
});

module.exports = router;
