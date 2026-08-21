import "./supabase-adapter.js";
import logoUrl from "./assets/janjafdp-logo.png";

/* ============================================================
   Discord 2 — frontend (vanilla JS, sem build step)
   ============================================================ */

const AVATAR_COLORS = ["#f23f43", "#f0b232", "#23a55a", "#5865f2", "#eb459e", "#faa61a"];
document.querySelector(".auth-brand-logo")?.setAttribute("src", logoUrl);
document.getElementById("app-favicon")?.setAttribute("href", logoUrl);

function initials(name) { return (name || "?").slice(0, 2).toUpperCase(); }

function createVoiceState() {
  return {
    channelId: null,
    socketId: null,
    pcs: {},
    localStream: null,
    muted: false,
    deafened: false,
    cameraEnabled: false,
    screenSharing: false,
    activeVideoSource: "none",
    cameraTrack: null,
    screenTrack: null,
    screenAudioTracks: [],
    videoSettings: { quality: null, fps: null },
    screenPreferences: { source: "monitor", quality: "1080p", fps: 60, audio: true },
    participants: {},
    remoteStreams: {},
    speaking: {},
    monitors: {},
    callOpen: false,
    focusedParticipantId: null,
    soundContext: null,
  };
}

const VIDEO_PRESETS = {
  "2160p": { width: 3840, height: 2160, label: "4K" },
  "1440p": { width: 2560, height: 1440, label: "2K" },
  "1080p": { width: 1920, height: 1080, label: "1080p" },
  "720p": { width: 1280, height: 720, label: "720p" },
};

function avatarHtml(profile, size = 32, { status = false, className = "" } = {}) {
  const color = /^#[0-9a-f]{6}$/i.test(profile?.avatar_color || "") ? profile.avatar_color : "#5865f2";
  const image = profile?.avatar_url
    ? `<img class="avatar-image" src="${escapeHtml(profile.avatar_url)}" alt="Foto de ${escapeHtml(profile.username || "perfil")}" />`
    : escapeHtml(initials(profile?.username));
  return `
    <div class="avatar ${className}" style="width:${size}px;height:${size}px;background:${color};font-size:${Math.max(11, Math.round(size * 0.36))}px;">
      ${image}
      ${status ? '<span class="status-dot" style="width:8px;height:8px;background:var(--green);"></span>' : ""}
    </div>
  `;
}

function saveUser(user, token = state.token) {
  state.user = user;
  state.token = token || state.token;
  // A sessão segura agora é mantida pelo Supabase Auth e continua válida
  // quando uma nova versão é publicada.
  localStorage.removeItem("d2_user");
  localStorage.removeItem("d2_token");
}

const state = {
  token: null,
  user: null,
  servers: [],
  currentServerId: null,
  currentChannelId: null,
  serverDetail: null,           // { ...server, channels, roles, members }
  messages: {},                 // channelId -> [messages]
  socket: null,
  isRegisterMode: false,
  voice: createVoiceState(),
};

/* ---------------- API helper ---------------- */
async function api(path, { method = "GET", body } = {}) {
  if (window.janjaApi) return window.janjaApi.request(path, { method, body });
  const res = await fetch("/api" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(state.token ? { Authorization: "Bearer " + state.token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Erro inesperado");
  return data;
}

function toast(msg) {
  const el = document.createElement("div");
  el.className = "error-toast";
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

/* ---------------- AUTH ---------------- */
const authScreen = document.getElementById("auth-screen");
const appRoot = document.getElementById("app");
const authForm = document.getElementById("auth-form");
const authTitle = document.getElementById("auth-title");
const authSubtitle = document.getElementById("auth-subtitle");
const authSubmit = document.getElementById("auth-submit");
const authToggleText = document.getElementById("auth-toggle-text");
const authToggleLink = document.getElementById("auth-toggle-link");
const authError = document.getElementById("auth-error");
const authUsernameGroup = document.getElementById("auth-username-group");

function renderAuthMode() {
  if (state.isRegisterMode) {
    authTitle.textContent = "Criar uma conta";
    authSubtitle.textContent = "É rápido, é grátis, é seu.";
    authSubmit.textContent = "Cadastrar";
    authToggleText.textContent = "Já tem uma conta?";
    authToggleLink.textContent = "Entrar";
    authUsernameGroup.classList.remove("hidden");
  } else {
    authTitle.textContent = "Bem-vindo de volta!";
    authSubtitle.textContent = "Que bom te ver de novo!";
    authSubmit.textContent = "Entrar";
    authToggleText.textContent = "Precisa de uma conta?";
    authToggleLink.textContent = "Cadastre-se";
    authUsernameGroup.classList.add("hidden");
  }
}

authToggleLink.addEventListener("click", (e) => {
  e.preventDefault();
  state.isRegisterMode = !state.isRegisterMode;
  authError.classList.add("hidden");
  renderAuthMode();
});

authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = document.getElementById("auth-username").value.trim();
  const email = document.getElementById("auth-email").value.trim();
  const password = document.getElementById("auth-password").value;
  authError.classList.add("hidden");
  try {
    const data = await api(state.isRegisterMode ? "/auth/register" : "/auth/login", {
      method: "POST",
      body: { username, email, password },
    });
    if (data.requires_email_confirmation) {
      authError.textContent = data.message;
      authError.classList.add("auth-success");
      authError.classList.remove("hidden");
      return;
    }
    loginSuccess(data);
  } catch (err) {
    authError.classList.remove("auth-success");
    authError.textContent = err.message;
    authError.classList.remove("hidden");
  }
});

function loginSuccess(data) {
  saveUser(data.user, data.token);
  boot();
}

async function logout() {
  if (state.voice.localStream) state.voice.localStream.getTracks().forEach((track) => track.stop());
  stopAllVoiceMonitors();
  document.getElementById("voice-call-overlay")?.remove();
  if (state.socket) state.socket.disconnect();
  try { await window.janjaAuth?.signOut(); } catch (error) {}
  localStorage.removeItem("d2_token");
  localStorage.removeItem("d2_user");
  Object.assign(state, {
    token: null, user: null, servers: [], currentServerId: null, currentChannelId: null,
    serverDetail: null, messages: {}, socket: null, voice: createVoiceState(),
  });
  authScreen.classList.remove("hidden");
  appRoot.classList.add("hidden");
  renderAuthMode();
}

/* ---------------- BOOT ---------------- */
async function boot() {
  try {
    const freshUser = await api("/auth/me");
    saveUser(freshUser);
    state.servers = await api("/servers");
  } catch (e) {
    return logout();
  }
  authScreen.classList.add("hidden");
  appRoot.classList.remove("hidden");
  connectSocket();
  if (state.servers.length) {
    await selectServer(state.servers[0].id);
  } else {
    renderApp();
  }
}

function upsertVoiceParticipant(peer) {
  const socketId = typeof peer === "string" ? peer : peer?.socketId;
  if (!socketId) return null;
  const previous = state.voice.participants[socketId] || {};
  const user = typeof peer === "string" ? {} : (peer.user || {});
  const voiceState = typeof peer === "string" ? {} : (peer.voiceState || {});
  state.voice.participants[socketId] = {
    ...previous,
    ...user,
    username: user.username || previous.username || "Participante",
    muted: voiceState.muted ?? previous.muted ?? false,
    camera: voiceState.camera ?? previous.camera ?? false,
    screen: voiceState.screen ?? previous.screen ?? false,
    videoSource: voiceState.videoSource || previous.videoSource || "none",
    quality: voiceState.quality || previous.quality || null,
    fps: voiceState.fps || previous.fps || null,
  };
  return socketId;
}

function refreshVoiceSurfaces() {
  if (document.getElementById("voice-bar")) renderVoiceBar();
  if (document.getElementById("channel-list")) renderChannelList();
  if (document.getElementById("voice-call-overlay")) renderVoiceCallGrid();
}

function playCallSound(kind) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  try {
    if (!state.voice.soundContext || state.voice.soundContext.state === "closed") {
      state.voice.soundContext = new AudioContextClass();
    }
    const context = state.voice.soundContext;
    context.resume().catch(() => {});
    const notes = kind === "join" ? [523.25, 659.25] : [493.88, 369.99];
    notes.forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const start = context.currentTime + index * 0.09;
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.13, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.13);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.14);
    });
  } catch (error) {}
}

