/**
 * AI 비서실 대시보드.
 * - 세션 토큰은 sessionStorage 에만 둔다(24시간, 서버가 만료를 판단).
 * - 실제 응답이 401 이면 로그아웃 화면으로 돌아간다.
 * - ?preview=1 은 데모 데이터로 화면만 확인하는 모드(서버 호출 없음).
 */
(() => {
  "use strict";

  const CFG = window.AI_OFFICE_CONFIG || {};
  const KEY = { session: "aiOffice.session", turns: "aiOffice.meetingTurns" };
  const POLL_MS = { order: 25000, room: 28000 };
  const TURN_CHOICES = [4, 6, 8];
  const DEFAULT_TURNS = 4;
  const SPEAKERS = {
    me: { name: "나", avatar: "🙋", cls: "me" },
    pickle: { name: "피클 AI", avatar: "🥒", cls: "pickle" },
    muse: { name: "메타 뮤즈", avatar: "🎼", cls: "muse" },
  };

  const $ = (id) => document.getElementById(id);
  const el = {
    gate: $("gate"),
    gateMessage: $("gate-message"),
    googleButton: $("google-button"),
    app: $("app"),
    userEmail: $("user-email"),
    logout: $("logout"),
    tabOrder: $("tab-order"),
    tabRoom: $("tab-room"),
    panelOrder: $("panel-order"),
    panelRoom: $("panel-room"),
    targetGroup: $("target-group"),
    modeGroup: $("mode-group"),
    turnsRow: $("turns-row"),
    turnsGroup: $("turns-group"),
    modeHint: $("mode-hint"),
    orderList: $("order-list"),
    orderStatus: $("order-status"),
    orderForm: $("order-form"),
    orderInput: $("order-input"),
    orderSend: $("order-send"),
    roomList: $("room-list"),
    roomSynced: $("room-synced"),
    roomClear: $("room-clear"),
    roomUndo: $("room-undo"),
    toast: $("toast"),
  };

  const state = {
    token: null,
    email: null,
    view: "order",
    target: "muse",
    mode: "single",
    turns: readTurns(),
    items: [],
    orderSyncedAt: null,
    roomSyncedAt: null,
    roomCutoff: null,
    acked: new Set(),
    sending: false,
    orderTimer: null,
    roomTimer: null,
    googleReady: false,
    preview: new URLSearchParams(location.search).get("preview") === "1",
  };

  // ------------------------------------------------------------ 작은 도구
  function readTurns() {
    const saved = Number(sessionStorage.getItem(KEY.turns));
    return TURN_CHOICES.includes(saved) ? saved : DEFAULT_TURNS;
  }

  function placeholderInConfig() {
    const client = String(CFG.GOOGLE_CLIENT_ID || "");
    const relay = String(CFG.RELAY_URL || "");
    return !client || client.includes("YOUR_GOOGLE_CLIENT_ID") || !relay || relay.includes("YOUR-RELAY");
  }

  function relayUrl() {
    return String(CFG.RELAY_URL || "").replace(/\/+$/, "");
  }

  function clockText(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  let toastTimer = null;
  function toast(message) {
    el.toast.textContent = message;
    el.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add("hidden"), 3200);
  }

  function errorText(payload, status) {
    const detail = payload && payload.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail) && detail.length) return detail.map((d) => d.msg || "입력값 오류").join(", ");
    return `요청이 실패했어요 (${status})`;
  }

  // ---------------------------------------------------------------- 세션
  function saveSession(data) {
    const session = { token: data.token, email: data.email, expiresAt: data.expires_at };
    state.token = session.token;
    state.email = session.email;
    sessionStorage.setItem(KEY.session, JSON.stringify(session));
  }

  function loadSession() {
    try {
      const session = JSON.parse(sessionStorage.getItem(KEY.session) || "null");
      if (!session || !session.token) return null;
      if (session.expiresAt && new Date(session.expiresAt).getTime() <= Date.now()) return null;
      return session;
    } catch {
      return null;
    }
  }

  function clearSession() {
    state.token = null;
    state.email = null;
    sessionStorage.removeItem(KEY.session);
  }

  function logout(message) {
    clearSession();
    stopTimers();
    state.items = [];
    el.app.classList.add("hidden");
    el.gate.classList.remove("hidden");
    if (message) setGateMessage(message);
    if (window.google && state.googleReady) {
      try {
        google.accounts.id.disableAutoSelect();
      } catch {
        /* 무시 */
      }
    }
  }

  function setGateMessage(message, info = false) {
    el.gateMessage.textContent = message || "";
    el.gateMessage.classList.toggle("info", info);
  }

  // ------------------------------------------------------------------ API
  async function api(path, options = {}) {
    if (state.preview) throw new Error("미리보기 모드에서는 서버로 보내지 않아요.");
    if (!state.token) {
      logout("로그인이 필요해요.");
      throw new Error("로그인이 필요해요.");
    }
    let response;
    try {
      response = await fetch(relayUrl() + path, {
        ...options,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${state.token}`,
          ...(options.headers || {}),
        },
      });
    } catch {
      throw new Error("릴레이 서버에 연결하지 못했어요. 주소와 네트워크를 확인해 주세요.");
    }
    if (response.status === 401) {
      logout("세션이 만료됐어요. 다시 로그인해 주세요.");
      throw new Error("세션이 만료됐어요.");
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(errorText(payload, response.status));
    return payload;
  }

  // -------------------------------------------------------------- 렌더링
  function speakerOf(item) {
    if (item.origin === "user") return SPEAKERS.me;
    return item.source === "pickle" ? SPEAKERS.pickle : SPEAKERS.muse;
  }

  function replySpeakerOf(item) {
    return item.source === "pickle" ? SPEAKERS.pickle : SPEAKERS.muse;
  }

  /** 1턴 머리말("[자동 회의 n/m] 주제:")을 떼고 주제·본문만 남긴다. */
  function displayText(item) {
    const raw = String(item.message || "");
    if (item.meeting_id && item.turn_index >= 2) return ""; // 중계문은 배지로 접는다
    const match = raw.match(/^\[자동 회의 \d+\/\d+\]\s*주제:\s*([\s\S]*)$/);
    if (!match) return raw.trim();
    let rest = match[1] || "";
    const topic = item.topic || "";
    if (topic && rest.startsWith(topic)) rest = rest.slice(topic.length);
    rest = rest.replace(/^\s+/, "").trim();
    return rest || topic || raw.replace(/^\[[^\]]*\]\s*/, "");
  }

  function turnBadge(item) {
    if (!item.meeting_id || !item.max_turns || item.max_turns < 2) return null;
    return `회의 ${item.turn_index}/${item.max_turns}`;
  }

  function makeEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function renderBubble(item, speaker, text) {
    const row = makeEl("div", `msg ${speaker.cls}${speaker === SPEAKERS.me ? " right" : ""}`);
    row.appendChild(makeEl("div", "avatar", speaker.avatar));

    const body = makeEl("div", "msg-body");
    const nameLine = makeEl("div", "name-line");
    nameLine.appendChild(makeEl("span", "name", speaker.name));
    const badge = turnBadge(item);
    if (badge) nameLine.appendChild(makeEl("span", "turn-badge", badge));
    body.appendChild(nameLine);
    body.appendChild(makeEl("div", "bubble", text));
    row.appendChild(body);
    return row;
  }

  function renderRelayBadge(item) {
    const target = item.source === "pickle" ? SPEAKERS.pickle : SPEAKERS.muse;
    const text =
      item.status === "done"
        ? `🤝 회의 ${item.turn_index}/${item.max_turns} · ${target.name} 답변 도착`
        : `🤝 회의 ${item.turn_index}/${item.max_turns} · ${target.name}에게 전달 중`;
    const wrap = makeEl("div", "relay-badge");
    wrap.appendChild(makeEl("span", "", text));
    return wrap;
  }

  function renderConversation(container, items, emptyText) {
    container.textContent = "";
    if (!items.length) {
      container.appendChild(makeEl("p", "chat-empty", emptyText));
      return;
    }
    for (const item of items) {
      if (item.meeting_id && item.turn_index >= 2) {
        container.appendChild(renderRelayBadge(item));
      }
      const text = displayText(item);
      if (text) container.appendChild(renderBubble(item, speakerOf(item), text));
      if (item.status === "done" && item.reply) {
        container.appendChild(renderBubble(item, replySpeakerOf(item), item.reply));
      }
    }
  }

  function nearBottom(container) {
    return container.scrollHeight - container.scrollTop - container.clientHeight < 120;
  }

  function scrollToBottom(container) {
    container.scrollTop = container.scrollHeight;
  }

  // --------------------------------------------------------- 탭 1 (지시)
  function myItems(items) {
    const myMeetings = new Set(items.filter((i) => i.origin === "user" && i.meeting_id).map((i) => i.meeting_id));
    return items.filter((i) => i.origin === "user" || (i.meeting_id && myMeetings.has(i.meeting_id)));
  }

  function renderOrder() {
    const stick = nearBottom(el.orderList);
    const items = myItems(state.items);
    renderConversation(
      el.orderList,
      items,
      "아직 지시가 없어요.\n아래에 적어 보내면 메타 뮤즈가 1분 안에 확인해요."
    );
    if (stick) scrollToBottom(el.orderList);
    updateOrderStatus(items);
    ackVisible(items);
  }

  function updateOrderStatus(items) {
    if (!items.length) {
      el.orderStatus.textContent = "";
      return;
    }
    const stamp = state.orderSyncedAt ? `확인 ${clockText(state.orderSyncedAt)}` : "";
    const waiting = items.some((i) => i.status === "pending");
    el.orderStatus.textContent = waiting
      ? `다음 답변을 기다려요 · ${stamp}`
      : stamp
        ? `답변 도착 · ${stamp}`
        : "";
  }

  async function ackVisible(items) {
    if (state.preview) return;
    const targets = items.filter((i) => !i.acked && !state.acked.has(i.id)).map((i) => i.id);
    if (!targets.length) return;
    targets.forEach((id) => state.acked.add(id));
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: JSON.stringify({ ids: targets }) });
      state.items = state.items.map((i) => (targets.includes(i.id) ? { ...i, acked: true } : i));
    } catch {
      targets.forEach((id) => state.acked.delete(id));
    }
  }

  async function syncOrder({ quiet = false } = {}) {
    try {
      const data = await api("/api/agent-chat/feed?limit=200");
      state.items = data.items || [];
      state.orderSyncedAt = new Date().toISOString();
      renderOrder();
    } catch (error) {
      if (!quiet) toast(error.message);
    }
  }

  // --------------------------------------------------- 탭 2 (채팅방)
  function renderRoom() {
    const stick = nearBottom(el.roomList);
    const items = state.roomCutoff
      ? state.items.filter((i) => i.created_at > state.roomCutoff)
      : state.items;
    renderConversation(el.roomList, items, "채팅방이 비어 있어요.\n지시를 보내면 뮤즈와 피클 AI의 대화가 여기 쌓여요.");
    if (stick) scrollToBottom(el.roomList);
    el.roomSynced.textContent = state.roomSyncedAt ? `마지막 동기화 ${clockText(state.roomSyncedAt)}` : "동기화 전";
    el.roomUndo.disabled = !state.roomCutoff;
    el.roomClear.disabled = !items.length;
  }

  async function syncRoom({ quiet = false } = {}) {
    try {
      const data = await api("/api/agent-chat/feed?limit=200");
      state.items = data.items || [];
      state.roomSyncedAt = new Date().toISOString();
      renderRoom();
      renderOrder();
    } catch (error) {
      if (!quiet) toast(error.message);
    }
  }

  // ---------------------------------------------------------------- 전송
  function composeDescription() {
    if (state.mode === "meeting") {
      if (state.target === "pickle") return `피클 AI부터 시작하는 ${state.turns}턴 회의`;
      return `뮤즈 → 피클 순서로 ${state.turns}턴 회의`;
    }
    return state.target === "pickle" ? "피클 AI에게 1회 질문" : "메타 뮤즈에게 1회 질문";
  }

  function updateModeUi() {
    const meeting = state.mode === "meeting";
    el.turnsRow.classList.toggle("hidden", !meeting);
    el.targetGroup.querySelectorAll(".segment").forEach((button) => {
      button.classList.toggle("active", button.dataset.target === state.target);
    });
    el.modeGroup.querySelectorAll(".segment").forEach((button) => {
      button.classList.toggle("active", button.dataset.mode === state.mode);
    });
    el.turnsGroup.querySelectorAll(".pill").forEach((button) => {
      button.classList.toggle("active", Number(button.dataset.turns) === state.turns);
    });
    el.modeHint.textContent = meeting
      ? `${state.turns}턴이면 메타 뮤즈 → 피클 AI 순서로 번갈아 답해요. 마지막 답변이 도착하면 끝나요.`
      : "한 번 묻고 한 번 답해요. 답이 오면 이 화면에 바로 떠요.";
    el.orderInput.placeholder = meeting
      ? `${state.turns}턴 회의로 풀 주제를 적어 주세요 (예: 12월 가족 여행 계획)`
      : state.target === "pickle"
        ? "피클 AI에게 지시할 내용을 적어 주세요"
        : "메타 뮤즈에게 지시할 내용을 적어 주세요";
    const single = state.mode === "single";
    el.targetGroup.querySelectorAll(".segment").forEach((button) => {
      button.disabled = !single;
    });
    el.targetGroup.title = single ? "" : "회의는 메타 뮤즈가 먼저 시작해요";
  }

  function autosizeInput() {
    el.orderInput.style.height = "auto";
    el.orderInput.style.height = `${Math.min(el.orderInput.scrollHeight, 140)}px`;
  }

  async function submitOrder(event) {
    event.preventDefault();
    if (state.sending) return;
    const text = el.orderInput.value.trim();
    if (!text) return;

    if (state.preview) {
      toast("미리보기 모드예요. 실제로는 보내지 않아요.");
      el.orderInput.value = "";
      autosizeInput();
      return;
    }

    const meeting = state.mode === "meeting";
    const payload = {
      message: text,
      target: state.target,
      meeting_turns: meeting ? state.turns : 1,
      topic: text.split("\n")[0].slice(0, 120),
    };

    state.sending = true;
    el.orderSend.disabled = true;
    el.orderStatus.textContent = "보내는 중…";
    try {
      await api("/api/muse-chat/send", { method: "POST", body: JSON.stringify(payload) });
      el.orderInput.value = "";
      autosizeInput();
      await syncOrder({ quiet: true });
      toast(meeting ? `${state.turns}턴 회의를 시작했어요.` : "지시를 보냈어요.");
    } catch (error) {
      toast(error.message);
      updateOrderStatus(myItems(state.items));
    } finally {
      state.sending = false;
      el.orderSend.disabled = false;
    }
  }

  // ---------------------------------------------------------------- 탭 전환
  function switchView(view) {
    state.view = view;
    const order = view === "order";
    el.tabOrder.classList.toggle("active", order);
    el.tabRoom.classList.toggle("active", !order);
    el.tabOrder.setAttribute("aria-selected", String(order));
    el.tabRoom.setAttribute("aria-selected", String(!order));
    el.panelOrder.classList.toggle("hidden", !order);
    el.panelRoom.classList.toggle("hidden", order);

    if (view === "order") {
      if (state.token || state.preview) syncOrder({ quiet: true });
    } else {
      if (state.token || state.preview) syncRoom({ quiet: true });
    }
  }

  function stopTimers() {
    clearInterval(state.orderTimer);
    clearInterval(state.roomTimer);
    state.orderTimer = null;
    state.roomTimer = null;
  }

  function startTimers() {
    stopTimers();
    state.orderTimer = setInterval(() => {
      if (document.visibilityState === "hidden" || state.view !== "order") return;
      syncOrder({ quiet: true });
    }, POLL_MS.order);
    state.roomTimer = setInterval(() => {
      if (document.visibilityState === "hidden" || state.view !== "room") return;
      syncRoom({ quiet: true });
    }, POLL_MS.room);
  }

  // ------------------------------------------------------------ 데모 데이터
  function demoItems() {
    const base = Date.now() - 240000;
    const at = (offset) => new Date(base + offset * 1000).toISOString();
    return [
      {
        id: "d1",
        message: "[자동 회의 1/4] 주제: 12월 가족 여행 계획을 세워 줘\n\n12월 가족 여행 계획을 세워 줘",
        source: "web",
        origin: "user",
        status: "done",
        reply: "12월 20~22일 부산 쪽으로 두 곳을 추렸어요. 이동 시간과 예산은 피클 AI가 확인해 줄게요.",
        created_at: at(0),
        replied_at: at(35),
        acked: false,
        meeting_id: "m1",
        topic: "12월 가족 여행 계획을 세워 줘",
        turn_index: 1,
        max_turns: 4,
        turns_left: 3,
      },
      {
        id: "d2",
        message: "[자동 회의 2/4] 주제: 12월 가족 여행 계획을 세워 줘\n\n> 메타 뮤즈의 직전 답변: 12월 20~22일 부산 쪽으로 두 곳을 추렸어요.",
        source: "pickle",
        origin: "muse",
        status: "done",
        reply: "해운대 쪽 숙소는 2박 41만원이었고, 진해에서 차로 50분이에요. 예약은 아직 안 했어요.",
        created_at: at(70),
        replied_at: at(210),
        acked: false,
        meeting_id: "m1",
        topic: "12월 가족 여행 계획을 세워 줘",
        turn_index: 2,
        max_turns: 4,
        turns_left: 2,
      },
      {
        id: "d3",
        message: "[자동 회의 3/4] 주제: 12월 가족 여행 계획을 세워 줘\n\n> 피클 AI의 직전 답변: 해운대 쪽 숙소는 2박 41만원",
        source: "agent-room",
        origin: "muse",
        status: "pending",
        reply: null,
        created_at: at(215),
        replied_at: null,
        acked: false,
        meeting_id: "m1",
        topic: "12월 가족 여행 계획을 세워 줘",
        turn_index: 3,
        max_turns: 4,
        turns_left: 1,
      },
    ];
  }

  // ---------------------------------------------------------------- 로그인
  function loadGoogleScript() {
    return new Promise((resolve, reject) => {
      if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Google 로그인 스크립트를 불러오지 못했어요."));
      document.head.appendChild(script);
    });
  }

  async function handleCredential(response) {
    if (!response || !response.credential) {
      setGateMessage("Google 로그인에 실패했어요.");
      return;
    }
    setGateMessage("확인 중…", true);
    try {
      const result = await fetch(`${relayUrl()}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_token: response.credential }),
      });
      const payload = await result.json().catch(() => ({}));
      if (!result.ok) throw new Error(errorText(payload, result.status));
      saveSession(payload);
      setGateMessage("");
      enterApp();
    } catch (error) {
      setGateMessage(error.message);
    }
  }

  async function setupGoogle() {
    if (placeholderInConfig()) {
      el.googleButton.classList.add("hidden");
      setGateMessage(
        "config.js 에 GOOGLE_CLIENT_ID 와 RELAY_URL 을 먼저 넣어 주세요. (README 참고)",
        true
      );
      return;
    }
    el.googleButton.classList.remove("hidden");
    try {
      await loadGoogleScript();
      google.accounts.id.initialize({
        client_id: CFG.GOOGLE_CLIENT_ID,
        callback: handleCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
        ux_mode: "popup",
      });
      state.googleReady = true;
      const width = Math.min(320, Math.max(200, el.googleButton.clientWidth || 280));
      google.accounts.id.renderButton(el.googleButton, {
        type: "standard",
        theme: "outline",
        size: "large",
        text: "signin_with",
        shape: "pill",
        logo_alignment: "left",
        locale: "ko",
        width,
      });
      setGateMessage("");
    } catch (error) {
      setGateMessage(error.message);
    }
  }

  async function enterApp() {
    el.gate.classList.add("hidden");
    el.app.classList.remove("hidden");
    el.userEmail.textContent = state.email || "";
    updateModeUi();
    autosizeInput();
    await syncOrder({ quiet: true });
    startTimers();
    if (state.preview) {
      state.items = demoItems();
      state.orderSyncedAt = new Date().toISOString();
      state.roomSyncedAt = new Date().toISOString();
      renderOrder();
      renderRoom();
      toast("미리보기 모드예요. 서버로는 아무 것도 보내지 않아요.");
    }
  }

  // ---------------------------------------------------------------- 이벤트
  function bind() {
    el.logout.addEventListener("click", () => logout(""));

    el.tabOrder.addEventListener("click", () => switchView("order"));
    el.tabRoom.addEventListener("click", () => switchView("room"));

    el.targetGroup.addEventListener("click", (event) => {
      const button = event.target.closest(".segment");
      if (!button || button.disabled) return;
      state.target = button.dataset.target;
      updateModeUi();
    });

    el.modeGroup.addEventListener("click", (event) => {
      const button = event.target.closest(".segment");
      if (!button) return;
      state.mode = button.dataset.mode;
      updateModeUi();
    });

    el.turnsGroup.addEventListener("click", (event) => {
      const button = event.target.closest(".pill");
      if (!button) return;
      state.turns = Number(button.dataset.turns);
      sessionStorage.setItem(KEY.turns, String(state.turns));
      updateModeUi();
    });

    el.orderForm.addEventListener("submit", submitOrder);
    el.orderInput.addEventListener("input", autosizeInput);
    el.orderInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        el.orderForm.requestSubmit();
      }
    });

    el.roomClear.addEventListener("click", () => {
      const items = state.roomCutoff ? state.items.filter((i) => i.created_at > state.roomCutoff) : state.items;
      if (!items.length) return;
      state.roomCutoff = items[items.length - 1].created_at;
      renderRoom();
    });
    el.roomUndo.addEventListener("click", () => {
      state.roomCutoff = null;
      renderRoom();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || !state.token) return;
      if (state.view === "order") syncOrder({ quiet: true });
      else syncRoom({ quiet: true });
    });
  }

  async function boot() {
    bind();
    const session = loadSession();
    if (session) {
      state.token = session.token;
      state.email = session.email;
      await enterApp();
      return;
    }
    if (state.preview) {
      state.email = "preview@example.com";
      await enterApp();
      return;
    }
    el.gate.classList.remove("hidden");
    await setupGoogle();
  }

  boot();
})();
