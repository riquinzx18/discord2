import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL
  || "https://lqysvxomtmgzqsvkahkv.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
  || "sb_publishable_xSApiNaKu4VAMK1Q8mr33Q_TX-k3w_H";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: "pkce",
  },
  realtime: {
    params: { eventsPerSecond: 20 },
  },
});

window.janjaSupabase = supabase;

function friendlyError(error, fallback = "Erro inesperado") {
  const raw = String(error?.message || error?.error_description || fallback);
  const lower = raw.toLowerCase();
  if (lower.includes("invalid login credentials")) return new Error("E-mail ou senha inválidos");
  if (lower.includes("email not confirmed")) return new Error("Confirme seu e-mail antes de entrar");
  if (lower.includes("user already registered")) return new Error("Este e-mail já está cadastrado");
  if (lower.includes("profiles_username_lower_key") || lower.includes("duplicate key")) {
    return new Error("Esse nome de usuário já existe");
  }
  if (lower.includes("row-level security") || lower.includes("permission denied")) {
    return new Error("Você não tem permissão para fazer isso");
  }
  if (lower.includes("jwt") || lower.includes("session")) return new Error("Sua sessão expirou. Entre novamente.");
  return new Error(raw || fallback);
}

function unwrap(result, fallback) {
  if (result?.error) throw friendlyError(result.error, fallback);
  return result?.data;
}

async function getSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw friendlyError(error);
  return data.session;
}

async function setRealtimeAuth() {
  const session = await getSession();
  if (!session?.access_token) throw new Error("Sua sessão expirou. Entre novamente.");
  await supabase.realtime.setAuth(session.access_token);
  return session;
}

async function getProfile(userId) {
  const data = unwrap(await supabase
    .from("profiles")
    .select("id, username, avatar_color, avatar_url, custom_status, about_me")
    .eq("id", userId)
    .single(), "Perfil não encontrado");
  return data;
}

async function getProfileWithRetry(userId) {
  let lastError;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await getProfile(userId);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 180 * (attempt + 1)));
    }
  }
  throw lastError || new Error("Não foi possível carregar o perfil");
}

async function authPayload(session) {
  if (!session?.user) throw new Error("Não foi possível iniciar a sessão");
  return {
    token: session.access_token,
    user: await getProfileWithRetry(session.user.id),
  };
}

function normalizeChannelName(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, "-");
}

function dataUrlToBlob(dataUrl) {
  const match = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([a-z0-9+/=]+)$/i.exec(dataUrl || "");
  if (!match) throw new Error("Foto de perfil inválida");
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: match[1] });
}

async function uploadAvatar(userId, dataUrl) {
  const blob = dataUrlToBlob(dataUrl);
  const extension = blob.type === "image/jpeg" ? "jpg" : blob.type.split("/")[1];
  const objectPath = `${userId}/avatar.${extension}`;
  unwrap(await supabase.storage.from("avatars").upload(objectPath, blob, {
    cacheControl: "3600",
    contentType: blob.type,
    upsert: true,
  }), "Não foi possível enviar a foto");
  const { data } = supabase.storage.from("avatars").getPublicUrl(objectPath);
  return `${data.publicUrl}?v=${Date.now()}`;
}

async function register(body) {
  const username = String(body?.username || "").trim();
  const email = String(body?.email || "").trim().toLowerCase();
  const password = String(body?.password || "");
  if (username.length < 3 || username.length > 24) throw new Error("Usuário deve ter entre 3 e 24 caracteres");
  if (!email || !email.includes("@")) throw new Error("Digite um e-mail válido");
  if (password.length < 6 || password.length > 128) throw new Error("Senha deve ter entre 6 e 128 caracteres");

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { username },
      emailRedirectTo: window.location.origin,
    },
  });
  if (error) throw friendlyError(error);
  if (!data.session) {
    return {
      requires_email_confirmation: true,
      message: "Cadastro criado. Abra o e-mail de confirmação e depois entre no app.",
    };
  }
  return authPayload(data.session);
}