/* ---------------- SOCKET.IO ---------------- */
function connectSocket() {
  state.socket = io({ auth: { token: state.token } });

  state.socket.on("adapter_error", ({ message }) => {
    toast(message || "Falha na conexão em tempo real");
  });

  state.socket.on("new_message", ({ channelId, message }) => {
    if (!state.messages[channelId]) state.messages[channelId] = [];
    state.messages[channelId].push(message);
    if (channelId === state.currentChannelId) renderMessages();
  });

  state.socket.on("user_typing", ({ channelId, username }) => {
    if (channelId !== state.currentChannelId) return;
    const el = document.getElementById("typing-indicator");
    if (!el) return;
    el.textContent = `${username} está digitando...`;
    clearTimeout(el._t);
    el._t = setTimeout(() => (el.textContent = ""), 2500);
  });

  // ---- voz ----
  state.socket.on("voice_peers", ({ peers, self }) => {
    state.voice.socketId = self.socketId;
    (peers || []).forEach((peer) => {
      const peerId = upsertVoiceParticipant(peer);
      if (peerId) createPeerConnection(peerId, true);
    });
    refreshVoiceSurfaces();
  });
  state.socket.on("voice_user_joined", (peer) => {
    const socketId = upsertVoiceParticipant(peer);
    if (socketId) createPeerConnection(socketId, false);
    playCallSound("join");
    refreshVoiceSurfaces();
  });
  state.socket.on("voice_user_state", ({ socketId, voiceState }) => {
    const participant = state.voice.participants[socketId];
    if (!participant) return;
    Object.assign(participant, {
      muted: Boolean(voiceState?.muted),
      camera: Boolean(voiceState?.camera),
      screen: Boolean(voiceState?.screen),
      videoSource: voiceState?.videoSource || "none",
      quality: voiceState?.quality || null,
      fps: voiceState?.fps || null,
    });
    refreshVoiceSurfaces();
  });
  state.socket.on("voice_user_left", ({ socketId }) => {
    playCallSound("leave");
    delete state.voice.participants[socketId];
    delete state.voice.remoteStreams[socketId];
    stopSpeakingMonitor(socketId);
    const pc = state.voice.pcs[socketId];
    if (pc) { pc.close(); delete state.voice.pcs[socketId]; }
    const audioEl = document.getElementById("audio-" + socketId);
    if (audioEl) audioEl.remove();
    refreshVoiceSurfaces();
  });
  state.socket.on("voice_signal", async ({ from, signal, user }) => {
    if (!from || !signal || (!signal.type && !signal.candidate)) return;
    if (user) upsertVoiceParticipant({ socketId: from, user });
    let pc = state.voice.pcs[from];
    if (!pc) pc = createPeerConnection(from, false);

    if (signal.type === "offer") {
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(signal));
        await flushPendingIceCandidates(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        state.socket.emit("voice_signal", { to: from, signal: pc.localDescription });
      } catch (error) {
        console.warn("Não foi possível responder à chamada", error);
      }
    } else if (signal.type === "answer") {
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(signal));
        await flushPendingIceCandidates(pc);
      } catch (error) {}
    } else if (signal.candidate) {
      try { await addOrQueueIceCandidate(pc, signal); } catch (error) {}
    }
  });
}

/* ---------------- WEBRTC (chamadas de voz/vídeo) ---------------- */
const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  // Para chamadas confiáveis entre redes diferentes (fora da mesma rede local),
  // adicione um servidor TURN gratuito/próprio aqui, ex:
  // { urls: "turn:SEU_TURN_SERVER", username: "user", credential: "pass" },
];

async function addOrQueueIceCandidate(pc, signal) {
  const candidate = new RTCIceCandidate(signal);
  if (pc.remoteDescription) {
    await pc.addIceCandidate(candidate);
    return;
  }
  if (!pc.pendingIceCandidates) pc.pendingIceCandidates = [];
  pc.pendingIceCandidates.push(candidate);
}

async function flushPendingIceCandidates(pc) {
  const pending = pc.pendingIceCandidates || [];
  pc.pendingIceCandidates = [];
  for (const candidate of pending) {
    await pc.addIceCandidate(candidate);
  }
}

function createPeerConnection(peerId, isInitiator) {
  if (state.voice.pcs[peerId]) return state.voice.pcs[peerId];
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  state.voice.pcs[peerId] = pc;

  if (isInitiator) {
    pc.onnegotiationneeded = () => sendVoiceOffer(peerId, pc);
  }

  if (state.voice.localStream) {
    state.voice.localStream.getTracks().forEach((track) => {
      const sender = pc.addTrack(track, state.voice.localStream);
      if (track.kind === "video") sender._janjaVideoSender = true;
      if (state.voice.screenAudioTracks.includes(track)) sender._janjaScreenAudio = true;
    });
  }

  pc.onicecandidate = (e) => {
    if (e.candidate) state.socket.emit("voice_signal", { to: peerId, signal: e.candidate });
  };

  pc.ontrack = (e) => {
    const remoteStream = e.streams[0];
    state.voice.remoteStreams[peerId] = remoteStream;
    let audioEl = document.getElementById("audio-" + peerId);
    if (!audioEl) {
      audioEl = document.createElement("audio");
      audioEl.id = "audio-" + peerId;
      audioEl.autoplay = true;
      document.getElementById("voice-audio-container").appendChild(audioEl);
    }
    audioEl.srcObject = remoteStream;
    audioEl.play().catch(() => {});
    if (remoteStream.getAudioTracks().length) startSpeakingMonitor(peerId, remoteStream);
    e.track.addEventListener("ended", () => renderVoiceCallGrid());
    e.track.addEventListener("mute", () => renderVoiceCallGrid());
    e.track.addEventListener("unmute", () => renderVoiceCallGrid());
    renderVoiceCallGrid();
  };

  pc.onconnectionstatechange = () => {
    if (["failed", "closed"].includes(pc.connectionState)) {
      stopSpeakingMonitor(peerId);
    }
  };

  return pc;
}

async function sendVoiceOffer(peerId, pc) {
  if (!pc || pc.signalingState !== "stable") return;
  try {
    const offer = await pc.createOffer();
    if (pc.signalingState !== "stable") return;
    await pc.setLocalDescription(offer);
    state.socket.emit("voice_signal", { to: peerId, signal: pc.localDescription });
  } catch (error) {
    console.warn("Não foi possível atualizar a chamada", error);
  }
}

function startSpeakingMonitor(participantId, stream) {
  if (!stream?.getAudioTracks().length) return;
  stopSpeakingMonitor(participantId);
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  try {
    const context = new AudioContextClass();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.55;
    source.connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const monitor = { context, source, analyser, raf: null };
    state.voice.monitors[participantId] = monitor;

    const tick = () => {
      if (state.voice.monitors[participantId] !== monitor) return;
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) {
        const normalized = (sample - 128) / 128;
        sum += normalized * normalized;
      }
      const audioEnabled = stream.getAudioTracks().some((track) => track.enabled && track.readyState === "live");
      const speaking = audioEnabled && Math.sqrt(sum / samples.length) > 0.035;
      if (state.voice.speaking[participantId] !== speaking) {
        state.voice.speaking[participantId] = speaking;
        updateSpeakingCards(participantId, speaking);
      }
      monitor.raf = requestAnimationFrame(tick);
    };
    tick();
  } catch (error) {
    console.warn("Detecção de voz indisponível", error);
  }
}

function updateSpeakingCards(participantId, speaking) {
  document.querySelectorAll("[data-participant-id]").forEach((card) => {
    if (card.dataset.participantId === participantId) card.classList.toggle("speaking", speaking);
  });
}

function stopSpeakingMonitor(participantId) {
  const monitor = state.voice.monitors[participantId];
  if (!monitor) return;
  if (monitor.raf) cancelAnimationFrame(monitor.raf);
  monitor.source?.disconnect();
  monitor.context?.close().catch(() => {});
  delete state.voice.monitors[participantId];
  delete state.voice.speaking[participantId];
}

function stopAllVoiceMonitors() {
  Object.keys(state.voice.monitors || {}).forEach(stopSpeakingMonitor);
}

async function joinVoiceChannel(channelId) {
  if (state.voice.channelId === channelId) {
    openVoiceCall();
    return;
  }
  if (state.voice.channelId) leaveVoiceChannel();

  try {
    const localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    state.voice = createVoiceState();
    state.voice.localStream = localStream;
  } catch (e) {
    toast("Não foi possível acessar o microfone: " + e.message);
    return;
  }
  state.voice.channelId = channelId;
  startSpeakingMonitor("self", state.voice.localStream);
  state.socket.emit("voice_join", { channelId });
  playCallSound("join");
  renderApp();
}

function leaveVoiceChannel() {
  if (!state.voice.channelId) return;
  playCallSound("leave");
  state.socket.emit("voice_leave");
  Object.values(state.voice.pcs).forEach((pc) => pc.close());
  if (state.voice.localStream) state.voice.localStream.getTracks().forEach((t) => t.stop());
  stopAllVoiceMonitors();
  document.getElementById("voice-audio-container").innerHTML = "";
  closeVoiceCall();
  state.voice = createVoiceState();
  renderApp();
}

function toggleMute() {
  if (!state.voice.localStream) return;
  state.voice.muted = !state.voice.muted;
  state.voice.localStream.getAudioTracks().forEach((t) => (t.enabled = !state.voice.muted));
  if (state.voice.muted) {
    state.voice.speaking.self = false;
    updateSpeakingCards("self", false);
  }
  emitVoiceState();
  refreshVoiceSurfaces();
  renderVoiceCallControls();
}

