(() => {
  const cfg = window.AI_OFFICE_CONFIG || {};
  const BASE = (cfg.RELAY_BASE_URL || "").replace(/\/$/, "");
  const CLIENT_ID = cfg.GOOGLE_CLIENT_ID || "";

  const TOKEN_KEY = "ai_office_session_token";
  const USER_KEY = "ai_office_session_user";
  const MODE_KEY = "ai_office_room_mode";
  const TURNS_KEY = "ai_office_room_turns";

  const $ = (id) => document.getElementById(id);

  let officeTimer = null;
  let roomTimer = null;
  let hiddenBeforeTs = null;
  let lastItems = [];

  function getToken() {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  }

  function setSession(token, user) {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(USER_KEY, JSON.stringify(user || {}));
  }

  function clearSession() {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
  }

  async function apiFetch(path, options = {}) {
    const token = getToken();
    const headers = Object.assign(
      { "Content-Type": "application/json" },
      options.headers || {},
      token ? { Authorization: `Bearer ${token}` } : {}
    );
    const resp = await fetch(`${BASE}${path}`, Object.assign({}, options, { headers }));
    if (resp.status === 401) {
      logout(true);
      throw new Error("세션이 만료되었습니다. 다시 로그인해 주세요.");
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.detail || `요청 실패 (${resp.status})`);
    }
    return data;
  }

  function showLogin(msg = "") {
    stopPolling();
    $("login-screen").classList.remove("hidden");
    $("main-screen").classList.add("hidden");
    const err = $("login-error");
    if (msg) {
      err.textContent = msg;
      err.classList.remove("hidden");
    } else {
      err.classList.add("hidden");
    }
  }

  function showMain() {
    $("login-screen").classList.add("hidden");
    $("main-screen").classList.remove("hidden");
    try {
      const user = JSON.parse(sessionStorage.getItem(USER_KEY) || "{}");
      $("user-email-badge").textContent = user.email || "";
    } catch {
      $("user-email-badge").textContent = "";
    }
    syncModeUI();
    refreshAll();
    startPolling();
  }

  function logout(expired = false) {
    clearSession();
    showLogin(expired ? "로그인 세션이 만료되어 다시 로그인해 주세요." : "");
  }

  function initGoogleSignIn() {
    if (!window.google || !window.google.accounts || !CLIENT_ID || CLIENT_ID.startsWith("YOUR-")) {
      return;
    }
    window.google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: async (res) => {
        try {
          const data = await fetch(`${BASE}/api/auth/google`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id_token: res.credential }),
          }).then(async (r) => {
            const j = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(j.detail || "로그인 실패");
            return j;
          });
          setSession(data.token, data.user);
          showMain();
        } catch (err) {
          showLogin(err.message || "Google 로그인에 실패했습니다.");
        }
      },
    });
    const wrap = $("google-btn-wrap");
    wrap.innerHTML = "";
    window.google.accounts.id.renderButton(wrap, {
      theme: "outline",
      size: "large",
      text: "signin_with",
      width: 260,
    });
  }

  function startPolling() {
    stopPolling();
    officeTimer = setInterval(refreshAll, 25000);
    roomTimer = setInterval(refreshAll, 28000);
  }

  function stopPolling() {
    if (officeTimer) clearInterval(officeTimer);
    if (roomTimer) clearInterval(roomTimer);
    officeTimer = null;
    roomTimer = null;
  }

  async function refreshAll() {
    if (!getToken() || !BASE || BASE.includes("YOUR-RENDER-SERVICE")) return;
    try {
      const data = await apiFetch("/api/agent-chat/feed");
      lastItems = data.items || [];
      renderOfficeFeed(lastItems);
      renderRoomMessages(lastItems);
      await ackDisplayedDoneItems(lastItems);
    } catch (err) {
      $("office-status").textContent = err.message;
    }
  }

  async function ackDisplayedDoneItems(items) {
    const unacked = items
      .filter((it) => it.status === "done" && !it.acked)
      .map((it) => it.id);
    if (unacked.length === 0) return;
    try {
      await apiFetch("/api/muse-chat/ack", {
        method: "POST",
        body: JSON.stringify({ ids: unacked }),
      });
    } catch {
      // ignore ack background failure
    }
  }

  function formatTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function stripTurnPrefix(text) {
    return (text || "").replace(/^\[자동 회의\s+\d+\/\d+\]\s*주제:\s*/, "");
  }

  function renderOfficeFeed(items) {
    const wrap = $("office-feed");
    wrap.innerHTML = "";
    const recent = [...items].reverse().slice(0, 30);
    if (recent.length === 0) {
      wrap.innerHTML = '<div class="status-text">아직 지시 내역이 없습니다.</div>';
      return;
    }
    for (const it of recent) {
      const card = document.createElement("div");
      card.className = "office-item";
      const who = it.source === "pickle" ? "피클 AI" : "메타 뮤즈";
      const stateLabel = it.status === "done" ? "답변 완료" : "대기 중";
      const badge = it.max_turns > 1 ? ` · 회의 ${it.turn_index}/${it.max_turns}` : "";
      card.innerHTML = `
        <div class="office-item-head">
          <span>${who}${badge}</span>
          <span>${stateLabel} · ${formatTime(it.created_at)}</span>
        </div>
        <div class="office-q"></div>
        ${it.reply ? '<div class="office-a"></div>' : '<div class="status-text">다음 답변을 기다려요...</div>'}
      `;
      card.querySelector(".office-q").textContent = it.message;
      if (it.reply) {
        card.querySelector(".office-a").textContent = it.reply;
      }
      wrap.appendChild(card);
    }
  }

  function renderRoomMessages(items) {
    const wrap = $("room-messages");
    const wasAtBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 60;
    wrap.innerHTML = "";

    const visible = hiddenBeforeTs
      ? items.filter((it) => (it.created_at || "") > hiddenBeforeTs)
      : items;

    if (visible.length === 0) {
      wrap.innerHTML = '<div class="relay-badge-row"><span class="relay-badge">새 대화를 시작해 보세요</span></div>';
      return;
    }

    for (const it of visible) {
      const isMeeting = (it.max_turns || 1) > 1;
      const turn = it.turn_index || 1;
      const maxTurns = it.max_turns || 1;
      const isPickleTurn = it.source === "pickle";

      // 1턴은 우진(노란 말풍선), 2턴 이후 중계문은 가운데 한 줄 배지로 접기
      if (isMeeting && turn >= 2) {
        const targetLabel = isPickleTurn ? "피클AI에게 전달 중" : "메타 뮤즈에게 전달 중";
        const badgeRow = document.createElement("div");
        badgeRow.className = "relay-badge-row";
        badgeRow.innerHTML = `<span class="relay-badge">🤝 회의 ${turn}/${maxTurns} · ${targetLabel}</span>`;
        wrap.appendChild(badgeRow);
      } else {
        const userRow = document.createElement("div");
        userRow.className = "msg-row user";
        const displayMsg = isMeeting && turn === 1 ? stripTurnPrefix(it.message) : it.message;
        const turnChip = isMeeting ? `<span class="turn-badge">회의 ${turn}/${maxTurns}</span>` : "";
        userRow.innerHTML = `
          <div class="msg-col">
            <div class="msg-name">${turnChip}</div>
            <div class="bubble user"></div>
            <div class="msg-meta">${formatTime(it.created_at)}</div>
          </div>
        `;
        userRow.querySelector(".bubble.user").textContent = displayMsg;
        wrap.appendChild(userRow);
      }

      if (it.status === "done" && it.reply) {
        const agentRow = document.createElement("div");
        agentRow.className = "msg-row agent";
        const roleClass = isPickleTurn ? "pickle" : "muse";
        const roleIcon = isPickleTurn ? "ㅈ" : "M";
        const roleName = isPickleTurn ? "피클 AI" : "메타 뮤즈";
        const turnChip = isMeeting ? `<span class="turn-badge">회의 ${turn}/${maxTurns}</span>` : "";
        agentRow.innerHTML = `
          <div class="avatar ${roleClass}">${roleIcon}</div>
          <div class="msg-col">
            <div class="msg-name">${roleName} ${turnChip}</div>
            <div class="bubble ${roleClass}"></div>
            <div class="msg-meta">${formatTime(it.replied_at)}</div>
          </div>
        `;
        agentRow.querySelector(`.bubble.${roleClass}`).textContent = it.reply;
        wrap.appendChild(agentRow);
      } else {
        const waitRow = document.createElement("div");
        waitRow.className = "relay-badge-row";
        const who = isPickleTurn ? "피클 AI" : "메타 뮤즈";
        waitRow.innerHTML = `<span class="relay-badge">⏳ ${who} · 다음 답변을 기다려요</span>`;
        wrap.appendChild(waitRow);
      }
    }

    if (wasAtBottom) {
      wrap.scrollTop = wrap.scrollHeight;
    }
  }

  function getRoomMode() {
    return sessionStorage.getItem(MODE_KEY) || "single";
  }

  function getRoomTurns() {
    const val = parseInt(sessionStorage.getItem(TURNS_KEY) || "4", 10);
    return [4, 6, 8].includes(val) ? val : 4;
  }

  function syncModeUI() {
    const mode = getRoomMode();
    const turns = getRoomTurns();
    const isMeeting = mode === "meeting";

    $("mode-single").classList.toggle("active", !isMeeting);
    $("mode-meeting").classList.toggle("active", isMeeting);
    $("turns-pills").classList.toggle("hidden", !isMeeting);

    document.querySelectorAll(".pill-btn").forEach((btn) => {
      btn.classList.toggle("active", parseInt(btn.dataset.turns, 10) === turns);
    });

    if (isMeeting) {
      $("mode-hint").textContent = `뮤즈와 피클이 주제를 ${turns}턴 동안 번갈아 자동 회의합니다.`;
      $("room-input").placeholder = `자동 회의(${turns}턴) 주제를 입력하세요...`;
    } else {
      $("mode-hint").textContent = "메타 뮤즈에게 1회 질문을 보냅니다.";
      $("room-input").placeholder = "질문을 입력하세요...";
    }
  }

  async function sendFromOffice() {
    const msg = $("office-input").value.trim();
    if (!msg) return;
    const source = $("office-target").value;
    $("office-send-btn").disabled = true;
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({ message: msg, source, meeting_turns: 1 }),
      });
      $("office-input").value = "";
      $("office-status").textContent = "지시를 보냈습니다. 다음 답변을 기다려요.";
      await refreshAll();
    } catch (err) {
      $("office-status").textContent = err.message;
    } finally {
      $("office-send-btn").disabled = false;
    }
  }

  async function sendFromRoom() {
    const msg = $("room-input").value.trim();
    if (!msg) return;
    const isMeeting = getRoomMode() === "meeting";
    const turns = isMeeting ? getRoomTurns() : 1;
    $("room-send-btn").disabled = true;
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({
          message: msg,
          source: isMeeting ? "agent-room" : "web",
          meeting_turns: turns,
          topic: isMeeting ? msg : null,
        }),
      });
      $("room-input").value = "";
      $("room-sync-status").textContent = isMeeting
        ? `자동 회의(${turns}턴) 시작 · 다음 답변을 기다려요`
        : "전송 완료 · 다음 답변을 기다려요";
      await refreshAll();
    } catch (err) {
      $("room-sync-status").textContent = err.message;
    } finally {
      $("room-send-btn").disabled = false;
    }
  }

  function bindEvents() {
    $("tab-office").addEventListener("click", () => {
      $("tab-office").classList.add("active");
      $("tab-room").classList.remove("active");
      $("panel-office").classList.remove("hidden");
      $("panel-room").classList.add("hidden");
    });

    $("tab-room").addEventListener("click", () => {
      $("tab-room").classList.add("active");
      $("tab-office").classList.remove("active");
      $("panel-room").classList.remove("hidden");
      $("panel-office").classList.add("hidden");
      const wrap = $("room-messages");
      wrap.scrollTop = wrap.scrollHeight;
    });

    $("btn-refresh").addEventListener("click", refreshAll);
    $("btn-logout").addEventListener("click", () => logout(false));

    $("office-send-btn").addEventListener("click", sendFromOffice);
    $("room-send-btn").addEventListener("click", sendFromRoom);

    $("mode-single").addEventListener("click", () => {
      sessionStorage.setItem(MODE_KEY, "single");
      syncModeUI();
    });

    $("mode-meeting").addEventListener("click", () => {
      sessionStorage.setItem(MODE_KEY, "meeting");
      syncModeUI();
    });

    document.querySelectorAll(".pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        sessionStorage.setItem(TURNS_KEY, btn.dataset.turns);
        syncModeUI();
      });
    });

    $("btn-clear-view").addEventListener("click", () => {
      hiddenBeforeTs = new Date().toISOString();
      $("btn-restore-view").classList.remove("hidden");
      renderRoomMessages(lastItems);
    });

    $("btn-restore-view").addEventListener("click", () => {
      hiddenBeforeTs = null;
      $("btn-restore-view").classList.add("hidden");
      renderRoomMessages(lastItems);
    });
  }

  window.addEventListener("load", () => {
    bindEvents();
    initGoogleSignIn();
    if (getToken()) {
      showMain();
    } else {
      showLogin();
    }
  });
})();
