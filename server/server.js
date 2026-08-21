require("dotenv").config();
const express = require("express");
const http = require("http");
const cors = require("cors");
const path = require("path");
const { Server } = require("socket.io");

const authRoutes = require("./routes/auth");
const serverRoutes = require("./routes/servers");
const channelRoutes = require("./routes/channels");
const roleRoutes = require("./routes/roles");
const memberRoutes = require("./routes/members");
const setupSocket = require("./socket/index");

const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, { cors: { origin: "*" } });

app.use(cors());
// Fotos de perfil são enviadas como data URL; o limite evita uploads exagerados.
app.use(express.json({ limit: "3mb" }));

app.use("/api/auth", authRoutes);
app.use("/api/servers", serverRoutes);
app.use("/api/channels", channelRoutes);
app.use("/api/roles", roleRoutes);
app.use("/api/members", memberRoutes);

// serve o frontend estático (client/)
app.use(express.static(path.join(__dirname, "..", "client")));
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api")) return next();
  res.sendFile(path.join(__dirname, "..", "client", "index.html"));
});

setupSocket(io);

const PORT = process.env.PORT || 3000;
httpServer.listen(PORT, () => {
  console.log(`Discord 2 rodando em http://localhost:${PORT}`);
});