async function toggleCamera() {
  if (!state.voice.localStream) return;
  if (state.voice.screenSharing) {
    toast("Pare o compartilhamento de tela antes de trocar para a câmera.");
    return;
  }
  try {
    if (state.voice.cameraEnabled) {
      await clearOutgoingVideo({ stopCamera: true, stopScreen: false });
    } else {
      const cameraStream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 3840, max: 3840 },
          height: { ideal: 2160, max: 2160 },
          frameRate: { ideal: 60, max: 60 },
          facingMode: "user",
          resizeMode: "none",
        },
      });
      const videoTrack = cameraStream.getVideoTracks()[0];
      if (!videoTrack) throw new Error("Nenhuma câmera foi encontrada.");
      videoTrack.contentHint = "detail";
      state.voice.cameraTrack = videoTrack;
      await setOutgoingVideoTrack(videoTrack, "camera");
      videoTrack.addEventListener("ended", () => clearOutgoingVideo({ stopCamera: false, stopScreen: false }));
    }
    renderVoiceCallGrid();
    renderVoiceCallControls();
  } catch (error) {
    toast("Não foi possível acessar a câmera: " + error.message);
  }
}

function qualityFromSettings(settings = {}) {
  const height = Number(settings.height || 0);
  if (height >= 2000) return "2160p";
  if (height >= 1300) return "1440p";
  if (height >= 900) return "1080p";
  return height ? "720p" : null;
}

async function optimizeVideoSender(sender, quality, fps) {
  if (!sender?.setParameters) return;
  const bitrateByQuality = {
    "2160p": 20_000_000,
    "1440p": 10_000_000,
    "1080p": 6_000_000,
    "720p": 3_000_000,
  };
  try {
    const parameters = sender.getParameters();
    if (!parameters.encodings?.length) parameters.encodings = [{}];
    parameters.encodings[0].maxBitrate = bitrateByQuality[quality] || bitrateByQuality["1080p"];
    parameters.encodings[0].maxFramerate = fps || 60;
    parameters.degradationPreference = "maintain-resolution";
    await sender.setParameters(parameters);
  } catch (error) {
    console.warn("O navegador não aceitou os parâmetros máximos de vídeo", error);
  }
}

async function setOutgoingVideoTrack(track, source) {
  if (!state.voice.localStream || !track) return;
  state.voice.localStream.getVideoTracks().forEach((current) => {
    state.voice.localStream.removeTrack(current);
  });
  state.voice.localStream.addTrack(track);

  let needsRenegotiation = false;
  const settings = track.getSettings?.() || {};
  const quality = qualityFromSettings(settings);
  const fps = settings.frameRate ? Math.round(settings.frameRate) : null;
  await Promise.all(Object.values(state.voice.pcs).map(async (pc) => {
    const sender = pc.getSenders().find((candidate) => candidate.track?.kind === "video" || candidate._janjaVideoSender);
    if (sender) {
      sender._janjaVideoSender = true;
      await sender.replaceTrack(track);
      await optimizeVideoSender(sender, quality, fps);
    } else {
      const created = pc.addTrack(track, state.voice.localStream);
      created._janjaVideoSender = true;
      await optimizeVideoSender(created, quality, fps);
      needsRenegotiation = true;
    }
  }));

  state.voice.activeVideoSource = source;
  state.voice.cameraEnabled = source === "camera";
  state.voice.screenSharing = source === "screen";
  state.voice.videoSettings = {
    quality,
    fps,
  };
  emitVoiceState();
  if (needsRenegotiation) await renegotiateVoicePeers();
}

async function clearOutgoingVideo({ stopCamera = true, stopScreen = true } = {}) {
  if (!state.voice.localStream) return;
  state.voice.localStream.getVideoTracks().forEach((track) => state.voice.localStream.removeTrack(track));
  await Promise.all(Object.values(state.voice.pcs).map(async (pc) => {
    const sender = pc.getSenders().find((candidate) => candidate.track?.kind === "video" || candidate._janjaVideoSender);
    if (sender) {
      sender._janjaVideoSender = true;
      await sender.replaceTrack(null).catch(() => {});
    }
  }));
  if (stopCamera && state.voice.cameraTrack?.readyState === "live") state.voice.cameraTrack.stop();
  if (stopScreen && state.voice.screenTrack?.readyState === "live") state.voice.screenTrack.stop();
  if (stopCamera) state.voice.cameraTrack = null;
  if (stopScreen) state.voice.screenTrack = null;
  state.voice.cameraEnabled = false;
  state.voice.screenSharing = false;
  state.voice.activeVideoSource = "none";
  state.voice.videoSettings = { quality: null, fps: null };
  emitVoiceState();
  renderVoiceCallGrid();
  renderVoiceCallControls();
}

function showScreenShareModal() {
  if (!state.voice.channelId) return;
  const preferences = state.voice.screenPreferences;
  const overlay = openModal(`
    <div class="modal-header">
      <h2>Compartilhar tela</h2>
      <p>O navegador mostrará o seletor final de tela, janela ou aba.</p>
    </div>
    <div class="modal-body screen-share-settings">
      <label>FONTE PREFERIDA</label>
      <select id="share-source">
        <option value="monitor" ${preferences.source === "monitor" ? "selected" : ""}>Tela inteira</option>
        <option value="window" ${preferences.source === "window" ? "selected" : ""}>Janela específica</option>
        <option value="browser" ${preferences.source === "browser" ? "selected" : ""}>Aba do navegador</option>
      </select>
      <div class="media-settings-grid">
        <div>
          <label>QUALIDADE</label>
          <select id="share-quality">
            <option value="2160p" ${preferences.quality === "2160p" ? "selected" : ""}>4K — 3840×2160</option>
            <option value="1440p" ${preferences.quality === "1440p" ? "selected" : ""}>2K — 2560×1440</option>
            <option value="1080p" ${preferences.quality === "1080p" ? "selected" : ""}>Full HD — 1920×1080</option>
            <option value="720p" ${preferences.quality === "720p" ? "selected" : ""}>HD — 1280×720</option>
          </select>
        </div>
        <div>
          <label>QUADROS POR SEGUNDO</label>
          <select id="share-fps">
            <option value="60" ${preferences.fps === 60 ? "selected" : ""}>60 FPS</option>
            <option value="30" ${preferences.fps === 30 ? "selected" : ""}>30 FPS</option>
            <option value="15" ${preferences.fps === 15 ? "selected" : ""}>15 FPS</option>
          </select>
        </div>
      </div>
      <div class="checkbox-row">
        <input type="checkbox" id="share-audio" ${preferences.audio ? "checked" : ""} />
        <label for="share-audio" class="normal-label">Compartilhar áudio quando disponível</label>
      </div>
      <p class="profile-help">4K e 60 FPS dependem do monitor, navegador e conexão de todos na chamada.</p>
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="cancel-share">Cancelar</button>
      <button class="btn btn-primary" id="start-share">Escolher tela</button>
    </div>
  `);
  overlay.querySelector("#cancel-share").onclick = closeModal;
  overlay.querySelector("#start-share").onclick = async () => {
    const options = {
      source: overlay.querySelector("#share-source").value,
      quality: overlay.querySelector("#share-quality").value,
      fps: Number(overlay.querySelector("#share-fps").value),
      audio: overlay.querySelector("#share-audio").checked,
    };
    state.voice.screenPreferences = options;
    closeModal();
    await startScreenShare(options);
  };
}

async function startScreenShare(options) {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    toast("Este navegador não oferece compartilhamento de tela.");
    return;
  }
  const preset = VIDEO_PRESETS[options.quality] || VIDEO_PRESETS["1080p"];
  try {
    const displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        displaySurface: options.source,
        width: { ideal: preset.width, max: preset.width },
        height: { ideal: preset.height, max: preset.height },
        frameRate: { ideal: options.fps, max: options.fps },
      },
      audio: options.audio,
      preferCurrentTab: options.source === "browser",
      selfBrowserSurface: "exclude",
      surfaceSwitching: "include",
      systemAudio: options.audio ? "include" : "exclude",
    });
    const screenTrack = displayStream.getVideoTracks()[0];
    if (!screenTrack) throw new Error("Nenhuma tela foi selecionada.");
    screenTrack.contentHint = "detail";
    state.voice.screenTrack = screenTrack;
    await setOutgoingVideoTrack(screenTrack, "screen");
    state.voice.screenAudioTracks = displayStream.getAudioTracks();
    if (state.voice.screenAudioTracks.length) {
      state.voice.screenAudioTracks.forEach((track) => {
        state.voice.localStream.addTrack(track);
        Object.values(state.voice.pcs).forEach((pc) => {
          const sender = pc.addTrack(track, state.voice.localStream);
          sender._janjaScreenAudio = true;
        });
      });
      await renegotiateVoicePeers();
    }
    screenTrack.addEventListener("ended", () => stopScreenShare());
    renderVoiceCallGrid();
    renderVoiceCallControls();
  } catch (error) {
    if (error.name !== "NotAllowedError") toast("Não foi possível compartilhar: " + error.message);
  }
}

