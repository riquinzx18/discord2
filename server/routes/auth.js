const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const db = require("../db/db");
const { JWT_SECRET, requireAuth } = require("../middleware/auth");

const router = express.Router();
const AVATAR_COLORS = ["#f23f43", "#f0b232", "#23a55a", "#5865f2", "#eb459e", "#faa61a"];
const USER_FIELDS = "id, username, avatar_color, avatar_url, custom_status, about_me";

function pickColor(username) {
  const sum = [...username].reduce((total, character) => total + character.charCodeAt(0), 0);
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

function publicUser(row) {
  return {
    id: row.id,
    username: row.username,
    avatar_color: row.avatar_color,
    avatar_url: row.avatar_url || null,
    custom_status: row.custom_status || "",
    about_me: row.about_me || "",
  };
}

function authResponse(row) {
  const user = publicUser(row);
  const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: "30d" });
  return { token, user };
}

function isValidAvatarUrl(value) {
  return value === null || /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(value);
}

router.post("/register", async (req, res) => {
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");
  if (!username || !password) {
    return res.status(400).json({ error: "Usuário e senha são obrigatórios" });
  }
  if (username.length < 3 || username.length > 24) {
    return res.status(400).json({ error: "Usuário deve ter entre 3 e 24 caracteres" });
  }
  if (password.length < 6 || password.length > 128) {
    return res.status(400).json({ error: "Senha deve ter entre 6 e 128 caracteres" });
  }

  const existing = db.prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE").get(username);
  if (existing) return res.status(409).json({ error: "Esse nome de usuário já existe" });

  const hash = await bcrypt.hash(password, 10);
  const info = db
    .prepare("INSERT INTO users (username, password_hash, avatar_color) VALUES (?, ?, ?)")
    .run(username, hash, pickColor(username));
  const row = db.prepare(`SELECT ${USER_FIELDS} FROM users WHERE id = ?`).get(info.lastInsertRowid);
  res.status(201).json(authResponse(row));
});

router.post("/login", async (req, res) => {
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");
  if (!username || !password) {
    return res.status(400).json({ error: "Usuário e senha são obrigatórios" });
  }
  const row = db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE").get(username);
  if (!row) return res.status(401).json({ error: "Usuário ou senha inválidos" });

  const ok = await bcrypt.compare(password, row.password_hash);
  if (!ok) return res.status(401).json({ error: "Usuário ou senha inválidos" });
  res.json(authResponse(row));
});

router.get("/me", requireAuth, (req, res) => {
  const row = db.prepare(`SELECT ${USER_FIELDS} FROM users WHERE id = ?`).get(req.user.id);
  if (!row) return res.status(404).json({ error: "Usuário não encontrado" });
  res.json(publicUser(row));
});

router.patch("/profile", requireAuth, async (req, res) => {
  const current = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (!current) return res.status(404).json({ error: "Usuário não encontrado" });

  const username = String(req.body?.username ?? current.username).trim();
  const customStatus = String(req.body?.custom_status ?? current.custom_status ?? "").trim();
  const aboutMe = String(req.body?.about_me ?? current.about_me ?? "").trim();
  const avatarColor = String(req.body?.avatar_color ?? current.avatar_color).trim();
  const avatarUrl = req.body?.avatar_url === undefined
    ? current.avatar_url
    : (req.body.avatar_url ? String(req.body.avatar_url) : null);
  const currentPassword = String(req.body?.current_password || "");
  const newPassword = String(req.body?.new_password || "");

  if (username.length < 3 || username.length > 24) {
    return res.status(400).json({ error: "Usuário deve ter entre 3 e 24 caracteres" });
  }
  if (customStatus.length > 64) {
    return res.status(400).json({ error: "O status pode ter no máximo 64 caracteres" });
  }
  if (aboutMe.length > 190) {
    return res.status(400).json({ error: "A descrição pode ter no máximo 190 caracteres" });
  }
  if (!/^#[0-9a-f]{6}$/i.test(avatarColor)) {
    return res.status(400).json({ error: "Cor de perfil inválida" });
  }
  if (!isValidAvatarUrl(avatarUrl) || (avatarUrl && avatarUrl.length > 900_000)) {
    return res.status(400).json({ error: "Foto inválida ou muito grande" });
  }
  if (newPassword && (newPassword.length < 6 || newPassword.length > 128)) {
    return res.status(400).json({ error: "A nova senha deve ter entre 6 e 128 caracteres" });
  }

  const usernameChanged = username !== current.username;
  if (usernameChanged) {
    const duplicate = db
      .prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ?")
      .get(username, current.id);
    if (duplicate) return res.status(409).json({ error: "Esse nome de usuário já existe" });
  }

  if (usernameChanged || newPassword) {
    if (!currentPassword || !(await bcrypt.compare(currentPassword, current.password_hash))) {
      return res.status(401).json({ error: "Digite sua senha atual para alterar nome ou senha" });
    }
  }

  const passwordHash = newPassword ? await bcrypt.hash(newPassword, 10) : current.password_hash;
  db.prepare(
    `UPDATE users
     SET username = ?, password_hash = ?, avatar_color = ?, avatar_url = ?, custom_status = ?, about_me = ?
     WHERE id = ?`
  ).run(username, passwordHash, avatarColor, avatarUrl, customStatus, aboutMe, current.id);

  const updated = db.prepare(`SELECT ${USER_FIELDS} FROM users WHERE id = ?`).get(current.id);
  res.json(authResponse(updated));
});

module.exports = router;