async function login(body) {
  const email = String(body?.email || "").trim().toLowerCase();
  const password = String(body?.password || "");
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw friendlyError(error);
  return authPayload(data.session);
}

async function updateProfile(body) {
  const session = await getSession();
  if (!session?.user) throw new Error("Sua sessão expirou. Entre novamente.");
  const current = await getProfile(session.user.id);
  const username = String(body?.username ?? current.username).trim();
  const customStatus = String(body?.custom_status ?? current.custom_status ?? "").trim();
  const aboutMe = String(body?.about_me ?? current.about_me ?? "").trim();
  const avatarColor = String(body?.avatar_color ?? current.avatar_color).trim();
  const currentPassword = String(body?.current_password || "");
  const newPassword = String(body?.new_password || "");

  if (username.length < 3 || username.length > 24) throw new Error("Usuário deve ter entre 3 e 24 caracteres");
  if (customStatus.length > 64) throw new Error("O status pode ter no máximo 64 caracteres");
  if (aboutMe.length > 190) throw new Error("A descrição pode ter no máximo 190 caracteres");
  if (!/^#[0-9a-f]{6}$/i.test(avatarColor)) throw new Error("Cor de perfil inválida");
  if (newPassword && (newPassword.length < 6 || newPassword.length > 128)) {
    throw new Error("A nova senha deve ter entre 6 e 128 caracteres");
  }

  const identityChange = username.toLowerCase() !== current.username.toLowerCase() || Boolean(newPassword);
  if (identityChange) {
    if (!currentPassword) throw new Error("Digite sua senha atual para alterar nome ou senha");
    const { error } = await supabase.auth.signInWithPassword({
      email: session.user.email,
      password: currentPassword,
    });
    if (error) throw new Error("A senha atual está incorreta");
  }

  let avatarUrl = body?.avatar_url === undefined ? current.avatar_url : body.avatar_url;
  if (typeof avatarUrl === "string" && avatarUrl.startsWith("data:image/")) {
    avatarUrl = await uploadAvatar(session.user.id, avatarUrl);
  }
  if (avatarUrl !== null && avatarUrl !== undefined && typeof avatarUrl !== "string") {
    throw new Error("Foto de perfil inválida");
  }

  if (newPassword) {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw friendlyError(error, "Não foi possível alterar a senha");
  }

  const updated = unwrap(await supabase
    .from("profiles")
    .update({
      username,
      avatar_color: avatarColor,
      avatar_url: avatarUrl || null,
      custom_status: customStatus,
      about_me: aboutMe,
    })
    .eq("id", session.user.id)
    .select("id, username, avatar_color, avatar_url, custom_status, about_me")
    .single(), "Não foi possível salvar o perfil");

  const freshSession = await getSession();
  return { token: freshSession?.access_token, user: updated };
}

async function listServers(userId) {
  const rows = unwrap(await supabase
    .from("server_members")
    .select("joined_at, servers!server_members_server_id_fkey(*)")
    .eq("user_id", userId)
    .order("joined_at", { ascending: true }), "Não foi possível listar os servidores") || [];
  return rows.map((row) => Array.isArray(row.servers) ? row.servers[0] : row.servers).filter(Boolean);
}

async function serverDetails(serverId) {
  const [serverResult, channelsResult, rolesResult, membersResult, permissionsResult] = await Promise.all([
    supabase.from("servers").select("*").eq("id", serverId).single(),
    supabase.from("channels").select("*").eq("server_id", serverId)
      .order("type", { ascending: true }).order("position", { ascending: true }),
    supabase.from("roles").select("*").eq("server_id", serverId).order("position", { ascending: false }),
    supabase.from("server_members").select(
      "id, nickname, user_id, profiles!server_members_user_id_fkey(id, username, avatar_color, avatar_url, custom_status, about_me)"
    ).eq("server_id", serverId),
    supabase.rpc("get_my_permissions", { p_server_id: serverId }),
  ]);

  const server = unwrap(serverResult, "Servidor não encontrado");
  const channels = unwrap(channelsResult, "Não foi possível carregar os canais") || [];
  const roles = unwrap(rolesResult, "Não foi possível carregar os cargos") || [];
  const rawMembers = unwrap(membersResult, "Não foi possível carregar os membros") || [];
  const permissions = unwrap(permissionsResult, "Não foi possível verificar as permissões") || {};
  const memberIds = rawMembers.map((member) => member.id);
  let assignments = [];
  if (memberIds.length) {
    assignments = unwrap(await supabase
      .from("member_roles")
      .select("member_id, roles!member_roles_role_id_fkey(id, name, color, position)")
      .in("member_id", memberIds), "Não foi possível carregar os cargos dos membros") || [];
  }

  const rolesByMember = new Map();
  for (const assignment of assignments) {
    const role = Array.isArray(assignment.roles) ? assignment.roles[0] : assignment.roles;
    if (!role) continue;
    const list = rolesByMember.get(assignment.member_id) || [];
    list.push(role);
    rolesByMember.set(assignment.member_id, list);
  }

  const members = rawMembers.map((member) => {
    const profile = Array.isArray(member.profiles) ? member.profiles[0] : member.profiles;
    const memberRoles = (rolesByMember.get(member.id) || []).sort((a, b) => b.position - a.position);
    return {
      member_id: member.id,
      nickname: member.nickname,
      user_id: member.user_id,
      ...(profile || {}),
      roles: memberRoles.map(({ position, ...role }) => role),
      is_owner: member.user_id === server.owner_id,
    };
  });

  return { ...server, channels, roles, members, current_user_permissions: permissions };
}

async function listMessages(channelId) {
  const rows = unwrap(await supabase
    .from("messages")
    .select("id, content, created_at, user_id, profiles!messages_user_id_fkey(username, avatar_color, avatar_url, custom_status, about_me)")
    .eq("channel_id", channelId)
    .order("created_at", { ascending: true })
    .limit(200), "Não foi possível carregar as mensagens") || [];
  return rows.map((row) => {
    const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
    const { profiles, ...message } = row;
    return { ...message, ...(profile || {}) };
  });
}

async function request(path, { method = "GET", body } = {}) {
  const verb = method.toUpperCase();
  const session = await getSession();

  if (path === "/auth/register" && verb === "POST") return register(body);
  if (path === "/auth/login" && verb === "POST") return login(body);
  if (path === "/auth/me" && verb === "GET") {
    if (!session?.user) throw new Error("Não autenticado");
    return getProfile(session.user.id);
  }
  if (path === "/auth/profile" && verb === "PATCH") return updateProfile(body);
  if (!session?.user) throw new Error("Não autenticado");

  if (path === "/servers" && verb === "GET") return listServers(session.user.id);
  if (path === "/servers" && verb === "POST") {
    return unwrap(await supabase.rpc("create_server", { p_name: body?.name }), "Não foi possível criar o servidor");
  }

  let match = path.match(/^\/servers\/join\/([^/]+)$/);
  if (match && verb === "POST") {
    return unwrap(await supabase.rpc("join_server", { p_invite_code: decodeURIComponent(match[1]) }), "Convite inválido");
  }
  match = path.match(/^\/servers\/([^/]+)\/invite\/regenerate$/);
  if (match && verb === "POST") {
    const inviteCode = unwrap(await supabase.rpc("regenerate_invite", { p_server_id: match[1] }), "Não foi possível gerar o convite");
    return { invite_code: inviteCode };
  }
  match = path.match(/^\/servers\/([^/]+)$/);
  if (match && verb === "GET") return serverDetails(match[1]);
  if (match && verb === "PATCH") {
    return unwrap(await supabase.from("servers").update({
      ...(body?.name ? { name: String(body.name).trim() } : {}),
      ...(body && Object.hasOwn(body, "icon") ? { icon: body.icon } : {}),
    }).eq("id", match[1]).select("*").single(), "Não foi possível editar o servidor");
  }
  if (match && verb === "DELETE") {
    unwrap(await supabase.from("servers").delete().eq("id", match[1]), "Não foi possível excluir o servidor");
    return { ok: true };
  }

  match = path.match(/^\/roles\/server\/([^/]+)$/);
  if (match && verb === "POST") {
    const permissions = {
      can_manage_server: Boolean(body?.can_manage_server),
      can_manage_roles: Boolean(body?.can_manage_roles),
      can_manage_channels: Boolean(body?.can_manage_channels),
      can_kick_members: Boolean(body?.can_kick_members),
      can_manage_messages: Boolean(body?.can_manage_messages),
    };
    return unwrap(await supabase.rpc("create_role", {
      p_server_id: match[1], p_name: body?.name, p_color: body?.color, p_permissions: permissions,
    }), "Não foi possível criar o cargo");
  }
  match = path.match(/^\/roles\/([^/]+)\/assign\/([^/]+)$/);
  if (match && (verb === "POST" || verb === "DELETE")) {
    unwrap(await supabase.rpc("set_member_role", {
      p_role_id: match[1], p_member_id: match[2], p_assign: verb === "POST",
    }), "Não foi possível alterar os cargos do membro");
    return { ok: true };
  }
  match = path.match(/^\/roles\/([^/]+)$/);
  if (match && verb === "PATCH") {
    const permissions = {
      can_manage_server: Boolean(body?.can_manage_server),
      can_manage_roles: Boolean(body?.can_manage_roles),
      can_manage_channels: Boolean(body?.can_manage_channels),
      can_kick_members: Boolean(body?.can_kick_members),
      can_manage_messages: Boolean(body?.can_manage_messages),
    };
    return unwrap(await supabase.rpc("update_role", {
      p_role_id: match[1], p_name: body?.name, p_color: body?.color, p_permissions: permissions,
    }), "Não foi possível editar o cargo");
  }
  if (match && verb === "DELETE") {
    unwrap(await supabase.rpc("delete_role", { p_role_id: match[1] }), "Não foi possível excluir o cargo");
    return { ok: true };
  }

  match = path.match(/^\/members\/server\/([^/]+)\/([^/]+)$/);
  if (match && verb === "DELETE") {
    unwrap(await supabase.from("server_members").delete().eq("server_id", match[1]).eq("id", match[2]), "Não foi possível remover o membro");
    return { ok: true };
  }
  match = path.match(/^\/members\/server\/([^/]+)\/leave$/);
  if (match && verb === "POST") {
    unwrap(await supabase.from("server_members").delete().eq("server_id", match[1]).eq("user_id", session.user.id), "Não foi possível sair do servidor");
    return { ok: true };
  }

  match = path.match(/^\/channels\/server\/([^/]+)$/);
  if (match && verb === "POST") {
    const type = body?.type === "voice" ? "voice" : "text";
    const latest = unwrap(await supabase.from("channels").select("position")
      .eq("server_id", match[1]).eq("type", type)
      .order("position", { ascending: false }).limit(1), "Não foi possível criar o canal") || [];
    return unwrap(await supabase.from("channels").insert({
      server_id: match[1], name: normalizeChannelName(body?.name), type,
      position: (latest[0]?.position ?? -1) + 1,
    }).select("*").single(), "Não foi possível criar o canal");
  }
  match = path.match(/^\/channels\/([^/]+)\/messages$/);
  if (match && verb === "GET") return listMessages(match[1]);
  match = path.match(/^\/channels\/([^/]+)$/);
  if (match && verb === "PATCH") {
    return unwrap(await supabase.from("channels").update({ name: normalizeChannelName(body?.name) })
      .eq("id", match[1]).select("*").single(), "Não foi possível editar o canal");
  }
  if (match && verb === "DELETE") {
    unwrap(await supabase.from("channels").delete().eq("id", match[1]), "Não foi possível excluir o canal");
    return { ok: true };
  }

  throw new Error(`Operação ainda não migrada: ${verb} ${path}`);
}

class SupabaseSocketAdapter {
  constructor() {
    this.handlers = new Map();
    this.clientId = crypto.randomUUID();
    this.textChannel = null;
    this.textChannelId = null;
    this.textQueue = Promise.resolve();
    this.voiceChannel = null;
    this.voiceChannelId = null;
    this.voiceProfile = null;
    this.voiceState = { muted: false, camera: false, screen: false, videoSource: "none", quality: null, fps: null };
    this.voicePeers = new Map();
    this.voiceInitialized = false;
  }

  on(event, handler) {
    const handlers = this.handlers.get(event) || new Set();
    handlers.add(handler);
    this.handlers.set(event, handlers);
    return this;
  }

  off(event, handler) {
    this.handlers.get(event)?.delete(handler);
    return this;
  }

  dispatch(event, payload) {
    for (const handler of this.handlers.get(event) || []) {
      try { handler(payload); } catch (error) { console.error(error); }
    }
  }

  fail(error) {
    const normalized = friendlyError(error);
    console.error(normalized);
    this.dispatch("adapter_error", { message: normalized.message });
  }

  emit(event, payload) {
    if (event === "join_channel") {
      this.textQueue = this.textQueue.then(() => this.joinTextChannel(payload)).catch((error) => this.fail(error));
      return this;
    }
    if (event === "leave_channel") {
      this.textQueue = this.textQueue.then(() => this.leaveTextChannel(payload)).catch((error) => this.fail(error));
      return this;
    }
    if (event === "send_message") {
      this.sendMessage(payload).catch((error) => this.fail(error));
      return this;
    }
    if (event === "typing") {
      this.sendTyping(payload).catch((error) => this.fail(error));
      return this;
    }
    if (event === "voice_join") {
      this.joinVoiceChannel(payload?.channelId).catch((error) => this.fail(error));
      return this;
    }
    if (event === "voice_leave") {
      this.leaveVoiceChannel().catch((error) => this.fail(error));
      return this;
    }
    if (event === "voice_state") {
      this.updateVoiceState(payload).catch((error) => this.fail(error));
      return this;
    }
    if (event === "voice_signal") {
      this.sendVoiceSignal(payload).catch((error) => this.fail(error));
      return this;
    }
    return this;
  }

  async joinTextChannel(channelId) {
    if (!channelId || (this.textChannelId === channelId && this.textChannel)) return;
    await this.leaveTextChannel();
    await setRealtimeAuth();
    this.textChannelId = channelId;
    this.textChannel = supabase.channel(`text:${channelId}`, {
      config: { private: true, broadcast: { ack: true, self: false } },
    });
    this.textChannel
      .on("postgres_changes", {
        event: "INSERT", schema: "public", table: "messages", filter: `channel_id=eq.${channelId}`,
      }, async ({ new: message }) => {
        try {
          const profile = await getProfile(message.user_id);
          const { id: profileId, ...publicProfile } = profile;
          this.dispatch("new_message", { channelId, message: { ...message, ...publicProfile } });
        } catch (error) { this.fail(error); }
      })
      .on("broadcast", { event: "typing" }, ({ payload }) => {
        if (payload?.userId === payload?.selfId) return;
        this.dispatch("user_typing", {
          channelId,
          username: payload?.username || "Alguém",
        });
      });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Tempo esgotado ao conectar ao canal")), 12000);
      this.textChannel.subscribe((status, error) => {
        if (status === "SUBSCRIBED") { clearTimeout(timer); resolve(); }
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          clearTimeout(timer); reject(error || new Error("Não foi possível conectar ao canal"));
        }
      });
    });
  }

  async leaveTextChannel(channelId) {
    if (!this.textChannel || (channelId && channelId !== this.textChannelId)) return;
    const channel = this.textChannel;
    this.textChannel = null;
    this.textChannelId = null;
    await supabase.removeChannel(channel);
  }

  async sendMessage({ channelId, content }) {
    const session = await getSession();
    if (!session?.user) throw new Error("Não autenticado");
    const clean = String(content || "").trim();
    if (!clean) return;
    unwrap(await supabase.from("messages").insert({
      channel_id: channelId,
      user_id: session.user.id,
      content: clean,
    }), "Não foi possível enviar a mensagem");
  }

  async sendTyping({ channelId }) {
    if (!this.textChannel || this.textChannelId !== channelId) return;
    const session = await getSession();
    if (!session?.user) return;
    const profile = await getProfile(session.user.id);
    await this.textChannel.send({
      type: "broadcast",
      event: "typing",
      payload: { userId: session.user.id, username: profile.username },
    });
  }

  currentPresence() {
    return {
      socketId: this.clientId,
      user: this.voiceProfile,
      voiceState: this.voiceState,
    };
  }

  peerFromPresence(key, entries) {
    const presence = Array.isArray(entries) ? entries[entries.length - 1] : entries;
    if (!presence) return null;
    const socketId = presence.socketId || key;
    if (!socketId || socketId === this.clientId) return null;
    return {
      socketId,
      user: presence.user || {},
      voiceState: presence.voiceState || {},
    };
  }

  handleVoicePresenceJoin({ key, newPresences }) {
    const peer = this.peerFromPresence(key, newPresences);
    if (!peer) return;
    const previous = this.voicePeers.get(peer.socketId);
    this.voicePeers.set(peer.socketId, peer);
    if (this.voiceInitialized && !previous) this.dispatch("voice_user_joined", peer);
    else if (previous && JSON.stringify(previous.voiceState) !== JSON.stringify(peer.voiceState)) {
      this.dispatch("voice_user_state", { socketId: peer.socketId, voiceState: peer.voiceState });
    }
  }

  handleVoicePresenceLeave({ key, leftPresences }) {
    const peer = this.peerFromPresence(key, leftPresences);
    const socketId = peer?.socketId || key;
    if (!socketId || socketId === this.clientId || !this.voicePeers.has(socketId)) return;
    this.voicePeers.delete(socketId);
    this.dispatch("voice_user_left", { socketId });
  }

  async handleVoiceHello(payload) {
    const peer = payload?.presence;
    if (!peer?.socketId || peer.socketId === this.clientId || !this.voiceChannel) return;
    const previous = this.voicePeers.get(peer.socketId);
    this.voicePeers.set(peer.socketId, peer);
    if (this.voiceInitialized && !previous) this.dispatch("voice_user_joined", peer);
    await this.voiceChannel.send({
      type: "broadcast",
      event: "voice_welcome",
      payload: { to: peer.socketId, presence: this.currentPresence() },
    });
  }

  handleVoiceWelcome(payload) {
    const peer = payload?.presence;
    if (payload?.to !== this.clientId || !peer?.socketId || peer.socketId === this.clientId) return;
    if (this.voicePeers.has(peer.socketId)) return;
    this.voicePeers.set(peer.socketId, peer);
    // The newcomer initiates the WebRTC offer, matching the old Socket.IO flow.
    this.dispatch("voice_peers", {
      peers: [peer],
      self: { socketId: this.clientId, user: this.voiceProfile, voiceState: this.voiceState },
    });
  }

  syncVoicePresence() {
    if (!this.voiceChannel) return;
    const rawState = this.voiceChannel.presenceState();
    const next = new Map();
    for (const [key, entries] of Object.entries(rawState)) {
      const peer = this.peerFromPresence(key, entries);
      if (peer) next.set(peer.socketId, peer);
    }

    if (!this.voiceInitialized) {
      this.voiceInitialized = true;
      this.voicePeers = new Map([...this.voicePeers, ...next]);
      this.dispatch("voice_peers", {
        peers: [...this.voicePeers.values()],
        self: { socketId: this.clientId, user: this.voiceProfile, voiceState: this.voiceState },
      });
      return;
    }

    for (const [socketId, peer] of next) {
      const previous = this.voicePeers.get(socketId);
      if (!previous) this.dispatch("voice_user_joined", peer);
      else if (JSON.stringify(previous.voiceState) !== JSON.stringify(peer.voiceState)) {
        this.dispatch("voice_user_state", { socketId, voiceState: peer.voiceState });
      }
    }
    // Leave events are handled explicitly. This avoids dropping an existing
    // participant if a newly joined client receives a partial initial state.
    for (const [socketId, peer] of next) this.voicePeers.set(socketId, peer);
  }

  async joinVoiceChannel(channelId) {
    if (!channelId || (this.voiceChannelId === channelId && this.voiceChannel)) return;
    await this.leaveVoiceChannel();
    const session = await setRealtimeAuth();
    this.voiceProfile = await getProfile(session.user.id);
    this.voiceChannelId = channelId;
    this.voiceInitialized = false;
    this.voicePeers = new Map();
    this.voiceChannel = supabase.channel(`voice:${channelId}`, {
      config: {
        private: true,
        presence: { key: this.clientId },
        broadcast: { ack: true, self: false },
      },
    });
    this.voiceChannel
      .on("presence", { event: "sync" }, () => this.syncVoicePresence())
      .on("presence", { event: "join" }, (payload) => this.handleVoicePresenceJoin(payload))
      .on("presence", { event: "leave" }, (payload) => this.handleVoicePresenceLeave(payload))
      .on("broadcast", { event: "voice_hello" }, ({ payload }) => {
        this.handleVoiceHello(payload).catch((error) => this.fail(error));
      })
      .on("broadcast", { event: "voice_welcome" }, ({ payload }) => {
        this.handleVoiceWelcome(payload);
      })
      .on("broadcast", { event: "voice_signal" }, ({ payload }) => {
        if (payload?.to !== this.clientId || payload?.from === this.clientId) return;
        this.dispatch("voice_signal", {
          from: payload.from,
          signal: payload.signal,
          user: payload.user,
        });
      });

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Tempo esgotado ao entrar na chamada")), 12000);
      this.voiceChannel.subscribe(async (status, error) => {
        if (status === "SUBSCRIBED") {
          try {
            await this.voiceChannel.track(this.currentPresence());
            await this.voiceChannel.send({
              type: "broadcast",
              event: "voice_hello",
              payload: { presence: this.currentPresence() },
            });
            const joinedChannel = this.voiceChannel;
            setTimeout(() => {
              if (this.voiceChannel !== joinedChannel) return;
              joinedChannel.send({
                type: "broadcast",
                event: "voice_hello",
                payload: { presence: this.currentPresence() },
              }).catch(() => {});
            }, 800);
            clearTimeout(timer);
            resolve();
          } catch (trackError) {
            clearTimeout(timer);
            reject(trackError);
          }
        }
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          clearTimeout(timer);
          reject(error || new Error("Não foi possível entrar na chamada"));
        }
      });
    });
  }

  async updateVoiceState(voiceState) {
    this.voiceState = { ...this.voiceState, ...(voiceState || {}) };
    if (this.voiceChannel) await this.voiceChannel.track(this.currentPresence());
  }

  async sendVoiceSignal({ to, signal }) {
    if (!this.voiceChannel || !to || !signal) return;
    await this.voiceChannel.send({
      type: "broadcast",
      event: "voice_signal",
      payload: { from: this.clientId, to, signal, user: this.voiceProfile },
    });
  }

  async leaveVoiceChannel() {
    if (!this.voiceChannel) return;
    const channel = this.voiceChannel;
    this.voiceChannel = null;
    this.voiceChannelId = null;
    this.voiceInitialized = false;
    this.voicePeers = new Map();
    try { await channel.untrack(); } catch (error) {}
    await supabase.removeChannel(channel);
  }

  disconnect() {
    this.leaveTextChannel().catch(() => {});
    this.leaveVoiceChannel().catch(() => {});
    this.handlers.clear();
  }
}

window.janjaApi = { request };
window.janjaAuth = {
  getSession,
  signOut: () => supabase.auth.signOut(),
};
window.io = () => new SupabaseSocketAdapter();