async function stopScreenShare() {
  if (!state.voice.screenSharing && !state.voice.screenTrack) return;
  const cameraTrack = state.voice.cameraTrack;
  if (state.voice.screenTrack?.readyState === "live") state.voice.screenTrack.stop();
  state.voice.screenTrack = null;
  const hadScreenAudio = state.voice.screenAudioTracks.length > 0;
  state.voice.screenAudioTracks.forEach((track) => {
    if (track.readyState === "live") track.stop();
    state.voice.localStream?.removeTrack(track);
  });
  state.voice.screenAudioTracks = [];
  Object.values(state.voice.pcs).forEach((pc) => {
    pc.getSenders().filter((sender) => sender._janjaScreenAudio).forEach((sender) => {
      try { pc.removeTrack(sender); } catch (error) {}
    });
  });
  if (hadScreenAudio) await renegotiateVoicePeers();
  if (cameraTrack?.readyState === "live") {
    await setOutgoingVideoTrack(cameraTrack, "camera");
  } else {
    await clearOutgoingVideo({ stopCamera: false, stopScreen: false });
  }
  renderVoiceCallGrid();
  renderVoiceCallControls();
}

async function renegotiateVoicePeers() {
  await Promise.all(
    Object.entries(state.voice.pcs).map(([peerId, pc]) => sendVoiceOffer(peerId, pc))
  );
}

function emitVoiceState() {
  if (!state.voice.channelId || !state.socket) return;
  state.socket.emit("voice_state", {
    muted: state.voice.muted,
    camera: state.voice.cameraEnabled,
    screen: state.voice.screenSharing,
    videoSource: state.voice.activeVideoSource,
    quality: state.voice.videoSettings.quality,
    fps: state.voice.videoSettings.fps,
  });
}

function openVoiceCall() {
  if (!state.voice.channelId) return;
  document.getElementById("voice-call-overlay")?.remove();
  state.voice.callOpen = true;
  const channel = state.serverDetail?.channels.find((item) => item.id === state.voice.channelId);
  const overlay = document.createElement("div");
  overlay.id = "voice-call-overlay";
  overlay.className = "voice-call-overlay";
  overlay.innerHTML = `
    <section class="voice-call-window" aria-label="Chamada em ${escapeHtml(channel?.name || "voz")}">
      <header class="voice-call-header">
        <div>
          <span class="voice-live-dot"></span>
          <strong>${escapeHtml(channel?.name || "Sala de voz")}</strong>
          <small>Conectado por voz</small>
        </div>
        <div class="call-view-actions">
          <button class="call-view-btn" id="call-grid-btn" title="Modo grade">▦</button>
          <button class="call-view-btn" id="call-fullscreen-btn" title="Tela cheia">⛶</button>
          <button class="call-close" id="close-call-view" title="Fechar visualização">×</button>
        </div>
      </header>
      <div class="voice-call-grid" id="voice-call-grid"></div>
      <footer class="voice-call-controls">
        <button class="call-control" id="call-mute-btn" title="Microfone"></button>
        <button class="call-control" id="call-camera-btn" title="Câmera"></button>
        <button class="call-control call-share" id="call-share-btn" title="Compartilhar tela"></button>
        <button class="call-control call-disconnect" id="call-disconnect-btn" title="Desconectar">☎</button>
      </footer>
    </section>
  `;
  document.body.appendChild(overlay);
  overlay.querySelector("#close-call-view").onclick = closeVoiceCall;
  overlay.querySelector("#call-mute-btn").onclick = toggleMute;
  overlay.querySelector("#call-camera-btn").onclick = toggleCamera;
  overlay.querySelector("#call-share-btn").onclick = () => {
    if (state.voice.screenSharing) stopScreenShare();
    else showScreenShareModal();
  };
  overlay.querySelector("#call-grid-btn").onclick = () => {
    state.voice.focusedParticipantId = null;
    renderVoiceCallGrid();
  };
  overlay.querySelector("#call-fullscreen-btn").onclick = async () => {
    const callWindow = overlay.querySelector(".voice-call-window");
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await callWindow.requestFullscreen();
    } catch (error) { toast("Tela cheia não está disponível neste navegador."); }
  };
  overlay.querySelector("#call-disconnect-btn").onclick = leaveVoiceChannel;
  renderVoiceCallGrid();
  renderVoiceCallControls();
}

function closeVoiceCall() {
  state.voice.callOpen = false;
  document.getElementById("voice-call-overlay")?.remove();
}

function renderVoiceCallControls() {
  const muteButton = document.getElementById("call-mute-btn");
  const cameraButton = document.getElementById("call-camera-btn");
  const shareButton = document.getElementById("call-share-btn");
  if (muteButton) {
    muteButton.classList.toggle("disabled", state.voice.muted);
    muteButton.textContent = state.voice.muted ? "🔇" : "🎙️";
    muteButton.title = state.voice.muted ? "Ativar microfone" : "Desativar microfone";
  }
  if (cameraButton) {
    cameraButton.classList.toggle("active", state.voice.cameraEnabled);
    cameraButton.textContent = state.voice.cameraEnabled ? "📹" : "📷";
    cameraButton.title = state.voice.cameraEnabled ? "Desligar câmera" : "Ligar câmera";
  }
  if (shareButton) {
    shareButton.classList.toggle("active", state.voice.screenSharing);
    shareButton.textContent = state.voice.screenSharing ? "⏹" : "🖥️";
    shareButton.title = state.voice.screenSharing ? "Parar compartilhamento" : "Compartilhar tela";
  }
}

function renderVoiceCallGrid() {
  const grid = document.getElementById("voice-call-grid");
  if (!grid || !state.voice.channelId) return;
  const participants = [
    {
      id: "self",
      user: state.user,
      stream: state.voice.localStream,
      camera: state.voice.cameraEnabled,
      screen: state.voice.screenSharing,
      videoSource: state.voice.activeVideoSource,
      quality: state.voice.videoSettings.quality,
      fps: state.voice.videoSettings.fps,
      muted: state.voice.muted,
      self: true,
    },
    ...Object.entries(state.voice.participants).map(([id, participant]) => ({
      id,
      user: participant,
      stream: state.voice.remoteStreams[id],
      camera: Boolean(participant.camera),
      screen: Boolean(participant.screen),
      videoSource: participant.videoSource,
      quality: participant.quality,
      fps: participant.fps,
      muted: Boolean(participant.muted),
      self: false,
    })),
  ];

  const focusedId = state.voice.focusedParticipantId;
  grid.className = `voice-call-grid participant-count-${Math.min(participants.length, 6)} ${focusedId ? "focus-mode" : ""}`;
  grid.innerHTML = participants.map((participant) => {
    const hasLiveVideo = (participant.camera || participant.screen) && participant.stream?.getVideoTracks().some(
      (track) => track.readyState === "live" && track.enabled
    );
    const qualityLabel = participant.quality
      ? `${VIDEO_PRESETS[participant.quality]?.label || participant.quality}${participant.fps ? ` · ${participant.fps} FPS` : ""}`
      : "";
    return `
      <article class="voice-participant-card ${state.voice.speaking[participant.id] ? "speaking" : ""} ${participant.screen ? "screen-sharing" : ""} ${focusedId === participant.id ? "focused" : ""}"
               data-participant-id="${escapeHtml(participant.id)}">
        <div class="participant-media">
          ${hasLiveVideo
            ? `<video class="${participant.self && !participant.screen ? "self-video" : ""} ${participant.screen ? "screen-video" : ""}" data-video-id="${escapeHtml(participant.id)}" autoplay playsinline muted></video>`
            : avatarHtml(participant.user, 104, { className: "call-avatar" })}
        </div>
        ${participant.screen ? `<div class="screen-badge">AO VIVO · TELA${qualityLabel ? ` · ${qualityLabel}` : ""}</div>` : ""}
        <div class="participant-info">
          <span>${escapeHtml(participant.user?.username || "Participante")}${participant.self ? " (você)" : ""}</span>
          ${participant.muted ? '<span class="participant-muted" title="Microfone desativado">🔇</span>' : ""}
        </div>
      </article>
    `;
  }).join("");

  grid.querySelectorAll("video[data-video-id]").forEach((video) => {
    const participantId = video.dataset.videoId;
    const stream = participantId === "self"
      ? state.voice.localStream
      : state.voice.remoteStreams[participantId];
    if (stream) video.srcObject = stream;
  });
  grid.querySelectorAll(".voice-participant-card").forEach((card) => {
    card.onclick = () => {
      state.voice.focusedParticipantId = state.voice.focusedParticipantId === card.dataset.participantId
        ? null
        : card.dataset.participantId;
      renderVoiceCallGrid();
    };
  });
}

/* ---------------- SERVER / CHANNEL SELECTION ---------------- */
async function selectServer(serverId) {
  state.currentServerId = serverId;
  state.serverDetail = await api(`/servers/${serverId}`);
  const firstText = state.serverDetail.channels.find((c) => c.type === "text");
  state.currentChannelId = firstText ? firstText.id : null;
  if (state.currentChannelId) await loadMessages(state.currentChannelId);
  renderApp();
}

async function selectChannel(channelId, type) {
  if (type === "voice") { await joinVoiceChannel(channelId); return; }
  if (state.currentChannelId) state.socket.emit("leave_channel", state.currentChannelId);
  state.currentChannelId = channelId;
  state.socket.emit("join_channel", channelId);
  await loadMessages(channelId);
  renderApp();
}

async function loadMessages(channelId) {
  if (!state.messages[channelId]) {
    state.messages[channelId] = await api(`/channels/${channelId}/messages`);
  }
  state.socket.emit("join_channel", channelId);
}

