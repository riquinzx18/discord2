const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const db = require("../db/db");
const { JWT_SECRET } = require("../middleware/auth");

const router = express.Router();
const AVATAR_COLORS = ["#f23f43", "#f0b232", "#23a55a", "#5865f2", "#eb459e", "#faa61a"];

function pickColor(username) {
  const sum = [...username].reduce((a, c) => a + c.charCodeAt(0), 0);
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

router.post("/register", async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: "Usuário e senha são obrigatórios" });
  }
  if (username.length < 3 || username.length > 24) {
    return res.status(400).json({ error: "Usuário deve ter entre 3 e 24 caracteres" });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: "Senha deve ter pelo menos 6 caracteres" });
  }

  const existing = db.prepare("SELECT id FROM users WHERE username = ?").get(username);
  if (existing) return res.status(409).json({ error: "Esse nome de usuário já existe" });

  const hash = await bcrypt.hash(password, 10);
  const info = db
    .prepare("INSERT INTO users (username, password_hash, avatar_color) VALUES (?, ?, ?)")
    .run(username, hash, pickColor(username));

  const user = { id: info.lastInsertRowid, username };
  const token = jwt.sign(user, JWT_SECRET, { expiresIn: "30d" });
  res.json({ token, user: { ...user, avatar_color: pickColor(username) } });
});

router.post("/login", async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: "Usuário e senha são obrigatórios" });
  }
  const row = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
  if (!row) return res.status(401).json({ error: "Usuário ou senha inválidos" });

  const ok = await bcrypt.compare(password, row.password_hash);
  if (!ok) return res.status(401).json({ error: "Usuário ou senha inválidos" });

  const user = { id: row.id, username: row.username };
  const token = jwt.sign(user, JWT_SECRET, { expiresIn: "30d" });
  res.json({ token, user: { ...user, avatar_color: row.avatar_color } });
});

module.exports = router;
