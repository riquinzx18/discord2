const db = require("./db");

/** Retorna true se o usuário é dono do servidor */
function isOwner(serverId, userId) {
  const row = db.prepare("SELECT owner_id FROM servers WHERE id = ?").get(serverId);
  return !!row && row.owner_id === userId;
}

/** Retorna o registro de membership (ou undefined) */
function getMembership(serverId, userId) {
  return db
    .prepare("SELECT * FROM server_members WHERE server_id = ? AND user_id = ?")
    .get(serverId, userId);
}

/**
 * Verifica se o usuário tem uma permissão no servidor.
 * Dono sempre tem todas as permissões.
 * Caso contrário, OR entre todos os cargos atribuídos ao membro.
 */
function hasPermission(serverId, userId, permissionColumn) {
  if (isOwner(serverId, userId)) return true;
  const member = getMembership(serverId, userId);
  if (!member) return false;

  const row = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM member_roles mr
       JOIN roles r ON r.id = mr.role_id
       WHERE mr.member_id = ? AND r.${permissionColumn} = 1`
    )
    .get(member.id);
  return row.cnt > 0;
}

module.exports = { isOwner, getMembership, hasPermission };