async function refreshServerDetail() {
  state.serverDetail = await api(`/servers/${state.currentServerId}`);
  renderApp();
}

/* ---------------- MODAL HELPER ---------------- */
function openModal(innerHtml) {
  closeModal();
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.id = "modal-overlay";
  overlay.innerHTML = `<div class="modal">${innerHtml}</div>`;
  overlay.addEventListener("click", (e) => { if (e.target === overlay) closeModal(); });
  document.body.appendChild(overlay);
  return overlay;
}
function closeModal() {
  const el = document.getElementById("modal-overlay");
  if (el) el.remove();
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Não foi possível ler essa imagem."));
    reader.readAsDataURL(file);
  });
}

async function optimizeAvatarFile(file) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > 8_000_000) {
    throw new Error("Escolha uma imagem PNG, JPG, WEBP ou GIF de até 8 MB.");
  }

  if (file.type === "image/gif") {
    if (file.size > 500_000) {
      throw new Error("Para manter a animação, o GIF deve ter no máximo 500 KB.");
    }
    return readFileAsDataUrl(file);
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("Não foi possível abrir essa imagem."));
      element.src = objectUrl;
    });

    const sourceSize = Math.min(image.naturalWidth, image.naturalHeight);
    const sourceX = (image.naturalWidth - sourceSize) / 2;
    const sourceY = (image.naturalHeight - sourceSize) / 2;
    const canvas = document.createElement("canvas");
    canvas.width = 384;
    canvas.height = 384;
    const context = canvas.getContext("2d");
    context.drawImage(image, sourceX, sourceY, sourceSize, sourceSize, 0, 0, 384, 384);

    const optimized = canvas.toDataURL("image/webp", 0.82);
    if (optimized.length > 900_000) {
      throw new Error("A imagem continuou muito grande após a otimização.");
    }
    return optimized;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/* ---------------- MODAL: PERFIL ---------------- */
function showProfileModal() {
  let pendingAvatar = state.user.avatar_url || null;
  const overlay = openModal(`
    <div class="modal-header profile-modal-header">
      <h2>Editar perfil</h2>
      <p>Personalize como você aparece no JanjaFDP.</p>
    </div>
    <div class="modal-body">
      <div class="profile-photo-editor">
        <div id="profile-avatar-preview"></div>
        <div>
          <button class="btn btn-primary" id="choose-avatar">Escolher foto</button>
          <button class="btn btn-ghost" id="remove-avatar">Remover</button>
          <input id="avatar-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden />
          <small id="avatar-help">PNG, JPG, WEBP ou GIF de até 8 MB. A foto será otimizada.</small>
        </div>
      </div>

      <label>NOME DE USUÁRIO</label>
      <input type="text" id="profile-username" maxlength="24" value="${escapeHtml(state.user.username)}" />

      <label>STATUS PERSONALIZADO</label>
      <input type="text" id="profile-status" maxlength="64" placeholder="O que está acontecendo?" value="${escapeHtml(state.user.custom_status || "")}" />

      <label>SOBRE MIM</label>
      <textarea id="profile-about" maxlength="190" rows="3" placeholder="Conte um pouco sobre você">${escapeHtml(state.user.about_me || "")}</textarea>

      <label>COR DO AVATAR SEM FOTO</label>
      <input type="color" id="profile-color" value="${escapeHtml(state.user.avatar_color || "#5865f2")}" />

      <div class="profile-security-title">Segurança</div>
      <p class="profile-help">Para mudar seu nome ou senha, confirme a senha atual.</p>
      <label>SENHA ATUAL</label>
      <input type="password" id="current-password" autocomplete="current-password" />
      <label>NOVA SENHA</label>
      <input type="password" id="new-password" minlength="6" autocomplete="new-password" />
      <label>CONFIRMAR NOVA SENHA</label>
      <input type="password" id="confirm-password" minlength="6" autocomplete="new-password" />
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="cancel-profile">Cancelar</button>
      <button class="btn btn-primary" id="save-profile">Salvar alterações</button>
    </div>
  `);

  const avatarPreview = overlay.querySelector("#profile-avatar-preview");
  const colorInput = overlay.querySelector("#profile-color");
  const fileInput = overlay.querySelector("#avatar-file");
  const chooseAvatarButton = overlay.querySelector("#choose-avatar");
  const avatarHelp = overlay.querySelector("#avatar-help");

  function renderPreview() {
    avatarPreview.innerHTML = avatarHtml({
      ...state.user,
      username: overlay.querySelector("#profile-username").value || state.user.username,
      avatar_color: colorInput.value,
      avatar_url: pendingAvatar,
    }, 76, { status: true, className: "profile-preview-avatar" });
  }

  renderPreview();
  overlay.querySelector("#profile-username").addEventListener("input", renderPreview);
  colorInput.addEventListener("input", renderPreview);
  chooseAvatarButton.onclick = () => fileInput.click();
  overlay.querySelector("#remove-avatar").onclick = () => {
    pendingAvatar = null;
    fileInput.value = "";
    avatarHelp.textContent = "Foto removida. Clique em salvar para confirmar.";
    renderPreview();
  };
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    chooseAvatarButton.disabled = true;
    chooseAvatarButton.textContent = "Otimizando...";
    try {
      pendingAvatar = await optimizeAvatarFile(file);
      avatarHelp.textContent = "Foto pronta para salvar.";
      renderPreview();
    } catch (error) {
      toast(error.message);
      fileInput.value = "";
    } finally {
      chooseAvatarButton.disabled = false;
      chooseAvatarButton.textContent = "Escolher foto";
    }
  };

  overlay.querySelector("#cancel-profile").onclick = closeModal;
  overlay.querySelector("#save-profile").onclick = async () => {
    const newPassword = overlay.querySelector("#new-password").value;
    const confirmation = overlay.querySelector("#confirm-password").value;
    if (newPassword !== confirmation) {
      toast("A confirmação da nova senha não confere.");
      return;
    }

    const saveButton = overlay.querySelector("#save-profile");
    saveButton.disabled = true;
    saveButton.textContent = "Salvando...";
    try {
      const data = await api("/auth/profile", {
        method: "PATCH",
        body: {
          username: overlay.querySelector("#profile-username").value.trim(),
          avatar_color: colorInput.value,
          avatar_url: pendingAvatar,
          custom_status: overlay.querySelector("#profile-status").value.trim(),
          about_me: overlay.querySelector("#profile-about").value.trim(),
          current_password: overlay.querySelector("#current-password").value,
          new_password: newPassword,
        },
      });

      saveUser(data.user, data.token);
      if (state.voice.channelId) leaveVoiceChannel();
      if (state.socket) state.socket.disconnect();
      connectSocket();
      if (state.currentServerId) {
        state.serverDetail = await api(`/servers/${state.currentServerId}`);
        state.servers = await api("/servers");
      }
      closeModal();
      renderApp();
      toast("Perfil atualizado com sucesso.");
    } catch (error) {
      toast(error.message);
      saveButton.disabled = false;
      saveButton.textContent = "Salvar alterações";
    }
  };
}

/* ---------------- MODAL: CREATE SERVER ---------------- */
function showCreateServerModal() {
  const overlay = openModal(`
    <div class="modal-header"><h2>Crie seu servidor</h2><p>Seu servidor é o lugar onde você e seus amigos se encontram.</p></div>
    <div class="modal-body">
      <label>NOME DO SERVIDOR</label>
      <input type="text" id="new-server-name" placeholder="Servidor do João" />
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="cancel-create-server">Cancelar</button>
      <button class="btn btn-primary" id="confirm-create-server">Criar</button>
    </div>
  `);
  overlay.querySelector("#cancel-create-server").onclick = closeModal;
  overlay.querySelector("#confirm-create-server").onclick = async () => {
    const name = overlay.querySelector("#new-server-name").value.trim();
    if (!name) return;
    try {
      const server = await api("/servers", { method: "POST", body: { name } });
      state.servers.push(server);
      closeModal();
      await selectServer(server.id);
    } catch (e) { toast(e.message); }
  };
}

function showJoinServerModal() {
  const overlay = openModal(`
    <div class="modal-header"><h2>Entrar em um servidor</h2><p>Cole um código de convite abaixo.</p></div>
    <div class="modal-body">
      <label>CÓDIGO DE CONVITE</label>
      <input type="text" id="join-code" placeholder="ex: aB3xQ9kZ" />
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="cancel-join">Cancelar</button>
      <button class="btn btn-primary" id="confirm-join">Entrar</button>
    </div>
  `);
  overlay.querySelector("#cancel-join").onclick = closeModal;
  overlay.querySelector("#confirm-join").onclick = async () => {
    const code = overlay.querySelector("#join-code").value.trim();
    if (!code) return;
    try {
      const res = await api(`/servers/join/${code}`, { method: "POST" });
      state.servers = await api("/servers");
      closeModal();
      await selectServer(res.server_id);
    } catch (e) { toast(e.message); }
  };
}

/* ---------------- MODAL: SERVER SETTINGS (editar, convite, excluir, cargos, membros) ---------------- */
function showServerSettingsModal(tab = "overview") {
  const sd = state.serverDetail;
  const isOwner = sd.owner_id === state.user.id;
  const canManageRoles = isOwnerOrHasPerm("can_manage_roles");
  const canManageMembers = canManageRoles || isOwnerOrHasPerm("can_kick_members");
  const allowedTabs = new Set(["overview", "invite"]);
  if (canManageRoles) allowedTabs.add("roles");
  if (canManageMembers) allowedTabs.add("members");
  if (!allowedTabs.has(tab)) tab = "overview";

  const overlay = openModal(`
    <div class="modal-header">
      <h2>Configurações do servidor</h2>
      <div class="tab-row">
        <button class="tab-btn ${tab === "overview" ? "active" : ""}" data-tab="overview">Visão geral</button>
        ${canManageRoles ? `<button class="tab-btn ${tab === "roles" ? "active" : ""}" data-tab="roles">Cargos</button>` : ""}
        ${canManageMembers ? `<button class="tab-btn ${tab === "members" ? "active" : ""}" data-tab="members">Membros</button>` : ""}
        <button class="tab-btn ${tab === "invite" ? "active" : ""}" data-tab="invite">Convites</button>
      </div>
    </div>
    <div class="modal-body" id="settings-tab-body"></div>
  `);

  overlay.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.onclick = () => showServerSettingsModal(btn.dataset.tab);
  });

  const body = overlay.querySelector("#settings-tab-body");
  if (tab === "overview") renderOverviewTab(body, isOwner);
  if (tab === "roles") renderRolesTab(body);
  if (tab === "members") renderMembersTab(body);
  if (tab === "invite") renderInviteTab(body, isOwner);
}

function renderOverviewTab(body, isOwner) {
  const sd = state.serverDetail;
  const canManage = isOwnerOrHasPerm("can_manage_server");
  body.innerHTML = `
    <label>NOME DO SERVIDOR</label>
    <input type="text" id="edit-server-name" value="${escapeHtml(sd.name)}" ${canManage ? "" : "disabled"} />
    ${canManage ? "" : '<p class="profile-help">Somente o dono ou alguém autorizado pode alterar o servidor.</p>'}
    <div style="margin-top:20px; display:flex; justify-content:space-between; align-items:center;">
      ${canManage ? '<button class="btn btn-primary" id="save-overview">Salvar alterações</button>' : "<span></span>"}
      ${isOwner ? '<button class="btn btn-danger" id="delete-server">Excluir servidor</button>' : ""}
    </div>
  `;
  const saveButton = body.querySelector("#save-overview");
  if (saveButton) saveButton.onclick = async () => {
    const name = body.querySelector("#edit-server-name").value.trim();
    try {
      await api(`/servers/${sd.id}`, { method: "PATCH", body: { name } });
      await refreshBoth();
      toast("Servidor atualizado.");
    } catch (e) { toast(e.message); }
  };
  const delBtn = body.querySelector("#delete-server");
  if (delBtn) delBtn.onclick = async () => {
    if (!confirm(`Excluir "${sd.name}" permanentemente? Isso não pode ser desfeito.`)) return;
    try {
      await api(`/servers/${sd.id}`, { method: "DELETE" });
      state.servers = state.servers.filter((s) => s.id !== sd.id);
      closeModal();
      if (state.servers.length) await selectServer(state.servers[0].id);
      else { state.currentServerId = null; state.serverDetail = null; renderApp(); }
    } catch (e) { toast(e.message); }
  };
}

const PERM_LABELS = {
  can_manage_server: "Gerenciar servidor",
  can_manage_roles: "Gerenciar cargos",
  can_manage_channels: "Gerenciar canais",
  can_kick_members: "Remover membros",
  can_manage_messages: "Gerenciar mensagens",
};

function renderRolesTab(body) {
  const sd = state.serverDetail;
  if (!isOwnerOrHasPerm("can_manage_roles")) return showServerSettingsModal("overview");
  const owner = sd.owner_id === state.user.id;
  body.innerHTML = `
    <button class="btn btn-primary" id="new-role-btn" style="margin-bottom:12px;">+ Criar cargo</button>
    <div id="roles-list"></div>
  `;
  const list = body.querySelector("#roles-list");
  sd.roles.forEach((role) => {
    const protectedRole = role.is_default || role.can_manage_server || role.can_manage_roles;
    const manageable = owner || !protectedRole;
    const row = document.createElement("div");
    row.className = "list-row";
    row.innerHTML = `
      <span class="pill" style="background:${role.color}22; color:${role.color};">
        <span style="width:8px;height:8px;border-radius:50%;background:${role.color};display:inline-block;"></span>
        ${escapeHtml(role.name)}
      </span>
      <div style="display:flex; gap:8px;">
        ${manageable ? `<button class="btn btn-ghost" data-edit="${role.id}">Editar</button>` : '<span class="pill">Protegido</span>'}
        ${!role.is_default && manageable ? `<button class="btn btn-ghost" data-del="${role.id}" style="color:var(--red)">Excluir</button>` : ""}
      </div>
    `;
    list.appendChild(row);
  });
  list.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => showRoleEditModal(sd.roles.find((r) => r.id == b.dataset.edit))));
  list.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    if (!confirm("Excluir este cargo?")) return;
    try { await api(`/roles/${b.dataset.del}`, { method: "DELETE" }); await refreshBoth(); showServerSettingsModal("roles"); }
    catch (e) { toast(e.message); }
  }));
  body.querySelector("#new-role-btn").onclick = () => showRoleEditModal(null);
}

function showRoleEditModal(role) {
  if (!isOwnerOrHasPerm("can_manage_roles")) return showServerSettingsModal("overview");
  const owner = state.serverDetail.owner_id === state.user.id;
  if (role && !owner && (role.is_default || role.can_manage_server || role.can_manage_roles)) {
    toast("Somente o dono pode editar este cargo administrativo.");
    return showServerSettingsModal("roles");
  }
  const isNew = !role;
  const overlay = openModal(`
    <div class="modal-header"><h2>${isNew ? "Criar cargo" : "Editar cargo"}</h2></div>
    <div class="modal-body">
      <label>NOME DO CARGO</label>
      <input type="text" id="role-name" value="${role ? escapeHtml(role.name) : ""}" ${role?.is_default ? "disabled" : ""} />
      <label>COR</label>
      <input type="color" id="role-color" value="${role ? role.color : "#5865f2"}" />
      <label>PERMISSÕES</label>
      ${Object.entries(PERM_LABELS).map(([key, label]) => `
        <div class="checkbox-row">
          <input type="checkbox" id="perm-${key}" ${role && role[key] ? "checked" : ""}
            ${!owner && (key === "can_manage_server" || key === "can_manage_roles" || !isOwnerOrHasPerm(key)) ? "disabled" : ""} />
          <label for="perm-${key}" style="margin:0; font-weight:400; color:var(--text-normal); text-transform:none; letter-spacing:0;">${label}</label>
        </div>
      `).join("")}
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="cancel-role">Cancelar</button>
      <button class="btn btn-primary" id="save-role">${isNew ? "Criar" : "Salvar"}</button>
    </div>
  `);
  overlay.querySelector("#cancel-role").onclick = () => showServerSettingsModal("roles");
  overlay.querySelector("#save-role").onclick = async () => {
    const body = {
      name: overlay.querySelector("#role-name").value.trim(),
      color: overlay.querySelector("#role-color").value,
    };
    Object.keys(PERM_LABELS).forEach((key) => (body[key] = overlay.querySelector(`#perm-${key}`).checked));
    try {
      if (isNew) await api(`/roles/server/${state.currentServerId}`, { method: "POST", body });
      else await api(`/roles/${role.id}`, { method: "PATCH", body });
      await refreshBoth();
      showServerSettingsModal("roles");
    } catch (e) { toast(e.message); }
  };
}

function renderMembersTab(body) {
  const sd = state.serverDetail;
  const canKick = isOwnerOrHasPerm("can_kick_members");
  const canAssign = isOwnerOrHasPerm("can_manage_roles");

  body.innerHTML = `<div id="members-list"></div>`;
  const list = body.querySelector("#members-list");
  sd.members.forEach((m) => {
    const canAlterRoles = canAssign && (sd.owner_id === state.user.id || (!m.is_owner && m.user_id !== state.user.id));
    const row = document.createElement("div");
    row.className = "list-row";
    row.innerHTML = `
      <div style="display:flex; align-items:center; gap:10px;">
        ${avatarHtml(m, 32)}
        <div>
          <div style="color:var(--text-bright); font-size:14px;">${escapeHtml(m.username)} ${m.is_owner ? "👑" : ""}</div>
          <div style="font-size:12px; color:var(--text-muted);">${m.roles.map((r) => escapeHtml(r.name)).join(", ") || "sem cargos"}</div>
        </div>
      </div>
      <div style="display:flex; gap:8px;">
        ${canAlterRoles ? `<button class="btn btn-ghost" data-roles="${m.member_id}">Cargos</button>` : ""}
        ${canKick && !m.is_owner && m.user_id !== state.user.id ? `<button class="btn btn-ghost" data-kick="${m.member_id}" style="color:var(--red)">Remover</button>` : ""}
      </div>
    `;
    list.appendChild(row);
  });
  list.querySelectorAll("[data-roles]").forEach((b) => (b.onclick = () => showAssignRolesModal(sd.members.find((m) => m.member_id == b.dataset.roles))));
  list.querySelectorAll("[data-kick]").forEach((b) => (b.onclick = async () => {
    if (!confirm("Remover este membro do servidor?")) return;
    try { await api(`/members/server/${sd.id}/${b.dataset.kick}`, { method: "DELETE" }); await refreshBoth(); showServerSettingsModal("members"); }
    catch (e) { toast(e.message); }
  }));
}

function showAssignRolesModal(member) {
  const sd = state.serverDetail;
  const owner = sd.owner_id === state.user.id;
  if (!isOwnerOrHasPerm("can_manage_roles") || (!owner && (member.is_owner || member.user_id === state.user.id))) {
    toast("Você não pode alterar os cargos deste membro.");
    return showServerSettingsModal("members");
  }
  const assignedIds = new Set(member.roles.map((r) => r.id));
  const manageableRoles = sd.roles.filter((r) => !r.is_default && (owner || (!r.can_manage_server && !r.can_manage_roles)));
  const overlay = openModal(`
    <div class="modal-header"><h2>Cargos de ${escapeHtml(member.username)}</h2></div>
    <div class="modal-body">
      ${manageableRoles.map((r) => `
        <div class="checkbox-row">
          <input type="checkbox" id="assign-${r.id}" ${assignedIds.has(r.id) ? "checked" : ""} />
          <label for="assign-${r.id}" style="margin:0; font-weight:400; text-transform:none; letter-spacing:0; color:${r.color};">${escapeHtml(r.name)}</label>
        </div>
      `).join("")}
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="cancel-assign">Voltar</button>
      <button class="btn btn-primary" id="save-assign">Salvar</button>
    </div>
  `);
  overlay.querySelector("#cancel-assign").onclick = () => showServerSettingsModal("members");
  overlay.querySelector("#save-assign").onclick = async () => {
    try {
      for (const r of manageableRoles) {
        const checked = overlay.querySelector(`#assign-${r.id}`).checked;
        const was = assignedIds.has(r.id);
        if (checked && !was) await api(`/roles/${r.id}/assign/${member.member_id}`, { method: "POST" });
        if (!checked && was) await api(`/roles/${r.id}/assign/${member.member_id}`, { method: "DELETE" });
      }
      await refreshBoth();
      showServerSettingsModal("members");
    } catch (e) { toast(e.message); }
  };
}

function renderInviteTab(body, isOwner) {
  const sd = state.serverDetail;
  const canRegenerate = isOwner || isOwnerOrHasPerm("can_manage_server");
  body.innerHTML = `
    <p style="color:var(--text-muted); font-size:14px;">Compartilhe este código para convidar pessoas ao servidor.</p>
    <div class="invite-code-box">
      <span id="invite-code-text">${sd.invite_code}</span>
      <button class="btn btn-ghost" id="copy-invite">Copiar</button>
    </div>
    ${canRegenerate ? '<button class="btn btn-danger" id="regen-invite" style="margin-top:16px;">Gerar novo código</button>' : ""}
  `;
  body.querySelector("#copy-invite").onclick = () => {
    navigator.clipboard.writeText(sd.invite_code);
    toast("Código copiado!");
  };
  const regenBtn = body.querySelector("#regen-invite");
  if (regenBtn) regenBtn.onclick = async () => {
    try {
      const res = await api(`/servers/${sd.id}/invite/regenerate`, { method: "POST" });
      sd.invite_code = res.invite_code;
      renderInviteTab(body, isOwner);
    } catch (e) { toast(e.message); }
  };
}

async function refreshBoth() {
  state.serverDetail = await api(`/servers/${state.currentServerId}`);
  state.servers = await api("/servers");
  renderApp();
}

function isOwnerOrHasPerm(permKey) {
  const sd = state.serverDetail;
  if (!sd) return false;
  return Boolean(sd.current_user_permissions?.is_owner || sd.current_user_permissions?.[permKey]);
}

/* ---------------- CHANNEL CREATE/EDIT/DELETE ---------------- */
function showCreateChannelModal(type) {
  const overlay = openModal(`
    <div class="modal-header"><h2>Criar canal</h2></div>
    <div class="modal-body">
      <label>TIPO DE CANAL</label>
      <select id="new-channel-type">
        <option value="text" ${type === "text" ? "selected" : ""}>Texto</option>
        <option value="voice" ${type === "voice" ? "selected" : ""}>Voz</option>
      </select>
      <label>NOME DO CANAL</label>
      <input type="text" id="new-channel-name" placeholder="novo-canal" />
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="cancel-channel">Cancelar</button>
      <button class="btn btn-primary" id="confirm-channel">Criar canal</button>
    </div>
  `);
  overlay.querySelector("#cancel-channel").onclick = closeModal;
  overlay.querySelector("#confirm-channel").onclick = async () => {
    const name = overlay.querySelector("#new-channel-name").value.trim();
    const chType = overlay.querySelector("#new-channel-type").value;
    if (!name) return;
    try {
      await api(`/channels/server/${state.currentServerId}`, { method: "POST", body: { name, type: chType } });
      closeModal();
      await refreshServerDetail();
    } catch (e) { toast(e.message); }
  };
}

async function renameChannel(channel) {
  const name = prompt("Novo nome do canal:", channel.name);
  if (!name || !name.trim()) return;
  try {
    await api(`/channels/${channel.id}`, { method: "PATCH", body: { name: name.trim() } });
    await refreshServerDetail();
  } catch (e) { toast(e.message); }
}

async function deleteChannel(channel) {
  if (!confirm(`Excluir o canal #${channel.name}?`)) return;
  try {
    await api(`/channels/${channel.id}`, { method: "DELETE" });
    if (state.currentChannelId === channel.id) state.currentChannelId = null;
    await refreshServerDetail();
  } catch (e) { toast(e.message); }
}

/* ---------------- SEND MESSAGE ---------------- */
function sendMessage(text) {
  if (!text.trim() || !state.currentChannelId) return;
  state.socket.emit("send_message", { channelId: state.currentChannelId, content: text.trim() });
}

/* ---------------- UTIL ---------------- */
function escapeHtml(str) {
  return (str || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtTime(iso) {
  const value = /(?:z|[+-]\d{2}:?\d{2})$/i.test(iso || "") ? iso : `${iso}Z`;
  const d = new Date(value);
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

/* ============================================================
   RENDER
   ============================================================ */
function renderApp() {
  if (!state.user) return;
  const sd = state.serverDetail;

  appRoot.innerHTML = `
    <header class="app-topbar">
      <div class="app-brand" aria-label="JanjaFDP">
        <img src="${logoUrl}" class="brand-logo" alt="Logo JanjaFDP" />
        <span class="brand-word">Janja<strong>FDP</strong></span>
      </div>
      <button class="topbar-profile" id="brand-profile-btn" title="Editar perfil">
        ${avatarHtml(state.user, 26)}
        <span>${escapeHtml(state.user.username)}</span>
      </button>
    </header>
    <div class="app-shell">
      <div class="server-rail" id="server-rail"></div>
      ${sd ? `
      <div class="sidebar">
        <div class="sidebar-header" id="sidebar-server-name">${escapeHtml(sd.name)} <span style="font-size:11px;">⚙️</span></div>
        <div class="sidebar-body" id="channel-list"></div>
        ${state.voice.channelId ? `<div class="voice-bar" id="voice-bar"></div>` : ""}
        <div class="user-panel">
          <button class="user-panel-left" id="open-profile-panel" title="Editar perfil">
            ${avatarHtml(state.user, 32, { status: true })}
            <div class="user-panel-copy">
              <div class="uname">${escapeHtml(state.user.username)}</div>
              <div class="utag">${escapeHtml(state.user.custom_status || "Online")}</div>
            </div>
          </button>
          <div class="user-panel-actions">
            <button class="icon-btn" id="profile-settings-btn" title="Editar perfil">⚙️</button>
            <button class="icon-btn" id="logout-btn" title="Sair">⏻</button>
          </div>
        </div>
      </div>
      <div class="chat-main" id="chat-main"></div>
      <div class="members-sidebar" id="members-sidebar"></div>
      ` : `
      <div class="chat-main" style="align-items:center; justify-content:center; display:flex;">
        <div style="text-align:center; color:var(--text-muted);">
          <h2 style="color:var(--text-bright);">Você ainda não tem servidores</h2>
          <p>Crie um novo ou entre com um código de convite.</p>
        </div>
      </div>
      `}
    </div>
  `;

  renderServerRail();
  document.getElementById("logout-btn")?.addEventListener("click", logout);
  document.getElementById("brand-profile-btn")?.addEventListener("click", showProfileModal);
  document.getElementById("open-profile-panel")?.addEventListener("click", showProfileModal);
  document.getElementById("profile-settings-btn")?.addEventListener("click", showProfileModal);
  document.getElementById("sidebar-server-name")?.addEventListener("click", () => showServerSettingsModal("overview"));

  if (sd) {
    renderChannelList();
    renderChatMain();
    renderMembersSidebar();
    if (state.voice.channelId) renderVoiceBar();
  }
}

function renderServerRail() {
  const rail = document.getElementById("server-rail");
  rail.innerHTML = "";

  state.servers.forEach((s) => {
    const wrap = document.createElement("div");
    wrap.className = "server-icon-wrap";
    const active = s.id === state.currentServerId;
    wrap.innerHTML = `
      ${active ? '<div class="server-pill"></div>' : ""}
      <button class="server-icon ${active ? "active" : ""}" title="${escapeHtml(s.name)}">${initials(s.name)}</button>
    `;
    wrap.querySelector("button").onclick = () => selectServer(s.id);
    rail.appendChild(wrap);
  });

  const divider = document.createElement("div");
  divider.style.cssText = "width:32px;height:2px;background:var(--border);border-radius:1px;margin:4px 0;";
  rail.appendChild(divider);

  const addBtn = document.createElement("button");
  addBtn.className = "server-icon add";
  addBtn.title = "Adicionar servidor";
  addBtn.textContent = "+";
  addBtn.onclick = showCreateServerModal;
  rail.appendChild(addBtn);

  const joinBtn = document.createElement("button");
  joinBtn.className = "server-icon add";
  joinBtn.title = "Entrar com convite";
  joinBtn.textContent = "🔗";
  joinBtn.style.fontSize = "16px";
  joinBtn.onclick = showJoinServerModal;
  rail.appendChild(joinBtn);
}

function renderChannelList() {
  const sd = state.serverDetail;
  const container = document.getElementById("channel-list");
  container.innerHTML = "";

  const textChannels = sd.channels.filter((c) => c.type === "text");
  const voiceChannels = sd.channels.filter((c) => c.type === "voice");
  const canManageChannels = isOwnerOrHasPerm("can_manage_channels");

  function section(title, channels, type) {
    const label = document.createElement("div");
    label.className = "category-label";
    label.innerHTML = `<span>${title}</span>${canManageChannels ? '<button class="add-btn">+</button>' : ""}`;
    if (canManageChannels) label.querySelector(".add-btn").onclick = () => showCreateChannelModal(type);
    container.appendChild(label);

    channels.forEach((ch) => {
      const row = document.createElement("div");
      const active = ch.id === state.currentChannelId || (type === "voice" && state.voice.channelId === ch.id);
      row.className = "channel-item" + (active ? " active" : "");
      row.innerHTML = `
        <div class="left">${type === "voice" ? "🔊" : "#"} ${escapeHtml(ch.name)}</div>
        ${canManageChannels ? '<span class="gear">⚙️</span>' : ""}
      `;
      row.querySelector(".left").onclick = () => selectChannel(ch.id, type);
      const gear = row.querySelector(".gear");
      if (gear) {
        gear.onclick = (e) => {
          e.stopPropagation();
          const choice = prompt("Digite 'renomear' ou 'excluir'");
          if (choice === "renomear") renameChannel(ch);
          if (choice === "excluir") deleteChannel(ch);
        };
      }
      container.appendChild(row);

      if (type === "voice" && state.voice.channelId === ch.id) {
        const partWrap = document.createElement("div");
        partWrap.className = "voice-participants";
        partWrap.innerHTML = `
          <div class="voice-participant">${avatarHtml(state.user, 20)} <span>${escapeHtml(state.user.username)} (você)</span></div>
          ${Object.values(state.voice.participants).map((participant) => `
            <div class="voice-participant">
              ${avatarHtml(participant, 20)}
              <span>${escapeHtml(participant.username || "Participante")}${participant.screen ? " · 🖥️ ao vivo" : participant.camera ? " · 📹" : ""}</span>
            </div>
          `).join("")}
        `;
        container.appendChild(partWrap);
      }
    });
  }

  section("CANAIS DE TEXTO", textChannels, "text");
  section("CANAIS DE VOZ", voiceChannels, "voice");
}

function renderVoiceBar() {
  const bar = document.getElementById("voice-bar");
  if (!bar) return;
  const ch = state.serverDetail.channels.find((c) => c.id === state.voice.channelId);
  bar.innerHTML = `
    <button class="voice-bar-title" id="open-call-view">
      <span class="voice-live-dot"></span>
      <span><strong>Conectado</strong><small>${ch ? escapeHtml(ch.name) : "voz"} · abrir chamada</small></span>
    </button>
    <div class="voice-bar-controls">
      <button id="mute-btn" class="${state.voice.muted ? "muted" : ""}">${state.voice.muted ? "Ativar mic" : "Mutar"}</button>
      <button id="share-btn" class="${state.voice.screenSharing ? "active" : ""}">${state.voice.screenSharing ? "Parar tela" : "Tela"}</button>
      <button id="leave-voice-btn" class="leave">Sair</button>
    </div>
  `;
  bar.querySelector("#open-call-view").onclick = openVoiceCall;
  bar.querySelector("#mute-btn").onclick = toggleMute;
  bar.querySelector("#share-btn").onclick = () => {
    if (state.voice.screenSharing) stopScreenShare();
    else showScreenShareModal();
  };
  bar.querySelector("#leave-voice-btn").onclick = leaveVoiceChannel;
}

function renderChatMain() {
  const sd = state.serverDetail;
  const container = document.getElementById("chat-main");
  const channel = sd.channels.find((c) => c.id === state.currentChannelId);

  container.innerHTML = `
    <div class="chat-header">
      <div class="chat-header-left">${channel ? "# " + escapeHtml(channel.name) : "Selecione um canal"}</div>
      <div class="chat-header-right">
        <span id="toggle-members" title="Membros" style="cursor:pointer;">👥</span>
      </div>
    </div>
    <div class="messages" id="messages"></div>
    <div class="typing-indicator" id="typing-indicator"></div>
    <div class="chat-input-wrap">
      <div class="chat-input-box">
        <input type="text" id="message-input" placeholder="${channel ? `Conversar em #${channel.name}` : "Selecione um canal"}" ${channel ? "" : "disabled"} />
        <button class="icon-btn" id="send-btn">➤</button>
      </div>
    </div>
  `;

  const input = document.getElementById("message-input");
  let typingTimeout;
  input?.addEventListener("input", () => {
    if (!state.currentChannelId) return;
    clearTimeout(typingTimeout);
    state.socket.emit("typing", { channelId: state.currentChannelId });
  });
  input?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      sendMessage(input.value);
      input.value = "";
    }
  });
  document.getElementById("send-btn")?.addEventListener("click", () => {
    sendMessage(input.value);
    input.value = "";
  });
  document.getElementById("toggle-members")?.addEventListener("click", () => {
    const ms = document.getElementById("members-sidebar");
    ms.classList.toggle("hidden");
  });

  renderMessages();
}

function renderMessages() {
  const el = document.getElementById("messages");
  if (!el) return;
  const sd = state.serverDetail;
  const channel = sd.channels.find((c) => c.id === state.currentChannelId);
  const msgs = state.messages[state.currentChannelId] || [];

  let html = "";
  if (channel) {
    html += `
      <div class="chat-welcome">
        <div class="icon-circle">#</div>
        <h2>Bem-vindo a #${escapeHtml(channel.name)}!</h2>
        <p>Este é o início do canal #${escapeHtml(channel.name)}.</p>
      </div>
    `;
  }

  let lastAuthor = null;
  msgs.forEach((m) => {
    const grouped = lastAuthor === m.user_id;
    const member = sd.members.find((candidate) => candidate.user_id === m.user_id);
    const messageProfile = member ? { ...m, ...member } : m;
    lastAuthor = m.user_id;
    html += `
      <div class="message-row">
        <div class="avatar-slot">
          ${grouped ? "" : avatarHtml(messageProfile, 40)}
        </div>
        <div class="message-content">
          ${grouped ? "" : `<div class="message-head"><span class="message-author">${escapeHtml(m.username)}</span><span class="message-time">${fmtTime(m.created_at)}</span></div>`}
          <div class="message-text">${escapeHtml(m.content)}</div>
        </div>
      </div>
    `;
  });

  el.innerHTML = html;
  el.scrollTop = el.scrollHeight;
}

function renderMembersSidebar() {
  const sd = state.serverDetail;
  const container = document.getElementById("members-sidebar");
  container.innerHTML = `<div class="member-group-label">MEMBROS — ${sd.members.length}</div>`;
  sd.members.forEach((m) => {
    const row = document.createElement("div");
    row.className = "member-row";
    const topRole = m.roles[0];
    row.innerHTML = `
      ${avatarHtml(m, 28, { status: true })}
      <div class="member-copy">
        <span class="mname" style="color:${topRole ? topRole.color : "var(--text-normal)"};">${m.is_owner ? "👑 " : ""}${escapeHtml(m.username)}</span>
        ${m.custom_status ? `<small>${escapeHtml(m.custom_status)}</small>` : ""}
      </div>
    `;
    container.appendChild(row);
  });
}

/* ---------------- INIT ---------------- */
async function initializeApp() {
  try {
    const session = await window.janjaAuth?.getSession();
    if (session?.access_token) {
      state.token = session.access_token;
      await boot();
      return;
    }
  } catch (error) {
    console.warn("Não foi possível restaurar a sessão", error);
  }
  authScreen.classList.remove("hidden");
  renderAuthMode();
}

initializeApp();
